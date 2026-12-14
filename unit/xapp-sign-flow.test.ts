// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { test } from 'node:test';
import assert from 'node:assert/strict';

const g = globalThis as unknown as { window?: unknown };
if (!g.window) g.window = globalThis;

const { openXappSignForTest, XAPP_SIGN_TIMING_FOR_TEST } = await import('../src/dex/xaman.ts');
const { verdictOf, verifyTxResult } = await import('../src/dex/sign-verify.ts');

type Fn = (...args: unknown[]) => void;
const TX = { TransactionType: 'OfferCreate', Account: 'rJJKbp9fXL9AR4kZwVzHLNkUCvY7D1kjCa', TakerGets: '1000000', TakerPays: '1000000' };

function fakeSdk(opts: {
  onOpen?: (emit: { sdk: (data: unknown) => void; xapp: (data: unknown) => void }) => void;
  record?: (call: number) => unknown;
}) {
  const sdkListeners = new Set<Fn>();
  const xappListeners = new Set<Fn>();
  const calls = { get: 0, cancel: 0 };
  const emit = {
    sdk: (data: unknown) => sdkListeners.forEach((fn) => fn(data)),
    xapp: (data: unknown) => xappListeners.forEach((fn) => fn(data)),
  };
  const sdk = {
    on: (event: string, fn: Fn) => event === 'payload' && sdkListeners.add(fn),
    off: (event: string, fn: Fn) => event === 'payload' && sdkListeners.delete(fn),
    authorize: async () => null,
    logout: async () => undefined,
    user: { account: Promise.resolve(undefined) },
    payload: {
      create: async () => ({ uuid: 'u-1' }),
      get: async () => {
        calls.get += 1;
        return (opts.record?.(calls.get) ?? null) as never;
      },
      cancel: async () => {
        calls.cancel += 1;
        return { result: { cancelled: true } };
      },
      createAndSubscribe: async () => {
        throw new Error('not used');
      },
    },
    xapp: {
      on: (event: string, fn: Fn) => event === 'payload' && xappListeners.add(fn),
      off: (event: string, fn: Fn) => event === 'payload' && xappListeners.delete(fn),
      // The real SDK resolves as soon as the command is posted, not when the sheet closes.
      openSignRequest: async () => {
        opts.onOpen?.(emit);
      },
      openBrowser: async () => undefined,
    },
  };
  return { sdk, calls, sdkListeners, xappListeners };
}

const FAST = { timeoutMs: 1_500, txidRetries: 2, txidRetryMs: 80 };
const OPEN = { meta: { signed: false, resolved: false, cancelled: false, expired: false } };
const SIGNED = (txid?: string) => ({ meta: { signed: true, resolved: true }, response: txid ? { txid } : {} });

test('defaults: wait 95 s for an event (the request is valid for 90 s), at most 2 extra txid reads', () => {
  assert.equal(XAPP_SIGN_TIMING_FOR_TEST.timeoutMs, 95_000);
  assert.equal(XAPP_SIGN_TIMING_FOR_TEST.txidRetries, 2);
  assert.ok(XAPP_SIGN_TIMING_FOR_TEST.txidRetryMs >= 1_000 && XAPP_SIGN_TIMING_FOR_TEST.txidRetryMs <= 2_000);
});

test('DECLINED is "rejected" at once, without asking Xaman, and nothing claims "signed"', async () => {
  const started = Date.now();
  let signedHook = 0;
  const f = fakeSdk({ onOpen: (emit) => emit.xapp({ uuid: 'u-1', reason: 'DECLINED' }) });
  const res = await openXappSignForTest(f.sdk as never, 'xrpl', TX as never, '', {}, { onSigned: () => signedHook++ });
  assert.deepEqual({ signed: res.signed, reason: res.reason }, { signed: false, reason: 'rejected' });
  assert.ok(Date.now() - started < 1_000);
  assert.equal(f.calls.get, 0);
  assert.equal(signedHook, 0);
  assert.equal(f.sdkListeners.size + f.xappListeners.size, 0, 'listeners are removed');
});

test('a DECLINED for another payload is ignored', async () => {
  const f = fakeSdk({
    onOpen: (emit) => {
      emit.xapp({ uuid: 'other', reason: 'DECLINED' });
      emit.sdk({ uuid: 'u-1', signed: true, txid: 'AB', dispatched_result: 'tesSUCCESS' });
    },
  });
  const res = await openXappSignForTest(f.sdk as never, 'xrpl', TX as never, '', FAST);
  assert.deepEqual(res, { signed: true, txid: 'AB', engineResult: 'tesSUCCESS' });
});

