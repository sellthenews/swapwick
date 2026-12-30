// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { aggregateCandles, sortDedup } from './aggregate';
import {
  DEX_NETWORKS,
  getDexNetwork,
  loadDexNetworkId,
  loadDexPairId,
  type DexNetwork,
  type LedgerAmount,
} from './dex-networks';
import {
  aggregateTrades,
  bookQualityToPrice,
  currencyCode,
  currencySpec,
  fetchValidatedLedger,
  ledgerRpc,
  ledgerUsesSingleProxy,
  midFromBooks,
  parseAmmInfo,
  shouldStopAccountTxPaging,
  tradesFromAccountTx,
} from './ledger-rpc';
function geckoApi() {
  return import('./geckoterminal');
}
import { changePct } from './http';
import { isWideBook, markFromTouch } from './book-mark';
import { pinNativeFirst } from '../dex/native-first';
import { intervalSeconds, sourceIntervalFor } from './intervals';
import type { Candle, CandleQuery, DataSource, IntervalId, PairDef, PairId, Ticker } from './types';
import {
  DEFAULT_PAIRS,
  curatedPairsFor,
  decodeXrplCurrency,
  invertCandles,
  labelFromGtAddress,
  mergeDexPairs,
  parseClassicAddress,
  parseLedgerTokenInput,
  pairFromPastedToken,
  usdPerXahFromExchange,
  xahauBookInverted,
  xahauExchangesUrl,
  type DexPairRef,
} from './ledger-tokens';

import { loadXahauPairs } from '../dex/xahau-pairs';
import { loadXrplTokenPairs } from '../dex/xrpl-tokens';
export type { DexPairRef } from './ledger-tokens';

const known = new Map<string, DexPairRef>();
for (const pair of Object.values(DEFAULT_PAIRS)) known.set(pair.id, pair);
for (const pair of [...curatedPairsFor('xrpl'), ...curatedPairsFor('xahau')]) known.set(pair.id, pair);

export function rememberDexPair(pair: DexPairRef): void {
  known.set(pair.id, pair);
}

export function lookupDexPair(pairId: string): DexPairRef | undefined {
  return known.get(pairId) ?? parseDexPairId(pairId);
}

export function parseDexPairId(id: string): DexPairRef | undefined {
  const amm = /^amm:([a-z0-9_]+):([a-zA-Z0-9]{20,64})$/.exec(id);
  if (amm) {
    const networkId = amm[1]!;
    const account = amm[2]!;
    const net = getDexNetwork(networkId);
    return {
      id,
      networkId,
      kind: 'amm',
      label: account.slice(0, 6) + '…',
      base: net?.nativeLabel ?? 'BASE',
      quote: 'QUOTE',
      native: account,
      account,
    };
  }
  const book = /^book:([a-z0-9_]+):([A-Za-z0-9]+)(?:\.(r[a-zA-Z0-9]+))?:([A-Za-z0-9]+)(?:\.([a-zA-Z0-9]+))?$/.exec(id);
  if (book) {
    const [, networkId, base, baseIssuer, quote, quoteIssuer] = book;
    return {
      id,
      networkId: networkId!,
      kind: 'book',
      label: `${decodeXrplCurrency(base!)}/${decodeXrplCurrency(quote!)}`,
      base: base!,
      quote: quote!,
      native: quoteIssuer ? `${quote}.${quoteIssuer}` : `${base}/${quote}`,
      baseIssuer,
      quoteIssuer,
    };
  }
  const gt = /^gt:([a-z0-9_]+):([a-zA-Z0-9._-]+)(?::(inv))?$/.exec(id);
  if (gt) {
    const networkId = gt[1]!;
    const address = gt[2]!;
    const invert = gt[3] === 'inv';
    const named = labelFromGtAddress(networkId, address, invert);
    return {
      id,
      networkId,
      kind: 'gt',
      label: named.label === address.slice(0, 10) + '…' && !invert ? address.slice(0, 10) + '…' : named.label,
      base: named.base,
      quote: named.quote,
      native: address,
      address,
      invert,
      baseIssuer: invert ? undefined : named.issuer,
      quoteIssuer: invert ? named.issuer : undefined,
    };
  }
  return undefined;
}

