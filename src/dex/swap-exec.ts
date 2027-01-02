// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { buildOffer, type OrderInput, type TxJson } from './tx';

/** Market orders widen the book price by this fraction unless the form says otherwise. */
export const DEFAULT_SLIPPAGE = 0.005;

/** Ledger network fee shown before signing. Xaman may use a different amount. */
export const NETWORK_FEE_DROPS = 12;

export type SwapOrderType = 'market' | 'limit';

export function executionPrice(side: 'buy' | 'sell', expected: number, slippage: number, orderType: SwapOrderType): number {
  if (!(expected > 0)) throw new Error('Expected price must be greater than zero');
  if (orderType === 'limit') return expected;
  const slip = Number.isFinite(slippage) && slippage > 0 ? slippage : 0;
  const worst = side === 'buy' ? expected * (1 + slip) : expected * (1 - slip);
  if (!(worst > 0)) throw new Error('Slippage wipes out the price');
  return worst;
}

/**
 * Worst quote-per-base an offer may carry.
 * Sell floor is the best bid; buy ceiling is the best ask.
 * A limit may be stricter than that band, never looser.
 * Market orders use the band itself, not a price walked off the touch.
 */
export function protectivePrice(side: 'buy' | 'sell', touch: number, slippage: number, orderType: SwapOrderType, formPrice?: number): number {
  if (!(touch > 0)) throw new Error('Expected price must be greater than zero');
  const slip = Number.isFinite(slippage) && slippage > 0 ? slippage : 0;
  const bound = side === 'buy' ? touch * (1 + slip) : touch * (1 - slip);
  if (!(bound > 0)) throw new Error('Slippage wipes out the price');
  if (orderType === 'market' || !(formPrice != null && formPrice > 0)) return bound;
  return side === 'sell' ? Math.max(formPrice, bound) : Math.min(formPrice, bound);
}

export function swapOffer(input: OrderInput): TxJson {
  return buildOffer(input);
}

/** Book-walk impact versus the touch price, in percent. */
export function priceImpactPct(mid: number, average: number): number {
  if (!(mid > 0) || !(average > 0)) return 0;
  return (Math.abs(average - mid) / mid) * 100;
}

/** 12 drops is the base fee on the ledger today. The real fee is set by Xaman when you sign. */
export function networkFeeLabel(drops: number): string {
  const xrp = (drops / 1_000_000).toFixed(6);
  return `${drops} drops (${xrp} XRP)`;
}

export function swapPreviewLines(lines: {
  pair: string;
  amount: string;
  rate: string;
  priceImpactPct: number;
  slippagePct: number;
}): string[] {
  return [
    `Pair: ${lines.pair}`,
    `Amount: ${lines.amount}`,
    `Rate: ${lines.rate}`,
    `Price impact: ${lines.priceImpactPct.toFixed(2)}%`,
    `Slippage: ${lines.slippagePct}%`,
  ];
}

export function xrpscanTxUrl(hash: string): string {
  return `https://xrpscan.com/tx/${hash}`;
}

/** Main action button label on Trade ("Buy <BASE>" / "Sell <BASE>") and Swap ("Swap"). */
export function mainActionLabel(
  kind: 'trade' | 'swap',
  side: 'buy' | 'sell',
  baseCode: string,
  busy: boolean,
  tr: (key: 'dex.openXaman' | 'dex.buy' | 'dex.sell' | 'dex.tabSwap') => string,
): string {
  if (busy) return tr('dex.openXaman');
  if (kind === 'trade') return `${tr(side === 'buy' ? 'dex.buy' : 'dex.sell')} ${baseCode}`;
  return tr('dex.tabSwap');
}
