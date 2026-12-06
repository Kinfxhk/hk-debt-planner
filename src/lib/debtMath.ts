export type DebtModel = 'apr' | 'flat' | 'credit_card_minpay' | 'interest_only';

export type RateInputMode = 'annual' | 'monthly';

export interface DebtItem {
  id: string;
  name: string;
  model: DebtModel;
  /** Current remaining principal (HKD) */
  principal: number;
  /** Whether the user has not yet entered / does not know the interest rate */
  rateUnknown?: boolean;
  /**
   * Rate percentage depending on model:
   * - apr: nominal annual APR % (e.g. 18.5)
   * - flat: monthly flat rate % (e.g. 0.14 for 0.14%/mo)
   * - credit_card_minpay: monthly rate % (if rateInputMode === 'monthly', e.g. 2.625) or effective/nominal annual %
   * - interest_only: simple annual rate % (e.g. 58 for 58% p.a.) or daily rate % if dailyRatePct is used
   */
  ratePct: number | null;
  /** For credit_card_minpay: whether ratePct is monthly (e.g. 2.625%) or annual */
  rateInputMode?: RateInputMode;
  /** For flat / apr fixed-term loans: total or remaining months */
  termMonths?: number;
  /** For flat loans: optional annual handling fee % on original principal (e.g. 1.1) */
  annualFeePct?: number;
  /** For apr / interest_only: user's planned monthly payment (HKD) */
  monthlyPayment?: number;
  /** For credit_card_minpay: % of principal included in min pay (default 1%) */
  minPayPrincipalPct?: number;
  /** For credit_card_minpay: minimum floor payment in HKD (default 50 or 200) */
  minPayFloor?: number;
  /** Whether this debt is active in calculations */
  active: boolean;
  /** Optional notes */
  note?: string;
}

export interface FlatLoanMetrics {
  principal: number;
  flatMonthlyRatePct: number;
  termMonths: number;
  annualFeePct: number;
  baseMonthlyPayment: number;
  monthlyFee: number;
  totalMonthlyPayment: number;
  totalRepayment: number;
  totalInterest: number;
  totalFees: number;
  flatTimes12Pct: number;
  /** Monthly IRR solved from P = PMT * (1 - (1+r)^-N)/r */
  baseMonthlyIrr: number;
  /** Nominal APR = 12 * r (%) */
  baseNominalAprPct: number;
  /** Effective APR = ((1+r)^12 - 1) (%) */
  baseEffectiveAprPct: number;
  /** Effective APR including annual fee (%) */
  withFeeEffectiveAprPct: number;
  withFeeNominalAprPct: number;
}

export interface RuleOf78Result {
  monthsPaid: number;
  remainingMonths: number;
  totalMonths: number;
  totalInterest: number;
  earnedInterest: number;
  unearnedInterest: number;
  remainingPrincipal: number;
  remainingPaymentsTotal: number;
}

export interface SingleDebtSchedulePoint {
  month: number;
  payment: number;
  interest: number;
  principalPaid: number;
  endingBalance: number;
}

export interface SingleDebtAnalysis {
  debtId: string;
  rateMissing: boolean;
  effectiveAprPct: number | null;
  nominalAprPct: number | null;
  monthlyRatePct: number | null;
  firstMonthPayment: number;
  firstMonthInterest: number;
  firstMonthPrincipal: number;
  firstMonthInterestSharePct: number;
  payoffMonths: number | null; // null means never pays off within cap
  totalInterest: number;
  totalPaid: number;
  isMinPayTrap: boolean;
  isZeroPrincipalReduction: boolean;
  isNegativeAmortization: boolean;
  flatMetrics?: FlatLoanMetrics;
  schedule: SingleDebtSchedulePoint[];
}

export interface StrategyResult {
  strategy: 'avalanche' | 'snowball';
  payoffOrder: string[];
  payoffMonths: number | null;
  totalInterest: number;
  totalPaid: number;
  monthlyTotals: Array<{ month: number; totalBalance: number; totalInterest: number }>;
  excludedMissingRateIds: string[];
}

