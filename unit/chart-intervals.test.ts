// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

function memStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
}
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: memStore() });
Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: memStore() });
if (typeof (globalThis as { location?: unknown }).location === 'undefined') {
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('https://swapwick-dev.pages.dev/') });
}

const { dex } = await import('../src/sources/dex');
const { aggregateTrades } = await import('../src/sources/ledger-rpc');
const { bucketStart } = await import('../src/sources/aggregate');
const cache = await import('../src/candle-cache');

const DAY = 86_400;
const SOLO = 'gt:xrpl:534F4C4F00000000000000000000000000000000.rsoLo2S1kiGeCcn6hCUXVrCpGMWLrRrLZz_XRP';
const XAH_EVR = 'book:xahau:XAH:EVR.rEvernodee8dJLaFsujS6q1EiXvZYmHXr8';

const geckoCalls: string[] = [];
let geckoRows: Record<string, number[][]> = {};
let xahauRows: unknown[] = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

(globalThis as { fetch: unknown }).fetch = async (input: unknown) => {
  const url = String(input);
  const gt = /\/ohlcv\/(minute|hour|day)\?([^#]*)/.exec(url);
  if (gt) {
    const params = new URLSearchParams(gt[2]);
    const key = `${gt[1]}:${params.get('aggregate')}`;
    geckoCalls.push(`${key}:limit=${params.get('limit')}`);
    const list = geckoRows[key] ?? [];
    return json({ data: { attributes: { ohlcv_list: list } } });
  }
  if (url.includes('data.xahau.network/v1/iou/exchanges/')) return json(xahauRows);
  return json({ error: 'not mocked' }, 404);
};

/** Bars spaced `step` apart ending at `end`, newest first like GeckoTerminal. */
function bars(end: number, step: number, count: number, price = (i: number) => 1 + (i % 7) / 100): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < count; i++) {
    const t = end - i * step;
    const o = price(i);
    const c = price(i + 1);
    out.push([t, o, Math.max(o, c) + 0.01, Math.min(o, c) - 0.01, c, 10]);
  }
  return out;
}

function steps(c: { time: number }[]): number[] {
  return [...new Set(c.slice(1).map((x, i) => x.time - c[i]!.time))];
}

// Friday 2026-12-18 00:00 UTC
const FRI = Date.UTC(2026, 11, 18) / 1000;

test('GeckoTerminal 30m is built from 15m bars', async () => {
  geckoCalls.length = 0;
  const end = FRI + 13 * 3600 + 30 * 60;
  geckoRows = { 'minute:15': bars(end, 900, 96) };
  const c = await dex.fetchCandles(SOLO, '30m');
  assert.ok(geckoCalls.some((x) => x.startsWith('minute:15')), geckoCalls.join(','));
  assert.deepEqual(steps(c), [1800]);
  assert.ok(c.length === 48 || c.length === 49, `n=${c.length}`);
  for (const x of c) assert.equal(x.time % 1800, 0);
});

test('GeckoTerminal 1W is built from daily bars on Monday weeks', async () => {
  geckoCalls.length = 0;
  geckoRows = { 'day:1': bars(FRI, DAY, 70) };
  const c = await dex.fetchCandles(SOLO, '1W');
  assert.ok(geckoCalls.some((x) => x.startsWith('day:1')), geckoCalls.join(','));
  assert.ok(c.length >= 10 && c.length <= 11, `weeks=${c.length}`);
  assert.deepEqual(steps(c), [7 * DAY]);
  for (const x of c) assert.equal(new Date(x.time * 1000).getUTCDay(), 1, new Date(x.time * 1000).toISOString());
});

test('GeckoTerminal 1M is built from daily bars on the 1st of each month', async () => {
  geckoRows = { 'day:1': bars(FRI, DAY, 120) };
  const c = await dex.fetchCandles(SOLO, '1M');
  assert.ok(c.length >= 4 && c.length <= 5, `months=${c.length}`);
  for (const x of c) assert.equal(new Date(x.time * 1000).getUTCDate(), 1);
});

