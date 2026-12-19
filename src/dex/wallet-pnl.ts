// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Read-only Watch Wallet PnL. No keys. History comes from account_tx on a
 * public XRPL node. Cost basis is weighted average cost in XRP; the RLUSD
 * column is that cost times the current RLUSD-per-XRP price.
 */

import { ledgerRpc } from '../sources/ledger-rpc';
import { isWideBook, markFromTouch } from '../sources/book-mark';
import { amountValue, getDexNetwork, loadDexNetworkId, rippleToUnix, type LedgerAmount } from '../sources/dex-networks';
import { CLASSIC_ADDRESS_RE, decodeXrplCurrency, encodeXrplCurrency } from '../sources/ledger-tokens';
import { XAHAU_NODES } from '../config/ledger-nodes';
import { createXrplRpc, iterateAccountTx, type XrplRpc } from './xrpl-nodes';
import { defaultTxCache, ledgerTxCache, mergeHistory, planHistoryFetch, PNL_CACHE_VERSION, type HistoryCache, type PnlLedger, type TxCacheStore } from './tx-cache';

/** Public maker resting on the XRP/RLUSD book. Confirmed on the XRPScan API (active AccountRoot, OfferCreate history). Not a personal wallet. */
export const DEMO_WHALE_WALLET = 'rHW8GSv6qxsdu1cBqnzErLefVfbvSSSB5J';

export const WALLET_TX_CAP = 2000;
const PAGE_LIMIT = 200;
const CACHE_MS = 10 * 60 * 1000;
const CACHE_PREFIX = 'opencharts:wallet-tx:v1:';

const ALPHABET = 'rpshnaf39wBUDNEGHJKLM4PQRST7VWXYZ2bcdeCg65jkm8oFqi1tuvAxyz';

export interface AssetRef {
  currency: string;
  /** Empty for native XRP. */
  issuer: string;
}

export interface TradeFill {
  time: number;
  hash: string;
  asset: AssetRef;
  side: 'buy' | 'sell';
  qty: number;
  counter: AssetRef;
  counterQty: number;
}

export interface TokenPrice {
  /** XRP paid per 1 token. Key is `currency.issuer`. */
  xrpPerToken: Record<string, number>;
  /** Current RLUSD per 1 XRP, used only as a view of the XRP cost. */
  rlusdPerXrp: number;
}

export interface Holding {
  currency: string;
  issuer: string;
  qty: number;
}

export interface ClosedMove {
  time: number;
  label: string;
  pnlXrp: number;
}

export interface AssetRow {
  currency: string;
  issuer: string;
  qty: number;
  avgEntryXrp: number;
  avgEntryRlusd: number;
  priceXrp: number;
  valueXrp: number;
  realizedXrp: number;
  unrealizedXrp: number;
  pnlXrp: number;
  pnlPct: number | null;
}

export interface WalletPnl {
  totalValueXrp: number;
  realizedXrp: number;
  unrealizedXrp: number;
  /** Null when the wallet has no closing sells in the loaded history. */
  winRate: number | null;
  best: ClosedMove[];
  worst: ClosedMove[];
  assets: AssetRow[];
}

export function assetKey(asset: AssetRef): string {
  return asset.issuer ? `${asset.currency}.${asset.issuer}` : asset.currency;
}

function decodeBase58(input: string): Uint8Array | null {
  const index = new Map([...ALPHABET].map((ch, i) => [ch, i]));
  const bytes = [0];
  for (const ch of input) {
    const digit = index.get(ch);
    if (digit === undefined) return null;
    let carry = digit;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i]! * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let zeros = 0;
  for (const ch of input) {
    if (ch === 'r') zeros += 1;
    else break;
  }
  const out = new Uint8Array(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[out.length - 1 - i] = bytes[i]!;
  return out;
}

/** Classic r-address: alphabet, length, and the 4-byte double-SHA256 checksum. */
export async function isClassicAddress(address: string): Promise<boolean> {
  if (!CLASSIC_ADDRESS_RE.test(address)) return false;
  const raw = decodeBase58(address);
  if (!raw || raw.length !== 25 || raw[0] !== 0) return false;
  const payload = raw.subarray(0, 21);
  const check = raw.subarray(21);
  const first = new Uint8Array(await crypto.subtle.digest('SHA-256', payload));
  const second = new Uint8Array(await crypto.subtle.digest('SHA-256', first));
  return second[0] === check[0] && second[1] === check[1] && second[2] === check[2] && second[3] === check[3];
}

interface Leg {
  currency: string;
  issuer: string;
  delta: number;
}

function legsFromMeta(meta: { AffectedNodes?: unknown[] } | undefined, account: string, feeDrops: number, paidFee: boolean): Leg[] {
  const legs: Leg[] = [];
  let xrp = 0;
  let sawXrp = false;
  for (const node of meta?.AffectedNodes ?? []) {
    const wrap = node as Record<string, { LedgerEntryType?: string; FinalFields?: Record<string, unknown>; NewFields?: Record<string, unknown>; PreviousFields?: Record<string, unknown> }>;
    const kind = wrap.ModifiedNode ? 'Modified' : wrap.CreatedNode ? 'Created' : wrap.DeletedNode ? 'Deleted' : '';
    const body = wrap.ModifiedNode ?? wrap.CreatedNode ?? wrap.DeletedNode;
    if (!body || !kind) continue;
    const final = (body.FinalFields ?? body.NewFields ?? {}) as Record<string, unknown>;
    const prev = (body.PreviousFields ?? {}) as Record<string, unknown>;
    if (body.LedgerEntryType === 'AccountRoot' && (final.Account === account || prev.Account === account)) {
      const fin = typeof final.Balance === 'string' ? Number(final.Balance) : kind === 'Deleted' ? 0 : NaN;
      const pre = typeof prev.Balance === 'string' ? Number(prev.Balance) : 0;
      if (Number.isFinite(fin)) {
        xrp += (fin - pre) / 1_000_000;
        sawXrp = true;
      }
      continue;
    }
    if (body.LedgerEntryType !== 'RippleState') continue;
    const high = (final.HighLimit ?? prev.HighLimit ?? {}) as { issuer?: string; currency?: string };
    const low = (final.LowLimit ?? prev.LowLimit ?? {}) as { issuer?: string; currency?: string };
    if (high.issuer !== account && low.issuer !== account) continue;
    const finAmt = amountValue(final.Balance as LedgerAmount, 'XRP');
    const preAmt = prev.Balance != null ? amountValue(prev.Balance as LedgerAmount, 'XRP') : null;
    const fin = kind === 'Deleted' && !finAmt ? 0 : finAmt?.value ?? 0;
    const preV = preAmt?.value ?? 0;
    const deltaLow = fin - preV;
    const currency = decodeXrplCurrency(high.currency || low.currency || '');
    if (low.issuer === account && high.issuer) legs.push({ currency, issuer: high.issuer, delta: deltaLow });
    else if (high.issuer === account && low.issuer) legs.push({ currency, issuer: low.issuer, delta: -deltaLow });
  }
  if (sawXrp && paidFee) xrp += feeDrops / 1_000_000;
  if (sawXrp && Math.abs(xrp) > 1e-8) legs.push({ currency: 'XRP', issuer: '', delta: xrp });
  return legs.filter((leg) => Math.abs(leg.delta) > 1e-10);
}

/** OfferCreate, path Payment, and AMM swaps. A one-sided transfer is not a fill. */
export function fillsFromTransactions(transactions: unknown[], account: string): TradeFill[] {
  const fills: TradeFill[] = [];
  for (const raw of transactions) {
    const wrap = raw as {
      hash?: string;
      tx?: Record<string, unknown>;
      tx_json?: Record<string, unknown>;
      meta?: { TransactionResult?: string; AffectedNodes?: unknown[] };
    };
    const tx = wrap.tx_json ?? wrap.tx ?? {};
    const type = String(tx.TransactionType ?? '');
    if (!/^(OfferCreate|Payment|AMMDeposit|AMMWithdraw|AMMCreate)$/.test(type)) continue;
    if (String(wrap.meta?.TransactionResult ?? 'tesSUCCESS') !== 'tesSUCCESS') continue;
    const date = tx.date;
    if (typeof date !== 'number') continue;
    const fee = typeof tx.Fee === 'string' ? Number(tx.Fee) : 0;
    const legs = legsFromMeta(wrap.meta, account, Number.isFinite(fee) ? fee : 0, tx.Account === account);
    if (legs.length !== 2) continue;
    const pos = legs.find((leg) => leg.delta > 0);
    const neg = legs.find((leg) => leg.delta < 0);
    if (!pos || !neg) continue;
    const token = pos.currency === 'XRP' ? neg : pos;
    const counter = token === pos ? neg : pos;
    const side: 'buy' | 'sell' = token.delta > 0 ? 'buy' : 'sell';
    fills.push({
      time: rippleToUnix(date),
      hash: String(wrap.hash ?? tx.hash ?? ''),
      asset: { currency: token.currency, issuer: token.issuer },
      side,
      qty: Math.abs(token.delta),
      counter: { currency: counter.currency, issuer: counter.issuer },
      counterQty: Math.abs(counter.delta),
    });
  }
  fills.sort((a, b) => a.time - b.time || a.hash.localeCompare(b.hash));
  return fills;
}

function fillXrp(fill: TradeFill, prices: TokenPrice): number | null {
  if (fill.counter.currency === 'XRP' && !fill.counter.issuer) return fill.counterQty;
  const px = prices.xrpPerToken[assetKey(fill.counter)];
  if (px != null && px > 0 && Number.isFinite(px)) return fill.counterQty * px;
  return null;
}

export function computeWalletPnl(fills: TradeFill[], prices: TokenPrice, opts?: { xrpBalance?: number; holdings?: Holding[] }): WalletPnl {
  const byAsset = new Map<string, TradeFill[]>();
  for (const fill of fills) {
    const key = assetKey(fill.asset);
    const list = byAsset.get(key);
    if (list) list.push(fill);
    else byAsset.set(key, [fill]);
  }
  const holdingQty = new Map<string, number>();
  for (const h of opts?.holdings ?? []) {
    if (!(h.qty > 0)) continue;
    holdingQty.set(assetKey({ currency: h.currency, issuer: h.issuer }), h.qty);
  }
  const moves: ClosedMove[] = [];
  const assets: AssetRow[] = [];
  let wins = 0;
  let closes = 0;
  for (const [key, list] of byAsset) {
    let qty = 0;
    let cost = 0;
    let realized = 0;
    let bought = 0;
    const asset = list[0]!.asset;
    for (const fill of list) {
      const xrp = fillXrp(fill, prices);
      if (xrp == null) continue;
      if (fill.side === 'buy') {
        qty += fill.qty;
        cost += xrp;
        bought += xrp;
        continue;
      }
      const known = Math.min(fill.qty, qty);
      if (!(known > 0)) continue;
      const avg = cost / qty;
      const proceeds = xrp * (known / fill.qty);
      const basis = avg * known;
      const pnl = proceeds - basis;
      realized += pnl;
      bought += basis;
      closes += 1;
      if (pnl >= 0) wins += 1;
      moves.push({ time: fill.time, label: `Sell ${trimNum(known)} ${asset.currency}`, pnlXrp: pnl });
      qty -= known;
      cost -= basis;
      if (qty <= 1e-10) {
        qty = 0;
        cost = 0;
      }
    }
    const recon = qty;
    const avg = recon > 0 ? cost / recon : 0;
    const live = holdingQty.has(key) ? holdingQty.get(key)! : recon;
    const price = prices.xrpPerToken[key] ?? 0;
    const unrealized = avg > 0 && live > 0 && price > 0 ? (price - avg) * live : 0;
    const value = live > 0 && price > 0 ? live * price : 0;
    const pnl = realized + unrealized;
    const pnlPct = bought > 0 ? (pnl / bought) * 100 : null;
    if (live <= 1e-10 && Math.abs(realized) < 1e-12) continue;
    assets.push({
      currency: asset.currency,
      issuer: asset.issuer,
      qty: live,
      avgEntryXrp: avg,
      avgEntryRlusd: avg * (prices.rlusdPerXrp > 0 ? prices.rlusdPerXrp : 0),
      priceXrp: price,
      valueXrp: value,
      realizedXrp: realized,
      unrealizedXrp: unrealized,
      pnlXrp: pnl,
      pnlPct,
    });
  }
  assets.sort((a, b) => Math.abs(b.pnlXrp) - Math.abs(a.pnlXrp));
  const ranked = [...moves].sort((a, b) => b.pnlXrp - a.pnlXrp);
  const xrp = Number.isFinite(opts?.xrpBalance) ? Math.max(0, opts?.xrpBalance ?? 0) : 0;
  return {
    totalValueXrp: xrp + assets.reduce((sum, row) => sum + row.valueXrp, 0),
    realizedXrp: assets.reduce((sum, row) => sum + row.realizedXrp, 0),
    unrealizedXrp: assets.reduce((sum, row) => sum + row.unrealizedXrp, 0),
    winRate: closes > 0 ? wins / closes : null,
    best: ranked.filter((move) => move.pnlXrp > 0).slice(0, 3),
    worst: ranked.filter((move) => move.pnlXrp < 0).slice(-3).reverse(),
    assets,
  };
}

function trimNum(n: number): string {
  return Number(n.toPrecision(6)).toString();
}

export interface ChartMark {
  time: number;
  side: 'buy' | 'sell';
  price: number;
}

function same(a: AssetRef, b: AssetRef): boolean {
  if (a.currency === 'XRP' && b.currency === 'XRP' && !a.issuer && !b.issuer) return true;
  return a.currency === b.currency && a.issuer === b.issuer;
}

/** B/S marks and the average entry of `base` measured in `quote`, from direct swaps of that pair. */
export function pairTrades(fills: TradeFill[], base: AssetRef, quote: AssetRef): { marks: ChartMark[]; avgEntry: number | null } {
  let qty = 0;
  let cost = 0;
  const marks: ChartMark[] = [];
  for (const fill of fills) {
    let side: 'buy' | 'sell' | null = null;
    let quotePerBase = 0;
    if (same(fill.asset, base) && same(fill.counter, quote)) {
      side = fill.side;
      quotePerBase = fill.counterQty / fill.qty;
    } else if (same(fill.asset, quote) && same(fill.counter, base)) {
      side = fill.side === 'buy' ? 'sell' : 'buy';
      quotePerBase = fill.qty / fill.counterQty;
    } else continue;
    if (!(quotePerBase > 0) || !Number.isFinite(quotePerBase)) continue;
    const baseQty = same(fill.asset, base) ? fill.qty : fill.counterQty;
    marks.push({ time: fill.time, side: side!, price: quotePerBase });
    if (side === 'buy') {
      qty += baseQty;
      cost += baseQty * quotePerBase;
    } else if (qty > 0) {
      const known = Math.min(baseQty, qty);
      const avg = cost / qty;
      qty -= known;
      cost -= avg * known;
      if (qty <= 1e-10) {
        qty = 0;
        cost = 0;
      }
    }
  }
  return { marks, avgEntry: qty > 0 ? cost / qty : null };
}

export async function collectAccountTx(
  page: (marker: unknown | undefined) => Promise<{ transactions?: unknown[]; marker?: unknown }>,
  cap = WALLET_TX_CAP,
): Promise<{ txs: unknown[]; capped: boolean }> {
  const txs: unknown[] = [];
  let marker: unknown;
  let capped = false;
  for (let i = 0; i < 40 && txs.length < cap; i++) {
    const res = await page(marker);
    const batch = res.transactions ?? [];
    txs.push(...batch);
    if (!res.marker || batch.length === 0) break;
    marker = res.marker;
    if (txs.length >= cap) capped = true;
  }
  if (txs.length > cap) capped = true;
  return { txs: txs.slice(0, cap), capped };
}

interface CacheEntry {
  at: number;
  txs: unknown[];
  capped: boolean;
}

function walletLedger(): 'xrpl' | 'xahau' {
  return loadDexNetworkId() === 'xahau' ? 'xahau' : 'xrpl';
}

/** Address alone would serve XRPL rows while Xaman is on Xahau. */
function cacheKey(account: string, ledger: 'xrpl' | 'xahau' = walletLedger()): string {
  return `${CACHE_PREFIX}${ledger}:${account}`;
}

async function idbStore(): Promise<IDBObjectStore | null> {
  if (typeof indexedDB === 'undefined') return null;
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 500);
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open('opencharts-wallet', 1);
    } catch {
      clearTimeout(timer);
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('tx')) req.result.createObjectStore('tx');
    };
    req.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    req.onsuccess = () => {
      clearTimeout(timer);
      try {
        const db = req.result;
        const tx = db.transaction('tx', 'readwrite');
        resolve(tx.objectStore('tx'));
        tx.oncomplete = () => db.close();
        tx.onerror = () => db.close();
      } catch {
        resolve(null);
      }
    };
  });
}

