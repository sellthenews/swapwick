// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { getStocksProxyUrl } from './config';
import { loadXahauPairs, xahauTokenInfo } from './dex/xahau-pairs';
import { xrplListedIcon } from './dex/xrpl-tokens';
import { lookupDexPair } from './sources/dex';
import { GECKO_API, currencyCode, getDexNetwork } from './sources/dex-networks';
import { ledgerRpc } from './sources/ledger-rpc';
import { decodeXrplCurrency, encodeXrplCurrency } from './sources/ledger-tokens';

// v3: re-evaluates v2 misses with the issuer-icon, Gravatar and well-known logo fallbacks.
// v4: Xahau tokens gained bundled logos, a quote-side icon in XAH/TOKEN pair rows and a letter badge.
// v5: Xahau tokens never ask xrplmeta, wait for the Xahau token directory, and holdings / Tokeny rows load right away.
// v6: wallet Tokeny rows (book:<ledger>:<CODE>.<issuer>_<native>) resolve their token, and the XAH row shows XAH.
export const ICON_CACHE_KEY = 'opencharts:asset-icons:v6';
const CACHE_KEY = ICON_CACHE_KEY;
const CACHE_MAX = 500;
const HIT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 24 * 60 * 60 * 1000;

const CRYPTO_QUOTES = new Set([
  'USD', 'USDT', 'USDC', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'KRW',
  'BTC', 'ETH', 'BNB', 'XRP', 'SOL', 'DOGE', 'TRX', 'DAI', 'EURT', 'USDCE',
]);

const CRYPTO_SLUG: Record<string, string> = {
  XBT: 'btc',
  WETH: 'eth',
  WBTC: 'btc',
  WBNB: 'bnb',
  WAVAX: 'avax',
  WMATIC: 'matic',
  WPOL: 'matic',
  POL: 'matic',
  WSOL: 'sol',
  WTRX: 'trx',
  STETH: 'eth',
  WSTETH: 'eth',
};

/* ---------------- local logos for the native coins ---------------- */

// XRP: the X-mark in white on the dark XRP badge, with a faint ring so it stays round on dark panels.
const XRP_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="16" fill="#23292f"/><circle cx="16" cy="16" r="15.5" fill="none" stroke="#fff" stroke-opacity=".2"/><path fill="#fff" d="M8.2 8.5h2.7l3.4 3.4a2.4 2.4 0 0 0 3.4 0l3.4-3.4h2.7l-4.6 4.6a4.3 4.3 0 0 1-6.1 0zM23.8 23.5h-2.7l-3.4-3.4a2.4 2.4 0 0 0-3.4 0l-3.4 3.4H8.2l4.6-4.6a4.3 4.3 0 0 1 6.1 0z"/></svg>';
// XAH: the Xahau X-mark (from the Xahau wordmark) in black on a white badge with a thin grey ring for light panels.
const XAH_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="16" fill="#fff"/><circle cx="16" cy="16" r="15.5" fill="none" stroke="#0f172a" stroke-opacity=".22"/><g transform="translate(8.5 8.6) scale(.375)" fill="#0b0b0b"><path d="M20.4434 10.9014L26.8457 0.0039H39.3701L26.6777 19.9453L31.6494 27.168L19.6064 28.4375L19.5811 28.4795L19.5449 28.4277L12.9736 39.6064H0.4492L13.3105 19.3281L0 0.0039H12.9736L20.4434 10.9014Z"/><path d="M40.2129 39.6064H27.2393L23.7236 34.499L35.9688 33.4414L40.2129 39.6064Z"/></g></svg>';

