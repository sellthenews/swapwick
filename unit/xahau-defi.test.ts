// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROTOCOL_X_AMM_POOLS,
  PROTOCOL_X_DAO,
  PROTOCOL_X_LENDING_POOLS,
  XAHAU_GENESIS_ACCOUNT,
  buildClaimRewardTx,
  buildDaoProfitClaimTx,
  buildDaoStakeTx,
  buildDaoUnstakeTx,
  buildLendingBurnTx,
  buildLendingDepositTx,
  buildLendingWithdrawTx,
  buildProtocolXAmmAddTx,
  buildProtocolXAmmRemoveTx,
  computeBalanceReward,
  decodeAmmPoolState,
  decodeClassicAddressToHex,
  fetchHookStateEntry,
  fetchNamespaceEntries,
  hookStateAccountKey,
  hookStateGlobalKey,
  decodeDaoStakingState,
  decodeLendingPoolState,
  decodeXflLittleEndian,
  u64BeHex,
  PROTOCOL_X_DAO_START_CLOSE_TIME,
  ammShareAfterAddPct,
  balanceRewardRates,
  buildDaoRvnClaimTx,
  computeDaoStakingApy,
  computeLendingRates,
  decodeAmmFeeCounters,
  decodeDaoRvnState,
  decodeXlpStakingRepx,
  estimateBalanceReward,
  estimateDaoYield,
  estimatePastLedgerIndex,
  buildXahauAmmSwapTx,
  computeXahauDefiPortfolio,
  findProtocolXAmmPoolForPair,
  quoteProtocolXAmmSwap,
  type XahauDefiSnapshot,
  oracleCrossRate,
  oracleDeviationPct,
  oracleUsdValue,
  parseXahauPriceOracle,
} from '../src/dex/xahau-defi';

const SAMPLE_ADDR = 'r4TbFGnhv7yqGpoSREuzsBKHh8jU2YPaEm';

describe('xahau-defi decoders', () => {
  it('decodes classic r-addresses to 20-byte AccountID hex', () => {
    // Verified against xahaud hook/genesis/reward.c line 25
    assert.equal(decodeClassicAddressToHex(XAHAU_GENESIS_ACCOUNT), 'B5F762798A53D543A014CAF8B297CFF8F2F937E8');
    // Verified against XLP pool HookParameter ISSUER
    assert.equal(decodeClassicAddressToHex(PROTOCOL_X_DAO.account), '0A9598483C971B13A5A2AB0C44CDBCD0A56EB315');
  });

  it('decodes Genesis XFL little-endian RewardRate and RewardDelay', () => {
    const rr = decodeXflLittleEndian('55554025A6D7CB53');
    const rd = decodeXflLittleEndian('00806AACAF3C0956');
    assert.ok(Math.abs(rr - 1 / 300) < 1e-12, `unexpected RR: ${rr}`);
    assert.equal(rd, 2_600_000);
  });

  it('computes Xahau Balance Reward matching real on-chain GenesisMint', () => {
    // Real on-chain claim tx 1216B986...
    const info = computeBalanceReward({
      balanceDrops: '5048452594',
      rewardAccumulatorHex: '13a7',
      rewardLgrFirst: 27335951,
      rewardLgrLast: 27335952,
      rewardTime: 848378520,
      currentLedgerIndex: 27944188,
      currentLedgerCloseTime: 851001351,
    });
    assert.equal(info.status, 'claimable');
    assert.equal(info.remainingSec, 0);
    assert.ok(Math.abs(info.estimatedXah - 16.828175) < 0.0001, `got ${info.estimatedXah}`);

    const inactive = computeBalanceReward({
      balanceDrops: '100000000',
      currentLedgerIndex: 27944188,
      currentLedgerCloseTime: 851001351,
    });
    assert.equal(inactive.status, 'inactive');
    assert.equal(inactive.estimatedXah, 0);

    const accruing = computeBalanceReward({
      balanceDrops: '100000000',
      rewardAccumulatorHex: '0',
      rewardLgrFirst: 27900000,
      rewardLgrLast: 27900000,
      rewardTime: 850000000,
      currentLedgerIndex: 27910000,
      currentLedgerCloseTime: 851000000,
    });
    assert.equal(accruing.status, 'accruing');
    assert.equal(accruing.remainingSec, 1_600_000);
  });

  it('decodes Protocol X AMM HookState (real ELP on-chain snapshot)', () => {
    const state = decodeAmmPoolState([
      {
        HookStateKey: '01' + '0'.repeat(62),
        HookStateData: '000002E67ED4BC44000000A67CEB0421000003487325B7C10000053A425417D90000012BB6BF8CDE00000000000E98F400000000001EE2EF000000000000000000000000070629D6',
      },
      {
        HookStateKey: 'C1' + '0'.repeat(62),
        HookStateData: '00000064' + '0'.repeat(120),
      },
    ]);
    assert.ok(state);
    assert.ok(Math.abs(state.reserveXah - 3188993.604676) < 1e-6);
    assert.ok(Math.abs(state.reserveIou - 715060.347937) < 1e-6);
    assert.ok(Math.abs(state.totalShares - 3609704.380353) < 1e-6);
    assert.equal(state.feeBps, 100);
  });

  it('decodes Protocol X DAO HookState (total + user staker slot)', () => {
    const userHex = decodeClassicAddressToHex(SAMPLE_ADDR);
    const stakerData = u64BeHex(25_500_000n) + '00000010' + u64BeHex(0n) + u64BeHex(25_500_000n) + '00000010' + '00000000' + '0'.repeat(40);
    const state = decodeDaoStakingState(
      [
        { HookStateKey: '16' + '0'.repeat(62), HookStateData: '0000003D1AB6D330' },
        { HookStateKey: '12' + userHex + '0'.repeat(22), HookStateData: stakerData },
      ],
      userHex,
    );
    assert.ok(Math.abs(state.totalStakedXxx - 262441.194288) < 1e-6);
    assert.ok(Math.abs(state.userStakedXxx - 25.5) < 1e-6);
    assert.ok(Math.abs(state.userGovPowerXxx - 25.5) < 1e-6);
  });

  it('decodes Protocol X Lending HookState (real LXH on-chain snapshot)', () => {
    const state = decodeLendingPoolState(
      [
        {
          HookStateKey: '01' + '0'.repeat(62),
          HookStateData: '000001014A07EB2C00000000000186A0000000000053D4EB0000000000000000000000003D42C92E000000003B9ACA00000000003D6DDF41000000003B9ACA000000000001A968680000000000008D290000000000000000',
        },
      ],
      'X',
    );
    assert.ok(state);
    assert.ok(Math.abs(state.totalSupplied - 1105048.628012) < 1e-6);
    assert.ok(Math.abs(state.supplyIndex - 1.027787054) < 1e-9);
  });
});

