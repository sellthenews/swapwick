// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { filterPickerEntries, orderPickerEntries, pastedPickerAsset } from '../src/dex/token-picker.ts';
import { decodeXrplCurrency } from '../src/sources/ledger-tokens.ts';

const RLUSD = 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De';

test('picker order: native first, then held tokens, then RLUSD, then the rest; duplicates once (hex vs ticker)', () => {
  const list = orderPickerEntries([
    { asset: { currency: '534F4C4F00000000000000000000000000000000', issuer: 'rsoLo2S1kiGeCcn6hCUXVrCpGMWLrRrLZz' }, code: 'SOLO' },
    { asset: { currency: 'RLUSD', issuer: RLUSD }, code: 'RLUSD', pinned: true },
    { asset: { currency: 'USD', issuer: 'rhub8VRN55s94qWKDv6jmDy1pUykJzF3wq' }, code: 'USD', held: true },
    { asset: { currency: 'XRP' }, code: 'XRP', native: true },
    { asset: { currency: '524C555344000000000000000000000000000000', issuer: RLUSD }, code: 'RLUSD', held: true },
    { asset: { currency: 'CSC', issuer: 'rCSCManTZ8ME9EoLrSHHYKW8PPwWMgkwr' }, code: 'CSC' },
  ], decodeXrplCurrency);
  assert.deepEqual(list.map((e) => e.code), ['XRP', 'USD', 'RLUSD', 'SOLO', 'CSC']);
});

test('picker search matches ticker, name, issuer and pasted currency.issuer; prefix matches first', () => {
  const list = [
    { asset: { currency: 'SOLO', issuer: 'rsoLo2S1kiGeCcn6hCUXVrCpGMWLrRrLZz' }, code: 'SOLO', name: 'Sologenic' },
    { asset: { currency: 'CORE', issuer: 'rcoreNywaoz2ZCQ8Lg2EbSLnGuRBmun6D' }, code: 'CORE', name: 'Coreum' },
    { asset: { currency: 'XCORE', issuer: 'rCSCManTZ8ME9EoLrSHHYKW8PPwWMgkwr' }, code: 'XCORE' },
  ];
  assert.deepEqual(filterPickerEntries(list, 'core').map((e) => e.code), ['CORE', 'XCORE']);
  assert.deepEqual(filterPickerEntries(list, 'solog').map((e) => e.code), ['SOLO']);
  assert.deepEqual(filterPickerEntries(list, 'SOLO.rsoLo2S1kiGeCcn6hCUXVrCpGMWLrRrLZz').map((e) => e.code), ['SOLO']);
  assert.deepEqual(filterPickerEntries(list, 'rcoreNywaoz2ZCQ8Lg2EbSLnGuRBmun6D').map((e) => e.code), ['CORE']);
  assert.equal(filterPickerEntries(list, '').length, 3);
  assert.deepEqual(pastedPickerAsset('FOO.rsoLo2S1kiGeCcn6hCUXVrCpGMWLrRrLZz'), { currency: 'FOO', issuer: 'rsoLo2S1kiGeCcn6hCUXVrCpGMWLrRrLZz' });
  assert.equal(pastedPickerAsset('FOO'), null);
});

test('picker text is translated in all 14 language packs', () => {
  for (const lang of ['ar', 'de', 'en', 'es', 'hi', 'id', 'ja', 'ko', 'pl', 'pt', 'ru', 'tr', 'vi', 'zh']) {
    const src = readFileSync(new URL('../src/i18n/packs/' + lang + '.ts', import.meta.url), 'utf8');
    assert.match(src, /'dex\.pickToken': '[^']+'/, lang);
    assert.match(src, /'dex\.lookalikeBadge': '[^']+'/, lang);
  }
});
