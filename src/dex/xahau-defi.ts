// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Xahau Staking & Pools (spot-only):
 * - Native Xahau Balance Adjustments (ClaimReward, ~4% APY)
 * - External Protocol X Hooks: AMM pools (ELP, XLP, RLP), XXX DAO staking, and spot Lending (LXH, LEV)
 *
 * Read-only state is fetched directly from public Xahau JSON-RPC (https://xahau.network)
 * because account_namespace is not proxied by opencharts-proxy.
 * Signing payloads are plain Xahau JSON (NetworkID 21337) handed to Xaman.
 */

import { XAHAU_NODES } from '../config/ledger-nodes';
import { encodeXrplCurrency } from '../sources/ledger-tokens';
import { XAHAU_NETWORK_ID, formatValue, toDrops, type TxJson } from './tx';

export const XAHAU_GENESIS_ACCOUNT = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
export const XAHAU_GENESIS_NAMESPACE = '0000000000000000000000000000000000000000000000000000000000000000';
export const DEFAULT_REWARD_RATE = 1 / 300;
export const DEFAULT_REWARD_DELAY_SEC = 2_600_000;
export const RIPPLE_EPOCH_OFFSET_SEC = 946_684_800;

export interface ProtocolXAmmPoolDef {
  id: string;
  lpCode: string;
  poolAccount: string;
  iouCode: string;
  iouIssuer: string;
  namespace: string;
  label: string;
}

export const PROTOCOL_X_AMM_NAMESPACE = '6691371A7C9EF8FAEC827FEA73FDA53E5A92DBB7FA42352B470595883D6A8744';

export const PROTOCOL_X_AMM_POOLS: readonly ProtocolXAmmPoolDef[] = [
  {
    id: 'elp',
    lpCode: 'ELP',
    poolAccount: 'rAMMznwkgL1BB6o4eYWufMAdy6t1LPgnf',
    iouCode: 'EVR',
    iouIssuer: 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8',
    namespace: PROTOCOL_X_AMM_NAMESPACE,
    label: 'XAH / EVR',
  },
  {
    id: 'xlp',
    lpCode: 'XLP',
    poolAccount: 'rLPXFdgvriFHXt7WYybqJSu49Ff5DRzq1u',
    iouCode: 'XXX',
    iouIssuer: 'rxxxx9gmp1DSJ8bE4Gya48VtRdPPz7mHF',
    namespace: PROTOCOL_X_AMM_NAMESPACE,
    label: 'XAH / XXX',
  },
  {
    id: 'rlp',
    lpCode: 'RLP',
    poolAccount: 'rRLPRi86xXjq8QmuvcpUfN6dg3etmCNHT',
    iouCode: 'RVN',
    iouIssuer: 'rodinGM9xiKq7rDDnLPyieREkqGJ6zKyb',
    namespace: PROTOCOL_X_AMM_NAMESPACE,
    label: 'XAH / RVN',
  },
];

export const PROTOCOL_X_DAO = {
  account: 'rxxxx9gmp1DSJ8bE4Gya48VtRdPPz7mHF',
  tokenCode: 'XXX',
  coreNamespace: 'F8951F87DA2CCF6C5A5E353D457CFE1E6CA3B595521BEAB2ECEAF8B1A7ABC67B',
} as const;

export interface ProtocolXLendingPoolDef {
  id: string;
  lpCode: string;
  poolAccount: string;
  assetCode: string;
  assetIssuer?: string;
  side: 'X' | 'I';
  namespace: string;
  label: string;
}

export const PROTOCOL_X_LENDING_NAMESPACE = '263EC529D0F9E67191C9027667DD6B5AC9473EEAC14B3E5E266AC927E55C779B';

let discoveredAmmPools: readonly ProtocolXAmmPoolDef[] | null = null;
let discoveredLendingPools: readonly ProtocolXLendingPoolDef[] | null = null;

/** Register pools discovered live from the Xahau ledger; empty arrays keep the hardcoded fallback. */
export function setDiscoveredProtocolXPools(
  amm: readonly ProtocolXAmmPoolDef[],
  lending: readonly ProtocolXLendingPoolDef[],
): void {
  discoveredAmmPools = amm.length > 0 ? amm : null;
  discoveredLendingPools = lending.length > 0 ? lending : null;
}

export function getActiveProtocolXAmmPools(): readonly ProtocolXAmmPoolDef[] {
  return discoveredAmmPools && discoveredAmmPools.length > 0 ? discoveredAmmPools : PROTOCOL_X_AMM_POOLS;
}

export function getActiveProtocolXLendingPools(): readonly ProtocolXLendingPoolDef[] {
  return discoveredLendingPools && discoveredLendingPools.length > 0 ? discoveredLendingPools : PROTOCOL_X_LENDING_POOLS;
}

export const PROTOCOL_X_LENDING_POOLS: readonly ProtocolXLendingPoolDef[] = [
  {
    id: 'lxh',
    lpCode: 'LXH',
    poolAccount: 'rLoAxwmnrSnTtH58TJYi12coKUWePcENLU',
    assetCode: 'XAH',
    side: 'X',
    namespace: PROTOCOL_X_LENDING_NAMESPACE,
    label: 'XAH Lending (LXH)',
  },
  {
    id: 'lev',
    lpCode: 'LEV',
    poolAccount: 'rLoANdfWMtXnv2xYKsTDDkrEDyH71bMUfw',
    assetCode: 'EVR',
    assetIssuer: 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8',
    side: 'I',
    namespace: PROTOCOL_X_LENDING_NAMESPACE,
    label: 'EVR Lending (LEV)',
  },
];

/* ---------------- encoding & decoding helpers ---------------- */

const RIPPLE_ALPHABET = 'rpshnaf39wBUDNEGHJKLM4PQRST7VWXYZ2bcdeCg65jkm8oFqi1tuvAxyz';
const RIPPLE_MAP = new Map<string, number>([...RIPPLE_ALPHABET].map((ch, idx) => [ch, idx]));

/** Decode a classic XRPL/Xahau r-address to its 20-byte AccountID (40 uppercase hex chars). */
export function decodeClassicAddressToHex(address: string): string {
  const s = address.trim();
  if (!s.startsWith('r') || s.length < 25 || s.length > 35) {
    throw new Error(`Invalid classic address: ${address}`);
  }
  const bytes: number[] = [0];
  for (const ch of s) {
    const val = RIPPLE_MAP.get(ch);
    if (val == null) throw new Error(`Invalid base58 char in address: ${ch}`);
    let carry = val;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i]! * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let leadingZeros = 0;
  for (let i = 0; i < s.length && s[i] === RIPPLE_ALPHABET[0]; i++) leadingZeros++;
  const out = new Uint8Array(leadingZeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    out[leadingZeros + i] = bytes[bytes.length - 1 - i]!;
  }
  if (out.length !== 25 || out[0] !== 0x00) {
    throw new Error(`Unexpected decoded address length/version for ${address}`);
  }
  let hex = '';
  for (let i = 1; i <= 20; i++) {
    hex += out[i]!.toString(16).padStart(2, '0');
  }
  return hex.toUpperCase();
}

export function asciiToHex(text: string): string {
  let hex = '';
  for (let i = 0; i < text.length; i++) {
    hex += text.charCodeAt(i).toString(16).padStart(2, '0');
  }
  return hex.toUpperCase();
}

export function u64BeHex(value: bigint): string {
  if (value < 0n || value > 0xffff_ffff_ffff_ffffn) {
    throw new Error('Value out of uint64 range');
  }
  return value.toString(16).padStart(16, '0').toUpperCase();
}

export function parseBigEndianU64(hex: string, byteOffset: number): bigint {
  const start = byteOffset * 2;
  const slice = hex.slice(start, start + 16);
  if (slice.length < 16) return 0n;
  return BigInt('0x' + slice);
}

export function parseBigEndianU32(hex: string, byteOffset: number): number {
  const start = byteOffset * 2;
  const slice = hex.slice(start, start + 8);
  if (slice.length < 8) return 0;
  return Number.parseInt(slice, 16);
}

/** Decode an 8-byte little-endian Xahau XFL float (as stored in Genesis RR/RD HookState). */
export function decodeXflLittleEndian(hex: string): number {
  if (!hex || hex.length !== 16) return NaN;
  let le = 0n;
  for (let i = 0; i < 8; i++) {
    const byte = BigInt(Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16));
    le |= byte << BigInt(i * 8);
  }
  if (le === 0n) return 0;
  const mant = le & ((1n << 54n) - 1n);
  const exp = Number((le >> 54n) & 0xffn) - 97;
  // In XFL bit 62 = 1 means positive (non-negative), bit 62 = 0 means negative.
  const positive = ((le >> 62n) & 1n) === 1n;
  const val = Number(mant) * Math.pow(10, exp);
  return positive ? val : -val;
}

/* ---------------- Balance Reward computation ---------------- */

export type BalanceRewardStatus = 'inactive' | 'accruing' | 'claimable';

export interface BalanceRewardInfo {
  status: BalanceRewardStatus;
  balanceXah: number;
  estimatedXah: number;
  rewardRate: number;
  rewardDelaySec: number;
  remainingSec: number;
  lastClaimRippleTime: number | null;
  readyAtUnix: number | null;
}

export interface BalanceRewardInput {
  balanceDrops: string | number;
  rewardAccumulatorHex?: string;
  rewardLgrFirst?: number;
  rewardLgrLast?: number;
  rewardTime?: number;
  currentLedgerIndex: number;
  currentLedgerCloseTime: number;
  rewardRate?: number;
  rewardDelaySec?: number;
}

