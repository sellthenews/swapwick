// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * UI renderer for Xahau Staking & Pools (rendered inside #dex-body when ledger === 'xahau' && tab === 'amm').
 * Built from the same building blocks as the XRPL AMM tab: .amm-mode-tabs, .pay-card/.pay-label/.pay-row,
 * .amm-quick chips, .amm-pool-card and .dex-sign-main, so Dark, Light and Xaman xApp themes match Swapwick.
 */

import { escapeHtml } from '../html';
import { t, formatNumber } from '../i18n';
import { assetIconHtml, ledgerTokenIconId } from '../asset-icon';
import {
  ammShareAfterAddPct,
  balanceRewardRates,
  computeXahauDefiPortfolio,
  estimateBalanceReward,
  estimateDaoYield,
  type XahauAmmPoolView,
  type XahauDefiSnapshot,
  type XahauLendingPoolView,
  type XahauPriceOracle,
  oracleUsdValue,
  lendingSuppliedAmount,
  yieldPeriods,
  cachedElpFeeYield,
  type ElpFeeYield,
} from './xahau-defi';

export type XahauDefiSubTab = 'staking' | 'pools' | 'lending';

export interface XahauDefiUiState {
  subTab: XahauDefiSubTab;
  selectedPoolId: 'elp' | 'xlp' | 'rlp';
  poolMode: 'add' | 'rem';
  selectedLendingId: 'lxh' | 'lev';
  loading: boolean;
  error: string;
  note: string;
  /** Which action the note belongs to (form name like 'dao-unstake', or 'claim-reward' / 'dao-claims'); the note is shown right there. */
  noteFor?: string;
  /** Pre-sign confirmation shown under the action target before the Xaman sign sheet opens. */
  confirm?: { target: string; text: string } | null;
  busy: boolean;
  connected: boolean;
}

export function fmtNum(n: number | null | undefined, maxDecimals = 4): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return formatNumber(n, { maximumFractionDigits: maxDecimals });
}

export function fmtPct(n: number | null | undefined, decimals = 2): string {
  if (n == null || !Number.isFinite(n)) return '—';
  if (n > 0 && n < 0.01) return '<' + formatNumber(0.01, { minimumFractionDigits: 2 }) + '%';
  return formatNumber(n, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) + '%';
}

function fmtInput(n: number, decimals = 6): string {
  if (!Number.isFinite(n) || n <= 0) return '';
  const factor = Math.pow(10, decimals);
  const floored = Math.floor(n * factor) / factor;
  return floored > 0 ? String(Number(floored.toFixed(decimals))) : '';
}

function fmtCountdown(sec: number): string {
  if (sec <= 0) return t('xdefi.readyNow');
  const days = Math.floor(sec / 86_400);
  const hours = Math.floor((sec % 86_400) / 3_600);
  const mins = Math.floor((sec % 3_600) / 60);
  if (days > 0) return days + ' d ' + hours + ' h';
  if (hours > 0) return hours + ' h ' + mins + ' min';
  return Math.max(1, mins) + ' min';
}

/** Status/error of the action `target`, rendered inside that form/card so it is visible where the user tapped. */
function inlineNote(ui: XahauDefiUiState, target: string): string {
  const note = ui.note && ui.noteFor === target
    ? '<div class="xdefi-note xdefi-note-inline" role="status" data-xdefi-note="' + escapeHtml(target) + '">' + ui.note + '</div>'
    : '';
  return note + confirmBox(ui, target);
}

/** Inline confirmation: one sentence on what will be signed, then "Sign in Xaman" or "Cancel". */
function confirmBox(ui: XahauDefiUiState, target: string): string {
  if (!ui.confirm || ui.confirm.target !== target) return '';
  return '<div class="xdefi-confirm" role="group" data-xdefi-confirm="' + escapeHtml(target) + '">'
    + '<p class="xdefi-confirm-text">' + escapeHtml(ui.confirm.text) + '</p>'
    + '<div class="xdefi-confirm-actions">'
    + '<button type="button" class="dex-sign-main xdefi-confirm-sign" data-xdefi-confirm-sign' + (ui.busy ? ' disabled' : '') + '>' + escapeHtml(t('xapp.signTitle')) + '</button>'
    + '<button type="button" class="xdefi-btn-ghost xdefi-confirm-cancel" data-xdefi-confirm-cancel>' + escapeHtml(t('dex.cancel')) + '</button>'
    + '</div></div>';
}

/** Xaman API 635 / 711: the app is not allowed to request this transaction type (enable it in the Xaman Developer Console). */
export function xamanTxTypeNotAllowed(message: string): boolean {
  return /\berror code (635|711)\b/i.test(message) || /\bkod b(?:\u0142|l)(?:\u0119|e)du (635|711)\b/i.test(message) || /transaction type\s+\S+\s+is not allowed/i.test(message);
}

function icon(currency: string, issuer?: string | null): string {
  const id = ledgerTokenIconId('xahau', currency, issuer ?? null);
  return assetIconHtml('dex', id, currency);
}

function apyBadge(value: string, sub: string, tone: 'up' | 'muted' = 'up'): string {
  return '<div class="xdefi-apy-badge' + (tone === 'muted' ? ' is-muted' : '') + '"><strong>' + escapeHtml(value) + '</strong><span>' + escapeHtml(sub) + '</span></div>';
}

/* ---------------- USD values from the native Xahau PriceOracle ---------------- */

function fmtUsd(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return '';
  const d = Math.abs(n) >= 1000 ? 0 : Math.abs(n) >= 1 ? 2 : 4;
  return '~$' + formatNumber(n, { minimumFractionDigits: d, maximumFractionDigits: d });
}

/** " (~$1.23)" for an amount of code, or '' when the oracle has no price. */
/** Same as usdTag but plain text (yield rows are escaped by yieldBox). */
function usdPlain(oracle: XahauPriceOracle | null | undefined, code: string, amount: number | null | undefined): string {
  if (amount == null || !(amount > 0)) return '';
  const v = oracleUsdValue(oracle, code, amount);
  return v == null ? '' : ' (' + fmtUsd(v) + ')';
}

function usdTag(oracle: XahauPriceOracle | null | undefined, code: string, amount: number | null | undefined): string {
  if (amount == null || !Number.isFinite(amount)) return '';
  const v = oracleUsdValue(oracle, code, amount);
  return v == null ? '' : ' <span class="xdefi-usd">(' + escapeHtml(fmtUsd(v)) + ')</span>';
}

