// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Tokeny tab: "Tokeny | Pule AMM" switch and the AMM pools overview (XRPL only).
 * Nothing is requested until the user opens "Pule AMM". The ranking comes from the same-origin
 * amm-rank.json snapshot, which also carries each pool's fee (feePct), so the list renders at once.
 * Only pools without a snapshot fee fall back to amm_info, and only for pools on screen.
 * Results are cached in memory and localStorage for 8 minutes.
 */

import { t } from './i18n';
import { assetIconHtml, hydrateAssetIcons } from './asset-icon';
import { stablecoinXrpPairId, usdStablecoin } from './usd-stable';
import { decodeXrplCurrency, encodeXrplCurrency } from './sources/ledger-tokens';
import { getDexNetwork, loadDexNetworkId } from './sources/dex-networks';
import { ledgerRpc } from './sources/ledger-rpc';
import {
  AMM_POOLS_STORE_KEY,
  PAGE_SIZE,
  filterPools,
  hasMore,
  isFresh,
  needsPoolFetch,
  formatAprPct,
  pageSlice,
  poolAprPct,
  parseAmmRank,
  poolInfoFromAmm,
  poolDisplayInfo,
  poolKey,
  poolPairId,
  snapshotTotals,
  type AmmRankEntry,
  type AmmRankSnapshot,
  type PoolInfo,
} from './amm-pools-data';

interface StoreShape {
  rank?: { at: number; body: unknown };
  pools?: Record<string, { at: number; info: PoolInfo }>;
}

let memory: StoreShape = {};
let rankFlight: Promise<AmmRankSnapshot | null> | null = null;
const poolFlights = new Map<string, Promise<void>>();

function readStore(): StoreShape {
  try {
    const raw = localStorage.getItem(AMM_POOLS_STORE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as StoreShape;
      if (parsed && typeof parsed === 'object') memory = { ...parsed, ...memory };
    }
  } catch {
    /* private mode */
  }
  return memory;
}

function writeStore(): void {
  try {
    localStorage.setItem(AMM_POOLS_STORE_KEY, JSON.stringify(memory));
  } catch {
    /* private mode */
  }
}

async function loadRank(): Promise<AmmRankSnapshot | null> {
  const store = readStore();
  if (store.rank && isFresh(store.rank.at, Date.now())) {
    const cached = parseAmmRank(store.rank.body);
    if (cached) return cached;
  }
  if (rankFlight) return rankFlight;
  rankFlight = (async () => {
    try {
      const url = new URL('./amm-rank.json', document.baseURI).href;
      const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
      if (!res.ok) return null;
      const body = await res.json();
      const parsed = parseAmmRank(body);
      if (parsed) {
        memory.rank = { at: Date.now(), body };
        writeStore();
      }
      return parsed;
    } catch {
      return null;
    } finally {
      rankFlight = null;
    }
  })();
  return rankFlight;
}

function cachedPool(key: string): PoolInfo | null {
  const hit = readStore().pools?.[key];
  return hit && isFresh(hit.at, Date.now()) ? hit.info : null;
}

async function loadPool(entry: AmmRankEntry): Promise<void> {
  const key = poolKey(entry);
  if (cachedPool(key)) return;
  const running = poolFlights.get(key);
  if (running) return running;
  const net = getDexNetwork('xrpl');
  if (!net) return;
  const flight = (async () => {
    try {
      const res = await ledgerRpc<unknown>(net, 'amm_info', {
        asset: { currency: entry.currency, issuer: entry.issuer },
        asset2: { currency: 'XRP' },
        ledger_index: 'validated',
      });
      const info = poolInfoFromAmm(res);
      memory.pools = { ...(memory.pools ?? {}), [key]: { at: Date.now(), info } };
      writeStore();
    } catch {
      /* keep snapshot liquidity, fee stays unknown */
    } finally {
      poolFlights.delete(key);
    }
  })();
  poolFlights.set(key, flight);
  return flight;
}

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch);
}

