// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DUST_MIN_NATIVE, filterOutlierWicks, isDustTrade, orientTrades } from '../src/wick-filter.ts';
import type { Candle } from '../src/sources/types.ts';

const H = 3600;
const T0 = 1_700_000_000 - (1_700_000_000 % H);

function bar(i: number, open: number, high: number, low: number, close: number): Candle {
  return { time: T0 + i * H, open, high, low, close, volume: 100 };
}

test('dust threshold is 2 XRP equivalent', () => {
  assert.equal(DUST_MIN_NATIVE, 2);
  assert.equal(isDustTrade({ time: 0, price: 1, volume: 1.99 }), true);
  assert.equal(isDustTrade({ time: 0, price: 1, volume: 2 }), false);
  // Unknown size is never dust.
  assert.equal(isDustTrade({ time: 0, price: 1, volume: 0 }), false);
});

test('a wick made only by a dust trade is pulled back to the non-dust trades', () => {
  const candles = [bar(0, 10, 10.2, 9.9, 10.1), bar(1, 10.1, 14, 9.5, 10.2), bar(2, 10.2, 10.3, 10, 10.1)];
  const trades = [
    { time: T0 + 60, price: 10.2, volume: 50 },
    { time: T0 + H + 60, price: 10.3, volume: 40 },
    { time: T0 + H + 120, price: 14, volume: 0.5 }, // dust spike
    { time: T0 + H + 180, price: 9.5, volume: 0.2 }, // dust dip
    { time: T0 + H + 240, price: 10.0, volume: 30 },
    { time: T0 + 2 * H + 60, price: 10.3, volume: 20 },
  ];
  const out = filterOutlierWicks(candles, trades);
  assert.equal(out[1]!.high, 10.3);
  assert.equal(out[1]!.low, 10.0);
  // Open, close and volume untouched.
  assert.equal(out[1]!.open, 10.1);
  assert.equal(out[1]!.close, 10.2);
  assert.equal(out[1]!.volume, 100);
  // Other candles unchanged.
  assert.deepEqual(out[0], candles[0]);
  assert.deepEqual(out[2], candles[2]);
});

test('a wick reached by a real trade stays', () => {
  const candles = [bar(0, 10, 10.2, 9.9, 10.1), bar(1, 10.1, 12, 10, 10.2)];
  const trades = [
    { time: T0 + 60, price: 10.1, volume: 10 },
    { time: T0 + H + 60, price: 12, volume: 25 },
    { time: T0 + H + 90, price: 10.0, volume: 0.1 },
  ];
  const out = filterOutlierWicks(candles, trades);
  assert.equal(out[1]!.high, 12);
});

test('a candle made only of dust trades keeps its body and loses its wicks', () => {
  const candles = [bar(0, 10, 10, 10, 10), bar(1, 10, 13, 8, 10.5)];
  const trades = [
    { time: T0 + 60, price: 10, volume: 5 },
    { time: T0 + H + 60, price: 13, volume: 0.3 },
    { time: T0 + H + 90, price: 8, volume: 0.3 },
  ];
  const out = filterOutlierWicks(candles, trades);
  assert.equal(out[1]!.high, 10.5);
  assert.equal(out[1]!.low, 10);
});

test('candles outside the trade history are left alone', () => {
  const candles = [bar(0, 10, 15, 5, 10), bar(5, 10, 10.1, 9.9, 10), bar(6, 10, 10.1, 9.9, 10)];
  const trades = [
    { time: T0 + 5 * H + 10, price: 10, volume: 5 },
    { time: T0 + 6 * H + 10, price: 10, volume: 0.1 },
  ];
  const out = filterOutlierWicks(candles, trades);
  assert.deepEqual(out[0], candles[0]);
});

test('trade prices stored upside down are matched to the chart orientation', () => {
  const candles = [bar(0, 0.1, 0.1, 0.1, 0.1), bar(1, 0.1, 0.2, 0.1, 0.1)];
  // Pool trades as tokens per XRP (about 10), chart shows XRP per token (about 0.1).
  const trades = [
    { time: T0 + 10, price: 10, volume: 5 },
    { time: T0 + H + 10, price: 5, volume: 0.5 }, // dust at 0.2 in chart units
    { time: T0 + H + 20, price: 10, volume: 5 },
  ];
  const oriented = orientTrades(trades, candles);
  assert.ok(Math.abs(oriented[0]!.price - 0.1) < 1e-12);
  const out = filterOutlierWicks(candles, trades);
  assert.equal(out[1]!.high, 0.1);
});

test('no trades means no change', () => {
  const candles = [bar(0, 10, 15, 5, 10), bar(1, 10, 11, 9, 10)];
  assert.equal(filterOutlierWicks(candles, []), candles);
});

import { CLIP_K, CLIP_WINDOW, clipOutlierWicks } from '../src/wick-filter.ts';

function calm(n: number, price = 0.8): Candle[] {
  return Array.from({ length: n }, (_, i) => bar(i, price, price * 1.004, price * 0.996, price * (i % 2 ? 1.001 : 0.999)));
}

test('clip settings: window 30, k 5', () => {
  assert.equal(CLIP_WINDOW, 30);
  assert.equal(CLIP_K, 5);
});

test('a huge wick is clipped to body ± 5 × median neighbour range, body and volume kept', () => {
  const candles = calm(60);
  candles[30] = bar(30, 0.8, 19.48, 0.79, 0.802);
  candles[40] = bar(40, 0.8, 0.801, 0.0185, 0.799);
  const out = clipOutlierWicks(candles);
  const ref = 0.8 * 0.008;
  assert.ok(Math.abs(out[30]!.high - (0.802 + 5 * ref)) < 1e-9, String(out[30]!.high));
  assert.ok(Math.abs(out[40]!.low - (0.799 - 5 * ref)) < 1e-9, String(out[40]!.low));
  for (const i of [30, 40]) {
    assert.equal(out[i]!.open, candles[i]!.open);
    assert.equal(out[i]!.close, candles[i]!.close);
    assert.equal(out[i]!.volume, candles[i]!.volume);
  }
  // Normal candles untouched.
  assert.equal(out[10], candles[10]);
});

test('normal volatile wicks on a small token stay', () => {
  const candles = Array.from({ length: 60 }, (_, i) => bar(i, 1, 1.06, 0.95, i % 2 ? 1.03 : 0.97));
  candles[25] = bar(25, 1, 1.3, 0.8, 1.02); // about 2.5 ranges: a real volatile move
  const out = clipOutlierWicks(candles);
  assert.equal(out[25]!.high, 1.3);
  assert.equal(out[25]!.low, 0.8);
});

test('clipped low stays above 0', () => {
  const candles = Array.from({ length: 40 }, (_, i) => bar(i, 0.01, 0.0105, 0.0095, 0.01));
  candles[20] = bar(20, 0.0001, 0.0001, 0.000001, 0.0001);
  const out = clipOutlierWicks(candles, 5, 30);
  assert.ok(out.every((c) => c.low > 0));
  const wide = clipOutlierWicks(candles.map((c, i) => (i === 20 ? bar(20, 0.002, 0.002, 0.0000001, 0.002) : c)), 1000);
  assert.ok(wide[20]!.low > 0);
});

test('too few candles: unchanged', () => {
  const candles = [bar(0, 1, 5, 1, 1), bar(1, 1, 1, 1, 1)];
  assert.deepEqual(clipOutlierWicks(candles), candles);
});
