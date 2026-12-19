// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  adaptiveSlippagePct,
  clampSlippagePct,
  customSlippageFromInput,
  isSlippageFailureCode,
  minimumReceived,
  nextSlippageStep,
  parseSlippageInput,
  poolLiquidityForSwap,
  slippageForLiquidity,
  slippageWarning,
} from '../src/dex/slippage.ts';

const XRP = { currency: 'XRP' };
const RLUSD = { currency: 'RLUSD', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De' };
const pools = [
  { currency: '524C555344000000000000000000000000000000', issuer: RLUSD.issuer, ammXrp: 4_155_207 },
  { currency: 'BIG', issuer: 'rBigBigBigBigBigBigBigBigBigBigB', ammXrp: 100_000 },
  { currency: 'MID', issuer: 'rMidMidMidMidMidMidMidMidMidMidM', ammXrp: 50_000 },
  { currency: 'EDGE', issuer: 'rEdgeEdgeEdgeEdgeEdgeEdgeEdgeEdg', ammXrp: 10_000 },
  { currency: 'SMALL', issuer: 'rSmallSmallSmallSmallSmallSmallS', ammXrp: 5_000 },
  { currency: 'EDGE2', issuer: 'rEdge2Edge2Edge2Edge2Edge2Edge2E', ammXrp: 2_000 },
  { currency: 'THIN', issuer: 'rThinThinThinThinThinThinThinThi', ammXrp: 1_500 },
];
const tok = (c: string) => ({ currency: c, issuer: pools.find((p) => p.currency === c)!.issuer });

test('adaptive tiers by pool XRP liquidity', () => {
  assert.equal(slippageForLiquidity(250_000), 1);
  assert.equal(slippageForLiquidity(100_000), 1);
  assert.equal(slippageForLiquidity(99_999), 3);
  assert.equal(slippageForLiquidity(10_000), 3);
  assert.equal(slippageForLiquidity(9_999), 5);
  assert.equal(slippageForLiquidity(2_000), 5);
  assert.equal(slippageForLiquidity(1_999), 10);
  assert.equal(slippageForLiquidity(null), 3);
  assert.equal(slippageForLiquidity(undefined), 3);
  assert.equal(slippageForLiquidity(0), 3);
  assert.equal(slippageForLiquidity(NaN), 3);
});

test('adaptive slippage for a swap from the snapshot (hex currency matches decoded)', () => {
  assert.equal(adaptiveSlippagePct(XRP, RLUSD, 'XRP', pools), 1);
  assert.equal(adaptiveSlippagePct(RLUSD, XRP, 'XRP', pools), 1);
  assert.equal(adaptiveSlippagePct(XRP, tok('MID'), 'XRP', pools), 3);
  assert.equal(adaptiveSlippagePct(tok('EDGE'), XRP, 'XRP', pools), 3);
  assert.equal(adaptiveSlippagePct(XRP, tok('SMALL'), 'XRP', pools), 5);
  assert.equal(adaptiveSlippagePct(XRP, tok('EDGE2'), 'XRP', pools), 5);
  assert.equal(adaptiveSlippagePct(XRP, tok('THIN'), 'XRP', pools), 10);
  // token/token: the thinner of the two XRP pools decides
  assert.equal(poolLiquidityForSwap(RLUSD, tok('THIN'), 'XRP', pools), 1_500);
  assert.equal(adaptiveSlippagePct(RLUSD, tok('THIN'), 'XRP', pools), 10);
});

test('unknown pair, missing snapshot or Xahau falls back to 3%', () => {
  assert.equal(adaptiveSlippagePct(XRP, { currency: 'NOPE', issuer: 'rNopeNopeNopeNopeNopeNopeNopeNop' }, 'XRP', pools), 3);
  assert.equal(adaptiveSlippagePct(XRP, RLUSD, 'XRP', null), 3);
  assert.equal(adaptiveSlippagePct(RLUSD, tok('THIN'), 'XRP', pools.filter((p) => p.currency !== 'THIN')), 3);
  assert.equal(adaptiveSlippagePct({ currency: 'XAH' }, RLUSD, 'XAH', null), 3);
});

test('custom input parsing accepts dot and comma and clamps to 0.1-50', () => {
  assert.equal(parseSlippageInput('2.5'), 2.5);
  assert.equal(parseSlippageInput('2,5'), 2.5);
  assert.equal(parseSlippageInput(' 10 %'), 10);
  assert.equal(parseSlippageInput(''), null);
  assert.equal(parseSlippageInput('abc'), null);
  assert.equal(parseSlippageInput('.'), null);
  assert.equal(customSlippageFromInput('25'), 25);
  assert.equal(customSlippageFromInput('0,5'), 0.5);
  assert.equal(customSlippageFromInput('80'), 50);
  assert.equal(customSlippageFromInput('0,01'), 0.1);
  assert.equal(customSlippageFromInput('x'), null);
  assert.equal(clampSlippagePct(100), 50);
  assert.equal(clampSlippagePct(0), 0.1);
});

test('nextSlippageStep walks 1 -> 3 -> 5 -> 10 -> 15 -> 25 -> 50 and caps at 50', () => {
  assert.equal(nextSlippageStep(0.5), 1);
  assert.equal(nextSlippageStep(1), 3);
  assert.equal(nextSlippageStep(3), 5);
  assert.equal(nextSlippageStep(5), 10);
  assert.equal(nextSlippageStep(10), 15);
  assert.equal(nextSlippageStep(12), 15);
  assert.equal(nextSlippageStep(15), 25);
  assert.equal(nextSlippageStep(25), 50);
  assert.equal(nextSlippageStep(30), 50);
  assert.equal(nextSlippageStep(50), 50);
});

test('slippage failure codes', () => {
  for (const c of ['tecPATH_PARTIAL', 'tecKILLED', 'tecPATH_DRY', 'teckilled']) assert.equal(isSlippageFailureCode(c), true, c);
  for (const c of ['tesSUCCESS', 'tecUNFUNDED_PAYMENT', 'tecNO_LINE', 'tecINSUF_RESERVE_OFFER', '', null, undefined]) assert.equal(isSlippageFailureCode(c), false, String(c));
});

test('warnings and minimum received', () => {
  assert.equal(slippageWarning(5), 'none');
  assert.equal(slippageWarning(5.5), 'high');
  assert.equal(slippageWarning(15), 'high');
  assert.equal(slippageWarning(25), 'veryHigh');
  assert.equal(minimumReceived(100, 25), 75);
  assert.equal(minimumReceived(100, 1), 99);
  assert.ok(Number.isNaN(minimumReceived(0, 1)));
});

test('swap uses the active slippage and never calls amm_info for it', () => {
  const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');
  // Swap and Market share one slippage choice.
  assert.match(panel, /return swapSlipPct\(form\) \/ 100;/);
  assert.match(panel, /name="swapSlip"/);
  assert.match(panel, /data-slip-bump=/);
  const slip = readFileSync(new URL('../src/dex/slippage.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(slip, /amm_info|ledgerRpc/);
});

const LANGS = ['ar', 'de', 'en', 'es', 'hi', 'id', 'ja', 'ko', 'pl', 'pt', 'ru', 'tr', 'vi', 'zh'];
test('new slippage strings exist in all 14 language packs', () => {
  const keys = ['dex.minReceived', 'dex.slipAuto', 'dex.slipHigh', 'dex.slipVeryHigh', 'dex.slipFailed', 'dex.slipRaise'];
  for (const lang of LANGS) {
    const src = readFileSync(new URL('../src/i18n/packs/' + lang + '.ts', import.meta.url), 'utf8');
    for (const k of keys) {
      const m = src.match(new RegExp("^\\s*'" + k.replace('.', '\\.') + "':\\s*'((?:[^'\\\\]|\\\\.)*)'", 'm'));
      assert.ok(m && m[1]!.trim(), lang + ' missing ' + k);
      if (k === 'dex.slipFailed' || k === 'dex.slipRaise') assert.ok(m![1]!.includes('{pct}'), lang + ' ' + k + ' needs {pct}');
    }
  }
});

test('Market and Swap show one clean slippage row: label + editable % box, no preset buttons or pills', () => {
  const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');
  // Both forms render the same control.
  assert.equal((panel.match(/slipControlHtml\(\)/g) ?? []).length, 3);
  assert.match(panel, /: slipControlHtml\(\);/);
  assert.match(panel, /\$\{slipControlHtml\(\)\}/);
  // No preset rows left anywhere.
  assert.doesNotMatch(panel, /data-swap-slip="|data-slip="|swap-slip-pills|slipPicker/);
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8') + readFileSync(new URL('../src/xapp-style.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /swap-slip-pills/);
  // The single row: label on the left, bordered numeric field with % on the right.
  assert.ok(panel.includes('<div class="swap-slip-row"><span>' + '$' + "{escapeHtml(t('dex.slippage'))}" + '</span><label class="swap-slip-field"><input name="swapSlip"'));
  // Clearing the field returns to Auto.
  assert.match(panel, /Cleared field: back to Auto/);
  // Market gets the warning, minimum received and the post-failure bump too.
  assert.match(panel, /paintSwapSlip\(form\);\s*if \(!\(size > 0\) \|\| !out\) return;/);
  assert.match(panel, /tab === 'trade' && orderType === 'market' \? 'trade' : null/);
  assert.match(panel, /slipFail\.tab === tab/);
});

test('Swap: Maks. poślizg sits above the summary card and the summary rows stack vertically like Handel', () => {
  const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');
  const swap = panel.slice(panel.indexOf('function swapHtml()'), panel.indexOf('function paintSwapIcons'));
  const slip = swap.indexOf('${slipControlHtml()}');
  const card = swap.indexOf('data-swap-sum');
  assert.ok(slip > 0 && card > slip, 'slippage control must come before the Swap summary card');
  const cardHtml = swap.slice(card, swap.indexOf('</div>', swap.indexOf('data-dex-fees')));
  assert.doesNotMatch(cardHtml, /swap-slip/);
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.swap-sum-card > \[data-dex-fees\] \{ display: block;/);
  assert.match(css, /\.trade-form\[data-dex-form="swap"\] > \.swap-slip \{ border: 1px solid/);
});
