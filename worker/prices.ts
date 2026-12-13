// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Server-side prices in the native asset (XRP on XRPL, XAH on Xahau) for ledger tokens: book mid first,
 * AMM spot second (XRPL only), then a route through a bridge token (RLUSD / EVR) when there is no direct market.
 * Pure logic: the caller supplies `rpc`, so tests need no network. The Worker route caches whole answers.
 *
 * The browser still prices tokens this module skips (and may try pathfinding for tokens priced null).
 * `midFromOffers` mirrors `xrpPerTokenFromOffers` in src/dex/wallet-pnl.ts; keep the two in step.
 */

export const CLASSIC_ISSUER = /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/;
/** Three-character code or a 40-hex currency, as it goes on the wire. */
export const CURRENCY_WIRE = /^([A-Za-z0-9]{3}|[0-9A-Fa-f]{40})$/;

/** Workers Paid allows about 1000 subrequests per invocation. Stay well under it, with room for node failover. */
export const MAX_TOKENS = 100;
export const SUBREQUEST_BUDGET = 600;
const CONCURRENCY = 5;

export type PriceNetworkId = 'xrpl' | 'xahau';

export interface PriceToken {
  currency: string;
  issuer: string;
}

export interface PriceNetwork {
  id: PriceNetworkId;
  /** Native asset code: prices are quoted in it. */
  native: 'XRP' | 'XAH';
  /** XLS-30 AMM exists on this ledger (Xahau has none). */
  amm: boolean;
  /** Deep token used as a stepping stone when a token has no direct book against the native asset. */
  bridge: PriceToken;
  seenKey: string;
  snapshotKey: string;
}

