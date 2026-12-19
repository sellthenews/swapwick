// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { XRPL_DEFAULT_PAIR, encodeXrplCurrency, decodeXrplCurrency, type DexPairRef } from './sources/ledger-tokens';

/**
 * Known USD stablecoins on XRPL. Their XRP pools are always shown and opened as XRP priced in the
 * stablecoin (XRP/RLUSD, XRP/USDC: 1 XRP costs X stablecoin), never as the stablecoin priced in XRP.
 */
export const USD_STABLECOINS: ReadonlyArray<{ ticker: string; issuer: string }> = [
  { ticker: 'RLUSD', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De' },
  { ticker: 'USDC', issuer: 'rGm7WCVp9gb4jZHWTEtGUr4dd74z2XuWhE' },
];

export function usdStablecoin(currencyOrCode: string, issuer: string | undefined): { ticker: string; issuer: string } | null {
  if (!issuer) return null;
  const code = decodeXrplCurrency(currencyOrCode).toUpperCase();
  return USD_STABLECOINS.find((s) => s.issuer === issuer && s.ticker === code) ?? null;
}

/** Pair id that opens XRP priced in the stablecoin, or null when the token is not a known USD stablecoin. */
export function stablecoinXrpPairId(currencyOrCode: string, issuer: string | undefined, address: string): string | null {
  const stable = usdStablecoin(currencyOrCode, issuer);
  if (!stable) return null;
  if (stable.ticker === 'RLUSD') return XRPL_DEFAULT_PAIR.id;
  return `gt:xrpl:${address}:inv`;
}

/** Rewrites an XRPL TOKEN/XRP pair for a known USD stablecoin into XRP/TOKEN (inverted). Other pairs are returned unchanged. */
export function orientStablecoinPair(pair: DexPairRef): DexPairRef {
  if (pair.networkId !== 'xrpl' || pair.invert || pair.base.toUpperCase() === 'XRP') return pair;
  const stable = usdStablecoin(pair.base, pair.baseIssuer);
  if (!stable) return pair;
  if (stable.ticker === 'RLUSD') return { ...XRPL_DEFAULT_PAIR, ...(pair.name ? { name: pair.name } : {}) };
  const address = pair.kind === 'gt' && (pair.address || pair.native) ? (pair.address || pair.native)! : `${encodeXrplCurrency(pair.base)}.${pair.baseIssuer}_XRP`;
  return {
    ...pair,
    kind: 'gt',
    native: address,
    address,
    id: `gt:xrpl:${address}:inv`,
    label: `XRP/${stable.ticker}`,
    base: 'XRP',
    quote: stable.ticker,
    baseIssuer: undefined,
    quoteIssuer: stable.issuer,
    invert: true,
  };
}
