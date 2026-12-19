// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Fast batch quotes for the Tokeny list from the same-origin Pages Function `/api/quotes`.
 * When that endpoint does not exist (other hosts answer with the app HTML or 404) the caller gets
 * `null` and prices tokens itself, as before. After a miss the endpoint is not asked again for a while.
 */

export interface BatchQuote {
  last: number;
  change24hPct: number | null;
}

/** At most 8 pairs per request: one Pages Function invocation may make at most 50 upstream calls on the Free plan. */
export const BATCH_CHUNK = 8;
const TIMEOUT_MS = 9_000;
const UNAVAILABLE_RETRY_MS = 10 * 60_000;

let unavailableUntil = 0;

export function batchQuotesUrl(base: string, ids: readonly string[]): string {
  return `${base}api/quotes?ids=${ids.map(encodeURIComponent).join(',')}`;
}

/** Keeps only finite positive prices for ids that were asked for. */
export function parseBatchQuotes(body: unknown, asked: ReadonlySet<string>): Map<string, BatchQuote> {
  const out = new Map<string, BatchQuote>();
  if (!body || typeof body !== 'object') return out;
  const quotes = (body as { quotes?: unknown }).quotes;
  if (!quotes || typeof quotes !== 'object') return out;
  for (const [id, value] of Object.entries(quotes as Record<string, unknown>)) {
    if (!asked.has(id) || !value || typeof value !== 'object') continue;
    const last = (value as { last?: unknown }).last;
    const chg = (value as { change24hPct?: unknown }).change24hPct;
    if (typeof last !== 'number' || !Number.isFinite(last) || !(last > 0)) continue;
    out.set(id, { last, change24hPct: typeof chg === 'number' && Number.isFinite(chg) ? chg : null });
  }
  return out;
}

export function batchQuotesUnavailable(now = Date.now()): boolean {
  return now < unavailableUntil;
}

export function markBatchQuotesUnavailable(now = Date.now()): void {
  unavailableUntil = now + UNAVAILABLE_RETRY_MS;
}

export function resetBatchQuotesForTests(): void {
  unavailableUntil = 0;
}

function appBase(): string {
  try {
    return new URL('./', document.baseURI).href;
  } catch {
    return '/';
  }
}

/**
 * `null`: the endpoint is not available here (caller falls back). A map (possibly empty): the endpoint answered.
 */
export async function fetchBatchQuotes(ids: readonly string[], fetchImpl: typeof fetch = fetch, base = appBase()): Promise<Map<string, BatchQuote> | null> {
  if (!ids.length) return new Map();
  if (batchQuotesUnavailable()) return null;
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += BATCH_CHUNK) chunks.push(ids.slice(i, i + BATCH_CHUNK));
  const out = new Map<string, BatchQuote>();
  let answered = false;
  await Promise.all(
    chunks.map(async (chunk) => {
      try {
        const res = await fetchImpl(batchQuotesUrl(base, chunk), {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const type = res.headers.get('content-type') ?? '';
        if (!res.ok || !type.includes('json')) {
          markBatchQuotesUnavailable();
          return;
        }
        const body: unknown = await res.json();
        if (!body || typeof body !== 'object' || !(body as { quotes?: unknown }).quotes) {
          markBatchQuotesUnavailable();
          return;
        }
        answered = true;
        for (const [id, q] of parseBatchQuotes(body, new Set(chunk))) out.set(id, q);
      } catch {
        /* network error or timeout: fall back for this chunk */
      }
    }),
  );
  return answered ? out : null;
}
