// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');
const slice = (from: string, to: string): string => {
  const a = panel.indexOf(from);
  const b = panel.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, `${from} .. ${to}`);
  return panel.slice(a, b);
};

test('Trade, Swap and AMM main buttons stay clickable when a trust line is missing', () => {
  const trade = slice('function tradeHtml(', 'function swapHtml(');
  const swap = slice('function swapHtml(', 'function ammHtml(') ;
  assert.doesNotMatch(trade, /data-sign-main \$\{[^}]*gate\.blocked/);
  if (swap.includes('data-sign-main')) assert.doesNotMatch(swap, /data-sign-main \$\{[^}]*gate\.blocked/);
  assert.doesNotMatch(panel, /data-amm-go \$\{gate\.blocked/);
  // The notice and its Add trust line button stay visible above the form.
  assert.match(panel, /data-trust-add="\$\{escapeHtml\(assetKey\(missing\)\)\}"/);
});

test('Missing trust line on Trade / Swap opens the TrustSet flow instead of a silent note', () => {
  const trade = slice('async function previewTrade(', 'async function previewSwap(');
  const swap = slice('async function previewSwap(', 'function previewDeposit(');
  assert.match(trade, /if \(missing\) \{\s*openTrustLineFor\(missing\);/);
  assert.match(swap, /if \(missing\) \{\s*openTrustLineFor\(missing\);/);
});

test('TrustSet flow: xApp shows the trust-line review, web opens Xaman, network mismatch is shown', () => {
  const fn = slice('function openTrustLineFor(', 'async function previewTrade(');
  assert.match(fn, /const networkNote = xappSignBlock\(\);/);
  assert.match(fn, /signNote = escapeHtml\(networkNote\);/);
  assert.match(fn, /setPreview\(buildTrustSet\(ledger, addr, missing, 1e15\)/);
  assert.match(fn, /if \(!xappActive\(\)\) void sign\(\);/);
  // xApp review lists token, issuer and reserve, and only its Sign button opens Xaman.
  const review = slice('function trustAddReview(', 'function isCancelPreview(');
  assert.match(review, /xapp\.trustIssuer/);
  assert.match(review, /dex\.reserveNote/);
  assert.match(review, /data-dex-sign/);
});

test('AMM with a missing trust line opens the TrustSet flow', () => {
  const fn = slice('async function signAmmDirect(', 'function txLink(');
  assert.match(fn, /if \(preview\.trust\) \{\s*openTrustLineFor\(preview\.trust\);/);
});

test('AMM Deposit opens the TrustSet flow before the amount and balance checks', () => {
  const fn = panel.slice(panel.indexOf('function previewDeposit('), panel.indexOf('function lpHeld('));
  const trust = fn.indexOf('openTrustLineFor(missingLine);');
  assert.ok(trust > 0 && trust < fn.indexOf("unreadableAmount(form, ['a', 'b'])"));
  assert.ok(trust < fn.indexOf('payIsOver('));
});

test('sign() never returns silently when the trust line is missing', () => {
  assert.doesNotMatch(panel, /if \(preview\.trust && account && !hasLine\(preview\.trust\)\) return;/);
  const fn = slice('async function sign(): Promise<void> {', 'function slipFailHtml(');
  assert.match(fn, /if \(preview\.trust && account && !hasLine\(preview\.trust\)\) \{\s*const missing = preview\.trust;\s*if \(preview\.tx\.TransactionType !== 'TrustSet'\) openTrustLineFor\(missing\);/);
});

test('signTrustLine() reports network mismatch, missing account and low reserve, and says it opens Xaman', () => {
  const fn = slice('async function signTrustLine(', 'function showNetNote(');
  assert.match(fn, /xappSignBlock\(\)/);
  assert.match(fn, /signNote = escapeHtml\(t\('dex\.needAddress'\)\);/);
  assert.match(fn, /signNote = escapeHtml\(t\('dex\.lowReserve', \{ code: NATIVE\[ledger\] \}\)\);/);
  assert.match(fn, /signNote = escapeHtml\(t\('dex\.openXaman'\)\);\s*render\(\);\s*const res = await signWithWallet\(ledger, tx\);/);
  assert.doesNotMatch(fn, /if \(!CLASSIC_ADDRESS_RE\.test\(addr\)\) return;/);
});