export interface ConsolidationInput {
  model: 'flat' | 'apr';
  ratePct: number;
  termMonths: number;
  annualFeePct?: number;
  oneTimeFee?: number;
}

export interface ConsolidationComparison {
  selectedPrincipal: number;
  currentMonthlyPayment: number;
  currentTotalInterest: number;
  currentPayoffMonths: number | null;
  newMonthlyPayment: number;
  newTotalInterestAndFees: number;
  newEffectiveAprPct: number;
  newNominalAprPct: number;
  monthlyCashflowDiff: number; // positive = saves monthly cashflow
  netInterestSavings: number; // positive = saves total interest+fees
}

const MAX_SIM_MONTHS = 600; // 50 years cap

/**
 * Solve monthly IRR `r` for an annuity:
 * P = PMT * (1 - (1 + r)^(-N)) / r
 * Uses guaranteed-convergent bisection followed by Newton-Raphson refinement.
 */
export function solveMonthlyIrr(principal: number, monthlyPayment: number, termMonths: number): number {
  if (principal <= 0 || monthlyPayment <= 0 || termMonths <= 0) return 0;
  const minPayment = principal / termMonths;
  if (monthlyPayment <= minPayment + 1e-9) return 0;

  const pvAtRate = (r: number): number => {
    if (r <= 1e-12) return monthlyPayment * termMonths;
    return monthlyPayment * ((1 - Math.pow(1 + r, -termMonths)) / r);
  };

  let low = 1e-9;
  let high = 5.0; // 500% per month upper bound
  while (pvAtRate(high) > principal && high < 100) {
    high *= 2;
  }

  for (let i = 0; i < 80; i++) {
    const mid = (low + high) / 2;
    const pv = pvAtRate(mid);
    if (pv > principal) {
      low = mid;
    } else {
      high = mid;
    }
    if (Math.abs(pv - principal) < 1e-10) {
      return mid;
    }
  }
  return (low + high) / 2;
}

/**
 * Compute Hong Kong Flat-Rate Loan metrics & true IRR-based APR.
 * Formula: PMT = P / N + P * flatMonthlyRate + monthlyFee
 */
export function calculateFlatLoan(
  principal: number,
  flatMonthlyRatePct: number,
  termMonths: number,
  annualFeePct = 0,
): FlatLoanMetrics {
  const N = Math.max(1, Math.round(termMonths));
  const flatRate = flatMonthlyRatePct / 100;
  const baseMonthlyPayment = principal / N + principal * flatRate;
  const monthlyFee = (principal * (annualFeePct / 100)) / 12;
  const totalMonthlyPayment = baseMonthlyPayment + monthlyFee;

  const totalInterest = principal * flatRate * N;
  const totalFees = monthlyFee * N;
  const totalRepayment = principal + totalInterest + totalFees;

  const baseMonthlyIrr = solveMonthlyIrr(principal, baseMonthlyPayment, N);
  const withFeeMonthlyIrr =
    monthlyFee > 0 ? solveMonthlyIrr(principal, totalMonthlyPayment, N) : baseMonthlyIrr;

  return {
    principal,
    flatMonthlyRatePct,
    termMonths: N,
    annualFeePct,
    baseMonthlyPayment,
    monthlyFee,
    totalMonthlyPayment,
    totalRepayment,
    totalInterest,
    totalFees,
    flatTimes12Pct: flatMonthlyRatePct * 12,
    baseMonthlyIrr,
    baseNominalAprPct: baseMonthlyIrr * 12 * 100,
    baseEffectiveAprPct: (Math.pow(1 + baseMonthlyIrr, 12) - 1) * 100,
    withFeeNominalAprPct: withFeeMonthlyIrr * 12 * 100,
    withFeeEffectiveAprPct: (Math.pow(1 + withFeeMonthlyIrr, 12) - 1) * 100,
  };
}

