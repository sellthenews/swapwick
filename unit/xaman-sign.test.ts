// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCancel, buildOffer, buildSwap, buildTrustSet } from '../src/dex/tx.ts';
import { accountFromSignPayload, describeSign, signStatusLabel, userTokenRejected, xamanQrSrc, xamanSignRequest } from '../src/dex/xaman.ts';

test('a sell offer is described in plain English', () => {
  const tx = buildOffer({
    ledger: 'xrpl',
    account: 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh',
    side: 'sell',
    base: { currency: 'PHNIX', issuer: 'rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN' },
    quote: { currency: 'XRP' },
    size: 154626.42,
    price: 1 / 154626.42,
    type: 'market',
  });
  const summary = describeSign(tx, 'xrpl');
  assert.equal(summary.line, 'Sell 154,626.42 PHNIX for ~1 XRP');
  assert.equal(summary.detail, 'XRPL · rHb9…tyTh');
});

test('the sign card uses the Xaman QR image, or the image next to the sign link', () => {
  assert.equal(xamanQrSrc({ refs: { qr_png: 'https://xumm.app/sign/abc_q.png' }, next: { always: 'https://xumm.app/sign/abc' } }), 'https://xumm.app/sign/abc_q.png');
  assert.equal(xamanQrSrc({ next: { always: 'https://xumm.app/sign/abc' } }), 'https://xumm.app/sign/abc_q.png');
});

test('an invalid push token is not a transaction-type rejection', () => {
  assert.equal(userTokenRejected(new Error('Error code 813, see XUMM Dev Console, reference: abc')), true);
  assert.equal(userTokenRejected(new Error('user_token invalid')), true);
  assert.equal(userTokenRejected(new Error('Error code 711, see XUMM Dev Console, reference: abc')), false);
});

test('a SignIn request is a connect card and keeps the signed account', () => {
  const summary = describeSign({ TransactionType: 'SignIn' }, 'xrpl');
  assert.equal(summary.line, 'Connect Xaman');
  assert.equal(summary.detail, '');
  const account = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
  assert.equal(accountFromSignPayload({ signed: true }, { response: { account } }), account);
  assert.equal(accountFromSignPayload({ account }, undefined), account);
  assert.equal(accountFromSignPayload({ signed: true }, { response: { account: 'not-an-address' } }), '');
});

test('a sign request forces the active ledger and does not add our own instruction', () => {
  const account = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
  const rlusd = { currency: 'RLUSD', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De' };
  const sell = buildOffer({ ledger: 'xrpl', account, side: 'sell', base: { currency: 'XRP' }, quote: rlusd, size: 1, price: 0.77, type: 'market' });
  const xrpl = xamanSignRequest('xrpl', sell);
  assert.equal(xrpl.options.force_network, 'MAINNET');
  assert.equal('custom_meta' in xrpl, false);
  assert.equal(xrpl.txjson, sell);

  const limit = buildOffer({ ledger: 'xahau', account, side: 'buy', base: { currency: 'EVR', issuer: 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8' }, quote: { currency: 'XAH' }, size: 4, price: 2, type: 'limit' });
  const xahau = xamanSignRequest('xahau', limit, '01234567-89ab-cdef-0123-456789abcdef');
  assert.equal(xahau.options.force_network, 'XAHAU');
  assert.equal(xahau.options.user_token, '01234567-89ab-cdef-0123-456789abcdef');
  assert.equal('custom_meta' in xahau, false);

  const swap = buildSwap({ ledger: 'xrpl', account, from: rlusd, to: { currency: 'XRP' }, receive: 1, sendMax: 0.8 });
  const cancel = buildCancel('xahau', account, 42);
  const trust = buildTrustSet('xrpl', account, rlusd, 1e15);
  for (const [ledger, tx] of [['xrpl', sell], ['xrpl', swap], ['xrpl', trust], ['xahau', limit], ['xahau', cancel]] as const) {
    const body = xamanSignRequest(ledger, tx);
    assert.equal(body.options.force_network, ledger === 'xahau' ? 'XAHAU' : 'MAINNET');
    assert.equal(JSON.stringify(body).includes('instruction'), false);
    assert.equal(JSON.stringify(body).includes('custom_meta'), false);
  }
});

test('websocket status stays readable', () => {
  assert.equal(signStatusLabel({ opened: true }), 'Opened in Xaman');
  assert.equal(signStatusLabel({ signed: false }), 'Rejected. Nothing was sent.');
  assert.equal(signStatusLabel({ expired: true }), 'This request expired. Nothing was sent.');
  assert.equal(signStatusLabel({ signed: true, dispatched_result: 'tesSUCCESS' }), 'Signed');
});
