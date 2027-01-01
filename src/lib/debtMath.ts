export type DebtModel = 'apr' | 'flat' | 'credit_card_minpay' | 'interest_only';

export type RateUnit = 'monthly' | 'nominal_apr' | 'effective_apr';
export type RateInputMode = 'annual' | 'monthly';

export interface DebtItem {
  id: string;
  name: string;
  model: DebtModel;
  /** Current remaining principal (HKD) */
  principal: number;
  /** Whether the user has not yet entered / does not know the interest rate */
  rateUnknown?: boolean;
  /** Quoted percent, never converted in storage. Flat quotes are always monthly. */
  ratePct: number | null;
  rateUnit?: RateUnit;
  rateUnitNeedsConfirm?: boolean;
  /** Older card records used this field. */
  rateInputMode?: RateInputMode;
  /** For flat / apr fixed-term loans: total or remaining months */
  termMonths?: number;
  /** For flat loans: optional annual handling fee % on original principal (e.g. 1.1) */
  annualFeePct?: number;
  /** For apr / interest_only: user's planned monthly payment (HKD) */
  monthlyPayment?: number;
  /** For credit_card_minpay: % of principal included in min pay (default 1%) */
  minPayPrincipalPct?: number;
  /** For credit_card_minpay: minimum floor payment in HKD */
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
  initialBalance: number;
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
  feeTiming?: 'financed' | 'upfront';
}

export type ConsolidationComparison = {
  selectedPrincipal: number;
  newMonthlyPayment: number;
  newTotalInterestAndFees: number;
  newEffectiveAprPct: number;
  newNominalAprPct: number;
} & ({
  status: 'comparable';
  currentMonthlyPayment: number;
  currentTotalInterest: number;
  currentPayoffMonths: number;
  monthlyCashflowDiff: number;
  netInterestSavings: number;
} | {
  status: 'not_comparable';
  currentMonthlyPayment: null;
  currentTotalInterest: null;
  currentPayoffMonths: null;
  monthlyCashflowDiff: null;
  netInterestSavings: null;
});

export const MAX_SIM_MONTHS = 600;
export const DEFAULT_CARD_FLOOR = 50;

function validTerm(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_SIM_MONTHS;
}

function checkedTerm(n: number): number {
  if (!validTerm(n)) throw new RangeError('Expected an integer term of 1–600 months');
  return n;
}

export function clampTerm(value: number): number {
  return Math.min(MAX_SIM_MONTHS, Math.max(1, Math.round(value) || 1));
}

// Present value of one unit paid at each month end, stable near zero.
function annuityFactor(rate: number, months: number): number {
  return rate === 0 ? months : -Math.expm1(-months * Math.log1p(rate)) / rate;
}

