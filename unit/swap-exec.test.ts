// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { OFFER_FLAGS } from '../src/dex/tx.ts';
import { DEFAULT_SLIPPAGE, executionPrice, networkFeeLabel, priceImpactPct, protectivePrice, swapOffer, swapPreviewLines } from '../src/dex/swap-exec.ts';

const ACC = 'rJJKbp9fXL9AR4kZwVzHLNkUCvY7D1kjCa';
const RLUSD = { currency: 'RLUSD', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De' };

test('market offers are immediate-or-cancel at the slippage price; limits are plain', () => {
  assert.equal(DEFAULT_SLIPPAGE, 0.005);
  assert.equal(executionPrice('buy', 2, 0.005, 'market'), 2.01);
  assert.equal(executionPrice('sell', 2, 0.005, 'market'), 1.99);
  assert.equal(executionPrice('buy', 2, 0.5, 'limit'), 2);

  const market = swapOffer({
    ledger: 'xrpl',
    account: ACC,
    side: 'buy',
    base: { currency: 'XRP' },
    quote: RLUSD,
    size: 10,
    price: executionPrice('buy', 0.5, DEFAULT_SLIPPAGE, 'market'),
    type: 'market',
  });
  assert.equal(market.TransactionType, 'OfferCreate');
  assert.equal(market.Flags, OFFER_FLAGS.immediateOrCancel);
  assert.equal(market.TakerPays, '10000000');
  assert.equal((market.TakerGets as { value: string }).value, '5.025');

  const limit = swapOffer({
    ledger: 'xrpl',
    account: ACC,
    side: 'sell',
    base: { currency: 'XRP' },
    quote: RLUSD,
    size: 4,
    price: 0.5,
    type: 'limit',
  });
  assert.equal(limit.Flags, OFFER_FLAGS.sell);
  assert.equal(limit.Flags & OFFER_FLAGS.immediateOrCancel, 0);
});

function units(value: unknown): number {
  if (typeof value === 'string') return Number(value) / 1_000_000;
  if (value && typeof value === 'object' && 'value' in value) return Number((value as { value: string }).value);
  throw new Error('amount');
}

/** Quote per base encoded in the offer. Sell: minimum received. Buy: maximum paid. */
function offerPrice(tx: { TakerGets?: unknown; TakerPays?: unknown }, side: 'buy' | 'sell'): number {
  const pays = units(tx.TakerPays);
  const gets = units(tx.TakerGets);
  return side === 'sell' ? pays / gets : gets / pays;
}

test('slippage is a band around the touch, for both sides and both XRP orientations', () => {
  const slip = 0.01;
  const bid = 0.77;
  const ask = 0.78;
  assert.equal(protectivePrice('sell', bid, slip, 'market'), bid * 0.99);
  assert.equal(protectivePrice('buy', ask, slip, 'market'), ask * 1.01);
  assert.equal(protectivePrice('sell', bid, slip, 'limit', 0.5), bid * 0.99);
  assert.equal(protectivePrice('sell', bid, slip, 'limit', 0.9), 0.9);
  assert.equal(protectivePrice('buy', ask, slip, 'limit', 1.2), ask * 1.01);
  assert.equal(protectivePrice('buy', ask, slip, 'limit', 0.5), 0.5);

  const xrpBaseSell = swapOffer({
    ledger: 'xrpl', account: ACC, side: 'sell', base: { currency: 'XRP' }, quote: RLUSD,
    size: 1, price: protectivePrice('sell', bid, slip, 'market'), type: 'market',
  });
  assert.equal(xrpBaseSell.Flags, OFFER_FLAGS.immediateOrCancel | OFFER_FLAGS.sell);
  assert.equal(xrpBaseSell.TakerGets, '1000000');
  assert.ok(offerPrice(xrpBaseSell, 'sell') >= bid * (1 - slip) - 1e-9);

  const xrpBaseBuy = swapOffer({
    ledger: 'xrpl', account: ACC, side: 'buy', base: { currency: 'XRP' }, quote: RLUSD,
    size: 1, price: protectivePrice('buy', ask, slip, 'market'), type: 'market',
  });
  assert.equal(xrpBaseBuy.Flags, OFFER_FLAGS.immediateOrCancel);
  assert.equal(xrpBaseBuy.TakerPays, '1000000');
  assert.ok(offerPrice(xrpBaseBuy, 'buy') <= ask * (1 + slip) + 1e-9);

  const xrpQuoteSell = swapOffer({
    ledger: 'xrpl', account: ACC, side: 'sell', base: RLUSD, quote: { currency: 'XRP' },
    size: 2, price: protectivePrice('sell', 1.3, slip, 'market'), type: 'market',
  });
  assert.equal(typeof xrpQuoteSell.TakerPays, 'string');
  assert.ok(offerPrice(xrpQuoteSell, 'sell') >= 1.3 * 0.99 - 1e-9);

  const xrpQuoteBuy = swapOffer({
    ledger: 'xrpl', account: ACC, side: 'buy', base: RLUSD, quote: { currency: 'XRP' },
    size: 2, price: protectivePrice('buy', 1.32, slip, 'market'), type: 'market',
  });
  assert.equal(typeof xrpQuoteBuy.TakerGets, 'string');
  assert.ok(offerPrice(xrpQuoteBuy, 'buy') <= 1.32 * 1.01 + 1e-9);
});

test('the preview names the trade and has no network fee or total line', () => {
  assert.equal(networkFeeLabel(12), '12 drops (0.000012 XRP)');
  assert.ok(Math.abs(priceImpactPct(1, 1.01) - 1) < 1e-9);
  const lines = swapPreviewLines({
    pair: 'XRP/RLUSD',
    amount: '10 XRP',
    rate: '0.5 RLUSD',
    priceImpactPct: 1,
    slippagePct: 0.5,
  });
  assert.equal(lines.length, 5);
  assert.equal(lines.some((l) => /Network fee|Total/.test(l)), false);
});