/**
 * Rule of 78 (78 法則) early-settlement remaining principal estimator for flat-rate loans.
 * Remaining unpaid interest ratio = sum(1..k) / sum(1..N) = k(k+1) / (N(N+1))
 */
export function calculateRuleOf78(
  principal: number,
  flatMonthlyRatePct: number,
  termMonths: number,
  monthsPaid: number,
): RuleOf78Result {
  const N = Math.max(1, Math.round(termMonths));
  const m = Math.max(0, Math.min(N, Math.round(monthsPaid)));
  const k = N - m;

  const totalInterest = principal * (flatMonthlyRatePct / 100) * N;
  const pmt = principal / N + principal * (flatMonthlyRatePct / 100);
  const totalSumDigits = (N * (N + 1)) / 2;
  const remainingSumDigits = (k * (k + 1)) / 2;

  const unearnedInterest = totalInterest * (remainingSumDigits / totalSumDigits);
  const earnedInterest = totalInterest - unearnedInterest;
  const remainingPaymentsTotal = k * pmt;
  const remainingPrincipal = Math.max(0, remainingPaymentsTotal - unearnedInterest);

  return {
    monthsPaid: m,
    remainingMonths: k,
    totalMonths: N,
    totalInterest,
    earnedInterest,
    unearnedInterest,
    remainingPrincipal,
    remainingPaymentsTotal,
  };
}

export function getEffectiveMonthlyRate(debt: DebtItem): number | null {
  if (debt.rateUnknown || debt.ratePct === null || !Number.isFinite(debt.ratePct) || debt.ratePct < 0) {
    return null;
  }
  switch (debt.model) {
    case 'flat': {
      const N = Math.max(1, Math.round(debt.termMonths ?? 12));
      const metrics = calculateFlatLoan(debt.principal, debt.ratePct, N, debt.annualFeePct ?? 0);
      return solveMonthlyIrr(debt.principal, metrics.totalMonthlyPayment, N);
    }
    case 'credit_card_minpay': {
      if (debt.rateInputMode === 'annual') {
        return debt.ratePct / 100 / 12;
      }
      // Default for HK credit cards: monthly rate % (e.g. 2.625%/mo)
      return debt.ratePct / 100;
    }
    case 'interest_only': {
      // Simple annual rate (e.g. 58% p.a. -> 58/100/12 per month)
      return debt.ratePct / 100 / 12;
    }
    case 'apr':
    default:
      return debt.ratePct / 100 / 12;
  }
}

export function getEffectiveAprPct(debt: DebtItem): number | null {
  const r = getEffectiveMonthlyRate(debt);
  if (r === null) return null;
  return (Math.pow(1 + r, 12) - 1) * 100;
}

export function computeRequiredMonthlyPayment(debt: DebtItem, currentBalance: number): number {
  if (currentBalance <= 0) return 0;
  const r = getEffectiveMonthlyRate(debt) ?? 0;

  if (debt.model === 'flat') {
    const N = Math.max(1, Math.round(debt.termMonths ?? 12));
    const flatMetrics = calculateFlatLoan(
      debt.principal,
      debt.ratePct ?? 0,
      N,
      debt.annualFeePct ?? 0,
    );
    return Math.min(currentBalance * (1 + r), flatMetrics.totalMonthlyPayment);
  }

  if (debt.model === 'credit_card_minpay') {
    const interest = currentBalance * r;
    const principalPct = (debt.minPayPrincipalPct ?? 1) / 100;
    const floor = debt.minPayFloor ?? 50;
    const minPay = Math.max(floor, currentBalance * principalPct + interest);
    return Math.min(currentBalance + interest, minPay);
  }

  if (debt.model === 'interest_only') {
    const interest = currentBalance * r;
    const planned = debt.monthlyPayment ?? interest;
    return Math.min(currentBalance + interest, Math.max(0, planned));
  }

  // 'apr'
  const interest = currentBalance * r;
  if (debt.monthlyPayment && debt.monthlyPayment > 0) {
    return Math.min(currentBalance + interest, debt.monthlyPayment);
  }
  const N = Math.max(1, Math.round(debt.termMonths ?? 12));
  if (r <= 1e-12) return currentBalance / N;
  const pmt = (currentBalance * r) / (1 - Math.pow(1 + r, -N));
  return Math.min(currentBalance + interest, pmt);
}

