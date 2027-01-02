import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyChartBadgeHtml, chartPairAssets, chartPairWarnings } from '../src/dex/chart-search-badges.ts';
import { xahauBadgeKey } from '../src/dex/xahau-badges.ts';
import type { DexPairRef } from '../src/sources/ledger-tokens.ts';

const REAL = 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De';
const OTHER = 'rKnorR44ZwN8rWUhbzkZm73jCiXuqKjWsr';
const THIRD = 'rJSNSYCXzxZPATiiPLe6zGUTszc1WhoVdN';

function pair(networkId: string, base: string, baseIssuer?: string, quote = networkId === 'xahau' ? 'XAH' : 'XRP', quoteIssuer?: string): DexPairRef {
  return { id: ['book', networkId, base, baseIssuer ?? '', quote, quoteIssuer ?? ''].join(':'), networkId, kind: 'book', label: base + '/' + quote, base, quote, native: base + '/' + quote, baseIssuer, quoteIssuer };
}

test('chart search XRPL badges use the same look-alike rules as the picker', () => {
  assert.deepEqual(chartPairWarnings(pair('xrpl', 'RLUSD', REAL), 'xrpl', 'RLUSD', {}), []);
  assert.deepEqual(chartPairWarnings(pair('xrpl', 'BTC', OTHER), 'xrpl', undefined, {}), ['lookalike']);
  assert.deepEqual(chartPairWarnings(pair('xrpl', 'XRP', undefined, 'USD', OTHER), 'xrpl', undefined, {}), ['lookalike']);
  assert.deepEqual(chartPairWarnings(pair('xrpl', 'XRP'), 'xrpl', undefined, {}), []);
  assert.deepEqual(chartPairWarnings(undefined, 'xrpl', undefined, {}), []);
  // A pair from another network is never labelled with this network's data.
  assert.deepEqual(chartPairWarnings(pair('xrpl', 'BTC', OTHER), 'xahau', undefined, {}), []);
});

test('chart search Xahau badges merge discovery warnings and live GlobalFreeze', () => {
  const badges = new Map([
    [xahauBadgeKey('AAA', OTHER), { warning: 'liquidity' as const, unverified: true }],
    [xahauBadgeKey('BBB', OTHER), { warning: 'lookalike' as const, unverified: true }],
    [xahauBadgeKey('CCC', OTHER), { warning: 'frozen' as const, unverified: false }],
  ]);
  const ctx = { xahauBadges: badges };
  assert.deepEqual(chartPairWarnings(pair('xahau', 'AAA', OTHER), 'xahau', undefined, ctx), ['liquidity', 'unverified']);
  assert.deepEqual(chartPairWarnings(pair('xahau', 'BBB', OTHER), 'xahau', undefined, ctx), ['lookalike']);
  assert.deepEqual(chartPairWarnings(pair('xahau', 'CCC', OTHER), 'xahau', undefined, ctx), ['frozen']);
  const frozen = { ...ctx, isFrozen: (n: string, issuer: string) => n === 'xahau' && issuer === THIRD };
  assert.deepEqual(chartPairWarnings(pair('xahau', 'AAA', OTHER, 'DDD', THIRD), 'xahau', undefined, frozen), ['frozen', 'liquidity', 'unverified']);
  assert.deepEqual(chartPairWarnings(pair('xrpl', 'ZZZ', THIRD), 'xrpl', undefined, frozen), []);
  assert.deepEqual(chartPairWarnings(pair('xrpl', 'ZZZ', THIRD), 'xrpl', undefined, { isFrozen: (n, i) => n === 'xrpl' && i === THIRD }), ['frozen']);
});

// Minimal DOM: enough to check that only badge nodes are added to existing rows.
class El {
  children: El[] = [];
  parent: El | null = null;
  cls = new Set<string>();
  html = '';
  tag: string; id: string;
  constructor(tag: string, cls = '', id = '') { this.tag = tag; this.id = id; if (cls) this.cls.add(cls); }
  get className() { return [...this.cls].join(' '); }
  set className(v: string) { this.cls = new Set(v.split(/\s+/).filter(Boolean)); }
  classList = {
    add: (c: string) => this.cls.add(c),
    remove: (c: string) => this.cls.delete(c),
  };
  get innerHTML() { return this.html; }
  set innerHTML(v: string) { this.html = v; }
  ownerDocument = { createElement: (tag: string) => new El(tag) };
  appendChild(c: El) { c.parent = this; this.children.push(c); return c; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  querySelector(sel: string): El | null {
    for (const c of this.children) {
      if (c.cls.has(sel.slice(1))) return c;
      const d = c.querySelector(sel);
      if (d) return d;
    }
    return null;
  }
}

test('adding chart search badges keeps every result, its data and its order', () => {
  const rows = [
    pair('xrpl', 'XRP'),
    pair('xrpl', 'BTC', OTHER),
    pair('xrpl', 'RLUSD', REAL),
    pair('xrpl', 'USD', THIRD),
  ];
  const before = structuredClone(rows);
  const list = new El('div');
  const elements = rows.map((r) => {
    const row = new El('button', 'sym-row', r.id);
    const label = row.appendChild(new El('span', 'sym-label'));
    label.appendChild(new El('span', 'sym-ticker')).innerHTML = r.label;
    list.appendChild(row);
    return row;
  });
  const ctx = { isFrozen: (_n: string, issuer: string) => issuer === THIRD };
  for (let pass = 0; pass < 2; pass++) {
    rows.forEach((r, i) => {
      chartPairAssets(r, 'xrpl');
      const w = chartPairWarnings(r, 'xrpl', undefined, ctx);
      applyChartBadgeHtml(elements[i] as unknown as HTMLElement, w.join(','));
    });
  }
  assert.deepEqual(rows, before);
  assert.equal(list.children.length, rows.length);
  assert.deepEqual(list.children.map((r) => r.id), rows.map((r) => r.id));
  list.children.forEach((r, i) => assert.equal(r, elements[i]));
  assert.equal(list.children[0]!.querySelector('.sym-warn-badges'), null);
  assert.equal(list.children[1]!.querySelector('.sym-warn-badges')!.innerHTML, 'lookalike');
  assert.deepEqual(list.children[1]!.querySelector('.sym-label')!.children.map((c) => c.className), ['sym-ticker', 'sym-warn-badges']);
  assert.equal(list.children[3]!.querySelector('.sym-warn-badges')!.innerHTML, 'frozen,lookalike');
  applyChartBadgeHtml(elements[1] as unknown as HTMLElement, '');
  assert.equal(list.children[1]!.querySelector('.sym-warn-badges'), null);
  assert.deepEqual(list.children.map((r) => r.id), rows.map((r) => r.id));
});

test('chart search schedules badges after rendering and badge updates do not rebuild the list', () => {
  const src = readFileSync(new URL('../src/symbol-search.ts', import.meta.url), 'utf8');
  assert.match(src, /opts\.results\.innerHTML = visible\.map\(\(item, i\) => rowHtml\(item, i, q\)\)\.join\(''\);\s*hydrateAssetIcons\(opts\.results\);\s*scheduleChartBadges\(\);/);
  const badges = src.slice(src.indexOf('function paintChartBadges'), src.indexOf('function renderResults'));
  assert.ok(badges.length > 0);
  assert.doesNotMatch(badges, /renderResults\(|opts\.results\.innerHTML|visible\s*=|visible\.(sort|splice|push)/);
  assert.match(src, /'account_info', \{ account: job\.issuer, ledger_index: 'validated' \}/);
});