/** Sum of USD values of several (code, amount) pairs; null if any price is missing. */
function usdSum(oracle: XahauPriceOracle | null | undefined, parts: Array<[string, number]>): number | null {
  let sum = 0;
  for (const [code, amount] of parts) {
    const v = oracleUsdValue(oracle, code, amount);
    if (v == null) return null;
    sum += v;
  }
  return sum;
}

function usdSumTag(oracle: XahauPriceOracle | null | undefined, parts: Array<[string, number]>): string {
  const v = usdSum(oracle, parts);
  return v == null ? '' : ' <span class="xdefi-usd">(' + escapeHtml(fmtUsd(v)) + ')</span>';
}

function oracleAge(oracle: XahauPriceOracle): string {
  const sec = Math.max(0, Math.floor(Date.now() / 1000 - oracle.lastUpdateSec));
  if (sec < 3600) return t('xdefi.oracleMinAgo', { n: String(Math.max(1, Math.round(sec / 60))) });
  return t('xdefi.oracleHAgo', { n: String(Math.round(sec / 3600)) });
}

function oracleFooter(snap: XahauDefiSnapshot | null): string {
  const o = snap?.oracle;
  if (!o) return snap ? '<p class="xdefi-oracle-foot">' + escapeHtml(t('xdefi.oracleUnavailable')) + '</p>' : '';
  return '<p class="xdefi-oracle-foot' + (o.stale ? ' is-stale' : '') + '">'
    + escapeHtml(t('xdefi.oracleSource', { p: o.provider || 'onexah', a: oracleAge(o) }) + (o.stale ? ' · ' + t('xdefi.oracleStale') : ''))
    + '</p>';
}

function externalNote(): string {
  return '<p class="xdefi-ext-note">' + escapeHtml(t('xdefi.externalNote')) + '</p>';
}

function hookBadge(): string {
  return '<span class="xdefi-badge is-hook">' + escapeHtml(t('xdefi.badgeHook')) + '</span>';
}

interface AmountCardOpts {
  name: string;
  label: string;
  code: string;
  issuer?: string | null;
  balance?: number | null;
  max?: string;
  pctBase?: number;
  pair?: 'xah' | 'iou';
  placeholder?: string;
}

/** Amount field in the XRPL AMM style: label, big input + token pill, balance + Max / 25-50-100%. */
function amountCard(o: AmountCardOpts): string {
  const chips: string[] = [];
  if (o.pctBase != null && o.pctBase > 0) {
    for (const p of [25, 50, 100]) {
      chips.push('<button type="button" class="amm-quick' + (p === 100 ? ' is-max' : '') + '" data-xdefi-fill="' + escapeHtml(fmtInput(o.pctBase * p / 100, 6)) + '">' + p + '%</button>');
    }
  } else if (o.max) {
    chips.push('<button type="button" class="amm-quick is-max" data-xdefi-fill="' + escapeHtml(o.max) + '">' + escapeHtml(t('amm.max')) + '</button>');
  }
  const bal = o.balance === undefined
    ? ''
    : '<span class="pay-bal">' + escapeHtml(t('dex.balance')) + ': ' + (o.balance == null ? '—' : fmtNum(o.balance, 4)) + ' ' + escapeHtml(o.code) + '</span>';
  return '<div class="amm-card pay-card xdefi-amount">'
    + '<div class="pay-label">' + o.label + '</div>'
    + '<div class="pay-row"><input name="' + o.name + '" type="text" inputmode="decimal" autocomplete="off" placeholder="' + escapeHtml(o.placeholder ?? '0.00') + '" aria-label="' + escapeHtml(o.code) + '"' + (o.pair ? ' data-xdefi-pair="' + o.pair + '"' : '') + ' /><span class="token-pill">' + icon(o.code, o.issuer) + escapeHtml(o.code) + '</span></div>'
    + '<div class="amm-card-foot"><span class="amm-quick-group">' + chips.join('') + '</span>' + bal + '</div>'
    + '</div>';
}

function yieldBox(kind: string, rows: Array<[string, string, string]>): string {
  return '<div class="xdefi-yield" data-xdefi-yield="' + kind + '"><div class="xdefi-yield-title">' + escapeHtml(t('xdefi.estYield')) + '</div>'
    + rows.map(([label, value, key]) => '<div class="xdefi-yield-row"><span>' + escapeHtml(label) + '</span><strong data-xdefi-y="' + key + '">' + escapeHtml(value) + '</strong></div>').join('')
    + '</div>';
}

function renderBalanceRewardCard(snap: XahauDefiSnapshot | null, ui: XahauDefiUiState): string {
  const br = snap?.balanceReward ?? null;
  const rates = balanceRewardRates(snap?.rewardRate, snap?.rewardDelaySec);
  const est = br ? estimateBalanceReward(br.balanceXah, snap?.rewardRate, snap?.rewardDelaySec) : null;
  const statusLabel = !ui.connected
    ? t('xdefi.connectToSee')
    : !br
      ? t('dex.loading')
      : br.status === 'inactive'
        ? t('xdefi.brInactive')
        : br.status === 'claimable'
          ? t('xdefi.brClaimable')
          : t('xdefi.brAccruing', { t: fmtCountdown(br.remainingSec) });
  const statusCls = br?.status === 'claimable' ? 'is-ready' : br?.status === 'accruing' ? 'is-active' : '';
  const btnDisabled = ui.busy || !ui.connected ? 'disabled' : '';
  const primaryLabel = !ui.connected
    ? t('xdefi.connect')
    : br?.status === 'inactive'
      ? t('xdefi.brOptIn')
      : t('xdefi.brClaim');
  const optOutBtn = ui.connected && br && br.status !== 'inactive'
    ? '<button type="button" class="xdefi-btn-ghost" data-xdefi-action="claim-optout" ' + btnDisabled + '>' + escapeHtml(t('xdefi.brOptOut')) + '</button>'
    : '';

  return '<section class="amm-pool-card xdefi-card" data-xdefi-section="balance-reward">'
    + '<div class="xdefi-card-head"><div class="xdefi-head-main"><h3 class="xdefi-title">XAH Balance Reward</h3>'
    + '<span class="xdefi-badge is-native">' + escapeHtml(t('xdefi.badgeNative')) + '</span></div>'
    + apyBadge('~' + fmtPct(rates.apyPct), 'APY · ~' + fmtPct(rates.aprPct) + ' APR')
    + '</div>'
    + '<p class="xdefi-sub">' + escapeHtml(t('xdefi.brDesc')) + '</p>'
    + '<dl class="dex-dl xdefi-kv">'
    + '<dt>' + escapeHtml(t('xdefi.status')) + '</dt><dd class="xdefi-status ' + statusCls + '">' + escapeHtml(statusLabel) + '</dd>'
    + (ui.connected && br ? '<dt>' + escapeHtml(t('dex.balance')) + ' XAH</dt><dd>' + fmtNum(br.balanceXah, 4) + ' XAH</dd>' : '')
    + (ui.connected && br && br.status !== 'inactive' ? '<dt>' + escapeHtml(t('xdefi.brAccrued')) + '</dt><dd><strong>' + fmtNum(br.estimatedXah, 6) + ' XAH</strong>' + usdTag(snap?.oracle, 'XAH', br.estimatedXah) + '</dd>' : '')
    + '</dl>'
    + (ui.connected && br && est
      ? yieldBox('br', [
          [t('xdefi.perPeriod'), '+' + fmtNum(est.perPeriodXah, 4) + ' XAH' + usdPlain(snap?.oracle, 'XAH', est.perPeriodXah), 'period'],
          [t('xdefi.perYear'), '+' + fmtNum(est.annualXah, 4) + ' XAH' + usdPlain(snap?.oracle, 'XAH', est.annualXah), 'year'],
        ])
      : '<p class="xdefi-sub">' + escapeHtml(t('xdefi.brYieldHint', { p: fmtPct(rates.aprPct) })) + '</p>')
    + '<div class="xdefi-actions">'
    + '<button type="button" class="dex-sign-main xdefi-go" data-xdefi-action="claim-reward" ' + btnDisabled + '>' + escapeHtml(primaryLabel) + '</button>'
    + optOutBtn
    + '</div>'
    + inlineNote(ui, 'claim-reward')
    + '</section>';
}

