// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Wallet session. Swapwick signs only with Xaman.
 */

import { t } from '../i18n';
import { connectXaman, disconnectXaman, forgetXamanDevice, inXapp, onXamanChange, signWithXaman, xamanDeviceRemembered, xamanState } from './xaman';
import type { LedgerId, TxJson } from './tx';
import type { SignResult } from './xaman';

export type WalletKind = 'xaman';

export interface WalletSession {
  kind: WalletKind | null;
  address: string | null;
  busy: boolean;
}

export interface WalletSignResult extends SignResult {
  engineResult?: string;
}

const session: WalletSession = { kind: null, address: null, busy: false };
const listeners = new Set<(s: WalletSession) => void>();

function emit(): void {
  for (const fn of listeners) fn({ ...session });
}

export function onWalletChange(fn: (s: WalletSession) => void): () => void {
  listeners.add(fn);
  fn({ ...session });
  return () => listeners.delete(fn);
}

export function walletSession(): WalletSession {
  return { ...session };
}

function remember(address: string | null, fillWatch: boolean): void {
  session.kind = address ? 'xaman' : null;
  session.address = address;
  session.busy = false;
  emit();
  if (fillWatch && address) fillWatchWallet(address);
}

function fillWatchWallet(address: string): void {
  const input = document.querySelector<HTMLInputElement>('#watch-wallet-addr');
  const form = input?.form;
  if (!input || !form) return;
  input.value = address;
  // The watch form is a GET form. Submitting it before its listener is attached
  // navigates the xApp off ?xapp=1. Hold the address until that listener exists.
  if (form.dataset.watchReady === '1') {
    form.requestSubmit();
    return;
  }
  form.dataset.pendingWatch = address;
}

let xappFilled = false;
onXamanChange((next) => {
  if (next.account) {
    remember(next.account, false);
    if (inXapp() && !xappFilled) {
      xappFilled = true;
      fillWatchWallet(next.account);
    }
  } else if (session.kind === 'xaman') remember(null, false);
});

export async function connectWallet(): Promise<void> {
  session.busy = true;
  emit();
  try {
    await connectXaman();
    const account = xamanState().account;
    if (account) remember(account, true);
  } finally {
    session.busy = false;
    emit();
  }
}

export async function disconnectWallet(): Promise<void> {
  if (session.kind === 'xaman') await disconnectXaman();
  session.kind = null;
  session.address = null;
  session.busy = false;
  emit();
}

export async function signWithWallet(ledger: LedgerId, tx: TxJson, onOpen?: (url: string, qr: string) => void, hooks: { onSigned?: () => void } = {}): Promise<WalletSignResult> {
  const address = session.address ?? (inXapp() ? xamanState().account : null);
  if (!address) throw new Error(inXapp() ? t('xapp.accountMissing') : 'Connect Xaman first');
  if (tx.Account && tx.Account !== address) tx.Account = address;
  return signWithXaman(ledger, tx, onOpen, hooks);
}

export function initWalletMenu(): void {
  const btn = document.querySelector<HTMLButtonElement>('#connect-wallet-btn');
  const addr = document.querySelector<HTMLElement>('#connect-wallet-addr');
  const out = document.querySelector<HTMLButtonElement>('#connect-wallet-out');
  const forget = document.querySelector<HTMLButtonElement>('#xaman-forget');
  if (!btn || !addr || !out) return;
  if (inXapp()) {
    btn.hidden = true;
    out.hidden = true;
    addr.hidden = true;
    if (forget) forget.hidden = true;
    const wrap = btn.closest<HTMLElement>('.connect-wallet');
    if (wrap) wrap.hidden = true;
    return;
  }
  const paintForget = () => {
    if (forget) forget.hidden = !xamanDeviceRemembered();
  };
  const paint = (s: WalletSession) => {
    const on = Boolean(s.address);
    addr.textContent = on ? `Xaman ${s.address!.slice(0, 6)}…${s.address!.slice(-4)}` : '';
    addr.hidden = !on;
    out.hidden = !on;
    btn.hidden = on;
    btn.disabled = s.busy;
    paintForget();
  };
  onWalletChange(paint);
  window.addEventListener('opencharts:xaman-device', paintForget);
  btn.addEventListener('click', () => {
    void connectWallet().catch((err) => {
      addr.hidden = false;
      addr.textContent = err instanceof Error ? err.message : String(err);
    });
  });
  out.addEventListener('click', () => void disconnectWallet());
  forget?.addEventListener('click', () => forgetXamanDevice());
}
