// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * GET /api/quotes?ids=<pair id>,<pair id>,...
 * -> { quotes: { [id]: { last, change24hPct } }, ledger: { xrpl?: n, xahau?: n } }
 *
 * Answers are kept in the Cloudflare cache for 60 s per pair, so repeated opens of Tokeny are served
 * from the edge without touching the public ledger nodes.
 */

import { batchQuotes, parseIds, parseQuoteId, publicRpc, validatedIndex, type Quote, type QuoteLedger, type RpcFn } from '../_lib/quotes';

const PAIR_TTL_S = 60;
const LEDGER_TTL_S = 4;

interface Ctx {
  request: Request;
  waitUntil(promise: Promise<unknown>): void;
}

function json(body: unknown, status = 200, maxAge = 0): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': maxAge > 0 ? `public, max-age=${maxAge}` : 'no-store',
      'access-control-allow-origin': '*',
    },
  });
}

function cacheKey(origin: string, kind: string, id: string): Request {
  return new Request(`${origin}/api/quotes/__cache/${kind}/${encodeURIComponent(id)}`, { method: 'GET' });
}

export async function onRequestGet(ctx: Ctx): Promise<Response> {
  const url = new URL(ctx.request.url);
  const ids = parseIds(url.searchParams.get('ids'));
  if (!ids.length) return json({ error: 'ids required' }, 400);
  const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  const quotes: Record<string, Quote> = {};
  const missing: string[] = [];
  if (cache) {
    await Promise.all(
      ids.map(async (id) => {
        try {
          const hit = await cache.match(cacheKey(url.origin, 'pair', id));
          if (hit) quotes[id] = (await hit.json()) as Quote;
          else missing.push(id);
        } catch {
          missing.push(id);
        }
      }),
    );
  } else {
    missing.push(...ids);
  }

  const base = publicRpc();
  const ledgerIdx: Partial<Record<QuoteLedger, number>> = {};
  const rpc: RpcFn = async (ledger, method, params) => {
    if (method === 'ledger' && params.ledger_index === 'validated') {
      if (cache) {
        const hit = await cache.match(cacheKey(url.origin, 'ledger', ledger)).catch(() => undefined);
        if (hit) {
          const idx = Number(((await hit.json()) as { index?: number }).index);
          if (Number.isFinite(idx)) {
            ledgerIdx[ledger] = idx;
            return { ledger: { ledger_index: idx } };
          }
        }
      }
      const result = await base(ledger, method, params);
      const l = (result.ledger ?? result) as { ledger_index?: string | number };
      const idx = Number(l.ledger_index);
      if (Number.isFinite(idx)) {
        ledgerIdx[ledger] = idx;
        if (cache) {
          ctx.waitUntil(
            cache.put(cacheKey(url.origin, 'ledger', ledger), new Response(JSON.stringify({ index: idx }), { headers: { 'cache-control': `max-age=${LEDGER_TTL_S}` } })).catch(() => undefined),
          );
        }
      }
      return result;
    }
    return base(ledger, method, params);
  };

  if (missing.length) {
    const fresh = await batchQuotes(missing, rpc);
    for (const id of missing) {
      const q = fresh[id] ?? { last: null, change24hPct: null };
      quotes[id] = q;
      // Cache only priced pairs that the endpoint understands, so a transient node failure is retried next time.
      if (cache && q.last != null && parseQuoteId(id)) {
        ctx.waitUntil(
          cache.put(cacheKey(url.origin, 'pair', id), new Response(JSON.stringify(q), { headers: { 'content-type': 'application/json', 'cache-control': `max-age=${PAIR_TTL_S}` } })).catch(() => undefined),
        );
      }
    }
  }
  // Make sure ledger indexes are reported even when every pair came from the cache.
  if (!Object.keys(ledgerIdx).length) {
    const ledgers = new Set<QuoteLedger>();
    for (const id of ids) {
      const s = parseQuoteId(id);
      if (s) ledgers.add(s.ledger);
    }
    await Promise.all([...ledgers].map(async (l) => {
      try {
        ledgerIdx[l] = await validatedIndex(rpc, l);
      } catch {
        /* omitted */
      }
    }));
  }
  return json({ quotes, ledger: ledgerIdx, cached: ids.length - missing.length }, 200, 15);
}

export async function onRequestOptions(): Promise<Response> {
  return new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, OPTIONS' } });
}
