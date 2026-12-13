// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { memoryTxCache, type HistoryCache } from '../src/dex/tx-cache.ts';
import {
  assetKey,
  computePnl,
  cumulativePnl,
  slicePnlCurve,
  parseWalletTx,
  rlusdPerXrpFromAmmTx,
  rlusdPerXrpFromOffers,
  rlusdRateAt,
  sampleLedgers,
  samplesFromTrades,
  streamPnl,
  subscribe,
  xrpPerTokenFromOffers,
  markFromTouch,
  bookTouchFromOffers,
  ammSpotXrp,
  RLUSD_AMM_ACCOUNT,
  RLUSD_ISSUER,
  type ParsedWalletTx,
  type PnlReport,
} from '../src/dex/wallet-pnl.ts';
import type { XrplRpc } from '../src/dex/xrpl-nodes.ts';

const ISSUER = 'rIssuerIssuerIssuerIssuerIssuers';
const LP_ISSUER = 'rLpIssuerLpIssuerLpIssuerLpIssu';
const ACCOUNT = 'rTrader';
const ADDR = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';

function close(actual: number, expected: number, eps = 1e-8): void {
  assert.ok(Math.abs(actual - expected) <= eps, `${actual} != ${expected}`);
}

function row(report: PnlReport, currency: string) {
  const found = report.tokens.find((token) => token.currency === currency);
  assert.ok(found, currency);
  return found!;
}

let seq = 0;
function fill(opts: { ledger?: number; legs: ParsedWalletTx['legs']; feeDrops?: number; paidFee?: boolean; hash?: string; type?: string }): ParsedWalletTx {
  seq += 1;
  return {
    hash: opts.hash ?? `h${seq}`,
    ledgerIndex: opts.ledger ?? seq,
    time: opts.ledger ?? seq,
    type: opts.type ?? 'OfferCreate',
    result: 'tesSUCCESS',
    paidFee: Boolean(opts.paidFee),
    feeDrops: opts.feeDrops ?? 0,
    legs: opts.legs,
    delivered: null,
  };
}

function xrp(delta: number) {
  return { currency: 'XRP', issuer: '', delta };
}
function iou(currency: string, delta: number, issuer = ISSUER) {
  return { currency, issuer, delta };
}

test('weighted average cost across two buys and a partial sell', () => {
  const report = computePnl({
    address: ACCOUNT,
    txs: [
      fill({ ledger: 1, legs: [iou('USD', 10), xrp(-20)] }),
      fill({ ledger: 2, legs: [iou('USD', 10), xrp(-40)] }),
      fill({ ledger: 3, legs: [iou('USD', -10), xrp(50)] }),
    ],
    marks: { [assetKey({ currency: 'USD', issuer: ISSUER })]: 3 },
    currentRlusdPerXrp: 2,
    currentLedger: 3,
  });
  const usd = row(report, 'USD');
  assert.equal(usd.bought, 20);
  assert.equal(usd.sold, 10);
  assert.equal(usd.avgBuy, 3);
  assert.equal(usd.avgSell, 5);
  assert.equal(usd.remaining, 10);
  assert.equal(usd.realizedXrp, 20);
  assert.equal(usd.unrealizedXrp, 0);
  close(usd.roiPct ?? 0, (20 / 60) * 100);
  assert.equal(report.realizedXrp, 20);
  assert.equal(report.unrealizedXrp, 0);
  assert.equal(report.totalPnlXrp, 20);
  assert.equal(report.winRate, 1);
  assert.equal(report.profitFactor, Infinity);
  assert.equal(report.totalLossesXrp, 0);
  assert.equal(report.bestTrade?.pnlXrp, 20);
  assert.equal(report.worstTrade?.pnlXrp, 20);
  assert.equal(report.bestToken?.currency, 'USD');
  close(usd.unrealizedUsd ?? 0, 0);
  close(usd.realizedUsd ?? 0, 40);
  assert.equal(report.usdEstimated, false);
});

test('a losing close sets win rate, profit factor, and the worst trade', () => {
  const report = computePnl({
    address: ACCOUNT,
    txs: [
      fill({ ledger: 1, hash: 'win', legs: [iou('AAA', 10), xrp(-10)] }),
      fill({ ledger: 2, hash: 'win-sell', legs: [iou('AAA', -10), xrp(12)] }),
      fill({ ledger: 3, hash: 'lose', legs: [iou('BBB', 10), xrp(-10)] }),
      fill({ ledger: 4, hash: 'lose-sell', legs: [iou('BBB', -10), xrp(4)] }),
    ],
  });
  assert.equal(report.winRate, 0.5);
  close(report.profitFactor ?? 0, 2 / 6);
  assert.equal(report.totalLossesXrp, 6);
  assert.equal(report.realizedXrp, -4);
  assert.equal(report.bestTrade?.hash, 'win-sell');
  assert.equal(report.worstTrade?.hash, 'lose-sell');
  assert.equal(report.bestToken?.currency, 'AAA');
  assert.equal(report.worstToken?.currency, 'BBB');
  assert.equal(report.closedTrades, 2);
});

test('newest-first input is still costed oldest-first', () => {
  const report = computePnl({
    address: ACCOUNT,
    txs: [
      fill({ ledger: 2, legs: [iou('USD', -10), xrp(15)] }),
      fill({ ledger: 1, legs: [iou('USD', 10), xrp(-10)] }),
    ],
  });
  assert.equal(row(report, 'USD').realizedXrp, 5);
  assert.equal(report.bestTrade?.missingBasis, false);
});

test('a sale larger than the tracked lot uses zero basis for the extra', () => {
  const report = computePnl({
    address: ACCOUNT,
    txs: [fill({ legs: [iou('USD', -4), xrp(9)] })],
  });
  assert.equal(report.realizedXrp, 9);
  assert.equal(report.bestTrade?.missingBasis, true);
  assert.equal(report.bestTrade?.basisXrp, 0);
});

