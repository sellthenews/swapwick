// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');

test('xApp: Trade (Market and Limit) and Swap sign in one click; the main button opens the Xaman sheet directly', () => {
  const stops = panel.match(/if \(!publish\(\) \|\| seq !== reviewSeq \|\| reviewProblem\(\)\) return;\n\s*if \(xappActive\(\)\) return;/g) ?? [];
  assert.equal(stops.length, 0, 'previewTrade and previewSwap no longer stop before sign() in the xApp');
  const direct = panel.match(/if \(!\(?(?:await )?publish\(\)\)? \|\| seq !== reviewSeq \|\| reviewProblem\(\)\) return;\n(?:\s*\/\/[^\n]*\n)?\s*if \(xappActive\(\) && preview\) preview\.direct = true;\n\s*(?:void|await) sign\(\);/g) ?? [];
  assert.equal(direct.length, 2, 'previewTrade and previewSwap go straight to sign()');
  // No second "Sign in Xaman" / "Cancel" review card for Trade and Swap.
  assert.doesNotMatch(panel, /data-sign-explain/);
  assert.doesNotMatch(panel, /function explainReview/);
  assert.match(panel, /if \(preview\.orderType === 'limit' \|\| preview\.orderType === 'market'\) return bareReview\(\);/);
  // The main button of Trade and Swap still runs the same build + checks before signing.
  assert.match(panel, /if \(kind === 'trade'\) await previewTrade\(form\);/);
  assert.match(panel, /else if \(kind === 'swap'\) await previewSwap\(form\);/);
  assert.match(panel, /if \(kind === 'trade' \|\| kind === 'swap'\) void runMainSign\(kind, form\);/);
});

test('xApp: a blocking problem in Trade or Swap stays visible under the main button after the direct attempt', () => {
  const direct = panel.slice(panel.indexOf('if (preview?.direct) {'), panel.indexOf('if (!preview && slipFail'));
  assert.match(direct, /preview\.orderType === 'limit' \|\| preview\.orderType === 'market'/);
  assert.match(direct, /reviewProblem\(\)/);
  assert.match(direct, /dex-warn/);
  assert.match(direct, /signNote/);
});

test('AMM keeps its own one-click direct signing, and the trust-line review stays as it was', () => {
  assert.match(panel, /async function signAmmDirect\(/);
  assert.match(panel, /direct: true \}/);
  assert.match(panel, /if \(xappActive\(\) && isTrustAddPreview\(\)\) return trustAddReview\(\);/);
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
  assert.equal(calls.length, 3, 'desktop trust add, desktop missing-trust main button (openTrustLineFor), preview Sign button (Trade and Swap now await sign() inside runMainSign)');
  assert.equal((panel.match(/await sign\(\);/g) ?? []).length, 3, 'trade, swap, AMM direct');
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
