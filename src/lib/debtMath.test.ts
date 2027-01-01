import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  analyzeDebt,
  getEffectiveAprPct,
  getEffectiveMonthlyRate,
  solveMonthlyIrr,
  calculateFlatLoan,
  calculateRuleOf78,
  compareConsolidation,
  migrateLegacyBackup,
  simulatePayoffStrategy,
  type DebtItem,
} from './debtMath.ts';
import { loadPlanner, savePlanner } from './storage.ts';

describe('HK Debt Math — 6 Real HK Forum Fixtures', () => {
  it('Fixture 1: LIHKG Tax Loan (P=150,000, flat=0.14%/mo, N=24)', () => {
    const res = calculateFlatLoan(150_000, 0.14, 24);
    assert.equal(Math.round(res.baseMonthlyPayment), 6_460);
    assert.ok(Math.abs(res.baseEffectiveAprPct - 3.24) < 0.05, `got ${res.baseEffectiveAprPct}`);
    assert.ok(Math.abs(res.baseNominalAprPct - 3.19) < 0.05, `got ${res.baseNominalAprPct}`);
    assert.ok(Math.abs(res.flatTimes12Pct - 1.68) < 1e-6);
  });

  it('Fixture 2: LIHKG P-Loan (P=275,000, flat=0.45%/mo, N=60)', () => {
    const res = calculateFlatLoan(275_000, 0.45, 60);
    assert.ok(Math.abs(res.baseMonthlyPayment - 5_820.83) < 0.02, `got ${res.baseMonthlyPayment}`);
    assert.ok(Math.abs(res.totalRepayment - 349_250) < 1, `got ${res.totalRepayment}`);
    assert.ok(Math.abs(res.baseEffectiveAprPct - 10.29) < 0.05, `got ${res.baseEffectiveAprPct}`);
  });

  it('Fixture 3: LIHKG Balance Transfer (P=502,326, flat=1.0%/mo, N=72)', () => {
    const res = calculateFlatLoan(502_326, 1.0, 72);
    assert.ok(Math.abs(res.baseMonthlyPayment - 12_000) < 0.5, `got ${res.baseMonthlyPayment}`);
    assert.ok(Math.abs(res.baseEffectiveAprPct - 21.8) < 0.15, `got ${res.baseEffectiveAprPct}`);
  });

  it('Fixture 4: Discuss.com.hk Consolidation (P=110,000, flat=0.85%/mo, N=72 + 1.1% annual fee)', () => {
    const res = calculateFlatLoan(110_000, 0.85, 72, 1.1);
    assert.ok(Math.abs(res.baseMonthlyPayment - 2_462.78) < 0.02, `got ${res.baseMonthlyPayment}`);
    assert.ok(Math.abs(res.totalMonthlyPayment - 2_563.61) < 0.02, `got ${res.totalMonthlyPayment}`);
    assert.ok(Math.abs(res.baseEffectiveAprPct - 18.7) < 0.2, `got ${res.baseEffectiveAprPct}`);
    assert.ok(res.withFeeEffectiveAprPct > res.baseEffectiveAprPct);
  });

  it('Fixture 5: LIHKG Credit Card Min Pay (P=10,000, monthlyRate=2.625%, ~36.5% eff APR)', () => {
    const card: DebtItem = {
      id: 'hk-card',
      name: 'Credit Card Min Pay',
      model: 'credit_card_minpay',
      principal: 10_000,
      ratePct: 2.625,
      rateInputMode: 'monthly',
      minPayPrincipalPct: 1,
      minPayFloor: 50,
      active: true,
    };
    const res = analyzeDebt(card);
    assert.ok(Math.abs((res.effectiveAprPct ?? 0) - 36.46) < 0.1, `got ${res.effectiveAprPct}`);
    // First month: interest = 262.50, principal = 100 -> ~72.4% goes to interest
    assert.ok(res.firstMonthInterestSharePct > 70, `got ${res.firstMonthInterestSharePct}%`);
    // Takes > 20 years (240+ months) with 1% + interest & HK$50 floor
    assert.ok(res.payoffMonths === null || res.payoffMonths >= 240, `got ${res.payoffMonths}`);
    assert.equal(res.isMinPayTrap, true);
  });

  it('Fixture 6: LIHKG Interest-Only 財仔 (P=30,000, 58% simple p.a. = 1,450/mo, paying 1,500/mo vs extra)', () => {
    const loanSlow: DebtItem = {
      id: 'fz-slow',
      name: 'Finance Co 1,500/mo',
      model: 'interest_only',
      principal: 30_000,
      ratePct: 58,
      monthlyPayment: 1_500,
      active: true,
    };
    const resSlow = analyzeDebt(loanSlow);
    assert.ok(Math.abs(resSlow.firstMonthInterest - 1_450) < 0.01);
    assert.ok(Math.abs(resSlow.firstMonthPrincipal - 50) < 0.01);
    assert.ok((resSlow.payoffMonths ?? 0) > 60, `got ${resSlow.payoffMonths}`);
    assert.ok(resSlow.totalInterest > 60_000, `got ${resSlow.totalInterest}`);

    // Paying interest-only (1,450/mo) -> zero principal reduction warning
    const loanInterestOnly: DebtItem = {
      ...loanSlow,
      id: 'fz-io',
      monthlyPayment: 1_450,
    };
    const resIo = analyzeDebt(loanInterestOnly);
    assert.equal(resIo.isZeroPrincipalReduction, true);
    assert.equal(resIo.payoffMonths, null);

    // Extra principal (+500/mo => 2,000/mo) cuts payoff drastically
    const loanFast: DebtItem = {
      ...loanSlow,
      id: 'fz-fast',
      monthlyPayment: 2_000,
    };
    const resFast = analyzeDebt(loanFast);
    assert.ok((resFast.payoffMonths ?? 999) < (resSlow.payoffMonths ?? 0) / 2);
    assert.ok(resFast.totalInterest < resSlow.totalInterest / 2);
  });
});

