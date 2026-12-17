// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export interface HlcBandRow {
  high: number;
  low: number;
  close: number;
}

/** Neighbour window and multiple for the HLC band clamp (same idea as the dev-wicks neighbour clip, k = 3). */
export const HLC_CLAMP_WINDOW = 30;
export const HLC_CLAMP_K = 3;

/**
 * HLC area only: outlier wicks (thin XRPL pairs) would stretch the band and the price scale.
 * For each bar the reference is the median high-low range of the surrounding bars (the bar itself
 * excluded). The drawn high is at most close + k * ref, the drawn low at least close - k * ref.
 * The low never goes to 0 or below. Close is never changed. Returns new rows; the input is untouched.
 */
export function clampHlcBand<T extends HlcBandRow>(rows: T[], k = HLC_CLAMP_K, window = HLC_CLAMP_WINDOW): T[] {
  const n = rows.length;
  if (n < 4) return rows.map((r) => ({ ...r }));
  const half = Math.max(1, Math.floor(window / 2));
  const ranges = rows.map((r) => (Number.isFinite(r.high - r.low) && r.high > r.low ? r.high - r.low : 0));
  return rows.map((r, i) => {
    const near: number[] = [];
    for (let j = Math.max(0, i - half); j < Math.min(n, i + half + 1); j++) {
      if (j !== i && ranges[j]! > 0) near.push(ranges[j]!);
    }
    if (near.length < 3 || !(r.close > 0)) return { ...r };
    const ref = median(near);
    if (!(ref > 0)) return { ...r };
    let high = Number.isFinite(r.high) ? r.high : r.close;
    let low = Number.isFinite(r.low) ? r.low : r.close;
    const highCap = r.close + k * ref;
    if (high > highCap) high = highCap;
    const lowFloor = r.close - k * ref;
    if (low < lowFloor) low = lowFloor;
    if (!(low > 0)) low = Math.min(r.close, Math.max(r.low > 0 ? r.low : 0, r.close * 0.01));
    if (high < r.close) high = r.close;
    if (low > r.close) low = r.close;
    return { ...r, high, low };
  });
}