function svgDataUri(svg: string): string {
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

/** Crisp vector logos for native XRP and XAH. They never need the network. */
export const NATIVE_LOGOS: Readonly<Record<'XRP' | 'XAH', string>> = {
  XRP: svgDataUri(XRP_SVG),
  XAH: svgDataUri(XAH_SVG),
};

/** Logos for well-known wrapped tokens whose xrplmeta icon is missing (xrplmeta serves '.../icon/null.null'). */
const WELL_KNOWN_ICONS: Readonly<Record<string, string>> = {
  'FLR.rcxJwVnftZzXqyH9YheB8TgeiZUhNo1Eu': 'https://coin-images.coingecko.com/coins/images/28624/small/FLR-icon200x200.png',
  'SGB.rctArjqVvTHihekzDeecKo6mkTYTUSBNc': 'https://coin-images.coingecko.com/coins/images/18663/small/SGB_512x512.png',
  // Top XRPL tokens with no xrplmeta icon and no issuer EmailHash; logos checked by eye and bundled locally.
  'PHNIX.rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN': './icons/tokens/PHNIX.png',
  'FUZZY.rhCAT4hRdi2Y9puNdkpMzxrdKa5wkppR62': './icons/tokens/FUZZY.png',
  'EVR.ra9g3LAJm9xJu8Awe7oWzR6VXFB1mpFtSe': './icons/tokens/EVR.png',
  'ARMY.rGG3wQ4kUzd7Jnmk1n5NWPZjjut62kCBfC': './icons/tokens/ARMY.png',
  'CRYPTO.rRbiKwcueo6MchUpMFDce9XpDwHhRLPFo': './icons/tokens/CRYPTO.png',
  'MAG.rXmagwMmnFtVet3uL26Q2iwk287SRvVMJ': './icons/tokens/MAG.png',
  'CORE.rcoreNywaoz2ZCQ8Lg2EbSLnGuRBmun6D': './icons/tokens/CORE.png',
};

/**
 * Xahau token logos bundled locally (from the One Xahau token registry, checked by eye).
 * Key: decoded currency + '.' + issuer. Xahau has no xrplmeta icons and few issuer EmailHash values.
 */
export const XAHAU_TOKEN_ICONS: Readonly<Record<string, string>> = {
  'EVR.rEvernodee8dJLaFsujS6q1EiXvZYmHXr8': './icons/tokens/XAHAU-EVR.png',
  'XXX.rxxxx9gmp1DSJ8bE4Gya48VtRdPPz7mHF': './icons/tokens/XAHAU-XXX.png',
  'RVN.rodinGM9xiKq7rDDnLPyieREkqGJ6zKyb': './icons/tokens/XAHAU-RVN.png',
  'ELP.rAMMznwkgL1BB6o4eYWufMAdy6t1LPgnf': './icons/tokens/XAHAU-ELP.png',
  'XLP.rLPXFdgvriFHXt7WYybqJSu49Ff5DRzq1u': './icons/tokens/XAHAU-XLP.png',
  'RLP.rRLPRi86xXjq8QmuvcpUfN6dg3etmCNHT': './icons/tokens/XAHAU-RLP.png',
  'LXH.rLoAxwmnrSnTtH58TJYi12coKUWePcENLU': './icons/tokens/XAHAU-LXH.png',
  'LEV.rLoANdfWMtXnv2xYKsTDDkrEDyH71bMUfw': './icons/tokens/XAHAU-LEV.png',
};

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Round badge with up to 3 ticker letters on a stable colour, used when a Xahau token has no logo anywhere. */
export function xahauBadgeIcon(currency: string, issuer = ''): string {
  const ticker = plainTicker(decodeXrplCurrency(currency)) || '?';
  const text = ticker.slice(0, 3);
  let hash = 0;
  for (const ch of ticker + issuer) hash = (hash * 33 + ch.charCodeAt(0)) >>> 0;
  const hue = hash % 360;
  const size = text.length >= 3 ? 11 : text.length === 2 ? 13 : 16;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="16" fill="hsl(' + hue + ' 42% 38%)"/><circle cx="16" cy="16" r="15.5" fill="none" stroke="#fff" stroke-opacity=".22"/><text x="16" y="16.5" fill="#fff" font-family="Inter, system-ui, sans-serif" font-size="' + size + '" font-weight="700" text-anchor="middle" dominant-baseline="central">' + escapeXml(text) + '</text></svg>';
  return svgDataUri(svg);
}

/** Bundled logo paths ('./icons/...') become absolute against the page so they pass the URL check and work under any base. */
export function absoluteIconUrl(url: string): string {
  if (!url.startsWith('./')) return url;
  try {
    const base = typeof document !== 'undefined' && document.baseURI ? document.baseURI : 'https://localhost/';
    return new URL(url, base).href;
  } catch {
    return url;
  }
}

const IPFS_GATEWAY = 'https://ipfs.io/ipfs/';

/**
 * Normalizes an icon link from token metadata: ipfs://CID/path -> HTTPS gateway, http:// -> https://.
 * Returns null for placeholders ('.../null.null', 'missing.png') and non-image schemes.
 */
export function normalizeIconUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  let raw = url.trim();
  if (!raw) return null;
  const ipfs = /^ipfs:\/\/(?:ipfs\/)?(.+)$/i.exec(raw);
  if (ipfs) raw = IPFS_GATEWAY + ipfs[1]!.replace(/^\/+/, '');
  else if (/^http:\/\//i.test(raw)) raw = 'https://' + raw.slice(7);
  else if (/^(?:Qm[1-9A-HJ-NP-Za-km-z]{44}|bafy[a-z2-7]{20,})(?:\/.*)?$/.test(raw)) raw = IPFS_GATEWAY + raw;
  raw = absoluteIconUrl(raw);
  return isUsableIconUrl(raw) ? raw : null;
}

const BAD_ICON_FILE = /(^|\/)(null|undefined|nan|none|false)(\.(null|undefined|png|jpe?g|svg|webp|gif|ico))?$/i;
const BAD_ICON_DIR = /\/(null|undefined)\//i;

/** True for an icon URL worth putting in an img src: http(s) or a data:image, and not a placeholder like '.../null.null'. */
export function isUsableIconUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  const raw = url.trim();
  if (!raw || raw !== url) return false;
  if (/^data:image\/[a-z0-9.+-]+[;,]/i.test(raw)) return raw.length > 32;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  const host = parsed.hostname.toLowerCase();
  if (!host || !host.includes('.') || host.split('.').every((part) => /^(null|undefined|nan|none)$/.test(part))) return false;
  const path = parsed.pathname;
  if (!path || path === '/' || BAD_ICON_FILE.test(path) || BAD_ICON_DIR.test(path)) return false;
  if (/(^|\/)missing\.png$/i.test(path)) return false;
  return true;
}

