// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  accountAmmLpLines,
  formatLpShare,
  isAmmLpLine,
  lpPoolFromAmmInfo,
  lpPoolPairId,
  lpSharePct,
} from '../src/dex/account-amm-pools.ts';

const AMM_A = 'rhWTXC2m2gGGA9WozUaoMm6kLAVPb1tcS3';
const AMM_B = 'rLjUKpwUVmz3vCTmFkXungxwzdoyrWRsFG';
const AMM_C = 'rBudi9ArACZzLrReUWKFZmHve13LD7CbrM';
const LP_A = '03' + 'AB'.repeat(19);
const LP_B = '03' + '12'.repeat(19);
const LP_C = '03' + 'cd'.repeat(19);
const RLUSD = '524C555344000000000000000000000000000000';
const PHNIX = '50484E4958' + '00'.repeat(15);

test('isAmmLpLine: accepts 03 + 38 hex with value > 0 and a valid AMM account', () => {
  assert.equal(isAmmLpLine({ currency: LP_A, issuer: AMM_A, value: 1 }), true);
  assert.equal(isAmmLpLine({ currency: LP_C, issuer: AMM_C, value: 0.000001 }), true);
});

test('isAmmLpLine: rejects zero / negative balances', () => {
  assert.equal(isAmmLpLine({ currency: LP_A, issuer: AMM_A, value: 0 }), false);
  assert.equal(isAmmLpLine({ currency: LP_A, issuer: AMM_A, value: -5 }), false);
  assert.equal(isAmmLpLine({ currency: LP_A, issuer: AMM_A, value: Number.NaN }), false);
});

test('isAmmLpLine: rejects regular tokens (RLUSD, PHNIX, 3-char codes) and bad issuers', () => {
  assert.equal(isAmmLpLine({ currency: RLUSD, issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De', value: 10 }), false);
  assert.equal(isAmmLpLine({ currency: PHNIX, issuer: 'rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN', value: 10 }), false);
  assert.equal(isAmmLpLine({ currency: 'USD', issuer: AMM_A, value: 10 }), false);
  assert.equal(isAmmLpLine({ currency: '03' + 'AB'.repeat(18), issuer: AMM_A, value: 10 }), false);
  assert.equal(isAmmLpLine({ currency: LP_A, issuer: '', value: 10 }), false);
  assert.equal(isAmmLpLine({ currency: LP_A, value: 10 }), false);
  assert.equal(isAmmLpLine(null), false);
});

test('accountAmmLpLines: returns ALL LP positions, not just the first or the open chart pair', () => {
  const lines = [
    { currency: 'USD', issuer: AMM_A, value: 3 },
    { currency: LP_A, issuer: AMM_A, value: 100 },
    { currency: RLUSD, issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De', value: 50 },
    { currency: LP_B, issuer: AMM_B, value: 0 },
    { currency: LP_C, issuer: AMM_C, value: 7 },
    { currency: LP_A, issuer: AMM_A, value: 100 },
    { currency: PHNIX, issuer: 'rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN', value: 9 },
    { currency: LP_B, issuer: AMM_B, value: 2.5 },
  ];
  const got = accountAmmLpLines(lines);
  assert.deepEqual(got.map((l) => l.issuer), [AMM_A, AMM_C, AMM_B]);
  assert.deepEqual(accountAmmLpLines([]), []);
  assert.deepEqual(accountAmmLpLines(null), []);
});

test('panel: Activity → AMM pools no longer picks one LP line by the open pair', () => {
  const src = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');
  assert.ok(!src.includes("account.lines.find((l) => l.currency.length > 12)"));
  assert.ok(src.includes('section = accountPoolsHtml();') || src.includes('section = xahauDefiPools + accountPoolsHtml();'));
  assert.ok(src.includes("ledgerRpc<Record<string, unknown>>(net, 'amm_info', { amm_account: job.account"));
});

test('pool share %: balance / LP supply, unknown supply gives null', () => {
  assert.equal(lpSharePct(25, 1000), 2.5);
  assert.equal(lpSharePct(1000, 1000), 100);
  assert.equal(lpSharePct(25, null), null);
  assert.equal(lpSharePct(25, 0), null);
  assert.equal(lpSharePct(0, 1000), null);
  assert.equal(formatLpShare(2.5), '2.5000%');
  assert.equal(formatLpShare(0.000001), '<0.0001%');
  assert.equal(formatLpShare(null), '');
});

test('pair matching: amm_info gives both assets (native first) and LP supply; active pool matched by AMM account', () => {
  const res = {
    amm: {
      account: AMM_A,
      amount: '5000000000',
      amount2: { currency: RLUSD, issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De', value: '12000.5' },
      lp_token: { currency: LP_A, issuer: AMM_A, value: '4000' },
    },
  };
  const pool = lpPoolFromAmmInfo(res, 'XRP');
  assert.ok(pool);
  assert.equal(pool!.account, AMM_A);
  assert.deepEqual(pool!.assets, [{ currency: 'XRP' }, { currency: RLUSD, issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De' }]);
  assert.equal(pool!.lpSupply, 4000);
  assert.equal(lpSharePct(100, pool!.lpSupply), 2.5);

  const flipped = lpPoolFromAmmInfo({ amm: { ...res.amm, amount: res.amm.amount2, amount2: res.amm.amount } }, 'XRP');
  assert.deepEqual(flipped!.assets[0], { currency: 'XRP' });

  const tokenToken = lpPoolFromAmmInfo({
    amm: {
      account: AMM_B,
      amount: { currency: RLUSD, issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De', value: '1' },
      amount2: { currency: 'USD', issuer: 'rvYAfWj5gh67oV6fW32ZzP3Aw4Eubs59B', value: '1' },
      lp_token: { currency: LP_B, issuer: AMM_B, value: '2' },
    },
  });
  assert.equal(tokenToken!.assets.length, 2);
  assert.equal(tokenToken!.assets[0]!.currency, RLUSD);

  assert.equal(lpPoolFromAmmInfo({}), null);
  assert.equal(lpPoolFromAmmInfo(null), null);

  // The LP line's issuer is the AMM account: that is the key used to match the active pool and the cache.
  const line = { currency: LP_A, issuer: AMM_A, value: 100 };
  assert.equal(line.issuer === res.amm.account, true);
  assert.equal(lpPoolPairId('xrpl', line.issuer), `amm:xrpl:${AMM_A}`);
});

test('i18n: labels used by the AMM pools list exist in all 14 language packs', () => {
  const dir = new URL('../src/i18n/packs/', import.meta.url);
  const packs = readdirSync(dir).filter((f) => f.endsWith('.ts'));
  assert.equal(packs.length, 14);
  for (const f of packs) {
    const text = readFileSync(new URL(f, dir), 'utf8');
    for (const key of ['acct.noPools', 'acct.pools', 'amm.share']) {
      assert.ok(text.includes(`'${key}':`), `${f} missing ${key}`);
    }
  }
});
