
import {
  buildXahauDiscovery,
  discoverXahauOnChain,
  type XahauDiscoveredToken,
} from './xahau-discovery';
import { xahauDirectRpc } from './xahau-defi';
import { decodeXrplCurrency } from '../sources/ledger-tokens';

/**
 * Xahau picker badges only. Runs the existing discovery warning builder in the browser
 * and returns warning/unverified per token. It never feeds the token list, pairs,
 * default pair or quotes, and it does not use the swapwick:xahau-discovery cache.
 */
export interface XahauBadge {
  warning?: 'frozen' | 'liquidity' | 'lookalike';
  unverified: boolean;
}

// Same-origin production token list (the Worker builds it from xahauindex.dev). xahauindex.dev itself is
// not allowed by the production Content-Security-Policy, and this list is already what the picker shows.
const INDEX_URL = '/api/dex/xahau/pairs';
const TICKERS_URL = 'https://data.xahau.network/v1/iou/ticker_data/all?interval=30d';
const MAX_CANDIDATES = 38;
const TTL_MS = 15 * 60_000;

let badges: Map<string, XahauBadge> | null = null;
let badgesAt = 0;
let inflight: Promise<Map<string, XahauBadge>> | null = null;

export function xahauBadgeKey(currency: string, issuer: string): string {
  return decodeXrplCurrency(currency).toUpperCase() + '.' + issuer;
}

export function badgesFromDiscovered(tokens: ReadonlyArray<Pick<XahauDiscoveredToken, 'currency' | 'issuer' | 'warning' | 'unverified'>>): Map<string, XahauBadge> {
  const out = new Map<string, XahauBadge>();
  for (const t of tokens) {
    if (!t.warning && !t.unverified) continue;
    out.set(xahauBadgeKey(t.currency, t.issuer), { warning: t.warning, unverified: Boolean(t.unverified) });
  }
  return out;
}

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function compute(): Promise<Map<string, XahauBadge>> {
  const [indexBody, tickersBody] = await Promise.all([
    getJson<{ tokens?: Array<Record<string, unknown>> }>(INDEX_URL),
    getJson<Array<Record<string, unknown>>>(TICKERS_URL),
  ]);
  const indexTokens = Array.isArray(indexBody?.tokens) ? indexBody.tokens : [];
  const tickers = Array.isArray(tickersBody) ? tickersBody : [];
  if (!indexTokens.length && !tickers.length) throw new Error('xahau badge sources unavailable');
  const candidates = new Set<string>();
  for (const tok of indexTokens) {
    if (candidates.size >= MAX_CANDIDATES) break;
    if (typeof tok.issuer === 'string') candidates.add(tok.issuer);
  }
  for (const row of tickers) {
    if (candidates.size >= MAX_CANDIDATES) break;
    for (const side of [row.base, row.counter]) {
      if (candidates.size >= MAX_CANDIDATES) break;
      if (typeof side === 'string' && side.includes('_')) candidates.add(side.slice(0, side.indexOf('_')));
    }
  }
  const onChain = await discoverXahauOnChain([...candidates], (method, params) => xahauDirectRpc(method, params), 6);
  const payload = buildXahauDiscovery(indexTokens, tickers, {
    frozenIssuers: onChain.frozenIssuers,
    ammPools: onChain.ammPools,
    lendingPools: onChain.lendingPools,
    updatedAt: Date.now(),
  });
  return badgesFromDiscovered(payload.tokens ?? []);
}

/** Cached badge map; rejects if the public sources are unavailable (caller leaves rows as they are). */
export function loadXahauBadges(): Promise<Map<string, XahauBadge>> {
  if (badges && Date.now() - badgesAt < TTL_MS) return Promise.resolve(badges);
  if (inflight) return inflight;
  inflight = compute()
    .then((m) => {
      badges = m;
      badgesAt = Date.now();
      return m;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}