export type IconLedger = 'xrpl' | 'xahau';

export interface IconTokenRef {
  ledger: IconLedger;
  /** Ledger currency, decoded (RLUSD, not the 40-hex form). */
  currency: string;
  issuer: string;
}

const ISSUER = 'r[1-9A-HJ-NP-Za-km-z]{24,34}';
const GT_TOKEN_ID = new RegExp('^gt:(xrpl|xahau):([A-Za-z0-9]{1,40})[.](' + ISSUER + ')_[A-Za-z0-9.]+$');
const BOOK_TOKEN_ID = new RegExp('^book:(xrpl|xahau):([A-Za-z0-9]{1,40})[.](' + ISSUER + '):');

export function ledgerNative(ledger: IconLedger): 'XRP' | 'XAH' {
  return ledger === 'xahau' ? 'XAH' : 'XRP';
}

/** Icon id for a ledger asset on the active ledger: native gives 'XRP' / 'XAH', issued gives 'gt:<ledger>:<hex>.<issuer>_<native>'. */
export function ledgerTokenIconId(ledger: IconLedger, currency: string, issuer?: string | null): string {
  const native = ledgerNative(ledger);
  if (!issuer) return native;
  return 'gt:' + ledger + ':' + encodeXrplCurrency(decodeXrplCurrency(currency)) + '.' + issuer + '_' + native;
}

/** The issued token behind an icon id, read from the id itself (works before the token list has loaded). */
export function parseIconToken(pairId: string): IconTokenRef | null {
  const m = GT_TOKEN_ID.exec(pairId) ?? BOOK_TOKEN_ID.exec(pairId);
  if (!m) return null;
  return { ledger: m[1] as IconLedger, currency: decodeXrplCurrency(m[2]!), issuer: m[3]! };
}

function plainTicker(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]+/g, '');
}

