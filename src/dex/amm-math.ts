// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/** Amount math for the AMM deposit / withdraw form. Pure functions, no DOM. */

export type AmmAssetMode = 'both' | 'base' | 'quote';

const clean = (n: number): number => (Number.isFinite(n) && n > 0 ? n : 0);

/** Pool price: quote per one base. */
export function poolRatio(reserveA: number, reserveB: number): number {
  return reserveA > 0 && reserveB > 0 ? reserveB / reserveA : NaN;
}

/** The other leg of a two-asset deposit, proportional to the pool reserves. */
export function pairedAmount(value: number, fromReserve: number, toReserve: number): number {
  if (!(fromReserve > 0) || !(toReserve > 0) || !(value > 0)) return NaN;
  return (value * toReserve) / fromReserve;
}

/**
 * Largest two-asset deposit the balances allow: whichever side runs out first,
 * in pool proportion. Spendable amounts already keep the XRP reserve.
 */
export function dualDepositMax(spendA: number, spendB: number, reserveA: number, reserveB: number): { a: number; b: number } {
  if (!(reserveA > 0) || !(reserveB > 0)) return { a: 0, b: 0 };
  const a = Math.max(0, Math.min(clean(spendA), (clean(spendB) * reserveA) / reserveB));
  return { a, b: (a * reserveB) / reserveA };
}

/** Whole percent (0..100) of `max` that `value` represents. */
export function pctOf(value: number, max: number): number {
  if (!(max > 0) || !(value > 0)) return 0;
  return Math.max(0, Math.min(100, Math.round((value / max) * 100)));
}

/** Estimated payout for returning `lp` of `lpSupply` LP tokens (proportional, both assets). */
export function withdrawEstimate(lp: number, lpSupply: number, reserveA: number, reserveB: number): { a: number; b: number } {
  if (!(lpSupply > 0) || !(lp > 0)) return { a: 0, b: 0 };
  const share = Math.min(1, lp / lpSupply);
  return { a: share * reserveA, b: share * reserveB };
}

/** Floor to ledger precision so a computed max never exceeds the balance: drops for XRP, 14 significant digits otherwise. */
export function floorAmount(value: number, native: boolean): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (native) return Math.floor(value * 1_000_000 + 1e-6) / 1_000_000;
  const text = value.toPrecision(14);
  const rounded = Number(text);
  if (rounded <= value) return rounded;
  // toPrecision rounded up: step one unit of the last kept digit down.
  const exp = Math.floor(Math.log10(value)) - 13;
  return Number((rounded - 10 ** exp * 1.0000001).toPrecision(14));
}

/**
 * Extra native XRP / XAH kept free on AMM Deposit Max, on top of the account reserve and the
 * 0.002 fee buffer that maxSpendable already keeps. 0.01 covers a fee Xaman may raise.
 */
export const AMM_DEPOSIT_NATIVE_MARGIN = 0.01;

/** Fallback owner reserve (one LP token trust line) when the account snapshot has none. */
export const AMM_LP_LINE_RESERVE_FALLBACK = 0.2;

/**
 * Native XRP / XAH that AMM Deposit Max may use.
 * `spendable` is maxSpendable: balance minus base and owner reserve minus the fee buffer.
 * The first deposit into a pool gives the account LP tokens and opens the LP token trust line,
 * which locks one more owner reserve (0.2). Without an LP line that reserve is kept free too,
 * plus a small margin, so the deposit plus fee plus the new line never drops the account
 * under its reserve and Xaman can sign.
 */
export function ammDepositNativeMax(spendable: number, hasLpLine: boolean, reserveInc: number): number {
  if (!Number.isFinite(spendable) || spendable <= 0) return 0;
  const inc = Number.isFinite(reserveInc) && reserveInc > 0 ? reserveInc : AMM_LP_LINE_RESERVE_FALLBACK;
  const keep = AMM_DEPOSIT_NATIVE_MARGIN + (hasLpLine ? 0 : inc);
  const left = Math.floor((spendable - keep) * 1_000_000 + 1e-6) / 1_000_000;
  return left > 0 ? left : 0;
}

/** Decimal places formatAmountInput(value, digits) writes (same rule as amount.ts). */
function inputPlaces(value: number, digits: number): number {
  const abs = Math.abs(value);
  let small = 0;
  if (abs < 1 && abs > 0) {
    const exp = Math.floor(Math.log10(abs));
    small = Math.min(12, Math.max(4, -exp + 4));
  }
  return Math.min(12, Math.max(digits, small));
}

/**
 * Floor so the text written by formatAmountInput(value, digits) never rounds above `value`.
 * formatAmountInput rounds half up (1.999999995 -> "2"), which would ask for more than is held.
 */
export function floorForInput(value: number, digits = 8): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const places = inputPlaces(value, digits);
  const factor = 10 ** places;
  // Work in decimal text so binary noise cannot push the floor across a step.
  let scaled = Math.floor(Number((value * factor).toPrecision(15)) + 1e-9);
  // Step down while the result would still print (rounded) or be above the value.
  while (scaled > 0 && scaled / factor > value) scaled -= 1;
  const floored = scaled / factor;
  return floored > 0 ? floored : 0;
}

/**
 * In a two-asset deposit, the other leg paired from the pool ratio, written downward and
 * never above that leg's own deposit maximum.
 */
export function pairedDepositAmount(value: number, fromReserve: number, toReserve: number, otherMax: number, otherNative: boolean): number {
  const paired = pairedAmount(value, fromReserve, toReserve);
  if (!(paired > 0) || !Number.isFinite(paired)) return NaN;
  const capped = Number.isFinite(otherMax) ? Math.min(paired, Math.max(0, otherMax)) : paired;
  return floorForInput(otherNative ? floorAmount(capped, true) : capped, 8);
}
