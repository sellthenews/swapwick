// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { getStocksProxyUrl } from '../config';
import { XAHAU_DEFAULT_PAIR, decodeXrplCurrency, type DexPairRef } from '../sources/ledger-tokens';
import { registerXahauPoolReceiptIssuers } from './swap-market';
import {
  PROTOCOL_X_AMM_POOLS,
  PROTOCOL_X_LENDING_POOLS,
  setDiscoveredProtocolXPools,
  xahauDirectRpc,
} from './xahau-defi';
import {
  buildXahauDiscovery,
  discoverXahauOnChain,
  type XahauDiscoveryPayload,
  type XahauSide,
  type XahauTokenWarning,
} from './xahau-discovery';

export interface XahauTokenInfo {
  currency: string;
  issuer: string;
  name: string | null;
  icon: string | null;
  holders: number;
  trustlines: number;
  verified: boolean;
  blackholed: boolean;
  volume30d?: number;
  exchanges30d?: number;
  warning?: XahauTokenWarning;
  unverified?: boolean;
}

interface PairRow {
  base: XahauSide;
  quote: XahauSide;
  volume30d: number;
  last: number | null;
  warning?: XahauTokenWarning;
}

interface CacheEntry {
  at: number;
  pairs: DexPairRef[];
  tokens: Map<string, XahauTokenInfo>;
  defaultPair: DexPairRef | null;
}

let cache: CacheEntry | null = null;
let inflight: Promise<DexPairRef[]> | null = null;

const TTL_MS = 15 * 60_000;
const STORAGE_KEY = 'swapwick:xahau-discovery:v1';
const STORAGE_TTL_MS = 30 * 60_000;
const XAHAU_TICKERS_URL = 'https://data.xahau.network/v1/iou/ticker_data/all?interval=30d';

function sideId(side: XahauSide): string {
  return side.issuer ? `${side.currency}.${side.issuer}` : side.currency;
}

/** Book pair id; both sides may be issued tokens: `book:xahau:BASE[.issuer]:QUOTE[.issuer]`. */
export function bookPairFromSides(networkId: string, base: XahauSide, quote: XahauSide): DexPairRef {
  const b = decodeXrplCurrency(base.currency);
  const q = decodeXrplCurrency(quote.currency);
  return {
    id: `book:${networkId}:${sideId(base)}:${sideId(quote)}`,
    networkId,
    kind: 'book',
    label: `${b}/${q}`,
    base: base.currency,
    quote: quote.currency,
    native: quote.issuer ? `${quote.currency}.${quote.issuer}` : `${base.currency}/${quote.currency}`,
    baseIssuer: base.issuer ?? undefined,
    quoteIssuer: quote.issuer ?? undefined,
  };
}

function applyPayload(payload: XahauDiscoveryPayload): CacheEntry {
  const pairs = (payload.pairs ?? []).map((row) => bookPairFromSides('xahau', row.base, row.quote));
  const tokens = new Map<string, XahauTokenInfo>(
    (payload.tokens ?? []).map((t) => [`${t.currency}.${t.issuer}`, t]),
  );
  const defaultPair = payload.defaultPair ? bookPairFromSides('xahau', payload.defaultPair.base, payload.defaultPair.quote) : null;
  if (payload.ammPools?.length || payload.lendingPools?.length) {
    setDiscoveredProtocolXPools(payload.ammPools ?? [], payload.lendingPools ?? []);
    registerXahauPoolReceiptIssuers([
      ...(payload.ammPools ?? []).map((p) => p.poolAccount),
      ...(payload.lendingPools ?? []).map((p) => p.poolAccount),
    ]);
  }
  const entry: CacheEntry = { at: payload.updatedAt || Date.now(), pairs, tokens, defaultPair };
  cache = entry;
  return entry;
}

function readStoredPayload(): XahauDiscoveryPayload | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as XahauDiscoveryPayload;
    if (!parsed || typeof parsed.updatedAt !== 'number') return null;
    if (Date.now() - parsed.updatedAt > STORAGE_TTL_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeStoredPayload(payload: XahauDiscoveryPayload): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* ignore storage quota errors */
  }
}