/** Issued token for the icon's base side, or null when the base is native or unknown. */
function iconTokenRef(pairId: string, label: string): IconTokenRef | null {
  const pair = lookupDexPair(pairId);
  if (pair && (pair.networkId === 'xrpl' || pair.networkId === 'xahau')) {
    const ledger = pair.networkId as IconLedger;
    const ticker = baseTicker(label, pairId);
    if (pair.baseIssuer) return { ledger, currency: decodeXrplCurrency(pair.base), issuer: pair.baseIssuer };
    // Xahau pairs are listed as XAH/TOKEN: the row icon is the quoted token, not the XAH logo on every row.
    // Exception: the XAH row itself. A connected wallet labels the XAH/USD pair "XAH", and XAH/USD (search, chart
    // header, curated list) is the native XAH market, so both show the XAH logo, never the USD icon.
    if (ledger === 'xahau' && !pair.baseIssuer && pair.quoteIssuer) {
      const base = plainTicker(decodeXrplCurrency(pair.base));
      const shown = label.trim().toUpperCase();
      if (base === 'XAH' && (shown === 'XAH' || isUsdLikeQuote(pair.quote))) return null;
      return { ledger, currency: decodeXrplCurrency(pair.quote), issuer: pair.quoteIssuer };
    }
    // Stablecoin pairs shown as XRP/RLUSD keep the token on the quote side.
    if (pair.quoteIssuer && plainTicker(decodeXrplCurrency(pair.quote)) === ticker) {
      return { ledger, currency: decodeXrplCurrency(pair.quote), issuer: pair.quoteIssuer };
    }
    if (pair.kind !== 'amm') return null;
  }
  const book = XAHAU_BOOK_ID.exec(pairId);
  if (book && book[1] === 'XAH' && !book[2] && book[4]) {
    if (pairId.startsWith('book:xahau:') && (label.trim().toUpperCase() === 'XAH' || isUsdLikeQuote(book[3]!))) return null;
    return { ledger: 'xahau', currency: decodeXrplCurrency(book[3]!), issuer: book[4] };
  }
  // Wallet Tokeny rows use `book:<ledger>:<CODE>.<issuer>_<native>` (underscore), which parseDexPairId does not read.
  // Before the row is remembered (holdings cache paint, reload, stars), read the token straight from the id.
  const held = HELD_BOOK_ID.exec(pairId);
  if (held) return { ledger: held[1] as IconLedger, currency: decodeXrplCurrency(held[2]!), issuer: held[3]! };
  return parseIconToken(pairId);
}

/** Wallet trust-line row id: `book:xahau:EVR.<issuer>_XAH` / `book:xrpl:RLUSD.<issuer>_XRP`. */
const HELD_BOOK_ID = new RegExp('^book:(xrpl|xahau):([A-Za-z0-9]{1,40})[.](' + ISSUER + ')_[A-Za-z0-9]{1,40}$');

function isUsdLikeQuote(code: string): boolean {
  const t = plainTicker(decodeXrplCurrency(code));
  return t === 'USD' || t === 'USDC' || t === 'USDT' || t === 'RLUSD';
}

const XAHAU_BOOK_ID = new RegExp('^book:xahau:([A-Za-z0-9]{1,40})(?:[.](' + ISSUER + '))?:([A-Za-z0-9]{1,40})[.](' + ISSUER + ')$');

/** Local logo when the icon's base asset is native XRP or XAH (never an issued token that copies the name). */
export function nativeLogoFor(sourceId: string, pairId: string, label: string): string | null {
  const id = pairId.trim().toUpperCase();
  if (id === 'XRP' || id === 'XAH') return NATIVE_LOGOS[id];
  const ticker = baseTicker(label, pairId);
  if (ticker !== 'XRP' && ticker !== 'XAH') return null;
  if (sourceId === 'dex' && iconTokenRef(pairId, label)) return null;
  return NATIVE_LOGOS[ticker];
}

interface CacheEntry {
  url: string | null;
  at: number;
}

const memory = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<string | null>>();
let observer: IntersectionObserver | null = null;

function now(): number {
  return Date.now();
}

function isFresh(entry: CacheEntry): boolean {
  const ttl = entry.url ? HIT_TTL_MS : MISS_TTL_MS;
  return now() - entry.at < ttl;
}

function readDisk(): Record<string, CacheEntry> {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, CacheEntry>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeDisk(): void {
  try {
    const rows = [...memory.entries()]
      .filter(([, v]) => isFresh(v))
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, CACHE_MAX);
    localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(rows)));
  } catch {
    /* quota or private mode */
  }
}