describe('xahau-defi transaction builders', () => {
  it('builds ClaimReward claim and opt-out transactions', () => {
    const claim = buildClaimRewardTx(SAMPLE_ADDR, 'claim');
    assert.deepEqual(claim, {
      TransactionType: 'ClaimReward',
      Account: SAMPLE_ADDR,
      Issuer: XAHAU_GENESIS_ACCOUNT,
      NetworkID: 21337,
    });
    const optOut = buildClaimRewardTx(SAMPLE_ADDR, 'optOut');
    assert.deepEqual(optOut, {
      TransactionType: 'ClaimReward',
      Account: SAMPLE_ADDR,
      Flags: 1,
      NetworkID: 21337,
    });
    assert.equal('Issuer' in optOut, false);
  });

  it('builds Protocol X AMM Remit ADD and Payment REM payloads', () => {
    const elp = PROTOCOL_X_AMM_POOLS[0]!;
    const add = buildProtocolXAmmAddTx(SAMPLE_ADDR, elp, 10, 2.5);
    assert.equal(add.TransactionType, 'Remit');
    assert.equal(add.Destination, elp.poolAccount);
    assert.equal(add.NetworkID, 21337);
    assert.deepEqual(add.Amounts, [
      { AmountEntry: { Amount: '10000000' } },
      { AmountEntry: { Amount: { currency: 'EVR', issuer: elp.iouIssuer, value: '2.5' } } },
    ]);
    assert.deepEqual(add.HookParameters, [
      { HookParameter: { HookParameterName: '434D44', HookParameterValue: '414444' } },
    ]);

    const rem = buildProtocolXAmmRemoveTx(SAMPLE_ADDR, elp, 12.34);
    assert.equal(rem.TransactionType, 'Payment');
    assert.equal(rem.Destination, elp.poolAccount);
    assert.deepEqual(rem.Amount, { currency: 'ELP', issuer: elp.poolAccount, value: '12.34' });
    assert.deepEqual(rem.HookParameters, [
      { HookParameter: { HookParameterName: '434D44', HookParameterValue: '52454D' } },
    ]);
  });

  it('builds DAO STAK, UNSTK, and PROFC payloads', () => {
    const stak = buildDaoStakeTx(SAMPLE_ADDR, 16);
    assert.equal(stak.TransactionType, 'Payment');
    assert.equal(stak.Destination, PROTOCOL_X_DAO.account);
    assert.deepEqual(stak.Amount, { currency: 'XXX', issuer: PROTOCOL_X_DAO.account, value: '16' });
    assert.deepEqual(stak.HookParameters, [
      { HookParameter: { HookParameterName: '434D44', HookParameterValue: '5354414B' } },
    ]);

    const unstk = buildDaoUnstakeTx(SAMPLE_ADDR, 20.458941);
    assert.equal(unstk.TransactionType, 'Invoke');
    assert.deepEqual(unstk.HookParameters, [
      { HookParameter: { HookParameterName: '434D44', HookParameterValue: '554E53544B' } },
      { HookParameter: { HookParameterName: '414D54', HookParameterValue: '0000000001382DBD' } },
    ]);

    const profc = buildDaoProfitClaimTx(SAMPLE_ADDR);
    assert.equal(profc.TransactionType, 'Invoke');
    assert.deepEqual(profc.HookParameters, [
      { HookParameter: { HookParameterName: '434D44', HookParameterValue: '50524F4643' } },
    ]);
  });

  it('builds Spot Lending DEP, BURN, and WIT payloads for LXH and LEV', () => {
    const lxh = PROTOCOL_X_LENDING_POOLS[0]!;
    const lev = PROTOCOL_X_LENDING_POOLS[1]!;

    const depX = buildLendingDepositTx(SAMPLE_ADDR, lxh, 22);
    assert.equal(depX.TransactionType, 'Payment');
    assert.equal(depX.Amount, '22000000');
    assert.deepEqual(depX.HookParameters, [
      { HookParameter: { HookParameterName: '434D44', HookParameterValue: '444550' } },
      { HookParameter: { HookParameterName: '53494445', HookParameterValue: '58' } },
    ]);

    const depI = buildLendingDepositTx(SAMPLE_ADDR, lev, 114);
    // EVR Lending accepts deposits only as Remit of EVR plus 1 XAH (Payment of EVR is hook-rejected).
    assert.equal(depI.TransactionType, 'Remit');
    assert.equal(depI.Destination, lev.poolAccount);
    assert.equal(depI.Amount, undefined);
    assert.deepEqual(depI.Amounts, [
      { AmountEntry: { Amount: { currency: 'EVR', issuer: lev.assetIssuer, value: '114' } } },
      { AmountEntry: { Amount: '1000000' } },
    ]);
    assert.equal(depI.NetworkID, 21337);
    assert.deepEqual(depI.HookParameters, [
      { HookParameter: { HookParameterName: '434D44', HookParameterValue: '444550' } },
      { HookParameter: { HookParameterName: '53494445', HookParameterValue: '49' } },
    ]);

    const burn = buildLendingBurnTx(SAMPLE_ADDR, lxh, 97.296418);
    assert.equal(burn.TransactionType, 'Payment');
    assert.deepEqual(burn.Amount, { currency: 'LXH', issuer: lxh.poolAccount, value: '97.296418' });

    const wit = buildLendingWithdrawTx(SAMPLE_ADDR, lxh, 104.999999);
    assert.equal(wit.TransactionType, 'Invoke');
    assert.deepEqual(wit.HookParameters, [
      { HookParameter: { HookParameterName: '434D44', HookParameterValue: '574954' } },
      { HookParameter: { HookParameterName: '414D4F554E54', HookParameterValue: '0000000006422C3F' } },
      { HookParameter: { HookParameterName: '53494445', HookParameterValue: '58' } },
    ]);
  });
});

