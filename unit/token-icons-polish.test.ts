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
if (typeof (globalThis as { location?: unknown }).location === 'undefined') {
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('https://swapwick.com/') });
}
Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: { baseURI: 'https://swapwick.com/', querySelectorAll: () => [] },
});

const calls: string[] = [];
const jsonReplies = new Map<string, unknown>();
(globalThis as { fetch: unknown }).fetch = async (input: unknown) => {
  const url = String(input);
  calls.push(url);
  if (jsonReplies.has(url)) return { ok: true, status: 200, json: async () => jsonReplies.get(url) };
  return { ok: false, status: 404, json: async () => ({}) };
};

const {
  NATIVE_LOGOS,
  assetIconHtml,
  isUsableIconUrl,
  ledgerTokenIconId,
  nativeLogoFor,
  parseIconToken,
  resolveAssetIconUrl,
  resolveTokenIcon,
  xahauBadgeIcon,
} = await import('../src/asset-icon');
const { loadXahauPairs } = await import('../src/dex/xahau-pairs');
const { historyTokens } = await import('../src/dex/account');
const { pnlTokenIconId } = await import('../src/dex/wallet-ui');

const RLUSD = 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De';
const FLR = 'rcxJwVnftZzXqyH9YheB8TgeiZUhNo1Eu';
const SGB = 'rctArjqVvTHihekzDeecKo6mkTYTUSBNc';

function decodeSvg(url: string): string {
  assert.ok(url.startsWith('data:image/svg+xml'));
  return decodeURIComponent(url.slice(url.indexOf(',') + 1));
}

test('native XRP and XAH icons are local SVG logos, not the letter fallback', async () => {
  for (const [ticker, other] of [['XRP', 'RLUSD'], ['XAH', 'XPN']] as const) {
    const html = assetIconHtml('dex', ticker, ticker);
    assert.match(html, /has-img/);
    assert.match(html, /is-native/);
    assert.ok(html.includes(NATIVE_LOGOS[ticker]));
    const svg = decodeSvg(NATIVE_LOGOS[ticker]);
    assert.match(svg, /^<svg/);
    assert.match(svg, /<path/);
    const pairHtml = assetIconHtml('dex', ticker, `${ticker}/${other}`);
    assert.ok(pairHtml.includes(NATIVE_LOGOS[ticker]));
    assert.equal(await resolveAssetIconUrl('dex', ticker, ticker), NATIVE_LOGOS[ticker]);
  }
  assert.notEqual(NATIVE_LOGOS.XRP, NATIVE_LOGOS.XAH);
  // Header of the default XRP/RLUSD chart.
  assert.equal(nativeLogoFor('dex', `gt:xrpl:524C555344000000000000000000000000000000.${RLUSD}_XRP:inv`, 'XRP/RLUSD'), NATIVE_LOGOS.XRP);
  // Issued tokens that copy the XRP / XAH name keep their own icon lookup.
  assert.equal(nativeLogoFor('dex', `gt:xrpl:XRP.${FLR}_XRP`, 'XRP'), null);
  assert.equal(nativeLogoFor('dex', `book:xahau:XAH.${FLR}:XAH`, 'XAH'), null);
});

test('isUsableIconUrl rejects null.null, undefined, empty and non-http(s)/data URLs', () => {
  for (const bad of [
    'https://s2.xrplmeta.org/icon/null.null',
    'https://s2.xrplmeta.org/icon/undefined',
    'https://s2.xrplmeta.org/icon/null.png',
    'https://null.null/icon.png',
    '',
    '   ',
    null,
    undefined,
    'null',
    'javascript:alert(1)',
    'ftp://example.com/a.png',
    '//s2.xrplmeta.org/icon/a.png',
    'blob:https://swapwick.com/abc',
    'https://xrplmeta.org/missing.png',
  ]) {
    assert.equal(isUsableIconUrl(bad), false, String(bad));
  }
  assert.equal(isUsableIconUrl('https://s2.xrplmeta.org/icon/DD77BF0948.png'), true);
  assert.equal(isUsableIconUrl('http://example.com/logo.png'), true);
  assert.equal(isUsableIconUrl(NATIVE_LOGOS.XRP), true);
});

test('icon token ids parse back to the issued token, and broken cached URLs are not rendered', () => {
  assert.deepEqual(parseIconToken(`gt:xrpl:524C555344000000000000000000000000000000.${RLUSD}_XRP`), { ledger: 'xrpl', currency: 'RLUSD', issuer: RLUSD });
  assert.deepEqual(parseIconToken(`book:xahau:XPN.${FLR}:XAH`), { ledger: 'xahau', currency: 'XPN', issuer: FLR });
  assert.equal(parseIconToken('XRP'), null);
  const key = `dex:gt:xrpl:FLR.${FLR}_XRP`;
  mem.set('opencharts:asset-icons:v2', JSON.stringify({ [key]: { url: 'https://s2.xrplmeta.org/icon/null.null', at: Date.now() } }));
  const html = assetIconHtml('dex', `gt:xrpl:FLR.${FLR}_XRP`, 'FLR');
  assert.equal(html.includes('null.null'), false);
  assert.equal(html.includes('<img'), false);
  mem.delete('opencharts:asset-icons:v2');
});

