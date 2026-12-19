// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

const WATCHED_ADDRESS_KEYS = ['opencharts:watch-wallet', 'opencharts:dex-watch-address'];

export function isWatchedAddressKey(key: string): boolean {
  return WATCHED_ADDRESS_KEYS.includes(key) || key.endsWith(':watch-wallet') || key.endsWith(':dex-watch-address');
}

/** Drop typed watch addresses, including copies stored under an xApp account. */
export function clearWatchedAddresses(): void {
  try {
    const drop: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && isWatchedAddressKey(key)) drop.push(key);
    }
    for (const key of drop) localStorage.removeItem(key);
  } catch {
    /* private mode */
  }
}

/** Classic address of the signed-in xApp account. Empty outside that session. */
let account: string | null = null;

export function setAccountScope(address: string | null): void {
  account = address && /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(address) ? address : null;
}

export function accountScope(): string | null {
  return account;
}

/** Drawings, templates, and chart settings for the xApp account live under its r-address. */
export function scopedStorageKey(key: string): string {
  if (!account || !key.startsWith('opencharts:')) return key;
  return `opencharts:${account}:${key.slice('opencharts:'.length)}`;
}

type UserStore = {
  get: (key: string) => Promise<unknown>;
  set: (key: string, value: unknown) => Promise<unknown>;
};

let remote: UserStore | null = null;
let saveTimer = 0;
let mirroring = false;
let hooked = false;
/** True once the first read of the user store finished. Before that, writes stay local only. */
let hydrated = false;
let dirty = false;
/** A user-data change made on this device before the user store was read. */
let dirtyBeforeHydrate = false;
let flushHooked = false;

/** Changes reach the Xaman user store this long after the last edit. */
export const USERSTORE_SAVE_DELAY_MS = 1800;
/** Stay well under any request size limit. Only past this are drawings dropped, largest first. */
export const USERSTORE_MAX_CHARS = 400_000;
const UPDATED_AT_FIELD = '__updatedAt';
/** Device-local time of the last user-data change. Never uploaded and never exported. */
export const LOCAL_UPDATED_KEY = 'swapwick:userstore-updated';
const RELOAD_FLAG = 'swapwick:userstore-reloaded';

/** Caches, wallet caches and session markers are not the user's drawings or settings. */
const CACHE_KEY_RE =
  /candle|icon-cache|asset-icons|token-snapshot|amm-rank|xrpl-tokens|gt-cache|gt-pools|visits|visit-counted|xaman-user-token|xaman-account|xaman-used|xaman-device|acct-view:|history:|wallet-tx|symbols:|rpc:|reloaded-build|market-state|userstore/;

function persistable(key: string): boolean {
  if (!key.startsWith('opencharts:')) return false;
  if (isWatchedAddressKey(key)) return false;
  if (CACHE_KEY_RE.test(key)) return false;
  return true;
}

export function isUserstoreKey(key: string): boolean {
  return persistable(key);
}

function readLocalUpdated(): number {
  try {
    const n = Number(localStorage.getItem(LOCAL_UPDATED_KEY));
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

function writeLocalUpdated(at: number): void {
  try {
    localStorage.setItem(LOCAL_UPDATED_KEY, String(at));
  } catch {
    /* private mode */
  }
}

function noteLocalChange(key: string): void {
  if (!persistable(key)) return;
  writeLocalUpdated(Date.now());
  if (!hydrated || !remote) {
    dirtyBeforeHydrate = true;
    return;
  }
  queueXappStateSave();
}

function installMirror(): void {
  if (hooked || typeof localStorage === 'undefined' || typeof Storage === 'undefined') return;
  hooked = true;
  const proto = Storage.prototype;
  const origSet = proto.setItem;
  const origRemove = proto.removeItem;
  proto.setItem = function (key: string, value: string): void {
    const track = this === localStorage && !mirroring && persistable(key);
    const before = track ? this.getItem(key) : null;
    origSet.call(this, key, value);
    if (track && before !== String(value)) noteLocalChange(key);
  };
  proto.removeItem = function (key: string): void {
    const had = this === localStorage && !mirroring && persistable(key) && this.getItem(key) != null;
    origRemove.call(this, key);
    if (had) noteLocalChange(key);
  };
}

function installFlushHooks(): void {
  if (flushHooked || typeof window === 'undefined' || typeof document === 'undefined') return;
  flushHooked = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushXappStateSave();
  });
  window.addEventListener('pagehide', () => {
    void flushXappStateSave();
  });
}

