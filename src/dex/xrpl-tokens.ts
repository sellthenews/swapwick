import { orientStablecoinPair } from '../usd-stable';
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { getStocksProxyUrl } from '../config';
import { decodeXrplCurrency, geckoXrplPoolAddress, type DexPairRef } from '../sources/ledger-tokens';

export interface XrplTokenRow {
  currency: string;
  issuer: string;
  code: string;
  name: string | null;
  icon: string | null;
  volume: number;
  /** Sum of the token's AMM pools, both sides, valued in XRP. */
  ammXrp: number;
}

const TTL_MS = 6 * 60 * 60 * 1000;
const STORAGE_KEY = 'opencharts:xrpl-tokens:v3';

export interface AmmRankFile {
  updatedAt?: string;
  tokens?: Array<{ currency?: string; issuer?: string; ammXrp?: number }>;
}

function rankKey(currency: string, issuer: string): string {
  return `${decodeXrplCurrency(currency).toUpperCase()}:${issuer}`;
}

/** Overlay the published AMM file. Tokens with a pool sort first; the rest stay in volume order. */
export function applyAmmRank(rows: XrplTokenRow[], rank: unknown): XrplTokenRow[] {
  const file = rank && typeof rank === 'object' ? (rank as AmmRankFile) : null;
  const listed = Array.isArray(file?.tokens) ? file.tokens : Array.isArray(rank) ? (rank as AmmRankFile['tokens']) : [];
  if (!listed?.length) return sortXrplTokenRows(rows).slice(0, 400);
  const sizes = new Map<string, number>();
  for (const row of listed) {
    const currency = String(row?.currency ?? '');
    const issuer = String(row?.issuer ?? '');
    const ammXrp = Number(row?.ammXrp);
    if (!currency || !issuer || !(ammXrp > 0)) continue;
    const key = rankKey(currency, issuer);
    sizes.set(key, Math.max(sizes.get(key) ?? 0, ammXrp));
  }
  const seen = new Set<string>();
  const merged: XrplTokenRow[] = rows.map((row) => {
    const key = rankKey(row.currency || row.code, row.issuer);
    seen.add(key);
    const ammXrp = sizes.get(key);
    return ammXrp == null ? row : { ...row, ammXrp: Math.max(row.ammXrp, ammXrp) };
  });
  for (const [key, ammXrp] of sizes) {
    if (seen.has(key)) continue;
    const split = key.lastIndexOf(':');
    const code = key.slice(0, split);
    const issuer = key.slice(split + 1);
    merged.push({ currency: code, issuer, code, name: null, icon: null, volume: 0, ammXrp });
  }
  return sortXrplTokenRows(merged).slice(0, 400);
}

let cache: { at: number; pairs: DexPairRef[] } | null = null;
let lastVolumeSplit = 0;

export function xrplVolumeGroupSize(): number {
  return lastVolumeSplit;
}
let inflight: Promise<DexPairRef[]> | null = null;
const icons = new Map<string, string>();

function iconKey(code: string, issuer: string): string {
  return `${code.toUpperCase()}.${issuer}`;
}

export function xrplListedIcon(code: string, issuer: string): string | null {
  return icons.get(iconKey(code, issuer)) ?? null;
}

function rememberIcon(row: XrplTokenRow): void {
  if (row.icon) icons.set(iconKey(row.code, row.issuer), row.icon);
}

export function pairsFromXrplRows(rows: XrplTokenRow[]): DexPairRef[] {
  lastVolumeSplit = volumeGroupSize(rows);
  const pairs: DexPairRef[] = [];
  for (const row of rows) {
    if (!row.code || !row.issuer) continue;
    rememberIcon(row);
    const address = geckoXrplPoolAddress(row.currency || row.code, row.issuer, 'XRP');
    const code = decodeXrplCurrency(row.code);
    pairs.push(orientStablecoinPair({
      id: `gt:xrpl:${address}`,
      networkId: 'xrpl',
      kind: 'gt',
      label: `${code}/XRP`,
      base: code,
      quote: 'XRP',
      native: address,
      address,
      baseIssuer: row.issuer,
      name: row.name ?? undefined,
    }));;
  }
  return pairs;
}