test('GeckoTerminal native intervals stay unchanged (1h, 4h, 1D, 15m)', async () => {
  geckoRows = {
    'hour:1': bars(FRI + 13 * 3600, 3600, 50),
    'hour:4': bars(FRI + 12 * 3600, 4 * 3600, 50),
    'day:1': bars(FRI, DAY, 50),
    'minute:15': bars(FRI + 13 * 3600, 900, 50),
  };
  assert.deepEqual(steps(await dex.fetchCandles(SOLO, '1h')), [3600]);
  assert.deepEqual(steps(await dex.fetchCandles(SOLO, '4h')), [4 * 3600]);
  assert.deepEqual(steps(await dex.fetchCandles(SOLO, '1D')), [DAY]);
  assert.deepEqual(steps(await dex.fetchCandles(SOLO, '15m')), [900]);
});

test('1M live poll asks for enough daily bars to rebuild the month', async () => {
  geckoCalls.length = 0;
  geckoRows = { 'day:1': bars(FRI, DAY, 120) };
  await dex.fetchCandles(SOLO, '1M', { limit: 3 });
  const call = geckoCalls.find((x) => x.startsWith('day:1'))!;
  const limit = Number(/limit=(\d+)/.exec(call)![1]);
  assert.ok(limit >= 31, call);
});

function xahauTrade(iso: string, tokenPerXah: number) {
  // price = base_amount / counter_amount
  return { base_amount: tokenPerXah * 100, counter_amount: 100, executed_time: iso };
}

test('aggregateTrades sorts newest-first trades before assigning open and close', () => {
  const t0 = FRI + 3600;
  const trades = [
    { time: t0 + 1800, price: 3, volume: 1 },
    { time: t0 + 600, price: 5, volume: 1 },
    { time: t0 + 60, price: 2, volume: 1 },
  ];
  const [bar] = aggregateTrades(trades, 3600, '1h');
  assert.equal(bar!.open, 2);
  assert.equal(bar!.close, 3);
  assert.equal(bar!.high, 5);
  assert.equal(bar!.low, 2);
});

test('aggregateTrades uses Monday weeks and calendar months when given the interval', () => {
  const thu = Date.UTC(2026, 11, 17) / 1000;
  const mon = Date.UTC(2026, 11, 14) / 1000;
  const trades = [
    { time: thu + 3600, price: 1, volume: 1 },
    { time: mon + 3600, price: 1, volume: 1 },
  ];
  const weeks = aggregateTrades(trades, 7 * DAY, '1W');
  assert.deepEqual(weeks.map((w) => w.time), [mon]);
  const months = aggregateTrades(trades, 30 * DAY, '1M');
  assert.deepEqual(months.map((m) => m.time), [Date.UTC(2026, 11, 1) / 1000]);
});

test('Xahau XAH/EVR: newest-first feed gives chronological OHLC and Monday weeks', async () => {
  // Newest first, as data.xahau.network returns with descending=true.
  xahauRows = [
    xahauTrade('2026-12-18T11:00:00Z', 0.23),
    xahauTrade('2026-12-17T09:00:00Z', 0.21),
    xahauTrade('2026-12-15T09:00:00Z', 0.25),
    xahauTrade('2026-12-14T01:00:00Z', 0.2),
    xahauTrade('2026-12-11T09:00:00Z', 0.22),
    xahauTrade('2026-12-07T09:00:00Z', 0.19),
  ];
  const w = await dex.fetchCandles(XAH_EVR, '1W');
  assert.deepEqual(w.map((x) => x.time), [Date.UTC(2026, 11, 7) / 1000, Date.UTC(2026, 11, 14) / 1000]);
  const last = w[1]!;
  assert.equal(last.open, 0.2);
  assert.equal(last.close, 0.23);
  assert.equal(last.high, 0.25);
  assert.equal(last.low, 0.2);
  const h = await dex.fetchCandles(XAH_EVR, '1h');
  assert.equal(h[h.length - 1]!.close, 0.23);
});