describe('Rule of 78, Missing Rates, Avalanche vs Snowball & Legacy Migration', () => {
  it('Rule of 78 remaining principal estimator', () => {
    const r0 = calculateRuleOf78(150_000, 0.14, 24, 0);
    assert.ok(Math.abs(r0.remainingPrincipal - 150_000) < 0.01);

    const rMid = calculateRuleOf78(150_000, 0.14, 24, 12);
    // Under Rule of 78, more than 50% of interest is already front-loaded in first 12 months
    assert.ok(rMid.earnedInterest > rMid.totalInterest * 0.7);
    assert.ok(rMid.remainingPrincipal > 75_000);

    const rEnd = calculateRuleOf78(150_000, 0.14, 24, 24);
    assert.equal(rEnd.remainingPrincipal, 0);
  });

  it('Never silently treats missing rate as 0% in Avalanche vs Snowball', () => {
    const debts: DebtItem[] = [
      {
        id: 'd1',
        name: 'Small High-APR Card',
        model: 'credit_card_minpay',
        principal: 15_000,
        ratePct: 2.625,
        rateInputMode: 'monthly',
        minPayPrincipalPct: 1,
        minPayFloor: 200,
        active: true,
      },
      {
        id: 'd2',
        name: 'Larger Low-APR Loan',
        model: 'apr',
        principal: 80_000,
        ratePct: 8,
        monthlyPayment: 2_000,
        active: true,
      },
      {
        id: 'd-missing',
        name: 'Unknown Rate Debt',
        model: 'apr',
        principal: 25_000,
        rateUnknown: true,
        ratePct: null,
        active: true,
      },
    ];

    const avalanche = simulatePayoffStrategy(debts, 1_500, 'avalanche');
    const snowball = simulatePayoffStrategy(debts, 1_500, 'snowball');
    assert.deepEqual(avalanche.excludedMissingRateIds, ['d-missing']);
    assert.deepEqual(snowball.excludedMissingRateIds, ['d-missing']);
    assert.equal(avalanche.payoffOrder[0], 'd1');
    assert.ok(avalanche.totalInterest <= snowball.totalInterest);
  });

  it('Consolidation comparison calculates savings vs current debts', () => {
    const debts: DebtItem[] = [
      {
        id: 'c1',
        name: 'Card A',
        model: 'credit_card_minpay',
        principal: 110_000,
        ratePct: 2.625,
        rateInputMode: 'monthly',
        minPayPrincipalPct: 1,
        minPayFloor: 200,
        active: true,
      },
    ];
    const cmp = compareConsolidation(debts, ['c1'], {
      model: 'flat',
      ratePct: 0.45,
      termMonths: 48,
      annualFeePct: 0,
    });
    assert.ok(cmp !== null);
    assert.equal(cmp.status, 'comparable');
    assert.ok(cmp.netInterestSavings > 0);
    assert.ok(cmp.newEffectiveAprPct < 15);
  });

  it('Migrates legacy pfd-debt-planner-v1 backup JSON', () => {
    const legacy = {
      cur: 'HKD',
      income: 28000,
      fixed: 12000,
      extra: 2500,
      debts: [
        { id: '1', name: 'HSBC Card', bal: 40000, apr: 34.5, minPay: 1400, type: 'card' },
        { id: '2', name: 'Tax Loan', principal: 100000, rate: 0.14, months: 24, type: 'flat' },
      ],
      paid: ['2'],
    };
    const migrated = migrateLegacyBackup(legacy);
    assert.ok(migrated !== null);
    assert.equal(migrated.currency, 'HKD');
    assert.equal(migrated.monthlyIncome, 28000);
    assert.equal(migrated.extraBudget, 2500);
    assert.equal(migrated.debts.length, 2);
    assert.equal(migrated.debts[0].model, 'credit_card_minpay');
    assert.equal(migrated.debts[0].active, true);
    assert.equal(migrated.debts[1].model, 'flat');
    assert.equal(migrated.debts[1].active, false);
  });
});

