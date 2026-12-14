// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  OFFER_FLAGS,
  buildAmmDeposit,
  buildAmmWithdraw,
  buildCancel,
  buildOffer,
  buildSwap,
  buildTrustSet,
  firstMissingTrustline,
  formatValue,
  limitOrderAmounts,
  roundLedgerAmount,
  toDrops,
  withLastLedger,
} from '../src/dex/tx.ts';
import { messages as pl } from '../src/i18n/packs/pl.ts';
import { depthCurve, estimateFill, levelsFromOffers, spread } from '../src/dex/book.ts';
import { lookalikeWarning } from '../src/dex/issuers.ts';
import { HISTORY_PAGE, NATIVE_FEE_BUFFER_DROPS, maxSpendable, mergeHistoryPages, nativeNeedXrp, nativeOutXrp, spendableNative, type HistoryRow } from '../src/dex/account.ts';
import { NETWORK_FEE_DROPS } from '../src/dex/swap-exec.ts';

const ACC = 'rJJKbp9fXL9AR4kZwVzHLNkUCvY7D1kjCa';
const RLUSD = { currency: 'RLUSD', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De' };
const RLUSD_HEX = '524C555344000000000000000000000000000000';

test('amounts: drops are integers, token values keep 15 digits', () => {
  assert.equal(toDrops(1.5), '1500000');
  assert.equal(toDrops(0.000001), '1');
  assert.throws(() => toDrops(0.0000001));
  assert.equal(formatValue(1 / 3), '0.333333333333333');
  assert.throws(() => formatValue(0));
});

function fillPl(key: string, vars: Record<string, string>): string {
  let text = pl[key] ?? '';
  for (const [name, value] of Object.entries(vars)) text = text.replaceAll(`{${name}}`, value);
  return text;
}

test('limit buy and market sell offers', () => {
  const buy = buildOffer({ ledger: 'xrpl', account: ACC, side: 'buy', base: { currency: 'XRP' }, quote: RLUSD, size: 10, price: 0.5, type: 'limit' });
  assert.equal(buy.TransactionType, 'OfferCreate');
  assert.equal(buy.TakerPays, '10000000');
  assert.deepEqual(buy.TakerGets, { currency: RLUSD_HEX, issuer: RLUSD.issuer, value: '5' });
  assert.equal(buy.Flags, undefined);
  assert.equal(buy.NetworkID, undefined);

  const sell = buildOffer({ ledger: 'xahau', account: ACC, side: 'sell', base: { currency: 'EVR', issuer: 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8' }, quote: { currency: 'XAH' }, size: 2, price: 3, type: 'market' });
  assert.equal(sell.Flags, OFFER_FLAGS.immediateOrCancel | OFFER_FLAGS.sell);
  assert.equal(sell.NetworkID, 21337);
  assert.deepEqual(sell.TakerGets, { currency: 'EVR', issuer: 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8', value: '2' });
  assert.equal(sell.TakerPays, '6000000');
});

test('limit amount, price and total stay in quote per base and match the offer', () => {
  const xrp = { currency: 'XRP' };
  const phnix = { currency: 'PHNIX', issuer: 'rPhnixxExampleIssuerxxxxxxxxxxxx' };
  const evr = { currency: 'EVR', issuer: 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8' };
  const xah = { currency: 'XAH' };

  const buy = limitOrderAmounts({ edited: 'amount', amount: 10, total: NaN, price: 0.77, base: xrp, quote: RLUSD, ledger: 'xrpl' })!;
  assert.equal(buy.amount, 10);
  assert.equal(buy.total, 7.7);
  const buyTx = buildOffer({ ledger: 'xrpl', account: ACC, side: 'buy', base: xrp, quote: RLUSD, size: buy.amount, price: 0.77, quoteSize: buy.total, type: 'limit' });
  assert.equal(buyTx.Flags, undefined);
  assert.equal(buyTx.TakerPays, '10000000');
  assert.equal((buyTx.TakerGets as { value: string }).value, '7.7');
  assert.equal(
    fillPl('dex.limitBuy', { amount: '10', token: 'XRP', price: '0.77', quote: 'RLUSD', receive: '10', got: 'XRP' }),
    'Kupujesz 10 XRP po 0.77 RLUSD → Dostaniesz 10 XRP',
  );

  const fromTotal = limitOrderAmounts({ edited: 'total', amount: NaN, total: 7.7, price: 0.77, base: xrp, quote: RLUSD, ledger: 'xrpl' })!;
  assert.equal(fromTotal.amount, 10);
  assert.equal(fromTotal.total, 7.7);
  const fromPrice = limitOrderAmounts({ edited: 'price', amount: 10, total: 7.7, price: 0.8, base: xrp, quote: RLUSD, ledger: 'xrpl' })!;
  assert.equal(fromPrice.amount, 10);
  assert.equal(fromPrice.total, 8);

  const sell = limitOrderAmounts({ edited: 'amount', amount: 10, total: NaN, price: 0.77, base: xrp, quote: RLUSD, ledger: 'xrpl' })!;
  const sellTx = buildOffer({ ledger: 'xrpl', account: ACC, side: 'sell', base: xrp, quote: RLUSD, size: sell.amount, price: 0.77, quoteSize: sell.total, type: 'limit' });
  assert.equal(sellTx.Flags, OFFER_FLAGS.sell);
  assert.equal(sellTx.Flags & OFFER_FLAGS.immediateOrCancel, 0);
  assert.equal(sellTx.TakerGets, '10000000');
  assert.equal((sellTx.TakerPays as { value: string }).value, '7.7');
  assert.equal(nativeOutXrp(sellTx), 10);
  assert.equal(
    fillPl('dex.limitSell', { amount: '10', token: 'XRP', price: '0.77', quote: 'RLUSD', receive: '7.7', got: 'RLUSD' }),
    'Sprzedajesz 10 XRP po 0.77 RLUSD → Dostaniesz 7.7 RLUSD',
  );

  // A token priced in XRP is XRP per token, not tokens per XRP.
  const token = limitOrderAmounts({ edited: 'amount', amount: 100, total: NaN, price: 0.025, base: phnix, quote: xrp, ledger: 'xrpl' })!;
  assert.equal(token.amount, 100);
  assert.equal(token.total, 2.5);
  const tokenTx = buildOffer({ ledger: 'xrpl', account: ACC, side: 'buy', base: phnix, quote: xrp, size: token.amount, price: 0.025, quoteSize: token.total, type: 'limit' });
  assert.equal((tokenTx.TakerPays as { value: string }).value, '100');
  assert.equal(tokenTx.TakerGets, '2500000');
  assert.notEqual(tokenTx.TakerGets, '4000000000');

  const xahau = limitOrderAmounts({ edited: 'amount', amount: 4, total: NaN, price: 2, base: evr, quote: xah, ledger: 'xahau' })!;
  assert.equal(xahau.total, 8);
  const xahauTx = buildOffer({ ledger: 'xahau', account: ACC, side: 'sell', base: evr, quote: xah, size: xahau.amount, price: 2, quoteSize: xahau.total, type: 'limit' });
  assert.equal(xahauTx.NetworkID, 21337);
  assert.equal(xahauTx.Flags, OFFER_FLAGS.sell);
  assert.equal((xahauTx.TakerGets as { value: string }).value, '4');
  assert.equal(xahauTx.TakerPays, '8000000');

  const rounded = roundLedgerAmount(xrp, 1.9898939, 'xrpl');
  assert.equal(rounded, 1.989893);
  const capped = limitOrderAmounts({ edited: 'amount', amount: rounded, total: NaN, price: 0.77645768, base: xrp, quote: RLUSD, ledger: 'xrpl' })!;
  const cappedTx = buildOffer({ ledger: 'xrpl', account: ACC, side: 'sell', base: xrp, quote: RLUSD, size: capped.amount, price: 0.77645768, quoteSize: capped.total, type: 'limit' });
  assert.equal(cappedTx.TakerGets, toDrops(capped.amount));
  assert.equal((cappedTx.TakerPays as { value: string }).value, formatValue(capped.total));
  assert.equal(nativeOutXrp(cappedTx), capped.amount);
  assert.ok(capped.amount <= 1.989893);
  assert.ok(capped.total < 1.6);
  assert.ok(capped.total > 1.5);
});

test('holdings cache is keyed by ledger and address, and a Xaman socket becomes JSON-RPC', async () => {
  const { holdingsCacheKey } = await import('../src/dex/account.ts');
  const { httpFromNodeWss } = await import('../src/sources/ledger-rpc.ts');
  assert.equal(holdingsCacheKey('xahau', 'rTest'), 'opencharts:acct-view:xahau:rTest');
  assert.equal(holdingsCacheKey('xrpl', 'rTest'), 'opencharts:acct-view:xrpl:rTest');
  assert.equal(httpFromNodeWss('wss://xrplcluster.com'), 'https://xrplcluster.com/');
  assert.equal(httpFromNodeWss('wss://s1.ripple.com'), 'https://s1.ripple.com:51234/');
  assert.equal(httpFromNodeWss('wss://xahau.network'), 'https://xahau.network/');
});

test('history pages stay at 20 and a scrolled page does not repeat a hash', () => {
  assert.equal(HISTORY_PAGE, 20);
  const row = (hash: string): HistoryRow => ({ hash, type: 'Payment', result: 'tesSUCCESS', time: 1, summary: hash });
  const merged = mergeHistoryPages([row('a'), row('b')], [row('b'), row('c'), row('')]);
  assert.deepEqual(merged.map((item) => item.hash), ['a', 'b', 'c']);
});

test('a sell cannot spend more native than the reserve and fee leave free', () => {
  // rfA7… at ledger 108912538: 9.069673 XRP, reserve 1 + 0.2×36, fee buffer 2,000 drops.
  const max = maxSpendable({ native: 9.069673, reserve: 8.2 });
  assert.equal(max, 0.867673);
  const sell = buildOffer({
    ledger: 'xrpl',
    account: ACC,
    side: 'sell',
    base: { currency: 'XRP' },
    quote: RLUSD,
    size: 1,
    price: 0.77645768,
    type: 'limit',
  });
  assert.equal(nativeOutXrp(sell), 1);
  assert.ok(nativeOutXrp(sell) > max);
  assert.ok(Math.abs(max * 0.77645768 - 0.673714) < 0.001);
  const buy = buildOffer({
    ledger: 'xrpl',
    account: ACC,
    side: 'buy',
    base: { currency: 'XRP' },
    quote: RLUSD,
    size: 1,
    price: 0.78,
    type: 'limit',
  });
  assert.equal(nativeOutXrp(buy), 0);
  assert.equal(nativeOutXrp({ TransactionType: 'Payment', Amount: '1000000', SendMax: { currency: 'RLUSD', value: '1' } }), 0);
  assert.equal(maxSpendable({ token: 15.225 }), 15.225);
  assert.equal(maxSpendable({ token: 0 }), 0);
});

test('cancel, trust line, swap, AMM and expiry', () => {
  assert.deepEqual(buildCancel('xahau', ACC, 7), { TransactionType: 'OfferCancel', Account: ACC, NetworkID: 21337, OfferSequence: 7 });
  assert.equal(spendableNative(20, 1.6), 18.4);
  assert.equal(spendableNative(1, 1.2), 0);
  assert.equal(nativeOutXrp({ TransactionType: 'Payment', Fee: '12', Amount: '2000000' }), 2.000012);
  assert.equal(firstMissingTrustline([{ currency: 'XRP' }, RLUSD], 'xrpl', () => false)?.currency, 'RLUSD');
  assert.equal(firstMissingTrustline([RLUSD], 'xrpl', () => true), null);
  const trust = buildTrustSet('xrpl', ACC, RLUSD, 1e15);
  assert.deepEqual(trust.LimitAmount, { currency: RLUSD_HEX, issuer: RLUSD.issuer, value: '1000000000000000' });
  assert.equal(buildTrustSet('xrpl', ACC, RLUSD, 0).LimitAmount && (buildTrustSet('xrpl', ACC, RLUSD, 0).LimitAmount as { value: string }).value, '0');
  const swap = buildSwap({ ledger: 'xrpl', account: ACC, from: RLUSD, to: { currency: 'XRP' }, receive: 1, sendMax: 0.6, paths: [[{ currency: 'XRP' }]] });
  assert.equal(swap.Destination, ACC);
  assert.equal(swap.Amount, '1000000');
  assert.deepEqual(swap.SendMax, { currency: RLUSD_HEX, issuer: RLUSD.issuer, value: '0.6' });
  assert.equal(swap.Flags, undefined, 'never a partial payment');
  const dep = buildAmmDeposit(ACC, { currency: 'XRP' }, RLUSD, 10, 5);
  assert.deepEqual(dep.Asset, { currency: 'XRP' });
  assert.deepEqual(dep.Asset2, { currency: RLUSD_HEX, issuer: RLUSD.issuer });
  assert.equal(dep.Flags, 0x00100000);
  assert.equal(buildAmmWithdraw(ACC, { currency: 'XRP' }, RLUSD, { all: true }).Flags, 0x00020000);
  assert.equal(withLastLedger(dep, 100).LastLedgerSequence, 120);
});

test('order book levels, spread, market fill estimate and depth', () => {
  const asks = levelsFromOffers(
    [
      { TakerGets: '2000000', TakerPays: { currency: RLUSD_HEX, issuer: RLUSD.issuer, value: '1.2' } },
      { TakerGets: '1000000', TakerPays: { currency: RLUSD_HEX, issuer: RLUSD.issuer, value: '0.5' } },
    ],
    { currency: 'XRP' },
    RLUSD,
    'XRP',
    'ask',
  );
  assert.deepEqual(asks.map((l) => [l.price, l.size]), [[0.5, 1], [0.6, 2]]);
  const bids = levelsFromOffers([{ TakerGets: { currency: RLUSD_HEX, issuer: RLUSD.issuer, value: '0.9' }, TakerPays: '2000000' }], { currency: 'XRP' }, RLUSD, 'XRP', 'bid');
  assert.deepEqual(bids.map((l) => [l.price, l.size]), [[0.45, 2]]);
  const book = { asks, bids, at: 0 };
  assert.equal(spread(book).bid, 0.45);
  const fill = estimateFill(book, 'buy', 2)!;
  assert.equal(fill.cost, 0.5 + 0.6);
  assert.equal(fill.worstPrice, 0.6);
  assert.equal(fill.partial, false);
  assert.equal(estimateFill(book, 'buy', 5)!.partial, true);
  const d = depthCurve(book, 0.5);
  assert.equal(d.asks.at(-1)![1], 3);
});

test('look-alike tokens get a warning, real ones do not', () => {
  assert.equal(lookalikeWarning(RLUSD_HEX, RLUSD.issuer), false);
  assert.equal(lookalikeWarning('RLUSD', 'rDCoqEkGfyjCZRi67cVYpUmgR5U2LdcztB'), true);
  assert.equal(lookalikeWarning('ABC', 'rDCoqEkGfyjCZRi67cVYpUmgR5U2LdcztB'), false);
});

test('a trade signs one offer and the pre-sign line names only the 12-drop network fee', () => {
  assert.equal(NETWORK_FEE_DROPS, 12);
  assert.equal((NETWORK_FEE_DROPS / 1_000_000).toFixed(6), '0.000012');
  const offer = buildOffer({ ledger: 'xrpl', account: ACC, side: 'sell', base: { currency: 'XRP' }, quote: RLUSD, size: 1, price: 0.76, type: 'market' });
  assert.equal(offer.TransactionType, 'OfferCreate');
  assert.equal(offer.Destination, undefined);
  assert.equal(JSON.stringify(offer).includes('Batch'), false);
  for (const key of ['dex.signMarketSell', 'dex.signLimitBuy', 'dex.signSwap', 'dex.signCancel'] as const) {
    assert.match(pl[key] ?? '', /opłata sieci/);
    assert.equal((pl[key] ?? '').includes('Swapwick'), false);
  }
});

test('Max keeps the fee buffer free above the reserve', () => {
  assert.equal(NATIVE_FEE_BUFFER_DROPS, 2_000);
  // Exactly reserve: nothing to spend.
  assert.equal(maxSpendable({ native: 10, reserve: 10 }), 0);
  // Below reserve: nothing, never negative.
  assert.equal(maxSpendable({ native: 9.5, reserve: 10 }), 0);
  // Reserve + 12 drops (one minimum fee): the old Max would leave 0, the buffer also leaves 0.
  assert.equal(maxSpendable({ native: 10.000012, reserve: 10 }), 0);
  // Reserve + buffer exactly: 0.
  assert.equal(maxSpendable({ native: 10.002, reserve: 10 }), 0);
  // One drop over reserve + buffer: one drop.
  assert.equal(maxSpendable({ native: 10.002001, reserve: 10 }), 0.000001);
  // Ordinary balance.
  assert.equal(maxSpendable({ native: 25.5, reserve: 1.2 }), 24.298);
  // An explicit fee still works (older callers).
  assert.equal(maxSpendable({ native: 9.069673, reserve: 8.2 }, 12), 0.869661);
});

test('a Max sell needs exactly what is free; one drop more is blocked', () => {
  const native = 12.345678;
  const reserve = 1.4;
  const free = spendableNative(native, reserve);
  const max = maxSpendable({ native, reserve });
  const drops = Math.round(max * 1_000_000);
  const sell = { TransactionType: 'OfferCreate', Fee: '12', TakerGets: String(drops), TakerPays: { currency: 'USD', issuer: ACC, value: '1' } };
  assert.ok(free + 1e-9 >= nativeNeedXrp(sell));
  const over = { ...sell, TakerGets: String(drops + 1) };
  assert.ok(free + 1e-9 < nativeNeedXrp(over));
  // A token buy sends no native but still needs the fee buffer.
  const buy = { TransactionType: 'OfferCreate', Fee: '12', TakerGets: { currency: 'USD', issuer: ACC, value: '1' }, TakerPays: '1000000' };
  assert.equal(nativeNeedXrp(buy), 0.002);
  // A fee above the buffer counts in full.
  assert.equal(nativeNeedXrp({ TransactionType: 'Payment', Fee: '5000', Amount: '1000000' }), 1.005);
});