/** URLs that failed to load in this session; the next candidate is used instead. */
const failedUrls = new Set<string>();

/** Marks a logo URL as failed so the next candidate in the chain is used (also used by tests). */
export function markAssetIconFailed(url: string): void {
  failedUrls.add(url);
}

function entryOk(entry: CacheEntry | undefined): entry is CacheEntry {
  if (!entry || !isFresh(entry)) return false;
  return entry.url == null || (isUsableIconUrl(entry.url) && !failedUrls.has(entry.url));
}

function cacheGet(key: string): CacheEntry | undefined {
  const mem = memory.get(key);
  if (entryOk(mem)) return mem;
  if (mem) memory.delete(key);
  const disk = readDisk()[key];
  if (entryOk(disk)) {
    memory.set(key, disk);
    return disk;
  }
  return undefined;
}

function cacheSet(key: string, url: string | null): void {
  memory.set(key, { url: isUsableIconUrl(url) ? url : null, at: now() });
  writeDisk();
}

function cacheDrop(key: string): void {
  memory.delete(key);
  try {
    const disk = readDisk();
    if (!(key in disk)) return;
    delete disk[key];
    localStorage.setItem(CACHE_KEY, JSON.stringify(disk));
  } catch {
    /* quota or private mode */
  }
}

export function cacheKey(sourceId: string, pairId: string): string {
  return `${sourceId}:${pairId}`;
}

/** Visible base ticker used for the letter fallback and most logo lookups. */
export function baseTicker(label: string, pairId = ''): string {
  const fromLabel = label.split(/[/\s]/)[0]?.trim() ?? '';
  const raw = fromLabel || pairId.split(/[/-]/)[0] || pairId;
  const ticker = raw.replace(/XBT/gi, 'BTC').replace(/[^A-Za-z0-9]+/g, '');
  return ticker.toUpperCase() || '?';
}

export function assetLetter(label: string, pairId = ''): string {
  return (baseTicker(label, pairId).match(/[A-Za-z0-9]/)?.[0] ?? '?').toUpperCase();
}

/** Stable pastel background so the letter fallback is recognizable. */
export function assetColor(label: string, pairId = ''): string {
  const text = baseTicker(label, pairId);
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (hash * 33 + text.charCodeAt(i)) >>> 0;
  const hue = hash % 360;
  return `hsl(${hue} 42% 38%)`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function assetIconHtml(sourceId: string, pairId: string, label: string): string {
  const letter = assetLetter(label, pairId);
  const color = assetColor(label, pairId);
  const local = nativeLogoFor(sourceId, pairId, label);
  const url = local ?? cacheGet(cacheKey(sourceId, pairId))?.url ?? null;
  const img = url
    ? `<img src="${escapeHtml(url)}" alt="" draggable="false" />`
    : '';
  const ready = url ? ' has-img' : '';
  const native = local ? ' is-native" data-icon-local="1' : '';
  return `<span class="asset-icon${ready}${native}" data-icon-source="${escapeHtml(sourceId)}" data-icon-pair="${escapeHtml(pairId)}" data-icon-label="${escapeHtml(label)}" style="--asset-icon-bg:${color}" aria-hidden="true"><span class="asset-icon-letter">${escapeHtml(letter)}</span>${img}</span>`;
}

function cryptoSlug(ticker: string): string {
  const upper = ticker.toUpperCase();
  return CRYPTO_SLUG[upper] ?? upper.toLowerCase();
}

function looksLikeCryptoPair(sourceId: string, pairId: string, label: string): boolean {
  if (sourceId === 'kraken' || sourceId === 'binance' || sourceId === 'coinbase' || sourceId === 'bitstamp') return true;
  if (sourceId === 'dex') return true;
  const tag = `${label} ${pairId}`.toUpperCase();
  if (CRYPTO_QUOTES.has(tag.split(/[/-]/).pop() ?? '')) return true;
  return false;
}

function cryptoIconUrls(ticker: string): string[] {
  const slug = cryptoSlug(ticker);
  if (!slug || slug === '?') return [];
  void slug;
  return [];
}

function stockIconUrls(ticker: string): string[] {
  const sym = ticker.toUpperCase().replace(/\./g, '-');
  if (!sym || sym === '?') return [];
  void sym;
  return [];
}

function probeImage(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image();
    const done = (ok: boolean): void => {
      img.onload = null;
      img.onerror = null;
      resolve(ok);
    };
    const timer = window.setTimeout(() => done(false), 8000);
    img.onload = () => {
      window.clearTimeout(timer);
      done(img.naturalWidth > 1);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      done(false);
    };
    img.referrerPolicy = 'no-referrer';
    img.src = url;
  });
}

