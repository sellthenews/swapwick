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
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('https://preview.example.com/') });
}
Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: { baseURI: 'https://preview.example.com/', querySelectorAll: () => [] },
});

const calls: string[] = [];
const jsonReplies = new Map<string, unknown>();
const emailHash = new Map<string, string>();
(globalThis as { fetch: unknown }).fetch = async (input: unknown, init?: { body?: unknown }) => {
  const url = String(input);
  calls.push(url);
  if (typeof init?.body === 'string' && init.body.includes('account_info')) {
    const account = (JSON.parse(init.body) as { params: { account: string }[] }).params[0]!.account;
    const hash = emailHash.get(account);
    return { ok: true, status: 200, json: async () => ({ result: { account_data: hash ? { EmailHash: hash } : {} } }) };
  }
  if (jsonReplies.has(url)) return { ok: true, status: 200, json: async () => jsonReplies.get(url) };
  return { ok: false, status: 404, json: async () => ({}) };
};

const {
  ICON_CACHE_KEY,
  assetIconHtml,
  gravatarUrlFromEmailHash,
  iconsFromXrplMeta,
  markAssetIconFailed,
  normalizeIconUrl,
  resolveAssetIconUrl,
  resolveTokenIcon,
  tokenIconCandidates,
} = await import('../src/asset-icon');
const { listedIconUrl } = await import('../src/dex/xrpl-tokens');

const XLM_ISSUER = 'rKiCet8SdvWxPXnAgYarFUXMh1zCPz432Y';
const PHNIX = 'rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN';
const NOLOGO = 'rN7n7otQDd6FczFgLdSqtcsAUxDkw6fzRH';

test('xrplmeta falls back from meta.token.icon to meta.issuer.icon', async () => {
  assert.deepEqual(
    iconsFromXrplMeta({ meta: { issuer: { icon: 'https://s2.xrplmeta.org/icon/A3C8A66A6C.png' } } }),
    ['https://s2.xrplmeta.org/icon/A3C8A66A6C.png'],
  );
  assert.deepEqual(
    iconsFromXrplMeta({ meta: { token: { icon: 'https://a.example/t.png' }, issuer: { icon: 'https://a.example/i.png' } } }),
    ['https://a.example/t.png', 'https://a.example/i.png'],
  );
  jsonReplies.set(`https://s1.xrplmeta.org/token/XLM:${XLM_ISSUER}`, { meta: { token: { trust_level: 1 }, issuer: { icon: 'https://s2.xrplmeta.org/icon/A3C8A66A6C.png' } } });
  assert.equal(await resolveTokenIcon({ ledger: 'xrpl', currency: 'XLM', issuer: XLM_ISSUER }), 'https://s2.xrplmeta.org/icon/A3C8A66A6C.png');
  // A broken token icon is skipped and the issuer icon is used.
  jsonReplies.set(`https://s1.xrplmeta.org/token/OPU:${XLM_ISSUER}`, { meta: { token: { icon: 'https://s2.xrplmeta.org/icon/null.null' }, issuer: { icon: 'https://s2.xrplmeta.org/icon/ABFFFBB208.png' } } });
  assert.equal(await resolveTokenIcon({ ledger: 'xrpl', currency: 'OPU', issuer: XLM_ISSUER }), 'https://s2.xrplmeta.org/icon/ABFFFBB208.png');
  assert.equal(listedIconUrl('https://s2.xrplmeta.org/icon/null.null'), null);
});

test('ipfs:// and bare CIDs become HTTPS gateway URLs; null.null and missing.png are rejected', () => {
  assert.equal(normalizeIconUrl('ipfs://bafybeigdyrzt5examplecid/logo.png'), 'https://ipfs.io/ipfs/bafybeigdyrzt5examplecid/logo.png');
  assert.equal(normalizeIconUrl('ipfs://ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG'), 'https://ipfs.io/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG');
  assert.equal(normalizeIconUrl('http://example.com/logo.png'), 'https://example.com/logo.png');
  for (const bad of ['https://s2.xrplmeta.org/icon/null.null', 'https://s1.xrplmeta.org/icon/null.png', 'https://xrplmeta.org/missing.png', 'javascript:alert(1)', '', null]) {
    assert.equal(normalizeIconUrl(bad), null, String(bad));
  }
  assert.equal(listedIconUrl('ipfs://bafybeigdyrzt5examplecid/logo.png'), 'https://ipfs.io/ipfs/bafybeigdyrzt5examplecid/logo.png');
  assert.equal(normalizeIconUrl('./icons/tokens/PHNIX.png'), 'https://preview.example.com/icons/tokens/PHNIX.png');
});

