// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import type { BookLevel, OrderBook } from './book';

/**
 * Hybrid CLOB + AMM quote for one swap direction.
 * side 'sell': pay base, receive quote (walks bids). side 'buy': pay quote, receive base (walks asks).
 * Prices are quote per base.
 */
export interface AmmPoolQuote {
  /** Base reserve. */
  base: number;
  /** Quote reserve. */
  quote: number;
  /** Trading fee as a fraction, e.g. 0.005 for 0.5 % (amm_info trading_fee 500 -> 0.5 % -> 0.005). */
  fee: number;
}

export interface HybridQuote {
  amountIn: number;
  amountOut: number;
  /** Input that found liquidity. */
  filledIn: number;
  /** True when neither the book nor the AMM could take the whole input. */
  partial: boolean;
  usedAmm: boolean;
  usedBook: boolean;
  /** Output per input. */
  outPerIn: number;
}

const EPS = 1e-12;

/** Constant-product output for input dx (fee taken from the input). */
export function ammOut(reserveIn: number, reserveOut: number, dx: number, fee: number): number {
  if (!(dx > 0) || !(reserveIn > 0) || !(reserveOut > 0)) return 0;
  const g = 1 - Math.min(Math.max(fee, 0), 0.999);
  const eff = dx * g;
  return (reserveOut * eff) / (reserveIn + eff);
}

/** Marginal output per input at the current reserves, after the fee. */
function ammMarginal(reserveIn: number, reserveOut: number, fee: number): number {
  const g = 1 - Math.min(Math.max(fee, 0), 0.999);
  return (g * reserveOut) / reserveIn;
}

/** Input that moves the AMM marginal output-per-input down to target. */
function ammInputToMarginal(reserveIn: number, reserveOut: number, fee: number, target: number): number {
  const g = 1 - Math.min(Math.max(fee, 0), 0.999);
  if (!(target > 0) || !(g > 0)) return 0;
  // marginal after input x: g * reserveOut * reserveIn / ((reserveIn + g x) * (reserveIn + x))
  const k = (g * reserveOut * reserveIn) / target;
  // g x^2 + reserveIn (1 + g) x + reserveIn^2 - k = 0
  const b = reserveIn * (1 + g);
  const c = reserveIn * reserveIn - k;
  const disc = b * b - 4 * g * c;
  if (!(disc > 0)) return 0;
  const x = (-b + Math.sqrt(disc)) / (2 * g);
  return x > 0 ? x : 0;
}

interface Oriented {
  levels: BookLevel[];
  rin: number;
  rout: number;
  /** Output per input at a book price. */
  rate: (price: number) => number;
  /** Input for a base size at price. */
  inOf: (size: number, price: number) => number;
  /** Output for a base size at price. */
  outOf: (size: number, price: number) => number;
}

function orient(book: OrderBook | null, side: 'buy' | 'sell', amm: AmmPoolQuote | null): Oriented {
  const pool = amm && amm.base > 0 && amm.quote > 0 ? amm : null;
  if (side === 'sell') {
    return {
      levels: book?.bids ?? [],
      rin: pool ? pool.base : 0,
      rout: pool ? pool.quote : 0,
      rate: (p) => p,
      inOf: (size) => size,
      outOf: (size, price) => size * price,
    };
  }
  return {
    levels: book?.asks ?? [],
    rin: pool ? pool.quote : 0,
    rout: pool ? pool.base : 0,
    rate: (p) => (p > 0 ? 1 / p : 0),
    inOf: (size, price) => size * price,
    outOf: (size) => size,
  };
}

/**
 * Quote amountIn of the paid asset through the order book and the AMM together,
 * always taking the venue with the better marginal price, like the ledger matches an offer.
 * Without amm this is an exact depth walk of the book.
 */
export function quoteHybrid(book: OrderBook | null, side: 'buy' | 'sell', amountIn: number, amm: AmmPoolQuote | null): HybridQuote | null {
  if (!(amountIn > 0)) return null;
  const v = orient(book, side, amm);
  const fee = amm ? amm.fee : 0;
  let rin = v.rin;
  let rout = v.rout;
  const hasAmm = rin > 0 && rout > 0;
  if (!v.levels.length && !hasAmm) return null;
  let left = amountIn;
  let out = 0;
  let i = 0;
  let usedAmm = false;
  let usedBook = false;
  const levelLeft = v.levels.map((l) => l.size);
  let guard = 0;
  const takeLevel = (takeIn: number): void => {
    const level = v.levels[i]!;
    const availIn = v.inOf(levelLeft[i]!, level.price);
    const frac = availIn > 0 ? Math.min(1, takeIn / availIn) : 0;
    out += v.outOf(levelLeft[i]!, level.price) * frac;
    levelLeft[i] = levelLeft[i]! * (1 - frac);
    left -= takeIn;
    usedBook = true;
  };
  while (left > EPS * amountIn && guard++ < 10000) {
    while (i < v.levels.length && !(levelLeft[i]! > EPS)) i++;
    const level = i < v.levels.length ? v.levels[i]! : null;
    const bookRate = level ? v.rate(level.price) : 0;
    const ammRate = hasAmm && rin > 0 && rout > 0 ? ammMarginal(rin, rout, fee) : 0;
    if (!level && !(ammRate > 0)) break;
    if (level && (bookRate >= ammRate || !(ammRate > 0))) {
      const availIn = v.inOf(levelLeft[i]!, level.price);
      takeLevel(Math.min(left, availIn));
      continue;
    }
    let dx = left;
    if (level && bookRate > 0) {
      const toLevel = ammInputToMarginal(rin, rout, fee, bookRate);
      dx = toLevel > EPS ? Math.min(left, toLevel) : 0;
      if (!(dx > 0)) {
        const availIn = v.inOf(levelLeft[i]!, level.price);
        takeLevel(Math.min(left, availIn));
        continue;
      }
    }
    const got = ammOut(rin, rout, dx, fee);
    out += got;
    rin += dx;
    rout -= got;
    left -= dx;
    usedAmm = true;
  }
  const filledIn = amountIn - Math.max(0, left);
  return {
    amountIn,
    amountOut: out,
    filledIn,
    partial: left > Math.max(EPS, amountIn * 1e-9),
    usedAmm,
    usedBook,
    outPerIn: filledIn > 0 ? out / filledIn : 0,
  };
}

/** Input needed to receive amountOut, by bisection on quoteHybrid. Null when liquidity cannot deliver it. */
export function quoteHybridIn(book: OrderBook | null, side: 'buy' | 'sell', amountOut: number, amm: AmmPoolQuote | null): HybridQuote | null {
  if (!(amountOut > 0)) return null;
  let hi = 1;
  let q = quoteHybrid(book, side, hi, amm);
  if (!q) return null;
  let guard = 0;
  while ((q.amountOut < amountOut || q.partial) && guard++ < 200) {
    hi *= 2;
    const next = quoteHybrid(book, side, hi, amm);
    if (!next) return null;
    if (next.partial && !(next.amountOut > q.amountOut * (1 + 1e-12))) return null;
    q = next;
  }
  if (q.amountOut < amountOut) return null;
  let lo = 0;
  for (let n = 0; n < 80; n++) {
    const mid = (lo + hi) / 2;
    const m = mid > 0 ? quoteHybrid(book, side, mid, amm) : null;
    if (m && !m.partial && m.amountOut >= amountOut) hi = mid;
    else lo = mid;
  }
  const res = quoteHybrid(book, side, hi, amm);
  return res ? { ...res, amountOut } : null;
}