describe('xahau-defi yield and APY formulas', () => {
  it('computes native Balance Reward APR/APY from RR and RD', () => {
    const r = balanceRewardRates(1 / 300, 2_600_000);
    assert.ok(Math.abs(r.aprPct - 4.0430769) < 1e-5);
    assert.ok(Math.abs(r.apyPct - 4.1189213) < 1e-5);
    const e = estimateBalanceReward(5104, 1 / 300, 2_600_000);
    assert.ok(Math.abs(e.perPeriodXah - 5104 / 300) < 1e-9);
    assert.ok(Math.abs(e.annualXah - 5104 * r.aprPct / 100) < 1e-9);
    assert.equal(estimateBalanceReward(0).perPeriodXah, 0);
  });

  it('decodes DAO RVN accounting and XLP staking represented XXX', () => {
    const rvn = decodeDaoRvnState([
      { HookStateKey: '1E' + '0'.repeat(62), HookStateData: u64BeHex(51_681_194_914n) },
      { HookStateKey: '1F' + '0'.repeat(62), HookStateData: u64BeHex(46_701_969_344n) },
    ]);
    assert.ok(rvn);
    assert.ok(Math.abs(rvn.cumRvn - 51681.194914) < 1e-6);
    assert.ok(Math.abs(rvn.claimedRvn - 46701.969344) < 1e-6);
    assert.equal(decodeDaoRvnState([]), null);
    const repx = decodeXlpStakingRepx([
      { HookStateKey: '41' + '0'.repeat(62), HookStateData: '0'.repeat(32) + u64BeHex(343_348_330_000n) + u64BeHex(146_459_521_323n) },
    ]);
    assert.ok(repx != null && Math.abs(repx - 146459.521323) < 1e-6);
  });

  it('splits XXX DAO APY into XAH profit and RVN rewards (~0.46% + ~23.56%)', () => {
    const apy = computeDaoStakingApy({
      cumProfitXah: 22247.71028,
      totalStakedXxx: 262441.194288,
      representedXxx: 146459.521323,
      daoRvnBalance: 24289.553421,
      rvn: { cumRvn: 51681.194914, claimedRvn: 46701.969344 },
      xxxPriceXah: 8.186398167615938,
      rvnPriceXah: 2.2374763613769004,
      ledgerCloseTime: PROTOCOL_X_DAO_START_CLOSE_TIME + Math.round(244.49606481481482 * 86_400),
    });
    assert.ok(apy.xahAprPct != null && Math.abs(apy.xahAprPct - 0.4638) < 0.001);
    assert.ok(apy.rvnAprPct != null && Math.abs(apy.rvnAprPct - 23.5559) < 0.001);
    assert.ok(apy.totalAprPct != null && Math.abs(apy.totalAprPct - 24.0197) < 0.002);
    assert.ok(apy.rvnReleasePerEpoch != null && Math.abs(apy.rvnReleasePerEpoch - 965.5164) < 0.001);
    const y = estimateDaoYield(1000, apy, 262441.194288, 146459.521323);
    assert.ok(y.annualXah != null && Math.abs(y.annualXah - 1000 * apy.xxxPriceXah * apy.xahAprPct! / 100) < 1e-9);
    assert.ok(y.monthlyXah != null && Math.abs(y.monthlyXah * 12 - y.annualXah) < 1e-9);
    assert.ok(y.annualRvn != null && Math.abs(y.annualRvn - 965.51639255 * 365 * 1000 / (262441.194288 + 146459.521323)) < 1e-6);
    assert.equal(estimateDaoYield(0, apy, 1, 1).annualXah, 0);
  });

  it('reads AMM swap fee 1.00% and LP share per pool', () => {
    const cfg = { HookStateKey: '01' + '0'.repeat(62), HookStateData: '000002E67ED4BC44000000A67CEB0421000003487325B7C10000053A425417D90000012BB6BF8CDE00000000000E98F400000000001EE2EF' };
    const elp = decodeAmmPoolState([cfg, { HookStateKey: 'C1' + '0'.repeat(62), HookStateData: '00000064' + '0'.repeat(120) }]);
    assert.ok(elp);
    assert.equal(elp.feeBps, 100);
    assert.equal(elp.daoFeeShareBps, 1667);
    assert.ok(Math.abs(elp.lpFeeBps - 83.33) < 1e-9);
    const xlp = decodeAmmPoolState([cfg, { HookStateKey: 'C1' + '0'.repeat(62), HookStateData: '00000064' + '00000320' + '0'.repeat(112) }]);
    assert.ok(xlp);
    assert.equal(xlp.daoFeeShareBps, 800);
    assert.ok(Math.abs(xlp.lpFeeBps - 92) < 1e-9);
    const counters = decodeAmmFeeCounters(cfg.HookStateData);
    assert.ok(counters && Math.abs(counters.cumFeesXah - 5747779.049433) < 1e-6);
  });

  it('computes pool share after a deposit and past ledger estimate', () => {
    assert.ok(Math.abs(ammShareAfterAddPct(100, 900) - 10) < 1e-9);
    assert.equal(ammShareAfterAddPct(0, 900), 0);
    assert.equal(estimatePastLedgerIndex(27_945_164), 27_945_164 - Math.round(30 * 86_400 / 3.8));
  });

  it('computes honest lending supply APR from utilization, base and reserve', () => {
    const low = computeLendingRates({ totalSupplied: 1105048.628012, totalBorrowed: 5.493995, supplyIndex: 1.027787054, baseBps: 500, slopeBps: 0, reserveBps: 2500 });
    assert.ok(Math.abs(low.utilizationPct - 0.0004972) < 1e-7);
    assert.equal(low.borrowAprPct, 5);
    assert.ok(low.supplyAprPct < 0.0001);
    assert.ok(Math.abs(low.indexGrowthPct - 2.7787) < 1e-3);
    const half = computeLendingRates({ totalSupplied: 1000, totalBorrowed: 500, supplyIndex: 1, baseBps: 500, slopeBps: 0, reserveBps: 2500 });
    assert.ok(Math.abs(half.supplyAprPct - 1.875) < 1e-9);
    const lend = decodeLendingPoolState([{ HookStateKey: '01' + '0'.repeat(62), HookStateData: '000001014A07EB2C' + '0'.repeat(160) }], 'X');
    assert.ok(lend);
    assert.equal(lend.baseBps, 500);
    assert.equal(lend.reserveBps, 2500);
  });

  it('builds the DAO RVN claim (Invoke CMD=RVNC) on Xahau', () => {
    const tx = buildDaoRvnClaimTx(SAMPLE_ADDR) as { TransactionType: string; Destination: string; NetworkID: number; HookParameters: Array<{ HookParameter: { HookParameterValue: string } }> };
    assert.equal(tx.TransactionType, 'Invoke');
    assert.equal(tx.Destination, PROTOCOL_X_DAO.account);
    assert.equal(tx.NetworkID, 21337);
    assert.equal(tx.HookParameters[0].HookParameter.HookParameterValue, '52564E43');
  });
});

