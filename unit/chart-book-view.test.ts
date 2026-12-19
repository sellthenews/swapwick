// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');

test('Chart | Book switch sits in the chart column above the chart', () => {
  const col = html.indexOf('<div class="chart-column">');
  const sw = html.indexOf('id="chart-view-switch"');
  const pane = html.indexOf('id="chart-book-pane"');
  const charts = html.indexOf('<div id="charts"');
  assert.ok(col > 0 && sw > col && pane > sw && charts > pane);
  assert.match(html, /data-chart-view="chart"/);
  assert.match(html, /data-chart-view="book"/);
  assert.match(css, /html\.chart-book-on \.chart-column > #charts \{ display: none !important; \}/);
});

test('the DEX panel tab row no longer offers the Book tab', () => {
  const tabs = panel.slice(panel.indexOf('<div class="dex-tabs"'), panel.indexOf('<div class="dex-body"'));
  assert.doesNotMatch(tabs, /data-dex-tab="book"/);
  for (const id of ['account', 'trade', 'swap', 'amm']) assert.match(tabs, new RegExp('data-dex-tab="' + id + '"'));
});

test('a saved DEX tab "book" falls back to Swap', () => {
  assert.match(panel, /if \(raw === 'book'\) return 'swap';/);
  assert.doesNotMatch(panel, /raw === 'book' \|\| raw === 'trade'/);
});

test('the book view loads and repaints the order book like the old Book tab', () => {
  assert.match(panel, /tab === 'swap' \|\| bookView\) void loadBook\(\)/);
  assert.match(panel, /if \(bookView\) scheduleBookPaint\(\);/);
  assert.match(panel, /function renderBookPane\(\)/);
});

test('tapping a book price fills the Trade Limit price', () => {
  assert.match(panel, /bookPane\.addEventListener\('click'/);
  assert.match(panel, /function useBookPrice\(price: number\)/);
  assert.match(panel, /orderType = 'limit';/);
});

test('Chart | Book buttons get a 40 px touch area on phones and in the xApp without changing the look or font', () => {
  const tail = css.slice(css.indexOf('/* Chart | Book switch on phones'));
  assert.ok(tail.length > 0);
  assert.match(tail, /@media \(max-width: 900px\) \{\s*\.chart-view-switch button \{ position: relative; \}\s*\.chart-view-switch button::before \{ content: ""; position: absolute; left: 0; right: 0; top: 50%; height: 40px;/);
  assert.match(tail, /html\.xapp \.chart-view-switch button::before \{[^}]*height: 40px;/);
  const rules = tail.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(rules, /font-size/);
  assert.match(css, /\.chart-view-switch button \{ min-height: 30px; padding: 0 14px;[^}]*font-size: 12\.5px;/);
  assert.match(css, /\.chart-view-switch button \{ min-height: 28px; padding: 0 12px; \}/);
});