async function readCache(account: string, ledger: 'xrpl' | 'xahau'): Promise<CacheEntry | null> {
  try {
    const raw = localStorage.getItem(cacheKey(account, ledger));
    if (raw) {
      const parsed = JSON.parse(raw) as CacheEntry;
      if (parsed && Array.isArray(parsed.txs) && Date.now() - parsed.at < CACHE_MS) return parsed;
    }
  } catch {
    /* private mode */
  }
  if (typeof indexedDB === 'undefined') return null;
  const entry = await new Promise<CacheEntry | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), 500);
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open('opencharts-wallet', 1);
    } catch {
      clearTimeout(timer);
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('tx')) req.result.createObjectStore('tx');
    };
    req.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    req.onsuccess = () => {
      try {
        const db = req.result;
        const tx = db.transaction('tx', 'readonly');
        const get = tx.objectStore('tx').get(cacheKey(account, ledger));
        get.onsuccess = () => {
          clearTimeout(timer);
          resolve((get.result as CacheEntry | undefined) ?? null);
          db.close();
        };
        get.onerror = () => {
          clearTimeout(timer);
          resolve(null);
          db.close();
        };
      } catch {
        clearTimeout(timer);
        resolve(null);
      }
    };
  });
  if (!entry || !Array.isArray(entry.txs) || Date.now() - entry.at >= CACHE_MS) return null;
  return entry;
}

async function writeCache(account: string, ledger: 'xrpl' | 'xahau', entry: CacheEntry): Promise<void> {
  const key = cacheKey(account, ledger);
  try {
    localStorage.setItem(key, JSON.stringify(entry));
  } catch {
    /* quota */
  }
  const store = await idbStore();
  if (!store) return;
  try {
    store.put(entry, key);
  } catch {
    /* ignore */
  }
}

export async function loadWalletTransactions(account: string): Promise<{ txs: unknown[]; capped: boolean; cached: boolean }> {
  const ledger = walletLedger();
  const hit = await readCache(account, ledger);
  if (hit) return { txs: hit.txs, capped: hit.capped, cached: true };
  const network = getDexNetwork(ledger);
  if (!network) throw new Error('Ledger network unavailable');
  const { txs, capped } = await collectAccountTx(async (marker) => {
    const params: Record<string, unknown> = {
      account,
      limit: PAGE_LIMIT,
      ledger_index_min: -1,
      ledger_index_max: -1,
      forward: false,
      binary: false,
    };
    if (marker) params.marker = marker;
    return ledgerRpc<{ transactions?: unknown[]; marker?: unknown }>(network, 'account_tx', params);
  });
  await writeCache(account, ledger, { at: Date.now(), txs, capped });
  return { txs, capped, cached: false };
}

/**
 * On-chain wallet PnL.
 *
 * AccountRoot.Balance still includes XRP that is sitting in open offers (the
 * reserve is a spending limit, not a second balance). A fill moves the filled
 * amount in the balance lines; the Offer node is only the resting remainder.
 * Legs are therefore the account's balance changes, with the network fee added
 * back so the fill price is not the fee. The fee is applied afterwards: added
 * to the cost of assets bought in that transaction, subtracted from sell
 * proceeds, or booked as a realized loss when the transaction did not trade.
 *
 * Weighted average cost. Profit is only a conversion: an OfferCreate fill, an
 * AMM swap, or a payment where this account gives one asset and receives
 * another. A plain transfer (tokens or XRP moving one way, no conversion) is
 * not a gain or a loss. Tokens that arrive that way keep a separate quantity
 * so a later sale does not book their proceeds, and the amount still held is
 * not marked as profit. A token that leaves without anything coming in is a
 * transfer, not a sale. USD is RLUSD per XRP from on-ledger prints near
 * the transaction's ledger; anything farther than {@link NEAR_LEDGERS} is marked
 * estimated.
 */

export const RLUSD_ISSUER = 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De';
export const RLUSD_AMM_ACCOUNT = 'rhWTXC2m2gGGA9WozUaoMm6kLAVPb1tcS3';
export const NEAR_LEDGERS = 800;

const EPS = 1e-9;
const FIRST_PAGE_LIMIT = 80;
const HISTORY_PAGE_LIMIT = 200;
const FIRST_PAGE_TIMEOUT_MS = 1_800;
const PAGE_TIMEOUT_MS = 8_000;
const RLUSD_HEX = '524C555344000000000000000000000000000000';

export interface RlusdSample {
  ledgerIndex: number;
  /** RLUSD paid for 1 XRP. */
  rlusdPerXrp: number;
  estimated?: boolean;
}

export interface ParsedWalletTx {
  hash: string;
  ledgerIndex: number;
  time: number;
  type: string;
  result: string;
  paidFee: boolean;
  feeDrops: number;
  /** Balance changes for `wallet`, fee excluded. Positive means the wallet received. */
  legs: Leg[];
  delivered: { currency: string; issuer: string; value: number } | null;
}

export interface PnlTrade {
  hash: string;
  time: number;
  ledgerIndex: number;
  currency: string;
  issuer: string;
  side: 'sell';
  qty: number;
  proceedsXrp: number;
  basisXrp: number;
  pnlXrp: number;
  pnlUsd: number | null;
  /** True when the XRP value or the RLUSD rate was not a near on-ledger print. */
  usdEstimated: boolean;
  feeXrp: number;
  /** Sold more than the tracked lots. The extra quantity has zero basis. */
  missingBasis: boolean;
}

