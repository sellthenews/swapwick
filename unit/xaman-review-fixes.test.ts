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
  assert.match(fn, /if \(VERIFIED_RWA\.some\(\(row\) => pairId\.includes\(row\.issuer\)\)\) bits\.push\('<span class="mkt-badge is-rwa">RWA<\/span>'\);/);
  assert.doesNotMatch(fn, /pairId === XRPL_DEFAULT_PAIR\.id \|\| VERIFIED_RWA/);
  assert.match(fn, /if \(pairId\.startsWith\('amm:'\)\) bits\.push\('<span class="mkt-badge">AMM<\/span>'\);/);
});

test('Trade token pills are buttons that open the pair picker; Swap keeps its select pills', () => {
  assert.match(panel, /return `<button type="button" class="token-pill" data-pick-pair aria-haspopup="dialog"/);
  assert.doesNotMatch(panel, /return `<span class="token-pill">\$\{tokenIcon/);
  assert.match(panel, /return `<label class="token-pill"><span class="swap-pill-icon"/);
  assert.match(panel, /<select name="\$\{selectName\}">\$\{opts\}<\/select><\/label>/);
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
