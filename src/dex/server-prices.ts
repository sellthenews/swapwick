// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Token prices from the Swapwick Worker (`/dex/<net>/prices`): book mid, AMM spot and a route through a bridge token,
 * computed once on the server and shared. Any failure returns an empty map, and the caller prices tokens itself as before.
 */

export type PriceLedger = 'xrpl' | 'xahau';

export interface WireToken {
  /** Currency as on the ledger: 3 characters or 40 hex. */
  currency: string;
  issuer: string;
}

/** `undefined`: the server did not answer for this token. `null`: no direct or bridged market. A number: native units per token. */
export type ServerPrices = Map<string, number | null>;

export const SERVER_PRICE_CHUNK = 50;
const TIMEOUT_MS = 8_000;

export function serverPriceKey(token: WireToken): string {
  return `${token.currency}:${token.issuer}`;
}

export function parseServerPrices(body: unknown, asked: ReadonlySet<string>): ServerPrices {
  const out: ServerPrices = new Map();
  if (!body || typeof body !== 'object') return out;
  const prices = (body as { prices?: unknown }).prices;
  if (!prices || typeof prices !== 'object') return out;
  for (const [key, value] of Object.entries(prices as Record<string, unknown>)) {
    if (!asked.has(key)) continue;
    if (value === null) out.set(key, null);
    else if (typeof value === 'number' && Number.isFinite(value) && value > 0) out.set(key, value);
  }
  return out;
}

export async function fetchServerPrices(
  proxy: string,
  ledger: PriceLedger,
  tokens: readonly WireToken[],
  fetchImpl: typeof fetch = fetch,
): Promise<ServerPrices> {
  const out: ServerPrices = new Map();
  if (!proxy || !tokens.length) return out;
  const chunks: WireToken[][] = [];
  for (let i = 0; i < tokens.length; i += SERVER_PRICE_CHUNK) chunks.push(tokens.slice(i, i + SERVER_PRICE_CHUNK));
  await Promise.all(
    chunks.map(async (chunk) => {
      try {
        const keys = chunk.map(serverPriceKey);
        const res = await fetchImpl(`${proxy}/dex/${ledger}/prices?t=${keys.map(encodeURIComponent).join(',')}`, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) return;
        for (const [key, value] of parseServerPrices(await res.json(), new Set(keys))) out.set(key, value);
      } catch {
        /* the caller falls back to pricing these tokens itself */
      }
    }),
  );
  return out;
}
