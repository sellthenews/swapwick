// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Market-data cache policy and CoinGecko Demo credit budget for the Swapwick Worker.
 * Pure helpers (TTL tables) plus a small D1-backed daily/monthly credit counter.
 * The CoinGecko key itself is only ever read from env.COINGECKO_DEMO_KEY (a Worker secret).
 */

export const CG_ONCHAIN_BASE = 'https://api.coingecko.com/api/v3/onchain';

/** Demo plan is 10,000 calls/month. Stay well below it. */
export const DAILY_CREDITS = 300;
export const MONTHLY_CREDITS = 9000;
/** Live price computations per day and month; past this the route serves the KV snapshot only. */
export const PRICE_LIVE_DAILY = 20_000;
export const PRICE_LIVE_MONTHLY = 400_000;
/** Lists and search use CoinGecko only while the day is under this share, so charts keep priority. */
export const LOW_PRIORITY_SHARE = 0.5;

export type GeckoKind = 'ohlcv' | 'detail' | 'icon' | 'search' | 'list';

export interface GeckoPolicy {
  kind: GeckoKind;
  ttl: number;
}

/** [tail, full] TTL seconds. CoinGecko / GeckoTerminal serve ~1 minute old data, so never go below 60 s. */
const OHLCV_TTL: Record<string, Record<number, [number, number]>> = {
  minute: { 1: [60, 60], 5: [60, 120], 15: [120, 300] },
  hour: { 1: [300, 600], 4: [600, 900] },
  day: { 1: [600, 1800] },
};
const OHLCV_DEFAULT: Record<string, [number, number]> = { minute: [120, 300], hour: [600, 900], day: [600, 1800] };
const HISTORY_FLOOR: Record<string, number> = { minute: 3600, hour: 6 * 3600, day: 6 * 3600 };
const TAIL_MAX_LIMIT = 200;

export function geckoPolicy(pathAndQuery: string): GeckoPolicy {
  const url = new URL(pathAndQuery, 'https://example.invalid');
  const path = url.pathname;
  const ohlcv = /\/ohlcv\/(day|hour|minute)$/.exec(path);
  if (ohlcv) {
    const tf = ohlcv[1]!;
    const aggregate = Number(url.searchParams.get('aggregate') ?? '1') || 1;
    const limit = Number(url.searchParams.get('limit') ?? '100') || 100;
    const pair = OHLCV_TTL[tf]?.[aggregate] ?? OHLCV_DEFAULT[tf]!;
    let ttl = limit <= TAIL_MAX_LIMIT ? pair[0] : pair[1];
    if (url.searchParams.has('before_timestamp')) ttl = Math.max(ttl, HISTORY_FLOOR[tf]!);
    return { kind: 'ohlcv', ttl };
  }
  if (/^\/search\/pools$/.test(path)) return { kind: 'search', ttl: 600 };
  if (/^\/networks\/[a-z0-9_]+\/pools\/[^/]+$/.test(path)) {
    // Pool detail with token metadata is only used for asset icons: static, so keep it for a day.
    if (url.searchParams.has('include')) return { kind: 'icon', ttl: 86400 };
    return { kind: 'detail', ttl: 120 };
  }
  if (path === '/networks') return { kind: 'list', ttl: 3600 };
  return { kind: 'list', ttl: 300 };
}

/** CoinGecko Demo only serves the last 180 days of OHLCV; older pages must come from keyless GeckoTerminal. */
export const DEMO_HISTORY_DAYS = 175;

