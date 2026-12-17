// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Adaptive slippage for Swap. Pure helpers plus an in-memory copy of the hourly amm-rank.json
 * snapshot. Nothing here calls the ledger: the recommended slippage is read from data that is
 * already in memory, so signing is never delayed.
 */

export const SLIP_MIN_PCT = 0.1;
export const SLIP_MAX_PCT = 50;
export const SLIP_FALLBACK_PCT = 3;
export const SLIP_QUICK_PCTS = [0.5, 1, 3, 5] as const;
export const SLIP_BUMP_STEPS = [1, 3, 5, 10, 15, 25, 50] as const;
export const SLIP_WARN_PCT = 5;
export const SLIP_STRONG_WARN_PCT = 15;

export interface SlipAsset {
  currency: string;
  issuer?: string;
}

export interface RankPool {
  currency: string;
  issuer: string;
  ammXrp: number;
}

/** Recommended slippage (%) for a pool's XRP liquidity (both sides valued in XRP). */
export function slippageForLiquidity(xrpLiquidity: number | null | undefined): number {
  if (xrpLiquidity == null || !Number.isFinite(xrpLiquidity) || !(xrpLiquidity > 0)) return SLIP_FALLBACK_PCT;
  if (xrpLiquidity >= 100_000) return 1;
  if (xrpLiquidity >= 10_000) return 3;
  if (xrpLiquidity >= 2_000) return 5;
  return 10;
}

