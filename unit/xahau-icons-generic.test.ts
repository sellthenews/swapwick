// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

const EVR = 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8';
const XXX = 'rxxxx9gmp1DSJ8bE4Gya48VtRdPPz7mHF';
const CLV = 'rK8rYUs6gFH4QJ9JS814EF9112gKuYZZT';
const DIR_ICON_ISSUER = 'rfXMq3BMX2dTzJtG4pnhr49u6sHkVQXpWL';
const GRAV_ISSUER = 'rGravatar1ssuerXXXXXXXXXXXXX';
const UNKNOWN = 'rUnknownToken1ssuerXXXXXXXXXX';
const HASH = '591eeff8bc898292b0594a4d8696ad59';

const calls: string[] = [];
(globalThis as { fetch: unknown }).fetch = async (input: unknown, init?: { body?: string }) => {
  const url = String(input);
  calls.push(url);
  if (url.includes('/dex/xahau/pairs')) {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        pairs: [],
        tokens: [
          { currency: 'EVR', issuer: EVR, icon: null },
          { currency: 'XPN', issuer: DIR_ICON_ISSUER, icon: 'https://xspence.co.uk/assets/images/xpn.png' },
          { currency: 'CLV', issuer: CLV, icon: null },
        ],
      }),
    };
  }
  if (url.startsWith('https://xahau.network')) {
    const body = JSON.parse(init?.body ?? '{}') as { method?: string; params?: Array<{ account?: string }> };
    const account = body.params?.[0]?.account;
    if (body.method === 'account_info' && account === GRAV_ISSUER) {
      return { ok: true, status: 200, json: async () => ({ result: { account_data: { EmailHash: HASH.toUpperCase() } } }) };
    }
    return { ok: true, status: 200, json: async () => ({ result: { account_data: {} } }) };
  }
  return { ok: false, status: 400, json: async () => ({}) };
};

const { ledgerTokenIconId, resolveAssetIconUrl, tokenIconCandidates, xahauBadgeIcon } = await import('../src/asset-icon.ts');

const xrplmetaCalls = () => calls.filter((u) => u.includes('xrplmeta'));

test('Activity > Tokens and Tokeny ids resolve bundled Xahau logos (EVR, XXX) without xrplmeta', async () => {
  for (const [code, issuer, file] of [['EVR', EVR, 'XAHAU-EVR'], ['XXX', XXX, 'XAHAU-XXX']] as const) {
    const holdingsId = ledgerTokenIconId('xahau', code, issuer);
    assert.equal(holdingsId, 'gt:xahau:' + code + '.' + issuer + '_XAH');
    assert.equal(await resolveAssetIconUrl('dex', holdingsId, code), 'https://preview.example.com/icons/tokens/' + file + '.png', code);
    assert.equal(await resolveAssetIconUrl('dex', 'book:xahau:XAH:' + code + '.' + issuer, 'XAH/' + code), 'https://preview.example.com/icons/tokens/' + file + '.png', code);
    assert.equal(await resolveAssetIconUrl('dex', 'book:xahau:' + code + '.' + issuer + ':XAH', code + '/XAH'), 'https://preview.example.com/icons/tokens/' + file + '.png', code);
  }
  assert.deepEqual(xrplmetaCalls(), []);
});

test('an arbitrary Xahau token uses the directory icon, loaded on demand', async () => {
  const id = ledgerTokenIconId('xahau', 'XPN', DIR_ICON_ISSUER);
  assert.equal(await resolveAssetIconUrl('dex', id, 'XPN'), 'https://xspence.co.uk/assets/images/xpn.png');
  assert.ok(calls.some((u) => u.includes('/dex/xahau/pairs')), 'directory requested');
  assert.deepEqual(xrplmetaCalls(), []);
});

test('a Xahau token without a logo uses the issuer Gravatar from EmailHash', async () => {
  const list = await tokenIconCandidates({ ledger: 'xahau', currency: 'GRV', issuer: GRAV_ISSUER });
  assert.equal(list[0], 'https://www.gravatar.com/avatar/' + HASH + '?d=404&s=64');
  assert.equal(list[list.length - 1], xahauBadgeIcon('GRV', GRAV_ISSUER));
  assert.deepEqual(xrplmetaCalls(), []);
});

test('an unknown Xahau token with no icon anywhere gets the letter badge, never xrplmeta', async () => {
  const id = ledgerTokenIconId('xahau', 'CLV', CLV);
  assert.equal(await resolveAssetIconUrl('dex', id, 'CLV'), xahauBadgeIcon('CLV', CLV));
  const other = await resolveAssetIconUrl('dex', ledgerTokenIconId('xahau', 'ZZZ', UNKNOWN), 'ZZZ');
  assert.equal(other, xahauBadgeIcon('ZZZ', UNKNOWN));
  assert.deepEqual(xrplmetaCalls(), []);
});

