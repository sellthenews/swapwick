// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Swapwick proxy Worker for the XRPL and Xahau DEX.
 * DEX: allow-listed GeckoTerminal GET paths and official XRPL / Xahau JSON-RPC
 * methods. Client cookies or headers are never forwarded upstream.
 * Per-account data is private; cookies are HttpOnly and never forwarded.
 */

import type { Env } from './env';
import { tryHandleFeedback } from './feedback';
import {
  CG_ONCHAIN_BASE,
  allowBurst,
  buildXahauPairs,
  rankXrplTokens,
  readTokenLiquidity,
  type TokenLiquidity,
  type XrplTokenRow,
  beyondDemoHistory,
  geckoPolicy,
  ledgerTtl,
  reserveCredit,
  sha256Hex,
  stretchTtl,
} from './market';
import { XAHAU_NODES, XRPL_NODES } from '../src/config/ledger-nodes';
import { batchQuotes, parseIds, parseQuoteId, publicRpc, validatedIndex, type Quote, type QuoteLedger, type RpcFn } from '../functions/_lib/quotes';
import { BudgetExceeded, PRICE_NETWORKS, SUBREQUEST_BUDGET, noteSeen, parsePriceTokens, priceTokens, readSnapshot, runPriceCron, snapshotFresh, tokenKey, type PriceNetwork, type PriceRpc, type PriceToken } from './prices';
import { applyApiSecurityHeaders, applyPageSecurityHeaders, isFirstPartyHost, isFirstPartyRequest, originAllowed, unwrapSameOriginApi } from './security';

export interface CorsCtx {
  env?: Env;
  allowAuthorization: boolean;
}

const CACHE_TTL_S = 60;
const UA = 'Swapwick/0.2 (https://swapwick.com/)';
/** Per client IP and Worker isolate. A phone, a wallet and a chart together make dozens of RPC reads, and one office or reviewer IP is shared. */
const RATE_LIMIT = 240;
const RATE_WINDOW_MS = 60_000;

const hits = new Map<string, number[]>();

export function resetRateLimit(): void {
  hits.clear();
}

function clientKey(request: Request): string {
  return request.headers.get('CF-Connecting-IP') || 'local';
}

function rateLimited(request: Request, now = Date.now()): boolean {
  const key = clientKey(request);
  const recent = (hits.get(key) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  if (recent.length >= RATE_LIMIT) {
    hits.set(key, recent);
    return true;
  }
  recent.push(now);
  hits.set(key, recent);
  return false;
}

export interface WorkerRuntime {
  cache?: Cache;
  waitUntil?: (p: Promise<unknown>) => void;
  fetch?: typeof fetch;
}

function corsHeaders(origin: string | null, ctx?: CorsCtx): Headers {
  const headers = new Headers();
  if (origin && originAllowed(origin, ctx?.env)) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
    headers.set('Access-Control-Allow-Credentials', 'true');
    // Authorization is only for the cross-site workers.dev fallback. The same-site
    // /api route authenticates with the cookie and does not list that header.
    headers.set('Access-Control-Allow-Headers', ctx?.allowAuthorization ? 'Content-Type, Authorization' : 'Content-Type');
    headers.set('Access-Control-Max-Age', '86400');
    headers.set('Access-Control-Expose-Headers', 'X-Swapwick-Cache, X-Swapwick-Upstream, X-Swapwick-Fallback');
    headers.set('Vary', 'Origin');
  }
  return headers;
}

function applyCors(headers: Headers, origin: string | null, ctx?: CorsCtx): void {
  const extra = corsHeaders(origin, ctx);
  extra.forEach((value, key) => headers.set(key, value));
}

function jsonError(status: number, message: string, origin: string | null, ctx?: CorsCtx): Response {
  const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  applyCors(headers, origin, ctx);
  return new Response(JSON.stringify({ error: message }), { status, headers });
}

function validateQuery(url: URL, allowed: Record<string, RegExp>): string | null {
  for (const key of url.searchParams.keys()) {
    if (!(key in allowed)) return `Unknown query parameter: ${key}`;
    const value = url.searchParams.get(key) ?? '';
    if (!allowed[key]!.test(value)) return `Invalid value for ${key}`;
  }
  return null;
}

/** Bytes of one upstream response. A Response cannot be cloned across Worker requests. */
interface SharedResponse {
  body: ArrayBuffer;
  status: number;
  statusText: string;
  headers: [string, string][];
}

/** One upstream fetch per cache key at a time inside an isolate. */
const inflight = new Map<string, Promise<SharedResponse>>();

async function dedupe(key: string, load: () => Promise<Response>): Promise<Response> {
  let task = inflight.get(key);
  if (!task) {
    task = (async () => {
      const res = await load();
      return {
        body: await res.arrayBuffer(),
        status: res.status,
        statusText: res.statusText,
        headers: [...res.headers],
      };
    })().finally(() => inflight.delete(key));
    inflight.set(key, task);
  }
  const shared = await task;
  return new Response(shared.body, {
    status: shared.status,
    statusText: shared.statusText,
    headers: shared.headers,
  });
}

export interface MarketResult {
  res: Response;
  hit: boolean;
}

async function cacheMatch(runtime: WorkerRuntime, keyUrl: string): Promise<Response | null> {
  if (!runtime.cache) return null;
  return (await runtime.cache.match(new Request(keyUrl, { method: 'GET' }))) ?? null;
}

async function cachePut(runtime: WorkerRuntime, keyUrl: string, res: Response): Promise<void> {
  if (!runtime.cache) return;
  const put = runtime.cache.put(new Request(keyUrl, { method: 'GET' }), res);
  if (runtime.waitUntil) runtime.waitUntil(put);
  else await put;
}

