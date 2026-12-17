// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { CHART_TYPE_HLC_KEY, CHART_TYPE_IDS, CHART_TYPE_KEY, DEFAULT_CHART_TYPE, loadChartType, saveChartType } from '../src/chart-types.ts';

function memory(init: Record<string, string> = {}) {
  const data = new Map(Object.entries(init));
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
  return data;
}

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('HLC area is the default chart style, and the other styles stay available', () => {
  assert.equal(DEFAULT_CHART_TYPE, 'hlc-area');
  assert.ok(CHART_TYPE_IDS.includes('candles'));
  assert.ok(CHART_TYPE_IDS.includes('hlc-area'));
  memory();
  assert.equal(loadChartType(), 'hlc-area');
});

test('a stored candles default moves to HLC area once; a style picked later is kept', () => {
  const data = memory({ [CHART_TYPE_KEY]: 'candles' });
  assert.equal(loadChartType(), 'hlc-area');
  saveChartType('candles');
  assert.equal(data.get(CHART_TYPE_HLC_KEY), '1');
  assert.equal(loadChartType(), 'candles');
});

test('a style the user chose earlier (not candles) is kept', () => {
  memory({ [CHART_TYPE_KEY]: 'line' });
  assert.equal(loadChartType(), 'line');
});

test('xApp tabs start with Chart, then Trade, and the xApp opens on Chart', () => {
  const nav = html.slice(html.indexOf('<nav id="xapp-tabs"'));
  const order = [...nav.slice(0, nav.indexOf('</nav>')).matchAll(/data-xapp-panel="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['chart', 'trade', 'tokens', 'stars', 'activity']);
  const xapp = readFileSync(new URL('../src/dex/xapp.ts', import.meta.url), 'utf8');
  assert.match(xapp, /setXappPanel\('chart'\);/);
  assert.doesNotMatch(xapp, /setXappPanel\('trade'\);\n  window/);
  assert.equal((html.match(/dataset\.xappTab = 'chart';/g) ?? []).length, 2);
});

test('web mobile bottom tabs start with Market (the chart)', () => {
  const nav = html.slice(html.indexOf('<nav id="mobile-nav"'));
  const order = [...nav.slice(0, nav.indexOf('</nav>')).matchAll(/data-dock="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['market', 'tokens', 'stars', 'activity']);
});

test('the policy row carries the independence statement, shown only on the xApp Chart tab', () => {
  assert.match(html, /class="xapp-foot-affiliation" data-i18n="xapp.affiliation"/);
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.xapp-foot-affiliation \{\s*display: none;/);
  assert.match(css, /html\.xapp:not\(\[data-xapp-tab="chart"\]\) #app \.site-foot \{\s*display: none !important;/);
  const keep = readFileSync(new URL('../src/sizes-keep-look.css', import.meta.url), 'utf8');
  assert.match(keep, /bottom: var\(--xapp-bottom\) !important;/);
});