test('Gravatar URL from the on-chain EmailHash asks for 404 when missing', async () => {
  assert.equal(gravatarUrlFromEmailHash('193EEBEA5DB96B7E2F2897CEDACA29B4'), 'https://www.gravatar.com/avatar/193eebea5db96b7e2f2897cedaca29b4?d=404&s=64');
  assert.equal(gravatarUrlFromEmailHash('00000000000000000000000000000000'), null);
  assert.equal(gravatarUrlFromEmailHash('xyz'), null);
  assert.equal(gravatarUrlFromEmailHash(undefined), null);
  emailHash.set(NOLOGO, '26D8198BE3D18DC538AD8344B2AAFC39');
  const candidates = await tokenIconCandidates({ ledger: 'xrpl', currency: 'NOPE', issuer: NOLOGO });
  assert.deepEqual(candidates, ['https://www.gravatar.com/avatar/26d8198be3d18dc538ad8344b2aafc39?d=404&s=64']);
  const before = calls.length;
  await tokenIconCandidates({ ledger: 'xrpl', currency: 'NOPE', issuer: NOLOGO });
  assert.equal(calls.slice(before).filter((u) => !u.includes('xrplmeta')).length, 0, 'account_info runs once per issuer');
});

test('icon cache key is v3 so old v2 misses are re-evaluated', async () => {
  assert.equal(ICON_CACHE_KEY, 'opencharts:asset-icons:v6');
  const src = readFileSync(new URL('../src/asset-icon.ts', import.meta.url), 'utf8');
  assert.equal(src.includes("'opencharts:asset-icons:v2'"), false);
  const pair = `gt:xrpl:50484E4958000000000000000000000000000000.${PHNIX}_XRP`;
  mem.set('opencharts:asset-icons:v2', JSON.stringify({ [`dex:${pair}`]: { url: null, at: Date.now() } }));
  const url = await resolveAssetIconUrl('dex', pair, 'PHNIX');
  assert.equal(url, 'https://preview.example.com/icons/tokens/PHNIX.png');
  assert.ok(mem.has('opencharts:asset-icons:v6'));
  assert.match(assetIconHtml('dex', pair, 'PHNIX'), /icons\/tokens\/PHNIX\.png/);
});

test('bundled well-known logos cover the top tokens without xrplmeta icons', async () => {
  for (const [code, issuer, file] of [
    ['FUZZY', 'rhCAT4hRdi2Y9puNdkpMzxrdKa5wkppR62', 'FUZZY'],
    ['EVR', 'ra9g3LAJm9xJu8Awe7oWzR6VXFB1mpFtSe', 'EVR'],
    ['ARMY', 'rGG3wQ4kUzd7Jnmk1n5NWPZjjut62kCBfC', 'ARMY'],
    ['CRYPTO', 'rRbiKwcueo6MchUpMFDce9XpDwHhRLPFo', 'CRYPTO'],
    ['MAG', 'rXmagwMmnFtVet3uL26Q2iwk287SRvVMJ', 'MAG'],
    ['CORE', 'rcoreNywaoz2ZCQ8Lg2EbSLnGuRBmun6D', 'CORE'],
  ] as const) {
    assert.equal(await resolveTokenIcon({ ledger: 'xrpl', currency: code, issuer }), `https://preview.example.com/icons/tokens/${file}.png`);
    assert.ok(readFileSync(new URL(`../public/icons/tokens/${file}.png`, import.meta.url)).length > 100);
  }
});

test('when the first logo URL fails to load, the next candidate is used', async () => {
  const issuer = 'rs5wxrBTSErywDDfPs5NY4Zorrca5QMGVd';
  jsonReplies.set(`https://s1.xrplmeta.org/token/Opulence:${issuer}`, {
    meta: { token: { icon: 'https://broken.example/opulence.png' }, issuer: { icon: 'https://s2.xrplmeta.org/icon/ABFFFBB208.png' } },
  });
  const ref = { ledger: 'xrpl' as const, currency: 'Opulence', issuer };
  assert.equal(await resolveTokenIcon(ref), 'https://broken.example/opulence.png');
  markAssetIconFailed('https://broken.example/opulence.png');
  assert.equal(await resolveTokenIcon(ref), 'https://s2.xrplmeta.org/icon/ABFFFBB208.png');
  const src = readFileSync(new URL('../src/asset-icon.ts', import.meta.url), 'utf8');
  assert.match(src, /img\.addEventListener\('error', \(\) => \{\n\s*img\.remove\(\);[\s\S]*retryAfterError\(el, url\)/);
});
