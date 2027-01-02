// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { ledgerRpc } from '../sources/ledger-rpc';
import { amountValue, getDexNetwork, rippleToUnix, type LedgerAmount } from '../sources/dex-networks';
import { decodeXrplCurrency, encodeXrplCurrency } from '../sources/ledger-tokens';
import type { LedgerId } from './tx';

export interface Balance {
  currency: string;
  issuer?: string;
  value: number;
  limit?: number;
  noRipple?: boolean;
  frozen?: boolean;
}

export interface AccountSnapshot {
  exists: boolean;
  native: number;
  /** Native locked by the base and owner reserves. */
  reserve: number;
  reserveBase: number;
  reserveInc: number;
  ownerCount: number;
  lines: Balance[];
}

/** XRP that can leave the account without dropping it under the reserve. */
export function spendableNative(native: number, reserve: number): number {
  if (!Number.isFinite(native) || !Number.isFinite(reserve)) return 0;
  return Math.max(0, native - Math.max(0, reserve));
}

/**
 * Native kept free above the reserve for the network fee. Xaman sets the real fee when the
 * user signs and may raise it when the ledger is busy, so one minimum fee (12 drops) is not
 * enough headroom. 2,000 drops = 0.002 XRP.
 */
export const NATIVE_FEE_BUFFER_DROPS = 2_000;

/**
 * Most of an asset a form may spend.
 * Native: balance minus the base and owner reserve, minus the fee buffer.
 * Token: the trust-line balance.
 */
export function maxSpendable(input: { native: number; reserve: number } | { token: number }, feeDrops = NATIVE_FEE_BUFFER_DROPS): number {
  if ('token' in input) return Number.isFinite(input.token) ? Math.max(0, input.token) : 0;
  const freeDrops = Math.floor((spendableNative(input.native, input.reserve) + 1e-12) * 1_000_000);
  const fee = Number.isFinite(feeDrops) ? Math.max(0, Math.floor(feeDrops)) : 0;
  return Math.max(0, freeDrops - fee) / 1_000_000;
}

