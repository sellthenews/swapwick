// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { cancelOfferSummary, type OrderOffer } from '../src/dex/order-groups.ts';
import { messages as en } from '../src/i18n/packs/en.ts';
import { messages as pl } from '../src/i18n/packs/pl.ts';

const RLUSD = 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De';
const none = () => null;
const fill = (tpl: string, vars: Record<string, string>) => tpl.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');

test('a buy offer: receives the token, pays the counter asset', () => {
  const buy: OrderOffer = { seq: 1, gives: { currency: 'XRP', value: 1 }, receives: { currency: 'BTC', issuer: RLUSD, value: 1 } };
  assert.deepEqual(cancelOfferSummary(buy, none), { side: 'buy', amount: 1, token: 'BTC', total: 1, counter: 'XRP' });
});

test('a sell offer: gives the token, receives the counter asset', () => {
  const sell: OrderOffer = { seq: 2, gives: { currency: 'BTC', issuer: RLUSD, value: 0.5 }, receives: { currency: 'XRP', value: 2 } };
  assert.deepEqual(cancelOfferSummary(sell, none), { side: 'sell', amount: 0.5, token: 'BTC', total: 2, counter: 'XRP' });
});

test('a token/token offer is a sell of what it gives', () => {
  const o: OrderOffer = { seq: 3, gives: { currency: 'BTC', issuer: RLUSD, value: 1 }, receives: { currency: 'RLUSD', issuer: RLUSD, value: 3 } };
  assert.deepEqual(cancelOfferSummary(o, none), { side: 'sell', amount: 1, token: 'BTC', total: 3, counter: 'RLUSD' });
});

test('an offer with a zero leg has no summary (fallback sentence)', () => {
  const o: OrderOffer = { seq: 4, gives: { currency: 'XRP', value: 0 }, receives: { currency: 'BTC', issuer: RLUSD, value: 1 } };
  assert.equal(cancelOfferSummary(o, none), null);
});

test('PL and EN sentences', () => {
  const vars = { amount: '1', token: 'BTC', total: '1', counter: 'XRP' };
  assert.equal(fill(pl['dex.signCancelBuy'], vars), 'Podpiszesz: anulowanie zlecenia, kup 1 BTC za 1 XRP.');
  assert.equal(fill(pl['dex.signCancelSell'], vars), 'Podpiszesz: anulowanie zlecenia, sprzedaj 1 BTC za 1 XRP.');
  assert.equal(fill(pl['dex.signCancelSeq'], { n: '97206486' }), 'Podpiszesz: anulowanie zlecenia #97206486.');
  assert.equal(fill(en['dex.signCancelBuy'], vars), 'You will sign: cancel order, buy 1 BTC for 1 XRP.');
  assert.equal(fill(en['dex.signCancelSell'], vars), 'You will sign: cancel order, sell 1 BTC for 1 XRP.');
  assert.equal(fill(en['dex.signCancelSeq'], { n: '97206486' }), 'You will sign: cancel order #97206486.');
});

test('every language pack has its own translation of the three sentences', () => {
  for (const lang of ['ar', 'de', 'en', 'es', 'hi', 'id', 'ja', 'ko', 'pl', 'pt', 'ru', 'tr', 'vi', 'zh']) {
    const src = readFileSync(new URL('../src/i18n/packs/' + lang + '.ts', import.meta.url), 'utf8');
    for (const key of ['dex.signCancelBuy', 'dex.signCancelSell', 'dex.signCancelSeq']) {
      const m = src.match(new RegExp("'" + key.replace('.', '\\.') + "': '([^']*)'"));
      assert.ok(m, lang + ' ' + key);
      if (key !== 'dex.signCancelSeq') for (const v of ['{amount}', '{token}', '{total}', '{counter}']) assert.ok(m![1].includes(v), lang + ' ' + key + ' ' + v);
      if (lang !== 'en') assert.notEqual(m![1], en[key], lang + ' ' + key + ' is English');
    }
  }
});