function daoYieldRows(amount: number, snap: XahauDefiSnapshot | null): Array<[string, string, string]> {
  const dao = snap?.dao ?? null;
  const y = estimateDaoYield(amount, dao?.apy ?? null, dao?.totalStakedXxx ?? 0, dao?.representedXxx ?? null);
  const x = (v: number | null, d = 4) => (amount > 0 && v != null ? '+' + fmtNum(v, d) : '—');
  return [
    [t('xdefi.perMonth') + ' · XAH (PROFC)', x(y.monthlyXah, 4) + ' XAH' + (amount > 0 ? usdPlain(snap?.oracle, 'XAH', y.monthlyXah) : ''), 'm-xah'],
    [t('xdefi.perYear') + ' · XAH (PROFC)', x(y.annualXah, 4) + ' XAH' + (amount > 0 ? usdPlain(snap?.oracle, 'XAH', y.annualXah) : ''), 'y-xah'],
    [t('xdefi.perMonth') + ' · RVN (RVNC)', x(y.monthlyRvn, 4) + ' RVN' + (amount > 0 ? usdPlain(snap?.oracle, 'RVN', y.monthlyRvn) : ''), 'm-rvn'],
    [t('xdefi.perYear') + ' · RVN (RVNC)', x(y.annualRvn, 4) + ' RVN' + (amount > 0 ? usdPlain(snap?.oracle, 'RVN', y.annualRvn) : ''), 'y-rvn'],
  ];
}

function renderDaoStakingCard(snap: XahauDefiSnapshot | null, ui: XahauDefiUiState): string {
  const dao = snap?.dao ?? null;
  const apy = dao?.apy ?? null;
  const disabled = ui.busy || !ui.connected ? 'disabled' : '';
  const maxStake = dao ? fmtInput(dao.userXxxBalance, 6) : '';
  const baseAmount = dao && dao.userStakedXxx > 0 ? dao.userStakedXxx : 0;

  return '<section class="amm-pool-card xdefi-card" data-xdefi-section="dao-staking">'
    + '<div class="xdefi-card-head"><div class="xdefi-head-main"><h3 class="xdefi-title">' + escapeHtml(t('xdefi.daoTitle')) + '</h3>' + hookBadge() + '</div>'
    + apyBadge(apy?.totalAprPct != null ? '~' + fmtPct(apy.totalAprPct, 1) : '—', 'APY · ' + t('xdefi.variable'))
    + '</div>'
    + '<div class="xdefi-split">'
    + '<span>' + escapeHtml(t('xdefi.daoXahPart')) + ' <b>' + fmtPct(apy?.xahAprPct) + '</b></span>'
    + '<span>' + escapeHtml(t('xdefi.daoRvnPart')) + ' <b>' + fmtPct(apy?.rvnAprPct) + '</b></span>'
    + '</div>'
    + '<dl class="dex-dl xdefi-kv">'
    + '<dt>' + escapeHtml(t('xdefi.totalStaked')) + '</dt><dd>' + (dao ? fmtNum(dao.totalStakedXxx, 2) + ' XXX' + usdTag(snap?.oracle, 'XXX', dao.totalStakedXxx) : '—') + '</dd>'
    + (ui.connected && dao ? '<dt>' + escapeHtml(t('xdefi.yourStaked')) + '</dt><dd><strong>' + fmtNum(dao.userStakedXxx, 4) + ' XXX</strong>' + usdTag(snap?.oracle, 'XXX', dao.userStakedXxx) + '</dd>' : '')
    + '</dl>'
    + '<form class="xdefi-form" data-xdefi-form="dao-stake" novalidate>'
    + amountCard({ name: 'amount', label: 'Stake XXX (STAK)', code: 'XXX', issuer: 'rxxxx9gmp1DSJ8bE4Gya48VtRdPPz7mHF', balance: ui.connected && dao ? dao.userXxxBalance : undefined, max: maxStake })
    + yieldBox('dao', daoYieldRows(baseAmount, snap))
    + '<p class="xdefi-sub xdefi-yield-base">' + escapeHtml(baseAmount > 0 ? t('xdefi.forStaked') : t('xdefi.typeAmount')) + '</p>'
    + '<button type="submit" class="dex-sign-main xdefi-go" ' + disabled + '>Stake XXX</button>'
    + inlineNote(ui, 'dao-stake')
    + '</form>'
    + '<form class="xdefi-form" data-xdefi-form="dao-unstake" novalidate>'
    + amountCard({ name: 'amount', label: 'Unstake XXX (UNSTK)', code: 'XXX', issuer: 'rxxxx9gmp1DSJ8bE4Gya48VtRdPPz7mHF', balance: ui.connected && dao ? dao.userStakedXxx : undefined, pctBase: dao?.userStakedXxx })
    + '<button type="submit" class="xdefi-btn-secondary xdefi-go" ' + disabled + '>Unstake</button>'
    + inlineNote(ui, 'dao-unstake')
    + '</form>'
    + '<div class="xdefi-actions">'
    + '<button type="button" class="xdefi-btn-secondary" data-xdefi-action="dao-profc" ' + disabled + '>' + escapeHtml(t('xdefi.claimXah')) + '</button>'
    + '<button type="button" class="xdefi-btn-secondary" data-xdefi-action="dao-rvnc" ' + disabled + '>' + escapeHtml(t('xdefi.claimRvn')) + '</button>'
    + '</div>'
    + inlineNote(ui, 'dao-claims')
    + '<p class="xdefi-sub">' + escapeHtml(t('xdefi.rvncNote')) + '</p>'
    + externalNote()
    + '</section>';
}

