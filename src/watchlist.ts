// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { formatNumber, onLangChange, t } from './i18n';
import { askConfirm } from './confirm-dialog';
import { askText } from './prompt-dialog';
import { paintPhoneWheel } from './phone-wheel';

import './storage';
import { getSource } from './sources';
import type { PairId, Ticker } from './sources';
import { assetIconHtml, hydrateAssetIcons } from './asset-icon';
import { displayPairName, formatPairLabel } from './sources';
import { CURATED_XAHAU_PAIRS, CURATED_XRPL_PAIRS, XAHAU_DEFAULT_PAIR, XRPL_DEFAULT_PAIR, encodeXrplCurrency, type DexPairRef } from './sources/ledger-tokens';
import { pinNativeFirst } from './dex/native-first';
import { lookupDexPair, rememberDexPair } from './sources/dex';
import { STARS_CHANGED_EVENT, loadStarredPairs, starredPairRef, toggleStarredPair } from './stars';
import { loadDexNetworkId } from './sources/dex-networks';
import { fetchAccount, readHoldingsCache } from './dex/account';
import { loadXrplTokenPairs, xrplVolumeGroupSize } from './dex/xrpl-tokens';
import { dedupeTokenPairs, walletTokenPairs } from './dex/trust-tokens';
import { AMM_LP_CURRENCY_RE } from './dex/account-amm-pools';
import { LP_LABEL_EVENT, lpTokenLabel } from './dex/lp-label';
import { onXamanChange } from './dex/xaman';
import type { LedgerId } from './dex/tx';
import { isKeptMarket } from './state-version';
import { VERIFIED_RWA } from './config/verifiedRWA';
import { getStocksProxyUrl } from './config';
import { fetchBatchQuotes } from './dex/batch-quotes';
import { fetchServerPrices, serverPriceKey, type PriceLedger, type WireToken } from './dex/server-prices';
import { DIRECTORY_ROW_PX, DIRECTORY_WINDOW, directoryWindow } from './watchlist-window';

/** Liquid XRPL markets. Issuers checked against the account Domain or the publisher's xrp-ledger.toml. */
const WATCH_ISSUERS = {
  phnix: 'rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN',
  solo: 'rsoLo2S1kiGeCcn6hCUXVrCpGMWLrRrLZz',
  core: 'rcoreNywaoz2ZCQ8Lg2EbSLnGuRBmun6D',
  xpm: 'rXPMxBeefHGxx2K7g5qmmWq3gFsgawkoa',
} as const;

function xrplPair(base: string, issuer: string): string {
  const hit = CURATED_XRPL_PAIRS.find((pair) => pair.base === base && pair.baseIssuer === issuer);
  return hit?.id ?? XRPL_DEFAULT_PAIR.id;
}

export const WATCH_STORAGE_KEY = 'opencharts:watchlists';
export { loadStarredPairs } from './stars';
export const TICKER_INTERVAL_MS = 60_000;

export interface WatchItem {
  sourceId: string;
  pairId: PairId;
}

export interface WatchSection {
  id: string;
  name: string;
  collapsed: boolean;
  items: WatchItem[];
}

export interface WatchList {
  id: string;
  name: string;
  items: WatchItem[];
  sections: WatchSection[];
}

export interface WatchState {
  lists: WatchList[];
  activeId: string;
}

export function defaultWatchState(): WatchState {
  return {
    activeId: 'moje',
    lists: [
      {
        id: 'moje',
        name: t('watch.myList'),
        items: [
          { sourceId: 'dex', pairId: XRPL_DEFAULT_PAIR.id },
          { sourceId: 'dex', pairId: xrplPair('PHNIX', WATCH_ISSUERS.phnix) },
          { sourceId: 'dex', pairId: xrplPair('SOLO', WATCH_ISSUERS.solo) },
          { sourceId: 'dex', pairId: xrplPair('CORE', WATCH_ISSUERS.core) },
          { sourceId: 'dex', pairId: xrplPair('XPM', WATCH_ISSUERS.xpm) },
        ],
        sections: [],
      },
      { id: 'krypto', name: t('sym.crypto'), items: [], sections: [] },
    ],
  };
}

