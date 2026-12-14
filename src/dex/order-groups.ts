// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { decodeXrplCurrency } from '../sources/ledger-tokens';

/** A balance or offer leg. Currency may be a 3-letter code or a 40-hex ledger code. */
export interface Qty {
  currency: string;
  issuer?: string;
  value: number;
}

/**
 * One resting offer.
 * `gives` is what this account offers (ledger TakerGets).
 * `receives` is what this account wants (ledger TakerPays).
 */
export interface OrderOffer {
  seq: number;
  gives: Qty;
  receives: Qty;
}

export interface Lot {
  currency: string;
  issuer: string;
  /** Trust-line or native balance. XRP here already includes XRP locked in offers. */
  free: number;
  /** IOU amount sitting in this account's own offers, which is not on the trust line. */
  locked: number;
}

export interface UnpricedLot {
  currency: string;
  issuer: string;
  amount: number;
}

export interface WorthResult {
  /** Marked value of every lot that has a price, in XRP. */
  pricedXrp: number;
  /** Lots skipped because no market price was known. Not treated as zero. */
  unpriced: UnpricedLot[];
}

export interface PricedOrder {
  seq: number;
  side: 'buy' | 'sell';
  token: string;
  issuer: string;
  /** Token size of the order. */
  amount: number;
  /** Limit price in XRP per 1 token. Null when the counter asset has no XRP price. */
  priceXrp: number | null;
  /** Limit notional in XRP. Null when it cannot be priced. */
  totalXrp: number | null;
  marketXrp: number | null;
  /** The asset the order is really priced in (XRP, RLUSD, another token). */
  counter: string;
  /** Limit price in counter units per 1 token. */
  counterPrice: number;
  /** Limit notional in counter units, exactly as it sits on the ledger. */
  counterTotal: number;
  /** (order price − market) / market, in percent. Positive means above the market. */
  distancePct: number | null;
}

export interface OrderGroup {
  token: string;
  issuer: string;
  orders: PricedOrder[];
  sellAmount: number;
  buyAmount: number;
  /** Sum of limit notionals that could be priced in XRP. */
  pricedXrp: number;
  unpriced: number;
  /** Notionals summed per real counter asset, largest first. */
  totals: { currency: string; value: number }[];
}

export interface HoldingQty {
  currency: string;
  issuer: string;
  qty: number;
}

function nameOf(currency: string): string {
  return decodeXrplCurrency(currency);
}

function isNativeCode(currency: string, native: string): boolean {
  const name = nameOf(currency);
  return name === native || (native === 'XRP' && name === 'XRP') || (native === 'XAH' && name === 'XAH');
}

/** Tokens the account still owns: free balances plus IOUs locked in its own offers. */
export function ownedLots(nativeCurrency: string, nativeAmount: number, lines: readonly Qty[], offers: readonly OrderOffer[]): Lot[] {
  const map = new Map<string, Lot>();
  const add = (currency: string, issuer: string, free: number, locked: number): void => {
    const name = nameOf(currency);
    const iss = isNativeCode(name, nativeCurrency) ? '' : issuer;
    const key = iss ? `${name}.${iss}` : name;
    const row = map.get(key) ?? { currency: name, issuer: iss, free: 0, locked: 0 };
    row.free += free;
    row.locked += locked;
    map.set(key, row);
  };
  if (Number.isFinite(nativeAmount)) add(nativeCurrency, '', nativeAmount, 0);
  for (const line of lines) {
    if (!Number.isFinite(line.value) || line.value === 0) continue;
    add(line.currency, line.issuer ?? '', line.value, 0);
  }
  for (const offer of offers) {
    if (!Number.isFinite(offer.gives.value) || !(offer.gives.value > 0)) continue;
    // Native spent by an offer is already inside the account balance.
    if (isNativeCode(offer.gives.currency, nativeCurrency)) continue;
    add(offer.gives.currency, offer.gives.issuer ?? '', 0, offer.gives.value);
  }
  return [...map.values()].filter((lot) => Math.abs(lot.free + lot.locked) > 1e-12);
}

