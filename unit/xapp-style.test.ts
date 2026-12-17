// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { parseChoice, parseXamanStyle, resolveStyle } from '../src/xapp-style.ts';

test('xAppStyle maps to the four Xaman styles, case-insensitive; unknown or missing means light', () => {
  assert.equal(parseXamanStyle('LIGHT'), 'light');
  assert.equal(parseXamanStyle('DARK'), 'dark');
  assert.equal(parseXamanStyle('Moonlight'), 'moonlight');
  assert.equal(parseXamanStyle('ROYAL'), 'royal');
  assert.equal(parseXamanStyle('neon'), 'light');
  assert.equal(parseXamanStyle(null), 'light');
});

test('Swapwick stays the default; Xaman styles apply only inside the xApp and only after choosing Xaman', () => {
  assert.equal(parseChoice(null), 'swapwick');
  assert.equal(parseChoice('other'), 'swapwick');
  assert.equal(parseChoice('xaman'), 'xaman');
  assert.equal(resolveStyle(true, 'swapwick', 'ROYAL'), null);
  assert.equal(resolveStyle(false, 'xaman', 'ROYAL'), null);
  assert.equal(resolveStyle(true, 'xaman', 'ROYAL'), 'royal');
  assert.equal(resolveStyle(true, 'xaman', null), 'light');
});

test('the style sheet defines all four styles, no font sizes, and keeps html/body alone', () => {
  const css = readFileSync(new URL('../src/xapp-style.css', import.meta.url), 'utf8');
  for (const s of ['light', 'dark', 'moonlight', 'royal']) assert.ok(css.includes(`html.xapp[data-xapp-style="${s}"]`), s);
  assert.doesNotMatch(css, /font-size/);
  assert.doesNotMatch(css, /html\.xapp(\s*,|\s+body)/);
});

test('the colour setting labels exist in all 14 packs', () => {
  const langs = ['ar', 'de', 'en', 'es', 'hi', 'id', 'ja', 'ko', 'pl', 'pt', 'ru', 'tr', 'vi', 'zh'];
  for (const lang of langs) {
    const src = readFileSync(new URL('../src/i18n/packs/' + lang + '.ts', import.meta.url), 'utf8');
    for (const key of ['settings.colors', 'settings.colorsSwapwick', 'settings.colorsXaman']) assert.match(src, new RegExp("'" + key.replace('.', '\\.') + "': '[^']+'"), lang + ' ' + key);
  }
});