async function firstWorkingImage(urls: string[]): Promise<string | null> {
  for (const url of urls) {
    if (await probeImage(url)) return url;
  }
  return null;
}

async function fetchJson(url: string): Promise<unknown | null> {
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

const jsonOnce = new Map<string, Promise<unknown | null>>();

/** One request per URL per session (a retry after a failed image reuses the answer). */
function fetchJsonOnce(url: string): Promise<unknown | null> {
  let task = jsonOnce.get(url);
  if (!task) {
    task = fetchJson(url);
    jsonOnce.set(url, task);
  }
  return task;
}

/**
 * Token logo candidates in order:
 * listed token icon, Xahau proxy icon, xrplmeta meta.token.icon then meta.issuer.icon,
 * issuer EmailHash -> Gravatar (d=404), bundled well-known logo; an XAH IOU ends with the XAH logo.
 */
export async function tokenIconCandidates(ref: IconTokenRef): Promise<string[]> {
  const out: string[] = [];
  const add = (url: unknown): void => {
    const norm = normalizeIconUrl(url);
    if (norm && !out.includes(norm)) out.push(norm);
  };
  const code = decodeXrplCurrency(ref.currency);
  if (ref.ledger === 'xahau') {
    const bundled = XAHAU_TOKEN_ICONS[plainTicker(code) + '.' + ref.issuer];
    if (bundled) add(bundled);
    // Bridged XRP on Xahau uses the XRP logo.
    if (plainTicker(code) === 'XRP') add(NATIVE_LOGOS.XRP);
  }
  add(xrplListedIcon(code, ref.issuer));
  if (ref.ledger === 'xahau') {
    // The directory (xahauindex icons via the Worker) may not be loaded yet on Activity; wait for it once.
    // Cached for 15 min and shared, so this is one request per session at most while fresh.
    await loadXahauPairs().catch(() => []);
    for (const cur of [ref.currency, encodeXrplCurrency(ref.currency)]) add(xahauTokenInfo(cur, ref.issuer)?.icon);
  }
  // xrplmeta indexes XRPL tokens only; it answers HTTP 400 for Xahau issuers, so Xahau tokens never ask it.
  if (ref.ledger !== 'xahau') {
    for (const icon of iconsFromXrplMeta(await fetchJsonOnce(xrplMetaUrl(code, ref.issuer)))) add(icon);
  }
  const gravatar = await gravatarIconForIssuer(ref.ledger, ref.issuer);
  if (gravatar) add(gravatar);
  add(WELL_KNOWN_ICONS[plainTicker(code) + '.' + ref.issuer]);
  if (plainTicker(code) === 'XAH') add(NATIVE_LOGOS.XAH);
  // Unknown Xahau token: a letter badge, so pills and lists never show an empty spot.
  if (ref.ledger === 'xahau') add(xahauBadgeIcon(code, ref.issuer));
  return out;
}

export async function resolveTokenIcon(ref: IconTokenRef): Promise<string | null> {
  const candidates = await tokenIconCandidates(ref);
  return candidates.find((url) => !failedUrls.has(url)) ?? null;
}

function xrplMetaUrl(currency: string, issuer: string): string {
  const code = currencyCode(currency) || currency;
  return `https://s1.xrplmeta.org/token/${encodeURIComponent(code)}:${encodeURIComponent(issuer)}`;
}

/** xrplmeta icons: meta.token.icon first, then meta.issuer.icon. Unnormalized, in priority order. */
export function iconsFromXrplMeta(body: unknown): string[] {
  if (!body || typeof body !== 'object') return [];
  const meta = (body as { meta?: { token?: { icon?: unknown }; issuer?: { icon?: unknown } } }).meta;
  const out: string[] = [];
  for (const icon of [meta?.token?.icon, meta?.issuer?.icon]) {
    if (typeof icon === 'string' && icon.trim() && !out.includes(icon)) out.push(icon);
  }
  return out;
}

/** Gravatar URL for an on-chain EmailHash (MD5 hex); 404 when the hash has no Gravatar, so onerror moves on. */
export function gravatarUrlFromEmailHash(hash: unknown): string | null {
  if (typeof hash !== 'string') return null;
  const h = hash.trim().toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(h) || /^0{32}$/.test(h)) return null;
  return `https://www.gravatar.com/avatar/${h}?d=404&s=64`;
}

