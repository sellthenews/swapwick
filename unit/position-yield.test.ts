// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROTOCOL_X_AMM_POOLS,
  PROTOCOL_X_LENDING_POOLS,
  computeAmmSwapFeeApr,
  lendingSuppliedAmount,
  parseProtocolXAmmSwap,
  yieldPeriods,
  type XahauDefiSnapshot,
} from '../src/dex/xahau-defi.ts';
import { fmtYieldAmount, fmtYieldApr, renderXahauDefiHtml, renderXahauDefiPortfolioHtml, type XahauDefiUiState } from '../src/dex/xahau-defi-ui.ts';
import { setLang } from '../src/i18n.ts';
import { readFileSync, readdirSync } from 'node:fs';

// setLang touches the document; give it a minimal stub and let the lazy Polish pack load.
(globalThis as { document?: unknown }).document ??= {
  documentElement: { lang: 'en', dir: 'ltr', dataset: {} },
  querySelector: () => null,
  querySelectorAll: () => [],
};
async function useLang(id: 'en' | 'pl'): Promise<void> {
  setLang(id, false);
  for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 10));
}

const NOW = 851_000_000;
const [elp] = PROTOCOL_X_AMM_POOLS;

function snap(opts: { xahBorrowed?: number; evrBorrowed?: number; elpLp?: number } = {}): XahauDefiSnapshot {
  const [lxh, lev] = PROTOCOL_X_LENDING_POOLS;
  const lend = (supplied: number, borrowed: number, index: number) => {
    const u = borrowed / supplied;
    return {
      state: { totalSupplied: supplied, totalBorrowed: borrowed, supplyIndex: index, userInternalSupplied: 0, baseBps: 500, slopeBps: 0, reserveBps: 2500 },
      rates: { utilizationPct: u * 100, borrowAprPct: 5, supplyAprPct: 5 * u * 0.75, indexGrowthPct: (index - 1) * 100 },
    };
  };
  const a = lend(1_110_892.9351, opts.xahBorrowed ?? 5.493995, 1.0003);
  const b = lend(179_247.344053, opts.evrBorrowed ?? 0, 1.0001);
  return {
    fetchedAt: Date.now(),
    ledgerIndex: 27_969_000,
    ledgerCloseTime: NOW,
    rewardRate: 1 / 300,
    rewardDelaySec: 2_600_000,
    userAccount: 'r4TbFGnhv7yqGpoSREuzsBKHh8jU2YPaEm',
    userXahBalance: 500,
    balanceReward: null,
    ammPools: [{
      def: elp!,
      state: { reserveXah: 3_332_223, reserveIou: 685_589, totalShares: 3_612_181, cumFeesXah: 0, cumFeesIou: 0, feeBps: 100, daoFeeShareBps: 1667, lpFeeBps: 100 * (1 - 1667 / 10_000), priceXahPerIou: 4.86 },
      userLpBalance: opts.elpLp ?? 1000,
      userIouBalance: 0,
      userShareXah: 500,
      userShareIou: 100,
    }],
    dao: { cumProfitXah: 0, totalStakedXxx: 0, userStakedXxx: 0, userGovPowerXxx: 0, userVestingUnlock: 0, userXxxBalance: 0, representedXxx: null, apy: null },
    lendingPools: [
      { def: lxh!, ...a, userLpBalance: 194.02, userAssetBalance: 0 },
      { def: lev!, ...b, userLpBalance: 49.97, userAssetBalance: 0 },
    ],
    oracle: null,
  };
}

const ui = (subTab: XahauDefiUiState['subTab'], selectedLendingId: 'lxh' | 'lev' = 'lxh'): XahauDefiUiState => ({
  subTab, selectedPoolId: 'elp', poolMode: 'add', selectedLendingId, loading: false, error: '', note: '', busy: false, connected: true,
});