function compact(n: number): string {
  if (!Number.isFinite(n)) return '—';
  const locale = document.documentElement.lang || undefined;
  const fmt = (v: number, d: number) => v.toLocaleString(locale, { maximumFractionDigits: d });
  if (n >= 1e6) return `${fmt(n / 1e6, n >= 1e7 ? 1 : 2)}M`;
  if (n >= 1e3) return `${fmt(Math.round(n / 1e3), 0)}K`;
  return fmt(n, 0);
}

function feeText(info: PoolInfo | null): string {
  if (!info || info.feePct == null) return `${t('ammPools.fee')} —`;
  const locale = document.documentElement.lang || undefined;
  return `${t('ammPools.fee')} ${info.feePct.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 3 })}%`;
}

function liquidityOf(entry: AmmRankEntry, info: PoolInfo | null): number {
  return info?.liquidityXrp ?? entry.ammXrp;
}
function aprHtml(entry: AmmRankEntry, info: PoolInfo | null): string {
  const apr = poolAprPct(liquidityOf(entry, info), entry.volumeXrp, info?.feePct ?? entry.feePct);
  return `<span class="amm-pool-apr${apr > 0 ? ' is-up' : ''}">${esc(formatAprPct(apr))}</span>`;
}


function isXrpl(): boolean {
  return loadDexNetworkId() !== 'xahau';
}

/**
 * A tapped pool opens that pair's AMM trading: xApp goes to the Handel tab, web goes to Rynek
 * (trade panel below the chart on phones, sidebar on desktop). Then the AMM sub-tab is selected.
 */