export function computeBalanceReward(input: BalanceRewardInput): BalanceRewardInfo {
  const balanceXah = Number(input.balanceDrops) / 1_000_000;
  const rewardRate = input.rewardRate && input.rewardRate > 0 ? input.rewardRate : DEFAULT_REWARD_RATE;
  const rewardDelaySec = input.rewardDelaySec && input.rewardDelaySec > 0 ? input.rewardDelaySec : DEFAULT_REWARD_DELAY_SEC;

  if (input.rewardLgrFirst == null || input.rewardTime == null) {
    return {
      status: 'inactive',
      balanceXah: Number.isFinite(balanceXah) ? balanceXah : 0,
      estimatedXah: 0,
      rewardRate,
      rewardDelaySec,
      remainingSec: 0,
      lastClaimRippleTime: null,
      readyAtUnix: null,
    };
  }

  const acc = input.rewardAccumulatorHex ? Number.parseInt(input.rewardAccumulatorHex, 16) : 0;
  const first = input.rewardLgrFirst;
  const last = input.rewardLgrLast ?? first;
  const cur = input.currentLedgerIndex;

  let accum = Number.isFinite(acc) ? acc : 0;
  if (balanceXah > 0 && cur > last) {
    accum += balanceXah * (cur - last);
  }
  const elapsedLedgers = cur - first;
  const avgBalance = elapsedLedgers > 0 ? accum / elapsedLedgers : balanceXah;
  const estimatedXah = Math.max(0, avgBalance * rewardRate);

  const elapsedSec = Math.max(0, input.currentLedgerCloseTime - input.rewardTime);
  const remainingSec = Math.max(0, rewardDelaySec - elapsedSec);
  const status: BalanceRewardStatus = remainingSec === 0 ? 'claimable' : 'accruing';
  const readyAtUnix = (input.rewardTime + rewardDelaySec) + RIPPLE_EPOCH_OFFSET_SEC;

  return {
    status,
    balanceXah: Number.isFinite(balanceXah) ? balanceXah : 0,
    estimatedXah,
    rewardRate,
    rewardDelaySec,
    remainingSec,
    lastClaimRippleTime: input.rewardTime,
    readyAtUnix,
  };
}

/* ---------------- HookState decoders ---------------- */

export interface HookStateEntry {
  HookStateKey?: string;
  HookStateData?: string;
}

export interface DecodedAmmPoolState {
  reserveXah: number;
  reserveIou: number;
  totalShares: number;
  cumFeesXah: number;
  cumFeesIou: number;
  feeBps: number;
  /** DAO share of the swap fee (dao_bps); 0 in TCFG means the 1/6 default observed on-chain (16.67%). */
  daoFeeShareBps: number;
  /** LP share of swap volume in bps = fee_bps × (1 − dao share). */
  lpFeeBps: number;
  priceXahPerIou: number;
}

export const PROTOCOL_X_DEFAULT_DAO_FEE_SHARE_BPS = 1667;

export function decodeAmmPoolState(entries: readonly HookStateEntry[]): DecodedAmmPoolState | null {
  const cfgKey = '01' + '0'.repeat(62);
  const tcfgKey = 'C1' + '0'.repeat(62);
  const cfg = entries.find((e) => (e.HookStateKey ?? '').toUpperCase() === cfgKey);
  if (!cfg?.HookStateData || cfg.HookStateData.length < 48) return null;
  const data = cfg.HookStateData.toUpperCase();
  const reserveXah = Number(parseBigEndianU64(data, 0)) / 1_000_000;
  const reserveIou = Number(parseBigEndianU64(data, 8)) / 1_000_000;
  const totalShares = Number(parseBigEndianU64(data, 16)) / 1_000_000;
  const cumFeesXah = data.length >= 64 ? Number(parseBigEndianU64(data, 24)) / 1_000_000 : 0;
  const cumFeesIou = data.length >= 80 ? Number(parseBigEndianU64(data, 32)) / 1_000_000 : 0;

  let feeBps = 100;
  let daoFeeShareBps = PROTOCOL_X_DEFAULT_DAO_FEE_SHARE_BPS;
  const tcfg = entries.find((e) => (e.HookStateKey ?? '').toUpperCase() === tcfgKey);
  if (tcfg?.HookStateData && tcfg.HookStateData.length >= 8) {
    const raw = parseBigEndianU32(tcfg.HookStateData.toUpperCase(), 0);
    if (raw > 0 && raw <= 10_000) feeBps = raw;
  }
  if (tcfg?.HookStateData && tcfg.HookStateData.length >= 16) {
    const rawDao = parseBigEndianU32(tcfg.HookStateData.toUpperCase(), 4);
    if (rawDao > 0 && rawDao <= 10_000) daoFeeShareBps = rawDao;
  }

  return {
    reserveXah,
    reserveIou,
    totalShares,
    cumFeesXah,
    cumFeesIou,
    feeBps,
    daoFeeShareBps,
    lpFeeBps: feeBps * (1 - daoFeeShareBps / 10_000),
    priceXahPerIou: reserveIou > 0 ? reserveXah / reserveIou : 0,
  };
}

export interface AmmFeeCounters {
  cumFeesXah: number;
  cumFeesIou: number;
}

/** Cumulative LP fee counters (offsets 24 / 32) from an AMM CFG (0x01) HookState blob. */
export function decodeAmmFeeCounters(data: string | null | undefined): AmmFeeCounters | null {
  if (!data || data.length < 80) return null;
  const d = data.toUpperCase();
  return {
    cumFeesXah: Number(parseBigEndianU64(d, 24)) / 1_000_000,
    cumFeesIou: Number(parseBigEndianU64(d, 32)) / 1_000_000,
  };
}

export interface DecodedDaoStakingState {
  /** Core POOL (0x10) offset 0: cumulative XAH profit credited to the DAO, in XAH. */
  cumProfitXah: number;
  totalStakedXxx: number;
  userStakedXxx: number;
  userGovPowerXxx: number;
  userVestingUnlock: number;
}

export function decodeDaoStakingState(
  entries: readonly HookStateEntry[],
  userAccountIdHex?: string | null,
): DecodedDaoStakingState {
  const tstkKey = '16' + '0'.repeat(62);
  const tstk = entries.find((e) => (e.HookStateKey ?? '').toUpperCase() === tstkKey);
  const totalStakedXxx = tstk?.HookStateData && tstk.HookStateData.length >= 16
    ? Number(parseBigEndianU64(tstk.HookStateData.toUpperCase(), 0)) / 1_000_000
    : 0;
  const poolKey = '10' + '0'.repeat(62);
  const pool = entries.find((e) => (e.HookStateKey ?? '').toUpperCase() === poolKey);
  const cumProfitXah = pool?.HookStateData && pool.HookStateData.length >= 16
    ? Number(parseBigEndianU64(pool.HookStateData.toUpperCase(), 0)) / 1_000_000
    : 0;

  let userStakedXxx = 0;
  let userGovPowerXxx = 0;
  let userVestingUnlock = 0;

  if (userAccountIdHex && userAccountIdHex.length === 40) {
    const stkrKey = ('12' + userAccountIdHex + '0'.repeat(22)).toUpperCase();
    const stkr = entries.find((e) => (e.HookStateKey ?? '').toUpperCase() === stkrKey);
    if (stkr?.HookStateData && stkr.HookStateData.length >= 72) {
      const data = stkr.HookStateData.toUpperCase();
      userStakedXxx = Number(parseBigEndianU64(data, 0)) / 1_000_000;
      userGovPowerXxx = Number(parseBigEndianU64(data, 20)) / 1_000_000;
      userVestingUnlock = parseBigEndianU32(data, 32);
    }
  }

  return { cumProfitXah, totalStakedXxx, userStakedXxx, userGovPowerXxx, userVestingUnlock };
}

export interface DecodedLendingPoolState {
  totalSupplied: number;
  totalBorrowed: number;
  supplyIndex: number;
  userInternalSupplied: number;
  baseBps: number;
  slopeBps: number;
  reserveBps: number;
}

export const LENDING_DEFAULT_BASE_BPS = 500;
export const LENDING_DEFAULT_SLOPE_BPS = 0;
export const LENDING_DEFAULT_RESERVE_BPS = 2500;

export function decodeLendingPoolState(
  entries: readonly HookStateEntry[],
  side: 'X' | 'I',
  userAccountIdHex?: string | null,
): DecodedLendingPoolState | null {
  const cfgKey = '01' + '0'.repeat(62);
  const cfg = entries.find((e) => (e.HookStateKey ?? '').toUpperCase() === cfgKey);
  if (!cfg?.HookStateData || cfg.HookStateData.length < 128) return null;
  const data = cfg.HookStateData.toUpperCase();
  const totalSupp = side === 'X'
    ? Number(parseBigEndianU64(data, 0)) / 1_000_000
    : Number(parseBigEndianU64(data, 8)) / 1_000_000;
  const totalBorr = side === 'X'
    ? Number(parseBigEndianU64(data, 16)) / 1_000_000
    : Number(parseBigEndianU64(data, 24)) / 1_000_000;
  const idxRaw = side === 'X'
    ? Number(parseBigEndianU64(data, 32))
    : Number(parseBigEndianU64(data, 40));
  const supplyIndex = idxRaw > 0 ? idxRaw / 1_000_000_000 : 1;

  let userInternalSupplied = 0;
  if (userAccountIdHex && userAccountIdHex.length === 40) {
    const posKey = ('02' + userAccountIdHex + '0'.repeat(22)).toUpperCase();
    const pos = entries.find((e) => (e.HookStateKey ?? '').toUpperCase() === posKey);
    if (pos?.HookStateData && pos.HookStateData.length >= 32) {
      const pdata = pos.HookStateData.toUpperCase();
      const scaled = side === 'X'
        ? Number(parseBigEndianU64(pdata, 0)) / 1_000_000
        : Number(parseBigEndianU64(pdata, 8)) / 1_000_000;
      userInternalSupplied = scaled * supplyIndex;
    }
  }

  let baseBps = LENDING_DEFAULT_BASE_BPS;
  let slopeBps = LENDING_DEFAULT_SLOPE_BPS;
  let reserveBps = LENDING_DEFAULT_RESERVE_BPS;
  const tcfgKey = 'C1' + '0'.repeat(62);
  const tcfg = entries.find((e) => (e.HookStateKey ?? '').toUpperCase() === tcfgKey);
  if (tcfg?.HookStateData && tcfg.HookStateData.length >= 40) {
    const td = tcfg.HookStateData.toUpperCase();
    const base = parseBigEndianU32(td, 8);
    const slope = parseBigEndianU32(td, 12);
    const res = parseBigEndianU32(td, 16);
    if (base > 0 && base <= 10_000) baseBps = base;
    if (slope <= 100_000) slopeBps = slope;
    if (res <= 10_000) reserveBps = res;
  }

  return { totalSupplied: totalSupp, totalBorrowed: totalBorr, supplyIndex, userInternalSupplied, baseBps, slopeBps, reserveBps };
}