test('SIGNED without a result: the hook fires at once, the txid comes from ONE read of the payload', async () => {
  const started = Date.now();
  let hookAt = -1;
  const f = fakeSdk({ onOpen: (emit) => emit.xapp({ uuid: 'u-1', reason: 'SIGNED' }), record: () => SIGNED('EF01') });
  const res = await openXappSignForTest(f.sdk as never, 'xrpl', TX as never, '', {}, { onSigned: () => (hookAt = Date.now() - started) });
  assert.deepEqual(res, { signed: true, txid: 'EF01' });
  assert.ok(hookAt >= 0 && hookAt < 300, 'pending note right away: ' + hookAt);
  assert.ok(Date.now() - started < 1_000, 'resolved well under 1 s');
  assert.equal(f.calls.get, 1);
  assert.equal(f.calls.cancel, 0);
});

test('SIGNED with the txid in the event needs no read at all', async () => {
  const f = fakeSdk({ onOpen: (emit) => emit.sdk({ uuid: 'u-1', signed: true, txid: 'AA11' }) });
  const res = await openXappSignForTest(f.sdk as never, 'xrpl', TX as never, '', FAST);
  assert.deepEqual(res, { signed: true, txid: 'AA11' });
  assert.equal(f.calls.get, 0);
});

test('txid not there yet: one short retry finds it; reads never exceed 1 + retries', async () => {
  const f = fakeSdk({ onOpen: (emit) => emit.xapp({ uuid: 'u-1', reason: 'SIGNED' }), record: (n) => (n < 2 ? SIGNED() : SIGNED('BB22')) });
  const res = await openXappSignForTest(f.sdk as never, 'xrpl', TX as never, '', FAST);
  assert.deepEqual(res, { signed: true, txid: 'BB22' });
  assert.equal(f.calls.get, 2);
});

test('txid never arrives: signed without txid after 3 reads in total, not later', async () => {
  const started = Date.now();
  const f = fakeSdk({ onOpen: (emit) => emit.xapp({ uuid: 'u-1', reason: 'SIGNED' }), record: () => SIGNED() });
  const res = await openXappSignForTest(f.sdk as never, 'xrpl', TX as never, '', FAST);
  assert.deepEqual(res, { signed: true });
  assert.equal(f.calls.get, 3);
  assert.ok(Date.now() - started < 1_000);
});

test('the real defaults: SIGNED without txid is final within ~3 s', async () => {
  const started = Date.now();
  const f = fakeSdk({ onOpen: (emit) => emit.xapp({ uuid: 'u-1', reason: 'SIGNED' }), record: () => SIGNED() });
  const res = await openXappSignForTest(f.sdk as never, 'xrpl', TX as never, '');
  assert.deepEqual(res, { signed: true });
  assert.ok(Date.now() - started < 3_600, 'took ' + (Date.now() - started));
});

test('SIGNED then a failed ledger result: pending <= 1 s, final <= 3 s, red verdict', async () => {
  const started = Date.now();
  let pendingAt = 0;
  const f = fakeSdk({ onOpen: (emit) => emit.xapp({ uuid: 'u-1', reason: 'SIGNED' }), record: () => SIGNED('CC33') });
  const res = await openXappSignForTest(f.sdk as never, 'xrpl', TX as never, '', {}, { onSigned: () => (pendingAt = Date.now() - started) });
  assert.ok(pendingAt < 1_000);
  // The ledger lookup the panel runs next: first answer not validated yet, then tecUNFUNDED_OFFER.
  let n = 0;
  const engine = await verifyTxResult(res.txid, async () => (++n < 2 ? null : { result: 'tecUNFUNDED_OFFER', validated: true }), { everyMs: 50 });
  assert.equal(engine, 'tecUNFUNDED_OFFER');
  assert.equal(verdictOf(engine), 'failed');
  assert.ok(Date.now() - started < 3_000);
});

test('no polling: nothing is read from Xaman while the sheet is open, only one last read at the timeout', async () => {
  const f = fakeSdk({ record: () => OPEN });
  const promise = openXappSignForTest(f.sdk as never, 'xrpl', TX as never, '', { ...FAST, timeoutMs: 900 });
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(f.calls.get, 0, 'no payload.get while waiting');
  assert.equal(f.calls.cancel, 0, 'no cancel while waiting');
  const res = await promise;
  assert.deepEqual({ signed: res.signed, reason: res.reason }, { signed: false, reason: 'timeout' });
  assert.equal(f.calls.get, 1, 'one read at the end');
  assert.equal(f.calls.cancel, 1, 'cancelled only at the timeout, unsigned');
  assert.equal(f.sdkListeners.size + f.xappListeners.size, 0, 'listeners are removed');
});