test('FLR and SGB fall back past the broken xrplmeta link to a real logo', async () => {
  jsonReplies.set(`https://s1.xrplmeta.org/token/FLR:${FLR}`, { meta: { token: { icon: 'https://s1.xrplmeta.org/icon/353D5FBC86.png' } } });
  jsonReplies.set(`https://s1.xrplmeta.org/token/SGB:${SGB}`, { meta: { token: { icon: 'https://s2.xrplmeta.org/icon/null.null' } } });
  const flr = await resolveAssetIconUrl('dex', `gt:xrpl:FLR.${FLR}_XRP`, 'FLR');
  assert.equal(flr, 'https://s1.xrplmeta.org/icon/353D5FBC86.png');
  const sgb = await resolveAssetIconUrl('dex', `gt:xrpl:SGB.${SGB}_XRP`, 'SGB');
  assert.ok(sgb && isUsableIconUrl(sgb) && !sgb.includes('null.null'));
  assert.match(sgb!, /coingecko/);
  assert.equal(calls.some((u) => u.includes('null.null')), false);
});

test('Xahau token icons come from the proxy token list, invalid ones are skipped, XAH IOU uses the XAH logo', async () => {
  const proxy = (await import('../src/config')).getStocksProxyUrl();
  jsonReplies.set(`${proxy}/dex/xahau/pairs`, {
    pairs: [],
    tokens: [
      { currency: 'XPN', issuer: FLR, name: 'XPN', icon: 'https://cdn.example.org/xpn.png' },
      { currency: 'BAD', issuer: SGB, name: 'BAD', icon: 'https://s2.xrplmeta.org/icon/null.null' },
      { currency: 'XAH', issuer: RLUSD, name: 'Wrapped XAH', icon: null },
    ],
  });
  await loadXahauPairs();
  assert.equal(await resolveTokenIcon({ ledger: 'xahau', currency: 'XPN', issuer: FLR }), 'https://cdn.example.org/xpn.png');
  assert.equal(await resolveAssetIconUrl('dex', `book:xahau:XPN.${FLR}:XAH`, 'XPN'), 'https://cdn.example.org/xpn.png');
  assert.equal(await resolveTokenIcon({ ledger: 'xahau', currency: 'BAD', issuer: SGB }), xahauBadgeIcon('BAD', SGB));
  assert.equal(await resolveTokenIcon({ ledger: 'xahau', currency: 'XAH', issuer: RLUSD }), NATIVE_LOGOS.XAH);
});

test('PnL and holding icon ids follow the active ledger', () => {
  assert.equal(ledgerTokenIconId('xrpl', 'RLUSD', RLUSD), `gt:xrpl:524C555344000000000000000000000000000000.${RLUSD}_XRP`);
  assert.equal(pnlTokenIconId('xrpl', 'RLUSD', RLUSD), `gt:xrpl:524C555344000000000000000000000000000000.${RLUSD}_XRP`);
  assert.equal(pnlTokenIconId('xahau', 'XPN', FLR), `gt:xahau:XPN.${FLR}_XAH`);
  assert.equal(pnlTokenIconId('xrpl', 'XRP', null), 'XRP');
  assert.equal(pnlTokenIconId('xahau', 'XAH', ''), 'XAH');
  const walletUi = readFileSync(new URL('../src/dex/wallet-ui.ts', import.meta.url), 'utf8');
  assert.equal(walletUi.includes('`gt:xrpl:${row.currency}'), false);
  const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');
  assert.match(panel, /setPnlLedgerSource\(\(\) => ledger\)/);
});

test('history rows list the tokens they moved for the icons', () => {
  assert.deepEqual(
    historyTokens(['1000000', { currency: '524C555344000000000000000000000000000000', issuer: RLUSD, value: '2' }], 'XRP'),
    [{ currency: 'XRP' }, { currency: 'RLUSD', issuer: RLUSD }],
  );
  assert.deepEqual(historyTokens([{ currency: 'XAH', value: '1' }], 'XAH'), [{ currency: 'XAH' }]);
});

test('icon hooks are present in Swap pills, AMM card and LP pill, book header, Activity, alerts and trust prompts', () => {
  const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  // Swap pills
  assert.match(panel, /class="swap-pill-icon" data-swap-icon=/);
  assert.match(panel, /function paintSwapIcons/);
  // AMM pool card and LP pill
  assert.match(panel, /amm-pool-card-head/);
  assert.ok(panel.includes('class="token-pill amm-lp-pill"><span class="amm-icons">'+String.fromCharCode(36)+'{assetIcon(base)}'+String.fromCharCode(36)+'{assetIcon(quote)}<' + '/span>LP'));
  // Order book header
  assert.match(panel, /data-book-icon="quote"/);
  assert.match(panel, /data-book-icon="base"/);
  // Activity: Pule AMM and Historia
  assert.match(panel, /data-acct-pool/);
  assert.match(panel, /class="hist-sum tok-line">\$\{historyIcons\(h\)\}/);
  assert.match(panel, /hydrateAssetIcons\(body\);/);
  // Trust prompts and preview
  assert.match(panel, /trust-need" role="status"><p class="tok-line">\$\{assetIcon\(/);
  assert.match(panel, /<h3 class="tok-line">\$\{previewIcons\(\)\}/);
  // Alerts
  assert.match(main, /class="alert-pair">\$\{assetIconHtml\(/);
  assert.match(main, /hydrateAssetIcons\(alertListEl\)/);
});
