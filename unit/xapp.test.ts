// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { accountFromXamanOtt, signOutcomeFromPayloadEvent, signOutcomeFromRecord, xamanTypeRejected } from '../src/dex/xaman.ts';
import { detectXapp, xappTheme } from '../src/dex/xapp.ts';
import { langFromLocale } from '../src/i18n.ts';

const closed = { search: '', userAgent: 'Mozilla/5.0', webview: false };

test('an xApp locale uses a site language, and an unsupported tag stays English', () => {
  assert.equal(langFromLocale('pl-PL'), 'pl');
  assert.equal(langFromLocale('de'), 'de');
  assert.equal(langFromLocale('es'), 'es');
  assert.equal(langFromLocale('pt-BR'), 'pt');
  assert.equal(langFromLocale('ru'), 'ru');
  assert.equal(langFromLocale('zh_CN'), 'en');
  assert.equal(langFromLocale('ja'), 'en');
  assert.equal(langFromLocale('ko'), 'en');
  assert.equal(langFromLocale('ar'), 'en');
  assert.equal(langFromLocale('hi'), 'en');
  assert.equal(langFromLocale('tr'), 'en');
  assert.equal(langFromLocale('vi'), 'en');
  assert.equal(langFromLocale('id'), 'en');
  assert.equal(langFromLocale('fr-FR'), 'en');
  assert.equal(langFromLocale(''), 'en');
  assert.equal(langFromLocale(null), 'en');
});

test('xApp mode is the token, the launch query, or the Xaman user agent', () => {
  assert.equal(detectXapp(closed), false);
  assert.equal(detectXapp({ ...closed, search: '?xapp=1' }), true);
  assert.equal(detectXapp({ ...closed, search: '?xAppToken=abc' }), true);
  assert.equal(detectXapp({ ...closed, userAgent: 'Mozilla/5.0 xumm/xapp' }), true);
  assert.equal(detectXapp({ ...closed, userAgent: 'xAppBuilder' }), true);
  assert.equal(detectXapp({ ...closed, webview: true }), true);
});

test('xAppStyle maps onto a readable Swapwick theme', () => {
  assert.equal(xappTheme('LIGHT'), null);
  assert.equal(xappTheme('dark'), null);
  assert.equal(xappTheme('MOONLIGHT'), null);
  assert.equal(xappTheme('ROYAL'), null);
  assert.equal(xappTheme(''), null);
});

test('Xaman error 711 is the missing transaction-type permission', () => {
  assert.equal(xamanTypeRejected(new Error('Error code 711, see XUMM Dev Console, reference: 98db0698-28ba-4b4c-becd-d2df05c95620')), true);
  assert.equal(xamanTypeRejected(new Error('Kod błędu 711, patrz konsola deweloperska XUMM, odniesienie: 98db0698-28ba-4b4c-becd-d2df05c95620')), true);
  assert.equal(xamanTypeRejected(new Error('Xaman did not return an address')), false);
});

test('an xApp OTT is a login only with full account access', () => {
  assert.equal(accountFromXamanOtt({ account: 'rTest', accountaccess: 'FULL' }), 'rTest');
  assert.equal(accountFromXamanOtt({ account: 'rTest', accountaccess: 'READONLY' }), null);
  assert.equal(accountFromXamanOtt({ account: 'rTest' }), null);
});

test('a signed payload stays open until the websocket reports the engine result', () => {
  assert.equal(signOutcomeFromPayloadEvent({ signed: true, txid: 'abc' }), undefined);
  assert.deepEqual(signOutcomeFromPayloadEvent({ signed: true, txid: 'abc', dispatched_result: 'tesSUCCESS' }), {
    signed: true,
    txid: 'abc',
    engineResult: 'tesSUCCESS',
  });
  assert.deepEqual(signOutcomeFromPayloadEvent({ signed: false }), { signed: false, txid: undefined, engineResult: undefined, reason: 'rejected' });
  assert.deepEqual(signOutcomeFromPayloadEvent({ reason: 'DECLINED' }), { signed: false, txid: undefined, engineResult: undefined, reason: 'rejected' });
  assert.deepEqual(
    signOutcomeFromPayloadEvent({ signed: true }, { response: { txid: 'abc', dispatched_result: 'tecKILLED' } }),
    { signed: true, txid: 'abc', engineResult: 'tecKILLED' },
  );
});

test('a lost websocket answer is read from the stored payload, and an unclear record claims nothing', () => {
  assert.deepEqual(
    signOutcomeFromRecord({ meta: { signed: true, resolved: true }, response: { txid: 'AB12', dispatched_result: 'tesSUCCESS' } }),
    { signed: true, txid: 'AB12', engineResult: 'tesSUCCESS' },
  );
  assert.deepEqual(signOutcomeFromRecord({ meta: { signed: true }, response: { txid: 'AB12' } }), { signed: true, txid: 'AB12', engineResult: undefined });
  assert.deepEqual(signOutcomeFromRecord({ meta: { signed: false, cancelled: true, resolved: true } }), { signed: false, reason: 'rejected' });
  assert.deepEqual(signOutcomeFromRecord({ meta: { expired: true } }), { signed: false, reason: 'timeout' });
  assert.equal(signOutcomeFromRecord({ meta: { signed: true } }), undefined);
  assert.equal(signOutcomeFromRecord({ meta: {} }), undefined);
  assert.equal(signOutcomeFromRecord(null), undefined);
});