test('network fees are capitalized into buys and taken out of sell proceeds', () => {
  const report = computePnl({
    address: ACCOUNT,
    txs: [
      fill({ ledger: 1, paidFee: true, feeDrops: 1_000, legs: [iou('USD', 10), xrp(-10)] }),
      fill({ ledger: 2, paidFee: true, feeDrops: 1_000, legs: [iou('USD', -10), xrp(12)] }),
    ],
    marks: { [assetKey({ currency: 'USD', issuer: ISSUER })]: 1 },
  });
  const usd = row(report, 'USD');
  close(usd.avgBuy ?? 0, 1.0001);
  close(usd.avgSell ?? 0, 1.1999);
  close(usd.realizedXrp, 1.998);
  close(report.feesXrp, 0.002);
  close(report.realizedXrp, 1.998);
  assert.equal(report.totalLossesXrp, 0);
});

test('a buy fee shows up as unrealized loss before the lot is sold', () => {
  const report = computePnl({
    address: ACCOUNT,
    txs: [fill({ paidFee: true, feeDrops: 1_000_000, legs: [iou('USD', 10), xrp(-10)] })],
    marks: { [assetKey({ currency: 'USD', issuer: ISSUER })]: 1 },
  });
  close(row(report, 'USD').unrealizedXrp, -1);
  close(report.totalPnlXrp, -1);
  close(report.feesXrp, 1);
  assert.equal(report.realizedXrp, 0);
  assert.equal(report.totalLossesXrp, 0);
});

test('placing an offer is not a fill; the fee is a realized loss', () => {
  const report = computePnl({
    address: ACCOUNT,
    txs: [fill({ paidFee: true, feeDrops: 15, legs: [] })],
  });
  assert.equal(report.tokens.length, 0);
  assert.equal(report.closedTrades, 0);
  assert.equal(report.winRate, null);
  close(report.realizedXrp, -0.000015);
  close(report.totalLossesXrp, 0.000015);
  assert.equal(report.profitFactor, 0);
  close(report.feesXrp, 0.000015);
});

test('tokens received with nothing spent are airdrops, and sending them is not a sale', () => {
  const bought = computePnl({
    address: ACCOUNT,
    txs: [
      fill({ ledger: 1, legs: [iou('USD', 100), xrp(-50)] }),
      fill({ ledger: 2, legs: [iou('USD', -40)] }),
      fill({ ledger: 3, legs: [iou('DROP', 10)] }),
    ],
    marks: { [assetKey({ currency: 'DROP', issuer: ISSUER })]: 2 },
  });
  const usd = row(bought, 'USD');
  assert.equal(usd.remaining, 60);
  assert.equal(usd.sold, 0);
  assert.equal(usd.realizedXrp, 0);
  assert.equal(usd.avgBuy, 0.5);
  const drop = row(bought, 'DROP');
  assert.deepEqual(drop.flags, ['airdrop/transfer']);
  assert.equal(drop.bought, 0);
  assert.equal(drop.avgBuy, null);
  assert.equal(drop.remaining, 10);
  // Given tokens cost nothing, so their whole value is profit: 10 x 2.
  assert.equal(drop.unrealizedXrp, 20);
  assert.equal(drop.roiPct, null);
  assert.equal(bought.winRate, null);

  const sold = computePnl({
    address: ACCOUNT,
    txs: [
      fill({ ledger: 1, legs: [iou('USD', 100), xrp(-50)] }),
      fill({ ledger: 2, legs: [iou('USD', -40)] }),
      fill({ ledger: 3, legs: [iou('USD', -60), xrp(90)] }),
      fill({ ledger: 4, legs: [iou('DROP', 10)] }),
      fill({ ledger: 5, legs: [iou('DROP', -10), xrp(5)] }),
    ],
  });
  assert.equal(row(sold, 'USD').realizedXrp, 60);
  assert.equal(row(sold, 'USD').remaining, 0);
  const dumped = row(sold, 'DROP');
  // Selling given tokens for 5 XRP is a 5 XRP profit.
  assert.equal(dumped.realizedXrp, 5);
  assert.equal(dumped.avgBuy, null);
  assert.deepEqual(dumped.flags, ['airdrop/transfer']);
  assert.equal(sold.bestTrade?.pnlXrp, 60);
  assert.equal(sold.worstTrade?.pnlXrp, 5);
  assert.equal(sold.worstTrade?.basisXrp, 0);
});

test('a payment that only sends tokens and XRP is not a sale', () => {
  const report = computePnl({
    address: ACCOUNT,
    txs: [
      fill({ ledger: 1, legs: [iou('USD', 10), xrp(-10)] }),
      fill({ ledger: 2, type: 'Payment', legs: [iou('USD', -4), xrp(-2)] }),
      fill({ ledger: 3, type: 'Payment', legs: [iou('USD', 6), xrp(1)] }),
    ],
    marks: { [assetKey({ currency: 'USD', issuer: ISSUER })]: 3 },
  });
  const usd = row(report, 'USD');
  assert.equal(usd.remaining, 12);
  assert.equal(usd.realizedXrp, 0);
  // 4 of the 6 returned tokens refill the away pool at the original cost. The other 2 are new.
  assert.equal(usd.basisRestored, 4);
  assert.equal(usd.basisQty, 10);
  assert.equal(usd.giftQty, 2);
  assert.equal(usd.basisPerUnit, 1);
  // 10 with a cost of 1 marked at 3 is +20, and the 2 given tokens are worth 2 x 3 = 6 on top.
  assert.equal(usd.unrealizedXrp, 26);
  assert.equal(report.closedTrades, 0);
});

