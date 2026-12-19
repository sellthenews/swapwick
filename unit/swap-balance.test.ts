import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');
const slice = (from: string, to: string): string => {
  const a = panel.indexOf(from);
  const b = panel.indexOf(to, a + 1);
  assert.ok(a >= 0 && b > a, `${from} .. ${to}`);
  return panel.slice(a, b);
};

test('Swap balance lines are tagged per side so they can be repainted', () => {
  const card = slice('function amountCard(', 'function trustGate(');
  assert.match(card, /data-pay-bal data-bal-side="\$\{name\}"/);
  assert.match(card, /<div class="pay-bal" data-bal-side="\$\{name\}">/);
});

test('Swap repaints both Saldo lines from the tokens currently chosen in the selects', () => {
  const paint = slice('function paintSwapBalances(', 'function paintSwapQuote(');
  assert.match(paint, /\[data-bal-side="pay"\]/);
  assert.match(paint, /balanceOf\(from\)/);
  assert.match(paint, /\[data-bal-side="receive"\]/);
  assert.match(paint, /balanceOf\(to\)/);
  // Not connected: "Saldo: —"; connected with 0: "Saldo: 0" (fmt(0) === '0').
  assert.match(paint, /b == null \? '—' : fmt\(b\)/);
  // Pay line stays a tap-to-fill button while a balance is known.
  assert.match(paint, /setAttribute\('data-pay-bal', ''\)/);

  const quote = slice('function paintSwapQuote(', '\n  function ');
  assert.match(quote, /const \{ from, to \} = swapSelection\(form\);\s*paintSwapIcons\(form, from, to\);\s*paintSwapBalances\(form, from, to\);/);
});

test('Swap token change, flip and background refresh all go through paintSwapQuote', () => {
  const change = slice("root.addEventListener('change'", "root.addEventListener('submit'");
  assert.match(change, /if \(swap && target\.closest\('select'\)\) \{\s*refreshSwapRisk\(swap\);/);
  assert.match(slice('function refreshSwapRisk(', '\n  let ammSide'), /paintSwapQuote\(form\);/);

  const flip = slice("if (el.closest('[data-swap-flip]'))", "const slipBump");
  assert.match(flip, /paintSwapQuote\(form\)/);

  assert.match(slice('function softBookRefresh(', 'function formHeld('), /if \(form\) paintSwapQuote\(form\);/);
});

test('Swap Saldo / MAX chips fill the balance of the token currently chosen as from', () => {
  const payBal = slice("const payBal = el.closest<HTMLButtonElement>('[data-pay-bal]')", "const ammSideBtn");
  assert.match(payBal, /isSwap \? swapSelection\(form\)\.from/);
  const chip = slice("const chip = el.closest<HTMLButtonElement>('[data-chip]')", "if (el.closest('[data-swap-flip]'))");
  assert.match(chip, /form \? swapSelection\(form\)\.from : quote/);
});
