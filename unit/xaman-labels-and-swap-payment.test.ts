// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PAYMENT_FLAGS, XAHAU_NETWORK_ID, buildSwap } from '../src/dex/tx.ts';
import { mainActionLabel } from '../src/dex/swap-exec.ts';
import { messages as enPack } from '../src/i18n/packs/en.ts';
import { messages as plPack } from '../src/i18n/packs/pl.ts';

const ACC = 'rJJKbp9fXL9AR4kZwVzHLNkUCvY7D1kjCa';
const USDC = { currency: 'USDC', issuer: 'rGm7WCVp9gb4jZHWTEtGUr4dd74z2XuWhE' };
const RLUSD = { currency: 'RLUSD', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De' };
const EVR = { currency: 'EVR', issuer: 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8' };

const panel = fs.readFileSync(path.join(process.cwd(), 'src/dex/panel.ts'), 'utf8');

function trFor(pack: Record<string, string>) {
  return (key: 'dex.openXaman' | 'dex.buy' | 'dex.sell' | 'dex.tabSwap') => pack[key] ?? key;
}

test('mainActionLabel returns Buy/Sell <BASE> on Trade, Swap on Swap, and openXaman when busy', () => {
  const en = trFor(enPack);
  assert.equal(mainActionLabel('trade', 'buy', 'XRP', false, en), 'Buy XRP');
  assert.equal(mainActionLabel('trade', 'sell', 'XRP', false, en), 'Sell XRP');
  assert.equal(mainActionLabel('trade', 'buy', 'RLUSD', false, en), 'Buy RLUSD');
  assert.equal(mainActionLabel('trade', 'sell', 'XAH', false, en), 'Sell XAH');
  assert.equal(mainActionLabel('swap', 'buy', 'XRP', false, en), 'Swap');
  assert.equal(mainActionLabel('swap', 'sell', 'XRP', false, en), 'Swap');
  assert.equal(mainActionLabel('trade', 'buy', 'XRP', true, en), en('dex.openXaman'));
  assert.equal(mainActionLabel('swap', 'sell', 'XRP', true, en), en('dex.openXaman'));

  const pl = trFor(plPack);
  assert.equal(mainActionLabel('trade', 'buy', 'XRP', false, pl), 'Kup XRP');
  assert.equal(mainActionLabel('trade', 'sell', 'XRP', false, pl), 'Sprzedaj XRP');
  assert.equal(mainActionLabel('swap', 'buy', 'XRP', false, pl), 'Swap');
});

test('buildSwap builds cross-currency self-Payment with tfPartialPayment + DeliverMin for XRP -> IOU', () => {
  const tx = buildSwap({
    ledger: 'xrpl',
    account: ACC,
    from: { currency: 'XRP' },
    to: USDC,
    receive: 1.51757758,
    sendMax: 2,
    deliverMin: 1.5024018,
  });
  assert.equal(tx.TransactionType, 'Payment');
  assert.equal(tx.Account, ACC);
  assert.equal(tx.Destination, ACC);
  assert.equal(tx.Flags, PAYMENT_FLAGS.partialPayment);
  assert.equal(tx.SendMax, '2000000');
  assert.deepEqual(tx.Amount, {
    currency: '5553444300000000000000000000000000000000',
    issuer: USDC.issuer,
    value: '1.51757758',
  });
  assert.deepEqual(tx.DeliverMin, {
    currency: '5553444300000000000000000000000000000000',
    issuer: USDC.issuer,
    value: '1.5024018',
  });
  assert.equal(tx.NetworkID, undefined);
  assert.equal(tx.Paths, undefined);
});

test('buildSwap encodes IOU -> XRP in drops and clamps sub-drop DeliverMin to 1 drop', () => {
  const tx = buildSwap({
    ledger: 'xrpl',
    account: ACC,
    from: RLUSD,
    to: { currency: 'XRP' },
    receive: 10,
    sendMax: 7.5,
    deliverMin: 9.9,
  });
  assert.equal(tx.TransactionType, 'Payment');
  assert.equal(tx.Amount, '10000000');
  assert.equal(tx.DeliverMin, '9900000');
  assert.deepEqual(tx.SendMax, {
    currency: '524C555344000000000000000000000000000000',
    issuer: RLUSD.issuer,
    value: '7.5',
  });

  const tiny = buildSwap({
    ledger: 'xrpl',
    account: ACC,
    from: RLUSD,
    to: { currency: 'XRP' },
    receive: 0.000001,
    sendMax: 0.000001,
    deliverMin: 0.0000009,
  });
  assert.equal(tiny.Amount, '1');
  assert.equal(tiny.DeliverMin, '1');
});

test('buildSwap supports IOU -> IOU Paths and Xahau NetworkID 21337', () => {
  const iouToIou = buildSwap({
    ledger: 'xrpl',
    account: ACC,
    from: RLUSD,
    to: USDC,
    receive: 10,
    sendMax: 10.05,
    deliverMin: 9.9,
    paths: [[{ currency: 'XRP' }]],
  });
  assert.deepEqual(iouToIou.Paths, [[{ currency: 'XRP' }]]);
  assert.equal(iouToIou.Flags, PAYMENT_FLAGS.partialPayment);

  const xahau = buildSwap({
    ledger: 'xahau',
    account: ACC,
    from: { currency: 'XAH' },
    to: EVR,
    receive: 5,
    sendMax: 20,
    deliverMin: 4.95,
  });
  assert.equal(xahau.TransactionType, 'Payment');
  assert.equal(xahau.NetworkID, XAHAU_NETWORK_ID);
  assert.equal(xahau.Account, ACC);
  assert.equal(xahau.Destination, ACC);
  assert.equal(xahau.SendMax, '20000000');
  assert.equal(xahau.Flags, PAYMENT_FLAGS.partialPayment);
});

test('panel Trade keeps OfferCreate, Swap submits Payment, and main buttons use mainActionLabel', () => {
  const previewSwapStart = panel.indexOf('async function previewSwap(');
  const previewSwapEnd = panel.indexOf('function previewDeposit(', previewSwapStart);
  const previewSwapBody = panel.slice(previewSwapStart, previewSwapEnd);
  assert.ok(previewSwapBody.includes('buildSwap({'));
  assert.ok(!previewSwapBody.includes('swapOffer('));

  const previewTradeStart = panel.indexOf('async function previewTrade(');
  const previewTradeBody = panel.slice(previewTradeStart, previewSwapStart);
  assert.ok(previewTradeBody.includes('swapOffer(') || previewTradeBody.includes('buildOffer('));

  const busyStart = panel.indexOf('function paintMainSignBusy(');
  const busyBody = panel.slice(busyStart, panel.indexOf('async function runMainSign(', busyStart));
  assert.ok(busyBody.includes('mainActionLabel(kind, side, code(base), false, t)'));
  assert.ok(!busyBody.includes("t('dex.sign')"));
});
