// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  AMM_POOLS_TTL_MS,
  PAGE_SIZE,
  filterPools,
  hasMore,
  isFresh,
  needsPoolFetch,
  pageSlice,
  poolDisplayInfo,
  parseAmmRank,
  poolInfoFromAmm,
  poolPairId,
  snapshotTotals,
} from '../src/amm-pools-data.ts';

const decode = (c: string) => (/^[0-9A-Fa-f]{40}$/.test(c) ? Buffer.from(c, 'hex').toString().replace(/\0+$/, '') : c);
const encode = (c: string) => (/^[A-Z0-9]{3}$/.test(c) ? c : Buffer.from(c).toString('hex').toUpperCase().padEnd(40, '0'));

const rankFile = JSON.parse(readFileSync(new URL('../public/amm-rank.json', import.meta.url), 'utf8'));

test('ranking: snapshot parses, sorts by liquidity and totals the top 100', () => {
  const snap = parseAmmRank(rankFile);
  assert.ok(snap);
  assert.equal(snap!.entries.length, 100);
  for (let i = 1; i < snap!.entries.length; i++) assert.ok(snap!.entries[i - 1]!.ammXrp >= snap!.entries[i]!.ammXrp);
  const totals = snapshotTotals(snap!.entries);
  assert.equal(totals.pools, 100);
  assert.ok(totals.liquidityXrp > 0 && totals.volumeXrp > 0);
  assert.equal(parseAmmRank({ tokens: [{ currency: 'X', issuer: 'bad', ammXrp: 1 }] }), null);
});

test('pagination: first view shows 4 tiles + 10 rows, More adds 10, search filters locally', () => {
  const snap = parseAmmRank(rankFile)!;
  let shown = 4 + PAGE_SIZE;
  assert.equal(pageSlice(snap.entries, shown).length, 14);
  assert.equal(pageSlice(snap.entries, shown).slice(4)[0], snap.entries[4]);
  assert.ok(hasMore(snap.entries.length, shown));
  shown += PAGE_SIZE;
  assert.equal(pageSlice(snap.entries, shown).length, 24);
  assert.equal(hasMore(100, 100), false);
  const hits = filterPools(snap.entries, 'rlusd', decode);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.issuer, 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De');
  assert.equal(filterPools(snap.entries, '  ', decode).length, 100);
});