export function analyzeDebt(debt: DebtItem): SingleDebtAnalysis {
  const rateMissing =
    Boolean(debt.rateUnknown) || debt.ratePct === null || !Number.isFinite(debt.ratePct);

  if (rateMissing || debt.principal <= 0) {
    return {
      debtId: debt.id,
      rateMissing,
      effectiveAprPct: null,
      nominalAprPct: null,
      monthlyRatePct: null,
      firstMonthPayment: 0,
      firstMonthInterest: 0,
      firstMonthPrincipal: 0,
      firstMonthInterestSharePct: 0,
      payoffMonths: null,
      totalInterest: 0,
      totalPaid: 0,
      isMinPayTrap: false,
      isZeroPrincipalReduction: false,
      isNegativeAmortization: false,
      schedule: [],
    };
  }

  if (debt.model === 'flat') {
    const N = Math.max(1, Math.round(debt.termMonths ?? 12));
    const flatMetrics = calculateFlatLoan(debt.principal, debt.ratePct!, N, debt.annualFeePct ?? 0);
    const r = solveMonthlyIrr(debt.principal, flatMetrics.totalMonthlyPayment, N);
    const schedule: SingleDebtSchedulePoint[] = [];
    let bal = debt.principal;
    for (let m = 1; m <= N; m++) {
      const interest = bal * r;
      const payment = m === N ? bal + interest : flatMetrics.totalMonthlyPayment;
      const principalPaid = Math.min(bal, payment - interest);
      bal = Math.max(0, bal - principalPaid);
      schedule.push({ month: m, payment, interest, principalPaid, endingBalance: bal });
    }
    const first = schedule[0];
    return {
      debtId: debt.id,
      rateMissing: false,
      effectiveAprPct: flatMetrics.withFeeEffectiveAprPct,
      nominalAprPct: flatMetrics.withFeeNominalAprPct,
      monthlyRatePct: r * 100,
      firstMonthPayment: flatMetrics.totalMonthlyPayment,
      firstMonthInterest: first ? first.interest : 0,
      firstMonthPrincipal: first ? first.principalPaid : 0,
      firstMonthInterestSharePct:
        flatMetrics.totalMonthlyPayment > 0 && first
          ? (first.interest / flatMetrics.totalMonthlyPayment) * 100
          : 0,
      payoffMonths: N,
      totalInterest: flatMetrics.totalInterest + flatMetrics.totalFees,
      totalPaid: flatMetrics.totalRepayment,
      isMinPayTrap: false,
      isZeroPrincipalReduction: false,
      isNegativeAmortization: false,
      flatMetrics,
      schedule,
    };
  }

  const r = getEffectiveMonthlyRate(debt)!;
  const effectiveAprPct = (Math.pow(1 + r, 12) - 1) * 100;
  const nominalAprPct = r * 12 * 100;

  let bal = debt.principal;
  let totalInterest = 0;
  let totalPaid = 0;
  const schedule: SingleDebtSchedulePoint[] = [];
  let payoffMonths: number | null = null;

  for (let m = 1; m <= MAX_SIM_MONTHS; m++) {
    const interest = bal * r;
    const rawPayment = computeRequiredMonthlyPayment(debt, bal);
    const payment = Math.min(bal + interest, rawPayment);
    const principalPaid = payment - interest; // can be <= 0 if payment <= interest
    bal = Math.max(0, bal - principalPaid);
    totalInterest += interest;
    totalPaid += payment;
    schedule.push({ month: m, payment, interest, principalPaid, endingBalance: bal });
    if (bal <= 0.01) {
      payoffMonths = m;
      break;
    }
  }

  const first = schedule[0] ?? {
    payment: 0,
    interest: 0,
    principalPaid: 0,
  };
  const isZeroPrincipalReduction = first.principalPaid <= 1e-6;
  const isNegativeAmortization = first.principalPaid < -1e-6;
  const isMinPayTrap =
    debt.model === 'credit_card_minpay' && (payoffMonths === null || payoffMonths >= 180);

  return {
    debtId: debt.id,
    rateMissing: false,
    effectiveAprPct,
    nominalAprPct,
    monthlyRatePct: r * 100,
    firstMonthPayment: first.payment,
    firstMonthInterest: first.interest,
    firstMonthPrincipal: first.principalPaid,
    firstMonthInterestSharePct: first.payment > 0 ? (first.interest / first.payment) * 100 : 0,
    payoffMonths,
    totalInterest,
    totalPaid,
    isMinPayTrap,
    isZeroPrincipalReduction,
    isNegativeAmortization,
    schedule,
  };
}

