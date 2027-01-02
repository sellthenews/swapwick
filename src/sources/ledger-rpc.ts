// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { bucketStart } from './aggregate';
import { getStocksProxyUrl } from '../config';
import type { Candle } from './types';
import { ledgerHttpUrls } from '../config/ledger-nodes';
import { encodeXrplCurrency } from './ledger-tokens';
import {
  DROPS,
  amountValue,
  currencyCode,
  rippleToUnix,
  type DexNetwork,
  type LedgerAmount,
} from './dex-networks';

export const DEX_PROXY_MISSING = 'DEX data proxy not updated on the Worker yet';

export const LEDGER_RPC_METHODS = ['amm_info', 'account_tx', 'book_offers', 'ledger', 'server_info', 'account_info', 'account_lines', 'account_offers', 'ripple_path_find', 'tx'] as const;
export type LedgerRpcMethod = (typeof LEDGER_RPC_METHODS)[number];

export interface LedgerTrade {
  time: number;
  price: number;
  volume: number;
}

export interface AmmSnapshot {
  account: string;
  amount: { currency: string; issuer?: string; value: number };
  amount2: { currency: string; issuer?: string; value: number };
  /** Price of amount in units of amount2 (quote / base when amount is the base). */
  price: number;
}

export interface BookQuote {
  bid: number | null;
  ask: number | null;
  mid: number | null;
}

interface RpcEnvelope {
  result?: Record<string, unknown> & { status?: string; error?: string; error_message?: string };
  error?: string;
}

const RPC_TIMEOUT_MS = 8_000;
const RPC_ATTEMPTS = 3;
/** One Worker call on a slow link. Fall back to a single public node if it does not answer. */
const SLOW_PROXY_TIMEOUT_MS = 4_000;
/** Fast links reuse the race winner, but a stuck node must not hold a request for the full 8s. */
const FAST_NODE_TIMEOUT_MS = 700;
const SLOW_RTT_MS = 300;

let forcedSlow: boolean | null = null;
let firstRttMs: number | null = null;

export function slowLinkFromHints(hints: { effectiveType?: string; saveData?: boolean; rttMs?: number | null }): boolean {
  const type = (hints.effectiveType ?? '').toLowerCase();
  if (type === 'slow-2g' || type === '2g' || type === '3g' || type === 'slow-4g') return true;
  if (hints.saveData) return true;
  return hints.rttMs != null && hints.rttMs > SLOW_RTT_MS;
}

/** A large script that takes this long has already shown the pipe is Slow-4G or worse. */
export function slowScriptTransfer(durationMs: number, encodedBytes: number): boolean {
  return encodedBytes >= 40_000 && durationMs > 450;
}

let scriptSlow: boolean | null = null;

