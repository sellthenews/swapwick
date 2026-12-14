// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const LANGS = ['ar', 'de', 'en', 'es', 'hi', 'id', 'ja', 'ko', 'pl', 'pt', 'ru', 'tr', 'vi', 'zh'];

/** Keys of the messages object (the landing object is a separate export). */
const keysOf = (lang: string): Map<string, string> => {
  const src = readFileSync(new URL('../src/i18n/packs/' + lang + '.ts', import.meta.url), 'utf8');
  const end = src.indexOf('export const landing');
  const body = end > 0 ? src.slice(0, end) : src;
  const out = new Map<string, string>();
  for (const m of body.matchAll(/^\s*'([^']+)'\s*:\s*'((?:[^'\\]|\\.)*)'/gm)) out.set(m[1], m[2]);
  return out;
};

const placeholders = (s: string): string => (s.match(/\{[a-zA-Z0-9_]+\}/g) ?? []).sort().join(',');

test('every English UI key exists in all 14 language packs', () => {
  const en = keysOf('en');
  assert.ok(en.size > 700, 'en keys ' + en.size);
  for (const lang of LANGS) {
    const pack = keysOf(lang);
    const missing = [...en.keys()].filter((k) => !pack.has(k));
    assert.deepEqual(missing, [], lang + ' is missing keys');
  }
});

test('the wick toggle and the sign sentences are translated, not English fallbacks', () => {
  const keys = ['menu.hideWicks', 'dex.signLimitBuy', 'dex.signLimitSell', 'dex.limitBuy', 'dex.limitSell', 'dex.signMarketBuy', 'dex.signMarketSell', 'dex.signSwap', 'dex.signCancel', 'dex.signAmmDeposit', 'dex.signAmmWithdraw', 'dex.signAmmWithdrawAll'];
  const en = keysOf('en');
  for (const lang of LANGS) {
    const pack = keysOf(lang);
    for (const key of keys) {
      const v = pack.get(key);
      assert.ok(v && v.length > 2, lang + ' ' + key);
      if (lang !== 'en') assert.notEqual(v, en.get(key), lang + ' ' + key + ' is English');
      assert.equal(placeholders(v!), placeholders(en.get(key)!), lang + ' ' + key + ' placeholders');
    }
  }
});

test('placeholders of every translated key match the English text', () => {
  const en = keysOf('en');
  for (const lang of LANGS) {
    const pack = keysOf(lang);
    for (const [k, v] of en) {
      const t = pack.get(k);
      if (t !== undefined) assert.equal(placeholders(t), placeholders(v), lang + ' ' + k);
    }
  }
});