test('holdings cards and Tokeny rows load icons right away', () => {
  const src = readFileSync(new URL('../src/asset-icon.ts', import.meta.url), 'utf8');
  assert.match(src, /\.hold-card, \.watch-row\.is-token'\)\) io\.observe/);
  const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');
  assert.match(panel, /<article class="hold-card"[^>]*>\s*\$\{assetIconHtml\('dex', iconId, row\.name\)\}/);
});

// Wallet Tokeny rows (connected Xaman) use `book:xahau:<CODE>.<issuer>_XAH`; the XAH head row is the XAH/USD pair labeled "XAH".
const USD_GATEHUB = 'rhub8VRN55s94qWKDv6jmDy1pUykJzF3wq';
const XAH_LOGO_PREFIX = 'data:image/svg+xml';

test('wallet Tokeny rows resolve Xahau token icons from the underscore id, even before the row is remembered', async () => {
  const { NATIVE_LOGOS, xahauBadgeIcon: badge } = await import('../src/asset-icon.ts');
  const evr = await resolveAssetIconUrl('dex', 'book:xahau:EVR.' + EVR + '_XAH', 'EVR');
  assert.equal(evr, 'https://preview.example.com/icons/tokens/XAHAU-EVR.png');
  const xxx = await resolveAssetIconUrl('dex', 'book:xahau:XXX.' + XXX + '_XAH', 'XXX');
  assert.equal(xxx, 'https://preview.example.com/icons/tokens/XAHAU-XXX.png');
  const xrp = await resolveAssetIconUrl('dex', 'book:xahau:XRP.' + USD_GATEHUB + '_XAH', 'XRP');
  assert.equal(xrp, NATIVE_LOGOS.XRP, 'bridged XRP keeps the XRP logo');
  // Arbitrary Xahau token: directory icon.
  const xpn = await resolveAssetIconUrl('dex', 'book:xahau:XPN.' + DIR_ICON_ISSUER + '_XAH', 'XPN');
  assert.equal(xpn, 'https://xspence.co.uk/assets/images/xpn.png');
  // Arbitrary Xahau token with issuer Gravatar.
  const grv = await resolveAssetIconUrl('dex', 'book:xahau:GRV.' + GRAV_ISSUER + '_XAH', 'GRV');
  assert.equal(grv, 'https://www.gravatar.com/avatar/' + HASH + '?d=404&s=64');
  // USD from GateHub on Xahau resolves its token (listed icon or later fallback), not a blank letter.
  const usd = await resolveAssetIconUrl('dex', 'book:xahau:USD.' + USD_GATEHUB + '_XAH', 'USD');
  assert.ok(usd, 'USD row has an icon');
  // CLV has no logo anywhere: letter badge.
  assert.equal(await resolveAssetIconUrl('dex', 'book:xahau:CLV.' + CLV + '_XAH', 'CLV'), badge('CLV', CLV));
  assert.deepEqual(xrplmetaCalls(), []);
});

test('the XAH row shows the XAH logo, never the USD icon', async () => {
  const { NATIVE_LOGOS, assetIconHtml } = await import('../src/asset-icon.ts');
  const id = 'book:xahau:XAH:USD.' + USD_GATEHUB;
  assert.equal(await resolveAssetIconUrl('dex', id, 'XAH'), NATIVE_LOGOS.XAH, 'wallet Tokeny XAH row');
  assert.equal(await resolveAssetIconUrl('dex', id, 'XAH/USD'), NATIVE_LOGOS.XAH, 'XAH/USD pair (search, header, curated list)');
  assert.match(assetIconHtml('dex', id, 'XAH'), /data-icon-local="1"/);
  // XAH/TOKEN pair rows still show the quoted token.
  assert.equal(await resolveAssetIconUrl('dex', 'book:xahau:XAH:EVR.' + EVR, 'XAH/EVR'), 'https://preview.example.com/icons/tokens/XAHAU-EVR.png');
  assert.equal(await resolveAssetIconUrl('dex', 'book:xahau:XAH:XXX.' + XXX, 'XAH/XXX'), 'https://preview.example.com/icons/tokens/XAHAU-XXX.png');
  // The plain XAH asset id keeps the XAH logo.
  assert.equal(await resolveAssetIconUrl('dex', 'XAH', 'XAH'), NATIVE_LOGOS.XAH);
  void XAH_LOGO_PREFIX;
});