test('pair id and amm_info parsing', () => {
  assert.equal(poolPairId({ currency: 'RLUSD', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De' }, encode), 'gt:xrpl:524C555344000000000000000000000000000000.rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De_XRP');
  const info = poolInfoFromAmm({ amm: { amount: '2147509296557', amount2: { currency: '524C555344000000000000000000000000000000', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De', value: '1' }, trading_fee: 315 } });
  assert.ok(Math.abs(info.liquidityXrp! - 4295018.593114) < 1e-3);
  assert.equal(info.feePct, 0.315);
  const flipped = poolInfoFromAmm({ amm: { amount: { currency: 'USD', issuer: 'rX', value: '1' }, amount2: '1000000', trading_fee: 0 } });
  assert.equal(flipped.liquidityXrp, 2);
  assert.equal(flipped.feePct, 0);
  assert.deepEqual(poolInfoFromAmm({ error: 'actNotFound' }), { liquidityXrp: null, feePct: null });
});

test('cache TTL is between 5 and 10 minutes', () => {
  assert.ok(AMM_POOLS_TTL_MS >= 5 * 60 * 1000 && AMM_POOLS_TTL_MS <= 10 * 60 * 1000);
  const now = 1_000_000_000;
  assert.equal(isFresh(now - 60_000, now), true);
  assert.equal(isFresh(now - AMM_POOLS_TTL_MS, now), false);
  assert.equal(isFresh(0, now), false);
});

test('lazy: the AMM pools module only fetches when the Pule AMM view opens', () => {
  const src = readFileSync(new URL('../src/amm-pools.ts', import.meta.url), 'utf8');
  const init = src.slice(src.indexOf('export function initAmmPools'));
  // loadRank (snapshot fetch) is only reached from open(), which setMode calls for the pools view.
  assert.match(init, /if \(mode === 'pools'\) void open\(\)/);
  assert.doesNotMatch(init.slice(0, init.indexOf('const open =')), /loadRank\(|loadPool\(/);
  assert.doesNotMatch(src, /https?:\/\//);
});

test('AMM pools labels exist in all 14 language packs', () => {
  for (const lang of ['en', 'pl', 'de', 'es', 'pt', 'ru', 'tr', 'ja', 'ko', 'zh', 'vi', 'id', 'hi', 'ar']) {
    const pack = readFileSync(new URL(`../src/i18n/packs/${lang}.ts`, import.meta.url), 'utf8');
    for (const key of ['pools', 'liquidity', 'volume', 'count', 'search', 'more', 'fee', 'loading', 'empty', 'unavailable']) {
      assert.match(pack, new RegExp(`'ammPools\\.${key}': '[^']+'`), `${lang} ${key}`);
    }
  }
});

test('tap on a pool opens that pair on the Handel tab with the AMM sub-tab (Rynek on web)', () => {
  const src = readFileSync(new URL('../src/amm-pools.ts', import.meta.url), 'utf8');
  const tap = src.slice(src.indexOf("const pool = target.closest<HTMLElement>('[data-pool]')"));
  const handler = tap.slice(0, tap.indexOf('});'));
  assert.match(handler, /opencharts:open-pair/);
  assert.match(handler, /openPoolTrade\(\)/);
  assert.doesNotMatch(src, /data-xapp-panel="chart"/);
  const fn = src.slice(src.indexOf('function openPoolTrade'), src.indexOf('export function initAmmPools'));
  assert.match(fn, /#xapp-tabs \[data-xapp-panel="trade"\]/);
  assert.match(fn, /#mobile-nav \[data-dock="market"\]/);
  assert.match(fn, /#side-tab-trade/);
  assert.match(fn, /#dex-panel \[data-dex-tab="amm"\]/);
  assert.match(fn, /scrollIntoView/);
  // The AMM sub-tab is selected after the pair change, so it loads the tapped pool.
  assert.match(fn, /setTimeout\(/);
});

test('trade panel reloads the AMM pool when the pair changes while the AMM tab is open', () => {
  const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');
  const setPair = panel.slice(panel.indexOf('setPair(sourceId: string, pairId: string): void {'));
  const body = setPair.slice(0, setPair.indexOf('setVisible(on: boolean)'));
  assert.match(body, /if \(tab === 'amm'\) void loadAmm\(\)/);
});

test('USD stablecoin pools show XRP/RLUSD and XRP/USDC and open XRP priced in the stablecoin', async () => {
  const { stablecoinXrpPairId, orientStablecoinPair } = await import('../src/usd-stable.ts');
  const { XRPL_DEFAULT_PAIR, lookupDexPair } = await import('../src/sources/ledger-tokens.ts').then(async (m) => ({ ...m, lookupDexPair: (await import('../src/sources/dex.ts')).lookupDexPair }));
  const rlusd = { currency: '524C555344000000000000000000000000000000', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De' };
  const usdc = { currency: '5553444300000000000000000000000000000000', issuer: 'rGm7WCVp9gb4jZHWTEtGUr4dd74z2XuWhE' };
  assert.equal(stablecoinXrpPairId(rlusd.currency, rlusd.issuer, `${rlusd.currency}.${rlusd.issuer}_XRP`), XRPL_DEFAULT_PAIR.id);
  assert.equal(XRPL_DEFAULT_PAIR.label, 'XRP/RLUSD');
  const usdcId = stablecoinXrpPairId(usdc.currency, usdc.issuer, `${usdc.currency}.${usdc.issuer}_XRP`);
  assert.equal(usdcId, `gt:xrpl:${usdc.currency}.${usdc.issuer}_XRP:inv`);
  const usdcRef = lookupDexPair(usdcId!)!;
  assert.equal(usdcRef.base, 'XRP');
  assert.equal(usdcRef.quote, 'USDC');
  assert.equal(usdcRef.invert, true);
  // Other tokens and look-alike issuers stay TOKEN/XRP.
  assert.equal(stablecoinXrpPairId('USDC', 'rcEGREd8NmkKRE8GE424sksyt1tJVFZwu', 'x'), null);
  assert.equal(stablecoinXrpPairId('50484E4958', 'rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN', 'x'), null);
  const src = readFileSync(new URL('../src/amm-pools.ts', import.meta.url), 'utf8');
  assert.match(src, /usdStablecoin\(e\.currency, e\.issuer\) \? `XRP\$\{sep\}\$\{sym\}`/);
  assert.match(src, /data-pool="\$\{esc\(openId\(e\)\)\}"/);

  // Stablecoin search category and Tokeny list.
  const { CATEGORY_TOKENS, categorySymbol } = await import('../src/token-categories.ts');
  const cat = (ticker: string) => categorySymbol(CATEGORY_TOKENS.find((t) => t.ticker === ticker)!);
  assert.equal(cat('RLUSD').label, 'XRP/RLUSD');
  assert.equal(cat('RLUSD').id, XRPL_DEFAULT_PAIR.id);
  assert.equal(cat('USDC').label, 'XRP/USDC');
  assert.equal(cat('USDC').id, usdcId);
  assert.equal(cat('OUSG').label, 'OUSG/XRP');
  const { pairsFromXrplRows } = await import('../src/dex/xrpl-tokens.ts');
  const rows = [
    { code: 'RLUSD', currency: rlusd.currency, issuer: rlusd.issuer, ammXrp: 10, volumeXrp: 1 },
    { code: 'USDC', currency: usdc.currency, issuer: usdc.issuer, ammXrp: 5, volumeXrp: 1 },
    { code: 'PHNIX', currency: '50484E4958000000000000000000000000000000', issuer: 'rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN', ammXrp: 3, volumeXrp: 1 },
  ] as unknown as Parameters<typeof pairsFromXrplRows>[0];
  const pairs = pairsFromXrplRows(rows);
  const byQuote = (q: string) => pairs.find((p) => p.quote === q || p.base === q)!;
  const rl = pairs.find((p) => p.id === XRPL_DEFAULT_PAIR.id);
  assert.ok(rl, 'Tokeny RLUSD opens XRPL_DEFAULT_PAIR');
  assert.equal(rl!.label, 'XRP/RLUSD');
  const uc = pairs.find((p) => p.id === usdcId);
  assert.ok(uc, 'Tokeny USDC opens inverted XRP/USDC');
  assert.equal(uc!.base, 'XRP');
  assert.equal(uc!.invert, true);
  assert.ok(pairs.some((p) => p.label === 'PHNIX/XRP'));
  void byQuote;
  void orientStablecoinPair;
});

test('XRP/RLUSD and XRP/USDC show the XRP icon in AMM pools, Tokeny and Stablecoin search', async () => {
  const { assetIconHtml, assetLetter } = await import('../src/asset-icon.ts');
  const { CATEGORY_TOKENS, categorySymbol } = await import('../src/token-categories.ts');
  const { pairsFromXrplRows } = await import('../src/dex/xrpl-tokens.ts');
  const { displayPairName } = await import('../src/sources/catalog.ts');
  const { XRPL_DEFAULT_PAIR } = await import('../src/sources/ledger-tokens.ts');
  const letter = (html: string) => html.match(/asset-icon-letter">([^<]*)</)?.[1];

  // AMM pools: stablecoin pools render the icon with label XRP and the XRP-based pair id; other pools keep the token.
  const src = readFileSync(new URL('../src/amm-pools.ts', import.meta.url), 'utf8');
  assert.match(src, /usdStablecoin\(e\.currency, e\.issuer\)\s*\? assetIconHtml\('dex', openId\(e\), 'XRP'\)/);
  assert.match(src, /: assetIconHtml\('dex', poolPairId\(e, encodeXrplCurrency\), decodeXrplCurrency\(e\.currency\)\)/);
  assert.equal(letter(assetIconHtml('dex', XRPL_DEFAULT_PAIR.id, 'XRP')), 'X');
  assert.equal(assetLetter('XRP'), 'X');

  // Stablecoin search rows are labelled XRP/RLUSD and XRP/USDC, so the icon letter is X.
  for (const ticker of ['RLUSD', 'USDC']) {
    const row = categorySymbol(CATEGORY_TOKENS.find((t) => t.ticker === ticker)!);
    assert.equal(row.label, `XRP/${ticker}`);
    assert.equal(letter(assetIconHtml('dex', row.id, row.label)), 'X');
  }

  // Tokeny rows use displayPairName(pair.label), which keeps XRP/RLUSD and XRP/USDC, so the icon letter is X.
  const rlusd = { currency: '524C555344000000000000000000000000000000', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De' };
  const usdc = { currency: '5553444300000000000000000000000000000000', issuer: 'rGm7WCVp9gb4jZHWTEtGUr4dd74z2XuWhE' };
  const rows = [
    { code: 'RLUSD', currency: rlusd.currency, issuer: rlusd.issuer, ammXrp: 10, volumeXrp: 1 },
    { code: 'USDC', currency: usdc.currency, issuer: usdc.issuer, ammXrp: 5, volumeXrp: 1 },
    { code: 'PHNIX', currency: '50484E4958000000000000000000000000000000', issuer: 'rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN', ammXrp: 3, volumeXrp: 1 },
  ] as unknown as Parameters<typeof pairsFromXrplRows>[0];
  const pairs = pairsFromXrplRows(rows);
  const labels = pairs.map((p) => displayPairName(p.label));
  assert.ok(labels.includes('XRP/RLUSD') && labels.includes('XRP/USDC'));
  for (const p of pairs) {
    const label = displayPairName(p.label);
    const expected = label === 'PHNIX' ? 'P' : 'X';
    assert.equal(letter(assetIconHtml('dex', p.id, label)), expected, label);
  }
});

test('snapshot fees: parseAmmRank reads optional feePct, including 0, and stays compatible with older snapshots', () => {
  const snap = parseAmmRank(rankFile);
  assert.ok(snap);
  // The committed snapshot may predate feePct (older snapshots stay compatible); any fee it carries is valid.
  assert.ok(snap!.entries.every((e) => e.feePct == null || (Number.isFinite(e.feePct) && e.feePct >= 0)));
  const issuer = 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De';
  const mixed = parseAmmRank({
    tokens: [
      { currency: 'AAA', issuer, ammXrp: 50, volumeXrp: 1, feePct: 0 },
      { currency: 'BBB', issuer, ammXrp: 40, volumeXrp: 1, feePct: 0.315 },
      { currency: 'CCC', issuer, ammXrp: 30, volumeXrp: 1 },
      { currency: 'DDD', issuer, ammXrp: 20, volumeXrp: 1, feePct: 'bad' },
      { currency: 'EEE', issuer, ammXrp: 10, volumeXrp: 1, feePct: -1 },
    ],
  })!;
  assert.deepEqual(mixed.entries.map((e) => e.feePct), [0, 0.315, undefined, undefined, undefined]);
  const old = parseAmmRank({ tokens: [{ currency: 'AAA', issuer, ammXrp: 50, volumeXrp: 1 }] })!;
  assert.equal(old.entries.length, 1);
  assert.equal('feePct' in old.entries[0]!, false);
});

test('snapshot fees: list shows the snapshot fee at once and only fetches pools without one', () => {
  const withFee = { currency: 'AAA', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De', ammXrp: 10, volumeXrp: 0, feePct: 0.5 };
  const zeroFee = { ...withFee, feePct: 0 };
  const noFee = { currency: 'BBB', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De', ammXrp: 10, volumeXrp: 0 };
  assert.deepEqual(poolDisplayInfo(withFee, null), { liquidityXrp: null, feePct: 0.5 });
  assert.deepEqual(poolDisplayInfo(zeroFee, null), { liquidityXrp: null, feePct: 0 });
  assert.equal(poolDisplayInfo(noFee, null), null);
  // A fresh live amm_info result wins over the snapshot fee.
  assert.deepEqual(poolDisplayInfo(withFee, { liquidityXrp: 12, feePct: 0.6 }), { liquidityXrp: 12, feePct: 0.6 });
  // A cached result without a fee does not hide the snapshot fee.
  assert.deepEqual(poolDisplayInfo(withFee, { liquidityXrp: 12, feePct: null }), { liquidityXrp: 12, feePct: 0.5 });
  assert.equal(needsPoolFetch(withFee, null), false);
  assert.equal(needsPoolFetch(zeroFee, null), false);
  assert.equal(needsPoolFetch(noFee, null), true);
  assert.equal(needsPoolFetch(noFee, { liquidityXrp: 1, feePct: 0.2 }), false);
  const snap = parseAmmRank(rankFile)!;
  // Only pools whose snapshot row has no fee need a client amm_info call.
  const shown = pageSlice(snap.entries, 4 + PAGE_SIZE);
  assert.ok(shown.filter((e) => needsPoolFetch(e, null)).every((e) => e.feePct == null));
  assert.ok(shown.filter((e) => e.feePct != null).every((e) => !needsPoolFetch(e, null)));
  const src = readFileSync(new URL('../src/amm-pools.ts', import.meta.url), 'utf8');
  assert.match(src, /needsPoolFetch\(e, cachedPool\(poolKey\(e\)\)\)/);
  assert.equal((src.match(/poolDisplayInfo\(e, cachedPool\(poolKey\(e\)\)\)/g) ?? []).length, 2);
});

test('snapshot build: scheduled every 3 hours and pre-fetched fees', () => {
  const wf = readFileSync(new URL('../.github/workflows/amm-rank.yml', import.meta.url), 'utf8');
  assert.match(wf, /cron: '20 \*\/3 \* \* \*'/);
  const script = readFileSync(new URL('../scripts/build-amm-rank.mjs', import.meta.url), 'utf8');
  assert.match(script, /amm_info/);
  assert.match(script, /feePct/);
});
