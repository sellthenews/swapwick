// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import type { OrderBook } from './book';

export interface MarketAsset {
  currency: string;
  issuer?: string;
}

export interface SwapMarket {
  base: MarketAsset;
  quote: MarketAsset;
  /** 'sell' pays base for quote, 'buy' pays quote for base. */
  side: 'buy' | 'sell';
  payingBase: boolean;
}

export function marketKey(a: MarketAsset): string {
  return a.issuer ? a.currency + '.' + a.issuer : a.currency;
}

function native(a: MarketAsset, code: string): boolean {
  return !a.issuer && (a.currency === code || a.currency === 'XRP' || a.currency === 'XAH');
}

/**
 * Market a Swap selection trades on. The chart pair wins when the selection is that pair.
 * Otherwise, when exactly one side is the native coin, the native coin is the base (XAH/TOKEN, XRP/TOKEN).
 * Otherwise the paid asset is the base.
 */
export function swapMarket(from: MarketAsset, to: MarketAsset, chartBase: MarketAsset, chartQuote: MarketAsset, nativeCode: string): SwapMarket | null {
  if (marketKey(from) === marketKey(to)) return null;
  const fk = marketKey(from);
  const bk = marketKey(chartBase);
  const qk = marketKey(chartQuote);
  if (fk === bk && marketKey(to) === qk) return { base: chartBase, quote: chartQuote, side: 'sell', payingBase: true };
  if (fk === qk && marketKey(to) === bk) return { base: chartBase, quote: chartQuote, side: 'buy', payingBase: false };
  const fromNative = native(from, nativeCode);
  const toNative = native(to, nativeCode);
  if (fromNative && !toNative) return { base: from, quote: to, side: 'sell', payingBase: true };
  if (toNative && !fromNative) return { base: to, quote: from, side: 'buy', payingBase: false };
  return { base: from, quote: to, side: 'sell', payingBase: true };
}

export function marketId(ledger: string, m: { base: MarketAsset; quote: MarketAsset }): string {
  return ledger + ':' + marketKey(m.base) + ':' + marketKey(m.quote);
}

/** Book touch price for the paid side: ask when paying quote, bid when paying base. */
export function marketTouch(book: OrderBook | null, side: 'buy' | 'sell'): number | null {
  if (!book) return null;
  const level = side === 'buy' ? book.asks[0] : book.bids[0];
  return level && level.price > 0 ? level.price : null;
}

/** Xahau LP tokens of Protocol X AMM pools and lending receipts: not bought on the DEX. */
export const XAHAU_POOL_RECEIPT_ISSUERS: ReadonlySet<string> = new Set([
  'rAMMznwkgL1BB6o4eYWufMAdy6t1LPgnf', // ELP
  'rLPXFdgvriFHXt7WYybqJSu49Ff5DRzq1u', // XLP
  'rRLPRi86xXjq8QmuvcpUfN6dg3etmCNHT', // RLP
  'rLoAxwmnrSnTtH58TJYi12coKUWePcENLU', // LXH
  'rLoANdfWMtXnv2xYKsTDDkrEDyH71bMUfw', // LEV
]);

const discoveredPoolReceiptIssuers = new Set<string>();

export function registerXahauPoolReceiptIssuers(issuers: Iterable<string>): void {
  discoveredPoolReceiptIssuers.clear();
  for (const issuer of issuers) if (issuer) discoveredPoolReceiptIssuers.add(issuer);
}

export function isXahauPoolReceipt(a: MarketAsset): boolean {
  return Boolean(a.issuer && (XAHAU_POOL_RECEIPT_ISSUERS.has(a.issuer) || discoveredPoolReceiptIssuers.has(a.issuer)));
}
