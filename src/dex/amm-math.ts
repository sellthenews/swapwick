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