describe('held position yield: daily / monthly / yearly', () => {
  it('splits a yearly APR into day, month and year without compounding', () => {
    const y = yieldPeriods(1000, 3.2);
    assert.ok(Math.abs(y.yearly - 32) < 1e-9);
    assert.ok(Math.abs(y.monthly - 32 / 12) < 1e-9);
    assert.ok(Math.abs(y.daily - 32 / 365) < 1e-9);
  });

  it('is zero for zero APR, zero amount or invalid input', () => {
    assert.deepEqual(yieldPeriods(200, 0), { daily: 0, monthly: 0, yearly: 0 });
    assert.deepEqual(yieldPeriods(0, 5), { daily: 0, monthly: 0, yearly: 0 });
    assert.deepEqual(yieldPeriods(Number.NaN, 5), { daily: 0, monthly: 0, yearly: 0 });
  });

  it('counts LXH/LEV held times the supply index plus the internal balance', () => {
    assert.ok(Math.abs(lendingSuppliedAmount({ userLpBalance: 194.02, state: { supplyIndex: 1.0003, userInternalSupplied: 0 } as never }) - 194.02 * 1.0003) < 1e-9);
    assert.ok(Math.abs(lendingSuppliedAmount({ userLpBalance: 0, state: { supplyIndex: 1.01, userInternalSupplied: 10 } as never }) - 10) < 1e-9);
  });

  it('keeps a tiny positive yield instead of rounding it away', () => {
    const y = yieldPeriods(50, 0.000001);
    assert.ok(y.yearly > 0);
    assert.ok(Math.abs(y.yearly - 5e-7) < 1e-15);
  });
});

describe('ELP fee APR from real swaps', () => {
  const hex = (s: string) => [...s].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('').toUpperCase();
  const u64 = (n: number) => BigInt(Math.round(n * 1_000_000)).toString(16).padStart(16, '0').toUpperCase();
  const cfg = (rx: number, ri: number) => u64(rx) + u64(ri) + '0'.repeat(64);
  const swap = (amount: unknown, dateSec: number, result = 'tesSUCCESS', cmd = 'SWAP') => ({
    tx: {
      TransactionType: 'Payment', Destination: elp!.poolAccount, Amount: amount, date: dateSec, ledger_index: 1,
      HookParameters: [{ HookParameter: { HookParameterName: hex('CMD'), HookParameterValue: hex(cmd) } }],
    },
    meta: { TransactionResult: result, AffectedNodes: [{ ModifiedNode: { LedgerEntryType: 'HookState', FinalFields: { HookStateKey: '01' + '0'.repeat(62), HookStateData: cfg(4860, 1000) } } }] },
  });

  it('reads XAH and EVR swap inputs and values EVR at the pool price', () => {
    const x = parseProtocolXAmmSwap(swap('2200000000', NOW - 10), elp!);
    assert.deepEqual(x, { dateSec: NOW - 10, volumeXah: 2200 });
    const e = parseProtocolXAmmSwap(swap({ currency: 'EVR', issuer: elp!.iouIssuer, value: '100' }, NOW - 20), elp!);
    assert.ok(e && Math.abs(e.volumeXah - 486) < 1e-6);
  });

  it('ignores failed swaps, other commands and order-book trades', () => {
    assert.equal(parseProtocolXAmmSwap(swap('1000000', NOW, 'tecHOOK_REJECTED'), elp!), null);
    assert.equal(parseProtocolXAmmSwap(swap('1000000', NOW, 'tesSUCCESS', 'REM'), elp!), null);
    const book = swap({ currency: 'EVR', issuer: elp!.iouIssuer, value: '100' }, NOW);
    book.tx.HookParameters = [];
    (book.tx as Record<string, unknown>).Destination = book.tx.Destination;
    assert.equal(parseProtocolXAmmSwap(book, elp!), null);
  });

  it('APR = LP share of swap volume / pool value, annualized; LP keeps 0.8333% when the DAO takes 1/6 of 1%', () => {
    const lpFeeBps = 100 * (1 - 1667 / 10_000);
    const swaps = [
      { dateSec: NOW - 86_400, volumeXah: 100_000 },
      { dateSec: NOW - 6 * 86_400, volumeXah: 200_000 },
      { dateSec: NOW - 20 * 86_400, volumeXah: 1_000_000 },
    ];
    const d7 = computeAmmSwapFeeApr(swaps, NOW, 7, lpFeeBps, 1_000_000)!;
    assert.equal(d7.swaps, 2);
    assert.ok(Math.abs(d7.lpFeesXah - 300_000 * 0.008333) < 1e-6);
    assert.ok(Math.abs(d7.aprPct - (300_000 * 0.008333 / 1_000_000) * (365 / 7) * 100) < 1e-9);
    const d30 = computeAmmSwapFeeApr(swaps, NOW, 30, lpFeeBps, 1_000_000)!;
    assert.equal(d30.swaps, 3);
    assert.ok(Math.abs(d30.lpFeesXah - 1_300_000 * 0.008333) < 1e-6);
  });

  it('returns null when the window is too short or the pool value is unknown', () => {
    assert.equal(computeAmmSwapFeeApr([], NOW, 1, 83.33, 1000), null);
    assert.equal(computeAmmSwapFeeApr([], NOW, 30, 83.33, 0), null);
  });
});

