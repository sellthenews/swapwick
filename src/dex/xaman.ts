// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Xaman sign-in and signing. Swapwick never sees keys: it hands plain transaction
 * JSON to Xaman, the user checks and signs it in the Xaman app.
 *
 * Only the public API key is used (the OAuth2 client id, PKCE flow). It comes from the
 * build env `VITE_XAMAN_API_KEY` or from the Worker `/xaman/config`. Without it the
 * connect button stays disabled. An API secret is never needed or accepted here.
 */

import { getStocksProxyUrl } from '../config';
import { setXappOttLocale, t } from '../i18n';
import { CLASSIC_ADDRESS_RE, decodeXrplCurrency } from '../sources/ledger-tokens';
import { httpFromNodeWss, setPreferredLedgerHttp } from '../sources/ledger-rpc';
import type { LedgerId, TxJson } from './tx';
import { NATIVE } from './tx';
import { xappActive } from './xapp';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SDK_URL = `${import.meta.env?.BASE_URL ?? '/'}vendor/xumm-1.8.1.min.js`;

export interface XamanState {
  configured: boolean;
  account: string | null;
  busy: boolean;
}

export interface SignResult {
  signed: boolean;
  txid?: string;
  /** Ledger engine code from the Xaman payload websocket, such as tesSUCCESS. */
  engineResult?: string;
  network?: string;
  /** Classic address from a SignIn payload. */
  account?: string;
  /** Why a sign request closed without a successful send. */
  reason?: string;
}

function textField(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

/**
 * Decide a sign request from one websocket message. A signed payload stays open
 * until the message carries the engine result. Cancel, decline, and expiry close it.
 * Nothing here fetches the payload again.
 */
export function signOutcomeFromPayloadEvent(
  data: Record<string, unknown>,
  payload?: { response?: { txid?: string | null; dispatched_result?: string | null } } | null,
): SignResult | undefined {
  const response = payload?.response;
  const engine = textField(data.dispatched_result) || textField(response?.dispatched_result);
  const txid = textField(data.txid) || textField(response?.txid) || undefined;
  const reason = textField(data.reason);
  if (data.expired === true) return { signed: false, reason: 'timeout', txid, engineResult: engine || undefined };
  if (data.signed === false || reason === 'DECLINED') return { signed: false, reason: 'rejected', txid, engineResult: engine || undefined };
  const signed = data.signed === true || reason === 'SIGNED';
  if (signed && engine) return { signed: true, txid, engineResult: engine };
  return undefined;
}

/** What Xaman returns when the app asks for a payload by id. */
export interface PayloadRecord {
  meta?: { signed?: boolean; cancelled?: boolean; expired?: boolean; resolved?: boolean };
  response?: { txid?: string | null; dispatched_result?: string | null };
}

/**
 * Decide a sign request from the stored payload, for when the websocket message was lost.
 * Undefined means the record does not say yet, so nothing is claimed either way.
 */
export function signOutcomeFromRecord(record: PayloadRecord | null | undefined): SignResult | undefined {
  const meta = record?.meta;
  if (!meta) return undefined;
  const txid = textField(record?.response?.txid) || undefined;
  const engine = textField(record?.response?.dispatched_result) || undefined;
  if (meta.signed === true && txid) return { signed: true, txid, engineResult: engine };
  if (meta.expired === true) return { signed: false, reason: 'timeout' };
  if (meta.signed === false && (meta.cancelled === true || meta.resolved === true)) return { signed: false, reason: 'rejected' };
  return undefined;
}

interface XummLike {
  on(event: string, fn: (...args: unknown[]) => void): void;
  off?(event: string, fn: (...args: unknown[]) => void): void;
  authorize(): Promise<unknown>;
  logout(): Promise<void>;
  user: {
    account: Promise<string | undefined>;
    networkType?: Promise<string | undefined>;
    networkId?: Promise<number | string | undefined>;
  };
  environment?: {
    ott?: Promise<XamanOtt | null>;
  };
  payload?: {
    create(body: unknown, returnErrors?: boolean): Promise<{ uuid?: string } | null>;
    get(uuid: string): Promise<PayloadRecord | null>;
    cancel?(uuid: string): Promise<unknown>;
    createAndSubscribe(
      body: unknown,
      cb: (ev: { data: Record<string, unknown>; payload?: unknown }) => unknown,
    ): Promise<{ created: XamanCreated; resolved: Promise<unknown> }>;
  };
  xapp?: {
    openSignRequest(opts: { uuid: string }): Promise<unknown>;
    openBrowser(opts: { url: string }): Promise<unknown>;
    close?(payload?: unknown): Promise<unknown>;
    /** xApp events. 'payload' fires when the sign sheet resolves: { uuid, reason: 'SIGNED' | 'DECLINED' }. */
    on?(event: string, fn: (...args: unknown[]) => void): void;
    off?(event: string, fn: (...args: unknown[]) => void): void;
  };
}

let apiKeyPromise: Promise<string | null> | null = null;
let sdk: XummLike | null = null;
const state: XamanState = { configured: false, account: null, busy: false };
const listeners = new Set<(s: XamanState) => void>();

function emit(): void {
  for (const fn of listeners) fn({ ...state });
  if (state.account) hideAccountNote();
}

export function onXamanChange(fn: (s: XamanState) => void): () => void {
  listeners.add(fn);
  fn({ ...state });
  return () => listeners.delete(fn);
}

export function xamanState(): XamanState {
  return { ...state };
}

const KEY_TIMEOUT_MS = 6_000;
const XAPP_ACCOUNT_TIMEOUT_MS = 10_000;

/** Public API key only. Anything that does not look like a key is ignored. A failure is not cached. */
export function getXamanApiKey(): Promise<string | null> {
  if (apiKeyPromise) return apiKeyPromise;
  const pending = (async () => {
    const fromBuild = String(import.meta.env?.VITE_XAMAN_API_KEY ?? '').trim();
    if (UUID_RE.test(fromBuild)) return fromBuild;
    const base = getStocksProxyUrl();
    if (!base) return null;
    try {
      const res = await fetch(`${base}/xaman/config`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(KEY_TIMEOUT_MS) });
      if (!res.ok) return null;
      const body = (await res.json()) as { apiKey?: unknown };
      return typeof body.apiKey === 'string' && UUID_RE.test(body.apiKey) ? body.apiKey : null;
    } catch {
      return null;
    }
  })();
  apiKeyPromise = pending;
  void pending.then((key) => {
    // Try the Worker again next time instead of keeping a failed or timed-out answer.
    if (!key && apiKeyPromise === pending) apiKeyPromise = null;
  });
  return pending;
}

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src;
    el.async = true;
    el.onload = () => resolve();
    el.onerror = () => reject(new Error('Could not load the Xaman SDK'));
    document.head.appendChild(el);
  });
}

