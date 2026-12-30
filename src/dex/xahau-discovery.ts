// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Xahau auto-discovery: tokens, DEX pairs, and Protocol X AMM / Lending pools.
 *
 * Pure ranking and parsing helpers live here so they run identically in:
 * - the swapwick-dev Pages Function (/api/xahau-discovery),
 * - direct browser fallback (data.xahau.network + public Xahau JSON-RPC),
 * - unit tests.
 */

import { CLASSIC_ADDRESS_RE, decodeXrplCurrency } from '../sources/ledger-tokens';
import { KNOWN_ISSUERS } from './issuers';

export const PROTOCOL_X_AMM_NS = '6691371A7C9EF8FAEC827FEA73FDA53E5A92DBB7FA42352B470595883D6A8744';
export const PROTOCOL_X_LENDING_NS = '263EC529D0F9E67191C9027667DD6B5AC9473EEAC14B3E5E266AC927E55C779B';
export const LSF_GLOBAL_FREEZE = 0x00400000;

export type XahauTokenWarning = 'frozen' | 'liquidity' | 'lookalike';

export interface XahauSide {
  currency: string;
  issuer: string | null;
}

export interface XahauDiscoveredToken {
  currency: string;
  issuer: string;
  name: string | null;
  icon: string | null;
  holders: number;
  trustlines: number;
  verified: boolean;
  blackholed: boolean;
  volume30d: number;
  exchanges30d: number;
  warning?: XahauTokenWarning;
  unverified?: boolean;
}

export interface XahauDiscoveredPairRow {
  base: XahauSide;
  quote: XahauSide;
  volume30d: number;
  exchanges30d: number;
  last: number | null;
  warning?: XahauTokenWarning;
}

export interface DiscoveredAmmPool {
  id: string;
  lpCode: string;
  poolAccount: string;
  iouCode: string;
  iouIssuer: string;
  namespace: string;
  label: string;
}

export interface DiscoveredLendingPool {
  id: string;
  lpCode: string;
  poolAccount: string;
  assetCode: string;
  assetIssuer?: string;
  side: 'X' | 'I';
  namespace: string;
  label: string;
}

export interface XahauDiscoveryPayload {
  updatedAt: number;
  tokens: XahauDiscoveredToken[];
  pairs: XahauDiscoveredPairRow[];
  defaultPair: XahauDiscoveredPairRow | null;
  ammPools: DiscoveredAmmPool[];
  lendingPools: DiscoveredLendingPool[];
}

export type XahauRpcFn = <T = Record<string, unknown>>(method: string, params: Record<string, unknown>) => Promise<T>;

const GATEHUB_USD_ISSUER = 'rhub8VRN55s94qWKDv6jmDy1pUykJzF3wq';
const EVR_FALLBACK_ISSUER = 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8';

function sideKey(side: XahauSide): string {
  return side.issuer ? `${side.currency}.${side.issuer}` : side.currency;
}

function parseTickerSide(raw: unknown): XahauSide | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  if (s === 'XAH') return { currency: 'XAH', issuer: null };
  const sep = s.indexOf('_');
  if (sep <= 0) return null;
  const issuer = s.slice(0, sep);
  const currency = s.slice(sep + 1);
  if (!CLASSIC_ADDRESS_RE.test(issuer) || !currency) return null;
  return { currency, issuer };
}

function safeIconUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const u = raw.trim();
  return /^https:\/\//i.test(u) ? u : null;
}

function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Parse a Protocol X AMM pool from its gateway_balances response.
 * Empty/inactive pools (no LP obligations or no positive IOU reserve) return null so they disappear automatically.
 */