/**
 * Mark lots in XRP.
 * `priceOf` returns a price, null when the book was checked and is empty,
 * or undefined when the price has not been loaded yet (that lot is skipped,
 * not listed as unpriced and not counted as zero).
 */
export function markWorth(
  lots: readonly Lot[],
  priceOf: (currency: string, issuer: string) => number | null | undefined,
): WorthResult {
  let pricedXrp = 0;
  const unpriced: UnpricedLot[] = [];
  for (const lot of lots) {
    const amount = lot.free + lot.locked;
    if (!Number.isFinite(amount) || Math.abs(amount) <= 1e-12) continue;
    const px = priceOf(lot.currency, lot.issuer);
    if (px === undefined) continue;
    if (px == null || !Number.isFinite(px) || px < 0) {
      unpriced.push({ currency: lot.currency, issuer: lot.issuer, amount });
      continue;
    }
    pricedXrp += amount * px;
  }
  unpriced.sort((a, b) => a.currency.localeCompare(b.currency) || a.issuer.localeCompare(b.issuer));
  return { pricedXrp, unpriced };
}

/** How far an order price is from the market, in percent. Positive is above the market. */
export function distancePct(orderPrice: number, market: number): number | null {
  if (!(orderPrice > 0) || !(market > 0) || !Number.isFinite(orderPrice) || !Number.isFinite(market)) return null;
  return ((orderPrice - market) / market) * 100;
}

/** Compact signed percent. Large distances stay readable in a narrow column. */
export function formatDistancePct(distance: number): string {
  if (!Number.isFinite(distance)) return '—';
  const sign = distance > 0 ? '+' : distance < 0 ? '-' : '';
  const abs = Math.abs(distance);
  const body = abs >= 1_000_000 ? `${(abs / 1_000_000).toFixed(1)}M` : abs >= 10_000 ? `${(abs / 1_000).toFixed(1)}k` : abs >= 100 ? abs.toFixed(0) : abs.toFixed(1);
  return `${sign}${body}%`;
}

function legPrice(currency: string, issuer: string, native: string, priceOf: (currency: string, issuer: string) => number | null): number | null {
  if (isNativeCode(currency, native)) return 1;
  const px = priceOf(nameOf(currency), issuer);
  return px != null && px > 0 && Number.isFinite(px) ? px : null;
}

/** One order, priced in XRP against the live book. Cross-currency orders use the counter asset's XRP price. */
export function priceOrder(
  offer: OrderOffer,
  priceOf: (currency: string, issuer: string) => number | null,
  native = 'XRP',
): PricedOrder | null {
  const giveName = nameOf(offer.gives.currency);
  const recvName = nameOf(offer.receives.currency);
  const giveNative = isNativeCode(giveName, native);
  const recvNative = isNativeCode(recvName, native);
  const giveIssuer = giveNative ? '' : (offer.gives.issuer ?? '');
  const recvIssuer = recvNative ? '' : (offer.receives.issuer ?? '');
  if (!(offer.gives.value > 0) || !(offer.receives.value > 0)) return null;

  if (!giveNative && recvNative) {
    const amount = offer.gives.value;
    const totalXrp = offer.receives.value;
    const priceXrp = totalXrp / amount;
    const marketXrp = legPrice(giveName, giveIssuer, native, priceOf);
    return {
      seq: offer.seq,
      side: 'sell',
      token: giveName,
      issuer: giveIssuer,
      amount,
      priceXrp,
      totalXrp,
      marketXrp,
      counter: native,
      counterPrice: priceXrp,
      counterTotal: totalXrp,
      distancePct: marketXrp == null ? null : distancePct(priceXrp, marketXrp),
    };
  }
  if (giveNative && !recvNative) {
    const amount = offer.receives.value;
    const totalXrp = offer.gives.value;
    const priceXrp = totalXrp / amount;
    const marketXrp = legPrice(recvName, recvIssuer, native, priceOf);
    return {
      seq: offer.seq,
      side: 'buy',
      token: recvName,
      issuer: recvIssuer,
      amount,
      priceXrp,
      totalXrp,
      marketXrp,
      counter: native,
      counterPrice: priceXrp,
      counterTotal: totalXrp,
      distancePct: marketXrp == null ? null : distancePct(priceXrp, marketXrp),
    };
  }
  if (!giveNative && !recvNative) {
    const counter = legPrice(recvName, recvIssuer, native, priceOf);
    const amount = offer.gives.value;
    const totalXrp = counter == null ? null : offer.receives.value * counter;
    const priceXrp = totalXrp == null ? null : totalXrp / amount;
    const marketXrp = legPrice(giveName, giveIssuer, native, priceOf);
    return {
      seq: offer.seq,
      side: 'sell',
      token: giveName,
      issuer: giveIssuer,
      amount,
      priceXrp,
      totalXrp,
      marketXrp,
      counter: recvName,
      counterPrice: offer.receives.value / amount,
      counterTotal: offer.receives.value,
      distancePct: priceXrp == null || marketXrp == null ? null : distancePct(priceXrp, marketXrp),
    };
  }
  return null;
}