async function ensureSdk(): Promise<XummLike | null> {
  if (sdk) return sdk;
  const key = await getXamanApiKey();
  if (!key) return null;
  const w = window as unknown as { Xumm?: new (key: string) => XummLike };
  if (!w.Xumm) await loadScript(SDK_URL);
  if (!w.Xumm) return null;
  sdk = new w.Xumm(key);
  const refresh = async () => {
    const live = (await sdk?.user.account) || null;
    if (inXapp()) {
      if (live) state.account = live;
    } else {
      state.account = live || readSavedAccount();
    }
    emit();
  };
  sdk.on('success', () => void refresh());
  sdk.on('retrieved', () => void refresh());
  sdk.on('networkswitch', (...args: unknown[]) => {
    const data = (args[0] ?? {}) as Record<string, unknown>;
    observeXamanNetwork(data.networkType ?? data.network ?? data.nodetype, data.networkId ?? data.networkid, data.nodewss ?? data.nodeWss);
  });
  sdk.on('logout', () => {
    if (!inXapp()) forgetDesktopAccount();
    state.account = null;
    emit();
  });
  return sdk;
}

/** Check the key once at start; pick up a session kept from an earlier visit. */
export function inXapp(): boolean {
  return xappActive();
}

export function xappOtt(): string | null {
  if (typeof location === 'undefined') return null;
  const token = new URLSearchParams(location.search).get('xAppToken')?.trim() ?? '';
  return token || null;
}

export interface XamanOtt {
  account?: string;
  accountaccess?: string;
  nodetype?: string;
  networkid?: number;
  nodewss?: string;
  locale?: string;
  language?: string;
  account_info?: { account?: string };
}

/** The OTT account is a login only when Xaman granted full access. */
export function accountFromXamanOtt(ott: XamanOtt | null | undefined): string | null {
  if (!ott || String(ott.accountaccess ?? '').toUpperCase() !== 'FULL') return null;
  const account = ott.account || ott.account_info?.account || '';
  return account || null;
}

/** The xApp OTT names the ledger. Testnet and Devnet are not treated as XRPL mainnet. */
export type XamanNetworkKind = 'xrpl' | 'xahau' | 'testnet' | 'devnet';

export function ledgerFromXamanNetwork(nodetype: unknown, networkId: unknown, nodewss?: unknown): XamanNetworkKind | null {
  const name = String(nodetype ?? '').toUpperCase();
  const socket = String(nodewss ?? '').toLowerCase();
  if (name.includes('TESTNET') || socket.includes('testnet')) return 'testnet';
  if (name.includes('DEVNET') || socket.includes('devnet') || socket.includes('altnet')) return 'devnet';
  const id = typeof networkId === 'number'
    ? networkId
    : typeof networkId === 'string' && networkId.trim() !== ''
      ? Number(networkId)
      : NaN;
  if (id === 21337 || name.includes('XAHAU') || socket.includes('xahau')) return 'xahau';
  if (id === 0 || name.includes('MAINNET') || name.includes('XRPL') || /xrpl|ripple\.com/.test(socket)) return 'xrpl';
  return null;
}

let xappLedger: 'xrpl' | 'xahau' | null = null;
let xappBlocked: 'testnet' | 'devnet' | null = null;
const ledgerListeners = new Set<(ledger: 'xrpl' | 'xahau') => void>();
const blockListeners = new Set<(kind: 'testnet' | 'devnet' | null) => void>();

export function currentXappLedger(): 'xrpl' | 'xahau' | null {
  return xappLedger;
}

export function xappUnsupportedNetwork(): 'testnet' | 'devnet' | null {
  return xappBlocked;
}

export function onXappLedger(fn: (ledger: 'xrpl' | 'xahau') => void): () => void {
  ledgerListeners.add(fn);
  if (xappLedger) fn(xappLedger);
  return () => ledgerListeners.delete(fn);
}

export function onXappLedgerBlock(fn: (kind: 'testnet' | 'devnet' | null) => void): () => void {
  blockListeners.add(fn);
  fn(xappBlocked);
  return () => blockListeners.delete(fn);
}

function publishXappLedger(ledger: 'xrpl' | 'xahau'): void {
  xappLedger = ledger;
  xappBlocked = null;
  for (const fn of ledgerListeners) fn(ledger);
  for (const fn of blockListeners) fn(null);
}