export const PRICE_NETWORKS: Record<PriceNetworkId, PriceNetwork> = {
  xrpl: {
    id: 'xrpl',
    native: 'XRP',
    amm: true,
    bridge: { currency: '524C555344000000000000000000000000000000', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De' },
    seenKey: 'prices:xrpl:seen',
    snapshotKey: 'prices:xrpl:snapshot',
  },
  xahau: {
    id: 'xahau',
    native: 'XAH',
    amm: false,
    bridge: { currency: 'EVR', issuer: 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8' },
    seenKey: 'prices:xahau:seen',
    snapshotKey: 'prices:xahau:snapshot',
  },
};

export type LedgerResult = Record<string, unknown>;
/** Resolve with the `result` object of a ledger JSON-RPC call. A thrown error means "not looked at". */
export type PriceRpc = (method: string, params: Record<string, unknown>) => Promise<LedgerResult>;

export function tokenKey(token: PriceToken): string {
  return `${token.currency}:${token.issuer}`;
}

/** Parse `CUR:rIssuer,CUR:rIssuer`. Null when malformed or over the limit. Duplicates are dropped. */
export function parsePriceTokens(raw: string | null, native = 'XRP'): PriceToken[] | null {
  if (!raw) return null;
  const parts = raw.split(',');
  if (parts.length > MAX_TOKENS) return null;
  const seen = new Set<string>();
  const out: PriceToken[] = [];
  for (const part of parts) {
    const [currency, issuer, extra] = part.split(':');
    if (extra !== undefined || !currency || !issuer) return null;
    if (!CURRENCY_WIRE.test(currency) || !CLASSIC_ISSUER.test(issuer)) return null;
    if (currency.toUpperCase() === native) return null;
    const token = { currency: currency.length === 40 ? currency.toUpperCase() : currency, issuer };
    const key = tokenKey(token);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(token);
  }
  return out.length ? out : null;
}

/** Marks the native asset inside parsed amounts (it arrives as a bare drops string). */
const NATIVE = '\u0000native';

interface Amount {
  currency: string;
  value: number;
}

function amount(raw: unknown): Amount | null {
  if (typeof raw === 'string') {
    const drops = Number(raw);
    return Number.isFinite(drops) ? { currency: NATIVE, value: drops / 1_000_000 } : null;
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as { currency?: unknown; value?: unknown };
    const value = Number(obj.value);
    if (typeof obj.currency === 'string' && Number.isFinite(value)) return { currency: obj.currency, value };
  }
  return null;
}

interface OfferLike {
  TakerGets?: unknown;
  TakerPays?: unknown;
  taker_gets_funded?: unknown;
  taker_pays_funded?: unknown;
}

function sides(offer: OfferLike): { gets: Amount | null; pays: Amount | null } {
  return { gets: amount(offer.taker_gets_funded ?? offer.TakerGets), pays: amount(offer.taker_pays_funded ?? offer.TakerPays) };
}

/** `quote` is a currency code, or null for the native asset. */
function quoteCode(quote: string | null): string {
  return quote ?? NATIVE;
}

/**
 * Quote units per token from the two order books. `payQuote`: the taker pays the quote and gets the token (asks).
 * `payToken`: the taker pays the token and gets the quote (bids). Both sides make the mid; otherwise the bid, then the ask.
 */
export function midFromOffers(payQuote: readonly OfferLike[], payToken: readonly OfferLike[], currency: string, quote: string | null = null): number | null {
  const { bid, ask } = bookTouch(payQuote, payToken, currency, quote);
  const mid = ask != null && bid != null ? (ask + bid) / 2 : (bid ?? ask);
  return mid != null && Number.isFinite(mid) && mid > 0 ? mid : null;
}

/** Best bid and best ask, in quote units per token. Spent offers (a price of 0) are skipped. */
export function bookTouch(payQuote: readonly OfferLike[], payToken: readonly OfferLike[], currency: string, quote: string | null = null): { bid: number | null; ask: number | null } {
  const q = quoteCode(quote);
  let ask: number | null = null;
  for (const offer of payQuote) {
    const { gets, pays } = sides(offer);
    if (!gets || !pays || gets.currency !== currency || pays.currency !== q || !(gets.value > 0)) continue;
    const px = pays.value / gets.value;
    // A fully spent offer can still be listed with a funded amount of ~0; it gives a price of 0.
    if (!(px > 0) || !Number.isFinite(px)) continue;
    if (ask == null || px < ask) ask = px;
  }
  let bid: number | null = null;
  for (const offer of payToken) {
    const { gets, pays } = sides(offer);
    if (!gets || !pays || gets.currency !== q || pays.currency !== currency || !(pays.value > 0)) continue;
    const px = gets.value / pays.value;
    if (!(px > 0) || !Number.isFinite(px)) continue;
    if (bid == null || px > bid) bid = px;
  }
  return { bid, ask };
}

/** Above this ask/bid ratio the book mid says little about what the token sells for. */
export const WIDE_SPREAD = 1.1;

/**
 * The price one token is marked at. A tight book: the mid. A wide book: the AMM price, kept between bid and ask;
 * with no AMM, the bid (what a sale gets). One side only: that side, as before.
 */
export function markFromTouch(touch: { bid: number | null; ask: number | null }, amm: number | null): number | null {
  const { bid, ask } = touch;
  let px: number | null;
  if (bid != null && ask != null) {
    if (ask / bid <= WIDE_SPREAD) px = (bid + ask) / 2;
    else if (amm != null && amm > 0 && Number.isFinite(amm)) px = Math.min(ask, Math.max(bid, amm));
    else px = bid;
  } else {
    px = bid ?? ask;
  }
  return px != null && Number.isFinite(px) && px > 0 ? px : null;
}

/** Quote units per token from an `amm_info` result for the pair (token, quote). */
export function spotFromAmm(info: LedgerResult, currency: string, quote: string | null = null): number | null {
  const q = quoteCode(quote);
  const amm = info.amm as { amount?: unknown; amount2?: unknown } | undefined;
  const a = amount(amm?.amount);
  const b = amount(amm?.amount2);
  if (!a || !b) return null;
  const quoteSide = a.currency === q ? a : b.currency === q ? b : null;
  const tokenSide = a.currency === currency ? a : b.currency === currency ? b : null;
  if (!quoteSide || !tokenSide || !(tokenSide.value > 0) || !(quoteSide.value > 0)) return null;
  const px = quoteSide.value / tokenSide.value;
  return Number.isFinite(px) && px > 0 ? px : null;
}

function assetOf(token: PriceToken): Record<string, string> {
  return { currency: token.currency, issuer: token.issuer };
}

/** Quote units per token against `quote` (a token, or null for the native asset): book mid, then the AMM where one exists. */
async function priceAgainst(token: PriceToken, quote: PriceToken | null, net: PriceNetwork, rpc: PriceRpc): Promise<number | null> {
  const quoteAsset: Record<string, string> = quote ? assetOf(quote) : { currency: net.native };
  const offers = async (params: Record<string, unknown>): Promise<OfferLike[]> => {
    const result = await rpc('book_offers', { ...params, limit: 20, ledger_index: 'validated' });
    return Array.isArray(result.offers) ? (result.offers as OfferLike[]) : [];
  };
  const [payQuote, payToken] = await Promise.all([
    offers({ taker_gets: assetOf(token), taker_pays: quoteAsset }),
    offers({ taker_gets: quoteAsset, taker_pays: assetOf(token) }),
  ]);
  const touch = bookTouch(payQuote, payToken, token.currency, quote ? quote.currency : null);
  const ammSpot = async (): Promise<number | null> => {
    const info = await rpc('amm_info', { asset: assetOf(token), asset2: quoteAsset, ledger_index: 'validated' });
    return spotFromAmm(info, token.currency, quote ? quote.currency : null);
  };
  const wide = touch.bid != null && touch.ask != null && touch.ask / touch.bid > WIDE_SPREAD;
  if (wide && net.amm) {
    let spot: number | null = null;
    try {
      spot = await ammSpot();
    } catch {
      spot = null;
    }
    return markFromTouch(touch, spot);
  }
  const mid = markFromTouch(touch, null);
  if (mid != null || !net.amm) return mid;
  return ammSpot();
}

export class BudgetExceeded extends Error {}

export interface PriceAnswer {
  /** Native units per token. Null: no direct book or AMM and no route through the bridge token. */
  prices: Record<string, number | null>;
  /** Not looked at (budget or upstream trouble). The browser should price these itself. */
  skipped: string[];
}

/**
 * Price the tokens a few at a time: direct against the native asset first, then through the bridge token
 * (RLUSD on XRPL, EVR on Xahau) for tokens with no direct market. A token whose lookup cannot finish is skipped, never null.
 */
export async function priceTokens(tokens: readonly PriceToken[], rpc: PriceRpc, net: PriceNetwork = PRICE_NETWORKS.xrpl): Promise<PriceAnswer> {
  const prices: Record<string, number | null> = {};
  const skipped: string[] = [];
  let bridgeNative: Promise<number | null> | null = null;
  const bridgePrice = (): Promise<number | null> => {
    bridgeNative ??= priceAgainst(net.bridge, null, net, rpc);
    return bridgeNative;
  };
  const priceOne = async (token: PriceToken): Promise<number | null> => {
    const direct = await priceAgainst(token, null, net, rpc);
    if (direct != null) return direct;
    if (token.currency === net.bridge.currency && token.issuer === net.bridge.issuer) return null;
    const base = await bridgePrice();
    if (base == null) return null;
    const via = await priceAgainst(token, net.bridge, net, rpc);
    return via != null ? via * base : null;
  };
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < tokens.length) {
      const token = tokens[next++]!;
      const key = tokenKey(token);
      try {
        prices[key] = await priceOne(token);
      } catch {
        skipped.push(key);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tokens.length) }, worker));
  return { prices, skipped };
}

