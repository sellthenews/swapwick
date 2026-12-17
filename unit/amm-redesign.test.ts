// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildAmmDeposit, buildAmmWithdraw } from '../src/dex/tx';
import { dualDepositMax, floorAmount, pairedAmount, pctOf, poolRatio, withdrawEstimate } from '../src/dex/amm-math';

const ACC = 'r9cZA1mLK5R5Am25ArfXFmqgNwjZgnfk59';
const RLUSD = { currency: 'RLUSD', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De' };
const RLUSD_HEX = '524C555344000000000000000000000000000000';

test('AMMDeposit two-asset keeps tfTwoAsset with Amount and Amount2', () => {
  const tx = buildAmmDeposit(ACC, { currency: 'XRP' }, RLUSD, 10, 5);
  assert.equal(tx.TransactionType, 'AMMDeposit');
  assert.equal(tx.Flags, 0x00100000);
  assert.equal(tx.Amount, '10000000');
  assert.deepEqual(tx.Amount2, { currency: RLUSD_HEX, issuer: RLUSD.issuer, value: '5' });
});

test('AMMDeposit single-asset XRP side: tfSingleAsset, Amount in drops, no Amount2', () => {
  const tx = buildAmmDeposit(ACC, { currency: 'XRP' }, RLUSD, 2.5, null);
  assert.equal(tx.Flags, 0x00080000);
  assert.deepEqual(tx.Asset, { currency: 'XRP' });
  assert.deepEqual(tx.Asset2, { currency: RLUSD_HEX, issuer: RLUSD.issuer });
  assert.equal(tx.Amount, '2500000');
  assert.equal('Amount2' in tx, false);
});

test('AMMDeposit single-asset IOU side: tfSingleAsset, Amount is the IOU', () => {
  const tx = buildAmmDeposit(ACC, { currency: 'XRP' }, RLUSD, null, 7);
  assert.equal(tx.Flags, 0x00080000);
  assert.deepEqual(tx.Asset, { currency: 'XRP' });
  assert.deepEqual(tx.Asset2, { currency: RLUSD_HEX, issuer: RLUSD.issuer });
  assert.deepEqual(tx.Amount, { currency: RLUSD_HEX, issuer: RLUSD.issuer, value: '7' });
  assert.equal('Amount2' in tx, false);
  assert.throws(() => buildAmmDeposit(ACC, { currency: 'XRP' }, RLUSD, null, null));
});

test('AMMWithdraw withdraw-all and LP-token modes', () => {
  const all = buildAmmWithdraw(ACC, { currency: 'XRP' }, RLUSD, { all: true });
  assert.equal(all.Flags, 0x00020000);
  assert.equal('LPTokenIn' in all, false);
  const part = buildAmmWithdraw(ACC, { currency: 'XRP' }, RLUSD, { lpTokens: 3, lpCurrency: '03AA', lpIssuer: 'rAMMxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' });
  assert.equal(part.Flags, 0x00010000);
  assert.deepEqual(part.LPTokenIn, { currency: '03AA', issuer: 'rAMMxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', value: '3' });
});

test('AMM ratio, dual max, percent and withdraw estimate math', () => {
  assert.equal(poolRatio(100, 250), 2.5);
  assert.equal(pairedAmount(4, 100, 250), 10);
  assert.equal(pairedAmount(10, 250, 100), 4);
  assert.deepEqual(dualDepositMax(50, 50, 100, 200), { a: 25, b: 50 });
  assert.deepEqual(dualDepositMax(10, 500, 100, 200), { a: 10, b: 20 });
  assert.deepEqual(dualDepositMax(0, 5, 100, 200), { a: 0, b: 0 });
  assert.equal(pctOf(25, 50), 50);
  assert.equal(pctOf(80, 50), 100);
  assert.equal(pctOf(1, 0), 0);
  assert.deepEqual(withdrawEstimate(10, 100, 1000, 2000), { a: 100, b: 200 });
  assert.deepEqual(withdrawEstimate(0, 100, 1000, 2000), { a: 0, b: 0 });
  assert.equal(floorAmount(1.2345678, true), 1.234567);
  assert.ok(floorAmount(0.123456789012345678, false) <= 0.123456789012345678);
});

test('AMM tab signs in one click: no review screen and no JSON in the direct preview', () => {
  const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');
  assert.match(panel, /if \(preview\?\.direct\)/);
  assert.match(panel, /direct: true/);
  const html = panel.slice(panel.indexOf('function ammHtml'), panel.indexOf('function paintAmmLive'));
  assert.match(html, /data-amm-side=/);
  assert.doesNotMatch(html, /reviewTx/);
});

test('AMM redesign strings exist in all 14 language packs', () => {
  for (const lang of ['ar', 'de', 'en', 'es', 'hi', 'id', 'ja', 'ko', 'pl', 'pt', 'ru', 'tr', 'vi', 'zh']) {
    const src = readFileSync(new URL(`../src/i18n/packs/${lang}.ts`, import.meta.url), 'utf8');
    for (const k of ['amm.max', 'amm.share', 'amm.lpBalance', 'amm.receive', 'amm.singleFee', 'amm.needAmount', 'amm.noLp', 'amm.withdrawNote']) {
      assert.ok(src.includes(`'${k}':`), `${lang} ${k}`);
    }
  }
});