function poolYieldRows(p: XahauAmmPoolView, addXah: number): Array<[string, string, string]> {
  const st = p.state;
  const share = st ? ammShareAfterAddPct(addXah, st.reserveXah) : 0;
  const lpFee = st ? fmtPct(st.lpFeeBps / 100) : '—';
  return [
    [t('xdefi.shareAfter'), addXah > 0 && st ? fmtPct(share, share < 0.01 ? 4 : 2) : '—', 'share'],
    [t('xdefi.lpFeePerSwap'), lpFee + ' · ' + t('xdefi.fromFees'), 'lpfee'],
  ];
}

function renderAmmPoolsTab(snap: XahauDefiSnapshot | null, ui: XahauDefiUiState, elpFee: ElpFeeYield): string {
  const pools: XahauAmmPoolView[] = snap?.ammPools ?? [];
  const selected = pools.find((p) => p.def.id === ui.selectedPoolId) ?? pools[0] ?? null;
  const disabled = ui.busy || !ui.connected ? 'disabled' : '';

  const listHtml = pools.map((p) => {
    const active = selected?.def.id === p.def.id ? 'is-on' : '';
    const apy = p.state ? fmtPct(p.state.feeBps / 100) + ' / swap' : '—';
    return '<button type="button" class="xdefi-pool-pill ' + active + '" data-xdefi-pool="' + p.def.id + '">'
      + '<span class="xdefi-pill-icons">' + icon('XAH') + icon(p.def.iouCode, p.def.iouIssuer) + '</span>'
      + '<strong>' + escapeHtml(p.def.label) + '</strong>'
      + '<span>' + escapeHtml(p.def.lpCode) + '</span>'
      + '<small class="xdefi-pill-apy">' + escapeHtml(apy) + '</small>'
      + '</button>';
  }).join('');

  if (!selected) {
    return '<section class="amm-pool-card xdefi-card"><p class="dex-muted">' + escapeHtml(t('dex.loading')) + '</p></section>';
  }

  const st = selected.state;
  const feePct = st ? fmtPct(st.feeBps / 100) : '—';
  const lpFeePct = st ? fmtPct(st.lpFeeBps / 100) : '—';
  const ratioAttr = st && st.reserveXah > 0 && st.reserveIou > 0 ? String(st.reserveIou / st.reserveXah) : '';
  const maxXah = snap && ui.connected ? fmtInput(Math.max(0, snap.userXahBalance - 1.5), 6) : '';
  const userShare = st && st.totalShares > 0 ? selected.userLpBalance / st.totalShares * 100 : 0;

  const modeTabs = '<div class="amm-mode-tabs xdefi-mode-tabs" role="tablist">'
    + '<button type="button" role="tab" class="' + (ui.poolMode === 'add' ? 'is-on' : '') + '" data-xdefi-pool-mode="add">' + escapeHtml(t('dex.deposit')) + '</button>'
    + '<button type="button" role="tab" class="' + (ui.poolMode === 'rem' ? 'is-on' : '') + '" data-xdefi-pool-mode="rem">' + escapeHtml(t('dex.withdraw')) + '</button>'
    + '</div>';

  const formHtml = ui.poolMode === 'add'
    ? '<form class="xdefi-form" data-xdefi-form="amm-add" data-pool-id="' + selected.def.id + '" data-iou-per-xah="' + escapeHtml(ratioAttr) + '" novalidate>'
      + amountCard({ name: 'xah', label: t('dex.deposit') + ' XAH', code: 'XAH', balance: ui.connected ? snap?.userXahBalance ?? null : undefined, max: maxXah, pair: 'xah' })
      + amountCard({ name: 'iou', label: t('dex.deposit') + ' ' + selected.def.iouCode, code: selected.def.iouCode, issuer: selected.def.iouIssuer, balance: ui.connected ? selected.userIouBalance : undefined, pair: 'iou' })
      + yieldBox('pool', poolYieldRows(selected, 0))
      + '<button type="submit" class="dex-sign-main xdefi-go" ' + disabled + '>' + escapeHtml(t('dex.deposit')) + ' ' + escapeHtml(selected.def.lpCode) + '</button>'
      + inlineNote(ui, 'amm-add')
      + '</form>'
    : '<form class="xdefi-form" data-xdefi-form="amm-rem" data-pool-id="' + selected.def.id + '" novalidate>'
      + amountCard({ name: 'lp', label: t('dex.withdraw') + ' ' + selected.def.lpCode, code: selected.def.lpCode, issuer: selected.def.poolAccount, balance: ui.connected ? selected.userLpBalance : undefined, pctBase: selected.userLpBalance })
      + '<button type="submit" class="dex-sign-main xdefi-go" ' + disabled + '>' + escapeHtml(t('dex.withdraw')) + ' ' + escapeHtml(selected.def.lpCode) + '</button>'
      + inlineNote(ui, 'amm-rem')
      + '</form>';

  return '<div class="xdefi-pool-grid">' + listHtml + '</div>'
    + '<section class="amm-pool-card xdefi-card" data-xdefi-section="amm-pools">'
    + '<div class="xdefi-card-head"><div class="xdefi-head-main"><h3 class="xdefi-title"><span class="xdefi-pill-icons">' + icon('XAH') + icon(selected.def.iouCode, selected.def.iouIssuer) + '</span>' + escapeHtml(selected.def.label) + ' · ' + escapeHtml(selected.def.lpCode) + '</h3>' + hookBadge() + '</div>'
    + apyBadge(feePct, t('xdefi.swapFee') + ' · LP ' + lpFeePct)
    + '</div>'
    + '<dl class="dex-dl xdefi-kv">'
    + '<dt>' + escapeHtml(t('xdefi.reserves')) + '</dt><dd>' + (st ? fmtNum(st.reserveXah, 2) + ' XAH + ' + fmtNum(st.reserveIou, 2) + ' ' + escapeHtml(selected.def.iouCode) + usdSumTag(snap?.oracle, [['XAH', st.reserveXah], [selected.def.iouCode, st.reserveIou]]) : '—') + '</dd>'
    + '<dt>' + escapeHtml(t('xdefi.swapFee')) + '</dt><dd>' + feePct + ' · LP ' + lpFeePct + '</dd>'
    + (st ? '<dt>' + escapeHtml(t('xdefi.cumFees')) + '</dt><dd>' + fmtNum(st.cumFeesXah, 2) + ' XAH + ' + fmtNum(st.cumFeesIou, 2) + ' ' + escapeHtml(selected.def.iouCode) + '</dd>' : '')
    + (st && st.priceXahPerIou > 0 ? '<dt>' + escapeHtml(t('dex.price')) + '</dt><dd>1 ' + escapeHtml(selected.def.iouCode) + ' = ' + fmtNum(st.priceXahPerIou, 4) + ' XAH</dd>' : '')
    + (ui.connected ? '<dt>' + escapeHtml(t('xdefi.yourLp', { lp: selected.def.lpCode })) + '</dt><dd><strong>' + fmtNum(selected.userLpBalance, 4) + '</strong>' + (selected.userLpBalance > 0 ? ' (' + fmtPct(userShare) + ') · ~' + fmtNum(selected.userShareXah, 2) + ' XAH + ' + fmtNum(selected.userShareIou, 2) + ' ' + escapeHtml(selected.def.iouCode) + (selected.userLpBalance > 0 ? usdSumTag(snap?.oracle, [['XAH', selected.userShareXah], [selected.def.iouCode, selected.userShareIou]]) : '') : '') + '</dd>' : '')
    + '</dl>'
    + elpHeldYieldHtml(selected, ui, elpFee, snap?.oracle)
    + modeTabs
    + formHtml
    + externalNote()
    + '</section>';
}