export function xahauTokenInfo(currency: string, issuer?: string): XahauTokenInfo | undefined {
  if (!issuer) return undefined;
  return cache?.tokens.get(`${currency}.${issuer}`);
}

export function getDiscoveredXahauTokens(): XahauTokenInfo[] {
  if (!cache) return [];
  return [...cache.tokens.values()];
}

export function getXahauDefaultPair(): DexPairRef {
  return cache?.defaultPair ?? XAHAU_DEFAULT_PAIR;
}

async function fetchPagesDiscovery(): Promise<XahauDiscoveryPayload | null> {
  if (typeof location === 'undefined' || !/^https?:$/i.test(location.protocol)) return null;
  try {
    const res = await fetch('/api/xahau-discovery', {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') ?? '';
    if (!ct.includes('json')) return null;
    const body = (await res.json()) as XahauDiscoveryPayload;
    if (!body || !Array.isArray(body.pairs)) return null;
    return body;
  } catch {
    return null;
  }
}

async function fetchDirectClientDiscovery(): Promise<XahauDiscoveryPayload | null> {
  try {
    const tickerRes = await fetch(XAHAU_TICKERS_URL, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8_000),
    }).catch(() => null);
    const tickers = tickerRes && tickerRes.ok ? ((await tickerRes.json()) as Array<Record<string, unknown>>) : [];
    const candidateSet = new Set<string>([
      ...PROTOCOL_X_AMM_POOLS.map((p) => p.poolAccount),
      ...PROTOCOL_X_LENDING_POOLS.map((p) => p.poolAccount),
    ]);
    for (const row of tickers) {
      for (const side of [row.base, row.counter]) {
        if (typeof side === 'string' && side.includes('_')) {
          candidateSet.add(side.slice(0, side.indexOf('_')));
        }
      }
    }
    const onChain = await discoverXahauOnChain(
      [...candidateSet].slice(0, 32),
      (method, params) => xahauDirectRpc(method, params),
      6,
    );
    return buildXahauDiscovery([], tickers, {
      frozenIssuers: onChain.frozenIssuers,
      ammPools: onChain.ammPools,
      lendingPools: onChain.lendingPools,
      updatedAt: Date.now(),
    });
  } catch {
    return null;
  }
}

/** Every discovered Xahau pair (ranked by DEX volume and holders; warned tokens sink to the bottom). */
export async function loadXahauPairs(): Promise<DexPairRef[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.pairs;
  if (!cache) {
    const stored = readStoredPayload();
    if (stored) {
      applyPayload(stored);
      if (Date.now() - stored.updatedAt < TTL_MS) return cache!.pairs;
    }
  }
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      // 1. Test-site Cloudflare Pages Function (/api/xahau-discovery)
      const fromPages = await fetchPagesDiscovery();
      if (fromPages && (fromPages.pairs.length > 0 || fromPages.ammPools.length > 0)) {
        writeStoredPayload(fromPages);
        return applyPayload(fromPages).pairs;
      }

      // 2. Worker endpoint when configured (production path)
      const base = getStocksProxyUrl();
      if (base) {
        try {
          const res = await fetch(`${base}/dex/xahau/pairs`, { headers: { Accept: 'application/json' } });
          if (res.ok) {
            const body = (await res.json()) as { pairs?: PairRow[]; tokens?: XahauTokenInfo[] };
            const pairs = (body.pairs ?? []).map((row) => bookPairFromSides('xahau', row.base, row.quote));
            const tokens = new Map((body.tokens ?? []).map((t) => [`${t.currency}.${t.issuer}`, t]));
            cache = { at: Date.now(), pairs, tokens, defaultPair: pairs[0] ?? null };
            return pairs;
          }
        } catch {
          /* fall through to direct browser discovery */
        }
      }

      // 3. Direct browser fallback (data.xahau.network + public Xahau JSON-RPC)
      const direct = await fetchDirectClientDiscovery();
      if (direct && (direct.pairs.length > 0 || direct.ammPools.length > 0)) {
        writeStoredPayload(direct);
        return applyPayload(direct).pairs;
      }

      return cache?.pairs ?? [];
    } catch {
      return cache?.pairs ?? [];
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}
