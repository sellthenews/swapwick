// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const LANGS = ['ar', 'de', 'en', 'es', 'hi', 'id', 'ja', 'ko', 'pl', 'pt', 'ru', 'tr', 'vi', 'zh'];
const pack = (lang: string): string => readFileSync(new URL('../src/i18n/packs/' + lang + '.ts', import.meta.url), 'utf8');
const read = (lang: string, key: string): string | undefined => pack(lang).match(new RegExp("'" + key.replace('.', '\\.') + "': '([^']*)'"))?.[1];

test('the signed note and the rejected note exist in all 14 packs, each in its own language', () => {
  assert.equal(read('en', 'xapp.signed'), 'Signed');
  assert.equal(read('pl', 'xapp.signed'), 'Podpisane');
  assert.equal(read('pl', 'xapp.rejected'), 'Odrzucono. Nic nie wysłano.');
  for (const lang of LANGS) {
    for (const key of ['xapp.signed', 'xapp.rejected']) {
      const v = read(lang, key);
      assert.ok(v && v.length > 2, lang + ' ' + key);
      if (lang !== 'en') assert.notEqual(v, read('en', key), lang + ' ' + key + ' is English');
    }
  }
});

test('the "checking the result" notes are gone from every pack: Xaman\'s answer is final', () => {
  for (const lang of LANGS) {
    for (const key of ['xapp.signedChecking', 'xapp.signedUnknown', 'xapp.done']) assert.equal(read(lang, key), undefined, lang + ' ' + key);
  }
});
