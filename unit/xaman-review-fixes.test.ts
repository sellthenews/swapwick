// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');
const watchlist = readFileSync(new URL('../src/watchlist.ts', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/sizes-keep-look.css', import.meta.url), 'utf8');

test('Tokens: the XRP row (XRP/RLUSD pool) is not labelled RWA; verified RWA issuers keep the badge', () => {
  const fn = watchlist.slice(watchlist.indexOf('function marketBadges('), watchlist.indexOf('function formatPct('));
  assert.match(fn, /if \(VERIFIED_RWA\.some\(\(row\) => row\.kind !== 'stablecoin' && pairId\.includes\(row\.issuer\)\)\) bits\.push\('<span class="mkt-badge is-rwa">RWA<\/span>'\);/);
  assert.doesNotMatch(fn, /pairId === XRPL_DEFAULT_PAIR\.id \|\| VERIFIED_RWA/);
  assert.match(fn, /if \(pairId\.startsWith\('amm:'\) && pairId !== XRPL_DEFAULT_PAIR\.id\) bits\.push\('<span class="mkt-badge">AMM<\/span>'\);/);
});

test('Trade token pills are native select labels like Swap; Swap keeps its select pills', () => {
  assert.doesNotMatch(panel, /class="token-pill" data-pick-pair/);
  assert.match(panel, /return `<label class="token-pill"><span class="swap-pill-icon"/);
  assert.match(panel, /<select name="\$\{selectName\}">\$\{opts\}<\/select><\/label>/);
  const trade = panel.slice(panel.indexOf('function tradeHtml('), panel.indexOf('function custodyNote('));
  assert.match(trade, /const choices = swapAssets\(\);/);
  assert.ok(trade.includes("amountCard(t('dex.youPay'), 'pay', payAsset, balanceOf(payAsset), '', 'trade-pay', choices)"));
  assert.ok(trade.includes("amountCard(t('dex.youReceive'), 'receive', recvAsset, balanceOf(recvAsset), '', 'trade-receive', choices)"));
  const swap = panel.slice(panel.indexOf('function swapHtml('), panel.indexOf('/** Swap pills'));
  assert.ok(swap.includes("'from', list)"));
  assert.ok(swap.includes("'to', list)"));
});

test('Trade select: picking a token switches the pair; picking the other side token swaps Buy/Sell', () => {
  const start = panel.indexOf('function applyTradeTokenPick(');
  const body = panel.slice(start, panel.indexOf('\n  }\n', start));
  assert.ok(body.includes("const nextBase = side === 'buy' ? nextRecv : nextPay;"));
  assert.ok(body.includes("const nextQuote = side === 'buy' ? nextPay : nextRecv;"));
  assert.match(body, /if \(sameAsset\(nextPay, nextRecv\)\) \{\n\s*side = side === 'buy' \? 'sell' : 'buy';/);
  assert.ok(body.includes("new CustomEvent('opencharts:open-pair', { detail: tradePairId(nextBase, nextQuote) })"));
  assert.ok(panel.includes("target.name === 'trade-pay' || target.name === 'trade-receive'"));
  assert.ok(panel.includes("applyTradeTokenPick(target.name === 'trade-pay' ? 'pay' : 'receive', assetFromKey(target.value));"));
  // Default XRP/RLUSD keeps its AMM pair id.
  assert.ok(panel.includes('if (sameAsset(nextBase, defBase) && sameAsset(nextQuote, defQuote)) return def.id;'));
  assert.ok(panel.includes('return `book:${ledger}:${pairSideId(nextBase)}:${pairSideId(nextQuote)}`;'));
});

test('Swap/Trade token list: the same currency + issuer is listed once even when codes differ (RLUSD vs hex)', () => {
  const fn = panel.slice(panel.indexOf('function swapAssets('), panel.indexOf('function pairSideId('));
  assert.ok(fn.includes('if (!list.some((x) => sameAsset(x, a))) list.push(a);'));
  assert.ok(panel.includes("return (a.issuer ?? '') === (b.issuer ?? '') && code(a).toUpperCase() === code(b).toUpperCase();"));
});

test('the pair name in the Trade/Swap header is a button that opens the pair picker', () => {
  assert.match(panel, /<button type="button" class="dex-pair-pick" data-pick-pair aria-haspopup="dialog"/);
  const click = panel.slice(panel.indexOf("if (el.closest('[data-pick-pair]')) {"));
  assert.match(click.slice(0, 300), /document\.querySelector<HTMLButtonElement>\('#pair-btn'\)\?\.click\(\);/);
});

test('40x40 touch areas cover the new Trade pill buttons and the header pair button', () => {
  assert.match(css, /html\.xapp button\.token-pill,\nhtml\.xapp span\.token-pill,/);
  assert.match(css, /html\.xapp button\.token-pill::after,\nhtml\.xapp span\.token-pill::after,/);
  assert.match(css, /html\.xapp \.dex-pair-pick::after \{/);
  // WebKit select fix stays.
  assert.match(css, /appearance: none;/);
});

test('Sign in Xaman: one attempt at a time; later taps are ignored instead of cancelling the running attempt', () => {
  const run = panel.slice(panel.indexOf('async function runMainSign('), panel.indexOf('function drawDepth'));
  assert.match(run, /if \(mainSignBusy \|\| signing\) return;/);
  assert.match(run, /mainSignBusy = true;\n\s*paintMainSignBusy\(\);/);
  assert.match(run, /finally \{\n\s*mainSignBusy = false;\n\s*paintMainSignBusy\(\);/);
  // The attempt stays busy until sign() ends (opened, failed or rejected).
  assert.equal((panel.match(/await sign\(\);/g) ?? []).length, 3, 'trade, swap (+ AMM direct)');
  assert.match(panel, /if \(go\.disabled \|\| mainSignBusy \|\| signing\) return;/);
  // Busy look: disabled + aria-busy + short loading label, also after a re-render.
  assert.match(panel, /btn\.setAttribute\('aria-busy', 'true'\);/);
  assert.equal((panel.match(/data-sign-main \$\{[^}]*mainSignBusy \? 'disabled' : ''\}\$\{mainSignBusy \? ' aria-busy="true"' : ''\}>\$\{escapeHtml\(mainSignBusy \? t\('dex\.openXaman'\) : t\('dex\.sign'\)\)/g) ?? []).length, 2);
});

test('book refresh does not rebuild the Trade/Swap form after blur, while a finger is down, or while signing', () => {
  const held = panel.slice(panel.indexOf('function formHeld('), panel.indexOf('function holdFormQuiet'));
  for (const part of ['formFieldFocused()', 'formPointerDown', 'mainSignBusy', 'signing', 'Date.now() < formQuietUntil']) assert.ok(held.includes(part), part);
  const refresh = panel.slice(panel.indexOf('function refreshBookView('), panel.indexOf('/** Paint the busy/idle look'));
  assert.match(refresh, /else if \(formHeld\(\)\) softBookRefresh\(\);/);
  assert.match(panel, /holdFormQuiet\(\);\n  \}\);/);
  assert.match(panel, /root\.addEventListener\('pointerdown'/);
  assert.match(panel, /window\.addEventListener\('pointerup', endFormPointer, true\);/);
  assert.match(panel, /window\.addEventListener\('pointercancel', endFormPointer, true\);/);
});

test('Trade token selects are not restored from the previous DOM after a re-render (Buy/Sell swap keeps the right tokens)', () => {
  const start = panel.indexOf('function render(): void {');
  const body = panel.slice(start, panel.indexOf('body.innerHTML = html;', start) + 1500);
  const skip = body.indexOf("el.form?.dataset.dexForm === 'trade' && (el.name === 'trade-pay' || el.name === 'trade-receive')) return;");
  const restore = body.indexOf('const v = kept.get(');
  assert.ok(skip > 0, 'trade selects skipped');
  assert.ok(restore > skip, 'skip runs before the kept value is restored');
  // Swap selects still keep the user's choice across refreshes.
  assert.ok(!body.includes("el.name === 'from'"));
});