function observeXamanNetwork(nodetype: unknown, networkId: unknown, nodewss?: unknown): void {
  const kind = ledgerFromXamanNetwork(nodetype, networkId, nodewss);
  const http = typeof nodewss === 'string' ? httpFromNodeWss(nodewss) : null;
  if (kind === 'xrpl' || kind === 'xahau') {
    const host = http ? new URL(http).hostname : '';
    const matches = http && (kind === 'xahau' ? host.includes('xahau') : !host.includes('xahau'));
    setPreferredLedgerHttp(kind, matches ? http : null);
    publishXappLedger(kind);
    return;
  }
  setPreferredLedgerHttp('xrpl', null);
  setPreferredLedgerHttp('xahau', null);
  if (kind === 'testnet' || kind === 'devnet') {
    xappLedger = null;
    xappBlocked = kind;
    for (const fn of blockListeners) fn(kind);
  }
}

/** One line under the header with an optional "Try again" button. */
function showXamanNote(kind: 'key' | 'account' | null, text = ''): void {
  const note = document.querySelector<HTMLElement>('#xaman-config-note');
  if (!note) return;
  if (!kind) {
    note.hidden = true;
    note.textContent = '';
    delete note.dataset.kind;
    return;
  }
  note.dataset.kind = kind;
  note.textContent = '';
  const msg = document.createElement('span');
  msg.textContent = text;
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'xaman-retry';
  retry.textContent = t('xapp.tryAgain');
  retry.addEventListener('click', () => {
    retry.disabled = true;
    void retryXaman();
  });
  note.append(msg, ' ', retry);
  note.hidden = false;
}

function hideAccountNote(): void {
  const note = document.querySelector<HTMLElement>('#xaman-config-note');
  if (note?.dataset.kind === 'account' && state.account) showXamanNote(null);
}

let initRun: Promise<void> | null = null;
let accountRetries = 0;

/**
 * "Try again": fetch the key again, then read the xApp account again. Each run shows the note
 * again (with a fresh button) if it still fails. When the SDK is up but the account still does
 * not come after one retry, reload the xApp page so Xaman hands over a new session.
 */
async function retryXaman(): Promise<void> {
  const inside = inXapp() || Boolean(xappOtt());
  if (inside && sdk && state.configured && !state.account && accountRetries >= 1) {
    location.reload();
    return;
  }
  if (sdk && !state.account) accountRetries += 1;
  await initXamanOnce().catch(() => undefined);
}

export function initXaman(): Promise<void> {
  if (!initRun) {
    initRun = initXamanOnce().finally(() => {
      initRun = null;
    });
  }
  return initRun;
}

async function initXamanOnce(): Promise<void> {
  const key = await getXamanApiKey();
  state.configured = Boolean(key);
  emit();
  const inside = inXapp() || Boolean(xappOtt());
  if (!key) {
    showXamanNote('key', t('xapp.notReady'));
    emit();
    return;
  }
  showXamanNote(null);
  if (!inside) {
    const saved = readSavedAccount();
    if (saved) state.account = saved;
  }
  if (inside || localStorage.getItem('opencharts:xaman-used') === '1' || state.account) {
    // In the xApp the account must arrive. If it does not within the timeout, say so and offer a retry.
    // The read keeps going; a late account hides the note.
    let accountTimer = 0;
    if (inside) {
      accountTimer = window.setTimeout(() => {
        if (!state.account) showXamanNote('account', t('xapp.noAccount'));
      }, XAPP_ACCOUNT_TIMEOUT_MS);
    }
    try {
      const ready = await ensureSdk();
      if (inside && !ready) showXamanNote('account', t('xapp.noAccount'));
      if (inside && ready) {
        let ott = await ready.environment?.ott?.catch(() => null) ?? null;
        if (!accountFromXamanOtt(ott)) ott = await ready.environment?.ott?.catch(() => null) ?? null;
        setXappOttLocale(textField(ott?.locale) || textField(ott?.language));
        const fromUser = (await ready.user.account) || '';
        state.account = accountFromXamanOtt(ott) || (CLASSIC_ADDRESS_RE.test(fromUser) ? fromUser : null);
        const networkType = (await ready.user.networkType) ?? ott?.nodetype;
        const networkId = (await ready.user.networkId) ?? ott?.networkid;
        const nodewss = ott?.nodewss;
        observeXamanNetwork(networkType ?? ott?.nodetype, networkId ?? ott?.networkid, nodewss);
        const store = (ready as XummLike & { userstore?: { get: (key: string) => Promise<unknown>; set: (key: string, value: unknown) => Promise<unknown> } }).userstore ?? null;
        rememberXappUserStore(store);
        if (state.account && store) {
          const { hydrateXappState } = await import('./account-scope');
          await hydrateXappState(state.account, store);
        }
        // Saved xApp state can restore an older network. The live Xaman network wins.
        observeXamanNetwork(networkType ?? ott?.nodetype, networkId ?? ott?.networkid, nodewss);
        if (!state.account) showXamanNote('account', t('xapp.noAccount'));
      }
    } catch {
      /* stays signed out; do not open a QR */
      if (inside) showXamanNote('account', t('xapp.noAccount'));
    } finally {
      window.clearTimeout(accountTimer);
    }
    emit();
    hideAccountNote();
  }
}

