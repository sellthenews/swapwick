// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderXahauDefiHtml, xamanTxTypeNotAllowed, type XahauDefiUiState } from '../src/dex/xahau-defi-ui.ts';
import { buildDaoUnstakeTx } from '../src/dex/xahau-defi.ts';

const base: XahauDefiUiState = {
  subTab: 'staking',
  selectedPoolId: 'elp',
  poolMode: 'add',
  selectedLendingId: 'lxh',
  loading: false,
  error: '',
  note: '',
  busy: false,
  connected: true,
};

function count(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

describe('Xahau DeFi inline status/error notes', () => {
  it('shows the Unstake error right under the Unstake button, not at the top of the tab', () => {
    const html = renderXahauDefiHtml(null, { ...base, note: 'Error code 635', noteFor: 'dao-unstake' });
    const form = html.indexOf('data-xdefi-form="dao-unstake"');
    const btn = html.indexOf('>Unstake</button>', form);
    const note = html.indexOf('data-xdefi-note="dao-unstake"');
    const end = html.indexOf('</form>', form);
    assert.ok(form > 0 && btn > form && note > btn && note < end, 'note sits inside the unstake form after its button');
    assert.equal(count(html, 'class="xdefi-note'), 1, 'note rendered once');
    assert.ok(!html.includes('<div class="xdefi-note">'), 'no note at the top of the tab');
    assert.ok(html.indexOf('data-xdefi-section="balance-reward"') < note);
  });

  it('places notes of Stake, claims and Balance Reward in their own cards', () => {
    const stake = renderXahauDefiHtml(null, { ...base, note: 'x', noteFor: 'dao-stake' });
    const sForm = stake.indexOf('data-xdefi-form="dao-stake"');
    assert.ok(stake.indexOf('data-xdefi-note="dao-stake"') > sForm && stake.indexOf('data-xdefi-note="dao-stake"') < stake.indexOf('</form>', sForm));
    const claims = renderXahauDefiHtml(null, { ...base, note: 'x', noteFor: 'dao-claims' });
    assert.ok(claims.indexOf('data-xdefi-note="dao-claims"') > claims.indexOf('data-xdefi-action="dao-rvnc"'));
    const br = renderXahauDefiHtml(null, { ...base, note: 'x', noteFor: 'claim-reward' });
    const brNote = br.indexOf('data-xdefi-note="claim-reward"');
    assert.ok(brNote > br.indexOf('data-xdefi-action="claim-reward"') && brNote < br.indexOf('data-xdefi-section="dao-staking"'));
  });

  it('keeps the top note only as a fallback when no action is known', () => {
    const html = renderXahauDefiHtml(null, { ...base, note: 'fallback' });
    assert.ok(html.includes('<div class="xdefi-note">fallback</div>'));
  });

  it('recognises Xaman "transaction type not allowed" errors (635 / 711)', () => {
    assert.equal(xamanTxTypeNotAllowed('Error code 635, see XUMM Dev Console, reference: 0000'), true);
    assert.equal(xamanTxTypeNotAllowed('Error code 711, see XUMM Dev Console'), true);
    assert.equal(xamanTxTypeNotAllowed('Transaction type Invoke is not allowed for this application'), true);
    assert.equal(xamanTxTypeNotAllowed('Xaman did not create a sign request'), false);
  });

  it('does not change the XXX DAO Unstake Invoke payload', () => {
    const tx = buildDaoUnstakeTx('rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh', 15.074317) as Record<string, unknown>;
    assert.equal(tx.TransactionType, 'Invoke');
    assert.equal(tx.NetworkID, 21337);
    assert.deepEqual(tx.HookParameters, [
      { HookParameter: { HookParameterName: '434D44', HookParameterValue: '554E53544B' } },
      { HookParameter: { HookParameterName: '414D54', HookParameterValue: '0000000000E6040D' } },
    ]);
  });

  it('panel shows DeFi notes next to the action and explains Xaman 635', () => {
    const src = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');
    assert.ok(src.includes("askXahauDefiConfirm(buildDaoUnstakeTx(addr, amt), xk,"));
    assert.ok(src.includes("if (pending) void signXahauDefiTx(pending.tx, pending.target);"));
    assert.ok(src.includes('xahauDefiNoteText(err instanceof Error ? err.message : String(err))'));
    assert.ok(src.includes('nie jest włączony w ustawieniach aplikacji Swapwick w Xaman Developer Console'));
    assert.ok(src.includes("revealXahauDefiNote()"));
  });
});
