// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { test } from 'node:test';
import assert from 'node:assert/strict';

const g = globalThis as unknown as { window?: unknown };
if (!g.window) g.window = globalThis;

const { openXappSignForTest, XAPP_SIGN_TIMING_FOR_TEST } = await import('../src/dex/xaman.ts');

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

const FAST = { timeoutMs: 1_500 };
const OPEN = { meta: { signed: false, resolved: false, cancelled: false, expired: false } };
const SIGNED = (txid?: string) => ({ meta: { signed: true, resolved: true }, response: txid ? { txid } : {} });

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

test('SIGNED with the txid in the event needs no read at all', async () => {
  const f = fakeSdk({ onOpen: (emit) => emit.sdk({ uuid: 'u-1', signed: true, txid: 'AA11' }) });
  const res = await openXappSignForTest(f.sdk as never, 'xrpl', TX as never, '', FAST);
  assert.deepEqual(res, { signed: true, txid: 'AA11' });
  assert.equal(f.calls.get, 0);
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

test('defaults: wait 95 s for an event (the request is valid for 90 s); no txid retries exist any more', () => {
  assert.deepEqual(XAPP_SIGN_TIMING_FOR_TEST, { timeoutMs: 95_000 });
});

test('SIGNED is final at once: the hook fires, nothing is read from Xaman, nothing is cancelled, no ledger lookup', async () => {
  const started = Date.now();
  let hook = 0;
  const f = fakeSdk({ onOpen: (emit) => emit.xapp({ uuid: 'u-1', reason: 'SIGNED' }), record: () => SIGNED('EF01') });
  const res = await openXappSignForTest(f.sdk as never, 'xrpl', TX as never, '', {}, { onSigned: () => hook++ });
  assert.equal(res.signed, true);
  assert.equal(res.txid, undefined);
  assert.ok(Date.now() - started < 300, 'resolved at once: ' + (Date.now() - started));
  assert.equal(f.calls.get, 0, 'payload.get is not called after SIGNED');
  assert.equal(f.calls.cancel, 0);
  assert.equal(hook, 1);
  assert.equal(f.sdkListeners.size + f.xappListeners.size, 0, 'listeners are removed');
});

test('SIGNED reported by both the SDK websocket and the xApp sheet counts once', async () => {
  let hook = 0;
  const f = fakeSdk({
    onOpen: (emit) => {
      emit.sdk({ uuid: 'u-1', signed: true });
      emit.xapp({ uuid: 'u-1', reason: 'SIGNED' });
    },
  });
  const res = await openXappSignForTest(f.sdk as never, 'xrpl', TX as never, '', FAST, { onSigned: () => hook++ });
  assert.equal(res.signed, true);
  assert.equal(hook, 1);
  assert.equal(f.calls.get, 0);
});

test('a second sign right after SIGNED or DECLINED starts clean (no listener or state left behind)', async () => {
  const f = fakeSdk({ onOpen: (emit) => emit.xapp({ uuid: 'u-1', reason: 'SIGNED' }) });
  const a = await openXappSignForTest(f.sdk as never, 'xrpl', TX as never, '', FAST);
  const b = await openXappSignForTest(f.sdk as never, 'xrpl', TX as never, '', FAST);
  assert.equal(a.signed && b.signed, true);
  const g = fakeSdk({ onOpen: (emit) => emit.xapp({ uuid: 'u-1', reason: 'DECLINED' }) });
  const c = await openXappSignForTest(g.sdk as never, 'xrpl', TX as never, '', FAST);
  assert.equal(c.reason, 'rejected');
  assert.equal(g.sdkListeners.size + g.xappListeners.size, 0);
});