/* ---------------- Transaction payload builders ---------------- */

function hookParam(name: string, valueHex: string): { HookParameter: { HookParameterName: string; HookParameterValue: string } } {
  return {
    HookParameter: {
      HookParameterName: asciiToHex(name),
      HookParameterValue: valueHex.toUpperCase(),
    },
  };
}

/** Native Xahau ClaimReward: opt-in / monthly claim, or opt-out (Flags: 1, no Issuer). */
export function buildClaimRewardTx(account: string, mode: 'claim' | 'optOut' = 'claim'): TxJson {
  if (mode === 'optOut') {
    return {
      TransactionType: 'ClaimReward',
      Account: account,
      Flags: 1,
      NetworkID: XAHAU_NETWORK_ID,
    };
  }
  return {
    TransactionType: 'ClaimReward',
    Account: account,
    Issuer: XAHAU_GENESIS_ACCOUNT,
    NetworkID: XAHAU_NETWORK_ID,
  };
}

/** Protocol X AMM add liquidity: single Remit with XAH + IOU and CMD=ADD. */
export function buildProtocolXAmmAddTx(
  account: string,
  pool: ProtocolXAmmPoolDef,
  xahAmount: number,
  iouAmount: number,
): TxJson {
  return {
    TransactionType: 'Remit',
    Account: account,
    Destination: pool.poolAccount,
    Amounts: [
      { AmountEntry: { Amount: toDrops(xahAmount) } },
      {
        AmountEntry: {
          Amount: {
            currency: encodeXrplCurrency(pool.iouCode),
            issuer: pool.iouIssuer,
            value: formatValue(iouAmount),
          },
        },
      },
    ],
    HookParameters: [hookParam('CMD', asciiToHex('ADD'))],
    NetworkID: XAHAU_NETWORK_ID,
  };
}

/** Protocol X AMM remove liquidity: Payment of LP IOU back to pool with CMD=REM. */
export function buildProtocolXAmmRemoveTx(
  account: string,
  pool: ProtocolXAmmPoolDef,
  lpAmount: number,
): TxJson {
  return {
    TransactionType: 'Payment',
    Account: account,
    Destination: pool.poolAccount,
    Amount: {
      currency: encodeXrplCurrency(pool.lpCode),
      issuer: pool.poolAccount,
      value: formatValue(lpAmount),
    },
    HookParameters: [hookParam('CMD', asciiToHex('REM'))],
    NetworkID: XAHAU_NETWORK_ID,
  };
}

/** Protocol X DAO XXX staking: Payment of XXX to DAO with CMD=STAK. */
export function buildDaoStakeTx(account: string, xxxAmount: number): TxJson {
  return {
    TransactionType: 'Payment',
    Account: account,
    Destination: PROTOCOL_X_DAO.account,
    Amount: {
      currency: encodeXrplCurrency(PROTOCOL_X_DAO.tokenCode),
      issuer: PROTOCOL_X_DAO.account,
      value: formatValue(xxxAmount),
    },
    HookParameters: [hookParam('CMD', asciiToHex('STAK'))],
    NetworkID: XAHAU_NETWORK_ID,
  };
}

/** Protocol X DAO XXX unstaking: Invoke with CMD=UNSTK and AMT (uint64 BE micro-XXX). */
export function buildDaoUnstakeTx(account: string, xxxAmount: number): TxJson {
  if (!Number.isFinite(xxxAmount) || xxxAmount <= 0) throw new Error('Amount must be greater than zero');
  const micro = BigInt(Math.floor(xxxAmount * 1_000_000 + 1e-9));
  if (micro < 1n) throw new Error('Amount is below minimum unit');
  return {
    TransactionType: 'Invoke',
    Account: account,
    Destination: PROTOCOL_X_DAO.account,
    HookParameters: [
      hookParam('CMD', asciiToHex('UNSTK')),
      hookParam('AMT', u64BeHex(micro)),
    ],
    NetworkID: XAHAU_NETWORK_ID,
  };
}

/** Protocol X DAO XAH profit claim: Invoke with CMD=PROFC. */
export function buildDaoProfitClaimTx(account: string): TxJson {
  return {
    TransactionType: 'Invoke',
    Account: account,
    Destination: PROTOCOL_X_DAO.account,
    HookParameters: [hookParam('CMD', asciiToHex('PROFC'))],
    NetworkID: XAHAU_NETWORK_ID,
  };
}

/** XAH fee (drops) the EVR Lending hook requires inside the Remit deposit: "DEP fee too low (Remit XAH fee < FEE)". */
export const EVR_LENDING_DEPOSIT_FEE_DROPS = '1000000';

/**
 * Protocol X spot Lending deposit (CMD=DEP, SIDE=X|I).
 * LXH (XAH, side X): Payment of XAH.
 * LEV (EVR, side I): Remit of EVR plus 1 XAH, the form the EVR pool accepts (a Payment of EVR is rejected by the hook).
 */
export function buildLendingDepositTx(
  account: string,
  pool: ProtocolXLendingPoolDef,
  depositAmount: number,
): TxJson {
  if (pool.side === 'I') {
    return {
      TransactionType: 'Remit',
      Account: account,
      Destination: pool.poolAccount,
      Amounts: [
        {
          AmountEntry: {
            Amount: {
              currency: encodeXrplCurrency(pool.assetCode),
              issuer: pool.assetIssuer!,
              value: formatValue(depositAmount),
            },
          },
        },
        { AmountEntry: { Amount: EVR_LENDING_DEPOSIT_FEE_DROPS } },
      ],
      HookParameters: [
        hookParam('CMD', asciiToHex('DEP')),
        hookParam('SIDE', asciiToHex(pool.side)),
      ],
      NetworkID: XAHAU_NETWORK_ID,
    };
  }
  return {
    TransactionType: 'Payment',
    Account: account,
    Destination: pool.poolAccount,
    Amount: toDrops(depositAmount),
    HookParameters: [
      hookParam('CMD', asciiToHex('DEP')),
      hookParam('SIDE', asciiToHex(pool.side)),
    ],
    NetworkID: XAHAU_NETWORK_ID,
  };
}

/** Protocol X spot Lending step 1 withdraw: Payment of LXH/LEV back to pool with CMD=BURN. */
export function buildLendingBurnTx(
  account: string,
  pool: ProtocolXLendingPoolDef,
  lpAmount: number,
): TxJson {
  return {
    TransactionType: 'Payment',
    Account: account,
    Destination: pool.poolAccount,
    Amount: {
      currency: encodeXrplCurrency(pool.lpCode),
      issuer: pool.poolAccount,
      value: formatValue(lpAmount),
    },
    HookParameters: [hookParam('CMD', asciiToHex('BURN'))],
    NetworkID: XAHAU_NETWORK_ID,
  };
}

/** Protocol X spot Lending step 2 withdraw: Invoke with CMD=WIT, AMOUNT (uint64 BE), SIDE=X|I. */
export function buildLendingWithdrawTx(
  account: string,
  pool: ProtocolXLendingPoolDef,
  withdrawAmount: number,
): TxJson {
  if (!Number.isFinite(withdrawAmount) || withdrawAmount <= 0) throw new Error('Amount must be greater than zero');
  const units = BigInt(Math.floor(withdrawAmount * 1_000_000 + 1e-9));
  if (units < 1n) throw new Error('Amount is below minimum unit');
  return {
    TransactionType: 'Invoke',
    Account: account,
    Destination: pool.poolAccount,
    HookParameters: [
      hookParam('CMD', asciiToHex('WIT')),
      hookParam('AMOUNT', u64BeHex(units)),
      hookParam('SIDE', asciiToHex(pool.side)),
    ],
    NetworkID: XAHAU_NETWORK_ID,
  };
}

/* ---------------- Yield / APY (all inputs read on-chain) ---------------- */

export const SECONDS_PER_YEAR = 365 * 86_400;
/** Protocol X DAO account creation ledger close_time (ledger 22245727) = first profit event used by the lifetime average. */
export const PROTOCOL_X_DAO_START_CLOSE_TIME = 829_881_141;
/** Staker cut of DAO XAH profit (SAFE staker_bps unset on-chain -> protocol default 30%). */
export const PROTOCOL_X_STAKER_SHARE = 0.3;
/** The DAO staking hook releases 5% of its unreleased RVN every epoch (~1 day) to XXX stakers. */
export const PROTOCOL_X_RVN_RELEASE_PER_EPOCH = 0.05;
export const PROTOCOL_X_EPOCHS_PER_YEAR = 365;
export const PROTOCOL_X_RVN_NAMESPACE = '23EBE1ADD128DE4F3508A7DB155997748D9CE924E356A717ADC240DF34505B52';
export const PROTOCOL_X_XLP_STAKING_ACCOUNT = 'rxstbCa8R8DNGf5znxYkWwPYzjXUeGiRo';
export const PROTOCOL_X_XLP_STAKING_NAMESPACE = '1660BCF52A01214BF1BDF1E1BB9470D7EA0C5CAC93B3BD3DC72674245EF70820';
export const RVN_ISSUER = 'rodinGM9xiKq7rDDnLPyieREkqGJ6zKyb';
export const XAHAU_AVG_LEDGER_SEC = 3.8;
export const FEE_APY_WINDOW_DAYS = 30;