function readStored(): DexPairRef[] | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at?: number; ranked?: boolean; rows?: XrplTokenRow[] };
    if (!parsed.ranked || !parsed.at || !Array.isArray(parsed.rows) || Date.now() - parsed.at > TTL_MS) return null;
    return pairsFromXrplRows(parsed.rows);
  } catch {
    return null;
  }
}

function writeStored(rows: XrplTokenRow[]): void {
  if (!rows.some((row) => row.ammXrp > 0)) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ at: Date.now(), ranked: true, rows }));
  } catch {
    /* quota */
  }
}

const VOLUME_LEAD = 20;

function rowKey(row: XrplTokenRow): string {
  return `${row.code.toUpperCase()}:${row.issuer}`;
}

/** How many leading rows are the 24h-volume group. The rest are ordered by AMM size. */
export function volumeGroupSize(rows: XrplTokenRow[]): number {
  let positive = 0;
  for (const row of rows) if (row.volume > 0) positive += 1;
  return Math.min(VOLUME_LEAD, positive, rows.length);
}

/** Top 20 by 24h volume in XRP, then everyone else by AMM pool size. No duplicates. */
export function sortXrplTokenRows(rows: XrplTokenRow[]): XrplTokenRow[] {
  const unique = new Map<string, XrplTokenRow>();
  for (const row of rows) {
    const key = rowKey(row);
    const prev = unique.get(key);
    if (!prev || row.volume > prev.volume || (row.volume === prev.volume && row.ammXrp > prev.ammXrp)) unique.set(key, row);
  }
  const all = [...unique.values()];
  const byVolume = [...all].sort((a, b) => b.volume - a.volume || b.ammXrp - a.ammXrp || a.code.localeCompare(b.code));
  const lead = byVolume.filter((row) => row.volume > 0).slice(0, VOLUME_LEAD);
  const leadKeys = new Set(lead.map(rowKey));
  const rest = all
    .filter((row) => !leadKeys.has(rowKey(row)))
    .sort((a, b) => {
      const aAmm = a.ammXrp > 0;
      const bAmm = b.ammXrp > 0;
      if (aAmm !== bAmm) return aAmm ? -1 : 1;
      if (a.ammXrp !== b.ammXrp) return b.ammXrp - a.ammXrp;
      return b.volume - a.volume || a.code.localeCompare(b.code);
    });
  return [...lead, ...rest];
}