export interface PnlTokenRow {
  currency: string;
  issuer: string;
  bought: number;
  sold: number;
  /** XRP per token. Null when nothing was bought. */
  avgBuy: number | null;
  /** XRP per token, net of the sell fee. Null when nothing was sold. */
  avgSell: number | null;
  remaining: number;
  realizedXrp: number;
  unrealizedXrp: number;
  realizedUsd: number | null;
  unrealizedUsd: number | null;
  roiPct: number | null;
  /** Quantity still on hand that has a cost basis. Gifts are not included. */
  basisQty: number;
  /** Native per unit of `basisQty`. Null when none of the holding has a cost. */
  basisPerUnit: number | null;
  /** Quantity still on hand that arrived with no cost. */
  giftQty: number;
  /** Quantity a later plain transfer pulled back from the away pool. */
  basisRestored: number;
  flags: Array<'airdrop/transfer'>;
}

export interface PnlTokenRank {
  currency: string;
  issuer: string;
  pnlXrp: number;
  pnlUsd: number | null;
}

export interface PnlReport {
  address: string;
  /** True until account_tx has reached the account's first transaction. */
  partial: boolean;
  historyComplete: boolean;
  /**
   * True only for the last report of a walk, after history and the mark pass.
   * Earlier reports can already have historyComplete while token-to-token
   * legs are still unpriced, so their profit figures are not final.
   */
  settled: boolean;
  realizedXrp: number;
  unrealizedXrp: number;
  totalPnlXrp: number;
  realizedUsd: number | null;
  unrealizedUsd: number | null;
  totalPnlUsd: number | null;
  /** True when any USD figure used a rate that was not near that ledger. */
  usdEstimated: boolean;
  /** Realized losing closes plus network fees that were not part of a fill, as a positive sum. */
  totalLossesXrp: number;
  feesXrp: number;
  /** Winning closes / closes. A close with pnl >= 0 is a win. Null when nothing closed. */
  winRate: number | null;
  /**
   * Gross profit / gross loss. Null when the wallet has no closes and no orphan
   * fees. Infinity when there is profit and no loss. JSON turns Infinity into null.
   */
  profitFactor: number | null;
  bestTrade: PnlTrade | null;
  worstTrade: PnlTrade | null;
  bestToken: PnlTokenRank | null;
  worstToken: PnlTokenRank | null;
  tokens: PnlTokenRow[];
  transactions: number;
  closedTrades: number;
  /** Cumulative realized PnL after each close or fee. The last point adds current unrealized. */
  curve: PnlCurvePoint[];
}

export interface PnlCurvePoint {
  time: number;
  pnlXrp: number;
}

export type PnlRange = '7d' | '30d' | '90d' | 'all';

/** Running total of realized closes and orphan fees, then current unrealized on the last point. */
export function cumulativePnl(
  trades: readonly { time: number; pnlXrp: number }[],
  fees: readonly { time: number; xrp: number }[],
  unrealizedXrp: number,
  nowSec: number,
): PnlCurvePoint[] {
  const events = [
    ...trades.map((trade) => ({ time: trade.time, delta: trade.pnlXrp })),
    ...fees.map((fee) => ({ time: fee.time, delta: -fee.xrp })),
  ].filter((event) => event.time > 0 && Number.isFinite(event.delta));
  events.sort((a, b) => a.time - b.time);
  const points: PnlCurvePoint[] = [];
  let sum = 0;
  const start = events[0] ? events[0].time - 1 : nowSec;
  points.push({ time: start, pnlXrp: 0 });
  for (const event of events) {
    sum += event.delta;
    const last = points[points.length - 1]!;
    if (last.time === event.time) last.pnlXrp = sum;
    else points.push({ time: event.time, pnlXrp: sum });
  }
  const end = Math.max(nowSec, points[points.length - 1]?.time ?? nowSec);
  const last = points[points.length - 1]!;
  if (last.time === end) last.pnlXrp = sum + unrealizedXrp;
  else points.push({ time: end, pnlXrp: sum + unrealizedXrp });
  return points;
}

/** Change during the window. The value just before the window is the baseline. */
export function slicePnlCurve(points: readonly PnlCurvePoint[], range: PnlRange, nowSec: number): PnlCurvePoint[] {
  if (range === 'all' || !points.length) return points.map((point) => ({ ...point }));
  const days = range === '7d' ? 7 : range === '30d' ? 30 : 90;
  const from = nowSec - days * 86_400;
  let base = 0;
  for (const point of points) {
    if (point.time < from) base = point.pnlXrp;
    else break;
  }
  const shown = points.filter((point) => point.time >= from).map((point) => ({ time: point.time, pnlXrp: point.pnlXrp - base }));
  if (!shown.length || shown[0]!.time > from) shown.unshift({ time: from, pnlXrp: 0 });
  return shown;
}

export interface CostLot {
  currency: string;
  issuer: string;
  basisQty: number;
  basisPerUnit: number | null;
  giftQty: number;
}

export interface LimitSell {
  gives: { currency: string; issuer: string; value: number };
  receives: { currency: string; issuer: string; value: number };
}

export interface LimitSellLine {
  currency: string;
  issuer: string;
  /** Offer size filled, capped by the trust-line balance. */
  filledQty: number;
  /** Filled quantity that had a cost basis. */
  basisFilled: number;
  /** Native profit if those sells filled. Gifts contribute nothing. */
  profit: number;
}

function lotKey(currency: string, issuer: string): string {
  return `${currency}.${issuer}`;
}

function isNativeAsset(currency: string, issuer: string, native: string): boolean {
  return !issuer && currency === native;
}

/**
 * Profit open limit sells would book if they filled at their limit.
 * Best price first, and never more than the trust-line balance.
 * Gift quantity is consumed first. It cost nothing, so its proceeds are all profit.
 * Buys (the account gives the native asset) add nothing.
 */
export function limitSellProfit(input: {
  native: string;
  offers: readonly LimitSell[];
  balances: readonly { currency: string; issuer: string; qty: number }[];
  lots: readonly CostLot[];
  priceOf: (currency: string, issuer: string) => number | null;
}): { profit: number; lines: LimitSellLine[] } {
  type Piece = { qty: number; perUnit: number };
  const grouped = new Map<string, { currency: string; issuer: string; pieces: Piece[] }>();
  for (const offer of input.offers) {
    const gives = offer.gives;
    const receives = offer.receives;
    if (!(gives.value > EPS) || !(receives.value > EPS)) continue;
    if (isNativeAsset(gives.currency, gives.issuer, input.native)) continue;
    let receivedNative: number | null = null;
    if (isNativeAsset(receives.currency, receives.issuer, input.native)) receivedNative = receives.value;
    else {
      const px = input.priceOf(receives.currency, receives.issuer);
      if (px == null || !Number.isFinite(px) || px < 0) continue;
      receivedNative = receives.value * px;
    }
    const perUnit = receivedNative / gives.value;
    if (!Number.isFinite(perUnit)) continue;
    const id = lotKey(gives.currency, gives.issuer);
    const row = grouped.get(id) ?? { currency: gives.currency, issuer: gives.issuer, pieces: [] };
    row.pieces.push({ qty: gives.value, perUnit });
    grouped.set(id, row);
  }
  const lines: LimitSellLine[] = [];
  let profit = 0;
  for (const row of grouped.values()) {
    const balance = input.balances.find((item) => item.currency === row.currency && item.issuer === row.issuer)?.qty ?? 0;
    const cap = Math.max(0, balance);
    const lot = input.lots.find((item) => item.currency === row.currency && item.issuer === row.issuer);
    let giftLeft = Math.max(0, lot?.giftQty ?? 0);
    let basisLeft = Math.max(0, lot?.basisQty ?? 0);
    const avg = lot?.basisPerUnit;
    const hasBasis = avg != null && Number.isFinite(avg);
    row.pieces.sort((a, b) => b.perUnit - a.perUnit);
    let filled = 0;
    let basisFilled = 0;
    let lineProfit = 0;
    for (const piece of row.pieces) {
      let room = cap - filled;
      if (!(room > EPS)) break;
      let take = Math.min(piece.qty, room);
      const giftTake = Math.min(take, giftLeft);
      giftLeft -= giftTake;
      take -= giftTake;
      filled += giftTake;
      room -= giftTake;
      lineProfit += piece.perUnit * giftTake;
      if (take > EPS && hasBasis && basisLeft > EPS) {
        const basisTake = Math.min(take, basisLeft, room);
        if (basisTake > EPS) {
          lineProfit += (piece.perUnit - avg) * basisTake;
          basisLeft -= basisTake;
          basisFilled += basisTake;
          filled += basisTake;
          take -= basisTake;
        }
      }
      const leftover = Math.min(Math.max(0, take), Math.max(0, cap - filled));
      filled += leftover;
    }
    if (filled > EPS) {
      lines.push({ currency: row.currency, issuer: row.issuer, filledQty: filled, basisFilled, profit: lineProfit });
      profit += lineProfit;
    }
  }
  lines.sort((a, b) => Math.abs(b.profit) - Math.abs(a.profit) || a.currency.localeCompare(b.currency));
  return { profit, lines };
}

/** (live price − average cost) × the trust-line quantity that has a cost basis. */
export function unrealizedFromHoldings(input: {
  balances: readonly { currency: string; issuer: string; qty: number }[];
  lots: readonly CostLot[];
  priceOf: (currency: string, issuer: string) => number | null;
}): number {
  let sum = 0;
  for (const line of input.balances) {
    if (!(line.qty > EPS)) continue;
    const lot = input.lots.find((item) => item.currency === line.currency && item.issuer === line.issuer);
    if (!lot) continue;
    const px = input.priceOf(line.currency, line.issuer);
    if (px == null || !Number.isFinite(px) || px < 0) continue;
    // Given tokens cost nothing, so their whole value is profit. The rest is marked against the average cost.
    const gift = Math.min(line.qty, Math.max(0, lot.giftQty));
    sum += px * gift;
    if (lot.basisQty > EPS && lot.basisPerUnit != null && Number.isFinite(lot.basisPerUnit)) {
      sum += (px - lot.basisPerUnit) * Math.min(Math.max(0, line.qty - gift), lot.basisQty);
    }
  }
  return sum;
}

export interface PnlProgress {
  address: string;
  phase: 'cache' | 'newer' | 'history' | 'prices' | 'done';
  pages: number;
  transactions: number;
  ledgerMin: number | null;
  ledgerMax: number | null;
  historyComplete: boolean;
  cached: boolean;
}

export interface ComputePnlInput {
  address: string;
  txs: readonly ParsedWalletTx[];
  /** Current XRP paid per 1 token. Key is `assetKey`. */
  marks?: Record<string, number>;
  /** Live balances. When set, remaining and unrealized use these quantities. */
  balances?: Holding[];
  samples?: readonly RlusdSample[];
  /** Live RLUSD per XRP. Unrealized USD uses this mark. */
  currentRlusdPerXrp?: number;
  currentLedger?: number;
  nearLedgers?: number;
  /** Defaults to true so a direct compute is a finished history. */
  historyComplete?: boolean;
  /** Defaults to false. A stream sets this only on its last report. */
  settled?: boolean;
}

export interface PnlStreamOptions {
  cache?: TxCacheStore<ParsedWalletTx>;
  rpc?: XrplRpc;
  /** Ledger whose history is read. Default XRPL. Xahau uses Xahau nodes and its own cache rows. */
  network?: PnlLedger;
  signal?: AbortSignal;
  marks?: Record<string, number>;
  /** Same shape the existing panel already builds. */
  prices?: TokenPrice;
  balances?: Holding[];
  samples?: RlusdSample[];
  currentRlusdPerXrp?: number;
  currentLedger?: number;
  nearLedgers?: number;
  pageLimit?: number;
  firstPageLimit?: number;
  /** Fetch books, the RLUSD AMM, and account_lines. Default true. */
  discover?: boolean;
  maxRateSamples?: number;
}