/**
 * Headers for the browser: the shared Cache API keeps the full TTL, but the browser only
 * reuses short-lived data for a short time so polling still sees fresh bars.
 */
function capMaxAge(cacheControl: string, cap: number): string {
  return cacheControl.replace(/max-age=(\d+)/, (_m, n: string) => `max-age=${Math.min(Number(n), cap)}`);
}

const recentVisits = new Map<string, number>();

async function visitResponse(request: Request, env: Env | undefined, origin: string | null, ctx?: CorsCtx): Promise<Response> {
  const kv = env?.ACCOUNTS;
  const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  applyCors(headers, origin, ctx);
  let n = 0;
  if (kv) {
    const raw = await kv.get('meta:visits');
    n = Number(raw ?? 0);
    if (!Number.isFinite(n) || n < 0) n = 0;
  }
  if (request.method === 'POST') {
    const ip = request.headers.get('CF-Connecting-IP') ?? 'local';
    const now = Date.now();
    const last = recentVisits.get(ip) ?? 0;
    if (now - last > 10 * 60 * 1000) {
      recentVisits.set(ip, now);
      n += 1;
      if (kv) await kv.put('meta:visits', String(n));
    }
  }
  return new Response(JSON.stringify({ n }), { status: 200, headers });
}

function marketResponse(result: MarketResult, origin: string | null, clientCap?: number, ctx?: CorsCtx): Response {
  const { res, hit } = result;
  const headers = new Headers();
  headers.set('Content-Type', res.headers.get('Content-Type') || 'application/json; charset=utf-8');
  const stored = res.headers.get('Cache-Control') || `public, max-age=${CACHE_TTL_S}`;
  headers.set('Cache-Control', clientCap ? capMaxAge(stored, clientCap) : stored);
  const upstream = res.headers.get('X-Swapwick-Upstream');
  if (upstream) headers.set('X-Swapwick-Upstream', upstream);
  const fallback = res.headers.get('X-Swapwick-Fallback');
  if (fallback) headers.set('X-Swapwick-Fallback', fallback);
  const amm = res.headers.get('X-Swapwick-Amm');
  if (amm) headers.set('X-Swapwick-Amm', amm);
  const ammUpstream = res.headers.get('X-Swapwick-Amm-Upstream');
  if (ammUpstream) headers.set('X-Swapwick-Amm-Upstream', ammUpstream);
  headers.set('X-Swapwick-Cache', hit ? 'HIT' : 'MISS');
  applyCors(headers, origin, ctx);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

const GT_BASE = 'https://api.geckoterminal.com/api/v2';
const GT_NET = /^[a-z0-9_]{1,32}$/;
const GT_ADDR = /^[a-zA-Z0-9._-]{1,200}$/;
const GT_TF = /^(day|hour|minute)$/;
const GT_PARAMS: Record<string, RegExp> = {
  page: /^\d{1,3}$/,
  query: /^[A-Za-z0-9 ._\-/:#]{1,80}$/,
  q: /^[A-Za-z0-9 ._\-/:#]{1,80}$/,
  aggregate: /^\d{1,3}$/,
  limit: /^\d{1,4}$/,
  currency: /^(usd|token)$/,
  before_timestamp: /^\d{1,12}$/,
  network: GT_NET,
  include: /^[a-z,_]{0,80}$/,
  duration: /^(5m|15m|1h|6h|24h)$/,
};

const LEDGER_METHODS = new Set(['amm_info', 'account_tx', 'book_offers', 'ledger', 'server_info', 'account_info', 'account_lines', 'account_offers', 'ripple_path_find', 'tx']);

function ledgerUpstreams(network: 'xrpl' | 'xahau', method: string): readonly string[] {
  const nodes = network === 'xahau' ? XAHAU_NODES : XRPL_NODES;
  const list = method === 'account_tx' ? nodes.filter((node) => node.fullHistory) : nodes;
  return list.map((node) => node.http);
}

function parseGtPath(pathname: string): string | null {
  if (!pathname.startsWith('/dex/gt/')) return null;
  const rest = pathname.slice('/dex/gt'.length);
  const parts = rest.split('/').filter(Boolean);
  if (parts[0] === 'search' && parts[1] === 'pools' && parts.length === 2) return rest;
  if (parts[0] !== 'networks' || parts.length < 1) return null;
  if (parts.length === 1) return rest;
  if (!GT_NET.test(parts[1]!)) return null;
  if (parts.length === 2) return rest;
  if (parts[2] === 'trending_pools' && parts.length === 3) return rest;
  if (parts[2] !== 'pools') return null;
  if (parts.length === 3) return rest;
  if (!GT_ADDR.test(parts[3]!) || parts[3] === '.' || parts[3] === '..' || parts[3]!.includes('..')) return null;
  if (parts.length === 4) return rest;
  if (parts[4] === 'ohlcv' && parts.length === 6 && GT_TF.test(parts[5]!)) return rest;
  return null;
}

function parseRpcNetwork(pathname: string): 'xrpl' | 'xahau' | null {
  if (pathname === '/dex/rpc/xrpl') return 'xrpl';
  if (pathname === '/dex/rpc/xahau') return 'xahau';
  return null;
}

/** After a CoinGecko 401/403/429/5xx, skip it for a while and use keyless GeckoTerminal. */
let cgBlockedUntil = 0;

export function resetGeckoStateForTests(): void {
  cgBlockedUntil = 0;
  cgActive = 0;
  cgWaiters.length = 0;
  inflight.clear();
}

/** At most a few CoinGecko calls in flight per isolate, so a page full of icons cannot trip its burst limits. */
const CG_CONCURRENCY = 4;
let cgActive = 0;
const cgWaiters: Array<() => void> = [];

async function withCgSlot<T>(task: () => Promise<T>): Promise<T> {
  if (cgActive >= CG_CONCURRENCY) await new Promise<void>((resolve) => cgWaiters.push(resolve));
  cgActive += 1;
  try {
    return await task();
  } finally {
    cgActive -= 1;
    cgWaiters.shift()?.();
  }
}

interface CgResult {
  res: Response | null;
  /** Why CoinGecko was not used (for the X-Swapwick-Fallback header). */
  reason?: string;
}

async function fetchCoinGecko(pathAndQuery: string, apiKey: string, runtime: WorkerRuntime): Promise<CgResult> {
  const doFetch = runtime.fetch ?? fetch;
  return withCgSlot(async () => {
    const now = Date.now();
    try {
      const res = await doFetch(`${CG_ONCHAIN_BASE}${pathAndQuery}`, {
        method: 'GET',
        headers: { Accept: 'application/json', 'User-Agent': UA, 'x-cg-demo-api-key': apiKey },
      });
      if (res.ok) return { res };
      if (res.status === 429) {
        const wait = Number(res.headers.get('Retry-After'));
        const seconds = Number.isFinite(wait) && wait > 0 ? Math.min(Math.max(wait, 15), 300) : 60;
        cgBlockedUntil = now + seconds * 1000;
      } else if (res.status === 401 || res.status === 403) {
        // The Demo plan only serves the last 180 days of OHLCV; that 401 is about this request, not the key.
        const text = await res.text().catch(() => '');
        if (/past \d+ days|upgrade to the/i.test(text)) return { res: null, reason: 'cg-plan-limit' };
        cgBlockedUntil = now + 15 * 60_000;
      } else if (res.status >= 500) cgBlockedUntil = now + 60_000;
      return { res: null, reason: `cg-${res.status}` };
    } catch {
      cgBlockedUntil = now + 60_000;
      return { res: null, reason: 'cg-network' };
    }
  });
}

async function loadGecko(pathAndQuery: string, cacheKeyUrl: string, runtime: WorkerRuntime, env?: Env): Promise<Response> {
  const policy = geckoPolicy(pathAndQuery);
  const apiKey = env?.COINGECKO_DEMO_KEY;
  let upstream: Response | null = null;
  let source: 'coingecko' | 'geckoterminal' = 'geckoterminal';
  let share = 0;
  let reason = apiKey ? '' : 'no-key';
  if (apiKey) {
    if (Date.now() < cgBlockedUntil) reason = 'cooldown';
    else if (beyondDemoHistory(pathAndQuery)) reason = 'history'; // older than the Demo plan's 180 days
    else if (!allowBurst()) reason = 'burst';
    else {
      const priority = policy.kind === 'ohlcv' || policy.kind === 'detail' ? 'high' : 'low';
      const reservation = await reserveCredit(env?.DB, priority, new Date(), runtime.waitUntil);
      share = reservation.share;
      if (!reservation.ok) reason = 'budget';
      else {
        const result = await fetchCoinGecko(pathAndQuery, apiKey, runtime);
        upstream = result.res;
        if (upstream) source = 'coingecko';
        else reason = result.reason ?? 'cg-error';
      }
    }
  }
  if (!upstream) {
    const doFetch = runtime.fetch ?? fetch;
    upstream = await doFetch(`${GT_BASE}${pathAndQuery}`, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': UA },
    });
  }
  const contentType = upstream.headers.get('Content-Type') || 'application/json; charset=utf-8';
  const body = await upstream.arrayBuffer();
  let ttl = 0;
  if (upstream.ok) ttl = stretchTtl(policy.ttl, share, source === 'coingecko', Boolean(apiKey));
  else if (upstream.status === 404) ttl = 30; // do not spend credits repeatedly on a missing pool
  const stored = new Response(body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': ttl > 0 ? `public, max-age=${ttl}` : 'no-store',
      'X-Swapwick-Upstream': source,
      ...(source === 'geckoterminal' && reason ? { 'X-Swapwick-Fallback': reason } : {}),
    },
  });
  if (ttl > 0) await cachePut(runtime, cacheKeyUrl, stored.clone());
  return stored;
}

