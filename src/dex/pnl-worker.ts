// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { streamPnl, type ParsedWalletTx, type PnlStreamOptions } from './wallet-pnl';
import { defaultTxCache, type TxCacheStore } from './tx-cache';
import { XAHAU_NODES } from '../config/ledger-nodes';
import { createXrplRpc, type XrplRpc } from './xrpl-nodes';

export interface PnlWorkerStart extends Pick<PnlStreamOptions, 'marks' | 'prices' | 'balances' | 'samples' | 'currentRlusdPerXrp' | 'currentLedger' | 'nearLedgers' | 'discover'> {
  type: 'start';
  jobId: string;
  address: string;
  network?: 'xrpl' | 'xahau';
}

export interface PnlWorkerCancel {
  type: 'cancel';
  jobId: string;
}

export interface PnlWorkerHost {
  post: (message: unknown) => void;
  rpc?: XrplRpc;
  cache?: TxCacheStore<ParsedWalletTx>;
  jobs?: Map<string, AbortController>;
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

/** One worker message. `jobs` aborts the matching stream on cancel. */
export async function handlePnlWorkerMessage(data: unknown, ctx: PnlWorkerHost): Promise<void> {
  const jobs = ctx.jobs ?? new Map<string, AbortController>();
  const msg = data as { type?: string; jobId?: string };
  if (!msg || typeof msg !== 'object' || !msg.jobId) return;
  if (msg.type === 'cancel') {
    jobs.get(msg.jobId)?.abort();
    return;
  }
  if (msg.type !== 'start') return;
  const start = data as PnlWorkerStart;
  const controller = new AbortController();
  jobs.set(start.jobId, controller);
  const network = start.network === 'xahau' ? 'xahau' : 'xrpl';
  const rpc = ctx.rpc ?? (network === 'xahau' ? createXrplRpc({ nodes: XAHAU_NODES.map((node) => node.url) }) : createXrplRpc());
  const ownedRpc = ctx.rpc == null;
  try {
    await streamPnl(
      start.address,
      {
        progress: (progress) => ctx.post({ type: 'progress', jobId: start.jobId, progress }),
        result: (report) => ctx.post({ type: 'result', jobId: start.jobId, report }),
      },
      {
        rpc,
        network,
        cache: ctx.cache ?? defaultTxCache<ParsedWalletTx>(),
        signal: controller.signal,
        marks: start.marks,
        prices: start.prices,
        balances: start.balances,
        samples: start.samples,
        currentRlusdPerXrp: start.currentRlusdPerXrp,
        currentLedger: start.currentLedger,
        nearLedgers: start.nearLedgers,
        discover: start.discover,
      },
    );
    ctx.post({ type: 'done', jobId: start.jobId });
  } catch (err) {
    if (isAbort(err)) ctx.post({ type: 'done', jobId: start.jobId });
    else ctx.post({ type: 'error', jobId: start.jobId, message: err instanceof Error ? err.message : String(err) });
  } finally {
    jobs.delete(start.jobId);
    if (ownedRpc) rpc.close();
  }
}

export function installPnlWorker(scope: { onmessage: ((ev: { data: unknown }) => void) | null; postMessage: (data: unknown) => void }): void {
  const jobs = new Map<string, AbortController>();
  scope.onmessage = (ev) => {
    void handlePnlWorkerMessage(ev.data, { post: (message) => scope.postMessage(message), jobs });
  };
}

const workerGlobal = globalThis as { onmessage: ((ev: { data: unknown }) => void) | null; postMessage?: (data: unknown) => void };
const inWorker = typeof document === 'undefined' && typeof workerGlobal.postMessage === 'function';
if (inWorker) {
  installPnlWorker(workerGlobal as { onmessage: ((ev: { data: unknown }) => void) | null; postMessage: (data: unknown) => void });
}