const gravatarByIssuer = new Map<string, Promise<string | null>>();

/** One account_info per issuer per session; only runs after the earlier logo sources missed. */
function gravatarIconForIssuer(ledger: IconLedger, issuer: string): Promise<string | null> {
  const key = `${ledger}:${issuer}`;
  let task = gravatarByIssuer.get(key);
  if (!task) {
    task = (async () => {
      const net = getDexNetwork(ledger);
      if (!net) return null;
      try {
        const res = await ledgerRpc<{ account_data?: { EmailHash?: unknown } }>(net, 'account_info', { account: issuer, ledger_index: 'validated' }, { attempts: 1 });
        return gravatarUrlFromEmailHash(res?.account_data?.EmailHash);
      } catch {
        return null;
      }
    })();
    gravatarByIssuer.set(key, task);
  }
  return task;
}

async function resolveXrplIcon(pairId: string, label: string): Promise<string | null> {
  const ref = iconTokenRef(pairId, label);
  if (ref) {
    const icon = await resolveTokenIcon(ref);
    if (icon) return icon;
  }
  return firstWorkingImage(cryptoIconUrls(baseTicker(label, pairId)));
}

async function geckoJson(path: string): Promise<unknown | null> {
  // Worker first: it caches icon lookups for a day and keeps the public GeckoTerminal quota free.
  const urls: string[] = [];
  const proxy = getStocksProxyUrl();
  if (proxy) urls.push(`${proxy}/dex/gt${path}`);
  urls.push(`${GECKO_API}${path}`);
  for (const url of urls) {
    const body = await fetchJson(url);
    if (body) return body;
  }
  return null;
}

function geckoImageFromPool(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const row = body as {
    data?: { relationships?: { base_token?: { data?: { id?: string } } } };
    included?: { id?: string; attributes?: { image_url?: string } }[];
  };
  const baseId = row.data?.relationships?.base_token?.data?.id;
  const included = row.included ?? [];
  const token = included.find((item) => item.id === baseId) ?? included[0];
  const image = token?.attributes?.image_url;
  if (isUsableIconUrl(image) && image.startsWith('http')) return image;
  return null;
}

async function resolveGeckoIcon(pairId: string, label: string): Promise<string | null> {
  const pair = lookupDexPair(pairId);
  if (pair?.address && pair.networkId) {
    const body = await geckoJson(`/networks/${encodeURIComponent(pair.networkId)}/pools/${encodeURIComponent(pair.address)}?include=base_token`);
    const image = geckoImageFromPool(body);
    if (image && (await probeImage(image))) return image;
  }
  return firstWorkingImage(cryptoIconUrls(baseTicker(label, pairId)));
}

async function resolveUrl(sourceId: string, pairId: string, label: string): Promise<string | null> {
  const local = nativeLogoFor(sourceId, pairId, label);
  if (local) return local;
  const ticker = baseTicker(label, pairId);
  if (sourceId === 'dex') {
    const pair = lookupDexPair(pairId);
    if (pair?.networkId === 'xrpl' || pair?.networkId === 'xahau' || pairId.startsWith('amm:') || pairId.startsWith('book:') || parseIconToken(pairId)) {
      return resolveXrplIcon(pairId, label);
    }
    if (pairId.startsWith('gt:')) return resolveGeckoIcon(pairId, label);
    return firstWorkingImage(cryptoIconUrls(ticker));
  }
  if (looksLikeCryptoPair(sourceId, pairId, label)) {
    return firstWorkingImage(cryptoIconUrls(ticker));
  }
  const stock = await firstWorkingImage(stockIconUrls(ticker));
  if (stock) return stock;
  return firstWorkingImage(cryptoIconUrls(ticker));
}