export interface BalanceRewardRates {
  periodsPerYear: number;
  aprPct: number;
  apyPct: number;
}

/** Native Balance Reward: APR = RR x periods/year (simple), APY = (1 + RR) ^ periods - 1 (claimed reward stays in the balance). */
export function balanceRewardRates(rewardRate = DEFAULT_REWARD_RATE, rewardDelaySec = DEFAULT_REWARD_DELAY_SEC): BalanceRewardRates {
  const rr = rewardRate > 0 ? rewardRate : DEFAULT_REWARD_RATE;
  const rd = rewardDelaySec > 0 ? rewardDelaySec : DEFAULT_REWARD_DELAY_SEC;
  const periodsPerYear = SECONDS_PER_YEAR / rd;
  return {
    periodsPerYear,
    aprPct: rr * periodsPerYear * 100,
    apyPct: (Math.pow(1 + rr, periodsPerYear) - 1) * 100,
  };
}

export interface BalanceRewardEstimate {
  perPeriodXah: number;
  annualXah: number;
}

/** Reward for one ~30-day period (balance x RR) and simple annual reward. */
export function estimateBalanceReward(balanceXah: number, rewardRate = DEFAULT_REWARD_RATE, rewardDelaySec = DEFAULT_REWARD_DELAY_SEC): BalanceRewardEstimate {
  const b = Number.isFinite(balanceXah) && balanceXah > 0 ? balanceXah : 0;
  const rr = rewardRate > 0 ? rewardRate : DEFAULT_REWARD_RATE;
  const { aprPct } = balanceRewardRates(rr, rewardDelaySec);
  return { perPeriodXah: b * rr, annualXah: b * aprPct / 100 };
}

export interface DaoRvnState {
  cumRvn: number;
  claimedRvn: number;
}

/** RVN accounting globals in namespace 23EBE1AD: 0x1E = cumRvn, 0x1F = claimed/paid RVN total. */
export function decodeDaoRvnState(entries: readonly HookStateEntry[]): DaoRvnState | null {
  const get = (prefix: string): number | null => {
    const key = prefix + '0'.repeat(62);
    const e = entries.find((x) => (x.HookStateKey ?? '').toUpperCase() === key);
    if (!e?.HookStateData || e.HookStateData.length < 16) return null;
    return Number(parseBigEndianU64(e.HookStateData.toUpperCase(), 0)) / 1_000_000;
  };
  const cumRvn = get('1E');
  const claimedRvn = get('1F');
  if (cumRvn == null || claimedRvn == null) return null;
  return { cumRvn, claimedRvn };
}

/** XLP staking hook global 0x41 (32 B): offset 24 = total represented XXX (repx) of staked XLP. */
export function decodeXlpStakingRepx(entries: readonly HookStateEntry[]): number | null {
  const key = '41' + '0'.repeat(62);
  const e = entries.find((x) => (x.HookStateKey ?? '').toUpperCase() === key);
  if (!e?.HookStateData || e.HookStateData.length < 64) return null;
  return Number(parseBigEndianU64(e.HookStateData.toUpperCase(), 24)) / 1_000_000;
}

export interface DaoStakingApyInput {
  cumProfitXah: number;
  totalStakedXxx: number;
  representedXxx: number | null;
  daoRvnBalance: number | null;
  rvn: DaoRvnState | null;
  xxxPriceXah: number;
  rvnPriceXah: number;
  ledgerCloseTime: number;
}

export interface DaoStakingApy {
  daysSinceStart: number;
  /** Lifetime-average XAH profit share APR (%). */
  xahAprPct: number | null;
  /** Current RVN reward APR (%), valued in XAH. */
  rvnAprPct: number | null;
  totalAprPct: number | null;
  rvnReleasePerEpoch: number | null;
  unreleasedRvn: number | null;
  xxxPriceXah: number;
  rvnPriceXah: number;
}

export function computeDaoStakingApy(i: DaoStakingApyInput): DaoStakingApy {
  const daysSinceStart = (i.ledgerCloseTime - PROTOCOL_X_DAO_START_CLOSE_TIME) / 86_400;
  let xahAprPct: number | null = null;
  if (i.totalStakedXxx > 0 && i.xxxPriceXah > 0 && daysSinceStart >= 3 && i.cumProfitXah >= 0) {
    const stakedValueXah = i.totalStakedXxx * i.xxxPriceXah;
    xahAprPct = i.cumProfitXah * PROTOCOL_X_STAKER_SHARE * (365 / daysSinceStart) / stakedValueXah * 100;
  }
  let rvnAprPct: number | null = null;
  let rvnReleasePerEpoch: number | null = null;
  let unreleasedRvn: number | null = null;
  if (i.rvn && i.daoRvnBalance != null && i.representedXxx != null && i.xxxPriceXah > 0 && i.rvnPriceXah > 0) {
    const pendingUnclaimed = Math.max(0, i.rvn.cumRvn - i.rvn.claimedRvn);
    unreleasedRvn = Math.max(0, i.daoRvnBalance - pendingUnclaimed);
    rvnReleasePerEpoch = unreleasedRvn * PROTOCOL_X_RVN_RELEASE_PER_EPOCH;
    const pool = i.totalStakedXxx + i.representedXxx;
    if (pool > 0) rvnAprPct = rvnReleasePerEpoch * PROTOCOL_X_EPOCHS_PER_YEAR * i.rvnPriceXah / (pool * i.xxxPriceXah) * 100;
  }
  const totalAprPct = xahAprPct != null || rvnAprPct != null ? (xahAprPct ?? 0) + (rvnAprPct ?? 0) : null;
  return { daysSinceStart, xahAprPct, rvnAprPct, totalAprPct, rvnReleasePerEpoch, unreleasedRvn, xxxPriceXah: i.xxxPriceXah, rvnPriceXah: i.rvnPriceXah };
}

export interface DaoYieldEstimate {
  annualXah: number | null;
  monthlyXah: number | null;
  annualRvn: number | null;
  monthlyRvn: number | null;
  annualValueXah: number | null;
}

/** Estimated yearly/monthly yield for a staked XXX amount: XAH from PROFC, RVN from RVNC. */
export function estimateDaoYield(amountXxx: number, apy: DaoStakingApy | null, totalStakedXxx: number, representedXxx: number | null): DaoYieldEstimate {
  const amt = Number.isFinite(amountXxx) && amountXxx > 0 ? amountXxx : 0;
  let annualXah: number | null = null;
  let annualRvn: number | null = null;
  if (apy && apy.xahAprPct != null && apy.xxxPriceXah > 0) {
    annualXah = amt * apy.xxxPriceXah * apy.xahAprPct / 100;
  }
  if (apy && apy.rvnReleasePerEpoch != null && representedXxx != null) {
    const pool = totalStakedXxx + representedXxx;
    if (pool > 0) annualRvn = apy.rvnReleasePerEpoch * PROTOCOL_X_EPOCHS_PER_YEAR * (amt / pool);
  }
  const annualValueXah = annualXah != null || annualRvn != null
    ? (annualXah ?? 0) + (annualRvn ?? 0) * (apy?.rvnPriceXah ?? 0)
    : null;
  return {
    annualXah,
    monthlyXah: annualXah != null ? annualXah / 12 : null,
    annualRvn,
    monthlyRvn: annualRvn != null ? annualRvn / 12 : null,
    annualValueXah,
  };
}

export interface AmmFeeApy {
  windowDays: number;
  feesXah: number;
  feesIou: number;
  feesValueXah: number;
  aprPct: number;
}

/** Fee APR from the growth of cumulative LP fee counters over a window, valued in XAH at current pool prices. */
export function computeAmmFeeApy(
  now: AmmFeeCounters,
  past: AmmFeeCounters,
  priceXahPerIou: number,
  reserveXahNow: number,
  windowDays: number,
): AmmFeeApy | null {
  if (!(windowDays > 0) || !(reserveXahNow > 0)) return null;
  const feesXah = Math.max(0, now.cumFeesXah - past.cumFeesXah);
  const feesIou = Math.max(0, now.cumFeesIou - past.cumFeesIou);
  const feesValueXah = feesXah + feesIou * Math.max(0, priceXahPerIou);
  const tvlXah = 2 * reserveXahNow;
  const aprPct = feesValueXah / tvlXah * (365 / windowDays) * 100;
  return { windowDays, feesXah, feesIou, feesValueXah, aprPct };
}

/** Estimated ledger index about N days ago (Xahau averages ~3.8 s per ledger). */
export function estimatePastLedgerIndex(currentLedger: number, days = FEE_APY_WINDOW_DAYS): number {
  return Math.max(1, currentLedger - Math.round(days * 86_400 / XAHAU_AVG_LEDGER_SEC));
}

/** Share (%) of the pool after a proportional two-sided add of addXah XAH. */
export function ammShareAfterAddPct(addXah: number, reserveXah: number): number {
  if (!(addXah > 0) || !(reserveXah > 0)) return 0;
  return addXah / (reserveXah + addXah) * 100;
}

export interface LendingRates {
  utilizationPct: number;
  borrowAprPct: number;
  supplyAprPct: number;
  indexGrowthPct: number;
}

/** Lending curve: borrow APR = base + slope x U; supply APR = borrow APR x U x (1 - reserve cut). */
export function computeLendingRates(s: Pick<DecodedLendingPoolState, 'totalSupplied' | 'totalBorrowed' | 'supplyIndex' | 'baseBps' | 'slopeBps' | 'reserveBps'>): LendingRates {
  const u = s.totalSupplied > 0 ? Math.min(1, Math.max(0, s.totalBorrowed / s.totalSupplied)) : 0;
  const borrowAprPct = (s.baseBps + s.slopeBps * u) / 100;
  const supplyAprPct = borrowAprPct * u * (1 - s.reserveBps / 10_000);
  return {
    utilizationPct: u * 100,
    borrowAprPct,
    supplyAprPct,
    indexGrowthPct: (s.supplyIndex - 1) * 100,
  };
}

