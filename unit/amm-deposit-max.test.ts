import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { maxSpendable } from '../src/dex/account';
import { formatAmountInput } from '../src/dex/amount';
import {
  AMM_DEPOSIT_NATIVE_MARGIN,
  ammDepositNativeMax,
  dualDepositMax,
  floorAmount,
  floorForInput,
  pairedDepositAmount,
} from '../src/dex/amm-math';

const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');

/** Same chain as ammDepositMax in the panel: floor to ledger precision, then floor to the input text. */
const shown = (v: number, native: boolean): number => Number(formatAmountInput(floorForInput(floorAmount(v, native)), 8) || '0');

test('AMM Deposit Max: native XRP / XAH leaves the fee buffer and a small margin when the LP line exists', () => {
  // Balance 20, reserve 1 + 0.2 * 3 = 1.6 -> spendable 18.398 (minus 0.002 fee buffer).
  const spend = maxSpendable({ native: 20, reserve: 1.6 });
  assert.equal(spend, 18.398);
  const max = ammDepositNativeMax(spend, true, 0.2);
  assert.equal(max, 18.388);
  assert.ok(Math.abs(spend - max - AMM_DEPOSIT_NATIVE_MARGIN) < 1e-9);
  // XAH uses the same numbers (reserve 1 / 0.2 on Xahau too).
  assert.equal(ammDepositNativeMax(maxSpendable({ native: 5.5, reserve: 1 }), true, 0.2), 4.488);
});

test('AMM Deposit Max: native without the LP line also keeps the 0.2 LP trust line reserve', () => {
  const spend = maxSpendable({ native: 20, reserve: 1.6 });
  assert.equal(ammDepositNativeMax(spend, false, 0.2), 18.188);
  // Ledger reserve increment from the snapshot is used when it differs.
  assert.equal(ammDepositNativeMax(spend, false, 0.25), 18.138);
  // Missing reserve increment falls back to 0.2.
  assert.equal(ammDepositNativeMax(spend, false, 0), 18.188);
  // After the deposit the account keeps: reserve + fee buffer + LP line reserve + margin.
  const left = 20 - 18.188;
  assert.ok(left >= 1.6 + 0.002 + 0.2 + 0.01 - 1e-9);
});

test('AMM Deposit Max: native balance at or below the kept reserve gives 0', () => {
  assert.equal(ammDepositNativeMax(maxSpendable({ native: 1.15, reserve: 1 }), false, 0.2), 0);
  assert.equal(ammDepositNativeMax(maxSpendable({ native: 1.005, reserve: 1 }), true, 0.2), 0);
  assert.equal(ammDepositNativeMax(0, true, 0.2), 0);
  assert.equal(ammDepositNativeMax(Number.NaN, false, 0.2), 0);
  // Just above: small positive amount, floored to drops.
  assert.equal(ammDepositNativeMax(0.215, false, 0.2), 0.005);
});

test('AMM Deposit Max: IOU text never rounds up above the balance', () => {
  for (const v of [1.999999995, 1.99999999999, 0.00001234567849, 12.345678951, 999.999999995]) {
    const out = shown(v, false);
    assert.ok(out <= v, `${v} -> ${out}`);
  }
  assert.equal(formatAmountInput(floorForInput(1.999999995), 8), '1.99999999');
  assert.notEqual(formatAmountInput(1.999999995, 8), '1.99999999'); // old path rounded up to 2
  // Exact values stay exact.
  for (const v of [1, 0.1, 2.5, 12.345678, 0.000001, 123456.123456]) assert.equal(floorForInput(v), v);
  // Never loses more than one step of the displayed precision.
  for (let i = 0; i < 20000; i++) {
    const v = Math.random() * 10 ** (Math.floor(Math.random() * 10) - 5);
    const f = floorForInput(v);
    assert.ok(f <= v);
    assert.ok(Number(formatAmountInput(f, 8) || '0') <= v);
    assert.ok(f >= v * (1 - 1e-3) - 1e-12, `${v} -> ${f}`); // at most one displayed step lost
  }
  assert.equal(floorForInput(0), 0);
  assert.equal(floorForInput(-3), 0);
});

test('AMM Deposit Max: two-sided deposit respects the native reserve on whichever side limits', () => {
  // Pool XRP/RLUSD 1000 : 2000. Native XRP spendable 10 (LP line exists) -> 9.99 usable.
  const xrpMax = ammDepositNativeMax(10, true, 0.2);
  assert.equal(xrpMax, 9.99);
  // Token side plentiful: native side limits.
  let m = dualDepositMax(xrpMax, 1000, 1000, 2000);
  assert.equal(shown(m.a, true), 9.99);
  assert.equal(shown(m.b, false), 19.98);
  // Token side small: token limits, native stays under its cap.
  m = dualDepositMax(xrpMax, 4, 1000, 2000);
  assert.equal(shown(m.a, true), 2);
  assert.equal(shown(m.b, false), 4);
  // First deposit (no LP line): native cap 10 - 0.2 - 0.01.
  const first = ammDepositNativeMax(10, false, 0.2);
  assert.equal(first, 9.79);
  m = dualDepositMax(first, 1000, 1000, 2000);
  assert.ok(shown(m.a, true) <= 9.79);
  assert.ok(shown(m.b, false) <= 19.58);
  // Typing the full token balance pairs a native leg capped at the native deposit max.
  const pairedNative = pairedDepositAmount(1000, 2000, 1000, first, true);
  assert.ok(pairedNative <= first);
  assert.equal(pairedNative, 9.79);
  // Typing native pairs the token leg, floored and capped at the token balance.
  assert.equal(pairedDepositAmount(5, 1000, 2000, 7.123456789, false), 7.12345678);
  assert.equal(pairedDepositAmount(5, 1000, 2000, 100, false), 10);
  assert.ok(Number.isNaN(pairedDepositAmount(0, 1000, 2000, 100, false)));
});

test('AMM Deposit Max: single-sided deposit', () => {
  // Single-sided native: keeps margin (+ LP line reserve on first deposit).
  assert.equal(shown(ammDepositNativeMax(maxSpendable({ native: 50, reserve: 1.2 }), true, 0.2), true), 48.788);
  assert.equal(shown(ammDepositNativeMax(maxSpendable({ native: 50, reserve: 1.2 }), false, 0.2), true), 48.588);
  // Single-sided IOU: full balance, floored to the displayed precision.
  assert.equal(shown(maxSpendable({ token: 1.999999995 }), false), 1.99999999);
  assert.equal(shown(maxSpendable({ token: 123.456789123 }), false), 123.45678912);
});

test('AMM Deposit Max is wired in the panel; Withdraw keeps its own LP percentage path', () => {
  assert.match(panel, /return ammDepositNativeMax\(spend, ammHasLpLine\(\), account\?\.reserveInc \?\? 0\);/);
  assert.match(panel, /pairedDepositAmount\(v, amm\.reserveA, amm\.reserveB, kept\.b/);
  const wd = panel.slice(panel.indexOf('function applyAmmWithdrawPct'), panel.indexOf('function applyAmmWithdrawPct') + 600);
  assert.match(wd, /formatAmountInput\(\(held \* pct\) \/ 100, 8\)/);
  assert.doesNotMatch(wd, /ammDepositNativeMax|floorForInput/);
});