export async function resolveAssetIconUrl(sourceId: string, pairId: string, label: string): Promise<string | null> {
  const local = nativeLogoFor(sourceId, pairId, label);
  if (local) return local;
  const key = cacheKey(sourceId, pairId);
  const cached = cacheGet(key);
  if (cached) return cached.url;
  const pending = inflight.get(key);
  if (pending) return pending;
  const task = resolveUrl(sourceId, pairId, label)
    .then((url) => {
      cacheSet(key, url);
      return url;
    })
    .catch(() => {
      cacheSet(key, null);
      return null;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, task);
  return task;
}

function applyIcon(el: HTMLElement, url: string | null): void {
  el.querySelector('img')?.remove();
  if (!url || !isUsableIconUrl(url)) {
    el.classList.remove('has-img');
    return;
  }
  const img = document.createElement('img');
  img.alt = '';
  img.draggable = false;
  img.referrerPolicy = 'no-referrer';
  img.addEventListener('error', () => {
    img.remove();
    el.classList.remove('has-img');
    void retryAfterError(el, url);
  });
  img.src = url;
  el.append(img);
  el.classList.add('has-img');
}

/** A logo failed to load (404, HTTP 402, bad file): forget it and try the next source before the letter. */
async function retryAfterError(el: HTMLElement, badUrl: string): Promise<void> {
  markAssetIconFailed(badUrl);
  const sourceId = el.dataset.iconSource ?? '';
  const pairId = el.dataset.iconPair ?? '';
  const label = el.dataset.iconLabel ?? el.textContent ?? '';
  if (!sourceId || !pairId) return;
  const tries = Number(el.dataset.iconTries ?? '0');
  if (tries >= 6) return;
  el.dataset.iconTries = String(tries + 1);
  const key = cacheKey(sourceId, pairId);
  if (memory.get(key)?.url === badUrl || readDisk()[key]?.url === badUrl) cacheDrop(key);
  const next = await resolveAssetIconUrl(sourceId, pairId, label);
  if (!el.isConnected || !next || next === badUrl || failedUrls.has(next)) return;
  applyIcon(el, next);
}

async function fillIcon(el: HTMLElement): Promise<void> {
  const sourceId = el.dataset.iconSource ?? '';
  const pairId = el.dataset.iconPair ?? '';
  const label = el.dataset.iconLabel ?? el.textContent ?? '';
  if (!sourceId || !pairId) return;
  const url = await resolveAssetIconUrl(sourceId, pairId, label);
  if (!el.isConnected) return;
  applyIcon(el, url);
}

function getObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === 'undefined') return null;
  if (!observer) {
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target as HTMLElement;
          observer?.unobserve(el);
          void fillIcon(el);
        }
      },
      { rootMargin: '80px', threshold: 0.01 },
    );
  }
  return observer;
}

/** Lazy-load logos for icon placeholders in a rendered list. */
export function hydrateAssetIcons(root: ParentNode = document): void {
  const nodes = root.querySelectorAll<HTMLElement>('.asset-icon[data-icon-source]');
  const io = getObserver();
  for (const el of nodes) {
    if (el.dataset.iconLocal === '1') continue;
    const sourceId = el.dataset.iconSource ?? '';
    const pairId = el.dataset.iconPair ?? '';
    const cached = sourceId && pairId ? cacheGet(cacheKey(sourceId, pairId)) : undefined;
    if (cached?.url && !el.querySelector('img')) applyIcon(el, cached.url);
    if (cached) continue;
    // Token pills hide the icon until a logo has loaded (display:none never intersects), so they load right away.
    // Holdings cards (Activity > Tokens) and Tokeny rows also load right away, so no visible row stays blank until scrolled.
    if (io && !el.closest('.token-pill, [data-icon-eager], .hold-card, .watch-row.is-token')) io.observe(el);
    else void fillIcon(el);
  }
}
