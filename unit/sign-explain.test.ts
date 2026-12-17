// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');

test('xApp: Trade and Swap show a review first; the Xaman sheet opens only from its confirm button', () => {
  const stops = panel.match(/if \(!publish\(\) \|\| seq !== reviewSeq \|\| reviewProblem\(\)\) return;\n\s*if \(xappActive\(\)\) return;\n\s*void sign\(\);/g) ?? [];
  assert.equal(stops.length, 2, 'previewTrade and previewSwap stop before sign() in the xApp');
  assert.match(panel, /data-sign-explain/);
  assert.match(panel, /data-sign-cancel/);
  assert.match(panel, /if \(xappActive\(\) && preview\.explain\) return explainReview\(\);/);
});

test('the xApp review lines are translated keys, not hard-coded English', () => {
  const block = panel.slice(panel.indexOf('function explainReview'));
  assert.ok(block.length > 100);
  for (const key of ['dex.preview', 'dex.sign', 'dex.cancel']) assert.ok(panel.includes(`t('${key}')`), key);
  for (const key of ['dex.slippage', 'dex.limitNote', 'dex.marketNote', 'xapp.oneSign', 'dex.youPay', 'dex.youReceive']) assert.ok(panel.includes(`t('${key}')`), key);
});

test('fees branch: the xApp review card and the xApp AMM/trust previews say Swapwick charges no fee', () => {
  const explainEnds = panel.match(/t\('xapp\.feeLine'\),\n\s*\],/g) ?? [];
  assert.equal(explainEnds.length, 3, 'trade limit, trade market and swap review lines end with xapp.feeLine');
  assert.match(panel, /xappActive\(\) && l === t\('xapp\.oneSign'\) \? t\('xapp\.feeLine'\) : l/);
});

test('xapp.feeLine says Swapwick charges no fee, in all 14 packs, each in its own language', () => {
  const langs = ['ar', 'de', 'en', 'es', 'hi', 'id', 'ja', 'ko', 'pl', 'pt', 'ru', 'tr', 'vi', 'zh'];
  const val = (lang: string) => readFileSync(new URL('../src/i18n/packs/' + lang + '.ts', import.meta.url), 'utf8').match(/'xapp\.feeLine': '((?:[^'\\]|\\.)*)'/)?.[1];
  assert.equal(val('en'), '1 signature. No Swapwick fee. The network fee is shown in Xaman before you sign.');
  assert.equal(val('pl'), '1 podpis. Bez opłaty Swapwick. Opłata sieci jest pokazana w Xaman przed podpisem.');
  for (const lang of langs) {
    const v = val(lang);
    assert.ok(v && v.length > 10, lang);
    if (lang !== 'en') assert.notEqual(v, val('en'), lang + ' is English');
  }
});

test('xApp: Add trust line shows the trust-line review first; desktop still signs at once', () => {
  assert.match(panel, /if \(!xappActive\(\)\) void sign\(\);/);
  assert.match(panel, /if \(xappActive\(\) && isTrustAddPreview\(\)\) return trustAddReview\(\);/);
  const card = panel.slice(panel.indexOf('function trustAddReview'), panel.indexOf('function isCancelPreview'));
  for (const key of ['xapp.trustWhat', 'xapp.trustIssuer', 'dex.reserveNote', 'xapp.feeLine', 'dex.sign', 'dex.cancel']) assert.ok(card.includes(`t('${key}')`), key);
  assert.match(card, /data-sign-cancel/);
  // Every sign() call left is either desktop-only or a user tap on a preview button.
  const calls = panel.match(/void sign\(\);/g) ?? [];
  assert.equal(calls.length, 4, 'desktop trade, desktop swap, desktop trust add, preview Sign button');
});

test('the trust-line explanation and issuer label exist in all 14 packs, each in its own language', () => {
  const langs = ['ar', 'de', 'en', 'es', 'hi', 'id', 'ja', 'ko', 'pl', 'pt', 'ru', 'tr', 'vi', 'zh'];
  const val = (lang: string, key: string) => readFileSync(new URL('../src/i18n/packs/' + lang + '.ts', import.meta.url), 'utf8').match(new RegExp("'" + key.replace('.', '\\.') + "': '((?:[^'\\\\]|\\\\.)*)'"))?.[1];
  assert.equal(val('en', 'xapp.trustWhat'), 'A trust line lets your account hold this token.');
  assert.equal(val('pl', 'xapp.trustWhat'), 'Linia zaufania pozwala Twojemu kontu posiadać ten token.');
  for (const lang of langs) {
    for (const key of ['xapp.trustWhat', 'xapp.trustIssuer']) {
      const v = val(lang, key);
      assert.ok(v && v.length > 2, lang + ' ' + key);
      if (lang !== 'en') assert.notEqual(v, val('en', key), lang + ' ' + key + ' is English');
    }
  }
});