function openPoolTrade(): void {
  if (document.documentElement.classList.contains('xapp')) {
    document.querySelector<HTMLButtonElement>('#xapp-tabs [data-xapp-panel="trade"]')?.click();
  } else {
    document.querySelector<HTMLButtonElement>('#mobile-nav [data-dock="market"]')?.click();
    document.querySelector<HTMLButtonElement>('#side-tab-trade')?.click();
  }
  // Let the pair change settle first, so the AMM tab loads the newly selected pool.
  window.setTimeout(() => {
    const ammTab = document.querySelector<HTMLButtonElement>('#dex-panel [data-dex-tab="amm"]');
    if (!ammTab || ammTab.hidden) return;
    ammTab.click();
    const panel = document.querySelector<HTMLElement>('#dex-panel');
    if (!document.documentElement.classList.contains('xapp') && panel && panel.offsetParent !== null) {
      const r = panel.getBoundingClientRect();
      if (r.top < 0 || r.top > window.innerHeight - 80) panel.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  }, 0);
}

export function initAmmPools(): void {
  const host = document.querySelector<HTMLElement>('#side-watch');
  if (!host || document.querySelector('#amm-pools-switch')) return;

  const sw = document.createElement('div');
  sw.id = 'amm-pools-switch';
  sw.className = 'amm-pools-switch';
  sw.setAttribute('role', 'tablist');
  sw.innerHTML = `<button type="button" role="tab" data-amm-view="tokens" class="is-on" aria-selected="true"></button><button type="button" role="tab" data-amm-view="pools" aria-selected="false"></button>`;

  const view = document.createElement('section');
  view.id = 'amm-pools';
  view.className = 'amm-pools';
  view.hidden = true;

  host.prepend(sw);
  sw.after(view);

  let mode: 'tokens' | 'pools' = 'tokens';
  /** Ulubione (stars) shows only favourite tokens: the Tokeny | Pule AMM switch is hidden there. */
  let starsView = false;
  let rank: AmmRankSnapshot | null = null;
  let loading = false;
  let failed = false;
  let query = '';
  let shown = 4 + PAGE_SIZE;
  let seq = 0;

  const paintSwitch = () => {
    const xrpl = isXrpl();
    sw.hidden = !xrpl || starsView;
    if (!xrpl && mode === 'pools') setMode('tokens');
    sw.querySelectorAll<HTMLButtonElement>('[data-amm-view]').forEach((b) => {
      const on = b.dataset.ammView === mode;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.textContent = b.dataset.ammView === 'pools' ? t('ammPools.pools') : t('nav.tokens');
    });
  };

  const setMode = (next: 'tokens' | 'pools') => {
    mode = next;
    host.classList.toggle('amm-pools-open', mode === 'pools');
    view.hidden = mode !== 'pools';
    paintSwitch();
    if (mode === 'pools') void open();
  };

  const open = async () => {
    const mine = ++seq;
    if (!rank) {
      loading = true;
      render();
      rank = await loadRank();
      loading = false;
      failed = !rank;
    }
    if (mine !== seq || mode !== 'pools') return;
    render();
    void loadVisible();
  };

  const rowsNow = (): AmmRankEntry[] => (rank ? filterPools(rank.entries, query, decodeXrplCurrency) : []);

  const loadVisible = async () => {
    const rows = pageSlice(rowsNow(), query ? Math.max(shown, PAGE_SIZE) : shown);
    // Pools whose fee is already in the snapshot render instantly and need no amm_info request.
    const missing = rows.filter((e) => needsPoolFetch(e, cachedPool(poolKey(e))));
    if (!missing.length) return;
    // Small batches so the chart and trade requests keep priority.
    for (let i = 0; i < missing.length; i += 4) {
      await Promise.all(missing.slice(i, i + 4).map((e) => loadPool(e)));
      if (mode === 'pools') render();
    }
  };

  // XRP/RLUSD and XRP/USDC pools show the XRP icon (same as the chart header for XRP/RLUSD); other pools keep their token icon.
  const icon = (e: AmmRankEntry) =>
    usdStablecoin(e.currency, e.issuer)
      ? assetIconHtml('dex', openId(e), 'XRP')
      : assetIconHtml('dex', poolPairId(e, encodeXrplCurrency), decodeXrplCurrency(e.currency));
  // USD stablecoin pools read XRP/RLUSD or XRP/USDC and open XRP priced in the stablecoin.
  const openId = (e: AmmRankEntry) => stablecoinXrpPairId(e.currency, e.issuer, `${encodeXrplCurrency(e.currency)}.${e.issuer}_XRP`) ?? poolPairId(e, encodeXrplCurrency);
  const pairLabel = (e: AmmRankEntry, sep: string) => {
    const sym = decodeXrplCurrency(e.currency);
    return usdStablecoin(e.currency, e.issuer) ? `XRP${sep}${sym}` : `${sym}${sep}XRP`;
  };

  const tile = (e: AmmRankEntry) => {
    const info = poolDisplayInfo(e, cachedPool(poolKey(e)));
    return `<button type="button" class="amm-pool-tile" data-pool="${esc(openId(e))}">
      <span class="amm-pool-name">${icon(e)}<b>${esc(pairLabel(e, '/'))}</b></span>
      <span class="amm-pool-stats">
        <span class="amm-pool-stats-main">
          <span class="amm-pool-liq">${esc(compact(liquidityOf(e, info)))} XRP</span>
          <span class="amm-pool-fee">${esc(feeText(info))}</span>
        </span>
        ${aprHtml(e, info)}
      </span>
    </button>`;
  };

  const row = (e: AmmRankEntry, n: number) => {
    const info = poolDisplayInfo(e, cachedPool(poolKey(e)));
    return `<button type="button" class="amm-pool-row" data-pool="${esc(openId(e))}">
      <span class="amm-pool-rank">${n}</span>${icon(e)}
      <span class="amm-pool-name"><b>${esc(pairLabel(e, ' / '))}</b><small>${esc(feeText(info))}</small></span>
      ${aprHtml(e, info)}
      <span class="amm-pool-liq">${esc(compact(liquidityOf(e, info)))} XRP</span>
    </button>`;
  };

  const render = () => {
    if (mode !== 'pools') return;
    const active = document.activeElement;
    const keepFocus = active instanceof HTMLInputElement && active.id === 'amm-pools-search';
    const caret = keepFocus ? active.selectionStart : null;
    if (loading) {
      view.innerHTML = `<p class="amm-pools-note">${esc(t('ammPools.loading'))}</p>`;
      return;
    }
    if (failed || !rank) {
      view.innerHTML = `<p class="amm-pools-note">${esc(t('ammPools.unavailable'))}</p>`;
      return;
    }
    const totals = snapshotTotals(rank.entries);
    const rows = rowsNow();
    const searching = query.trim().length > 0;
    const limit = searching ? Math.max(shown, PAGE_SIZE) : shown;
    const visible = pageSlice(rows, limit);
    const tiles = searching ? [] : visible.slice(0, 4);
    const list = searching ? visible : visible.slice(4);
    const offset = searching ? 0 : 4;
    view.innerHTML = `
      <div class="amm-pools-hero">
        <span class="amm-pools-k">${esc(t('ammPools.liquidity', { n: totals.pools }))}</span>
        <b class="amm-pools-big">${esc(compact(totals.liquidityXrp))} XRP</b>
        <span class="amm-pools-sub"><span>${esc(t('ammPools.volume', { n: totals.pools }))}: <b>${esc(compact(totals.volumeXrp))} XRP</b></span><span>${esc(t('ammPools.count'))}: <b>${totals.pools}</b></span></span>
      </div>
      <input id="amm-pools-search" class="amm-pools-search" type="search" autocomplete="off" spellcheck="false" placeholder="${esc(t('ammPools.search'))}" aria-label="${esc(t('ammPools.search'))}" value="${esc(query)}" />
      ${tiles.length ? `<div class="amm-pools-tiles">${tiles.map(tile).join('')}</div>` : ''}
      ${list.length ? `<div class="amm-pools-list">${list.map((e, i) => row(e, offset + i + 1)).join('')}</div>` : ''}
      ${!rows.length ? `<p class="amm-pools-note">${esc(t('ammPools.empty'))}</p>` : ''}
      ${hasMore(rows.length, limit) ? `<button type="button" class="amm-pools-more">${esc(t('ammPools.more'))}</button>` : ''}`;
    hydrateAssetIcons(view);
    if (keepFocus) {
      const input = view.querySelector<HTMLInputElement>('#amm-pools-search');
      input?.focus();
      if (input && caret != null) input.setSelectionRange(caret, caret);
    }
  };

  sw.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-amm-view]');
    if (!btn) return;
    setMode(btn.dataset.ammView === 'pools' ? 'pools' : 'tokens');
  });

  view.addEventListener('input', (ev) => {
    const input = ev.target as HTMLInputElement;
    if (input.id !== 'amm-pools-search') return;
    query = input.value;
    render();
    void loadVisible();
  });

  view.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement;
    if (target.closest('.amm-pools-more')) {
      shown += PAGE_SIZE;
      render();
      void loadVisible();
      return;
    }
    const pool = target.closest<HTMLElement>('[data-pool]');
    if (!pool?.dataset.pool) return;
    document.dispatchEvent(new CustomEvent('opencharts:open-pair', { detail: pool.dataset.pool }));
    openPoolTrade();
  });

  const setStarsView = (stars: boolean) => {
    if (stars === starsView) return;
    starsView = stars;
    if (starsView && mode === 'pools') setMode('tokens');
    else paintSwitch();
  };
  document.addEventListener('opencharts:list-mode', (ev) => {
    setStarsView((ev as CustomEvent<string>).detail === 'stars');
  });
  // Desktop All | ★ Favourites tabs live inside the token list and do not emit list-mode.
  host.addEventListener('click', (ev) => {
    const tab = (ev.target as HTMLElement).closest<HTMLElement>('[data-list-mode]');
    if (tab?.dataset.listMode) setStarsView(tab.dataset.listMode === 'stars');
  });
  document.addEventListener('opencharts:dex-network', () => paintSwitch());
  document.addEventListener('opencharts:lang', () => {
    paintSwitch();
    render();
  });
  paintSwitch();
}