test('a plain transfer out and back carries the average cost', () => {
  const round = computePnl({
    address: ACCOUNT,
    txs: [
      fill({ ledger: 1, legs: [iou('USD', 10), xrp(-20)] }),
      fill({ ledger: 2, type: 'Payment', legs: [iou('USD', -10)] }),
      fill({ ledger: 3, type: 'Payment', legs: [iou('USD', 10)] }),
    ],
    marks: { [assetKey({ currency: 'USD', issuer: ISSUER })]: 3 },
  });
  const usd = row(round, 'USD');
  assert.equal(usd.basisRestored, 10);
  assert.equal(usd.basisQty, 10);
  assert.equal(usd.giftQty, 0);
  assert.equal(usd.basisPerUnit, 2);
  assert.equal(usd.realizedXrp, 0);
  assert.equal(usd.unrealizedXrp, 10);
  assert.equal(usd.bought, 10);

  const extra = computePnl({
    address: ACCOUNT,
    txs: [
      fill({ ledger: 1, legs: [iou('USD', 10), xrp(-20)] }),
      fill({ ledger: 2, type: 'Payment', legs: [iou('USD', -10)] }),
      fill({ ledger: 3, type: 'Payment', legs: [iou('USD', 14)] }),
      fill({ ledger: 4, legs: [iou('USD', -10), xrp(30)] }),
    ],
  });
  const sold = row(extra, 'USD');
  assert.equal(sold.basisRestored, 10);
  // The sale takes the 4 given tokens first (cost 0, 12 XRP of the 30). The other 6 use the restored cost of 2 (18 - 12 = 6).
  assert.equal(sold.realizedXrp, 18);
  assert.equal(extra.closedTrades, 1);

  const gifted = computePnl({
    address: ACCOUNT,
    txs: [
      fill({ ledger: 1, type: 'Payment', legs: [iou('USD', 8)] }),
      fill({ ledger: 2, type: 'Payment', legs: [iou('USD', -8)] }),
      fill({ ledger: 3, type: 'Payment', legs: [iou('USD', 8)] }),
    ],
    marks: { [assetKey({ currency: 'USD', issuer: ISSUER })]: 4 },
  });
  const gift = row(gifted, 'USD');
  assert.equal(gift.basisRestored, 0);
  assert.equal(gift.basisQty, 0);
  assert.equal(gift.giftQty, 8);
  assert.equal(gift.unrealizedXrp, 32);
});

test('live balances override the reconstructed remainder', () => {
  const report = computePnl({
    address: ACCOUNT,
    txs: [fill({ legs: [iou('USD', 10), xrp(-10)] })],
    balances: [{ currency: 'USD', issuer: ISSUER, qty: 4 }],
    marks: { [assetKey({ currency: 'USD', issuer: ISSUER })]: 3 },
  });
  const usd = row(report, 'USD');
  assert.equal(usd.remaining, 4);
  assert.equal(usd.unrealizedXrp, 8);
});

test('an XRP/RLUSD round trip prices USD from the fill itself', () => {
  const txs = [
    fill({ ledger: 100, legs: [iou('RLUSD', 20, RLUSD_ISSUER), xrp(-10)] }),
    fill({ ledger: 200, legs: [iou('RLUSD', -20, RLUSD_ISSUER), xrp(15)] }),
  ];
  const samples = samplesFromTrades(txs);
  assert.equal(samples.length, 2);
  assert.equal(rlusdRateAt(samples, 200, 800)?.estimated, false);
  assert.equal(rlusdRateAt(samples, 5_000, 800)?.estimated, true);
  const report = computePnl({ address: ACCOUNT, txs, currentRlusdPerXrp: 0.8, currentLedger: 200 });
  close(report.realizedXrp, 5);
  close(report.realizedUsd ?? 0, 5 * (20 / 15));
  assert.equal(report.usdEstimated, false);
  assert.equal(report.bestTrade?.usdEstimated, false);
});

test('a far RLUSD print is marked as an estimate', () => {
  const report = computePnl({
    address: ACCOUNT,
    txs: [
      fill({ ledger: 100, legs: [iou('USD', 10), xrp(-10)] }),
      fill({ ledger: 200, legs: [iou('USD', -10), xrp(12)] }),
    ],
    samples: [{ ledgerIndex: 5_000, rlusdPerXrp: 0.5 }],
    nearLedgers: 800,
    currentRlusdPerXrp: 0.5,
    currentLedger: 5_000,
  });
  close(report.realizedUsd ?? 0, 1);
  assert.equal(report.usdEstimated, true);
  assert.equal(report.bestTrade?.usdEstimated, true);
});

test('cross-currency sells use the RLUSD bridge, including a partial delivery', () => {
  const report = computePnl({
    address: ACCOUNT,
    txs: [
      fill({ ledger: 1, legs: [iou('USD', 10), xrp(-10)] }),
      fill({ ledger: 2, legs: [iou('USD', -10), iou('RLUSD', 10, RLUSD_ISSUER)] }),
    ],
    samples: [{ ledgerIndex: 2, rlusdPerXrp: 0.5 }],
    currentLedger: 2,
  });
  close(row(report, 'USD').realizedXrp, 10);
  close(row(report, 'RLUSD').avgBuy ?? 0, 2);
  assert.equal(report.usdEstimated, false);
});

test('a token-for-token swap uses the book mark and flags the estimate', () => {
  const report = computePnl({
    address: ACCOUNT,
    txs: [
      fill({ ledger: 1, legs: [iou('AAA', 2), xrp(-5)] }),
      fill({ ledger: 2, legs: [iou('AAA', -2), iou('BBB', 4)] }),
    ],
    marks: { [assetKey({ currency: 'AAA', issuer: ISSUER })]: 3 },
    samples: [{ ledgerIndex: 2, rlusdPerXrp: 1 }],
  });
  close(row(report, 'AAA').realizedXrp, 1);
  close(row(report, 'BBB').avgBuy ?? 0, 1.5);
  assert.equal(report.bestTrade?.usdEstimated, true);
  assert.equal(report.usdEstimated, true);
});