/** Group resting orders by the token they buy or sell. Each order appears once. */
export function groupOrders(
  offers: readonly OrderOffer[],
  priceOf: (currency: string, issuer: string) => number | null,
  native = 'XRP',
): OrderGroup[] {
  const map = new Map<string, OrderGroup>();
  for (const offer of offers) {
    const row = priceOrder(offer, priceOf, native);
    if (!row) continue;
    const key = row.issuer ? `${row.token}.${row.issuer}` : row.token;
    const group = map.get(key) ?? {
      token: row.token,
      issuer: row.issuer,
      orders: [],
      sellAmount: 0,
      buyAmount: 0,
      pricedXrp: 0,
      unpriced: 0,
      totals: [],
    };
    group.orders.push(row);
    const slot = group.totals.find((item) => item.currency === row.counter);
    if (slot) slot.value += row.counterTotal;
    else group.totals.push({ currency: row.counter, value: row.counterTotal });
    if (row.side === 'sell') group.sellAmount += row.amount;
    else group.buyAmount += row.amount;
    if (row.totalXrp == null) group.unpriced += 1;
    else group.pricedXrp += row.totalXrp;
    map.set(key, group);
  }
  for (const group of map.values()) {
    group.totals.sort((a, b) => b.value - a.value);
    group.orders.sort((a, b) => {
      if (a.side !== b.side) return a.side === 'sell' ? -1 : 1;
      return (b.priceXrp ?? -1) - (a.priceXrp ?? -1);
    });
  }
  return [...map.values()].sort((a, b) => b.pricedXrp - a.pricedXrp || a.token.localeCompare(b.token) || a.issuer.localeCompare(b.issuer));
}

/** Add IOU amounts locked in offers onto trust-line balances. Same currency code is decoded first. */
export function mergeHoldings(lines: readonly HoldingQty[], escrow: readonly HoldingQty[]): HoldingQty[] {
  const map = new Map<string, HoldingQty>();
  const add = (currency: string, issuer: string, qty: number): void => {
    if (!Number.isFinite(qty) || qty === 0) return;
    const name = nameOf(currency);
    const key = issuer ? `${name}.${issuer}` : name;
    const row = map.get(key) ?? { currency: name, issuer, qty: 0 };
    row.qty += qty;
    map.set(key, row);
  };
  for (const line of lines) add(line.currency, line.issuer, line.qty);
  for (const lot of escrow) add(lot.currency, lot.issuer, lot.qty);
  return [...map.values()].filter((row) => row.qty > 1e-12);
}

/**
 * What a resting offer does, in the words of its card: a buy receives amount of token
 * and pays total of counter; a sell gives amount of token for total of counter.
 */
export function cancelOfferSummary(
  offer: OrderOffer,
  priceOf: (currency: string, issuer: string) => number | null,
  native = 'XRP',
): { side: 'buy' | 'sell'; amount: number; token: string; total: number; counter: string } | null {
  const order = priceOrder(offer, priceOf, native);
  if (!order) return null;
  return { side: order.side, amount: order.amount, token: order.token, total: order.counterTotal, counter: order.counter };
}
