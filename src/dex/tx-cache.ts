// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/** Bump when the parsed transaction shape changes so old IndexedDB rows are ignored. */
export const PNL_CACHE_VERSION = 1;

const DB_NAME = 'opencharts-pnl';
const STORE = 'accounts';

export interface CachedTxRef {
  hash: string;
  ledgerIndex: number;
}

export interface HistoryCache<T> {
  version: number;
  address: string;
  ledgerMin: number | null;
  ledgerMax: number | null;
  historyComplete: boolean;
  txs: T[];
  savedAt: number;
}

export interface TxCacheStore<T> {
  get(address: string): Promise<HistoryCache<T> | null>;
  put(address: string, entry: HistoryCache<T>): Promise<void>;
}

export interface HistoryPlan {
  newer: { ledgerMin: number; ledgerMax: number; forward: true } | null;
  older: { ledgerMin: number; ledgerMax: number; forward: false } | null;
}

/**
 * Merge parsed transactions by hash. Ledger bounds are the min and max ledger
 * actually stored. `historyComplete` stays false until a backward walk finishes.
 */
export function mergeHistory<T extends CachedTxRef>(
  prev: HistoryCache<T> | null,
  address: string,
  incoming: readonly T[],
  patch?: { historyComplete?: boolean; savedAt?: number },
): HistoryCache<T> {
  const map = new Map<string, T>();
  for (const tx of prev?.txs ?? []) {
    if (tx.hash) map.set(tx.hash, tx);
  }
  for (const tx of incoming) {
    if (tx.hash) map.set(tx.hash, tx);
  }
  const txs = [...map.values()].sort((a, b) => a.ledgerIndex - b.ledgerIndex || a.hash.localeCompare(b.hash));
  return {
    version: PNL_CACHE_VERSION,
    address,
    ledgerMin: txs.length ? txs[0]!.ledgerIndex : null,
    ledgerMax: txs.length ? txs[txs.length - 1]!.ledgerIndex : null,
    historyComplete: patch?.historyComplete ?? prev?.historyComplete ?? false,
    txs,
    savedAt: patch?.savedAt ?? prev?.savedAt ?? 0,
  };
}

/**
 * What to ask account_tx for.
 * Newer walks start at the highest stored ledger (inclusive) so a partial
 * boundary ledger is refetched and deduped. Older walks end at the lowest
 * stored ledger for the same reason. A finished history only asks for newer.
 */
export function planHistoryFetch(cache: Pick<HistoryCache<unknown>, 'ledgerMin' | 'ledgerMax' | 'historyComplete'> | null): HistoryPlan {
  if (!cache || (cache.ledgerMax == null && !cache.historyComplete)) {
    return { newer: null, older: { ledgerMin: -1, ledgerMax: -1, forward: false } };
  }
  if (cache.historyComplete && cache.ledgerMax == null) {
    return { newer: null, older: { ledgerMin: -1, ledgerMax: -1, forward: false } };
  }
  const newer = { ledgerMin: cache.ledgerMax ?? -1, ledgerMax: -1, forward: true as const };
  if (cache.historyComplete) return { newer, older: null };
  return {
    newer,
    older: { ledgerMin: -1, ledgerMax: cache.ledgerMin ?? -1, forward: false },
  };
}

export type PnlLedger = 'xrpl' | 'xahau';

/**
 * IndexedDB key for one account on one ledger. The same r-address exists on XRPL
 * and Xahau, so the key carries the ledger. XRPL keeps the bare address so rows
 * saved before ledgers were separated stay valid; Xahau always gets its own key.
 */
export function txCacheKey(address: string, ledger: PnlLedger = 'xrpl'): string {
  return ledger === 'xahau' ? 'xahau:' + address : address;
}

/** View of a cache whose keys are prefixed with the ledger. */
export function ledgerTxCache<T>(inner: TxCacheStore<T>, ledger: PnlLedger): TxCacheStore<T> {
  return {
    get: (address) => inner.get(txCacheKey(address, ledger)),
    put: (address, entry) => inner.put(txCacheKey(address, ledger), entry),
  };
}

export function memoryTxCache<T>(): TxCacheStore<T> {
  const map = new Map<string, HistoryCache<T>>();
  return {
    async get(address) {
      return map.get(address) ?? null;
    },
    async put(address, entry) {
      map.set(address, entry);
    },
  };
}

interface IdbOpen {
  open(name: string, version: number): IDBOpenDBRequest;
}

function openDb(factory: IdbOpen): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      req = factory.open(DB_NAME, 1);
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

function withStore<T>(db: IDBDatabase, mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = fn(tx.objectStore(STORE));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
  });
}

/** Parsed-transaction cache. Falls back to memory when IndexedDB is missing. */
export function indexedDbTxCache<T>(factory?: IdbOpen | null): TxCacheStore<T> {
  const idb = factory === undefined ? (typeof indexedDB === 'undefined' ? null : indexedDB) : factory;
  if (!idb) return memoryTxCache<T>();
  let opening: Promise<IDBDatabase> | null = null;
  const db = () => {
    opening ??= openDb(idb);
    return opening;
  };
  return {
    async get(address) {
      const database = await db();
      const row = await withStore<HistoryCache<T> | undefined>(database, 'readonly', (store) => store.get(address));
      if (!row || row.version !== PNL_CACHE_VERSION || !Array.isArray(row.txs)) return null;
      return row;
    },
    async put(address, entry) {
      const database = await db();
      await withStore(database, 'readwrite', (store) => store.put(entry, address));
    },
  };
}

export function defaultTxCache<T>(): TxCacheStore<T> {
  return indexedDbTxCache<T>();
}