/**
 * Multi-debt Avalanche (highest true effective APR first) vs Snowball (lowest balance first).
 * Debts with missing/unknown rates are excluded from simulation and returned in excludedMissingRateIds.
 */
export function simulatePayoffStrategy(
  debts: DebtItem[],
  extraMonthlyBudget: number,
  strategy: 'avalanche' | 'snowball',
): StrategyResult {
  const active = debts.filter((d) => d.active && d.principal > 0);
  const excludedMissingRateIds = active
    .filter((d) => Boolean(d.rateUnknown) || d.ratePct === null || !Number.isFinite(d.ratePct))
    .map((d) => d.id);

  const validDebts = active.filter((d) => !excludedMissingRateIds.includes(d.id));
  if (validDebts.length === 0) {
    return {
      strategy,
      payoffOrder: [],
      payoffMonths: 0,
      totalInterest: 0,
      totalPaid: 0,
      monthlyTotals: [],
      excludedMissingRateIds,
    };
  }

  // Order priority
  const ordered = [...validDebts].sort((a, b) => {
    if (strategy === 'avalanche') {
      const aprA = getEffectiveAprPct(a) ?? 0;
      const aprB = getEffectiveAprPct(b) ?? 0;
      if (Math.abs(aprB - aprA) > 1e-6) return aprB - aprA;
      return a.principal - b.principal;
    }
    // snowball: lowest balance first
    if (Math.abs(a.principal - b.principal) > 1e-6) return a.principal - b.principal;
    return (getEffectiveAprPct(b) ?? 0) - (getEffectiveAprPct(a) ?? 0);
  });

  const balances = new Map<string, number>();
  const monthlyRates = new Map<string, number>();
  const basePayments = new Map<string, number>();

  for (const d of ordered) {
    balances.set(d.id, d.principal);
    monthlyRates.set(d.id, getEffectiveMonthlyRate(d) ?? 0);
    basePayments.set(d.id, computeRequiredMonthlyPayment(d, d.principal));
  }

  const payoffOrder: string[] = [];
  const monthlyTotals: Array<{ month: number; totalBalance: number; totalInterest: number }> = [];
  let totalInterest = 0;
  let totalPaid = 0;
  let payoffMonths: number | null = null;

  // Total baseline budget = sum of initial required payments + extraMonthlyBudget
  const baselineSum = ordered.reduce((acc, d) => acc + (basePayments.get(d.id) ?? 0), 0);
  const totalBudget = baselineSum + Math.max(0, extraMonthlyBudget);

  for (let m = 1; m <= MAX_SIM_MONTHS; m++) {
    let remainingBudget = totalBudget;
    let monthInterestTotal = 0;

    // 1. Accrue interest and pay required minimums on all open debts
    const dueThisMonth = new Map<string, number>();
    for (const d of ordered) {
      const bal = balances.get(d.id) ?? 0;
      if (bal <= 0.01) continue;
      const r = monthlyRates.get(d.id) ?? 0;
      const interest = bal * r;
      monthInterestTotal += interest;
      totalInterest += interest;

      const req = computeRequiredMonthlyPayment(d, bal);
      const pay = Math.min(bal + interest, Math.min(req, remainingBudget));
      remainingBudget -= pay;
      dueThisMonth.set(d.id, bal + interest - pay);
      totalPaid += pay;
    }

    // 2. Apply any leftover budget (extra + freed rollover from paid-off debts) in strategy order
    for (const d of ordered) {
      if (remainingBudget <= 0.01) break;
      const rem = dueThisMonth.get(d.id);
      if (rem === undefined || rem <= 0.01) continue;
      const extraPay = Math.min(rem, remainingBudget);
      dueThisMonth.set(d.id, rem - extraPay);
      remainingBudget -= extraPay;
      totalPaid += extraPay;
    }

    // 3. Update balances and record newly paid-off debts
    let totalBal = 0;
    for (const d of ordered) {
      const nextBal = dueThisMonth.get(d.id);
      if (nextBal !== undefined) {
        if (nextBal <= 0.01) {
          balances.set(d.id, 0);
          if (!payoffOrder.includes(d.id)) {
            payoffOrder.push(d.id);
          }
        } else {
          balances.set(d.id, nextBal);
          totalBal += nextBal;
        }
      }
    }

    monthlyTotals.push({
      month: m,
      totalBalance: totalBal,
      totalInterest: monthInterestTotal,
    });

    if (totalBal <= 0.01) {
      payoffMonths = m;
      break;
    }
  }

  return {
    strategy,
    payoffOrder,
    payoffMonths,
    totalInterest,
    totalPaid,
    monthlyTotals,
    excludedMissingRateIds,
  };
}

