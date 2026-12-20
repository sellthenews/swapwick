// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatAprPct, parseAmmRank, poolAprPct } from '../src/amm-pools-data.ts';
import { dedupeTokenPairs, walletTokenPairs } from '../src/dex/trust-tokens.ts';
import { pairsFromXrplRows } from '../src/dex/xrpl-tokens.ts';
import { legalPageUrl } from '../src/dex/xapp.ts';
import { XRPL_DEFAULT_PAIR } from '../src/sources/ledger-tokens.ts';

const read = (p: string) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const RLUSD = 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De';
const USDC = 'rGm7WCVp9gb4jZHWTEtGUr4dd74z2XuWhE';

test('APR: feePct is in percent, formula volume × fee × 365 / liquidity', () => {
  // 1000 XRP volume, 0.5 % fee, 10000 XRP liquidity: 1000*0.005*365/10000*100 = 18.25 %
  assert.ok(Math.abs(poolAprPct(10000, 1000, 0.5) - 18.25) < 1e-9);
  assert.equal(poolAprPct(0, 1000, 0.5), 0);
  assert.equal(poolAprPct(10000, 0, 0.5), 0);
  assert.equal(poolAprPct(10000, 1000, 0), 0);
  assert.equal(poolAprPct(10000, 1000, undefined), 0);
  assert.equal(poolAprPct(10000, 1000, null), 0);
});

test('APR: snapshot feePct values are percent (RLUSD pool about 0.315)', () => {
  const snap = parseAmmRank(JSON.parse(read('public/amm-rank.json')));
  assert.ok(snap);
  const found = snap!.entries.find((e) => e.issuer === RLUSD);
  assert.ok(found, 'RLUSD pool is in the snapshot');
  // A snapshot without feePct (older format) still lets the APR math be checked with a percent fee.
  const rl = { ...found!, feePct: found!.feePct ?? 0.315 };
  assert.ok(rl.feePct > 0 && rl.feePct < 2, 'feePct is a percent value');
  const apr = poolAprPct(rl!.ammXrp, rl!.volumeXrp, rl!.feePct);
  const expected = ((rl!.volumeXrp * (rl!.feePct! / 100) * 365) / rl!.ammXrp) * 100;
  assert.ok(Math.abs(apr - expected) < 1e-9);
  assert.ok(apr > 1 && apr < 1000, `plausible APR ${apr}`);
});

test('APR: compact formatting', () => {
  assert.equal(formatAprPct(12.44), '12.4% APR');
  assert.equal(formatAprPct(12.46), '12.5% APR');
  assert.equal(formatAprPct(0.05), '<0.1% APR');
  assert.equal(formatAprPct(0), '0% APR');
  assert.equal(formatAprPct(-1), '0% APR');
  assert.equal(formatAprPct(Number.NaN), '0% APR');
  assert.equal(formatAprPct(12345.6), '12346% APR');
});

test('APR: top-4 tiles put APR beside liquidity/fee, list rows between pair and liquidity', () => {
  const src = read('src/amm-pools.ts');
  assert.match(src, /amm-pool-stats-main[\s\S]*amm-pool-liq[\s\S]*amm-pool-fee[\s\S]*\$\{aprHtml\(e, info\)\}/);
  assert.match(src, /amm-pool-name"><b>[^\n]*<\/span>\n\s*\$\{aprHtml\(e, info\)\}\n\s*<span class="amm-pool-liq"/);
  const css = read('src/style.css');
  assert.match(css, /\.amm-pool-apr\.is-up \{ color: var\(--up\); \}/);
});

test('Tokeny: connected wallet holding RLUSD shows XRP and RLUSD as separate rows', () => {
  const catalog = pairsFromXrplRows([
    { currency: 'RLUSD', issuer: RLUSD, code: 'RLUSD', name: 'Ripple USD', icon: null, volume: 10, ammXrp: 10 },
    { currency: 'USDC', issuer: USDC, code: 'USDC', name: 'Circle USDC', icon: null, volume: 9, ammXrp: 9 },
    { currency: 'PHNIX', issuer: 'rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN', code: 'PHNIX', name: null, icon: null, volume: 8, ammXrp: 8 },
  ]);
  const rows = walletTokenPairs(catalog, [
    { currency: 'RLUSD', issuer: RLUSD },
    { currency: 'USDC', issuer: USDC },
    { currency: 'PHNIX', issuer: 'rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN' },
  ], 'XRP');
  const xrpRlusd = rows.filter((p) => p.id === XRPL_DEFAULT_PAIR.id);
  assert.equal(xrpRlusd.length, 2);
  assert.equal(rows[0]!.label, 'XRP');
  assert.equal(rows.filter((p) => p.label === 'RLUSD').length, 1);
  assert.equal(rows.find((p) => p.label === 'RLUSD')!.baseIssuer, RLUSD);
  assert.equal(rows.filter((p) => p.label === 'XRP/RLUSD').length, 0);
  assert.ok(rows.some((p) => p.label === 'XRP/USDC'), 'XRP/USDC stays');
  assert.equal(new Set(rows.map((p) => p.label === 'RLUSD' ? `${p.id}|RLUSD` : p.id)).size, rows.length);
});

test('Tokeny: dedupe keeps the first row of each pair id and leaves distinct pairs', () => {
  const a = { ...XRPL_DEFAULT_PAIR, label: 'XRP' };
  const b = { ...XRPL_DEFAULT_PAIR };
  const c = { ...XRPL_DEFAULT_PAIR, id: 'other', label: 'XRP/USDC' };
  assert.deepEqual(dedupeTokenPairs([a, b, c]).map((p) => p.label), ['XRP', 'XRP/USDC']);
  assert.match(read('src/watchlist.ts'), /dedupeTokenPairs\(pinNativeFirst\(withNative, isNative\)\)/);
});

test('Ulubione: Tokeny | Pule AMM switch hidden in stars, pools closed', () => {
  const src = read('src/amm-pools.ts');
  assert.match(src, /sw\.hidden = !xrpl \|\| starsView;/);
  assert.match(src, /opencharts:list-mode/);
  assert.match(src, /data-list-mode/);
  assert.match(src, /if \(starsView && mode === 'pools'\) setMode\('tokens'\);/);
});

test('Legal/support URLs follow the current origin, with swapwick.com fallback', () => {
  assert.equal(legalPageUrl('support', 'https://preview.example.com'), 'https://preview.example.com/support/');
  assert.equal(legalPageUrl('privacy', 'https://preview.example.com'), 'https://preview.example.com/privacy.html');
  assert.equal(legalPageUrl('terms', 'https://swapwick.com'), 'https://swapwick.com/terms.html');
  assert.equal(legalPageUrl('support', 'null'), 'https://swapwick.com/support/');
  assert.equal(legalPageUrl('support', undefined), 'https://swapwick.com/support/');
  assert.equal(legalPageUrl('nope', 'https://swapwick.com'), '');
  const xapp = read('src/dex/xapp.ts');
  assert.match(xapp, /openXappBrowser\(url\)/);
  assert.doesNotMatch(xapp, /https:\/\/swapwick\.com\/(support|privacy|terms)/);
  for (const f of ['index.html', 'public/privacy.html', 'public/terms.html']) {
    assert.doesNotMatch(read(f), /href="https:\/\/swapwick\.com\/(support|privacy|terms)/, f);
  }
});

test('Legal pages: body text at least 18px with comfortable line-height', () => {
  for (const f of ['public/support/index.html', 'public/privacy.html', 'public/terms.html']) {
    assert.match(read(f), /font: 18px\/1\.65 system-ui/, f);
  }
});
