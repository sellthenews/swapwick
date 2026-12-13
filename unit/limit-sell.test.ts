// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { limitSellProfit, unrealizedFromHoldings, type CostLot, type LimitSell } from '../src/dex/wallet-pnl.ts';

const ISSUER = 'rIssuer';

function lot(partial: Partial<CostLot> & Pick<CostLot, 'currency'>): CostLot {
  return {
    currency: partial.currency,
    issuer: partial.issuer ?? ISSUER,
    basisQty: partial.basisQty ?? 0,
    basisPerUnit: partial.basisPerUnit ?? null,
    giftQty: partial.giftQty ?? 0,
  };
}

function sell(gives: number, receives: number, receiveCurrency = 'XRP', receiveIssuer = ''): LimitSell {
  return {
    gives: { currency: 'USD', issuer: ISSUER, value: gives },
    receives: { currency: receiveCurrency, issuer: receiveIssuer, value: receives },
  };
}

test('a limit sell books price minus average cost, and a buy adds nothing', () => {
  const result = limitSellProfit({
    native: 'XRP',
    offers: [
      sell(10, 20),
      { gives: { currency: 'XRP', issuer: '', value: 50 }, receives: { currency: 'USD', issuer: ISSUER, value: 40 } },
    ],
    balances: [{ currency: 'USD', issuer: ISSUER, qty: 10 }],
    lots: [lot({ currency: 'USD', basisQty: 10, basisPerUnit: 1 })],
    priceOf: () => null,
  });
  assert.equal(result.profit, 10);
  assert.equal(result.lines.length, 1);
  assert.equal(result.lines[0]!.basisFilled, 10);
});

test('offers above the trust line fill best price first', () => {
  const result = limitSellProfit({
    native: 'XRP',
    offers: [sell(12, 24), sell(8, 24)],
    balances: [{ currency: 'USD', issuer: ISSUER, qty: 10 }],
    lots: [lot({ currency: 'USD', basisQty: 10, basisPerUnit: 1 })],
    priceOf: () => null,
  });
  // 8 @ 3 and 2 @ 2. (3-1)*8 + (2-1)*2 = 18
  assert.equal(result.profit, 18);
  assert.equal(result.lines[0]!.filledQty, 10);
  assert.equal(result.lines[0]!.basisFilled, 10);
});

test('gift quantity is filled first and its whole price is profit', () => {
  const result = limitSellProfit({
    native: 'XRP',
    offers: [sell(20, 80)],
    balances: [{ currency: 'USD', issuer: ISSUER, qty: 12 }],
    lots: [lot({ currency: 'USD', basisQty: 5, basisPerUnit: 1, giftQty: 10 })],
    priceOf: () => null,
  });
  // Cap 12: 10 given tokens at 4 each (40), then 2 at (4-1) = 6.
  assert.equal(result.profit, 46);
  assert.equal(result.lines[0]!.filledQty, 12);
  assert.equal(result.lines[0]!.basisFilled, 2);
});

test('a token received for the sell is converted at the live price', () => {
  const result = limitSellProfit({
    native: 'XAH',
    offers: [sell(10, 20, 'RLUSD', 'rRlusd')],
    balances: [{ currency: 'USD', issuer: ISSUER, qty: 10 }],
    lots: [lot({ currency: 'USD', basisQty: 10, basisPerUnit: 0.4 })],
    priceOf: (currency) => (currency === 'RLUSD' ? 0.5 : null),
  });
  // 20 RLUSD * 0.5 = 10 XAH, 1 per USD. (1-0.4)*10 = 6
  assert.equal(result.profit, 6);
});

test('unrealized values given tokens in full and marks the rest against cost', () => {
  const value = unrealizedFromHoldings({
    balances: [
      { currency: 'USD', issuer: ISSUER, qty: 12 },
      { currency: 'DROP', issuer: ISSUER, qty: 8 },
    ],
    lots: [
      lot({ currency: 'USD', basisQty: 10, basisPerUnit: 1, giftQty: 2 }),
      lot({ currency: 'DROP', basisQty: 0, basisPerUnit: null, giftQty: 8 }),
    ],
    priceOf: () => 3,
  });
  // USD: 2 given x 3 = 6, plus 10 x (3-1) = 20. DROP: 8 given x 3 = 24.
  assert.equal(value, 50);
});