/** Protocol X DAO RVN reward claim: Invoke with CMD=RVNC (verified on-chain). */
export function buildDaoRvnClaimTx(account: string): TxJson {
  return {
    TransactionType: 'Invoke',
    Account: account,
    Destination: PROTOCOL_X_DAO.account,
    HookParameters: [hookParam('CMD', asciiToHex('RVNC'))],
    NetworkID: XAHAU_NETWORK_ID,
  };
}

/* ---------------- Protocol X AMM Swap (CMD=SWAP + MINOUT) ---------------- */

export type XahauAmmSwapDirection = 'xahToIou' | 'iouToXah';

export interface XahauAmmPoolMatch {
  pool: ProtocolXAmmPoolDef;
  direction: XahauAmmSwapDirection;
}

export interface XahauAmmSwapQuote {
  direction: XahauAmmSwapDirection;
  amountIn: number;
  amountOut: number;
  minOut: number;
  /** Minimum output in ledger integer units (drops for XAH, micro 1e-6 for IOU). */
  minOutUnits: bigint;
  feeBps: number;
  spotOutPerIn: number;
  effectiveOutPerIn: number;
  priceImpactPct: number;
}

function normCode(currency: string): string {
  const c = currency.trim();
  if (/^[0-9A-Fa-f]{40}$/.test(c)) {
    let out = '';
    for (let i = 0; i < 40; i += 2) {
      const b = parseInt(c.slice(i, i + 2), 16);
      if (b > 0) out += String.fromCharCode(b);
    }
    return out.trim().toUpperCase();
  }
  return c.toUpperCase();
}

/** Find a Protocol X AMM pool for a Xahau swap pair (XAH<->EVR, XAH<->XXX, XAH<->RVN). */
export function findProtocolXAmmPoolForPair(
  from: { currency: string; issuer?: string | null },
  to: { currency: string; issuer?: string | null },
): XahauAmmPoolMatch | null {
  const fromCode = normCode(from.currency);
  const toCode = normCode(to.currency);
  const fromNative = fromCode === 'XAH' && !from.issuer;
  const toNative = toCode === 'XAH' && !to.issuer;
  if (fromNative === toNative) return null;
  for (const pool of getActiveProtocolXAmmPools()) {
    if (fromNative && toCode === pool.iouCode.toUpperCase() && to.issuer === pool.iouIssuer) {
      return { pool, direction: 'xahToIou' };
    }
    if (toNative && fromCode === pool.iouCode.toUpperCase() && from.issuer === pool.iouIssuer) {
      return { pool, direction: 'iouToXah' };
    }
  }
  return null;
}

/**
 * Constant-product AMM quote after fee_bps (verified on-chain: 100 bps = 1.00%):
 * out = (reserveOut * inAfterFee) / (reserveIn + inAfterFee), floored safely to 1e-6 units.
 */
export function quoteProtocolXAmmSwap(
  state: Pick<DecodedAmmPoolState, 'reserveXah' | 'reserveIou' | 'feeBps'>,
  direction: XahauAmmSwapDirection,
  amountIn: number,
  slippageFrac = 0.01,
): XahauAmmSwapQuote | null {
  if (!(amountIn > 0) || !Number.isFinite(amountIn)) return null;
  if (!(state.reserveXah > 0) || !(state.reserveIou > 0)) return null;
  const reserveIn = direction === 'xahToIou' ? state.reserveXah : state.reserveIou;
  const reserveOut = direction === 'xahToIou' ? state.reserveIou : state.reserveXah;
  const feeBps = state.feeBps > 0 && state.feeBps < 10_000 ? state.feeBps : 100;
  const inAfterFee = amountIn * (10_000 - feeBps) / 10_000;
  const rawOut = (reserveOut * inAfterFee) / (reserveIn + inAfterFee);
  if (!(rawOut > 0) || !Number.isFinite(rawOut)) return null;
  const amountOut = Math.floor(rawOut * 1_000_000) / 1_000_000;
  const slip = Math.max(0, Math.min(0.99, Number.isFinite(slippageFrac) ? slippageFrac : 0.01));
  const minOutUnits = BigInt(Math.max(0, Math.floor(amountOut * (1 - slip) * 1_000_000)));
  const minOut = Number(minOutUnits) / 1_000_000;
  const spotOutPerIn = reserveOut / reserveIn;
  const effectiveOutPerIn = amountOut / amountIn;
  // Price impact excludes the flat swap fee: compare marginal post-trade execution vs spot.
  const noFeeOutPerIn = reserveOut / (reserveIn + inAfterFee);
  const priceImpactPct = spotOutPerIn > 0 ? Math.max(0, (1 - noFeeOutPerIn / spotOutPerIn) * 100) : 0;
  return {
    direction,
    amountIn,
    amountOut,
    minOut,
    minOutUnits,
    feeBps,
    spotOutPerIn,
    effectiveOutPerIn,
    priceImpactPct,
  };
}

/**
 * Protocol X AMM Swap payload: Payment to pool account with CMD=SWAP and MINOUT=uint64 BE
 * (drops for XAH output, micro x1e6 for IOU output) on Xahau NetworkID 21337.
 */
export function buildXahauAmmSwapTx(input: {
  account: string;
  pool: ProtocolXAmmPoolDef;
  direction: XahauAmmSwapDirection;
  amountIn: number;
  minOut: number;
}): TxJson {
  if (!input.account) throw new Error('Account required');
  if (!(input.amountIn > 0) || !Number.isFinite(input.amountIn)) throw new Error('Swap amount must be positive');
  const minOutSafe = Number.isFinite(input.minOut) && input.minOut > 0 ? input.minOut : 0;
  const minOutUnits = BigInt(Math.floor(minOutSafe * 1_000_000));
  const amount = input.direction === 'xahToIou'
    ? toDrops(input.amountIn)
    : {
        currency: encodeXrplCurrency(input.pool.iouCode),
        issuer: input.pool.iouIssuer,
        value: formatValue(input.amountIn),
      };
  return {
    TransactionType: 'Payment',
    Account: input.account,
    Destination: input.pool.poolAccount,
    Amount: amount,
    HookParameters: [
      hookParam('CMD', asciiToHex('SWAP')),
      hookParam('MINOUT', u64BeHex(minOutUnits)),
    ],
    NetworkID: XAHAU_NETWORK_ID,
  };
}

/* ---------------- Xahau DeFi portfolio valuation (Account tab) ---------------- */

export interface XahauDefiPositionRow {
  kind: 'lp' | 'dao' | 'lending' | 'reward';
  id: string;
  label: string;
  /** Underlying breakdown or status detail. */
  detail: string;
  amount: number;
  amountCode: string;
  valueXah: number | null;
}

export interface XahauDefiPortfolioSummary {
  rows: XahauDefiPositionRow[];
  totalValueXah: number;
  /** LP / lending trustline keys ("CODE.ISSUER") already valued here so portfolioXrp() avoids double-counting. */
  coveredTokenKeys: string[];
  hasAny: boolean;
}

/** Value all non-zero Xahau DeFi positions (LP, XXX DAO, Lending LXH/LEV, active Balance Reward) in XAH. */
export function computeXahauDefiPortfolio(snap: XahauDefiSnapshot | null): XahauDefiPortfolioSummary {
  const empty: XahauDefiPortfolioSummary = { rows: [], totalValueXah: 0, coveredTokenKeys: [], hasAny: false };
  if (!snap) return empty;
  const rows: XahauDefiPositionRow[] = [];
  const coveredTokenKeys: string[] = [];
  const priceByIou = new Map<string, number>();
  for (const p of snap.ammPools) {
    if (p.state && p.state.priceXahPerIou > 0) {
      priceByIou.set(p.def.iouCode.toUpperCase(), p.state.priceXahPerIou);
    }
  }

  for (const p of snap.ammPools) {
    if (!(p.userLpBalance > 1e-9)) continue;
    coveredTokenKeys.push(p.def.lpCode.toUpperCase() + '.' + p.def.poolAccount);
    const valXah = p.state ? p.userShareXah + p.userShareIou * p.state.priceXahPerIou : null;
    rows.push({
      kind: 'lp',
      id: p.def.id,
      label: p.def.lpCode + ' (' + p.def.label + ')',
      detail: p.state ? p.userShareXah.toFixed(2) + ' XAH + ' + p.userShareIou.toFixed(2) + ' ' + p.def.iouCode : p.def.label,
      amount: p.userLpBalance,
      amountCode: p.def.lpCode,
      valueXah: valXah,
    });
  }

  if (snap.dao.userStakedXxx > 1e-9) {
    const xxxPx = priceByIou.get('XXX') ?? 0;
    rows.push({
      kind: 'dao',
      id: 'dao-xxx',
      label: 'XXX DAO Staking',
      detail: xxxPx > 0 ? '1 XXX ≈ ' + xxxPx.toFixed(4) + ' XAH' : 'XXX',
      amount: snap.dao.userStakedXxx,
      amountCode: 'XXX',
      valueXah: xxxPx > 0 ? snap.dao.userStakedXxx * xxxPx : null,
    });
  }

  for (const p of snap.lendingPools) {
    const lp = p.userLpBalance;
    const internal = p.state?.userInternalSupplied ?? 0;
    if (!(lp > 1e-9) && !(internal > 1e-9)) continue;
    if (lp > 1e-9) coveredTokenKeys.push(p.def.lpCode.toUpperCase() + '.' + p.def.poolAccount);
    const idx = p.state?.supplyIndex ?? 1;
    const underlying = (lp + internal) * idx;
    let valXah: number | null = null;
    if (p.def.assetCode.toUpperCase() === 'XAH') {
      valXah = underlying;
    } else {
      const px = priceByIou.get(p.def.assetCode.toUpperCase()) ?? 0;
      if (px > 0) valXah = underlying * px;
    }
    rows.push({
      kind: 'lending',
      id: p.def.id,
      label: 'Lending ' + p.def.lpCode + ' (' + p.def.assetCode + ')',
      detail: '≈ ' + underlying.toFixed(4) + ' ' + p.def.assetCode,
      amount: lp > 1e-9 ? lp : internal,
      amountCode: lp > 1e-9 ? p.def.lpCode : p.def.assetCode,
      valueXah: valXah,
    });
  }

  if (snap.balanceReward && snap.balanceReward.status !== 'inactive') {
    const br = snap.balanceReward;
    rows.push({
      kind: 'reward',
      id: 'balance-reward',
      label: 'XAH Balance Reward',
      detail: br.status === 'claimable' ? 'claimable' : 'accruing',
      amount: br.estimatedXah,
      amountCode: 'XAH',
      valueXah: br.estimatedXah,
    });
  }

  const totalValueXah = rows.reduce((sum, r) => sum + (r.valueXah != null && Number.isFinite(r.valueXah) ? r.valueXah : 0), 0);
  return { rows, totalValueXah, coveredTokenKeys, hasAny: rows.length > 0 };
}

