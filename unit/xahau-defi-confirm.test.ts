// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (p: string) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const panel = read('src/dex/panel.ts');
const ui = read('src/dex/xahau-defi-ui.ts');

const KEYS = ['cfOptIn', 'cfClaim', 'cfOptOut', 'cfStake', 'cfUnstake', 'cfProfc', 'cfRvnc', 'cfAmmAdd', 'cfAmmRem', 'cfLendDep', 'cfLendBurn', 'cfLendWit'];

test('every Xahau DeFi action asks for an inline confirmation before the Xaman sign sheet', () => {
  for (const call of [
    "askXahauDefiConfirm(buildClaimRewardTx(addr, 'claim')",
    "askXahauDefiConfirm(buildClaimRewardTx(addr, 'optOut')",
    'askXahauDefiConfirm(buildDaoProfitClaimTx(addr)',
    'askXahauDefiConfirm(buildDaoRvnClaimTx(addr)',
    'askXahauDefiConfirm(buildDaoStakeTx(addr, amt)',
    'askXahauDefiConfirm(buildDaoUnstakeTx(addr, amt)',
    'askXahauDefiConfirm(buildProtocolXAmmAddTx(addr, pool, xahAmt, iouAmt)',
    'askXahauDefiConfirm(buildProtocolXAmmRemoveTx(addr, pool, lpAmt)',
    "askXahauDefiConfirm(buildLendingDepositTx(addr, pool, amt)",
    "askXahauDefiConfirm(buildLendingBurnTx(addr, pool, amt)",
    "askXahauDefiConfirm(buildLendingWithdrawTx(addr, pool, amt)",
  ]) assert.ok(panel.includes(call), call);
  // Only the confirmation's Sign button opens Xaman for DeFi actions.
  assert.equal((panel.match(/void signXahauDefiTx\(/g) ?? []).length, 1);
  assert.match(panel, /if \(pending\) void signXahauDefiTx\(pending\.tx, pending\.target\);/);
  assert.match(panel, /data-xdefi-confirm-cancel/);
});

test('the confirmation box sits under the action with Sign in Xaman and Cancel', () => {
  assert.match(ui, /confirmBox\(ui, target\)/);
  // The confirmation must render even when there is no inline note (the normal case after a click).
  assert.match(ui, /return note \+ confirmBox\(ui, target\);/);
  assert.doesNotMatch(ui, /if \(!ui\.note \|\| ui\.noteFor !== target\) return '';/);
  assert.match(ui, /data-xdefi-confirm-sign/);
  assert.match(ui, /t\('xapp\.signTitle'\)/);
  assert.match(ui, /t\('dex\.cancel'\)/);
  for (const target of ['claim-reward', 'dao-stake', 'dao-unstake', 'dao-claims', 'amm-add', 'amm-rem', 'lend-dep', 'lend-burn', 'lend-wit']) {
    assert.ok(ui.includes("inlineNote(ui, '" + target + "')"), target);
  }
});

test('confirmation sentences exist in all 14 language packs with matching placeholders', () => {
  for (const lang of ['ar', 'de', 'en', 'es', 'hi', 'id', 'ja', 'ko', 'pl', 'pt', 'ru', 'tr', 'vi', 'zh']) {
    const pack = read('src/i18n/packs/' + lang + '.ts');
    for (const key of KEYS) {
      const m = new RegExp('"xdefi\\.' + key + '": "([^"]+)"').exec(pack);
      assert.ok(m, lang + ' ' + key);
      assert.match(m![1]!, /Xaman/);
    }
    assert.match(pack, /"xdefi\.cfUnstake": "[^"]*\{a\}/);
    assert.match(pack, /"xdefi\.cfAmmAdd": "[^"]*\{a\}[^"]*\{b\}[^"]*\{t\}[^"]*\{lp\}/);
  }
  assert.match(read('src/i18n/packs/pl.ts'), /"xdefi\.cfUnstake": "Podpiszesz w Xaman transakcję Invoke \(UNSTK\)/);
});

test('DeFi body copy and confirmation text are 16 px', () => {
  const css = read('src/style.css');
  assert.match(css, /\.xdefi-sub \{ font-size: 16px; line-height: 1\.45; \}/);
  assert.match(css, /\.xdefi-confirm-text \{[^}]*font-size: 16px;/);
});