describe('held position yield UI', () => {
  it('Lending card shows APR and daily/monthly/yearly for the held LXH, without any near-zero wording (EN)', async () => {
    await useLang('en');
    const html = renderXahauDefiHtml(snap(), ui('lending', 'lxh'));
    assert.match(html, /data-xdefi-pos-yield="lxh"/);
    assert.match(html, /Estimated yield on your position/);
    assert.match(html, /Per day/);
    assert.match(html, /Per month/);
    assert.match(html, /Per year/);
    assert.doesNotMatch(html, /near zero|almost nobody is borrowing/i);
    const evr = renderXahauDefiHtml(snap(), ui('lending', 'lev'));
    assert.match(evr, /data-xdefi-pos-yield="lev"/);
    assert.doesNotMatch(evr, /near zero|almost nobody is borrowing/i);
  });

  it('Polish card has no near-zero sentence', async () => {
    await useLang('pl');
    const html = renderXahauDefiHtml(snap(), ui('lending', 'lev'));
    assert.match(html, /Szacowany zysk z Twojej pozycji/);
    assert.match(html, /Dziennie/);
    assert.doesNotMatch(html, /bliska zera|prawie nikt nie pożycza/);
    await useLang('en');
  });

  it('does not show the near-zero note when the pool is borrowed', async () => {
    await useLang('en');
    const html = renderXahauDefiHtml(snap({ xahBorrowed: 400_000 }), ui('lending', 'lxh'));
    assert.match(html, /data-xdefi-pos-yield="lxh"/);
    assert.doesNotMatch(html, /near zero/);
  });

  it('ELP card shows loading, the swap-fee APR, or unavailable, never an invented number', async () => {
    await useLang('en');
    const loading = renderXahauDefiHtml(snap(), ui('pools'), { status: 'loading' });
    assert.match(loading, /data-xdefi-pos-yield="elp"/);
    assert.match(loading, /Calculating yield from swap fees/);
    const ready = renderXahauDefiHtml(snap(), ui('pools'), { status: 'ready', apr: { windowDays: 30, swaps: 380, volumeXah: 2_104_518, lpFeesXah: 17_537, aprPct: 3.2 } });
    assert.match(ready, /APR from swap fees/);
    assert.match(ready, /3\.20%/);
    assert.match(ready, /Per day/);
    // position value 500 + 100*4.86 = 986 XAH; yearly 31.552
    assert.match(ready, /31\.552/);
    const un = renderXahauDefiHtml(snap(), ui('pools'), { status: 'unavailable' });
    assert.match(un, /yearly estimate cannot be calculated/);
    assert.doesNotMatch(un, /Per day/);
  });

  it('no position yield box when the user holds nothing', () => {
    const s = snap({ elpLp: 0 });
    s.lendingPools.forEach((p) => { p.userLpBalance = 0; });
    assert.doesNotMatch(renderXahauDefiHtml(s, ui('pools'), { status: 'loading' }), /data-xdefi-pos-yield/);
    assert.doesNotMatch(renderXahauDefiHtml(s, ui('lending'), { status: 'loading' }), /data-xdefi-pos-yield/);
  });

  it('Account positions rows carry a short yield line for ELP, LXH and LEV', async () => {
    await useLang('en');
    const html = renderXahauDefiPortfolioHtml(snap(), false, { status: 'ready', apr: { windowDays: 30, swaps: 380, volumeXah: 1, lpFeesXah: 1, aprPct: 3.2 } });
    assert.match(html, /data-xdefi-acct-yield="elp"/);
    assert.match(html, /data-xdefi-acct-yield="lxh"/);
    assert.match(html, /data-xdefi-acct-yield="lev"/);
    assert.doesNotMatch(html, /near zero|almost nobody is borrowing/i);
  });
});

