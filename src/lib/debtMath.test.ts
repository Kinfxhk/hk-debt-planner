import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  analyzeDebt,
  calculateFlatLoan,
  calculateRuleOf78,
  compareConsolidation,
  migrateLegacyBackup,
  simulatePayoffStrategy,
  type DebtItem,
} from './debtMath.ts';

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
