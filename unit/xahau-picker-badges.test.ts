import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mergeXahauBadges, orderPickerEntries, filterPickerEntries, type PickerEntry } from '../src/dex/token-picker.ts';
import { badgesFromDiscovered, xahauBadgeKey } from '../src/dex/xahau-badges.ts';
import { decodeXrplCurrency } from '../src/sources/ledger-tokens.ts';

type A = { currency: string; issuer?: string };

const rows: PickerEntry<A>[] = [
  { asset: { currency: 'XAH' }, code: 'XAH', native: true },
  { asset: { currency: 'USD', issuer: 'rhub8VRN55s94qWKDv6jmDy1pUykJzF3wq' }, code: 'USD', held: true },
  { asset: { currency: 'EVR', issuer: 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8' }, code: 'EVR' },
  { asset: { currency: 'EVR', issuer: 'ra9g3LAJm9xJu8Awe7oWzR6VXFB1mpFtSe' }, code: 'EVR' },
  { asset: { currency: 'AAA', issuer: 'rKnorR44ZwN8rWUhbzkZm73jCiXuqKjWsr' }, code: 'AAA', lookalike: true },
];

test('merging Xahau badges keeps every row, its order and its other fields', () => {
  const badges = new Map([
    [xahauBadgeKey('EVR', 'ra9g3LAJm9xJu8Awe7oWzR6VXFB1mpFtSe'), { warning: 'lookalike' as const, unverified: true }],
    [xahauBadgeKey('USD', 'rhub8VRN55s94qWKDv6jmDy1pUykJzF3wq'), { warning: 'frozen' as const, unverified: true }],
    [xahauBadgeKey('ZZZ', 'rJSNSYCXzxZPATiiPLe6zGUTszc1WhoVdN'), { warning: 'liquidity' as const, unverified: true }],
  ]);
  const merged = mergeXahauBadges(rows, badges, decodeXrplCurrency);
  assert.equal(merged.length, rows.length);
  assert.deepEqual(merged.map((e) => e.asset), rows.map((e) => e.asset));
  assert.deepEqual(merged.map((e) => [e.code, e.native, e.held, e.name]), rows.map((e) => [e.code, e.native, e.held, e.name]));
  assert.equal(merged[1].frozen, true);
  assert.equal(merged[1].unverified, true);
  assert.equal(merged[3].lookalike, true);
  assert.equal(merged[2].lookalike, undefined);
  // Existing badge is kept even when the discovery map has nothing for that token.
  assert.equal(merged[4].lookalike, true);
  // Search results keep the same order with badges merged.
  assert.deepEqual(
    filterPickerEntries(merged, 'EVR').map((e) => e.asset),
    filterPickerEntries(rows, 'EVR').map((e) => e.asset),
  );
  assert.deepEqual(
    orderPickerEntries(merged, decodeXrplCurrency).map((e) => e.asset),
    orderPickerEntries(rows, decodeXrplCurrency).map((e) => e.asset),
  );
});

test('badge map only carries warning and unverified from discovery tokens', () => {
  const m = badgesFromDiscovered([
    { currency: 'EVR', issuer: 'ra9g3LAJm9xJu8Awe7oWzR6VXFB1mpFtSe', warning: 'lookalike', unverified: true },
    { currency: 'EVR', issuer: 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8' },
  ]);
  assert.equal(m.size, 1);
  assert.deepEqual(m.get(xahauBadgeKey('EVR', 'ra9g3LAJm9xJu8Awe7oWzR6VXFB1mpFtSe')), { warning: 'lookalike', unverified: true });
});

test('badge loader does not touch the discovery cache, token list, pairs or quotes', () => {
  const src = readFileSync(new URL('../src/dex/xahau-badges.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /localStorage|STORAGE_KEY|applyPayload|setDiscoveredProtocolXPools/);
  const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');
  // Swap asset list still filters on the discovered token warning exactly as before.
  assert.match(panel, /if \(ledger === 'xahau'\) for \(const t of getDiscoveredXahauTokens\(\)\) if \(!t\.warning && !isXahauPoolReceipt/);
  // Badges are scheduled only after the picker list has been painted.
  const open = panel.slice(panel.indexOf('async function openTokenPicker'));
  assert.ok(open.indexOf('paintPickerList(true);\n    scheduleXahauBadges(st);') > 0);
});