async function proxyGecko(pathAndQuery: string, runtime: WorkerRuntime, env?: Env, peeked = false): Promise<MarketResult> {
  const cacheKeyUrl = `https://opencharts-proxy.cache/dex/gt${pathAndQuery}`;
  if (!peeked) {
    const hit = await cacheMatch(runtime, cacheKeyUrl);
    if (hit) return { res: hit, hit: true };
  }
  const res = await dedupe(cacheKeyUrl, () => loadGecko(pathAndQuery, cacheKeyUrl, runtime, env));
  return { res, hit: false };
}

/** A node that is rate-limiting this egress IP, or has no network, is not an answer. */
function ledgerFailover(status: number, body: string): boolean {
  if (status === 418 || status === 429 || status === 403 || status >= 500) return true;
  if (status !== 200) return false;
  try {
    const data = JSON.parse(body) as { error?: unknown; result?: { error?: unknown } };
    const error = String(data.result?.error ?? data.error ?? '');
    return error === 'tooBusy' || error === 'slowDown' || error === 'noNetwork';
  } catch {
    return false;
  }
}

async function proxyLedger(network: 'xrpl' | 'xahau', payload: { method?: string }, runtime: WorkerRuntime): Promise<Response> {
  const doFetch = runtime.fetch ?? fetch;
  let lastError: Error | null = null;
  let lastResponse: Response | null = null;
  for (const base of ledgerUpstreams(network, payload.method ?? '')) {
    try {
      const res = await doFetch(base, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': UA },
        body: JSON.stringify(payload),
      });
      const contentType = res.headers.get('Content-Type') || 'application/json; charset=utf-8';
      const body = await res.text();
      const out = new Response(body, {
        status: res.status,
        statusText: res.statusText,
        headers: { 'Content-Type': contentType, 'Cache-Control': 'no-store' },
      });
      if (ledgerFailover(res.status, body)) {
        lastError = new Error(`Upstream HTTP ${res.status}`);
        lastResponse = out;
        continue;
      }
      return out;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }
  if (lastResponse) return lastResponse;
  throw lastError ?? new Error('Upstream unavailable');
}