describe('xahau-defi AMM swap and portfolio valuation', () => {
  it('matches XAH<->EVR/XXX/RVN pairs to Protocol X AMM pools in both directions', () => {
    const evr = PROTOCOL_X_AMM_POOLS[0];
    const m1 = findProtocolXAmmPoolForPair({ currency: 'XAH' }, { currency: 'EVR', issuer: evr.iouIssuer });
    assert.ok(m1 && m1.pool.id === 'elp' && m1.direction === 'xahToIou');
    const m2 = findProtocolXAmmPoolForPair({ currency: 'EVR', issuer: evr.iouIssuer }, { currency: 'XAH' });
    assert.ok(m2 && m2.pool.id === 'elp' && m2.direction === 'iouToXah');
    assert.equal(findProtocolXAmmPoolForPair({ currency: 'XAH' }, { currency: 'EVR', issuer: 'rWrongIssuer11111111111111111111111' }), null);
    assert.equal(findProtocolXAmmPoolForPair({ currency: 'XRP' }, { currency: 'EVR', issuer: evr.iouIssuer }), null);
  });

  it('quotes constant-product AMM swap output after 1.00% fee in both directions with safe floor and minOut', () => {
    const state = { reserveXah: 100_000, reserveIou: 20_000, feeBps: 100 };
    // XAH -> IOU: 1000 XAH * 0.99 = 990; out = 20000 * 990 / (100000 + 990) = 196.0590157441...
    const q1 = quoteProtocolXAmmSwap(state, 'xahToIou', 1000, 0.01);
    assert.ok(q1);
    assert.equal(q1.amountOut, 196.059015);
    assert.equal(q1.minOut, 194.098424);
    assert.equal(q1.minOutUnits, 194_098_424n);
    assert.equal(q1.feeBps, 100);
    assert.ok(q1.priceImpactPct > 0.9 && q1.priceImpactPct < 1.1);

    // IOU -> XAH: 200 IOU * 0.99 = 198; out = 100000 * 198 / (20000 + 198) = 980.29507872...
    const q2 = quoteProtocolXAmmSwap(state, 'iouToXah', 200, 0.005);
    assert.ok(q2);
    assert.equal(q2.amountOut, 980.295078);
    assert.equal(q2.minOut, 975.393602);
    assert.equal(q2.minOutUnits, 975_393_602n);
    assert.equal(quoteProtocolXAmmSwap(state, 'xahToIou', 0), null);
  });

  it('builds buildXahauAmmSwapTx with CMD=SWAP, MINOUT uint64 BE and NetworkID 21337', () => {
    const elp = PROTOCOL_X_AMM_POOLS[0];
    const tx1 = buildXahauAmmSwapTx({
      account: SAMPLE_ADDR,
      pool: elp,
      direction: 'xahToIou',
      amountIn: 100,
      minOut: 22.5,
    }) as { TransactionType: string; Destination: string; Amount: unknown; NetworkID: number; HookParameters: Array<{ HookParameter: { HookParameterName: string; HookParameterValue: string } }> };
    assert.equal(tx1.TransactionType, 'Payment');
    assert.equal(tx1.Destination, elp.poolAccount);
    assert.equal(tx1.Amount, '100000000');
    assert.equal(tx1.NetworkID, 21337);
    assert.deepEqual(tx1.HookParameters, [
      { HookParameter: { HookParameterName: '434D44', HookParameterValue: '53574150' } },
      { HookParameter: { HookParameterName: '4D494E4F5554', HookParameterValue: u64BeHex(22_500_000n) } },
    ]);

    const tx2 = buildXahauAmmSwapTx({
      account: SAMPLE_ADDR,
      pool: elp,
      direction: 'iouToXah',
      amountIn: 10,
      minOut: 44.123456,
    }) as { Amount: { currency: string; issuer: string; value: string }; HookParameters: Array<{ HookParameter: { HookParameterName: string; HookParameterValue: string } }> };
    assert.deepEqual(tx2.Amount, { currency: 'EVR', issuer: elp.iouIssuer, value: '10' });
    assert.equal(tx2.HookParameters[1].HookParameter.HookParameterValue, u64BeHex(44_123_456n));
  });

  it('values Xahau DeFi portfolio positions (LP + XXX DAO + Lending + Balance Reward) in XAH', () => {
    const [elp, xlp, rlp] = PROTOCOL_X_AMM_POOLS;
    const [lxh, lev] = PROTOCOL_X_LENDING_POOLS;
    const snap: XahauDefiSnapshot = {
      fetchedAt: Date.now(),
      ledgerIndex: 27_945_000,
      ledgerCloseTime: 851_000_000,
      rewardRate: 1 / 300,
      rewardDelaySec: 2_600_000,
      userAccount: SAMPLE_ADDR,
      userXahBalance: 500,
      balanceReward: {
        status: 'accruing',
        balanceXah: 500,
        estimatedXah: 1.5,
        remainingSec: 100_000,
        rewardRate: 1 / 300,
        rewardDelaySec: 2_600_000,
      },
      ammPools: [
        {
          def: elp,
          state: { reserveXah: 4000, reserveIou: 1000, totalShares: 2000, cumFeesXah: 0, cumFeesIou: 0, feeBps: 100, daoFeeShareBps: 1667, lpFeeBps: 83.33, priceXahPerIou: 4 },
          userLpBalance: 100,
          userIouBalance: 0,
          userShareXah: 200,
          userShareIou: 50,
        },
        {
          def: xlp,
          state: { reserveXah: 8000, reserveIou: 1000, totalShares: 2000, cumFeesXah: 0, cumFeesIou: 0, feeBps: 100, daoFeeShareBps: 800, lpFeeBps: 92, priceXahPerIou: 8 },
          userLpBalance: 0,
          userIouBalance: 0,
          userShareXah: 0,
          userShareIou: 0,
        },
        {
          def: rlp,
          state: { reserveXah: 2000, reserveIou: 1000, totalShares: 1000, cumFeesXah: 0, cumFeesIou: 0, feeBps: 100, daoFeeShareBps: 1667, lpFeeBps: 83.33, priceXahPerIou: 2 },
          userLpBalance: 0,
          userIouBalance: 0,
          userShareXah: 0,
          userShareIou: 0,
        },
      ],
      dao: {
        cumProfitXah: 1000,
        totalStakedXxx: 10_000,
        userStakedXxx: 25,
        userGovPowerXxx: 25,
        userVestingUnlock: 0,
        userXxxBalance: 0,
        representedXxx: 5000,
        apy: null,
      },
      lendingPools: [
        {
          def: lxh,
          state: { totalSupplied: 1000, totalBorrowed: 0, supplyIndex: 1.05, userInternalSupplied: 0, baseBps: 500, slopeBps: 0, reserveBps: 2500 },
          rates: null,
          userLpBalance: 100,
          userAssetBalance: 500,
        },
        {
          def: lev,
          state: { totalSupplied: 1000, totalBorrowed: 0, supplyIndex: 1.0, userInternalSupplied: 0, baseBps: 500, slopeBps: 0, reserveBps: 2500 },
          rates: null,
          userLpBalance: 10,
          userAssetBalance: 0,
        },
      ],
    };
    const p = computeXahauDefiPortfolio(snap);
    assert.equal(p.hasAny, true);
    assert.equal(p.rows.length, 5);
    // ELP LP = 200 + 50*4 = 400 XAH; DAO = 25*8 = 200 XAH; LXH = 100*1.05 = 105 XAH; LEV = 10*1*4 = 40 XAH; BR = 1.5 XAH
    assert.ok(Math.abs(p.totalValueXah - 746.5) < 1e-9);
    assert.deepEqual(p.coveredTokenKeys, [
      'ELP.' + elp.poolAccount,
      'LXH.' + lxh.poolAccount,
      'LEV.' + lev.poolAccount,
    ]);
  });
});