function lendYieldRows(p: XahauLendingPoolView, amount: number): Array<[string, string, string]> {
  const apr = p.rates?.supplyAprPct ?? null;
  const yearly = apr != null && amount > 0 ? amount * apr / 100 : null;
  const c = p.def.assetCode;
  return [
    [t('xdefi.perMonth'), yearly != null ? '+' + fmtNum(yearly / 12, 6) + ' ' + c + usdPlain(p.oracle, c, yearly / 12) : '—', 'month'],
    [t('xdefi.perYear'), yearly != null ? '+' + fmtNum(yearly, 6) + ' ' + c + usdPlain(p.oracle, c, yearly) : '—', 'year'],
  ];
}

function renderLendingTab(snap: XahauDefiSnapshot | null, ui: XahauDefiUiState): string {
  const pools: XahauLendingPoolView[] = snap?.lendingPools ?? [];
  let selected = pools.find((p) => p.def.id === ui.selectedLendingId) ?? pools[0] ?? null;
  const disabled = ui.busy || !ui.connected ? 'disabled' : '';

  const pills = pools.map((p) => {
    const active = selected?.def.id === p.def.id ? 'is-on' : '';
    return '<button type="button" class="xdefi-pool-pill ' + active + '" data-xdefi-lend="' + p.def.id + '">'
      + '<span class="xdefi-pill-icons">' + icon(p.def.assetCode, p.def.assetIssuer ?? null) + '</span>'
      + '<strong>' + escapeHtml(p.def.assetCode) + '</strong>'
      + '<span>' + escapeHtml(p.def.lpCode) + '</span>'
      + '<small class="xdefi-pill-apy">' + (p.rates ? fmtPct(p.rates.supplyAprPct) : '—') + ' APR</small>'
      + '</button>';
  }).join('');

  if (!selected) {
    return '<section class="amm-pool-card xdefi-card"><p class="dex-muted">' + escapeHtml(t('dex.loading')) + '</p></section>';
  }

  const st = selected.state;
  selected = { ...selected, oracle: snap?.oracle ?? null };
  const rates = selected.rates;
  const asset = selected.def.assetCode;
  const issuer = selected.def.assetIssuer ?? null;
  const maxDep = ui.connected ? fmtInput(selected.def.side === 'X' ? Math.max(0, selected.userAssetBalance - 1.5) : selected.userAssetBalance, 6) : '';

  return '<div class="xdefi-pool-grid is-two">' + pills + '</div>'
    + '<section class="amm-pool-card xdefi-card" data-xdefi-section="lending-spot">'
    + '<div class="xdefi-card-head"><div class="xdefi-head-main"><h3 class="xdefi-title">' + escapeHtml(t('xdefi.lendTitle', { a: asset })) + ' · ' + escapeHtml(selected.def.lpCode) + '</h3>' + hookBadge() + '</div>'
    + apyBadge(rates ? fmtPct(rates.supplyAprPct) : '—', 'Supply APR · ' + t('xdefi.variable'), rates && rates.supplyAprPct >= 0.01 ? 'up' : 'muted')
    + '</div>'
    + '<p class="xdefi-sub">' + escapeHtml(t('xdefi.lendDesc', { a: asset, lp: selected.def.lpCode })) + '</p>'
    + '<dl class="dex-dl xdefi-kv">'
    + '<dt>' + escapeHtml(t('xdefi.totalSupplied')) + '</dt><dd>' + (st ? fmtNum(st.totalSupplied, 2) + ' ' + escapeHtml(asset) + usdTag(snap?.oracle, asset, st.totalSupplied) : '—') + '</dd>'
    + '<dt>' + escapeHtml(t('xdefi.utilization')) + '</dt><dd>' + (rates ? fmtPct(rates.utilizationPct, rates.utilizationPct < 0.01 ? 4 : 2) : '—') + '</dd>'
    + '<dt>' + escapeHtml(t('xdefi.borrowApr')) + '</dt><dd>' + (rates ? fmtPct(rates.borrowAprPct) : '—') + '</dd>'
    + '<dt>' + escapeHtml(t('xdefi.indexGrowth')) + '</dt><dd>' + (rates ? '+' + fmtPct(rates.indexGrowthPct) : '—') + '</dd>'
    + (ui.connected ? '<dt>' + escapeHtml(t('xdefi.yourLp', { lp: selected.def.lpCode })) + '</dt><dd><strong>' + fmtNum(selected.userLpBalance, 4) + '</strong></dd>' : '')
    + (ui.connected ? '<dt>' + escapeHtml(t('xdefi.afterBurn')) + '</dt><dd>' + (st ? fmtNum(st.userInternalSupplied, 4) + ' ' + escapeHtml(asset) + (st.userInternalSupplied > 0 ? usdTag(snap?.oracle, asset, st.userInternalSupplied) : '') : '—') + '</dd>' : '')
    + '</dl>'
    + lendingHeldYieldHtml(selected, ui, snap?.oracle)
    + '<form class="xdefi-form" data-xdefi-form="lend-dep" data-lend-id="' + selected.def.id + '" novalidate>'
    + amountCard({ name: 'amount', label: t('dex.deposit') + ' ' + asset + ' (DEP)', code: asset, issuer, balance: ui.connected ? selected.userAssetBalance : undefined, max: maxDep })
    + yieldBox('lend', lendYieldRows(selected, 0))
    + '<button type="submit" class="dex-sign-main xdefi-go" ' + disabled + '>' + escapeHtml(t('dex.deposit')) + '</button>'
    + inlineNote(ui, 'lend-dep')
    + '</form>'
    + '<form class="xdefi-form" data-xdefi-form="lend-burn" data-lend-id="' + selected.def.id + '" novalidate>'
    + amountCard({ name: 'amount', label: t('xdefi.step1') + ' ' + selected.def.lpCode + ' (BURN)', code: selected.def.lpCode, issuer: selected.def.poolAccount, balance: ui.connected ? selected.userLpBalance : undefined, pctBase: selected.userLpBalance })
    + '<button type="submit" class="xdefi-btn-secondary xdefi-go" ' + disabled + '>Burn ' + escapeHtml(selected.def.lpCode) + '</button>'
    + inlineNote(ui, 'lend-burn')
    + '</form>'
    + '<form class="xdefi-form" data-xdefi-form="lend-wit" data-lend-id="' + selected.def.id + '" novalidate>'
    + amountCard({ name: 'amount', label: t('xdefi.step2') + ' ' + asset + ' (WIT)', code: asset, issuer, balance: ui.connected && st ? st.userInternalSupplied : undefined, pctBase: st?.userInternalSupplied })
    + '<button type="submit" class="xdefi-btn-secondary xdefi-go" ' + disabled + '>' + escapeHtml(t('dex.withdraw')) + '</button>'
    + inlineNote(ui, 'lend-wit')
    + '</form>'
    + externalNote()
    + '</section>';
}

