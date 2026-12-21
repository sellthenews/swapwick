// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { sourceIntervalFor } from './sources/intervals';
import type { IntervalId } from './sources/types';
import type { Candle, CandleQuery } from './sources/types';

/**
 * 21.12.2026: picking RLUSD or USDC in Szukaj symbolu opens that stablecoin's own chart in USD (~1 USD),
 * not XRP/RLUSD (the XRP price in RLUSD). The mode belongs to the pair opened from that search row and
 * ends as soon as any other pair is selected.
 */
const STABLES: Record<string, { ticker: string; pool: string }> = {
  RLUSD: { ticker: 'RLUSD', pool: '524C555344000000000000000000000000000000.rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De_XRP' },
  USDC: { ticker: 'USDC', pool: '5553444300000000000000000000000000000000.rGm7WCVp9gb4jZHWTEtGUr4dd74z2XuWhE_XRP' },
};
const RLUSD_PAIR = 'amm:xrpl:rhWTXC2m2gGGA9WozUaoMm6kLAVPb1tcS3';
const USDC_PAIR_RE = /^gt:xrpl:5553444300000000000000000000000000000000\.rGm7WCVp9gb4jZHWTEtGUr4dd74z2XuWhE_XRP:inv$/;
const KEY = 'opencharts:stable-usd';

/** Stablecoin ticker for a search row labelled RLUSD / USDC (label XRP/RLUSD or XRP/USDC), else null. */
export function stablecoinForPair(pairId: string): string | null {
  if (pairId === RLUSD_PAIR) return 'RLUSD';
  if (USDC_PAIR_RE.test(pairId)) return 'USDC';
  return null;
}

let pending: string | null = null;

/** Called by the search dialog right before it selects a row. */
export function markStablecoinPick(sourceId: string, pairId: string, rowLabel: string | null): void {
  const ticker = sourceId === 'dex' ? stablecoinForPair(pairId) : null;
  pending = ticker && rowLabel === ticker ? `${pairId}|${ticker}` : '';
}

/** Called on every chart selection. Keeps the USD view only for the stablecoin row just picked. */
export function settleStablecoinPick(sourceId: string, pairId: string): void {
  try {
    if (pending !== null) {
      if (pending) sessionStorage.setItem(KEY, pending);
      else sessionStorage.removeItem(KEY);
      pending = null;
      return;
    }
    const cur = sessionStorage.getItem(KEY);
    if (cur && cur.split('|')[0] !== pairId) sessionStorage.removeItem(KEY);
    if (sourceId !== 'dex') sessionStorage.removeItem(KEY);
  } catch {
    /* private mode */
  }
}

/** Ticker of the stablecoin shown in USD on the current chart, or null. */
export function stableUsdTicker(sourceId: string, pairId: string): string | null {
  if (sourceId !== 'dex') return null;
  try {
    const cur = sessionStorage.getItem(KEY);
    if (!cur) return null;
    const [id, ticker] = cur.split('|');
    return id === pairId && ticker && STABLES[ticker] ? ticker : null;
  } catch {
    return null;
  }
}

async function getJson(path: string): Promise<unknown> {
  const { fetchGeckoJson } = await import('./sources/geckoterminal');
  return fetchGeckoJson(path);
}

/** USD candles of the stablecoin itself (GeckoTerminal, base token = the stablecoin, currency = usd). */
export async function fetchStableUsdCandles(ticker: string, interval: IntervalId, opts?: CandleQuery): Promise<Candle[]> {
  const stable = STABLES[ticker];
  if (!stable) throw new Error('Unknown stablecoin');
  const { geckoTimeframe } = await import('./sources/geckoterminal');
  const { aggregateCandles } = await import('./sources/aggregate');
  const srcId = sourceIntervalFor(['1m', '5m', '15m', '1h', '4h', '1D'], interval) ?? interval;
  const spec = geckoTimeframe(srcId);
  if (!spec) throw new Error(`Unsupported interval ${interval}`);
  const params = new URLSearchParams({
    aggregate: String(spec.aggregate),
    limit: String(opts?.limit && opts.limit <= 5 ? 10 : 1000),
    currency: 'usd',
    token: 'base',
  });
  if (opts?.before) params.set('before_timestamp', String(Math.floor(opts.before)));
  const data = (await getJson(`/networks/xrpl/pools/${encodeURIComponent(stable.pool)}/ohlcv/${spec.timeframe}?${params}`)) as {
    data?: { attributes?: { ohlcv_list?: unknown[] } };
  };
  const list = data.data?.attributes?.ohlcv_list ?? [];
  let out: Candle[] = [];
  for (const row of list) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const [ts, o, h, l, c, v] = row.map(Number) as number[];
    if (![ts, o, h, l, c].every((n) => Number.isFinite(n)) || !(o! > 0) || !(c! > 0)) continue;
    out.push({ time: Math.floor(ts!), open: o!, high: h! > 0 ? h! : Math.max(o!, c!), low: l! > 0 ? l! : Math.min(o!, c!), close: c!, volume: Number.isFinite(v) ? v! : 0 });
  }
  out.sort((a, b) => a.time - b.time);
  if (srcId !== interval) out = aggregateCandles(out, interval);
  if (opts?.before !== undefined) out = out.filter((c) => c.time < opts.before!);
  if (opts?.limit && opts.limit <= 5) out = out.slice(-opts.limit);
  return out;
}