/** XRPScan and other external links. Inside an xApp this opens Xaman's browser. */
function postXapp(command: string, extra?: Record<string, unknown>): void {
  const payload = JSON.stringify({ command, ...extra });
  const view = window as Window & { ReactNativeWebView?: { postMessage: (message: string) => void } };
  if (view.ReactNativeWebView?.postMessage) {
    view.ReactNativeWebView.postMessage(payload);
    return;
  }
  window.parent.postMessage(payload, '*');
}

export async function openXappBrowser(url: string): Promise<void> {
  if (inXapp()) {
    const ready = sdk ?? (await ensureSdk().catch(() => null));
    if (ready?.xapp) {
      await ready.xapp.openBrowser({ url });
      return;
    }
    postXapp('openBrowser', { url });
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

/** Leave the xApp. Does not push history, so the wallet back gesture still works. */
export function closeXapp(): void {
  const xapp = sdk?.xapp;
  if (xapp?.close) {
    void Promise.resolve(xapp.close()).catch(() => postXapp('close'));
    return;
  }
  postXapp('close');
}

export async function connectXaman(): Promise<void> {
  const s = await ensureSdk();
  if (!s) throw new Error('Xaman is not configured yet');
  state.busy = true;
  emit();
  try {
    if (inXapp()) {
      state.account = (await s.user.account) ?? null;
      return;
    }
    cancelPendingXamanSign();
    // The browser SDK will not create a later payload (OfferCreate and the rest)
    // until this OAuth login resolves. SignIn is not a website connect.
    const login = await s.authorize();
    if (login instanceof Error) throw login;
    const account = (await s.user.account) || null;
    if (account) rememberDesktopAccount(account);
  } finally {
    state.busy = false;
    emit();
  }
}

const USER_TOKEN_KEY = 'opencharts:xaman-user-token';
const ACCOUNT_KEY = 'opencharts:xaman-account';
const IOC_FLAG = 0x00020000;
const SELL_FLAG = 0x00080000;

export interface XamanCreated {
  uuid?: string;
  pushed?: boolean;
  next?: { always?: string };
  refs?: { qr_png?: string };
}

export interface SignSummary {
  line: string;
  detail: string;
}

interface ShownAmount {
  text: string;
  code: string;
}

const PUSH_STORE_KEY = 'swapwickpushtoken';
let memoryToken = '';
let xappUserStore: { get: (key: string) => Promise<unknown>; set: (key: string, value: unknown) => Promise<unknown> } | null = null;

/** Inside an xApp the push token lives in the Xaman user store, never in localStorage. */
export function rememberXappUserStore(store: { get: (key: string) => Promise<unknown>; set: (key: string, value: unknown) => Promise<unknown> } | null): void {
  xappUserStore = store;
  if (!store || !inXapp()) return;
  void store.get(PUSH_STORE_KEY).then((value) => {
    if (typeof value === 'string' && UUID_RE.test(value)) {
      memoryToken = value;
      window.dispatchEvent(new CustomEvent('opencharts:xaman-device'));
    }
  }).catch(() => undefined);
}

/** A remembered phone gets a push. The token never goes to the worker or the console. */
export function xamanDeviceRemembered(): boolean {
  return readUserToken() !== '';
}

export function forgetXamanDevice(): void {
  if (inXapp()) {
    memoryToken = '';
    void xappUserStore?.set(PUSH_STORE_KEY, '').catch(() => undefined);
  } else {
    try {
      localStorage.removeItem(USER_TOKEN_KEY);
    } catch {
      /* ignore */
    }
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('opencharts:xaman-device'));
}

function readSavedAccount(): string | null {
  if (inXapp()) return null;
  try {
    const value = localStorage.getItem(ACCOUNT_KEY) ?? '';
    return CLASSIC_ADDRESS_RE.test(value) ? value : null;
  } catch {
    return null;
  }
}

function rememberDesktopAccount(account: string): void {
  if (!CLASSIC_ADDRESS_RE.test(account)) return;
  try {
    localStorage.setItem('opencharts:xaman-used', '1');
    localStorage.setItem(ACCOUNT_KEY, account);
  } catch {
    /* ignore */
  }
  state.account = account;
}

function forgetDesktopAccount(): void {
  try {
    localStorage.removeItem(ACCOUNT_KEY);
    localStorage.removeItem('opencharts:xaman-used');
  } catch {
    /* ignore */
  }
}

/** Account named by a SignIn websocket message. */
export function accountFromSignPayload(data: Record<string, unknown>, payload?: unknown): string {
  const body = payload as { response?: { account?: unknown } } | undefined;
  for (const value of [data.account, body?.response?.account]) {
    const text = textField(value);
    if (CLASSIC_ADDRESS_RE.test(text)) return text;
  }
  return '';
}

function readUserToken(): string {
  if (inXapp()) return memoryToken;
  try {
    const value = localStorage.getItem(USER_TOKEN_KEY) ?? '';
    return UUID_RE.test(value) ? value : '';
  } catch {
    return '';
  }
}

function storeUserToken(token: string): void {
  if (!UUID_RE.test(token)) return;
  if (inXapp()) {
    memoryToken = token;
    void xappUserStore?.set(PUSH_STORE_KEY, token).catch(() => undefined);
  } else {
    try {
      localStorage.setItem(USER_TOKEN_KEY, token);
    } catch {
      /* ignore */
    }
  }
  window.dispatchEvent(new CustomEvent('opencharts:xaman-device'));
}

function issuedUserToken(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const token = (payload as { application?: { issued_user_token?: unknown } }).application?.issued_user_token;
  return typeof token === 'string' && UUID_RE.test(token) ? token : '';
}

/** Invalid or expired push tokens. Transaction-type errors are not token errors. */
export function userTokenRejected(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  if (/user[_\s-]?token/i.test(message)) return true;
  const code = Number(message.match(/error code (\d+)/i)?.[1]);
  return code === 811 || code === 812 || code === 813 || code === 814;
}

/** Xaman's QR image, or the image URL derived from the sign link. */
export function xamanQrSrc(created: XamanCreated): string {
  const png = created.refs?.qr_png?.trim() ?? '';
  if (png) return png;
  const always = created.next?.always?.trim() ?? '';
  if (!always) return '';
  const bare = always.replace(/\/$/, '');
  return `${bare}_q.png`;
}

export function signStatusLabel(data: Record<string, unknown>): string | null {
  if (data.expired === true) return t('xapp.expired');
  if (data.signed === false || data.reason === 'DECLINED') return t('xapp.rejected');
  if (data.signed === true || data.reason === 'SIGNED') return t('xapp.signed');
  if (data.opened === true) return t('xapp.opened');
  return null;
}

function signVisual(data: Record<string, unknown>): 'bad' | 'ok' | 'waiting' | null {
  if (data.expired === true || data.signed === false || data.reason === 'DECLINED') return 'bad';
  if (data.signed === true || data.reason === 'SIGNED') return 'ok';
  if (data.opened === true) return 'waiting';
  return null;
}

function groupNum(n: number): string {
  if (!Number.isFinite(n)) return '';
  const abs = Math.abs(n);
  const max = abs >= 100 ? 2 : abs >= 1 ? 4 : 8;
  return n.toLocaleString('en-US', { maximumFractionDigits: max });
}

function shownAmount(raw: unknown, native: string): ShownAmount | null {
  if (typeof raw === 'string' && /^\d+$/.test(raw)) return { text: groupNum(Number(raw) / 1_000_000), code: native };
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as { currency?: unknown; value?: unknown };
  if (typeof row.value !== 'string') return null;
  const code = decodeXrplCurrency(String(row.currency ?? ''));
  const n = Number(row.value);
  return { text: Number.isFinite(n) ? groupNum(n) : row.value, code: code || native };
}

function amountPhrase(shown: ShownAmount | null): string {
  return shown ? `${shown.text} ${shown.code}` : '';
}

function shortAccount(account: string): string {
  return account.length > 12 ? `${account.slice(0, 4)}…${account.slice(-4)}` : account;
}

/** Plain-English line for the desktop sign card. */
export function describeSign(tx: TxJson, ledger: LedgerId): SignSummary {
  const native = NATIVE[ledger];
  const network = ledger === 'xahau' ? 'Xahau' : 'XRPL';
  const account = typeof tx.Account === 'string' ? tx.Account : '';
  const detail = account ? `${network} · ${shortAccount(account)}` : network;
  const flags = Number(tx.Flags) || 0;
  let line = tx.TransactionType;
  if (tx.TransactionType === 'SignIn') return { line: t('dex.connect'), detail: '' };
  if (tx.TransactionType === 'OfferCreate') {
    const gets = amountPhrase(shownAmount(tx.TakerGets, native));
    const pays = amountPhrase(shownAmount(tx.TakerPays, native));
    const mark = flags & IOC_FLAG ? '~' : '';
    line = flags & SELL_FLAG ? t('xapp.sellFor', { give: gets, get: `${mark}${pays}` }) : t('xapp.buyFor', { get: pays, pay: `${mark}${gets}` });
  } else if (tx.TransactionType === 'Payment') {
    const send = amountPhrase(shownAmount(tx.SendMax, native));
    const recv = amountPhrase(shownAmount(tx.Amount, native));
    line = send && recv ? t('xapp.swapFor', { send, recv }) : t('dex.tabSwap');
  } else if (tx.TransactionType === 'TrustSet') {
    const token = shownAmount(tx.LimitAmount, native);
    line = token ? t('xapp.allow', { code: token.code }) : t('xapp.trustLine');
  } else if (tx.TransactionType === 'AMMDeposit') line = t('xapp.deposit');
  else if (tx.TransactionType === 'AMMWithdraw') line = t('xapp.withdraw');
  else if (tx.TransactionType === 'OfferCancel') line = t('xapp.cancelOffer');
  return { line: line.replace(/\s+/g, ' ').trim(), detail };
}

/** Xaman API 711: this application's allowed transaction types do not include the payload. */
export function xamanTypeRejected(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /\berror code 711\b/i.test(message) || /\bkod błędu 711\b/i.test(message);
}

export async function disconnectXaman(): Promise<void> {
  await sdk?.logout();
  forgetDesktopAccount();
  state.account = null;
  emit();
}

/**
 * Remove a 'payload' listener without ever throwing. Uses off when it is a working function,
 * otherwise removeListener (the emitter behind the xApp SDK has no off).
 */
function dropPayloadListener(target: unknown, fn: (...args: unknown[]) => void): void {
  const t = target as { off?: unknown; removeListener?: unknown } | null | undefined;
  if (!t) return;
  if (typeof t.off === 'function') {
    try {
      (t.off as (event: string, fn: (...args: unknown[]) => void) => unknown).call(t, 'payload', fn);
      return;
    } catch {
      /* fall through */
    }
  }
  if (typeof t.removeListener === 'function') {
    try {
      (t.removeListener as (event: string, fn: (...args: unknown[]) => void) => unknown).call(t, 'payload', fn);
    } catch {
      /* ignore */
    }
  }
}

let abortXappSign: (() => void) | null = null;

/** Drop a sign request that is still open. A second tap must not create another payload. */
export function cancelPendingXamanSign(): void {
  abortDesktopSign?.();
  abortXappSign?.();
}

/**
 * The body Xaman signs. `force_network` is the active ledger, so a web QR
 * cannot be signed on the other network. There is no custom_meta instruction:
 * Xaman already shows the transaction.
 */
export function xamanSignRequest(ledger: LedgerId, tx: TxJson, userToken = ''): {
  txjson: TxJson;
  options: { force_network: 'MAINNET' | 'XAHAU'; user_token?: string };
} {
  const options: { force_network: 'MAINNET' | 'XAHAU'; user_token?: string } = {
    force_network: ledger === 'xahau' ? 'XAHAU' : 'MAINNET',
  };
  if (userToken) options.user_token = userToken;
  return { txjson: tx, options };
}

const XAPP_COVERS = ['xaman-sign', 'legal-overlay', 'more-pop', 'confirm-modal', 'settings-menu'];

/** Hide our own full-screen layers while Xaman's sign sheet is open. */
function coverXappSign(on: boolean): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('xapp-signing', on);
  if (!on) return;
  for (const id of XAPP_COVERS) {
    const el = document.getElementById(id);
    if (el) el.hidden = true;
  }
}

function keepIssuedToken(source: unknown, signed: unknown, expired: unknown): void {
  const issued = issuedUserToken(source);
  if (issued && signed !== false && expired !== true) storeUserToken(issued);
}

function forceNetworkOf(value: unknown, depth = 0): 'MAINNET' | 'XAHAU' | 'TESTNET' | 'DEVNET' | null {
  if (value == null || depth > 3) return null;
  if (typeof value === 'number') return value === 21337 ? 'XAHAU' : null;
  if (typeof value === 'string') {
    const name = value.toUpperCase();
    if (name.includes('TESTNET')) return 'TESTNET';
    if (name.includes('DEVNET')) return 'DEVNET';
    if (name.includes('XAHAU')) return 'XAHAU';
    if (name.includes('MAINNET')) return 'MAINNET';
    return null;
  }
  if (typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  for (const key of ['network', 'networkType', 'network_type', 'nodetype', 'networkId', 'networkid']) {
    const hit = forceNetworkOf(row[key], depth + 1);
    if (hit) return hit;
  }
  if (row.payload) {
    const hit = forceNetworkOf(row.payload, depth + 1);
    if (hit) return hit;
  }
  if (row.response) return forceNetworkOf(row.response, depth + 1);
  return null;
}

/** Ask Xaman to sign. The forced network makes Xaman refuse to sign on the wrong ledger. */
async function signViaXapp(s: XummLike, ledger: LedgerId, tx: TxJson, token = readUserToken(), hooks: XappSignHooks = {}): Promise<SignResult> {
  if (!s.payload?.create || !s.xapp) throw new Error('Xaman xApp signing is not available');
  coverXappSign(true);
  try {
    return await openXappSign(s, ledger, tx, token, {}, hooks);
  } finally {
    coverXappSign(false);
  }
}

interface XappSignTiming {
  /**
   * How long to wait for the xApp 'payload' event before giving up. The sign request is valid for
   * 90 s; the extra seconds let a last-moment event arrive. Back gesture sends no event, so it ends here.
   */
  timeoutMs: number;
  /** After SIGNED without a txid: extra reads of the stored payload for the txid (the event is only a trigger). */
  txidRetries: number;
  txidRetryMs: number;
}

const XAPP_SIGN_TIMING: XappSignTiming = { timeoutMs: 95_000, txidRetries: 2, txidRetryMs: 1_500 };

export interface XappSignHooks {
  /** Called once, the moment Xaman reports the payload as signed (before the txid is known). */
  onSigned?: () => void;
}

async function openXappSign(
  s: XummLike,
  ledger: LedgerId,
  tx: TxJson,
  token: string,
  timingOverride: Partial<XappSignTiming> = {},
  hooks: XappSignHooks = {},
): Promise<SignResult> {
  const timing = { ...XAPP_SIGN_TIMING, ...timingOverride };
  const payload = s.payload;
  const xapp = s.xapp;
  if (!payload?.create || !xapp) throw new Error('Xaman xApp signing is not available');
  const forced = ledger === 'xahau' ? 'XAHAU' : 'MAINNET';
  let created: { uuid?: string } | null;
  try {
    created = await payload.create(xamanSignRequest(ledger, tx, token), true);
  } catch (err) {
    if (token && userTokenRejected(err)) {
      forgetXamanDevice();
      return openXappSign(s, ledger, tx, '', timingOverride, hooks);
    }
    throw err;
  }
  const uuid = created?.uuid;
  if (!uuid) throw new Error('Xaman did not create a sign request');
  const sleep = (ms: number) => new Promise<null>((resolve) => window.setTimeout(() => resolve(null), ms));
  let settled = false;
  let sawSigned = false;
  let notified = false;
  let resolving = false;
  let finishRef: (result: SignResult) => void = () => undefined;
  const notifySigned = () => {
    if (notified) return;
    notified = true;
    try {
      hooks.onSigned?.();
    } catch {
      /* a UI hook must never break the sign flow */
    }
  };
  // Xaman's docs: the xApp 'payload' event is only a trigger ({ reason: SIGNED | DECLINED, uuid }),
  // it carries no txid and no result. After SIGNED, read the stored payload for the txid: once, then
  // at most txidRetries more times (the txid can lag the event by a moment). This is not polling:
  // it stops at the first txid and never runs while the sheet is open.
  const resolveSigned = async (): Promise<void> => {
    if (resolving) return;
    resolving = true;
    for (let attempt = 0; attempt <= timing.txidRetries; attempt++) {
      const record = await Promise.race([Promise.resolve(payload.get(uuid)).catch(() => null), sleep(4_000)]);
      if (settled) return;
      const txid = textField((record as PayloadRecord | null)?.response?.txid);
      if (txid) {
        finishRef({ signed: true, txid });
        return;
      }
      if (attempt < timing.txidRetries) await sleep(timing.txidRetryMs);
      if (settled) return;
    }
    finishRef({ signed: true });
  };
  const outcome = new Promise<SignResult>((resolve) => {
    const finish = (result: SignResult) => {
      if (settled) return;
      settled = true;
      // Cleaning up must never hide the result. The bundled xApp SDK's xapp.off() calls
      // r.off() on its emitter, which has no off (only removeListener), so it throws
      // "r.off is not a function" on every real xApp. Try off, then removeListener, and
      // ignore failures: a listener left behind ignores other payloads and is inert once settled.
      dropPayloadListener(s, onPayload);
      dropPayloadListener(xapp, onPayload);
      abortXappSign = null;
      resolve(result);
    };
    finishRef = finish;
    const onPayload = (...args: unknown[]) => {
      const data = (args[0] ?? {}) as Record<string, unknown>;
      if (typeof data.uuid === 'string' && data.uuid !== uuid) return;
      const signedEvent = data.signed === true || data.reason === 'SIGNED';
      if (signedEvent) sawSigned = true;
      keepIssuedToken(data, data.signed, data.expired);
      keepIssuedToken(data.payload, data.signed, data.expired);
      const seen = forceNetworkOf(data);
      if (signedEvent && seen && seen !== forced) {
        finish({ signed: false, reason: 'network', network: seen });
        return;
      }
      const result = signOutcomeFromPayloadEvent(data);
      if (result) {
        if (result.signed) notifySigned();
        finish(result);
        return;
      }
      if (!signedEvent) return;
      notifySigned();
      const txid = textField(data.txid) || textField((data.payload as { response?: { txid?: unknown } } | undefined)?.response?.txid);
      if (txid) finish({ signed: true, txid });
      else void resolveSigned();
    };
    // Cancel only when the user leaves before the sheet closes. Closing the sheet
    // after a signature must not cancel: Xaman then shows the expired payload page.
    abortXappSign = () => {
      if (!sawSigned) void payload.cancel?.(uuid).catch(() => undefined);
      finish({ signed: false, reason: 'rejected' });
    };
    // Both sources, from the start: the SDK websocket and the xApp sheet event.
    // Closing the sheet with the cross arrives as xApp reason DECLINED. The back gesture sends nothing.
    s.on('payload', onPayload);
    xapp.on?.('payload', onPayload);
  });
  // xapp.openSignRequest() resolves as soon as the command is posted to the Xaman host
  // (xumm-xapp-sdk: postMessage, then "return true"). It does NOT mean the sheet closed. Only a
  // rejection matters here.
  const openFailed = xapp.openSignRequest({ uuid }).then(() => new Promise<never>(() => undefined));
  openFailed.catch(() => undefined);

  // Listen only (Xaman's xApp requirements: do not poll for payload status). Nothing is read from
  // Xaman and nothing is cancelled while the sheet may be open.
  let timer = 0;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = window.setTimeout(() => resolve('timeout'), timing.timeoutMs);
  });
  const first = await Promise.race([outcome.then((result) => ({ result })), openFailed.then(() => null), timedOut.then(() => 'timeout' as const)]);
  window.clearTimeout(timer);
  if (first && first !== 'timeout') return first.result;

  // No event at all within the timeout (this is also where the back gesture ends). One last read:
  // Xaman refuses to cancel a signed payload, so a lost SIGNED event must not become "nothing signed".
  if (sawSigned) {
    const rest = await Promise.race([outcome, sleep(8_000)]);
    const result = rest ?? { signed: true };
    finishRef(result);
    return result;
  }
  const record = (await Promise.race([Promise.resolve(payload.get(uuid)).catch(() => null), sleep(3_000)])) as PayloadRecord | null;
  if (record?.meta?.signed === true) {
    notifySigned();
    const result: SignResult = { signed: true, txid: textField(record.response?.txid) || undefined };
    finishRef(result);
    return result;
  }
  await Promise.race([payload.cancel?.(uuid)?.catch(() => null) ?? Promise.resolve(null), sleep(3_000)]);
  finishRef({ signed: false, reason: 'timeout' });
  return { signed: false, reason: 'timeout' };
}