/** Nonnegative monthly IRR by bracketed bisection. NaN means no verified root. */
export function solveMonthlyIrr(principal: number, monthlyPayment: number, termMonths: number): number {
  if (!Number.isFinite(principal) || !Number.isFinite(monthlyPayment) ||
      principal <= 0 || monthlyPayment <= 0 || !validTerm(termMonths)) return NaN;
  const zeroPayment = principal / termMonths;
  if (monthlyPayment === zeroPayment) return 0;
  if (monthlyPayment < zeroPayment) return NaN;

  // The perpetuity rate bounds every finite annuity from above.
  let low = 0;
  let high = monthlyPayment / principal;
  const residual = (rate: number) => monthlyPayment * annuityFactor(rate, termMonths) / principal - 1;
  const tolerance = 1e-13;
  if (!Number.isFinite(high) || !(residual(high) <= tolerance)) return NaN;
  for (let i = 0; i < 100; i++) {
    const mid = low + (high - low) / 2;
    const error = residual(mid);
    if (Math.abs(error) <= tolerance) return mid;
    if (error > 0) low = mid;
    else high = mid;
  }
  return NaN;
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
  const N = checkedTerm(termMonths);
  const flatRate = flatMonthlyRatePct / 100;
  const baseMonthlyPayment = principal / N + principal * flatRate;
  const monthlyFee = (principal * (annualFeePct / 100)) / 12;
  const totalMonthlyPayment = baseMonthlyPayment + monthlyFee;

  const totalInterest = principal * flatRate * N;
  const totalFees = monthlyFee * N;
  const totalRepayment = principal + totalInterest + totalFees;

  const irrPrincipal = principal > 0 ? principal : 1;
  const irrBasePmt = irrPrincipal / N + irrPrincipal * flatRate;
  const irrFee = (irrPrincipal * (annualFeePct / 100)) / 12;
  const baseMonthlyIrr = solveMonthlyIrr(irrPrincipal, irrBasePmt, N);
  const withFeeMonthlyIrr =
    irrFee > 0 ? solveMonthlyIrr(irrPrincipal, irrBasePmt + irrFee, N) : baseMonthlyIrr;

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
  const N = checkedTerm(termMonths);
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

export function rateUnitOf(debt: DebtItem): RateUnit {
  if (debt.rateUnit) return debt.rateUnit;
  if (debt.model === 'flat') return 'monthly';
  if (debt.model === 'credit_card_minpay') {
    return debt.rateInputMode === 'annual' ? 'nominal_apr' : 'monthly';
  }
  return 'nominal_apr';
}

function monthlyRate(debt: DebtItem, flat?: FlatLoanMetrics): number | null {
  if (debt.rateUnknown || debt.ratePct === null || !Number.isFinite(debt.ratePct) || debt.ratePct < 0) {
    return null;
  }
  if (flat) {
    const rate = flat.withFeeNominalAprPct / 1200;
    return Number.isFinite(rate) ? rate : null;
  }
  const rate = debt.ratePct / 100;
  switch (rateUnitOf(debt)) {
    case 'monthly': return rate;
    case 'nominal_apr': return rate / 12;
    case 'effective_apr': return Math.expm1(Math.log1p(rate) / 12);
  }
}

function flatMetricsFor(debt: DebtItem) {
  if (debt.model !== 'flat') return undefined;
  return calculateFlatLoan(debt.principal, debt.ratePct ?? 0, debt.termMonths ?? 12, debt.annualFeePct);
}

export function getEffectiveMonthlyRate(debt: DebtItem): number | null {
  return monthlyRate(debt, flatMetricsFor(debt));
}

export function getEffectiveAprPct(debt: DebtItem): number | null {
  const r = getEffectiveMonthlyRate(debt);
  return r === null ? null : Math.expm1(12 * Math.log1p(r)) * 100;
}

// A finite instalment must exceed interest. If rounding would make the two
// indistinguishable on copy/export, round up to the next representable amount.
function aprInstalment(debt: DebtItem, rate: number, months: number) {
  const { principal } = debt;
  const payment = principal / annuityFactor(rate, months);
  if (principal <= 0 || !rate) return payment;
  // Computing interest from the quoted percentage can round differently
  // from multiplying by the already converted monthly rate.
  const unit = rateUnitOf(debt);
  const quoted = unit === 'effective_apr' ? principal * rate
    : principal * debt.ratePct! / (unit === 'monthly' ? 100 : 1200);
  const interest = Math.max(principal * rate, quoted);
  if (payment > interest || !Number.isFinite(interest) || interest === Number.MAX_VALUE) return payment;
  const amount = new Float64Array([interest]);
  const bits = new BigUint64Array(amount.buffer);
  bits[0] += 1n;
  return amount[0];
}

// Adjacent terms can round to the same instalment. Keep the original maturity
// if available. For old records, search the decreasing payments directly so
// subtracting nearly equal interest and payment amounts cannot lose the term.
function matchingTerm(debt: DebtItem, rate: number, payment: number) {
  const instalment = (months: number) => aprInstalment(debt, rate, months);
  const hint = debt.termMonths;
  // Older backups may still have the original, rounded-down amount and a term.
  if (validTerm(hint) && (instalment(hint) === payment ||
      debt.principal / annuityFactor(rate, hint) === payment)) return hint;

  let low = 1;
  let high = MAX_SIM_MONTHS;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (instalment(mid) >= payment) low = mid;
    else high = mid - 1;
  }
  return instalment(low) === payment ? low : undefined;
}

