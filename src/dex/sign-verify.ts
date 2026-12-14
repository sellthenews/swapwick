// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * After Xaman reports a payload as signed, check the outcome on the ledger by txid.
 * Xaman's docs ("Verify transactions"): "You must verify this transaction on the ledger."
 * The xApp 'payload' event carries no result, so the result is read from the ledger itself.
 */

export type SignVerdict = 'success' | 'failed' | 'unknown';

/** tesSUCCESS is success. Any other validated engine code (tec*, tef*) is a failure. No code means unknown. */
export function verdictOf(engine: string | null | undefined): SignVerdict {
  if (!engine) return 'unknown';
  return engine === 'tesSUCCESS' ? 'success' : 'failed';
}

export interface VerifyOptions {
  /** Give up after this long. The ledger closes every 3-5 s, so a validated result usually shows within ~10 s. */
  deadlineMs?: number;
  everyMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * The validated transaction result for a txid, or null when it cannot be read within the deadline
 * (not validated yet, node busy, no txid). Never throws.
 */
export async function verifyTxResult(
  txid: string | undefined,
  fetchTx: (txid: string) => Promise<{ result?: string | null; validated?: boolean } | null>,
  options: VerifyOptions = {},
): Promise<string | null> {
  if (!txid) return null;
  const deadlineMs = options.deadlineMs ?? 20_000;
  const everyMs = options.everyMs ?? 1_200;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;
  const until = now() + deadlineMs;
  for (;;) {
    try {
      const body = await fetchTx(txid);
      if (body?.result && body.validated !== false) return body.result;
    } catch {
      /* not in a validated ledger yet, or the node is busy: try again */
    }
    if (now() + everyMs >= until) return null;
    await sleep(everyMs);
  }
}