interface RpcCall {
  network: 'xrpl' | 'xahau';
  payload: { method: string; params: unknown[] };
}

type RpcParse = { call: RpcCall } | { error: Response };

function parseRpcBody(payload: { method?: unknown; params?: unknown }, network: 'xrpl' | 'xahau', origin: string | null, ctx?: CorsCtx): RpcParse {
  const method = typeof payload.method === 'string' ? payload.method : '';
  if (!LEDGER_METHODS.has(method)) return { error: jsonError(403, 'Method not allowed', origin, ctx) };
  const params = payload.params;
  if (params !== undefined && (!Array.isArray(params) || params.length > 1 || (params[0] != null && typeof params[0] !== 'object'))) {
    return { error: jsonError(403, 'Invalid params', origin, ctx) };
  }
  return { call: { network, payload: { method, params: (params as unknown[] | undefined) ?? [{}] } } };
}

async function rpcCacheKey(call: RpcCall): Promise<string> {
  const hash = await sha256Hex(JSON.stringify(call.payload));
  return `https://opencharts-proxy.cache/dex/rpc/${call.network}/${hash}`;
}

/** Read-only ledger RPC with a short shared cache; errors and non-success results are never stored. */
async function cachedLedger(call: RpcCall, runtime: WorkerRuntime, peeked = false): Promise<MarketResult> {
  const ttl = ledgerTtl(call.payload.method, call.payload.params);
  const keyUrl = await rpcCacheKey(call);
  if (ttl > 0 && !peeked) {
    const hit = await cacheMatch(runtime, keyUrl);
    if (hit) return { res: hit, hit: true };
  }
  const res = await dedupe(`${keyUrl}#${ttl}`, async () => {
    const upstream = await proxyLedger(call.network, call.payload, runtime);
    if (ttl > 0 && upstream.ok) {
      const text = await upstream.clone().text();
      let success = false;
      try {
        success = (JSON.parse(text) as { result?: { status?: string } }).result?.status === 'success';
      } catch {
        success = false;
      }
      if (success) {
        const stored = new Response(text, {
          status: 200,
          headers: {
            'Content-Type': upstream.headers.get('Content-Type') || 'application/json; charset=utf-8',
            'Cache-Control': `public, max-age=${ttl}`,
          },
        });
        await cachePut(runtime, keyUrl, stored);
      }
    }
    return upstream;
  });
  return { res, hit: false };
}

function rpcResponse(result: MarketResult, origin: string | null, ctx?: CorsCtx): Response {
  const headers = new Headers();
  headers.set('Content-Type', result.res.headers.get('Content-Type') || 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Swapwick-Cache', result.hit ? 'HIT' : 'MISS');
  applyCors(headers, origin, ctx);
  return new Response(result.res.body, { status: result.res.status, statusText: result.res.statusText, headers });
}

interface MarketRoute {
  kind: 'gecko';
  pathAndQuery: string;
  ttl: number;
  clientCap: number | undefined;
}

/** Resolve a cacheable GET route without touching the network. Null when invalid or not a market path. */
function marketRoute(url: URL): MarketRoute | null {
  const gtPath = parseGtPath(url.pathname);
  if (!gtPath) return null;
  if (validateQuery(url, GT_PARAMS)) return null;
  const pathAndQuery = `${gtPath}${url.search}`;
  const policy = geckoPolicy(pathAndQuery);
  const live = policy.kind === 'ohlcv' || policy.kind === 'detail';
  return { kind: 'gecko', pathAndQuery, ttl: policy.ttl, clientCap: live ? 30 : undefined };
}

async function peekRoute(route: MarketRoute, runtime: WorkerRuntime): Promise<Response | null> {
  return cacheMatch(runtime, `https://opencharts-proxy.cache/dex/gt${route.pathAndQuery}`);
}

const XAHAU_PAIRS_KEY = 'https://opencharts-proxy.cache/dex/xahau/pairs/v1';
const XAHAU_PAIRS_TTL = 1800;
const XRPL_TOKENS_KEY = 'https://opencharts-proxy.cache/dex/xrpl/tokens/v3';
const XRPL_TOKENS_GOOD_KEY = 'https://opencharts-proxy.cache/dex/xrpl/tokens/v3/ranked';
const XRPL_TOKENS_TTL = 6 * 60 * 60;
const XRPL_TOKENS_GOOD_TTL = 7 * 24 * 60 * 60;
const XRPL_TOKENS_RETRY_TTL = 120;
const XRPL_TOKENS_STALE_TTL = 300;
const XRPLMETA_TOKENS = 'https://s1.xrplmeta.org/tokens?limit=400&sort_by=volume_24h';
const XRPLTO_TOKENS = 'https://api.xrpl.to/v1/tokens?sort=tvl&limit=100&sortType=desc';
const XRPLTO_UA = 'Swapwick/1.0 (+https://swapwick.com)';

async function fetchJson(url: string, runtime: WorkerRuntime): Promise<unknown> {
  const f = runtime.fetch ?? fetch;
  const res = await f(url, { headers: { Accept: 'application/json', 'User-Agent': UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${new URL(url).host}`);
  return res.json();
}

async function cachedXahauPairs(runtime: WorkerRuntime): Promise<MarketResult> {
  const hit = await cacheMatch(runtime, XAHAU_PAIRS_KEY);
  if (hit) return { res: hit, hit: true };
  const res = await dedupe(XAHAU_PAIRS_KEY, async () => {
    const tokens: Array<Record<string, unknown>> = [];
    for (let page = 1; page <= 4; page++) {
      const body = (await fetchJson(`https://xahauindex.dev/v1/tokens?per_page=250&sort=trust_count&page=${page}`, runtime)) as { data?: Array<Record<string, unknown>>; meta?: { count?: number } };
      tokens.push(...(body.data ?? []));
      if (!body.data?.length || tokens.length >= (body.meta?.count ?? 0)) break;
    }
    let tickers: Array<Record<string, unknown>> = [];
    try {
      tickers = (await fetchJson('https://data.xahau.network/v1/iou/ticker_data/all?interval=30d', runtime)) as Array<Record<string, unknown>>;
      if (!Array.isArray(tickers)) tickers = [];
    } catch {
      tickers = [];
    }
    const built = buildXahauPairs(tokens, tickers);
    const out = new Response(JSON.stringify({ updated: Math.floor(Date.now() / 1000), ...built }), {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': `public, max-age=${XAHAU_PAIRS_TTL}` },
    });
    await cachePut(runtime, XAHAU_PAIRS_KEY, out.clone());
    return out;
  });
  return { res: res.clone(), hit: false };
}

function tokenResponse(tokens: XrplTokenRow[], ttl: number, amm: 'ranked' | 'stale' | 'none', upstream: string): Response {
  return new Response(JSON.stringify({ updated: Math.floor(Date.now() / 1000), tokens }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `public, max-age=${ttl}`,
      'X-Swapwick-Amm': amm,
      'X-Swapwick-Amm-Upstream': upstream,
    },
  });
}

