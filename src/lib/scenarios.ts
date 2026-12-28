import type { PlannerState } from './debtMath.ts';

export interface ScenarioPreset {
  id: string;
  titleZh: string;
  titleEn: string;
  tagZh: string;
  tagEn: string;
  state: PlannerState;
}

export const HK_SCENARIOS: ScenarioPreset[] = [
  {
    id: 'tax-vs-ploan',
    titleZh: '稅貸月平息 vs 銀行 P-Loan',
    titleEn: 'Tax Loan 0.14% vs P-Loan 0.45%',
    tagZh: '拆解平息陷阱',
    tagEn: 'Flat Rate Trap',
    state: {
      currency: 'HKD',
      monthlyIncome: 38000,
      fixedExpenses: 16000,
      extraBudget: 2000,
      debts: [
        {
          id: 'sc-tax',
          name: '銀行稅貸 (0.14% 月平息)',
          model: 'flat',
          rateUnit: 'monthly',
          principal: 150000,
          ratePct: 0.14,
          termMonths: 24,
          annualFeePct: 0,
          active: true,
        },
        {
          id: 'sc-ploan',
          name: '私人分期 P-Loan (0.45% 月平息)',
          model: 'flat',
          rateUnit: 'monthly',
          principal: 275000,
          ratePct: 0.45,
          termMonths: 60,
          annualFeePct: 0,
          active: true,
        },
      ],
    },
  },
  {
    id: 'card-minpay',
    titleZh: '信用卡 Min Pay 20 年陷阱',
    titleEn: 'Credit Card Min Pay Trap',
    tagZh: '實際年利率 36.5%',
    tagEn: '36.5% Eff APR',
    state: {
      currency: 'HKD',
      monthlyIncome: 24000,
      fixedExpenses: 12000,
      extraBudget: 1200,
      debts: [
        {
          id: 'sc-card1',
          name: '銀行信用卡 A (Min Pay)',
          model: 'credit_card_minpay',
          principal: 10000,
          ratePct: 2.625,
          rateUnit: 'monthly',
          minPayPrincipalPct: 1,
          minPayFloor: 50,
          active: true,
        },
        {
          id: 'sc-card2',
          name: '銀行信用卡 B',
          model: 'credit_card_minpay',
          principal: 45000,
          ratePct: 2.625,
          rateUnit: 'monthly',
          minPayPrincipalPct: 1,
          minPayFloor: 200,
          active: true,
        },
      ],
    },
  },
  {
    id: 'finance-avalanche',
    titleZh: '多條財仔 + 卡數（雪崩 vs 雪球）',
    titleEn: 'Finance Co 58% + Cards (Avalanche vs Snowball)',
    tagZh: '高息財仔優先',
    tagEn: '58% Simple Rate',
    state: {
      currency: 'HKD',
      monthlyIncome: 30000,
      fixedExpenses: 13000,
      extraBudget: 2500,
      debts: [
        {
          id: 'sc-fz',
          name: '財務公司（58% 年息只還少許本金）',
          model: 'interest_only',
          rateUnit: 'nominal_apr',
          principal: 30000,
          ratePct: 58,
          monthlyPayment: 1500,
          active: true,
        },
        {
          id: 'sc-card',
          name: '高息信用卡',
          model: 'credit_card_minpay',
          principal: 55000,
          ratePct: 2.625,
          rateUnit: 'monthly',
          minPayPrincipalPct: 1,
          minPayFloor: 200,
          active: true,
        },
        {
          id: 'sc-bt',
          name: '銀行結餘轉戶 (1.0% 月平息)',
          model: 'flat',
          rateUnit: 'monthly',
          principal: 120000,
          ratePct: 1.0,
          termMonths: 48,
          annualFeePct: 0,
          active: true,
        },
      ],
    },
  },
  {
    id: 'discuss-consolidation',
    titleZh: '討論區清數個案（含 1.1% 年費）',
    titleEn: 'HK Forum Consolidation (+1.1% Fee)',
    tagZh: '結餘轉戶對比',
    tagEn: 'Fee-Adjusted APR',
    state: {
      currency: 'HKD',
      monthlyIncome: 28000,
      fixedExpenses: 12000,
      extraBudget: 1000,
      debts: [
        {
          id: 'sc-con1',
          name: '清數貸款 (0.85% 月平息 + 1.1% 年費)',
          model: 'flat',
          rateUnit: 'monthly',
          principal: 110000,
          ratePct: 0.85,
          termMonths: 72,
          annualFeePct: 1.1,
          active: true,
        },
        {
          id: 'sc-con2',
          name: '餘下信用卡結欠',
          model: 'credit_card_minpay',
          principal: 18000,
          ratePct: 2.625,
          rateUnit: 'monthly',
          minPayPrincipalPct: 1,
          minPayFloor: 200,
          active: true,
        },
      ],
    },
  },
];