export function parseDiscoveredAmmPool(
  poolAccount: string,
  obligations: Record<string, string> | undefined,
  assets: Record<string, Array<{ currency?: string; value?: string }>> | undefined,
): DiscoveredAmmPool | null {
  if (!CLASSIC_ADDRESS_RE.test(poolAccount) || !obligations || !assets) return null;

  let lpCode = '';
  let lpSupply = 0;
  for (const [code, rawVal] of Object.entries(obligations)) {
    const val = num(rawVal);
    if (val > lpSupply) {
      lpSupply = val;
      lpCode = code;
    }
  }
  if (!lpCode || !(lpSupply > 0)) return null;

  let iouIssuer = '';
  let iouCode = '';
  let iouBalance = 0;
  for (const [issuer, list] of Object.entries(assets)) {
    if (!CLASSIC_ADDRESS_RE.test(issuer) || !Array.isArray(list)) continue;
    for (const item of list) {
      const val = num(item?.value);
      const cur = typeof item?.currency === 'string' ? item.currency : '';
      if (cur && val > iouBalance) {
        iouBalance = val;
        iouCode = cur;
        iouIssuer = issuer;
      }
    }
  }
  if (!iouIssuer || !iouCode || !(iouBalance > 0)) return null;

  const lpDecoded = decodeXrplCurrency(lpCode);
  const iouDecoded = decodeXrplCurrency(iouCode);
  return {
    id: lpDecoded.toLowerCase(),
    lpCode,
    poolAccount,
    iouCode,
    iouIssuer,
    namespace: PROTOCOL_X_AMM_NS,
    label: `XAH / ${iouDecoded}`,
  };
}

/**
 * Parse a Protocol X Lending pool from its gateway_balances + XAH balance.
 * Distinguishes XAH lending (side 'X', even if holding dust IOU) from IOU lending (side 'I').
 * Empty/inactive pools return null so they disappear automatically.
 */
export function parseDiscoveredLendingPool(
  poolAccount: string,
  obligations: Record<string, string> | undefined,
  assets: Record<string, Array<{ currency?: string; value?: string }>> | undefined,
  xahBalance: number,
): DiscoveredLendingPool | null {
  if (!CLASSIC_ADDRESS_RE.test(poolAccount) || !obligations) return null;

  let lpCode = '';
  let lpSupply = 0;
  for (const [code, rawVal] of Object.entries(obligations)) {
    const val = num(rawVal);
    if (val > lpSupply) {
      lpSupply = val;
      lpCode = code;
    }
  }
  if (!lpCode || !(lpSupply > 0)) return null;

  let bestIouIssuer = '';
  let bestIouCode = '';
  let bestIouBalance = 0;
  if (assets) {
    for (const [issuer, list] of Object.entries(assets)) {
      if (!CLASSIC_ADDRESS_RE.test(issuer) || !Array.isArray(list)) continue;
      for (const item of list) {
        const val = num(item?.value);
        const cur = typeof item?.currency === 'string' ? item.currency : '';
        if (cur && val > bestIouBalance) {
          bestIouBalance = val;
          bestIouCode = cur;
          bestIouIssuer = issuer;
        }
      }
    }
  }

  const lpDecoded = decodeXrplCurrency(lpCode);
  // Real IOU lending pools hold IOU backing comparable to LP supply; XAH lending pools may hold tiny IOU dust (e.g. 0.1 EVR).
  if (bestIouIssuer && bestIouCode && bestIouBalance >= lpSupply * 0.05) {
    const assetDecoded = decodeXrplCurrency(bestIouCode);
    return {
      id: lpDecoded.toLowerCase(),
      lpCode,
      poolAccount,
      assetCode: bestIouCode,
      assetIssuer: bestIouIssuer,
      side: 'I',
      namespace: PROTOCOL_X_LENDING_NS,
      label: `${assetDecoded} Lending (${lpDecoded})`,
    };
  }

  if (xahBalance >= 20) {
    return {
      id: lpDecoded.toLowerCase(),
      lpCode,
      poolAccount,
      assetCode: 'XAH',
      side: 'X',
      namespace: PROTOCOL_X_LENDING_NS,
      label: `XAH Lending (${lpDecoded})`,
    };
  }

  return null;
}

/**
 * Inspect candidate Xahau accounts with a single account_info RPC per account
 * to simultaneously discover:
 * - frozen issuers (lsfGlobalFreeze),
 * - Protocol X AMM pool accounts (PROTOCOL_X_AMM_NS in HookNamespaces),
 * - Protocol X Lending pool accounts (PROTOCOL_X_LENDING_NS in HookNamespaces).
 * Then calls gateway_balances only on matched pool accounts.
 */