let abortDesktopSign: (() => void) | null = null;

function signNodes(): {
  root: HTMLElement;
  summary: HTMLElement;
  meta: HTMLElement;
  push: HTMLElement;
  qr: HTMLImageElement;
  status: HTMLElement;
  open: HTMLAnchorElement;
} | null {
  const root = document.querySelector<HTMLElement>('#xaman-sign');
  const summary = document.querySelector<HTMLElement>('#xaman-sign-summary');
  const meta = document.querySelector<HTMLElement>('#xaman-sign-meta');
  const push = document.querySelector<HTMLElement>('#xaman-sign-push');
  const qr = document.querySelector<HTMLImageElement>('#xaman-sign-qr');
  const status = document.querySelector<HTMLElement>('#xaman-sign-status');
  const open = document.querySelector<HTMLAnchorElement>('#xaman-sign-open');
  if (!root || !summary || !meta || !push || !qr || !status || !open) return null;
  return { root, summary, meta, push, qr, status, open };
}

function bindSignCard(): void {
  const root = document.querySelector<HTMLElement>('#xaman-sign');
  if (!root || root.dataset.bound === '1') return;
  root.dataset.bound = '1';
  root.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement;
    if (target.closest('#xaman-sign-cancel, #xaman-sign-x, .xaman-sign-backdrop')) abortDesktopSign?.();
  });
}

