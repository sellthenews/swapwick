// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Activity → AMM pools: find every AMM LP token an account holds and describe each pool.
 * Pure helpers, no DOM.
 */

export interface LpLineLike {
  currency: string;
  issuer?: string;
  value: number;
}

/** One side of a pool: the native coin (XRP / XAH, no issuer) or an issued token. */
export interface PoolAsset {
  currency: string;
  issuer?: string;
}

/** What amm_info (or the active pool) tells about an AMM account. */
export interface LpPoolInfo {
  assets: [PoolAsset, PoolAsset];
  /** Total LP token supply of the pool, for the holder's share. */
  lpSupply: number | null;
}

/** A genuine XRPL / Xahau AMM LP token: 160-bit hex currency starting with 03. */
export const AMM_LP_CURRENCY_RE = /^03[0-9A-F]{38}$/i;

const CLASSIC_RE = /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/;

/** True for a trust line that is an AMM LP position with a positive balance. */
export function isAmmLpLine(line: LpLineLike | null | undefined): boolean {
  if (!line || typeof line.currency !== 'string') return false;
  if (!AMM_LP_CURRENCY_RE.test(line.currency)) return false;
  if (!line.issuer || !CLASSIC_RE.test(line.issuer)) return false;
  return Number.isFinite(line.value) && line.value > 0;
}

/** Every AMM LP position in the account's trust lines (not only the pair open on the chart). */
export function accountAmmLpLines<T extends LpLineLike>(lines: readonly T[] | null | undefined): T[] {
  if (!Array.isArray(lines)) return [];
  const seen = new Set<string>();
  const out: T[] = [];
  for (const line of lines) {
    if (!isAmmLpLine(line)) continue;
    const key = `${line.issuer}:${line.currency.toUpperCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(line);
  }
  return out;
}

/** Holder's share of the pool in percent, or null when the total supply is unknown. */
export function lpSharePct(balance: number, lpSupply: number | null | undefined): number | null {
  if (!Number.isFinite(balance) || balance <= 0) return null;
  if (lpSupply == null || !Number.isFinite(lpSupply) || lpSupply <= 0) return null;
  return Math.min(100, (balance / lpSupply) * 100);
}

/** Share label: 4 decimals like the AMM pool card, "<0.0001%" for dust, never a rounded "0.0000%". */
export function formatLpShare(pct: number | null): string {
  if (pct == null || !Number.isFinite(pct)) return '';
  if (pct > 0 && pct < 0.0001) return '<0.0001%';
  return `${pct.toFixed(4)}%`;
}

type RawAmount = string | { currency?: string; issuer?: string; value?: string } | null | undefined;

function poolAsset(raw: RawAmount, native: string): PoolAsset | null {
  if (typeof raw === 'string') return { currency: native };
  if (!raw || typeof raw !== 'object' || typeof raw.currency !== 'string' || !raw.currency) return null;
  if (!raw.issuer || raw.currency === native) return { currency: native };
  return { currency: raw.currency, issuer: raw.issuer };
}

/**
 * Reads the two pool assets and the LP supply from an amm_info result.
 * The native side is listed first (XRP / RLUSD), matching the rest of the app.
 */
export function lpPoolFromAmmInfo(result: unknown, native = 'XRP'): (LpPoolInfo & { account: string }) | null {
  const amm = result && typeof result === 'object' ? (result as { amm?: Record<string, unknown> }).amm : undefined;
  if (!amm || typeof amm !== 'object') return null;
  const a = poolAsset(amm.amount as RawAmount, native);
  const b = poolAsset(amm.amount2 as RawAmount, native);
  if (!a || !b) return null;
  const lp = amm.lp_token as { value?: unknown } | undefined;
  const supply = lp && lp.value != null ? Number(lp.value) : NaN;
  const assets: [PoolAsset, PoolAsset] = a.currency === native && !a.issuer ? [a, b] : b.currency === native && !b.issuer ? [b, a] : [a, b];
  return {
    account: typeof amm.account === 'string' ? amm.account : '',
    assets,
    lpSupply: Number.isFinite(supply) && supply > 0 ? supply : null,
  };
}

/** Pair id that opens this AMM pool's pair (resolved by amm_account in the DEX panel). */
export function lpPoolPairId(ledger: string, ammAccount: string): string {
  return `amm:${ledger}:${ammAccount}`;
}
