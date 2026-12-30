// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { filterPickerEntries, orderPickerEntries, pastedPickerAsset, type PickerEntry } from '../src/dex/token-picker.ts';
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

test('picker keeps discovery warnings when held, current or curated tokens duplicate a discovered token', () => {
  const EVR = 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8';
  const discovered = { asset: { currency: '455652', issuer: EVR }, code: 'EVR', name: 'Evernode', lowLiquidity: true, unverified: true };
  const decode = (c: string) => c === '455652' ? 'EVR' : c;
  const cases: PickerEntry[] = [
    { asset: { currency: 'EVR', issuer: EVR }, code: 'EVR', held: true },
    { asset: { currency: 'EVR', issuer: EVR }, code: 'EVR' },
    { asset: { currency: 'EVR', issuer: EVR }, code: 'EVR', pinned: true },
  ];
  for (const first of cases) {
    const input: PickerEntry[] = [
      { asset: { currency: 'XAH' }, code: 'XAH', native: true },
      first,
      discovered,
      { asset: { currency: 'EVR', issuer: 'rOtherIssuer' }, code: 'EVR' },
      { asset: { currency: 'PXP', issuer: 'rUYiTLYpN8M4xLhtRD9HQZFwqZ4WaKJc89' }, code: 'PXP', held: true },
      { asset: { currency: 'PXP', issuer: 'rUYiTLYpN8M4xLhtRD9HQZFwqZ4WaKJc89' }, code: 'PXP', frozen: true },
      { asset: { currency: 'USD', issuer: 'rFake' }, code: 'USD' },
      { asset: { currency: 'USD', issuer: 'rFake' }, code: 'USD', lookalike: true, unverified: true },
    ];
    const list = orderPickerEntries(input, decode);
    assert.equal(list.length, 5);
    const evr = list.find((e) => e.asset.issuer === EVR)!;
    assert.deepEqual(evr.asset, first.asset);
    assert.equal(evr.lowLiquidity, true);
    assert.equal(evr.unverified, true);
    assert.equal(Boolean(evr.frozen), false);
    assert.equal(evr.name, 'Evernode');
    assert.equal(Boolean(evr.held), Boolean(first.held));
    assert.equal(list.find((e) => e.asset.issuer === 'rOtherIssuer')!.lowLiquidity, undefined);
    assert.equal(list.find((e) => e.code === 'PXP')!.frozen, true);
    assert.equal(list.find((e) => e.code === 'USD')!.lookalike, true);
    assert.equal('lowLiquidity' in first, false);
  }
});
