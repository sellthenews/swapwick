// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDexPairId } from '../src/sources/dex';
import { invertCandles, xahauBookInverted, xahauExchangesUrl, XAHAU_DEFAULT_PAIR, curatedPairsFor } from '../src/sources/ledger-tokens';

const EURQ_XAH = 'book:xahau:4555525100000000000000000000000000000000.rDk1xiArDMjDqnrR2yWypwQAKg4mKnQYvs:XAH';

test('Xahau TOKEN/XAH pairs get the same trade history feed as XAH/TOKEN', () => {
  const eurq = parseDexPairId(EURQ_XAH)!;
  assert.equal(eurq.base, '4555525100000000000000000000000000000000');
  assert.equal(
    xahauExchangesUrl(eurq),
    'https://data.xahau.network/v1/iou/exchanges/rDk1xiArDMjDqnrR2yWypwQAKg4mKnQYvs_4555525100000000000000000000000000000000/XAH?limit=1000&descending=true',
  );
  assert.equal(xahauBookInverted(eurq), true);
  const mag = parseDexPairId('book:xahau:MAG.rXmagwMmnFtVet3uL26Q2iwk287SRvVMJ:XAH')!;
  assert.equal(
    xahauExchangesUrl(mag),
    'https://data.xahau.network/v1/iou/exchanges/rXmagwMmnFtVet3uL26Q2iwk287SRvVMJ_MAG/XAH?limit=1000&descending=true',
  );
  // A text code longer than 3 chars is sent as 40-char hex.
  const text = { ...eurq, base: 'EURQ' };
  assert.equal(xahauExchangesUrl(text), xahauExchangesUrl(eurq));
});

test('Xahau XAH/TOKEN URLs stay as before and are not inverted', () => {
  assert.equal(
    xahauExchangesUrl(XAHAU_DEFAULT_PAIR),
    'https://data.xahau.network/v1/iou/exchanges/rhub8VRN55s94qWKDv6jmDy1pUykJzF3wq_USD/XAH?limit=1000&descending=true',
  );
  for (const p of curatedPairsFor('xahau')) assert.equal(xahauBookInverted(p), false);
});

test('Xahau token/token pairs use base/quote order of the feed', () => {
  const evrXxx = parseDexPairId('book:xahau:EVR.rEvernodee8dJLaFsujS6q1EiXvZYmHXr8:XXX.rxxxx9gmp1DSJ8bE4Gya48VtRdPPz7mHF')!;
  assert.equal(
    xahauExchangesUrl(evrXxx),
    'https://data.xahau.network/v1/iou/exchanges/rEvernodee8dJLaFsujS6q1EiXvZYmHXr8_EVR/rxxxx9gmp1DSJ8bE4Gya48VtRdPPz7mHF_XXX?limit=1000&descending=true',
  );
  assert.equal(xahauBookInverted(evrXxx), false);
});

test('inverting TOKEN/XAH candles gives XAH per token and swaps high/low', () => {
  const [c] = invertCandles([{ time: 1, open: 0.04, high: 0.05, low: 0.02, close: 0.025, volume: 100 }]);
  assert.ok(c);
  assert.equal(c.open, 25);
  assert.equal(c.close, 40);
  assert.equal(c.high, 50);
  assert.equal(c.low, 20);
  assert.ok(Math.abs(c.volume - 100 * 0.0325) < 1e-9);
});