const loan: DebtItem = {
  id: 'x', name: 'Loan', active: true, model: 'apr', principal: 12_000,
  ratePct: 12, rateUnit: 'nominal_apr', termMonths: 12,
};
const backup = {
  currency: 'HKD', monthlyIncome: 20000, fixedExpenses: 10000, extraBudget: 0, debts: [loan],
};
const near = (actual: number, expected: number, tolerance = 0.005) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `got ${actual}, expected ${expected}`);

describe('Rate units, repayment rules and strategy priority', () => {
  it('keeps a legacy card APR annual and unconfirmed through export and restore', () => {
    const old = { cur: 'HKD', debts: [{ id: '1', bal: 40000, apr: 34.5, minPay: 1400, type: 'card' }] };
    const state = migrateLegacyBackup(old)!;
    const card = state.debts[0];
    assert.equal(card.ratePct, 34.5);
    assert.equal(card.rateUnit, 'nominal_apr');
    assert.equal(card.rateUnitNeedsConfirm, true);
    assert.equal(card.monthlyPayment, 1400);
    near(analyzeDebt(card).firstMonthPayment, 1550);
    near(analyzeDebt(card).effectiveAprPct!, 100 * (1.02875 ** 12 - 1));
    assert.deepEqual(migrateLegacyBackup(JSON.parse(JSON.stringify(state))), state);
  });

  it('preserves known monthly sources, flags ambiguous annual sources and respects confirmed units', () => {
    const restore = (d: Partial<DebtItem>) =>
      migrateLegacyBackup({ ...backup, debts: [{ ...loan, rateUnit: undefined, ...d }] })!.debts[0];
    assert.equal(restore({ model: 'credit_card_minpay', rateInputMode: 'monthly' }).rateUnit, 'monthly');
    assert.equal(restore({ model: 'credit_card_minpay', ratePct: 2.625 }).rateUnit, 'monthly');
    assert.equal(restore({ model: 'credit_card_minpay', ratePct: 2.625 }).rateUnitNeedsConfirm, undefined);
    assert.equal(restore({ model: 'credit_card_minpay', rateInputMode: 'annual', ratePct: 34.5 }).rateUnit, 'nominal_apr');
    assert.equal(restore({ model: 'credit_card_minpay', rateInputMode: 'annual', ratePct: 34.5 }).rateUnitNeedsConfirm, true);
    // Leftover rateInputMode from previous editor switches must not corrupt apr/interest_only/flat restores
    const aprLeftover = restore({ model: 'apr', rateInputMode: 'monthly', ratePct: 12 });
    assert.equal(aprLeftover.rateUnit, 'nominal_apr');
    assert.equal(aprLeftover.rateUnitNeedsConfirm, true);
    const ioLeftover = restore({ model: 'interest_only', rateInputMode: 'monthly', ratePct: 12 });
    assert.equal(ioLeftover.rateUnit, 'nominal_apr');
    assert.equal(ioLeftover.rateUnitNeedsConfirm, true);
    const flatLeftover = restore({ model: 'flat', rateInputMode: 'annual', ratePct: 0.5, termMonths: undefined });
    assert.equal(flatLeftover.rateUnit, 'monthly');
    assert.equal(flatLeftover.termMonths, 12);
    // Zero-principal flat debt with a known rate must not look rateMissing
    const zeroFlatDebt: DebtItem = { ...loan, model: 'flat', rateUnit: 'monthly', principal: 0, ratePct: 0.5, termMonths: 12 };
    const zeroFlat = analyzeDebt(zeroFlatDebt);
    assert.equal(zeroFlat.rateMissing, false);
    assert.ok(getEffectiveAprPct(zeroFlatDebt)! > 10);
    assert.equal(restore({ rateInputMode: 'annual' }).rateUnitNeedsConfirm, true);
    assert.equal(restore({}).rateUnitNeedsConfirm, true);
    assert.equal(restore({ rateUnit: 'effective_apr' }).rateUnitNeedsConfirm, undefined);
    near(getEffectiveMonthlyRate(loan)!, 0.01, 1e-12);
    near(analyzeDebt(loan).effectiveAprPct!, 12.6825, 0.0001);
    near(getEffectiveMonthlyRate({ ...loan, rateUnit: 'monthly' })!, 0.12, 1e-12);
    near(getEffectiveMonthlyRate({ ...loan, rateUnit: 'effective_apr' })!, 1.12 ** (1 / 12) - 1, 1e-12);
  });

  it('shares a card floor, respects overrides and caps the final payment', () => {
    const card: DebtItem = { ...loan, model: 'credit_card_minpay', principal: 1000, rateUnit: 'monthly', ratePct: 2.625 };
    assert.equal(analyzeDebt(card).firstMonthPayment, 50);
    assert.equal(analyzeDebt({ ...card, minPayFloor: 200 }).firstMonthPayment, 200);
    near(analyzeDebt({ ...card, principal: 20 }).firstMonthPayment, 20.525);
  });

  it('shows a cleared balance as paid immediately and retains its quoted APR', () => {
    for (const debt of [loan, { ...loan, model: 'flat' as const, ratePct: 0.45, rateUnit: 'monthly' as const }]) {
      const result = analyzeDebt({ ...debt, principal: 0 });
      assert.equal(result.payoffMonths, 0);
      assert.deepEqual(result.schedule, []);
      near(result.effectiveAprPct!, getEffectiveAprPct(debt)!);
      assert.equal(result.isZeroPrincipalReduction, false);
    }
  });

  for (const ratePct of [0, 12]) {
    it(`amortizes a ${ratePct}% nominal loan over exactly 12 months in all three paths`, () => {
      const debt = { ...loan, ratePct, monthlyPayment: 0 };
      const a = analyzeDebt(debt);
      assert.equal(a.payoffMonths, 12);
      for (const row of a.schedule) near(row.payment, ratePct ? 1066.18546 : 1000);
      near(a.totalInterest, ratePct ? 794.23 : 0);
      near(a.schedule.at(-1)!.endingBalance, 0, 1e-8);
      for (const strategy of ['avalanche', 'snowball'] as const) {
        const result = simulatePayoffStrategy([debt], 0, strategy);
        assert.equal(result.payoffMonths, 12);
        near(result.totalInterest, a.totalInterest);
        near(result.totalPaid, a.totalPaid);
      }
    });
  }

  it('clears long fixed terms at maturity without compounding rounding errors', () => {
    for (const debt of [
      { ...loan, termMonths: 600, ratePct: 24 },
      { ...loan, termMonths: 600, ratePct: 5, model: 'flat' as const, rateUnit: 'monthly' as const },
    ]) {
      const a = analyzeDebt(debt);
      const strategy = simulatePayoffStrategy([debt], 0, 'avalanche');
      assert.equal(a.payoffMonths, 600);
      assert.equal(a.isZeroPrincipalReduction, false);
      assert.equal(strategy.payoffMonths, a.payoffMonths);
      near(a.schedule.at(-1)!.payment, a.firstMonthPayment);
      near(strategy.totalInterest, a.totalInterest);
      near(strategy.totalPaid, debt.principal + a.totalInterest);
    }
  });

  it('preserves maturity when switching to the same custom payment without forgiving a shortfall', () => {
    for (const [termMonths, ratePct] of [[360, 3], [600, 4.5], [600, 69], [600, 72]]) {
      const fixed = analyzeDebt({ ...loan, principal: 1_000_000, termMonths, ratePct });
      const custom = { ...loan, principal: 1_000_000, ratePct, termMonths: undefined, monthlyPayment: fixed.firstMonthPayment };
      const result = analyzeDebt(custom);
      assert.equal(result.payoffMonths, termMonths);
      assert.equal(result.schedule.at(-1)!.endingBalance, 0);
      near(result.totalInterest, fixed.totalInterest);
      for (const strategy of ['avalanche', 'snowball'] as const) {
        assert.equal(simulatePayoffStrategy([custom], 0, strategy).payoffMonths, termMonths);
      }
      const short = analyzeDebt({ ...custom, monthlyPayment: custom.monthlyPayment - 0.01 });
      assert.ok(short.schedule[termMonths - 1].endingBalance > 0);
    }
  });

  it('keeps the copied term when different maturities round to the same payment', () => {
    const debt = { ...loan, principal: 1_000_000, ratePct: 84, termMonths: 550 };
    const fixed = analyzeDebt(debt);
    assert.equal(fixed.firstMonthPayment, analyzeDebt({ ...debt, termMonths: 600 }).firstMonthPayment);
    const copied = { ...debt, monthlyPayment: fixed.firstMonthPayment };
    const restored = migrateLegacyBackup({ ...backup, debts: [copied] })!.debts[0];
    assert.deepEqual(analyzeDebt(restored).schedule, fixed.schedule);
    for (const strategy of ['avalanche', 'snowball'] as const) {
      assert.equal(simulatePayoffStrategy([restored], 0, strategy).payoffMonths, debt.termMonths);
    }
    assert.equal(analyzeDebt({ ...copied, monthlyPayment: copied.monthlyPayment - 0.01 }).payoffMonths, null);
  });

  it('distinguishes a copied long instalment from interest alone without a term hint', () => {
    for (const [principal, ratePct] of [[1_000_000, 78], [1_000_000, 84], [19_982, 84], [12_000, 87], [12_000, 96]]) {
      const debt = { ...loan, principal, ratePct, termMonths: 600 };
      const fixed = analyzeDebt(debt);
      const custom = { ...debt, termMonths: undefined, monthlyPayment: fixed.firstMonthPayment };
      const restored = migrateLegacyBackup({ ...backup, debts: [custom] })!.debts[0];
      assert.equal(analyzeDebt(restored).payoffMonths, 600);
      assert.deepEqual(analyzeDebt(restored).schedule, fixed.schedule);
      const interest = { ...custom, monthlyPayment: principal * ratePct / 1200 };
      assert.equal(analyzeDebt(interest).payoffMonths, null);
      for (const strategy of ['avalanche', 'snowball'] as const) {
        assert.equal(simulatePayoffStrategy([restored], 0, strategy).payoffMonths, 600);
        assert.equal(simulatePayoffStrategy([interest], 0, strategy).payoffMonths, null);
      }
    }
  });

  it('recovers an old limiting instalment above interest and respects an older explicit term', () => {
    const debt = { ...loan, principal: 1_000_000, ratePct: 78, termMonths: undefined };
    const rate = getEffectiveMonthlyRate(debt)!;
    const monthlyPayment = debt.principal / (1 / rate);
    assert.equal(analyzeDebt({ ...debt, monthlyPayment }).payoffMonths, 600);
    assert.equal(analyzeDebt({ ...debt, termMonths: 550, ratePct: 84, monthlyPayment: 70_000 }).payoffMonths, 550);
  });

  it('keeps an exact interest payment from compounding rounding errors into a payoff', () => {
    const debt = { ...loan, principal: 19_982, ratePct: 84, monthlyPayment: 1398.74 };
    const result = analyzeDebt(debt);
    assert.equal(result.payoffMonths, null);
    near(result.schedule.at(-1)!.endingBalance, debt.principal);
    assert.equal(simulatePayoffStrategy([debt], 0, 'snowball').payoffMonths, null);
  });

  it('keeps growing schedules finite and unpaid if compounding exceeds the numeric range', () => {
    const debt = { ...loan, rateUnit: 'monthly' as const, ratePct: 250, monthlyPayment: 100 };
    const result = analyzeDebt(debt);
    assert.equal(result.payoffMonths, null);
    assert.ok(Number.isFinite(result.totalInterest));
    assert.ok(result.schedule.every((row) => Number.isFinite(row.endingBalance)));
    const strategy = simulatePayoffStrategy([debt], 0, 'avalanche');
    assert.equal(strategy.payoffMonths, null);
    assert.ok(Number.isFinite(strategy.totalInterest));
    assert.ok(strategy.monthlyTotals.every((row) => Number.isFinite(row.totalBalance)));
  });

  it('gives custom payments priority without silently adding a term for zero', () => {
    assert.equal(analyzeDebt({ ...loan, ratePct: 0, monthlyPayment: 2000 }).payoffMonths, 6);
    const unpaid = analyzeDebt({ ...loan, monthlyPayment: 0, termMonths: undefined });
    assert.equal(unpaid.firstMonthPayment, 0);
    assert.equal(unpaid.payoffMonths, null);
    assert.equal(unpaid.isNegativeAmortization, true);
  });

  it('rolls over leftover cash in the same month and spends only the outstanding balance', () => {
    const small = { ...loan, principal: 120, monthlyPayment: 100, ratePct: 0 };
    const large = { ...small, id: 'y', principal: 500 };
    for (const strategy of ['avalanche', 'snowball'] as const) {
      const result = simulatePayoffStrategy([large, small], 80, strategy);
      assert.deepEqual(result.monthlyTotals.map((m) => m.totalBalance), [340, 60, 0]);
      assert.equal(result.totalPaid, 620);
    }
  });

  it('starts a one-month payoff chart at the total included in each strategy', () => {
    const debts = [loan, { ...loan, id: 'off', active: false }, { ...loan, id: 'missing', ratePct: null }];
    for (const strategy of ['avalanche', 'snowball'] as const) {
      const result = simulatePayoffStrategy(debts, 15_000, strategy);
      assert.equal(result.initialBalance, loan.principal);
      assert.equal(result.payoffMonths, 1);
      assert.equal(result.monthlyTotals[0].totalBalance, 0);
    }
  });

  it('breaks ties by smaller initial principal or higher effective rate respectively', () => {
    const first = { ...loan, principal: 500, monthlyPayment: 100 };
    const second = { ...first, id: 'y' };
    assert.equal(simulatePayoffStrategy([first, { ...second, principal: 450 }], 450, 'avalanche').payoffOrder[0], 'y');
    assert.equal(simulatePayoffStrategy([first, { ...second, ratePct: 24 }], 450, 'snowball').payoffOrder[0], 'y');
    const unknown = { ...second, ratePct: null };
    assert.deepEqual(simulatePayoffStrategy([unknown], 0, 'snowball').excludedMissingRateIds, ['y']);
    assert.equal(simulatePayoffStrategy([{ ...first, monthlyPayment: 1 }], 0, 'snowball').payoffMonths, null);
  });
});