/** Live update of the "estimated yield" rows while typing (no re-render, keeps focus). */
export function updateXahauDefiYield(form: HTMLFormElement, snap: XahauDefiSnapshot | null): void {
  const kind = form.dataset.xdefiForm;
  const box = form.querySelector<HTMLElement>('[data-xdefi-yield]');
  if (!box || !snap) return;
  const read = (name: string): number => {
    const el = form.querySelector<HTMLInputElement>('input[name="' + name + '"]');
    const v = el ? Number(el.value.replace(',', '.')) : 0;
    return Number.isFinite(v) && v > 0 ? v : 0;
  };
  const set = (key: string, text: string) => {
    const el = box.querySelector<HTMLElement>('[data-xdefi-y="' + key + '"]');
    if (el) el.textContent = text;
  };
  if (kind === 'dao-stake') {
    const typed = read('amount');
    const amount = typed > 0 ? typed : snap.dao.userStakedXxx;
    for (const [, value, key] of daoYieldRows(amount, snap)) set(key, value);
    const base = form.parentElement?.querySelector<HTMLElement>('.xdefi-yield-base');
    if (base) base.textContent = typed > 0 ? t('xdefi.forTyped') : snap.dao.userStakedXxx > 0 ? t('xdefi.forStaked') : t('xdefi.typeAmount');
  } else if (kind === 'amm-add') {
    const pool = snap.ammPools.find((p) => p.def.id === form.dataset.poolId);
    if (!pool) return;
    for (const [, value, key] of poolYieldRows(pool, read('xah'))) set(key, value);
  } else if (kind === 'lend-dep') {
    const pool = snap.lendingPools.find((p) => p.def.id === form.dataset.lendId);
    if (!pool) return;
    for (const [, value, key] of lendYieldRows({ ...pool, oracle: snap.oracle }, read('amount'))) set(key, value);
  }
}

export function renderXahauDefiHtml(snap: XahauDefiSnapshot | null, ui: XahauDefiUiState, elpFee: ElpFeeYield = cachedElpFeeYield()): string {
  const tabBtn = (id: XahauDefiSubTab, label: string) =>
    '<button type="button" role="tab" class="' + (ui.subTab === id ? 'is-on' : '') + '" aria-selected="' + (ui.subTab === id ? 'true' : 'false') + '" data-xdefi-sub="' + id + '">' + escapeHtml(label) + '</button>';

  // The note is shown inline next to the action that produced it; the top spot is only a fallback.
  const noteHtml = ui.note && !ui.noteFor ? '<div class="xdefi-note">' + ui.note + '</div>' : '';
  const errHtml = ui.error ? '<div class="xdefi-err">' + escapeHtml(ui.error) + '</div>' : '';
  const loadingHtml = ui.loading && !snap ? '<p class="dex-muted">' + escapeHtml(t('xdefi.loadingChain')) + '</p>' : '';

  let bodyHtml = '';
  if (ui.subTab === 'staking') {
    bodyHtml = renderBalanceRewardCard(snap, ui) + renderDaoStakingCard(snap, ui);
  } else if (ui.subTab === 'pools') {
    bodyHtml = renderAmmPoolsTab(snap, ui, elpFee);
  } else {
    bodyHtml = renderLendingTab(snap, ui);
  }

  return '<div class="xdefi-wrap amm-panel">'
    + '<div class="amm-mode-tabs xdefi-tabs" role="tablist">'
    + tabBtn('staking', 'Staking')
    + tabBtn('pools', t('xdefi.tabPools'))
    + tabBtn('lending', 'Lending')
    + '</div>'
    + noteHtml
    + errHtml
    + loadingHtml
    + bodyHtml
    + oracleFooter(snap)
    + '</div>';
}

export interface XahauSwapRouteView {
  active: 'book' | 'amm';
  better: 'book' | 'amm';
  poolLabel: string;
  toCode: string;
  bookOut: number | null;
  ammOut: number | null;
  hasPay: boolean;
  oracle?: { fromCode: string; toCode: string; refRate: number; devPct: number | null; provider: string; age: string; stale: boolean } | null;
}

function oracleRefRow(o: NonNullable<XahauSwapRouteView['oracle']>): string {
  const warn = o.devPct != null && Math.abs(o.devPct) > 3;
  const dev = o.devPct == null ? '' : '<strong class="xdefi-oracle-dev' + (warn ? ' is-warn' : '') + '">'
    + escapeHtml((o.devPct > 0 ? '+' : o.devPct < 0 ? '−' : '') + fmtPct(Math.abs(o.devPct)) + (warn ? ' ⚠' : '')) + '</strong>';
  return '<div class="xdefi-oracle-row' + (warn ? ' is-warn' : '') + '">'
    + '<span>' + escapeHtml(t('xdefi.oracleRef') + ': 1 ' + o.fromCode + ' = ' + fmtNum(o.refRate, o.refRate < 1 ? 6 : 4) + ' ' + o.toCode) + '</span>'
    + dev
    + '<small>' + escapeHtml(o.provider + ' · ' + o.age + (o.stale ? ' · ' + t('xdefi.oracleStale') : '')) + '</small>'
    + '</div>';
}