// Prepare once per debt. Only card minimums and pure interest payments vary with balance.
function preparePayment(debt: DebtItem) {
  const flat = flatMetricsFor(debt);
  const rate = monthlyRate(debt, flat);
  if (rate === null) return null;
  let term = debt.model === 'apr' && !debt.monthlyPayment && debt.termMonths !== undefined
    ? checkedTerm(debt.termMonths) : flat?.termMonths;
  const levelPayment = flat?.totalMonthlyPayment ??
    (term ? aprInstalment(debt, rate, term) : debt.monthlyPayment ?? 0);

  if (debt.model === 'apr' && !term && levelPayment > 0) {
    term = matchingTerm(debt, rate, levelPayment);
  }

  // Use the PV of remaining instalments on schedule. Repeatedly compounding even
  // sub-cent rounding errors can leave a spurious balance at long maturities.
  const scheduledBalance = (months: number) =>
    Math.min(debt.principal, levelPayment * annuityFactor(rate, months));
  const remaining = (balance: number, payment: number, month: number) => {
    if (term && month <= term) {
      const opening = month === 1 ? debt.principal : scheduledBalance(term - month + 1);
      if (balance === opening && Math.abs(payment - levelPayment) < 1e-8) {
        return scheduledBalance(term - month);
      }
    }
    // Subtract only the principal change so an interest-only balance stays constant.
    const interest = balance * rate;
    return payment >= balance + interest ? 0 : Math.max(0, balance - (payment - interest));
  };

  const required = (balance: number) => {
    if (balance <= 0) return 0;
    const interest = balance * rate;
    const due = balance + interest;
    if (debt.model === 'credit_card_minpay') {
      const minPay = Math.max(debt.minPayFloor ?? DEFAULT_CARD_FLOOR,
        balance * ((debt.minPayPrincipalPct ?? 1) / 100) + interest);
      return Math.min(due, minPay);
    }
    if (debt.model === 'interest_only' && debt.monthlyPayment === undefined) return interest;
    return Math.min(due, Math.max(0, levelPayment));
  };
  return { rate, required, remaining, flat };
}

export function computeRequiredMonthlyPayment(debt: DebtItem, currentBalance: number): number {
  return preparePayment(debt)?.required(currentBalance) ?? 0;
}