test('two-sided AMM deposit and withdraw move basis instead of booking a fake sale', () => {
  const quiet = computePnl({
    address: ACCOUNT,
    txs: [
      fill({ ledger: 1, legs: [iou('USD', 5), xrp(-5)] }),
      fill({ ledger: 2, legs: [iou('USD', -5), xrp(-10), iou('LP', 8, LP_ISSUER)] }),
      fill({ ledger: 3, legs: [iou('LP', -8, LP_ISSUER), xrp(10), iou('USD', 5)] }),
    ],
  });
  assert.equal(quiet.closedTrades, 0);
  assert.equal(quiet.realizedXrp, 0);
  assert.equal(row(quiet, 'LP').remaining, 0);
  close(row(quiet, 'USD').avgBuy ?? 0, 1);

  const marked = computePnl({
    address: ACCOUNT,
    txs: [
      fill({ ledger: 1, legs: [iou('USD', 5), xrp(-5)] }),
      fill({ ledger: 2, legs: [iou('USD', -5), xrp(-10), iou('LP', 8, LP_ISSUER)] }),
    ],
    marks: { [assetKey({ currency: 'USD', issuer: ISSUER })]: 1.2 },
    samples: [{ ledgerIndex: 2, rlusdPerXrp: 1 }],
  });
  close(row(marked, 'USD').realizedXrp, 1);
  close((row(marked, 'LP').avgBuy ?? 0) * row(marked, 'LP').bought, 16);
  assert.equal(marked.bestTrade?.usdEstimated, true);

  const cashed = computePnl({
    address: ACCOUNT,
    txs: [
      fill({ ledger: 1, legs: [iou('LP', 8, LP_ISSUER), xrp(-15)] }),
      fill({ ledger: 2, legs: [iou('LP', -8, LP_ISSUER), xrp(20), iou('USD', 5)] }),
    ],
  });
  close(cashed.realizedXrp, 5);
  assert.equal(cashed.winRate, 1);
  assert.deepEqual(row(cashed, 'USD').flags, ['airdrop/transfer']);
  assert.equal(row(cashed, 'USD').avgBuy, null);
});

test('book mids and AMM reserves', () => {
  const ask = rlusdPerXrpFromOffers(
    [{ TakerGets: '2348335280', TakerPays: { currency: '524C555344000000000000000000000000000000', issuer: RLUSD_ISSUER, value: '1911.0048' } }],
    [],
  );
  close(ask ?? 0, 1911.0048 / (2_348_335_280 / 1_000_000));
  const mid = rlusdPerXrpFromOffers(
    [{ TakerGets: '2000000', TakerPays: { currency: 'RLUSD', issuer: RLUSD_ISSUER, value: '1.2' } }],
    [{ TakerGets: { currency: 'RLUSD', issuer: RLUSD_ISSUER, value: '0.8' }, TakerPays: '2000000' }],
  );
  close(mid ?? 0, 0.5);
  const token = xrpPerTokenFromOffers(
    [{ TakerGets: { currency: 'USD', value: '10' }, TakerPays: '20000000' }],
    [{ TakerGets: '15000000', TakerPays: { currency: 'USD', value: '10' } }],
    'USD',
  );
  close(token ?? 0, 1.75);
  const dust = xrpPerTokenFromOffers(
    [
      { TakerGets: { currency: 'USD', value: '5000' }, TakerPays: '200000000', taker_gets_funded: { currency: 'USD', value: '0.0000009' }, taker_pays_funded: '0' },
      { TakerGets: { currency: 'USD', value: '10' }, TakerPays: '20000000' },
    ],
    [{ TakerGets: '15000000', TakerPays: { currency: 'USD', value: '10' } }],
    'USD',
  );
  close(dust ?? 0, 1.75);
  const amm = rlusdPerXrpFromAmmTx({
    ledger_index: 42,
    tx: { TransactionType: 'Payment' },
    meta: {
      AffectedNodes: [
        { ModifiedNode: { LedgerEntryType: 'AccountRoot', FinalFields: { Account: RLUSD_AMM_ACCOUNT, Balance: '2000000000' }, PreviousFields: { Balance: '1900000000' } } },
        {
          ModifiedNode: {
            LedgerEntryType: 'RippleState',
            FinalFields: {
              Balance: { currency: '524C555344000000000000000000000000000000', issuer: RLUSD_AMM_ACCOUNT, value: '3' },
              HighLimit: { currency: '524C555344000000000000000000000000000000', issuer: RLUSD_ISSUER, value: '0' },
              LowLimit: { currency: '524C555344000000000000000000000000000000', issuer: RLUSD_AMM_ACCOUNT, value: '0' },
            },
            PreviousFields: { Balance: { currency: 'RLUSD', issuer: RLUSD_AMM_ACCOUNT, value: '4' } },
          },
        },
      ],
    },
  });
  assert.equal(amm?.ledgerIndex, 42);
  close(amm?.rlusdPerXrp ?? 0, 3 / 2_000);
  assert.deepEqual(sampleLedgers(100, 300, 3), [100, 200, 300]);
});

function accountNode(prev: string, final: string) {
  return {
    ModifiedNode: {
      LedgerEntryType: 'AccountRoot',
      FinalFields: { Account: ACCOUNT, Balance: final },
      PreviousFields: { Balance: prev },
    },
  };
}

function lineNode(currency: string, prev: string, final: string, issuer = ISSUER) {
  return {
    ModifiedNode: {
      LedgerEntryType: 'RippleState',
      FinalFields: {
        Balance: { currency, issuer: ACCOUNT, value: final },
        HighLimit: { currency, issuer, value: '0' },
        LowLimit: { currency, issuer: ACCOUNT, value: '1000000' },
      },
      PreviousFields: { Balance: { currency, issuer: ACCOUNT, value: prev } },
    },
  };
}