describe('Transfer cash flows and non-comparable baselines', () => {
  const input = { model: 'apr', termMonths: 12, ratePct: 0, oneTimeFee: 1200 } as const;
  it('does not report a cost or savings from floating-point residue', () => {
    const debt = { ...loan, principal: 30_000, ratePct: 0 };
    for (const termMonths of [7, 11]) {
      const result = compareConsolidation([debt], ['x'], { model: 'apr', termMonths, ratePct: 0 })!;
      assert.equal(result.newTotalInterestAndFees, 0);
      assert.equal(result.netInterestSavings, 0);
    }
    const same = compareConsolidation([{ ...debt, ratePct: 12 }], ['x'], {
      model: 'apr', termMonths: 12, ratePct: 12,
    })!;
    assert.equal(same.netInterestSavings, 0);
    assert.equal(same.monthlyCashflowDiff, 0);
    const cent = compareConsolidation([debt], ['x'], { ...input, oneTimeFee: 0.01 })!;
    near(cent.netInterestSavings!, -0.01);
  });
  for (const model of ['flat', 'apr'] as const) {
    it(`counts financed and upfront fees once for ${model}`, () => {
      const result = compareConsolidation([loan], ['x'], { ...input, model })!;
      assert.equal(result.status, 'comparable');
      near(result.newMonthlyPayment, 1100);
      near(result.newTotalInterestAndFees, 1200);
      near(result.newEffectiveAprPct, 19.53);
      const upfront = compareConsolidation([loan], ['x'], { ...input, model, feeTiming: 'upfront', annualFeePct: 1 })!;
      near(upfront.newMonthlyPayment, 1010);
      near(upfront.newTotalInterestAndFees, 1320);
      const r = upfront.newNominalAprPct / 1200;
      near(1010 * (1 - (1 + r) ** -12) / r, 10800);
    });
  }
  it('does not invent savings for interest-only, growing, capped or missing-rate debts', () => {
    for (const debt of [
      { ...loan, model: 'interest_only' as const, monthlyPayment: 120 },
      { ...loan, monthlyPayment: 90 },
      { ...loan, ratePct: 0, monthlyPayment: 10 },
      { ...loan, ratePct: null },
      { ...loan, rateUnknown: true },
    ]) {
      const cmp = compareConsolidation([debt, { ...loan, id: 'y' }], ['x', 'y'], input)!;
      assert.equal(cmp.status, 'not_comparable');
      assert.equal(cmp.netInterestSavings, null);
      assert.equal(cmp.currentTotalInterest, null);
    }
    assert.equal(compareConsolidation([loan], [], input), null);
  });
});

