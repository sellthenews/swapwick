// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * GET /api/xahau-discovery
 *
 * Test-site Pages Function (swapwick-dev only) that discovers Xahau tokens,
 * DEX pairs, issuer freeze status, and Protocol X AMM / Lending pools live
 * from public Xahau endpoints and caches the result at the Cloudflare edge
 * for 30 minutes.
 */

import {
  buildXahauDiscovery,
  discoverXahauOnChain,
  type XahauRpcFn,
} from '../../src/dex/xahau-discovery';

const CACHE_TTL_S = 1800;
const XAHAU_INDEX_URL = 'https://xahauindex.dev/v1/tokens?per_page=250&sort=trust_count&page=1';
const XAHAU_TICKERS_URL = 'https://data.xahau.network/v1/iou/ticker_data/all?interval=30d';
const XAHAU_RPC_URL = 'https://xahau.network/';

// Stay comfortably under Cloudflare's 50-subrequest limit per Pages Function invocation:
// 2 index/ticker fetches + up to 34 account_info + up to 8 gateway_balances <= 44 subrequests.
const MAX_CANDIDATE_ACCOUNTS = 38;

interface Ctx {
  request: Request;
  waitUntil(promise: Promise<unknown>): void;
}

function json(body: unknown, status = 200, maxAge = 0): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': maxAge > 0 ? `public, max-age=${maxAge}, stale-while-revalidate=3600` : 'no-store',
      'access-control-allow-origin': '*',
    },
  });
}

async function fetchJson<T>(url: string, timeoutMs = 8000): Promise<T | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const xahauRpc: XahauRpcFn = async <T = Record<string, unknown>>(
  method: string,
  params: Record<string, unknown>,
): Promise<T> => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch(XAHAU_RPC_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ method, params: [params] }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { result?: T };
    return (body.result ?? {}) as T;
  } finally {
    clearTimeout(timer);
  }
};

export async function onRequestGet(ctx: Ctx): Promise<Response> {
  const url = new URL(ctx.request.url);
  const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  const cacheReq = new Request(`${url.origin}/api/xahau-discovery/__cache/v1`, { method: 'GET' });

  if (cache && url.searchParams.get('fresh') !== '1') {
    const hit = await cache.match(cacheReq).catch(() => undefined);
    if (hit) return hit;
  }

  const [indexBody, tickersBody] = await Promise.all([
    fetchJson<{ data?: Array<Record<string, unknown>> }>(XAHAU_INDEX_URL),
    fetchJson<Array<Record<string, unknown>>>(XAHAU_TICKERS_URL),
  ]);

  const indexTokens = Array.isArray(indexBody?.data) ? indexBody.data : [];
  const tickers = Array.isArray(tickersBody) ? tickersBody : [];

  // Select top issuers by trust_count first (captures all Protocol X AMM & Lending pools + major tokens),
  // then fill remaining slots with any other actively traded issuers from 30d tickers.
  const candidateSet = new Set<string>();
  for (const tok of indexTokens) {
    if (candidateSet.size >= MAX_CANDIDATE_ACCOUNTS) break;
    if (typeof tok.issuer === 'string') candidateSet.add(tok.issuer);
  }
  for (const row of tickers) {
    if (candidateSet.size >= MAX_CANDIDATE_ACCOUNTS) break;
    for (const side of [row.base, row.counter]) {
      if (candidateSet.size >= MAX_CANDIDATE_ACCOUNTS) break;
      if (typeof side === 'string' && side.includes('_')) {
        candidateSet.add(side.slice(0, side.indexOf('_')));
      }
    }
  }
  const candidates = [...candidateSet].slice(0, MAX_CANDIDATE_ACCOUNTS);

  const onChain = await discoverXahauOnChain(candidates, xahauRpc, 8);
  const payload = buildXahauDiscovery(indexTokens, tickers, {
    frozenIssuers: onChain.frozenIssuers,
    ammPools: onChain.ammPools,
    lendingPools: onChain.lendingPools,
    updatedAt: Date.now(),
  });

  const resp = json(payload, 200, CACHE_TTL_S);
  if (cache && (payload.tokens.length > 0 || payload.ammPools.length > 0)) {
    ctx.waitUntil(cache.put(cacheReq, resp.clone()).catch(() => {}));
  }
  return resp;
}
