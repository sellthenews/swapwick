// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import './storage';
import type { Candle, IntervalId, PairId } from './sources';
import { bucketStart } from './sources/aggregate';

/** Bump when stored candles for some interval become invalid (older builds saved
 * 15m bars under 30m and daily bars under 1W / 1M). */
export const CANDLE_CACHE_VERSION = 'v2';

const mem = new Map<string, Candle[]>();
const PREFIX = 'opencharts:candles:';
const INDEX_KEY = 'opencharts:candles:index';
const LOCAL_INDEX_KEY = 'opencharts:candles:local-index';
const MAX_SESSION = 8;
const LOCAL_KEEP = 6;
const LOCAL_BARS = 160;

export function candleCacheKey(sourceId: string, pairId: string, intervalId: string): string {
  return `${CANDLE_CACHE_VERSION}:${sourceId}:${pairId}:${intervalId}`;
}

/** True when every candle starts on a bucket of `intervalId` (sorted, no duplicates). */
export function candlesMatchInterval(candles: Candle[], intervalId: string): boolean {
  let prev = -Infinity;
  for (const c of candles) {
    if (bucketStart(c.time, intervalId) !== c.time || c.time <= prev) return false;
    prev = c.time;
  }
  return true;
}

function isCandle(x: unknown): x is Candle {
  if (!x || typeof x !== 'object') return false;
  const c = x as Candle;
  return [c.time, c.open, c.high, c.low, c.close].every((n) => Number.isFinite(n));
}

function readIndex(): string[] {
  try {
    const raw = sessionStorage.getItem(INDEX_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter((k): k is string => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

function writeIndex(keys: string[]): void {
  sessionStorage.setItem(INDEX_KEY, JSON.stringify(keys.slice(-MAX_SESSION)));
}

function readStored(store: Storage, key: string): Candle[] | null {
  const raw = store.getItem(PREFIX + key);
  if (!raw) return null;
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed) || !parsed.length || !parsed.every(isCandle)) return null;
  return parsed;
}

export function getCachedCandles(sourceId: string, pairId: PairId, intervalId: IntervalId, variant = ''): Candle[] | null {
  const key = candleCacheKey(sourceId, pairId, intervalId) + (variant ? `:${variant}` : '');
  const hit = mem.get(key);
  if (hit?.length) return hit;
  try {
    const parsed = readStored(localStorage, key) ?? readStored(sessionStorage, key);
    if (!parsed || !candlesMatchInterval(parsed, intervalId)) return null;
    mem.set(key, parsed);
    return parsed;
  } catch {
    return null;
  }
}

export function setCachedCandles(sourceId: string, pairId: PairId, intervalId: IntervalId, candles: Candle[], variant = ''): void {
  if (!candles.length || !candlesMatchInterval(candles, intervalId)) return;
  const key = candleCacheKey(sourceId, pairId, intervalId) + (variant ? `:${variant}` : '');
  mem.set(key, candles);
  try {
    const slim = candles.length > LOCAL_BARS ? candles.slice(-LOCAL_BARS) : candles;
    localStorage.setItem(PREFIX + key, JSON.stringify(slim));
    const localIndex = JSON.parse(localStorage.getItem(LOCAL_INDEX_KEY) || '[]') as unknown;
    const keys = (Array.isArray(localIndex) ? localIndex.filter((k): k is string => typeof k === 'string') : []).filter((k) => k !== key);
    keys.push(key);
    while (keys.length > LOCAL_KEEP) {
      const drop = keys.shift();
      if (drop) localStorage.removeItem(PREFIX + drop);
    }
    localStorage.setItem(LOCAL_INDEX_KEY, JSON.stringify(keys));
  } catch {
    /* quota or private mode */
  }
  try {
    sessionStorage.setItem(PREFIX + key, JSON.stringify(candles));
    const index = readIndex().filter((k) => k !== key);
    index.push(key);
    while (index.length > MAX_SESSION) {
      const drop = index.shift();
      if (drop) sessionStorage.removeItem(PREFIX + drop);
    }
    writeIndex(index);
  } catch {
    /* quota or private mode */
  }
}
