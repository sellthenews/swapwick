// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  LOCAL_UPDATED_KEY,
  USERSTORE_SAVE_DELAY_MS,
  capForUserstore,
  flushXappStateSave,
  hydrateXappState,
  isUserstoreKey,
  queueXappStateSave,
  setAccountScope,
} from '../src/dex/account-scope.ts';

// Public genesis-style test address, not a user wallet.
const ADDR = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';

class MemoryStorage {
  data = new Map<string, string>();
  get length(): number {
    return this.data.size;
  }
  key(i: number): string | null {
    return [...this.data.keys()][i] ?? null;
  }
  getItem(k: string): string | null {
    return this.data.has(k) ? this.data.get(k)! : null;
  }
  setItem(k: string, v: string): void {
    this.data.set(k, String(v));
  }
  removeItem(k: string): void {
    this.data.delete(k);
  }
  clear(): void {
    this.data.clear();
  }
}

(globalThis as Record<string, unknown>).Storage = MemoryStorage;

function freshLocal(): MemoryStorage {
  const store = new MemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: store });
  setAccountScope(null);
  return store;
}

function remoteStore(initial: unknown = null) {
  const state = { value: initial as unknown, sets: [] as Array<{ key: string; value: Record<string, unknown> }>, failGet: false, failSet: false };
  return {
    state,
    async get() {
      if (state.failGet) throw new Error('offline');
      return state.value;
    },
    async set(key: string, value: unknown) {
      if (state.failSet) throw new Error('offline');
      state.value = value;
      state.sets.push({ key, value: value as Record<string, unknown> });
      return value;
    },
  };
}

const DRAW = JSON.stringify([{ id: 'line-1', type: 'hline', price: 1.25 }]);

test('fresh phone: empty local cache is filled from the Xaman user store', async () => {
  const local = freshLocal();
  const remote = remoteStore({ 'opencharts:starred-pairs': '["dex:XRP"]', 'opencharts:drawings:dex:XRP': DRAW, __updatedAt: 1000 });
  await hydrateXappState(ADDR, remote);
  assert.equal(local.getItem('opencharts:starred-pairs'), '["dex:XRP"]');
  assert.equal(local.getItem('opencharts:' + ADDR + ':drawings:dex:XRP'), DRAW);
  assert.equal(local.getItem(LOCAL_UPDATED_KEY), '1000');
  assert.equal(remote.state.sets.length, 0);
});

test('first run after upgrade: existing local data seeds an empty user store', async () => {
  const local = freshLocal();
  local.setItem('opencharts:layout', '{"interval":"4h"}');
  local.setItem('opencharts:drawings:dex:XRP', DRAW);
  const remote = remoteStore(null);
  await hydrateXappState(ADDR, remote);
  assert.equal(remote.state.sets.length, 1);
  assert.equal(remote.state.sets[0]!.key, 'swapwickstate');
  const blob = remote.state.sets[0]!.value;
  assert.equal(blob['opencharts:layout'], '{"interval":"4h"}');
  assert.equal(blob['opencharts:drawings:dex:XRP'], DRAW);
  assert.ok(Number(blob.__updatedAt) > 0);
  assert.equal(local.getItem('opencharts:layout'), '{"interval":"4h"}');
});

test('legacy flat remote copy (no timestamp) is still restored over untouched local defaults', async () => {
  const local = freshLocal();
  local.data.set('opencharts:theme', 'swapwick'); // startup write, before the mirror hook exists
  const remote = remoteStore({ 'opencharts:starred-pairs': '["a"]', 'opencharts:theme': 'swapwick' });
  await hydrateXappState(ADDR, remote);
  assert.equal(local.getItem('opencharts:starred-pairs'), '["a"]');
});

test('newer timestamp wins: older remote copy does not wipe newer local edits', async () => {
  const local = freshLocal();
  local.setItem('opencharts:starred-pairs', '["new"]');
  local.setItem(LOCAL_UPDATED_KEY, '5000');
  const remote = remoteStore({ 'opencharts:starred-pairs': '["old"]', __updatedAt: 4000 });
  await hydrateXappState(ADDR, remote);
  assert.equal(local.getItem('opencharts:starred-pairs'), '["new"]');
  assert.equal((remote.state.value as Record<string, unknown>)['opencharts:starred-pairs'], '["new"]');
});

test('newer timestamp wins: newer remote copy from another phone replaces older local data', async () => {
  const local = freshLocal();
  local.setItem('opencharts:starred-pairs', '["old"]');
  local.setItem('opencharts:templates', '{"v":1,"items":[]}');
  local.setItem(LOCAL_UPDATED_KEY, '4000');
  const remote = remoteStore({ 'opencharts:starred-pairs': '["new"]', __updatedAt: 6000 });
  await hydrateXappState(ADDR, remote);
  assert.equal(local.getItem('opencharts:starred-pairs'), '["new"]');
  // Deleted on the other phone: removed here too.
  assert.equal(local.getItem('opencharts:templates'), null);
  assert.equal(local.getItem(LOCAL_UPDATED_KEY), '6000');
});