/** Swapwick-style route switcher for Xahau Swap: DEX order book vs Protocol X AMM pool. */
export function renderXahauSwapRouteHtml(v: XahauSwapRouteView): string {
  const fmtOut = (n: number | null) =>
    n != null && n > 0
      ? (v.hasPay ? '≈ ' : '1 → ') + fmtNum(n, n < 1 ? 6 : 4) + ' ' + escapeHtml(v.toCode)
      : '—';
  const bestTag = (side: 'book' | 'amm') =>
    v.better === side && (side === 'amm' ? v.ammOut != null : v.bookOut != null)
      ? '<em class="xdefi-route-best">' + escapeHtml(t('xdefi.routeBest')) + '</em>'
      : '';
  const btn = (side: 'book' | 'amm', label: string, out: number | null) =>
    '<button type="button" role="tab" class="' + (v.active === side ? 'is-on' : '') + '" aria-selected="' + (v.active === side ? 'true' : 'false') + '" data-xahau-route-pick="' + side + '">'
    + '<span class="xdefi-route-name">' + escapeHtml(label) + bestTag(side) + '</span>'
    + '<small class="xdefi-route-val">' + fmtOut(out) + '</small>'
    + '</button>';
  return '<div class="xdefi-route-wrap">'
    + '<div class="amm-mode-tabs xdefi-route-tabs" role="tablist">'
    + btn('book', t('xdefi.routeBook'), v.bookOut)
    + btn('amm', t('xdefi.routeAmm') + ' (' + v.poolLabel + ')', v.ammOut)
    + '</div>'
    + (v.oracle ? oracleRefRow(v.oracle) : '')
    + (v.active === 'amm' ? '<p class="xdefi-ext-note">' + escapeHtml(t('xdefi.swapAmmNote')) + '</p>' : '')
    + '</div>';
}

/* ---------------- Held position yield (ELP / LXH / LEV) ---------------- */

/**
 * Decimal places needed so a positive value is never rounded to 0: at least `base`, more for tiny values,
 * enough to show `sig` significant digits. Capped at 20 (Intl limit).
 */
function decimalsWithoutZero(n: number, base: number, sig: number): number {
  let d = base;
  const lead = Math.ceil(-Math.log10(n));
  d = Math.max(d, lead + sig - 1);
  while (d < 20 && Number(n.toFixed(d)) === 0) d++;
  return Math.min(d, 20);
}

/** Yield amount: 0 only when really zero; any tiny positive amount is shown with enough decimals. */
export function fmtYieldAmount(n: number): string {
  if (!Number.isFinite(n) || n === 0) return '0';
  if (n < 0) return fmtNum(n, 6);
  const d = decimalsWithoutZero(n, 6, 2);
  if (d <= 6) return fmtNum(n, 6);
  return formatNumber(n, { maximumFractionDigits: d });
}

