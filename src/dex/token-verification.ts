// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { VERIFIED_RWA, type VerifiedRwa } from '../config/verifiedRWA';
import { decodeXrplCurrency, encodeXrplCurrency } from '../sources/ledger-tokens';

export type TokenStatus = 'verified' | 'unverified' | 'impersonation';

export interface TokenQuery {
  /** Ledger currency code, or the canonical text that encodes to it. */
  currencyCode: string;
  issuer?: string;
  /** Display name. Compared only against whitelist names, never used as a ticker match by itself. */
  name?: string;
}

/** Major stock tickers. An issued token using one of these, without a whitelist hit, is treated as impersonation. */
export const WELL_KNOWN_STOCKS: readonly string[] = [
  'AAPL', 'MSFT', 'AMZN', 'GOOGL', 'GOOG', 'META', 'TSLA', 'NVDA', 'AVGO', 'BRK',
  'JPM', 'V', 'UNH', 'LLY', 'XOM', 'MA', 'COST', 'NFLX', 'AMD', 'COIN',
];

const STOCKS = new Set(WELL_KNOWN_STOCKS);

function canonical(code: string): string {
  return encodeXrplCurrency(code.trim());
}

function sameCode(entry: VerifiedRwa, currencyCode: string): boolean {
  const stored = canonical(entry.currencyCode);
  const input = canonical(currencyCode);
  return stored === input && stored === canonical(entry.currencyCode);
}

function ticker(code: string): string {
  return decodeXrplCurrency(code.trim()).toUpperCase();
}

/**
 * verified: exact currency code and issuer are on the whitelist.
 * impersonation: ticker or name hits a whitelist entry, or the ticker is a
 * well-known stock, and the issuer is not that entry's issuer.
 * unverified: anything else, including a bare ticker with no collision.
 */
export function verifyToken(query: TokenQuery): TokenStatus {
  const code = query.currencyCode.trim();
  if (!code) return 'unverified';
  const issuer = query.issuer?.trim() ?? '';
  const exact = VERIFIED_RWA.find((entry) => entry.issuer === issuer && sameCode(entry, code));
  if (exact) return 'verified';

  const tok = ticker(code);
  const name = query.name?.trim().toLowerCase() ?? '';
  const tickerHit = VERIFIED_RWA.some((entry) => entry.ticker.toUpperCase() === tok && entry.issuer !== issuer);
  const nameHit = name.length > 0 && VERIFIED_RWA.some((entry) => entry.name.toLowerCase() === name && entry.issuer !== issuer);
  const stockHit = STOCKS.has(tok);
  if (tickerHit || nameHit || stockHit) return 'impersonation';
  return 'unverified';
}


/** A verified stablecoin (RLUSD) is not labelled RWA. Other verified tokens keep the RWA badge. */
export function verifiedIsStablecoin(query: TokenQuery): boolean {
  const code = query.currencyCode.trim();
  const issuer = query.issuer?.trim() ?? '';
  if (!code || !issuer) return false;
  const exact = VERIFIED_RWA.find((entry) => entry.issuer === issuer && sameCode(entry, code));
  return exact?.kind === 'stablecoin';
}

export function verificationBadge(status: TokenStatus): string {
  if (status === 'verified') return '<span class="rwa-badge">Verified RWA</span>';
  if (status === 'impersonation') return '<span class="rwa-badge is-bad">Impersonation</span>';
  return '';
}

/** Worst status of the issued legs. Native XRP has no issuer and is ignored. */
export function pairVerificationBadge(base: string, baseIssuer: string | undefined, quote: string, quoteIssuer: string | undefined): string {
  const statuses: TokenStatus[] = [];
  if (baseIssuer) statuses.push(verifyToken({ currencyCode: base, issuer: baseIssuer }));
  if (quoteIssuer) statuses.push(verifyToken({ currencyCode: quote, issuer: quoteIssuer }));
  if (statuses.includes('impersonation')) return verificationBadge('impersonation');
  const legs: TokenQuery[] = [];
  if (baseIssuer) legs.push({ currencyCode: base, issuer: baseIssuer });
  if (quoteIssuer) legs.push({ currencyCode: quote, issuer: quoteIssuer });
  const rwa = legs.some((leg) => verifyToken(leg) === 'verified' && !verifiedIsStablecoin(leg));
  if (rwa) return verificationBadge('verified');
  return '';
}