function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `w-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function isPairId(value: string): value is PairId {
  return typeof value === 'string' && value.length > 0 && value.length <= 200;
}

function normalizeItems(raw: unknown): WatchItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((i) => i && typeof i.sourceId === 'string' && isPairId(String(i.pairId)) && isKeptMarket(String(i.sourceId), String(i.pairId)))
    .map((i) => ({ sourceId: 'dex' as const, pairId: (i as WatchItem).pairId as PairId }));
}

function normalizeSection(raw: unknown): WatchSection | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<WatchSection>;
  if (typeof r.id !== 'string' || !r.id) return null;
  const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim() : t('watch.section');
  return { id: r.id, name, collapsed: r.collapsed === true, items: normalizeItems(r.items) };
}

function normalizeList(raw: unknown): WatchList | null {
  if (!raw || typeof raw !== 'object') return null;
  const l = raw as Partial<WatchList> & { name?: string; id?: string };
  if (typeof l.id !== 'string' || typeof l.name !== 'string') return null;
  const trimmed = l.name.trim();
  const name = l.id === 'moje' || trimmed === 'Moje' ? t('watch.myList') : l.id === 'krypto' || trimmed === 'Krypto' ? t('sym.crypto') : trimmed || t('watch.list');
  const sections = Array.isArray(l.sections)
    ? l.sections.map(normalizeSection).filter((s): s is WatchSection => s !== null)
    : [];
  return { id: l.id, name, items: normalizeItems(l.items), sections };
}

export function loadWatchState(): WatchState {
  try {
    const raw = localStorage.getItem(WATCH_STORAGE_KEY);
    if (!raw) return defaultWatchState();
    const parsed = JSON.parse(raw) as Partial<WatchState>;
    if (!Array.isArray(parsed.lists) || parsed.lists.length === 0) return defaultWatchState();
    const lists = parsed.lists.map(normalizeList).filter((l): l is WatchList => l !== null);
    if (!lists.length) return defaultWatchState();
    const activeId = lists.some((l) => l.id === parsed.activeId) ? (parsed.activeId as string) : lists[0]!.id;
    const any = lists.some((l) => l.items.length > 0 || l.sections.some((s) => s.items.length > 0));
    if (!any) return defaultWatchState();
    return { lists, activeId };
  } catch {
    return defaultWatchState();
  }
}

export function saveWatchState(state: WatchState): void {
  localStorage.setItem(WATCH_STORAGE_KEY, JSON.stringify(state));
}

function itemKey(item: WatchItem): string {
  return `${item.sourceId}:${item.pairId}`;
}

export function allListItems(list: WatchList): WatchItem[] {
  return [...list.items, ...list.sections.flatMap((s) => s.items)];
}

function formatPrice(price: number): string {
  if (!Number.isFinite(price)) return '—';
  if (price >= 1000) return price.toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
  if (price >= 1) return price.toLocaleString('en-US', { maximumFractionDigits: 4 });
  if (price >= 0.0001) return price.toLocaleString('en-US', { maximumFractionDigits: 6 });
  return price.toLocaleString('en-US', { maximumSignificantDigits: 4, maximumFractionDigits: 12 });
}

function marketBadges(pairId: string): string {
  const bits: string[] = [];
  // The XRP row (and the RLUSD row on the same XRP/RLUSD pool) is not labelled AMM.
  if (pairId.startsWith('amm:') && pairId !== XRPL_DEFAULT_PAIR.id) bits.push('<span class="mkt-badge">AMM</span>');
  if (VERIFIED_RWA.some((row) => row.kind !== 'stablecoin' && pairId.includes(row.issuer))) bits.push('<span class="mkt-badge is-rwa">RWA</span>');
  if (pairId.includes(':xahau:')) bits.push('<span class="mkt-badge is-xahau">XAHAU</span>');
  return bits.join('');
}

/** RLUSD row shares the XRP/RLUSD pool quote (RLUSD per XRP). Show XRP per RLUSD instead. */
function invertQuote(ticker: Ticker): Ticker {
  const last = ticker.last > 0 ? 1 / ticker.last : ticker.last;
  const pct = ticker.change24hPct;
  let change24hPct = pct;
  if (pct !== null && Number.isFinite(pct)) {
    const r = pct / 100;
    change24hPct = r <= -1 ? pct : (-r / (1 + r)) * 100;
  }
  return { last, change24hPct };
}

function formatPct(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return '—';
  const sign = pct > 0 ? '+' : '';
  return `${sign}${formatNumber(pct, { maximumFractionDigits: 2, minimumFractionDigits: 2 })}%`;
}

export class WatchlistPanel {
  private state: WatchState;
  private quotes = new Map<string, Ticker>();
  private timer: number | null = null;
  private inflight = 0;
  private highlightSource = '';
  private highlightPair = '';
  private menu: HTMLElement | null = null;
  private dragging: { kind: 'item' | 'section'; id: string; section?: string } | null = null;
  private marketTab: 'all' | 'xrpl' | 'rwa' | 'xahau' = 'all';
  private xrplDirectory: DexPairRef[] | null = null;
  private xrplDirectoryLoading = false;
  private dirRowPx = DIRECTORY_ROW_PX;
  private stars: string[] = loadStarredPairs();
  private listMode: 'all' | 'stars' = 'all';
  /** Trust-line rows for the connected Xaman account. Null means no wallet, so the full list stays. */
  private heldPairs: DexPairRef[] | null = null;
  private heldAccount = '';
  private heldLedger = '';
  private heldLoading = false;
  private heldSeq = 0;
  private dirQuoteSeq = 0;

  constructor(
    private readonly root: HTMLElement,
    private readonly onOpen: (sourceId: string, pairId: PairId) => void,
    private readonly onKrakenPairs?: (pairs: PairId[]) => void,
    private readonly onRequestAdd?: () => void,
  ) {
    this.state = loadWatchState();
    document.addEventListener('opencharts:dex-network', () => {
      this.heldPairs = null;
      this.heldLedger = '';
      this.render();
      if (this.heldAccount) void this.syncHeldTokens(this.heldAccount, true);
    });
    document.addEventListener(STARS_CHANGED_EVENT, () => {
      this.stars = loadStarredPairs();
      this.render();
    });
    window.addEventListener(LP_LABEL_EVENT, () => this.render());
    document.addEventListener('opencharts:list-mode', (ev) => {
      const mode = (ev as CustomEvent<string>).detail;
      this.listMode = mode === 'stars' ? 'stars' : 'all';
      this.render();
    });
    this.root.addEventListener('click', (ev) => this.onClick(ev));
    this.root.addEventListener('change', (ev) => this.onChange(ev));
    this.root.addEventListener('submit', (ev) => this.onSubmit(ev));
    this.root.addEventListener('contextmenu', (ev) => this.onContext(ev));
    this.root.addEventListener('dblclick', (ev) => this.onDblClick(ev));
    this.root.addEventListener('dragstart', (ev) => this.onDragStart(ev));
    this.root.addEventListener('dragover', (ev) => this.onDragOver(ev));
    this.root.addEventListener('drop', (ev) => this.onDrop(ev));
    this.root.addEventListener('dragend', () => {
      this.dragging = null;
      this.clearDragOver();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void this.refreshQuotes();
    });
    document.addEventListener('click', () => this.hideMenu());
    this.render();
    this.ensureXrplDirectory();
    window.addEventListener('opencharts:xrpl-tokens', () => {
      if (this.marketTab !== 'xrpl') return;
      this.xrplDirectory = null;
      this.xrplDirectoryLoading = false;
      this.render();
      if (this.heldAccount) void this.syncHeldTokens(this.heldAccount, true);
    });
    const openFromChip = (ev: Event): void => {
      const chip = (ev.target as HTMLElement).closest<HTMLElement>('[data-asset-pair]');
      const sourceId = chip?.getAttribute('data-asset-source');
      const pairId = chip?.getAttribute('data-asset-pair');
      if (sourceId && pairId) this.onOpen(sourceId, pairId as PairId);
    };
    document.querySelector('#asset-strip')?.addEventListener('click', openFromChip);
    document.querySelector('#phone-assets')?.addEventListener('click', openFromChip);
    onLangChange(() => this.render());
    onXamanChange((next) => {
      void this.syncHeldTokens(next.account);
    });
    window.setTimeout(() => void this.refreshQuotes(), 1500);
    this.startTimer();
    this.notifyKrakenPairs();
  }

  refresh(): void {
    this.render();
  }

  private notifyKrakenPairs(): void {
    const pairs = allListItems(this.activeList())
      .filter((i) => i.sourceId === 'kraken')
      .map((i) => i.pairId);
    this.onKrakenPairs?.([...new Set(pairs)]);
  }

  getState(): WatchState {
    return {
      activeId: this.state.activeId,
      lists: this.state.lists.map((l) => ({
        ...l,
        items: l.items.map((i) => ({ ...i })),
        sections: l.sections.map((s) => ({ ...s, items: s.items.map((i) => ({ ...i })) })),
      })),
    };
  }

  activeList(): WatchList {
    return this.state.lists.find((l) => l.id === this.state.activeId) ?? this.state.lists[0]!;
  }

  hasItem(sourceId: string, pairId: PairId): boolean {
    return allListItems(this.activeList()).some((i) => i.sourceId === sourceId && i.pairId === pairId);
  }

  addItem(sourceId: string, pairId: PairId): boolean {
    if (!isPairId(String(pairId))) return false;
    const list = this.activeList();
    if (allListItems(list).some((i) => i.sourceId === sourceId && i.pairId === pairId)) return false;
    list.items.push({ sourceId, pairId });
    this.persist();
    this.render();
    void this.refreshQuotes();
    return true;
  }

  /** With sectionId ('' = loose) only that row goes; without it every copy in the list is removed. */
  /** Re-read the lists after another device changed them. */
  reloadFromStorage(): void {
    this.state = loadWatchState();
    this.render();
    void this.refreshQuotes();
  }

  removeItem(sourceId: string, pairId: PairId, sectionId?: string): boolean {
    const list = this.activeList();
    const key = `${sourceId}:${pairId}`;
    const before = allListItems(list).length;
    if (sectionId === undefined || sectionId === '') list.items = list.items.filter((i) => itemKey(i) !== key);
    for (const s of list.sections) {
      if (sectionId === undefined || sectionId === s.id) s.items = s.items.filter((i) => itemKey(i) !== key);
    }
    if (allListItems(list).length === before) return false;
    this.persist();
    this.render();
    return true;
  }

  /** Live quote hook (Kraken WebSocket ticker, later). */
  updateQuote(sourceId: string, pairId: PairId, ticker: Ticker): void {
    this.quotes.set(`${sourceId}:${pairId}`, ticker);
    const row = this.root.querySelector<HTMLElement>(`[data-watch-key="${sourceId}:${pairId}"]`);
    if (row) this.paintRow(row, ticker);
  }

  highlight(sourceId: string, pairId: PairId): void {
    this.highlightSource = sourceId;
    this.highlightPair = pairId;
    this.root.querySelectorAll('.watch-row').forEach((el) => {
      el.classList.toggle('is-active', el.getAttribute('data-watch-key') === `${sourceId}:${pairId}`);
    });
    document.querySelectorAll<HTMLButtonElement>('#asset-strip [data-asset-pair], #phone-assets [data-asset-pair]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.assetSource === sourceId && btn.dataset.assetPair === pairId);
    });
    this.paintPhoneAssets(this.activeList());
  }

  startTimer(): void {
    this.stopTimer();
    this.timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void this.refreshQuotes();
    }, TICKER_INTERVAL_MS);
  }

  stopTimer(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  private persist(): void {
    saveWatchState(this.state);
  }

  private async refreshQuotes(): Promise<void> {
    const items = allListItems(this.activeList());
    const seq = ++this.inflight;
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < items.length) {
        const item = items[cursor]!;
        cursor += 1;
        const src = getSource(item.sourceId);
        if (!src) continue;
        try {
          const ticker = await src.fetchTicker(item.pairId);
          if (seq !== this.inflight) return;
          this.quotes.set(itemKey(item), ticker);
          this.root.querySelectorAll<HTMLElement>(`[data-watch-key="${itemKey(item)}"]`).forEach((row) => this.paintRow(row, ticker));
          this.paintPhoneChange(item, ticker);
        } catch {
          /* leave last known quote */
        }
      }
    };
    const n = Math.min(4, items.length);
    await Promise.all(Array.from({ length: n }, () => worker()));
  }

  private paintRow(row: HTMLElement, ticker: Ticker): void {
    const shown = row.dataset.quote === 'rlusd-in-xrp' ? invertQuote(ticker) : ticker;
    const lastEl = row.querySelector('.watch-last');
    const chEl = row.querySelector('.watch-chg');
    if (lastEl) lastEl.textContent = formatPrice(shown.last);
    if (chEl) {
      chEl.textContent = formatPct(shown.change24hPct);
      chEl.classList.remove('up', 'down');
      if (shown.change24hPct !== null) {
        if (shown.change24hPct > 0) chEl.classList.add('up');
        else if (shown.change24hPct < 0) chEl.classList.add('down');
      }
    }
  }

  private addSection(): void {
    const list = this.activeList();
    list.sections.push({ id: newId(), name: t('watch.section'), collapsed: false, items: [] });
    this.persist();
    this.render();
  }

  private removeSection(id: string): void {
    const list = this.activeList();
    const sec = list.sections.find((s) => s.id === id);
    if (!sec) return;
    void askConfirm(t('watch.deleteSectionConfirm', { name: sec.name }), t('draw.delete')).then((ok) => {
      if (!ok) return;
      const current = this.activeList();
      const target = current.sections.find((s) => s.id === id);
      if (!target) return;
      current.items.push(...target.items);
      current.sections = current.sections.filter((s) => s.id !== id);
      this.persist();
      this.render();
    });
  }

  private hideMenu(): void {
    this.menu?.remove();
    this.menu = null;
  }

  private showMenu(x: number, y: number): void {
    this.hideMenu();
    const menu = document.createElement('div');
    menu.className = 'watch-menu';
    menu.setAttribute('role', 'menu');
    menu.innerHTML = `<button type="button" role="menuitem" data-watch-action="add-section">${t('watch.addSection')}</button><button type="button" role="menuitem" data-watch-action="rename-list">${t('watch.renameList')}</button>`;
    menu.style.left = `${Math.min(x, window.innerWidth - 160)}px`;
    menu.style.top = `${Math.min(y, window.innerHeight - 48)}px`;
    document.body.append(menu);
    this.menu = menu;
    menu.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const act = (ev.target as HTMLElement).closest<HTMLElement>('[data-watch-action]')?.dataset.watchAction;
      this.hideMenu();
      if (act === 'add-section') this.addSection();
      if (act === 'rename-list') this.renameList();
    });
  }

  private renameList(): void {
    const list = this.activeList();
    void askText(t('watch.renameList'), list.name).then((next) => {
      if (next == null) return;
      const name = next.trim();
      if (!name || name === list.name) return;
      list.name = name;
      this.persist();
      this.render();
    });
  }

  private moveToList(destId: string, kind: 'item' | 'section', id: string, sectionId = ''): void {
    const src = this.activeList();
    const dest = this.state.lists.find((l) => l.id === destId);
    if (!dest || dest.id === src.id) return;
    if (kind === 'section') {
      const sec = src.sections.find((s) => s.id === id);
      if (!sec) return;
      src.sections = src.sections.filter((s) => s.id !== id);
      dest.sections.push(sec);
    } else {
      const pool = sectionId ? src.sections.find((s) => s.id === sectionId)?.items : src.items;
      const item = pool?.find((i) => itemKey(i) === id);
      if (!pool || !item) return;
      const key = itemKey(item);
      if (sectionId) {
        const sec = src.sections.find((s) => s.id === sectionId);
        if (sec) sec.items = sec.items.filter((i) => itemKey(i) !== key);
      } else {
        src.items = src.items.filter((i) => itemKey(i) !== key);
      }
      dest.items.push(item);
    }
    this.persist();
    this.render();
  }

  private showMoveMenu(x: number, y: number, kind: 'item' | 'section', id: string, sectionId = ''): void {
    const others = this.state.lists.filter((l) => l.id !== this.activeList().id);
    if (!others.length) {
      this.showMenu(x, y);
      return;
    }
    this.hideMenu();
    const menu = document.createElement('div');
    menu.className = 'watch-menu';
    menu.setAttribute('role', 'menu');
    menu.innerHTML = others
      .map((l) => `<button type="button" role="menuitem" data-move-list="${l.id}">${t('watch.moveTo', { name: l.name })}</button>`)
      .join('');
    menu.style.left = `${Math.min(x, window.innerWidth - 220)}px`;
    menu.style.top = `${Math.min(y, window.innerHeight - 48)}px`;
    document.body.append(menu);
    this.menu = menu;
    menu.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const dest = (ev.target as HTMLElement).closest<HTMLElement>('[data-move-list]')?.dataset.moveList;
      this.hideMenu();
      if (dest) this.moveToList(dest, kind, id, sectionId);
    });
  }

  private onContext(ev: MouseEvent): void {
    ev.preventDefault();
    const row = (ev.target as HTMLElement).closest<HTMLElement>('.watch-row');
    const sec = (ev.target as HTMLElement).closest<HTMLElement>('[data-watch-section]');
    if (row?.dataset.watchKey) {
      this.showMoveMenu(ev.clientX, ev.clientY, 'item', row.dataset.watchKey, row.dataset.section ?? '');
      return;
    }
    const secId = sec?.getAttribute('data-watch-section');
    if (secId && (ev.target as HTMLElement).closest('.watch-sec-head')) {
      this.showMoveMenu(ev.clientX, ev.clientY, 'section', secId);
      return;
    }
    this.showMenu(ev.clientX, ev.clientY);
  }

  private onDblClick(ev: Event): void {
    const nameEl = (ev.target as HTMLElement).closest<HTMLElement>('[data-watch-section-name]');
    if (!nameEl) return;
    ev.preventDefault();
    const id = nameEl.dataset.watchSectionName;
    const sec = this.activeList().sections.find((s) => s.id === id);
    if (!sec) return;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'watch-sec-input';
    input.value = sec.name;
    nameEl.replaceWith(input);
    input.focus();
    input.select();
    const commit = (): void => {
      const next = input.value.trim() || t('watch.section');
      sec.name = next;
      this.persist();
      this.render();
    };
    input.addEventListener('blur', commit, { once: true });
    input.addEventListener('keydown', (ke) => {
      if (ke.key === 'Enter') input.blur();
      if (ke.key === 'Escape') {
        input.removeEventListener('blur', commit);
        this.render();
      }
    });
  }

  private onDragStart(ev: DragEvent): void {
    const handleSec = (ev.target as HTMLElement).closest<HTMLElement>('[data-watch-section-drag]');
    const row = (ev.target as HTMLElement).closest<HTMLElement>('.watch-row');
    const dt = ev.dataTransfer;
    if (!dt) return;
    if (handleSec) {
      this.dragging = { kind: 'section', id: handleSec.dataset.watchSectionDrag ?? '' };
      dt.setData('text/plain', `section:${this.dragging.id}`);
      dt.effectAllowed = 'move';
      ev.stopPropagation();
      return;
    }
    if (row?.dataset.watchKey) {
      this.dragging = { kind: 'item', id: row.dataset.watchKey, section: row.dataset.section ?? '' };
      dt.setData('text/plain', `item:${row.dataset.watchKey}`);
      dt.effectAllowed = 'move';
    }
  }

  private onDragOver(ev: DragEvent): void {
    if (!this.dragging) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
    this.clearDragOver();
    const target =
      this.dragging.kind === 'section'
        ? (ev.target as HTMLElement).closest('.watch-section')
        : (ev.target as HTMLElement).closest('.watch-row, .watch-section, .watch-loose');
    target?.classList.add('is-drag-over');
  }

  private clearDragOver(): void {
    this.root.querySelectorAll('.is-drag-over').forEach((el) => el.classList.remove('is-drag-over'));
  }

  private takeItem(key: string, sectionId?: string): WatchItem | null {
    const list = this.activeList();
    const fromLoose = sectionId ? -1 : list.items.findIndex((i) => itemKey(i) === key);
    if (fromLoose >= 0) {
      const [item] = list.items.splice(fromLoose, 1);
      return item ?? null;
    }
    for (const s of list.sections) {
      if (sectionId && s.id !== sectionId) continue;
      const idx = s.items.findIndex((i) => itemKey(i) === key);
      if (idx >= 0) {
        const [item] = s.items.splice(idx, 1);
        return item ?? null;
      }
    }
    return null;
  }

  private onDrop(ev: DragEvent): void {
    ev.preventDefault();
    this.clearDragOver();
    const list = this.activeList();
    const drag = this.dragging;
    this.dragging = null;
    const text = ev.dataTransfer?.getData('text/plain') ?? '';
    const sectionId = drag?.kind === 'section' ? drag.id : text.startsWith('section:') ? text.slice(8) : '';
    const itemKeyData = drag?.kind === 'item' ? drag.id : text.startsWith('item:') ? text.slice(5) : '';
    if (sectionId) {
      const target = (ev.target as HTMLElement).closest<HTMLElement>('.watch-section');
      const toId = target?.dataset.watchSection;
      const from = list.sections.findIndex((s) => s.id === sectionId);
      if (from < 0) return;
      let to = toId ? list.sections.findIndex((s) => s.id === toId) : list.sections.length - 1;
      if (to < 0) to = list.sections.length - 1;
      if (from === to) return;
      const [moved] = list.sections.splice(from, 1);
      if (!moved) return;
      if (from < to) to -= 1;
      list.sections.splice(to, 0, moved);
      this.persist();
      this.render();
      return;
    }
    if (!itemKeyData) return;
    const item = this.takeItem(itemKeyData, drag?.kind === 'item' ? drag.section : undefined);
    if (!item) return;
    const row = (ev.target as HTMLElement).closest<HTMLElement>('.watch-row');
    const sectionEl = (ev.target as HTMLElement).closest<HTMLElement>('.watch-section');
    if (row?.dataset.watchKey) {
      const destSection = row.dataset.section || '';
      const dest = destSection ? list.sections.find((s) => s.id === destSection)?.items : list.items;
      if (!dest) {
        list.items.push(item);
      } else {
        const idx = dest.findIndex((i) => itemKey(i) === row.dataset.watchKey);
        dest.splice(idx >= 0 ? idx : dest.length, 0, item);
      }
    } else if (sectionEl?.dataset.watchSection) {
      const sec = list.sections.find((s) => s.id === sectionEl.dataset.watchSection);
      (sec?.items ?? list.items).push(item);
    } else {
      list.items.push(item);
    }
    this.persist();
    this.render();
  }

  private toggleStar(id: string): void {
    // The change event reloads this.stars and repaints the list.
    toggleStarredPair(id, lookupDexPair(id));
  }

  /** A starred pair that is not in the loaded list (starred from search, or outside the wallet). */
  private offListStar(id: string, networkId: string): DexPairRef | undefined {
    const ref = starredPairRef(id) ?? lookupDexPair(id);
    if (!ref || ref.networkId !== networkId) return undefined;
    rememberDexPair(ref);
    return ref;
  }

  private onClick(ev: Event): void {
    const el = ev.target as HTMLElement;
    const star = el.closest<HTMLButtonElement>('[data-star]');
    if (star?.dataset.star) {
      ev.preventDefault();
      ev.stopPropagation();
      this.toggleStar(star.dataset.star);
      return;
    }
    const modeTab = el.closest<HTMLButtonElement>('[data-list-mode]');
    if (modeTab?.dataset.listMode === 'all' || modeTab?.dataset.listMode === 'stars') {
      if (this.listMode !== modeTab.dataset.listMode) {
        this.listMode = modeTab.dataset.listMode;
        this.render();
      }
      return;
    }
    const market = el.closest<HTMLButtonElement>('[data-market-tab]');
    if (market?.dataset.marketTab === 'all' || market?.dataset.marketTab === 'xrpl' || market?.dataset.marketTab === 'rwa' || market?.dataset.marketTab === 'xahau') {
      this.marketTab = market.dataset.marketTab;
      this.render();
      return;
    }
    const menuBtn = el.closest<HTMLButtonElement>('[data-watch-action="list-menu"]');
    if (menuBtn) {
      ev.stopPropagation();
      const rect = menuBtn.getBoundingClientRect();
      this.showMenu(rect.left, rect.bottom + 4);
      return;
    }
    const addSection = el.closest<HTMLButtonElement>('[data-watch-action="add-section"]');
    if (addSection) {
      this.addSection();
      return;
    }
    const toggle = el.closest<HTMLButtonElement>('[data-watch-action="toggle-section"]');
    if (toggle) {
      ev.preventDefault();
      ev.stopPropagation();
      const id = toggle.dataset.watchSectionId;
      const sec = this.activeList().sections.find((s) => s.id === id);
      if (sec) {
        sec.collapsed = !sec.collapsed;
        this.persist();
        this.render();
      }
      return;
    }
    const delSec = el.closest<HTMLButtonElement>('[data-watch-action="remove-section"]');
    if (delSec) {
      ev.preventDefault();
      ev.stopPropagation();
      if (delSec.dataset.watchSectionId) this.removeSection(delSec.dataset.watchSectionId);
      return;
    }
    const removeList = el.closest<HTMLButtonElement>('[data-watch-action="remove-list"]');
    if (removeList) {
      if (this.state.lists.length <= 1) return;
      const id = this.state.activeId;
      this.state.lists = this.state.lists.filter((l) => l.id !== id);
      this.state.activeId = this.state.lists[0]!.id;
      this.persist();
      this.render();
      void this.refreshQuotes();
      return;
    }
    const addSymbol = el.closest<HTMLButtonElement>('[data-watch-action="add-symbol"]');
    if (addSymbol) {
      this.onRequestAdd?.();
      return;
    }
    const addList = el.closest<HTMLButtonElement>('[data-watch-action="add-list"]');
    if (addList) {
      void askText(t('watch.newListName'), t('watch.newListDefault')).then((name) => {
        if (!name || !name.trim()) return;
        const list: WatchList = { id: newId(), name: name.trim(), items: [], sections: [] };
        this.state.lists.push(list);
        this.state.activeId = list.id;
        this.persist();
        this.render();
      });
      return;
    }
    const del = el.closest<HTMLElement>('[data-watch-remove]');
    if (del) {
      ev.preventDefault();
      ev.stopPropagation();
      const key = del.getAttribute('data-watch-remove');
      if (!key) return;
      const cut = key.indexOf(':');
      const sourceId = key.slice(0, cut);
      const pairId = key.slice(cut + 1);
      const sectionId = del.closest<HTMLElement>('.watch-row')?.dataset.section ?? '';
      if (cut > 0 && pairId) this.removeItem(sourceId, pairId as PairId, sectionId);
      return;
    }
    const row = el.closest<HTMLElement>('.watch-row');
    if (row) {
      const sourceId = row.dataset.source;
      const pairId = row.dataset.pair as PairId | undefined;
      if (sourceId && pairId) this.onOpen(sourceId, pairId);
    }
  }

  private onChange(ev: Event): void {
    const sel = ev.target as HTMLSelectElement;
    if (sel.id === 'watch-list-select') {
      this.state.activeId = sel.value;
      this.persist();
      this.render();
      void this.refreshQuotes();
    }
  }

  private onSubmit(ev: Event): void {
    ev.preventDefault();
  }

  private render(): void {
    const list = this.activeList();
    const directory = this.xrplDirectoryRows();
    this.notifyKrakenPairs();
    this.root.innerHTML = `${this.listModeTabsHtml()}<div class="watch-body">${directory || `<p class="watch-empty">${t('dex.loading')}</p>`}</div>`;
    hydrateAssetIcons(this.root);
    this.paintAssetStrip(list);
    this.paintPhoneAssets(list);
    this.bindDirectoryScroll();
    requestAnimationFrame(() => this.measureDirectoryRow());
    void this.refreshDirectoryQuotes();
  }

  /** Desktop: All | ★ Favourites above the token list. Phones and the xApp use the bottom nav. */
  private listModeTabsHtml(): string {
    const tab = (mode: 'all' | 'stars', label: string): string => {
      const on = this.listMode === mode;
      return `<button type="button" class="watch-mode-tab${on ? ' is-on' : ''}" role="tab" aria-selected="${on ? 'true' : 'false'}" data-list-mode="${mode}">${escapeHtml(label)}</button>`;
    };
    return `<div class="watch-mode-tabs" role="tablist" aria-label="${escapeHtml(t('nav.tokens'))}">${tab('all', t('watch.tabAll'))}${tab('stars', `★ ${t('nav.stars')}`)}</div>`;
  }

  private ensureXrplDirectory(): void {
    if (this.xrplDirectory || this.xrplDirectoryLoading) return;
    this.xrplDirectoryLoading = true;
    void loadXrplTokenPairs().then((pairs) => {
      for (const pair of pairs) rememberDexPair(pair);
      this.xrplDirectory = pairs;
      this.xrplDirectoryLoading = false;
      this.render();
      if (this.heldAccount) void this.syncHeldTokens(this.heldAccount, true);
    });
  }

  private listPairs(): DexPairRef[] {
    const xahau = loadDexNetworkId() === 'xahau';
    const native = xahau ? 'XAH' : 'XRP';
    const catalog = xahau ? [...CURATED_XAHAU_PAIRS] : (this.xrplDirectory ?? []);
    const heldHere = this.heldPairs && this.heldLedger === (xahau ? 'xahau' : 'xrpl');
    const rows = this.listMode === 'stars' || !heldHere ? catalog : this.heldPairs!;
    const isNative = (pair: DexPairRef) => pair.label !== 'RLUSD' && !pair.baseIssuer && pair.base.toUpperCase() === native;
    const withNative = rows.some(isNative) ? rows : [xahau ? XAHAU_DEFAULT_PAIR : XRPL_DEFAULT_PAIR, ...rows];
    return dedupeTokenPairs(pinNativeFirst(withNative, isNative));
  }

  /** Connected Xaman only. A pasted watch address does not narrow the token list. */
  private async syncHeldTokens(account: string | null, force = false): Promise<void> {
    const ledger: LedgerId = loadDexNetworkId() === 'xahau' ? 'xahau' : 'xrpl';
    if (!account) {
      const changed = this.heldAccount !== '' || this.heldPairs !== null;
      this.heldAccount = '';
      this.heldLedger = '';
      this.heldPairs = null;
      this.heldLoading = false;
      if (changed) this.render();
      return;
    }
    if (!force && account === this.heldAccount && ledger === this.heldLedger && this.heldPairs && !this.heldLoading) return;
    const firstLoad = !(account === this.heldAccount && ledger === this.heldLedger && this.heldPairs);
    this.heldAccount = account;
    this.heldLedger = ledger;
    const native = ledger === 'xahau' ? 'XAH' : 'XRP';
    const catalog = ledger === 'xahau' ? [...CURATED_XAHAU_PAIRS] : (this.xrplDirectory ?? []);
    const cached = readHoldingsCache(ledger, account);
    if (firstLoad && cached) {
      this.heldPairs = walletTokenPairs(catalog, cached.account.lines, native);
      this.heldLoading = false;
      this.render();
    } else if (firstLoad) {
      this.heldPairs = null;
      this.heldLoading = true;
      this.render();
    }
    const seq = ++this.heldSeq;
    try {
      const snap = await fetchAccount(ledger, account);
      if (seq !== this.heldSeq || this.heldAccount !== account || this.heldLedger !== ledger) return;
      const rows = walletTokenPairs(catalog, snap.lines, native);
      for (const row of rows) if (row.kind === 'book') rememberDexPair(row);
      this.heldPairs = rows;
    } catch {
      if (seq !== this.heldSeq || this.heldAccount !== account || this.heldLedger !== ledger) return;
      const native = ledger === 'xahau' ? 'XAH' : 'XRP';
      this.heldPairs = walletTokenPairs([], [], native);
    } finally {
      if (seq === this.heldSeq && this.heldAccount === account && this.heldLedger === ledger) {
        this.heldLoading = false;
        this.render();
      }
    }
  }

  private directoryEntries(): Array<{ label: string } | { pair: DexPairRef }> {
    const networkId = loadDexNetworkId();
    const listed = this.listPairs();
    const byId = new Map(listed.map((pair) => [pair.id, pair]));
    const starred = this.stars
      .map((id) => byId.get(id) ?? this.offListStar(id, networkId))
      .filter((pair): pair is DexPairRef => pair != null);
    if (this.listMode === 'stars') {
      if (!starred.length) return [{ label: t('watch.starredEmpty') }];
      return [{ label: t('watch.starred') }, ...starred.map((pair) => ({ pair }))];
    }
    if (!listed.length && !starred.length) return [];
    const starredIds = new Set(starred.map((pair) => pair.id));
    const rest = listed.filter((pair) => !starredIds.has(pair.id));
    const entries: Array<{ label: string } | { pair: DexPairRef }> = [];
    if (starred.length) {
      entries.push({ label: t('watch.starred') });
      for (const pair of starred) entries.push({ pair });
    }
    if (loadDexNetworkId() === 'xahau' || this.heldPairs) {
      for (const pair of rest) entries.push({ pair });
      return entries;
    }
    const split = Math.min(xrplVolumeGroupSize(), rest.length);
    if (split > 0) entries.push({ label: t('watch.topVolume') });
    for (let i = 0; i < rest.length; i++) {
      if (split > 0 && i === split) entries.push({ label: t('watch.byAmm') });
      const pair = rest[i];
      if (pair) entries.push({ pair });
    }
    if (split === 0 && rest.length) entries.push({ label: t('watch.byAmm') });
    return entries;
  }

  private directoryEntryHtml(entry: { label: string } | { pair: DexPairRef }): string {
    if ('label' in entry) return `<div class="watch-dir-label">${escapeHtml(entry.label)}</div>`;
    return this.directoryRow(entry.pair);
  }

  private directoryRow(pair: DexPairRef): string {
    const lpCode = pair.base || '';
    const label = AMM_LP_CURRENCY_RE.test(lpCode)
      ? lpTokenLabel(pair.networkId === 'xahau' ? 'xahau' : 'xrpl', pair.baseIssuer)
      : displayPairName(pair.label);
    const on = this.stars.includes(pair.id);
    const rlusdInXrp = pair.label === 'RLUSD';
    const raw = this.quotes.get(`dex:${pair.id}`);
    const ticker = raw && rlusdInXrp ? invertQuote(raw) : raw;
    const last = ticker ? formatPrice(ticker.last) : '—';
    const chg = ticker ? formatPct(ticker.change24hPct) : '—';
    const dir = ticker?.change24hPct == null || ticker.change24hPct === 0 ? '' : ticker.change24hPct > 0 ? ' up' : ' down';
    const quoteAttr = rlusdInXrp ? ' data-quote="rlusd-in-xrp"' : '';
    return `<div class="watch-row is-token" role="button" tabindex="0" data-source="dex" data-pair="${escapeHtml(pair.id)}"${quoteAttr}>
      <button type="button" class="watch-star${on ? ' is-on' : ''}" data-star="${escapeHtml(pair.id)}" aria-pressed="${on ? 'true' : 'false'}" aria-label="${on ? t('watch.unstar') : t('watch.star')}">${on ? '★' : '☆'}</button>
      ${assetIconHtml('dex', pair.id, label)}
      <span class="watch-sym">${escapeHtml(label)}${marketBadges(pair.id)}</span>
      <span class="watch-ex">DEX</span>
      <span class="watch-last">${escapeHtml(last)}</span>
      <span class="watch-chg${dir}">${escapeHtml(chg)}</span>
    </div>`;
  }

  /** Visible token rows use the same DEX ticker as the rest of the list. */
  private async refreshDirectoryQuotes(): Promise<void> {
    const rows = [...this.root.querySelectorAll<HTMLElement>('.watch-row.is-token[data-pair]')];
    const seq = ++this.dirQuoteSeq;
    const src = getSource('dex');
    if (!src || !rows.length) return;
    // Fast path: one same-origin request prices every visible row, with the 24 h change.
    const ids = [...new Set(rows.map((row) => row.dataset.pair ?? '').filter((id) => id && !this.quotes.has(`dex:${id}`)))];
    if (ids.length) {
      const batch = await fetchBatchQuotes(ids);
      if (seq !== this.dirQuoteSeq) return;
      if (batch) {
        for (const [pairId, q] of batch) {
          const ticker: Ticker = { last: q.last, change24hPct: q.change24hPct };
          this.quotes.set(`dex:${pairId}`, ticker);
          this.paintDirectoryQuote(pairId, ticker);
        }
      }
    }
    const pending = rows.filter((row) => !this.quotes.has(`dex:${row.dataset.pair ?? ''}`));
    if (!pending.length) return;
    void this.paintServerDirectoryPrices(pending);
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < pending.length) {
        const pairId = pending[cursor++]?.dataset.pair;
        if (!pairId) continue;
        const key = `dex:${pairId}`;
        const known = this.quotes.get(key);
        if (known) {
          this.paintDirectoryQuote(pairId, known);
          continue;
        }
        try {
          const ticker = await src.fetchTicker(pairId as PairId);
          if (seq !== this.dirQuoteSeq) return;
          this.quotes.set(key, ticker);
          this.paintDirectoryQuote(pairId, ticker);
        } catch {
          /* leave the dash */
        }
      }
    };
    const n = Math.min(4, pending.length);
    await Promise.all(Array.from({ length: n }, () => worker()));
  }

  /**
   * The Worker prices many tokens in one request. Rows that still show a dash get that price at once;
   * the per-token ticker below follows and adds the 24 h change. Any failure leaves the rows as they were.
   * XRP priced in a stablecoin (`:inv`) is the inverse of the stablecoin price in XRP.
   */
  private async paintServerDirectoryPrices(rows: HTMLElement[]): Promise<void> {
    const byId = new Map(this.listPairs().map((pair) => [pair.id, pair]));
    const asked = new Map<PriceLedger, Array<{ pairId: string; token: WireToken; invert: boolean }>>();
    for (const row of rows) {
      const pairId = row.dataset.pair;
      if (!pairId || this.quotes.has(`dex:${pairId}`)) continue;
      let token: WireToken | null = null;
      let networkId: string | undefined;
      let invert = false;
      if (pairId.startsWith('amm:')) {
        // XRP/RLUSD pool: RLUSD per XRP = 1 / (XRP per RLUSD).
        if (pairId !== XRPL_DEFAULT_PAIR.id) continue;
        networkId = 'xrpl';
        invert = true;
        token = { currency: encodeXrplCurrency('RLUSD'), issuer: XRPL_DEFAULT_PAIR.quoteIssuer ?? '' };
        if (!token.issuer) continue;
      } else {
        const pair = byId.get(pairId) ?? lookupDexPair(pairId);
        // Ledger pairs listed from GeckoTerminal (`gt:`) are priced from the ledger as well, like fetchTicker does.
        const fromId = /^(?:gt|book):(xrpl|xahau):([^.:]+)\.([^_]+)_(XRP|XAH)(:inv)?$/.exec(pairId);
        networkId = pair?.networkId ?? fromId?.[1];
        invert = pair?.invert === true || fromId?.[5] === ':inv';
        const base = invert ? (pair?.quote ?? fromId?.[2]) : pair?.baseIssuer ? pair.base : fromId?.[2];
        const issuer = invert ? (pair?.quoteIssuer ?? fromId?.[3]) : (pair?.baseIssuer ?? fromId?.[3]);
        const quote = invert ? 'XRP' : (pair?.quote ?? fromId?.[4]);
        if ((networkId !== 'xrpl' && networkId !== 'xahau') || !base || !issuer) continue;
        if (quote !== (networkId === 'xahau' ? 'XAH' : 'XRP')) continue;
        token = { currency: encodeXrplCurrency(base), issuer };
      }
      if (networkId !== 'xrpl' && networkId !== 'xahau') continue;
      const list = asked.get(networkId) ?? [];
      list.push({ pairId, token, invert });
      asked.set(networkId, list);
    }
    const proxy = getStocksProxyUrl();
    for (const [ledger, list] of asked) {
      const prices = await fetchServerPrices(proxy, ledger, list.map((item) => item.token));
      for (const item of list) {
        const raw = prices.get(serverPriceKey(item.token));
        const price = typeof raw === 'number' && item.invert ? 1 / raw : raw;
        if (typeof price !== 'number' || !(price > 0) || this.quotes.has(`dex:${item.pairId}`)) continue;
        const sel = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(item.pairId) : item.pairId.replace(/"/g, '\\"');
        this.root.querySelectorAll<HTMLElement>(`.watch-row.is-token[data-pair="${sel}"]`).forEach((row) => {
          const el = row.querySelector('.watch-last');
          if (!el || el.textContent !== '—') return;
          const shown = row.dataset.quote === 'rlusd-in-xrp' && price > 0 ? 1 / price : price;
          el.textContent = formatPrice(shown);
        });
      }
    }
  }

  private paintDirectoryQuote(pairId: string, ticker: Ticker): void {
    const sel = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(pairId) : pairId.replace(/"/g, '\\"');
    this.root.querySelectorAll<HTMLElement>(`.watch-row.is-token[data-pair="${sel}"]`).forEach((row) => this.paintRow(row, ticker));
  }

  private xrplDirectoryRows(): string {
    this.ensureXrplDirectory();
    if (this.heldLoading && this.listMode !== 'stars') return '';
    const entries = this.directoryEntries();
    if (!entries.length) return '';
    const body = this.root.querySelector('.watch-body');
    const { start, end } = directoryWindow(entries.length, body?.scrollTop ?? 0, this.dirRowPx);
    const rows = entries.slice(start, end).map((entry) => this.directoryEntryHtml(entry)).join('');
    return `<div class="watch-dir" style="--dir-count:${entries.length};--dir-row:${this.dirRowPx}px">
      <div class="watch-dir-spacer"></div>
      <div class="watch-dir-window" style="--dir-start:${start}">${rows}</div>
    </div>`;
  }

  private bindDirectoryScroll(): void {
    const body = this.root.querySelector<HTMLElement>('.watch-body');
    if (!body || body.dataset.dirScroll === '1') return;
    body.dataset.dirScroll = '1';
    body.addEventListener('scroll', () => {
      const entries = this.directoryEntries();
      if (!entries.length) return;
      const { start } = directoryWindow(entries.length, body.scrollTop, this.dirRowPx);
      const host = body.querySelector<HTMLElement>('.watch-dir-window');
      if (!host || host.style.getPropertyValue('--dir-start') === String(start)) return;
      const end = Math.min(entries.length, start + DIRECTORY_WINDOW);
      host.style.setProperty('--dir-start', String(start));
      host.innerHTML = entries.slice(start, end).map((entry) => this.directoryEntryHtml(entry)).join('');
      hydrateAssetIcons(host);
      void this.refreshDirectoryQuotes();
    });
  }

  private measureDirectoryRow(): void {
    const row = this.root.querySelector<HTMLElement>('.watch-dir .watch-row');
    if (!row) return;
    const height = row.getBoundingClientRect().height;
    if (height < 24 || Math.abs(height - this.dirRowPx) < 1) return;
    this.dirRowPx = height;
    const dir = this.root.querySelector<HTMLElement>('.watch-dir');
    if (!dir) return;
    dir.style.setProperty('--dir-row', `${height}px`);
    const host = dir.querySelector<HTMLElement>('.watch-dir-window');
    // The window's top comes from CSS: top: calc(var(--dir-start) * var(--dir-row)).
    // An inline `top` here would override it and stay fixed while scrolling moves --dir-start.
    host?.style.removeProperty('top');
  }

  private paintPhoneChange(item: WatchItem, ticker: Ticker): void {
    const key = itemKey(item);
    document.querySelectorAll<HTMLElement>('#phone-assets [data-asset-key]').forEach((chip) => {
      if (chip.dataset.assetKey !== key) return;
      const ch = chip.querySelector('.chg');
      if (!ch) return;
      ch.textContent = formatPct(ticker.change24hPct);
      ch.classList.remove('up', 'down');
      if (ticker.change24hPct !== null && ticker.change24hPct !== 0) ch.classList.add(ticker.change24hPct > 0 ? 'up' : 'down');
    });
  }

  private paintPhoneAssets(list: WatchList): void {
    const root = document.querySelector<HTMLElement>('#phone-assets');
    if (!root) return;
    const items = allListItems(list);
    const selected = `${this.highlightSource}\u001f${this.highlightPair}`;
    const rows = items.map((item) => {
      const label = formatPairLabel(item.sourceId, item.pairId).replace('/', '');
      return { id: `${item.sourceId}\u001f${item.pairId}`, label, aria: formatPairLabel(item.sourceId, item.pairId) };
    });
    if (this.highlightSource && this.highlightPair && !rows.some((row) => row.id === selected)) {
      const label = formatPairLabel(this.highlightSource, this.highlightPair);
      rows.unshift({ id: selected, label: label.replace('/', ''), aria: label });
    }
    paintPhoneWheel(
      root,
      rows,
      selected,
      (id) => {
        const split = id.indexOf('\u001f');
        if (split < 0) return;
        const sourceId = id.slice(0, split);
        const pairId = id.slice(split + 1);
        if (sourceId === this.highlightSource && pairId === this.highlightPair) return;
        this.onOpen(sourceId, pairId as PairId);
      },
    );
  }

  private paintAssetStrip(list: WatchList): void {
    const root = document.querySelector<HTMLElement>('#asset-strip');
    if (!root) return;
    const items = allListItems(list);
    root.innerHTML = items
      .map((item) => {
        const on = item.sourceId === this.highlightSource && item.pairId === this.highlightPair;
        const label = formatPairLabel(item.sourceId, item.pairId);
        return `<button type="button" class="strip-chip${on ? ' is-active' : ''}" data-asset-source="${escapeHtml(item.sourceId)}" data-asset-pair="${escapeHtml(item.pairId)}">${escapeHtml(label)}</button>`;
      })
      .join('');
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
}
