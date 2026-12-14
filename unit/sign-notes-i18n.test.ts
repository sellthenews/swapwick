// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const LANGS = ['ar', 'de', 'en', 'es', 'hi', 'id', 'ja', 'ko', 'pl', 'pt', 'ru', 'tr', 'vi', 'zh'];
const read = (lang: string, key: string): string | undefined => {
  const src = readFileSync(new URL('../src/i18n/packs/' + lang + '.ts', import.meta.url), 'utf8');
  return src.match(new RegExp("'" + key.replace('.', '\\.') + "': '([^']*)'"))?.[1];
};

test('the post-sign notes exist in all 14 packs, each in its own language', () => {
  const en = { checking: read('en', 'xapp.signedChecking'), unknown: read('en', 'xapp.signedUnknown'), done: read('en', 'xapp.done') };
  assert.equal(en.checking, 'Signed. Checking the result…');
  assert.equal(read('pl', 'xapp.signedChecking'), 'Podpisano. Sprawdzam wynik…');
  assert.equal(read('pl', 'xapp.signedUnknown'), 'Podpisano. Wynik sprawdź w Xaman lub w Historii.');
  for (const lang of LANGS) {
    for (const key of ['xapp.signedChecking', 'xapp.signedUnknown', 'xapp.done']) {
      const v = read(lang, key);
      assert.ok(v && v.length > 2, lang + ' ' + key);
      if (lang !== 'en') assert.notEqual(v, read('en', key), lang + ' ' + key + ' is English');
    }
  }
});