function hasAmmSize(tokens: XrplTokenRow[]): boolean {
  return tokens.some((row) => row.ammXrp > 0);
}

async function readRankedTokens(runtime: WorkerRuntime): Promise<XrplTokenRow[] | null> {
  const hit = await cacheMatch(runtime, XRPL_TOKENS_GOOD_KEY);
  if (!hit) return null;
  try {
    const body = (await hit.json()) as { tokens?: XrplTokenRow[] };
    if (!Array.isArray(body.tokens) || !hasAmmSize(body.tokens)) return null;
    return body.tokens;
  } catch {
    return null;
  }
}

function liquidityFromBody(body: unknown): TokenLiquidity[] {
  const tokens = body && typeof body === 'object' ? (body as { tokens?: unknown }).tokens : null;
  if (!Array.isArray(tokens)) return [];
  return tokens.map(readTokenLiquidity).filter((row): row is TokenLiquidity => row !== null);
}

function staticRankUrls(env?: Env): string[] {
  const origin = (env?.PAGES_ORIGIN ?? 'https://sellthenews.github.io/opencharts').trim().replace(/\/$/, '');
  const urls = [`${origin}/amm-rank.json`];
  if (!urls.includes('https://sellthenews.github.io/opencharts/amm-rank.json')) urls.push('https://sellthenews.github.io/opencharts/amm-rank.json');
  return urls;
}

