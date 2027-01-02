// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { pinNativeFirst } from './dex/native-first';
import { assetIconHtml, hydrateAssetIcons } from './asset-icon';
import { coinName } from './coin-names';
import { onLangChange, t } from './i18n';

import {
  type CategoryFilter,
  type SourceFilter,
  type SymbolInfo,
  displayPairName,
  formatPairLabel,
  loadAllSymbols,
  searchSymbols,
} from './sources/catalog';
import { searchDexSymbols } from './sources/dex';
import { DEX_NETWORKS, loadDexNetworkId } from './sources/dex-networks';
import { exchangeMeta, listingMeta } from './sources/exchange-meta';
import { lookupDexPair } from './sources/dex';
import { pairIdentityKey } from './sources/ledger-tokens';
import { pairVerificationBadge } from './dex/token-verification';
import { applyChartBadgeHtml, chartPairAssets, chartPairWarnings, type ChartWarning } from './dex/chart-search-badges';
import type { XahauBadge } from './dex/xahau-badges';
import { isStarredPair, toggleStarredPair } from './stars';
import { isKeptMarket } from './state-version';
import { categoryResults } from './token-categories';
import { markStablecoinPick } from './stablecoin-usd';


function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isTextField(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return Boolean(el.closest('input, textarea, select, [contenteditable="true"]'));
}


export type SymbolTab = 'dex' | 'xrpl' | 'xahau' | 'rwa' | 'stablecoin';

const RECENT_KEY = 'opencharts:sym-recent';
const RECENT_MAX = 8;

function readRecent(): SymbolInfo[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as SymbolInfo[];
    return Array.isArray(raw)
      ? raw.filter((r) => r && typeof r.id === 'string' && typeof r.sourceId === 'string' && isKeptMarket(r.sourceId, r.id)).slice(0, RECENT_MAX)
      : [];
  } catch {
    return [];
  }
}

function writeRecent(list: SymbolInfo[]): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX)));
  } catch {
    /* private mode or quota */
  }
}

function highlight(text: string, query: string): string {
  const needle = query.trim();
  if (!needle) return escapeHtml(text);
  const at = text.toLowerCase().indexOf(needle.toLowerCase());
  if (at < 0) return escapeHtml(text);
  return `${escapeHtml(text.slice(0, at))}<mark>${escapeHtml(text.slice(at, at + needle.length))}</mark>${escapeHtml(text.slice(at + needle.length))}`;
}

/** Warning badges for chart search rows. Added after the list is shown; rows and their order never change. */
const chartFrozen = new Map<string, boolean>();
const chartFrozenPending = new Set<string>();
const chartFrozenQueue: Array<{ key: string; network: string; issuer: string }> = [];
let chartFrozenActive = 0;
const chartFrozenFailed = new Map<string, number>();
const chartFrozenListeners = new Set<() => void>();
let chartXahauBadges: Map<string, XahauBadge> | null = null;

function pumpChartFrozen(): void {
  while (chartFrozenActive < 4 && chartFrozenQueue.length) {
    const job = chartFrozenQueue.shift()!;
    chartFrozenActive++;
    void (async () => {
      try {
        const [{ ledgerRpc }, { getDexNetwork }] = await Promise.all([import('./sources/ledger-rpc'), import('./sources/dex-networks')]);
        const net = getDexNetwork(job.network);
        if (!net) return;
        const info = await ledgerRpc<{ account_data?: { Flags?: number } }>(net, 'account_info', { account: job.issuer, ledger_index: 'validated' });
        const frozen = Boolean(Number(info.account_data?.Flags ?? 0) & 0x00400000);
        chartFrozen.set(job.key, frozen);
        if (frozen) for (const fn of chartFrozenListeners) fn();
      } catch {
        chartFrozenFailed.set(job.key, Date.now());
      } finally {
        chartFrozenPending.delete(job.key);
        chartFrozenActive--;
        pumpChartFrozen();
      }
    })();
  }
}

