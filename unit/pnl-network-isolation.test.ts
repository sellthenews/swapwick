// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { handlePnlWorkerMessage } from '../src/dex/pnl-worker.ts';
import { ledgerTxCache, memoryTxCache, txCacheKey, PNL_CACHE_VERSION, type HistoryCache } from '../src/dex/tx-cache.ts';
import { streamPnl, type ParsedWalletTx } from '../src/dex/wallet-pnl.ts';
import type { XrplRpc } from '../src/dex/xrpl-nodes.ts';

const ADDR = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';

function row(label: string): HistoryCache<{ hash: string; ledgerIndex: number; label: string }> {
  return { version: PNL_CACHE_VERSION, address: ADDR, ledgerMin: 1, ledgerMax: 1, historyComplete: true, txs: [{ hash: label, ledgerIndex: 1, label }], savedAt: 1 };
}

test('tx cache keys: XRPL keeps the bare address, Xahau gets its own key', () => {
  assert.equal(txCacheKey(ADDR), ADDR);
  assert.equal(txCacheKey(ADDR, 'xrpl'), ADDR);
  assert.equal(txCacheKey(ADDR, 'xahau'), 'xahau:' + ADDR);
});

test('Xahau never reads XRPL rows saved for the same address (legacy or new)', async () => {
  const inner = memoryTxCache<{ hash: string; ledgerIndex: number; label: string }>();
  await inner.put(ADDR, row('xrpl-legacy'));
  const xahau = ledgerTxCache(inner, 'xahau');
  const xrpl = ledgerTxCache(inner, 'xrpl');
  assert.equal(await xahau.get(ADDR), null);
  assert.equal((await xrpl.get(ADDR))?.txs[0]?.label, 'xrpl-legacy');
  await xahau.put(ADDR, row('xahau'));
  await xrpl.put(ADDR, row('xrpl-new'));
  assert.equal((await xahau.get(ADDR))?.txs[0]?.label, 'xahau');
  assert.equal((await xrpl.get(ADDR))?.txs[0]?.label, 'xrpl-new');
});

function cachedTx(hash: string): ParsedWalletTx {
  return { hash, ledgerIndex: 10, time: 1, type: 'Payment', result: 'tesSUCCESS', paidFee: true, feeDrops: 10, legs: [] } as unknown as ParsedWalletTx;
}

function fakeRpc(calls: string[]): XrplRpc {
  return {
    async request(command: string) {
      calls.push(command);
      return { transactions: [] } as never;
    },
    close() {},
  };
}

function xrplHistory(n: number): HistoryCache<ParsedWalletTx> {
  return { version: PNL_CACHE_VERSION, address: ADDR, ledgerMin: 10, ledgerMax: 10, historyComplete: true, txs: Array.from({ length: n }, (_, i) => cachedTx('XRPL' + i)), savedAt: 1 };
}

test('streamPnl on Xahau ignores the XRPL history cached for the same address', async () => {
  const cache = memoryTxCache<ParsedWalletTx>();
  await cache.put(ADDR, xrplHistory(3));
  const seen: number[] = [];
  await streamPnl(ADDR, { result: (r) => seen.push(r.transactions) }, { rpc: fakeRpc([]), cache, network: 'xahau', discover: false });
  assert.ok(seen.length > 0);
  assert.equal(Math.max(...seen), 0, 'Xahau report must not count XRPL transactions');
  const xrplSeen: number[] = [];
  await streamPnl(ADDR, { result: (r) => xrplSeen.push(r.transactions) }, { rpc: fakeRpc([]), cache, network: 'xrpl', discover: false });
  assert.equal(Math.max(...xrplSeen), 3, 'XRPL still uses its own cached history');
  const xahauRow = await cache.get('xahau:' + ADDR);
  assert.ok(xahauRow, 'Xahau history is saved under its own key');
  assert.equal(xahauRow?.txs.length, 0);
});

test('the PnL worker forwards the ledger and keeps Xahau rows separate', async () => {
  const cache = memoryTxCache<ParsedWalletTx>();
  await cache.put(ADDR, xrplHistory(2));
  const counts: number[] = [];
  await handlePnlWorkerMessage(
    { type: 'start', jobId: 'j', address: ADDR, discover: false, network: 'xahau' },
    { post: (m) => { const msg = m as { type?: string; report?: { transactions?: number } }; if (msg.type === 'result') counts.push(msg.report?.transactions ?? -1); }, rpc: fakeRpc([]), cache },
  );
  assert.ok(counts.length > 0);
  assert.equal(Math.max(...counts), 0);
  assert.equal((await cache.get(ADDR))?.txs.length, 2);
});

test('worker, subscribe and the PnL card pick the ledger (source check)', () => {
  const worker = readFileSync(new URL('../src/dex/pnl-worker.ts', import.meta.url), 'utf8');
  assert.match(worker, /network === 'xahau' \? createXrplRpc\(\{ nodes: XAHAU_NODES/);
  assert.match(worker, /\n\s+network,\n/);
  const pnl = readFileSync(new URL('../src/dex/wallet-pnl.ts', import.meta.url), 'utf8');
  assert.match(pnl, /network: opts\.network,/);
  assert.match(pnl, /ledgerTxCache\(opts\.cache/);
  const ui = readFileSync(new URL('../src/dex/wallet-ui.ts', import.meta.url), 'utf8');
  assert.match(ui, /network: pnlNet,/);
  assert.match(ui, /opencharts:dex-network/);
  assert.match(ui, /publishPnl\(null\)/);
  assert.equal((ui.match(/nativeUnit\(\)/g) ?? []).length >= 4, true, 'PnL card units follow the ledger');
});