export interface PnlSubscribeOptions extends PnlStreamOptions {
  onError?: (error: Error) => void;
  /** Browser default is a module worker. Tests use inline. */
  mode?: 'worker' | 'inline';
}

function isXrp(leg: { currency: string; issuer: string }): boolean {
  return leg.currency === 'XRP' && !leg.issuer;
}

function isRlusd(leg: { currency: string; issuer: string }): boolean {
  return leg.currency === 'RLUSD' && leg.issuer === RLUSD_ISSUER;
}

function collapseLegs(legs: Leg[]): Leg[] {
  const map = new Map<string, Leg>();
  for (const leg of legs) {
    const key = assetKey(leg);
    const prev = map.get(key);
    if (prev) prev.delta += leg.delta;
    else map.set(key, { currency: leg.currency, issuer: leg.issuer, delta: leg.delta });
  }
  return [...map.values()].filter((leg) => Math.abs(leg.delta) > 1e-10);
}

function readDelivered(meta: { delivered_amount?: unknown; DeliveredAmount?: unknown }): { currency: string; issuer: string; value: number } | null {
  const raw = meta.delivered_amount ?? meta.DeliveredAmount;
  if (raw == null) return null;
  const amt = amountValue(raw as LedgerAmount, 'XRP');
  if (!amt || !(amt.value > 0)) return null;
  return { currency: decodeXrplCurrency(amt.currency), issuer: amt.issuer ?? '', value: amt.value };
}

/** Payments credit delivered_amount when the balance line was not in the metadata. */
export function parseWalletTx(raw: unknown, wallet: string): ParsedWalletTx | null {
  if (!raw || typeof raw !== 'object') return null;
  const wrap = raw as Record<string, unknown>;
  const tx = (wrap.tx_json ?? wrap.tx ?? {}) as Record<string, unknown>;
  const meta = (wrap.meta ?? wrap.metaData ?? {}) as {
    TransactionResult?: string;
    AffectedNodes?: unknown[];
    delivered_amount?: unknown;
    DeliveredAmount?: unknown;
  };
  const hash = String(wrap.hash ?? tx.hash ?? '');
  if (!hash) return null;
  const ledgerRaw = Number(wrap.ledger_index ?? tx.ledger_index ?? tx.inLedger ?? 0);
  const ledgerIndex = Number.isFinite(ledgerRaw) ? ledgerRaw : 0;
  const time = typeof tx.date === 'number' ? rippleToUnix(tx.date) : 0;
  const type = String(tx.TransactionType ?? '');
  const result = String(meta.TransactionResult ?? (wrap.validated === false ? 'failed' : 'tesSUCCESS'));
  const feeRaw = typeof tx.Fee === 'string' || typeof tx.Fee === 'number' ? Number(tx.Fee) : 0;
  const feeDrops = Number.isFinite(feeRaw) ? feeRaw : 0;
  const signer = String(tx.Account ?? '');
  const paidFee = signer === wallet;
  const delivered = readDelivered(meta);
  let legs: Leg[] = [];
  if (result === 'tesSUCCESS') {
    legs = collapseLegs(legsFromMeta(meta, wallet, feeDrops, paidFee));
    const destination = String(tx.Destination ?? '');
    const weReceive = destination === wallet;
    if (delivered && weReceive && !legs.some((leg) => leg.currency === delivered.currency && leg.issuer === delivered.issuer && leg.delta > 0)) {
      legs = collapseLegs([...legs, { currency: delivered.currency, issuer: delivered.issuer, delta: delivered.value }]);
    }
  }
  return { hash, ledgerIndex, time, type, result, paidFee, feeDrops, legs, delivered };
}

export function samplesFromTrades(txs: readonly ParsedWalletTx[]): RlusdSample[] {
  const out: RlusdSample[] = [];
  for (const tx of txs) {
    const xrp = tx.legs.find((leg) => isXrp(leg));
    const rlusd = tx.legs.find((leg) => isRlusd(leg));
    if (!xrp || !rlusd || Math.abs(xrp.delta) < 1e-8) continue;
    const rate = Math.abs(rlusd.delta / xrp.delta);
    if (rate > 0 && Number.isFinite(rate)) out.push({ ledgerIndex: tx.ledgerIndex, rlusdPerXrp: rate });
  }
  return out;
}

export function rlusdRateAt(samples: readonly RlusdSample[], ledgerIndex: number, near = NEAR_LEDGERS): { rlusdPerXrp: number; estimated: boolean } | null {
  let best: RlusdSample | null = null;
  let bestDist = Infinity;
  for (const sample of samples) {
    if (!(sample.rlusdPerXrp > 0) || !Number.isFinite(sample.rlusdPerXrp)) continue;
    const dist = Math.abs(sample.ledgerIndex - ledgerIndex);
    const better = dist < bestDist || (dist === bestDist && Boolean(best?.estimated) && !sample.estimated);
    if (better) {
      best = sample;
      bestDist = dist;
    }
  }
  if (!best) return null;
  return { rlusdPerXrp: best.rlusdPerXrp, estimated: Boolean(best.estimated) || bestDist > near };
}

export function sampleLedgers(min: number, max: number, count: number): number[] {
  if (!(count > 0) || !Number.isFinite(min) || !Number.isFinite(max) || max < min) return [];
  if (count === 1 || min === max) return [Math.round((min + max) / 2)];
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(Math.round(min + (i * (max - min)) / (count - 1)));
  return [...new Set(out)];
}

interface OfferLike {
  TakerGets?: LedgerAmount;
  TakerPays?: LedgerAmount;
  taker_gets_funded?: LedgerAmount;
  taker_pays_funded?: LedgerAmount;
}

function offerSides(offer: OfferLike): { gets: { currency: string; value: number } | null; pays: { currency: string; value: number } | null } {
  const gets = amountValue(offer.taker_gets_funded ?? offer.TakerGets, 'XRP');
  const pays = amountValue(offer.taker_pays_funded ?? offer.TakerPays, 'XRP');
  return {
    gets: gets ? { currency: decodeXrplCurrency(gets.currency), value: gets.value } : null,
    pays: pays ? { currency: decodeXrplCurrency(pays.currency), value: pays.value } : null,
  };
}

/** Best bid/ask mid, in RLUSD per 1 XRP. `payRlusd` is the book where the taker pays RLUSD (gets XRP). */
export function rlusdPerXrpFromOffers(payRlusd: readonly OfferLike[], payXrp: readonly OfferLike[]): number | null {
  let ask: number | null = null;
  for (const offer of payRlusd) {
    const { gets, pays } = offerSides(offer);
    if (!gets || !pays || gets.currency !== 'XRP' || pays.currency !== 'RLUSD' || !(gets.value > 0)) continue;
    const px = pays.value / gets.value;
    // A fully spent offer can still be listed with a funded amount of ~0; it gives a price of 0.
    if (!(px > 0) || !Number.isFinite(px)) continue;
    if (ask == null || px < ask) ask = px;
  }
  let bid: number | null = null;
  for (const offer of payXrp) {
    const { gets, pays } = offerSides(offer);
    if (!gets || !pays || gets.currency !== 'RLUSD' || pays.currency !== 'XRP' || !(pays.value > 0)) continue;
    const px = gets.value / pays.value;
    if (!(px > 0) || !Number.isFinite(px)) continue;
    if (bid == null || px > bid) bid = px;
  }
  if (ask != null && bid != null) return (ask + bid) / 2;
  return ask ?? bid;
}

/** Best bid/ask mid, in quote units per 1 token. The quote defaults to XRP. Both sides make the mid; otherwise the bid, then the ask. */
export function xrpPerTokenFromOffers(payXrp: readonly OfferLike[], payToken: readonly OfferLike[], currency: string, quote = 'XRP'): number | null {
  const { bid, ask } = bookTouchFromOffers(payXrp, payToken, currency, quote);
  if (ask != null && bid != null) return (ask + bid) / 2;
  return bid ?? ask;
}

/** Best bid and best ask, in quote units per 1 token. Spent offers (a price of 0) are skipped. */
export function bookTouchFromOffers(payXrp: readonly OfferLike[], payToken: readonly OfferLike[], currency: string, quote = 'XRP'): { bid: number | null; ask: number | null } {
  const code = decodeXrplCurrency(currency);
  const quoteCode = decodeXrplCurrency(quote);
  let ask: number | null = null;
  for (const offer of payXrp) {
    const { gets, pays } = offerSides(offer);
    if (!gets || !pays || decodeXrplCurrency(gets.currency) !== code || pays.currency !== quoteCode || !(gets.value > 0)) continue;
    const px = pays.value / gets.value;
    // A fully spent offer can still be listed with a funded amount of ~0; it gives a price of 0.
    if (!(px > 0) || !Number.isFinite(px)) continue;
    if (ask == null || px < ask) ask = px;
  }
  let bid: number | null = null;
  for (const offer of payToken) {
    const { gets, pays } = offerSides(offer);
    if (!gets || !pays || gets.currency !== quoteCode || decodeXrplCurrency(pays.currency) !== code || !(pays.value > 0)) continue;
    const px = gets.value / pays.value;
    if (!(px > 0) || !Number.isFinite(px)) continue;
    if (bid == null || px > bid) bid = px;
  }
  return { bid, ask };
}

export { markFromTouch, WIDE_SPREAD } from '../sources/book-mark';

/** Spot RLUSD/XRP from an AMM transaction's final reserves. */
export function rlusdPerXrpFromAmmTx(raw: unknown, ammAccount = RLUSD_AMM_ACCOUNT): { ledgerIndex: number; rlusdPerXrp: number } | null {
  if (!raw || typeof raw !== 'object') return null;
  const wrap = raw as Record<string, unknown>;
  const tx = (wrap.tx_json ?? wrap.tx ?? {}) as Record<string, unknown>;
  const meta = (wrap.meta ?? wrap.metaData ?? {}) as { AffectedNodes?: unknown[] };
  const ledgerRaw = Number(wrap.ledger_index ?? tx.ledger_index ?? tx.inLedger);
  if (!Number.isFinite(ledgerRaw)) return null;
  let xrp: number | null = null;
  let rlusd: number | null = null;
  for (const node of meta.AffectedNodes ?? []) {
    const wrapNode = node as Record<string, { LedgerEntryType?: string; FinalFields?: Record<string, unknown>; NewFields?: Record<string, unknown>; PreviousFields?: Record<string, unknown> }>;
    if (wrapNode.DeletedNode) continue;
    const body = wrapNode.ModifiedNode ?? wrapNode.CreatedNode;
    if (!body) continue;
    const final = (body.FinalFields ?? body.NewFields ?? {}) as Record<string, unknown>;
    const prev = (body.PreviousFields ?? {}) as Record<string, unknown>;
    if (body.LedgerEntryType === 'AccountRoot' && (final.Account === ammAccount || prev.Account === ammAccount) && typeof final.Balance === 'string') {
      xrp = Number(final.Balance) / 1_000_000;
    }
    if (body.LedgerEntryType !== 'RippleState') continue;
    const high = (final.HighLimit ?? prev.HighLimit ?? {}) as { issuer?: string; currency?: string };
    const low = (final.LowLimit ?? prev.LowLimit ?? {}) as { issuer?: string };
    if (high.issuer !== ammAccount && low.issuer !== ammAccount) continue;
    const bal = amountValue(final.Balance as LedgerAmount, 'XRP');
    if (!bal || decodeXrplCurrency(high.currency || bal.currency) !== 'RLUSD') continue;
    const holding = low.issuer === ammAccount ? bal.value : -bal.value;
    if (holding > 0) rlusd = holding;
  }
  if (xrp == null || rlusd == null || !(xrp > 0)) return null;
  return { ledgerIndex: ledgerRaw, rlusdPerXrp: rlusd / xrp };
}