describe('xahau native PriceOracle', () => {
  const objects = [
    {
      LedgerEntryType: 'Oracle',
      AssetClass: '6561727468',
      LastUpdateTime: 1797691829,
      Provider: '6F6E65786168',
      PriceDataSeries: [
        { PriceData: { AssetPrice: 'a7d2', BaseAsset: 'CO2', QuoteAsset: 'PPM', Scale: 2 } },
      ],
    },
    {
      LedgerEntryType: 'Oracle',
      AssetClass: '63757272656E6379',
      LastUpdateTime: 1797692189,
      Provider: '6F6E65786168',
      PriceDataSeries: [
        { PriceData: { AssetPrice: '7c0b', BaseAsset: 'XAH', QuoteAsset: 'USD', Scale: 6 } },
        { PriceData: { AssetPrice: '2291e', BaseAsset: 'EVR', QuoteAsset: 'USD', Scale: 6 } },
        { PriceData: { AssetPrice: '11546', BaseAsset: 'RVN', QuoteAsset: 'USD', Scale: 6 } },
        { PriceData: { AssetPrice: 'c2f88', BaseAsset: 'XRP', QuoteAsset: 'USD', Scale: 6 } },
        { PriceData: { AssetPrice: '3f216', BaseAsset: 'XXX', QuoteAsset: 'USD', Scale: 6 } },
      ],
    },
  ];

  it('parses the real roratato oracle payload (hex price / 10^Scale, provider, Unix LastUpdateTime)', () => {
    const o = parseXahauPriceOracle(objects, 1797692189 + 120);
    assert.ok(o);
    assert.equal(o.provider, 'onexah');
    assert.equal(o.lastUpdateSec, 1797692189);
    assert.equal(o.stale, false);
    assert.ok(Math.abs(o.usdPrices.XAH - 0.031755) < 1e-12);
    assert.ok(Math.abs(o.usdPrices.EVR - 0.141598) < 1e-12);
    assert.ok(Math.abs(o.usdPrices.RVN - 0.070982) < 1e-12);
    assert.ok(Math.abs(o.usdPrices.XRP - 0.7986) < 1e-12);
    assert.ok(Math.abs(o.usdPrices.XXX - 0.258582) < 1e-12);
    assert.equal(o.usdPrices.CO2, undefined);
    assert.equal(parseXahauPriceOracle(objects, 1797692189 + 2 * 3600 + 1)?.stale, true);
    assert.equal(parseXahauPriceOracle([], 0), null);
    assert.equal(parseXahauPriceOracle(null, 0), null);
  });

  it('computes the oracle cross rate and the swap route deviation', () => {
    const o = parseXahauPriceOracle(objects, 1797692189);
    const ref = oracleCrossRate(o, 'XAH', 'EVR');
    assert.ok(ref != null && Math.abs(ref - 0.031755 / 0.141598) < 1e-12);
    const inv = oracleCrossRate(o, 'EVR', 'XAH');
    assert.ok(inv != null && Math.abs(inv - 0.141598 / 0.031755) < 1e-12);
    assert.equal(oracleCrossRate(o, 'XAH', 'ABC'), null);
    assert.ok(Math.abs((oracleDeviationPct(ref! * 0.992, ref) ?? 0) + 0.8) < 1e-9);
    assert.equal(oracleDeviationPct(null, ref), null);
    assert.ok(Math.abs((oracleUsdValue(o, 'XAH', 1000) ?? 0) - 31.755) < 1e-9);
  });
});

