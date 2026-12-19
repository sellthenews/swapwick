// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/** AMM pools overview data: the same-origin top-100 AMM snapshot plus per-pool amm_info. Pure helpers, no DOM. */

export interface AmmRankEntry {
  currency: string;
  issuer: string;
  /** Pool liquidity in XRP as stored in the snapshot (both sides valued in XRP). */
  ammXrp: number;
  volumeXrp: number;
  /** Trading fee in percent, pre-fetched into the snapshot by scripts/build-amm-rank.mjs. Absent in older snapshots. */
  feePct?: number;
}

export interface AmmRankSnapshot {
  updatedAt: string;
  entries: AmmRankEntry[];
}

export interface PoolInfo {
  /** Live liquidity in XRP: twice the pool's XRP reserve. */
  liquidityXrp: number | null;
  /** Trading fee in percent. */
  feePct: number | null;
}

export const AMM_POOLS_TTL_MS = 8 * 60 * 1000;
export const AMM_POOLS_STORE_KEY = 'swapwick:amm-pools:v1';
export const PAGE_SIZE = 10;

const ISSUER_RE = /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/;

export function parseAmmRank(body: unknown): AmmRankSnapshot | null {
  if (!body || typeof body !== 'object') return null;
  const file = body as { updatedAt?: unknown; tokens?: unknown };
  if (!Array.isArray(file.tokens)) return null;
  const entries: AmmRankEntry[] = [];
  for (const raw of file.tokens) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    const currency = String(row.currency ?? '');
    const issuer = String(row.issuer ?? '');
    const ammXrp = Number(row.ammXrp);
    const volumeXrp = Number(row.volumeXrp);
    if (!currency || !ISSUER_RE.test(issuer) || !(ammXrp > 0)) continue;
    const entry: AmmRankEntry = { currency, issuer, ammXrp, volumeXrp: Number.isFinite(volumeXrp) && volumeXrp > 0 ? volumeXrp : 0 };
    const feePct = typeof row.feePct === 'number' ? row.feePct : NaN;
    if (Number.isFinite(feePct) && feePct >= 0) entry.feePct = feePct;
    entries.push(entry);
  }
  if (!entries.length) return null;
  entries.sort((a, b) => b.ammXrp - a.ammXrp);
  return { updatedAt: typeof file.updatedAt === 'string' ? file.updatedAt : '', entries };
}

export function snapshotTotals(entries: AmmRankEntry[]): { liquidityXrp: number; volumeXrp: number; pools: number } {
  let liquidityXrp = 0;
  let volumeXrp = 0;
  for (const e of entries) {
    liquidityXrp += e.ammXrp;
    volumeXrp += e.volumeXrp;
  }
  return { liquidityXrp, volumeXrp, pools: entries.length };
}

export function poolKey(entry: { currency: string; issuer: string }): string {
  return `${entry.currency.toUpperCase()}.${entry.issuer}`;
}

/** Same pair id form as the token search rows: token priced in XRP. */
export function poolPairId(entry: { currency: string; issuer: string }, encode: (c: string) => string): string {
  return `gt:xrpl:${encode(entry.currency)}.${entry.issuer}_XRP`;
}

export function filterPools(entries: AmmRankEntry[], query: string, decode: (c: string) => string): AmmRankEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  return entries.filter((e) => decode(e.currency).toLowerCase().includes(q) || e.issuer.toLowerCase().includes(q) || e.currency.toLowerCase().includes(q));
}

/** Reads liquidity (2 × XRP reserve) and fee from an amm_info result. trading_fee is in 1/100000, so /1000 = percent. */
export function poolInfoFromAmm(result: unknown): PoolInfo {
  const amm = result && typeof result === 'object' ? (result as { amm?: Record<string, unknown> }).amm : undefined;
  if (!amm) return { liquidityXrp: null, feePct: null };
  const xrpSide = [amm.amount, amm.amount2].find((v) => typeof v === 'string');
  const drops = xrpSide !== undefined ? Number(xrpSide) : NaN;
  const fee = Number(amm.trading_fee);
  return {
    liquidityXrp: Number.isFinite(drops) && drops > 0 ? (drops / 1e6) * 2 : null,
    feePct: Number.isFinite(fee) && fee >= 0 ? fee / 1000 : null,
  };
}

/**
 * What the list shows for a pool: a fresh cached amm_info result wins; otherwise the snapshot fee
 * (liquidity then comes from the snapshot's ammXrp). Null means the fee is unknown and must be fetched.
 */
export function poolDisplayInfo(entry: AmmRankEntry, cached: PoolInfo | null): PoolInfo | null {
  if (cached && cached.feePct != null) return cached;
  if (entry.feePct != null) return { liquidityXrp: cached?.liquidityXrp ?? null, feePct: entry.feePct };
  return cached;
}

/** Pools that still need a client-side amm_info call: no snapshot fee and no fresh cached fee. */
export function needsPoolFetch(entry: AmmRankEntry, cached: PoolInfo | null): boolean {
  return entry.feePct == null && !(cached && cached.feePct != null);
}

export function isFresh(at: number, now: number, ttl = AMM_POOLS_TTL_MS): boolean {
  return at > 0 && now - at >= 0 && now - at < ttl;
}

/** Visible slice: first `shown` entries. */
export function pageSlice<T>(rows: T[], shown: number): T[] {
  return rows.slice(0, Math.max(0, shown));
}

export function hasMore(total: number, shown: number): boolean {
  return shown < total;
}

/**
 * Estimated yearly fee return for liquidity providers, in percent:
 * 24h volume × fee × 365 / liquidity. feePct is in percent (0.3 = 0.3 %).
 * 0 when any input is missing or not positive.
 */
export function poolAprPct(liquidityXrp: number, volumeXrp: number, feePct: number | null | undefined): number {
  const fee = typeof feePct === 'number' ? feePct : 0;
  if (!(liquidityXrp > 0) || !(volumeXrp > 0) || !(fee > 0)) return 0;
  const apr = ((volumeXrp * (fee / 100) * 365) / liquidityXrp) * 100;
  return Number.isFinite(apr) && apr > 0 ? apr : 0;
}

/** Compact APR label: "12.4% APR", "<0.1% APR" for tiny positive values, "0% APR" when 0. */
export function formatAprPct(aprPct: number): string {
  if (!(aprPct > 0) || !Number.isFinite(aprPct)) return '0% APR';
  if (aprPct < 0.1) return '<0.1% APR';
  const rounded = Math.round(aprPct * 10) / 10;
  if (rounded >= 1000) return `${Math.round(rounded)}% APR`;
  return `${rounded.toFixed(1)}% APR`;
}
