// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Batch quotes for the Tokeny list, computed on the server (Cloudflare Pages Function `/api/quotes`).
 *
 * One request from the phone prices every visible row, with the 24 h change, using the same rules as
 * the in-browser ticker (src/sources/dex.ts fetchTicker):
 *  - price = order book mark (mid when the spread is tight, AMM spot kept between bid and ask when wide,
 *    bid when one side only), AMM spot for an AMM pair whose book cannot be read;
 *  - 24 h change compares the mark with the book mid 21 600 ledgers earlier; none when either book is wide.
 * Prices are in the pair's display orientation (XRP/RLUSD and XRP/USDC: stablecoin per XRP).
 */

export type QuoteLedger = 'xrpl' | 'xahau';

export interface QuoteSpec {
  id: string;
  ledger: QuoteLedger;
  kind: 'amm' | 'book' | 'gt';
  base: string;
  baseIssuer?: string;
  quote: string;
  quoteIssuer?: string;
  account?: string;
}

export interface Quote {
  last: number | null;
  change24hPct: number | null;
}

export const RLUSD_AMM = 'rhWTXC2m2gGGA9WozUaoMm6kLAVPb1tcS3';
const RLUSD_ISSUER = 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De';
const GATEHUB = 'rhub8VRN55s94qWKDv6jmDy1pUykJzF3wq';
export const LEDGERS_PER_DAY = 21_600;
export const WIDE_SPREAD = 1.1;
export const MAX_IDS = 8;

// xrplcluster.com rate-limits requests from Cloudflare's shared addresses (slowDown, units quota), so it is last.
// s1/s2.ripple.com listen on port 51234, which Workers fetch does not use; they are left out.
const NODES: Record<QuoteLedger, string[]> = {
  xrpl: ['https://honeycluster.io/', 'https://xrpl.ws/', 'https://xrplcluster.com/'],
  xahau: ['https://xahau.network/'],
};
const NATIVE: Record<QuoteLedger, string> = { xrpl: 'XRP', xahau: 'XAH' };
const CALL_TIMEOUT_MS = 4_500;

type Amount = string | { currency?: string; issuer?: string; value?: string };
interface Offer {
  TakerGets?: Amount;
  TakerPays?: Amount;
  taker_gets_funded?: Amount;
  taker_pays_funded?: Amount;
}

export function encodeCurrency(code: string): string {
  const trimmed = code.trim();
  if (/^[0-9A-Fa-f]{40}$/.test(trimmed)) return trimmed.toUpperCase();
  if (/^[A-Za-z0-9]{3}$/.test(trimmed)) return trimmed.toUpperCase();
  const bytes = new TextEncoder().encode(trimmed);
  if (!bytes.length || bytes.length > 20) return trimmed;
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0');
  return (hex + '00'.repeat(20 - bytes.length)).toUpperCase();
}

export function decodeCurrency(code: string): string {
  if (/^[0-9A-Fa-f]{40}$/.test(code)) {
    const bytes: number[] = [];
    for (let i = 0; i < code.length; i += 2) {
      const n = Number.parseInt(code.slice(i, i + 2), 16);
      if (n) bytes.push(n);
    }
    const text = String.fromCharCode(...bytes);
    if (text && /^[A-Za-z0-9]{1,20}$/.test(text)) return text;
  }
  return code;
}

function parseGtAddress(address: string): { currency: string; issuer: string; quote: string } | null {
  const split = address.lastIndexOf('_');
  if (split <= 0 || split === address.length - 1) return null;
  const quote = address.slice(split + 1);
  const left = address.slice(0, split);
  const dot = left.indexOf('.');
  if (dot <= 0) return null;
  const issuer = left.slice(dot + 1);
  if (!/^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(issuer)) return null;
  return { currency: decodeCurrency(left.slice(0, dot)), issuer, quote };
}