test('a late event inside the window still counts (the user is slow, nothing was cancelled)', async () => {
  const f = fakeSdk({
    record: () => OPEN,
    onOpen: (emit) => setTimeout(() => emit.xapp({ uuid: 'u-1', reason: 'DECLINED' }), 800),
  });
  const res = await openXappSignForTest(f.sdk as never, 'xrpl', TX as never, '', { ...FAST, timeoutMs: 3_000 });
  assert.deepEqual({ signed: res.signed, reason: res.reason }, { signed: false, reason: 'rejected' });
  assert.equal(f.calls.get, 0);
  assert.equal(f.calls.cancel, 0);
});

test('a lost SIGNED event: signed in the stored payload at the timeout is never cancelled', async () => {
  let hook = 0;
  const f = fakeSdk({ record: () => SIGNED('DD44') });
  const res = await openXappSignForTest(f.sdk as never, 'xrpl', TX as never, '', { ...FAST, timeoutMs: 300 }, { onSigned: () => hook++ });
  assert.deepEqual(res, { signed: true, txid: 'DD44' });
  assert.equal(f.calls.cancel, 0);
  assert.equal(hook, 1);
});

test('openSignRequest rejecting is an error, not a rejection by the user', async () => {
  const f = fakeSdk({ record: () => OPEN });
  f.sdk.xapp.openSignRequest = async () => {
    throw new Error('host failed');
  };
  await assert.rejects(() => openXappSignForTest(f.sdk as never, 'xrpl', TX as never, '', FAST), /host failed/);
});

test('the real xApp SDK: xapp.off() throws "r.off is not a function"; a signed result is still returned', async () => {
  const f = fakeSdk({ onOpen: (emit) => setTimeout(() => emit.sdk({ uuid: 'u-1', signed: true, txid: 'AA', dispatched_result: 'tesSUCCESS' }), 50) });
  (f.sdk.xapp as Record<string, unknown>).off = () => {
    const r: { removeListener?: unknown } = {};
    return (r as { off: () => void }).off();
  };
  (f.sdk.xapp as Record<string, unknown>).removeListener = () => undefined;
  const res = await openXappSignForTest(f.sdk as never, 'xrpl', TX as never, '', FAST);
  assert.deepEqual(res, { signed: true, txid: 'AA', engineResult: 'tesSUCCESS' });
});

test('xapp.off() throwing is also harmless on DECLINED', async () => {
  const f = fakeSdk({ onOpen: (emit) => emit.xapp({ uuid: 'u-1', reason: 'DECLINED' }) });
  (f.sdk.xapp as Record<string, unknown>).off = () => {
    throw new TypeError('r.off is not a function');
  };
  const res = await openXappSignForTest(f.sdk as never, 'xrpl', TX as never, '', FAST);
  assert.deepEqual({ signed: res.signed, reason: res.reason }, { signed: false, reason: 'rejected' });
});

test('verdictOf: tesSUCCESS green, any other validated code red, nothing read stays neutral', () => {
  assert.equal(verdictOf('tesSUCCESS'), 'success');
  assert.equal(verdictOf('tecUNFUNDED_OFFER'), 'failed');
  assert.equal(verdictOf('tefPAST_SEQ'), 'failed');
  assert.equal(verdictOf(null), 'unknown');
  assert.equal(verdictOf(undefined), 'unknown');
});

test('verifyTxResult: no txid or no answer within the deadline is null (neutral), never a throw', async () => {
  assert.equal(await verifyTxResult(undefined, async () => ({ result: 'tesSUCCESS', validated: true })), null);
  let clock = 0;
  let calls = 0;
  const out = await verifyTxResult(
    'AB',
    async () => {
      calls += 1;
      throw new Error('tooBusy');
    },
    { deadlineMs: 20_000, everyMs: 1_200, now: () => clock, sleep: async (ms) => void (clock += ms) },
  );
  assert.equal(out, null);
  assert.ok(calls >= 10 && calls <= 20, 'bounded retries: ' + calls);
  assert.ok(clock <= 20_000);
});

test('verifyTxResult ignores a result that is not validated yet', async () => {
  let n = 0;
  const out = await verifyTxResult('AB', async () => (++n < 3 ? { result: 'tesSUCCESS', validated: false } : { result: 'tesSUCCESS', validated: true }), { everyMs: 10 });
  assert.equal(out, 'tesSUCCESS');
  assert.equal(n, 3);
});
