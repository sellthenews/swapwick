// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { quoteHybrid } from '../src/dex/xrpl-quote.ts';
import { isXahauPoolReceipt, marketTouch, swapMarket } from '../src/dex/swap-market.ts';
import { CURATED_XAHAU_PAIRS } from '../src/sources/ledger-tokens.ts';

const XAH = { currency: 'XAH' };
const USD = { currency: 'USD', issuer: 'rhub8VRN55s94qWKDv6jmDy1pUykJzF3wq' };
const EVR = { currency: 'EVR', issuer: 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8' };
const XXX = { currency: 'XXX', issuer: 'rxxxx9gmp1DSJ8bE4Gya48VtRdPPz7mHF' };
const RVN = { currency: 'RVN', issuer: 'rodinGM9xiKq7rDDnLPyieREkqGJ6zKyb' };

test('Swap XAH -> EVR/XXX/RVN on the XAH/USD chart trades on its own XAH/TOKEN market', () => {
  for (const tok of [EVR, XXX, RVN]) {
    const buy = swapMarket(XAH, tok, XAH, USD, 'XAH')!;
    assert.equal(buy.base.currency, 'XAH');
    assert.equal(buy.quote.currency, tok.currency);
    assert.equal(buy.side, 'sell');
    const sell = swapMarket(tok, XAH, XAH, USD, 'XAH')!;
    assert.equal(sell.quote.currency, tok.currency);
    assert.equal(sell.side, 'buy');
  }
});

test('Swap selection equal to the chart pair keeps the chart orientation', () => {
  const m = swapMarket(USD, XAH, XAH, USD, 'XAH')!;
  assert.equal(m.base.currency, 'XAH');
  assert.equal(m.quote.currency, 'USD');
  assert.equal(m.side, 'buy');
  const onEvr = swapMarket(XAH, EVR, XAH, EVR, 'XAH')!;
  assert.equal(onEvr.side, 'sell');
});

test('book quote for XAH -> EVR uses the XAH/EVR bids, both directions', () => {
  const book = { bids: [{ price: 0.21, size: 1000 }, { price: 0.2, size: 5000 }], asks: [{ price: 0.22, size: 1000 }], at: 0 };
  const buy = swapMarket(XAH, EVR, XAH, USD, 'XAH')!;
  const q = quoteHybrid(book, buy.side, 1500, null)!;
  assert.ok(Math.abs(q.amountOut - (1000 * 0.21 + 500 * 0.2)) < 1e-9);
  assert.equal(marketTouch(book, buy.side), 0.21);
  const sell = swapMarket(EVR, XAH, XAH, USD, 'XAH')!;
  const back = quoteHybrid(book, sell.side, 110, null)!;
  assert.ok(Math.abs(back.amountOut - 110 / 0.22) < 1e-9);
});

test('pool LP and lending receipts are recognised; tradable tokens are not', () => {
  for (const issuer of ['rAMMznwkgL1BB6o4eYWufMAdy6t1LPgnf', 'rLPXFdgvriFHXt7WYybqJSu49Ff5DRzq1u', 'rRLPRi86xXjq8QmuvcpUfN6dg3etmCNHT', 'rLoAxwmnrSnTtH58TJYi12coKUWePcENLU', 'rLoANdfWMtXnv2xYKsTDDkrEDyH71bMUfw']) {
    assert.equal(isXahauPoolReceipt({ currency: 'X', issuer }), true);
  }
  for (const tok of [EVR, XXX, RVN, USD, XAH]) assert.equal(isXahauPoolReceipt(tok), false);
  const codes = CURATED_XAHAU_PAIRS.map((p) => p.quote);
  for (const c of ['USD', 'EVR', 'CLV', 'XXX', 'RVN']) assert.ok(codes.includes(c), c);
  for (const c of ['ELP', 'XLP', 'RLP', 'LXH', 'LEV']) assert.ok(!codes.includes(c), c + ' should not be a search pair');
});

test('Swap wiring: off-chart markets load their book, stale receive is cleared, Max repaints, receipts get a hint', () => {
  const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');
  assert.match(panel, /ensureSwapMarketBook\(swapM\)/);
  assert.match(panel, /else if \(!\(depth && depth\.partial\) && !swapBookPending\(swapM\)\) clearStale\(\);/);
  assert.match(panel, /if \(poolReceipt\) \{\s*rows\.push\(line\(t\('dex\.poolReceipt'\), ''\)\);/);
  const chip = panel.slice(panel.indexOf("const chip = el.closest<HTMLButtonElement>('[data-chip]')"));
  assert.match(chip.slice(0, 700), /paintSwapQuote\(form\)/);
  assert.match(panel, /buildSwap\(\{\s*ledger,\s*account: addr,\s*from: fromNow,\s*to: toNow/);
});

test('Handel on Xahau pairs a picked token with XAH instead of opening TOKEN/USD', () => {
  const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');
  const fn = panel.slice(panel.indexOf('function applyTradeTokenPick'), panel.indexOf('function assetKey'));
  assert.match(fn, /ledger === 'xahau' && !isNative\(picked, 'xahau'\)/);
  assert.match(fn, /nextRecv = \{ currency: 'XAH' \}/);
  assert.match(fn, /nextPay = \{ currency: 'XAH' \}/);
});