/** Pair id -> what to price, or null when the id is not a ledger pair this endpoint prices. */
export function parseQuoteId(id: string): QuoteSpec | null {
  if (!id || id.length > 160) return null;
  const amm = /^amm:(xrpl|xahau):([a-zA-Z0-9]{20,64})$/.exec(id);
  if (amm) {
    const ledger = amm[1] as QuoteLedger;
    // Only the XRP/RLUSD pool is listed as an AMM pair; its chart is XRP priced in RLUSD.
    if (ledger !== 'xrpl' || amm[2] !== RLUSD_AMM) return null;
    return { id, ledger, kind: 'amm', base: 'XRP', quote: 'RLUSD', quoteIssuer: RLUSD_ISSUER, account: amm[2] };
  }
  const gt = /^gt:(xrpl|xahau):([a-zA-Z0-9._-]+)(?::(inv))?$/.exec(id);
  if (gt) {
    const ledger = gt[1] as QuoteLedger;
    const parsed = parseGtAddress(gt[2]!);
    if (!parsed) return null;
    const invert = gt[3] === 'inv';
    return invert
      ? { id, ledger, kind: 'gt', base: parsed.quote, quote: parsed.currency, quoteIssuer: parsed.issuer }
      : { id, ledger, kind: 'gt', base: parsed.currency, baseIssuer: parsed.issuer, quote: parsed.quote };
  }
  const book = /^book:(xrpl|xahau):([A-Za-z0-9]+)(?:\.(r[a-zA-Z0-9]+))?:([A-Za-z0-9]+)(?:\.([a-zA-Z0-9]+))?$/.exec(id);
  if (book) {
    return {
      id,
      ledger: book[1] as QuoteLedger,
      kind: 'book',
      base: book[2]!,
      baseIssuer: book[3],
      quote: book[4]!,
      quoteIssuer: book[5],
    };
  }
  // Held tokens: `book:xrpl:CODE.issuer_XRP`.
  const held = /^book:(xrpl|xahau):([A-Za-z0-9]+)\.(r[a-zA-Z0-9]+)_(XRP|XAH)$/.exec(id);
  if (held) {
    return { id, ledger: held[1] as QuoteLedger, kind: 'book', base: decodeCurrency(held[2]!), baseIssuer: held[3], quote: held[4]! };
  }
  return null;
}

/** Xahau default XAH/USD (GateHub) is a book pair; kept here so curated ids parse the same way. */
export const XAHAU_GATEHUB = GATEHUB;

function spec(currency: string, issuer: string | undefined, native: string): Record<string, string> {
  if (currency === native || (currency === 'XRP' && native === 'XRP') || (currency === 'XAH' && native === 'XAH')) return { currency: native };
  const code = encodeCurrency(currency);
  if (!issuer) return { currency: code };
  return { currency: code, issuer };
}

function amountValue(amount: Amount | undefined, native: string): { currency: string; value: number } | null {
  if (amount == null) return null;
  if (typeof amount === 'string') {
    const drops = Number(amount);
    return Number.isFinite(drops) ? { currency: native, value: drops / 1_000_000 } : null;
  }
  const value = Number(amount.value);
  if (!Number.isFinite(value)) return null;
  return { currency: decodeCurrency(amount.currency ?? ''), value };
}

function offerPrice(offer: { TakerGets?: Amount; TakerPays?: Amount }, base: string, quote: string, native: string): number | null {
  const gets = amountValue(offer.TakerGets, native);
  const pays = amountValue(offer.TakerPays, native);
  if (!gets || !pays || !(gets.value > 0) || !(pays.value > 0)) return null;
  if (gets.currency === decodeCurrency(base) && pays.currency === decodeCurrency(quote)) return pays.value / gets.value;
  if (gets.currency === decodeCurrency(quote) && pays.currency === decodeCurrency(base)) return gets.value / pays.value;
  return null;
}

export interface Touch {
  bid: number | null;
  ask: number | null;
  mid: number | null;
}