/* ---------------- Xahau native PriceOracle (roratato…, provider onexah) ---------------- */

export const XAHAU_PRICE_ORACLE_ACCOUNT = 'roratatoAYHjnDY5Fhc3uCvDy2Y3oeQQf';
export const XAHAU_PRICE_ORACLE_STALE_SEC = 2 * 3600;

export interface XahauOraclePriceData {
  AssetPrice?: string;
  BaseAsset?: string;
  QuoteAsset?: string;
  Scale?: number;
}

export interface XahauOracleObject {
  LedgerEntryType?: string;
  AssetClass?: string;
  Provider?: string;
  LastUpdateTime?: number;
  PriceDataSeries?: Array<{ PriceData?: XahauOraclePriceData }>;
}

export interface XahauPriceOracle {
  /** USD price per 1 unit of XAH / EVR / RVN / XRP / XXX (only pairs present in the oracle). */
  usdPrices: Record<string, number>;
  provider: string;
  /** Unix seconds (LastUpdateTime is a Unix timestamp, verified on-chain). */
  lastUpdateSec: number;
  stale: boolean;
}

function hexToAsciiSafe(hex: string | undefined): string {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9A-Fa-f]+$/.test(hex)) return '';
  let out = '';
  for (let i = 0; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  return out;
}

/** Parse Oracle objects of roratato…: take the USD price series (QuoteAsset USD), price = AssetPrice (hex) / 10^Scale. */
export function parseXahauPriceOracle(objects: readonly XahauOracleObject[] | null | undefined, nowSec = Date.now() / 1000): XahauPriceOracle | null {
  if (!objects || !objects.length) return null;
  let best: XahauPriceOracle | null = null;
  for (const obj of objects) {
    if (obj.LedgerEntryType && obj.LedgerEntryType !== 'Oracle') continue;
    const series = obj.PriceDataSeries ?? [];
    const usdPrices: Record<string, number> = {};
    for (const row of series) {
      const pd = row.PriceData;
      if (!pd || (pd.QuoteAsset ?? '').toUpperCase() !== 'USD' || !pd.AssetPrice || !/^[0-9A-Fa-f]+$/.test(pd.AssetPrice)) continue;
      const scale = Number.isInteger(pd.Scale) && (pd.Scale as number) >= 0 && (pd.Scale as number) <= 20 ? (pd.Scale as number) : 0;
      const price = parseInt(pd.AssetPrice, 16) / Math.pow(10, scale);
      if (price > 0 && Number.isFinite(price)) usdPrices[(pd.BaseAsset ?? '').toUpperCase()] = price;
    }
    if (!Object.keys(usdPrices).length) continue;
    const lastUpdateSec = Number(obj.LastUpdateTime ?? 0);
    const candidate: XahauPriceOracle = {
      usdPrices,
      provider: hexToAsciiSafe(obj.Provider),
      lastUpdateSec,
      stale: !(lastUpdateSec > 0) || nowSec - lastUpdateSec > XAHAU_PRICE_ORACLE_STALE_SEC,
    };
    if (!best || candidate.lastUpdateSec > best.lastUpdateSec) best = candidate;
  }
  return best;
}

/** USD value of an amount of code, using the oracle. null when no price. */
export function oracleUsdValue(oracle: XahauPriceOracle | null | undefined, code: string, amount: number): number | null {
  const px = oracle?.usdPrices[code.toUpperCase()];
  if (px == null || !Number.isFinite(amount)) return null;
  return amount * px;
}

/** Cross rate from oracle USD prices: how many units of "to" one unit of "from" is worth. */
export function oracleCrossRate(oracle: XahauPriceOracle | null | undefined, from: string, to: string): number | null {
  const a = oracle?.usdPrices[from.toUpperCase()];
  const b = oracle?.usdPrices[to.toUpperCase()];
  if (!(a != null && a > 0) || !(b != null && b > 0)) return null;
  return a / b;
}

/** Deviation (%) of an effective route rate (units of "to" per 1 "from") from the oracle cross rate. */
export function oracleDeviationPct(effectiveOutPerIn: number | null, refRate: number | null): number | null {
  if (effectiveOutPerIn == null || !(effectiveOutPerIn > 0) || refRate == null || !(refRate > 0)) return null;
  return (effectiveOutPerIn / refRate - 1) * 100;
}

/* ---------------- Direct public Xahau JSON-RPC fetcher ---------------- */

export interface XahauAmmPoolView {
  def: ProtocolXAmmPoolDef;
  state: DecodedAmmPoolState | null;
  userLpBalance: number;
  userIouBalance: number;
  userShareXah: number;
  userShareIou: number;
}

export interface XahauLendingPoolView {
  def: ProtocolXLendingPoolDef;
  state: DecodedLendingPoolState | null;
  rates: LendingRates | null;
  userLpBalance: number;
  userAssetBalance: number;
  /** PriceOracle snapshot, attached by the renderer for USD values. */
  oracle?: XahauPriceOracle | null;
}

export interface XahauDefiSnapshot {
  fetchedAt: number;
  ledgerIndex: number;
  ledgerCloseTime: number;
  rewardRate: number;
  rewardDelaySec: number;
  userAccount: string | null;
  userXahBalance: number;
  balanceReward: BalanceRewardInfo | null;
  ammPools: XahauAmmPoolView[];
  dao: DecodedDaoStakingState & { userXxxBalance: number; representedXxx: number | null; apy: DaoStakingApy | null };
  lendingPools: XahauLendingPoolView[];
  oracle: XahauPriceOracle | null;
}

export async function xahauDirectRpc<T = Record<string, unknown>>(
  method: string,
  params: Record<string, unknown>,
  rpcUrl = XAHAU_NODES[0]?.http ?? 'https://xahau.network/',
): Promise<T> {
  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, params: [params] }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`Xahau RPC HTTP ${res.status}`);
  const json = (await res.json()) as { result?: T & { error?: string; error_message?: string } };
  const result = json.result;
  if (!result) throw new Error('Empty Xahau RPC response');
  if (result.error) throw new Error(result.error_message || result.error);
  return result;
}

interface NamespaceResult {
  namespace_entries?: HookStateEntry[];
  marker?: unknown;
}

const NAMESPACE_MAX_PAGES = 25;

/**
 * All HookState entries of a namespace. account_namespace returns at most 200 entries per page plus a
 * marker, so a single call silently drops later entries (the DAO core namespace already has 400+).
 * requiredKeys are additionally fetched directly with ledger_entry, independent of pagination.
 */
export async function fetchNamespaceEntries(
  account: string,
  namespaceId: string,
  requiredKeys: readonly string[] = [],
): Promise<NamespaceResult> {
  const pages = (async () => {
    const out: HookStateEntry[] = [];
    let marker: unknown = undefined;
    for (let page = 0; page < NAMESPACE_MAX_PAGES; page++) {
      const params: Record<string, unknown> = { account, namespace_id: namespaceId, ledger_index: 'validated', limit: 400 };
      if (marker != null) params.marker = marker;
      const res = await xahauDirectRpc<NamespaceResult>('account_namespace', params);
      out.push(...(res.namespace_entries ?? []));
      marker = res.marker;
      if (marker == null) break;
    }
    return out;
  })().catch(() => [] as HookStateEntry[]);

  const direct = Promise.all(requiredKeys.map((key) => fetchHookStateEntry(account, namespaceId, key)));
  const [list, extras] = await Promise.all([pages, direct]);
  const seen = new Set(list.map((e) => (e.HookStateKey ?? '').toUpperCase()));
  for (const e of extras) {
    if (e && !seen.has((e.HookStateKey ?? '').toUpperCase())) {
      list.push(e);
      seen.add((e.HookStateKey ?? '').toUpperCase());
    }
  }
  return { namespace_entries: list };
}

/** One HookState by key via ledger_entry; null when the entry does not exist or the read fails. */
export async function fetchHookStateEntry(
  account: string,
  namespaceId: string,
  key: string,
): Promise<HookStateEntry | null> {
  try {
    const res = await xahauDirectRpc<{ node?: HookStateEntry }>('ledger_entry', {
      hook_state: { account, key: key.toUpperCase(), namespace_id: namespaceId },
      ledger_index: 'validated',
    });
    const node = res.node;
    if (!node) return null;
    return { HookStateKey: (node.HookStateKey ?? key).toUpperCase(), HookStateData: node.HookStateData };
  } catch {
    return null;
  }
}

/** HookState key of a per-account slot: 1-byte prefix + 20-byte AccountID + zero padding (32 bytes). */
export function hookStateAccountKey(prefixHex: string, accountIdHex: string): string {
  return (prefixHex + accountIdHex + '0'.repeat(64 - prefixHex.length - accountIdHex.length)).toUpperCase();
}

export function hookStateGlobalKey(prefixHex: string): string {
  return (prefixHex + '0'.repeat(64 - prefixHex.length)).toUpperCase();
}

interface AccountInfoResult {
  account_data?: {
    Balance?: string;
    RewardAccumulator?: string;
    RewardLgrFirst?: number;
    RewardLgrLast?: number;
    RewardTime?: number;
  };
}