export function compareConsolidation(
  debts: DebtItem[],
  selectedIds: string[],
  input: ConsolidationInput,
): ConsolidationComparison | null {
  const selected = debts.filter(
    (d) =>
      selectedIds.includes(d.id) &&
      d.principal > 0 &&
      !d.rateUnknown &&
      d.ratePct !== null &&
      Number.isFinite(d.ratePct),
  );
  if (selected.length === 0) return null;

  const selectedPrincipal = selected.reduce((sum, d) => sum + d.principal, 0);
  const analyses = selected.map(analyzeDebt);
  const currentMonthlyPayment = analyses.reduce((sum, a) => sum + a.firstMonthPayment, 0);
  const currentTotalInterest = analyses.reduce((sum, a) => sum + a.totalInterest, 0);
  const payoffValues = analyses.map((a) => a.payoffMonths);
  const currentPayoffMonths = payoffValues.some((v) => v === null)
    ? null
    : Math.max(...(payoffValues as number[]));

  const oneTimeFee = input.oneTimeFee ?? 0;
  const financedPrincipal = selectedPrincipal + oneTimeFee;

  if (input.model === 'flat') {
    const flat = calculateFlatLoan(
      financedPrincipal,
      input.ratePct,
      input.termMonths,
      input.annualFeePct ?? 0,
    );
    const totalCost = flat.totalInterest + flat.totalFees + oneTimeFee;
    return {
      selectedPrincipal,
      currentMonthlyPayment,
      currentTotalInterest,
      currentPayoffMonths,
      newMonthlyPayment: flat.totalMonthlyPayment,
      newTotalInterestAndFees: totalCost,
      newEffectiveAprPct: flat.withFeeEffectiveAprPct,
      newNominalAprPct: flat.withFeeNominalAprPct,
      monthlyCashflowDiff: currentMonthlyPayment - flat.totalMonthlyPayment,
      netInterestSavings: currentTotalInterest - totalCost,
    };
  }

  // APR consolidation loan
  const N = Math.max(1, Math.round(input.termMonths));
  const r = input.ratePct / 100 / 12;
  const basePmt =
    r <= 1e-12
      ? financedPrincipal / N
      : (financedPrincipal * r) / (1 - Math.pow(1 + r, -N));
  const monthlyFee = (financedPrincipal * ((input.annualFeePct ?? 0) / 100)) / 12;
  const totalPmt = basePmt + monthlyFee;
  const totalInterestAndFees = totalPmt * N - selectedPrincipal;
  const effR = solveMonthlyIrr(selectedPrincipal, totalPmt, N);

  return {
    selectedPrincipal,
    currentMonthlyPayment,
    currentTotalInterest,
    currentPayoffMonths,
    newMonthlyPayment: totalPmt,
    newTotalInterestAndFees: totalInterestAndFees,
    newEffectiveAprPct: (Math.pow(1 + effR, 12) - 1) * 100,
    newNominalAprPct: effR * 12 * 100,
    monthlyCashflowDiff: currentMonthlyPayment - totalPmt,
    netInterestSavings: currentTotalInterest - totalInterestAndFees,
  };
}