interface TokenBook {
  currency: string;
  issuer: string;
  qty: number;
  cost: number;
  bought: number;
  boughtXrp: number;
  sold: number;
  soldXrp: number;
  airdrop: number;
  /** Quantity still held that arrived in a one-way transfer. Not a cost basis. */
  gift: number;
  /** Cost-basis quantity sent out by a plain transfer and not yet received back. */
  awayQty: number;
  awayCost: number;
  /** Quantity restored from the away pool by a later plain transfer. */
  restored: number;
  realized: number;
  estimatedBasis: boolean;
  flags: Set<'airdrop/transfer'>;
}

interface CostAdd {
  token: TokenBook;
  xrp: number;
}

interface OrphanFee {
  xrp: number;
  ledgerIndex: number;
  time: number;
  hash: string;
}

interface Engine {
  tokens: Map<string, TokenBook>;
  trades: PnlTrade[];
  orphans: OrphanFee[];
  feesXrp: number;
}

function blankToken(currency: string, issuer: string): TokenBook {
  return {
    currency,
    issuer,
    qty: 0,
    cost: 0,
    bought: 0,
    boughtXrp: 0,
    sold: 0,
    soldXrp: 0,
    airdrop: 0,
    gift: 0,
    awayQty: 0,
    awayCost: 0,
    restored: 0,
    realized: 0,
    estimatedBasis: false,
    flags: new Set(),
  };
}

function tokenOf(engine: Engine, currency: string, issuer: string): TokenBook {
  const key = assetKey({ currency, issuer });
  const found = engine.tokens.get(key);
  if (found) return found;
  const created = blankToken(currency, issuer);
  engine.tokens.set(key, created);
  return created;
}

function snap(token: TokenBook): void {
  if (token.qty <= EPS) {
    token.qty = 0;
    token.cost = 0;
    token.gift = 0;
    if (token.awayQty <= EPS) token.estimatedBasis = false;
  } else {
    if (token.gift > token.qty) token.gift = token.qty;
    if (token.gift < 0) token.gift = 0;
    if (Math.abs(token.cost) < EPS) token.cost = 0;
  }
  if (token.awayQty <= EPS) {
    token.awayQty = 0;
    token.awayCost = 0;
  } else if (Math.abs(token.awayCost) < EPS) token.awayCost = 0;
}

function addPosition(engine: Engine, leg: Leg, costXrp: number, countBuy: boolean, estimated: boolean): CostAdd {
  const token = tokenOf(engine, leg.currency, leg.issuer);
  const qty = Math.abs(leg.delta);
  token.qty += qty;
  token.cost += costXrp;
  if (countBuy) {
    token.bought += qty;
    token.boughtXrp += costXrp;
  }
  if (estimated) token.estimatedBasis = true;
  return { token, xrp: costXrp };
}

function airdrop(engine: Engine, leg: Leg): void {
  const token = tokenOf(engine, leg.currency, leg.issuer);
  const qty = Math.abs(leg.delta);
  token.qty += qty;
  token.gift += qty;
  token.airdrop += qty;
  token.flags.add('airdrop/transfer');
}

/** Drop held quantity with no profit and no away pool. Used when a trade leg cannot be priced. */
function releaseHeld(engine: Engine, leg: Leg): void {
  const token = tokenOf(engine, leg.currency, leg.issuer);
  let qty = Math.abs(leg.delta);
  const giftTake = Math.min(qty, Math.max(0, token.gift));
  token.gift -= giftTake;
  token.qty -= giftTake;
  qty -= giftTake;
  const known = Math.min(qty, Math.max(0, token.qty));
  const avg = token.qty > EPS ? token.cost / token.qty : 0;
  token.qty -= known;
  token.cost -= avg * known;
  snap(token);
}

/** Plain transfer out. Gift quantity leaves with no cost. Cost-basis quantity waits in the away pool. */
function transferOut(engine: Engine, leg: Leg): void {
  const token = tokenOf(engine, leg.currency, leg.issuer);
  let qty = Math.abs(leg.delta);
  const giftTake = Math.min(qty, Math.max(0, token.gift));
  token.gift -= giftTake;
  token.qty -= giftTake;
  qty -= giftTake;
  const known = Math.min(qty, Math.max(0, token.qty));
  const avg = token.qty > EPS ? token.cost / token.qty : 0;
  const moved = avg * known;
  token.qty -= known;
  token.cost -= moved;
  if (known > EPS) {
    token.awayQty += known;
    token.awayCost += moved;
  }
  snap(token);
}

/** Plain transfer in. Refill the away pool first; only the excess is a gift. */
function transferIn(engine: Engine, leg: Leg): void {
  const token = tokenOf(engine, leg.currency, leg.issuer);
  let qty = Math.abs(leg.delta);
  const restore = Math.min(qty, Math.max(0, token.awayQty));
  if (restore > EPS) {
    const avg = token.awayQty > EPS ? token.awayCost / token.awayQty : 0;
    const cost = avg * restore;
    token.awayQty -= restore;
    token.awayCost -= cost;
    token.qty += restore;
    token.cost += cost;
    token.restored += restore;
    qty -= restore;
  }
  if (qty > EPS) airdrop(engine, { currency: leg.currency, issuer: leg.issuer, delta: qty });
  snap(token);
}

function takeBasis(engine: Engine, leg: Leg): { basis: number; estimated: boolean; qty: number } {
  const token = tokenOf(engine, leg.currency, leg.issuer);
  let qty = Math.abs(leg.delta);
  const giftTake = Math.min(qty, Math.max(0, token.gift));
  token.gift -= giftTake;
  token.qty -= giftTake;
  qty -= giftTake;
  const known = Math.min(qty, Math.max(0, token.qty));
  const avg = token.qty > EPS ? token.cost / token.qty : 0;
  const estimated = token.estimatedBasis;
  token.qty -= known;
  token.cost -= avg * known;
  snap(token);
  return { basis: avg * known, estimated, qty: known };
}

function sell(engine: Engine, leg: Leg, proceedsXrp: number, estimated: boolean, tx: ParsedWalletTx): PnlTrade | null {
  const token = tokenOf(engine, leg.currency, leg.issuer);
  const qty = Math.abs(leg.delta);
  if (!(qty > EPS)) return null;
  // Tokens that were given (airdrop, transfer in) are sold first. They cost nothing, so what they fetch is profit.
  const giftTake = Math.min(qty, Math.max(0, token.gift));
  token.gift -= giftTake;
  token.qty -= giftTake;
  const tradeQty = qty - giftTake;
  const known = Math.min(tradeQty, Math.max(0, token.qty));
  const avg = token.qty > EPS ? token.cost / token.qty : 0;
  const basis = avg * known;
  const basisEstimated = estimated || token.estimatedBasis;
  const pnl = proceedsXrp - basis;
  token.realized += pnl;
  token.qty -= known;
  token.cost -= basis;
  token.sold += qty;
  token.soldXrp += proceedsXrp;
  snap(token);
  const trade: PnlTrade = {
    hash: tx.hash,
    time: tx.time,
    ledgerIndex: tx.ledgerIndex,
    currency: leg.currency,
    issuer: leg.issuer,
    side: 'sell',
    qty,
    proceedsXrp,
    basisXrp: basis,
    pnlXrp: pnl,
    pnlUsd: null,
    usdEstimated: basisEstimated,
    feeXrp: 0,
    missingBasis: tradeQty - known > EPS,
  };
  engine.trades.push(trade);
  return trade;
}

function bookSale(trades: PnlTrade[], engine: Engine, leg: Leg, proceedsXrp: number, estimated: boolean, tx: ParsedWalletTx): void {
  const trade = sell(engine, leg, proceedsXrp, estimated, tx);
  if (trade) trades.push(trade);
}

function orphan(engine: Engine, feeXrp: number, tx: ParsedWalletTx): void {
  if (!(feeXrp > 0)) return;
  engine.feesXrp += feeXrp;
  engine.orphans.push({ xrp: feeXrp, ledgerIndex: tx.ledgerIndex, time: tx.time, hash: tx.hash });
}

function payFee(engine: Engine, feeXrp: number, tx: ParsedWalletTx, buys: CostAdd[], trades: PnlTrade[]): void {
  if (!(feeXrp > 0)) return;
  if (buys.length) {
    engine.feesXrp += feeXrp;
    const base = buys.reduce((sum, buy) => sum + Math.max(0, buy.xrp), 0);
    for (const buy of buys) {
      const share = base > EPS ? feeXrp * (Math.max(0, buy.xrp) / base) : feeXrp / buys.length;
      buy.token.cost += share;
      buy.token.boughtXrp += share;
      buy.xrp += share;
    }
    return;
  }
  if (trades.length) {
    engine.feesXrp += feeXrp;
    const base = trades.reduce((sum, trade) => sum + Math.max(0, trade.proceedsXrp), 0);
    for (const trade of trades) {
      const share = base > EPS ? feeXrp * (Math.max(0, trade.proceedsXrp) / base) : feeXrp / trades.length;
      trade.proceedsXrp -= share;
      trade.pnlXrp -= share;
      trade.feeXrp += share;
      const token = tokenOf(engine, trade.currency, trade.issuer);
      token.realized -= share;
      token.soldXrp -= share;
    }
    return;
  }
  orphan(engine, feeXrp, tx);
}

function legValue(leg: Leg, ledger: number, samples: readonly RlusdSample[], marks: Record<string, number>, near: number): { xrp: number; estimated: boolean } | null {
  const qty = Math.abs(leg.delta);
  if (isRlusd(leg)) {
    const rate = rlusdRateAt(samples, ledger, near);
    if (!rate) return null;
    return { xrp: qty / rate.rlusdPerXrp, estimated: rate.estimated };
  }
  const px = marks[assetKey(leg)];
  if (px != null && px > 0 && Number.isFinite(px)) return { xrp: qty * px, estimated: true };
  return null;
}

function valueEither(a: Leg, b: Leg, tx: ParsedWalletTx, samples: readonly RlusdSample[], marks: Record<string, number>, near: number): { xrp: number; estimated: boolean } | null {
  for (const leg of [a, b]) {
    if (!isRlusd(leg)) continue;
    const rate = rlusdRateAt(samples, tx.ledgerIndex, near);
    if (rate) return { xrp: Math.abs(leg.delta) / rate.rlusdPerXrp, estimated: rate.estimated };
  }
  for (const leg of [a, b]) {
    const px = marks[assetKey(leg)];
    if (px != null && px > 0 && Number.isFinite(px)) return { xrp: Math.abs(leg.delta) * px, estimated: true };
  }
  return null;
}

