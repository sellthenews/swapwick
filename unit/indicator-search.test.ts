// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  foldIndicatorText,
  indicatorCatalogEntries,
  indicatorEntryMatches,
  indicatorSearchRank,
} from '../src/indicators/search.ts';

function found(query: string): string[] {
  return indicatorCatalogEntries()
    .filter((entry) => indicatorEntryMatches(entry, query))
    .sort((a, b) => indicatorSearchRank(a, query) - indicatorSearchRank(b, query))
    .map((entry) => entry.kind);
}

test('indicator search narrows the list from the first typed letter', () => {
  const all = indicatorCatalogEntries().length;
  assert.ok(all >= 30);
  assert.equal(found('').length, all);
  assert.equal(found('   ').length, all);
  const r = found('r');
  assert.ok(r.includes('rsi'), 'r finds RSI');
  assert.ok(r.length < all, 'r narrows the list');
  const rs = found('rs');
  assert.ok(rs.includes('rsi'), 'rs finds RSI');
  assert.ok(rs.length <= r.length);
  assert.ok(found('rsi').includes('rsi'));
  assert.equal(found('rsi')[0], 'rsi');
  assert.ok(found('e').includes('ema'));
  assert.ok(found('em').includes('ema'));
  assert.ok(found('ema').includes('ema'));
  assert.ok(found('m').includes('macd'));
  assert.deepEqual(found('macd'), ['macd']);
});

test('indicator search ignores letter case and finds English names and abbreviations', () => {
  assert.ok(found('RSI').includes('rsi'));
  assert.ok(found('Bollinger').includes('bb'));
  assert.deepEqual(found('BOLLINGER'), found('bollinger'));
  assert.ok(found('bb').includes('bb'));
  assert.ok(!found('bb').includes('ribbon'), 'two-letter abbreviations match the start of a word');
  assert.ok(found('vwap').includes('vwap'));
  assert.ok(found('VWAP').includes('vwapAnchor'));
  assert.ok(found('moving average').includes('sma'));
});

test('indicator search finds Polish names with or without diacritics', () => {
  for (const q of ['średnia', 'srednia', 'ŚREDNIA']) {
    const hit = found(q);
    for (const kind of ['sma', 'ema', 'wma']) assert.ok(hit.includes(kind as never), q + ' finds ' + kind);
  }
  for (const q of ['wstęga', 'wstega', 'WSTĘGI']) assert.ok(found(q).includes('bb'), q + ' finds Bollinger');
  assert.ok(found('wolumen').includes('volume'));
  assert.ok(found('zmienność').includes('atr'));
  assert.ok(found('zmiennosc').includes('atr'));
  assert.ok(found('oscylator').includes('rsi'));
  assert.equal(foldIndicatorText('Wstęga ŁÓDŹ'), 'wstega lodz');
});

test('indicator search shows no results only when nothing matches', () => {
  assert.deepEqual(found('zzqq'), []);
  assert.ok(found('rsi bollinger').length === 0 || !found('rsi bollinger').includes('sma'));
});

test('indicator search field filters on input and on mobile keyboard fallbacks', () => {
  const ui = readFileSync(new URL('../src/indicators/ui.ts', import.meta.url), 'utf8');
  for (const ev of ['input', 'compositionend', 'keyup', 'change']) {
    assert.match(ui, new RegExp("els\\.search\\.addEventListener\\('" + ev + "', syncSearch\\)"), ev + ' listener');
  }
});
