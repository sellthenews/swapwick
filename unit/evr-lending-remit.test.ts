// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  EVR_LENDING_DEPOSIT_FEE_DROPS,
  PROTOCOL_X_LENDING_POOLS,
  buildLendingBurnTx,
  buildLendingDepositTx,
  buildLendingWithdrawTx,
} from '../src/dex/xahau-defi.ts';

const read = (p: string) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const ACCOUNT = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const lxh = PROTOCOL_X_LENDING_POOLS.find((p) => p.id === 'lxh')!;
const lev = PROTOCOL_X_LENDING_POOLS.find((p) => p.id === 'lev')!;

test('EVR Lending deposit is a Remit of EVR plus exactly 1 XAH with CMD=DEP SIDE=I', () => {
  const tx = buildLendingDepositTx(ACCOUNT, lev, 50);
  assert.deepEqual(tx, {
    TransactionType: 'Remit',
    Account: ACCOUNT,
    Destination: 'rLoANdfWMtXnv2xYKsTDDkrEDyH71bMUfw',
    Amounts: [
      { AmountEntry: { Amount: { currency: 'EVR', issuer: 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8', value: '50' } } },
      { AmountEntry: { Amount: '1000000' } },
    ],
    HookParameters: [
      { HookParameter: { HookParameterName: '434D44', HookParameterValue: '444550' } },
      { HookParameter: { HookParameterName: '53494445', HookParameterValue: '49' } },
    ],
    NetworkID: 21337,
  });
  assert.equal(EVR_LENDING_DEPOSIT_FEE_DROPS, '1000000');
});

test('XAH Lending deposit stays a Payment of XAH with CMD=DEP SIDE=X', () => {
  const tx = buildLendingDepositTx(ACCOUNT, lxh, 200);
  assert.deepEqual(tx, {
    TransactionType: 'Payment',
    Account: ACCOUNT,
    Destination: lxh.poolAccount,
    Amount: '200000000',
    HookParameters: [
      { HookParameter: { HookParameterName: '434D44', HookParameterValue: '444550' } },
      { HookParameter: { HookParameterName: '53494445', HookParameterValue: '58' } },
    ],
    NetworkID: 21337,
  });
});

test('Lending withdrawals keep their on-chain form for both pools', () => {
  for (const pool of [lxh, lev]) {
    const burn = buildLendingBurnTx(ACCOUNT, pool, 10);
    assert.equal(burn.TransactionType, 'Payment');
    assert.deepEqual(burn.Amount, { currency: pool.lpCode, issuer: pool.poolAccount, value: '10' });
    const wit = buildLendingWithdrawTx(ACCOUNT, pool, 10);
    assert.equal(wit.TransactionType, 'Invoke');
  }
});

test('EVR deposit confirmation names Remit and the 1 XAH, XAH deposit confirmation still names Payment', () => {
  const panel = read('src/dex/panel.ts');
  assert.ok(panel.includes("t(pool.side === 'I' ? 'xdefi.cfLendDepEvr' : 'xdefi.cfLendDep'"));
  for (const lang of ['en', 'pl']) {
    const pack = read('src/i18n/packs/' + lang + '.ts');
    const m = /"xdefi\.cfLendDepEvr": "([^"]+)"/.exec(pack);
    assert.ok(m, lang);
    assert.match(m![1]!, /Remit \(DEP\)/);
    assert.match(m![1]!, /1 XAH/);
    assert.match(m![1]!, /\{a\}/);
    assert.match(pack, /"xdefi\.cfLendDep": "[^"]*Payment \(DEP\)/);
  }
});