function splitXrp(
  engine: Engine,
  tokens: Leg[],
  total: number,
  tx: ParsedWalletTx,
  samples: readonly RlusdSample[],
  marks: Record<string, number>,
  near: number,
  trades: PnlTrade[],
  buys: CostAdd[],
): void {
  if (!(total > EPS)) {
    for (const leg of tokens) {
      if (leg.delta > 0) transferIn(engine, leg);
      else transferOut(engine, leg);
    }
    return;
  }
  const priced = tokens.map((leg) => ({ leg, val: legValue(leg, tx.ledgerIndex, samples, marks, near) }));
  const known = priced.filter((row) => row.val && row.val.xrp > 0);
  const useWeights = known.length === priced.length;
  const sum = useWeights ? known.reduce((acc, row) => acc + row.val!.xrp, 0) : 0;
  for (const row of priced) {
    const share = useWeights && sum > 0 ? total * (row.val!.xrp / sum) : total / priced.length;
    const estimated = !useWeights || Boolean(row.val?.estimated) || priced.some((item) => item.val?.estimated);
    if (row.leg.delta > 0) buys.push(addPosition(engine, row.leg, share, true, estimated));
    else bookSale(trades, engine, row.leg, share, estimated, tx);
  }
}

function mintOne(
  engine: Engine,
  received: Leg,
  spent: Leg[],
  xrpDelta: number,
  tx: ParsedWalletTx,
  samples: readonly RlusdSample[],
  marks: Record<string, number>,
  near: number,
  trades: PnlTrade[],
  buys: CostAdd[],
): void {
  let cost = Math.max(0, -xrpDelta);
  let estimated = false;
  for (const leg of spent) {
    const val = legValue(leg, tx.ledgerIndex, samples, marks, near);
    if (val) {
      bookSale(trades, engine, leg, val.xrp, val.estimated, tx);
      cost += val.xrp;
      estimated = estimated || val.estimated;
    } else {
      const removed = takeBasis(engine, leg);
      cost += removed.basis;
      estimated = estimated || removed.estimated;
    }
  }
  cost -= Math.max(0, xrpDelta);
  if (cost > EPS) buys.push(addPosition(engine, received, cost, true, estimated));
  else airdrop(engine, received);
}

function burnOne(
  engine: Engine,
  spent: Leg,
  received: Leg[],
  xrpDelta: number,
  tx: ParsedWalletTx,
  samples: readonly RlusdSample[],
  marks: Record<string, number>,
  near: number,
  trades: PnlTrade[],
  buys: CostAdd[],
): void {
  const netCash = xrpDelta;
  const priced: { leg: Leg; val: { xrp: number; estimated: boolean } }[] = [];
  const unpriced: Leg[] = [];
  for (const leg of received) {
    const val = legValue(leg, tx.ledgerIndex, samples, marks, near);
    if (val) priced.push({ leg, val });
    else unpriced.push(leg);
  }
  if (!unpriced.length) {
    let proceeds = Math.max(0, netCash);
    let estimated = false;
    for (const row of priced) {
      proceeds += row.val.xrp;
      estimated = estimated || row.val.estimated;
      buys.push(addPosition(engine, row.leg, row.val.xrp, true, row.val.estimated));
    }
    bookSale(trades, engine, spent, Math.max(0, proceeds), estimated, tx);
    return;
  }
  const removed = takeBasis(engine, spent);
  const basket = Math.max(0, netCash) + priced.reduce((sum, row) => sum + row.val.xrp, 0);
  const estimated = removed.estimated || priced.some((row) => row.val.estimated);
  for (const row of priced) buys.push(addPosition(engine, row.leg, row.val.xrp, true, row.val.estimated));
  const token = tokenOf(engine, spent.currency, spent.issuer);
  if (basket + EPS >= removed.basis) {
    const pnl = basket - removed.basis;
    token.realized += pnl;
    token.sold += removed.qty;
    token.soldXrp += basket;
    const trade: PnlTrade = {
      hash: tx.hash,
      time: tx.time,
      ledgerIndex: tx.ledgerIndex,
      currency: spent.currency,
      issuer: spent.issuer,
      side: 'sell',
      qty: removed.qty,
      proceedsXrp: basket,
      basisXrp: removed.basis,
      pnlXrp: pnl,
      pnlUsd: null,
      usdEstimated: estimated,
      feeXrp: 0,
      missingBasis: Math.abs(spent.delta) - removed.qty > EPS,
    };
    engine.trades.push(trade);
    trades.push(trade);
    for (const leg of unpriced) airdrop(engine, leg);
    return;
  }
  const leftover = removed.basis - basket;
  const qtySum = unpriced.reduce((sum, leg) => sum + Math.abs(leg.delta), 0);
  for (const leg of unpriced) {
    const share = qtySum > EPS ? leftover * (Math.abs(leg.delta) / qtySum) : leftover / unpriced.length;
    buys.push(addPosition(engine, leg, share, true, estimated));
  }
}

function applyTx(engine: Engine, tx: ParsedWalletTx, samples: readonly RlusdSample[], marks: Record<string, number>, near: number): void {
  const legs = collapseLegs(tx.legs);
  const feeXrp = tx.paidFee && tx.feeDrops > 0 ? tx.feeDrops / 1_000_000 : 0;
  const xrpDelta = legs.filter((leg) => isXrp(leg)).reduce((sum, leg) => sum + leg.delta, 0);
  const tokens = legs.filter((leg) => !isXrp(leg));
  const trades: PnlTrade[] = [];
  const buys: CostAdd[] = [];
  if (!tokens.length) {
    orphan(engine, feeXrp, tx);
    return;
  }
  if (tokens.length === 1 && Math.abs(xrpDelta) <= EPS) {
    const leg = tokens[0]!;
    if (leg.delta > 0) transferIn(engine, leg);
    else transferOut(engine, leg);
    orphan(engine, feeXrp, tx);
    return;
  }
  if (tokens.length === 1) {
    const leg = tokens[0]!;
    const conversion = (leg.delta > 0 && xrpDelta < -EPS) || (leg.delta < 0 && xrpDelta > EPS);
    if (conversion) {
      const notional = Math.abs(xrpDelta);
      if (leg.delta > 0) buys.push(addPosition(engine, leg, notional, true, false));
      else bookSale(trades, engine, leg, notional, false, tx);
    } else if (leg.delta > 0) transferIn(engine, leg);
    else transferOut(engine, leg);
    payFee(engine, feeXrp, tx, buys, trades);
    return;
  }
  if (tokens.length === 2 && Math.abs(xrpDelta) <= EPS) {
    const pos = tokens.find((leg) => leg.delta > 0);
    const neg = tokens.find((leg) => leg.delta < 0);
    if (pos && neg) {
      const valued = valueEither(pos, neg, tx, samples, marks, near);
      if (valued) {
        bookSale(trades, engine, neg, valued.xrp, valued.estimated, tx);
        buys.push(addPosition(engine, pos, valued.xrp, true, valued.estimated));
      } else {
        const moved = takeBasis(engine, neg);
        buys.push(addPosition(engine, pos, moved.basis, true, moved.estimated));
      }
      payFee(engine, feeXrp, tx, buys, trades);
      return;
    }
  }
  const incoming = tokens.filter((leg) => leg.delta > 0);
  const outgoing = tokens.filter((leg) => leg.delta < 0);
  const oneWay = !incoming.length || !outgoing.length;
  const conversion = (incoming.length > 0 && xrpDelta < -EPS) || (outgoing.length > 0 && xrpDelta > EPS);
  if (oneWay && !conversion) {
    for (const leg of tokens) {
      if (leg.delta > 0) transferIn(engine, leg);
      else transferOut(engine, leg);
    }
    orphan(engine, feeXrp, tx);
    return;
  }
  if (oneWay) {
    splitXrp(engine, tokens, Math.abs(xrpDelta), tx, samples, marks, near, trades, buys);
  } else if (xrpDelta > EPS && outgoing.length === 1) {
    burnOne(engine, outgoing[0]!, incoming, xrpDelta, tx, samples, marks, near, trades, buys);
  } else if (incoming.length === 1) {
    mintOne(engine, incoming[0]!, outgoing, xrpDelta, tx, samples, marks, near, trades, buys);
  } else if (outgoing.length === 1) {
    burnOne(engine, outgoing[0]!, incoming, xrpDelta, tx, samples, marks, near, trades, buys);
  } else {
    for (const leg of outgoing) {
      const val = legValue(leg, tx.ledgerIndex, samples, marks, near);
      if (val) bookSale(trades, engine, leg, val.xrp, val.estimated, tx);
      else releaseHeld(engine, leg);
    }
    for (const leg of incoming) {
      const val = legValue(leg, tx.ledgerIndex, samples, marks, near);
      if (val) buys.push(addPosition(engine, leg, val.xrp, true, val.estimated));
      else airdrop(engine, leg);
    }
    if (xrpDelta < -EPS && buys.length) {
      const share = -xrpDelta / buys.length;
      for (const buy of buys) {
        buy.token.cost += share;
        buy.token.boughtXrp += share;
        buy.xrp += share;
      }
    } else if (xrpDelta > EPS && trades.length) {
      const share = xrpDelta / trades.length;
      for (const trade of trades) {
        trade.proceedsXrp += share;
        trade.pnlXrp += share;
        tokenOf(engine, trade.currency, trade.issuer).realized += share;
        tokenOf(engine, trade.currency, trade.issuer).soldXrp += share;
      }
    }
  }
  payFee(engine, feeXrp, tx, buys, trades);
}

function rankTokens(rows: PnlTokenRow[]): { best: PnlTokenRank | null; worst: PnlTokenRank | null } {
  if (!rows.length) return { best: null, worst: null };
  const score = (row: PnlTokenRow) => row.realizedXrp + row.unrealizedXrp;
  const ranked = [...rows].sort((a, b) => score(b) - score(a) || a.currency.localeCompare(b.currency));
  const toRank = (row: PnlTokenRow): PnlTokenRank => ({
    currency: row.currency,
    issuer: row.issuer,
    pnlXrp: score(row),
    pnlUsd: row.realizedUsd != null || row.unrealizedUsd != null ? (row.realizedUsd ?? 0) + (row.unrealizedUsd ?? 0) : null,
  });
  return { best: toRank(ranked[0]!), worst: toRank(ranked[ranked.length - 1]!) };
}