/* ---------- Workers Paid: recently used tokens, a priced snapshot in KV, and a cron that keeps it fresh ---------- */

/** Minimal KV surface, so tests can pass a plain object. */
export interface PriceKv {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

/** Tokens nobody asked about for this long are no longer priced in the background. */
export const SEEN_KEEP_MS = 7 * 86_400_000;
/** A token already on the list is only written again after this long, to keep KV writes low. */
export const SEEN_REFRESH_MS = 6 * 3_600_000;
/** A snapshot older than this is not trusted; the route prices live instead. */
export const SNAPSHOT_FRESH_MS = 3 * 60_000;
/** Most tokens the cron prices per network and run (up to five upstream calls each; two networks share 1000 per run). */
export const CRON_MAX_TOKENS = 90;

export interface Snapshot {
  updatedAt: string;
  /** XRP per token; null means checked and no book or AMM. */
  prices: Record<string, number | null>;
}

type SeenMap = Record<string, number>;

async function readSeen(kv: PriceKv, net: PriceNetwork, now: number): Promise<SeenMap> {
  try {
    const raw = await kv.get(net.seenKey);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: SeenMap = {};
    for (const [key, at] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof at === 'number' && now - at < SEEN_KEEP_MS && tokenFromKey(key, net) !== null) out[key] = at;
    }
    return out;
  } catch {
    return {};
  }
}