function scriptSaysSlow(): boolean {
  if (scriptSlow != null) return scriptSlow;
  if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') return false;
  let saw = false;
  let slow = false;
  for (const entry of performance.getEntriesByType('resource') as PerformanceResourceTiming[]) {
    if (!/\/assets\/index-[^/?#]+\.js(?:\?|$)/.test(entry.name)) continue;
    if (!(entry.duration > 0)) continue;
    saw = true;
    if (entry.duration > 450) slow = true;
  }
  if (!saw) return false;
  scriptSlow = slow;
  return scriptSlow;
}

function connectionSaysSlow(): boolean {
  if (typeof navigator === 'undefined') return false;
  const conn = (navigator as Navigator & { connection?: { effectiveType?: string; saveData?: boolean; rtt?: number } }).connection;
  if (!conn) return false;
  return slowLinkFromHints({ effectiveType: conn.effectiveType, saveData: conn.saveData, rttMs: typeof conn.rtt === 'number' ? conn.rtt : null });
}

function noteLedgerRtt(ms: number): void {
  if (firstRttMs != null || !Number.isFinite(ms) || ms < 0) return;
  firstRttMs = ms;
}

export function ledgerUsesSingleProxy(): boolean {
  if (forcedSlow != null) return forcedSlow;
  if (connectionSaysSlow()) return true;
  if (scriptSaysSlow()) return true;
  return firstRttMs != null && firstRttMs > SLOW_RTT_MS;
}

export function setLedgerLinkForTests(slow: boolean | null): void {
  forcedSlow = slow;
  if (slow == null) {
    firstRttMs = null;
    scriptSlow = null;
    winnerUrl = null;
  }
}

/** Injectable so unit tests can simulate official-node rate limits and a 418 Worker. */
export let ledgerFetch: typeof fetch = (input, init) => fetch(input, init);

export function setLedgerFetchForTests(fn: typeof fetch | null): void {
  ledgerFetch = fn ?? ((input, init) => fetch(input, init));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function postJson(url: string, body: unknown, timeoutMs = RPC_TIMEOUT_MS): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await ledgerFetch(url, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export function ledgerErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err ?? '');
}

/** Official nodes return tooBusy in the JSON body; the Worker may return 418 usage exceeded. */
export function isRetryableLedgerError(message: string): boolean {
  return /tooBusy|slowDown|rate limit|units quota|usage exceeded|HTTP 429|HTTP 503|HTTP 502|HTTP 418|abort|aborted|timeout|Failed to fetch|NetworkError|Load failed|ERR_CONNECTION|ERR_FAILED/i.test(
    message,
  );
}

export function isWorkerOverQuota(message: string): boolean {
  return /HTTP 418|usage exceeded/i.test(message);
}

/** Prefer retrying a reachable official node over a broken fallback or an over-quota Worker. */
export function shouldTryWorkerFallback(officialError: string): boolean {
  if (isWorkerOverQuota(officialError)) return false;
  if (/tooBusy|slowDown|units quota/i.test(officialError)) return false;
  return /Failed to fetch|NetworkError|Load failed|abort|aborted|ERR_CONNECTION|ERR_FAILED|HTTP 403|HTTP 502|HTTP 503/i.test(
    officialError,
  );
}

export function retryDelayMs(message: string, attempt: number): number {
  const hinted = /retry in ~(\d+)\s*ms/i.exec(message);
  if (hinted) return Math.min(Math.max(Number(hinted[1]), 200), 12_000);
  if (/429|502|503|504/.test(message)) return Math.min(800 * 2 ** attempt, 8_000);
  return Math.min(300 * 2 ** attempt, 4_000);
}

export function shouldStopAccountTxPaging(haveTxs: number, err: unknown): boolean {
  return haveTxs > 0 && isRetryableLedgerError(ledgerErrorMessage(err));
}

export function initialSampleCount(interval: string, paging: boolean): number {
  if (paging) return interval === '1D' || interval === '1W' || interval === '1M' ? 32 : 24;
  if (interval === '1m' || interval === '5m') return 16;
  return 16;
}

function workerRpcUrl(networkId: string): string | null {
  const base = getStocksProxyUrl();
  if (!base) return null;
  const path = networkId === 'xahau' ? 'xahau' : 'xrpl';
  return `${base}/dex/rpc/${path}`;
}

function parseRpcResult(data: RpcEnvelope): { ok: true; result: Record<string, unknown> } | { ok: false; error: string } {
  const result = data.result;
  if (!result || result.status === 'error' || result.error) {
    return { ok: false, error: String(result?.error_message || result?.error || data.error || 'RPC error') };
  }
  return { ok: true, result };
}

async function callOfficialRpc(url: string, payload: unknown, timeoutMs = RPC_TIMEOUT_MS): Promise<{ ok: true; result: Record<string, unknown> } | { ok: false; error: string; retryable: boolean; reachable: boolean }> {
  try {
    const res = await postJson(url, payload, timeoutMs);
    if (!res.ok) {
      const error = `HTTP ${res.status} for ${url}`;
      const retryable = res.status >= 500 || res.status === 429 || res.status === 418;
      // A 4xx body can still be a JSON-RPC wrapper (e.g. tooBusy served as 200 usually).
      if (!retryable) {
        try {
          const data = (await res.json()) as RpcEnvelope;
          const parsed = parseRpcResult(data);
          if (parsed.ok) return parsed;
          return { ok: false, error: parsed.error, retryable: isRetryableLedgerError(parsed.error), reachable: true };
        } catch {
          return { ok: false, error, retryable: false, reachable: true };
        }
      }
      return { ok: false, error, retryable: true, reachable: true };
    }
    const data = (await res.json()) as RpcEnvelope;
    const parsed = parseRpcResult(data);
    if (parsed.ok) return parsed;
    return { ok: false, error: parsed.error, retryable: isRetryableLedgerError(parsed.error), reachable: true };
  } catch (err) {
    const error = ledgerErrorMessage(err);
    return { ok: false, error, retryable: isRetryableLedgerError(error) || true, reachable: false };
  }
}

async function callWorkerRpc(proxy: string, payload: unknown, timeoutMs = RPC_TIMEOUT_MS): Promise<Record<string, unknown>> {
  const res = await postJson(proxy, payload, timeoutMs);
  if (res.status === 404) throw new Error(DEX_PROXY_MISSING);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${proxy}`);
  const data = (await res.json()) as RpcEnvelope;
  const parsed = parseRpcResult(data);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.result;
}

/**
 * Call an official ledger JSON-RPC endpoint, falling back to the Swapwick
 * Worker if the browser is blocked. Retry tooBusy / rate limits on the official
 * node that answered. Do not replace a retryable official error with a Worker
 * 418 (usage exceeded). If the Worker has not been updated yet (404), the
 * original error is rethrown or DEX_PROXY_MISSING is raised.
 */
let ledgerRetryListener: ((attempt: number) => void) | null = null;

/** UI hook. Fired before a backoff when every public node in this round failed. */
export function onLedgerRetry(fn: ((attempt: number) => void) | null): void {
  ledgerRetryListener = fn;
}

function networkRpcUrls(network: DexNetwork, method?: string): string[] {
  const urls = network.nodes?.length
    ? ledgerHttpUrls(network.id, method)
    : network.rpcs?.length
      ? [...network.rpcs]
      : [network.rpc, network.rpcFallback].filter((u): u is string => Boolean(u));
  const preferred = method === 'account_tx' ? null : preferredHttp(network.id);
  const ordered = preferred ? [preferred, ...urls.filter((url) => url !== preferred)] : urls;
  // honeycluster and the Ripple :51234 ports do not send CORS, so the browser only wastes a preflight on them.
  if (typeof window === 'undefined') return ordered;
  return ordered.filter((url) => !/honeycluster\.io|ripple\.com:51234/i.test(url));
}

let preferredLedgerHttp: { networkId: string; url: string } | null = null;

function preferredHttp(networkId: string): string | null {
  return preferredLedgerHttp?.networkId === networkId ? preferredLedgerHttp.url : null;
}

/** JSON-RPC URL for a Xaman `nodewss`. Ripple's public sockets answer JSON-RPC on port 51234. */
export function httpFromNodeWss(nodewss: string): string | null {
  const raw = nodewss.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:'));
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if ((url.hostname === 's1.ripple.com' || url.hostname === 's2.ripple.com') && !url.port) url.port = '51234';
    if (url.pathname === '') url.pathname = '/';
    return url.toString();
  } catch {
    return null;
  }
}

/** Try this node's JSON-RPC before the public list. `account_tx` stays on full-history nodes. */
export function setPreferredLedgerHttp(networkId: string, url: string | null): void {
  if (!url) {
    if (preferredLedgerHttp?.networkId === networkId) preferredLedgerHttp = null;
    return;
  }
  preferredLedgerHttp = { networkId, url };
}

type LedgerAttempt = { ok: true; result: Record<string, unknown> } | { ok: false; retryable: boolean };

/** First successful reply wins. A Worker 418 is not a success. */
export function firstLedgerAttempt(jobs: Array<Promise<LedgerAttempt>>): Promise<{ result: Record<string, unknown> | null; retryable: boolean }> {
  return new Promise((resolve) => {
    let left = jobs.length;
    let retryable = false;
    if (!left) {
      resolve({ result: null, retryable: false });
      return;
    }
    for (const job of jobs) {
      job.then((attempt) => {
        if (attempt.ok) {
          resolve({ result: attempt.result, retryable: false });
          return;
        }
        if (attempt.retryable) retryable = true;
        if (--left === 0) resolve({ result: null, retryable });
      }).catch(() => {
        retryable = true;
        if (--left === 0) resolve({ result: null, retryable });
      });
    }
  });
}

function elapsedMs(started: number): number {
  return (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started;
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/** Browser path: xrpl.ws, xrplcluster, and the Worker proxy (it can reach honeycluster) run together. */
export async function raceLedgerRound(urls: string[], payload: unknown, proxy: string | null, timeoutMs = RPC_TIMEOUT_MS): Promise<{ result: Record<string, unknown> | null; retryable: boolean }> {
  const jobs: Array<Promise<LedgerAttempt>> = urls.map(async (url): Promise<LedgerAttempt> => {
    const started = nowMs();
    const outcome = await callOfficialRpc(url, payload, timeoutMs);
    if (outcome.ok) {
      noteLedgerRtt(elapsedMs(started));
      rememberWinner(url);
      return { ok: true, result: outcome.result };
    }
    return { ok: false, retryable: outcome.retryable };
  });
  if (proxy) {
    jobs.push((async () => {
      const started = nowMs();
      try {
        const result = await callWorkerRpc(proxy, payload, timeoutMs);
        noteLedgerRtt(elapsedMs(started));
        rememberWinner(proxy);
        return { ok: true, result };
      } catch (err) {
        const message = ledgerErrorMessage(err);
        if (isWorkerOverQuota(message)) return { ok: false, retryable: false };
        return { ok: false, retryable: isRetryableLedgerError(message) };
      }
    })());
  }
  return firstLedgerAttempt(jobs);
}

let winnerUrl: string | null = null;

function rememberWinner(url: string): void {
  if (!winnerUrl) winnerUrl = url;
}

/**
 * Slow 4G: xrplcluster answers in about 270 ms and the Worker hop in about 430 ms,
 * so the single call goes to the first public node. The Worker is the fallback.
 */
export async function proxyThenOneNode(
  urls: string[],
  payload: unknown,
  proxy: string | null,
): Promise<{ result: Record<string, unknown> | null; retryable: boolean }> {
  const started = nowMs();
  const primary = urls[0];
  if (primary) {
    const outcome = await callOfficialRpc(primary, payload, 1_500);
    if (outcome.ok) {
      noteLedgerRtt(elapsedMs(started));
      return { result: outcome.result, retryable: false };
    }
  }
  if (!proxy) return { result: null, retryable: true };
  try {
    const result = await callWorkerRpc(proxy, payload, SLOW_PROXY_TIMEOUT_MS);
    noteLedgerRtt(elapsedMs(started));
    return { result, retryable: false };
  } catch (err) {
    const message = ledgerErrorMessage(err);
    return { result: null, retryable: !isWorkerOverQuota(message) };
  }
}

/** Fast links used to race every node plus the proxy. That burst is what draws 429s. */
const RPC_SLOTS = 2;
let rpcSlots = 0;
const rpcWait: Array<() => void> = [];
/** Account and holdings calls wait here and go before everything in rpcWait. */
const rpcWaitFirst: Array<() => void> = [];

function takeRpcSlot(first = false): Promise<void> {
  if (rpcSlots < RPC_SLOTS) {
    rpcSlots += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    (first ? rpcWaitFirst : rpcWait).push(() => {
      rpcSlots += 1;
      resolve();
    });
  });
}

function freeRpcSlot(): void {
  rpcSlots -= 1;
  const next = rpcWaitFirst.shift() ?? rpcWait.shift();
  if (next) next();
}

function publicFallbacks(urls: string[]): string[] {
  const xahau = urls.some((url) => /xahau/i.test(url));
  const extras = xahau
    ? ['https://xahau.network/']
    : ['https://xrplcluster.com/', 'https://s1.ripple.com:51234/', 'https://xrpl.ws/'];
  const out = [...urls];
  for (const extra of extras) {
    if (!out.some((url) => url.replace(/\/$/, '') === extra.replace(/\/$/, ''))) out.push(extra);
  }
  return out;
}


/** A validated ledger older than this is from a node that stopped following the network. */
export const STALE_LEDGER_MS = 120_000;
const FRESHNESS_CACHE_MS = 20_000;
const freshnessCache = new Map<string, { at: number; fresh: boolean }>();

/** Ripple close_time is seconds since 2000-01-01. Missing close time is treated as fresh. */
export function ledgerCloseIsFresh(closeTime: unknown, nowMs = Date.now(), maxAgeMs = STALE_LEDGER_MS): boolean {
  const ct = Number(closeTime);
  if (!Number.isFinite(ct) || ct <= 0) return true;
  const closeMs = (ct + 946_684_800) * 1000;
  return nowMs - closeMs <= maxAgeMs;
}

function closeTimeOf(result: Record<string, unknown> | null | undefined): unknown {
  if (!result) return undefined;
  const ledger = (result.ledger ?? result) as { close_time?: unknown };
  return ledger.close_time;
}

async function proxyLedgerFresh(proxy: string): Promise<boolean> {
  const key = 'proxy:' + proxy;
  const hit = freshnessCache.get(key);
  if (hit && Date.now() - hit.at < FRESHNESS_CACHE_MS) return hit.fresh;
  try {
    const result = await callWorkerRpc(proxy, { method: 'ledger', params: [{ ledger_index: 'validated' }] }, 4_000);
    const fresh = ledgerCloseIsFresh(closeTimeOf(result));
    freshnessCache.set(key, { at: Date.now(), fresh });
    return fresh;
  } catch {
    return false;
  }
}

async function nodeLedgerFresh(url: string): Promise<boolean> {
  const key = 'node:' + url;
  const hit = freshnessCache.get(key);
  if (hit && Date.now() - hit.at < FRESHNESS_CACHE_MS) return hit.fresh;
  const outcome = await callOfficialRpc(url, { method: 'ledger', params: [{ ledger_index: 'validated' }] }, 4_000);
  if (!outcome.ok) return true;
  const fresh = ledgerCloseIsFresh(closeTimeOf(outcome.result));
  freshnessCache.set(key, { at: Date.now(), fresh });
  return fresh;
}

/** Proxy first. A 429 or 5xx waits, then each public node is tried on its own. A source whose validated ledger is stale is skipped. */
async function tryProxyThenNodes(
  urls: string[],
  payload: unknown,
  proxy: string | null,
): Promise<{ result: Record<string, unknown> | null; retryable: boolean; error: string }> {
  let proxyError = '';
  if (proxy) {
    try {
      const result = await callWorkerRpc(proxy, payload, SLOW_PROXY_TIMEOUT_MS);
      if (await proxyLedgerFresh(proxy)) return { result, retryable: false, error: '' };
      proxyError = 'stale ledger from proxy';
    } catch (err) {
      proxyError = ledgerErrorMessage(err);
      if (/429|502|503|504/.test(proxyError)) await sleep(retryDelayMs(proxyError, 0));
    }
  }
  for (const url of publicFallbacks(urls)) {
    const outcome = await callOfficialRpc(url, payload, 4_000);
    if (outcome.ok && (await nodeLedgerFresh(url))) return { result: outcome.result, retryable: false, error: '' };
    if (outcome.ok) proxyError = proxyError || 'stale ledger from ' + url;
    if (!outcome.ok && outcome.retryable && /429|502|503|504/.test(outcome.error)) await sleep(retryDelayMs(outcome.error, 0));
  }
  return { result: null, retryable: true, error: proxyError };
}

/** Fast links race every call. Each request stops at 700 ms; the attempts loop is the retry. */
async function browserLedgerRound(
  urls: string[],
  payload: unknown,
  proxy: string | null,
  first = false,
): Promise<{ result: Record<string, unknown> | null; retryable: boolean; error: string }> {
  await takeRpcSlot(first);
  try {
    return await tryProxyThenNodes(urls, payload, proxy);
  } finally {
    freeRpcSlot();
  }
}

async function callOne(
  url: string,
  payload: unknown,
  timeoutMs: number,
): Promise<{ result: Record<string, unknown> | null; retryable: boolean }> {
  const started = nowMs();
  try {
    if (/\/dex\/rpc|workers\.dev/i.test(url)) {
      const result = await callWorkerRpc(url, payload, timeoutMs);
      noteLedgerRtt(elapsedMs(started));
      return { result, retryable: false };
    }
    const outcome = await callOfficialRpc(url, payload, timeoutMs);
    if (outcome.ok) {
      noteLedgerRtt(elapsedMs(started));
      return { result: outcome.result, retryable: false };
    }
    return { result: null, retryable: outcome.retryable };
  } catch (err) {
    return { result: null, retryable: !isWorkerOverQuota(ledgerErrorMessage(err)) };
  }
}

/** Fast-link follow-up: the race winner, then the other node if that call does not answer. */
export async function winnerThenOther(
  winner: string,
  others: Array<string | null>,
  payload: unknown,
  timeoutMs = FAST_NODE_TIMEOUT_MS,
): Promise<{ result: Record<string, unknown> | null; retryable: boolean }> {
  const first = await callOne(winner, payload, timeoutMs);
  if (first.result) return first;
  const next = others.find((url) => url && url !== winner) ?? null;
  if (!next) return first;
  winnerUrl = next;
  return callOne(next, payload, timeoutMs);
}

const RPC_CACHE_MS = 30_000;
const RPC_CACHE_METHODS = new Set(['server_info', 'ledger', 'book_offers']);
const rpcMemory = new Map<string, { at: number; result: Record<string, unknown> }>();

function rpcCacheKey(networkId: string, method: string, params: Record<string, unknown>): string {
  return `${networkId}:${method}:${JSON.stringify(params)}`;
}

function readRpcCache(networkId: string, method: string, params: Record<string, unknown>): Record<string, unknown> | null {
  if (!RPC_CACHE_METHODS.has(method)) return null;
  const key = rpcCacheKey(networkId, method, params);
  const now = Date.now();
  const mem = rpcMemory.get(key);
  if (mem && now - mem.at < RPC_CACHE_MS) return mem.result;
  try {
    const raw = sessionStorage.getItem(`opencharts:rpc:${key}`);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { at: number; result: Record<string, unknown> };
    if (!saved || now - saved.at >= RPC_CACHE_MS) return null;
    rpcMemory.set(key, saved);
    return saved.result;
  } catch {
    return null;
  }
}

function writeRpcCache(networkId: string, method: string, params: Record<string, unknown>, result: Record<string, unknown>): void {
  if (!RPC_CACHE_METHODS.has(method)) return;
  const key = rpcCacheKey(networkId, method, params);
  const saved = { at: Date.now(), result };
  rpcMemory.set(key, saved);
  try { sessionStorage.setItem(`opencharts:rpc:${key}`, JSON.stringify(saved)); } catch { /* private mode */ }
}

export async function ledgerRpc<T = Record<string, unknown>>(
  network: DexNetwork,
  method: LedgerRpcMethod,
  params: Record<string, unknown> = {},
  opts?: { attempts?: number; fresh?: boolean; first?: boolean },
): Promise<T> {
  const urls = networkRpcUrls(network, method);
  if (!urls.length) throw new Error(`No official RPC for ${network.name}`);
  const payload = { method, params: [params] };
  const attempts = Math.max(1, opts?.attempts ?? RPC_ATTEMPTS);
  if (typeof window !== 'undefined') {
    if (!opts?.fresh) {
      const cached = readRpcCache(network.id, method, params);
      if (cached) return cached as T;
    }
    const proxy = workerRpcUrl(network.id);
    let lastErr: Error | null = null;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const round = await browserLedgerRound(urls, payload, proxy, opts?.first === true);
      if (!round.result && winnerUrl) winnerUrl = null;
      if (round.result) {
        writeRpcCache(network.id, method, params, round.result);
        return round.result as T;
      }
      lastErr = new Error(round.error || `${network.name} RPC unavailable`);
      if (!round.retryable || attempt === attempts - 1) break;
      ledgerRetryListener?.(attempt + 1);
      await sleep(retryDelayMs(lastErr.message, attempt));
    }
    throw lastErr ?? new Error(`${network.name} RPC unavailable`);
  }
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    let retryable = false;
    let sawReachable = false;
    for (const url of urls) {
      const outcome = await callOfficialRpc(url, payload);
      if (outcome.ok) return outcome.result as T;
      lastErr = new Error(outcome.error);
      if (outcome.reachable) sawReachable = true;
      if (outcome.retryable) retryable = true;
    }
    const proxy = workerRpcUrl(network.id);
    const message = lastErr?.message ?? '';
    const blocked = !sawReachable && shouldTryWorkerFallback(message);
    // A reachable tooBusy node still leaves the browser with no candle: the other
    // public nodes have no CORS. Ask the Worker once. A 418 is ignored so the
    // official node can be retried.
    const busy = sawReachable && retryable && !isWorkerOverQuota(message);
    if (proxy && (blocked || busy)) {
      try {
        return (await callWorkerRpc(proxy, payload)) as T;
      } catch (err) {
        if (err instanceof Error && err.message === DEX_PROXY_MISSING) {
          if (blocked) throw err;
        } else {
          const workerMessage = ledgerErrorMessage(err);
          if (!isWorkerOverQuota(workerMessage)) {
            lastErr = err instanceof Error ? err : new Error(workerMessage);
            if (isRetryableLedgerError(workerMessage)) retryable = true;
          }
        }
      }
    }
    if (!retryable || attempt === attempts - 1) break;
    ledgerRetryListener?.(attempt + 1);
    await sleep(retryDelayMs(lastErr?.message ?? '', attempt));
  }
  throw lastErr ?? new Error(`${network.name} RPC unavailable`);
}

export function ammPrice(amount: { value: number }, amount2: { value: number }): number {
  if (!(amount.value > 0)) return NaN;
  return amount2.value / amount.value;
}

export function parseAmmInfo(result: Record<string, unknown>, native: string): AmmSnapshot | null {
  const amm = result.amm as
    | {
        account?: string;
        amount?: LedgerAmount;
        amount2?: LedgerAmount;
      }
    | undefined;
  if (!amm?.account) return null;
  const a = amountValue(amm.amount, native);
  const b = amountValue(amm.amount2, native);
  if (!a || !b || !(a.value > 0)) return null;
  return { account: amm.account, amount: a, amount2: b, price: ammPrice(a, b) };
}

interface AffectedNode {
  CreatedNode?: NodeBody;
  ModifiedNode?: NodeBody;
  DeletedNode?: NodeBody;
}

interface NodeBody {
  LedgerEntryType?: string;
  FinalFields?: Record<string, unknown>;
  NewFields?: Record<string, unknown>;
  PreviousFields?: Record<string, unknown>;
}

function nodeBody(node: AffectedNode): { kind: string; body: NodeBody } | null {
  if (node.ModifiedNode) return { kind: 'Modified', body: node.ModifiedNode };
  if (node.CreatedNode) return { kind: 'Created', body: node.CreatedNode };
  if (node.DeletedNode) return { kind: 'Deleted', body: node.DeletedNode };
  return null;
}

/**
 * A swap against an AMM changes the two reserves in opposite directions.
 * Deposits and withdrawals move both the same way and are skipped for volume
 * (the post-trade reserve ratio is still used as a price tick).
 */
export function tradesFromAccountTx(
  transactions: unknown[],
  ammAccount: string,
  native: string,
): LedgerTrade[] {
  const out: LedgerTrade[] = [];
  for (const raw of transactions) {
    const wrap = raw as {
      tx?: { date?: number; TransactionType?: string };
      tx_json?: { date?: number; TransactionType?: string };
      meta?: { AffectedNodes?: AffectedNode[] };
      date?: number;
    };
    const tx = wrap.tx ?? wrap.tx_json ?? {};
    const date = tx.date ?? wrap.date;
    if (typeof date !== 'number') continue;
    const time = rippleToUnix(date);
    const nodes = wrap.meta?.AffectedNodes ?? [];
    let xrpFinal: number | null = null;
    let xrpPrev: number | null = null;
    let iouFinal: number | null = null;
    let iouPrev: number | null = null;
    for (const node of nodes) {
      const parsed = nodeBody(node);
      if (!parsed) continue;
      const typ = parsed.body.LedgerEntryType ??
        (parsed.body.FinalFields as { LedgerEntryType?: string } | undefined)?.LedgerEntryType;
      const final = (parsed.body.FinalFields ?? parsed.body.NewFields ?? {}) as Record<string, unknown>;
      const prev = (parsed.body.PreviousFields ?? {}) as Record<string, unknown>;
      if (typ === 'AccountRoot' && final.Account === ammAccount) {
        if (typeof final.Balance === 'string') xrpFinal = Number(final.Balance) / DROPS;
        if (typeof prev.Balance === 'string') xrpPrev = Number(prev.Balance) / DROPS;
      }
      if (typ === 'RippleState') {
        const high = (final.HighLimit ?? {}) as { issuer?: string; currency?: string };
        const low = (final.LowLimit ?? {}) as { issuer?: string; currency?: string };
        if (high.issuer !== ammAccount && low.issuer !== ammAccount) continue;
        const fin = amountValue(final.Balance as LedgerAmount, native);
        const pre = prev.Balance != null ? amountValue(prev.Balance as LedgerAmount, native) : null;
        if (fin) iouFinal = Math.abs(fin.value);
        if (pre) iouPrev = Math.abs(pre.value);
      }
    }
    if (xrpFinal == null || iouFinal == null || !(xrpFinal > 0)) continue;
    const price = iouFinal / xrpFinal;
    if (!Number.isFinite(price) || !(price > 0)) continue;
    let volume = 0;
    if (xrpPrev != null && iouPrev != null) {
      const dx = xrpFinal - xrpPrev;
      const di = iouFinal - iouPrev;
      if (dx * di < 0) volume = Math.abs(dx);
    }
    out.push({ time, price, volume });
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

/**
 * Build OHLC candles from trades. Trades may arrive newest-first (the Xahau trade
 * feed does), so they are sorted by time before open/close are assigned.
 * With `interval`, buckets follow the chart interval: ISO weeks start Monday
 * 00:00 UTC and 1M starts on the 1st of the month (fixed-size buckets from the
 * epoch start weeks on Thursday).
 */
export function aggregateTrades(trades: LedgerTrade[], intervalSec: number, interval?: string): Candle[] {
  if (!trades.length || !(intervalSec > 0)) return [];
  const ordered = [...trades].sort((a, b) => a.time - b.time);
  const map = new Map<number, Candle>();
  for (const trade of ordered) {
    const time = interval ? bucketStart(trade.time, interval) : Math.floor(trade.time / intervalSec) * intervalSec;
    const bar = map.get(time);
    if (!bar) {
      map.set(time, {
        time,
        open: trade.price,
        high: trade.price,
        low: trade.price,
        close: trade.price,
        volume: trade.volume,
      });
    } else {
      bar.high = Math.max(bar.high, trade.price);
      bar.low = Math.min(bar.low, trade.price);
      bar.close = trade.price;
      bar.volume += trade.volume;
    }
  }
  return [...map.values()].sort((a, b) => a.time - b.time);
}

/** Merge sparse mid-price samples into trade candles (samples fill empty buckets only). */
export function mergeSamples(candles: Candle[], samples: { time: number; price: number }[]): Candle[] {
  const byTime = new Map(candles.map((c) => [c.time, { ...c }]));
  for (const sample of samples) {
    if (!(sample.price > 0) || !Number.isFinite(sample.price)) continue;
    if (byTime.has(sample.time)) continue;
    byTime.set(sample.time, {
      time: sample.time,
      open: sample.price,
      high: sample.price,
      low: sample.price,
      close: sample.price,
      volume: 0,
    });
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

export function bookQualityToPrice(
  offer: { TakerGets?: LedgerAmount; TakerPays?: LedgerAmount; quality?: string },
  baseCurrency: string,
  quoteCurrency: string,
  native: string,
): number | null {
  const gets = amountValue(offer.TakerGets, native);
  const pays = amountValue(offer.TakerPays, native);
  if (!gets || !pays || !(gets.value > 0) || !(pays.value > 0)) return null;
  // Price as quote per base: if this offer sells base (TakerGets=base), taker pays quote, price = pays/gets.
  if (currencyCode(gets.currency) === currencyCode(baseCurrency) && currencyCode(pays.currency) === currencyCode(quoteCurrency)) {
    return pays.value / gets.value;
  }
  if (currencyCode(gets.currency) === currencyCode(quoteCurrency) && currencyCode(pays.currency) === currencyCode(baseCurrency)) {
    return gets.value / pays.value;
  }
  return null;
}

export function midFromBooks(bids: number[], asks: number[]): BookQuote {
  const bid = bids.length ? Math.max(...bids) : null;
  const ask = asks.length ? Math.min(...asks) : null;
  let mid: number | null = null;
  if (bid != null && ask != null && ask > 0) mid = (bid + ask) / 2;
  else mid = bid ?? ask;
  return { bid, ask, mid };
}

const VALIDATED_TTL_MS = 4_000;
const validatedCache = new Map<string, { at: number; value: Promise<{ index: number; closeTime: number }> }>();

/**
 * Validated ledger index. The Tokeny list asks for it once per token when it prices rows itself;
 * a few seconds of sharing turns that into one request per ledger.
 */
export async function fetchValidatedLedger(network: DexNetwork): Promise<{ index: number; closeTime: number }> {
  const hit = validatedCache.get(network.id);
  if (hit && Date.now() - hit.at < VALIDATED_TTL_MS) return hit.value;
  const value = fetchValidatedLedgerUncached(network);
  validatedCache.set(network.id, { at: Date.now(), value });
  value.catch(() => {
    if (validatedCache.get(network.id)?.value === value) validatedCache.delete(network.id);
  });
  return value;
}

async function fetchValidatedLedgerUncached(network: DexNetwork): Promise<{ index: number; closeTime: number }> {
  const result = await ledgerRpc<{ ledger?: { ledger_index?: string | number; close_time?: number }; ledger_index?: number }>(
    network,
    'ledger',
    { ledger_index: 'validated' },
  );
  const ledger = (result.ledger ?? result) as { ledger_index?: string | number; close_time?: number };
  const index = Number(ledger.ledger_index);
  const closeTime = typeof ledger.close_time === 'number' ? rippleToUnix(ledger.close_time) : Date.now() / 1000;
  if (!Number.isFinite(index)) throw new Error(`${network.name}: no validated ledger`);
  return { index, closeTime };
}

/** Estimate a ledger index at a unix time, assuming ~4s ledgers (XRPL and Xahau). */
export function estimateLedgerIndex(currentIndex: number, currentClose: number, targetUnix: number): number {
  const step = 4;
  return Math.max(1, Math.round(currentIndex - (currentClose - targetUnix) / step));
}

export function currencySpec(currency: string, issuer: string | undefined, native: string): Record<string, string> {
  if (currency === native || (currency === 'XRP' && native === 'XRP')) return { currency: native };
  const code = encodeXrplCurrency(currency);
  if (!issuer) return { currency: code };
  return { currency: code, issuer };
}

export { currencyCode };