/** Usable https icon from a token list row, or null for placeholders such as '.../icon/null.null'. */
export function listedIconUrl(icon: unknown): string | null {
  if (typeof icon !== 'string') return null;
  let raw = icon.trim();
  const ipfs = /^ipfs:\/\/(?:ipfs\/)?(.+)$/i.exec(raw);
  if (ipfs) raw = 'https://ipfs.io/ipfs/' + ipfs[1]!.replace(/^\/+/, '');
  else if (/^http:\/\//i.test(raw)) raw = 'https://' + raw.slice(7);
  if (!raw.startsWith('https://')) return null;
  if (/\/(null|undefined)(\.(null|undefined|png|jpe?g|svg|webp|gif))?$/i.test(raw) || /\/missing\.png$/i.test(raw)) return null;
  return raw;
}

function rowsFromBody(body: unknown): XrplTokenRow[] {
  const tokens = body && typeof body === 'object' ? (body as { tokens?: unknown[] }).tokens : null;
  if (!Array.isArray(tokens)) return [];
  const out: XrplTokenRow[] = [];
  for (const row of tokens) {
    if (!row || typeof row !== 'object') continue;
    const token = row as XrplTokenRow & { meta?: { token?: { name?: unknown; icon?: unknown } }; metrics?: { volume_24h?: unknown }; ammXrp?: unknown };
    const ammXrp = Number(token.ammXrp);
    if (typeof token.code === 'string' && typeof token.issuer === 'string' && typeof token.volume === 'number') {
      out.push({ ...token, ammXrp: Number.isFinite(ammXrp) ? ammXrp : 0 });
      continue;
    }
    const currency = String((token as { currency?: unknown }).currency ?? '');
    const issuer = String(token.issuer ?? '');
    if (!currency || !issuer) continue;
    // Token icon first, then the issuer icon (e.g. Ripplefox XLM, Opulence); ipfs:// goes through an HTTPS gateway.
    const icon = [token.meta?.token?.icon, (token.meta as { issuer?: { icon?: unknown } } | undefined)?.issuer?.icon]
      .map(listedIconUrl)
      .find((url) => url !== null) ?? null;
    const name = token.meta?.token?.name;
    const volume = Number(token.metrics?.volume_24h);
    out.push({
      currency,
      issuer,
      code: decodeXrplCurrency(currency),
      name: typeof name === 'string' && name.trim() ? name.trim() : null,
      icon,
      volume: Number.isFinite(volume) ? volume : 0,
      ammXrp: Number.isFinite(ammXrp) ? ammXrp : 0,
    });
  }
  return sortXrplTokenRows(out).slice(0, 400);
}

const XRPLMETA_TOKENS = 'https://s1.xrplmeta.org/tokens?limit=400&sort_by=volume_24h';

async function fetchAmmRank(): Promise<unknown> {
  try {
    const url = new URL('./amm-rank.json', document.baseURI).href;
    const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function fetchSnapshotRows(): Promise<XrplTokenRow[]> {
  try {
    const url = new URL('./token-snapshot.json', document.baseURI).href;
    const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(2500) });
    if (!res.ok) return [];
    return rowsFromBody(await res.json());
  } catch {
    return [];
  }
}

function refreshTokenRowsLater(): void {
  const proxy = getStocksProxyUrl();
  if (!proxy) return;
  void (async () => {
    try {
      const res = await fetch(`${proxy}/dex/xrpl/tokens`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
      if (!res.ok) return;
      const rows = applyAmmRank(rowsFromBody(await res.json()), await fetchAmmRank());
      if (!rows.length) return;
      const pairs = pairsFromXrplRows(rows);
      cache = { at: Date.now(), pairs };
      writeStored(rows);
      window.dispatchEvent(new CustomEvent('opencharts:xrpl-tokens'));
    } catch {
      /* the snapshot stays on screen */
    }
  })();
}

async function fetchRows(): Promise<XrplTokenRow[]> {
  const snap = await fetchSnapshotRows();
  if (snap.length) {
    refreshTokenRowsLater();
    return snap;
  }
  const proxy = getStocksProxyUrl();
  const urls = proxy ? [`${proxy}/dex/xrpl/tokens`, XRPLMETA_TOKENS] : [XRPLMETA_TOKENS];
  let last = 'no token list';
  let rows: XrplTokenRow[] = [];
  for (const url of urls) {
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
      if (!res.ok) {
        last = `HTTP ${res.status}`;
        continue;
      }
      rows = rowsFromBody(await res.json());
      if (rows.length) break;
    } catch (err) {
      last = err instanceof Error ? err.message : String(err);
    }
  }
  if (!rows.length) throw new Error(last);
  return applyAmmRank(rows, await fetchAmmRank());
}

/** XRPL tokens, largest AMM pool first. Tokens with no pool follow, by 24h volume. Cached for six hours once AMM sizes are present. */
export async function loadXrplTokenPairs(): Promise<DexPairRef[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.pairs;
  const stored = readStored();
  if (stored?.length) {
    cache = { at: Date.now(), pairs: stored };
    return stored;
  }
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const rows = await fetchRows();
      const pairs = pairsFromXrplRows(rows);
      if (pairs.length) {
        cache = { at: Date.now(), pairs };
        writeStored(rows);
      }
      return pairs.length ? pairs : cache?.pairs ?? [];
    } catch {
      return cache?.pairs ?? [];
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}