/** Remember that these tokens were asked for. Writes only when something is new or getting old. */
export async function noteSeen(kv: PriceKv, tokens: readonly PriceToken[], net: PriceNetwork = PRICE_NETWORKS.xrpl, now = Date.now()): Promise<void> {
  const seen = await readSeen(kv, net, now);
  let dirty = false;
  for (const token of tokens) {
    const key = tokenKey(token);
    const at = seen[key];
    if (at === undefined || now - at > SEEN_REFRESH_MS) {
      seen[key] = now;
      dirty = true;
    }
  }
  if (!dirty) return;
  const newest = Object.entries(seen)
    .sort((a, b) => b[1] - a[1])
    .slice(0, CRON_MAX_TOKENS * 4);
  await kv.put(net.seenKey, JSON.stringify(Object.fromEntries(newest)), { expirationTtl: Math.ceil(SEEN_KEEP_MS / 1000) + 3600 });
}

export async function readSnapshot(kv: PriceKv, net: PriceNetwork = PRICE_NETWORKS.xrpl): Promise<Snapshot | null> {
  try {
    const raw = await kv.get(net.snapshotKey);
    const parsed = raw ? (JSON.parse(raw) as Partial<Snapshot>) : null;
    if (!parsed || typeof parsed.updatedAt !== 'string' || !parsed.prices || typeof parsed.prices !== 'object') return null;
    return { updatedAt: parsed.updatedAt, prices: parsed.prices };
  } catch {
    return null;
  }
}

export function snapshotFresh(snapshot: Snapshot | null, now = Date.now()): snapshot is Snapshot {
  if (!snapshot) return false;
  const at = Date.parse(snapshot.updatedAt);
  return Number.isFinite(at) && now - at >= 0 && now - at < SNAPSHOT_FRESH_MS;
}

function tokenFromKey(key: string, net: PriceNetwork): PriceToken | null {
  const parsed = parsePriceTokens(key, net.native);
  return parsed && parsed.length === 1 ? parsed[0]! : null;
}

/** Price every recently used token and store the result. Tokens that could not be looked at are left out, not set to null. */
export async function runPriceCron(kv: PriceKv, rpc: PriceRpc, net: PriceNetwork = PRICE_NETWORKS.xrpl, now = Date.now()): Promise<{ priced: number; skipped: number }> {
  const seen = await readSeen(kv, net, now);
  const tokens = Object.entries(seen)
    .sort((a, b) => b[1] - a[1])
    .slice(0, CRON_MAX_TOKENS)
    .map(([key]) => tokenFromKey(key, net))
    .filter((token): token is PriceToken => token !== null);
  if (!tokens.length) return { priced: 0, skipped: 0 };
  const answer = await priceTokens(tokens, rpc, net);
  const snapshot: Snapshot = { updatedAt: new Date(now).toISOString(), prices: answer.prices };
  await kv.put(net.snapshotKey, JSON.stringify(snapshot), { expirationTtl: 3600 });
  return { priced: Object.keys(answer.prices).length, skipped: answer.skipped.length };
}