export function initSymbolSearch(opts: {
  modal: HTMLElement;
  input: HTMLInputElement;
  results: HTMLElement;
  tabs: HTMLElement;
  source: HTMLSelectElement;
  clearBtn: HTMLButtonElement;
  pairBtn: HTMLButtonElement;
  pairSrc?: HTMLElement | null;
  closeBtn: HTMLButtonElement;
  onSelect: (sourceId: string, pairId: string) => void;
  onAdd?: (sourceId: string, pairId: string) => void;
}): { open: (query?: string, mode?: 'chart' | 'add') => void; close: () => void; setCurrent: (sourceId: string, pairId: string) => void; ready: Promise<void> } {
  let items: SymbolInfo[] = [];
  let tab: SymbolTab = 'xrpl';
  let src = 'dex:xrpl';
  let active = 0;
  let visible: SymbolInfo[] = [];
  let current = { sourceId: 'dex', pairId: 'amm:xrpl:rhWTXC2m2gGGA9WozUaoMm6kLAVPb1tcS3' };
  let open = false;
  let mode: 'chart' | 'add' = 'chart';
  const sectorEl = opts.modal.querySelector<HTMLSelectElement>('#sym-sector');
  const sectorWrap = opts.modal.querySelector<HTMLElement>('#sym-sector-wrap');
  let sector = 'all';

  /* ---- tab and source state ---- */

  function dexNetworkId(): string {
    const live = loadDexNetworkId();
    if (live === 'xrpl' || live === 'xahau') return live;
    if (src.startsWith('dex:')) return src.slice(4);
    if (tab === 'xahau') return 'xahau';
    return 'xrpl';
  }

  /** Search tabs follow the app switch (web) or Xaman's network (xApp). */
  function followAppNetwork(): void {
    // RWA and Stablecoin are XRPL categories: keep them while the app stays on XRPL.
    if ((tab === 'rwa' || tab === 'stablecoin') && dexNetworkId() !== 'xahau') return;
    const id = dexNetworkId() === 'xahau' ? 'xahau' : 'xrpl';
    const changed = tab !== id || src !== `dex:${id}`;
    tab = id;
    src = `dex:${id}`;
    if (!changed) return;
    dexHits = [];
    dexFor = '';
    dexNet = '';
    paintControls();
  }

  function effective(): { filter: SourceFilter; category: CategoryFilter } {
    if (tab === 'dex' || tab === 'xrpl' || tab === 'xahau' || tab === 'rwa' || tab === 'stablecoin') return { filter: 'dex', category: 'all' };
    const filter = (src.startsWith('dex:') ? 'all' : src) as SourceFilter;
    return { filter, category: tab === 'crypto' ? 'crypto' : tab === 'stocks' ? 'stocks' : 'all' };
  }

  function fillSectorOptions(): void {
    if (!sectorEl) return;
    const current = sector;
    sectorEl.innerHTML = `<option value="all">${escapeHtml(t('sym.allSectors'))}</option>`;
    sectorEl.value = [...sectorEl.options].some((o) => o.value === current) ? current : 'all';
    sector = sectorEl.value;
  }

  function paintControls(): void {
    opts.tabs.querySelectorAll<HTMLElement>('[data-sym-cat]').forEach((el) => {
      const on = el.dataset.symCat === tab;
      el.classList.toggle('is-active', on);
      el.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    // RWA and Stablecoin lists are XRPL only.
    opts.tabs.querySelectorAll<HTMLElement>('[data-sym-cat="rwa"], [data-sym-cat="stablecoin"]').forEach((el) => {
      el.hidden = dexNetworkId() === 'xahau';
    });
    // 21.12.2026: on XRPL hide the Xahau tab, on Xahau hide the XRPL tab.
    const activeNet = dexNetworkId() === 'xahau' ? 'xahau' : 'xrpl';
    opts.tabs.querySelectorAll<HTMLElement>('[data-sym-cat="xrpl"], [data-sym-cat="xahau"]').forEach((el) => {
      el.hidden = el.dataset.symCat !== activeNet;
    });
    if (sectorWrap) sectorWrap.hidden = true;
    fillSourceOptions();
  }

  function setTab(next: SymbolTab): void {
    tab = next === 'xahau' ? 'xahau' : next === 'dex' ? 'dex' : next === 'rwa' || next === 'stablecoin' ? next : 'xrpl';
    if (tab === 'xrpl' || tab === 'rwa' || tab === 'stablecoin') src = 'dex:xrpl';
    else if (tab === 'xahau') src = 'dex:xahau';
    else if (!src.startsWith('dex:')) src = 'dex:xrpl';
    paintControls();
  }

  function setSource(next: string): void {
    src = next === 'dex:xahau' ? 'dex:xahau' : 'dex:xrpl';
    tab = src === 'dex:xahau' ? 'xahau' : 'xrpl';
    paintControls();
  }

  function fillSourceOptions(): void {
    const dex = DEX_NETWORKS.map((n) => `<option value="dex:${n.id}">${escapeHtml(n.name)}</option>`).join('');
    let html = `<option value="all">${escapeHtml(t('sym.allSources'))}</option>`;
    if (tab === 'xrpl') html = `<option value="dex:xrpl">XRPL</option>`;
    else if (tab === 'xahau') html = `<option value="dex:xahau">Xahau</option>`;
    else html += `<optgroup label="DEX">${dex}</optgroup>`;
    opts.source.innerHTML = html;
    if (![...opts.source.options].some((o) => o.value === src)) src = opts.source.options[0]?.value ?? 'all';
    opts.source.value = src;
  }
  fillSectorOptions();
  fillSourceOptions();

  function currentMeta(sourceId: string, pairId: string): { name: string; networkId?: string } {
    const networkId = sourceId === 'dex' ? lookupDexPair(pairId)?.networkId ?? loadDexNetworkId() : undefined;
    return { name: exchangeMeta(sourceId, networkId).name, networkId };
  }

  function setCurrent(sourceId: string, pairId: string): void {
    current = { sourceId, pairId };
    const label = formatPairLabel(sourceId, pairId);
    const meta = currentMeta(sourceId, pairId);
    opts.pairBtn.dataset.pairLabel = label;
    if (opts.pairSrc) opts.pairSrc.textContent = meta.name;
    const mark = document.querySelector<HTMLElement>('#pair-verify');
    if (mark) {
      const ref = sourceId === 'dex' ? lookupDexPair(pairId) : undefined;
      mark.innerHTML = ref ? pairVerificationBadge(ref.base, ref.baseIssuer, ref.quote, ref.quoteIssuer) : '';
    }
    syncPlaceholder();
  }

  function syncPlaceholder(): void {
    const dex = tab === 'dex' || tab === 'xrpl' || tab === 'xahau' || current.sourceId === 'dex';
    opts.input.placeholder = t(dex ? 'sym.placeholderDex' : 'sym.placeholder');
  }

  const ready = loadAllSymbols().then((loaded) => {
    items = loaded.items;
    if (open) render();
  });

  function close(): void {
    if (!open) return;
    open = false;
    mode = 'chart';
    opts.modal.hidden = true;
    opts.input.blur();
    const title = opts.modal.querySelector('#sym-modal-title');
    if (title) title.textContent = t('sym.title');
  }

  function moveActive(delta: number): void {
    if (!visible.length) return;
    active = (active + delta + visible.length) % visible.length;
    paintActive();
    visibleRow(active)?.scrollIntoView({ block: 'nearest' });
  }

  function visibleRow(index: number): HTMLElement | null {
    return opts.results.querySelectorAll<HTMLElement>('[data-sym-index]')[index] ?? null;
  }

  function paintActive(): void {
    opts.results.querySelectorAll<HTMLElement>('[data-sym-index]').forEach((el, i) => {
      el.classList.toggle('is-active', i === active);
      if (i === active) opts.input.setAttribute('aria-activedescendant', el.id);
    });
  }

  function remember(item: SymbolInfo): void {
    const rest = readRecent().filter((r) => !(r.sourceId === item.sourceId && r.id === item.id));
    writeRecent([item, ...rest]);
  }

  function choose(index = active): void {
    const item = visible[index];
    if (!item) return;
    const add = mode === 'add';
    remember(item);
    close();
    if (add && opts.onAdd) opts.onAdd(item.sourceId, item.id);
    else {
      markStablecoinPick(item.sourceId, item.id, stablecoinRowLabel(item));
      opts.onSelect(item.sourceId, item.id);
    }
  }

  /* ---- remote DEX search ---- */

  let dexHits: SymbolInfo[] = [];
  let dexTimer: ReturnType<typeof setTimeout> | undefined;
  let dexAbort: AbortController | null = null;
  let dexFor = '';
  let dexNet = '';

  function marketKey(item: SymbolInfo): string {
    const idKey = `${item.sourceId}:${item.id.toLowerCase()}`;
    if (item.sourceId !== 'dex') return idKey;
    const ref = lookupDexPair(item.id);
    return ref ? pairIdentityKey(ref) : idKey;
  }

  function mergeHits(primary: SymbolInfo[], extra: SymbolInfo[]): SymbolInfo[] {
    const seen = new Set<string>();
    const out: SymbolInfo[] = [];
    const add = (item: SymbolInfo) => {
      const idKey = `${item.sourceId}:${item.id.toLowerCase()}`;
      const market = marketKey(item);
      if (seen.has(idKey) || seen.has(market)) return;
      seen.add(idKey);
      seen.add(market);
      out.push(item);
    };
    for (const item of primary) add(item);
    for (const item of extra) add(item);
    const cap = primary.length > 20 ? 250 : 100;
    return out.slice(0, cap);
  }

  function dexSearchEnabled(): boolean {
    return tab === 'dex' || tab === 'xrpl' || tab === 'xahau';
  }

  function scheduleDexSearch(): void {
    if (dexTimer !== undefined) clearTimeout(dexTimer);
    dexAbort?.abort();
    dexAbort = null;
    if (!dexSearchEnabled()) {
      dexHits = [];
      dexFor = '';
      return;
    }
    const q = opts.input.value.trim();
    dexTimer = setTimeout(() => {
      void runDexSearch(q);
    }, 400);
  }

  async function runDexSearch(q: string): Promise<void> {
    dexAbort?.abort();
    const ac = new AbortController();
    dexAbort = ac;
    const networkId = dexNetworkId();
    try {
      const refs = await searchDexSymbols(networkId, q);
      if (ac.signal.aborted) return;
      dexHits = refs.map((ref) => ({
        sourceId: 'dex',
        id: ref.id,
        native: ref.native,
        base: ref.base,
        quote: ref.quote,
        label: ref.label,
        kind: 'crypto' as const,
        search: `${ref.label} ${ref.name ?? ''} ${ref.baseIssuer ?? ''} ${ref.quoteIssuer ?? ''} ${ref.id} ${ref.native} ${ref.base} ${ref.quote} ${ref.networkId}`.toLowerCase(),
        name: ref.networkId,
        wsname: ref.name,
      }));
      dexFor = q;
      dexNet = networkId;
    } catch {
      if (ac.signal.aborted) return;
      dexHits = [];
      dexFor = q;
      dexNet = networkId;
    }
    if (open && opts.input.value.trim() === q) renderResults();
  }

  /* ---- rendering ---- */

  function render(): void {
    opts.clearBtn.hidden = opts.input.value.length === 0;
    syncPlaceholder();
    renderResults();
    scheduleDexSearch();
  }

  function typeOf(item: SymbolInfo): { key: string; label: string } {
    if (item.sourceId === 'dex') return { key: 'dex', label: t('sym.typeDex') };
    if (item.kind === 'stock') return { key: 'stock', label: t('sym.typeStock') };
    return { key: 'spot', label: t('sym.typeSpot') };
  }

  function onThisNetwork(item: SymbolInfo): boolean {
    if (item.sourceId !== 'dex') return true;
    const ref = lookupDexPair(item.id);
    const net = ref?.networkId ?? item.name;
    return net === dexNetworkId();
  }

  /** 21.12.2026: in Szukaj symbolu the USD stablecoin rows read RLUSD / USDC, not XRP/RLUSD / XRP/USDC. */
  function stablecoinRowLabel(item: SymbolInfo): string | null {
    if (item.sourceId !== 'dex') return null;
    const m = /^XRP\/(RLUSD|USDC)$/.exec(item.label.trim());
    return m ? m[1] : null;
  }

  function rowHtml(item: SymbolInfo, i: number, query: string): string {
    const currentCls = item.sourceId === current.sourceId && item.id === current.pairId ? ' is-current' : '';
    const activeCls = i === active ? ' is-active' : '';
    const networkId = item.sourceId === 'dex' ? item.name ?? loadDexNetworkId() : undefined;
    const ex = (item.listing && listingMeta(item.listing)) || exchangeMeta(item.sourceId, networkId);
    const type = typeOf(item);
    const fullName = item.sourceId === 'dex' ? (item.wsname || coinName(item.base) || '') : item.kind !== 'stock' ? coinName(item.base) ?? '' : item.name ?? coinName(item.base) ?? '';
    const name = fullName && fullName.toLowerCase() !== item.base.toLowerCase() ? `<span class="sym-name">${highlight(fullName, query)}</span>` : '';
    const sectorName = item.kind === 'stock' ? item.sector ?? '' : '';
    const sectorHtml = sectorName ? `<span class="sym-sector" title="${escapeHtml(sectorName)}">${escapeHtml(sectorName)}</span>` : '';
    return `<button type="button" class="sym-row${currentCls}${activeCls}" role="option" id="sym-opt-${i}" data-sym-index="${i}">
          ${assetIconHtml(item.sourceId, item.id, item.label)}
          <span class="sym-label"><span class="sym-ticker">${highlight(stablecoinRowLabel(item) ?? displayPairName(item.label), query)}</span>${name}${dexVerifyMark(item)}</span>
          ${sectorHtml}
          <span class="sym-type" data-type="${type.key}">${escapeHtml(type.label)}</span>
          <span class="sym-ex"><span class="sym-ex-name">${escapeHtml(ex.name)}</span><span class="ex-badge" data-ex="${ex.key}" aria-hidden="true">${escapeHtml(ex.badge)}</span></span>
          ${starHtml(item)}
        </button>`;
  }

  /** Star for DEX rows. A span, not a button: the row itself is a button. */
  function starHtml(item: SymbolInfo): string {
    if (item.sourceId !== 'dex') return '';
    const on = isStarredPair(item.id);
    const label = on ? t('watch.unstar') : t('watch.star');
    return `<span class="sym-star${on ? ' is-on' : ''}" role="button" tabindex="-1" data-sym-star="${escapeHtml(item.id)}" aria-pressed="${on ? 'true' : 'false'}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">${on ? '★' : '☆'}</span>`;
  }

  function dexVerifyMark(item: SymbolInfo): string {
    if (item.sourceId !== 'dex') return '';
    const ref = lookupDexPair(item.id);
    if (!ref) return '';
    return pairVerificationBadge(ref.base, ref.baseIssuer, ref.quote, ref.quoteIssuer);
  }

  let chartBadgeTimer: ReturnType<typeof setTimeout> | undefined;
  let chartXahauLoading = false;
  let chartFreezeTimer: ReturnType<typeof setTimeout> | undefined;

  function paintChartBadges(): void {
    if (!open) return;
    const known = chartXahauLookup ?? undefined;
    const labels: Record<ChartWarning, string> = {
      frozen: t('dex.frozen'),
      liquidity: t('dex.lowLiquidity'),
      lookalike: t('dex.lookalikeBadge'),
      unverified: t('dex.unverified'),
    };
    const network = dexNetworkId();
    for (const row of opts.results.querySelectorAll<HTMLElement>('[data-sym-index]')) {
      const item = visible[Number(row.dataset.symIndex)];
      if (!item || item.sourceId !== 'dex') continue;
      const ref = lookupDexPair(item.id);
      const warnings = chartPairWarnings(ref, network, ref?.name, {
        xahauBadges: chartXahauBadges,
        xahauKnown: known,
        isFrozen: (n, issuer) => chartFrozen.get(n + ':' + issuer) === true,
      });
      const html = warnings
        .map((w) => '<span class="dex-badge ' + (w === 'frozen' ? 'bad' : 'warn') + '">' + escapeHtml(labels[w]) + '</span>')
        .join('');
      applyChartBadgeHtml(row, html);
    }
  }

  let chartXahauLookup: ((currency: string, issuer: string) => { warning?: 'frozen' | 'liquidity' | 'lookalike'; unverified?: boolean } | undefined) | null = null;

  function scheduleChartBadges(): void {
    if (chartBadgeTimer !== undefined) clearTimeout(chartBadgeTimer);
    if (chartFreezeTimer !== undefined) clearTimeout(chartFreezeTimer);
    if (!open) return;
    const repaint = (): void => {
      try {
        paintChartBadges();
      } catch {
        /* badges are optional; the search list stays as it was */
      }
    };
    chartBadgeTimer = setTimeout(() => {
      chartBadgeTimer = undefined;
      if (!open) return;
      repaint();
      const network = dexNetworkId();
      if (network !== 'xrpl' && network !== 'xahau') return;
      if (network === 'xahau' && !chartXahauLoading) {
        chartXahauLoading = true;
        void Promise.all([import('./dex/xahau-badges'), import('./dex/xahau-pairs')])
          .then(async ([b, pairs]) => {
            const updateKnown = (): void => {
              const map = new Map<string, { warning?: 'frozen' | 'liquidity' | 'lookalike'; unverified?: boolean }>();
              for (const tk of pairs.getDiscoveredXahauTokens()) {
                const key = b.xahauBadgeKey(tk.currency, tk.issuer);
                const prev = map.get(key);
                if (prev) {
                  map.set(key, {
                    warning: prev.warning ?? tk.warning,
                    unverified: Boolean(prev.unverified || tk.unverified),
                  });
                } else map.set(key, { warning: tk.warning, unverified: tk.unverified });
              }
              chartXahauLookup = (currency, issuer) => map.get(b.xahauBadgeKey(currency, issuer));
            };
            updateKnown();
            repaint();
            chartXahauBadges = await b.loadXahauBadges();
            updateKnown();
            repaint();
          })
          .catch(() => {
            /* badges are optional */
          })
          .finally(() => {
            chartXahauLoading = false;
          });
      }
      // Only the current search needs queued checks; don't make its badges wait behind earlier searches.
      for (const job of chartFrozenQueue.splice(0)) chartFrozenPending.delete(job.key);
      const issuers = new Set<string>();
      for (const item of visible) {
        if (item.sourceId !== 'dex') continue;
        for (const a of chartPairAssets(lookupDexPair(item.id), network)) {
          const key = network + ':' + a.issuer!;
          if (!chartFrozen.has(key) && !chartFrozenPending.has(key)) issuers.add(a.issuer!);
        }
        if (issuers.size >= 24) break;
      }
      // Debounce ledger checks while the user is typing. The badges already available are shown now.
      if (chartFreezeTimer !== undefined) clearTimeout(chartFreezeTimer);
      chartFreezeTimer = setTimeout(() => {
        chartFreezeTimer = undefined;
        if (!open || dexNetworkId() !== network) return;
        for (const issuer of [...issuers].slice(0, 24)) {
          const key = network + ':' + issuer;
          if (chartFrozen.has(key) || chartFrozenPending.has(key)) continue;
          if (Date.now() - (chartFrozenFailed.get(key) ?? 0) < 60_000) continue;
          chartFrozenPending.add(key);
          chartFrozenQueue.push({ key, network, issuer });
        }
        pumpChartFrozen();
      }, 300);
    }, 0);
  }
  chartFrozenListeners.add(() => {
    try {
      paintChartBadges();
    } catch {
      /* badges are optional */
    }
  });

  function renderResults(): void {
    const q = opts.input.value.trim();
    const { filter, category } = effective();
    const limit = 100;
    const local = searchSymbols(opts.input.value, filter, items, limit, category, sector).filter(onThisNetwork);
    const categoryRows = categoryResults(tab, q, dexNetworkId());
    const loaded = items.length > 0;
    const remoteDex = loaded && dexFor === q && dexNet === dexNetworkId() ? dexHits : [];

    if (tab === 'rwa' || tab === 'stablecoin') visible = categoryRows;
    else visible = remoteDex.length ? mergeHits(remoteDex, local) : local;
    if (categoryRows.length && tab !== 'rwa' && tab !== 'stablecoin') visible = mergeHits(categoryRows, visible);
    const native = dexNetworkId() === 'xahau' ? 'XAH' : 'XRP';
    visible = pinNativeFirst(visible, (item) => {
      if (item.sourceId !== 'dex') return false;
      const ref = lookupDexPair(item.id);
      const base = ref?.base ?? item.base;
      return !ref?.baseIssuer && base.toUpperCase() === native;
    });
    if (active >= visible.length) active = 0;
    if (!visible.length) {
      opts.results.innerHTML = `<p class="sym-empty">${escapeHtml(items.length ? t('sym.noResults') : t('sym.loading'))}</p>`;
      return;
    }
    opts.results.innerHTML = visible.map((item, i) => rowHtml(item, i, q)).join('');
    hydrateAssetIcons(opts.results);
    scheduleChartBadges();
  }

  function show(query?: string, nextMode: 'chart' | 'add' = 'chart'): void {
    open = true;
    mode = nextMode;
    opts.modal.hidden = false;
    const title = opts.modal.querySelector('#sym-modal-title');
    if (title) title.textContent = nextMode === 'add' ? t('sym.addToWatch') : t('sym.title');
    if (query !== undefined) opts.input.value = query;
    // Start from the active ledger. XRPL and Xahau stay separate.
    followAppNetwork();
    paintControls();
    syncPlaceholder();
    active = 0;
    render();
    opts.input.focus();
    if (query) opts.input.setSelectionRange(query.length, query.length);
  }

  /* ---- events ---- */

  document.addEventListener('opencharts:dex-network', () => {
    const before = dexNet;
    followAppNetwork();
    if (before === dexNetworkId() && dexHits.length) return;
    dexHits = [];
    dexFor = '';
    dexNet = '';
    if (open) render();
  });

  opts.pairBtn.addEventListener('click', () => show('', 'chart'));
  opts.closeBtn.addEventListener('click', () => close());
  opts.modal.querySelector('.sym-modal-backdrop')?.addEventListener('click', () => close());

  opts.tabs.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-sym-cat]');
    if (!btn) return;
    setTab((btn.dataset.symCat as SymbolTab) ?? 'xrpl');
    active = 0;
    render();
    opts.input.focus();
  });

  opts.source.addEventListener('change', () => {
    setSource(opts.source.value);
    active = 0;
    render();
    opts.input.focus();
  });

  if (sectorEl) {
    sectorEl.addEventListener('change', () => {
      sector = sectorEl.value;
      active = 0;
      render();
      opts.input.focus();
    });
  }

  opts.clearBtn.addEventListener('click', () => {
    opts.input.value = '';
    active = 0;
    render();
    opts.input.focus();
  });

  opts.input.addEventListener('input', () => {
    active = 0;
    render();
  });

  opts.input.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      moveActive(1);
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      moveActive(-1);
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      choose();
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      close();
    }
  });

  opts.results.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement;
    // Starring must not open the row.
    const star = target.closest<HTMLElement>('[data-sym-star]');
    if (star?.dataset.symStar) {
      ev.preventDefault();
      ev.stopPropagation();
      const id = star.dataset.symStar;
      const on = toggleStarredPair(id, lookupDexPair(id));
      const label = on ? t('watch.unstar') : t('watch.star');
      star.classList.toggle('is-on', on);
      star.textContent = on ? '★' : '☆';
      star.setAttribute('aria-pressed', on ? 'true' : 'false');
      star.setAttribute('aria-label', label);
      star.title = label;
      return;
    }
    if (target.closest('[data-sym-clear-recent]')) {
      writeRecent([]);
      renderResults();
      return;
    }
    const row = target.closest<HTMLElement>('[data-sym-index]');
    if (!row) return;
    choose(Number(row.dataset.symIndex));
  });

  opts.results.addEventListener('mousemove', (ev) => {
    const row = (ev.target as HTMLElement).closest<HTMLElement>('[data-sym-index]');
    if (!row) return;
    const index = Number(row.dataset.symIndex);
    if (index !== active) {
      active = index;
      paintActive();
    }
  });

  document.addEventListener('keydown', (ev) => {
    if (document.documentElement.classList.contains('show-intro')) return;
    if (ev.key === 'Escape' && open) {
      ev.preventDefault();
      close();
      return;
    }
    if (open) return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (ev.key === '/' && !isTextField(ev.target)) {
      ev.preventDefault();
      show('');
      return;
    }
    if (ev.key.length !== 1 || !/[A-Za-z]/.test(ev.key)) return;
    if (isTextField(ev.target)) return;
    ev.preventDefault();
    show(ev.key);
  });

  onLangChange(() => {
    fillSectorOptions();
    fillSourceOptions();
    if (open) {
      const title = opts.modal.querySelector('#sym-modal-title');
      if (title) title.textContent = mode === 'add' ? t('sym.addToWatch') : t('sym.title');
      syncPlaceholder();
      renderResults();
    }
  });
  return { open: show, close, setCurrent, ready };
}
