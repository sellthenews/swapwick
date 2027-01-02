// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/** DEX side panel for the XRP Ledger and Xahau: book, depth, trade, swap, AMM and account. */

import { t, getLang, onLangChange, formatNumber } from '../i18n';
import { getStocksProxyUrl } from '../config';
import { assetIconHtml, hydrateAssetIcons, ledgerTokenIconId } from '../asset-icon';
import { escapeHtml } from '../html';
import { ledgerRpc, parseAmmInfo, tradesFromAccountTx } from '../sources/ledger-rpc';
import { amountValue, getDexNetwork, loadDexNetworkId, type LedgerAmount } from '../sources/dex-networks';
import { lookupDexPair } from '../sources/dex';
import { CLASSIC_ADDRESS_RE, CURATED_XAHAU_PAIRS, DEFAULT_PAIRS, XAHAU_PROTOCOL_X_TOKENS, decodeXrplCurrency, encodeXrplCurrency, type DexPairRef } from '../sources/ledger-tokens';
import { depthCurve, estimateFill, fetchOrderBook, groupLevels, spread, type OrderBook } from './book';
import { quoteHybrid, quoteHybridIn, type AmmPoolQuote, type HybridQuote } from './xrpl-quote';
import { isXahauPoolReceipt, marketId, marketTouch, swapMarket, type SwapMarket } from './swap-market';
import { snapshotOrderBook } from './market-snapshot';
import { fetchServerPrices, serverPriceKey } from './server-prices';
import { priceDecimals } from '../ohlc-legend';
import { afterCandleLoad } from '../sources/candle-priority';
import { fetchAccount, fetchHistory, fetchOpenOffers, HISTORY_PAGE, maxSpendable, mergeHistoryPages, nativeNeedXrp, readHoldingsCache, spendableNative, writeHoldingsCache, type AccountSnapshot, type HistoryRow, type OpenOffer } from './account';
import {
  NATIVE,
  amount as ledgerAmount,
  buildAmmDeposit,
  buildAmmWithdraw,
  buildCancel,
  buildOffer,
  buildSwap,
  buildTrustSet,
  limitOrderAmounts,
  explorerAccountUrl,
  explorerTxUrl,
  isNative,
  withLastLedger,
  type Asset,
  type LedgerId,
  type TxJson,
} from './tx';
import { cancelPendingXamanSign, connectXaman, currentXappLedger, disconnectXaman, initXaman, onXamanChange, onXappLedgerBlock, xamanState, xappUnsupportedNetwork } from './xaman';
import { signWithWallet, walletSession } from './wallets';
import { xappActive } from './xapp';
import { formatAmountInput, parseAmount } from './amount';
import { ammDepositNativeMax, dualDepositMax, floorAmount, floorForInput, pairedDepositAmount, pctOf, withdrawEstimate, type AmmAssetMode } from './amm-math';
import {
  adaptiveSlippagePct,
  cachedRankPools,
  clampSlippagePct,
  ensureRankPools,
  isSlippageFailureCode,
  minimumReceived,
  nextSlippageStep,
  parseSlippageInput,
  slippageWarning,
} from './slippage';
import { mainActionLabel, priceImpactPct, protectivePrice, swapPreviewLines, xrpscanTxUrl, type SwapOrderType } from './swap-exec';
import { AMM_LP_CURRENCY_RE, accountAmmLpLines, formatLpShare, lpPoolFromAmmInfo, lpPoolPairId, lpSharePct, type LpPoolInfo, type PoolAsset } from './account-amm-pools';
import { rememberLpTokenLabel } from './lp-label';
import { clearWatchedAddresses } from './account-scope';
import { cancelOfferSummary, formatDistancePct, groupOrders, type OrderGroup, type OrderOffer, type PricedOrder } from './order-groups';
import { computePnl, limitSellProfit, parseWalletTx, unrealizedFromHoldings, xrpPerTokenFromOffers, bookTouchFromOffers, markFromTouch, WIDE_SPREAD, type CostLot, type LimitSell, type ParsedWalletTx, type PnlReport } from './wallet-pnl';
import { ensureWalletPnl, latestPnlReport, onPnlReport, setPnlLedgerSource } from './wallet-ui';
import { getDiscoveredXahauTokens, loadXahauPairs, xahauTokenInfo } from './xahau-pairs';
import { pinNativeFirst, isNativeCode } from './native-first';
import { lookalikeWarning, type IssuerFlags } from './issuers';
import { loadXrplTokenPairs } from './xrpl-tokens';
import { filterPickerEntries, orderPickerEntries, pastedPickerAsset, type PickerEntry, mergeXahauBadges } from './token-picker';
import { loadXahauBadges } from './xahau-badges';
import { verificationBadge, verifiedIsStablecoin, verifyToken } from './token-verification';
import {
  getActiveProtocolXAmmPools,
  getActiveProtocolXLendingPools,
  buildClaimRewardTx,
  buildDaoProfitClaimTx,
  buildDaoRvnClaimTx,
  buildXahauAmmSwapTx,
  computeXahauDefiPortfolio,
  findProtocolXAmmPoolForPair,
  quoteProtocolXAmmSwap,
  oracleCrossRate,
  oracleDeviationPct,
  buildDaoStakeTx,
  buildDaoUnstakeTx,
  buildLendingBurnTx,
  buildLendingDepositTx,
  buildLendingWithdrawTx,
  buildProtocolXAmmAddTx,
  buildProtocolXAmmRemoveTx,
  fetchXahauDefiSnapshot,
  loadElpFeeYield,
  cachedElpFeeYield,
  type XahauDefiSnapshot,
} from './xahau-defi';
import { renderXahauDefiHtml, renderXahauDefiPortfolioHtml, renderXahauSwapRouteHtml, updateXahauDefiYield, xamanTxTypeNotAllowed, type XahauDefiSubTab, type XahauDefiUiState } from './xahau-defi-ui';

type Tab = 'book' | 'trade' | 'swap' | 'amm' | 'account';
const DEX_TAB_KEY = 'opencharts:dex-tab';
type AcctTab = 'tokens' | 'pnl' | 'pools' | 'orders' | 'history';


function fmt(n: number | null | undefined, digits = 6): string {
  if (n == null || !Number.isFinite(n)) return '—';
  if (n === 0) return '0';
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (abs >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (abs < 1) return n.toLocaleString('en-US', { maximumFractionDigits: Math.max(digits, priceDecimals(n)) });
  return Number(n.toPrecision(digits)).toString();
}

function short(addr: string): string {
  return addr.length > 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr;
}

function code(asset: Asset): string {
  return decodeXrplCurrency(asset.currency);
}

function readDexTab(): Tab {
  try {
    const raw = localStorage.getItem(DEX_TAB_KEY);
    // The order book moved next to the chart (Chart | Book switch); a saved "book" tab falls back to Swap.
    if (raw === 'book') return 'swap';
    if (raw === 'trade' || raw === 'swap' || raw === 'amm' || raw === 'account') return raw;
  } catch {
    /* ignore */
  }
  return 'account';
}

function rememberDexTab(next: Tab): void {
  try {
    localStorage.setItem(DEX_TAB_KEY, next);
  } catch {
    /* ignore */
  }
}

function num(el: HTMLInputElement | null): number {
  return parseAmount(el?.value ?? '');
}

function normalizeDecimalInput(input: HTMLInputElement): void {
  const raw = input.value;
  if (!raw) return;
  const trimmed = raw.trim();
  const marks = trimmed.match(/[.,]/g) ?? [];
  if (/[.,]$/.test(trimmed) && marks.length === 1) {
    const next = trimmed.replace(/[\u00a0\u202f\s]/g, '').replace(',', '.');
    if (next !== raw) {
      const start = input.selectionStart;
      const end = input.selectionEnd;
      input.value = next;
      if (start != null && end != null) input.setSelectionRange(start, end);
    }
    return;
  }
  if (!/[\s\u00a0\u202f,]/.test(raw) && marks.length <= 1) return;
  const parsed = parseAmount(raw);
  if (!Number.isFinite(parsed)) return;
  const plain = formatAmountInput(parsed, 8);
  if (plain === raw) return;
  const start = input.selectionStart;
  const end = input.selectionEnd;
  input.value = plain;
  if (start != null && end != null) input.setSelectionRange(Math.min(start, plain.length), Math.min(end, plain.length));
}

const SWAP_SLIP_KEY = 'opencharts:swap-slippage';
const LEGACY_SLIP_KEY = 'opencharts:slippage';

interface SwapSlipPref {
  mode: 'auto' | 'custom';
  pct: number;
}

/** Swap slippage choice. Default: Auto (adapts to the pool). Stored under opencharts: so the xApp user store syncs it. */
function readSwapSlipPref(): SwapSlipPref {
  try {
    const raw = localStorage.getItem(SWAP_SLIP_KEY);
    if (raw === 'auto') return { mode: 'auto', pct: NaN };
    if (raw) {
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0) return { mode: 'custom', pct: clampSlippagePct(n) };
    }
    // Older Market choice (0.5 / 1 / 3 buttons) carries over as the shared custom value.
    const legacy = Number(localStorage.getItem(LEGACY_SLIP_KEY));
    if (legacy === 0.5 || legacy === 3) return { mode: 'custom', pct: legacy };
  } catch {
    /* private mode */
  }
  return { mode: 'auto', pct: NaN };
}

function rememberSwapSlipPref(pref: SwapSlipPref): void {
  try { localStorage.setItem(SWAP_SLIP_KEY, pref.mode === 'auto' ? 'auto' : String(pref.pct)); } catch { /* private mode */ }
}

function slipPctText(pct: number): string {
  return String(Math.round(pct * 100) / 100);
}

function unreadableAmount(form: HTMLFormElement, names: string[]): boolean {
  return names.some((name) => {
    const el = form.querySelector<HTMLInputElement>(`[name="${name}"]`);
    return Boolean(el && el.value.trim() && !Number.isFinite(parseAmount(el.value)));
  });
}

export interface DexPanelApi {
  setPair(sourceId: string, pairId: string): void;
  setVisible(on: boolean): void;
  /** Pull to refresh: balances first, then holdings, offers, history and the order book. */
  refreshAll(): Promise<void>;
  /** Pull to refresh: balances only. */
  refreshForPull(): Promise<void>;
}

type DexHost = HTMLElement & {
  __dexApi?: DexPanelApi;
  __dexNet?: { fn: (ledger: LedgerId) => void };
};