interface AccountLinesResult {
  lines?: Array<{ account: string; currency: string; balance: string }>;
}


interface LedgerResult {
  ledger_index?: number;
  ledger?: { ledger_index?: string | number; close_time?: number };
}

export async function fetchXahauDefiSnapshot(userAccount: string | null): Promise<XahauDefiSnapshot> {
  const activeAmmPools = getActiveProtocolXAmmPools();
  const activeLendingPools = getActiveProtocolXLendingPools();
  const userHex = userAccount ? decodeClassicAddressToHex(userAccount) : null;
  const [
    ledgerRes,
    genesisNs,
    ammNsList,
    daoNs,
    lendingNsList,
    userInfoRes,
    userLinesRes,
    oracleRes,
  ] = await Promise.all([
    xahauDirectRpc<LedgerResult>('ledger', { ledger_index: 'validated' }),
    fetchNamespaceEntries(XAHAU_GENESIS_ACCOUNT, XAHAU_GENESIS_NAMESPACE),
    Promise.all(
      activeAmmPools.map((p) =>
        fetchNamespaceEntries(p.poolAccount, p.namespace, [hookStateGlobalKey('01'), hookStateGlobalKey('C1')]),
      ),
    ),
    fetchNamespaceEntries(PROTOCOL_X_DAO.account, PROTOCOL_X_DAO.coreNamespace, [
      hookStateGlobalKey('10'),
      hookStateGlobalKey('16'),
      ...(userHex ? [hookStateAccountKey('12', userHex)] : []),
    ]),
    Promise.all(
      activeLendingPools.map((p) =>
        fetchNamespaceEntries(p.poolAccount, p.namespace, [
          hookStateGlobalKey('01'),
          hookStateGlobalKey('C1'),
          ...(userHex ? [hookStateAccountKey('02', userHex)] : []),
        ]),
      ),
    ),
    userAccount
      ? xahauDirectRpc<AccountInfoResult>('account_info', { account: userAccount, ledger_index: 'validated' }).catch(() => null)
      : Promise.resolve(null),
    userAccount
      ? xahauDirectRpc<AccountLinesResult>('account_lines', { account: userAccount, ledger_index: 'validated', limit: 400 }).catch(() => null)
      : Promise.resolve(null),
    xahauDirectRpc<{ account_objects?: XahauOracleObject[] }>('account_objects', {
      account: XAHAU_PRICE_ORACLE_ACCOUNT,
      type: 'oracle',
      ledger_index: 'validated',
    }).catch(() => null),
  ]);

  const ledgerIndex = Number(ledgerRes.ledger_index ?? ledgerRes.ledger?.ledger_index ?? 0);
  const ledgerCloseTime = Number(ledgerRes.ledger?.close_time ?? Math.floor(Date.now() / 1000) - RIPPLE_EPOCH_OFFSET_SEC);

  // Decode Genesis RR / RD with safe fallback
  let rewardRate = DEFAULT_REWARD_RATE;
  let rewardDelaySec = DEFAULT_REWARD_DELAY_SEC;
  const gEntries = genesisNs.namespace_entries ?? [];
  const rrEntry = gEntries.find((e) => (e.HookStateKey ?? '').toUpperCase().endsWith('5252'));
  const rdEntry = gEntries.find((e) => (e.HookStateKey ?? '').toUpperCase().endsWith('5244'));
  if (rrEntry?.HookStateData) {
    const v = decodeXflLittleEndian(rrEntry.HookStateData);
    if (Number.isFinite(v) && v > 0 && v < 1) rewardRate = v;
  }
  if (rdEntry?.HookStateData) {
    const v = decodeXflLittleEndian(rdEntry.HookStateData);
    if (Number.isFinite(v) && v >= 3600) rewardDelaySec = Math.round(v);
  }

  const lines = userLinesRes?.lines ?? [];
  const lineBal = (currency: string, issuer: string): number => {
    const code = encodeXrplCurrency(currency);
    const hit = lines.find((l) => l.account === issuer && (l.currency === currency || l.currency === code));
    const n = hit ? Number(hit.balance) : 0;
    return Number.isFinite(n) && n > 0 ? n : 0;
  };

  const ad = userInfoRes?.account_data;
  const userXahBalance = ad?.Balance ? Number(ad.Balance) / 1_000_000 : 0;

  const balanceReward = ad
    ? computeBalanceReward({
        balanceDrops: ad.Balance ?? '0',
        rewardAccumulatorHex: ad.RewardAccumulator,
        rewardLgrFirst: ad.RewardLgrFirst,
        rewardLgrLast: ad.RewardLgrLast,
        rewardTime: ad.RewardTime,
        currentLedgerIndex: ledgerIndex,
        currentLedgerCloseTime: ledgerCloseTime,
        rewardRate,
        rewardDelaySec,
      })
    : null;

  // No historical reads: the AMM CFG cumFees counters grow by far more than the swap fees
  // (checked against pool volume), so a 30-day fee APY from them would be inflated. Pools show the fee and cumulative fees instead.
  const [rvnNs, xlpStakeNs, daoLinesRes] = await Promise.all([
    fetchNamespaceEntries(PROTOCOL_X_DAO.account, PROTOCOL_X_RVN_NAMESPACE, [hookStateGlobalKey('1E'), hookStateGlobalKey('1F')]),
    fetchNamespaceEntries(PROTOCOL_X_XLP_STAKING_ACCOUNT, PROTOCOL_X_XLP_STAKING_NAMESPACE, [hookStateGlobalKey('41')]),
    xahauDirectRpc<AccountLinesResult>('account_lines', {
      account: PROTOCOL_X_DAO.account,
      ledger_index: 'validated',
      limit: 400,
    }).catch(() => null),
  ]);

  const ammPools: XahauAmmPoolView[] = activeAmmPools.map((def, idx) => {
    const state = decodeAmmPoolState(ammNsList[idx]?.namespace_entries ?? []);
    const userLpBalance = userAccount ? lineBal(def.lpCode, def.poolAccount) : 0;
    const userIouBalance = userAccount ? lineBal(def.iouCode, def.iouIssuer) : 0;
    const ratio = state && state.totalShares > 0 && userLpBalance > 0 ? userLpBalance / state.totalShares : 0;
    return {
      def,
      state,
      userLpBalance,
      userIouBalance,
      userShareXah: state ? state.reserveXah * ratio : 0,
      userShareIou: state ? state.reserveIou * ratio : 0,
    };
  });

  const daoDecoded = decodeDaoStakingState(daoNs.namespace_entries ?? [], userHex);
  const userXxxBalance = userAccount ? lineBal(PROTOCOL_X_DAO.tokenCode, PROTOCOL_X_DAO.account) : 0;

  const lendingPools: XahauLendingPoolView[] = activeLendingPools.map((def, idx) => {
    const state = decodeLendingPoolState(lendingNsList[idx]?.namespace_entries ?? [], def.side, userHex);
    const userLpBalance = userAccount ? lineBal(def.lpCode, def.poolAccount) : 0;
    const userAssetBalance = userAccount
      ? (def.side === 'X' ? userXahBalance : lineBal(def.assetCode, def.assetIssuer!))
      : 0;
    return { def, state, rates: state ? computeLendingRates(state) : null, userLpBalance, userAssetBalance };
  });

  const representedXxx = decodeXlpStakingRepx(xlpStakeNs.namespace_entries ?? []);
  const rvnState = decodeDaoRvnState(rvnNs.namespace_entries ?? []);
  const rvnLine = (daoLinesRes?.lines ?? []).find((l) => l.account === RVN_ISSUER && l.currency === 'RVN');
  const daoRvnBalance = rvnLine ? Number(rvnLine.balance) : null;
  const xlpPool = ammPools.find((p) => p.def.id === 'xlp')?.state ?? null;
  const rlpPool = ammPools.find((p) => p.def.id === 'rlp')?.state ?? null;
  const daoApy = computeDaoStakingApy({
    cumProfitXah: daoDecoded.cumProfitXah,
    totalStakedXxx: daoDecoded.totalStakedXxx,
    representedXxx,
    daoRvnBalance: daoRvnBalance != null && Number.isFinite(daoRvnBalance) ? daoRvnBalance : null,
    rvn: rvnState,
    xxxPriceXah: xlpPool?.priceXahPerIou ?? 0,
    rvnPriceXah: rlpPool?.priceXahPerIou ?? 0,
    ledgerCloseTime,
  });

  return {
    fetchedAt: Date.now(),
    ledgerIndex,
    ledgerCloseTime,
    rewardRate,
    rewardDelaySec,
    userAccount,
    userXahBalance,
    balanceReward,
    ammPools,
    dao: { ...daoDecoded, userXxxBalance, representedXxx, apy: daoApy },
    lendingPools,
    oracle: parseXahauPriceOracle(oracleRes?.account_objects ?? null),
  };
}

/* ---------------- Held position yield (ELP / LXH / LEV) ---------------- */

export interface YieldPeriods {
  daily: number;
  monthly: number;
  yearly: number;
}

/** Simple (not compounded) yield of an amount at aprPct per year, split into day / month (1/12) / year. */
export function yieldPeriods(amount: number, aprPct: number): YieldPeriods {
  const yearly = amount > 0 && Number.isFinite(amount) && Number.isFinite(aprPct) ? amount * aprPct / 100 : 0;
  return { daily: yearly / 365, monthly: yearly / 12, yearly };
}

/** Asset currently supplied by the user in a lending pool: LXH/LEV held x supply index + internal (burned) balance. */
export function lendingSuppliedAmount(p: Pick<XahauLendingPoolView, 'state' | 'userLpBalance'>): number {
  const idx = p.state?.supplyIndex ?? 1;
  return Math.max(0, p.userLpBalance) * idx + Math.max(0, p.state?.userInternalSupplied ?? 0);
}