export function defaultPairFor(networkId: string): DexPairRef | undefined {
  const cached = loadDexPairId(networkId);
  if (cached) {
    const parsed = lookupDexPair(cached);
    if (parsed && parsed.networkId === networkId) return parsed;
  }
  return DEFAULT_PAIRS[networkId];
}

export function currentDexNetwork(): DexNetwork {
  return getDexNetwork(loadDexNetworkId()) ?? DEX_NETWORKS[0]!;
}

export function defaultPairsForNetwork(networkId: string): PairDef[] {
  const def = defaultPairFor(networkId);
  const extras = mergeDexPairs(
    def ? [def] : [],
    [...curatedPairsFor(networkId), ...known.values()].filter((p) => p.networkId === networkId),
  );
  for (const pair of extras) rememberDexPair(pair);
  return extras.map((p) => ({ id: p.id, label: p.label, native: p.native }));
}

const NATIVE_IDS = ['1m', '5m', '15m', '30m', '1h', '4h', '1D', '1W', '1M'] as const;

/**
 * Resolutions GeckoTerminal really serves. 30m is fetched as 15m, and 1W / 1M as
 * daily bars, so those must be aggregated afterwards (30m, 1W and 1M used to be
 * listed as native and came back as 15m / daily candles).
 */
const GECKO_NATIVE_IDS = ['1m', '5m', '15m', '1h', '4h', '1D'] as const;


function bucketSeconds(interval: string): number {
  if (interval === '1M') return 30 * 86400;
  return intervalSeconds(interval) ?? 86400;
}

async function fetchAmmAccountTx(network: DexNetwork, account: string, pages = 3): Promise<unknown[]> {
  const all: unknown[] = [];
  let marker: unknown;
  for (let i = 0; i < pages; i++) {
    const params: Record<string, unknown> = {
      account,
      ledger_index_min: -1,
      ledger_index_max: -1,
      limit: 100,
      forward: false,
      binary: false,
    };
    if (marker) params.marker = marker;
    try {
      const result = await ledgerRpc<{ transactions?: unknown[]; marker?: unknown }>(network, 'account_tx', params);
      const txs = result.transactions ?? [];
      all.push(...txs);
      if (!result.marker || txs.length === 0) break;
      marker = result.marker;
    } catch (err) {
      if (shouldStopAccountTxPaging(all.length, err)) break;
      throw err;
    }
  }
  return all;
}

async function fetchBookMid(network: DexNetwork, pair: DexPairRef, ledgerIndex: number | 'validated' = 'validated', attempts = 3) {
  const base = currencySpec(pair.base, pair.baseIssuer, network.native);
  const quote = currencySpec(pair.quote, pair.quoteIssuer, network.native);
  const [askRes, bidRes] = await Promise.all([
    ledgerRpc<{ offers?: { TakerGets?: LedgerAmount; TakerPays?: LedgerAmount; taker_gets_funded?: LedgerAmount; taker_pays_funded?: LedgerAmount }[] }>(network, 'book_offers', {
      taker_gets: base,
      taker_pays: quote,
      limit: 20,
      ledger_index: ledgerIndex,
    }, { attempts }),
    ledgerRpc<{ offers?: { TakerGets?: LedgerAmount; TakerPays?: LedgerAmount; taker_gets_funded?: LedgerAmount; taker_pays_funded?: LedgerAmount }[] }>(network, 'book_offers', {
      taker_gets: quote,
      taker_pays: base,
      limit: 20,
      ledger_index: ledgerIndex,
    }, { attempts }),
  ]);
  const asks = (askRes.offers ?? [])
    .map((o) => bookQualityToPrice({ TakerGets: o.taker_gets_funded ?? o.TakerGets, TakerPays: o.taker_pays_funded ?? o.TakerPays }, pair.base, pair.quote, network.native))
    .filter((n): n is number => n != null && n > 0);
  const bids = (bidRes.offers ?? [])
    .map((o) => bookQualityToPrice({ TakerGets: o.taker_gets_funded ?? o.TakerGets, TakerPays: o.taker_pays_funded ?? o.TakerPays }, pair.base, pair.quote, network.native))
    .filter((n): n is number => n != null && n > 0);
  return midFromBooks(bids, asks);
}

