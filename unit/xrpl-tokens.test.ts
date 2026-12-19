// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAmmRank, pairsFromXrplRows, sortXrplTokenRows, xrplListedIcon, type XrplTokenRow } from '../src/dex/xrpl-tokens';

test('XRPL rows become XRP pairs sorted as given, with names and icons', () => {
  const rows: XrplTokenRow[] = [
    { currency: '524C555344000000000000000000000000000000', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De', code: 'RLUSD', name: 'Ripple USD', icon: 'https://s2.xrplmeta.org/icon/rlusd.png', volume: 90, ammXrp: 10 },
    { currency: '50484E4958000000000000000000000000000000', issuer: 'rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN', code: 'PHNIX', name: 'Phoenix', icon: null, volume: 10, ammXrp: 0 },
  ];
  const pairs = pairsFromXrplRows(rows);
  // RLUSD is shown and opened as XRP priced in RLUSD (1 XRP costs X RLUSD).
  assert.equal(pairs[0]?.base, 'XRP');
  assert.equal(pairs[0]?.quote, 'RLUSD');
  assert.equal(pairs[0]?.label, 'XRP/RLUSD');
  assert.equal(pairs[0]?.quoteIssuer, 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De');
  assert.equal(pairs[0]?.name, 'Ripple USD');
  assert.equal(pairs[1]?.baseIssuer, 'rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN');
  assert.match(pairs[1]?.id ?? '', /rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN/);
  assert.equal(xrplListedIcon('RLUSD', 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De'), 'https://s2.xrplmeta.org/icon/rlusd.png');
});

test('the first 20 rows are 24h volume, then the rest follow AMM size', () => {
  const rows = sortXrplTokenRows([
    { currency: 'SOLO', issuer: 'rsoLo2S1kiGeCcn6hCUXVrCpGMWLrRrLZz', code: 'SOLO', name: null, icon: null, volume: 80, ammXrp: 0 },
    { currency: 'RLUSD', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De', code: 'RLUSD', name: null, icon: null, volume: 5, ammXrp: 100 },
    { currency: 'PHNIX', issuer: 'rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN', code: 'PHNIX', name: null, icon: null, volume: 1, ammXrp: 4000 },
    { currency: 'CORE', issuer: 'rcoreNywaoz2ZCQ8Lg2EbSLnGuRBmun6D', code: 'CORE', name: null, icon: null, volume: 20, ammXrp: 0 },
  ]);
  assert.deepEqual(rows.map((row) => row.code), ['SOLO', 'CORE', 'RLUSD', 'PHNIX']);
  const many: XrplTokenRow[] = [];
  for (let i = 0; i < 25; i++) {
    many.push({ currency: `T${i}`, issuer: `r${i}`, code: `T${i}`, name: null, icon: null, volume: i + 1, ammXrp: 1000 - i });
  }
  many.push({ currency: 'POOL', issuer: 'rPool', code: 'POOL', name: null, icon: null, volume: 0, ammXrp: 99999 });
  const ordered = sortXrplTokenRows(many);
  assert.deepEqual(ordered.slice(0, 3).map((row) => row.code), ['T24', 'T23', 'T22']);
  assert.equal(ordered[20]?.code, 'POOL');
  assert.equal(new Set(ordered.map((row) => row.code)).size, ordered.length);
});

test('the published rank file outranks volume and fills a token the volume list missed', () => {
  const rows = applyAmmRank(
    [
      { currency: 'SOLO', issuer: 'rsoLo2S1kiGeCcn6hCUXVrCpGMWLrRrLZz', code: 'SOLO', name: null, icon: null, volume: 80, ammXrp: 0 },
      { currency: '524C555344000000000000000000000000000000', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De', code: 'RLUSD', name: 'Ripple USD', icon: null, volume: 9, ammXrp: 0 },
    ],
    {
      updatedAt: '2026-12-10T00:00:00.000Z',
      tokens: [
        { currency: '524C555344000000000000000000000000000000', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De', ammXrp: 100 },
        { currency: '43525950544F0000000000000000000000000000', issuer: 'rRbiKwcueo6MchUpMFDce9XpDwHhRLPFo', ammXrp: 5000 },
      ],
    },
  );
  assert.deepEqual(rows.map((row) => row.code), ['SOLO', 'RLUSD', 'CRYPTO']);
  assert.equal(rows[1]?.ammXrp, 100);
});