describe('Restore validation, IRR and settlement boundaries', () => {
  it('skips empty legacy rate fields while preserving an explicit zero APR', () => {
    const state = migrateLegacyBackup({ cur: 'HKD', debts: [
      { type: 'flat', bal: 50_000, apr: '', rate: '', flatRate: '0.14' },
      { type: 'card', bal: 20_000, apr: '', rate: '2.625' },
      { type: 'card', bal: 20_000, apr: 0, rate: '2.625' },
    ] })!;
    assert.deepEqual(state.debts.map((d) => [d.ratePct, d.rateUnit]), [
      [0.14, 'monthly'], [2.625, 'monthly'], [0, 'nominal_apr'],
    ]);
    assert.deepEqual(simulatePayoffStrategy(state.debts, 0, 'avalanche').excludedMissingRateIds, []);
    assert.deepEqual(migrateLegacyBackup(JSON.parse(JSON.stringify(state))), state);
  });

  it('rejects unsupported or malformed backups and duplicate keys', () => {
    for (const raw of [
      null, { debts: [] }, { ...backup, version: 99 }, { ...backup, monthlyIncome: 'bad' },
      { ...backup, debts: [loan, loan] }, { ...backup, debts: [null] },
      { cur: 'HKD', debts: [{ id: 1, bal: 12 }, { id: '1', bal: 14 }] },
      { cur: 'HKD', debts: [{ bal: 12, type: 'unrecognized' }] },
      { cur: 'HKD', debts: [{ bal: 12, apr: 34.5, type: 'flat', months: 12 }] },
      ...[{ id: '' }, { principal: Infinity }, { ratePct: -1 }, { model: 'unknown' },
        { rateUnit: 'daily' }, { rateInputMode: 'daily' }, { rateUnitNeedsConfirm: 'no' },
        { model: 'flat', rateUnit: 'effective_apr' }].map((patch) =>
          ({ ...backup, debts: [{ ...loan, ...patch }] })),
    ]) assert.equal(migrateLegacyBackup(raw), null, JSON.stringify(raw));
  });

  it('validates term bounds before allocating schedules on both import paths and direct calls', () => {
    const flat = { ...loan, model: 'flat' as const, rateUnit: 'monthly' as const, ratePct: 0 };
    for (const termMonths of [0, -1, 1.5, 601, 1e9, Infinity]) {
      assert.equal(migrateLegacyBackup({ ...backup, debts: [{ ...flat, termMonths }] }), null);
      assert.equal(migrateLegacyBackup({ cur: 'HKD', debts: [{ bal: 5, type: 'flat', months: termMonths }] }), null);
      assert.throws(() => analyzeDebt({ ...flat, termMonths }), RangeError);
    }
    assert.equal(analyzeDebt({ ...flat, termMonths: 600 }).schedule.length, 600);
  });

  it('solves high and zero rates and rejects non-finite or impossible annuities', () => {
    near(solveMonthlyIrr(1, 201, 1), 200, 1e-9);
    assert.equal(solveMonthlyIrr(12000, 1000, 12), 0);
    for (const args of [[12000, 999, 12], [0, 2, 1], [1, 0, 1], [1, 201, 1.2],
      [Infinity, 2, 1], [1, NaN, 1], [1, 1, Infinity], [Number.MIN_VALUE, Number.MAX_VALUE, 1]]) {
      assert.ok(Number.isNaN(solveMonthlyIrr(args[0], args[1], args[2])));
    }
  });

  it('preserves Rule of 78 at inception, halfway and maturity', () => {
    const remaining = (paid: number) => calculateRuleOf78(12000, 1, 12, paid).remainingPrincipal;
    near(remaining(0), 12000);
    near(remaining(6), 6332.31);
    near(remaining(12), 0);
  });
});

describe('Local planner persistence', () => {
  it('protects corrupt, unknown and inaccessible records through subsequent edits', () => {
    for (const read of [
      () => '', () => '{', () => JSON.stringify({ ...backup, version: 99 }),
      () => { throw new Error('denied'); },
    ]) {
      const initial = loadPlanner(read);
      assert.equal(initial.state, null);
      let writes = 0;
      assert.equal(savePlanner(backup, initial.protected, () => { writes++; }), 'protected');
      assert.equal(writes, 0);
    }
  });

  it('reports write failures and round-trips a confirmed, versioned backup', () => {
    assert.equal(savePlanner(backup, false, () => { throw new Error('quota'); }), 'failed');
    let raw: string | null = null;
    const read = () => raw;
    assert.equal(loadPlanner(read).protected, false);
    assert.equal(savePlanner(backup, false, (value) => { raw = value; }), 'saved');
    assert.deepEqual(loadPlanner(read), { state: backup, protected: false });
  });
});