const USER_STORE_KEY = 'swapwickstate';

function otherAccountKey(key: string): boolean {
  if (!account) return false;
  const match = /^opencharts:(r[1-9A-HJ-NP-Za-km-z]{24,34}):/.exec(key);
  return Boolean(match && match[1] !== account);
}

/** Drawings and settings currently in localStorage, ready for the user store. */
function localState(): Record<string, string> {
  const blob: Record<string, string> = {};
  const prefix = account ? 'opencharts:' + account + ':' : '';
  const scoped: Array<[string, string]> = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !persistable(key) || otherAccountKey(key)) continue;
    const value = localStorage.getItem(key);
    if (value == null) continue;
    if (prefix && key.startsWith(prefix)) {
      const logical = 'opencharts:' + key.slice(prefix.length);
      if (persistable(logical)) scoped.push([logical, value]);
      continue;
    }
    blob[key] = value;
  }
  for (const [key, value] of scoped) blob[key] = value;
  return blob;
}

/** Saved copy from the user store. Accepts the flat legacy blob and the timestamped form. */
function storedState(raw: unknown): { data: Record<string, string>; updatedAt: number } | null {
  let data: unknown = raw;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data) as unknown;
    } catch {
      return null;
    }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const obj = data as Record<string, unknown>;
  const at = Number(obj[UPDATED_AT_FIELD]);
  const updatedAt = Number.isFinite(at) && at > 0 ? at : 0;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (!persistable(key) || typeof value !== 'string') continue;
    out[key] = value;
  }
  return Object.keys(out).length ? { data: out, updatedAt } : null;
}

function sameState(a: Record<string, string>, b: Record<string, string>): boolean {
  const ak = Object.keys(a);
  if (ak.length !== Object.keys(b).length) return false;
  return ak.every((k) => a[k] === b[k]);
}

/** Drop the largest drawing sets only when the whole copy would be too big to store. */
export function capForUserstore(blob: Record<string, string>, maxChars = USERSTORE_MAX_CHARS): Record<string, string> {
  const out = { ...blob };
  const size = (): number => JSON.stringify(out).length;
  if (size() <= maxChars) return out;
  const drawings = Object.keys(out)
    .filter((k) => k.includes(':drawings:'))
    .sort((a, b) => out[b]!.length - out[a]!.length);
  for (const key of drawings) {
    if (size() <= maxChars) break;
    delete out[key];
  }
  return out;
}

function remoteBlob(data: Record<string, string>, updatedAt: number): Record<string, unknown> {
  return { ...capForUserstore(data), [UPDATED_AT_FIELD]: updatedAt };
}

async function pushLocal(updatedAt: number): Promise<void> {
  if (!remote) return;
  const at = updatedAt > 0 ? updatedAt : Date.now();
  await remote.set(USER_STORE_KEY, remoteBlob(localState(), at));
  writeLocalUpdated(at);
}

/**
 * Copy the user store into localStorage. localStorage is the cache the chart reads.
 * Returns true when a value the running page may already have read changed.
 */
