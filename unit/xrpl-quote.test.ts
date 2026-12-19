// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateFill, type OrderBook } from '../src/dex/book.ts';
import { ammOut, quoteHybrid, quoteHybridIn } from '../src/dex/xrpl-quote.ts';

const near = (a: number, b: number, eps = 1e-7) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), a + ' != ' + b);

function book(bids: Array<[number, number]>, asks: Array<[number, number]>): OrderBook {
  return { bids: bids.map(([price, size]) => ({ price, size })), asks: asks.map(([price, size]) => ({ price, size })), at: 0 };
}

test('book only: sell walks bids level by level, same as estimateFill', () => {
  const b = book([[2, 10], [1.9, 10], [1.5, 100]], []);
  const q = quoteHybrid(b, 'sell', 25, null)!;
  const f = estimateFill(b, 'sell', 25)!;
  near(q.amountOut, f.cost);
  near(q.amountOut, 10 * 2 + 10 * 1.9 + 5 * 1.5);
  assert.equal(q.partial, false);
  assert.equal(q.usedAmm, false);
});

test('book only: buy pays quote and walks asks; partial when the book runs out', () => {
  const b = book([], [[2, 10], [2.2, 10]]);
  const q = quoteHybrid(b, 'buy', 20, null)!;
  near(q.amountOut, 10);
  const big = quoteHybrid(b, 'buy', 1000, null)!;
  near(big.amountOut, 20);
  assert.equal(big.partial, true);
  const f = estimateFill(b, 'buy', 15)!;
  near(quoteHybrid(b, 'buy', f.cost, null)!.amountOut, 15, 1e-6);
});

test('AMM only: constant product with trading fee', () => {
  const pool = { base: 1000, quote: 2000, fee: 0.005 };
  const q = quoteHybrid(null, 'sell', 100, pool)!;
  near(q.amountOut, ammOut(1000, 2000, 100, 0.005));
  near(q.amountOut, (2000 * 99.5) / (1000 + 99.5));
  const buy = quoteHybrid(null, 'buy', 200, pool)!;
  near(buy.amountOut, ammOut(2000, 1000, 200, 0.005));
  assert.equal(q.usedAmm, true);
  assert.equal(q.partial, false);
});

test('hybrid: AMM better than top of book takes the flow first', () => {
  // AMM spot 2.0 quote/base, bids at 1.5.
  const b = book([[1.5, 1000]], []);
  const pool = { base: 1000, quote: 2000, fee: 0 };
  const q = quoteHybrid(b, 'sell', 50, pool)!;
  const bookOnly = quoteHybrid(b, 'sell', 50, null)!;
  assert.ok(q.amountOut > bookOnly.amountOut);
  assert.equal(q.usedAmm, true);
  near(q.amountOut, ammOut(1000, 2000, 50, 0));
});

test('hybrid: book better first, then AMM takes over', () => {
  // Best bid 2.5 above AMM spot 2.0; after the bid is gone the AMM fills the rest.
  const b = book([[2.5, 10]], []);
  const pool = { base: 1000, quote: 2000, fee: 0.003 };
  const q = quoteHybrid(b, 'sell', 60, pool)!;
  assert.equal(q.usedBook, true);
  assert.equal(q.usedAmm, true);
  assert.ok(q.amountOut > quoteHybrid(b, 'sell', 60, null)!.amountOut);
  assert.ok(q.amountOut >= 25);
});

test('hybrid: venues interleave and never pay less than either venue alone', () => {
  const b = book([[2.1, 5], [1.95, 5], [1.8, 5], [1.6, 50]], [[2.2, 5], [2.3, 5], [2.5, 5], [3, 50]]);
  const pool = { base: 500, quote: 1000, fee: 0.005 };
  for (const side of ['sell', 'buy'] as const) {
    for (const amt of [1, 8, 20, 40, 90]) {
      const h = quoteHybrid(b, side, amt, pool)!;
      const bo = quoteHybrid(b, side, amt, null);
      const ao = quoteHybrid(null, side, amt, pool)!;
      if (bo && !bo.partial) assert.ok(h.amountOut >= bo.amountOut - 1e-9, side + ' book ' + amt);
      assert.ok(h.amountOut >= ao.amountOut - 1e-9, side + ' amm ' + amt);
      assert.equal(h.partial, false);
    }
  }
});

test('hybrid matches a brute-force split between book and AMM', () => {
  const b = book([[2.0, 20]], []);
  const pool = { base: 1000, quote: 2000, fee: 0.002 };
  const total = 40;
  const h = quoteHybrid(b, 'sell', total, pool)!;
  let best = 0;
  for (let i = 0; i <= 4000; i++) {
    const toBook = (total * i) / 4000;
    const bookOut = Math.min(toBook, 20) * 2.0;
    const ammPart = ammOut(1000, 2000, total - toBook, 0.002);
    best = Math.max(best, bookOut + ammPart);
  }
  assert.ok(h.amountOut >= best - 1e-6);
  near(h.amountOut, best, 1e-4);
});

test('no liquidity returns null; empty book with AMM uses the AMM', () => {
  assert.equal(quoteHybrid(book([], []), 'sell', 10, null), null);
  assert.equal(quoteHybrid(null, 'buy', 10, null), null);
  const q = quoteHybrid(book([], []), 'buy', 10, { base: 100, quote: 100, fee: 0 })!;
  assert.ok(q.amountOut > 0);
});

test('inverse quote finds the input for a wanted output', () => {
  const b = book([[2, 10], [1.9, 10]], [[2.1, 10]]);
  const pool = { base: 1000, quote: 2000, fee: 0.005 };
  const fwd = quoteHybrid(b, 'sell', 15, pool)!;
  const inv = quoteHybridIn(b, 'sell', fwd.amountOut, pool)!;
  near(inv.amountIn, 15, 1e-6);
  const buy = quoteHybrid(b, 'buy', 12, null)!;
  near(quoteHybridIn(b, 'buy', buy.amountOut, null)!.amountIn, 12, 1e-6);
});