export function touchFromOffers(asksOffers: Offer[], bidsOffers: Offer[], base: string, quote: string, native: string): Touch {
  const asks = asksOffers
    .map((o) => offerPrice({ TakerGets: o.taker_gets_funded ?? o.TakerGets, TakerPays: o.taker_pays_funded ?? o.TakerPays }, base, quote, native))
    .filter((n): n is number => n != null && n > 0);
  const bids = bidsOffers
    .map((o) => offerPrice({ TakerGets: o.taker_gets_funded ?? o.TakerGets, TakerPays: o.taker_pays_funded ?? o.TakerPays }, base, quote, native))
    .filter((n): n is number => n != null && n > 0);
  const bid = bids.length ? Math.max(...bids) : null;
  const ask = asks.length ? Math.min(...asks) : null;
  let mid: number | null;
  if (bid != null && ask != null && ask > 0) mid = (bid + ask) / 2;
  else mid = bid ?? ask;
  return { bid, ask, mid };
}

export function isWideBook(touch: { bid: number | null; ask: number | null }): boolean {
  return touch.bid != null && touch.ask != null && touch.ask / touch.bid > WIDE_SPREAD;
}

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

/** AMM spot as quote per base, from the pool reserves. */
export function ammSpot(amm: { amount?: Amount; amount2?: Amount } | undefined, base: string, native: string): number | null {
  if (!amm) return null;
  const a = amountValue(amm.amount, native);
  const b = amountValue(amm.amount2, native);
  if (!a || !b) return null;
  const baseCode = decodeCurrency(base);
  let px: number | null = null;
  if (a.currency === baseCode && a.value > 0) px = b.value / a.value;
  else if (b.currency === baseCode && b.value > 0) px = a.value / b.value;
  return px != null && Number.isFinite(px) && px > 0 ? px : null;
}

export type RpcFn = (ledger: QuoteLedger, method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>;

/** JSON-RPC with fast failover across public nodes. */
function isNodeLevelError(result: Record<string, unknown>): boolean {
  const code = String(result.error ?? '');
  const msg = String(result.error_message ?? '');
  return /tooBusy|slowDown|noNetwork|noCurrent|noClosed|invalidLgrNotFound|lgrNotFound|notSynced/i.test(code) || /rate limit|quota/i.test(msg);
}

/**
 * JSON-RPC with failover. A node that fails or answers with a node-level error (rate limit, busy) is
 * skipped for the rest of this invocation, so later calls do not spend subrequests on it again.
 */
export function publicRpc(fetchImpl: typeof fetch = fetch): RpcFn {
  const down = new Set<string>();
  return async (ledger, method, params) => {
    let lastErr: unknown = null;
    const nodes = NODES[ledger];
    const order = [...nodes.filter((n) => !down.has(n)), ...nodes.filter((n) => down.has(n))];
    for (const node of order) {
      try {
        const res = await fetchImpl(node, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ method, params: [params] }),
          signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { result?: Record<string, unknown> };
        const result = body.result;
        if (!result) throw new Error('no result');
        if (result.status === 'error') {
          if (isNodeLevelError(result)) {
            down.add(node);
            lastErr = new Error(String(result.error ?? 'node error'));
            continue;
          }
          // Ledger errors such as actNotFound are answers, not node failures.
          return result;
        }
        return result;
      } catch (err) {
        lastErr = err;
        down.add(node);
      }
    }
    throw lastErr ?? new Error('RPC unavailable');
  };
}

async function bookTouch(rpc: RpcFn, s: QuoteSpec, ledgerIndex: number | 'validated'): Promise<Touch> {
  const native = NATIVE[s.ledger];
  const base = spec(s.base, s.baseIssuer, native);
  const quote = spec(s.quote, s.quoteIssuer, native);
  const [asks, bids] = await Promise.all([
    rpc(s.ledger, 'book_offers', { taker_gets: base, taker_pays: quote, limit: 20, ledger_index: ledgerIndex }),
    rpc(s.ledger, 'book_offers', { taker_gets: quote, taker_pays: base, limit: 20, ledger_index: ledgerIndex }),
  ]);
  return touchFromOffers((asks.offers as Offer[]) ?? [], (bids.offers as Offer[]) ?? [], s.base, s.quote, native);
}