/** Published rank from GitHub Pages. api.xrpl.to is one attempt only; Workers are often blocked. */
async function fetchTokenLiquidity(runtime: WorkerRuntime, env?: Env): Promise<{ sizes: TokenLiquidity[] | null; upstream: string }> {
  const f = runtime.fetch ?? fetch;
  let upstream = '0';
  try {
    const res = await f(XRPLTO_TOKENS, { headers: { Accept: 'application/json', 'User-Agent': XRPLTO_UA }, signal: AbortSignal.timeout(8000) });
    upstream = String(res.status);
    if (res.ok) {
      const sizes = liquidityFromBody(await res.json());
      if (sizes.length) return { sizes, upstream };
    }
  } catch {
    upstream = '0';
  }
  for (const url of staticRankUrls(env)) {
    try {
      const res = await f(url, { headers: { Accept: 'application/json', 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
      if (!res.ok) continue;
      const sizes = liquidityFromBody(await res.json());
      if (sizes.length) return { sizes, upstream };
    } catch {
      /* try the next published copy */
    }
  }
  return { sizes: null, upstream };
}

async function cachedXrplTokens(runtime: WorkerRuntime, env?: Env): Promise<MarketResult> {
  const hit = await cacheMatch(runtime, XRPL_TOKENS_KEY);
  if (hit) return { res: hit, hit: true };
  const res = await dedupe(XRPL_TOKENS_KEY, async () => {
    const body = await fetchJson(XRPLMETA_TOKENS, runtime);
    const { sizes, upstream } = await fetchTokenLiquidity(runtime, env);
    let tokens = rankXrplTokens(body, sizes ?? []);
    let amm: 'ranked' | 'stale' | 'none' = hasAmmSize(tokens) ? 'ranked' : 'none';
    if (amm === 'none') {
      const previous = await readRankedTokens(runtime);
      if (previous) {
        tokens = previous;
        amm = 'stale';
      }
    }
    const ttl = amm === 'ranked' ? XRPL_TOKENS_TTL : amm === 'stale' ? XRPL_TOKENS_STALE_TTL : XRPL_TOKENS_RETRY_TTL;
    const out = tokenResponse(tokens, ttl, amm, upstream);
    if (amm === 'ranked') out.headers.set('Cache-Control', `public, max-age=${ttl}, stale-while-revalidate=86400`);
    await cachePut(runtime, XRPL_TOKENS_KEY, out.clone());
    if (amm === 'ranked') await cachePut(runtime, XRPL_TOKENS_GOOD_KEY, tokenResponse(tokens, XRPL_TOKENS_GOOD_TTL, 'ranked', upstream).clone());
    return out;
  });
  return { res: res.clone(), hit: false };
}

const PRICES_TTL_S = 30;
const PRICES_PARTIAL_TTL_S = 10;
/** One cron run may make about 1000 upstream calls; the two networks share them. */
const CRON_RPC_BUDGET = 450;

/** Ledger reads for pricing: shared cache first, then at most `budget` upstream calls. Errors mean "not looked at". */
function makeLedgerPriceRpc(net: PriceNetwork, runtime: WorkerRuntime, budget: number): PriceRpc {
  let spent = 0;
  return async (method, params) => {
    const call: RpcCall = { network: net.id, payload: { method, params: [params] } };
    let source = await cacheMatch(runtime, await rpcCacheKey(call));
    if (!source) {
      if (spent >= budget) throw new BudgetExceeded();
      spent += 1;
      source = (await cachedLedger(call, runtime, true)).res;
    }
    const body = (await source.json()) as { result?: Record<string, unknown> };
    const result = body.result;
    if (!result) throw new Error('No result');
    if (result.status === 'success') return result;
    if (result.error === 'actNotFound') return {};
    throw new Error(String(result.error ?? 'Ledger error'));
  };
}

interface PriceBody {
  updatedAt: string;
  prices: Record<string, number | null>;
  skipped: string[];
  source: 'snapshot' | 'live' | 'mixed';
}

/** Price tokens live, shared between users for a short time. */
async function liveLedgerPrices(net: PriceNetwork, tokens: PriceToken[], runtime: WorkerRuntime): Promise<{ prices: Record<string, number | null>; skipped: string[]; hit: boolean }> {
  const keys = tokens.map(tokenKey).sort();
  const keyUrl = `https://opencharts-proxy.cache/dex/${net.id}/prices/${await sha256Hex(keys.join(','))}`;
  const hit = await cacheMatch(runtime, keyUrl);
  if (hit) return { ...((await hit.json()) as { prices: Record<string, number | null>; skipped: string[] }), hit: true };
  const res = await dedupe(keyUrl, async () => {
    const answer = await priceTokens(tokens, makeLedgerPriceRpc(net, runtime, SUBREQUEST_BUDGET), net);
    const ttl = answer.skipped.length ? PRICES_PARTIAL_TTL_S : PRICES_TTL_S;
    const out = new Response(JSON.stringify(answer), {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': `public, max-age=${ttl}` },
    });
    await cachePut(runtime, keyUrl, out.clone());
    return out;
  });
  return { ...((await res.clone().json()) as { prices: Record<string, number | null>; skipped: string[] }), hit: false };
}

/** Native-asset prices for the asked tokens: the cron's KV snapshot where it has them, live pricing for the rest. */
async function ledgerPrices(net: PriceNetwork, tokens: PriceToken[], runtime: WorkerRuntime, env?: Env): Promise<MarketResult> {
  const kv = env?.ACCOUNTS;
  const snapshot = kv ? await readSnapshot(kv, net) : null;
  const fresh = snapshotFresh(snapshot) ? snapshot : null;
  const prices: Record<string, number | null> = {};
  const missing: PriceToken[] = [];
  for (const token of tokens) {
    const key = tokenKey(token);
    if (fresh && key in fresh.prices) prices[key] = fresh.prices[key] ?? null;
    else missing.push(token);
  }
  let skipped: string[] = [];
  let hit = true;
  if (missing.length) {
    // Live pricing is the costly path. Past the daily or monthly cap, answer from the snapshot only
    // and let the browser price the rest itself, so the bill cannot grow without bound.
    const reservation = await reserveCredit(env?.DB, 'high', new Date(), runtime.waitUntil, 'prices');
    if (reservation.ok) {
      const live = await liveLedgerPrices(net, missing, runtime);
      Object.assign(prices, live.prices);
      skipped = live.skipped;
      hit = live.hit;
    } else {
      skipped = missing.map(tokenKey);
    }
  }
  if (kv) {
    const note = noteSeen(kv, tokens, net).catch(() => undefined);
    if (runtime.waitUntil) runtime.waitUntil(note);
    else await note;
  }
  const body: PriceBody = {
    updatedAt: fresh && !missing.length ? fresh.updatedAt : new Date().toISOString(),
    prices,
    skipped,
    source: !missing.length ? 'snapshot' : missing.length === tokens.length ? 'live' : 'mixed',
  };
  const ttl = skipped.length ? PRICES_PARTIAL_TTL_S : PRICES_TTL_S;
  const res = new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': `public, max-age=${ttl}` },
  });
  return { res, hit };
}

/** Cron entry: refresh the KV snapshot for every recently used token. */
export async function runScheduled(env: Env, runtime: WorkerRuntime): Promise<{ priced: number; skipped: number }> {
  const total = { priced: 0, skipped: 0 };
  if (!env.ACCOUNTS) return total;
  for (const net of Object.values(PRICE_NETWORKS)) {
    try {
      const ran = await runPriceCron(env.ACCOUNTS, makeLedgerPriceRpc(net, runtime, CRON_RPC_BUDGET), net);
      total.priced += ran.priced;
      total.skipped += ran.skipped;
    } catch {
      /* one network failing must not stop the other */
    }
  }
  return total;
}

async function dispatch(request: Request, runtime: WorkerRuntime = {}, env?: Env): Promise<Response> {
  const origin = request.headers.get('Origin');
  const ctx: CorsCtx = { env, allowAuthorization: !isFirstPartyRequest(request) };

  if (request.method === 'OPTIONS') {
    const headers = corsHeaders(origin, ctx);
    headers.set('Cache-Control', 'public, max-age=86400');
    return new Response(null, { status: 204, headers });
  }

  const url = new URL(request.url);
  const rpcNet = parseRpcNetwork(url.pathname);

  // Cache hits are cheap and never count toward the per-IP limit.
  let route: MarketRoute | null = null;
  let rpcCall: RpcCall | null = null;
  let rpcPeek: MarketResult | null = null;
  if (request.method === 'GET') {
    route = marketRoute(url);
    if (route) {
      const hit = await peekRoute(route, runtime);
      if (hit) return marketResponse({ res: hit, hit: true }, origin, route.clientCap, ctx);
    }
  } else if (request.method === 'POST' && rpcNet) {
    try {
      const parsed = parseRpcBody((await request.clone().json()) as { method?: unknown; params?: unknown }, rpcNet, origin, ctx);
      if ('call' in parsed) {
        rpcCall = parsed.call;
        if (ledgerTtl(rpcCall.payload.method, rpcCall.payload.params) > 0) {
          const hit = await cacheMatch(runtime, await rpcCacheKey(rpcCall));
          if (hit) rpcPeek = { res: hit, hit: true };
        }
      }
    } catch {
      /* handled below with the normal checks */
    }
    if (rpcPeek) return rpcResponse(rpcPeek, origin, ctx);
  }

  if (rateLimited(request)) {
    const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '60' });
    applyCors(headers, origin, ctx);
    return new Response(JSON.stringify({ error: 'Rate limit exceeded' }), { status: 429, headers });
  }

  const routeHelpers = {
    origin,
    jsonError: (status: number, message: string, o: string | null) => jsonError(status, message, o, ctx),
    applyCors: (headers: Headers, o: string | null) => applyCors(headers, o, ctx),
  };
  const feedback = await tryHandleFeedback(request, env, routeHelpers);
  if (feedback) return feedback;

  if (request.method === 'POST' && rpcNet) {
    let payload: { method?: unknown; params?: unknown };
    try {
      payload = (await request.json()) as { method?: unknown; params?: unknown };
    } catch {
      return jsonError(400, 'Invalid JSON', origin, ctx);
    }
    const parsed = parseRpcBody(payload, rpcNet, origin, ctx);
    if ('error' in parsed) return parsed.error;
    try {
      return rpcResponse(await cachedLedger(parsed.call, runtime, true), origin, ctx);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return jsonError(502, `Proxy error: ${message}`, origin, ctx);
    }
  }

  if (url.pathname === '/visits' && (request.method === 'GET' || request.method === 'POST')) {
    return visitResponse(request, env, origin, ctx);
  }

  if (request.method !== 'GET') {
    return jsonError(405, 'Method not allowed', origin, ctx);
  }

  if (url.pathname === '/xaman/config') {
    const key = (env?.XAMAN_API_KEY ?? '').trim();
    const apiKey = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key) ? key : null;
    const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
    applyCors(headers, origin, ctx);
    return new Response(JSON.stringify({ apiKey }), { status: 200, headers });
  }

  if (url.pathname === '/dex/xrpl/tokens') {
    try {
      return marketResponse(await cachedXrplTokens(runtime, env), origin, 600, ctx);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return jsonError(502, `Proxy error: ${message}`, origin, ctx);
    }
  }

  const pricesNet = url.pathname === '/dex/xrpl/prices' ? PRICE_NETWORKS.xrpl : url.pathname === '/dex/xahau/prices' ? PRICE_NETWORKS.xahau : null;
  if (pricesNet) {
    const tokens = parsePriceTokens(url.searchParams.get('t'), pricesNet.native);
    if (!tokens) return jsonError(400, 'Invalid token list', origin, ctx);
    try {
      return marketResponse(await ledgerPrices(pricesNet, tokens, runtime, env), origin, PRICES_TTL_S, ctx);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return jsonError(502, `Proxy error: ${message}`, origin, ctx);
    }
  }

  if (url.pathname === '/quotes') {
    return handleQuotes(url, origin, ctx, runtime);
  }

  if (url.pathname === '/dex/xahau/pairs') {
    try {
      return marketResponse(await cachedXahauPairs(runtime), origin, 600, ctx);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return jsonError(502, `Proxy error: ${message}`, origin, ctx);
    }
  }

  const gtPath = parseGtPath(url.pathname);
  if (gtPath) {
    const invalid = validateQuery(url, GT_PARAMS);
    if (invalid) return jsonError(403, invalid, origin, ctx);
    if (!route) return jsonError(404, 'Not found', origin, ctx);
    try {
      return marketResponse(await proxyGecko(route.pathAndQuery, runtime, env, true), origin, route.clientCap, ctx);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return jsonError(502, `Proxy error: ${message}`, origin, ctx);
    }
  }

  return jsonError(404, 'Not found', origin, ctx);
}