/**
 * Legacy migration for `pfd-debt-planner-v1` JSON backups:
 * { cur, income, fixed, extra, debts, paid, ... }
 */
export interface PlannerState {
  currency: string;
  monthlyIncome: number;
  fixedExpenses: number;
  extraBudget: number;
  debts: DebtItem[];
}

export function migrateLegacyBackup(raw: unknown): PlannerState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  // Already v1 of hk-debt-planner
  if (Array.isArray(obj.debts) && typeof obj.currency === 'string') {
    return {
      currency: obj.currency || 'HKD',
      monthlyIncome: Number(obj.monthlyIncome) || 0,
      fixedExpenses: Number(obj.fixedExpenses) || 0,
      extraBudget: Number(obj.extraBudget) || 0,
      debts: (obj.debts as DebtItem[]).map((d, idx) => ({
        ...d,
        id: d.id || `debt-${idx + 1}`,
        name: d.name || `Debt ${idx + 1}`,
        principal: Math.max(0, Number(d.principal) || 0),
        active: d.active !== false,
      })),
    };
  }

  // Legacy pfd-debt-planner-v1 shape: { cur, income, fixed, extra, debts, paid }
  if (Array.isArray(obj.debts)) {
    const paidSet = new Set<string>(
      Array.isArray(obj.paid) ? obj.paid.map((x) => String(x)) : [],
    );
    const debts: DebtItem[] = (obj.debts as Array<Record<string, unknown>>).map((d, idx) => {
      const id = String(d.id ?? `legacy-${idx + 1}`);
      const rawRate = d.apr ?? d.rate ?? d.flatRate;
      const rateNum =
        rawRate === null || rawRate === undefined || rawRate === '' ? null : Number(rawRate);
      const rawModel = String(d.model ?? d.type ?? 'apr').toLowerCase();
      let model: DebtModel = 'apr';
      if (rawModel.includes('flat')) model = 'flat';
      else if (rawModel.includes('card') || rawModel.includes('min')) model = 'credit_card_minpay';
      else if (rawModel.includes('interest') || rawModel.includes('daily')) model = 'interest_only';

      return {
        id,
        name: String(d.name ?? d.title ?? `Legacy Debt ${idx + 1}`),
        model,
        principal: Math.max(0, Number(d.principal ?? d.balance ?? d.bal ?? 0)),
        rateUnknown: rateNum === null || !Number.isFinite(rateNum),
        ratePct: rateNum !== null && Number.isFinite(rateNum) ? rateNum : null,
        termMonths: d.termMonths || d.months ? Number(d.termMonths ?? d.months) : undefined,
        monthlyPayment:
          d.monthlyPayment || d.minPay || d.pmt
            ? Number(d.monthlyPayment ?? d.minPay ?? d.pmt)
            : undefined,
        active: !paidSet.has(id) && d.active !== false,
      };
    });

    return {
      currency: String(obj.cur ?? 'HKD'),
      monthlyIncome: Number(obj.income) || 0,
      fixedExpenses: Number(obj.fixed) || 0,
      extraBudget: Number(obj.extra) || 0,
      debts,
    };
  }

  return null;
}
