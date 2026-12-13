// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  distancePct,
  formatDistancePct,
  groupOrders,
  markWorth,
  mergeHoldings,
  ownedLots,
  type OrderOffer,
} from '../src/dex/order-groups.ts';

const ARMY = 'rGG3wQ4kUzd7Jnmk1n5NWPZjjut62kCBfC';
const RLUSD = 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De';

function offer(seq: number, gives: OrderOffer['gives'], receives: OrderOffer['receives']): OrderOffer {
  return { seq, gives, receives };
}

test('worth includes tokens locked in offers and does not add locked XRP twice', () => {
  const lots = ownedLots(
    'XRP',
    8.692837,
    [{ currency: 'ARMY', issuer: ARMY, value: 100 }],
    [
      offer(1, { currency: 'ARMY', issuer: ARMY, value: 50 }, { currency: 'XRP', value: 1 }),
      offer(2, { currency: 'XRP', value: 2 }, { currency: 'ARMY', issuer: ARMY, value: 10 }),
    ],
  );
  const army = lots.find((lot) => lot.currency === 'ARMY');
  const xrp = lots.find((lot) => lot.currency === 'XRP');
  assert.equal(army?.free, 100);
  assert.equal(army?.locked, 50);
  assert.equal(xrp?.free, 8.692837);
  assert.equal(xrp?.locked, 0);
  const worth = markWorth(lots, (currency) => (currency === 'XRP' ? 1 : currency === 'ARMY' ? 0.5 : null));
  assert.equal(worth.unpriced.length, 0);
  assert.ok(Math.abs(worth.pricedXrp - (8.692837 + 150 * 0.5)) < 1e-9);
});

test('an unknown price is listed and is not added as zero', () => {
  const lots = ownedLots('XRP', 8, [{ currency: 'FOO', issuer: 'rIssuer', value: 10 }], []);
  const worth = markWorth(lots, (currency) => (currency === 'XRP' ? 1 : currency === 'FOO' ? null : undefined));
  assert.equal(worth.pricedXrp, 8);
  assert.equal(worth.unpriced.length, 1);
  assert.equal(worth.unpriced[0]?.currency, 'FOO');
  assert.equal(worth.unpriced[0]?.amount, 10);
});

test('a price that is still loading is skipped rather than marked unpriced', () => {
  const lots = ownedLots('XRP', 3, [{ currency: 'FOO', issuer: 'rIssuer', value: 4 }], []);
  const worth = markWorth(lots, (currency) => (currency === 'XRP' ? 1 : undefined));
  assert.equal(worth.pricedXrp, 3);
  assert.equal(worth.unpriced.length, 0);
});

test('sell, buy, and cross orders expose price, XRP total, and distance from the market', () => {
  const offers = [
    offer(1, { currency: 'ARMY', issuer: ARMY, value: 2500 }, { currency: 'XRP', value: 5000 }),
    offer(2, { currency: 'XRP', value: 1 }, { currency: 'BTC', issuer: 'rBTC', value: 1 }),
    offer(3, { currency: 'PHNIX', issuer: 'rPHNIX', value: 5_000_000 }, { currency: 'RLUSD', issuer: RLUSD, value: 460 }),
  ];
  const prices: Record<string, number> = { ARMY: 0.004609822862465197, BTC: 60_000, RLUSD: 1.25, PHNIX: 0.000006 };
  const groups = groupOrders(offers, (currency) => prices[currency] ?? null);
  const army = groups.find((group) => group.token === 'ARMY');
  assert.equal(army?.orders.length, 1);
  assert.equal(army?.orders[0]?.side, 'sell');
  assert.equal(army?.orders[0]?.priceXrp, 2);
  assert.equal(army?.orders[0]?.totalXrp, 5000);
  assert.ok(Math.abs((army?.orders[0]?.distancePct ?? 0) - distancePct(2, prices.ARMY!)) < 1e-9);

  const btc = groups.find((group) => group.token === 'BTC');
  assert.equal(btc?.orders[0]?.side, 'buy');
  assert.equal(btc?.orders[0]?.priceXrp, 1);
  assert.equal(btc?.orders[0]?.totalXrp, 1);
  assert.ok((btc?.orders[0]?.distancePct ?? 0) < 0);

  const phnix = groups.find((group) => group.token === 'PHNIX');
  assert.equal(phnix?.orders[0]?.side, 'sell');
  assert.equal(phnix?.orders[0]?.totalXrp, 460 * 1.25);
  assert.equal(phnix?.orders[0]?.priceXrp, (460 * 1.25) / 5_000_000);
  assert.equal(groups.length, 3);
});

test('orders for one token stay in a single group', () => {
  const offers = [
    offer(1, { currency: 'ARMY', issuer: ARMY, value: 10 }, { currency: 'XRP', value: 1 }),
    offer(2, { currency: 'ARMY', issuer: ARMY, value: 5 }, { currency: 'XRP', value: 2 }),
  ];
  const groups = groupOrders(offers, () => 0.01);
  assert.equal(groups.length, 1);
  assert.equal(groups[0]?.orders.length, 2);
  assert.equal(groups[0]?.sellAmount, 15);
  assert.equal(groups[0]?.orders[0]?.priceXrp, 2 / 5);
});

test('distance percent is signed and large values stay compact', () => {
  assert.equal(formatDistancePct(distancePct(2, 0.004609822862465197)!), '+43.3k%');
  assert.equal(formatDistancePct(-99.998), '-100.0%');
  assert.equal(formatDistancePct(1.32), '+1.3%');
  assert.equal(formatDistancePct(19_671_644), '+19.7M%');
});

test('escrowed offer balances are added to trust lines for the PnL mark', () => {
  const rows = mergeHoldings(
    [{ currency: '41524D5900000000000000000000000000000000', issuer: ARMY, qty: 100 }],
    [{ currency: 'ARMY', issuer: ARMY, qty: 50 }],
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.currency, 'ARMY');
  assert.equal(rows[0]?.qty, 150);
});

test('an order keeps its real counter currency, and a group sums each currency apart', () => {
  const offers = [
    offer(1, { currency: 'PHNIX', issuer: 'rPHNIX', value: 5_000_000 }, { currency: 'RLUSD', issuer: RLUSD, value: 460 }),
    offer(2, { currency: 'PHNIX', issuer: 'rPHNIX', value: 1_000_000 }, { currency: 'RLUSD', issuer: RLUSD, value: 140 }),
    offer(3, { currency: 'PHNIX', issuer: 'rPHNIX', value: 100 }, { currency: 'XRP', value: 5 }),
  ];
  const prices: Record<string, number> = { PHNIX: 0.000006, RLUSD: 1.25 };
  const group = groupOrders(offers, (currency) => prices[currency] ?? null)[0]!;
  const usd = group.orders.find((order) => order.seq === 1)!;
  assert.equal(usd.counter, 'RLUSD');
  assert.equal(usd.counterTotal, 460);
  assert.equal(usd.counterPrice, 460 / 5_000_000);
  assert.equal(usd.totalXrp, 460 * 1.25);
  const xrp = group.orders.find((order) => order.seq === 3)!;
  assert.equal(xrp.counter, 'XRP');
  assert.equal(xrp.counterTotal, 5);
  assert.deepEqual(group.totals, [{ currency: 'RLUSD', value: 600 }, { currency: 'XRP', value: 5 }]);
});