export function computePnl(input: ComputePnlInput): PnlReport {
  const near = input.nearLedgers ?? NEAR_LEDGERS;
  const ordered = [...input.txs].sort((a, b) => a.ledgerIndex - b.ledgerIndex || a.time - b.time || a.hash.localeCompare(b.hash));
  const samples = [...samplesFromTrades(ordered), ...(input.samples ?? [])];
  if (input.currentRlusdPerXrp != null && input.currentRlusdPerXrp > 0 && input.currentLedger != null) {
    samples.push({ ledgerIndex: input.currentLedger, rlusdPerXrp: input.currentRlusdPerXrp });
  }
  const marks = { ...(input.marks ?? {}) };
  const engine: Engine = { tokens: new Map(), trades: [], orphans: [], feesXrp: 0 };
  for (const tx of ordered) applyTx(engine, tx, samples, marks, near);

  const liveRate = input.currentRlusdPerXrp && input.currentRlusdPerXrp > 0
    ? input.currentRlusdPerXrp
    : input.currentLedger != null
      ? rlusdRateAt(samples, input.currentLedger, near)?.rlusdPerXrp ?? null
      : null;
  if (liveRate && liveRate > 0 && marks[assetKey({ currency: 'RLUSD', issuer: RLUSD_ISSUER })] == null) {
    marks[assetKey({ currency: 'RLUSD', issuer: RLUSD_ISSUER })] = 1 / liveRate;
  }

  let usdEstimated = false;
  let realizedUsdSum = 0;
  let sawRealizedUsd = false;
  for (const trade of engine.trades) {
    const rate = rlusdRateAt(samples, trade.ledgerIndex, near);
    if (rate) {
      trade.pnlUsd = trade.pnlXrp * rate.rlusdPerXrp;
      trade.usdEstimated = trade.usdEstimated || rate.estimated;
      realizedUsdSum += trade.pnlUsd;
      sawRealizedUsd = true;
    } else {
      trade.pnlUsd = null;
      trade.usdEstimated = true;
    }
    if (trade.usdEstimated) usdEstimated = true;
  }
  let orphanUsd = 0;
  let orphanUsdKnown = true;
  for (const fee of engine.orphans) {
    const rate = rlusdRateAt(samples, fee.ledgerIndex, near);
    if (!rate) {
      orphanUsdKnown = false;
      usdEstimated = true;
      continue;
    }
    orphanUsd += fee.xrp * rate.rlusdPerXrp;
    if (rate.estimated) usdEstimated = true;
    sawRealizedUsd = true;
  }
  const realizedUsd = sawRealizedUsd ? realizedUsdSum - (orphanUsdKnown ? orphanUsd : 0) : null;
  if (sawRealizedUsd && !orphanUsdKnown) usdEstimated = true;

  const rows: PnlTokenRow[] = [];
  for (const token of engine.tokens.values()) {
    const key = assetKey(token);
    const live = input.balances ? input.balances.find((row) => row.currency === token.currency && row.issuer === token.issuer)?.qty ?? 0 : token.qty;
    const remaining = Number.isFinite(live) ? live : token.qty;
    const mark = marks[key];
    const tradeQty = Math.max(0, token.qty - token.gift);
    const avg = tradeQty > EPS ? token.cost / tradeQty : 0;
    const held = Math.max(0, remaining);
    const giftHeld = Math.min(held, Math.max(0, token.gift));
    const tradeHeld = Math.min(tradeQty, Math.max(0, held - giftHeld));
    let unrealized = 0;
    if (mark != null && mark > 0 && Number.isFinite(mark)) unrealized = (mark - avg) * tradeHeld + mark * giftHeld;
    const invested = token.boughtXrp;
    const pnl = token.realized + unrealized;
    const tokenTrades = engine.trades.filter((trade) => trade.currency === token.currency && trade.issuer === token.issuer);
    const priced = tokenTrades.filter((trade) => trade.pnlUsd != null);
    const realizedTokenUsd = tokenTrades.length && priced.length === tokenTrades.length ? priced.reduce((sum, trade) => sum + (trade.pnlUsd ?? 0), 0) : tokenTrades.length ? null : 0;
    const unrealizedUsd = liveRate && liveRate > 0 ? unrealized * liveRate : null;
    const active = token.bought > EPS || token.sold > EPS || token.airdrop > EPS || Math.abs(token.realized) > EPS || Math.abs(remaining) > EPS || Math.abs(unrealized) > EPS;
    if (!active) continue;
    rows.push({
      currency: token.currency,
      issuer: token.issuer,
      bought: token.bought,
      sold: token.sold,
      avgBuy: token.bought > EPS ? token.boughtXrp / token.bought : null,
      avgSell: token.sold > EPS ? token.soldXrp / token.sold : null,
      remaining,
      realizedXrp: token.realized,
      unrealizedXrp: unrealized,
      basisQty: tradeHeld,
      basisPerUnit: tradeQty > EPS ? avg : null,
      giftQty: giftHeld,
      basisRestored: token.restored,
      realizedUsd: realizedTokenUsd,
      unrealizedUsd,
      roiPct: invested > EPS ? (pnl / invested) * 100 : null,
      flags: token.flags.has('airdrop/transfer') ? ['airdrop/transfer'] : [],
    });
  }
  rows.sort((a, b) => Math.abs(b.realizedXrp + b.unrealizedXrp) - Math.abs(a.realizedXrp + a.unrealizedXrp) || a.currency.localeCompare(b.currency));

  const realizedXrp = rows.reduce((sum, row) => sum + row.realizedXrp, 0) - engine.orphans.reduce((sum, fee) => sum + fee.xrp, 0);
  const unrealizedXrp = rows.reduce((sum, row) => sum + row.unrealizedXrp, 0);
  const unrealizedUsd = liveRate && liveRate > 0 ? unrealizedXrp * liveRate : null;
  const grossProfit = engine.trades.reduce((sum, trade) => sum + (trade.pnlXrp > 0 ? trade.pnlXrp : 0), 0);
  const grossLoss = engine.trades.reduce((sum, trade) => sum + (trade.pnlXrp < 0 ? -trade.pnlXrp : 0), 0) + engine.orphans.reduce((sum, fee) => sum + fee.xrp, 0);
  const wins = engine.trades.filter((trade) => trade.pnlXrp >= 0).length;
  const closes = engine.trades.length;
  let profitFactor: number | null = null;
  if (grossLoss > EPS) profitFactor = grossProfit / grossLoss;
  else if (grossProfit > EPS) profitFactor = Number.POSITIVE_INFINITY;
  else if (closes || engine.orphans.length) profitFactor = 0;
  const byPnl = [...engine.trades].sort((a, b) => b.pnlXrp - a.pnlXrp || a.hash.localeCompare(b.hash));
  const ranks = rankTokens(rows);
  const historyComplete = input.historyComplete !== false;
  const settled = input.settled === true;
  const totalPnlUsd = realizedUsd == null && unrealizedUsd == null ? null : (realizedUsd ?? 0) + (unrealizedUsd ?? 0);
  return {
    address: input.address,
    partial: !historyComplete,
    historyComplete,
    settled,
    realizedXrp,
    unrealizedXrp,
    totalPnlXrp: realizedXrp + unrealizedXrp,
    realizedUsd,
    unrealizedUsd,
    totalPnlUsd,
    usdEstimated,
    totalLossesXrp: grossLoss,
    feesXrp: engine.feesXrp,
    winRate: closes ? wins / closes : null,
    profitFactor,
    bestTrade: byPnl[0] ?? null,
    worstTrade: byPnl.length ? byPnl[byPnl.length - 1]! : null,
    bestToken: ranks.best,
    worstToken: ranks.worst,
    tokens: rows,
    transactions: input.txs.length,
    closedTrades: closes,
    curve: cumulativePnl(
      engine.trades.map((trade) => ({ time: trade.time, pnlXrp: trade.pnlXrp })),
      engine.orphans,
      unrealizedXrp,
      Math.floor(Date.now() / 1000),
    ),
  };
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('aborted');
    err.name = 'AbortError';
    throw err;
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

async function saveHistory(cache: TxCacheStore<ParsedWalletTx>, address: string, entry: HistoryCache<ParsedWalletTx>): Promise<void> {
  try {
    await cache.put(address, entry);
  } catch {
    /* private mode or quota */
  }
}

function progressOf(address: string, phase: PnlProgress['phase'], pages: number, entry: HistoryCache<ParsedWalletTx> | null, cached: boolean): PnlProgress {
  return {
    address,
    phase,
    pages,
    transactions: entry?.txs.length ?? 0,
    ledgerMin: entry?.ledgerMin ?? null,
    ledgerMax: entry?.ledgerMax ?? null,
    historyComplete: entry?.historyComplete ?? false,
    cached,
  };
}

function mergedMarks(opts: PnlStreamOptions, extra: Record<string, number>): Record<string, number> {
  return { ...(opts.prices?.xrpPerToken ?? {}), ...extra, ...(opts.marks ?? {}) };
}

function reportFor(
  address: string,
  entry: HistoryCache<ParsedWalletTx> | null,
  opts: PnlStreamOptions,
  extra: { samples: RlusdSample[]; marks: Record<string, number>; balances?: Holding[]; currentRlusdPerXrp?: number; currentLedger?: number },
  settled: boolean,
): PnlReport {
  return computePnl({
    address,
    txs: entry?.txs ?? [],
    marks: mergedMarks(opts, extra.marks),
    balances: opts.balances ?? extra.balances,
    samples: [...(opts.samples ?? []), ...extra.samples],
    currentRlusdPerXrp: opts.currentRlusdPerXrp ?? opts.prices?.rlusdPerXrp ?? extra.currentRlusdPerXrp,
    currentLedger: opts.currentLedger ?? extra.currentLedger,
    nearLedgers: opts.nearLedgers,
    historyComplete: entry?.historyComplete ?? false,
    settled,
  });
}

async function rpcQuiet<T>(rpc: XrplRpc, command: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<T | null> {
  try {
    throwIfAborted(signal);
    return await rpc.request<T>(command, params, { timeoutMs: 4_000, signal });
  } catch (err) {
    if (isAbortError(err)) throw err;
    return null;
  }
}

/** XRP per token from an `amm_info` result for the pair (token, XRP). */
export function ammSpotXrp(info: { amm?: { amount?: unknown; amount2?: unknown } } | null, currency: string): number | null {
  const side = (a: unknown): { currency: string; value: number } | null => {
    if (typeof a === 'string') return Number.isFinite(Number(a)) ? { currency: 'XRP', value: Number(a) / 1e6 } : null;
    const o = a as { currency?: string; value?: string } | null;
    return o && typeof o.currency === 'string' ? { currency: decodeXrplCurrency(o.currency), value: Number(o.value) } : null;
  };
  const a = side(info?.amm?.amount);
  const b = side(info?.amm?.amount2);
  if (!a || !b) return null;
  const xrpSide = a.currency === 'XRP' ? a : b.currency === 'XRP' ? b : null;
  const tokenSide = a.currency === currency ? a : b.currency === currency ? b : null;
  if (!xrpSide || !tokenSide || !(xrpSide.value > 0) || !(tokenSide.value > 0)) return null;
  const px = xrpSide.value / tokenSide.value;
  return Number.isFinite(px) && px > 0 ? px : null;
}

async function discoverMarket(
  rpc: XrplRpc,
  address: string,
  txs: readonly ParsedWalletTx[],
  opts: PnlStreamOptions,
  signal?: AbortSignal,
): Promise<{ samples: RlusdSample[]; marks: Record<string, number>; balances?: Holding[]; currentRlusdPerXrp?: number; currentLedger?: number }> {
  const samples: RlusdSample[] = [];
  const marks: Record<string, number> = {};
  let balances: Holding[] | undefined;
  let currentRlusdPerXrp: number | undefined;
  let currentLedger: number | undefined;

  if (!opts.balances) {
    const lines: Holding[] = [];
    let marker: unknown;
    for (let page = 0; page < 20; page++) {
      const params: Record<string, unknown> = { account: address, ledger_index: 'validated', limit: 400 };
      if (marker) params.marker = marker;
      const res = await rpcQuiet<{ lines?: Array<{ currency: string; account: string; balance: string }>; marker?: unknown }>(rpc, 'account_lines', params, signal);
      if (!res) break;
      for (const line of res.lines ?? []) {
        const qty = Number(line.balance);
        if (!Number.isFinite(qty) || qty <= 0) continue;
        lines.push({ currency: decodeXrplCurrency(line.currency), issuer: line.account, qty });
      }
      if (!res.marker) {
        balances = lines;
        break;
      }
      marker = res.marker;
    }
    // account_lines already includes tokens that sit in resting sell offers. An offer locks nothing on XRPL, so offers are not added again.
  }

  const ledger = await rpcQuiet<{ ledger_index?: number; ledger?: { ledger_index?: number } }>(rpc, 'ledger', { ledger_index: 'validated', transactions: false }, signal);
  const idx = Number(ledger?.ledger_index ?? ledger?.ledger?.ledger_index);
  if (Number.isFinite(idx) && idx > 0) currentLedger = idx;

  const rlusd = { currency: RLUSD_HEX, issuer: RLUSD_ISSUER };
  const xrp = { currency: 'XRP' };
  const [payRlusd, payXrp] = await Promise.all([
    rpcQuiet<{ offers?: OfferLike[] }>(rpc, 'book_offers', { taker_gets: xrp, taker_pays: rlusd, limit: 20, ledger_index: 'validated' }, signal),
    rpcQuiet<{ offers?: OfferLike[] }>(rpc, 'book_offers', { taker_gets: rlusd, taker_pays: xrp, limit: 20, ledger_index: 'validated' }, signal),
  ]);
  const mid = rlusdPerXrpFromOffers(payRlusd?.offers ?? [], payXrp?.offers ?? []);
  if (mid && mid > 0) {
    currentRlusdPerXrp = mid;
    if (currentLedger != null) samples.push({ ledgerIndex: currentLedger, rlusdPerXrp: mid });
  }

  const ledgers = txs.map((tx) => tx.ledgerIndex).filter((n) => n > 0);
  const probes = sampleLedgers(ledgers.length ? Math.min(...ledgers) : (currentLedger ?? 0), ledgers.length ? Math.max(...ledgers) : (currentLedger ?? 0), opts.maxRateSamples ?? 4);
  for (const target of probes) {
    throwIfAborted(signal);
    const forward = await rpcQuiet<{ transactions?: unknown[] }>(rpc, 'account_tx', {
      account: RLUSD_AMM_ACCOUNT,
      ledger_index_min: target,
      ledger_index_max: target + 40,
      forward: true,
      limit: 20,
      binary: false,
    }, signal);
    let hit = (forward?.transactions ?? []).map((tx) => rlusdPerXrpFromAmmTx(tx)).find((row) => row && row.rlusdPerXrp > 0) ?? null;
    if (!hit) {
      const back = await rpcQuiet<{ transactions?: unknown[] }>(rpc, 'account_tx', {
        account: RLUSD_AMM_ACCOUNT,
        ledger_index_min: Math.max(1, target - 40),
        ledger_index_max: target,
        forward: false,
        limit: 20,
        binary: false,
      }, signal);
      hit = (back?.transactions ?? []).map((tx) => rlusdPerXrpFromAmmTx(tx)).find((row) => row && row.rlusdPerXrp > 0) ?? null;
    }
    if (hit) samples.push({ ledgerIndex: hit.ledgerIndex, rlusdPerXrp: hit.rlusdPerXrp });
  }

  const preview = computePnl({
    address,
    txs,
    marks: mergedMarks(opts, marks),
    balances: opts.balances ?? balances,
    samples: [...(opts.samples ?? []), ...samples],
    currentRlusdPerXrp: opts.currentRlusdPerXrp ?? opts.prices?.rlusdPerXrp ?? currentRlusdPerXrp,
    currentLedger: opts.currentLedger ?? currentLedger,
    nearLedgers: opts.nearLedgers,
    historyComplete: true,
  });
  const have = mergedMarks(opts, marks);
  const need = preview.tokens.filter((row) => row.remaining > 0 && !isRlusd(row) && have[assetKey(row)] == null).slice(0, 40);
  for (const row of need) {
    throwIfAborted(signal);
    const spec = { currency: encodeXrplCurrency(row.currency), issuer: row.issuer };
    const [asks, bids] = await Promise.all([
      rpcQuiet<{ offers?: OfferLike[] }>(rpc, 'book_offers', { taker_gets: spec, taker_pays: xrp, limit: 20, ledger_index: 'validated' }, signal),
      rpcQuiet<{ offers?: OfferLike[] }>(rpc, 'book_offers', { taker_gets: xrp, taker_pays: spec, limit: 20, ledger_index: 'validated' }, signal),
    ]);
    const touch = bookTouchFromOffers(asks?.offers ?? [], bids?.offers ?? [], row.currency);
    // Same rule as the portfolio price: a tight book is marked at the mid; a wide one at the AMM price between bid and ask.
    let spot: number | null = null;
    if (isWideBook(touch) || (touch.bid == null && touch.ask == null)) {
      const info = await rpcQuiet<{ amm?: { amount?: unknown; amount2?: unknown } }>(rpc, 'amm_info', { asset: spec, asset2: xrp, ledger_index: 'validated' }, signal);
      spot = ammSpotXrp(info, row.currency);
    }
    const px = markFromTouch(touch, spot) ?? spot;
    if (px && px > 0) marks[assetKey(row)] = px;
  }
  return { samples, marks, balances, currentRlusdPerXrp, currentLedger };
}

/**
 * Page account_tx, emit a report after the cached rows and again after every
 * page (the first cold page uses an 1.8s timeout), then fill USD marks.
 */
export async function streamPnl(
  address: string,
  handlers: { progress?: (progress: PnlProgress) => void; result?: (result: PnlReport) => void },
  opts: PnlStreamOptions = {},
): Promise<void> {
  if (!(await isClassicAddress(address))) throw new Error('Enter a classic r-address with a valid checksum.');
  const network: PnlLedger = opts.network === 'xahau' ? 'xahau' : 'xrpl';
  const cache = ledgerTxCache(opts.cache ?? defaultTxCache<ParsedWalletTx>(), network);
  const ownedRpc = !opts.rpc;
  const rpc = opts.rpc ?? (network === 'xahau' ? createXrplRpc({ nodes: XAHAU_NODES.map((node) => node.url) }) : createXrplRpc());
  const discover = opts.discover !== false;
  let entry = await cache.get(address);
  if (entry && entry.version !== PNL_CACHE_VERSION) entry = null;
  const hadCache = Boolean(entry && entry.txs.length);
  const extra = { samples: [] as RlusdSample[], marks: {} as Record<string, number>, balances: undefined as Holding[] | undefined, currentRlusdPerXrp: undefined as number | undefined, currentLedger: undefined as number | undefined };
  let pages = 0;
  const emit = (settled = false) => handlers.result?.(reportFor(address, entry, opts, extra, settled));
  try {
    throwIfAborted(opts.signal);
    if (hadCache && entry) {
      handlers.progress?.(progressOf(address, 'cache', pages, entry, true));
      emit();
    }
    const plan = planHistoryFetch(entry);
    const cold = !hadCache;
    const pull = async (spec: { ledgerMin: number; ledgerMax: number; forward: boolean }, phase: 'newer' | 'history') => {
      handlers.progress?.(progressOf(address, phase, pages, entry, hadCache));
      for await (const page of iterateAccountTx(rpc, {
        account: address,
        ledgerMin: spec.ledgerMin,
        ledgerMax: spec.ledgerMax,
        forward: spec.forward,
        signal: opts.signal,
        limit: (index) => (cold && phase === 'history' && index === 0 ? (opts.firstPageLimit ?? FIRST_PAGE_LIMIT) : (opts.pageLimit ?? HISTORY_PAGE_LIMIT)),
        timeoutMs: (index) => (cold && phase === 'history' && index === 0 ? FIRST_PAGE_TIMEOUT_MS : PAGE_TIMEOUT_MS),
      })) {
        const parsed: ParsedWalletTx[] = [];
        for (const raw of page.transactions) {
          const tx = parseWalletTx(raw, address);
          if (tx) parsed.push(tx);
        }
        const historyComplete = phase === 'history' && page.done ? true : (entry?.historyComplete ?? false);
        entry = mergeHistory(entry, address, parsed, { historyComplete, savedAt: Date.now() });
        pages += 1;
        handlers.progress?.(progressOf(address, phase, pages, entry, hadCache));
        emit();
        if (pages === 1 || pages % 8 === 0 || page.done) await saveHistory(cache, address, entry);
      }
    };
    if (plan.newer) await pull(plan.newer, 'newer');
    if (plan.older) await pull(plan.older, 'history');
    if (!entry) entry = mergeHistory(null, address, [], { historyComplete: true, savedAt: Date.now() });
    if (discover) {
      handlers.progress?.(progressOf(address, 'prices', pages, entry, hadCache));
      const found = await discoverMarket(rpc, address, entry.txs, opts, opts.signal);
      extra.samples = found.samples;
      extra.marks = found.marks;
      extra.balances = found.balances;
      extra.currentRlusdPerXrp = found.currentRlusdPerXrp;
      extra.currentLedger = found.currentLedger;
    }
    emit(true);
    await saveHistory(cache, address, entry);
    handlers.progress?.(progressOf(address, 'done', pages, entry, hadCache));
  } finally {
    if (ownedRpc) rpc.close();
  }
}

export function subscribe(
  address: string,
  progress: (progress: PnlProgress) => void,
  result: (result: PnlReport) => void,
  opts: PnlSubscribeOptions = {},
): { unsubscribe(): void } {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  opts.signal?.addEventListener('abort', onParentAbort, { once: true });
  const fail = (err: unknown) => {
    if (isAbortError(err)) return;
    opts.onError?.(err instanceof Error ? err : new Error(String(err)));
  };
  const useWorker = opts.mode === 'worker';
  if (useWorker) {
    try {
      const worker = new Worker(new URL('./pnl-worker.ts', import.meta.url), { type: 'module' });
      const jobId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      worker.onmessage = (ev: MessageEvent<{ jobId?: string; type?: string; progress?: PnlProgress; report?: PnlReport; message?: string }>) => {
        const msg = ev.data;
        if (!msg || msg.jobId !== jobId) return;
        if (msg.type === 'progress' && msg.progress) progress(msg.progress);
        if (msg.type === 'result' && msg.report) result(msg.report);
        if (msg.type === 'error') fail(new Error(msg.message ?? 'PnL worker failed'));
        if (msg.type === 'done' || msg.type === 'error') worker.terminate();
      };
      worker.onerror = () => fail(new Error('PnL worker failed'));
      worker.postMessage({
        type: 'start',
        jobId,
        address,
        marks: opts.marks,
        prices: opts.prices,
        balances: opts.balances,
        samples: opts.samples,
        currentRlusdPerXrp: opts.currentRlusdPerXrp,
        currentLedger: opts.currentLedger,
        nearLedgers: opts.nearLedgers,
        discover: opts.discover,
        network: opts.network,
      });
      return {
        unsubscribe() {
          worker.postMessage({ type: 'cancel', jobId });
          worker.terminate();
          controller.abort();
        },
      };
    } catch (err) {
      fail(err);
    }
  }
  void streamPnl(address, { progress, result }, { ...opts, signal: controller.signal }).catch(fail);
  return {
    unsubscribe() {
      controller.abort();
    },
  };
}