/** Position APR: 0% only when really zero; below 0.01% the real tiny value is shown (e.g. 0.0000185%), not "<0.01%". */
export function fmtYieldApr(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  if (n === 0) return formatNumber(0, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';
  if (n > 0 && n < 0.01) {
    const d = decimalsWithoutZero(n, 2, 3);
    return formatNumber(n, { minimumFractionDigits: 2, maximumFractionDigits: d }) + '%';
  }
  return fmtPct(n);
}

function yieldAmountText(n: number, code: string, _oracle: XahauPriceOracle | null | undefined, sign = true): string {
  return (sign && n > 0 ? '+' : '') + fmtYieldAmount(n) + ' ' + code;
}

interface PositionYieldView {
  id: string;
  aprPct: number | null;
  aprLabel: string;
  /** Profit is valued in this code. */
  code: string;
  amount: number;
  state: 'ready' | 'loading' | 'unavailable';
  note: string;
}

function lendingPositionYield(p: XahauLendingPoolView): PositionYieldView | null {
  const amount = lendingSuppliedAmount(p);
  if (!(amount > 1e-9)) return null;
  const apr = p.rates?.supplyAprPct ?? null;
  return {
    id: p.def.id,
    aprPct: apr,
    aprLabel: 'Supply APR',
    code: p.def.assetCode,
    amount,
    state: apr == null ? 'unavailable' : 'ready',
    note: '',
  };
}

function elpPositionYield(p: XahauAmmPoolView, fee: ElpFeeYield): PositionYieldView | null {
  if (p.def.id !== 'elp' || !(p.userLpBalance > 1e-9) || !p.state) return null;
  const value = p.userShareXah + p.userShareIou * p.state.priceXahPerIou;
  const base = { id: 'elp', aprLabel: t('xdefi.posFeeApr'), code: 'XAH', amount: value };
  if (fee.status === 'ready') {
    const apr = fee.apr.aprPct;
    return { ...base, aprPct: apr, state: 'ready', note: t('xdefi.posElpNote', { d: fmtNum(fee.apr.windowDays, 0) }) };
  }
  if (fee.status === 'loading') return { ...base, aprPct: null, state: 'loading', note: t('xdefi.posElpLoading') };
  return {
    ...base,
    aprPct: null,
    state: 'unavailable',
    note: t('xdefi.posElpUnavailable', { f: fmtPct(p.state.feeBps / 100), l: fmtPct(p.state.lpFeeBps / 100) }),
  };
}

function positionYieldBox(v: PositionYieldView, oracle: XahauPriceOracle | null | undefined, baseText: string): string {
  const aprText = v.state === 'loading' ? '…' : v.aprPct == null ? t('xdefi.posUnavailableShort') : fmtYieldApr(v.aprPct);
  const rows: Array<[string, string]> = [[v.aprLabel, aprText]];
  if (v.state === 'ready' && v.aprPct != null) {
    const y = yieldPeriods(v.amount, v.aprPct);
    rows.push([t('xdefi.perDay'), yieldAmountText(y.daily, v.code, oracle)]);
    rows.push([t('xdefi.perMonth'), yieldAmountText(y.monthly, v.code, oracle)]);
    rows.push([t('xdefi.perYear'), yieldAmountText(y.yearly, v.code, oracle)]);
  }
  return '<div class="xdefi-yield xdefi-pos-yield" data-xdefi-pos-yield="' + escapeHtml(v.id) + '">'
    + '<div class="xdefi-yield-title">' + escapeHtml(t('xdefi.posYieldTitle')) + '</div>'
    + rows.map(([l, val], i) => '<div class="xdefi-yield-row' + (i > 0 ? ' xdefi-pos-profit' : ' xdefi-pos-apr') + '"><span>' + escapeHtml(l) + '</span><strong>' + escapeHtml(val) + '</strong></div>').join('')
    + '<p class="xdefi-sub xdefi-yield-base">' + escapeHtml(baseText) + '</p>'
    + (v.note ? '<p class="xdefi-sub xdefi-yield-base">' + escapeHtml(v.note) + '</p>' : '')
    + '</div>';
}

/** One compact line for the Account tab rows. */
function positionYieldLine(v: PositionYieldView, oracle: XahauPriceOracle | null | undefined): string {
  const parts: string[] = [];
  if (v.state === 'ready' && v.aprPct != null) {
    const y = yieldPeriods(v.amount, v.aprPct);
    parts.push(v.aprLabel + ' ' + fmtYieldApr(v.aprPct));
    parts.push(t('xdefi.perDay') + ' ' + yieldAmountText(y.daily, v.code, oracle, false));
    parts.push(t('xdefi.perMonth') + ' ' + yieldAmountText(y.monthly, v.code, oracle, false));
    parts.push(t('xdefi.perYear') + ' ' + yieldAmountText(y.yearly, v.code, oracle, false));
  } else if (v.state === 'loading') {
    parts.push(t('xdefi.posElpLoading'));
  } else {
    parts.push(v.aprLabel + ': ' + t('xdefi.posUnavailableShort'));
  }
  return '<span class="xdefi-acct-yield" data-xdefi-acct-yield="' + escapeHtml(v.id) + '">' + escapeHtml(parts.join(' · ')) + '</span>';
}


function lendingHeldYieldHtml(p: XahauLendingPoolView, ui: XahauDefiUiState, oracle: XahauPriceOracle | null | undefined): string {
  if (!ui.connected) return '';
  const v = lendingPositionYield(p);
  if (!v) return '';
  return positionYieldBox(v, oracle, t('xdefi.posForSupplied', { a: fmtNum(v.amount, 4), c: v.code }));
}

function elpHeldYieldHtml(p: XahauAmmPoolView, ui: XahauDefiUiState, fee: ElpFeeYield, oracle: XahauPriceOracle | null | undefined): string {
  if (!ui.connected) return '';
  const v = elpPositionYield(p, fee);
  if (!v) return '';
  return positionYieldBox(v, oracle, t('xdefi.posForLp', { v: fmtNum(v.amount, 2) }));
}

function acctYieldHtml(snap: XahauDefiSnapshot | null, kind: string, id: string, elpFee: ElpFeeYield): string {
  if (!snap) return '';
  if (kind === 'lending') {
    const p = snap.lendingPools.find((x) => x.def.id === id);
    const v = p ? lendingPositionYield(p) : null;
    return v ? positionYieldLine(v, snap.oracle) : '';
  }
  if (kind === 'lp' && id === 'elp') {
    const p = snap.ammPools.find((x) => x.def.id === 'elp');
    const v = p ? elpPositionYield(p, elpFee) : null;
    return v ? positionYieldLine(v, snap.oracle) : '';
  }
  return '';
}

/** Compact Xahau DeFi positions card for the Account tab on Xahau. */
export function renderXahauDefiPortfolioHtml(snap: XahauDefiSnapshot | null, loading: boolean, elpFee: ElpFeeYield = cachedElpFeeYield()): string {
  const openBtn = '<button type="button" class="xdefi-acct-open" data-xdefi-open-tab>' + escapeHtml(t('xdefi.openPools')) + ' ›</button>';
  if (!snap && loading) {
    return '<section class="amm-pool-card xdefi-card xdefi-acct-card">'
      + '<div class="xdefi-acct-head"><h3 class="xdefi-title">' + escapeHtml(t('xdefi.acctTitle')) + '</h3>' + openBtn + '</div>'
      + '<p class="dex-muted">' + escapeHtml(t('dex.loading')) + '</p></section>';
  }
  const summary = computeXahauDefiPortfolio(snap);
  if (!summary.hasAny) {
    return '<section class="amm-pool-card xdefi-card xdefi-acct-card is-empty">'
      + '<div class="xdefi-acct-head"><h3 class="xdefi-title">' + escapeHtml(t('xdefi.acctTitle')) + '</h3>' + openBtn + '</div>'
      + '<p class="xdefi-sub">' + escapeHtml(t('xdefi.acctEmpty')) + '</p></section>';
  }
  const rowsHtml = summary.rows.map((row) => {
    const detailText = row.kind === 'reward'
      ? (row.detail === 'claimable' ? t('xdefi.brClaimable') : t('xdefi.brAccrued'))
      : row.detail;
    const usd = row.valueXah != null ? oracleUsdValue(snap?.oracle, 'XAH', row.valueXah) : null;
    const valText = row.valueXah != null ? '≈ ' + fmtNum(row.valueXah, 2) + ' XAH' + (usd != null ? ' · ' + fmtUsd(usd) : '') : '—';
    return '<div class="xdefi-acct-row">'
      + '<div class="xdefi-acct-main"><strong>' + escapeHtml(row.label) + '</strong><span>' + escapeHtml(fmtNum(row.amount, 4) + ' ' + row.amountCode) + ' · ' + escapeHtml(detailText) + '</span>' + acctYieldHtml(snap, row.kind, row.id, elpFee) + '</div>'
      + '<div class="xdefi-acct-val">' + escapeHtml(valText) + '</div>'
      + '</div>';
  }).join('');
  return '<section class="amm-pool-card xdefi-card xdefi-acct-card" data-xdefi-acct>'
    + '<div class="xdefi-acct-head"><h3 class="xdefi-title">' + escapeHtml(t('xdefi.acctTitle')) + '</h3>' + openBtn + '</div>'
    + '<div class="xdefi-acct-list">' + rowsHtml + '</div>'
    + '<div class="xdefi-acct-total"><span>' + escapeHtml(t('xdefi.acctTotal')) + '</span><strong>≈ ' + escapeHtml(fmtNum(summary.totalValueXah, 2)) + ' XAH' + escapeHtml((() => { const u = oracleUsdValue(snap?.oracle, 'XAH', summary.totalValueXah); return u != null ? ' · ' + fmtUsd(u) : ''; })()) + '</strong></div>'
    + oracleFooter(snap)
    + '</section>';
}