function showSignCard(summary: SignSummary): void {
  if (inXapp()) return;
  const nodes = signNodes();
  if (!nodes) return;
  nodes.summary.textContent = summary.line;
  nodes.meta.textContent = summary.detail;
  nodes.push.hidden = true;
  nodes.qr.hidden = true;
  nodes.qr.alt = t('xapp.qrAlt');
  nodes.qr.removeAttribute('src');
  nodes.status.textContent = t('xapp.waiting');
  nodes.status.dataset.state = 'waiting';
  nodes.open.href = '';
  nodes.open.setAttribute('aria-disabled', 'true');
  nodes.root.hidden = false;
}

function hideSignCard(): void {
  const root = document.querySelector<HTMLElement>('#xaman-sign');
  if (root) root.hidden = true;
}

function paintSignStatus(label: string, state: 'bad' | 'ok' | 'waiting' = 'waiting'): void {
  const status = document.querySelector<HTMLElement>('#xaman-sign-status');
  if (!status) return;
  status.textContent = label;
  status.dataset.state = state;
}

let signInflight: Promise<SignResult> | null = null;

/** Ask Xaman to sign. A second call while one payload is open reuses that request. */
export function signWithXaman(ledger: LedgerId, tx: TxJson, onOpen?: (url: string, qr: string) => void, hooks: XappSignHooks = {}): Promise<SignResult> {
  if (signInflight) return signInflight;
  signInflight = signWithXamanOnce(ledger, tx, onOpen, hooks).finally(() => {
    signInflight = null;
  });
  return signInflight;
}