function cacheStoredState(entries: Record<string, string>): boolean {
  let changed = false;
  mirroring = true;
  try {
    const prefix = account ? 'opencharts:' + account + ':' : '';
    for (const [key, value] of Object.entries(entries)) {
      const scoped = scopedStorageKey(key);
      if (localStorage.getItem(scoped) !== value) changed = true;
      localStorage.setItem(scoped, value);
      if (!key.includes(':drawings:')) {
        if (localStorage.getItem(key) !== value) changed = true;
        localStorage.setItem(key, value);
      }
    }
    // Keys deleted on another device disappear here too.
    const drop: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || otherAccountKey(key)) continue;
      let logical = key;
      if (prefix && key.startsWith(prefix)) logical = 'opencharts:' + key.slice(prefix.length);
      else if (prefix && key.includes(':drawings:')) continue;
      if (!persistable(logical)) continue;
      if (!(logical in entries)) drop.push(key);
    }
    for (const key of drop) {
      localStorage.removeItem(key);
      changed = true;
    }
  } finally {
    mirroring = false;
  }
  return changed;
}

function takeReloadOnce(): boolean {
  try {
    if (sessionStorage.getItem(RELOAD_FLAG) === '1') return false;
    sessionStorage.setItem(RELOAD_FLAG, '1');
    return true;
  } catch {
    return false;
  }
}

/**
 * The Xaman user store keeps drawings and settings across phones and cleared caches.
 * localStorage stays the cache the chart reads.
 * - user store empty, device has data: the device copy seeds the user store.
 * - user store has data, device copy not newer: the user store copy is restored.
 * - both differ: the newer updatedAt wins, so newer edits are never wiped by an older copy.
 * - device changed data before the store was read: the device copy wins and is pushed.
 */
export async function hydrateXappState(address: string, store: UserStore): Promise<void> {
  setAccountScope(address);
  remote = store;
  installMirror();
  installFlushHooks();
  let restored = false;
  try {
    const saved = storedState(await store.get(USER_STORE_KEY));
    const local = localState();
    const localHas = Object.keys(local).length > 0;
    const localAt = readLocalUpdated();
    if (!saved) {
      if (localHas) await pushLocal(localAt || Date.now());
    } else if (!localHas) {
      restored = cacheStoredState(saved.data);
      writeLocalUpdated(saved.updatedAt || Date.now());
    } else if (sameState(local, saved.data)) {
      if (saved.updatedAt > localAt) writeLocalUpdated(saved.updatedAt);
      else if (!saved.updatedAt || localAt > saved.updatedAt) await pushLocal(localAt || Date.now());
    } else if (dirtyBeforeHydrate || (localAt > 0 && localAt > saved.updatedAt)) {
      await pushLocal(Math.max(localAt, Date.now()));
    } else {
      restored = cacheStoredState(saved.data);
      writeLocalUpdated(saved.updatedAt || Date.now());
    }
  } catch {
    mirroring = false;
    /* localStorage remains the fallback */
  }
  hydrated = true;
  dirtyBeforeHydrate = false;
  if (typeof document !== 'undefined') {
    document.dispatchEvent(new CustomEvent('opencharts:xapp-hydrated', { detail: { restored } }));
  }
  // Pair, interval, indicators and chart type are read at startup; one quiet reload brings them back.
  if (restored && typeof window !== 'undefined' && typeof location !== 'undefined' && takeReloadOnce()) {
    try {
      location.reload();
    } catch {
      /* ignore */
    }
  }
}

export function queueXappStateSave(): void {
  if (!remote || !account || !hydrated) return;
  dirty = true;
  if (typeof window === 'undefined') return;
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    void flushXappStateSave();
  }, USERSTORE_SAVE_DELAY_MS);
}

/** Write pending changes now (page hidden or closed). Errors stay silent; localStorage keeps the data. */
export async function flushXappStateSave(): Promise<void> {
  if (typeof window !== 'undefined') window.clearTimeout(saveTimer);
  if (!remote || !account || !hydrated || !dirty) return;
  dirty = false;
  try {
    const at = readLocalUpdated() || Date.now();
    await remote.set(USER_STORE_KEY, remoteBlob(localState(), at));
  } catch {
    dirty = true;
  }
}