test('OfferCreate partial fills use the balance change, not the resting offer', () => {
  const raw = {
    hash: 'PARTIAL',
    ledger_index: 15,
    tx: { TransactionType: 'OfferCreate', Account: ACCOUNT, Fee: '12', date: 700_000_000 },
    meta: {
      TransactionResult: 'tesSUCCESS',
      AffectedNodes: [
        accountNode('102000012', '100000000'),
        lineNode('USD', '0', '8'),
        { CreatedNode: { LedgerEntryType: 'Offer', NewFields: { Account: ACCOUNT, TakerGets: '999000000', TakerPays: { currency: 'USD', issuer: ISSUER, value: '4000' } } } },
      ],
    },
  };
  const parsed = parseWalletTx(raw, ACCOUNT);
  assert.ok(parsed);
  const xrpLeg = parsed!.legs.find((leg) => leg.currency === 'XRP');
  close(xrpLeg?.delta ?? 0, -2);
  const report = computePnl({ address: ACCOUNT, txs: [parsed!] });
  close(row(report, 'USD').avgBuy ?? 0, 2.000012 / 8);
  close(report.feesXrp, 0.000012);
  assert.notEqual(row(report, 'USD').boughtXrp, 999);
});

test('a fill of our resting offer does not charge the taker fee', () => {
  const raw = {
    hash: 'REST',
    ledger_index: 16,
    tx: { TransactionType: 'OfferCreate', Account: 'rOther', Fee: '10', date: 700_000_100 },
    meta: {
      TransactionResult: 'tesSUCCESS',
      AffectedNodes: [
        accountNode('105000000', '100000000'),
        lineNode('USD', '1', '5'),
        { DeletedNode: { LedgerEntryType: 'Offer', FinalFields: { Account: ACCOUNT, TakerGets: '0' }, PreviousFields: { TakerGets: '5000000' } } },
      ],
    },
  };
  const parsed = parseWalletTx(raw, ACCOUNT);
  assert.equal(parsed?.paidFee, false);
  const report = computePnl({ address: ACCOUNT, txs: [parsed!] });
  close((row(report, 'USD').avgBuy ?? 0) * row(report, 'USD').bought, 5);
  assert.equal(report.feesXrp, 0);
});

test('creating or cancelling an offer only books the fee', () => {
  const created = parseWalletTx({
    hash: 'NEW',
    ledger_index: 3,
    tx: { TransactionType: 'OfferCreate', Account: ACCOUNT, Fee: '15', date: 700_000_000 },
    meta: {
      TransactionResult: 'tesSUCCESS',
      AffectedNodes: [
        accountNode('100000015', '100000000'),
        { CreatedNode: { LedgerEntryType: 'Offer', NewFields: { Account: ACCOUNT, TakerGets: '62000000' } } },
      ],
    },
  }, ACCOUNT);
  const cancelled = parseWalletTx({
    hash: 'CANCEL',
    ledger_index: 4,
    tx: { TransactionType: 'OfferCancel', Account: ACCOUNT, Fee: '15', date: 700_000_100 },
    meta: {
      TransactionResult: 'tesSUCCESS',
      AffectedNodes: [
        accountNode('100000015', '100000000'),
        { DeletedNode: { LedgerEntryType: 'Offer', FinalFields: { Account: ACCOUNT, TakerGets: '62000000' } } },
      ],
    },
  }, ACCOUNT);
  const report = computePnl({ address: ACCOUNT, txs: [created!, cancelled!] });
  assert.equal(report.tokens.length, 0);
  assert.equal(report.closedTrades, 0);
  close(report.feesXrp, 0.00003);
  close(report.totalLossesXrp, 0.00003);
});

test('AMM and multi-hop payments use delivered_amount and balance changes, not SendMax', () => {
  const raw = {
    hash: 'HOP',
    ledger_index: 50,
    tx: {
      TransactionType: 'Payment',
      Account: ACCOUNT,
      Destination: ACCOUNT,
      Fee: '12',
      date: 700_000_000,
      Amount: { currency: 'EUR', issuer: ISSUER, value: '1000' },
      SendMax: '100000000',
      Paths: [[{ currency: 'USD', issuer: ISSUER }]],
    },
    meta: {
      TransactionResult: 'tesSUCCESS',
      delivered_amount: { currency: 'EUR', issuer: ISSUER, value: '4' },
      AffectedNodes: [accountNode('104000012', '100000000'), lineNode('EUR', '0', '4')],
    },
  };
  const parsed = parseWalletTx(raw, ACCOUNT);
  assert.equal(parsed?.type, 'Payment');
  assert.equal(parsed?.delivered?.value, 4);
  assert.equal(parsed?.legs.filter((leg) => leg.currency === 'EUR').length, 1);
  const report = computePnl({ address: ACCOUNT, txs: [parsed!] });
  const eur = row(report, 'EUR');
  assert.equal(eur.bought, 4);
  close((eur.avgBuy ?? 0) * eur.bought, 4.000012);
  assert.notEqual(eur.boughtXrp, 100);
});

test('delivered_amount fills a missing receive line and does not double a present one', () => {
  const missing = parseWalletTx({
    hash: 'MISS',
    ledger_index: 8,
    tx: { TransactionType: 'Payment', Account: ACCOUNT, Destination: ACCOUNT, Fee: '12', date: 700_000_000, SendMax: '100000000' },
    meta: {
      TransactionResult: 'tesSUCCESS',
      delivered_amount: { currency: 'USD', issuer: ISSUER, value: '7' },
      AffectedNodes: [accountNode('103000012', '100000000')],
    },
  }, ACCOUNT);
  const present = parseWalletTx({
    hash: 'BOTH',
    ledger_index: 9,
    tx: { TransactionType: 'Payment', Account: 'rOther', Destination: ACCOUNT, Fee: '12', date: 700_000_000 },
    meta: {
      TransactionResult: 'tesSUCCESS',
      delivered_amount: { currency: 'USD', issuer: ISSUER, value: '7' },
      AffectedNodes: [lineNode('USD', '0', '7')],
    },
  }, ACCOUNT);
  assert.equal(missing?.legs.find((leg) => leg.currency === 'USD')?.delta, 7);
  assert.equal(present?.legs.filter((leg) => leg.currency === 'USD').length, 1);
  const report = computePnl({ address: ACCOUNT, txs: [missing!] });
  close((row(report, 'USD').avgBuy ?? 0) * row(report, 'USD').bought, 3.000012);
  const airdrop = computePnl({ address: ACCOUNT, txs: [present!] });
  assert.deepEqual(row(airdrop, 'USD').flags, ['airdrop/transfer']);
  assert.equal(row(airdrop, 'USD').bought, 0);
});