export async function discoverXahauOnChain(
  candidateAccounts: readonly string[],
  rpc: XahauRpcFn,
  concurrency = 8,
): Promise<{
  frozenIssuers: Set<string>;
  ammPools: DiscoveredAmmPool[];
  lendingPools: DiscoveredLendingPool[];
}> {
  const unique = [...new Set(candidateAccounts.filter((a) => CLASSIC_ADDRESS_RE.test(a)))];
  const frozenIssuers = new Set<string>();
  const ammCandidates: string[] = [];
  const lendCandidates: Array<{ account: string; xahBalance: number }> = [];

  for (let i = 0; i < unique.length; i += concurrency) {
    const chunk = unique.slice(i, i + concurrency);
    await Promise.all(
      chunk.map(async (account) => {
        try {
          const res = await rpc<{ account_data?: { Flags?: number; Balance?: string; HookNamespaces?: string[] } }>(
            'account_info',
            { account, ledger_index: 'validated' },
          );
          const data = res?.account_data;
          if (!data) return;
          const flags = num(data.Flags);
          if (flags & LSF_GLOBAL_FREEZE) frozenIssuers.add(account);
          const namespaces = Array.isArray(data.HookNamespaces) ? data.HookNamespaces : [];
          if (namespaces.includes(PROTOCOL_X_AMM_NS)) ammCandidates.push(account);
          if (namespaces.includes(PROTOCOL_X_LENDING_NS)) {
            lendCandidates.push({ account, xahBalance: num(data.Balance) / 1_000_000 });
          }
        } catch {
          /* ignore unreachable or missing account */
        }
      }),
    );
  }

  const ammPools: DiscoveredAmmPool[] = [];
  const lendingPools: DiscoveredLendingPool[] = [];

  await Promise.all([
    ...ammCandidates.map(async (account) => {
      try {
        const gb = await rpc<{
          obligations?: Record<string, string>;
          assets?: Record<string, Array<{ currency?: string; value?: string }>>;
        }>('gateway_balances', { account, ledger_index: 'validated' });
        const pool = parseDiscoveredAmmPool(account, gb?.obligations, gb?.assets);
        if (pool) ammPools.push(pool);
      } catch {
        /* skip unreadable pool */
      }
    }),
    ...lendCandidates.map(async ({ account, xahBalance }) => {
      try {
        const gb = await rpc<{
          obligations?: Record<string, string>;
          assets?: Record<string, Array<{ currency?: string; value?: string }>>;
        }>('gateway_balances', { account, ledger_index: 'validated' });
        const pool = parseDiscoveredLendingPool(account, gb?.obligations, gb?.assets, xahBalance);
        if (pool) lendingPools.push(pool);
      } catch {
        /* skip unreadable pool */
      }
    }),
  ]);

  // Stable order: AMM pools by id (elp, xlp, rlp, then alphabetical); Lending pools XAH first then IOU
  const ammRank = (id: string): number => (id === 'elp' ? 0 : id === 'xlp' ? 1 : id === 'rlp' ? 2 : 10);
  ammPools.sort((a, b) => ammRank(a.id) - ammRank(b.id) || a.id.localeCompare(b.id));
  lendingPools.sort((a, b) => (a.side === b.side ? a.id.localeCompare(b.id) : a.side === 'X' ? -1 : 1));

  return { frozenIssuers, ammPools, lendingPools };
}

/**
 * Build ranked Xahau token directory, DEX pairs, and default pair from public index + 30d tickers + on-chain state.
 */