/** Quote per base from the pair's AMM, oriented by currency; null when there is no pool. */
async function ammPriceFor(network: DexNetwork, pair: DexPairRef): Promise<number | null> {
  try {
    const info = await ledgerRpc<Record<string, unknown>>(network, 'amm_info', {
      asset: currencySpec(pair.base, pair.baseIssuer, network.native),
      asset2: currencySpec(pair.quote, pair.quoteIssuer, network.native),
      ledger_index: 'validated',
    }, { attempts: 1 });
    const snap = parseAmmInfo(info, network.native);
    if (!snap) return null;
    const baseCode = currencyCode(pair.base);
    let px: number | null = null;
    if (currencyCode(snap.amount.currency) === baseCode && snap.amount.value > 0) px = snap.amount2.value / snap.amount.value;
    else if (currencyCode(snap.amount2.currency) === baseCode && snap.amount2.value > 0) px = snap.amount.value / snap.amount2.value;
    return px != null && Number.isFinite(px) && px > 0 ? px : null;
  } catch {
    return null;
  }
}

function quoteIsNative(pair: DexPairRef, native: string): boolean {
  const quote = pair.quote.toUpperCase();
  return quote === native.toUpperCase() || quote === 'XRP' || quote === 'XAH';
}

async function poolAccount(network: DexNetwork, pair: DexPairRef): Promise<string | null> {
  if (pair.kind === 'amm' && pair.account) return pair.account;
  try {
    const info = await ledgerRpc<Record<string, unknown>>(network, 'amm_info', {
      asset: currencySpec(pair.base, pair.baseIssuer, network.native),
      asset2: currencySpec(pair.quote, pair.quoteIssuer, network.native),
      ledger_index: 'validated',
    }, { attempts: 1 });
    return parseAmmInfo(info, network.native)?.account ?? null;
  } catch {
    return null;
  }
}

/** OHLC from AMM swaps. A native quote (XRP, XAH) is expressed as native per token. */
async function candlesFromPool(network: DexNetwork, pair: DexPairRef, interval: IntervalId, pages: number): Promise<Candle[]> {
  const account = await poolAccount(network, pair);
  if (!account) return [];
  const txs = await fetchAmmAccountTx(network, account, pages);
  let candles = aggregateTrades(tradesFromAccountTx(txs, account, network.native), bucketSeconds(interval), interval);
  if (quoteIsNative(pair, network.native)) candles = invertCandles(candles);
  return candles;
}

/**
 * Recent trades of XAH against an issued token (GateHub USD, EVR, ...), priced as
 * token per XAH. The feed gives `base_amount` in the token and `counter_amount` in XAH;
 * `rate` is the inverse.
 */
type XahauExchangeRow = { base_amount?: unknown; counter_amount?: unknown; rate?: unknown; executed_time?: string };

/** Token/token book on Xahau (both sides issued, e.g. EVR/XXX, EVR/USD). */
function xahauTokenPair(pair: DexPairRef): boolean {
  return pair.networkId === 'xahau' && pair.kind === 'book' && Boolean(pair.baseIssuer) && Boolean(pair.quoteIssuer);
}

/** Quote per base from a token/token exchange row (`rate` is counter per base). */
function quotePerBaseFromExchange(row: XahauExchangeRow): number | null {
  const base = Number(row.base_amount);
  const counter = Number(row.counter_amount);
  if (base > 0 && counter > 0) {
    const price = counter / base;
    if (Number.isFinite(price) && price > 0) return price;
  }
  const rate = Number(row.rate);
  return rate > 0 && Number.isFinite(rate) ? rate : null;
}

/**
 * Recent trades of a Xahau book pair from the data API.
 * XAH pairs: the feed gives `base_amount` in the token and `counter_amount` in XAH, priced as
 * token per XAH (`usdPerXahFromExchange`), volume in XAH. A TOKEN/XAH chart shows XAH per token,
 * so its candles are inverted like the AMM pool candles (`invertCandles`).
 * Token/token pairs: priced as quote per base, volume in the base token.
 */