test('Xahau XAH/EVR 1M with trades in a single month returns that one candle', async () => {
  xahauRows = [
    xahauTrade('2026-12-18T11:00:00Z', 0.23),
    xahauTrade('2026-12-10T09:00:00Z', 0.21),
    xahauTrade('2026-12-07T09:00:00Z', 0.19),
  ];
  const m = await dex.fetchCandles(XAH_EVR, '1M');
  assert.equal(m.length, 1);
  assert.equal(m[0]!.time, Date.UTC(2026, 11, 1) / 1000);
  assert.equal(m[0]!.open, 0.19);
  assert.equal(m[0]!.close, 0.23);
});

const candle = (time: number) => ({ time, open: 1, high: 1.1, low: 0.9, close: 1, volume: 1 });

test('candle cache uses v2 keys and drops series that do not match the interval', () => {
  assert.equal(cache.CANDLE_CACHE_VERSION, 'v2');
  assert.equal(cache.candleCacheKey('dex', 'p', '1W'), 'v2:dex:p:1W');
  const monday = Date.UTC(2026, 11, 14) / 1000;
  const dailyUnderWeekly = [candle(monday), candle(monday + DAY), candle(monday + 2 * DAY)];
  assert.equal(cache.candlesMatchInterval(dailyUnderWeekly, '1W'), false);
  assert.equal(cache.candlesMatchInterval([candle(monday), candle(monday + 7 * DAY)], '1W'), true);
  const thu = Date.UTC(2026, 11, 17) / 1000;
  assert.equal(cache.candlesMatchInterval([candle(thu)], '1W'), false);
  assert.equal(cache.candlesMatchInterval([candle(FRI + 900), candle(FRI + 1800)], '30m'), false);
  assert.equal(cache.candlesMatchInterval([candle(FRI), candle(FRI + 1800)], '30m'), true);
  assert.equal(cache.candlesMatchInterval([candle(Date.UTC(2026, 11, 2) / 1000)], '1M'), false);

  // Old build saved daily bars under the unversioned 1W key: ignored.
  localStorage.setItem('opencharts:candles:dex:oldpair:1W', JSON.stringify(dailyUnderWeekly));
  assert.equal(cache.getCachedCandles('dex', 'oldpair', '1W'), null);
  // Mismatched series are never written, matching ones round-trip.
  cache.setCachedCandles('dex', 'badpair', '1W', dailyUnderWeekly);
  assert.equal(cache.getCachedCandles('dex', 'badpair', '1W'), null);
  const weekly = [candle(monday), candle(monday + 7 * DAY)];
  cache.setCachedCandles('dex', 'goodpair', '1W', weekly);
  assert.deepEqual(cache.getCachedCandles('dex', 'goodpair', '1W'), weekly);
});

test('switching interval resets zoom/scroll to the newest candles, placeholder aligns to the bucket', () => {
  const src = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('function setChartInterval('), src.indexOf('function refreshLangChrome('));
  assert.match(fn, /intervalId = id;\s*(\/\/[^\n]*\n\s*)*fitNextLoad = true;/);
  assert.match(src, /const resetView = fitNextLoad;/);
  assert.match(src, /const time = bucketStart\(Math\.floor\(Date\.now\(\) \/ 1000\), intervalId\);/);
  const now = Date.UTC(2026, 11, 18, 13, 45) / 1000;
  assert.equal(bucketStart(now, '1W'), Date.UTC(2026, 11, 14) / 1000);
  assert.equal(bucketStart(now, '1M'), Date.UTC(2026, 11, 1) / 1000);
  assert.equal(bucketStart(now, '1h'), Date.UTC(2026, 11, 18, 13) / 1000);
});