export function beyondDemoHistory(pathAndQuery: string, nowSec = Math.floor(Date.now() / 1000)): boolean {
  const url = new URL(pathAndQuery, 'https://example.invalid');
  if (!/\/ohlcv\//.test(url.pathname)) return false;
  const before = Number(url.searchParams.get('before_timestamp'));
  return Number.isFinite(before) && before > 0 && before < nowSec - DEMO_HISTORY_DAYS * 86400;
}

/** Longer TTL when credits run low or when CoinGecko is not serving (keyless GeckoTerminal is tighter). */
export function stretchTtl(ttl: number, share: number, viaCoinGecko: boolean, keyConfigured: boolean): number {
  if (!keyConfigured) return ttl;
  if (!viaCoinGecko) return ttl * 2;
  if (share >= 0.8) return ttl * 4;
  if (share >= 0.5) return ttl * 2;
  return ttl;
}

/** Seconds a ledger JSON-RPC read may be reused. 0 means do not cache. */
export function ledgerTtl(method: string, params: unknown): number {
  const p = (Array.isArray(params) ? params[0] : undefined) as Record<string, unknown> | undefined;
  const pinned = (v: unknown) => (typeof v === 'number' && v >= 0) || (typeof v === 'string' && /^\d+$/.test(v));
  if (p && (typeof p.ledger_hash === 'string' || pinned(p.ledger_index))) return 3600;
  if (method === 'account_tx' && p && pinned(p.ledger_index_min) && pinned(p.ledger_index_max)) return 3600;
  switch (method) {
    case 'server_info':
    case 'ledger':
      return 10;
    case 'amm_info':
    case 'book_offers':
    case 'account_info':
      return 15;
    case 'account_lines':
    case 'account_offers':
      return 8;
    case 'account_tx':
      return 60;
    default:
      return 0;
  }
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/* ---------- burst guard: Demo allows 100 calls/min, stay far below it ---------- */

const BURST_PER_MINUTE = 40;
let burst: number[] = [];

/** True when another CoinGecko call fits in this isolate's last minute. */
export function allowBurst(now = Date.now()): boolean {
  burst = burst.filter((t) => now - t < 60_000);
  if (burst.length >= BURST_PER_MINUTE) return false;
  burst.push(now);
  return true;
}

/* ---------- CoinGecko credit budget (D1, with an in-memory fallback) ---------- */

export interface BudgetDb {
  prepare(sql: string): {
    bind(...values: unknown[]): { run(): Promise<unknown>; first<T = unknown>(): Promise<T | null> };
    run(): Promise<unknown>;
  };
}

let tableReady: Promise<void> | null = null;
const memory = new Map<string, number>();

/** Separate counters share one D1 table. CoinGecko keeps the legacy YYYY-MM-DD key. */
export type BudgetName = 'cg' | 'prices';

const BUDGETS: Record<BudgetName, { daily: number; monthly: number; memory: number }> = {
  cg: { daily: DAILY_CREDITS, monthly: MONTHLY_CREDITS, memory: 100 },
  /** Live XRPL price computations (the costly path of /dex/xrpl/prices). Snapshot answers are not counted. */
  prices: { daily: PRICE_LIVE_DAILY, monthly: PRICE_LIVE_MONTHLY, memory: 3000 },
};

function budgetDay(name: BudgetName, now: Date): string {
  const day = now.toISOString().slice(0, 10);
  return name === 'cg' ? day : `${name}:${day}`;
}

function budgetMonthLike(name: BudgetName, now: Date): string {
  const month = now.toISOString().slice(0, 7);
  return name === 'cg' ? `${month}-%` : `${name}:${month}-%`;
}

export function resetBudgetForTests(): void {
  tableReady = null;
  burst = [];
  memory.clear();
}

export interface Reservation {
  ok: boolean;
  /** Share of the daily budget already used (0..1+). */
  share: number;
}

async function ensureTable(db: BudgetDb): Promise<void> {
  if (!tableReady) {
    tableReady = db
      .prepare('CREATE TABLE IF NOT EXISTS api_budget (day TEXT PRIMARY KEY, used INTEGER NOT NULL DEFAULT 0)')
      .run()
      .then(() => undefined);
    tableReady.catch(() => {
      tableReady = null;
    });
  }
  return tableReady;
}

/**
 * Counts one upstream call against today's and this month's budget.
 * `cg` is CoinGecko (low priority stops at half the day). False means do not call
 * that upstream; serve a longer cache or another source.
 */
export async function reserveCredit(
  db: BudgetDb | undefined,
  priority: 'high' | 'low',
  now = new Date(),
  waitUntil?: (p: Promise<unknown>) => void,
  budget: BudgetName = 'cg',
): Promise<Reservation> {
  const limits = BUDGETS[budget];
  const day = budgetDay(budget, now);
  const dailyCap = budget === 'cg' && priority === 'low' ? Math.floor(limits.daily * LOW_PRIORITY_SHARE) : limits.daily;
  if (db) {
    try {
      await ensureTable(db);
      const today = await db.prepare('SELECT used FROM api_budget WHERE day = ?').bind(day).first<{ used: number }>();
      const month = await db
        .prepare('SELECT COALESCE(SUM(used), 0) AS used FROM api_budget WHERE day LIKE ?')
        .bind(budgetMonthLike(budget, now))
        .first<{ used: number }>();
      const usedDay = Number(today?.used ?? 0);
      const usedMonth = Number(month?.used ?? 0);
      const share = usedDay / limits.daily;
      if (usedDay >= dailyCap || usedMonth >= limits.monthly) return { ok: false, share: Math.max(share, usedMonth >= limits.monthly ? 1 : share) };
      const write = db
        .prepare('INSERT INTO api_budget (day, used) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET used = used + 1')
        .bind(day)
        .run();
      if (waitUntil) waitUntil(write.catch(() => undefined));
      else await write;
      return { ok: true, share: (usedDay + 1) / limits.daily };
    } catch {
      /* fall through to the in-memory guard */
    }
  }
  const used = memory.get(day) ?? 0;
  if (used >= Math.min(dailyCap, limits.memory)) return { ok: false, share: 1 };
  memory.set(day, used + 1);
  return { ok: true, share: (used + 1) / limits.daily };
}

/* ---------- Xahau pair list (all tokens vs XAH, USD and XRP) ---------- */

export interface XahauToken {
  currency: string;
  issuer: string;
  name: string | null;
  icon: string | null;
  holders: number;
  trustlines: number;
  verified: boolean;
  blackholed: boolean;
}

export interface XahauPairRow {
  base: { currency: string; issuer: string | null };
  quote: { currency: string; issuer: string | null };
  volume30d: number;
  last: number | null;
}

const XAH = { currency: 'XAH', issuer: null } as const;

function parseSide(text: string): { currency: string; issuer: string | null } | null {
  if (text === 'XAH') return { ...XAH };
  const m = /^(r[1-9A-HJ-NP-Za-km-z]{24,34})_([A-Za-z0-9?!@#$%^&*<>(){}[\]|]{3}|[0-9A-Fa-f]{40})$/.exec(text);
  return m ? { currency: m[2]!, issuer: m[1]! } : null;
}

function sideKey(s: { currency: string; issuer: string | null }): string {
  return `${s.currency}.${s.issuer ?? ''}`;
}

/** Build every pair worth listing: all tokens vs XAH, vs the main USD IOU and vs the XRP IOU, plus all traded pairs. */
export function buildXahauPairs(
  tokensRaw: Array<Record<string, unknown>>,
  tickers: Array<Record<string, unknown>>,
): { tokens: XahauToken[]; pairs: XahauPairRow[] } {
  const tokens: XahauToken[] = [];
  for (const t of tokensRaw) {
    const currency = String(t.currency_hex || t.currency || '');
    const issuer = String(t.issuer || '');
    if (!currency || !/^r/.test(issuer)) continue;
    tokens.push({
      currency,
      issuer,
      name: typeof t.name === 'string' && t.name ? t.name : null,
      icon: typeof t.icon_url === 'string' && /^https:\/\//.test(t.icon_url) ? t.icon_url : null,
      holders: Number(t.holder_count) || 0,
      trustlines: Number(t.trust_count) || 0,
      verified: t.domain_verified === true,
      blackholed: t.blackholed === true,
    });
  }
  const byTrust = [...tokens].sort((a, b) => b.trustlines - a.trustlines);
  const usd = byTrust.find((t) => t.currency === 'USD');
  const xrp = byTrust.find((t) => t.currency === 'XRP');
  const pairs = new Map<string, XahauPairRow>();
  const add = (base: { currency: string; issuer: string | null }, quote: { currency: string; issuer: string | null }, volume30d = 0, last: number | null = null) => {
    if (sideKey(base) === sideKey(quote)) return;
    const key = `${sideKey(base)}/${sideKey(quote)}`;
    const rev = `${sideKey(quote)}/${sideKey(base)}`;
    const existing = pairs.get(key) ?? pairs.get(rev);
    if (existing) {
      existing.volume30d = Math.max(existing.volume30d, volume30d);
      if (existing.last == null && last != null && pairs.has(key)) existing.last = last;
      return;
    }
    pairs.set(key, { base, quote, volume30d, last });
  };
  for (const row of tickers) {
    const base = parseSide(String(row.base ?? ''));
    const quote = parseSide(String(row.counter ?? ''));
    if (!base || !quote) continue;
    const vol = Number(row.counter_volume) || 0;
    add(base, quote, vol, Number.isFinite(Number(row.last)) ? Number(row.last) : null);
  }
  for (const t of tokens) {
    const side = { currency: t.currency, issuer: t.issuer };
    if (t.currency === 'USD' || t.currency === 'XRP') add({ ...XAH }, side);
    else add(side, { ...XAH });
    if (usd && sideKey(usd) !== sideKey(side)) add(side, { currency: usd.currency, issuer: usd.issuer });
    if (xrp && sideKey(xrp) !== sideKey(side) && t.currency !== 'USD') add(side, { currency: xrp.currency, issuer: xrp.issuer });
  }
  const list = [...pairs.values()];
  const trust = new Map(tokens.map((t) => [sideKey({ currency: t.currency, issuer: t.issuer }), t.trustlines]));
  const weight = (p: XahauPairRow) => Math.max(trust.get(sideKey(p.base)) ?? 0, trust.get(sideKey(p.quote)) ?? 0);
  list.sort((a, b) => b.volume30d - a.volume30d || weight(b) - weight(a));
  return { tokens, pairs: list };
}

export interface XrplTokenRow {
  currency: string;
  issuer: string;
  code: string;
  name: string | null;
  icon: string | null;
  volume: number;
  /** Sum of the token's AMM pools, both sides, valued in XRP. 0 when it has none. */
  ammXrp: number;
}

export interface AmmPoolSize {
  id: string;
  xrp: number;
  asset1: { currency: string; issuer: string | null };
  asset2: { currency: string; issuer: string | null };
}

function decodeCurrencyCode(code: string): string {
  if (!/^[0-9A-Fa-f]{40}$/.test(code)) return code;
  const bytes: number[] = [];
  for (let i = 0; i < code.length; i += 2) {
    const n = Number.parseInt(code.slice(i, i + 2), 16);
    if (n) bytes.push(n);
  }
  const text = String.fromCharCode(...bytes);
  return text && /^[A-Za-z0-9]{1,20}$/.test(text) ? text : code;
}

const XRPL_TOKEN_LIMIT = 400;

function tokenKey(currency: string, issuer: string): string {
  return `${decodeCurrencyCode(currency).toUpperCase()}:${issuer}`;
}

function parseXrplMeta(body: unknown): XrplTokenRow[] {
  const tokens = body && typeof body === 'object' ? (body as { tokens?: unknown }).tokens : null;
  if (!Array.isArray(tokens)) return [];
  const out: XrplTokenRow[] = [];
  for (const row of tokens) {
    if (!row || typeof row !== 'object') continue;
    const token = row as { currency?: unknown; issuer?: unknown; meta?: { token?: { name?: unknown; icon?: unknown } }; metrics?: { volume_24h?: unknown } };
    const currency = String(token.currency ?? '');
    const issuer = String(token.issuer ?? '');
    if (!currency || !/^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(issuer)) continue;
    const icon = token.meta?.token?.icon;
    const name = token.meta?.token?.name;
    const volume = Number(token.metrics?.volume_24h);
    out.push({
      currency,
      issuer,
      code: decodeCurrencyCode(currency),
      name: typeof name === 'string' && name.trim() ? name.trim() : null,
      icon: typeof icon === 'string' && icon.startsWith('https://') ? icon : null,
      volume: Number.isFinite(volume) ? volume : 0,
      ammXrp: 0,
    });
  }
  return out;
}

function compareTokens(a: XrplTokenRow, b: XrplTokenRow): number {
  const aAmm = a.ammXrp > 0;
  const bAmm = b.ammXrp > 0;
  if (aAmm !== bAmm) return aAmm ? -1 : 1;
  if (a.ammXrp !== b.ammXrp) return b.ammXrp - a.ammXrp;
  return b.volume - a.volume || a.code.localeCompare(b.code);
}

/** Keep the fields the token search needs. Volume order is the fallback when AMM sizes are missing. */
export function slimXrplTokens(body: unknown): XrplTokenRow[] {
  const out = parseXrplMeta(body);
  out.sort(compareTokens);
  return out.slice(0, XRPL_TOKEN_LIMIT);
}

export interface TokenLiquidity {
  currency: string;
  issuer: string;
  /** Both sides of the token's AMM liquidity, valued in XRP. */
  ammXrp: number;
  name: string | null;
  volume: number;
}

/** One row from api.xrpl.to `/v1/tokens?sort=tvl`. `tvl` is both sides in XRP. */
export function readTokenLiquidity(row: unknown): TokenLiquidity | null {
  if (!row || typeof row !== 'object') return null;
  const token = row as { currency?: unknown; issuer?: unknown; tvl?: unknown; name?: unknown; vol24hxrp?: unknown };
  const currency = String(token.currency ?? '');
  const issuer = String(token.issuer ?? '');
  const ammXrp = Number(token.tvl ?? (token as { ammXrp?: unknown }).ammXrp);
  if (!currency || !/^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(issuer) || !(ammXrp > 0)) return null;
  const name = token.name;
  const volume = Number(token.vol24hxrp);
  return {
    currency,
    issuer,
    ammXrp,
    name: typeof name === 'string' && name.trim() ? name.trim() : null,
    volume: Number.isFinite(volume) ? volume : 0,
  };
}

export function readAmmPool(row: unknown): AmmPoolSize | null {
  if (!row || typeof row !== 'object') return null;
  const pool = row as { ammAccount?: unknown; _id?: unknown; apy7d?: { liquidity?: unknown }; asset1?: { currency?: unknown; issuer?: unknown }; asset2?: { currency?: unknown; issuer?: unknown } };
  const id = String(pool.ammAccount || pool._id || '');
  const xrp = Number(pool.apy7d?.liquidity);
  const side = (asset: { currency?: unknown; issuer?: unknown } | undefined) => {
    const currency = String(asset?.currency ?? '');
    const issuer = asset?.issuer && asset.issuer !== 'XRPL' ? String(asset.issuer) : null;
    return { currency, issuer };
  };
  const asset1 = side(pool.asset1);
  const asset2 = side(pool.asset2);
  if (!id || !asset1.currency || !asset2.currency || !(xrp > 0)) return null;
  return { id, xrp, asset1, asset2 };
}

/** Tokens with AMM liquidity first (`tvl` in XRP), then the rest by 24h volume. */
export function rankXrplTokens(body: unknown, liquidity: TokenLiquidity[]): XrplTokenRow[] {
  const byKey = new Map<string, XrplTokenRow>();
  for (const row of parseXrplMeta(body)) byKey.set(tokenKey(row.currency, row.issuer), row);
  for (const row of liquidity) {
    if (!(row.ammXrp > 0) || !row.issuer) continue;
    const key = tokenKey(row.currency, row.issuer);
    const hit = byKey.get(key);
    if (hit) {
      hit.ammXrp = Math.max(hit.ammXrp, row.ammXrp);
      if (!hit.name && row.name) hit.name = row.name;
    } else {
      byKey.set(key, {
        currency: row.currency,
        issuer: row.issuer,
        code: decodeCurrencyCode(row.currency),
        name: row.name,
        icon: null,
        volume: row.volume,
        ammXrp: row.ammXrp,
      });
    }
  }
  return [...byKey.values()].sort(compareTokens).slice(0, XRPL_TOKEN_LIMIT);
}