describe('position yield: tiny non-zero values and removed near-zero sentence', () => {
  it('APR below 0.01% shows the real tiny value, 0% only for zero', async () => {
    await useLang('en');
    assert.equal(fmtYieldApr(0), '0.00%');
    assert.equal(fmtYieldApr(3.2), '3.20%');
    assert.equal(fmtYieldApr(0.005), '0.005%');
    assert.equal(fmtYieldApr(0.0000185), '0.0000185%');
    assert.equal(fmtYieldApr(0.000001), '0.000001%');
    assert.equal(fmtYieldApr(null), '—');
    assert.doesNotMatch(fmtYieldApr(0.0000001), /^</);
  });

  it('tiny APR uses the Polish decimal comma when Polish is set', async () => {
    await useLang('pl');
    assert.equal(fmtYieldApr(0.0000185), '0,0000185%');
    assert.equal(fmtYieldAmount(0.000001), '0,000001');
    await useLang('en');
  });

  it('yield amounts show tiny positive values and 0 only for zero', async () => {
    await useLang('en');
    assert.equal(fmtYieldAmount(0), '0');
    assert.equal(fmtYieldAmount(0.000001), '0.000001');
    assert.equal(fmtYieldAmount(5e-7), '0.0000005');
    assert.equal(fmtYieldAmount(1e-9), '0.000000001');
    assert.equal(fmtYieldAmount(31.552), '31.552');
  });

  it('LXH and LEV cards and Account rows show the tiny APR and yield, not <0.01% or 0', async () => {
    await useLang('en');
    const lxhAll = renderXahauDefiHtml(snap(), ui('lending', 'lxh'));
    const lxh = lxhAll.slice(lxhAll.indexOf('data-xdefi-pos-yield="lxh"'), lxhAll.indexOf('</div><form', lxhAll.indexOf('data-xdefi-pos-yield="lxh"')));
    assert.match(lxh, /Supply APR<\/span><strong>0\.0000\d+%/);
    const evr = renderXahauDefiHtml(snap(), ui('lending', 'lev'));
    assert.match(evr, /Supply APR<\/span><strong>0\.00%<\/strong>/);
    const acct = renderXahauDefiPortfolioHtml(snap(), false, { status: 'loading' });

    assert.match(acct, /Supply APR 0\.0000\d+%/);
  });

  it('profit rows carry the larger profit styling classes', async () => {
    await useLang('en');
    const html = renderXahauDefiHtml(snap(), ui('lending', 'lxh'));
    assert.match(html, /xdefi-yield-row xdefi-pos-apr/);
    assert.equal((html.match(/xdefi-yield-row xdefi-pos-profit/g) ?? []).length >= 3, true);
    const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
    assert.match(css, /\.xdefi-pos-yield \.xdefi-yield-row\.xdefi-pos-profit strong,[\s\S]*?color: var\(--up\)/);
    assert.match(css, /\.xdefi-acct-yield \{[^}]*font-size: 16px/);
  });

  it('the near-zero sentence is gone from every language pack', () => {
    const dir = new URL('../src/i18n/packs/', import.meta.url);
    for (const f of readdirSync(dir)) {
      const txt = readFileSync(new URL(f, dir), 'utf8');
      assert.doesNotMatch(txt, /posNearZero|almost nobody is borrowing|bliska zera/, f);
    }
  });
});
