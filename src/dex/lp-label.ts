// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Display name of an AMM LP token: "LP-XRP/RLUSD" instead of the 03… hex currency.
 * The pool behind the LP token is its issuer (the AMM account), read once with amm_info.
 */

import { AMM_LP_CURRENCY_RE, lpPoolFromAmmInfo } from './account-amm-pools';
import { getDexNetwork } from '../sources/dex-networks';
import { ledgerRpc } from '../sources/ledger-rpc';
import { decodeXrplCurrency } from '../sources/ledger-tokens';

const cache = new Map<string, string | null>();
const pending = new Set<string>();

export const LP_LABEL_EVENT = 'swapwick:lp-label';

export function isLpCurrency(currency: string | null | undefined): boolean {
  return typeof currency === 'string' && AMM_LP_CURRENCY_RE.test(currency);
}

function assetCode(asset: { currency: string }): string {
  return decodeXrplCurrency(asset.currency);
}

/** "LP-XRP/RLUSD" when the pool is known, otherwise "LP". Never the hex currency. */
export function lpTokenLabel(ledger: string, ammAccount: string | undefined, onReady?: () => void): string {
  if (!ammAccount) return 'LP';
  const key = `${ledger}:${ammAccount}`;
  const known = cache.get(key);
  if (known) return known;
  if (known === null) return 'LP';
  if (!pending.has(key)) {
    pending.add(key);
    const net = getDexNetwork(ledger === 'xahau' ? 'xahau' : 'xrpl');
    if (!net) {
      pending.delete(key);
      cache.set(key, null);
    } else {
      void ledgerRpc<Record<string, unknown>>(net, 'amm_info', { amm_account: ammAccount, ledger_index: 'validated' })
        .then((res) => {
          const pool = lpPoolFromAmmInfo(res, ledger === 'xahau' ? 'XAH' : 'XRP');
          cache.set(key, pool ? `LP-${assetCode(pool.assets[0])}/${assetCode(pool.assets[1])}` : null);
        })
        .catch(() => {
          cache.set(key, null);
        })
        .finally(() => {
          pending.delete(key);
          window.dispatchEvent(new Event(LP_LABEL_EVENT));
          onReady?.();
        });
    }
  }
  return 'LP';
}

/** Remember a pool name already known to the DEX panel, so other lists do not ask again. */
export function rememberLpTokenLabel(ledger: string, ammAccount: string, a: string, b: string): void {
  if (!ammAccount || !a || !b) return;
  cache.set(`${ledger}:${ammAccount}`, `LP-${a}/${b}`);
}