describe('xahau-defi HookState reads (pagination + direct ledger_entry)', () => {
  const SAMPLE = 'r4TbFGnhv7yqGpoSREuzsBKHh8jU2YPaEm';

  it('builds the per-account HookState key (prefix + 20-byte AccountID + zero padding)', () => {
    const hex = decodeClassicAddressToHex(SAMPLE);
    assert.equal(hex.length, 40);
    const key = hookStateAccountKey('12', hex);
    assert.equal(key.length, 64);
    assert.equal(key, ('12' + hex + '0'.repeat(22)).toUpperCase());
    assert.equal(hookStateGlobalKey('16'), '16' + '0'.repeat(62));
  });

  it('follows account_namespace markers and reads required keys directly via ledger_entry', async () => {
    const userHex = decodeClassicAddressToHex(SAMPLE);
    const stakerKey = hookStateAccountKey('12', userHex);
    const stakerData = u64BeHex(15_074_317n) + '00000103' + '0'.repeat(16) + u64BeHex(15_074_317n) + '00000103' + '0'.repeat(48);
    const filler = (i: number) => ({ HookStateKey: '1C' + i.toString(16).padStart(62, '0'), HookStateData: '00' });
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { method: string; params: Array<Record<string, unknown>> };
      const params = body.params[0] ?? {};
      calls.push({ method: body.method, params });
      let result: unknown;
      if (body.method === 'account_namespace') {
        // Page 1 has no staker slot; it sits on page 2 behind a marker.
        result = params.marker
          ? { namespace_entries: [{ HookStateKey: stakerKey, HookStateData: stakerData }] }
          : { namespace_entries: Array.from({ length: 200 }, (_, i) => filler(i)), marker: 'M1' };
      } else if (body.method === 'ledger_entry') {
        const hs = params.hook_state as { key: string };
        result = hs.key === stakerKey
          ? { node: { HookStateKey: stakerKey, HookStateData: stakerData } }
          : { error: 'entryNotFound', error_message: 'Entry not found.' };
      } else {
        result = {};
      }
      return new Response(JSON.stringify({ result }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    try {
      const paged = await fetchNamespaceEntries(PROTOCOL_X_DAO.account, PROTOCOL_X_DAO.coreNamespace);
      assert.equal(paged.namespace_entries?.length, 201);
      assert.equal(decodeDaoStakingState(paged.namespace_entries ?? [], userHex).userStakedXxx, 15.074317);

      // Even if paginated listing fails entirely, the direct ledger_entry read still finds the position.
      const failing = globalThis.fetch;
      globalThis.fetch = (async (url: unknown, init?: { body?: string }) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { method: string };
        if (body.method === 'account_namespace') throw new Error('offline');
        return failing(url as string, init as RequestInit);
      }) as typeof fetch;
      const direct = await fetchNamespaceEntries(PROTOCOL_X_DAO.account, PROTOCOL_X_DAO.coreNamespace, [stakerKey]);
      const decoded = decodeDaoStakingState(direct.namespace_entries ?? [], userHex);
      assert.ok(Math.abs(decoded.userStakedXxx - 15.074317) < 1e-9);
      assert.ok(calls.some((c) => c.method === 'ledger_entry'));

      const missing = await fetchHookStateEntry(PROTOCOL_X_DAO.account, PROTOCOL_X_DAO.coreNamespace, hookStateAccountKey('12', '00'.repeat(20)));
      assert.equal(missing, null);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('builds UNSTK as Invoke to the DAO with CMD=UNSTK and AMT as uint64 big-endian micro-XXX', () => {
    const tx = buildDaoUnstakeTx(SAMPLE, 20.458941);
    assert.equal(tx.TransactionType, 'Invoke');
    assert.equal(tx.Destination, PROTOCOL_X_DAO.account);
    assert.deepEqual(tx.HookParameters, [
      { HookParameter: { HookParameterName: '434D44', HookParameterValue: '554E53544B' } },
      { HookParameter: { HookParameterName: '414D54', HookParameterValue: '0000000001382DBD' } },
    ]);
    // 100% of a stake must never round up above the staked micro-amount.
    const full = buildDaoUnstakeTx(SAMPLE, Math.floor(15.074317 * 1e6) / 1e6);
    const amt = (full.HookParameters as Array<{ HookParameter: { HookParameterValue: string } }>)[1]!.HookParameter.HookParameterValue;
    assert.equal(BigInt('0x' + amt), 15_074_317n);
  });
});