export function initDexPanel(root: HTMLElement, opts: { onNetwork: (ledger: LedgerId) => void }): DexPanelApi {
  const host = root as DexHost;
  if (host.__dexApi && host.__dexNet) {
    host.__dexNet.fn = opts.onNetwork;
    return host.__dexApi;
  }
  const netSlot = { fn: opts.onNetwork };
  host.__dexNet = netSlot;
  clearWatchedAddresses();
  let watchedAddress = '';
  let ledger: LedgerId = loadDexNetworkId() === 'xahau' ? 'xahau' : 'xrpl';
  // PnL token icons follow the active ledger (Xahau tokens are not XRPL tokens).
  setPnlLedgerSource(() => ledger);
  let pair: DexPairRef | null = null;
  let base: Asset = { currency: 'XRP' };
  let quote: Asset = { currency: 'RLUSD' };
  let tab: Tab = readDexTab();
  // Chart | Book switch above the chart: when the book view is on, the book renders in #chart-book-pane.
  const CHART_VIEW_KEY = 'opencharts:chart-view';
  const bookPane = document.getElementById('chart-book-pane');
  const viewSwitch = document.getElementById('chart-view-switch');
  let bookView = false;
  try {
    bookView = localStorage.getItem(CHART_VIEW_KEY) === 'book' && !!bookPane;
  } catch {
    bookView = false;
  }
  let acctTab: AcctTab = 'tokens';
  let hideZero = true;
  let holdSort: 'token' | 'hold' | 'price' | 'share' | 'pnl' = 'hold';
  let holdDir: 'desc' | 'asc' = 'desc';
  let holdPage = 0;
  const holdPageSize = 15;
  let book: OrderBook | null = null;
  let bookIsLive = false;
  let bookErr = '';
  let visible = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let account: AccountSnapshot | null = null;
  let accountErr = '';
  let flags: IssuerFlags[] = [];
  let side: 'buy' | 'sell' = 'buy';
  let orderType: 'limit' | 'market' = 'market';
  let swapOrder: SwapOrderType = 'market';
  let preview: { tx: TxJson; summary: string[]; warn: string[]; orderType: SwapOrderType | 'amm' | 'other'; trust: Asset | null; watch: Asset[]; signLine: string; explain?: string[]; direct?: boolean } | null = null;
  let reviewSeq = 0;
  let signNote = '';
  /** After a swap that the ledger rejected for slippage (tecKILLED / tecPATH_PARTIAL / tecPATH_DRY). */
  let slipFail: { pct: number; next: number; tab: 'swap' | 'trade' } | null = null;
  let slipWatchSeq = 0;
  let signing = false;
  /** Trade/Swap main "Sign in Xaman": true from the tap until the attempt ends (opened, failed or rejected). Extra taps are ignored. */
  let mainSignBusy = false;
  /** A finger is down on a Trade/Swap form (between pointerdown and pointerup/cancel). */
  let formPointerDown = false;
  /** Until this time the form is not rebuilt: the short window after an amount field loses focus (the tap on the button follows). */
  let formQuietUntil = 0;
  let formQuietTimer: number | undefined;
  let signGen = 0;
  let amm: { reserveA: number; reserveB: number; lpSupply: number; lpCurrency: string; lpIssuer: string; fee: number; account: string } | null = null;
  let ammErr = '';
  let xahauDefiSnap: XahauDefiSnapshot | null = null;
  let xahauSwapRoute: 'auto' | 'book' | 'amm' = 'auto';
  let xahauDefiFlight: Promise<void> | null = null;
  const xahauDefiUi: XahauDefiUiState = {
    subTab: 'staking',
    selectedPoolId: 'elp',
    poolMode: 'add',
    selectedLendingId: 'lxh',
    loading: false,
    error: '',
    note: '',
    busy: false,
    connected: false,
  };
  let pairSeq = 0;
  let renderedPair = '';
  let priceTouched = false;
  /** Which limit field the user last edited. Amount is the base, total is the quote. */
  let limitEdit: 'amount' | 'total' | 'price' = 'amount';
  let riskAccepted = false;

  root.innerHTML = `
    <div class="dex-head">
      <div class="dex-net" role="tablist" aria-label="Ledger">
        <button type="button" role="tab" data-dex-net="xrpl">XRPL</button>
        <button type="button" role="tab" data-dex-net="xahau">Xahau</button>
      </div>
      <p class="dex-note" id="xapp-net-note" hidden></p>
      <button type="button" id="xaman-btn" class="xaman-btn" disabled></button>
    </div>
    <div class="dex-pair" id="dex-pair"></div>
    <div class="dex-tabs" role="tablist">
      <button type="button" role="tab" data-dex-tab="account"></button>
      <button type="button" role="tab" data-dex-tab="trade"></button>
      <button type="button" role="tab" data-dex-tab="swap"></button>
      <button type="button" role="tab" data-dex-tab="amm"></button>
    </div>
    <div class="dex-body" id="dex-body"></div>
    <p class="dex-foot" id="dex-foot"></p>`;

  const body = root.querySelector<HTMLElement>('#dex-body')!;
  const pairEl = root.querySelector<HTMLElement>('#dex-pair')!;
  const xamanBtn = root.querySelector<HTMLButtonElement>('#xaman-btn')!;
  const foot = root.querySelector<HTMLElement>('#dex-foot')!;

  function watchAddress(): string {
    return xamanState().account ?? watchedAddress;
  }

  function paintStatic(): void {
    root.querySelectorAll<HTMLElement>('[data-dex-net]').forEach((b) => {
      const on = b.dataset.dexNet === ledger;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const labels: Record<Tab, string> = {
      book: t('dex.tabBook'),
      trade: t('dex.tabTrade'),
      swap: t('dex.tabSwap'),
      amm: ledger === 'xahau' ? t('dex.tabXahauDefi') : 'AMM',
      account: t('dex.tabAccount'),
    };
    const xappTab = xappActive() ? document.documentElement.dataset.xappTab : '';
    const xappTrade = xappTab === 'trade';
    const xappActivity = xappTab === 'activity';
    root.querySelectorAll<HTMLButtonElement>('[data-dex-tab]').forEach((b) => {
      const id = b.dataset.dexTab as Tab;
      b.textContent = labels[id];
      b.hidden = (xappTrade && id === 'account') || xappActivity;
      b.classList.toggle('is-active', id === tab);
      b.setAttribute('aria-selected', id === tab ? 'true' : 'false');
    });
    const tabRow = root.querySelector<HTMLElement>('.dex-tabs');
    if (tabRow) tabRow.hidden = xappActivity;
    const inXapp = xappActive();
    const netRow = root.querySelector<HTMLElement>('.dex-net');
    if (netRow) netRow.hidden = inXapp;
    foot.hidden = inXapp;
    foot.textContent = inXapp ? '' : t('dex.footNote');
    paintXaman();
  }

  function paintXaman(): void {
    if (xappActive()) {
      xamanBtn.hidden = true;
      return;
    }
    const s = xamanState();
    xamanBtn.classList.toggle('is-connected', Boolean(s.account));
    if (!s.configured) {
      xamanBtn.disabled = true;
      xamanBtn.textContent = xappActive() ? t('dex.xamanNotReady') : t('dex.connect');
      xamanBtn.title = t('dex.xamanNotReady');
    } else if (s.account) {
      xamanBtn.disabled = false;
      xamanBtn.textContent = short(s.account);
      xamanBtn.title = t('dex.disconnect');
    } else {
      xamanBtn.disabled = s.busy;
      xamanBtn.textContent = t('dex.connect');
      xamanBtn.title = t('dex.connect');
    }
  }


  /** XRPL / Xahau AMM LP token (160-bit hex currency starting with 03). It is a pool share, not a tradable token. */
  function isLpAsset(a: Asset | null | undefined): boolean {
    return Boolean(a && a.issuer && AMM_LP_CURRENCY_RE.test(a.currency));
  }

  function pairIsLp(): boolean {
    return isLpAsset(base) || isLpAsset(quote);
  }

  /** Pool pair name of an LP token, e.g. "XRP / RLUSD", once amm_info answered. */
  function lpPairName(ammAccount: string): string {
    const pool = lpPoolCache.get(lpPoolKey(ammAccount)) ?? null;
    if (!pool) return '';
    const name = `LP-${code(pool.assets[0])}/${code(pool.assets[1])}`;
    rememberLpTokenLabel(ledger, ammAccount, code(pool.assets[0]), code(pool.assets[1]));
    return name;
  }

  function paintPair(): void {
    if (!pair) {
      pairEl.innerHTML = `<span class="dex-muted">${escapeHtml(t('dex.pickPair'))}</span>`;
      return;
    }
    const badges: string[] = [];
    for (const f of flags) {
      const tokAsset = f.issuer === base.issuer ? base : quote;
      const tok = isLpAsset(tokAsset) ? (lpPairName(tokAsset.issuer ?? '') || 'LP') : code(tokAsset);
      const parts: string[] = [];
      if (f.verified) parts.push(`<span class="dex-badge ok">${escapeHtml(t('dex.verified'))}</span>`);
      if (f.domain) parts.push(`<span class="dex-badge">${escapeHtml(f.domain)}</span>`);
      if (f.blackholed) parts.push(`<span class="dex-badge ok">${escapeHtml(t('dex.blackholed'))}</span>`);
      if (f.globalFreeze) parts.push(`<span class="dex-badge bad">${escapeHtml(t('dex.frozen'))}</span>`);
      if (f.clawback) parts.push(`<span class="dex-badge warn">${escapeHtml(t('dex.clawback'))}</span>`);
      if (f.requireAuth) parts.push(`<span class="dex-badge warn">${escapeHtml(t('dex.requireAuth'))}</span>`);
      if (f.hooks) parts.push(`<span class="dex-badge warn">Hook</span>`);
      if (f.liquidityWarning) parts.push(`<span class="dex-badge warn">${escapeHtml(t('dex.lowLiquidity'))}</span>`);
      if (f.unverified && !f.verified) parts.push(`<span class="dex-badge warn">${escapeHtml(t('dex.unverified'))}</span>`);
      if (f.holders) parts.push(`<span class="dex-badge">${escapeHtml(t('dex.holders', { n: fmt(f.holders) }))}</span>`);
      const warn = f.lookalike ? `<p class="dex-warn" role="note">${escapeHtml(t('dex.lookalike', { code: tok }))}</p>` : '';
      badges.push(
        `<div class="dex-issuer"><span class="dex-muted">${escapeHtml(tok)} · <a href="${explorerAccountUrl(ledger, f.issuer)}" target="_blank" rel="noopener noreferrer">${escapeHtml(short(f.issuer))}</a></span> ${parts.join(' ')}</div>${warn}`,
      );
    }
    const issued = [base, quote].filter((a) => a.issuer);
    const statuses = issued.map((a) => verifyToken({ currencyCode: a.currency, issuer: a.issuer }));
    const headBadge = statuses.includes('impersonation')
      ? verificationBadge('impersonation')
      : issued.some((a) => verifyToken({ currencyCode: a.currency, issuer: a.issuer }) === 'verified' && !verifiedIsStablecoin({ currencyCode: a.currency, issuer: a.issuer }))
        ? verificationBadge('verified')
        : '';
    let pairName = code(quote) === 'XRP' || code(quote) === 'XAH' ? code(base) : `${code(base)}/${code(quote)}`;
    // An LP token opened as the pair: show the pool pair name instead of the 03… hex.
    if (pairIsLp()) {
      const lp = isLpAsset(base) ? base : quote;
      resolveLpPools([{ issuer: lp.issuer }], true, true);
      const poolName = lpPairName(lp.issuer ?? '');
      pairName = poolName || `LP · ${short(lp.issuer ?? '')}`;
      // The chart pair card (#sheet-sym) shows the pair label, which is the LP hex. Show the pool name there too.
      const sheetSym = document.querySelector<HTMLElement>('#sheet-sym');
      if (sheetSym && sheetSym.textContent !== pairName) sheetSym.textContent = pairName;
    }
    pairEl.innerHTML = `<strong class="dex-pair-name">${escapeHtml(pairName)}</strong> ${headBadge} <span class="dex-muted">${ledger === 'xahau' ? 'Xahau' : 'XRPL'}</span>${badges.join('')}`;
  }

  /* ---------------- data ---------------- */

  async function resolveAssets(ref: DexPairRef): Promise<{ base: Asset; quote: Asset }> {
    const native = NATIVE[ref.networkId === 'xahau' ? 'xahau' : 'xrpl'];
    const side = (cur: string, issuer?: string): Asset => (!issuer && (cur === native || cur === 'XRP' || cur === 'XAH') ? { currency: native } : { currency: cur, issuer });
    if (ref.kind === 'amm' && ref.account && (ref.quote === 'QUOTE' || !ref.quoteIssuer && !ref.baseIssuer)) {
      const net = getDexNetwork('xrpl')!;
      const info = await ledgerRpc<{ amm?: { amount?: LedgerAmount; amount2?: LedgerAmount } }>(net, 'amm_info', { amm_account: ref.account, ledger_index: 'validated' });
      const a = amountValue(info.amm?.amount, 'XRP');
      const b = amountValue(info.amm?.amount2, 'XRP');
      const rawA = info.amm?.amount;
      const rawB = info.amm?.amount2;
      const assetOf = (raw: LedgerAmount | undefined, v: typeof a): Asset =>
        typeof raw === 'string' || !raw ? { currency: 'XRP' } : { currency: raw.currency, issuer: raw.issuer ?? v?.issuer };
      return { base: assetOf(rawA, a), quote: assetOf(rawB, b) };
    }
    return { base: side(ref.base, ref.baseIssuer), quote: side(ref.quote, ref.quoteIssuer) };
  }

  async function loadIssuerFlags(seq: number): Promise<void> {
    const net = getDexNetwork(ledger);
    if (!net) return;
    const tokens = [base, quote].filter((a) => a.issuer) as Array<Required<Asset>>;
    const out: IssuerFlags[] = [];
    for (const tok of tokens) {
      const f: IssuerFlags = { issuer: tok.issuer, globalFreeze: false, clawback: false, requireAuth: false, blackholed: false, hooks: false, lookalike: lookalikeWarning(tok.currency, tok.issuer) };
      const meta = ledger === 'xahau' ? xahauTokenInfo(tok.currency, tok.issuer) : undefined;
      if (meta) {
        f.verified = meta.verified;
        f.blackholed = meta.blackholed;
        f.holders = meta.holders;
        if (meta.warning === 'frozen') f.globalFreeze = true;
        if (meta.warning === 'lookalike') f.lookalike = true;
        if (meta.warning === 'liquidity') f.liquidityWarning = true;
        if (meta.unverified) f.unverified = true;
      }
      try {
        const info = await ledgerRpc<{ account_data?: Record<string, unknown> }>(net, 'account_info', { account: tok.issuer, ledger_index: 'validated' });
        const d = info.account_data ?? {};
        const fl = Number(d.Flags ?? 0);
        f.globalFreeze = Boolean(fl & 0x00400000);
        f.requireAuth = Boolean(fl & 0x00040000);
        f.clawback = Boolean(fl & 0x80000000);
        // Master key disabled and no regular key: nobody can sign for the issuer again.
        if (fl & 0x00100000 && !d.RegularKey) f.blackholed = true;
        if (typeof d.Domain === 'string' && d.Domain) {
          try {
            f.domain = decodeURIComponent(d.Domain.replace(/[0-9A-F]{2}/gi, '%$&')).slice(0, 48);
          } catch {
            /* ignore undecodable domain */
          }
        }
        f.hooks = Boolean(d.HookNamespaces || d.HookStateCount);
      } catch {
        /* flags stay unknown */
      }
      out.push(f);
    }
    if (seq !== pairSeq) return;
    flags = out;
    paintPair();
  }

  /** Live book only. The published snapshot is for the first paint, not a later quote. */
  /** `urgent` jumps the shared ledger queue. Only the sign review asks for it. */
  async function refreshLiveBook(urgent = false): Promise<boolean> {
    const seq = pairSeq;
    try {
      const next = await fetchOrderBook(ledger, base, quote, 60, true, urgent);
      if (seq !== pairSeq) return false;
      book = next;
      bookErr = '';
      bookIsLive = true;
      refreshBookView();
      return true;
    } catch (err) {
      if (seq !== pairSeq) return false;
      bookErr = err instanceof Error ? err.message : String(err);
      return false;
    }
  }

  async function loadBook(): Promise<void> {
    const seq = pairSeq;
    if (!bookIsLive) {
      const snap = await snapshotOrderBook(base, quote);
      if (seq !== pairSeq) return;
      if (snap && !bookIsLive) {
        book = snap;
        bookErr = '';
        refreshBookView();
      }
    }
    await afterCandleLoad();
    if (seq !== pairSeq) return;
    await refreshLiveBook();
  }

  async function loadAccount(): Promise<void> {
    const addr = watchAddress();
    if (!CLASSIC_ADDRESS_RE.test(addr)) {
      account = null;
      return;
    }
    try {
      account = await fetchAccount(ledger, addr);
      accountErr = '';
    } catch (err) {
      account = null;
      accountErr = err instanceof Error ? err.message : String(err);
    }
  }

  async function loadXahauDefi(force = false, targetAddr?: string | null): Promise<void> {
    if (ledger !== 'xahau') return;
    const addr = targetAddr !== undefined ? targetAddr : (walletSession().address ?? null);
    if (!force && xahauDefiSnap && xahauDefiSnap.userAccount === addr && Date.now() - xahauDefiSnap.fetchedAt < 15_000) {
      return;
    }
    if (xahauDefiFlight) return xahauDefiFlight;
    xahauDefiUi.loading = true;
    xahauDefiUi.error = '';
    xahauDefiFlight = (async () => {
      try {
        await loadXahauPairs().catch(() => []);
        xahauDefiSnap = await fetchXahauDefiSnapshot(addr);
        xahauDefiUi.error = '';
        requestElpFeeYield();
      } catch (err) {
        xahauDefiUi.error = err instanceof Error ? err.message : String(err);
      } finally {
        xahauDefiUi.loading = false;
        xahauDefiFlight = null;
      }
    })();
    return xahauDefiFlight;
  }


  /**
   * ELP fee APR from the pool's real swaps (account_tx, CMD=SWAP). Started in the background only when the
   * connected account holds ELP, so it never blocks the DeFi cards; the page redraws when the estimate arrives.
   */
  function requestElpFeeYield(): void {
    const snap = xahauDefiSnap;
    if (!snap || !snap.userAccount) return;
    const elp = snap.ammPools.find((p) => p.def.id === 'elp');
    if (!elp || !(elp.userLpBalance > 1e-9) || !elp.state) return;
    if (cachedElpFeeYield().status !== 'loading') return;
    void loadElpFeeYield(elp, snap.ledgerIndex, snap.ledgerCloseTime).then(() => {
      if (ledger === 'xahau' && !formFieldFocused()) render();
    });
  }

  /** Status/error text of a Xahau DeFi action; Xaman 635/711 (transaction type not enabled for the app) gets a plain Polish hint plus the original text. */
  function xahauDefiNoteText(message: string): string {
    const safe = escapeHtml(message);
    if (!xamanTxTypeNotAllowed(message)) return safe;
    return 'Xaman odrzucił tę transakcję: ten typ transakcji nie jest włączony w ustawieniach aplikacji Swapwick w Xaman Developer Console. ' + safe;
  }

  /** Scroll the inline note of the last Xahau DeFi action into view (phones: the top of the tab is off-screen). */
  let xahauDefiRevealNote = false;
  function revealXahauDefiNote(): void {
    if (!xahauDefiRevealNote) return;
    xahauDefiRevealNote = false;
    const el = body.querySelector<HTMLElement>('.xdefi-note');
    if (!el) return;
    const r = el.getBoundingClientRect();
    const vh = window.innerHeight || document.documentElement.clientHeight;
    if (r.top < 0 || r.bottom > vh) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function setXahauDefiNote(note: string, noteFor: string): void {
    xahauDefiUi.note = note;
    xahauDefiUi.noteFor = noteFor;
    xahauDefiRevealNote = Boolean(note);
  }

  /** Transaction waiting for the inline pre-sign confirmation. */
  let xahauDefiPendingTx: { tx: TxJson; target: string } | null = null;

  function askXahauDefiConfirm(tx: TxJson, target: string, text: string): void {
    xahauDefiPendingTx = { tx, target };
    xahauDefiUi.confirm = { target, text };
    setXahauDefiNote('', target);
    xahauDefiRevealNote = false;
    render();
    const el = body.querySelector<HTMLElement>('.xdefi-confirm');
    if (el) {
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight || document.documentElement.clientHeight;
      if (r.top < 0 || r.bottom > vh) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  function clearXahauDefiConfirm(): void {
    xahauDefiPendingTx = null;
    xahauDefiUi.confirm = null;
  }

  function xdefiAmt(n: number): string {
    return formatNumber(n, { maximumFractionDigits: 6 });
  }

  async function signXahauDefiTx(tx: TxJson, noteFor = ''): Promise<void> {
    if (xahauDefiUi.busy) return;
    const networkNote = xappSignBlock();
    if (networkNote) {
      setXahauDefiNote(escapeHtml(networkNote), noteFor);
      render();
      return;
    }
    xahauDefiUi.busy = true;
    xahauDefiUi.error = '';
    setXahauDefiNote(escapeHtml(t('dex.openXaman')), noteFor);
    render();
    try {
      let prepared = tx;
      if (xahauDefiSnap && xahauDefiSnap.ledgerIndex > 0) {
        prepared = withLastLedger(tx, xahauDefiSnap.ledgerIndex);
      }
      const res = await signWithWallet('xahau', prepared);
      if (!res.signed) {
        const why = res.reason === 'network' ? t('xapp.networkMismatch') : res.reason === 'timeout' ? t('xapp.expired') : res.reason === 'unconfirmed' ? t('xapp.unconfirmed') : t('xapp.rejected');
        setXahauDefiNote(escapeHtml(why), noteFor);
        return;
      }
      setXahauDefiNote(signedNote(res.txid), noteFor);
      refreshAfterSign();
      window.setTimeout(() => {
        void loadXahauDefi(true).then(() => { if (!formFieldFocused()) render(); });
      }, 2_500);
    } catch (err) {
      setXahauDefiNote(xahauDefiNoteText(err instanceof Error ? err.message : String(err)), noteFor);
    } finally {
      xahauDefiUi.busy = false;
      render();
    }
  }

  async function loadAmm(): Promise<void> {
    amm = null;
    ammErr = '';
    if (ledger === 'xahau') {
      await loadXahauDefi();
      return;
    }
    if (ledger !== 'xrpl') return;
    const net = getDexNetwork('xrpl')!;
    const spec = (a: Asset) => (isNative(a, 'xrpl') ? { currency: 'XRP' } : { currency: ledgerAmountCurrency(a), issuer: a.issuer });
    try {
      const res = await ledgerRpc<{ amm?: { account?: string; amount?: LedgerAmount; amount2?: LedgerAmount; lp_token?: { currency: string; issuer: string; value: string }; trading_fee?: number } }>(net, 'amm_info', {
        asset: spec(base),
        asset2: spec(quote),
        ledger_index: 'validated',
      });
      const a = amountValue(res.amm?.amount, 'XRP');
      const b = amountValue(res.amm?.amount2, 'XRP');
      if (!res.amm || !a || !b || !res.amm.lp_token) throw new Error(t('dex.noPool'));
      const flipped = decodeXrplCurrency(a.currency).toUpperCase() !== code(base).toUpperCase();
      amm = {
        reserveA: flipped ? b.value : a.value,
        reserveB: flipped ? a.value : b.value,
        lpSupply: Number(res.amm.lp_token.value),
        lpCurrency: res.amm.lp_token.currency,
        lpIssuer: res.amm.lp_token.issuer,
        fee: Number(res.amm.trading_fee ?? 0) / 1000,
        account: String(res.amm.account ?? ''),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ammErr = /actNotFound|ammNotFound|not found/i.test(msg) ? t('dex.noPool') : msg;
    }
  }

  function ledgerAmountCurrency(a: Asset): string {
    const amt = ledgerAmount(a, 1, 'xrpl');
    return typeof amt === 'string' ? 'XRP' : amt.currency;
  }

  function startPolling(): void {
    if (timer) clearInterval(timer);
    timer = setInterval(() => {
      if (!visible || document.hidden) return;
      if (tab === 'book' || tab === 'trade' || tab === 'swap' || bookView) void loadBook();
    }, 8000);
  }

  /* ---------------- rendering ---------------- */

  const BOOK_ROWS = 8;
  let bookPaintAt = 0;
  let bookPaintTimer: number | undefined;

  function bookRowHtml(kind: 'ask' | 'bid', index: number): string {
    return `<div class="dex-lvl ${kind} is-empty" data-book-row="${kind}-${index}"><span></span><span></span></div>`;
  }

  function bookHtml(): string {
    if (!book && bookErr) return `<p class="dex-muted">${escapeHtml(bookErr)}</p>`;
    if (!book) return `<p class="dex-muted">${escapeHtml(t('dex.loading'))}</p>`;
    const asks = Array.from({ length: BOOK_ROWS }, (_, i) => bookRowHtml('ask', i)).join('');
    const bids = Array.from({ length: BOOK_ROWS }, (_, i) => bookRowHtml('bid', i)).join('');
    return `<section class="book-card">
      <h3>${escapeHtml(t('dex.bookTitle'))}</h3>
      <div class="dex-book">
      <div class="dex-lvl head"><span>${escapeHtml(t('dex.price'))} (<span class="tok-mini" data-book-icon="quote">${assetIcon(quote)}</span>${escapeHtml(code(quote))})</span><span>${escapeHtml(t('dex.size'))} (<span class="tok-mini" data-book-icon="base">${assetIcon(base)}</span>${escapeHtml(code(base))})</span></div>
      ${asks}
      <div class="dex-spread">${escapeHtml(t('dex.spread'))} <strong>—</strong></div>
      ${bids}
      <p class="dex-muted book-empty" hidden>${escapeHtml(t('dex.emptyBook'))}</p>
      </div>
    </section>
    <canvas id="dex-depth" class="dex-depth" width="320" height="140" aria-label="${escapeHtml(t('dex.depth'))}"></canvas>`;
  }

  function paintBook(): void {
    const host = (bookView && bookPane ? bookPane : body).querySelector<HTMLElement>('.dex-book');
    if (!host || !book) return;
    const scroll = body.scrollTop;
    const asks = groupLevels(book.asks, BOOK_ROWS).reverse();
    const bids = groupLevels(book.bids, BOOK_ROWS);
    const max = Math.max(1, ...asks.map((l) => l.size), ...bids.map((l) => l.size));
    const fill = (kind: 'ask' | 'bid', levels: { price: number; size: number }[], padTop: boolean): void => {
      for (let i = 0; i < BOOK_ROWS; i++) {
        const el = host.querySelector<HTMLElement>(`[data-book-row="${kind}-${i}"]`);
        if (!el) return;
        const slot = padTop ? i - (BOOK_ROWS - levels.length) : i;
        const level = slot >= 0 ? levels[slot] : undefined;
        const cells = el.querySelectorAll('span');
        if (!level) {
          el.classList.add('is-empty');
          el.removeAttribute('data-price');
          el.style.setProperty('--w', '0%');
          if (cells[0]) cells[0].textContent = '';
          if (cells[1]) cells[1].textContent = '';
          continue;
        }
        el.classList.remove('is-empty');
        el.dataset.price = String(level.price);
        el.style.setProperty('--w', `${Math.round((level.size / max) * 100)}%`);
        if (cells[0]) cells[0].textContent = fmt(level.price);
        if (cells[1]) cells[1].textContent = fmt(level.size);
      }
    };
    fill('ask', asks, true);
    fill('bid', bids, false);
    const s = spread(book);
    const pct = host.querySelector('.dex-spread strong');
    if (pct) pct.textContent = s.pct == null ? '—' : `${s.pct >= 0.1 ? s.pct.toFixed(1) : s.pct.toFixed(2)}%`;
    const empty = host.querySelector<HTMLElement>('.book-empty');
    if (empty) empty.hidden = book.asks.length > 0 || book.bids.length > 0;
    body.scrollTop = scroll;
  }

  function scheduleBookPaint(): void {
    if (bookView && bookPane) {
      if (!bookPane.querySelector('.dex-book')) renderBookPane();
    } else if (!body.querySelector('.dex-book')) {
      render();
      return;
    }
    const wait = 1000 - (Date.now() - bookPaintAt);
    if (wait <= 0) {
      bookPaintAt = Date.now();
      paintBook();
      if (bookView && bookPane) drawDepthIn(bookPane);
      return;
    }
    if (bookPaintTimer != null) return;
    bookPaintTimer = window.setTimeout(() => {
      bookPaintTimer = undefined;
      bookPaintAt = Date.now();
      paintBook();
      if (bookView && bookPane) drawDepthIn(bookPane);
    }, wait);
  }

  /** True while the user is typing in, or has a picker open on, one of the panel's form fields. */
  function formFieldFocused(): boolean {
    const a = document.activeElement;
    return (a instanceof HTMLInputElement || a instanceof HTMLSelectElement || a instanceof HTMLTextAreaElement) && body.contains(a);
  }

  /**
   * A book refresh while a field is focused. Replacing the form would drop the focus and close the phone keypad,
   * so only the computed outputs are repainted and every input element stays where it is.
   */
  function softBookRefresh(): void {
    if (tab === 'trade') {
      const form = body.querySelector<HTMLFormElement>('[data-dex-form="trade"]');
      const priceEl = form?.querySelector<HTMLInputElement>('[name="price"]');
      if (priceEl && orderType === 'limit' && !priceTouched && document.activeElement !== priceEl && book) {
        const s = spread(book);
        const ref = side === 'buy' ? s.ask : s.bid;
        const next = ref != null ? formatAmountInput(ref, 8) : '';
        if (next && priceEl.value !== next) priceEl.value = next;
      }
      updateEstimate();
    } else if (tab === 'swap') {
      const form = body.querySelector<HTMLFormElement>('[data-dex-form="swap"]');
      if (form) paintSwapQuote(form);
    }
  }

  /**
   * True while rebuilding the Trade/Swap form could pull the "Sign in Xaman" button out from under the finger:
   * a field is focused, a finger is down on the form, a sign attempt is running, or an amount field just lost focus.
   */
  function formHeld(): boolean {
    return formFieldFocused() || formPointerDown || mainSignBusy || signing || Date.now() < formQuietUntil;
  }

  function holdFormQuiet(ms = 500): void {
    formQuietUntil = Math.max(formQuietUntil, Date.now() + ms);
    if (formQuietTimer != null) window.clearTimeout(formQuietTimer);
    formQuietTimer = window.setTimeout(() => {
      formQuietTimer = undefined;
      const wait = formQuietUntil - Date.now();
      if (wait > 0) {
        formQuietTimer = window.setTimeout(() => {
          formQuietTimer = undefined;
          releaseFormQuiet();
        }, wait + 10);
        return;
      }
      releaseFormQuiet();
    }, ms + 10);
  }

  /** After the quiet window: catch up with a full paint if nothing holds the form any more. */
  function releaseFormQuiet(): void {
    if (!visible || (tab !== 'trade' && tab !== 'swap')) return;
    if (formHeld()) return;
    render();
  }

  function refreshBookView(): void {
    if (bookView) scheduleBookPaint();
    if (tab !== 'book' && tab !== 'trade' && tab !== 'swap') return;
    if (tab === 'book') scheduleBookPaint();
    else if (formHeld()) softBookRefresh();
    else render();
  }

  /** Paint the busy/idle look of the main sign button in place, without rebuilding the form. */
  function paintMainSignBusy(): void {
    body.querySelectorAll<HTMLButtonElement>('[data-sign-main]').forEach((btn) => {
      if (mainSignBusy) {
        btn.disabled = true;
        btn.setAttribute('aria-busy', 'true');
        btn.textContent = t('dex.openXaman');
      } else {
        btn.removeAttribute('aria-busy');
        // Back to the normal label right away; a full repaint (when allowed) restores the exact enabled state.
        const kind: 'trade' | 'swap' = btn.closest<HTMLFormElement>('form')?.dataset.dexForm === 'trade' ? 'trade' : 'swap';
        btn.textContent = mainActionLabel(kind, side, code(base), false, t);
        if (!signing) btn.disabled = false;
      }
    });
  }

  /** One attempt at a time: later taps while it runs are ignored instead of silently cancelling it. */
  async function runMainSign(kind: string, form: HTMLFormElement): Promise<void> {
    if (mainSignBusy || signing) return;
    mainSignBusy = true;
    paintMainSignBusy();
    try {
      if (kind === 'trade') await previewTrade(form);
      else if (kind === 'swap') await previewSwap(form);
    } finally {
      mainSignBusy = false;
      paintMainSignBusy();
      // Restore the normal label and enabled state from the current form state.
      if (!signing && !formFieldFocused() && (tab === 'trade' || tab === 'swap')) {
        if (Date.now() < formQuietUntil || formPointerDown) softBookRefresh();
        else render();
      }
    }
  }

  function drawDepth(): void {
    drawDepthIn(body);
  }

  function drawDepthIn(scope: HTMLElement): void {
    const canvas = scope.querySelector<HTMLCanvasElement>('#dex-depth');
    if (!canvas || !book) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 320;
    const h = canvas.clientHeight || 140;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);
    const curve = depthCurve(book, 0.25);
    if (curve.mid == null || (!curve.bids.length && !curve.asks.length)) return;
    const prices = [...curve.bids.map((p) => p[0]), ...curve.asks.map((p) => p[0])];
    const lo = Math.min(...prices);
    const hi = Math.max(...prices);
    const top = Math.max(...curve.bids.map((p) => p[1]), ...curve.asks.map((p) => p[1]), 1e-12);
    const x = (p: number) => (hi === lo ? w / 2 : ((p - lo) / (hi - lo)) * (w - 8) + 4);
    const y = (v: number) => h - 14 - (v / top) * (h - 22);
    const style = getComputedStyle(root);
    const area = (pts: Array<[number, number]>, color: string, fromMid: boolean) => {
      if (!pts.length) return;
      ctx.beginPath();
      ctx.moveTo(x(curve.mid!), h - 14);
      let prev = 0;
      for (const [p, v] of pts) {
        ctx.lineTo(x(p), y(prev));
        ctx.lineTo(x(p), y(v));
        prev = v;
      }
      const end = fromMid ? lo : hi;
      ctx.lineTo(x(end), y(prev));
      ctx.lineTo(x(end), h - 14);
      ctx.closePath();
      ctx.fillStyle = `${color}33`;
      ctx.strokeStyle = color;
      ctx.fill();
      ctx.stroke();
    };
    area(curve.bids, style.getPropertyValue('--up').trim() || '#2dd4bf', true);
    area(curve.asks, style.getPropertyValue('--down').trim() || '#ef4444', false);
    ctx.fillStyle = style.getPropertyValue('--muted').trim() || '#888';
    ctx.font = '10px system-ui, sans-serif';
    ctx.fillText(fmt(lo), 4, h - 2);
    const midText = fmt(curve.mid);
    ctx.fillText(midText, w / 2 - ctx.measureText(midText).width / 2, h - 2);
    const hiText = fmt(hi);
    ctx.fillText(hiText, w - 4 - ctx.measureText(hiText).width, h - 2);
  }

  function balanceOf(a: Asset): number | null {
    if (!account) return null;
    if (isNative(a, ledger)) return Math.max(0, account.native - account.reserve);
    const line = account.lines.find((l) => l.issuer === a.issuer && decodeXrplCurrency(l.currency).toUpperCase() === code(a).toUpperCase());
    return line ? line.value : 0;
  }

  /** What the pay field may send. Null until the account has loaded. */
  function spendableOf(a: Asset): number | null {
    if (!account?.exists) return null;
    if (isNative(a, ledger)) return maxSpendable({ native: account.native, reserve: account.reserve });
    const line = account.lines.find((l) => l.issuer === a.issuer && decodeXrplCurrency(l.currency).toUpperCase() === code(a).toUpperCase());
    return maxSpendable({ token: line ? line.value : 0 });
  }

  function paintSpendNote(form: HTMLFormElement, asset: Asset): void {
    const slot = form.querySelector<HTMLElement>('[data-spend-note]');
    if (!slot) return;
    const pay = num(form.querySelector('[name="pay"]'));
    const max = spendableOf(asset);
    if (max == null || !(pay > max + 1e-9)) {
      slot.replaceChildren();
      return;
    }
    const shown = formatAmountInput(max, 6);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'spend-max';
    button.dataset.spendMax = shown;
    button.textContent = t('dex.spendMax', { n: shown, code: code(asset) });
    slot.replaceChildren(button);
  }

  /** Max fills a token balance minus a speck, so rounding can never ask for more than is held. XRP already keeps its reserve. */
  function leaveDust(asset: Asset, amount: number): number {
    if (isNative(asset, ledger)) return amount;
    const dust = Math.max(amount * 1e-6, 1e-8);
    return amount > dust * 2 ? amount - dust : amount;
  }

  function payIsOver(asset: Asset, amount: number): boolean {
    const max = spendableOf(asset);
    return max != null && amount > max + 1e-9;
  }

  function hasLine(a: Asset): boolean {
    if (isNative(a, ledger) || !account) return true;
    return account.lines.some((l) => l.issuer === a.issuer && decodeXrplCurrency(l.currency).toUpperCase() === code(a).toUpperCase());
  }

  /** Issued asset with no trust line. Unknown until the account has loaded. */
  function missingTrust(assets: Asset[]): Asset | null {
    if (!account?.exists) return null;
    for (const asset of assets) {
      if (isNative(asset, ledger) || !asset.issuer) continue;
      if (!hasLine(asset)) return asset;
    }
    return null;
  }

  const REVIEW_MS = 2500;
  /** A book from the last few seconds is accepted when a fresh one cannot be had. The offer carries its own price limit. */
  const RECENT_BOOK_MS = 20_000;

  /** A fresh book may need a reconnect or another node after a long session. Give it more room than the account. */
  const BOOK_REVIEW_MS = 8000;

  function within(ms: number, work: Promise<unknown>): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(ok);
      };
      const timer = window.setTimeout(() => finish(false), ms);
      work.then(() => finish(true), () => finish(false));
    });
  }

  /** Fresh book and the account, both started together and capped. The book must succeed. */
  async function awaitSignInputs(): Promise<boolean> {
    // One quiet retry: a first request that dies on a stale link should not block the sign.
    const bookP = refreshLiveBook(true).then((ok) => (ok ? true : refreshLiveBook(true)));
    const acctP = account?.exists ? Promise.resolve() : loadAccount();
    const [gotBook] = await Promise.all([
      within(BOOK_REVIEW_MS, bookP.then((ok) => { if (!ok) throw new Error('book'); })),
      within(REVIEW_MS, acctP),
    ]);
    if (gotBook) return true;
    // The ledger fills at the live book when the offer lands. Our price only sets the limit, so a book a few seconds old is fine.
    return Boolean(book && Number.isFinite(book.at) && Date.now() - book.at <= RECENT_BOOK_MS);
  }

  function slipFraction(form: HTMLFormElement): number {
    // Swap and Market share one slippage choice (Auto from the pool, or the user's own %).
    return swapSlipPct(form) / 100;
  }

  function blockUnsigned(note: string): void {
    signGen += 1;
    signing = false;
    preview = null;
    signNote = escapeHtml(note);
    render();
  }

  /** Trade and Swap only. Empty means the sign button can be pressed. */
  function reviewProblem(): string {
    if (!preview || (preview.orderType !== 'limit' && preview.orderType !== 'market')) return '';
    if (account?.exists) {
      const missing = missingTrust(preview.watch);
      if (missing) return t('dex.noTrust', { code: code(missing) });
      const free = spendableNative(account.native, account.reserve);
      if (free + 1e-9 < nativeNeedXrp(preview.tx)) return t('dex.lowReserve', { code: NATIVE[ledger] });
    }
    if (!xappActive()) {
      const s = xamanState();
      if (!s.configured) return t('dex.xamanNotReady');
      if (!s.account) return t('dex.needAddress');
    }
    if (preview.tx.TransactionType === 'Payment' && swapRiskBlocked()) return t('dex.badSwap');
    return '';
  }

  function bareReview(): string {
    const problem = signing ? '' : reviewProblem();
    if (problem) return `<p class="dex-warn" role="status">${escapeHtml(problem)}</p>`;
    if (!signNote) return '';
    return `<div class="dex-note" role="status">${signNote}</div>`;
  }

  /** A TrustSet that adds a line (limit above 0), not one that removes it. */
  function isTrustAddPreview(): boolean {
    if (preview?.tx.TransactionType !== 'TrustSet') return false;
    const limit = (preview.tx.LimitAmount as { value?: string } | undefined)?.value;
    return Number(limit) > 0;
  }

  function trustAddReview(): string {
    if (!preview) return '';
    const s = xamanState();
    const limit = preview.tx.LimitAmount as { currency?: string; issuer?: string } | undefined;
    const token = preview.summary[0] ?? t('xapp.trustLine');
    const issuer = limit?.issuer ?? '';
    const reserveNeed = nativeNeedXrp({ TransactionType: 'TrustSet', Fee: '12' }) + (account?.exists ? account.reserveInc : 0);
    const reserveBlocked = Boolean(account?.exists && spendableNative(account.native, account.reserve) + 1e-9 < reserveNeed);
    const signLabel = !s.configured ? t('dex.xamanNotReady') : t('dex.sign');
    const lines = [
      token,
      t('xapp.trustWhat'),
      ...(issuer ? [`${t('xapp.trustIssuer')}: ${issuer}`] : []),
      t('dex.reserveNote'),
      t('xapp.feeLine'),
      ...(ledger === 'xahau' ? [t('dex.netXahau')] : []),
    ];
    const trustAsset: Asset | null = limit?.currency && issuer ? { currency: limit.currency, issuer } : null;
    return `<div class="dex-preview" role="region" aria-label="${escapeHtml(t('dex.preview'))}" data-trust-explain>
      <h3>${escapeHtml(t('dex.preview'))}</h3>
      <ul>${lines.map((l, i) => `<li style="overflow-wrap:anywhere"${i === 0 && trustAsset ? ' class="tok-line"' : ''}>${i === 0 && trustAsset ? assetIcon(trustAsset) : ''}${escapeHtml(l)}</li>`).join('')}</ul>
      <button type="button" class="dex-sign" data-dex-sign style="min-height:44px;font-size:16px" ${signing || reserveBlocked || !(s.configured && s.account) ? 'disabled' : ''}>${escapeHtml(signLabel)}</button>
      <button type="button" class="dex-mini" data-sign-cancel style="display:block;width:100%;margin-top:8px;min-height:44px;font-size:16px" ${signing ? 'disabled' : ''}>${escapeHtml(t('dex.cancel'))}</button>
      ${signNote ? `<p class="dex-note" role="status">${signNote}</p>` : ''}
    </div>`;
  }

  function isCancelPreview(): boolean {
    return preview?.tx.TransactionType === 'OfferCancel';
  }

  function previewHtml(): string {
    // AMM: one click signs straight in Xaman; only the status note (and a missing trust line) shows under the button.
    if (preview?.direct) {
      const trust = preview.trust && (!account || !hasLine(preview.trust)) ? preview.trust : null;
      // Trade and Swap in the xApp: same one-click flow as AMM, but a blocking problem stays visible under the button.
      if (!trust && (preview.orderType === 'limit' || preview.orderType === 'market')) {
        const problem = signing ? '' : reviewProblem();
        return `${problem ? `<p class="dex-warn" role="status">${escapeHtml(problem)}</p>` : ''}${signNote ? `<div class="dex-note" role="status">${signNote}</div>` : ''}`;
      }
      if (trust) {
        const reserveN = account?.reserveInc && account.reserveInc > 0 ? account.reserveInc : 0.2;
        return `<div class="dex-note trust-need" role="status"><p class="tok-line">${assetIcon(trust)}<span>${escapeHtml(t('dex.noTrust', { code: code(trust) }))}</span></p><p>${escapeHtml(t('dex.lineReserve', { n: fmt(reserveN), code: NATIVE[ledger] }))}</p><button type="button" class="dex-mini" data-trust-sign>${escapeHtml(t('dex.addLine', { code: code(trust) }))}</button></div>${signNote ? `<div class="dex-note" role="status">${signNote}</div>` : ''}`;
      }
      return signNote ? `<div class="dex-note" role="status">${signNote}</div>` : '';
    }
    if (!preview && slipFail && slipFail.tab === tab && (tab === 'swap' || (tab === 'trade' && orderType === 'market'))) return slipFailHtml();
    if (!preview) return signNote ? `<p class="dex-note" role="status">${signNote}</p>` : '';
    // Trade and Swap: no review card. The main button opens the Xaman sign sheet directly (one click).
    if (preview.orderType === 'limit' || preview.orderType === 'market') return bareReview();
    if (xappActive() && isTrustAddPreview()) return trustAddReview();
    const s = xamanState();
    const blocked = preview.tx.TransactionType === 'Payment' && swapRiskBlocked();
    const trust = preview.trust && (!account || !hasLine(preview.trust)) ? preview.trust : null;
    const reserveNeed = nativeNeedXrp(trust ? { TransactionType: 'TrustSet', Fee: '12' } : preview.tx) + ((trust || preview.tx.TransactionType === 'TrustSet') && account?.exists ? account.reserveInc : 0);
    const reserveBlocked = Boolean(account?.exists && spendableNative(account.native, account.reserve) + 1e-9 < reserveNeed);
    const signLabel = !s.configured ? t('dex.xamanNotReady') : !s.account ? (xappActive() ? t('dex.sign') : t('dex.connectFirst')) : t('dex.sign');
    const reserveN = account?.reserveInc && account.reserveInc > 0 ? account.reserveInc : 0.2;
    const action = trust
      ? `<p class="dex-note">${escapeHtml(t('dex.lineReserve', { n: fmt(reserveN), code: NATIVE[ledger] }))}</p>
      <button type="button" class="dex-sign" data-trust-sign ${signing || !(s.configured && s.account && !reserveBlocked) ? 'disabled' : ''}>${escapeHtml(t('dex.addLine', { code: code(trust) }))}</button>`
      : `<button type="button" class="dex-sign" data-dex-sign ${signing || !(s.configured && s.account && !blocked && !reserveBlocked) ? 'disabled' : ''}>${escapeHtml(signLabel)}</button>`;
    return `<div class="dex-preview" role="region" aria-label="${escapeHtml(t('dex.preview'))}">
      <h3 class="tok-line">${previewIcons()}<span>${escapeHtml(t('dex.preview'))}</span></h3>
      ${isCancelPreview() ? `<p class="dex-note" data-cancel-sentence>${escapeHtml(preview.summary[0] ?? '')}</p>` : `<ul>${preview.summary.map((l) => `<li>${escapeHtml(xappActive() && l === t('xapp.oneSign') ? t('xapp.feeLine') : l)}</li>`).join('')}</ul>`}
      ${preview.warn.map((w) => `<p class="dex-warn">${escapeHtml(w)}</p>`).join('')}
      <details><summary>JSON</summary><pre>${escapeHtml(JSON.stringify(preview.tx, null, 2))}</pre></details>
      ${action}
      ${signNote ? `<p class="dex-note">${signNote}</p>` : ''}
    </div>`;
  }

  function accountAddressForTx(): string {
    return xamanState().account ?? watchAddress() ?? '';
  }

  function tokenPill(asset: Asset, selectName?: string, choices?: Asset[]): string {
    if (selectName && choices) {
      // Button pill + hidden input with the old select name: opens the searchable all-tokens picker.
      return `<span class="token-pill token-pill-pick" data-token-pick="${selectName}"><span class="swap-pill-icon" data-swap-icon="${selectName}" data-icon-key="${escapeHtml(assetKey(asset))}">${assetIcon(asset)}</span><input type="hidden" name="${selectName}" value="${escapeHtml(assetKey(asset))}" /><button type="button" class="token-pick-btn" data-token-pick="${selectName}" aria-haspopup="dialog" aria-label="${escapeHtml(t('dex.pickToken'))}"><span data-pick-code>${escapeHtml(code(asset))}</span><span class="chev" aria-hidden="true">▾</span></button></span>`;
    }
    // Show the token icon only when a real image exists; otherwise just the symbol, like the Swap picker.
    return `<span class="token-pill">${tokenIcon(asset.currency, asset.issuer ?? '')}${escapeHtml(code(asset))}</span>`;
  }

  function amountCard(label: string, name: string, asset: Asset, balance: number | null, extra = '', selectName?: string, choices?: Asset[]): string {
    return `<div class="pay-card">
      <div class="pay-label">${escapeHtml(label)}</div>
      <div class="pay-row"><input name="${name}" inputmode="decimal" autocomplete="off" placeholder="0" />${tokenPill(asset, selectName, choices)}</div>
      ${name === 'pay' ? '<div data-spend-note></div>' : ''}
      ${name === 'pay' && balance != null
        ? `<button type="button" class="pay-bal pay-bal-btn" data-pay-bal data-bal-side="${name}">${escapeHtml(t('dex.balance'))}: ${fmt(balance)}</button>`
        : `<div class="pay-bal" data-bal-side="${name}">${escapeHtml(t('dex.balance'))}: ${balance == null ? '—' : fmt(balance)}</div>`}
      ${extra}
    </div>`;
  }

  function trustGate(assets: Asset[]): { html: string; blocked: boolean } {
    if (!account?.exists) return { html: '', blocked: false };
    const missing = missingTrust(assets);
    if (!missing) return { html: '', blocked: false };
    const html = `<div class="dex-note trust-need" role="status"><p class="tok-line">${assetIcon(missing)}<span>${escapeHtml(t('dex.noTrust', { code: code(missing) }))}</span></p><button type="button" class="dex-mini" data-trust-add="${escapeHtml(assetKey(missing))}">${escapeHtml(t('dex.addTrust'))}</button></div>`;
    return { html, blocked: true };
  }

  /** Handel / Swap opened on an AMM LP token: LP is a pool share and is not traded there. Point to the AMM tab. */
  function lpNotTradableHtml(): string {
    const lp = isLpAsset(base) ? base : quote;
    resolveLpPools([{ issuer: lp.issuer }], true, true);
    const poolName = lpPairName(lp.issuer ?? '') || `LP · ${short(lp.issuer ?? '')}`;
    const text = getLang() === 'pl'
      ? `${poolName}: token LP to udział w puli AMM. Nie sprzedaje się go w Handel ani Swap. Wpłać lub wypłać w zakładce AMM.`
      : `${poolName}: an LP token is a share of the AMM pool. It is not sold in Trade or Swap. Deposit or withdraw in the AMM tab.`;
    return `<div class="dex-note lp-not-tradable" role="note"><p>${escapeHtml(text)}</p><button type="button" class="dex-mini" data-dex-tab="amm">AMM</button></div>`;
  }

  function tradeHtml(): string {
    const payAsset = side === 'buy' ? quote : base;
    const recvAsset = side === 'buy' ? base : quote;
    const s = book ? spread(book) : { bid: null, ask: null };
    const ref = side === 'buy' ? s.ask : s.bid;
    const priceCard = orderType === 'limit'
      ? `<div class="pay-card"><div class="pay-label">${escapeHtml(t('dex.price'))} (${escapeHtml(code(quote))} / ${escapeHtml(code(base))})</div><div class="pay-row"><input name="price" inputmode="decimal" autocomplete="off" value="${ref != null ? formatAmountInput(ref, 8) : ''}" /></div></div>`
      : slipControlHtml();
    const gate = trustGate([base, quote]);
    // Same token list as Swap: native <select> pills.
    const choices = swapAssets();
    return `<form class="trade-form" data-dex-form="trade" novalidate>
      ${gate.html}
      <div class="trade-side"><button type="button" data-side="buy" class="${side === 'buy' ? 'is-on' : ''}">${escapeHtml(t('dex.buy'))} ${escapeHtml(code(base))}</button><button type="button" data-side="sell" class="${side === 'sell' ? 'is-on' : ''}">${escapeHtml(t('dex.sell'))} ${escapeHtml(code(base))}</button></div>
      <div class="trade-mode"><button type="button" data-otype="market" class="${orderType === 'market' ? 'is-on' : ''}">${escapeHtml(t('dex.market'))}</button><button type="button" data-otype="limit" class="${orderType === 'limit' ? 'is-on' : ''}">${escapeHtml(t('dex.limit'))}</button></div>
      <div class="pay-stack">
        ${amountCard(t('dex.youPay'), 'pay', payAsset, balanceOf(payAsset), '', 'trade-pay', choices)}
        <button type="button" class="flip-btn" data-flip aria-label="${escapeHtml(t('dex.flip'))}">⇅</button>
        ${amountCard(t('dex.youReceive'), 'receive', recvAsset, balanceOf(recvAsset), '', 'trade-receive', choices)}
        ${priceCard}
      </div>
      <div class="trade-sum" data-trade-sum></div>
      <button type="button" class="dex-sign-main" data-sign-main ${signing || mainSignBusy ? 'disabled' : ''}${mainSignBusy ? ' aria-busy="true"' : ''}>${escapeHtml(mainActionLabel('trade', side, code(base), mainSignBusy, t))}</button>
      ${custodyNote()}
      ${previewHtml()}
    </form>`;
  }

  function custodyNote(): string {
    return xappActive() ? '' : `<p class="dex-custody">${escapeHtml(t('dex.footNote'))}</p>`;
  }

  /** Same token: same issuer and the same decoded code (trust lines carry hex codes such as RLUSD, pairs carry "RLUSD"). */
  function sameAsset(a: Asset, b: Asset): boolean {
    if (isNative(a, ledger) || isNative(b, ledger)) return isNative(a, ledger) && isNative(b, ledger);
    return (a.issuer ?? '') === (b.issuer ?? '') && code(a).toUpperCase() === code(b).toUpperCase();
  }

  function swapAssets(): Asset[] {
    const list: Asset[] = [{ currency: NATIVE[ledger] }];
    const add = (a: Asset): void => {
      if (!list.some((x) => sameAsset(x, a))) list.push(a);
    };
    for (const a of [base, quote]) if (!isLpAsset(a)) add(a);
    // AMM LP tokens cannot normally be sold in Handel / Swap, so they are not offered there.
    if (account) for (const l of account.lines) if (l.value > 0 && !isLpAsset({ currency: l.currency, issuer: l.issuer })) add({ currency: l.currency, issuer: l.issuer });
    // Xahau: offer the Protocol X tokens from our AMM / staking / lending pools even when the wallet holds none.
    // Pool LP tokens and lending receipts (ELP, XLP, RLP, LXH, LEV) are not bought on the DEX; offer only tradable tokens.
    if (ledger === 'xahau') for (const t of XAHAU_PROTOCOL_X_TOKENS) if (!isXahauPoolReceipt({ currency: t.code, issuer: t.issuer })) add({ currency: t.code, issuer: t.issuer });
    if (ledger === 'xahau') for (const t of getDiscoveredXahauTokens()) if (!t.warning && !isXahauPoolReceipt({ currency: t.currency, issuer: t.issuer })) add({ currency: t.currency, issuer: t.issuer });
    if (ledger === 'xahau') for (const p of CURATED_XAHAU_PAIRS) if (p.quoteIssuer) add({ currency: p.quote, issuer: p.quoteIssuer });
    return pinNativeFirst(list, (asset) => isNativeCode(asset.currency, asset.issuer, NATIVE[ledger]));
  }

  function pairSideId(a: Asset): string {
    if (isNative(a, ledger)) return NATIVE[ledger];
    const cur = encodeXrplCurrency(a.currency);
    return a.issuer ? `${cur}.${a.issuer}` : cur;
  }

  /** Pair id for base/quote chosen in Trade; the ledger default pair keeps its own id (XRP/RLUSD AMM, XAH/USD). */
  function tradePairId(nextBase: Asset, nextQuote: Asset): string {
    const def = DEFAULT_PAIRS[ledger];
    if (def) {
      const defBase: Asset = { currency: def.base, issuer: def.baseIssuer };
      const defQuote: Asset = { currency: def.quote, issuer: def.quoteIssuer };
      if (sameAsset(nextBase, defBase) && sameAsset(nextQuote, defQuote)) return def.id;
    }
    return `book:${ledger}:${pairSideId(nextBase)}:${pairSideId(nextQuote)}`;
  }

  /**
   * Trade select pills: the picked token replaces the token on that side; the other side stays.
   * Buy: pay = quote, receive = base. Sell: pay = base, receive = quote.
   * Picking the token from the other side swaps Buy/Sell (same pair, sides exchanged).
   */
  function applyTradeTokenPick(which: 'pay' | 'receive', picked: Asset): void {
    const payAsset = side === 'buy' ? quote : base;
    const recvAsset = side === 'buy' ? base : quote;
    let nextPay = which === 'pay' ? picked : payAsset;
    let nextRecv = which === 'receive' ? picked : recvAsset;
    // Xahau markets are quoted in XAH: picking EVR while paying USD would open EVR/USD (thin or empty).
    // Pair the picked token with XAH unless the other side is already XAH or the picked token is XAH.
    if (ledger === 'xahau' && !isNative(picked, 'xahau')) {
      const other = which === 'pay' ? nextRecv : nextPay;
      if (!isNative(other, 'xahau') && !sameAsset(other, picked)) {
        if (which === 'pay') nextRecv = { currency: 'XAH' };
        else nextPay = { currency: 'XAH' };
      }
    }
    if (sameAsset(nextPay, payAsset) && sameAsset(nextRecv, recvAsset)) {
      render();
      return;
    }
    if (sameAsset(nextPay, nextRecv)) {
      side = side === 'buy' ? 'sell' : 'buy';
      limitEdit = 'amount';
      invalidatePreview();
      render();
      return;
    }
    const nextBase = side === 'buy' ? nextRecv : nextPay;
    const nextQuote = side === 'buy' ? nextPay : nextRecv;
    invalidatePreview();
    document.dispatchEvent(new CustomEvent('opencharts:open-pair', { detail: tradePairId(nextBase, nextQuote) }));
  }

  function assetKey(a: Asset): string {
    return a.issuer ? `${a.currency}.${a.issuer}` : a.currency;
  }

  function assetFromKey(key: string): Asset {
    const [currency, issuer] = key.split('.');
    return issuer ? { currency: currency!, issuer } : { currency: currency! };
  }

  function issuedStatus(a: Asset): 'verified' | 'unverified' | 'impersonation' {
    if (isNative(a, ledger) || !a.issuer) return 'unverified';
    return verifyToken({ currencyCode: a.currency, issuer: a.issuer });
  }

  function swapSelection(form: HTMLFormElement | null): { from: Asset; to: Asset } {
    const fromEl = form?.querySelector<HTMLInputElement>('[name="from"]');
    const toEl = form?.querySelector<HTMLInputElement>('[name="to"]');
    return {
      from: fromEl?.value ? assetFromKey(fromEl.value) : quote,
      to: toEl?.value ? assetFromKey(toEl.value) : base,
    };
  }

  function swapRiskBlocked(form: HTMLFormElement | null = body.querySelector('[data-dex-form="swap"]')): boolean {
    const { from, to } = swapSelection(form);
    const bad = issuedStatus(from) === 'impersonation' || issuedStatus(to) === 'impersonation';
    return bad && !riskAccepted;
  }

  function swapRiskHtml(from: Asset, to: Asset): string {
    const bad = issuedStatus(from) === 'impersonation' || issuedStatus(to) === 'impersonation';
    const marks = [from, to]
      .map((a) => {
        const status = issuedStatus(a);
        if (status === 'verified' && verifiedIsStablecoin({ currencyCode: a.currency, issuer: a.issuer })) return '';
        return verificationBadge(status);
      })
      .filter(Boolean)
      .join(' ');
    if (!bad) return marks;
    return `${marks}<p class="rwa-banner" role="alert">This token uses a known name, but the issuer is not the verified one. It may be a scam.</p>
      <label class="rwa-ack"><input type="checkbox" data-rwa-ack ${riskAccepted ? 'checked' : ''}/> I understand the risk</label>`;
  }

  /** Quote per base from the book: asks when paying the quote, bids when paying the base. */
  function bookUnitPrice(from: Asset, to: Asset): number | null {
    if (!book) return null;
    const s = spread(book);
    if (assetKey(from) === assetKey(quote) && assetKey(to) === assetKey(base)) return s.ask;
    if (assetKey(from) === assetKey(base) && assetKey(to) === assetKey(quote)) return s.bid;
    if (s.bid != null && s.ask != null) return (s.bid + s.ask) / 2;
    return s.ask ?? s.bid;
  }

  function swapHtml(): string {
    const list = swapAssets();
    const from = quote;
    const to = base;
    const chips = [25, 50, 100].map((n) => `<button type="button" data-chip="${n}" class="${n === 100 ? 'is-max' : ''}">${n === 100 ? 'MAX' : `${n}%`}</button>`).join('');
    const gate = trustGate([from, to]);
    return `<form class="trade-form" data-dex-form="swap" novalidate>
      ${gate.html}
      <div data-dex-risk>${swapRiskHtml(from, to)}</div>
      <div class="pay-stack">
        ${amountCard(t('dex.youPay'), 'pay', from, balanceOf(from), `<div class="pay-chips">${chips}</div>`, 'from', list)}
        <button type="button" class="flip-btn" data-swap-flip aria-label="${escapeHtml(t('dex.flip'))}">⇅</button>
        ${amountCard(t('dex.youReceive'), 'receive', to, balanceOf(to), '', 'to', list)}
      </div>
      <p class="dex-route" data-dex-quote></p>
      <div data-xahau-route></div>
      ${slipControlHtml()}
      <div class="trade-sum swap-sum-card" data-swap-sum>
        <div data-dex-fees></div>
      </div>
      <button type="button" class="dex-sign-main" data-sign-main ${swapRiskBlocked() || signing || mainSignBusy ? 'disabled' : ''}${mainSignBusy ? ' aria-busy="true"' : ''}>${escapeHtml(mainActionLabel('swap', side, code(base), mainSignBusy, t))}</button>
      ${custodyNote()}
      ${previewHtml()}
    </form>`;
  }

  /** Swap pills: the icon next to each select follows the selected token (change and flip). */
  function paintSwapIcons(form: HTMLFormElement, from: Asset, to: Asset): void {
    let changed = false;
    for (const [name, asset] of [['from', from], ['to', to]] as const) {
      const host = form.querySelector<HTMLElement>(`[data-swap-icon="${name}"]`);
      if (!host || host.dataset.iconKey === assetKey(asset)) continue;
      host.dataset.iconKey = assetKey(asset);
      host.innerHTML = assetIcon(asset);
      const codeEl = host.parentElement?.querySelector<HTMLElement>('[data-pick-code]');
      if (codeEl) codeEl.textContent = code(asset);
      changed = true;
    }
    if (changed) hydrateAssetIcons(form);
  }

  /* ---------------- Swap slippage: Auto from the pool, or the user's own % ---------------- */

  /** While the user types in the % field, the typed value (unclamped until blur). */
  let swapSlipTyping: number | null = null;

  function autoSwapSlipPct(form: HTMLFormElement | null): number {
    const pair = form?.dataset.dexForm === 'trade' ? { from: quote, to: base } : swapSelection(form);
    const { from, to } = pair;
    ensureRankPools(() => {
      if (readSwapSlipPref().mode !== 'auto') return;
      const live = body.querySelector<HTMLFormElement>('[data-dex-form="swap"]');
      if (live) paintSwapQuote(live);
      const trade = body.querySelector<HTMLFormElement>('[data-dex-form="trade"]');
      if (trade && orderType === 'market') updateEstimate();
    });
    return adaptiveSlippagePct(from, to, NATIVE[ledger], ledger === 'xrpl' ? cachedRankPools() : null);
  }

  /** One clean slippage row for Swap and Market: label on the left, editable [ % ] box on the right. */
  function slipControlHtml(): string {
    const pref = readSwapSlipPref();
    return `<div class="swap-slip" data-swap-slip-box>
      <div class="swap-slip-row"><span>${escapeHtml(t('dex.slippage'))}</span><label class="swap-slip-field"><input name="swapSlip" inputmode="decimal" autocomplete="off" enterkeyhint="done" aria-label="${escapeHtml(t('dex.slippage'))}" value="${pref.mode === 'custom' ? slipPctText(pref.pct) : ''}" /><span aria-hidden="true">%</span></label></div>
      <p class="swap-slip-warn" data-slip-warn role="status" hidden></p>
    </div>`;
  }

  /** Active Swap slippage in percent: Auto from in-memory pool data, or the custom choice. */
  function swapSlipPct(form: HTMLFormElement | null): number {
    if (swapSlipTyping != null) return clampSlippagePct(swapSlipTyping);
    const pref = readSwapSlipPref();
    if (pref.mode === 'custom') return pref.pct;
    return autoSwapSlipPct(form);
  }

  function paintSwapSlip(form: HTMLFormElement): void {
    const box = form.querySelector<HTMLElement>('[data-swap-slip-box]');
    if (!box) return;
    const pct = swapSlipPct(form);
    const input = box.querySelector<HTMLInputElement>('[name="swapSlip"]');
    if (input && document.activeElement !== input) input.value = slipPctText(pct);
    const warn = box.querySelector<HTMLElement>('[data-slip-warn]');
    if (warn) {
      const level = slippageWarning(pct);
      warn.hidden = level === 'none';
      warn.classList.toggle('is-strong', level === 'veryHigh');
      warn.textContent = level === 'veryHigh' ? t('dex.slipVeryHigh') : level === 'high' ? t('dex.slipHigh') : '';
    }
  }

  /** Repaints the live summary of a Swap or Market form after its slippage changed. */
  function repaintSlipForm(form: HTMLFormElement | null): void {
    if (!form) return;
    if (form.dataset.dexForm === 'trade') updateEstimate();
    else paintSwapQuote(form);
  }

  /** Sets the slippage (custom %) or switches back to Auto, then repaints the summary live. */
  function setSwapSlip(mode: 'auto' | 'custom', pct = NaN): void {
    swapSlipTyping = null;
    rememberSwapSlipPref(mode === 'auto' ? { mode: 'auto', pct: NaN } : { mode: 'custom', pct: clampSlippagePct(pct) });
    const form = body.querySelector<HTMLFormElement>('[data-dex-form="swap"], [data-dex-form="trade"]');
    if (!form) return;
    const input = form.querySelector<HTMLInputElement>('[name="swapSlip"]');
    if (input) input.value = slipPctText(swapSlipPct(form));
    repaintSlipForm(form);
  }

  function onSwapSlipInput(input: HTMLInputElement): void {
    const form = input.form;
    if (!form) return;
    const typed = parseSlippageInput(input.value);
    if (!input.value.trim()) {
      // Cleared field: back to Auto (adaptive from the pool).
      swapSlipTyping = null;
      rememberSwapSlipPref({ mode: 'auto', pct: NaN });
      repaintSlipForm(form);
      return;
    }
    if (typed == null || !(typed > 0)) {
      // Half-typed (e.g. "0,"): keep showing the last value's numbers, but do not store anything yet.
      swapSlipTyping = null;
      repaintSlipForm(form);
      return;
    }
    swapSlipTyping = typed;
    rememberSwapSlipPref({ mode: 'custom', pct: clampSlippagePct(typed) });
    repaintSlipForm(form);
  }

  function onSwapSlipBlur(input: HTMLInputElement): void {
    swapSlipTyping = null;
    const typed = parseSlippageInput(input.value);
    const form = input.form;
    // Leaving the field unchanged (e.g. just tapping it in Auto) keeps the current mode.
    const shown = slipPctText(swapSlipPct(form));
    if (!input.value.trim()) rememberSwapSlipPref({ mode: 'auto', pct: NaN });
    else if (typed != null && typed > 0 && slipPctText(clampSlippagePct(typed)) !== shown) rememberSwapSlipPref({ mode: 'custom', pct: clampSlippagePct(typed) });
    if (form) {
      input.value = slipPctText(swapSlipPct(form));
      repaintSlipForm(form);
    }
  }

  /**
   * Swap: both "Saldo" lines follow the tokens currently chosen in the selects (token change, flip, account refresh).
   * The "Płacisz" line is a tap-to-fill button while a balance is known, a plain line ("—") when not connected.
   */
  function paintSwapBalances(form: HTMLFormElement, from: Asset, to: Asset): void {
    const label = (b: number | null): string => `${t('dex.balance')}: ${b == null ? '—' : fmt(b)}`;
    const payEl = form.querySelector<HTMLElement>('[data-bal-side="pay"]');
    const payBal = balanceOf(from);
    if (payEl) {
      const wantButton = payBal != null;
      let el = payEl;
      if (wantButton !== (payEl instanceof HTMLButtonElement)) {
        el = document.createElement(wantButton ? 'button' : 'div');
        el.dataset.balSide = 'pay';
        if (wantButton) {
          (el as HTMLButtonElement).type = 'button';
          el.className = 'pay-bal pay-bal-btn';
          el.setAttribute('data-pay-bal', '');
        } else {
          el.className = 'pay-bal';
        }
        payEl.replaceWith(el);
      }
      const text = label(payBal);
      if (el.textContent !== text) el.textContent = text;
    }
    const recvEl = form.querySelector<HTMLElement>('[data-bal-side="receive"]');
    if (recvEl) {
      const text = label(balanceOf(to));
      if (recvEl.textContent !== text) recvEl.textContent = text;
    }
  }

  function xahauOracleRef(from: Asset, to: Asset, xRoute: NonNullable<ReturnType<typeof resolveXahauSwapRoute>>, pay: number) {
    const oracle = xahauDefiSnap?.oracle ?? null;
    if (!oracle) return null;
    const refRate = oracleCrossRate(oracle, code(from), code(to));
    if (refRate == null) return null;
    let eff: number | null = null;
    if (xRoute.active === 'amm') {
      eff = xRoute.ammUnitQuote?.effectiveOutPerIn ?? null;
    } else {
      const unit = bookUnitPrice(from, to);
      const payingQuote = assetKey(from) === assetKey(quote) && assetKey(to) === assetKey(base);
      const payingBase = assetKey(from) === assetKey(base) && assetKey(to) === assetKey(quote);
      if (unit != null && unit > 0 && (payingQuote || payingBase)) {
        const size = pay > 0 ? (payingBase ? pay : pay / unit) : 0;
        const fill = size > 0 && book ? estimateFill(book, payingBase ? 'sell' : 'buy', size) : null;
        const px = fill?.avgPrice && fill.avgPrice > 0 ? fill.avgPrice : unit;
        eff = payingQuote ? 1 / px : px;
      }
    }
    const sec = Math.max(0, Math.floor(Date.now() / 1000 - oracle.lastUpdateSec));
    const age = sec < 3600 ? t('xdefi.oracleMinAgo', { n: String(Math.max(1, Math.round(sec / 60))) }) : t('xdefi.oracleHAgo', { n: String(Math.round(sec / 3600)) });
    return { fromCode: code(from), toCode: code(to), refRate, devPct: oracleDeviationPct(eff, refRate), provider: oracle.provider || 'onexah', age, stale: oracle.stale };
  }

  function resolveXahauSwapRoute(from: Asset, to: Asset, pay: number, slipFrac: number) {
    if (ledger !== 'xahau') return null;
    const match = findProtocolXAmmPoolForPair(from, to);
    if (!match) return null;
    const poolView = xahauDefiSnap?.ammPools.find((p) => p.def.id === match.pool.id) ?? null;
    const m = swapMarketOf(from, to);
    ensureSwapMarketBook(m);
    const unit = m && !swapMarketIsChart(m) ? swapTouch(from, to) : bookUnitPrice(from, to);
    const payingQuote = m ? !m.payingBase : false;
    const payingBase = m ? m.payingBase : false;
    const bookUnitOut = unit != null && unit > 0 && (payingQuote || payingBase) ? (payingQuote ? 1 / unit : unit) : null;
    const bookDepth = pay > 0 ? hybridOut(from, to, pay) : null;
    const bookOut = bookDepth && bookDepth.amountOut > 0 ? bookDepth.amountOut : pay > 0 ? (bookUnitOut != null ? pay * bookUnitOut : null) : bookUnitOut;
    const ammUnitQuote = poolView?.state ? quoteProtocolXAmmSwap(poolView.state, match.direction, pay > 0 ? pay : 1, slipFrac) : null;
    const ammOut = ammUnitQuote ? ammUnitQuote.amountOut : null;
    const better: 'book' | 'amm' = ammOut != null && (bookOut == null || ammOut > bookOut) ? 'amm' : 'book';
    let active: 'book' | 'amm' = xahauSwapRoute === 'auto' ? better : xahauSwapRoute;
    // A manual "Arkusz DEX" pick with no book offers falls back to the pool instead of showing nothing.
    if (active === 'book' && bookOut == null && ammOut != null && !swapBookPending(m)) active = 'amm';
    return { match, poolView, ammQuote: pay > 0 ? ammUnitQuote : null, ammUnitQuote, bookOut, ammOut, better, active };
  }

  /** Per-pair AMM reserves for quotes. Loaded lazily in the background, only from Swap / Trade Market. */
  const quoteAmmCache = new Map<string, { at: number; pool: AmmPoolQuote | null }>();
  const quoteAmmFlight = new Set<string>();
  const QUOTE_AMM_TTL_MS = 20_000;

  function quoteAmmKey(): string {
    return ledger + ':' + assetKey(base) + ':' + assetKey(quote);
  }

  /** Fresh cached pool for the active pair: undefined = not loaded, null = no pool. */
  function quoteAmm(): AmmPoolQuote | null | undefined {
    if (ledger !== 'xrpl') return null;
    const hit = quoteAmmCache.get(quoteAmmKey());
    if (hit && Date.now() - hit.at < QUOTE_AMM_TTL_MS) return hit.pool;
    return undefined;
  }

  function ensureQuoteAmm(): void {
    if (ledger !== 'xrpl') return;
    if (!(tab === 'swap' || (tab === 'trade' && orderType === 'market'))) return;
    // Only while the DEX panel is actually on screen (not at chart start, token list or Activity/Konto).
    if (!visible) return;
    if (xappActive() && document.documentElement.dataset.xappTab !== 'trade') return;
    const key = quoteAmmKey();
    if (quoteAmm() !== undefined || quoteAmmFlight.has(key)) return;
    const net = getDexNetwork('xrpl');
    if (!net) return;
    // The default quote starts as RLUSD without an issuer until the pair resolves. Wait instead of throwing
    // ("Token RLUSD needs an issuer") and never cache a miss for an unresolved pair.
    const unresolved = (a: Asset) => !isNative(a, 'xrpl') && !a.issuer;
    if (unresolved(base) || unresolved(quote)) return;
    quoteAmmFlight.add(key);
    const spec = (a: Asset) => (isNative(a, 'xrpl') ? { currency: 'XRP' } : { currency: encodeXrplCurrency(a.currency), issuer: a.issuer });
    const b = base;
    const q = quote;
    void ledgerRpc<{ amm?: { amount?: LedgerAmount; amount2?: LedgerAmount; trading_fee?: number } }>(net, 'amm_info', { asset: spec(b), asset2: spec(q), ledger_index: 'validated' })
      .then((res) => {
        const x = amountValue(res.amm?.amount, 'XRP');
        const y = amountValue(res.amm?.amount2, 'XRP');
        let pool: AmmPoolQuote | null = null;
        if (res.amm && x && y && x.value > 0 && y.value > 0) {
          const flipped = decodeXrplCurrency(x.currency).toUpperCase() !== code(b).toUpperCase();
          // trading_fee is in 1/100000 units: 500 = 0.5 % = fraction 0.005.
          pool = { base: flipped ? y.value : x.value, quote: flipped ? x.value : y.value, fee: Number(res.amm.trading_fee ?? 0) / 100000 };
        }
        quoteAmmCache.set(key, { at: Date.now(), pool });
      })
      .catch(() => {
        quoteAmmCache.set(key, { at: Date.now(), pool: null });
      })
      .finally(() => {
        quoteAmmFlight.delete(key);
        if (key !== quoteAmmKey()) return;
        const swapForm = body.querySelector<HTMLFormElement>('[data-dex-form="swap"]');
        if (swapForm && tab === 'swap') paintSwapQuote(swapForm);
        if (tab === 'trade' && orderType === 'market') updateEstimate();
      });
  }

  /**
   * Swap can pick tokens other than the chart pair (XAH -> EVR while the chart shows XAH/USD).
   * Books of those markets load lazily, only while the Swap tab paints them.
   */
  const swapBookCache = new Map<string, { at: number; book: OrderBook | null }>();
  const swapBookFlight = new Set<string>();
  const SWAP_BOOK_TTL_MS = 15_000;

  function swapMarketOf(from: Asset, to: Asset): SwapMarket | null {
    return swapMarket(from, to, base, quote, NATIVE[ledger]);
  }

  function swapMarketIsChart(m: SwapMarket): boolean {
    return assetKey(m.base) === assetKey(base) && assetKey(m.quote) === assetKey(quote);
  }

  function swapMarketBook(m: SwapMarket | null): OrderBook | null {
    if (!m) return null;
    if (swapMarketIsChart(m)) return book;
    const hit = swapBookCache.get(marketId(ledger, m));
    return hit ? hit.book : null;
  }

  function ensureSwapMarketBook(m: SwapMarket | null): void {
    if (!m || swapMarketIsChart(m) || tab !== 'swap') return;
    const id = marketId(ledger, m);
    const hit = swapBookCache.get(id);
    if ((hit && Date.now() - hit.at < SWAP_BOOK_TTL_MS) || swapBookFlight.has(id)) return;
    swapBookFlight.add(id);
    void fetchOrderBook(ledger, m.base, m.quote, 60, true)
      .then((b) => {
        swapBookCache.set(id, { at: Date.now(), book: b });
      })
      .catch(() => {
        swapBookCache.set(id, { at: Date.now(), book: hit ? hit.book : null });
      })
      .finally(() => {
        swapBookFlight.delete(id);
        const live = body.querySelector<HTMLFormElement>('[data-dex-form="swap"]');
        if (live && tab === 'swap') paintSwapQuote(live);
      });
  }

  function swapBookPending(m: SwapMarket | null): boolean {
    if (!m || swapMarketIsChart(m)) return false;
    return !swapBookCache.has(marketId(ledger, m));
  }

  /** Expected output for paying pay of from to get to: book depth plus, on XRPL, the AMM. */
  function hybridOut(from: Asset, to: Asset, pay: number): HybridQuote | null {
    if (!(pay > 0)) return null;
    const m = swapMarketOf(from, to);
    if (!m) return null;
    const pool = swapMarketIsChart(m) ? quoteAmm() : null;
    return quoteHybrid(swapMarketBook(m), m.side, pay, pool === undefined ? null : pool);
  }

  /** Input of from needed to receive got of to. */
  function hybridIn(from: Asset, to: Asset, got: number): HybridQuote | null {
    if (!(got > 0)) return null;
    const m = swapMarketOf(from, to);
    if (!m) return null;
    const pool = swapMarketIsChart(m) ? quoteAmm() : null;
    return quoteHybridIn(swapMarketBook(m), m.side, got, pool === undefined ? null : pool);
  }

  /** Book touch (quote per base) for the Swap selection's own market. */
  function swapTouch(from: Asset, to: Asset): number | null {
    const m = swapMarketOf(from, to);
    return m ? marketTouch(swapMarketBook(m), m.side) : null;
  }

  /** Swap trust-line prompt follows the tokens actually picked in Swap (the picker can leave the chart pair). */
  function syncSwapTrustGate(form: HTMLFormElement, from: Asset, to: Asset): void {
    const gate = trustGate([from, to]);
    const existing = form.querySelector<HTMLElement>(':scope > .trust-need');
    if (!gate.html) {
      existing?.remove();
      return;
    }
    const key = missingTrust([from, to]);
    const want = key ? assetKey(key) : '';
    if (existing && existing.querySelector<HTMLElement>('[data-trust-add]')?.dataset.trustAdd === want) return;
    if (existing) existing.outerHTML = gate.html;
    else form.insertAdjacentHTML('afterbegin', gate.html);
  }

  function paintSwapQuote(form: HTMLFormElement): void {
    const { from, to } = swapSelection(form);
    paintSwapIcons(form, from, to);
    paintSwapBalances(form, from, to);
    syncSwapTrustGate(form, from, to);
    const payEl = form.querySelector<HTMLInputElement>('[name="pay"]');
    const receiveEl = form.querySelector<HTMLInputElement>('[name="receive"]');
    if (payEl) normalizeDecimalInput(payEl);
    if (receiveEl) normalizeDecimalInput(receiveEl);
    const pay = num(payEl);
    const swapM = swapMarketOf(from, to);
    ensureSwapMarketBook(swapM);
    const swapBook = swapMarketBook(swapM);
    const onChartPair = !swapM || swapMarketIsChart(swapM);
    const unit = onChartPair ? bookUnitPrice(from, to) : swapTouch(from, to);
    const payingQuote = swapM ? !swapM.payingBase : false;
    const payingBase = swapM ? swapM.payingBase : false;
    const mBase = swapM ? swapM.base : base;
    const mQuote = swapM ? swapM.quote : quote;
    const active = document.activeElement;
    ensureQuoteAmm();
    const clearStale = (): void => {
      // Never leave an older pair's amount (or the "0" placeholder looking like a quote) in Receive.
      if (receiveEl && active !== receiveEl && receiveEl.value !== '') receiveEl.value = '';
    };
    const poolReceipt = ledger === 'xahau' && (isXahauPoolReceipt(from) || isXahauPoolReceipt(to));
    const xRoute = resolveXahauSwapRoute(from, to, pay, swapSlipPct(form) / 100);
    const routeHost = form.querySelector<HTMLElement>('[data-xahau-route]');
    if (routeHost) {
      routeHost.innerHTML = xRoute
        ? renderXahauSwapRouteHtml({
            active: xRoute.active,
            better: xRoute.better,
            poolLabel: xRoute.match.pool.lpCode,
            toCode: code(to),
            bookOut: xRoute.bookOut,
            ammOut: xRoute.ammOut,
            hasPay: pay > 0,
            oracle: xahauOracleRef(from, to, xRoute, pay),
          })
        : '';
    }
    if (xRoute && !xahauDefiSnap && !xahauDefiFlight) {
      void loadXahauDefi().then(() => {
        const live = body.querySelector<HTMLFormElement>('[data-dex-form="swap"]');
        if (live) paintSwapQuote(live);
      });
    }
    if (xRoute && xRoute.active === 'amm') {
      if (receiveEl && active !== receiveEl) {
        if (xRoute.ammQuote && xRoute.ammQuote.amountOut > 0) receiveEl.value = formatAmountInput(xRoute.ammQuote.amountOut, 6);
        else if (!(pay > 0)) receiveEl.value = '';
      }
      const quoteEl = form.querySelector<HTMLElement>('[data-dex-quote]');
      if (quoteEl) {
        quoteEl.textContent = xRoute.ammUnitQuote
          ? t('xdefi.routeAmm') + ' (' + xRoute.match.pool.lpCode + '): 1 ' + code(from) + ' ≈ ' + fmt(xRoute.ammUnitQuote.effectiveOutPerIn, 6) + ' ' + code(to)
          : t('xdefi.routeAmm') + ' (' + xRoute.match.pool.lpCode + '): ' + t('dex.loading');
      }
      const line = (label: string, value: string) => '<div><span>' + escapeHtml(label) + '</span><strong>' + escapeHtml(value) + '</strong></div>';
      const rows: string[] = [];
      if (xRoute.ammUnitQuote) {
        rows.push(line(t('dex.rate'), '1 ' + code(from) + ' ≈ ' + fmt(xRoute.ammUnitQuote.effectiveOutPerIn, 6) + ' ' + code(to)));
        rows.push(line(t('xdefi.swapFee'), (xRoute.ammUnitQuote.feeBps / 100).toFixed(2) + '%'));
        rows.push(line(t('dex.impact'), (xRoute.ammQuote?.priceImpactPct ?? 0).toFixed(2) + '%'));
        rows.push(line(t('dex.minReceived'), xRoute.ammQuote && xRoute.ammQuote.minOut > 0 ? fmt(xRoute.ammQuote.minOut, 6) + ' ' + code(to) : '—'));
      }
      paintSwapSlip(form);
      const feesEl = form.querySelector<HTMLElement>('[data-dex-fees]');
      if (feesEl) feesEl.innerHTML = rows.join('');
      const button = form.querySelector<HTMLButtonElement>('[data-dex-swap]');
      if (button) button.disabled = swapRiskBlocked(form);
      const sign = body.querySelector<HTMLButtonElement>('[data-dex-sign]');
      if (sign && preview?.orderType !== 'other') sign.disabled = swapRiskBlocked(form) || !walletSession().address;
      paintSpendNote(form, from);
      return;
    }
    if (poolReceipt && payEl && receiveEl) {
      clearStale();
      if (active === receiveEl) receiveEl.value = '';
    } else if (payEl && receiveEl && (payingQuote || payingBase)) {
      if (active === receiveEl) {
        const got = num(receiveEl);
        const depth = hybridIn(from, to, got);
        const back = depth ? depth.amountIn : unit != null && unit > 0 ? (payingQuote ? got * unit : got / unit) : NaN;
        if (got > 0 && Number.isFinite(back) && back > 0) payEl.value = formatAmountInput(back, 8);
        else if (!(got > 0)) payEl.value = '';
      } else {
        const depth = hybridOut(from, to, pay);
        const out = depth ? depth.amountOut : unit != null && unit > 0 ? (payingQuote ? pay / unit : pay * unit) : NaN;
        if (pay > 0 && Number.isFinite(out) && out > 0) receiveEl.value = formatAmountInput(out, 8);
        else if (!(pay > 0)) receiveEl.value = '';
        else if (!(depth && depth.partial) && !swapBookPending(swapM)) clearStale();
      }
    }
    const quoteEl = form.querySelector<HTMLElement>('[data-dex-quote]');
    if (quoteEl && poolReceipt) {
      quoteEl.textContent = t('dex.poolReceipt');
    } else if (quoteEl && !onChartPair) {
      const bookWord = getLang() === 'pl' ? 'Cena z księgi' : 'Book price';
      quoteEl.textContent = unit != null ? bookWord + ': ' + fmt(unit, 8) + ' ' + code(mQuote) + ' / ' + code(mBase) : swapBook ? t('dex.emptyBook') : bookWord + ': ' + t('dex.loading');
    } else if (quoteEl) {
      const bookWord = getLang() === 'pl' ? 'Cena z księgi' : 'Book price';
      quoteEl.textContent = unit != null ? `${bookWord}: ${fmt(unit, 8)} ${code(quote)} / ${code(base)}` : book ? t('dex.emptyBook') : `${bookWord}: ${getLang() === 'pl' ? 'wczytywanie' : 'loading'}`;
    }
    // Rate and price impact only. Xaman shows the network fee in its own sign sheet.
    const line = (label: string, value: string) => `<div><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`;
    const rows: string[] = [];
    if (poolReceipt) {
      rows.push(line(t('dex.poolReceipt'), ''));
    } else if (pay > 0 && receiveEl && !(num(receiveEl) > 0) && active !== receiveEl) {
      rows.push(line(swapBookPending(swapM) ? t('dex.loading') : t('dex.noLiquidity'), ''));
    } else if (unit != null && unit > 0) {
      rows.push(line(t('dex.rate'), `1 ${code(mBase)} = ${fmt(unit, 8)} ${code(mQuote)}`));
      const size = pay > 0 && (payingQuote || payingBase) ? (payingBase ? pay : pay / unit) : 0;
      const fill = size > 0 && book ? estimateFill(book, payingBase ? 'sell' : 'buy', size) : null;
      const depthNow = hybridOut(from, to, pay);
      const impact = depthNow && depthNow.outPerIn > 0
        ? priceImpactPct(unit, payingBase ? depthNow.outPerIn : 1 / depthNow.outPerIn)
        : fill?.avgPrice && fill.avgPrice > 0 ? priceImpactPct(unit, fill.avgPrice) : 0;
      rows.push(line(t('dex.impact'), `${impact.toFixed(2)}%`));
      const got = num(receiveEl);
      const min = minimumReceived(got, swapSlipPct(form));
      rows.push(line(t('dex.minReceived'), min > 0 ? `${fmt(min)} ${code(to)}` : '—'));
      const depth = active === receiveEl ? null : hybridOut(from, to, pay);
      if (depth && depth.partial) rows.push(line(t('dex.lowLiquidity'), t('dex.partial', { n: fmt(depth.filledIn) + ' ' + code(from) })));
    }
    paintSwapSlip(form);
    const feesEl = form.querySelector<HTMLElement>('[data-dex-fees]');
    if (feesEl) feesEl.innerHTML = rows.join('');
    const button = form.querySelector<HTMLButtonElement>('[data-dex-swap]');
    if (button) button.disabled = swapRiskBlocked(form);
    const sign = body.querySelector<HTMLButtonElement>('[data-dex-sign]');
    if (sign && preview?.orderType !== 'other') sign.disabled = swapRiskBlocked(form) || !walletSession().address;
    paintSpendNote(form, from);
  }

  function refreshSwapRisk(form: HTMLFormElement): void {
    const { from, to } = swapSelection(form);
    const host = form.querySelector<HTMLElement>('[data-dex-risk]');
    if (host) host.innerHTML = swapRiskHtml(from, to);
    paintSwapQuote(form);
  }

  let ammSide: 'deposit' | 'withdraw' = 'deposit';
  let ammAssets: AmmAssetMode = 'both';

  function ammLp(): number {
    if (!amm || !account) return 0;
    return account.lines.find((l) => l.issuer === amm!.account && l.currency === amm!.lpCurrency)?.value ?? 0;
  }

  /** True when the account already has the LP token trust line of the open pool (even with 0 LP). */
  function ammHasLpLine(): boolean {
    if (!amm || !account) return false;
    return account.lines.some((l) => l.issuer === amm!.account && l.currency === amm!.lpCurrency);
  }

  /**
   * What AMM Deposit (Wpłać) may use. Token: the trust-line balance.
   * Native XRP / XAH: spendable minus a small margin, and minus the LP token trust line reserve
   * (0.2) until the account has that line, so Max always leaves enough to sign in Xaman.
   */
  function ammSpend(a: Asset): number {
    const spend = spendableOf(a) ?? 0;
    if (!isNative(a, ledger)) return spend;
    return ammDepositNativeMax(spend, ammHasLpLine(), account?.reserveInc ?? 0);
  }

  /** Deposit maximum for the current asset mode, per side. */
  function ammDepositMax(): { a: number; b: number } {
    if (!amm) return { a: 0, b: 0 };
    if (ammAssets === 'both') {
      const m = dualDepositMax(ammSpend(base), ammSpend(quote), amm.reserveA, amm.reserveB);
      return { a: floorForInput(floorAmount(m.a, isNative(base, ledger))), b: floorForInput(floorAmount(m.b, isNative(quote, ledger))) };
    }
    if (ammAssets === 'base') return { a: floorForInput(floorAmount(ammSpend(base), isNative(base, ledger))), b: 0 };
    return { a: 0, b: floorForInput(floorAmount(ammSpend(quote), isNative(quote, ledger))) };
  }

  function ammAssetCard(side: 'a' | 'b', asset: Asset, active: boolean): string {
    const bal = balanceOf(asset);
    const issuer = asset.issuer ? `<span class="amm-issuer dex-muted">${escapeHtml(short(asset.issuer))}</span>` : '';
    return `<div class="amm-card pay-card${active ? '' : ' is-dim'}" data-amm-card="${side}">
      <div class="pay-row"><input name="${side}" inputmode="decimal" autocomplete="off" placeholder="0.00" aria-label="${escapeHtml(code(asset))}"${active ? '' : ' disabled'} /><span class="token-pill">${tokenIcon(asset.currency, asset.issuer ?? '')}${escapeHtml(code(asset))}</span></div>
      <div class="amm-card-foot">${issuer}<span class="pay-bal">${escapeHtml(t('dex.balance'))}: ${bal == null ? '—' : fmt(bal)}</span></div>
    </div>`;
  }

  function ammSliderRow(kind: 'dep' | 'wd'): string {
    const quick = kind === 'dep'
      ? `<button type="button" class="amm-quick is-max" data-amm-max>${escapeHtml(t('amm.max'))}</button>`
      : `<span class="amm-quick-group">${[25, 50, 100].map((n) => `<button type="button" class="amm-quick${n === 100 ? ' is-max' : ''}" data-lp-pct="${n}">${n}%</button>`).join('')}</span>`;
    return `<div class="amm-slider-row">
      <div class="amm-slider-head"><span><span data-amm-pct-label>0</span>%</span>${quick}</div>
      <input type="range" min="0" max="100" step="1" value="0" class="amm-slider" name="pct" data-amm-slider="${kind}" aria-label="%" />
    </div>`;
  }

  function ammPoolCard(): string {
    if (!amm) return '';
    const price = amm.reserveA > 0 ? amm.reserveB / amm.reserveA : 0;
    const lp = ammLp();
    const share = amm.lpSupply > 0 ? lp / amm.lpSupply : 0;
    const ib = assetIcon(base);
    const iq = assetIcon(quote);
    return `<section class="amm-pool-card" aria-label="${escapeHtml(t('dex.pool'))}">
      <div class="amm-pool-card-head"><span class="amm-icons">${ib}${iq}</span><strong>${escapeHtml(code(base))} / ${escapeHtml(code(quote))}</strong></div>
      <dl class="dex-dl">
        <dt>${escapeHtml(t('dex.pool'))}</dt><dd><span class="tok-amt">${ib}${fmt(amm.reserveA)} ${escapeHtml(code(base))}</span> + <span class="tok-amt">${iq}${fmt(amm.reserveB)} ${escapeHtml(code(quote))}</span></dd>
        <dt>${escapeHtml(t('dex.price'))}</dt><dd><span class="tok-amt">${iq}${fmt(price)} ${escapeHtml(code(quote))}</span> / ${escapeHtml(code(base))}</dd>
        <dt>${escapeHtml(t('dex.fee'))}</dt><dd>${amm.fee.toFixed(3)}%</dd>
        <dt>LP</dt><dd><span class="tok-amt"><span class="amm-icons">${ib}${iq}</span>${fmt(lp)} (${(share * 100).toFixed(4)}%)</span></dd>
      </dl>
    </section>`;
  }

  function ammHtml(): string {
    if (ledger === 'xahau') {
      xahauDefiUi.connected = Boolean(walletSession().address);
      return renderXahauDefiHtml(xahauDefiSnap, xahauDefiUi);
    }
    if (ledger !== 'xrpl') return `<p class="dex-muted">${escapeHtml(t('dex.noAmmXahau'))}</p>`;
    if (!amm && !ammErr) return `<p class="dex-muted">${escapeHtml(t('dex.loading'))}</p>`;
    if (!amm) return `<p class="dex-muted">${escapeHtml(ammErr)}</p>`;
    const tab = (id: 'deposit' | 'withdraw', label: string) => `<button type="button" role="tab" data-amm-side="${id}" class="${ammSide === id ? 'is-on' : ''}" aria-selected="${ammSide === id ? 'true' : 'false'}">${escapeHtml(label)}</button>`;
    const head = `<div class="amm-mode-tabs" role="tablist">${tab('deposit', t('dex.deposit'))}${tab('withdraw', t('dex.withdraw'))}</div>`;
    let form = '';
    if (ammSide === 'deposit') {
      const gate = trustGate(ammAssets === 'both' ? [base, quote] : [ammAssets === 'base' ? base : quote]);
      const pill = (id: AmmAssetMode, icons: string, label: string) => `<button type="button" role="tab" data-amm-assets="${id}" class="${ammAssets === id ? 'is-on' : ''}" aria-selected="${ammAssets === id ? 'true' : 'false'}" aria-label="${escapeHtml(label)}">${icons}<span>${escapeHtml(label)}</span></button>`;
      const ib = tokenIcon(base.currency, base.issuer ?? '');
      const iq = tokenIcon(quote.currency, quote.issuer ?? '');
      const both = `${code(base)} / ${code(quote)}`;
      form = `<form class="amm-form" data-dex-form="amm-deposit" novalidate>
      ${gate.html}
      <div class="amm-asset-tabs" role="tablist">
        ${pill('both', `<span class="amm-icons">${ib}${iq}</span>`, both)}
        ${pill('base', `<span class="amm-icons">${ib}</span>`, code(base))}
        ${pill('quote', `<span class="amm-icons">${iq}</span>`, code(quote))}
      </div>
      ${ammSliderRow('dep')}
      <div class="amm-cards">
        ${ammAssetCard('a', base, ammAssets !== 'quote')}
        ${ammAssetCard('b', quote, ammAssets !== 'base')}
      </div>
      <p class="amm-note dex-muted">${escapeHtml(t('dex.ammNote'))}${ammAssets === 'both' ? '' : ` ${escapeHtml(t('amm.singleFee'))}`} ${escapeHtml(t('xapp.feeLine'))}</p>
      <button type="submit" class="dex-sign-main amm-go" data-amm-go ${signing ? 'disabled' : ''}>${escapeHtml(t('xapp.deposit'))}</button>
      ${previewHtml()}
    </form>`;
    } else {
      const lp = ammLp();
      const share = amm.lpSupply > 0 ? lp / amm.lpSupply : 0;
      form = `<form class="amm-form" data-dex-form="amm-withdraw" novalidate>
      ${ammSliderRow('wd')}
      <div class="amm-cards">
        <div class="amm-card pay-card" data-amm-card="lp">
          <div class="pay-row"><input name="lp" inputmode="decimal" autocomplete="off" placeholder="0.00" aria-label="LP" /><span class="token-pill amm-lp-pill"><span class="amm-icons">${assetIcon(base)}${assetIcon(quote)}</span>LP</span></div>
          <div class="amm-card-foot"><span class="dex-muted">${escapeHtml(t('amm.share'))}: ${(share * 100).toFixed(4)}%</span><span class="pay-bal">${escapeHtml(t('amm.lpBalance'))}: ${fmt(lp)}</span></div>
        </div>
        <div class="amm-card pay-card amm-receive" data-amm-card="receive">
          <div class="amm-receive-label dex-muted">${escapeHtml(t('amm.receive'))}</div>
          <div class="amm-receive-row"><span class="token-pill">${tokenIcon(base.currency, base.issuer ?? '')}${escapeHtml(code(base))}</span><strong data-amm-recv="a">0</strong></div>
          <div class="amm-receive-row"><span class="token-pill">${tokenIcon(quote.currency, quote.issuer ?? '')}${escapeHtml(code(quote))}</span><strong data-amm-recv="b">0</strong></div>
        </div>
      </div>
      <p class="amm-note dex-muted">${escapeHtml(t('amm.withdrawNote'))} ${escapeHtml(t('xapp.feeLine'))}</p>
      <button type="submit" class="dex-sign-main amm-go" ${signing ? 'disabled' : ''}>${escapeHtml(t('xapp.withdraw'))}</button>
      ${previewHtml()}
    </form>`;
    }
    return `<div class="amm-panel">${head}${form}${ammPoolCard()}</div>`;
  }

  /** Repaint slider fill, percent label and (withdraw) the estimated payout without re-rendering the form. */
  function paintAmmLive(form: HTMLFormElement): void {
    const kind = form.dataset.dexForm;
    const slider = form.querySelector<HTMLInputElement>('[data-amm-slider]');
    let pct = 0;
    if (kind === 'amm-deposit') {
      const max = ammDepositMax();
      const a = num(form.querySelector('[name="a"]'));
      const b = num(form.querySelector('[name="b"]'));
      pct = ammAssets === 'quote' ? pctOf(b, max.b) : pctOf(a, max.a);
    } else if (kind === 'amm-withdraw' && amm) {
      const lp = num(form.querySelector('[name="lp"]'));
      const held = lpHeld();
      pct = pctOf(lp, held);
      const eff = form.dataset.withdrawAll === '1' ? held : lp;
      const est = withdrawEstimate(eff, amm.lpSupply, amm.reserveA, amm.reserveB);
      const ra = form.querySelector<HTMLElement>('[data-amm-recv="a"]');
      const rb = form.querySelector<HTMLElement>('[data-amm-recv="b"]');
      if (ra) ra.textContent = fmt(est.a);
      if (rb) rb.textContent = fmt(est.b);
    }
    if (slider && document.activeElement !== slider) slider.value = String(pct);
    if (slider) slider.style.setProperty('--amm-fill', `${slider.value}%`);
    const label = form.querySelector<HTMLElement>('[data-amm-pct-label]');
    if (label && slider) label.textContent = slider.value;
  }

  function applyAmmDepositPct(form: HTMLFormElement, pct: number): void {
    const max = ammDepositMax();
    const aEl = form.querySelector<HTMLInputElement>('[name="a"]');
    const bEl = form.querySelector<HTMLInputElement>('[name="b"]');
    const f = Math.max(0, Math.min(100, pct)) / 100;
    const put = (el: HTMLInputElement | null, v: number): void => {
      if (el && !el.disabled) el.value = v > 0 ? formatAmountInput(v, 8) : '';
    };
    if (ammAssets !== 'quote') put(aEl, floorForInput(floorAmount(max.a * f, isNative(base, ledger))));
    if (ammAssets !== 'base') put(bEl, floorForInput(floorAmount(max.b * f, isNative(quote, ledger))));
  }

  function applyAmmWithdrawPct(form: HTMLFormElement, pct: number): void {
    const input = form.querySelector<HTMLInputElement>('[name="lp"]');
    if (!input) return;
    const held = lpHeld();
    input.value = pct > 0 ? formatAmountInput((held * pct) / 100, 8) : '';
    if (pct >= 100 && held > 0) form.dataset.withdrawAll = '1';
    else delete form.dataset.withdrawAll;
  }

  let historyHtml = '';
  let liveOffers: OpenOffer[] = [];
  let offersLoaded = false;
  let offersErr = '';
  let tokenPrices = new Map<string, number | null>();
  let pricesReady = false;
  const priceMemory = new Map<string, { px: number; at: number }>();
  const PRICE_MEMORY_MS = 60_000;
  let priceSeq = 0;
  let pricedAddr = '';
  let pnlPending = false;

  const ACCT_TABS: { id: AcctTab; key: string; icon: string }[] = [
    { id: 'tokens', key: 'acct.tokens', icon: '<circle cx="8" cy="8" r="5"/>' },
    { id: 'pnl', key: 'acct.pnl', icon: '<path d="M2 12l4-4 3 3 5-6"/>' },
    { id: 'pools', key: 'acct.pools', icon: '<path d="M3 11c2-4 8-4 10 0M3 8c2-4 8-4 10 0"/>' },
    { id: 'orders', key: 'acct.orders', icon: '<path d="M3 4h10M3 8h10M3 12h6"/>' },
    { id: 'history', key: 'acct.history', icon: '<circle cx="8" cy="8" r="5"/><path d="M8 5v3l2 2"/>' },
  ];

  function acctPills(): string {
    const buttons = ACCT_TABS.map((item) => {
      const on = item.id === acctTab;
      return `<button type="button" role="tab" data-acct="${item.id}" class="${on ? 'is-on' : ''}" aria-selected="${on ? 'true' : 'false'}"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6">${item.icon}</svg><span>${escapeHtml(t(item.key))}</span></button>`;
    }).join('');
    return `<div class="acct-pills" role="tablist">${buttons}</div>`;
  }

  function chartTokenPrice(name: string, issuer?: string): number | null {
    if (!book) return null;
    const s = spread(book);
    const mid = s.bid != null && s.ask != null ? (s.bid + s.ask) / 2 : (s.ask ?? s.bid);
    if (mid == null || !(mid > 0)) return null;
    if (code(base) === name && (!issuer || base.issuer === issuer) && isNative(quote, ledger)) return mid;
    if (code(quote) === name && quote.issuer === issuer && isNative(base, ledger)) return 1 / mid;
    return null;
  }

  /** XRP per token. Undefined means the book has not been read yet. */
  function priceOf(currency: string, issuer = ''): number | null | undefined {
    const name = decodeXrplCurrency(currency);
    if (name === NATIVE[ledger]) return 1;
    const key = `${name}.${issuer}`;
    if (tokenPrices.has(key)) {
      const px = tokenPrices.get(key);
      return px != null && px > 0 ? px : null;
    }
    if (!pricesReady) {
      const chart = chartTokenPrice(name, issuer);
      if (chart != null) return chart;
      return undefined;
    }
    return null;
  }

  function asOrder(offer: OpenOffer): OrderOffer {
    return {
      seq: offer.seq,
      gives: { currency: offer.gets.currency, issuer: offer.gets.issuer ?? '', value: offer.gets.value },
      receives: { currency: offer.pays.currency, issuer: offer.pays.issuer ?? '', value: offer.pays.value },
    };
  }

  let sidePnl: { ledger: LedgerId; address: string; txs: ParsedWalletTx[]; report: PnlReport | null } | null = null;
  let sideSeq = 0;

  function unit(): string {
    return NATIVE[ledger];
  }

  function activeReport(): PnlReport | null {
    const addr = watchAddress();
    if (ledger === 'xrpl') {
      const report = latestPnlReport();
      return report && report.address === addr ? report : null;
    }
    return sidePnl && sidePnl.ledger === ledger && sidePnl.address === addr ? sidePnl.report : null;
  }

  function requestPnl(addr: string): void {
    if (ledger !== 'xrpl' || !CLASSIC_ADDRESS_RE.test(addr)) {
      pnlPending = false;
      if (ledger === 'xahau') void loadSidePnl(addr);
      return;
    }
    const report = latestPnlReport();
    if (report && report.address === addr && report.historyComplete && report.settled) {
      pnlPending = false;
      return;
    }
    pnlPending = true;
    ensureWalletPnl(addr);
  }

  function costLots(report: PnlReport): CostLot[] {
    return report.tokens.map((token) => ({
      currency: token.currency,
      issuer: token.issuer,
      basisQty: token.basisQty,
      basisPerUnit: token.basisPerUnit,
      giftQty: token.giftQty,
    }));
  }

  function trustBalances(): { currency: string; issuer: string; qty: number }[] {
    if (!account) return [];
    return account.lines.filter((line) => line.value > 1e-12).map((line) => ({
      currency: decodeXrplCurrency(line.currency),
      issuer: line.issuer ?? '',
      qty: line.value,
    }));
  }

  function limitSells(): LimitSell[] {
    return liveOffers.map((offer) => ({
      gives: { currency: decodeXrplCurrency(offer.gets.currency), issuer: offer.gets.issuer ?? '', value: offer.gets.value },
      receives: { currency: decodeXrplCurrency(offer.pays.currency), issuer: offer.pays.issuer ?? '', value: offer.pays.value },
    }));
  }

  function markPrice(currency: string, issuer: string): number | null {
    const px = priceOf(currency, issuer);
    return typeof px === 'number' ? px : null;
  }

  function accountFigures(): { realized: number | null; unrealized: number | null; potential: number | null } {
    const report = activeReport();
    const addr = watchAddress();
    if (!report || report.address !== addr || !report.historyComplete || !report.settled) return { realized: null, unrealized: null, potential: null };
    if (!account || !pricesReady) return { realized: report.realizedXrp, unrealized: null, potential: null };
    const lots = costLots(report);
    const balances = trustBalances();
    const unrealized = unrealizedFromHoldings({ balances, lots, priceOf: markPrice });
    if (!offersLoaded) return { realized: report.realizedXrp, unrealized, potential: null };
    const orders = limitSellProfit({ native: NATIVE[ledger], offers: limitSells(), balances, lots, priceOf: markPrice });
    return { realized: report.realizedXrp, unrealized, potential: orders.profit };
  }

  function signedXrp(n: number | null): { text: string; cls: string } {
    const waiting = pnlPending || (ledger === 'xahau' && !activeReport());
    if (n == null) return { text: waiting ? t('dex.loading') : '—', cls: '' };
    return { text: `${n >= 0 ? '+' : ''}${fmt(n)} ${unit()}`, cls: n >= 0 ? 'up' : 'down' };
  }

  function portfolioXrp(): { value: number | null; unpriced: string[] } {
    if (!account || !pricesReady) return { value: null, unpriced: [] };
    let value = spendableNative(account.native, account.reserve);
    const unpriced: string[] = [];
    const defi = ledger === 'xahau' && xahauDefiSnap && xahauDefiSnap.userAccount === watchAddress()
      ? computeXahauDefiPortfolio(xahauDefiSnap)
      : null;
    const covered = new Set(defi?.coveredTokenKeys ?? []);
    for (const line of account.lines) {
      if (!(line.value > 1e-12)) continue;
      const name = decodeXrplCurrency(line.currency);
      if (covered.has(name.toUpperCase() + '.' + (line.issuer ?? ''))) continue;
      const px = priceOf(name, line.issuer ?? '');
      if (px == null || !Number.isFinite(px) || px < 0) {
        unpriced.push(name);
        continue;
      }
      value += line.value * px;
    }
    if (defi) value += defi.totalValueXah;
    unpriced.sort((a, b) => a.localeCompare(b));
    return { value, unpriced };
  }

  function sideBalances(): { currency: string; issuer: string; qty: number }[] {
    if (!account) return [];
    const rows: { currency: string; issuer: string; qty: number }[] = [];
    for (const line of account.lines) {
      if (!(line.value > 1e-12)) continue;
      rows.push({ currency: decodeXrplCurrency(line.currency), issuer: line.issuer ?? '', qty: line.value });
    }
    return rows;
  }

  function sideMarks(): Record<string, number> {
    const marks: Record<string, number> = {};
    for (const [key, px] of tokenPrices) if (px != null && px > 0) marks[key] = px;
    return marks;
  }

  async function loadSidePnl(addr: string): Promise<void> {
    if (ledger !== 'xahau' || !CLASSIC_ADDRESS_RE.test(addr)) return;
    const seq = ++sideSeq;
    const net = getDexNetwork('xahau');
    if (!net) return;
    const txs: ParsedWalletTx[] = [];
    let marker: unknown;
    let incomplete = false;
    try {
      for (let page = 0; page < 40; page++) {
        if (seq !== sideSeq || ledger !== 'xahau') return;
        const params: Record<string, unknown> = { account: addr, limit: 200, binary: false, forward: false };
        if (marker) params.marker = marker;
        const res = await ledgerRpc<{ transactions?: unknown[]; marker?: unknown }>(net, 'account_tx', params);
        for (const raw of res.transactions ?? []) {
          const parsed = parseWalletTx(raw, addr);
          if (parsed) txs.push(parsed);
        }
        if (!res.marker) break;
        marker = res.marker;
        if (page === 39) incomplete = true;
      }
    } catch {
      if (seq === sideSeq) sidePnl = { ledger: 'xahau', address: addr, txs: [], report: null };
      return;
    }
    if (seq !== sideSeq) return;
    sidePnl = {
      ledger: 'xahau',
      address: addr,
      txs,
      report: computePnl({ address: addr, txs, marks: sideMarks(), balances: sideBalances(), historyComplete: !incomplete, settled: false }),
    };
    if (tab === 'account' && ledger === 'xahau') {
      const top = body.scrollTop;
      render();
      body.scrollTop = top;
    }
  }

  function tokenIcon(token: string, issuer: string): string {
    const label = issuer ? decodeXrplCurrency(token) : NATIVE[ledger];
    return assetIconHtml('dex', ledgerTokenIconId(ledger, token, issuer || null), label);
  }

  function assetIcon(asset: Asset): string {
    return tokenIcon(asset.currency, isNative(asset, ledger) ? '' : asset.issuer ?? '');
  }

  /** Icons of the assets a transaction preview touches (pair tokens, deduped). */
  function previewIcons(): string {
    const seen = new Set<string>();
    const list = (preview?.watch ?? [base, quote]).filter((a) => {
      const key = isNative(a, ledger) ? NATIVE[ledger] : assetKey(a);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return list.length ? `<span class="amm-icons">${list.slice(0, 2).map(assetIcon).join('')}</span>` : '';
  }

  function groupSummary(group: OrderGroup): string {
    const bits = [t('acct.orderCount', { n: group.orders.length })];
    if (group.sellAmount > 0) bits.push(`${t('dex.sell')} ${fmt(group.sellAmount)}`);
    if (group.buyAmount > 0) bits.push(`${t('dex.buy')} ${fmt(group.buyAmount)}`);
    for (const item of group.totals) bits.push(`${fmt(item.value)} ${item.currency}`);
    if (group.unpriced > 0) bits.push(t('acct.unpricedCount', { n: group.unpriced }));
    return bits.join(' · ');
  }

  function orderFields(order: PricedOrder): { side: string; amount: string; price: string; total: string; receive: string; dist: string; distCls: string } {
    const dist = order.distancePct == null ? '—' : formatDistancePct(order.distancePct);
    const receive = order.side === 'buy'
      ? `${fmt(order.amount)} ${order.token}`
      : `${fmt(order.counterTotal)} ${order.counter}`;
    return {
      side: t(order.side === 'buy' ? 'dex.buy' : 'dex.sell'),
      amount: `${fmt(order.amount)} ${order.token}`,
      price: `${fmt(order.counterPrice, 8)} ${order.counter}`,
      total: `${fmt(order.counterTotal)} ${order.counter}`,
      receive,
      dist,
      distCls: order.distancePct == null ? '' : order.distancePct >= 0 ? 'is-up' : 'is-down',
    };
  }

  function receiveHtml(order: PricedOrder): string {
    const f = orderFields(order);
    return `<div class="ord-get"><span>${escapeHtml(t('acct.youGet'))}</span><b>${escapeHtml(f.receive)}</b></div>`;
  }

  /** One sentence for the OfferCancel preview, with the amounts as the offer card shows them. */
  function cancelPreviewSentence(seq: number): string {
    const offer = liveOffers.find((o) => o.seq === seq);
    const summary = offer
      ? cancelOfferSummary(asOrder(offer), (currency, issuer) => {
          const px = priceOf(currency, issuer);
          return typeof px === 'number' ? px : null;
        }, NATIVE[ledger])
      : null;
    if (!summary) return t('dex.signCancelSeq', { n: String(seq) });
    return t(summary.side === 'buy' ? 'dex.signCancelBuy' : 'dex.signCancelSell', {
      amount: fmt(summary.amount),
      token: summary.token,
      total: fmt(summary.total),
      counter: summary.counter,
    });
  }

  function cancelBtn(seq: number): string {
    return `<button type="button" class="dex-mini" data-cancel="${seq}">${escapeHtml(t('dex.cancel'))}</button>`;
  }

  function orderTableRow(order: PricedOrder): string {
    const f = orderFields(order);
    return `<div class="ord-tr" role="row">
      <span class="ord-side is-${order.side}" role="cell">${escapeHtml(f.side)}</span>
      ${receiveHtml(order)}
      <span role="cell">${escapeHtml(f.amount)}</span>
      <span role="cell">${escapeHtml(f.price)}</span>
      <span role="cell">${escapeHtml(f.total)}</span>
      <span class="ord-dist ${f.distCls}" role="cell" title="${escapeHtml(t('acct.vsMarket'))}">${escapeHtml(f.dist)}</span>
      <span role="cell">${cancelBtn(order.seq)}</span>
    </div>`;
  }

  function groupHead(group: OrderGroup): string {
    return `<header class="ord-head">
      ${tokenIcon(group.token, group.issuer)}
      <div>
        <strong>${escapeHtml(group.token)}</strong>
        <span class="dex-muted">${escapeHtml(group.issuer ? short(group.issuer) : '')}</span>
        <p>${escapeHtml(groupSummary(group))}</p>
      </div>
    </header>`;
  }

  function ordersSection(): string {
    if (offersErr) return `<p class="dex-warn">${escapeHtml(offersErr)}</p>`;
    if (!offersLoaded) return `<p class="dex-muted">${escapeHtml(t('dex.loading'))}</p>`;
    if (!liveOffers.length) return `<p class="dex-muted">${escapeHtml(t('dex.none'))}</p>`;
    const native = NATIVE[ledger];
    const groups = groupOrders(liveOffers.map(asOrder), (currency, issuer) => {
      const px = priceOf(currency, issuer);
      return typeof px === 'number' ? px : null;
    }, native);
    const bodyHtml = groups.map((group) => `<section class="ord-sheet">
          ${groupHead(group)}
          <div class="ord-table" role="table">
            <div class="ord-tr ord-th" role="row">
              <span role="columnheader"></span>
              <span role="columnheader">${escapeHtml(t('acct.youGet'))}</span>
              <span role="columnheader">${escapeHtml(t('dex.size'))}</span>
              <span role="columnheader">${escapeHtml(t('dex.price'))}</span>
              <span role="columnheader">${escapeHtml(t('dex.total'))}</span>
              <span role="columnheader">${escapeHtml(t('acct.vsMarket'))}</span>
              <span></span>
            </div>
            ${group.orders.map(orderTableRow).join('')}
          </div>
        </section>`).join('');
    return `<div class="ord-groups" data-ord-layout="table">${bodyHtml}</div>`;
  }

  async function loadTokenPrices(seq: number): Promise<boolean> {
    const net = getDexNetwork(ledger);
    if (!net || !account) return false;
    const specs = new Map<string, { currency: string; issuer: string }>();
    const add = (currency: string, issuer?: string): void => {
      const name = decodeXrplCurrency(currency);
      if (!issuer || name === NATIVE[ledger]) return;
      const key = `${name}.${issuer}`;
      if (!specs.has(key)) specs.set(key, { currency: name, issuer });
    };
    for (const line of account.lines) add(line.currency, line.issuer);
    for (const offer of liveOffers) {
      add(offer.gets.currency, offer.gets.issuer);
      add(offer.pays.currency, offer.pays.issuer);
    }
    const native = NATIVE[ledger];
    const xrp = { currency: native };
    const list = [...specs.values()];
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const showPrice = (key: string, px: number | null): void => {
      if (seq !== priceSeq) return;
      tokenPrices.set(key, px != null && px > 0 ? px : null);
      if (tab !== 'account') return;
      const top = body.scrollTop;
      render();
      body.scrollTop = top;
    };
    type BookOffer = Parameters<typeof xrpPerTokenFromOffers>[0][number];
    const bookTouch = async (base: { currency: string; issuer: string }, quote: { currency: string }, code: string, quoteCode: string): Promise<{ bid: number | null; ask: number | null }> => {
      const [payQuote, payBase] = await Promise.all([
        ledgerRpc<{ offers?: BookOffer[] }>(net, 'book_offers', {
          taker_gets: base,
          taker_pays: quote,
          limit: 20,
          ledger_index: 'validated',
        }),
        ledgerRpc<{ offers?: BookOffer[] }>(net, 'book_offers', {
          taker_gets: quote,
          taker_pays: base,
          limit: 20,
          ledger_index: 'validated',
        }),
      ]);
      return bookTouchFromOffers(payQuote.offers ?? [], payBase.offers ?? [], code, quoteCode);
    };
    const spot = (info: Record<string, unknown>, code: string, quoteCode: string): { px: number | null; amm: string | null } => {
      const snap = parseAmmInfo(info, native);
      const amm = (info.amm as { account?: string } | undefined)?.account ?? null;
      if (!snap) return { px: null, amm };
      const aName = decodeXrplCurrency(snap.amount.currency);
      const bName = decodeXrplCurrency(snap.amount2.currency);
      if (bName === quoteCode && aName === code && snap.amount.value > 0) return { px: snap.amount2.value / snap.amount.value, amm };
      if (aName === quoteCode && bName === code && snap.amount2.value > 0) return { px: snap.amount.value / snap.amount2.value, amm };
      return { px: null, amm };
    };
    const lastTrade = async (amm: string, quoteIsNative: boolean): Promise<number | null> => {
      if (!quoteIsNative) return null;
      const hist = await ledgerRpc<{ transactions?: unknown[] }>(net, 'account_tx', {
        account: amm,
        limit: 20,
        forward: false,
      });
      const trades = tradesFromAccountTx(hist.transactions ?? [], amm, native);
      const last = trades.length ? trades[trades.length - 1] : null;
      return last && last.price > 0 ? 1 / last.price : null;
    };
    const against = async (base: { currency: string; issuer: string }, quote: { currency: string; issuer?: string }, code: string, quoteCode: string, quoteIsNative: boolean): Promise<number | null> => {
      let bookFailed = false;
      let touch: { bid: number | null; ask: number | null } = { bid: null, ask: null };
      try {
        touch = await bookTouch(base, quote, code, quoteCode);
      } catch {
        bookFailed = true;
      }
      const wide = touch.bid != null && touch.ask != null && touch.ask / touch.bid > WIDE_SPREAD;
      if (!wide) {
        const mid = markFromTouch(touch, null);
        if (mid != null) return mid;
      }
      try {
        const info = await ledgerRpc<Record<string, unknown>>(net, 'amm_info', {
          asset: base,
          asset2: quote.issuer ? quote : { currency: quote.currency },
          ledger_index: 'validated',
        });
        const found = spot(info, code, quoteCode);
        // A wide book is marked at the AMM price, kept between bid and ask.
        if (wide) return markFromTouch(touch, found.px);
        if (found.px != null && found.px > 0) return found.px;
        if (found.amm) {
          const traded = await lastTrade(found.amm, quoteIsNative);
          if (traded != null) return traded;
        }
      } catch (err) {
        if (wide) return markFromTouch(touch, null);
        if (bookFailed) throw err;
        return null;
      }
      return wide ? markFromTouch(touch, null) : null;
    };
    const rlusd = { currency: encodeXrplCurrency('RLUSD'), issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De' };
    let rlusdXrp: number | null = null;
    const rlusdInXrp = async (): Promise<number | null> => {
      if (rlusdXrp != null) return rlusdXrp;
      rlusdXrp = await against(rlusd, xrp, 'RLUSD', native, true);
      return rlusdXrp;
    };
    const routed = async (iou: { currency: string; issuer: string }): Promise<number | null> => {
      const addr = watchAddress();
      if (!CLASSIC_ADDRESS_RE.test(addr)) return null;
      const found = await ledgerRpc<{ alternatives?: Array<{ source_amount?: string | { value?: string } }> }>(net, 'ripple_path_find', {
        source_account: addr,
        destination_account: addr,
        destination_amount: { currency: iou.currency, issuer: iou.issuer, value: '1' },
        source_currencies: [{ currency: native }],
        ledger_index: 'validated',
      });
      const raw = found.alternatives?.[0]?.source_amount;
      if (raw == null) return null;
      const drops = typeof raw === 'string' ? Number(raw) : Number(raw.value);
      return Number.isFinite(drops) && drops > 0 ? drops / 1_000_000 : null;
    };
    // One request to the Worker prices most tokens at once (book, AMM, bridge route; shared and cached there).
    // Whatever it could not price falls through to the per-token path below, exactly as before.
    const wire = (spec: { currency: string; issuer: string }) => ({ currency: encodeXrplCurrency(spec.currency), issuer: spec.issuer });
    const needsPrice = (spec: { currency: string; issuer: string }): boolean => {
      const known = priceMemory.get(`${ledger}:${spec.currency}.${spec.issuer}`);
      return !(known && Date.now() - known.at < PRICE_MEMORY_MS);
    };
    const fromServer = await fetchServerPrices(getStocksProxyUrl(), ledger, list.filter(needsPrice).map(wire));
    if (seq !== priceSeq) return false;
    let serverShown = false;
    for (const spec of list) {
      const px = fromServer.get(serverPriceKey(wire(spec)));
      if (typeof px !== 'number') continue;
      const key = `${spec.currency}.${spec.issuer}`;
      priceMemory.set(`${ledger}:${key}`, { px, at: Date.now() });
      tokenPrices.set(key, px);
      serverShown = true;
    }
    if (serverShown && tab === 'account') {
      const top = body.scrollTop;
      render();
      body.scrollTop = top;
    }
    let blocked = false;
    for (const spec of list) {
      if (seq !== priceSeq) return false;
      const key = `${spec.currency}.${spec.issuer}`;
      const memKey = `${ledger}:${key}`;
      // Already shown from the server's answer above (no second render per token).
      if (typeof fromServer.get(serverPriceKey(wire(spec))) === 'number') continue;
      const remembered = priceMemory.get(memKey);
      if (remembered && Date.now() - remembered.at < PRICE_MEMORY_MS) {
        showPrice(key, remembered.px);
        continue;
      }
      const answered = fromServer.get(serverPriceKey(wire(spec)));
      // The server looked at this token and found no book, AMM or bridge route: only pathfinding is left.
      const serverChecked = answered === null;
      const iou = wire(spec);
      let px: number | null = null;
      let transport = false;
      for (let attempt = 0; attempt < 3 && px == null && !serverChecked && seq === priceSeq; attempt++) {
        try {
          px = await against(iou, xrp, spec.currency, native, true);
          transport = false;
          if (px != null) break;
          break;
        } catch {
          transport = true;
          await pause(800 * (attempt + 1));
        }
      }
      if (px == null && !serverChecked && seq === priceSeq && native === 'XRP' && spec.currency !== 'RLUSD') {
        try {
          const bridge = await rlusdInXrp();
          if (bridge != null && bridge > 0) {
            const via = await against(iou, rlusd, spec.currency, 'RLUSD', false);
            if (via != null && via > 0) {
              px = via * bridge;
              transport = false;
            }
          }
        } catch {
          transport = true;
        }
      }
      if (px == null && seq === priceSeq) {
        try {
          const found = await routed(iou);
          if (found != null) {
            px = found;
            transport = false;
          }
        } catch {
          transport = true;
        }
      }
      if (px == null && transport) {
        if (remembered) px = remembered.px;
        else blocked = true;
      }
      if (px != null) priceMemory.set(memKey, { px, at: Date.now() });
      if (!(px == null && transport)) showPrice(key, px);
      await pause(120);
    }
    if (seq === priceSeq && !blocked && ledger === 'xahau' && sidePnl && sidePnl.address === watchAddress()) {
      sidePnl = {
        ...sidePnl,
        report: computePnl({ address: sidePnl.address, txs: sidePnl.txs, marks: sideMarks(), balances: sideBalances(), historyComplete: sidePnl.report?.historyComplete === true, settled: sidePnl.report?.historyComplete === true }),
      };
      if (tab === 'account') {
        const top = body.scrollTop;
        render();
        body.scrollTop = top;
      }
    }
    return seq === priceSeq && !blocked;
  }

  function holdingsTable(): string {
    if (!account) return '';
    const native = NATIVE[ledger];
    type Row = { lp?: boolean; currency: string; issuer: string; name: string; amount: number; price: number | null; xrp: number | null; pnl: number | null; roi: number | null };
    const rows: Row[] = [];
    const spendable = spendableNative(account.native, account.reserve);
    rows.push({
      currency: native,
      issuer: '',
      name: native,
      amount: spendable,
      price: 1,
      xrp: spendable,
      pnl: null,
      roi: null,
    });
    const lpLines = accountAmmLpLines(account.lines);
    if (lpLines.length) resolveLpPools(lpLines, true);
    for (const line of account.lines) {
      if (!(line.value > 1e-12)) continue;
      // AMM LP tokens have a 160-bit hex currency (03…). Show the pool pair name, like the AMM pools tab.
      const isLp = lpLines.includes(line);
      const lpPool = isLp ? lpPoolCache.get(lpPoolKey(line.issuer ?? '')) ?? null : undefined;
      const name = lpPool
        ? `LP-${code(lpPool.assets[0])}/${code(lpPool.assets[1])}`
        : isLp
          ? 'LP'
          : decodeXrplCurrency(line.currency);
      const px = isLp ? priceOf(line.currency, line.issuer ?? '') : priceOf(name, line.issuer ?? '');
      const price = typeof px === 'number' ? px : null;
      const hit = activeReport()?.tokens.find((token) => token.currency === name && token.issuer === (line.issuer ?? ''));
      rows.push({
        lp: isLp,
        currency: isLp ? line.currency : name,
        issuer: line.issuer ?? '',
        name,
        amount: line.value,
        price,
        xrp: price != null ? line.value * price : null,
        // Holdings card shows only the open position. Realized profit has its own tab.
        pnl: hit && price != null ? hit.unrealizedXrp : null,
        roi: hit && price != null && hit.basisPerUnit != null && hit.basisQty * hit.basisPerUnit > 1e-9
          ? (hit.unrealizedXrp / (hit.basisQty * hit.basisPerUnit)) * 100
          : null,
      });
    }
    const isNativeRow = (row: Row) => isNativeCode(row.currency, row.issuer, native) || isNativeCode(row.name, row.issuer, native);
    // Hide-zero must not drop XRP/XAH. The native row stays first even when its value is below every token.
    const visible = rows.filter((row) => isNativeRow(row) || !hideZero || Math.abs(row.amount) > 1e-12);
    const known = visible.reduce((sum, row) => sum + (row.xrp ?? 0), 0);
    const rest = visible.filter((row) => !isNativeRow(row));
    rest.sort((a, b) => {
      if (a.xrp == null && b.xrp == null) return a.name.localeCompare(b.name);
      if (a.xrp == null) return 1;
      if (b.xrp == null) return -1;
      return b.xrp - a.xrp || a.name.localeCompare(b.name);
    });
    const ordered = [...visible.filter(isNativeRow), ...rest];
    const pages = Math.max(1, Math.ceil(visible.length / holdPageSize));
    if (holdPage >= pages) holdPage = 0;
    const slice = ordered.slice(holdPage * holdPageSize, holdPage * holdPageSize + holdPageSize);
    const cards = slice.map((row) => {
      const share = known > 0 && row.xrp != null ? (row.xrp / known) * 100 : 0;
      const pnlClass = row.pnl == null ? '' : row.pnl >= 0 ? 'up' : 'down';
      const key = row.issuer ? `${encodeXrplCurrency(row.currency)}.${row.issuer}` : row.currency;
      const worth = row.xrp == null ? '—' : `<span class="hold-worth">${fmt(row.xrp)}</span> ${native}`;
      const pnlText = row.pnl == null ? '—' : `${row.pnl >= 0 ? '+' : ''}${fmt(row.pnl)} ${native}`;
      const roiText = row.roi == null ? '' : `${row.roi >= 0 ? '+' : ''}${row.roi.toFixed(1)}%`;
      const iconId = ledgerTokenIconId(ledger, row.name, row.issuer || null);
      return `<article class="hold-card"` + (row.lp ? ` data-hold-lp="${escapeHtml(row.issuer)}"` : '') + `>
        ${assetIconHtml('dex', iconId, row.name)}
        <div class="hold-main">
          <strong>${escapeHtml(row.name)}</strong>
          <span class="dex-muted">${escapeHtml(row.issuer ? short(row.issuer) : native)}</span>
          <p>${escapeHtml(t('acct.worth'))}: ${worth}</p>
          <span class="dex-muted">${fmt(row.amount)} ${escapeHtml(row.name)}</span>
          <span class="hold-bar" title="${share.toFixed(1)}%"><i style="width:${Math.min(100, share)}%"></i></span>
        </div>
        <div class="hold-side ${pnlClass}">
          <span>${escapeHtml(t('acct.pnlCol'))}</span>
          <strong>${pnlText}</strong>
          <span>${roiText}</span>
          <span class="hold-actions">
            <button type="button" data-hold-swap="${escapeHtml(key)}" aria-label="${escapeHtml(t('acct.swap'))}">⇄</button>
            <button type="button" data-hold-chart="${escapeHtml(key)}" aria-label="${escapeHtml(t('acct.chart'))}">▦</button>
          </span>
        </div>
      </article>`;
    }).join('');
    const pager = pages > 1
      ? `<div class="hold-page"><button type="button" data-hold-page="-1" ${holdPage === 0 ? 'disabled' : ''}>‹</button><span>${escapeHtml(t('acct.page', { x: holdPage + 1, y: pages }))}</span><button type="button" data-hold-page="1" ${holdPage + 1 >= pages ? 'disabled' : ''}>›</button></div>`
      : '';
    return `<div class="hold-head"><label><input type="checkbox" data-hide-zero ${hideZero ? 'checked' : ''}/> ${escapeHtml(t('acct.hideZero'))}</label></div>
      <div class="hold-cards">${cards || `<p class="dex-muted">${escapeHtml(t('dex.none'))}</p>`}</div>
      ${pager}`;
  }

  function accountCard(): string {
    if (!account) return '';
    const profits = accountFigures();
    const realized = signedXrp(profits.realized);
    const unrealized = signedXrp(profits.unrealized);
    const potential = signedXrp(profits.potential);
    const portfolio = portfolioXrp();
    const unpriced = pricesReady ? portfolio.unpriced.join(', ') : '';
    const addr = watchAddress();
    const line = (stat: string, label: string, text: string, cls: string) =>
      `<p class="acct-worth${cls ? ` ${cls}` : ''}" data-acct-stat="${stat}">${escapeHtml(label)}: <strong>${escapeHtml(text)}</strong></p>`;
    const showProfits = acctTab === 'pnl';
    const showPortfolio = acctTab === 'tokens';
    return `<section class="acct-card">
      <button type="button" class="acct-addr" data-copy-addr="${escapeHtml(addr)}">${escapeHtml(short(addr))}</button>
      ${showProfits ? line('realized', t('acct.realizedProfit'), realized.text, realized.cls) : ''}
      ${showProfits ? line('unrealized', t('acct.unrealizedProfit'), unrealized.text, unrealized.cls) : ''}
      ${showProfits ? line('potential', t('acct.potentialProfit'), potential.text, potential.cls) : ''}
      ${showPortfolio ? line('portfolio', t('acct.portfolio'), portfolio.value == null ? t('dex.loading') : `${fmt(portfolio.value)} ${unit()}`, '') : ''}
      ${showPortfolio && unpriced ? `<p class="acct-unpriced">${escapeHtml(t('acct.unpriced', { tokens: unpriced }))}</p>` : ''}
    </section>`;
  }

  /* ---------------- Activity → AMM pools: every LP position of the account ---------------- */

  /** Pool behind an AMM account, resolved once per session (`${ledger}:${ammAccount}`). null = amm_info failed. */
  const lpPoolCache = new Map<string, LpPoolInfo | null>();
  const lpPoolPending = new Set<string>();
  const lpPoolQueue: { key: string; net: string; account: string }[] = [];
  let lpPoolActive = 0;
  const LP_POOL_CONCURRENCY = 8;
  let lpPoolRenderTimer = 0;

  function lpPoolKey(ammAccount: string): string {
    return `${ledger}:${ammAccount}`;
  }

  /** The pool open on the chart, when it is this LP line's AMM account (instant, no request). */
  function activeAmmPoolFor(ammAccount: string): LpPoolInfo | null {
    if (!amm || !amm.account || amm.account !== ammAccount) return null;
    const side = (a: Asset): PoolAsset => (isNative(a, ledger) ? { currency: NATIVE[ledger] } : { currency: a.currency, issuer: a.issuer });
    return { assets: [side(base), side(quote)], lpSupply: amm.lpSupply > 0 ? amm.lpSupply : null };
  }

  function knownLpPool(ammAccount: string): LpPoolInfo | null | undefined {
    const active = activeAmmPoolFor(ammAccount);
    if (active) return active;
    return lpPoolCache.get(lpPoolKey(ammAccount));
  }

  function scheduleLpPoolRender(): void {
    if (lpPoolRenderTimer) return;
    lpPoolRenderTimer = window.setTimeout(() => {
      lpPoolRenderTimer = 0;
      if (!formFieldFocused() && ((tab === 'account' && (acctTab === 'pools' || acctTab === 'tokens')) || pairIsLp())) render();
    }, 60);
  }

  function pumpLpPoolQueue(): void {
    while (lpPoolActive < LP_POOL_CONCURRENCY && lpPoolQueue.length) {
      const job = lpPoolQueue.shift()!;
      const net = getDexNetwork(job.net);
      if (!net) {
        lpPoolPending.delete(job.key);
        continue;
      }
      lpPoolActive += 1;
      void ledgerRpc<Record<string, unknown>>(net, 'amm_info', { amm_account: job.account, ledger_index: 'validated' })
        .then((res) => {
          lpPoolCache.set(job.key, lpPoolFromAmmInfo(res, job.net === 'xahau' ? 'XAH' : 'XRP'));
        })
        .catch(() => {
          lpPoolCache.set(job.key, null);
        })
        .finally(() => {
          lpPoolActive -= 1;
          lpPoolPending.delete(job.key);
          scheduleLpPoolRender();
          pumpLpPoolQueue();
        });
    }
  }

  /** Background amm_info for LP lines not resolved yet; only while the AMM pools tab is open. */
  function resolveLpPools(lines: { issuer?: string }[], holdings = false, anywhere = false): void {
    if (!anywhere && (tab !== 'account' || (acctTab !== 'pools' && !(holdings && acctTab === 'tokens')))) return;
    for (const line of lines) {
      const acct = line.issuer ?? '';
      if (!acct || knownLpPool(acct) !== undefined) continue;
      const key = lpPoolKey(acct);
      if (lpPoolPending.has(key)) continue;
      lpPoolPending.add(key);
      lpPoolQueue.push({ key, net: ledger, account: acct });
    }
    pumpLpPoolQueue();
  }

  function accountPoolsHtml(): string {
    if (!account) return '';
    const lps = accountAmmLpLines(account.lines);
    // On Xahau the DeFi positions card above already lists pools / staking (or says there are none).
    if (!lps.length) return ledger === 'xahau' ? '' : `<p class="dex-muted">${escapeHtml(t('acct.noPools'))}</p>`;
    resolveLpPools(lps);
    const rows = lps.map((line) => {
      const acct = line.issuer ?? '';
      const info = knownLpPool(acct);
      const pool = info ?? null;
      let icons = '<span class="amm-icons acct-lp-ph" aria-hidden="true">LP</span>';
      let name = `${escapeHtml(t('acct.pools'))} · ${escapeHtml(short(acct))}`;
      if (pool) {
        const [a, b] = pool.assets;
        icons = `<span class="amm-icons">${assetIcon(a)}${assetIcon(b)}</span>`;
        name = `LP-${escapeHtml(code(a))}/${escapeHtml(code(b))}`;
      }
      const share = pool ? formatLpShare(lpSharePct(line.value, pool.lpSupply)) : '';
      const shareHtml = share ? ` <span class="dex-muted acct-lp-share">(${escapeHtml(t('amm.share'))} ${escapeHtml(share)})</span>` : '';
      const openLabel = pool ? `${code(pool.assets[0])} / ${code(pool.assets[1])}` : short(acct);
      return `<button type="button" class="acct-lp-row" data-acct-pool="${escapeHtml(acct)}" data-acct-pool-pair="${escapeHtml(lpPoolPairId(ledger, acct))}" aria-label="${escapeHtml(`${t('acct.pools')}: ${openLabel}`)}">
        ${icons}
        <span class="acct-lp-main">
          <strong class="acct-lp-name">${name}</strong>
          <span class="dex-muted acct-lp-addr">${escapeHtml(short(acct))}</span>
        </span>
        <span class="acct-lp-bal"><strong>${fmt(line.value)}</strong> LP${shareHtml}</span>
        <span class="acct-lp-go" aria-hidden="true">›</span>
      </button>`;
    }).join('');
    return `<div class="acct-lp-list" data-acct-pools>${rows}</div>`;
  }

  /** Open the LP position's pair and the Handel → AMM tab, so the user can deposit or withdraw right away. */
  function openLpPool(ammAccount: string, pairId: string): void {
    const ref = ammAccount && pairId ? lookupDexPair(pairId) : undefined;
    if (!ref) return;
    if (document.documentElement.classList.contains('xapp')) {
      document.querySelector<HTMLButtonElement>('#xapp-tabs [data-xapp-panel="trade"]')?.click();
    } else {
      document.querySelector<HTMLButtonElement>('#mobile-nav [data-dock="market"]')?.click();
      document.querySelector<HTMLButtonElement>('#side-tab-trade')?.click();
    }
    tab = 'amm';
    rememberDexTab(tab);
    invalidatePreview();
    // The xApp Trade panel (and the phone Market dock) selects the Trade sub-tab while handling the click;
    // re-select AMM once that click has settled, the same way the AMM pools list opens a pool.
    window.setTimeout(() => {
      const ammTab = root.querySelector<HTMLButtonElement>('[data-dex-tab="amm"]');
      if (ammTab && !ammTab.hidden && tab !== 'amm') ammTab.click();
      else if (tab === 'amm' && !amm && !ammErr && ledger === 'xrpl') void loadAmm().then(render);
    }, 0);
    if (pair?.id === ref.id && ledger === 'xrpl') {
      // Already on this pair: setPair would do nothing, so load the pool here.
      render();
      void loadAmm().then(render);
      void loadAccount().then(render);
      return;
    }
    // setPair resolves the amm: id through amm_info and reloads the pool once the AMM tab is active.
    document.dispatchEvent(new CustomEvent('opencharts:open-pair', { detail: ref.id }));
    if (pair?.id !== ref.id) {
      pair = ref;
      ledger = 'xrpl';
      amm = null;
      ammErr = '';
      pairSeq += 1;
      const seq = pairSeq;
      void resolveAssets(ref)
        .then((assets) => {
          if (seq !== pairSeq) return;
          base = assets.base;
          quote = assets.quote;
          paintPair();
          return loadAmm();
        })
        .then(() => { if (seq === pairSeq) render(); })
        .catch(() => render());
    }
    render();
  }

  function accountHtml(): string {
    const addr = watchAddress();
    const top = `<form class="dex-form dex-watch" data-dex-form="watch" novalidate>
      <label>${escapeHtml(t('dex.address'))} <input name="addr" value="${escapeHtml(addr)}" placeholder="r…" autocomplete="off" spellcheck="false" /></label>
      <button type="submit">${escapeHtml(t('dex.show'))}</button>
    </form>${acctPills()}`;
    if (!CLASSIC_ADDRESS_RE.test(addr)) return `${top}<p class="dex-muted">${escapeHtml(t('dex.addressHint'))}</p>`;
    if (accountErr) return `${top}<p class="dex-warn">${escapeHtml(accountErr)}</p>`;
    if (!account) {
      const waiting = `<p class="dex-muted">${escapeHtml(t('dex.loading'))}</p>`;
      const hist = acctTab === 'history' ? `<div data-dex-history>${historyHtml || waiting}</div>` : waiting;
      return `${top}${hist}${acctTab === 'pnl' ? '<div id="acct-pnl-slot"></div>' : ''}`;
    }
    if (!account.exists) return `${top}<p class="dex-muted">${escapeHtml(t('dex.notActivated'))}</p>`;
    const need = [base, quote].filter((a) => !hasLine(a));
    const addLine = need
      .map((a) => `<button type="button" class="dex-mini tok-btn" data-trust-add="${escapeHtml(assetKey(a))}">${assetIcon(a)}${escapeHtml(t('dex.addLine', { code: code(a) }))}</button>`)
      .join(' ');
    let section = '';
    if (acctTab === 'tokens') {
      const defiSection = ledger === 'xahau'
        ? renderXahauDefiPortfolioHtml(xahauDefiSnap && xahauDefiSnap.userAccount === addr ? xahauDefiSnap : null, xahauDefiUi.loading)
        : '';
      section = `${addLine ? `<p>${addLine}</p>` : ''}${defiSection}${holdingsTable()}`;
    } else if (acctTab === 'pnl') {
      section = '<div id="acct-pnl-slot"></div>';
    } else if (acctTab === 'pools') {
      // Xahau: Protocol X positions (XXX DAO staking, Balance Reward, ELP/XLP/RLP, LXH/LEV) are HookState or
      // plain IOU receipts, not XRPL AMM LP tokens, so the XRPL LP list alone would say "no LP tokens".
      const xahauDefiPools = ledger === 'xahau'
        ? renderXahauDefiPortfolioHtml(xahauDefiSnap && xahauDefiSnap.userAccount === addr ? xahauDefiSnap : null, xahauDefiUi.loading)
        : '';
      section = xahauDefiPools + accountPoolsHtml();
    } else if (acctTab === 'orders') {
      section = `<div data-dex-offers>${ordersSection()}</div>`;
    } else {
      section = `<div data-dex-history>${historyHtml || `<p class="dex-muted">${escapeHtml(t('dex.loading'))}</p>`}</div>`;
    }
    return `${top}${accountCard()}${section}${previewHtml()}`;
  }

  let pnlHome: { parent: Node; next: ChildNode | null } | null = null;
  function parkPnl(into: HTMLElement | null): void {
    const pnl = document.querySelector<HTMLElement>('#wallet-pnl');
    if (!pnl) return;
    if (!pnlHome && pnl.parentNode) pnlHome = { parent: pnl.parentNode, next: pnl.nextSibling };
    if (into) {
      into.append(pnl);
      pnl.classList.add('is-in-account');
      pnl.classList.remove('is-collapsed');
      const inner = pnl.querySelector<HTMLElement>('#wallet-pnl-body');
      if (inner) inner.hidden = false;
      pnl.querySelector('#wallet-pnl-toggle')?.setAttribute('aria-expanded', 'true');
    } else if (pnl.classList.contains('is-in-account') && pnlHome) {
      pnl.classList.remove('is-in-account');
      pnlHome.parent.insertBefore(pnl, pnlHome.next);
    }
  }

  let historySeq = 0;
  let historyRows: HistoryRow[] = [];
  let historyMarker: unknown = null;
  let historyDone = false;
  let historyFlight: Promise<void> | null = null;
  let historyMore: Promise<void> | null = null;

  function historyCacheKey(addr: string): string {
    return `opencharts:history:${ledger}:${addr}`;
  }

  function readHistoryCache(addr: string): HistoryRow[] {
    try {
      const raw = localStorage.getItem(historyCacheKey(addr));
      const parsed = raw ? JSON.parse(raw) as HistoryRow[] : [];
      return Array.isArray(parsed) ? parsed.filter((row) => row && typeof row.hash === 'string').slice(0, HISTORY_PAGE) : [];
    } catch {
      return [];
    }
  }

  function writeHistoryCache(addr: string, rows: HistoryRow[]): void {
    try {
      localStorage.setItem(historyCacheKey(addr), JSON.stringify(rows.slice(0, HISTORY_PAGE)));
    } catch {
      /* private mode */
    }
  }

  function historyIcons(h: HistoryRow): string {
    const tokens = (h.tokens ?? []).slice(0, 2);
    if (!tokens.length) return '';
    return `<span class="amm-icons hist-icons">${tokens.map((a) => tokenIcon(a.currency, a.issuer ?? '')).join('')}</span>`;
  }

  function historySummary(h: HistoryRow): string {
    if (h.type !== 'OfferCancel') return h.summary;
    const seq = h.summary.replace(/^#/, '');
    return getLang() === 'pl' ? `zlecenie nr ${seq}` : `order #${seq}`;
  }

  function historyTypeLabel(type: string): string {
    const pl = getLang() === 'pl';
    const labels: Record<string, [string, string]> = {
      OfferCreate: ['Zlecenie', 'Order'],
      OfferCancel: ['Anulowanie zlecenia', 'Order cancel'],
      Payment: ['Płatność', 'Payment'],
      TrustSet: ['Linia zaufania', 'Trust line'],
      AMMDeposit: ['Wpłata AMM', 'AMM deposit'],
      AMMWithdraw: ['Wypłata AMM', 'AMM withdraw'],
      AMMCreate: ['Utworzenie puli AMM', 'AMM create'],
      AMMVote: ['Głos AMM', 'AMM vote'],
    };
    const pair = labels[type];
    if (!pair) return type;
    return pl ? pair[0] : pair[1];
  }

  function historyTable(rows: HistoryRow[]): string {
    if (!rows.length) return `<p class="dex-muted">${escapeHtml(t('dex.none'))}</p>`;
    return `<table class="dex-table"><tbody>${rows
      .map(
        (h) => `<tr><td>${escapeHtml(historyTypeLabel(h.type))}<br><span class="dex-muted">${h.time ? new Date(h.time * 1000).toLocaleString() : ''}</span></td><td><span class="hist-sum tok-line">${historyIcons(h)}<span>${escapeHtml(historySummary(h))}</span></span></td><td class="${h.result === 'tesSUCCESS' ? 'ok' : 'bad'}"><a href="${explorerTxUrl(ledger, h.hash)}" target="_blank" rel="noopener noreferrer">${escapeHtml(h.result === 'tesSUCCESS' ? '✓' : h.result)}</a></td></tr>`,
      )
      .join('')}</tbody></table>`;
  }

  function showHistory(): void {
    if (tab === 'account' && acctTab === 'history') render();
  }

  function seedHistory(addr: string): void {
    historyRows = readHistoryCache(addr);
    historyMarker = null;
    historyDone = false;
    historyHtml = historyRows.length ? historyTable(historyRows) : '';
  }

  async function loadMoreHistory(): Promise<void> {
    const addr = watchAddress();
    if (!CLASSIC_ADDRESS_RE.test(addr) || historyDone || historyMarker == null || historyMore) return;
    const marker = historyMarker;
    const seq = historySeq;
    historyMore = (async () => {
      const page = await fetchHistory(ledger, addr, HISTORY_PAGE, marker);
      if (seq !== historySeq) return;
      historyRows = mergeHistoryPages(historyRows, page.rows);
      historyMarker = page.marker ?? null;
      historyDone = page.marker == null || page.rows.length === 0;
      historyHtml = historyTable(historyRows);
      showHistory();
    })().finally(() => {
      historyMore = null;
    });
    await historyMore;
  }

  async function loadOffersAndHistory(): Promise<void> {
    if (historyFlight) return historyFlight;
    const addr = watchAddress();
    const seq = ++historySeq;
    if (!CLASSIC_ADDRESS_RE.test(addr)) return;
    seedHistory(addr);
    showHistory();
    historyFlight = (async () => {
      const historyP = fetchHistory(ledger, addr, HISTORY_PAGE).then((page) => {
        if (seq !== historySeq) return;
        historyRows = page.rows;
        historyMarker = page.marker ?? null;
        historyDone = page.marker == null;
        historyHtml = historyTable(historyRows);
        writeHistoryCache(addr, historyRows);
        showHistory();
      }).catch((err: unknown) => {
        if (seq !== historySeq || historyRows.length) return;
        historyHtml = `<p class="dex-warn">${escapeHtml(err instanceof Error ? err.message : String(err))}</p>`;
        showHistory();
      });
      await historyP;
    })().finally(() => {
      historyFlight = null;
    });
    await historyFlight;
  }

  function renderBookPane(): void {
    if (!bookPane) return;
    const scroll = bookPane.scrollTop;
    bookPane.innerHTML = bookHtml();
    bookPane.scrollTop = scroll;
    paintBook();
    drawDepthIn(bookPane);
    hydrateAssetIcons(bookPane);
  }

  function paintChartViewSwitch(): void {
    if (!viewSwitch) return;
    viewSwitch.querySelectorAll<HTMLButtonElement>('[data-chart-view]').forEach((b) => {
      const on = (b.dataset.chartView === 'book') === bookView;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.textContent = b.dataset.chartView === 'book' ? t('dex.tabBook') : t('nav.chart');
    });
    viewSwitch.setAttribute('aria-label', t('nav.chart') + ' / ' + t('dex.tabBook'));
  }

  function setBookView(on: boolean): void {
    if (!bookPane) return;
    bookView = on;
    try {
      localStorage.setItem(CHART_VIEW_KEY, on ? 'book' : 'chart');
    } catch {
      /* ignore */
    }
    document.documentElement.classList.toggle('chart-book-on', on);
    bookPane.hidden = !on;
    paintChartViewSwitch();
    if (on) {
      renderBookPane();
      void loadBook();
    } else {
      // Chart returns from display:none: let autoSize re-measure, then refresh drawings and indicator labels.
      window.dispatchEvent(new Event('resize'));
      requestAnimationFrame(() => {
        window.dispatchEvent(new Event('resize'));
      });
    }
  }


  /* ---------------- Trade / Swap token picker: search across every token of the current ledger ---------------- */

  type PickSide = 'from' | 'to' | 'trade-pay' | 'trade-receive';
  interface PickState {
    side: PickSide;
    buying: boolean;
    entries: PickerEntry<Asset>[];
    query: string;
    shown: number;
    loading: boolean;
  }
  let pickState: PickState | null = null;
  let pickSheet: HTMLElement | null = null;
  const PICK_PAGE = 60;
  const issuerFrozen = new Map<string, boolean>();
  let xrplPickerPairs: DexPairRef[] = [];

  function pickBuying(side: PickSide): boolean {
    return side === 'to' || side === 'trade-receive';
  }

  function isLpOrReceipt(a: Asset): boolean {
    return isLpAsset(a) || (ledger === 'xahau' && isXahauPoolReceipt(a));
  }

  async function buildPickerEntries(): Promise<PickerEntry<Asset>[]> {
    const out: PickerEntry<Asset>[] = [];
    const native = NATIVE[ledger];
    out.push({ asset: { currency: native }, code: native, native: true });
    const held = new Set<string>();
    if (account) {
      for (const l of account.lines) {
        const a = { currency: l.currency, issuer: l.issuer };
        if (!(l.value > 0) || isLpOrReceipt(a)) continue;
        held.add(assetKey(a));
        out.push({ asset: a, code: code(a), held: true });
      }
    }
    for (const a of [base, quote]) if (!isNative(a, ledger) && !isLpOrReceipt(a)) out.push({ asset: a, code: code(a), held: held.has(assetKey(a)) });
    if (ledger === 'xrpl') {
      out.push({ asset: { currency: 'RLUSD', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De' }, code: 'RLUSD', name: 'Ripple USD', pinned: true });
      if (!xrplPickerPairs.length) xrplPickerPairs = await loadXrplTokenPairs().catch(() => []);
      for (const p of xrplPickerPairs) {
        const a: Asset | null = p.baseIssuer ? { currency: p.base, issuer: p.baseIssuer } : p.quoteIssuer ? { currency: p.quote, issuer: p.quoteIssuer } : null;
        if (!a || isLpOrReceipt(a)) continue;
        const status = verifyToken({ currencyCode: a.currency, issuer: a.issuer, name: p.name ?? undefined });
        out.push({
          asset: a,
          code: code(a),
          name: p.name ?? null,
          lookalike: status === 'impersonation' || lookalikeWarning(a.currency, a.issuer!),
          frozen: issuerFrozen.get(a.issuer!) === true,
        });
      }
    } else {
      await loadXahauPairs().catch(() => []);
      for (const tk of XAHAU_PROTOCOL_X_TOKENS) {
        const a = { currency: tk.code, issuer: tk.issuer };
        if (!isLpOrReceipt(a)) out.push({ asset: a, code: tk.code });
      }
      for (const tk of getDiscoveredXahauTokens()) {
        const a = { currency: tk.currency, issuer: tk.issuer };
        if (isLpOrReceipt(a)) continue;
        out.push({
          asset: a,
          code: code(a),
          name: tk.name,
          frozen: tk.warning === 'frozen' || issuerFrozen.get(tk.issuer) === true,
          lowLiquidity: tk.warning === 'liquidity',
          lookalike: tk.warning === 'lookalike',
          unverified: Boolean(tk.unverified),
        });
      }
      for (const pr of CURATED_XAHAU_PAIRS) if (pr.quoteIssuer) {
        const a = { currency: pr.quote, issuer: pr.quoteIssuer };
        if (!isLpOrReceipt(a)) out.push({ asset: a, code: code(a) });
      }
    }
    const ordered = orderPickerEntries(out, decodeXrplCurrency);
    for (const e of ordered) {
      if (!e.native && e.asset.issuer && issuerFrozen.get(e.asset.issuer)) e.frozen = true;
    }
    return ordered;
  }

  function pickRowHtml(e: PickerEntry<Asset>, st: PickState): string {
    const blocked = Boolean(e.frozen && st.buying);
    const badges: string[] = [];
    if (e.frozen) badges.push(`<span class="dex-badge bad">${escapeHtml(t('dex.frozen'))}</span>`);
    if (e.lowLiquidity) badges.push(`<span class="dex-badge warn">${escapeHtml(t('dex.lowLiquidity'))}</span>`);
    if (e.lookalike) badges.push(`<span class="dex-badge warn">${escapeHtml(t('dex.lookalikeBadge'))}</span>`);
    else if (e.unverified) badges.push(`<span class="dex-badge warn">${escapeHtml(t('dex.unverified'))}</span>`);
    const sub = [e.name && e.name !== e.code ? e.name : '', e.asset.issuer ? short(e.asset.issuer) : ''].filter(Boolean).join(' · ');
    return `<button type="button" class="tok-pick-row${blocked ? ' is-blocked' : ''}" role="option" data-pick-key="${escapeHtml(assetKey(e.asset))}"${blocked ? ' aria-disabled="true"' : ''}><span class="tok-pick-icon">${assetIcon(e.asset)}</span><span class="tok-pick-main"><span class="tok-pick-code">${escapeHtml(e.code)}</span>${sub ? `<span class="tok-pick-sub">${escapeHtml(sub)}</span>` : ''}</span>${badges.length ? `<span class="tok-pick-badges">${badges.join('')}</span>` : ''}</button>`;
  }

  function pickVisible(): PickerEntry<Asset>[] {
    if (!pickState) return [];
    return filterPickerEntries(pickState.entries, pickState.query);
  }

  function paintPickerList(reset: boolean): void {
    const st = pickState;
    const list = pickSheet?.querySelector<HTMLElement>('[data-pick-list]');
    if (!st || !list) return;
    if (reset) {
      st.shown = PICK_PAGE;
      list.scrollTop = 0;
    }
    const all = pickVisible();
    const pasted = all.length ? null : pastedPickerAsset(st.query);
    const rows = all.slice(0, st.shown).map((e) => pickRowHtml(e, st));
    if (pasted && !isLpOrReceipt(pasted)) {
      rows.push(pickRowHtml({ asset: pasted, code: code(pasted) }, st));
    }
    list.innerHTML = rows.length ? rows.join('') : st.loading ? `<p class="tok-pick-empty">${escapeHtml(t('sym.loading'))}</p>` : `<p class="tok-pick-empty">${escapeHtml(t('sym.noResults'))}</p>`;
    hydrateAssetIcons(list);
    void checkVisibleFrozen(all.slice(0, st.shown));
  }

  const frozenChecked = new Set<string>();
  async function checkVisibleFrozen(rows: PickerEntry<Asset>[]): Promise<void> {
    const net = getDexNetwork(ledger);
    if (!net) return;
    const issuers = [...new Set(rows.map((e) => e.asset.issuer).filter((i): i is string => Boolean(i) && !frozenChecked.has(i!)))].slice(0, 24);
    if (!issuers.length) return;
    for (const i of issuers) frozenChecked.add(i);
    let changed = false;
    await Promise.all(issuers.map(async (issuer) => {
      try {
        const info = await ledgerRpc<{ account_data?: { Flags?: number } }>(net, 'account_info', { account: issuer, ledger_index: 'validated' });
        const frozen = Boolean(Number(info.account_data?.Flags ?? 0) & 0x00400000);
        issuerFrozen.set(issuer, frozen);
        if (frozen && pickState) {
          for (const e of pickState.entries) if (e.asset.issuer === issuer && !e.frozen) { e.frozen = true; changed = true; }
        }
      } catch {
        frozenChecked.delete(issuer);
      }
    }));
    if (changed && pickState) {
      const list = pickSheet?.querySelector<HTMLElement>('[data-pick-list]');
      const top = list?.scrollTop ?? 0;
      paintPickerList(false);
      if (list) list.scrollTop = top;
    }
  }

  function closeTokenPicker(): void {
    pickState = null;
    pickSheet?.remove();
    pickSheet = null;
    document.removeEventListener('keydown', pickerKeydown, true);
  }

  function pickerKeydown(ev: KeyboardEvent): void {
    if (ev.key === 'Escape' && pickState) {
      ev.stopPropagation();
      closeTokenPicker();
    }
  }


  /** Xahau only: badges arrive after the list is shown, so opening the picker is not delayed. */
  function scheduleXahauBadges(st: PickState): void {
    if (ledger !== 'xahau') return;
    void loadXahauBadges()
      .then((badges) => {
        if (pickState !== st || !badges.size) return;
        st.entries = mergeXahauBadges(st.entries, badges, decodeXrplCurrency);
        const list = pickSheet?.querySelector<HTMLElement>('[data-pick-list]');
        const top = list?.scrollTop ?? 0;
        paintPickerList(false);
        if (list) list.scrollTop = top;
      })
      .catch(() => {
        /* badges are optional; the list stays as it was */
      });
  }

  async function openTokenPicker(side: PickSide): Promise<void> {
    closeTokenPicker();
    const st: PickState = { side, buying: pickBuying(side), entries: [], query: '', shown: PICK_PAGE, loading: true };
    pickState = st;
    const sheet = document.createElement('div');
    sheet.className = 'tok-pick-overlay';
    sheet.innerHTML = `<div class="tok-pick-sheet" role="dialog" aria-modal="true" aria-label="${escapeHtml(t('dex.pickToken'))}">
      <div class="tok-pick-head"><strong>${escapeHtml(t('dex.pickToken'))}</strong><button type="button" class="tok-pick-close" data-pick-close aria-label="${escapeHtml(t('sym.close'))}">×</button></div>
      <input type="search" class="tok-pick-search" data-pick-search autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${escapeHtml(t('sym.placeholderDex'))}" aria-label="${escapeHtml(t('sym.placeholderDex'))}" />
      <div class="tok-pick-list" data-pick-list role="listbox"></div>
    </div>`;
    document.body.appendChild(sheet);
    pickSheet = sheet;
    document.addEventListener('keydown', pickerKeydown, true);
    sheet.addEventListener('click', (ev) => {
      const target = ev.target as HTMLElement;
      if (target === sheet || target.closest('[data-pick-close]')) {
        closeTokenPicker();
        return;
      }
      const row = target.closest<HTMLButtonElement>('[data-pick-key]');
      if (row?.dataset.pickKey) void choosePickedToken(row);
    });
    sheet.querySelector<HTMLInputElement>('[data-pick-search]')!.addEventListener('input', (ev) => {
      if (!pickState) return;
      pickState.query = (ev.target as HTMLInputElement).value;
      paintPickerList(true);
    });
    sheet.querySelector<HTMLElement>('[data-pick-list]')!.addEventListener('scroll', (ev) => {
      const list = ev.target as HTMLElement;
      if (!pickState || pickState.shown >= pickVisible().length) return;
      if (list.scrollTop + list.clientHeight >= list.scrollHeight - 240) {
        pickState.shown += PICK_PAGE;
        const top = list.scrollTop;
        paintPickerList(false);
        list.scrollTop = top;
      }
    });
    paintPickerList(true);
    const entries = await buildPickerEntries();
    if (pickState !== st) return;
    st.entries = entries;
    st.loading = false;
    paintPickerList(true);
    scheduleXahauBadges(st);
  }

  async function choosePickedToken(row: HTMLButtonElement): Promise<void> {
    const st = pickState;
    if (!st) return;
    const key = row.dataset.pickKey!;
    const picked = assetFromKey(key);
    let entry = st.entries.find((e) => assetKey(e.asset) === key || sameAsset(e.asset, picked));
    if (st.buying && picked.issuer && !entry?.frozen && !issuerFrozen.has(picked.issuer)) {
      const net = getDexNetwork(ledger);
      if (net) {
        try {
          const info = await ledgerRpc<{ account_data?: { Flags?: number } }>(net, 'account_info', { account: picked.issuer, ledger_index: 'validated' });
          issuerFrozen.set(picked.issuer, Boolean(Number(info.account_data?.Flags ?? 0) & 0x00400000));
        } catch {
          /* unknown: do not block */
        }
      }
      if (pickState !== st) return;
    }
    const frozen = Boolean(entry?.frozen || (picked.issuer && issuerFrozen.get(picked.issuer)));
    if (st.buying && frozen) {
      row.classList.add('is-blocked');
      row.setAttribute('aria-disabled', 'true');
      if (!row.querySelector('.tok-pick-badges')) row.insertAdjacentHTML('beforeend', `<span class="tok-pick-badges"><span class="dex-badge bad">${escapeHtml(t('dex.frozen'))}</span></span>`);
      return;
    }
    const side = st.side;
    closeTokenPicker();
    applyPickedToken(side, picked);
  }

  function applyPickedToken(side: PickSide, picked: Asset): void {
    if (side === 'trade-pay' || side === 'trade-receive') {
      applyTradeTokenPick(side === 'trade-pay' ? 'pay' : 'receive', picked);
      return;
    }
    const form = body.querySelector<HTMLFormElement>('[data-dex-form="swap"]');
    if (!form) return;
    const fromEl = form.querySelector<HTMLInputElement>('[name="from"]');
    const toEl = form.querySelector<HTMLInputElement>('[name="to"]');
    if (!fromEl || !toEl) return;
    const target = side === 'from' ? fromEl : toEl;
    const other = side === 'from' ? toEl : fromEl;
    const value = assetKey(picked);
    if (other.value === value || sameAsset(assetFromKey(other.value), picked)) {
      other.value = target.value;
    }
    target.value = value;
    refreshSwapRisk(form);
    invalidatePreview();
    paintSwapQuote(form);
    const codeEl = target.parentElement?.querySelector<HTMLElement>('[data-pick-code]');
    if (codeEl) codeEl.textContent = code(picked);
    const otherCode = other.parentElement?.querySelector<HTMLElement>('[data-pick-code]');
    if (otherCode) otherCode.textContent = code(assetFromKey(other.value));
  }

  function render(): void {
    const keepScroll = tab === 'account' ? body.scrollTop : 0;
    paintStatic();
    let html = '';
    if (tab === 'book') html = bookHtml();
    else if (tab === 'trade') html = pairIsLp() ? lpNotTradableHtml() : tradeHtml();
    else if (tab === 'swap') html = pairIsLp() ? lpNotTradableHtml() : swapHtml();
    else if (tab === 'amm') html = ammHtml();
    else html = accountHtml();
    // Keep what the user typed across refreshes of the same pair. A new pair gets a fresh price.
    parkPnl(null);
    const paintedPair = pair?.id ?? '';
    const samePair = paintedPair === renderedPair;
    renderedPair = paintedPair;
    const kept = new Map<string, string>();
    // If a field is focused and has to be replaced, put the focus and caret back on its twin.
    const prev = document.activeElement;
    const refocus = prev instanceof HTMLInputElement && body.contains(prev) && prev.form && prev.name
      ? { form: prev.form.dataset.dexForm ?? '', name: prev.name, start: prev.selectionStart, end: prev.selectionEnd }
      : null;
    body.querySelectorAll<HTMLInputElement | HTMLSelectElement>('form [name]').forEach((el) => kept.set(`${el.form?.dataset.dexForm ?? el.form?.dataset.xdefiForm}:${el.name}`, el.value));
    body.innerHTML = html;
    if (tab === 'account') body.scrollTop = keepScroll;
    body.querySelectorAll<HTMLInputElement | HTMLSelectElement>('form [name]').forEach((el) => {
      if (!samePair && el.form?.dataset.dexForm === 'trade' && (el.name === 'pay' || el.name === 'receive' || el.name === 'price')) return;
      // A new book replaces the price it painted. A price the user typed stays.
      if (samePair && el.name === 'price' && el.form?.dataset.dexForm === 'trade' && !priceTouched) return;
      // Trade token selects follow the pair and Buy/Sell side, not the previous DOM value (restoring it undid a side swap).
      if (el.form?.dataset.dexForm === 'trade' && (el.name === 'trade-pay' || el.name === 'trade-receive')) return;
      const v = kept.get(`${el.form?.dataset.dexForm ?? el.form?.dataset.xdefiForm}:${el.name}`);
      if (v !== undefined && v !== '') el.value = v;
    });
    if (refocus && document.activeElement !== prev) {
      const twin = Array.from(body.querySelectorAll<HTMLInputElement>('form input[name]')).find((el) => el.name === refocus.name && (el.form?.dataset.dexForm ?? '') === refocus.form);
      if (twin) {
        twin.focus({ preventScroll: true });
        try {
          if (refocus.start != null && refocus.end != null) twin.setSelectionRange(refocus.start, refocus.end);
        } catch {
          /* input types without a caret */
        }
      }
    }
    if (tab === 'book') {
      paintBook();
      drawDepth();
    }
    if (tab === 'trade') updateEstimate();
    if (tab === 'swap') {
      const swapForm = body.querySelector<HTMLFormElement>('[data-dex-form="swap"]');
      if (swapForm) paintSwapQuote(swapForm);
    }
    hydrateAssetIcons(body);
    if (tab === 'amm') {
      const f = body.querySelector<HTMLFormElement>('[data-dex-form="amm-deposit"], [data-dex-form="amm-withdraw"]');
      if (f) {
        f.querySelectorAll<HTMLInputElement>('.amm-card input:disabled').forEach((el) => { el.value = ''; });
        paintAmmLive(f);
      }
    }
    parkPnl(tab === 'account' && acctTab === 'pnl' ? body.querySelector<HTMLElement>('#acct-pnl-slot') : null);
    if (tab === 'amm' && ledger === 'xahau') revealXahauDefiNote();
  }

  function limitRoles(form: HTMLFormElement): { amountEl: HTMLInputElement | null; totalEl: HTMLInputElement | null; priceEl: HTMLInputElement | null } {
    const payEl = form.querySelector<HTMLInputElement>('[name="pay"]');
    const recvEl = form.querySelector<HTMLInputElement>('[name="receive"]');
    const priceEl = form.querySelector<HTMLInputElement>('[name="price"]');
    return side === 'buy' ? { amountEl: recvEl, totalEl: payEl, priceEl } : { amountEl: payEl, totalEl: recvEl, priceEl };
  }






  function paintLimitLine(form: HTMLFormElement, amount: number, total: number, price: number): void {
    const sum = form.querySelector<HTMLElement>('[data-trade-sum]');
    if (!sum) return;
    if (!(amount > 0) || !(total > 0) || !(price > 0)) {
      sum.replaceChildren();
      return;
    }
    // The "what will be signed" sentence, as before, without the network-fee part (Xaman shows the fee).
    const qty = (n: number) => {
      const text = formatAmountInput(n, 8);
      return getLang() === 'pl' ? text.replace('.', ',') : text;
    };
    const sentence = t(side === 'buy' ? 'dex.signLimitBuy' : 'dex.signLimitSell', {
      amount: qty(amount),
      token: code(base),
      price: qty(price),
      quote: code(quote),
      fee: '',
      native: NATIVE[ledger],
    });
    const cut = sentence.lastIndexOf(' · ');
    const text = cut >= 0 ? sentence.slice(0, cut) : sentence;
    sum.innerHTML = `<div data-sign-line><span>${escapeHtml(text)}</span></div>`;
  }

  /**
   * Limit only. Amount is base, total is quote, price is quote per base.
   * The field being edited stays put; the other one is rewritten from it.
   */
  function syncLimit(form: HTMLFormElement): void {
    const { amountEl, totalEl, priceEl } = limitRoles(form);
    if (amountEl) normalizeDecimalInput(amountEl);
    if (totalEl) normalizeDecimalInput(totalEl);
    if (priceEl) normalizeDecimalInput(priceEl);
    const price = num(priceEl);
    const active = document.activeElement;
    const edited = active === priceEl ? 'price' : active === totalEl ? 'total' : active === amountEl ? 'amount' : limitEdit;
    const legs = limitOrderAmounts({
      edited,
      amount: num(amountEl),
      total: num(totalEl),
      price,
      base,
      quote,
      ledger,
    });
    if (!legs) {
      if (price > 0 && edited !== 'total' && totalEl && active !== totalEl) totalEl.value = '';
      if (price > 0 && edited === 'total' && amountEl && active !== amountEl) amountEl.value = '';
      paintLimitLine(form, NaN, NaN, price);
    } else {
      if (amountEl && active !== amountEl) {
        const next = formatAmountInput(legs.amount, 8);
        if (amountEl.value !== next) amountEl.value = next;
      }
      if (totalEl && active !== totalEl) {
        const next = formatAmountInput(legs.total, 8);
        if (totalEl.value !== next) totalEl.value = next;
      }
      paintLimitLine(form, legs.amount, legs.total, price);
    }
    paintSpendNote(form, side === 'buy' ? quote : base);
  }

  function updateEstimate(): void {
    const form = body.querySelector<HTMLFormElement>('[data-dex-form="trade"]');
    const out = body.querySelector<HTMLElement>('[data-dex-est]');
    if (!form) return;
    if (orderType === 'limit') {
      syncLimit(form);
      return;
    }
    const payEl = form.querySelector<HTMLInputElement>('[name="pay"]');
    const recvEl = form.querySelector<HTMLInputElement>('[name="receive"]');
    if (payEl) normalizeDecimalInput(payEl);
    if (recvEl) normalizeDecimalInput(recvEl);
    const pay = num(payEl);
    const unit = side === 'buy' ? (book ? spread(book).ask : null) : (book ? spread(book).bid : null);
    const price = unit;
    const active = document.activeElement;
    ensureQuoteAmm();
    const pool = quoteAmm();
    const poolOrNull = pool === undefined ? null : pool;
    if (payEl && recvEl && ((price && price > 0) || poolOrNull)) {
      if (active === recvEl) {
        const got = num(recvEl);
        const depth = got > 0 ? quoteHybridIn(book, side, got, poolOrNull) : null;
        const back = depth ? depth.amountIn : price && price > 0 ? (side === 'sell' ? got / price : got * price) : NaN;
        payEl.value = got > 0 && Number.isFinite(back) && back > 0 ? formatAmountInput(back, 8) : '';
      } else {
        // Typing in Pay, or a tap on the balance button, both drive Receive from Pay.
        const depth = pay > 0 ? quoteHybrid(book, side, pay, poolOrNull) : null;
        const got = depth ? depth.amountOut : price && price > 0 ? (side === 'sell' ? pay * price : pay / price) : NaN;
        recvEl.value = pay > 0 && Number.isFinite(got) && got > 0 ? formatAmountInput(got, 8) : '';
      }
    }
    const payNow = num(payEl);
    paintSpendNote(form, side === 'buy' ? quote : base);
    const depthTrade = payNow > 0 ? quoteHybrid(book, side, payNow, poolOrNull) : null;
    // Empty book with an AMM pool: the hybrid quote still has a value, so the estimate line is painted.
    const size = side === 'sell' ? payNow : price && price > 0 ? payNow / price : depthTrade && depthTrade.amountOut > 0 ? depthTrade.amountOut : NaN;
    const sum = form.querySelector<HTMLElement>('[data-trade-sum]');
    if (sum) {
      const market = side === 'buy' ? (book ? spread(book).ask : null) : (book ? spread(book).bid : null);
      const rows: string[] = [];
      const line = (label: string, value: string) => `<div><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`;
      if (price && price > 0) rows.push(line(t('dex.rate'), `1 ${code(base)} = ${fmt(price, 8)} ${code(quote)}`));
      if (depthTrade && depthTrade.outPerIn > 0 && market && market > 0) rows.push(line(t('dex.impact'), priceImpactPct(market, side === 'sell' ? depthTrade.outPerIn : 1 / depthTrade.outPerIn).toFixed(2) + '%'));
      else if (market && market > 0 && price && price > 0) rows.push(line(t('dex.impact'), `${priceImpactPct(market, price).toFixed(2)}%`));
      const recvNow = num(recvEl);
      const min = minimumReceived(recvNow, swapSlipPct(form));
      const recvAsset = side === 'buy' ? base : quote;
      if (depthTrade && depthTrade.partial && active !== recvEl) rows.push(line(t('dex.lowLiquidity'), t('dex.partial', { n: fmt(depthTrade.filledIn) + ' ' + (side === 'buy' ? code(quote) : code(base)) })));
      rows.push(line(t('dex.minReceived'), min > 0 ? `${fmt(min)} ${code(recvAsset)}` : '—'));
      sum.innerHTML = rows.join('');
    }
    paintSwapSlip(form);
    if (!(size > 0) || !out) return;
    if (depthTrade && depthTrade.amountOut > 0) {
      const quoteAmt = side === 'sell' ? depthTrade.amountOut : depthTrade.filledIn;
      const baseAmt = side === 'sell' ? depthTrade.filledIn : depthTrade.amountOut;
      out.textContent = '≈ ' + fmt(quoteAmt) + ' ' + code(quote) + ' · ' + t('dex.avgPrice') + ' ' + fmt(baseAmt > 0 ? quoteAmt / baseAmt : NaN)
        + (depthTrade.partial ? ' · ' + t('dex.partial', { n: fmt(depthTrade.filledIn) }) : '');
      return;
    }
    const fill = book ? estimateFill(book, side, size) : null;
    out.textContent = fill
      ? `≈ ${fmt(fill.cost)} ${code(quote)} · ${t('dex.avgPrice')} ${fmt(fill.avgPrice)}${fill.partial ? ` · ${t('dex.partial', { n: fmt(fill.filled) })}` : ''}`
      : t('dex.emptyBook');
  }

  /* ---------------- previews ---------------- */

  function requireAccount(): string | null {
    const addr = accountAddressForTx();
    if (!CLASSIC_ADDRESS_RE.test(addr)) {
      preview = null;
      signNote = escapeHtml(t('dex.needAddress'));
      render();
      return null;
    }
    return addr;
  }

  function invalidatePreview(): void {
    reviewSeq += 1;
    if (!preview && !signing) return;
    signGen += 1;
    signing = false;
    preview = null;
    signNote = '';
    void cancelPendingXamanSign();
    body.querySelector('.dex-preview')?.remove();
  }

  function setPreview(tx: TxJson, summary: string[], warn: string[] = [], orderType: SwapOrderType | 'amm' | 'other' = 'other', trustTokens?: Asset[], signLine = '', explain?: string[]): void {
    slipFail = null;
    slipWatchSeq += 1;
    signGen += 1;
    signing = false;
    void cancelPendingXamanSign();
    const needsLine = tx.TransactionType !== 'TrustSet' && /OfferCreate|Payment|AMMDeposit|AMMWithdraw/.test(tx.TransactionType);
    const watch = trustTokens ?? [base, quote];
    const trust = needsLine ? missingTrust(watch) : null;
    if (ledger === 'xahau' && tx.TransactionType !== 'OfferCancel') summary.push(t('dex.netXahau'));
    preview = { tx, summary, warn, orderType, trust, watch, signLine, explain };
    signNote = '';
    render();
    if (tx.TransactionType === 'TrustSet') {
      revealPreview();
      return;
    }
    if (!document.documentElement.classList.contains('xapp')) return;
    const scroller = document.querySelector<HTMLElement>('#dex-panel');
    if (orderType === 'limit' || orderType === 'market') {
      const pin = signGen;
      const nudge = (): void => {
        if (pin !== signGen || !preview) return;
        revealTradePreview();
      };
      requestAnimationFrame(nudge);
      window.setTimeout(nudge, 80);
      window.setTimeout(nudge, 320);
      return;
    }
    if (scroller) scroller.scrollTop = 0;
  }

  /** The trust-line preview sits under the form. Keep it on screen after the tap. */
  function revealPreview(): void {
    const el = body.querySelector<HTMLElement>('.dex-preview');
    el?.scrollIntoView({ block: 'center', inline: 'nearest' });
  }

  /** After Review in the xApp, keep the preview and its confirm button above the bottom nav. */
  function revealTradePreview(): void {
    const previewEl = body.querySelector<HTMLElement>('.dex-preview');
    if (!previewEl) return;
    const button = previewEl.querySelector<HTMLElement>('[data-dex-sign], [data-trust-sign]');
    const navTop = document.querySelector('#xapp-tabs')?.getBoundingClientRect().top ?? window.innerHeight;
    const limit = navTop - 8;
    const boxTop = previewEl.getBoundingClientRect().top;
    const boxBottom = (button ?? previewEl).getBoundingClientRect().bottom;
    let delta = boxBottom > limit ? boxBottom - limit : 0;
    const scroller = scrollableAncestor(previewEl);
    if (!scroller || Math.abs(delta) < 2) return;
    const scrollerTop = scroller.getBoundingClientRect().top + 8;
    if (boxTop - delta < scrollerTop && boxBottom - boxTop <= limit - scrollerTop) delta = boxTop - scrollerTop;
    scroller.scrollTo({ top: scroller.scrollTop + delta, behavior: 'smooth' });
  }

  function scrollableAncestor(start: HTMLElement): HTMLElement | null {
    let node: HTMLElement | null = start.parentElement;
    while (node) {
      const style = getComputedStyle(node);
      if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 2) return node;
      node = node.parentElement;
    }
    return null;
  }

  /**
   * No trust line for the token: the main button opens the TrustSet flow instead of doing nothing.
   * xApp: the trust-line review (token, issuer, reserve) shows first and its Sign in Xaman opens the sign sheet.
   * Web: the Xaman sign request opens right away, like the Add trust line button.
   */
  function openTrustLineFor(missing: Asset): void {
    const addr = requireAccount();
    if (!addr || !missing.issuer) return;
    const networkNote = xappSignBlock();
    if (networkNote) {
      preview = null;
      signNote = escapeHtml(networkNote);
      render();
      return;
    }
    setPreview(buildTrustSet(ledger, addr, missing, 1e15), [t('dex.addLine', { code: code(missing) }), t('dex.reserveNote'), t('xapp.oneSign')]);
    if (!xappActive()) void sign();
  }

  async function previewTrade(form: HTMLFormElement): Promise<void> {
    const missing = account ? missingTrust([base, quote]) : null;
    if (missing) {
      openTrustLineFor(missing);
      return;
    }
    const addr = requireAccount();
    if (!addr) return;
    if (unreadableAmount(form, orderType === 'limit' ? ['pay', 'price', 'receive'] : ['pay', 'receive'])) {
      signNote = escapeHtml(t('dex.badAmount'));
      render();
      return;
    }
    const seq = ++reviewSeq;
    const gotBook = await awaitSignInputs();
    if (seq !== reviewSeq) return;
    const liveForm = (): HTMLFormElement => body.querySelector<HTMLFormElement>('[data-dex-form="trade"]') ?? form;
    const touchOf = (): number | null => {
      if (!book) return null;
      const s = spread(book);
      const n = side === 'buy' ? s.ask : s.bid;
      return n != null && n > 0 ? n : null;
    };
    if (!gotBook || touchOf() == null) {
      blockUnsigned(t('dex.quoteTimeout'));
      return;
    }
    const payAsset = side === 'sell' ? base : quote;
    const liveNow = liveForm();
    const payNow = num(liveNow.querySelector('[name="pay"]'));
    if (!account?.exists) {
      blockUnsigned(t('dex.balanceTimeout'));
      return;
    }
    if (payIsOver(payAsset, payNow)) {
      preview = null;
      signNote = '';
      signing = false;
      signGen += 1;
      render();
      return;
    }
    const publish = (): boolean => {
      const live = liveForm();
      const pay = num(live.querySelector('[name="pay"]'));
      const ref = touchOf();
      if (ref == null || !(pay > 0)) return false;
      const typed = num(live.querySelector('[name="price"]'));
      if (orderType === 'limit') {
        if (!(typed > 0)) return false;
        const roles = limitRoles(live);
        let used = typed;
        try {
          used = protectivePrice(side, ref, slipFraction(live), 'limit', typed);
        } catch {
          return false;
        }
        const anchor = Math.abs(used - typed) / typed > 1e-9 ? 'price' : limitEdit === 'total' ? 'total' : 'amount';
        const legs = limitOrderAmounts({
          edited: anchor,
          amount: num(roles.amountEl),
          total: num(roles.totalEl),
          price: used,
          base,
          quote,
          ledger,
        });
        if (!legs) return false;
        const payAsset = side === 'buy' ? quote : base;
        const spend = side === 'buy' ? legs.total : legs.amount;
        if (payIsOver(payAsset, spend)) return false;
        if (roles.amountEl) roles.amountEl.value = formatAmountInput(legs.amount, 8);
        if (roles.totalEl) roles.totalEl.value = formatAmountInput(legs.total, 8);
        if (roles.priceEl && used !== typed) roles.priceEl.value = formatAmountInput(used, 8);
        try {
          const tx = buildOffer({
            ledger,
            account: addr,
            side,
            base,
            quote,
            size: legs.amount,
            price: used,
            quoteSize: legs.total,
            type: 'limit',
          });
          const verb = side === 'buy' ? t('dex.buy') : t('dex.sell');
          setPreview(
            tx,
            [`${verb} ${fmt(legs.amount)} ${code(base)} ${t('dex.limit').toLowerCase()}`, `${t('dex.price')}: ${fmt(used, 8)} ${code(quote)}`, t('dex.limitNote'), t('xapp.oneSign')],
            [],
            'limit',
            undefined,
            '',
            [
              `${verb} ${fmt(legs.amount)} ${code(base)} · ${t('dex.limit')}`,
              `${t('dex.price')}: ${fmt(used, 8)} ${code(quote)} / ${code(base)}`,
              `${side === 'buy' ? t('dex.youPay') : t('dex.youReceive')}: ${fmt(legs.total)} ${code(quote)}`,
              t('dex.limitNote'),
              t('xapp.feeLine'),
            ],
          );
          return true;
        } catch (err) {
          signNote = escapeHtml(err instanceof Error ? err.message : String(err));
          render();
          return false;
        }
      }
      let price: number;
      try {
        price = protectivePrice(side, ref, slipFraction(live), 'market');
      } catch {
        return false;
      }
      const size = side === 'sell' ? pay : price > 0 ? pay / price : NaN;
      if (!(size > 0)) return false;
      const warn: string[] = [];
      if (orderType === 'market' && book) {
        const poolNow = quoteAmm();
        const depthNow = quoteHybrid(book, side, pay, poolNow === undefined ? null : poolNow);
        if (depthNow) {
          if (depthNow.partial) warn.push(t('dex.partial', { n: fmt(depthNow.filledIn) }));
        } else {
          const fill = estimateFill(book, side, size);
          if (fill?.partial) warn.push(t('dex.partial', { n: fmt(fill.filled) }));
        }
      }
      try {
        const tx = buildOffer({ ledger, account: addr, side, base, quote, size, price, type: orderType });
        const verb = side === 'buy' ? t('dex.buy') : t('dex.sell');
        setPreview(
          tx,
          [
            `${verb} ${fmt(size)} ${code(base)} ${t('dex.market').toLowerCase()}`,
            `${t('dex.worstPrice')}: ${fmt(price)} ${code(quote)}`,
            `${side === 'buy' ? t('dex.youPayMax') : t('dex.youGetMin')}: ${fmt(size * price)} ${code(quote)}`,
            t('dex.marketNote'),
            t('xapp.oneSign'),
          ],
          warn,
          'market',
          undefined,
          '',
          [
            `${verb} ${fmt(size)} ${code(base)} · ${t('dex.market')}`,
            `${t('dex.worstPrice')}: ${fmt(price, 8)} ${code(quote)} / ${code(base)}`,
            `${side === 'buy' ? t('dex.youPayMax') : t('dex.youGetMin')}: ${fmt(size * price)} ${code(quote)}`,
            `${t('dex.slippage')}: ${fmt(slipFraction(live) * 100, 2)}%`,
            t('dex.marketNote'),
            t('xapp.feeLine'),
          ],
        );
        return true;
      } catch (err) {
        signNote = escapeHtml(err instanceof Error ? err.message : String(err));
        render();
        return false;
      }
    };
    if (!publish() || seq !== reviewSeq || reviewProblem()) return;
    // xApp and web alike: the main "Sign in Xaman" tap opens the Xaman sign sheet right away.
    if (xappActive() && preview) preview.direct = true;
    await sign();
  }

  async function previewSwap(form: HTMLFormElement): Promise<void> {
    const addr = walletSession().address ?? requireAccount();
    if (!addr) return;
    if (unreadableAmount(form, ['pay', 'receive', 'swapSlip'])) {
      signNote = escapeHtml(t('dex.badAmount'));
      render();
      return;
    }
    const from = assetFromKey(form.querySelector<HTMLInputElement>('[name="from"]')!.value);
    const to = assetFromKey(form.querySelector<HTMLInputElement>('[name="to"]')!.value);
    const missing = account ? missingTrust([from, to]) : null;
    if (missing) {
      openTrustLineFor(missing);
      return;
    }
    const seq = ++reviewSeq;
    const gotBook = await awaitSignInputs();
    if (seq !== reviewSeq) return;
    const current = (): HTMLFormElement => body.querySelector<HTMLFormElement>('[data-dex-form="swap"]') ?? form;
    const liveNow = current();
    const fromNow0 = assetFromKey(liveNow.querySelector<HTMLInputElement>('[name="from"]')!.value);
    const toNow0 = assetFromKey(liveNow.querySelector<HTMLInputElement>('[name="to"]')!.value);
    const payCheck = num(liveNow.querySelector('[name="pay"]'));
    let ammMode = false;
    let xRoute0: ReturnType<typeof resolveXahauSwapRoute> = null;
    if (ledger === 'xahau') {
      const match0 = findProtocolXAmmPoolForPair(fromNow0, toNow0);
      if (match0 && !xahauDefiSnap) await loadXahauDefi();
      xRoute0 = resolveXahauSwapRoute(fromNow0, toNow0, payCheck, slipFraction(liveNow));
      ammMode = Boolean(xRoute0 && xRoute0.active === 'amm');
    }
    const swapM0 = swapMarketOf(fromNow0, toNow0);
    const offChart0 = Boolean(swapM0 && !swapMarketIsChart(swapM0));
    if (offChart0 && swapM0) {
      const id0 = marketId(ledger, swapM0);
      if (!swapBookCache.has(id0)) {
        const b0 = await fetchOrderBook(ledger, swapM0.base, swapM0.quote, 60, true).catch(() => null);
        swapBookCache.set(id0, { at: Date.now(), book: b0 });
      }
    }
    const touch0 = offChart0 ? swapTouch(fromNow0, toNow0) : bookUnitPrice(fromNow0, toNow0);
    if (!ammMode && (offChart0 ? touch0 == null : !gotBook || touch0 == null)) {
      blockUnsigned(t('dex.quoteTimeout'));
      return;
    }
    const payNow = num(liveNow.querySelector('[name="pay"]'));
    if (!account?.exists) {
      blockUnsigned(t('dex.balanceTimeout'));
      return;
    }
    if (payIsOver(fromNow0, payNow)) {
      preview = null;
      signNote = '';
      signing = false;
      signGen += 1;
      render();
      return;
    }
    const publish = (): boolean => {
      const live = current();
      const fromNow = assetFromKey(live.querySelector<HTMLInputElement>('[name="from"]')!.value);
      const toNow = assetFromKey(live.querySelector<HTMLInputElement>('[name="to"]')!.value);
      const pay = num(live.querySelector('[name="pay"]'));
      const receive = num(live.querySelector('[name="receive"]'));
      const slip = slipFraction(live);
      if (swapRiskBlocked(live) || assetKey(fromNow) === assetKey(toNow)) {
        signNote = escapeHtml(t('dex.badSwap'));
        render();
        return false;
      }
      if (ammMode && xRoute0) {
        if (!(pay > 0)) {
          signNote = escapeHtml(t('dex.badSwap'));
          render();
          return false;
        }
        const poolState = xRoute0.poolView?.state;
        const q = poolState ? quoteProtocolXAmmSwap(poolState, xRoute0.match.direction, pay, slip) : null;
        if (!q || !(q.amountOut > 0)) {
          blockUnsigned(t('dex.quoteTimeout'));
          return false;
        }
        try {
          const tx = buildXahauAmmSwapTx({
            account: addr,
            pool: xRoute0.match.pool,
            direction: xRoute0.match.direction,
            amountIn: pay,
            minOut: q.minOut,
          });
          setPreview(
            tx,
            [
              t('dex.tabSwap') + ' · ' + t('xdefi.routeAmm') + ' (' + xRoute0.match.pool.lpCode + ')',
              t('dex.youPay') + ': ' + fmt(pay, 6) + ' ' + code(fromNow),
              t('dex.youReceive') + ': ≈ ' + fmt(q.amountOut, 6) + ' ' + code(toNow),
              t('dex.minReceived') + ': ' + fmt(q.minOut, 6) + ' ' + code(toNow),
              t('xdefi.swapAmmNote'),
              t('xapp.oneSign'),
            ],
            [],
            'market',
            [toNow, fromNow],
            '',
            [
              t('dex.tabSwap') + ' · ' + t('xdefi.routeAmm') + ' (' + xRoute0.match.pool.lpCode + ')',
              t('dex.youPay') + ': ' + fmt(pay, 6) + ' ' + code(fromNow),
              t('dex.youReceive') + ': ≈ ' + fmt(q.amountOut, 6) + ' ' + code(toNow),
              t('dex.minReceived') + ': ' + fmt(q.minOut, 6) + ' ' + code(toNow),
              t('dex.slippage') + ': ' + fmt(slip * 100, 2) + '%',
              t('xdefi.swapAmmNote'),
            ],
          );
          return true;
        } catch (err) {
          signNote = escapeHtml(err instanceof Error ? err.message : String(err));
          render();
          return false;
        }
      }
      const swapM = swapMarketOf(fromNow, toNow);
      const offChart = Boolean(swapM && !swapMarketIsChart(swapM));
      const unit = offChart ? swapTouch(fromNow, toNow) : bookUnitPrice(fromNow, toNow);
      const payingBase = swapM ? swapM.payingBase : assetKey(fromNow) === assetKey(base) && assetKey(toNow) === assetKey(quote);
      const offerBase = swapM ? swapM.base : base;
      const offerQuote = swapM ? swapM.quote : quote;
      const offerBook = swapMarketBook(swapM);
      if (!(unit != null && unit > 0)) return false;
      const offerSide: 'buy' | 'sell' = payingBase ? 'sell' : 'buy';
      // Buy: size the offer from the quote amount paid, so a better AMM quote never raises the max spend.
      const size = payingBase ? (pay > 0 ? pay : receive / unit) : pay > 0 ? pay / unit : receive > 0 ? receive : pay / unit;
      if (!(size > 0)) return false;
      try {
        const fill = offerBook ? estimateFill(offerBook, offerSide, size) : null;
        const depthSwap = hybridOut(fromNow, toNow, pay);
        const impact = depthSwap && depthSwap.outPerIn > 0
          ? priceImpactPct(unit, payingBase ? depthSwap.outPerIn : 1 / depthSwap.outPerIn)
          : priceImpactPct(unit, fill?.avgPrice && fill.avgPrice > 0 ? fill.avgPrice : unit);
        const gotNow = receive > 0 ? receive : payingBase ? pay * unit : unit > 0 ? pay / unit : NaN;
        const expected = unit;
        const payAmt = pay > 0 ? pay : payingBase ? size : size * unit;
        const minOut = minimumReceived(gotNow, slip * 100);
        const swapPaths = ledger === 'xrpl' && !isNative(fromNow, ledger) && !isNative(toNow, ledger)
          ? [[{ currency: 'XRP' }]]
          : undefined;
        const tx = buildSwap({
          ledger,
          account: addr,
          from: fromNow,
          to: toNow,
          receive: gotNow,
          sendMax: payAmt,
          deliverMin: minOut > 0 ? minOut : undefined,
          paths: swapPaths,
        });
        setPreview(
          tx,
          swapPreviewLines({
            pair: code(offerQuote) === 'XRP' || code(offerQuote) === 'XAH' ? code(offerBase) : `${code(offerBase)}/${code(offerQuote)}`,
            amount: `${fmt(size)} ${code(offerBase)}`,
            rate: `${fmt(expected, 8)} ${code(offerQuote)}`,
            priceImpactPct: impact,
            slippagePct: Math.round(slip * 1000) / 10,
          }).concat(t('xapp.oneSign')),
          [],
          swapOrder,
          [toNow, fromNow],
          '',
          [
            `${t('dex.tabSwap')} · ${swapOrder === 'limit' ? t('dex.limit') : t('dex.market')}`,
            `${t('dex.youPay')}: ${fmt(pay)} ${code(fromNow)}`,
            `${t('dex.youReceive')}: ${swapOrder === 'limit' ? '' : '≈ '}${fmt(gotNow)} ${code(toNow)}`,
            `${t('dex.rate')}: 1 ${code(fromNow)} = ${fmt(pay > 0 && gotNow > 0 ? gotNow / pay : NaN, 8)} ${code(toNow)}`,
            ...(swapOrder === 'market' ? [`${t('dex.slippage')}: ${fmt(slip * 100, 2)}%`] : [t('dex.limitNote')]),
            t('xapp.feeLine'),
          ],
        );
        return true;
      } catch (err) {
        signNote = escapeHtml(err instanceof Error ? err.message : String(err));
        render();
        return false;
      }
    };
    if (!publish() || seq !== reviewSeq || reviewProblem()) return;
    // xApp and web alike: the main "Sign in Xaman" tap opens the Xaman sign sheet right away.
    if (xappActive() && preview) preview.direct = true;
    await sign();
  }

  function previewDeposit(form: HTMLFormElement): void {
    const addr = requireAccount();
    if (!addr || !amm) return;
    // No trust line: open the TrustSet flow first. Without the line the token balance is 0, so the amount checks would stop here.
    const missingLine = missingTrust(ammAssets === 'quote' ? [quote] : ammAssets === 'base' ? [base] : [base, quote]);
    if (missingLine) {
      openTrustLineFor(missingLine);
      return;
    }
    if (unreadableAmount(form, ['a', 'b'])) {
      signNote = escapeHtml(t('dex.badAmount'));
      render();
      return;
    }
    const a = ammAssets === 'quote' ? NaN : num(form.querySelector('[name="a"]'));
    const b = ammAssets === 'base' ? NaN : num(form.querySelector('[name="b"]'));
    const fail = (note: string): void => {
      preview = null;
      signNote = escapeHtml(note);
      render();
    };
    if (ammAssets === 'both' && (!(a > 0) || !(b > 0))) return fail(t('amm.needAmount'));
    if (ammAssets === 'base' && !(a > 0)) return fail(t('amm.needAmount'));
    if (ammAssets === 'quote' && !(b > 0)) return fail(t('amm.needAmount'));
    if (ammAssets !== 'quote' && payIsOver(base, a)) return fail(t('dex.spendMax', { n: formatAmountInput(ammSpend(base), 6), code: code(base) }));
    if (ammAssets !== 'base' && payIsOver(quote, b)) return fail(t('dex.spendMax', { n: formatAmountInput(ammSpend(quote), 6), code: code(quote) }));
    try {
      const tx = ammAssets === 'both'
        ? buildAmmDeposit(addr, base, quote, a, b)
        : ammAssets === 'base'
          ? buildAmmDeposit(addr, base, quote, a, null)
          : buildAmmDeposit(addr, base, quote, null, b);
      void signAmmDirect(tx, ammAssets === 'quote' ? [quote] : ammAssets === 'base' ? [base] : [base, quote]);
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    }
  }

  function lpHeld(): number {
    if (!amm || !account) return 0;
    return account.lines.find((l) => l.issuer === amm!.account && l.currency === amm!.lpCurrency)?.value ?? 0;
  }

  function previewWithdraw(form: HTMLFormElement): void {
    const addr = requireAccount();
    if (!addr || !amm) return;
    if (unreadableAmount(form, ['lp'])) {
      signNote = escapeHtml(t('dex.badAmount'));
      render();
      return;
    }
    const held = lpHeld();
    const lp = num(form.querySelector('[name="lp"]'));
    if (!(held > 0)) {
      preview = null;
      signNote = escapeHtml(t('amm.noLp'));
      render();
      return;
    }
    if (!(lp > 0)) {
      preview = null;
      signNote = escapeHtml(t('amm.needAmount'));
      render();
      return;
    }
    if (lp > held * (1 + 1e-9)) {
      preview = null;
      signNote = escapeHtml(`${t('amm.lpBalance')}: ${fmt(held)}`);
      render();
      return;
    }
    const all = form.dataset.withdrawAll === '1' || lp >= held * (1 - 1e-9);
    const tx = all
      ? buildAmmWithdraw(addr, base, quote, { all: true })
      : buildAmmWithdraw(addr, base, quote, { lpTokens: lp, lpCurrency: amm.lpCurrency, lpIssuer: amm.lpIssuer });
    void signAmmDirect(tx, [base, quote]);
  }

  /** Build is done: set a direct (no review screen) preview and open Xaman right away. */
  async function signAmmDirect(tx: TxJson, watch: Asset[]): Promise<void> {
    signGen += 1;
    signing = false;
    void cancelPendingXamanSign();
    preview = { tx, summary: [], warn: [], orderType: 'amm', trust: missingTrust(watch), watch, signLine: '', direct: true };
    signNote = '';
    if (preview.trust) {
      openTrustLineFor(preview.trust);
      return;
    }
    render();
    await sign();
  }

  function txLink(hash: string): string {
    const href = ledger === 'xrpl' ? xrpscanTxUrl(hash) : explorerTxUrl(ledger, hash);
    return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(short(hash))}</a>`;
  }

  async function signTrustLine(): Promise<void> {
    if (signing || !preview?.trust) return;
    const networkNote = xappSignBlock();
    if (networkNote) {
      signNote = escapeHtml(networkNote);
      render();
      return;
    }
    const addr = accountAddressForTx();
    if (!CLASSIC_ADDRESS_RE.test(addr)) {
      signNote = escapeHtml(t('dex.needAddress'));
      render();
      return;
    }
    if (account?.exists) {
      const need = nativeNeedXrp({ TransactionType: 'TrustSet', Fee: '12' }) + account.reserveInc;
      if (spendableNative(account.native, account.reserve) + 1e-9 < need) {
        signNote = escapeHtml(t('dex.lowReserve', { code: NATIVE[ledger] }));
        render();
        return;
      }
    }
    const token = preview.trust;
    const gen = signGen;
    signing = true;
    render();
    try {
      let tx = buildTrustSet(ledger, addr, token, 1e15);
      const net = getDexNetwork(ledger);
      if (net) {
        try {
          const led = await Promise.race([
            ledgerRpc<{ ledger_index?: number; ledger?: { ledger_index?: string | number } }>(net, 'ledger', { ledger_index: 'validated' }),
            new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1500)),
          ]);
          const idx = Number(led?.ledger_index ?? led?.ledger?.ledger_index);
          if (Number.isFinite(idx)) tx = withLastLedger(tx, idx);
        } catch {
          /* the wallet can still fill the last ledger */
        }
      }
      if (gen !== signGen) return;
      signNote = escapeHtml(t('dex.openXaman'));
      render();
      const res = await signWithWallet(ledger, tx);
      if (!res.signed) {
        if (gen === signGen) signNote = escapeHtml(t('dex.rejected'));
        return;
      }
      // Xaman said "signed": that is final. The line shows up in the account after the balance refresh.
      if (gen === signGen) signNote = signedNote();
      refreshAfterSign();
    } catch (err) {
      if (gen !== signGen) return;
      signNote = escapeHtml(err instanceof Error ? err.message : String(err));
    } finally {
      if (gen === signGen) {
        signing = false;
        render();
      }
    }
  }

  function showNetNote(text: string): void {
    const el = root.querySelector<HTMLElement>('#xapp-net-note');
    if (!el) return;
    el.hidden = !text;
    el.textContent = text;
  }

  function xappSignBlock(): string | null {
    if (!xappActive()) return null;
    if (xappUnsupportedNetwork()) return t('xapp.onlyMain');
    const live = currentXappLedger();
    if (!live || live !== ledger) return t('xapp.switchNetwork');
    return null;
  }

  async function sign(): Promise<void> {
    if (signing || !preview) return;
    const networkNote = xappSignBlock();
    if (networkNote) {
      signNote = escapeHtml(networkNote);
      render();
      return;
    }
    if (preview.trust && account && !hasLine(preview.trust)) {
      const missing = preview.trust;
      if (preview.tx.TransactionType !== 'TrustSet') openTrustLineFor(missing);
      return;
    }
    if (preview.orderType !== 'other' && swapRiskBlocked()) return;
    const gen = signGen;
    signing = true;
    const pending = preview;
    const net = getDexNetwork(ledger);
    const show = (): void => {
      render();
      if (pending.tx.TransactionType === 'TrustSet') revealPreview();
    };
    signNote = escapeHtml(t('dex.openXaman'));
    show();
    try {
      let idx = NaN;
      if (net) {
        try {
          const led = await Promise.race([
            ledgerRpc<{ ledger_index?: number; ledger?: { ledger_index?: string | number } }>(net, 'ledger', { ledger_index: 'validated' }),
            new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1500)),
          ]);
          idx = Number(led?.ledger_index ?? led?.ledger?.ledger_index);
        } catch {
          idx = NaN;
        }
      }
      const single = Number.isFinite(idx) ? withLastLedger(pending.tx, idx) : pending.tx;
      if (gen !== signGen) return;
      const tx = single;
      if (account?.exists) {
        const extra = tx.TransactionType === 'TrustSet' ? account.reserveInc : 0;
        const need = nativeNeedXrp(tx) + extra;
        const free = spendableNative(account.native, account.reserve);
        if (free + 1e-9 < need) {
          signNote = escapeHtml(t('dex.lowReserve', { code: NATIVE[ledger] }));
          show();
          return;
        }
      }
      signNote = escapeHtml(t('dex.openXaman'));
      const problem = reviewProblem();
      if (problem) {
        signNote = escapeHtml(problem);
        signing = false;
        show();
        return;
      }
      show();
      let res: Awaited<ReturnType<typeof signWithWallet>>;
      try {
        res = await signWithWallet(ledger, tx);
      } catch (err) {
        const detail = err instanceof Error ? { name: err.name, message: err.message, stack: err.stack } : err;
        console.error('Xaman error', detail);
        throw err;
      }
      if (!res.signed) {
        if (gen !== signGen) return;
        const why = res.reason === 'network' ? t('xapp.networkMismatch') : res.reason === 'timeout' ? t('xapp.expired') : res.reason === 'unconfirmed' ? t('xapp.unconfirmed') : t('xapp.rejected');
        // Red for a clear "not sent". Amber only when Xaman never told us what happened.
        signNote = `<div class="dex-result ${res.reason === 'unconfirmed' ? 'is-wait' : 'is-down'}" role="status"><p>${escapeHtml(why)}</p></div>`;
        show();
        return;
      }
      // Xaman said "signed": that is the answer, shown at once and final. The form is free again, and the
      // balance refresh starts right now (the ledger result is not looked up).
      refreshAfterSign();
      if (gen !== signGen) return;
      signNote = signedNote(res.txid);
      const watchTab: 'swap' | 'trade' | null =
        pending.tx.TransactionType === 'Payment' && tab === 'swap' ? 'swap'
        : pending.tx.TransactionType !== 'OfferCreate' ? null
        : tab === 'trade' && orderType === 'market' ? 'trade' : null;
      const usedSlip = watchTab ? swapSlipPct(body.querySelector<HTMLFormElement>(`[data-dex-form="${watchTab}"]`)) : NaN;
      preview = null;
      if (watchTab) watchSwapResult(res.txid, res.engineResult, accountAddressForTx(), usedSlip, Date.now(), watchTab);
    } catch (err) {
      if (gen !== signGen) return;
      signNote = escapeHtml(err instanceof Error ? err.message : String(err));
    } finally {
      if (gen === signGen) {
        signing = false;
        render();
      }
    }
  }

  /** What Xaman told us: signed. Neutral, no claim about the ledger result. */
  function slipFailHtml(): string {
    if (!slipFail) return '';
    const pct = slipPctText(slipFail.pct);
    const canBump = slipFail.next > slipFail.pct + 1e-9;
    const btn = canBump ? `<button type="button" class="dex-mini slip-bump" data-slip-bump="${slipFail.next}">${escapeHtml(t('dex.slipRaise', { pct: slipPctText(slipFail.next) }))}</button>` : '';
    return `<div class="dex-note slip-fail" role="status" data-slip-fail><p>${escapeHtml(t('dex.slipFailed', { pct }))}</p>${btn}</div>`;
  }

  /**
   * After a signed swap: find out whether the ledger rejected it for slippage, without slowing the
   * "signed" message. Uses the engine code Xaman sent, else the tx by hash, else (xApp, which does not
   * wait for the ledger result) the account's newest transactions a few seconds later.
   */
  function watchSwapResult(txid: string | undefined, engine: string | undefined, addr: string, pct: number, since: number, forTab: 'swap' | 'trade' = 'swap'): void {
    const seq = ++slipWatchSeq;
    slipFail = null;
    const led = ledger;
    const net = getDexNetwork(led);
    if (!net) return;
    const report = (code: string): void => {
      if (seq !== slipWatchSeq || led !== ledger || !isSlippageFailureCode(code)) return;
      slipFail = { pct, next: nextSlippageStep(pct), tab: forTab };
      if (!signing) render();
    };
    if (engine) {
      report(engine);
      return;
    }
    const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
    void (async () => {
      if (txid) {
        for (let i = 0; i < 4; i += 1) {
          await sleep(i === 0 ? 2500 : 3000);
          if (seq !== slipWatchSeq) return;
          try {
            const res = await ledgerRpc<{ validated?: boolean; meta?: { TransactionResult?: string } | string }>(net, 'tx', { transaction: txid, binary: false });
            const meta = res.meta;
            const code = meta && typeof meta === 'object' ? meta.TransactionResult : undefined;
            if (code && res.validated !== false) {
              report(code);
              return;
            }
          } catch {
            /* not in a ledger yet */
          }
        }
        return;
      }
      if (!CLASSIC_ADDRESS_RE.test(addr)) return;
      for (let i = 0; i < 3; i += 1) {
        await sleep(i === 0 ? 5000 : 4000);
        if (seq !== slipWatchSeq) return;
        try {
          const res = await ledgerRpc<{ transactions?: Array<{ tx?: Record<string, unknown>; tx_json?: Record<string, unknown>; meta?: { TransactionResult?: string }; close_time_iso?: string }> }>(
            net,
            'account_tx',
            { account: addr, limit: 5, ledger_index_min: -1, ledger_index_max: -1, forward: false, binary: false },
          );
          // The newest OfferCreate this account sent after the signature (Ripple epoch starts 2000-01-01).
          const sinceRipple = since / 1000 - 946684800 - 20;
          for (const item of res.transactions ?? []) {
            const tx = (item.tx_json ?? item.tx ?? {}) as Record<string, unknown>;
            if (tx.Account !== addr) continue;
            const date = Number(tx.date);
            if (Number.isFinite(date) && date < sinceRipple) return;
            const expectedType = forTab === 'swap' ? 'Payment' : 'OfferCreate';
            if (tx.TransactionType !== expectedType) continue;
            const code = item.meta?.TransactionResult;
            if (code) report(code);
            return;
          }
        } catch {
          /* try again */
        }
      }
    })();
  }

  function signedNote(txid?: string): string {
    const link = txid ? `<p>${txLink(txid)}</p>` : '';
    return `<div class="dex-result" role="status" data-sign-signed><p>${escapeHtml(t('xapp.signed'))}</p>${link}</div>`;
  }

  let postSignTimers: number[] = [];
  let balanceSeq = 0;

  /** Balances only (account_info + trust lines, first priority), painted without touching a field being typed in. */
  async function refreshBalanceNow(): Promise<void> {
    const addr = watchAddress();
    if (!CLASSIC_ADDRESS_RE.test(addr)) return;
    const seq = ++balanceSeq;
    const led = ledger;
    try {
      const snap = await fetchAccount(led, addr);
      if (seq !== balanceSeq || led !== ledger || addr !== watchAddress()) return;
      account = snap;
      accountErr = '';
      // A trust line that was just signed is there now: the order can go on.
      if (preview?.trust && hasLine(preview.trust)) preview.trust = null;
      if (tab === 'trade' || tab === 'swap') refreshBookView();
      else paintAccountRows();
    } catch {
      /* the next step of the sequence reads again */
    }
  }

  /**
   * Right after Xaman says "signed": the balance first, with nothing else competing.
   * A ledger closes every 3-5 s, so the first read is often still the old balance:
   *   0 s    balances (account + trust lines)
   *   3.5 s  balances again + order book
   *   8 s    everything: holdings with prices, open offers, history, order book
   * A new sign clears the timers of the previous one.
   */
  function refreshAfterSign(): void {
    for (const id of postSignTimers) window.clearTimeout(id);
    postSignTimers = [];
    void refreshBalanceNow();
    postSignTimers.push(
      window.setTimeout(() => {
        if (!visible) return;
        void refreshBalanceNow();
        void loadBook();
      }, 3_500),
      window.setTimeout(() => {
        if (!visible) return;
        void refreshAccount();
        void loadBook();
      }, 8_000),
    );
  }

  let holdingsFlight: Promise<void> | null = null;
  let holdingsKey = '';

  function paintAccountRows(): void {
    if (tab !== 'account') return;
    const top = body.scrollTop;
    render();
    body.scrollTop = top;
  }

  function showCachedHoldings(addr: string): boolean {
    const cached = readHoldingsCache(ledger, addr);
    if (!cached) return false;
    account = cached.account;
    liveOffers = cached.offers;
    offersLoaded = true;
    offersErr = '';
    accountErr = '';
    return true;
  }

  /** Balances, trust lines, and open offers. Prices start as soon as the lines exist. */
  function loadHoldings(addr: string): Promise<void> {
    const key = `${ledger}:${addr}`;
    if (holdingsFlight && holdingsKey === key) return holdingsFlight;
    holdingsKey = key;
    const seq = ++priceSeq;
    const led = ledger;
    holdingsFlight = (async () => {
      const offersP = Promise.allSettled([fetchOpenOffers(led, addr)]).then(([r]) => r);
      const snapR = (await Promise.allSettled([fetchAccount(led, addr)]))[0];
      if (seq !== priceSeq) return;
      let firstPass: Promise<boolean> | null = null;
      if (snapR.status === 'fulfilled') {
        account = snapR.value;
        accountErr = '';
        paintAccountRows();
        // Prices start now, from the trust lines. They do not wait for the open offers.
        firstPass = loadTokenPrices(seq);
      } else if (!account) {
        accountErr = snapR.reason instanceof Error ? snapR.reason.message : String(snapR.reason);
      }
      const offersR = await offersP;
      if (seq !== priceSeq) return;
      if (firstPass) {
        const lineKeys = new Set(account?.lines.map((l) => `${decodeXrplCurrency(l.currency)}.${l.issuer}`) ?? []);
        const offerOnly =
          offersR.status === 'fulfilled' &&
          offersR.value.some((o) =>
            [o.gets, o.pays].some((a) => a.issuer && !lineKeys.has(`${decodeXrplCurrency(a.currency)}.${a.issuer}`)),
          );
        // Rare: an offer for a token without a trust line. Price the whole set once more.
        if (offerOnly) {
          liveOffers = offersR.value;
          firstPass = firstPass.then((ok) => (seq !== priceSeq ? ok : loadTokenPrices(seq)));
        }
        void firstPass.then((ok) => {
          if (seq !== priceSeq || !ok) return;
          pricesReady = true;
          paintAccountRows();
        });
      }
      if (offersR.status === 'fulfilled') {
        liveOffers = offersR.value;
        offersErr = '';
        offersLoaded = true;
        paintAccountRows();
      } else if (!offersLoaded) {
        offersErr = offersR.reason instanceof Error ? offersR.reason.message : String(offersR.reason);
        offersLoaded = true;
      }
      if (seq === priceSeq && account && offersR.status === 'fulfilled') writeHoldingsCache(led, addr, account, liveOffers);
    })().finally(() => {
      holdingsFlight = null;
    });
    return holdingsFlight;
  }

  async function refreshAccount(): Promise<void> {
    const addr = watchAddress();
    const scope = `${ledger}:${addr}`;
    if (scope !== pricedAddr) {
      tokenPrices.clear();
      pricesReady = false;
      pricedAddr = scope;
      if (sidePnl && (sidePnl.address !== addr || sidePnl.ledger !== ledger)) sidePnl = null;
      if (!CLASSIC_ADDRESS_RE.test(addr) || !showCachedHoldings(addr)) {
        account = null;
        liveOffers = [];
        offersLoaded = false;
        offersErr = '';
        accountErr = '';
      }
    }
    if (CLASSIC_ADDRESS_RE.test(addr)) seedHistory(addr);
    else historyHtml = '';
    const showAccount = xappActive()
      ? document.documentElement.dataset.xappTab === 'activity'
      : tab === 'account';
    if (showAccount) requestPnl(addr);
    if (CLASSIC_ADDRESS_RE.test(addr) && (showAccount || xappActive() || tab === 'account')) {
      void loadOffersAndHistory();
      void loadHoldings(addr);
    }
    if (ledger === 'xahau' && (tab === 'swap' || tab === 'account' || showAccount)) {
      const defiAddr = CLASSIC_ADDRESS_RE.test(addr) ? addr : (walletSession().address ?? null);
      void loadXahauDefi(false, defiAddr).then(() => {
        if (ledger !== 'xahau') return;
        if (tab === 'swap') {
          const f = body.querySelector<HTMLFormElement>('[data-dex-form="swap"]');
          if (f) paintSwapQuote(f);
        } else if ((tab === 'account' || showAccount) && !formFieldFocused()) {
          render();
        }
      });
    }
    if (tab === 'account') render();
    if (tab === 'amm') {
      await loadAmm();
      // A refresh must not replace the field the user is typing in.
      if (!formFieldFocused()) render();
    }
  }

  /* ---------------- events ---------------- */

  /** Pair id for a held token: token vs the ledger's native coin; the native coin itself opens the ledger's default pair. */
  function heldPairId(key: string): string {
    const asset = assetFromKey(key);
    const quote = NATIVE[ledger] === 'XAH' ? 'XAH' : 'XRP';
    const raw = asset.issuer
      ? `gt:${ledger}:${asset.currency}.${asset.issuer}_${quote}`
      : DEFAULT_PAIRS[ledger]?.id;
    return raw ? (lookupDexPair(raw)?.id ?? raw) : '';
  }

  function openHeldPair(key: string): void {
    const id = heldPairId(key);
    if (id) document.dispatchEvent(new CustomEvent('opencharts:open-pair', { detail: id }));
  }

  /** Bring the chart on screen: the Chart tab in the xApp; on a phone the chart view (closing the list sheet); on desktop scroll to it. */
  function showHeldChart(): void {
    if (xappActive()) {
      document.querySelector<HTMLButtonElement>('[data-xapp-panel="chart"]')?.click();
      return;
    }
    const app = document.querySelector<HTMLElement>('#app');
    if (app?.classList.contains('phone-panel')) {
      // The full-screen list sheet covers the chart on a phone; close it so the chart is visible.
      app.classList.remove('phone-panel');
      window.dispatchEvent(new Event('opencharts-resize'));
    }
    const chart = document.querySelector<HTMLElement>('.chart-column');
    chart?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openHeldInTrade(key: string): void {
    const id = heldPairId(key);
    document.querySelector<HTMLButtonElement>('[data-xapp-panel="trade"]')?.click();
    if (id) document.dispatchEvent(new CustomEvent('opencharts:open-pair', { detail: id }));
  }

  root.addEventListener('click', (ev) => {
    const el = ev.target as HTMLElement;
    const pickBtn = el.closest<HTMLButtonElement>('[data-token-pick]');
    if (pickBtn?.dataset.tokenPick) {
      ev.preventDefault();
      void openTokenPicker(pickBtn.dataset.tokenPick as PickSide);
      return;
    }
    const go = el.closest<HTMLButtonElement>('[data-sign-main]');
    if (go) {
      ev.preventDefault();
      if (go.disabled || mainSignBusy || signing) return;
      const form = go.closest<HTMLFormElement>('form');
      if (!form) return;
      const kind = form.dataset.dexForm ?? '';
      if (kind === 'trade' || kind === 'swap') void runMainSign(kind, form);
      return;
    }
    const net = el.closest<HTMLElement>('[data-dex-net]');
    if (net) {
      const id = net.dataset.dexNet as LedgerId;
      if (xappActive()) {
        const live = currentXappLedger();
        if (xappUnsupportedNetwork()) showNetNote(t('xapp.onlyMain'));
        else if (id !== (live ?? ledger)) showNetNote(t('xapp.switchNetwork'));
        else showNetNote('');
        return;
      }
      if (id !== ledger) netSlot.fn(id);
      return;
    }
    const sortBtn = el.closest<HTMLButtonElement>('[data-hold-sort]');
    if (sortBtn?.dataset.holdSort) {
      const next = sortBtn.dataset.holdSort as typeof holdSort;
      if (holdSort === next) holdDir = holdDir === 'desc' ? 'asc' : 'desc';
      else {
        holdSort = next;
        holdDir = 'desc';
      }
      holdPage = 0;
      render();
      return;
    }
    const pageBtn = el.closest<HTMLButtonElement>('[data-hold-page]');
    if (pageBtn?.dataset.holdPage) {
      holdPage = Math.max(0, holdPage + Number(pageBtn.dataset.holdPage));
      render();
      return;
    }
    const copyAddr = el.closest<HTMLButtonElement>('[data-copy-addr]');
    if (copyAddr?.dataset.copyAddr) {
      void navigator.clipboard?.writeText(copyAddr.dataset.copyAddr);
      return;
    }
    // An LP holding is a pool share: open its pool on the AMM tab instead of Handel / Swap.
    const lpCard = el.closest<HTMLElement>('.hold-card[data-hold-lp]');
    if (lpCard?.dataset.holdLp && !el.closest('[data-hold-page]')) {
      openLpPool(lpCard.dataset.holdLp, lpPoolPairId(ledger, lpCard.dataset.holdLp));
      return;
    }
    const swapBtn = el.closest<HTMLElement>('[data-hold-swap]');
    if (swapBtn) {
      // Open Trade for the token on this card (token/XRP, or token/XAH on Xahau),
      // the same way tapping the card or picking it from the token list does.
      const key = swapBtn.dataset.holdSwap;
      if (xappActive() && key) {
        openHeldInTrade(key);
        return;
      }
      if (key) openHeldPair(key);
      tab = 'trade';
      rememberDexTab(tab);
      invalidatePreview();
      render();
      void loadBook();
      void refreshAccount();
      return;
    }
    const chartBtn = el.closest<HTMLElement>('[data-hold-chart]');
    if (chartBtn?.dataset.holdChart) {
      const key = chartBtn.dataset.holdChart;
      // Switch to this token's pair (token/XRP, or token/XAH on Xahau; the native coin opens the
      // ledger's default pair, e.g. XRP/RLUSD) and show the chart straight away.
      openHeldPair(key);
      showHeldChart();
      return;
    }
    const held = el.closest<HTMLElement>('.hold-card');
    if (held && xappActive()) {
      const key = held.querySelector<HTMLElement>('[data-hold-chart]')?.dataset.holdChart;
      if (key) openHeldInTrade(key);
      return;
    }
    const lpRow = el.closest<HTMLElement>('[data-acct-pool]');
    if (lpRow?.dataset.acctPool) {
      openLpPool(lpRow.dataset.acctPool, lpRow.dataset.acctPoolPair ?? '');
      return;
    }
    const acct = el.closest<HTMLElement>('[data-acct]');
    if (acct?.dataset.acct) {
      acctTab = acct.dataset.acct as AcctTab;
      render();
      return;
    }
    const tb = el.closest<HTMLElement>('[data-dex-tab]');
    if (tb) {
      tab = tb.dataset.dexTab as Tab;
      rememberDexTab(tab);
      invalidatePreview();
      render();
      if (tab === 'book' || tab === 'trade' || tab === 'swap' || bookView) void loadBook();
      if (tab === 'account' || tab === 'swap' || tab === 'trade') void refreshAccount();
      if (tab === 'amm') {
        void loadAmm().then(render);
        void loadAccount().then(render);
      }
      return;
    }
    if (el.closest('[data-flip]')) {
      side = side === 'buy' ? 'sell' : 'buy';
      render();
      return;
    }
    const spend = el.closest<HTMLButtonElement>('[data-spend-max]');
    if (spend?.dataset.spendMax) {
      const form = spend.closest<HTMLFormElement>('form');
      const input = form?.querySelector<HTMLInputElement>('[name="pay"]');
      if (input && form) {
        input.value = spend.dataset.spendMax;
        if (form.dataset.dexForm === 'trade') limitEdit = side === 'buy' ? 'total' : 'amount';
        if (form.dataset.dexForm === 'swap') paintSwapQuote(form);
        else updateEstimate();
      }
      return;
    }
    const payBal = el.closest<HTMLButtonElement>('[data-pay-bal]');
    if (payBal) {
      const form = payBal.closest<HTMLFormElement>('form');
      const input = form?.querySelector<HTMLInputElement>('[name="pay"]');
      if (input && form) {
        const isSwap = form.dataset.dexForm === 'swap';
        const asset = isSwap ? swapSelection(form).from : side === 'buy' ? quote : base;
        const max = spendableOf(asset) ?? balanceOf(asset);
        if (max != null) {
          input.value = formatAmountInput(leaveDust(asset, max), 8);
          if (form.dataset.dexForm === 'trade') limitEdit = side === 'buy' ? 'total' : 'amount';
          if (isSwap) paintSwapQuote(form);
          else updateEstimate();
        }
      }
      return;
    }
        const routePick = el.closest<HTMLElement>('[data-xahau-route-pick]');
    if (routePick?.dataset.xahauRoutePick) {
      xahauSwapRoute = routePick.dataset.xahauRoutePick as 'book' | 'amm';
      const form = routePick.closest<HTMLFormElement>('[data-dex-form="swap"]');
      if (form) paintSwapQuote(form);
      invalidatePreview();
      return;
    }
    if (el.closest('[data-xdefi-open-tab]')) {
      tab = 'amm';
      rememberDexTab(tab);
      invalidatePreview();
      render();
      void loadAmm().then(render);
      return;
    }
const xdefiSub = el.closest<HTMLButtonElement>('[data-xdefi-sub]');
    if (xdefiSub?.dataset.xdefiSub) {
      const next = xdefiSub.dataset.xdefiSub as XahauDefiSubTab;
      if (next === 'staking' || next === 'pools' || next === 'lending') {
        xahauDefiUi.subTab = next;
        xahauDefiUi.note = ''; xahauDefiUi.noteFor = ''; clearXahauDefiConfirm();
        render();
      }
      return;
    }
    const xdefiPool = el.closest<HTMLButtonElement>('[data-xdefi-pool]');
    if (xdefiPool?.dataset.xdefiPool) {
      const pid = xdefiPool.dataset.xdefiPool;
      if (pid === 'elp' || pid === 'xlp' || pid === 'rlp') {
        xahauDefiUi.selectedPoolId = pid;
        xahauDefiUi.note = ''; xahauDefiUi.noteFor = ''; clearXahauDefiConfirm();
        render();
      }
      return;
    }
    const xdefiPoolMode = el.closest<HTMLButtonElement>('[data-xdefi-pool-mode]');
    if (xdefiPoolMode?.dataset.xdefiPoolMode === 'add' || xdefiPoolMode?.dataset.xdefiPoolMode === 'rem') {
      xahauDefiUi.poolMode = xdefiPoolMode.dataset.xdefiPoolMode;
      xahauDefiUi.note = ''; xahauDefiUi.noteFor = ''; clearXahauDefiConfirm();
      render();
      return;
    }
    const xdefiLend = el.closest<HTMLButtonElement>('[data-xdefi-lend]');
    if (xdefiLend?.dataset.xdefiLend === 'lxh' || xdefiLend?.dataset.xdefiLend === 'lev') {
      xahauDefiUi.selectedLendingId = xdefiLend.dataset.xdefiLend;
      xahauDefiUi.note = ''; xahauDefiUi.noteFor = ''; clearXahauDefiConfirm();
      render();
      return;
    }
    const xdefiFill = el.closest<HTMLButtonElement>('[data-xdefi-fill]');
    if (xdefiFill?.dataset.xdefiFill) {
      const form = xdefiFill.closest<HTMLFormElement>('form');
      const card = xdefiFill.closest<HTMLElement>('.xdefi-amount');
      const input = card?.querySelector<HTMLInputElement>('input') ?? form?.querySelector<HTMLInputElement>('input[type="text"]');
      if (input) {
        input.value = xdefiFill.dataset.xdefiFill;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return;
    }
    const xdefiAct = el.closest<HTMLButtonElement>('[data-xdefi-action]');
    if (xdefiAct?.dataset.xdefiAction) {
      const act = xdefiAct.dataset.xdefiAction;
      const noteFor = act === 'dao-profc' || act === 'dao-rvnc' ? 'dao-claims' : 'claim-reward';
      const addr = accountAddressForTx();
      if (!CLASSIC_ADDRESS_RE.test(addr)) {
        setXahauDefiNote(escapeHtml(t('dex.needAddress')), noteFor);
        render();
        return;
      }
      const brStatus = xahauDefiSnap && xahauDefiSnap.userAccount === addr ? xahauDefiSnap.balanceReward?.status : undefined;
      if (act === 'claim-reward') askXahauDefiConfirm(buildClaimRewardTx(addr, 'claim'), noteFor, t(brStatus === 'inactive' ? 'xdefi.cfOptIn' : 'xdefi.cfClaim'));
      else if (act === 'claim-optout') askXahauDefiConfirm(buildClaimRewardTx(addr, 'optOut'), noteFor, t('xdefi.cfOptOut'));
      else if (act === 'dao-profc') askXahauDefiConfirm(buildDaoProfitClaimTx(addr), noteFor, t('xdefi.cfProfc'));
      else if (act === 'dao-rvnc') askXahauDefiConfirm(buildDaoRvnClaimTx(addr), noteFor, t('xdefi.cfRvnc'));
      return;
    }
    const xdefiConfirmSign = el.closest<HTMLButtonElement>('[data-xdefi-confirm-sign]');
    if (xdefiConfirmSign) {
      const pending = xahauDefiPendingTx;
      clearXahauDefiConfirm();
      if (pending) void signXahauDefiTx(pending.tx, pending.target);
      else render();
      return;
    }
    if (el.closest<HTMLButtonElement>('[data-xdefi-confirm-cancel]')) {
      clearXahauDefiConfirm();
      render();
      return;
    }
    const ammSideBtn = el.closest<HTMLButtonElement>('[data-amm-side]');
    if (ammSideBtn?.dataset.ammSide === 'deposit' || ammSideBtn?.dataset.ammSide === 'withdraw') {
      ammSide = ammSideBtn.dataset.ammSide;
      preview = null;
      signNote = '';
      render();
      return;
    }
    const ammAssetsBtn = el.closest<HTMLButtonElement>('[data-amm-assets]');
    if (ammAssetsBtn?.dataset.ammAssets) {
      const next = ammAssetsBtn.dataset.ammAssets;
      if (next === 'both' || next === 'base' || next === 'quote') ammAssets = next;
      preview = null;
      signNote = '';
      render();
      const f = body.querySelector<HTMLFormElement>('[data-dex-form="amm-deposit"]');
      if (f) {
        // Kept values from the previous mode: clear the inactive side, pair the other side in dual mode.
        const aEl = f.querySelector<HTMLInputElement>('[name="a"]');
        const bEl = f.querySelector<HTMLInputElement>('[name="b"]');
        if (ammAssets === 'quote' && aEl) aEl.value = '';
        if (ammAssets === 'base' && bEl) bEl.value = '';
        if (ammAssets === 'both' && amm && aEl && bEl) {
          const kept = ammDepositMax();
          if (num(aEl) > 0) bEl.value = formatAmountInput(pairedDepositAmount(num(aEl), amm.reserveA, amm.reserveB, kept.b, isNative(quote, ledger)), 8);
          else if (num(bEl) > 0) aEl.value = formatAmountInput(pairedDepositAmount(num(bEl), amm.reserveB, amm.reserveA, kept.a, isNative(base, ledger)), 8);
        }
        paintAmmLive(f);
      }
      return;
    }
    const ammMax = el.closest<HTMLButtonElement>('[data-amm-max]');
    if (ammMax) {
      const form = ammMax.closest<HTMLFormElement>('form');
      if (form) {
        applyAmmDepositPct(form, 100);
        const slider = form.querySelector<HTMLInputElement>('[data-amm-slider]');
        if (slider) slider.value = '100';
        paintAmmLive(form);
      }
      return;
    }
    const lpPct = el.closest<HTMLButtonElement>('button[data-lp-pct]');
    if (lpPct?.dataset.lpPct) {
      const form = lpPct.closest<HTMLFormElement>('form');
      const input = form?.querySelector<HTMLInputElement>('[name="lp"]');
      const pct = Number(lpPct.dataset.lpPct);
      if (input && (pct === 25 || pct === 50 || pct === 100)) {
        const held = lpHeld();
        input.value = formatAmountInput((held * pct) / 100, 8);
        if (form) {
          if (pct === 100) form.dataset.withdrawAll = '1';
          else delete form.dataset.withdrawAll;
        }
        invalidatePreview();
        if (form) {
          const slider = form.querySelector<HTMLInputElement>('[data-amm-slider]');
          if (slider) slider.value = String(pct);
          paintAmmLive(form);
        }
      }
      return;
    }
    const chip = el.closest<HTMLButtonElement>('[data-chip]');
    if (chip?.dataset.chip) {
      const form = chip.closest<HTMLFormElement>('form');
      const from = form ? swapSelection(form).from : quote;
      const bal = (form ? spendableOf(from) : null) ?? balanceOf(from);
      const input = form?.querySelector<HTMLInputElement>('[name="pay"]');
      if (input && bal != null) {
        const pct = Number(chip.dataset.chip);
        input.value = formatAmountInput(pct >= 100 ? leaveDust(from, bal) : (bal * pct) / 100, 8);
        if (form) paintSwapQuote(form);
      }
      return;
    }
    if (el.closest('[data-swap-flip]')) {
      const form = el.closest<HTMLFormElement>('form');
      const from = form?.querySelector<HTMLInputElement>('[name="from"]');
      const to = form?.querySelector<HTMLInputElement>('[name="to"]');
      if (from && to) {
        const tmp = from.value;
        from.value = to.value;
        to.value = tmp;
        if (form) paintSwapQuote(form);
      }
      return;
    }
    const slipBump = el.closest<HTMLButtonElement>('button[data-slip-bump]');
    if (slipBump?.dataset.slipBump) {
      const pct = Number(slipBump.dataset.slipBump);
      if (pct > 0) setSwapSlip('custom', pct);
      slipFail = null;
      signNote = '';
      render();
      return;
    }
    const sideBtn = el.closest<HTMLButtonElement>('button[data-side]');
    if (sideBtn?.dataset.side === 'buy' || sideBtn?.dataset.side === 'sell') {
      side = sideBtn.dataset.side;
      limitEdit = 'amount';
      invalidatePreview();
      render();
      return;
    }
    const ot = el.closest<HTMLElement>('[data-otype]');
    if (ot) {
      orderType = ot.dataset.otype as 'limit' | 'market';
      invalidatePreview();
      render();
      return;
    }
    const swapOt = el.closest<HTMLElement>('[data-swap-type]');
    if (swapOt?.dataset.swapType === 'market' || swapOt?.dataset.swapType === 'limit') {
      swapOrder = swapOt.dataset.swapType;
      invalidatePreview();
      render();
      return;
    }
    if (el.closest('[data-trust-sign]')) {
      if (!signing) void signTrustLine();
      return;
    }
    if (el.closest('[data-dex-sign]')) {
      if (!signing) void sign();
      return;
    }
    if (el.closest('[data-sign-cancel]')) {
      if (!signing) {
        invalidatePreview();
        render();
      }
      return;
    }
    const cancel = el.closest<HTMLElement>('[data-cancel]');
    if (cancel) {
      const addr = requireAccount();
      if (addr) {
        setPreview(buildCancel(ledger, addr, Number(cancel.dataset.cancel)), [cancelPreviewSentence(Number(cancel.dataset.cancel))]);
        // The review card sits under the whole order list. Bring it on screen, or the tap looks dead.
        const pin = signGen;
        const nudge = (): void => {
          if (pin === signGen && preview) revealPreview();
        };
        requestAnimationFrame(nudge);
        window.setTimeout(nudge, 80);
        window.setTimeout(nudge, 320);
      }
      return;
    }
    const add = el.closest<HTMLElement>('[data-trust-add]');
    if (add) {
      const addr = requireAccount();
      const a = assetFromKey(add.dataset.trustAdd ?? '');
      if (addr && a.issuer) {
        setPreview(buildTrustSet(ledger, addr, a, 1e15), [t('dex.addLine', { code: code(a) }), t('dex.reserveNote'), t('xapp.oneSign')]);
        // xApp: show the trust-line review first; Xaman opens only from its Sign button.
        if (!xappActive()) void sign();
      }
      return;
    }
    const rm = el.closest<HTMLElement>('[data-trust-remove]');
    if (rm) {
      const addr = requireAccount();
      const a = assetFromKey(rm.dataset.trustRemove!);
      if (addr) setPreview(buildTrustSet(ledger, addr, a, 0), [t('dex.removeLine', { code: code(a) }), t('xapp.oneSign')]);
    }
  });

  root.addEventListener('input', (ev) => {
    const target = ev.target as HTMLElement;
    if (target instanceof HTMLInputElement && target.closest('[data-dex-form="trade"]')) {
      if (target.name === 'price') {
        priceTouched = true;
        limitEdit = 'price';
      } else if (target.name === 'pay') limitEdit = side === 'buy' ? 'total' : 'amount';
      else if (target.name === 'receive') limitEdit = side === 'buy' ? 'amount' : 'total';
    }
    if (target.closest('[data-dex-form="trade"]')) updateEstimate();
    const swap = target.closest<HTMLFormElement>('[data-dex-form="swap"]');
    if (target instanceof HTMLInputElement && target.name === 'swapSlip') {
      onSwapSlipInput(target);
    } else if (swap) paintSwapQuote(swap);
    const form = target.closest<HTMLFormElement>('form');
    const kind = form?.dataset.dexForm;
    if (form && kind === 'amm-withdraw' && target instanceof HTMLInputElement && target.name === 'lp') delete form.dataset.withdrawAll;
    if (form && target instanceof HTMLInputElement && target.dataset.ammSlider && amm) {
      const pct = Number(target.value);
      if (kind === 'amm-deposit') applyAmmDepositPct(form, pct);
      else if (kind === 'amm-withdraw') applyAmmWithdrawPct(form, pct);
      paintAmmLive(form);
      return;
    }
    if (form && kind === 'amm-deposit' && target instanceof HTMLInputElement && amm && (target.name === 'a' || target.name === 'b')) {
      normalizeDecimalInput(target);
      if (ammAssets === 'both') {
        const other = form.querySelector<HTMLInputElement>(`[name="${target.name === 'a' ? 'b' : 'a'}"]`);
        const v = num(target);
        const kept = ammDepositMax();
        const ratio = target.name === 'a'
          ? pairedDepositAmount(v, amm.reserveA, amm.reserveB, kept.b, isNative(quote, ledger))
          : pairedDepositAmount(v, amm.reserveB, amm.reserveA, kept.a, isNative(base, ledger));
        if (other) other.value = ratio > 0 && Number.isFinite(ratio) ? formatAmountInput(ratio, 8) : '';
      }
      paintAmmLive(form);
    }
    if (form && kind === 'amm-withdraw' && target instanceof HTMLInputElement && target.name === 'lp') {
      normalizeDecimalInput(target);
      paintAmmLive(form);
    }
    if (form && form.dataset.xdefiForm === 'amm-add' && target instanceof HTMLInputElement && target.dataset.xdefiPair) {
      normalizeDecimalInput(target);
      const ratio = Number(form.dataset.iouPerXah);
      const val = num(target);
      if (Number.isFinite(ratio) && ratio > 0 && Number.isFinite(val) && val > 0) {
        if (target.dataset.xdefiPair === 'xah') {
          const iouEl = form.querySelector<HTMLInputElement>('[name="iou"]');
          if (iouEl) iouEl.value = formatAmountInput(val * ratio, 6);
        } else {
          const xahEl = form.querySelector<HTMLInputElement>('[name="xah"]');
          if (xahEl) xahEl.value = formatAmountInput(val / ratio, 6);
        }
      }
      updateXahauDefiYield(form, xahauDefiSnap);
      return;
    }
    if (form && form.dataset.xdefiForm && target instanceof HTMLInputElement) {
      normalizeDecimalInput(target);
      updateXahauDefiYield(form, xahauDefiSnap);
    }
    if (kind && kind !== 'watch' && (target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement)) invalidatePreview();
  });

  root.addEventListener('focusout', (ev) => {
    const target = ev.target as HTMLElement;
    if (target instanceof HTMLInputElement && target.name === 'swapSlip') onSwapSlipBlur(target);
    // Tapping "Sign in Xaman" first blurs the amount field; keep the form (and the button) in place for that tap.
    if ((target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) && target.closest('[data-dex-form="trade"], [data-dex-form="swap"]')) holdFormQuiet();
  });

  root.addEventListener('pointerdown', (ev) => {
    const target = ev.target as HTMLElement;
    if (target.closest?.('[data-dex-form="trade"], [data-dex-form="swap"]')) formPointerDown = true;
  }, true);
  const endFormPointer = (): void => {
    if (!formPointerDown) return;
    formPointerDown = false;
    // The click follows pointerup; keep the button in place until it has been handled.
    holdFormQuiet(400);
  };
  // On window: a finger lifted outside the panel must not leave the form held forever.
  window.addEventListener('pointerup', endFormPointer, true);
  window.addEventListener('pointercancel', endFormPointer, true);

  root.addEventListener('change', (ev) => {
    const target = ev.target as HTMLElement;
    const ack = target.closest<HTMLInputElement>('[data-rwa-ack]');
    if (ack) {
      riskAccepted = ack.checked;
      const form = ack.closest<HTMLFormElement>('[data-dex-form="swap"]');
      if (form) paintSwapQuote(form);
      invalidatePreview();
      return;
    }
    const tradeForm = target.closest<HTMLFormElement>('[data-dex-form="trade"]');
    if (tradeForm && target instanceof HTMLSelectElement && (target.name === 'trade-pay' || target.name === 'trade-receive')) {
      applyTradeTokenPick(target.name === 'trade-pay' ? 'pay' : 'receive', assetFromKey(target.value));
      return;
    }
    const swap = target.closest<HTMLFormElement>('[data-dex-form="swap"]');
    if (swap && target.closest('select')) {
      refreshSwapRisk(swap);
      invalidatePreview();
      render();
    }
  });

  root.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const form = ev.target as HTMLFormElement;
    const kind = form.dataset.dexForm;
    if (kind === 'trade' || kind === 'swap') void runMainSign(kind, form);
    else if (kind === 'amm-deposit') previewDeposit(form);
    else if (kind === 'amm-withdraw') previewWithdraw(form);
    else if (form.dataset.xdefiForm) {
      const xk = form.dataset.xdefiForm;
      const addr = accountAddressForTx();
      if (!CLASSIC_ADDRESS_RE.test(addr)) {
        setXahauDefiNote(escapeHtml(t('dex.needAddress')), xk);
        render();
        return;
      }
      try {
        if (xk === 'dao-stake') {
          const amt = num(form.querySelector<HTMLInputElement>('[name="amount"]')!);
          if (!(amt > 0)) { setXahauDefiNote('Podaj poprawną kwotę XXX.', xk); render(); return; }
          askXahauDefiConfirm(buildDaoStakeTx(addr, amt), xk, t('xdefi.cfStake', { a: xdefiAmt(amt) }));
        } else if (xk === 'dao-unstake') {
          const amt = num(form.querySelector<HTMLInputElement>('[name="amount"]')!);
          if (!(amt > 0)) { setXahauDefiNote('Podaj poprawną kwotę XXX.', xk); render(); return; }
          askXahauDefiConfirm(buildDaoUnstakeTx(addr, amt), xk, t('xdefi.cfUnstake', { a: xdefiAmt(amt) }));
        } else if (xk === 'amm-add') {
          const pool = getActiveProtocolXAmmPools().find((p) => p.id === form.dataset.poolId);
          const xahAmt = num(form.querySelector<HTMLInputElement>('[name="xah"]')!);
          const iouAmt = num(form.querySelector<HTMLInputElement>('[name="iou"]')!);
          if (!pool || !(xahAmt > 0) || !(iouAmt > 0)) { setXahauDefiNote('Podaj kwotę XAH i tokena.', xk); render(); return; }
          askXahauDefiConfirm(buildProtocolXAmmAddTx(addr, pool, xahAmt, iouAmt), xk, t('xdefi.cfAmmAdd', { a: xdefiAmt(xahAmt), b: xdefiAmt(iouAmt), t: pool.iouCode, lp: pool.lpCode }));
        } else if (xk === 'amm-rem') {
          const pool = getActiveProtocolXAmmPools().find((p) => p.id === form.dataset.poolId);
          const lpAmt = num(form.querySelector<HTMLInputElement>('[name="lp"]')!);
          if (!pool || !(lpAmt > 0)) { setXahauDefiNote('Podaj poprawną kwotę LP.', xk); render(); return; }
          askXahauDefiConfirm(buildProtocolXAmmRemoveTx(addr, pool, lpAmt), xk, t('xdefi.cfAmmRem', { a: xdefiAmt(lpAmt), lp: pool.lpCode }));
        } else if (xk === 'lend-dep' || xk === 'lend-burn' || xk === 'lend-wit') {
          const pool = getActiveProtocolXLendingPools().find((p) => p.id === form.dataset.lendId);
          const amt = num(form.querySelector<HTMLInputElement>('[name="amount"]')!);
          if (!pool || !(amt > 0)) { setXahauDefiNote('Podaj poprawną kwotę.', xk); render(); return; }
          if (xk === 'lend-dep') askXahauDefiConfirm(buildLendingDepositTx(addr, pool, amt), xk, t(pool.side === 'I' ? 'xdefi.cfLendDepEvr' : 'xdefi.cfLendDep', { a: xdefiAmt(amt), t: pool.assetCode, lp: pool.lpCode }));
          else if (xk === 'lend-burn') askXahauDefiConfirm(buildLendingBurnTx(addr, pool, amt), xk, t('xdefi.cfLendBurn', { a: xdefiAmt(amt), lp: pool.lpCode }));
          else askXahauDefiConfirm(buildLendingWithdrawTx(addr, pool, amt), xk, t('xdefi.cfLendWit', { a: xdefiAmt(amt), t: pool.assetCode }));
        }
      } catch (err) {
        setXahauDefiNote(xahauDefiNoteText(err instanceof Error ? err.message : String(err)), xk);
        render();
      }
      return;
    }
    else if (kind === 'watch') {
      const v = (form.querySelector<HTMLInputElement>('[name="addr"]')?.value ?? '').trim();
      if (v && !CLASSIC_ADDRESS_RE.test(v)) {
        accountErr = t('dex.badAddress');
        account = null;
        render();
        return;
      }
      watchedAddress = v;
      accountErr = '';
      void refreshAccount();
    }
  });

  xamanBtn.addEventListener('click', () => {
    if (xappActive()) return;
    const s = xamanState();
    if (!s.configured) return;
    void (s.account ? disconnectXaman() : connectXaman()).catch((err) => {
      signNote = escapeHtml(err instanceof Error ? err.message : String(err));
      render();
    });
  });

  onXamanChange(() => {
    paintXaman();
    if (visible) void refreshAccount();
  });
  root.addEventListener('change', (ev) => {
    const box = (ev.target as HTMLElement).closest<HTMLInputElement>('[data-hide-zero]');
    if (!box) return;
    hideZero = box.checked;
    holdPage = 0;
    render();
  });
  onPnlReport((report) => {
    if (tab !== 'account') return;
    if (report?.address === watchAddress() && report.historyComplete && report.settled) pnlPending = false;
    if (acctTab === 'tokens') {
      render();
      return;
    }
    const profits = accountFigures();
    const paint = (stat: string, label: string, figure: { text: string; cls: string }) => {
      const el = body.querySelector<HTMLElement>(`[data-acct-stat="${stat}"]`);
      if (!el) return;
      el.className = `acct-worth${figure.cls ? ` ${figure.cls}` : ''}`;
      el.innerHTML = `${escapeHtml(label)}: <strong>${escapeHtml(figure.text)}</strong>`;
    };
    paint('realized', t('acct.realizedProfit'), signedXrp(profits.realized));
    paint('unrealized', t('acct.unrealizedProfit'), signedXrp(profits.unrealized));
    paint('potential', t('acct.potentialProfit'), signedXrp(profits.potential));
  });
  document.addEventListener('opencharts:show-pnl', () => {
    tab = 'account';
    rememberDexTab(tab);
    acctTab = 'pnl';
    render();
    void refreshAccount();
  });
  const onHistoryScroll = (ev: Event): void => {
    if (tab !== 'account' || acctTab !== 'history') return;
    const el = ev.currentTarget;
    if (!(el instanceof HTMLElement)) return;
    if (el.scrollTop + el.clientHeight < el.scrollHeight - 80) return;
    void loadMoreHistory();
  };
  body.addEventListener('scroll', onHistoryScroll, { passive: true });
  root.addEventListener('scroll', onHistoryScroll, { passive: true });
  document.addEventListener('opencharts:dex-network', (ev) => {
    const id = (ev as CustomEvent<string>).detail;
    if (id !== 'xrpl' && id !== 'xahau') return;
    if (ledger === id && pricedAddr.startsWith(`${id}:`)) return;
    ledger = id;
    tokenPrices.clear();
    pricesReady = false;
    pricedAddr = '';
    sidePnl = null;
    account = null;
    if (visible) void refreshAccount();
  });
  document.addEventListener('opencharts:xapp-background', () => {
    if (!xappActive() || document.documentElement.dataset.xappTab !== 'trade') return;
    const addr = watchAddress();
    if (!CLASSIC_ADDRESS_RE.test(addr)) return;
    requestPnl(addr);
    void loadOffersAndHistory();
  });
  document.addEventListener('opencharts:show-account', (ev) => {
    const which = (ev as CustomEvent<string>).detail;
    tab = 'account';
    rememberDexTab(tab);
    if (which === 'tokens' || which === 'pnl' || which === 'pools' || which === 'orders' || which === 'history') acctTab = which;
    render();
    void refreshAccount();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !visible) return;
    if (tab === 'book' || tab === 'trade' || tab === 'swap' || bookView) void loadBook();
  });
  onXappLedgerBlock((kind) => showNetNote(kind ? t('xapp.onlyMain') : ''));
  void initXaman();
  if (viewSwitch && bookPane) {
    viewSwitch.addEventListener('click', (ev) => {
      const b = (ev.target as HTMLElement).closest<HTMLElement>('[data-chart-view]');
      if (!b) return;
      setBookView(b.dataset.chartView === 'book');
    });
    bookPane.addEventListener('click', (ev) => {
      const row = (ev.target as HTMLElement).closest<HTMLElement>('.dex-lvl[data-price]');
      if (!row?.dataset.price) return;
      useBookPrice(Number(row.dataset.price));
    });
    document.documentElement.classList.toggle('chart-book-on', bookView);
    bookPane.hidden = !bookView;
    paintChartViewSwitch();
    if (bookView) {
      renderBookPane();
      void loadBook();
    }
    window.addEventListener('resize', () => {
      if (bookView && bookPane && !bookPane.hidden) drawDepthIn(bookPane);
    });
  }

  /** Book price tap: put it into Trade as a Limit price. On phones / xApp also open the Trade panel. */
  function useBookPrice(price: number): void {
    if (!(price > 0) || !Number.isFinite(price)) return;
    const phone = xappActive() || window.matchMedia('(max-width: 900px)').matches;
    tab = 'trade';
    rememberDexTab(tab);
    orderType = 'limit';
    priceTouched = true;
    invalidatePreview();
    render();
    const priceEl = body.querySelector<HTMLInputElement>('[data-dex-form="trade"] [name="price"]');
    if (priceEl) priceEl.value = formatAmountInput(price, 8);
    if (phone) {
      if (xappActive()) document.querySelector<HTMLButtonElement>('[data-xapp-tab="trade"], #xapp-tabs [data-tab="trade"]')?.click();
      else document.querySelector<HTMLButtonElement>('#mobile-nav [data-dock="market"]')?.click();
      document.querySelector<HTMLButtonElement>('#side-tab-trade')?.click();
      const again = body.querySelector<HTMLInputElement>('[data-dex-form="trade"] [name="price"]');
      if (again) again.value = formatAmountInput(price, 8);
    }
    void loadBook();
  }

  onLangChange(() => {
    paintChartViewSwitch();
    if (bookView) renderBookPane();
    if (visible) render();
  });

  const api: DexPanelApi = {
    async refreshForPull(): Promise<void> {
      // Balances only (account_info + trust lines, first priority). Book and prices keep their own polling.
      await refreshBalanceNow();
    },
    async refreshAll(): Promise<void> {
      // Balances first (account_info + trust lines are first-priority ledger calls), then the rest, like the post-sign refresh.
      await refreshBalanceNow();
      await Promise.allSettled([refreshAccount(), loadBook()]);
    },
    setPair(sourceId: string, pairId: string): void {
      if (sourceId !== 'dex') return;
      const ref = lookupDexPair(pairId);
      if (!ref || (ref.networkId !== 'xrpl' && ref.networkId !== 'xahau')) return;
      if (pair?.id === ref.id) return;
      pair = ref;
      ledger = ref.networkId as LedgerId;
      if (ledger !== 'xrpl' && ledger !== 'xahau' && tab === 'amm') {
        tab = 'account';
        rememberDexTab(tab);
      }
      pairSeq += 1;
      const seq = pairSeq;
      priceTouched = false;
      limitEdit = 'amount';
      book = null;
      bookIsLive = false;
      bookErr = '';
      if (bookView) renderBookPane();
      flags = [];
      invalidatePreview();
      riskAccepted = false;
      amm = null;
      ammErr = '';
      render();
      void resolveAssets(ref)
        .then((assets) => {
          if (seq !== pairSeq) return;
          base = assets.base;
          quote = assets.quote;
          paintPair();
          if (visible) {
            void loadBook();
            void refreshAccount();
          }
          // Pair changed while the AMM tab is open: reload that pair's pool instead of staying on "loading".
          if (tab === 'amm') void loadAmm().then(() => { if (seq === pairSeq && !formFieldFocused()) render(); });
          void afterCandleLoad().then(() => {
            if (seq === pairSeq) void loadIssuerFlags(seq);
          });
        })
        .catch((err) => {
          bookErr = err instanceof Error ? err.message : String(err);
          render();
        });
      paintPair();
    },
    setVisible(on: boolean): void {
      visible = on;
      if (on) {
        startPolling();
        render();
        if (pair) {
          void loadBook();
          void refreshAccount();
        }
      } else if (timer) {
        clearInterval(timer);
        timer = undefined;
      }
    },
  };
  host.__dexApi = api;
  return api;
}