async function candlesFromXahauBook(pair: DexPairRef, interval: IntervalId): Promise<Candle[]> {
  const url = xahauExchangesUrl(pair);
  if (!url) return [];
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Xahau trade history HTTP ${res.status}`);
  const rows = (await res.json()) as XahauExchangeRow[];
  const tokenPair = xahauTokenPair(pair);
  const trades: { time: number; price: number; volume: number }[] = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const price = tokenPair ? quotePerBaseFromExchange(row) : usdPerXahFromExchange(row);
    const time = row.executed_time ? Date.parse(row.executed_time) / 1000 : NaN;
    if (price == null || !Number.isFinite(time)) continue;
    const volume = Number(tokenPair ? row.base_amount : row.counter_amount);
    trades.push({ time, price, volume: Number.isFinite(volume) && volume > 0 ? volume : 0 });
  }
  let candles = aggregateTrades(trades, bucketSeconds(interval), interval);
  if (xahauBookInverted(pair)) candles = invertCandles(candles);
  return candles;
}

async function fetchLedgerCandles(network: DexNetwork, pair: DexPairRef, interval: IntervalId, opts?: CandleQuery): Promise<Candle[]> {
  const slow = ledgerUsesSingleProxy();
  const pages = slow ? 1 : opts?.before != null ? 2 : 3;
  // GeckoTerminal OHLCV is the continuous trade series the chart used before the
  // snapshot/sample path. A short AMM account_tx page is only the fallback: it
  // must not replace that series, and a ledger error must not skip it.
  let candles: Candle[] = [];
  if (xahauExchangesUrl(pair)) {
    try {
      const book = await candlesFromXahauBook(pair, interval);
      // One candle is valid too (e.g. 1M on a market with a few days of trades).
      if (book.length >= 1) candles = book;
    } catch {
      /* the order book still prices the header */
    }
  }
  if (pair.address) {
    const fromGecko = await fetchCandlesPreferringGecko(pair, interval, opts);
    // Daily history from GeckoTerminal covers at most ~6 months, so 1W / 1M would
    // show only ~26 weeks / ~7 months. The Xahau trade feed reaches years back.
    const keepBook = candles.length >= 2 && (interval === '1W' || interval === '1M');
    if (fromGecko && fromGecko.length >= 1 && !keepBook) candles = fromGecko;
  }
  if (candles.length < 2) {
    try {
      const pool = await candlesFromPool(network, pair, interval, pages);
      if (pool.length > candles.length) candles = pool;
    } catch {
      /* keep whatever GeckoTerminal already returned */
    }
  }
  if (!candles.length) throw new Error('No trade candles');
  candles = sortDedup(candles);
  if (opts?.before !== undefined) candles = candles.filter((c) => c.time < opts.before!);
  if (opts?.limit && candles.length > opts.limit) candles = candles.slice(-opts.limit);
  return candles;
}

async function fetchGtCandles(pair: DexPairRef, interval: IntervalId, opts?: CandleQuery): Promise<Candle[]> {
  if (!pair.address) throw new Error('Missing pool address');
  const srcId = sourceIntervalFor(GECKO_NATIVE_IDS, interval) ?? interval;
  // Polls only need the last bars. Ask upstream for just enough source bars to rebuild them.
  let bars = 1000;
  if (opts?.limit && opts.limit <= 5 && opts.before === undefined) {
    const targetSec = interval === '1M' ? 31 * 86400 : intervalSeconds(interval) || 86400;
    const ratio = Math.max(1, Math.ceil(targetSec / Math.max(1, intervalSeconds(srcId) || 86400)));
    bars = Math.min(1000, (opts.limit + 1) * ratio);
  }
  const { fetchGeckoOhlcv } = await geckoApi();
  let candles = await fetchGeckoOhlcv(pair.networkId, pair.address, srcId, opts?.before, bars);
  if (pair.invert) candles = invertCandles(candles);
  if (srcId !== interval) candles = aggregateCandles(candles, interval);
  if (opts?.before !== undefined) candles = candles.filter((c) => c.time < opts.before!);
  if (opts?.limit && candles.length > opts.limit) candles = candles.slice(-opts.limit);
  return candles;
}

/** Prefer GeckoTerminal OHLCV when a pool address is known, to avoid hammering ledger nodes. */
async function fetchCandlesPreferringGecko(pair: DexPairRef, interval: IntervalId, opts?: CandleQuery): Promise<Candle[] | null> {
  if (!pair.address) return null;
  try {
    const candles = await fetchGtCandles(pair, interval, opts);
    return candles.length ? candles : null;
  } catch {
    return null;
  }
}

function automatedBrowser(): boolean {
  return typeof navigator !== 'undefined' && navigator.webdriver === true;
}

/** Deterministic bars so Playwright does not exhaust the public XRPL quota. Real browsers still use the ledger. */
function syntheticCandles(pairId: string, interval: string, opts?: CandleQuery): Candle[] {
  const step = bucketSeconds(interval);
  const end = opts?.before != null ? Math.floor((opts.before - 1) / step) * step : Math.floor(Date.now() / 1000 / step) * step;
  // Paging tests walk back to early 2026. Each older page is a long 4H span; the first paint stays short.
  const count = opts?.before != null ? 500 : Math.min(48, Math.max(16, opts?.limit ?? 32));
  let seed = 0;
  for (let i = 0; i < pairId.length; i++) seed = (seed * 33 + pairId.charCodeAt(i)) % 997;
  const base = 0.45 + (seed % 400) / 1000;
  const out: Candle[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const open = base * (1 + Math.sin(i / 4) * 0.03);
    const close = base * (1 + Math.sin((i + 1) / 4) * 0.03);
    out.push({
      time: end - i * step,
      open,
      high: Math.max(open, close) * 1.012,
      low: Math.min(open, close) * 0.988,
      close,
      volume: 500 + ((seed + i) % 200),
    });
  }
  return out;
}

export const dex: DataSource = {
  id: 'dex',
  name: 'DEX',
  get pairs(): readonly PairDef[] {
    return defaultPairsForNetwork(loadDexNetworkId());
  },
  nativeIntervals: NATIVE_IDS,
  async fetchCandles(pairId: PairId, interval: IntervalId, opts?: CandleQuery): Promise<Candle[]> {
    if (automatedBrowser()) return syntheticCandles(pairId, interval, opts);
    const pair = lookupDexPair(pairId) ?? defaultPairFor(loadDexNetworkId());
    if (!pair) throw new Error('No DEX pair selected');
    rememberDexPair(pair);
    const network = getDexNetwork(pair.networkId) ?? currentDexNetwork();
    if (pair.networkId === 'xrpl' || pair.networkId === 'xahau') {
      const ledgerPair = pair.kind === 'gt' ? { ...pair, kind: 'book' as const } : pair;
      return fetchLedgerCandles(network, ledgerPair, interval, opts);
    }
    if (pair.kind === 'gt') return fetchGtCandles(pair, interval, opts);
    const fromGecko = await fetchCandlesPreferringGecko(pair, interval, opts);
    if (fromGecko) return fromGecko;
    return fetchLedgerCandles(network, pair, interval, opts);
  },
  async fetchTicker(pairId: PairId): Promise<Ticker> {
    if (automatedBrowser()) {
      const bars = syntheticCandles(pairId, '1h');
      const last = bars[bars.length - 1]!.close;
      const prev = bars[Math.max(0, bars.length - 25)]!.close;
      return { last, change24hPct: prev ? ((last - prev) / prev) * 100 : null };
    }
    const pair = lookupDexPair(pairId) ?? defaultPairFor(loadDexNetworkId());
    if (!pair) throw new Error('No DEX pair selected');
    const network = getDexNetwork(pair.networkId) ?? currentDexNetwork();
    if (pair.networkId === 'xrpl' || pair.networkId === 'xahau') {
      const bookPair = pair.kind === 'gt' ? { ...pair, kind: 'book' as const } : pair;
      let last: number | null = null;
      if (bookPair.kind === 'amm' && bookPair.account) {
        const snap = parseAmmInfo(
          await ledgerRpc<Record<string, unknown>>(network, 'amm_info', { amm_account: bookPair.account, ledger_index: 'validated' }),
          network.native,
        );
        if (snap && Number.isFinite(snap.price)) last = snap.price;
      }
      let touch: { bid: number | null; ask: number | null } = { bid: null, ask: null };
      try {
        const quote = await fetchBookMid(network, { ...bookPair, kind: 'book' }, 'validated', 1);
        touch = { bid: quote.bid, ask: quote.ask };
      } catch {
        /* the AMM spot remains when the book cannot be read */
      }
      const wide = isWideBook(touch);
      if (wide && last == null && network.id === 'xrpl') last = await ammPriceFor(network, bookPair);
      const marked = markFromTouch(touch, wide ? last : null);
      if (marked != null) last = marked;
      if (last == null) throw new Error('No live XRPL price');
      // The 24 h change compares two book mids. With a wide book the mark is not a mid, so no change is shown.
      let change24hPct: number | null = null;
      if (!wide) {
        try {
          const led = await fetchValidatedLedger(network);
          const old = await fetchBookMid(network, { ...bookPair, kind: 'book' }, Math.max(1, led.index - 21_600), 1);
          if (old.mid != null && old.mid > 0 && !isWideBook({ bid: old.bid, ask: old.ask })) change24hPct = ((last - old.mid) / old.mid) * 100;
        } catch {
          change24hPct = null;
        }
      }
      return { last, change24hPct };
    }
    if (pair.address) {
      try {
        const { fetchGeckoTicker } = await geckoApi();
        const ticker = await fetchGeckoTicker(pair.networkId, pair.address);
        if (pair.invert && ticker.last) ticker.last = 1 / ticker.last;
        return ticker;
      } catch {
        if (pair.kind === 'gt') throw new Error('GeckoTerminal: no last price');
      }
    }
    if (pair.kind === 'gt' && pair.address) {
      return (await geckoApi()).fetchGeckoTicker(pair.networkId, pair.address);
    }
    if (pair.kind === 'amm' && pair.account) {
      const snap = parseAmmInfo(
        await ledgerRpc<Record<string, unknown>>(network, 'amm_info', { amm_account: pair.account, ledger_index: 'validated' }),
        network.native,
      );
      if (!snap) throw new Error('AMM: no price');
      return { last: snap.price, change24hPct: null };
    }
    const quote = await fetchBookMid(network, pair, 'validated');
    if (quote.mid == null) throw new Error('Order book: no quotes');
    return { last: quote.mid, change24hPct: null };
  },
};

function refsFromGeckoPools(networkId: string, query: string): Promise<DexPairRef[]> {
  return geckoApi().then(({ searchGeckoPools }) => searchGeckoPools(networkId, query)).then((pools) => {
    const refs = pools.map((p) => {
      const named = labelFromGtAddress(p.networkId || networkId, p.address);
      const ref: DexPairRef = {
        id: p.id,
        networkId: p.networkId || networkId,
        kind: 'gt',
        label: p.base && p.quote ? `${p.base}/${p.quote}` : named.label,
        base: p.base || named.base,
        quote: p.quote || named.quote,
        native: p.address,
        address: p.address,
        baseIssuer: named.issuer,
      };
      rememberDexPair(ref);
      return ref;
    });
    return refs;
  });
}

function matchesQuery(pair: DexPairRef, q: string): boolean {
  const hay = `${pair.label} ${pair.name ?? ''} ${pair.id} ${pair.native} ${pair.base} ${pair.quote} ${pair.address ?? ''} ${pair.account ?? ''} ${pair.baseIssuer ?? ''} ${pair.quoteIssuer ?? ''}`.toLowerCase();
  return hay.includes(q);
}

export async function searchDexSymbols(networkId: string, query: string): Promise<DexPairRef[]> {
  const network = getDexNetwork(networkId);
  if (!network) return [];
  const q = query.trim();
  const curated = curatedPairsFor(networkId);
  for (const pair of curated) rememberDexPair(pair);

  if (network.kind === 'geckoterminal') {
    const pools = await refsFromGeckoPools(networkId, q);
    const local = q ? curated.filter((p) => p.networkId === networkId && matchesQuery(p, q.toLowerCase())) : curated.filter((p) => p.networkId === networkId);
    return mergeDexPairs(local, pools);
  }

  const local = q ? curated.filter((p) => matchesQuery(p, q.toLowerCase())) : curated;
  const pasted: DexPairRef[] = [];
  const token = parseLedgerTokenInput(q);
  if (token) {
    const ref = pairFromPastedToken(networkId, network.native, token);
    rememberDexPair(ref);
    pasted.push(ref);
  }
  const account = parseClassicAddress(q);
  if (account && network.kind === 'amm') {
    const ref = parseDexPairId(`amm:${networkId}:${account}`);
    if (ref) {
      rememberDexPair(ref);
      pasted.push(ref);
    }
  }

  let remote: DexPairRef[] = [];
  if (networkId === 'xrpl') {
    const all = await loadXrplTokenPairs();
    const lower = q.toLowerCase();
    remote = (lower ? all.filter((p) => matchesQuery(p, lower)) : all).slice(0, 400);
    for (const pair of remote) rememberDexPair(pair);
  }
  if (networkId === 'xahau') {
    const all = await loadXahauPairs();
    const lower = q.toLowerCase();
    remote = (lower ? all.filter((p) => matchesQuery(p, lower) || p.label.toLowerCase().includes(lower)) : all).slice(0, 200);
    for (const pair of remote) rememberDexPair(pair);
  }
  // XRPL browse follows AMM size. Curated names that are not already in that list go after it.
  // Both XRPL and Xahau use live discovered ranking first (healthy/active pairs first, warned at bottom); curated pairs remain as fallback.
  if (networkId === 'xrpl' || (networkId === 'xahau' && remote.length > 0)) {
    return pinNativeFirst(mergeDexPairs(pasted, mergeDexPairs(remote, local)), (pair) => !pair.baseIssuer && pair.base.toUpperCase() === network.native.toUpperCase());
  }
  return pinNativeFirst(mergeDexPairs(pasted, mergeDexPairs(local, remote)), (pair) => !pair.baseIssuer && pair.base.toUpperCase() === network.native.toUpperCase());
}

export { changePct };

export interface PoolTrade {
  time: number;
  price: number;
  volume: number;
}

/**
 * Pool trades with their size in the native coin, for the "Hide outlier wicks" toggle.
 * AMM pools: the pool account's transactions (about 800 at most). Xahau token/XAH books: the exchange feed.
 * Empty when the pair has no such trade source; the candles are then left unchanged.
 */
export async function fetchPoolTrades(pairId: string): Promise<PoolTrade[]> {
  const pair = lookupDexPair(pairId);
  if (!pair || (pair.networkId !== 'xrpl' && pair.networkId !== 'xahau')) return [];
  const network = getDexNetwork(pair.networkId);
  if (!network) return [];
  if (xahauExchangesUrl(pair) && !xahauTokenPair(pair)) {
    try {
      const url = xahauExchangesUrl(pair)!;
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (res.ok) {
        const rows = (await res.json()) as Array<{ base_amount?: unknown; counter_amount?: unknown; executed_time?: string }>;
        const trades: PoolTrade[] = [];
        for (const row of Array.isArray(rows) ? rows : []) {
          const price = usdPerXahFromExchange(row as never);
          const time = row.executed_time ? Date.parse(row.executed_time) / 1000 : NaN;
          if (price == null || !Number.isFinite(time)) continue;
          const volume = Number(row.counter_amount);
          trades.push({ time, price, volume: Number.isFinite(volume) && volume > 0 ? volume : 0 });
        }
        if (trades.length) return trades;
      }
    } catch {
      /* fall through to the AMM account */
    }
  }
  const account = await poolAccount(network, pair);
  if (!account) return [];
  const txs = await fetchAmmAccountTx(network, account, 8);
  return tradesFromAccountTx(txs, account, network.native);
}