async function ammPrice(rpc: RpcFn, s: QuoteSpec): Promise<{ spot: number | null; raw: number | null }> {
  const native = NATIVE[s.ledger];
  try {
    const params: Record<string, unknown> = s.kind === 'amm' && s.account
      ? { amm_account: s.account, ledger_index: 'validated' }
      : { asset: spec(s.base, s.baseIssuer, native), asset2: spec(s.quote, s.quoteIssuer, native), ledger_index: 'validated' };
    const info = await rpc(s.ledger, 'amm_info', params);
    const amm = info.amm as { amount?: Amount; amount2?: Amount } | undefined;
    const spot = ammSpot(amm, s.base, native);
    let raw: number | null = null;
    if (amm) {
      const a = amountValue(amm.amount, native);
      const b = amountValue(amm.amount2, native);
      if (a && b && a.value > 0) raw = b.value / a.value;
    }
    return { spot, raw: raw != null && Number.isFinite(raw) ? raw : null };
  } catch {
    return { spot: null, raw: null };
  }
}

export async function validatedIndex(rpc: RpcFn, ledger: QuoteLedger): Promise<number> {
  const result = await rpc(ledger, 'ledger', { ledger_index: 'validated' });
  const l = (result.ledger ?? result) as { ledger_index?: string | number };
  const index = Number(l.ledger_index);
  if (!Number.isFinite(index)) throw new Error('no validated ledger');
  return index;
}

/** Same decision tree as fetchTicker for XRPL/Xahau pairs. `oldIndex` is the validated index 24 h earlier (per ledger). */
export async function quoteFor(rpc: RpcFn, s: QuoteSpec, oldIndex: Promise<number | null>): Promise<Quote> {
  const bookPair: QuoteSpec = s.kind === 'gt' ? { ...s, kind: 'book' } : s;
  let last: number | null = null;
  let ammRaw: Promise<{ spot: number | null; raw: number | null }> | null = null;
  if (bookPair.kind === 'amm' && bookPair.account) {
    ammRaw = ammPrice(rpc, bookPair);
  }
  let touch: Touch = { bid: null, ask: null, mid: null };
  const touchP = bookTouch(rpc, bookPair, 'validated').catch(() => null);
  if (ammRaw) {
    const a = await ammRaw;
    if (a.raw != null) last = a.raw;
  }
  const t = await touchP;
  if (t) touch = t;
  const wide = isWideBook(touch);
  let ammSpotNow: number | null = null;
  if (wide && last == null && s.ledger === 'xrpl') {
    ammSpotNow = (await ammPrice(rpc, bookPair)).spot;
  }
  const marked = markFromTouch(touch, wide ? (last ?? ammSpotNow) : null);
  if (marked != null) last = marked;
  if (last == null) return { last: null, change24hPct: null };
  let change24hPct: number | null = null;
  if (!wide) {
    try {
      const old = await oldIndex;
      if (old != null) {
        const prev = await bookTouch(rpc, bookPair, Math.max(1, old - LEDGERS_PER_DAY));
        if (prev.mid != null && prev.mid > 0 && !isWideBook({ bid: prev.bid, ask: prev.ask })) change24hPct = ((last - prev.mid) / prev.mid) * 100;
      }
    } catch {
      change24hPct = null;
    }
  }
  return { last, change24hPct };
}

export function parseIds(raw: string | null): string[] {
  if (!raw) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(',')) {
    const id = part.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_IDS) break;
  }
  return out;
}

/** Prices all ids; the validated ledger is read once per ledger, not once per pair. */
export async function batchQuotes(ids: string[], rpc: RpcFn): Promise<Record<string, Quote>> {
  const specs = ids.map((id) => ({ id, spec: parseQuoteId(id) }));
  const ledgers = new Set<QuoteLedger>();
  for (const { spec: s } of specs) if (s) ledgers.add(s.ledger);
  const oldIndex = new Map<QuoteLedger, Promise<number | null>>();
  for (const ledger of ledgers) oldIndex.set(ledger, validatedIndex(rpc, ledger).catch(() => null));
  const out: Record<string, Quote> = {};
  await Promise.all(
    specs.map(async ({ id, spec: s }) => {
      if (!s) {
        out[id] = { last: null, change24hPct: null };
        return;
      }
      try {
        out[id] = await quoteFor(rpc, s, oldIndex.get(s.ledger)!);
      } catch (err) {
        out[id] = { last: null, change24hPct: null };
      }
    }),
  );
  return out;
}