test('debounced save writes only user-data keys, never caches, tokens or the local clock', async () => {
  const local = freshLocal();
  const remote = remoteStore(null);
  await hydrateXappState(ADDR, remote);
  local.setItem('opencharts:starred-pairs', '["x"]');
  local.setItem('opencharts:xapp-style', 'xaman');
  local.setItem('opencharts:lang', 'pl');
  local.setItem('opencharts:candles:dex:XRP', '[]');
  local.setItem('opencharts:asset-icons:v1', '{}');
  local.setItem('opencharts:xrpl-tokens:v3', '{}');
  local.setItem('opencharts:amm-rank', '{}');
  local.setItem('opencharts:xaman-user-token', 'tok');
  local.setItem('opencharts:wallet-tx:v1:xrpl:' + ADDR, '{}');
  local.setItem('opencharts:history:xrpl:' + ADDR, '[]');
  local.setItem('opencharts:acct-view:xrpl:' + ADDR, '{}');
  local.setItem('opencharts:watch-wallet', ADDR);
  queueXappStateSave();
  assert.equal(remote.state.sets.length, 0, 'save waits for the debounce');
  await flushXappStateSave();
  assert.equal(remote.state.sets.length, 1);
  const blob = remote.state.sets[0]!.value;
  assert.equal(blob['opencharts:starred-pairs'], '["x"]');
  assert.equal(blob['opencharts:xapp-style'], 'xaman');
  assert.equal(blob['opencharts:lang'], 'pl');
  for (const key of Object.keys(blob)) {
    assert.ok(key === '__updatedAt' || key.startsWith('opencharts:'), key);
    assert.doesNotMatch(key, /candle|asset-icons|xrpl-tokens|amm-rank|xaman-user-token|wallet-tx|history:|acct-view|watch-wallet|userstore/, key);
  }
  assert.ok(USERSTORE_SAVE_DELAY_MS >= 1500 && USERSTORE_SAVE_DELAY_MS <= 2000);
  await flushXappStateSave();
  assert.equal(remote.state.sets.length, 1, 'nothing pending, no extra write');
});

test('user-data key filter', () => {
  for (const k of ['opencharts:starred-pairs', 'opencharts:watchlists', 'opencharts:drawings:dex:XRP', 'opencharts:indicators', 'opencharts:templates', 'opencharts:xapp-style', 'opencharts:lang']) {
    assert.equal(isUserstoreKey(k), true, k);
  }
  for (const k of ['opencharts:candles:dex:XRP', 'opencharts:xaman-user-token', 'opencharts:visits', 'swapwick:userstore-updated', 'opencharts:gt-pools:v1']) {
    assert.equal(isUserstoreKey(k), false, k);
  }
});

test('huge drawings are capped gracefully, settings are kept', () => {
  const big = 'x'.repeat(300_000);
  const capped = capForUserstore({ 'opencharts:lang': 'pl', 'opencharts:drawings:dex:A': big, 'opencharts:drawings:dex:B': big });
  assert.equal(capped['opencharts:lang'], 'pl');
  assert.ok(JSON.stringify(capped).length <= 400_000);
  const small = { 'opencharts:drawings:dex:A': DRAW };
  assert.deepEqual(capForUserstore(small), small);
});

test('user store errors fall back to localStorage without throwing', async () => {
  const local = freshLocal();
  local.setItem('opencharts:starred-pairs', '["keep"]');
  const remote = remoteStore(null);
  remote.state.failGet = true;
  await hydrateXappState(ADDR, remote);
  assert.equal(local.getItem('opencharts:starred-pairs'), '["keep"]');
  remote.state.failSet = true;
  local.setItem('opencharts:starred-pairs', '["keep2"]');
  queueXappStateSave();
  await flushXappStateSave();
  assert.equal(local.getItem('opencharts:starred-pairs'), '["keep2"]');
  setAccountScope(null);
});

test('xApp Settings menu hides backup, image and template items; web keeps them', () => {
  const css = readFileSync(new URL('../src/xapp-style.css', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const webCss = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  const hidden = ['#settings-export', '#settings-import', '#settings-save-template', '#settings-png', '#settings-png-copy', '#settings-templates'];
  for (const sel of hidden) {
    assert.ok(html.includes('id="' + sel.slice(1) + '"'), sel);
    const re = new RegExp('html\\.xapp ' + sel.replace('#', '#') + '[,\\s]');
    assert.match(css, re, sel + ' hidden in xApp');
    // No rule hides it outside html.xapp.
    const bare = new RegExp('(^|[\\s,}])' + sel + '\\s*\\{[^}]*display:\\s*none', 'm');
    assert.doesNotMatch(webCss, bare, sel + ' visible on web');
  }
  assert.match(css, /html\.xapp #chart-menu \[data-chart-menu="export"\]/);
  assert.match(css, /html\.xapp #chart-menu \[data-chart-menu="import"\]/);
  assert.match(css, /html\.xapp #settings-menu \.settings-sep:has\(\+ #settings-export\)/);
  // Hidden by CSS only, never removed from the markup, so the web menu stays intact.
  assert.doesNotMatch(html, /id="settings-export"[^>]*hidden/);
});