export function buildXahauDiscovery(
  indexTokens: ReadonlyArray<Record<string, unknown>>,
  tickers: ReadonlyArray<Record<string, unknown>>,
  opts: {
    frozenIssuers?: ReadonlySet<string>;
    ammPools?: readonly DiscoveredAmmPool[];
    lendingPools?: readonly DiscoveredLendingPool[];
    updatedAt?: number;
  } = {},
): XahauDiscoveryPayload {
  const frozenIssuers = opts.frozenIssuers ?? new Set<string>();
  const ammPools = [...(opts.ammPools ?? [])];
  const lendingPools = [...(opts.lendingPools ?? [])];

  const activePoolAccounts = new Set<string>([
    ...ammPools.map((p) => p.poolAccount),
    ...lendingPools.map((p) => p.poolAccount),
  ]);
  const activePoolAssets = new Set<string>([
    ...ammPools.map((p) => `${p.iouCode}.${p.iouIssuer}`),
    ...lendingPools.filter((p) => p.assetIssuer).map((p) => `${p.assetCode}.${p.assetIssuer}`),
  ]);

  interface MutableTok extends XahauDiscoveredToken {
    supply: number;
    collapsed: boolean;
  }

  const byKey = new Map<string, MutableTok>();

  const ensureToken = (currency: string, issuer: string): MutableTok => {
    const key = `${currency}.${issuer}`;
    let tok = byKey.get(key);
    if (!tok) {
      tok = {
        currency,
        issuer,
        name: null,
        icon: null,
        holders: 0,
        trustlines: 0,
        verified: false,
        blackholed: false,
        volume30d: 0,
        exchanges30d: 0,
        supply: 1,
        collapsed: false,
      };
      byKey.set(key, tok);
    }
    return tok;
  };

  for (const raw of indexTokens) {
    const issuer = typeof raw.issuer === 'string' ? raw.issuer.trim() : '';
    const currency = typeof raw.currency === 'string' && raw.currency.trim()
      ? raw.currency.trim()
      : typeof raw.currency_hex === 'string'
        ? raw.currency_hex.trim()
        : '';
    if (!CLASSIC_ADDRESS_RE.test(issuer) || !currency) continue;
    const tok = ensureToken(currency, issuer);
    tok.name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : tok.name;
    tok.icon = safeIconUrl(raw.icon_url) ?? tok.icon;
    tok.holders = Math.max(tok.holders, Math.floor(num(raw.holder_count ?? raw.holders)));
    tok.trustlines = Math.max(tok.trustlines, Math.floor(num(raw.trust_count ?? raw.trustlines)));
    tok.verified = tok.verified || Boolean(raw.domain_verified ?? raw.verified);
    tok.blackholed = tok.blackholed || Boolean(raw.blackholed);
    if (raw.supply !== undefined && raw.supply !== null) tok.supply = num(raw.supply);
  }

  // Ensure underlying tokens of active Protocol X pools exist even when indexTokens is empty
  for (const p of ammPools) ensureToken(p.iouCode, p.iouIssuer);
  for (const p of lendingPools) if (p.assetIssuer) ensureToken(p.assetCode, p.assetIssuer);

  // Aggregate 30d ticker volume, trade counts, and liquidity collapse signals
  const parsedTickers: Array<{
    base: XahauSide;
    quote: XahauSide;
    xahVolume: number;
    exchanges: number;
    last: number | null;
  }> = [];

  for (const raw of tickers) {
    const base = parseTickerSide(raw.base);
    const quote = parseTickerSide(raw.counter);
    if (!base || !quote) continue;
    const baseVol = num(raw.base_volume);
    const quoteVol = num(raw.counter_volume);
    const exchanges = Math.floor(num(raw.exchanges));
    const last = num(raw.last) > 0 ? num(raw.last) : null;
    const first = num(raw.first);
    const high = num(raw.high);
    const low = num(raw.low);

    // XAH-equivalent 30d volume for apples-to-apples ranking
    let xahVolume = 0;
    if (base.currency === 'XAH' && !base.issuer) xahVolume = baseVol;
    else if (quote.currency === 'XAH' && !quote.issuer) xahVolume = quoteVol;
    else xahVolume = Math.max(baseVol, quoteVol) * 0.01;

    if (base.issuer) {
      const tok = ensureToken(base.currency, base.issuer);
      tok.volume30d += xahVolume;
      tok.exchanges30d += exchanges;
      // Sharp >95% price collapse from BOTH opening and high price (ignores single-trade outlier wicks)
      if (quote.currency === 'XAH' && !quote.issuer && exchanges >= 5 && first > 0 && high > 0 && last !== null && last / first < 0.05 && last / high < 0.05) {
        tok.collapsed = true;
      }
    }
    if (quote.issuer) {
      const tok = ensureToken(quote.currency, quote.issuer);
      tok.volume30d += xahVolume;
      tok.exchanges30d += exchanges;
      // Inverted pair (XAH / TOKEN): token price in XAH is 1/last, open is 1/first, peak is 1/low
      if (base.currency === 'XAH' && !base.issuer && exchanges >= 5 && first > 0 && low > 0 && last !== null && first / last < 0.05 && low / last < 0.05) {
        tok.collapsed = true;
      }
    }

    parsedTickers.push({ base, quote, xahVolume, exchanges, last });
  }

  // Drop dead tokens: no 30d trading, tiny holder/trustline count, and not part of an active Protocol X pool
  const kept = new Map<string, MutableTok>();
  for (const [key, tok] of byKey) {
    const isPoolToken = activePoolAccounts.has(tok.issuer) || activePoolAssets.has(key);
    const active = tok.exchanges30d > 0 || tok.volume30d > 0 || tok.holders >= 5 || tok.trustlines >= 20 || isPoolToken;
    if (active) kept.set(key, tok);
  }

  // Determine canonical issuer(s) per ticker dynamically from healthy tokens + KNOWN_ISSUERS
  const byTicker = new Map<string, MutableTok[]>();
  for (const tok of kept.values()) {
    const code = decodeXrplCurrency(tok.currency).toUpperCase();
    const list = byTicker.get(code) ?? [];
    list.push(tok);
    byTicker.set(code, list);
  }

  const canonicalIssuers = new Map<string, Set<string>>();
  for (const [code, list] of byTicker) {
    const set = new Set<string>();
    const known = KNOWN_ISSUERS[code] ?? [];
    for (const k of known) {
      const match = list.find((t) => t.issuer === k);
      if (match && !frozenIssuers.has(k) && !match.collapsed && match.supply > 0) set.add(k);
    }
    const healthy = list.filter((t) => !frozenIssuers.has(t.issuer) && !t.collapsed && t.supply > 0);
    if (healthy.length > 0) {
      healthy.sort(
        (a, b) =>
          (b.volume30d > 0 ? 1 : 0) - (a.volume30d > 0 ? 1 : 0) ||
          b.holders - a.holders ||
          b.trustlines - a.trustlines ||
          b.volume30d - a.volume30d,
      );
      set.add(healthy[0].issuer);
    } else if (known.length > 0) {
      for (const k of known) set.add(k);
    }
    canonicalIssuers.set(code, set);
  }

  // Assign safety warnings: frozen > liquidity > lookalike
  for (const tok of kept.values()) {
    const code = decodeXrplCurrency(tok.currency).toUpperCase();
    const canonical = canonicalIssuers.get(code);
    const hasCollision = (byTicker.get(code)?.length ?? 0) > 1 || Boolean(KNOWN_ISSUERS[code]);

    if (frozenIssuers.has(tok.issuer)) {
      tok.warning = 'frozen';
      tok.unverified = true;
    } else if (tok.collapsed || tok.supply <= 0) {
      tok.warning = 'liquidity';
      tok.unverified = true;
    } else if (hasCollision && canonical && canonical.size > 0 && !canonical.has(tok.issuer)) {
      tok.warning = 'lookalike';
      tok.unverified = true;
    }
  }

  // Sort tokens: healthy first (active DEX volume, then holders, then trustlines), warned tokens at the bottom
  const tokens: XahauDiscoveredToken[] = [...kept.values()]
    .sort((a, b) => {
      const wa = a.warning ? 1 : 0;
      const wb = b.warning ? 1 : 0;
      if (wa !== wb) return wa - wb;
      const ta = a.volume30d > 0 ? 1 : 0;
      const tb = b.volume30d > 0 ? 1 : 0;
      if (ta !== tb) return tb - ta;
      if (b.volume30d !== a.volume30d) return b.volume30d - a.volume30d;
      if (b.holders !== a.holders) return b.holders - a.holders;
      return b.trustlines - a.trustlines;
    })
    .map(({ supply: _s, collapsed: _c, ...rest }) => rest);

  const tokenWarning = (side: XahauSide): XahauTokenWarning | undefined => {
    if (!side.issuer) return undefined;
    return kept.get(sideKey(side))?.warning;
  };

  // Build deduplicated pairs map
  const pairMap = new Map<string, XahauDiscoveredPairRow>();
  const addPair = (row: XahauDiscoveredPairRow): void => {
    const a = sideKey(row.base);
    const b = sideKey(row.quote);
    const pairKey = a < b ? `${a}::${b}` : `${b}::${a}`;
    const prev = pairMap.get(pairKey);
    if (!prev || row.volume30d > prev.volume30d) {
      pairMap.set(pairKey, row);
    }
  };

  const xahSide: XahauSide = { currency: 'XAH', issuer: null };

  // 1. Traded pairs from 30d tickers (prefer XAH as base when XAH is paired with an IOU so chart shows XAH/TOKEN or TOKEN/XAH consistently)
  for (const t of parsedTickers) {
    const w = tokenWarning(t.base) ?? tokenWarning(t.quote);
    // Keep XAH as base for XAH/IOU pairs (matching CURATED_XAHAU_PAIRS convention: bookPair('xahau', 'XAH', code, issuer))
    const base = t.quote.currency === 'XAH' && !t.quote.issuer ? xahSide : t.base;
    const quote = t.quote.currency === 'XAH' && !t.quote.issuer ? t.base : t.quote;
    const last = t.quote.currency === 'XAH' && !t.quote.issuer && t.last && t.last > 0 ? 1 / t.last : t.last;
    addPair({ base, quote, volume30d: t.xahVolume, exchanges30d: t.exchanges, last, warning: w });
  }

  // 2. Every kept tradable token paired with XAH (skipping LP receipt accounts)
  for (const tok of tokens) {
    if (activePoolAccounts.has(tok.issuer)) continue;
    addPair({
      base: xahSide,
      quote: { currency: tok.currency, issuer: tok.issuer },
      volume30d: tok.volume30d,
      exchanges30d: tok.exchanges30d,
      last: null,
      warning: tok.warning,
    });
  }

  const pairWeight = (p: XahauDiscoveredPairRow): number => {
    const bTok = p.base.issuer ? kept.get(sideKey(p.base)) : undefined;
    const qTok = p.quote.issuer ? kept.get(sideKey(p.quote)) : undefined;
    return Math.max(bTok?.holders ?? 0, qTok?.holders ?? 0, (bTok?.trustlines ?? 0) * 0.25, (qTok?.trustlines ?? 0) * 0.25);
  };

  const pairs = [...pairMap.values()].sort((a, b) => {
    const wa = a.warning ? 1 : 0;
    const wb = b.warning ? 1 : 0;
    if (wa !== wb) return wa - wb;
    const ta = a.volume30d > 0 ? 1 : 0;
    const tb = b.volume30d > 0 ? 1 : 0;
    if (ta !== tb) return tb - ta;
    if (b.volume30d !== a.volume30d) return b.volume30d - a.volume30d;
    return pairWeight(b) - pairWeight(a);
  });

  // Default Xahau pair: highest 30d volume healthy XAH pair; fallback to XAH/EVR, then XAH/USD
  const healthyXahTraded = pairs.find(
    (p) => !p.warning && p.volume30d > 0 && ((p.base.currency === 'XAH' && !p.base.issuer) || (p.quote.currency === 'XAH' && !p.quote.issuer)),
  );
  const fallbackEvr: XahauDiscoveredPairRow = {
    base: xahSide,
    quote: { currency: 'EVR', issuer: EVR_FALLBACK_ISSUER },
    volume30d: 0,
    exchanges30d: 0,
    last: null,
  };
  const fallbackUsd: XahauDiscoveredPairRow = {
    base: xahSide,
    quote: { currency: 'USD', issuer: GATEHUB_USD_ISSUER },
    volume30d: 0,
    exchanges30d: 0,
    last: null,
  };
  const defaultPair = healthyXahTraded ?? pairs.find((p) => !p.warning) ?? fallbackEvr ?? fallbackUsd;

  return {
    updatedAt: opts.updatedAt ?? Date.now(),
    tokens,
    pairs,
    defaultPair,
    ammPools,
    lendingPools,
  };
}
