// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const mem = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, String(v)),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => mem.clear(),
  },
});
Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: { baseURI: 'https://preview.example.com/', querySelectorAll: () => [] },
});
(globalThis as { fetch: unknown }).fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });

const {
  NATIVE_LOGOS,
  XAHAU_TOKEN_ICONS,
  assetIconHtml,
  ledgerTokenIconId,
  nativeLogoFor,
  resolveAssetIconUrl,
  resolveTokenIcon,
  tokenIconCandidates,
  xahauBadgeIcon,
} = await import('../src/asset-icon.ts');

const TOKENS: Array<[string, string, string]> = [
  ['EVR', 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8', 'XAHAU-EVR'],
  ['XXX', 'rxxxx9gmp1DSJ8bE4Gya48VtRdPPz7mHF', 'XAHAU-XXX'],
  ['RVN', 'rodinGM9xiKq7rDDnLPyieREkqGJ6zKyb', 'XAHAU-RVN'],
  ['ELP', 'rAMMznwkgL1BB6o4eYWufMAdy6t1LPgnf', 'XAHAU-ELP'],
  ['XLP', 'rLPXFdgvriFHXt7WYybqJSu49Ff5DRzq1u', 'XAHAU-XLP'],
  ['RLP', 'rRLPRi86xXjq8QmuvcpUfN6dg3etmCNHT', 'XAHAU-RLP'],
  ['LXH', 'rLoAxwmnrSnTtH58TJYi12coKUWePcENLU', 'XAHAU-LXH'],
  ['LEV', 'rLoANdfWMtXnv2xYKsTDDkrEDyH71bMUfw', 'XAHAU-LEV'],
];

test('bundled Xahau logos exist in public/icons/tokens and resolve first', async () => {
  for (const [code, issuer, file] of TOKENS) {
    assert.ok(existsSync(new URL('../public/icons/tokens/' + file + '.png', import.meta.url)), file + ' bundled');
    assert.equal(XAHAU_TOKEN_ICONS[code + '.' + issuer], './icons/tokens/' + file + '.png');
    const url = await resolveTokenIcon({ ledger: 'xahau', currency: code, issuer });
    assert.equal(url, 'https://preview.example.com/icons/tokens/' + file + '.png', code);
  }
});

test('hex currency codes map to the same bundled logo', async () => {
  const url = await resolveTokenIcon({ ledger: 'xahau', currency: 'EVR', issuer: 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8' });
  assert.match(url ?? '', /XAHAU-EVR\.png$/);
});

test('bridged XRP on Xahau uses the XRP logo', async () => {
  const candidates = await tokenIconCandidates({ ledger: 'xahau', currency: 'XRP', issuer: 'rhub8VRN55s94qWKDv6jmDy1pUykJzF3wq' });
  assert.equal(candidates[0], NATIVE_LOGOS.XRP);
});

test('an unknown Xahau token gets a letter badge instead of nothing', async () => {
  const ref = { ledger: 'xahau' as const, currency: 'CLV', issuer: 'rK8rYUs6gFH4QJ9JS814EF9112gKuYZZT' };
  const url = await resolveTokenIcon(ref);
  assert.equal(url, xahauBadgeIcon('CLV', ref.issuer));
  assert.match(url ?? '', /^data:image\/svg\+xml/);
  assert.match(decodeURIComponent(url ?? ''), />CLV<\/text>/);
  // Same token, same colour; the badge is a usable image URL.
  assert.equal(xahauBadgeIcon('CLV', ref.issuer), xahauBadgeIcon('CLV', ref.issuer));
});

test('unknown XRPL tokens keep the old behaviour (no Xahau badge)', async () => {
  const candidates = await tokenIconCandidates({ ledger: 'xrpl', currency: 'ZZZQ', issuer: 'rN7n7otQDd6FczFgLdSqtcsAUxDkw6fzRH' });
  assert.equal(candidates.some((u) => u === xahauBadgeIcon('ZZZQ', 'rN7n7otQDd6FczFgLdSqtcsAUxDkw6fzRH')), false);
});

test('XAH/TOKEN pair rows on Xahau show the quoted token, not the XAH logo', async () => {
  const evrPair = 'book:xahau:XAH:EVR.rEvernodee8dJLaFsujS6q1EiXvZYmHXr8';
  assert.equal(nativeLogoFor('dex', evrPair, 'XAH/EVR'), null);
  assert.equal(await resolveAssetIconUrl('dex', evrPair, 'XAH/EVR'), 'https://preview.example.com/icons/tokens/XAHAU-EVR.png');
  const xxxPair = 'book:xahau:XAH:XXX.rxxxx9gmp1DSJ8bE4Gya48VtRdPPz7mHF';
  assert.equal(await resolveAssetIconUrl('dex', xxxPair, 'XAH/XXX'), 'https://preview.example.com/icons/tokens/XAHAU-XXX.png');
  const html = assetIconHtml('dex', evrPair, 'XAH/EVR');
  assert.doesNotMatch(html, /data-icon-local/);
  // Native XAH itself keeps its logo.
  assert.equal(nativeLogoFor('dex', 'XAH', 'XAH'), NATIVE_LOGOS.XAH);
  assert.equal(ledgerTokenIconId('xahau', 'XAH', null), 'XAH');
});

test('token ids used by Swap, Trade, Pools and Account resolve Xahau logos', async () => {
  for (const [code, issuer, file] of TOKENS) {
    const id = ledgerTokenIconId('xahau', code, issuer);
    assert.equal(await resolveAssetIconUrl('dex', id, code), 'https://preview.example.com/icons/tokens/' + file + '.png', code);
  }
  const src = readFileSync(new URL('../src/dex/xahau-defi-ui.ts', import.meta.url), 'utf8');
  assert.match(src, /ledgerTokenIconId\('xahau'/);
});
