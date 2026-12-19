import { stablecoinXrpPairId, usdStablecoin } from './usd-stable';
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import type { SymbolInfo } from './sources/catalog';

/** Token search categories on XRPL. Issuers and currency codes as verified from the issuers' xrp-ledger.toml files. */
export type TokenCategory = 'rwa' | 'stablecoin';

export interface CategoryToken {
  ticker: string;
  name: string;
  issuer: string;
  currency: string;
  category: TokenCategory;
}

export const CATEGORY_TOKENS: CategoryToken[] = [
  { ticker: 'OUSG', name: 'Ondo Short-Term US Govt Fund', issuer: 'rHuiXXjHLpMP8ZE9sSQU5aADQVWDwv6h5p', currency: '4F55534700000000000000000000000000000000', category: 'rwa' },
  { ticker: 'NEXF', name: 'NexFotonics', issuer: 'rLP4u2mkmqbSUhjnDJvDqawMdccdC4pp7x', currency: '4E45584600000000000000000000000000000000', category: 'rwa' },
  { ticker: 'XAUa', name: 'Assetiko Gold', issuer: 'rJanYBNcgXZFRqTNcaY5AoPdSEgveJofGw', currency: '5841556100000000000000000000000000000000', category: 'rwa' },
  { ticker: 'XAGa', name: 'Assetiko Silver', issuer: 'rQJ1EbtepKKzx4sBCUtPjvSk8CfiAx2H8e', currency: '5841476100000000000000000000000000000000', category: 'rwa' },
  { ticker: 'XPTa', name: 'Assetiko Platinum', issuer: 'rGE4oF6VCDPj48ghZYb9uEQwGQ1beqoTJo', currency: '5850546100000000000000000000000000000000', category: 'rwa' },
  { ticker: 'RLUSD', name: 'Ripple USD', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De', currency: '524C555344000000000000000000000000000000', category: 'stablecoin' },
  { ticker: 'USDC', name: 'Circle USDC', issuer: 'rGm7WCVp9gb4jZHWTEtGUr4dd74z2XuWhE', currency: '5553444300000000000000000000000000000000', category: 'stablecoin' },
];

/** Same id form as the other XRPL GeckoTerminal search rows: TOKEN priced in XRP. */
export function categoryPairId(token: CategoryToken): string {
  const address = token.currency + '.' + token.issuer + '_XRP';
  // USD stablecoins open as XRP priced in the stablecoin (XRP/RLUSD, XRP/USDC).
  return stablecoinXrpPairId(token.currency, token.issuer, address) ?? 'gt:xrpl:' + address;
}

export function categorySymbol(token: CategoryToken): SymbolInfo {
  const id = categoryPairId(token);
  const stable = token.category === 'stablecoin' && usdStablecoin(token.currency, token.issuer);
  return {
    sourceId: 'dex',
    id,
    native: token.currency + '.' + token.issuer + '_XRP',
    base: stable ? 'XRP' : token.ticker,
    quote: stable ? token.ticker : 'XRP',
    label: stable ? 'XRP/' + token.ticker : token.ticker + '/XRP',
    wsname: token.name,
    kind: 'crypto',
    name: 'xrpl',
    search: (token.ticker + ' ' + token.name + ' ' + token.issuer + ' ' + token.currency + ' ' + token.category).toLowerCase(),
  };
}

export function categoryOfQuery(query: string): TokenCategory | null {
  const q = query.trim().toLowerCase();
  if (q === 'rwa') return 'rwa';
  if (q === 'stablecoin' || q === 'stablecoins') return 'stablecoin';
  return null;
}

function matches(token: CategoryToken, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (token.ticker + ' ' + token.name + ' ' + token.issuer).toLowerCase().includes(q);
}

/**
 * Rows to add for the search dialog. On a category tab: that category (filtered by the query).
 * On the XRPL tab: the category named by the query ("rwa", "stablecoin"), plus tokens whose ticker or name matches.
 */
export function categoryResults(tab: string, query: string, networkId: string): SymbolInfo[] {
  if (networkId !== 'xrpl') return [];
  if (tab === 'rwa' || tab === 'stablecoin') {
    const q = categoryOfQuery(query) === tab ? '' : query;
    return CATEGORY_TOKENS.filter((t) => t.category === tab && matches(t, q)).map(categorySymbol);
  }
  if (tab !== 'xrpl' && tab !== 'dex') return [];
  const named = categoryOfQuery(query);
  if (named) return CATEGORY_TOKENS.filter((t) => t.category === named).map(categorySymbol);
  return [];
}
