// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { ledgerCloseIsFresh } from '../src/sources/ledger-rpc.ts';
import { buildSwap, PAYMENT_FLAGS } from '../src/dex/tx.ts';
import { minimumReceived } from '../src/dex/slippage.ts';

const ACC = 'rfA7yZ8uDza9v8SNY8C9DfWS855E1T6f5G';
const RLUSD = { currency: 'RLUSD', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De' };

test('a validated ledger closed on 31 Dec 2026 is stale on 2 Jan 2027, a ledger a few seconds old is fresh', () => {
  const failedAt = (852214390 + 946684800) * 1000;
  assert.equal(ledgerCloseIsFresh(852064430, failedAt), false);
  assert.equal(ledgerCloseIsFresh(852214390 - 4, failedAt), true);
});

test('Swap Payment for the failed XRP to RLUSD spends uses the path-find delivery, not the stale 0.739 quote', () => {
  // On-chain failures: SendMax 1.389825 XRP, Amount 1.02709449 RLUSD (implied 0.739 RLUSD/XRP).
  // ripple_path_find for that spend delivered 0.9927855317298046 RLUSD.
  const staleReceive = 1.02709449;
  const pathReceive = 0.9927855317298046;
  assert.ok(staleReceive / 1.389825 > 0.73);
  assert.ok(pathReceive / 1.389825 < 0.72);

  const staleMin = minimumReceived(staleReceive, 1);
  assert.ok(staleMin > pathReceive, 'stale DeliverMin is above what the ledger could deliver');

  const tx = buildSwap({
    ledger: 'xrpl',
    account: ACC,
    from: { currency: 'XRP' },
    to: RLUSD,
    receive: pathReceive,
    sendMax: 1.389825,
    deliverMin: minimumReceived(pathReceive, 1),
    paths: [[{ currency: '524C555344000000000000000000000000000000', issuer: RLUSD.issuer }]],
  });
  assert.equal(tx.TransactionType, 'Payment');
  assert.equal(tx.Flags, PAYMENT_FLAGS.partialPayment);
  assert.equal(tx.SendMax, '1389825');
  const amount = tx.Amount as { value: string };
  const min = tx.DeliverMin as { value: string };
  assert.equal(Number(amount.value), Number(pathReceive.toPrecision(15)));
  assert.ok(Number(min.value) <= pathReceive + 1e-12);
  assert.ok(Number(min.value) < staleMin);
  assert.ok(Array.isArray(tx.Paths));
});