function decodeCurrency(code: string): string {
  const c = String(code ?? '').trim();
  if (/^[0-9A-Fa-f]{40}$/.test(c)) {
    let text = '';
    for (let i = 0; i < 40; i += 2) {
      const n = Number.parseInt(c.slice(i, i + 2), 16);
      if (n) text += String.fromCharCode(n);
    }
    if (text && /^[A-Za-z0-9?!@#$%^&*<>(){}[\]|]{1,20}$/.test(text)) return text.toUpperCase();
    return c.toUpperCase();
  }
  return c.toUpperCase();
}

function isNativeAsset(a: SlipAsset, native: string): boolean {
  if (a.issuer) return false;
  const c = String(a.currency ?? '').toUpperCase();
  return c === native.toUpperCase() || c === 'XRP' || c === 'XAH';
}

function sameToken(a: SlipAsset, pool: RankPool): boolean {
  return Boolean(a.issuer) && a.issuer === pool.issuer && decodeCurrency(a.currency) === decodeCurrency(pool.currency);
}

/**
 * XRP liquidity of the AMM pool that the swap from -> to uses, from the snapshot rows.
 * Only pools paired with the native coin are in the snapshot. A token/token swap crosses two
 * native pools; the thinner one decides. Null when a needed pool is not in the snapshot.
 */
export function poolLiquidityForSwap(from: SlipAsset, to: SlipAsset, native: string, pools: readonly RankPool[] | null | undefined): number | null {
  if (!pools || !pools.length) return null;
  const fromNative = isNativeAsset(from, native);
  const toNative = isNativeAsset(to, native);
  if (fromNative && toNative) return null;
  const find = (a: SlipAsset): number | null => {
    const hit = pools.find((p) => sameToken(a, p));
    return hit && hit.ammXrp > 0 ? hit.ammXrp : null;
  };
  if (fromNative) return find(to);
  if (toNative) return find(from);
  const a = find(from);
  const b = find(to);
  if (a == null || b == null) return null;
  return Math.min(a, b);
}

/** Recommended Auto slippage (%) for a swap, from in-memory data only. */
export function adaptiveSlippagePct(from: SlipAsset, to: SlipAsset, native: string, pools: readonly RankPool[] | null | undefined, livePoolXrp?: number | null): number {
  if (livePoolXrp != null && Number.isFinite(livePoolXrp) && livePoolXrp > 0) return slippageForLiquidity(livePoolXrp);
  return slippageForLiquidity(poolLiquidityForSwap(from, to, native, pools));
}

/** Next slippage tier strictly above the current one: 1 -> 3 -> 5 -> 10 -> 15 -> 25 -> 50, capped at 50. */
export function nextSlippageStep(currentPct: number): number {
  const cur = Number.isFinite(currentPct) ? currentPct : SLIP_FALLBACK_PCT;
  for (const step of SLIP_BUMP_STEPS) if (step > cur + 1e-9) return step;
  return SLIP_MAX_PCT;
}

/** Parses a typed slippage ("2,5" or "2.5"). Null when it is not a number. */
export function parseSlippageInput(raw: string | null | undefined): number | null {
  const text = String(raw ?? '').trim().replace(/\s|%/g, '').replace(',', '.');
  if (!text || !/^\d*\.?\d*$/.test(text) || text === '.') return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

export function clampSlippagePct(pct: number): number {
  if (!Number.isFinite(pct)) return SLIP_FALLBACK_PCT;
  const bounded = Math.min(SLIP_MAX_PCT, Math.max(SLIP_MIN_PCT, pct));
  return Math.round(bounded * 100) / 100;
}

/** Typed value -> usable slippage, or null while the field is empty / not a number. */
export function customSlippageFromInput(raw: string | null | undefined): number | null {
  const n = parseSlippageInput(raw);
  return n == null ? null : clampSlippagePct(n);
}

export type SlipWarning = 'none' | 'high' | 'veryHigh';

export function slippageWarning(pct: number): SlipWarning {
  if (pct > SLIP_STRONG_WARN_PCT) return 'veryHigh';
  if (pct > SLIP_WARN_PCT) return 'high';
  return 'none';
}

const SLIPPAGE_FAIL_CODES = new Set(['TECPATH_PARTIAL', 'TECKILLED', 'TECPATH_DRY']);

/** Ledger results that mean the swap could not fill within the allowed slippage. */
export function isSlippageFailureCode(code: string | null | undefined): boolean {
  return SLIPPAGE_FAIL_CODES.has(String(code ?? '').trim().toUpperCase());
}

/** Minimum received for an expected output at the given slippage (%). */
export function minimumReceived(expected: number, slippagePct: number): number {
  if (!(expected > 0) || !Number.isFinite(expected)) return NaN;
  const slip = Number.isFinite(slippagePct) && slippagePct > 0 ? slippagePct / 100 : 0;
  return expected * (1 - Math.min(slip, 0.99));
}

/* ---------------- in-memory snapshot ---------------- */

let rankPools: RankPool[] | null = null;
let rankFlight: Promise<void> | null = null;
const RANK_STORE_KEY = 'swapwick:amm-pools:v1';

function rowsFromBody(body: unknown): RankPool[] | null {
  const tokens = (body as { tokens?: unknown } | null)?.tokens;
  if (!Array.isArray(tokens)) return null;
  const rows: RankPool[] = [];
  for (const raw of tokens) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    const ammXrp = Number(row.ammXrp);
    if (typeof row.currency !== 'string' || typeof row.issuer !== 'string' || !(ammXrp > 0)) continue;
    rows.push({ currency: row.currency, issuer: row.issuer, ammXrp });
  }
  return rows.length ? rows : null;
}

/** Snapshot rows already in memory (or cached in localStorage by the AMM pools list). Never fetches. */
export function cachedRankPools(): RankPool[] | null {
  if (rankPools) return rankPools;
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(RANK_STORE_KEY) : null;
    if (raw) {
      const store = JSON.parse(raw) as { rank?: { body?: unknown } };
      const rows = rowsFromBody(store?.rank?.body);
      if (rows) rankPools = rows;
    }
  } catch {
    /* private mode */
  }
  return rankPools;
}

/** Loads the same-origin amm-rank.json once, in the background. Never blocks anything. */
export function ensureRankPools(onLoaded?: () => void): void {
  if (cachedRankPools() || rankFlight || typeof fetch === 'undefined') return;
  rankFlight = (async () => {
    try {
      const url = new URL('./amm-rank.json', document.baseURI).href;
      const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
      if (!res.ok) return;
      const rows = rowsFromBody(await res.json());
      if (rows) {
        rankPools = rows;
        onLoaded?.();
      }
    } catch {
      /* the fallback slippage stays */
    } finally {
      rankFlight = null;
    }
  })();
}

/** Test hook. */
export function setRankPoolsForTests(rows: RankPool[] | null): void {
  rankPools = rows;
}