/** Native XRP this transaction sends, including its fee, in XRP not drops. */
function dropsOf(value: unknown): number {
  if (typeof value !== 'string' && typeof value !== 'number') return 0;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Native the account pays. On OfferCreate that is TakerGets (what the creator gives),
 * never TakerPays (what the creator receives). A payment spends SendMax when set,
 * otherwise Amount when that amount is native.
 */
export function nativeOutXrp(tx: { Fee?: unknown; TakerGets?: unknown; TakerPays?: unknown; Amount?: unknown; SendMax?: unknown; TransactionType?: unknown }): number {
  let drops = dropsOf(tx.Fee);
  if (tx.TransactionType === 'OfferCreate') {
    drops += dropsOf(tx.TakerGets);
  } else if (dropsOf(tx.SendMax) > 0) {
    drops += dropsOf(tx.SendMax);
  } else if (tx.SendMax == null) {
    drops += dropsOf(tx.Amount);
  }
  return drops > 0 ? drops / 1_000_000 : 0;
}

/**
 * Native a transaction needs free above the reserve: what it sends, plus the larger of its
 * own Fee and the fee buffer. A Max amount (free minus the buffer) needs exactly what is free.
 */
export function nativeNeedXrp(
  tx: { Fee?: unknown; TakerGets?: unknown; TakerPays?: unknown; Amount?: unknown; SendMax?: unknown; TransactionType?: unknown },
  bufferDrops = NATIVE_FEE_BUFFER_DROPS,
): number {
  const fee = Math.floor(dropsOf(tx.Fee));
  const out = Math.round(nativeOutXrp(tx) * 1_000_000);
  const sent = Math.max(0, out - fee);
  return (sent + Math.max(fee, Math.max(0, Math.floor(bufferDrops)))) / 1_000_000;
}

export interface OpenOffer {
  seq: number;
  gets: { currency: string; issuer?: string; value: number };
  pays: { currency: string; issuer?: string; value: number };
  flags: number;
}

export interface HistoryRow {
  hash: string;
  type: string;
  result: string;
  time: number;
  summary: string;
  /** Tokens the row moved (for icons next to the summary). Missing in rows cached by older builds. */
  tokens?: { currency: string; issuer?: string }[];
}

/** Assets behind the amounts of a history row, deduped, in the order they appear. */
export function historyTokens(amounts: Array<LedgerAmount | { currency?: string; issuer?: string } | undefined>, native: string): { currency: string; issuer?: string }[] {
  const out: { currency: string; issuer?: string }[] = [];
  for (const a of amounts) {
    if (a == null) continue;
    let tok: { currency: string; issuer?: string } | null = null;
    if (typeof a === 'string') tok = { currency: native };
    else if (typeof a === 'object' && typeof a.currency === 'string' && a.currency) {
      tok = a.issuer && !(a.currency === native && !a.issuer) ? { currency: decodeXrplCurrency(a.currency), issuer: a.issuer } : { currency: native };
    }
    if (!tok) continue;
    if (out.some((x) => x.currency === tok!.currency && x.issuer === tok!.issuer)) continue;
    out.push(tok);
  }
  return out;
}

/** Reserves at the time of writing: XRPL 1 + 0.2 per object; Xahau 1 + 0.2. Read live from server_info when possible. */
const RESERVE: Record<LedgerId, { base: number; inc: number }> = { xrpl: { base: 1, inc: 0.2 }, xahau: { base: 1, inc: 0.2 } };

function net(ledger: LedgerId) {
  const n = getDexNetwork(ledger);
  if (!n) throw new Error('Unknown ledger');
  return n;
}

export async function fetchReserves(ledger: LedgerId): Promise<{ base: number; inc: number }> {
  try {
    const res = await ledgerRpc<{ info?: { validated_ledger?: { reserve_base_xrp?: number; reserve_inc_xrp?: number } } }>(net(ledger), 'server_info', {}, { first: true });
    const v = res.info?.validated_ledger;
    if (v && Number.isFinite(v.reserve_base_xrp) && Number.isFinite(v.reserve_inc_xrp)) return { base: Number(v.reserve_base_xrp), inc: Number(v.reserve_inc_xrp) };
  } catch {
    /* fall back to the defaults */
  }
  return RESERVE[ledger];
}

export async function fetchAccount(ledger: LedgerId, account: string): Promise<AccountSnapshot> {
  const n = net(ledger);
  const infoP = ledgerRpc<{ account_data?: { Balance?: string; OwnerCount?: number } }>(n, 'account_info', { account, ledger_index: 'validated' }, { first: true }).then(
    (info) => ({ missing: false as const, info }),
    (err: unknown) => {
      if (/actNotFound|Account not found/i.test(String(err instanceof Error ? err.message : err))) return { missing: true as const, info: null };
      throw err;
    },
  );
  const linesP = ledgerRpc<{ lines?: Array<{ currency: string; account: string; balance: string; limit: string; no_ripple?: boolean; freeze?: boolean; freeze_peer?: boolean }> }>(n, 'account_lines', {
    account,
    ledger_index: 'validated',
    limit: 400,
  }, { first: true }).catch(() => ({ lines: [] as Array<{ currency: string; account: string; balance: string; limit: string; no_ripple?: boolean; freeze?: boolean; freeze_peer?: boolean }> }));
  const [infoRes, linesRes, reserves] = await Promise.all([infoP, linesP, fetchReserves(ledger)]);
  if (infoRes.missing || !infoRes.info) {
    return { exists: false, native: 0, reserve: 0, reserveBase: 0, reserveInc: 0, ownerCount: 0, lines: [] };
  }
  const ownerCount = Number(infoRes.info.account_data?.OwnerCount ?? 0);
  return {
    exists: true,
    native: Number(infoRes.info.account_data?.Balance ?? 0) / 1_000_000,
    ownerCount,
    reserveBase: reserves.base,
    reserveInc: reserves.inc,
    reserve: reserves.base + reserves.inc * ownerCount,
    lines: (linesRes.lines ?? []).map((l) => ({
      currency: l.currency,
      issuer: l.account,
      value: Number(l.balance),
      limit: Number(l.limit),
      noRipple: l.no_ripple,
      frozen: Boolean(l.freeze || l.freeze_peer),
    })),
  };
}

export async function fetchOpenOffers(ledger: LedgerId, account: string): Promise<OpenOffer[]> {
  const n = net(ledger);
  const out: OpenOffer[] = [];
  let marker: unknown;
  for (let page = 0; page < 25; page++) {
    const params: Record<string, unknown> = { account, ledger_index: 'validated', limit: 400 };
    if (marker != null) params.marker = marker;
    const res = await ledgerRpc<{ offers?: Array<{ seq: number; flags: number; taker_gets: LedgerAmount; taker_pays: LedgerAmount }>; marker?: unknown }>(n, 'account_offers', params, { first: true });
    for (const o of res.offers ?? []) {
      const gets = amountValue(o.taker_gets, n.native);
      const pays = amountValue(o.taker_pays, n.native);
      if (gets && pays) out.push({ seq: o.seq, flags: o.flags, gets, pays });
    }
    if (res.marker == null) break;
    marker = res.marker;
  }
  return out;
}

const HOLDINGS_KEY = 'opencharts:acct-view:';

export interface HoldingsCache {
  account: AccountSnapshot;
  offers: OpenOffer[];
}

export function holdingsCacheKey(ledger: LedgerId, address: string): string {
  return `${HOLDINGS_KEY}${ledger}:${address}`;
}

export function readHoldingsCache(ledger: LedgerId, address: string): HoldingsCache | null {
  try {
    const raw = localStorage.getItem(holdingsCacheKey(ledger, address));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as HoldingsCache;
    if (!parsed?.account || !Array.isArray(parsed.account.lines) || !Array.isArray(parsed.offers)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeHoldingsCache(ledger: LedgerId, address: string, account: AccountSnapshot, offers: OpenOffer[]): void {
  try {
    localStorage.setItem(holdingsCacheKey(ledger, address), JSON.stringify({ account, offers }));
  } catch {
    /* quota or private mode */
  }
}

function fmtAmount(a: LedgerAmount | undefined, native: string): string {
  const v = amountValue(a, native);
  if (!v) return '';
  return `${Number(v.value.toPrecision(6))} ${decodeXrplCurrency(v.currency)}`;
}

/** First screen of history. Further rows load as the list scrolls. */
export const HISTORY_PAGE = 20;

/** Append a page, dropping a hash that is already on screen. */
export function mergeHistoryPages(prev: HistoryRow[], next: HistoryRow[]): HistoryRow[] {
  const seen = new Set(prev.map((row) => row.hash));
  return prev.concat(next.filter((row) => row.hash && !seen.has(row.hash)));
}

/**
 * One page of DEX-related transactions.
 * The call uses the full-history nodes (xrplcluster, then xrpl.ws). A recent-history node cannot serve this.
 */
export async function fetchHistory(ledger: LedgerId, account: string, limit = HISTORY_PAGE, marker?: unknown): Promise<{ rows: HistoryRow[]; marker?: unknown }> {
  const n = net(ledger);
  const params: Record<string, unknown> = { account, limit, ledger_index_min: -1, ledger_index_max: -1, forward: false, binary: false };
  if (marker != null) params.marker = marker;
  const res = await ledgerRpc<{ transactions?: Array<{ tx?: Record<string, unknown>; tx_json?: Record<string, unknown>; hash?: string; meta?: { TransactionResult?: string; delivered_amount?: LedgerAmount } }>; marker?: unknown }>(
    n,
    'account_tx',
    params,
  );
  const rows: HistoryRow[] = [];
  for (const item of res.transactions ?? []) {
    const tx = (item.tx_json ?? item.tx ?? {}) as Record<string, unknown>;
    const type = String(tx.TransactionType ?? '');
    if (!/^(OfferCreate|OfferCancel|Payment|TrustSet|AMMDeposit|AMMWithdraw|AMMCreate|AMMVote)$/.test(type)) continue;
    const result = String(item.meta?.TransactionResult ?? '');
    let summary = '';
    let moved: Array<LedgerAmount | { currency?: string; issuer?: string } | undefined> = [];
    if (type === 'OfferCreate') moved = [tx.TakerGets as LedgerAmount, tx.TakerPays as LedgerAmount];
    else if (type === 'Payment') moved = [item.meta?.delivered_amount];
    else if (type === 'TrustSet') moved = [tx.LimitAmount as { currency?: string; issuer?: string } | undefined];
    else if (type !== 'OfferCancel') moved = [tx.Amount as LedgerAmount, tx.Amount2 as LedgerAmount];
    if (type === 'OfferCreate') summary = `${fmtAmount(tx.TakerGets as LedgerAmount, n.native)} → ${fmtAmount(tx.TakerPays as LedgerAmount, n.native)}`;
    else if (type === 'Payment') {
      const delivered = item.meta?.delivered_amount;
      summary = delivered ? `${tx.Destination === account ? '←' : '→'} ${fmtAmount(delivered, n.native)}` : '';
    } else if (type === 'TrustSet') {
      const lim = tx.LimitAmount as { currency?: string; value?: string } | undefined;
      if (!lim) summary = '';
      else {
        const raw = Number(lim.value);
        const limit = Number.isFinite(raw) && raw >= 1e15 ? 'max' : (lim.value ?? '');
        summary = `${decodeXrplCurrency(lim.currency ?? '')} · limit ${limit}`;
      }
    } else if (type === 'OfferCancel') summary = `#${tx.OfferSequence}`;
    else {
      const a = fmtAmount(tx.Amount as LedgerAmount, n.native);
      const b = tx.Amount2 ? fmtAmount(tx.Amount2 as LedgerAmount, n.native) : '';
      summary = [a, b].filter(Boolean).join(' + ');
    }
    rows.push({
      hash: String(item.hash ?? tx.hash ?? ''),
      type,
      result,
      time: typeof tx.date === 'number' ? rippleToUnix(tx.date) : 0,
      summary,
      tokens: historyTokens(moved, n.native),
    });
  }
  return { rows, marker: res.marker };
}

export interface PathQuote {
  sourceAmount: number;
  paths: unknown[];
}

/** Ask the ledger for the cheapest way to deliver `receive` of `to`, paying with `from`. */

export interface SendQuote {
  destinationAmount: number;
  paths: unknown[];
}

/** Ask the ledger how much of `to` a spend of `send` of `from` can deliver to the same account. */
export async function findPathForSend(
  ledger: LedgerId,
  account: string,
  from: { currency: string; issuer?: string },
  to: { currency: string; issuer?: string },
  send: number,
): Promise<SendQuote | null> {
  if (!(send > 0)) return null;
  const n = net(ledger);
  const sourceCurrencies = [from.issuer ? { currency: encodeXrplCurrency(from.currency), issuer: from.issuer } : { currency: 'XRP' }];
  const sendMax = from.issuer ? { currency: encodeXrplCurrency(from.currency), issuer: from.issuer, value: formatPathValue(send) } : String(Math.floor(send * 1_000_000 + 1e-9));
  const destinationAmount = to.issuer
    ? { currency: encodeXrplCurrency(to.currency), issuer: to.issuer, value: '-1' }
    : '-1';
  const res = await ledgerRpc<{ alternatives?: Array<{ destination_amount?: LedgerAmount; paths_computed?: unknown[] }> }>(n, 'ripple_path_find', {
    source_account: account,
    destination_account: account,
    destination_amount: destinationAmount,
    send_max: sendMax,
    source_currencies: sourceCurrencies,
    ledger_index: 'validated',
  });
  let best: SendQuote | null = null;
  for (const alt of res.alternatives ?? []) {
    const v = amountValue(alt.destination_amount, n.native);
    if (!v || !(v.value > 0)) continue;
    if (!best || v.value > best.destinationAmount) best = { destinationAmount: v.value, paths: alt.paths_computed ?? [] };
  }
  return best;
}

function formatPathValue(value: number): string {
  return Number(value.toPrecision(15)).toString();
}

export async function findPath(
  ledger: LedgerId,
  account: string,
  from: { currency: string; issuer?: string },
  destinationAmount: string | { currency: string; issuer: string; value: string },
): Promise<PathQuote | null> {
  const n = net(ledger);
  const nativeCode = ledger === 'xahau' ? 'XAH' : 'XRP';
  const sourceCurrencies = [from.issuer ? { currency: from.currency, issuer: from.issuer } : { currency: ledger === 'xahau' ? nativeCode : 'XRP' }];
  const res = await ledgerRpc<{ alternatives?: Array<{ source_amount: LedgerAmount; paths_computed?: unknown[] }> }>(n, 'ripple_path_find', {
    source_account: account,
    destination_account: account,
    destination_amount: destinationAmount,
    source_currencies: sourceCurrencies,
    ledger_index: 'validated',
  });
  let best: PathQuote | null = null;
  for (const alt of res.alternatives ?? []) {
    const v = amountValue(alt.source_amount, n.native);
    if (!v) continue;
    if (!best || v.value < best.sourceAmount) best = { sourceAmount: v.value, paths: alt.paths_computed ?? [] };
  }
  return best;
}