const QUOTE_PAIR_TTL_S = 60;
const QUOTE_LEDGER_TTL_S = 4;

function quoteCacheKey(origin: string, kind: string, id: string): Request {
  return new Request(`${origin}/api/quotes/__cache/${kind}/${encodeURIComponent(id)}`, { method: 'GET' });
}

async function handleQuotes(url: URL, origin: string | null, ctx: CorsCtx, runtime: WorkerRuntime): Promise<Response> {
  const ids = parseIds(url.searchParams.get('ids'));
  if (!ids.length) return jsonError(400, 'ids required', origin, ctx);
  const cache = runtime.cache;
  const quotes: Record<string, Quote> = {};
  const missing: string[] = [];
  if (cache) {
    await Promise.all(
      ids.map(async (id) => {
        try {
          const hit = await cache.match(quoteCacheKey(url.origin, 'pair', id));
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

  const base = publicRpc(runtime.fetch ?? fetch);
  const ledgerIdx: Partial<Record<QuoteLedger, number>> = {};
  const rpc: RpcFn = async (ledger, method, params) => {
    if (method === 'ledger' && params.ledger_index === 'validated') {
      if (cache) {
        const hit = await cache.match(quoteCacheKey(url.origin, 'ledger', ledger)).catch(() => undefined);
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
          const put = cache.put(
            quoteCacheKey(url.origin, 'ledger', ledger),
            new Response(JSON.stringify({ index: idx }), { headers: { 'cache-control': `max-age=${QUOTE_LEDGER_TTL_S}` } }),
          ).catch(() => undefined);
          if (runtime.waitUntil) runtime.waitUntil(put);
          else await put;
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
      if (cache && q.last != null && parseQuoteId(id)) {
        const put = cache.put(
          quoteCacheKey(url.origin, 'pair', id),
          new Response(JSON.stringify(q), { headers: { 'content-type': 'application/json', 'cache-control': `max-age=${QUOTE_PAIR_TTL_S}` } }),
        ).catch(() => undefined);
        if (runtime.waitUntil) runtime.waitUntil(put);
        else await put;
      }
    }
  }

  if (!Object.keys(ledgerIdx).length) {
    const ledgers = new Set<QuoteLedger>();
    for (const id of ids) {
      const s = parseQuoteId(id);
      if (s) ledgers.add(s.ledger);
    }
    await Promise.all(
      [...ledgers].map(async (l) => {
        try {
          ledgerIdx[l] = await validatedIndex(rpc, l);
        } catch {
          /* omitted */
        }
      }),
    );
  }

  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'public, max-age=15',
  });
  applyCors(headers, origin, ctx);
  return new Response(JSON.stringify({ quotes, ledger: ledgerIdx, cached: ids.length - missing.length }), { status: 200, headers });
}

function isSupportPath(pathname: string): boolean {
  return pathname === '/support' || pathname === '/support/' || pathname === '/support/index.html';
}

function pagesOrigin(env?: Env): string | null {
  const raw = (env?.PAGES_ORIGIN ?? '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    if (isFirstPartyHost(url.hostname)) return null;
    return url.toString().replace(/\/$/, '');
  } catch {
    return null;
  }
}

/** HTML for swapwick.com when this Worker is routed in front of GitHub Pages. */
async function serveSite(request: Request, runtime: WorkerRuntime, env?: Env): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    applyPageSecurityHeaders(headers);
    return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405, headers });
  }
  const origin = pagesOrigin(env);
  if (!origin) {
    const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    applyPageSecurityHeaders(headers);
    return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers });
  }
  const incoming = new URL(request.url);
  const doFetch = runtime.fetch ?? fetch;
  const pageHeaders = {
    Accept: request.headers.get('Accept') ?? 'text/html,application/xhtml+xml,*/*',
    'User-Agent': UA,
  };
  if (isSupportPath(incoming.pathname)) {
    const manual = { method: request.method, redirect: 'manual' as const, headers: pageHeaders };
    let upstream = await doFetch(`${origin}/support/index.html${incoming.search}`, manual);
    if (upstream.status >= 300 && upstream.status < 400) {
      upstream = await doFetch(`${origin}/support/${incoming.search}`, manual);
    }
    if (upstream.status >= 300 && upstream.status < 400) {
      const headers = new Headers({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      applyPageSecurityHeaders(headers);
      return new Response(request.method === 'HEAD' ? null : 'Support page is unavailable.', { status: 502, headers });
    }
    const headers = new Headers(upstream.headers);
    headers.delete('set-cookie');
    headers.delete('location');
    applyPageSecurityHeaders(headers);
    return new Response(request.method === 'HEAD' ? null : upstream.body, {
      status: upstream.ok ? 200 : upstream.status,
      statusText: upstream.statusText,
      headers,
    });
  }
  const target = `${origin}${incoming.pathname}${incoming.search}`;
  const upstream = await doFetch(target, {
    method: request.method,
    redirect: 'follow',
    headers: pageHeaders,
  });
  const headers = new Headers(upstream.headers);
  headers.delete('set-cookie');
  applyPageSecurityHeaders(headers);
  return new Response(request.method === 'HEAD' ? null : upstream.body, { status: upstream.status, statusText: upstream.statusText, headers });
}

export async function handleRequest(request: Request, runtime: WorkerRuntime = {}, env?: Env): Promise<Response> {
  const url = new URL(request.url);
  if (isFirstPartyHost(url.hostname) && url.pathname !== '/api' && !url.pathname.startsWith('/api/')) {
    return serveSite(request, runtime, env);
  }
  const res = await dispatch(unwrapSameOriginApi(request), runtime, env);
  const headers = new Headers(res.headers);
  applyApiSecurityHeaders(headers);
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    headers.set('Access-Control-Allow-Origin', '*');
    headers.delete('Access-Control-Allow-Credentials');
    headers.delete('X-Frame-Options');
    const policy = headers.get('Content-Security-Policy') ?? '';
    headers.set('Content-Security-Policy', policy.replace("frame-ancestors 'none'", 'frame-ancestors *'));
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export default {
  async fetch(request: Request, env: Env, ctx: { waitUntil: (p: Promise<unknown>) => void }): Promise<Response> {
    const cache = typeof caches !== 'undefined' ? caches.default : undefined;
    return handleRequest(request, { cache, waitUntil: ctx.waitUntil.bind(ctx) }, env);
  },
  async scheduled(_event: unknown, env: Env, ctx: { waitUntil: (p: Promise<unknown>) => void }): Promise<void> {
    const cache = typeof caches !== 'undefined' ? caches.default : undefined;
    ctx.waitUntil(runScheduled(env, { cache, waitUntil: ctx.waitUntil.bind(ctx) }).then(() => undefined));
  },
};