export function analyzeDebt(debt: DebtItem): SingleDebtAnalysis {
  const plan = preparePayment(debt);
  const rateMissing = plan === null;
  if (rateMissing || debt.principal < 0) {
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

  const { rate: r, flat: flatMetrics } = plan;
  const effectiveAprPct = Math.expm1(12 * Math.log1p(r)) * 100;
  const nominalAprPct = r * 12 * 100;

  let bal = debt.principal;
  let totalInterest = 0;
  let totalPaid = 0;
  const schedule: SingleDebtSchedulePoint[] = [];
  let payoffMonths: number | null = bal === 0 ? 0 : null;

  for (let m = 1; bal > 0 && m <= MAX_SIM_MONTHS; m++) {
    const interest = bal * r;
    const payment = plan.required(bal);
    const principalPaid = payment - interest; // can be <= 0 if payment <= interest
    bal = plan.remaining(bal, payment, m);
    if (!Number.isFinite(bal) || !Number.isFinite(totalInterest + interest) ||
        !Number.isFinite(totalPaid + payment)) break;
    totalInterest += interest;
    totalPaid += payment;
    schedule.push({ month: m, payment, interest, principalPaid, endingBalance: bal });
    if (bal <= 1e-8) {
      payoffMonths = m;
      break;
    }
  }

  const first = schedule[0] ?? {
    payment: 0,
    interest: 0,
    principalPaid: 0,
  };
  const isZeroPrincipalReduction = payoffMonths === null && first.principalPaid <= 1e-6;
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
    flatMetrics,
    totalInterest: flatMetrics ? flatMetrics.totalInterest + flatMetrics.totalFees : totalInterest,
    totalPaid: flatMetrics?.totalRepayment ?? totalPaid,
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
  const excludedMissingRateIds: string[] = [];
  const ordered = active.flatMap((debt) => {
    const plan = preparePayment(debt);
    if (!plan) {
      excludedMissingRateIds.push(debt.id);
      return [];
    }
    const apr = Math.expm1(12 * Math.log1p(plan.rate)) * 100;
    return [{ ...plan, id: debt.id, balance: debt.principal, apr }];
  });
  ordered.sort((a, b) => {
    if (strategy === 'avalanche') {
      if (Math.abs(b.apr - a.apr) > 1e-6) return b.apr - a.apr;
      return a.balance - b.balance;
    }
    if (Math.abs(a.balance - b.balance) > 1e-6) return a.balance - b.balance;
    return b.apr - a.apr;
  });

  const payoffOrder: string[] = [];
  const monthlyTotals: Array<{ month: number; totalBalance: number; totalInterest: number }> = [];
  let totalInterest = 0;
  let totalPaid = 0;
  let payoffMonths: number | null = null;

  // Total baseline budget = sum of initial required payments + extraMonthlyBudget
  const initialBalance = ordered.reduce((sum, d) => sum + d.balance, 0);
  const baselineSum = ordered.reduce((acc, d) => acc + d.required(d.balance), 0);
  const totalBudget = baselineSum + Math.max(0, extraMonthlyBudget);

  if (!ordered.length) payoffMonths = 0;
  for (let m = 1; ordered.length && m <= MAX_SIM_MONTHS; m++) {
    let remainingBudget = totalBudget;
    let monthInterestTotal = 0;
    let monthPaid = 0;
    const open = ordered.filter((d) => d.balance > 0);
    for (const d of open) {
      const interest = d.balance * d.rate;
      monthInterestTotal += interest;
      const pay = Math.min(d.required(d.balance), remainingBudget);
      remainingBudget -= pay;
      d.balance = d.remaining(d.balance, pay, m);
      monthPaid += pay;
    }

    // Spend released minimums and extra budget in the same month, in initial priority order.
    let totalBal = 0;
    for (const d of open) {
      const extraPay = remainingBudget > 1e-8 ? Math.min(d.balance, remainingBudget) : 0;
      remainingBudget -= extraPay;
      monthPaid += extraPay;
      d.balance -= extraPay;
      if (d.balance <= 1e-8) d.balance = 0;
      totalBal += d.balance;
    }

    if (!Number.isFinite(totalBal) || !Number.isFinite(totalInterest + monthInterestTotal) ||
        !Number.isFinite(totalPaid + monthPaid)) break;
    totalInterest += monthInterestTotal;
    totalPaid += monthPaid;
    for (const d of open) if (d.balance === 0) payoffOrder.push(d.id);
    monthlyTotals.push({
      month: m,
      totalBalance: totalBal,
      totalInterest: monthInterestTotal,
    });

    if (totalBal === 0) {
      payoffMonths = m;
      break;
    }
  }

  return {
    strategy,
    initialBalance,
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
  const selected = debts.filter((d) => selectedIds.includes(d.id) && d.principal > 0);
  const n = input.termMonths;
  const fee = input.oneTimeFee ?? 0;
  const annual = input.annualFeePct ?? 0;
  if (!selected.length || !validTerm(n) ||
      ![input.ratePct, annual, fee].every((x) => Number.isFinite(x) && x >= 0)) return null;

  // A financed fee raises the instalment. An upfront fee reduces net proceeds at time zero.
  const selectedPrincipal = selected.reduce((sum, d) => sum + d.principal, 0);
  const upfront = input.feeTiming === 'upfront' ? fee : 0;
  const financed = selectedPrincipal + (fee - upfront);
  const net = selectedPrincipal - upfront;
  const base = input.model === 'flat'
    ? financed / n + financed * (input.ratePct / 100)
    : financed / annuityFactor(input.ratePct / 1200, n);
  const payment = base + financed * (annual / 1200);
  const irr = solveMonthlyIrr(net, payment, n);
  const effective = Math.expm1(12 * Math.log1p(irr)) * 100;
  if (!Number.isFinite(effective)) return null;
  // Differences below half a cent round to zero and must not imply savings or a loss.
  const cashDifference = (a: number, b: number) => Math.abs(a - b) < 0.005 ? 0 : a - b;
  const offer = {
    selectedPrincipal,
    newMonthlyPayment: payment,
    newTotalInterestAndFees: cashDifference(payment * n, net),
    newEffectiveAprPct: effective,
    newNominalAprPct: irr * 1200,
  };

  const analyses = selected.map(analyzeDebt);
  if (selected.some((d) => d.model === 'interest_only') ||
      analyses.some((a) => a.payoffMonths === null || a.isZeroPrincipalReduction ||
        a.rateMissing || !Number.isFinite(a.totalInterest))) {
    return {
      ...offer, status: 'not_comparable', currentMonthlyPayment: null, currentTotalInterest: null,
      currentPayoffMonths: null, monthlyCashflowDiff: null, netInterestSavings: null,
    };
  }
  const currentMonthlyPayment = analyses.reduce((sum, a) => sum + a.firstMonthPayment, 0);
  const currentTotalInterest = analyses.reduce((sum, a) => sum + a.totalInterest, 0);
  return {
    ...offer, status: 'comparable', currentMonthlyPayment, currentTotalInterest,
    currentPayoffMonths: analyses.reduce((max, a) => Math.max(max, a.payoffMonths!), 0),
    monthlyCashflowDiff: cashDifference(currentMonthlyPayment, payment),
    netInterestSavings: cashDifference(currentTotalInterest, offer.newTotalInterestAndFees),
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

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function amount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function legacyNumber(value: unknown) {
  return typeof value === 'string' && value.trim() ? Number(value) : value;
}

function debtModel(value: unknown, legacy: boolean): DebtModel | null {
  if (value === 'flat' || value === 'apr' || value === 'credit_card_minpay' || value === 'interest_only') {
    return value;
  }
  if (legacy) {
    switch (value) {
      case undefined: case 'loan': return 'apr';
      case 'card': case 'credit_card': case 'minpay': return 'credit_card_minpay';
      case 'flat_rate': return 'flat';
      case 'interest': return 'interest_only';
    }
  }
  return null;
}

function parseDebt(raw: unknown, legacy: boolean, index: number, paid: Set<string>): DebtItem | null {
  if (!record(raw)) return null;
  const model = debtModel(legacy ? raw.model ?? raw.type : raw.model, legacy);
  const id = legacy && (raw.id === undefined || Number.isSafeInteger(raw.id))
    ? String(raw.id ?? `legacy-${index + 1}`) : raw.id;
  const name = legacy ? raw.name ?? raw.title ?? `Legacy Debt ${index + 1}` : raw.name;
  const principal = legacy ? legacyNumber(raw.principal ?? raw.balance ?? raw.bal) : raw.principal;
  const term = legacy ? legacyNumber(raw.termMonths ?? raw.months) : raw.termMonths;
  if (!model || typeof id !== 'string' || !id.trim() || typeof name !== 'string' || !amount(principal) ||
      (term !== undefined && !validTerm(term)) ||
      (typeof raw.active !== 'boolean' && !(legacy && raw.active === undefined)) ||
      (raw.note !== undefined && typeof raw.note !== 'string')) return null;

  const ratePct = legacy
    ? legacyNumber([raw.apr, raw.rate, raw.flatRate].find((v) => v != null && v !== '') ?? null)
    : raw.ratePct;
  const mode = raw.rateInputMode;
  const unit = raw.rateUnit;
  if ((ratePct !== null && !amount(ratePct)) ||
      (mode !== undefined && mode !== 'annual' && mode !== 'monthly') ||
      (unit !== undefined && unit !== 'monthly' && unit !== 'nominal_apr' && unit !== 'effective_apr') ||
      (raw.rateUnknown !== undefined && typeof raw.rateUnknown !== 'boolean') ||
      (raw.rateUnitNeedsConfirm !== undefined && typeof raw.rateUnitNeedsConfirm !== 'boolean')) return null;

  const legacyApr = legacy && raw.apr != null && raw.apr !== '';
  const inferredUnit: RateUnit =
    model === 'flat'
      ? 'monthly'
      : legacyApr
        ? 'nominal_apr'
        : model === 'credit_card_minpay'
          ? (mode === 'annual' ? 'nominal_apr' : 'monthly')
          : 'nominal_apr';
  const rateUnit = unit ?? inferredUnit;
  if ((model === 'flat' && rateUnit !== 'monthly') || (legacyApr && rateUnit === 'monthly')) return null;

  const debt: DebtItem = {
    id, name, model, principal, ratePct, rateUnit,
    active: raw.active !== false && !paid.has(id),
  };
  if (raw.rateUnknown || (legacy && ratePct === null)) debt.rateUnknown = true;
  if (raw.rateUnitNeedsConfirm || (!unit && rateUnit !== 'monthly' && ratePct !== null)) {
    debt.rateUnitNeedsConfirm = true;
  }
  if (raw.note !== undefined) debt.note = raw.note;
  for (const key of ['monthlyPayment', 'minPayPrincipalPct', 'minPayFloor', 'annualFeePct'] as const) {
    const value = legacy ? legacyNumber(key === 'monthlyPayment'
      ? raw.monthlyPayment ?? raw.minPay ?? raw.pmt : raw[key]) : raw[key];
    if (value === undefined) continue;
    if (!amount(value)) return null;
    debt[key] = value;
  }
  const resolvedTerm = term ?? (model === 'flat' ? 12 : undefined);
  if (resolvedTerm !== undefined) debt.termMonths = resolvedTerm;
  return debt;
}

/** Accept only the two known v1 shapes. Validate all rows before doing any schedule work. */
export function migrateLegacyBackup(raw: unknown): PlannerState | null {
  if (!record(raw) || !Array.isArray(raw.debts) ||
      (raw.version !== undefined && raw.version !== 1)) return null;
  const legacy = raw.currency === undefined && typeof raw.cur === 'string';
  const currency = legacy ? raw.cur : raw.currency;
  const monthlyIncome = legacy ? legacyNumber(raw.income ?? 0) : raw.monthlyIncome;
  const fixedExpenses = legacy ? legacyNumber(raw.fixed ?? 0) : raw.fixedExpenses;
  const extraBudget = legacy ? legacyNumber(raw.extra ?? 0) : raw.extraBudget;
  if (typeof currency !== 'string' || !currency.trim() || !amount(monthlyIncome) ||
      !amount(fixedExpenses) || !amount(extraBudget)) return null;

  const paid = new Set<string>();
  if (legacy && raw.paid !== undefined) {
    if (!Array.isArray(raw.paid)) return null;
    for (const id of raw.paid) {
      if (typeof id !== 'string' && !Number.isSafeInteger(id)) return null;
      paid.add(String(id));
    }
  }
  const debts: DebtItem[] = [];
  const ids = new Set<string>();
  for (const row of raw.debts) {
    const debt = parseDebt(row, legacy, debts.length, paid);
    if (!debt || ids.has(debt.id)) return null;
    ids.add(debt.id);
    debts.push(debt);
  }
  return { currency, monthlyIncome, fixedExpenses, extraBudget, debts };
}