export interface AmmSwapInput {
  /** Close time of the swap ledger, Ripple epoch seconds. */
  dateSec: number;
  /** Swap input valued in XAH at the pool price right after the swap. */
  volumeXah: number;
}

export interface AccountTxLike {
  tx?: Record<string, unknown>;
  tx_json?: Record<string, unknown>;
  meta?: unknown;
  ledger_index?: number;
}

function hookParamText(tx: Record<string, unknown>, name: string): string | null {
  const list = Array.isArray(tx.HookParameters) ? tx.HookParameters as Array<Record<string, unknown>> : [];
  const want = asciiToHex(name);
  for (const item of list) {
    const hp = (item.HookParameter ?? item) as Record<string, unknown>;
    if (String(hp.HookParameterName ?? '').toUpperCase() !== want) continue;
    const v = String(hp.HookParameterValue ?? '');
    let out = '';
    for (let i = 0; i + 1 < v.length; i += 2) out += String.fromCharCode(Number.parseInt(v.slice(i, i + 2), 16));
    return out;
  }
  return null;
}

/**
 * Protocol X AMM swap from one account_tx entry of the pool account, or null when it is not a successful swap.
 * A swap is a Payment to the pool with HookParameter CMD=SWAP; its Amount is the input (XAH drops or the IOU).
 * The pool CFG (0x01) after the swap is used only for the pool price.
 * Order-book trades that merely touch the pool's trust lines do not carry CMD=SWAP and are ignored.
 */
export function parseProtocolXAmmSwap(entry: AccountTxLike, pool: Pick<ProtocolXAmmPoolDef, 'poolAccount' | 'iouCode'>): AmmSwapInput | null {
  const tx = (entry.tx ?? entry.tx_json) as Record<string, unknown> | undefined;
  if (!tx || tx.TransactionType !== 'Payment' || tx.Destination !== pool.poolAccount) return null;
  const meta = entry.meta as { TransactionResult?: string; AffectedNodes?: Array<Record<string, unknown>> } | undefined;
  if (!meta || meta.TransactionResult !== 'tesSUCCESS') return null;
  if (hookParamText(tx, 'CMD') !== 'SWAP') return null;
  const amount = tx.Amount;
  let code: string;
  let input: number;
  if (typeof amount === 'string') {
    code = 'XAH';
    input = Number(amount) / 1_000_000;
  } else if (amount && typeof amount === 'object') {
    const a = amount as { currency?: string; value?: string };
    code = String(a.currency ?? '').toUpperCase();
    input = Number(a.value);
  } else {
    return null;
  }
  if (!(input > 0) || !Number.isFinite(input)) return null;
  if (code !== 'XAH' && code !== pool.iouCode.toUpperCase()) return null;
  let price = 0;
  for (const node of Array.isArray(meta.AffectedNodes) ? meta.AffectedNodes : []) {
    const nd = (node.ModifiedNode ?? node.CreatedNode) as { LedgerEntryType?: string; FinalFields?: Record<string, unknown>; NewFields?: Record<string, unknown> } | undefined;
    if (!nd || nd.LedgerEntryType !== 'HookState') continue;
    const f = nd.FinalFields ?? nd.NewFields ?? {};
    if (String(f.HookStateKey ?? '').toUpperCase() !== '01' + '0'.repeat(62)) continue;
    const data = String(f.HookStateData ?? '').toUpperCase();
    if (data.length < 32) continue;
    const rx = Number(parseBigEndianU64(data, 0));
    const ri = Number(parseBigEndianU64(data, 8));
    if (ri > 0) price = rx / ri;
  }
  if (code !== 'XAH' && !(price > 0)) return null;
  const dateSec = Number(tx.date);
  if (!Number.isFinite(dateSec)) return null;
  return { dateSec, volumeXah: code === 'XAH' ? input : input * price };
}

export interface AmmSwapFeeApr {
  windowDays: number;
  swaps: number;
  volumeXah: number;
  /** Fees that stay in the pool for LP holders = volume x fee x (1 - DAO share). */
  lpFeesXah: number;
  aprPct: number;
}

export const ELP_FEE_APR_WINDOW_DAYS = 30;
export const ELP_FEE_APR_MIN_DAYS = 3;

/**
 * Fee APR of a Protocol X AMM pool from its actual swaps (not from the CFG cumFees counters, which also
 * jump on deposits and other events and would overstate the fees).
 */
export function computeAmmSwapFeeApr(
  swaps: readonly AmmSwapInput[],
  nowSec: number,
  windowDays: number,
  lpFeeBps: number,
  tvlXah: number,
): AmmSwapFeeApr | null {
  if (!(windowDays >= ELP_FEE_APR_MIN_DAYS) || !(tvlXah > 0) || !(lpFeeBps > 0)) return null;
  const from = nowSec - windowDays * 86_400;
  let volumeXah = 0;
  let count = 0;
  for (const s of swaps) {
    if (s.dateSec < from || s.dateSec > nowSec + 60 || !(s.volumeXah > 0)) continue;
    volumeXah += s.volumeXah;
    count++;
  }
  const lpFeesXah = volumeXah * lpFeeBps / 10_000;
  return { windowDays, swaps: count, volumeXah, lpFeesXah, aprPct: lpFeesXah / tvlXah * (365 / windowDays) * 100 };
}

export type ElpFeeYield =
  | { status: 'loading' }
  | { status: 'ready'; apr: AmmSwapFeeApr }
  | { status: 'unavailable' };

let elpFeeYieldCache: { at: number; value: ElpFeeYield } | null = null;
let elpFeeYieldFlight: Promise<ElpFeeYield> | null = null;
const ELP_FEE_YIELD_TTL_MS = 30 * 60_000;

export function cachedElpFeeYield(): ElpFeeYield {
  if (elpFeeYieldCache && (elpFeeYieldCache.value.status !== 'unavailable' || Date.now() - elpFeeYieldCache.at < 5 * 60_000)) {
    if (elpFeeYieldCache.value.status !== 'ready' || Date.now() - elpFeeYieldCache.at < ELP_FEE_YIELD_TTL_MS) return elpFeeYieldCache.value;
  }
  return { status: 'loading' };
}

async function accountTxPage(params: Record<string, unknown>): Promise<{ transactions?: AccountTxLike[]; marker?: unknown }> {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      return await xahauDirectRpc<{ transactions?: AccountTxLike[]; marker?: unknown }>('account_tx', params);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/tooBusy|slowDown|rate|429|503/i.test(msg) || attempt === 5) throw err;
      await new Promise((r) => setTimeout(r, 1_200 * (attempt + 1)));
    }
  }
  throw new Error('account_tx unavailable');
}

/**
 * Reads the ELP pool's own transactions back to ELP_FEE_APR_WINDOW_DAYS (about 25 pages of 200) and
 * estimates the LP fee APR from the swaps in that window. Cached for 30 minutes. Read-only.
 */
export function loadElpFeeYield(pool: XahauAmmPoolView | null | undefined, currentLedger: number, ledgerCloseTime: number): Promise<ElpFeeYield> {
  const cached = elpFeeYieldCache;
  if (cached && cachedElpFeeYield().status !== 'loading') return Promise.resolve(cached.value);
  if (elpFeeYieldFlight) return elpFeeYieldFlight;
  elpFeeYieldFlight = (async (): Promise<ElpFeeYield> => {
    let value: ElpFeeYield = { status: 'unavailable' };
    try {
      const st = pool?.state;
      if (!pool || !st || !(currentLedger > 0)) throw new Error('no pool state');
      const windowDays = ELP_FEE_APR_WINDOW_DAYS;
      const perDayLedgers = 86_400 / XAHAU_AVG_LEDGER_SEC;
      const minLedger = currentLedger - Math.round((windowDays + 0.5) * perDayLedgers);
      const swaps: AmmSwapInput[] = [];
      let marker: unknown;
      let oldestLedger = currentLedger;
      let reachedStart = false;
      let exhausted = false;
      const seen = new Set<string>();
      for (let page = 0; page < 80; page++) {
        const params: Record<string, unknown> = {
          account: pool.def.poolAccount,
          ledger_index_min: minLedger,
          ledger_index_max: -1,
          limit: 200,
          forward: false,
        };
        if (marker != null) params.marker = marker;
        const res = await accountTxPage(params);
        const list = Array.isArray(res.transactions) ? res.transactions : [];
        for (const entry of list) {
          const s = parseProtocolXAmmSwap(entry, pool.def);
          if (s) swaps.push(s);
          const tx = (entry.tx ?? entry.tx_json) as Record<string, unknown> | undefined;
          const led = Number(tx?.ledger_index ?? entry.ledger_index ?? 0);
          if (led > 0 && led < oldestLedger) oldestLedger = led;
        }
        const next = res.marker;
        if (next == null || list.length === 0) { exhausted = true; break; }
        const key = JSON.stringify(next);
        if (seen.has(key)) { exhausted = true; break; }
        seen.add(key);
        marker = next;
        if (oldestLedger <= minLedger + perDayLedgers) { reachedStart = true; break; }
      }
      // Full window when paging reached its start (or history ended, then the range query already bounds it).
      // History ended inside the window: annualize over the days actually covered.
      const coveredDays = exhausted && oldestLedger > minLedger + perDayLedgers
        ? Math.min(windowDays, (currentLedger - oldestLedger) / perDayLedgers)
        : reachedStart || exhausted
          ? windowDays
          : Math.min(windowDays, (currentLedger - oldestLedger) / perDayLedgers);
      const tvlXah = st.reserveXah + st.reserveIou * st.priceXahPerIou;
      const apr = computeAmmSwapFeeApr(swaps, ledgerCloseTime, coveredDays, st.lpFeeBps, tvlXah);
      value = apr ? { status: 'ready', apr } : { status: 'unavailable' };
    } catch {
      value = { status: 'unavailable' };
    }
    elpFeeYieldCache = { at: Date.now(), value };
    return value;
  })().finally(() => { elpFeeYieldFlight = null; });
  return elpFeeYieldFlight;
}