async function signWithXamanOnce(ledger: LedgerId, tx: TxJson, onOpen?: (url: string, qr: string) => void, hooks: XappSignHooks = {}): Promise<SignResult> {
  const s = await ensureSdk();
  if (!s?.payload) throw new Error('Xaman is not connected');
  if (inXapp()) return signViaXapp(s, ledger, tx, readUserToken(), hooks);
  bindSignCard();
  const summary = describeSign(tx, ledger);
  showSignCard(summary);
  let uuid = '';
  let settled = false;
  const outcome = new Promise<SignResult>((resolve, reject) => {
    const finish = (result: SignResult) => {
      if (settled) return;
      settled = true;
      abortDesktopSign = null;
      resolve(result);
    };
    abortDesktopSign = () => {
      hideSignCard();
      if (uuid) void s.payload?.cancel?.(uuid).catch(() => undefined);
      finish({ signed: false });
    };
    const subscribe = (token: string): void => {
      void s.payload!.createAndSubscribe(
        xamanSignRequest(ledger, tx, token),
        (ev) => {
          const event = ev as {
            data: Record<string, unknown>;
            payload?: { response?: { txid?: string | null; dispatched_result?: string | null } };
          };
          const label = signStatusLabel(event.data);
          const visual = signVisual(event.data);
          if (label && visual) paintSignStatus(label, visual);
          keepIssuedToken(event.payload, event.data.signed, event.data.expired);
          if (tx.TransactionType === 'SignIn') {
            if (event.data.expired === true || event.data.signed === false || event.data.reason === 'DECLINED') return { signed: false };
            const account = accountFromSignPayload(event.data, event.payload);
            if ((event.data.signed === true || event.data.reason === 'SIGNED') && account) return { signed: true, account };
            return undefined;
          }
          return signOutcomeFromPayloadEvent(event.data, event.payload);
        },
      ).then((sub) => {
        if (settled) {
          const late = sub.created.uuid;
          if (late) void s.payload?.cancel?.(late).catch(() => undefined);
          return;
        }
        uuid = sub.created.uuid ?? '';
        const always = sub.created.next?.always ?? '';
        const qr = xamanQrSrc(sub.created);
        const nodes = signNodes();
        if (nodes) {
          if (qr) {
            nodes.qr.src = qr;
            nodes.qr.hidden = false;
          }
          if (always) {
            nodes.open.href = always;
            nodes.open.removeAttribute('aria-disabled');
          }
          nodes.push.hidden = !(token && sub.created.pushed);
        }
        onOpen?.(always, qr);
        return sub.resolved as Promise<SignResult | undefined>;
      }).then((done) => {
        if (done === undefined || settled) return;
        const result = {
          signed: Boolean(done.signed),
          txid: done.txid,
          engineResult: done.engineResult,
          account: typeof done.account === 'string' ? done.account : undefined,
        };
        if (result.signed) hideSignCard();
        finish(result);
      }).catch((err: unknown) => {
        if (settled) return;
        if (token && userTokenRejected(err)) {
          forgetXamanDevice();
          const nodes = signNodes();
          if (nodes) nodes.push.hidden = true;
          subscribe('');
          return;
        }
        settled = true;
        abortDesktopSign = () => hideSignCard();
        paintSignStatus(err instanceof Error ? err.message : String(err));
        reject(err);
      });
    };
    subscribe(readUserToken());
  });
  return outcome;
}

/** Test hook for the xApp sign flow (unit/xapp-sign-flow.test.ts). */
export { openXappSign as openXappSignForTest, XAPP_SIGN_TIMING as XAPP_SIGN_TIMING_FOR_TEST };
