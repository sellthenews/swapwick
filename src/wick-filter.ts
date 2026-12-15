// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import type { Candle } from './sources/types';

/**
 * "Hide outlier wicks" (chart context menu, default off).
 *
 * Most DEX candles arrive pre-aggregated from GeckoTerminal, so the browser has no per-trade
 * sizes for them. What it can see is the pool's own transactions (AMM account_tx on XRPL/Xahau,
 * the Xahau exchange feed), each with a price and a size in the native coin. When the toggle is
 * on, a trade smaller than DUST_MIN_NATIVE (2 XRP, or 2 XAH on Xahau) counts as dust. A candle's
 * high/low may only come from non-dust trades; a wick that no non-dust trade reached is pulled
 * back. Candles the trade history does not cover stay as they are, and so do open, close and
 * volume: open/close are the neighbouring candles' prices and changing them would break the
 * continuity of the series.
 */
export const DUST_MIN_NATIVE = 2;

export const HIDE_WICKS_KEY = 'swapwick:hide-outlier-wicks';

export interface WickTrade {
  time: number;
  price: number;
  /** Size in the native coin (XRP/XAH). 0 when unknown (then never treated as dust). */
  volume: number;
}

export function loadHideOutlierWicks(): boolean {
  try {
    return localStorage.getItem(HIDE_WICKS_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveHideOutlierWicks(on: boolean): void {
  try {
    localStorage.setItem(HIDE_WICKS_KEY, on ? '1' : '0');
  } catch {
    /* ignore */
  }
}

export function isDustTrade(trade: WickTrade, minNative = DUST_MIN_NATIVE): boolean {
  return trade.volume > 0 && trade.volume < minNative;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/**
 * Trade prices can be stored the other way up from the chart (pool trades are tokens per XRP,
 * the chart shows XRP per token). Pick the orientation whose median is closer to the candles'.
 */
export function orientTrades(trades: WickTrade[], candles: Candle[]): WickTrade[] {
  const tp = trades.map((t) => t.price).filter((p) => p > 0 && Number.isFinite(p));
  const cp = candles.map((c) => c.close).filter((p) => p > 0 && Number.isFinite(p));
  if (!tp.length || !cp.length) return trades;
  const tm = median(tp);
  const cm = median(cp);
  const direct = Math.abs(Math.log(tm / cm));
  const flipped = Math.abs(Math.log(1 / tm / cm));
  if (!(flipped < direct)) return trades;
  return trades.map((t) => (t.price > 0 ? { ...t, price: 1 / t.price } : t));
}

/** Relative tolerance when matching a trade price to a candle (rounding between sources). */
const MATCH_TOLERANCE = 0.002;

export function filterOutlierWicks(candles: Candle[], rawTrades: WickTrade[], minNative = DUST_MIN_NATIVE): Candle[] {
  if (candles.length < 1 || !rawTrades.length) return candles;
  const trades = orientTrades(rawTrades, candles).filter((t) => t.price > 0 && Number.isFinite(t.price)).sort((a, b) => a.time - b.time);
  if (!trades.length) return candles;
  const firstTrade = trades[0]!.time;
  const lastTrade = trades[trades.length - 1]!.time;
  const out: Candle[] = [];
  let ti = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i]!;
    const start = c.time;
    const next = candles[i + 1]?.time;
    const step = next != null ? next - start : i > 0 ? start - candles[i - 1]!.time : 0;
    const end = next ?? (step > 0 ? start + step : start + 1);
    while (ti < trades.length && trades[ti]!.time < start) ti++;
    const inBar: WickTrade[] = [];
    for (let j = ti; j < trades.length && trades[j]!.time < end; j++) inBar.push(trades[j]!);
    // Only touch candles whose span the trade history covers from the start.
    const covered = start >= firstTrade - Math.max(step, 0) && start <= lastTrade;
    if (!covered || !inBar.length) {
      out.push(c);
      continue;
    }
    const good = inBar.filter((t) => !isDustTrade(t, minNative));
    if (good.length === inBar.length) {
      out.push(c);
      continue;
    }
    const bodyHigh = Math.max(c.open, c.close);
    const bodyLow = Math.min(c.open, c.close);
    let high = c.high;
    let low = c.low;
    if (good.length) {
      const goodHigh = Math.max(...good.map((t) => t.price));
      const goodLow = Math.min(...good.map((t) => t.price));
      // Keep the wick only as far as a non-dust trade reached it.
      if (c.high > bodyHigh && goodHigh < c.high * (1 - MATCH_TOLERANCE)) high = Math.max(bodyHigh, goodHigh);
      if (c.low < bodyLow && goodLow > c.low * (1 + MATCH_TOLERANCE)) low = Math.min(bodyLow, goodLow);
    } else {
      // Every trade in this candle was dust: keep the body, drop both wicks.
      high = bodyHigh;
      low = bodyLow;
    }
    high = Math.max(high, bodyHigh);
    low = Math.min(low, bodyLow);
    out.push(high === c.high && low === c.low ? c : { ...c, high, low });
  }
  return out;
}

/**
 * Outlier-wick clipping under the same "Hide outlier wicks" toggle. Needs no trade data, so it
 * works on every candle, including GeckoTerminal history. For each candle the reference is the
 * median high-low range of the surrounding CLIP_WINDOW candles (the candle itself excluded).
 * A wick may reach at most CLIP_K references beyond the body:
 *   high <= max(open, close) + CLIP_K * ref,  low >= min(open, close) - CLIP_K * ref.
 * The low never goes to 0 or below. Open, close and volume are unchanged.
 */
export const CLIP_WINDOW = 30;
export const CLIP_K = 5;

export function clipOutlierWicks(candles: Candle[], k = CLIP_K, window = CLIP_WINDOW): Candle[] {
  const n = candles.length;
  if (n < 3) return candles;
  const half = Math.max(1, Math.floor(window / 2));
  const ranges = candles.map((c) => (Number.isFinite(c.high - c.low) && c.high > c.low ? c.high - c.low : 0));
  return candles.map((c, i) => {
    const near: number[] = [];
    for (let j = Math.max(0, i - half); j < Math.min(n, i + half + 1); j++) {
      if (j !== i && ranges[j]! > 0) near.push(ranges[j]!);
    }
    if (near.length < 3) return c;
    const ref = median(near);
    if (!(ref > 0)) return c;
    const bodyHigh = Math.max(c.open, c.close);
    const bodyLow = Math.min(c.open, c.close);
    let high = c.high;
    let low = c.low;
    const highCap = bodyHigh + k * ref;
    if (high > highCap) high = highCap;
    const lowFloor = bodyLow - k * ref;
    if (low < lowFloor) low = lowFloor;
    // Never let a clipped (or broken) low reach 0.
    if (!(low > 0) && bodyLow > 0) low = Math.min(bodyLow, Math.max(c.low > 0 ? c.low : 0, bodyLow * 0.01));
    if (low > bodyLow) low = bodyLow;
    if (high < bodyHigh) high = bodyHigh;
    return high === c.high && low === c.low ? c : { ...c, high, low };
  });
}