test('a failed transaction burns the fee and does not apply the balance lines', () => {
  const parsed = parseWalletTx({
    hash: 'TEC',
    ledger_index: 11,
    tx: { TransactionType: 'Payment', Account: ACCOUNT, Destination: ACCOUNT, Fee: '12', date: 700_000_000 },
    meta: {
      TransactionResult: 'tecPATH_PARTIAL',
      delivered_amount: { currency: 'USD', issuer: ISSUER, value: '100' },
      AffectedNodes: [accountNode('110000012', '100000000'), lineNode('USD', '0', '100')],
    },
  }, ACCOUNT);
  assert.equal(parsed?.legs.length, 0);
  const report = computePnl({ address: ACCOUNT, txs: [parsed!] });
  assert.equal(report.tokens.length, 0);
  close(report.realizedXrp, -0.000012);
  close(report.feesXrp, 0.000012);
});

function bare(hash: string, ledger: number) {
  return {
    hash,
    ledger_index: ledger,
    tx: { TransactionType: 'TrustSet', Account: ADDR, Fee: '12', date: 700_000_000 + ledger },
    meta: { TransactionResult: 'tesSUCCESS', AffectedNodes: [] },
  };
}

test('history emits the first page before older pages, then only fetches newer ledgers', async () => {
  const cache = memoryTxCache<ParsedWalletTx>();
  const calls: Array<Record<string, unknown>> = [];
  const timeouts: number[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let walletCalls = 0;
  const rpc: XrplRpc = {
    async request(_command, params, opts) {
      calls.push(params ?? {});
      timeouts.push(opts?.timeoutMs ?? 0);
      walletCalls += 1;
      if (walletCalls === 1) return { transactions: [bare('new', 20)], marker: { seq: 1 } };
      if (walletCalls === 2) {
        await gate;
        return { transactions: [bare('old', 10)] };
      }
      return { transactions: [] };
    },
    close() {},
  };
  const results: PnlReport[] = [];
  const pending = streamPnl(ADDR, { result: (report) => results.push(report) }, { cache, rpc, discover: false });
  try {
    for (let i = 0; i < 50 && results.length < 1; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(results.length >= 1);
    assert.equal(results[0]!.partial, true);
    assert.equal(results[0]!.settled, false);
    assert.equal(results[0]!.transactions, 1);
    assert.equal(timeouts[0], 1_800);
    assert.equal(calls[0]?.limit, 80);
  } finally {
    release();
  }
  await pending;
  const done = results.at(-1)!;
  assert.equal(done.historyComplete, true);
  assert.equal(done.settled, true);
  assert.equal(done.partial, false);
  assert.equal(done.transactions, 2);
  close(done.feesXrp, 0.000024);

  calls.length = 0;
  const again: PnlReport[] = [];
  await streamPnl(ADDR, { result: (report) => again.push(report) }, { cache, rpc, discover: false });
  assert.ok(again.length >= 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.ledger_index_min, 20);
  assert.equal(calls[0]?.forward, true);
  assert.equal(again[0]?.settled, false);
  assert.equal(again.at(-1)?.historyComplete, true);
  assert.equal(again.at(-1)?.settled, true);
});

test('an aborted walk keeps the first page and stops', async () => {
  const cache = memoryTxCache<ParsedWalletTx>();
  let calls = 0;
  const controller = new AbortController();
  const rpc: XrplRpc = {
    async request(_command, _params, opts) {
      calls += 1;
      if (calls === 1) return { transactions: [bare('a', 5)], marker: { seq: 1 } };
      return await new Promise((_resolve, reject) => {
        const fail = () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        };
        if (opts?.signal?.aborted) fail();
        else opts?.signal?.addEventListener('abort', fail, { once: true });
      });
    },
    close() {},
  };
  const results: PnlReport[] = [];
  const pending = streamPnl(ADDR, { result: (report) => results.push(report) }, { cache, rpc, discover: false, signal: controller.signal });
  for (let i = 0; i < 50 && results.length < 1; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  controller.abort();
  await assert.rejects(pending, /aborted/);
  assert.equal(results[0]?.transactions, 1);
  assert.equal(results[0]?.partial, true);
});

test('subscribe inline reports progress and a finished result', async () => {
  const rpc: XrplRpc = {
    async request() {
      return { transactions: [bare('only', 4)] };
    },
    close() {},
  };
  const progress: string[] = [];
  const results: PnlReport[] = [];
  await new Promise<void>((resolve, reject) => {
    subscribe(ADDR, (update) => progress.push(update.phase), (report) => results.push(report), {
      mode: 'inline',
      discover: false,
      rpc,
      cache: memoryTxCache(),
      onError: reject,
    });
    const timer = setInterval(() => {
      if (progress.includes('done')) {
        clearInterval(timer);
        resolve();
      }
    }, 0);
  });
  assert.ok(progress.includes('history'));
  assert.equal(progress.at(-1), 'done');
  assert.equal(results.at(-1)?.historyComplete, true);
  assert.equal(results.at(-1)?.settled, true);
  assert.equal(results.at(-1)?.transactions, 1);
});

test('a bad address fails before any RPC', async () => {
  let calls = 0;
  const rpc: XrplRpc = {
    async request() {
      calls += 1;
      return { transactions: [] };
    },
    close() {},
  };
  await assert.rejects(streamPnl('not-an-address', {}, { rpc, discover: false, cache: memoryTxCache() }), /classic r-address/);
  assert.equal(calls, 0);
});

test('discover reads balances, the RLUSD book, and token marks from the nodes', async () => {
  const cache = memoryTxCache<ParsedWalletTx>();
  const raw = {
    hash: 'BUY',
    ledger_index: 1000,
    tx: { TransactionType: 'OfferCreate', Account: ADDR, Fee: '12', date: 800_000_000 },
    meta: {
      TransactionResult: 'tesSUCCESS',
      AffectedNodes: [
        {
          ModifiedNode: {
            LedgerEntryType: 'AccountRoot',
            FinalFields: { Account: ADDR, Balance: '100000000' },
            PreviousFields: { Balance: '110000012' },
          },
        },
        {
          ModifiedNode: {
            LedgerEntryType: 'RippleState',
            FinalFields: {
              Balance: { currency: 'USD', issuer: ADDR, value: '10' },
              HighLimit: { currency: 'USD', issuer: ISSUER, value: '0' },
              LowLimit: { currency: 'USD', issuer: ADDR, value: '100' },
            },
            PreviousFields: { Balance: { currency: 'USD', issuer: ADDR, value: '0' } },
          },
        },
      ],
    },
  };
  const rpc: XrplRpc = {
    async request(command, params) {
      if (command === 'account_tx' && params?.account === ADDR) return { transactions: [raw] };
      if (command === 'account_tx') return { transactions: [] };
      if (command === 'account_lines') return { lines: [{ currency: 'USD', account: ISSUER, balance: '10' }] };
      if (command === 'ledger') return { ledger_index: 5000 };
      if (command === 'book_offers') {
        const gets = params?.taker_gets as { currency?: string };
        const pays = params?.taker_pays as { currency?: string };
        if (gets?.currency === 'XRP' && pays?.currency?.startsWith('524C')) {
          return { offers: [{ TakerGets: '2000000', TakerPays: { currency: 'RLUSD', issuer: RLUSD_ISSUER, value: '1' } }] };
        }
        if (gets?.currency?.startsWith('524C')) {
          return { offers: [{ TakerGets: { currency: 'RLUSD', issuer: RLUSD_ISSUER, value: '1' }, TakerPays: '2000000' }] };
        }
        if (pays?.currency === 'XRP') {
          return { offers: [{ TakerGets: { currency: 'USD', issuer: ISSUER, value: '10' }, TakerPays: '20000000' }] };
        }
        return { offers: [{ TakerGets: '20000000', TakerPays: { currency: 'USD', issuer: ISSUER, value: '10' } }] };
      }
      return {};
    },
    close() {},
  };
  const results: PnlReport[] = [];
  await streamPnl(ADDR, { result: (report) => results.push(report) }, { cache, rpc, discover: true, maxRateSamples: 1 });
  const final = results.at(-1)!;
  const usd = row(final, 'USD');
  assert.equal(usd.remaining, 10);
  close(usd.unrealizedXrp, 9.999988);
  close(final.unrealizedUsd ?? 0, 4.999994);
  assert.equal(final.historyComplete, true);
  assert.equal(final.settled, true);
});

function buyRaw(): unknown {
  return {
    hash: 'BUY2',
    ledger_index: 1000,
    tx: { TransactionType: 'OfferCreate', Account: ADDR, Fee: '12', date: 800_000_000 },
    meta: {
      TransactionResult: 'tesSUCCESS',
      AffectedNodes: [
        { ModifiedNode: { LedgerEntryType: 'AccountRoot', FinalFields: { Account: ADDR, Balance: '100000000' }, PreviousFields: { Balance: '110000012' } } },
        {
          ModifiedNode: {
            LedgerEntryType: 'RippleState',
            FinalFields: {
              Balance: { currency: 'USD', issuer: ADDR, value: '10' },
              HighLimit: { currency: 'USD', issuer: ISSUER, value: '0' },
              LowLimit: { currency: 'USD', issuer: ADDR, value: '100' },
            },
            PreviousFields: { Balance: { currency: 'USD', issuer: ADDR, value: '0' } },
          },
        },
      ],
    },
  };
}

function marketRpc(opts: { asks: unknown[]; bids: unknown[]; amm?: unknown }): XrplRpc {
  return {
    async request(command, params) {
      if (command === 'account_tx' && params?.account === ADDR) return { transactions: [buyRaw()] };
      if (command === 'account_tx') return { transactions: [] };
      if (command === 'account_lines') return { lines: [{ currency: 'USD', account: ISSUER, balance: '10' }] };
      // The same 10 USD is also on sale. The trust line already counts it.
      if (command === 'account_offers') return { offers: [{ taker_gets: { currency: 'USD', issuer: ISSUER, value: '10' }, taker_pays: '50000000' }] };
      if (command === 'ledger') return { ledger_index: 5000 };
      if (command === 'amm_info') return opts.amm ?? { error: 'actNotFound' };
      if (command === 'book_offers') {
        const gets = params?.taker_gets as { currency?: string };
        const pays = params?.taker_pays as { currency?: string };
        if (gets?.currency === 'XRP' && pays?.currency?.startsWith('524C')) return { offers: [{ TakerGets: '2000000', TakerPays: { currency: 'RLUSD', issuer: RLUSD_ISSUER, value: '1' } }] };
        if (gets?.currency?.startsWith('524C')) return { offers: [{ TakerGets: { currency: 'RLUSD', issuer: RLUSD_ISSUER, value: '1' }, TakerPays: '2000000' }] };
        if (pays?.currency === 'XRP') return { offers: opts.asks };
        return { offers: opts.bids };
      }
      return {};
    },
    close() {},
  };
}

const usd = (value: string) => ({ currency: 'USD', issuer: ISSUER, value });

test('tokens sitting in resting sell offers are not counted twice in the PnL balance', async () => {
  const rpc = marketRpc({
    asks: [{ TakerGets: usd('10'), TakerPays: '21000000' }],
    bids: [{ TakerGets: '20000000', TakerPays: usd('10') }],
  });
  const results: PnlReport[] = [];
  await streamPnl(ADDR, { result: (report) => results.push(report) }, { cache: memoryTxCache<ParsedWalletTx>(), rpc, discover: true, maxRateSamples: 1 });
  assert.equal(row(results.at(-1)!, 'USD').remaining, 10);
});

test('a wide book is marked at the AMM price, so PnL and the portfolio use one price', async () => {
  // bid 1 XRP, ask 3 XRP per USD: a mid of 2 says little. The pool holds 100 XRP and 40 USD, 2.5 XRP each.
  const rpc = marketRpc({
    asks: [{ TakerGets: usd('10'), TakerPays: '30000000' }],
    bids: [{ TakerGets: '10000000', TakerPays: usd('10') }],
    amm: { amm: { amount: '100000000', amount2: usd('40') } },
  });
  const results: PnlReport[] = [];
  await streamPnl(ADDR, { result: (report) => results.push(report) }, { cache: memoryTxCache<ParsedWalletTx>(), rpc, discover: true, maxRateSamples: 1 });
  const held = row(results.at(-1)!, 'USD');
  // bought 10 USD for 10 XRP (1 each), marked at 2.5 -> +15 XRP. The old mid of 2 gave +10.
  close(held.unrealizedXrp, 15, 1e-3);
});

test('a tight book keeps the mid, and a wide book with no AMM is marked at the bid', async () => {
  const tight = marketRpc({ asks: [{ TakerGets: usd('10'), TakerPays: '21000000' }], bids: [{ TakerGets: '20000000', TakerPays: usd('10') }] });
  const wideNoAmm = marketRpc({ asks: [{ TakerGets: usd('10'), TakerPays: '30000000' }], bids: [{ TakerGets: '10000000', TakerPays: usd('10') }] });
  const run = async (rpc: XrplRpc) => {
    const results: PnlReport[] = [];
    await streamPnl(ADDR, { result: (report) => results.push(report) }, { cache: memoryTxCache<ParsedWalletTx>(), rpc, discover: true, maxRateSamples: 1 });
    return row(results.at(-1)!, 'USD').unrealizedXrp;
  };
  close(await run(tight), 10.5, 1e-3);
  close(await run(wideNoAmm), 0, 1e-3);
});

test('ammSpotXrp reads either side order and ignores a pool without XRP', () => {
  close(ammSpotXrp({ amm: { amount: '100000000', amount2: usd('40') } }, 'USD') ?? 0, 2.5);
  close(ammSpotXrp({ amm: { amount: usd('40'), amount2: '100000000' } }, 'USD') ?? 0, 2.5);
  assert.equal(ammSpotXrp({ amm: { amount: usd('40'), amount2: { currency: 'EUR', issuer: ISSUER, value: '5' } } }, 'USD'), null);
  assert.equal(ammSpotXrp(null, 'USD'), null);
});

test('a stale cache version is ignored', async () => {
  const cache = memoryTxCache<ParsedWalletTx>();
  await cache.put(ADDR, { version: 999, address: ADDR, ledgerMin: 1, ledgerMax: 1, historyComplete: true, txs: [], savedAt: 0 } as unknown as HistoryCache<ParsedWalletTx>);
  const calls: Array<Record<string, unknown>> = [];
  const rpc: XrplRpc = {
    async request(_command, params) {
      calls.push(params ?? {});
      return { transactions: [] };
    },
    close() {},
  };
  await streamPnl(ADDR, {}, { cache, rpc, discover: false });
  assert.equal(calls[0]?.ledger_index_min, -1);
  assert.equal(calls[0]?.forward, false);
});

test('cumulative pnl follows realized events and adds unrealized at the end', () => {
  const points = cumulativePnl(
    [{ time: 100, pnlXrp: 2 }, { time: 200, pnlXrp: -0.5 }],
    [{ time: 150, xrp: 0.1 }],
    1,
    300,
  );
  assert.equal(points[0]?.pnlXrp, 0);
  assert.equal(points.find((point) => point.time === 100)?.pnlXrp, 2);
  assert.equal(points.find((point) => point.time === 150)?.pnlXrp, 1.9);
  assert.equal(points.find((point) => point.time === 200)?.pnlXrp, 1.4);
  assert.equal(points[points.length - 1]?.pnlXrp, 2.4);
  const week = slicePnlCurve(points, '7d', 300);
  assert.equal(week[0]?.pnlXrp, 0);
  assert.equal(week[week.length - 1]?.time, 300);
});

test('a wide book is marked at the AMM price, a tight one at the mid, and the bid is the floor', () => {
  const ask = [{ TakerGets: { currency: 'RNTB', value: '10' }, TakerPays: '321300000' }];
  const bid = [{ TakerGets: '22700000', TakerPays: { currency: 'RNTB', value: '10' } }];
  const touch = bookTouchFromOffers(ask, bid, 'RNTB');
  close(touch.ask ?? 0, 32.13);
  close(touch.bid ?? 0, 2.27);
  close(markFromTouch(touch, 3.52) ?? 0, 3.52);
  close(markFromTouch(touch, null) ?? 0, 2.27);
  close(markFromTouch({ bid: 0.0352, ask: 0.0363 }, 0.05) ?? 0, (0.0352 + 0.0363) / 2);
  close(markFromTouch({ bid: 2.27, ask: 32.13 }, 100) ?? 0, 32.13);
});

test('isWideBook flags a thin book and not a tight one', async () => {
  const { isWideBook } = await import('../src/sources/book-mark.ts');
  assert.equal(isWideBook({ bid: 2.27, ask: 32.13 }), true);
  assert.equal(isWideBook({ bid: 0.0352, ask: 0.0363 }), false);
  assert.equal(isWideBook({ bid: 1, ask: null }), false);
  assert.equal(isWideBook({ bid: null, ask: null }), false);
});
