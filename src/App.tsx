import { useEffect, useRef, useState } from 'react';
import { ConsolidationTool } from './components/ConsolidationTool';
import { FlatRateCalculator } from './components/FlatRateCalculator';
import { PayoffChart } from './components/PayoffChart';
import {
  analyzeDebt,
  clampTerm,
  DEFAULT_CARD_FLOOR,
  MAX_SIM_MONTHS,
  rateUnitOf,
  migrateLegacyBackup,
  simulatePayoffStrategy,
  type DebtItem,
  type DebtModel,
  type PlannerState,
  type RateUnit,
} from './lib/debtMath';
import { COPY, type Locale } from './lib/i18n';
import { HK_SCENARIOS } from './lib/scenarios';
import { loadPlanner, savePlanner, serializeBackup } from './lib/storage';

const THEME_KEY = 'hkdp-color-scheme';

type ThemePref = 'light dark' | 'light' | 'dark';
type TabKey = 'debts' | 'compare' | 'flatApr' | 'consolidation';

function loadInitialTheme(): ThemePref {
  try {
    const val = localStorage.getItem(THEME_KEY);
    if (val === 'light' || val === 'dark') return val;
  } catch {
    // ignore
  }
  return 'light dark';
}

export function App() {
  const [locale, setLocale] = useState<Locale>('zh-HK');
  const [theme, setTheme] = useState<ThemePref>(loadInitialTheme);
  const [activeTab, setActiveTab] = useState<TabKey>('debts');
  const [initial] = useState(() => loadPlanner());
  const [state, setPlanner] = useState(initial.state ?? HK_SCENARIOS[0].state);
  const [protectedRecord, setProtected] = useState(initial.protected);
  const [saveFailed, setSaveFailed] = useState(false);
  const [statusMsg, setStatusMsg] = useState<'importSuccess' | 'importError' | null>(null);
  const restoreButtonRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const t = COPY[locale];

  // Only user edits trigger autosave. Keep unsaved edits available for export.
  const setState = (action: React.SetStateAction<PlannerState>) => {
    const next = typeof action === 'function' ? action(state) : action;
    setPlanner(next);
    setStatusMsg(null);
    setSaveFailed(savePlanner(next, protectedRecord) === 'failed');
  };

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  // Sync theme meta tag & storage
  useEffect(() => {
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) {
      meta.setAttribute('content', theme);
    }
    try {
      if (theme === 'light dark') {
        localStorage.removeItem(THEME_KEY);
      } else {
        localStorage.setItem(THEME_KEY, theme);
      }
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_KEY) {
        const next = e.newValue === 'light' || e.newValue === 'dark' ? e.newValue : 'light dark';
        setTheme(next);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const fmt = (n: number) =>
    `${state.currency} ${n.toLocaleString('en-HK', { maximumFractionDigits: 0 })}`;

  const activeDebts = state.debts.filter((d) => d.active && d.principal > 0);
  const analyses = activeDebts.map((d) => ({ debt: d, analysis: analyzeDebt(d) }));
  const missingRateCount = analyses.filter((x) => x.analysis.rateMissing).length;

  const totalPrincipal = activeDebts.reduce((s, d) => s + d.principal, 0);
  const totalBaseMonthly = analyses.reduce((s, x) => s + x.analysis.firstMonthPayment, 0);

  const validForApr = analyses.filter(
    (x) => !x.analysis.rateMissing && x.analysis.effectiveAprPct !== null,
  );
  const validPrincipalSum = validForApr.reduce((s, x) => s + x.debt.principal, 0);
  const weightedApr =
    validPrincipalSum > 0
      ? validForApr.reduce(
          (s, x) => s + x.debt.principal * (x.analysis.effectiveAprPct ?? 0),
          0,
        ) / validPrincipalSum
      : 0;

  const avalanche = simulatePayoffStrategy(state.debts, state.extraBudget, 'avalanche');
  const snowball = simulatePayoffStrategy(state.debts, state.extraBudget, 'snowball');
  const difference =
    missingRateCount === 0 && avalanche.payoffMonths !== null && snowball.payoffMonths !== null
      ? {
          interest: snowball.totalInterest - avalanche.totalInterest,
          months: snowball.payoffMonths - avalanche.payoffMonths,
        }
      : null;

  const debtNameMap = new Map(state.debts.map((d) => [d.id, d.name]));

  const updateDebt = (id: string, patch: Partial<DebtItem>) => {
    setState((prev) => ({
      ...prev,
      debts: prev.debts.map((d) => (d.id === id ? { ...d, ...patch } : d)),
    }));
  };

  const addDebt = () => {
    const newDebt: DebtItem = {
      id: crypto.randomUUID(),
      name: locale === 'zh-HK' ? `新債務 ${state.debts.length + 1}` : `Debt ${state.debts.length + 1}`,
      model: 'apr',
      principal: 30000,
      ratePct: 18,
      rateUnit: 'nominal_apr',
      monthlyPayment: 1200,
      active: true,
    };
    setState((prev) => ({ ...prev, debts: [...prev.debts, newDebt] }));
  };

  const removeDebt = (id: string) => {
    setState((prev) => ({ ...prev, debts: prev.debts.filter((d) => d.id !== id) }));
  };

  const exportJson = () => {
    const blob = new Blob([serializeBackup(state)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `hk-debt-planner-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = migrateLegacyBackup(JSON.parse(text));
      if (!parsed) throw new Error('Invalid');
      if (!window.confirm(t.confirmRestore.replace('{count}', String(parsed.debts.length)))) return;
      // Replace storage first. On quota failure the current plan and original record survive.
      if (savePlanner(parsed, false) !== 'saved') {
        setStatusMsg(null);
        setSaveFailed(true);
        return;
      }
      setPlanner(parsed);
      setProtected(false);
      setSaveFailed(false);
      setStatusMsg('importSuccess');
    } catch {
      setStatusMsg('importError');
    } finally {
      e.target.value = '';
      restoreButtonRef.current?.focus();
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <h1 className="brand-title">{t.appTitle}</h1>
          <p className="brand-sub">{t.appSubtitle}</p>
        </div>
        <div className="topbar-controls">
          <span className="pill">{t.privacyBadge}</span>
          <select
            aria-label={t.themeLabel}
            className="btn btn-sm"
            value={theme}
            onChange={(e) => setTheme(e.target.value as ThemePref)}
          >
            <option value="light dark">{t.themeSystem}</option>
            <option value="light">{t.themeLight}</option>
            <option value="dark">{t.themeDark}</option>
          </select>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setLocale((l) => (l === 'zh-HK' ? 'en' : 'zh-HK'))}
          >
            {t.langToggle}
          </button>
        </div>
      </header>

      {/* 1-Click HK Scenarios */}
      <section className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div>
            <strong style={{ fontSize: '0.95rem' }}>{t.scenariosTitle}</strong>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              {t.scenariosHint}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-sm" onClick={exportJson}>
              {t.exportBackup}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              ref={restoreButtonRef}
              onClick={() => fileInputRef.current?.click()}
            >
              {t.loadBackup}
            </button>
            <input
              ref={fileInputRef}
              aria-label={t.loadBackup}
              type="file"
              accept="application/json"
              style={{ display: 'none' }}
              onChange={handleImportFile}
            />
          </div>
        </div>

        <div className="scenarios-bar">
          {HK_SCENARIOS.map((sc) => (
            <button
              key={sc.id}
              type="button"
              className="scenario-btn"
              onClick={() => setState(sc.state)}
            >
              <span className="scenario-tag">
                {locale === 'zh-HK' ? sc.tagZh : sc.tagEn}
              </span>
              <span className="scenario-title">
                {locale === 'zh-HK' ? sc.titleZh : sc.titleEn}
              </span>
            </button>
          ))}
        </div>
      </section>

      {protectedRecord && <div className="banner banner-danger" role="alert">{t.protectedStorage}</div>}
      {saveFailed && <div className="banner banner-danger" role="alert">{t.saveFailed}</div>}
      {statusMsg && (
        <div role={statusMsg === 'importSuccess' ? 'status' : 'alert'}
          className={`banner ${statusMsg === 'importSuccess' ? 'banner-good' : 'banner-danger'}`}>
          {t[statusMsg]}
        </div>
      )}
      {activeDebts.some((d) => d.rateUnitNeedsConfirm) && (
        <div className="banner banner-warn" role="status">{t.confirmUnits}</div>
      )}

      {missingRateCount > 0 && (
        <div className="banner banner-warn" role="status">
          {t.missingRateBanner.replace('{count}', String(missingRateCount))}
        </div>
      )}

      {/* Summary KPIs */}
      <section className="kpi-grid">
        <div className="kpi-box">
          <div className="kpi-label">{t.summaryTotalDebt}</div>
          <div className="kpi-value tabular">{fmt(totalPrincipal)}</div>
        </div>
        <div className="kpi-box">
          <div className="kpi-label">{t.summaryMonthlyMin}</div>
          <div className="kpi-value tabular">{fmt(totalBaseMonthly)}</div>
        </div>
        <div className="kpi-box">
          <div className="kpi-label">{t.summaryWeightedApr}</div>
          <div className="kpi-value tabular" style={{ color: weightedApr > 20 ? 'var(--danger)' : undefined }}>
            {validPrincipalSum ? `${weightedApr.toFixed(2)}%` : '—'}
          </div>
        </div>
        <div className="kpi-box">
          <div className="kpi-label">{t.summaryExtraBudget}</div>
          <div className="kpi-value tabular" style={{ color: 'var(--good)' }}>
            {fmt(state.extraBudget)}
          </div>
        </div>
      </section>

      {/* Budget Strip */}
      <section className="card">
        <div className="budget-strip">
          <div className="field">
            <label htmlFor="budget-income">{t.incomeLabel}</label>
            <input
              id="budget-income"
              type="number"
              min={0}
              step={500}
              value={state.monthlyIncome}
              onChange={(e) =>
                setState((p) => ({ ...p, monthlyIncome: Math.max(0, Number(e.target.value) || 0) }))
              }
            />
          </div>
          <div className="field">
            <label htmlFor="budget-fixed">{t.fixedLabel}</label>
            <input
              id="budget-fixed"
              type="number"
              min={0}
              step={500}
              value={state.fixedExpenses}
              onChange={(e) =>
                setState((p) => ({ ...p, fixedExpenses: Math.max(0, Number(e.target.value) || 0) }))
              }
            />
          </div>
          <div className="field">
            <label htmlFor="budget-extra">{t.extraLabel}</label>
            <input
              id="budget-extra"
              type="number"
              min={0}
              step={100}
              value={state.extraBudget}
              onChange={(e) =>
                setState((p) => ({ ...p, extraBudget: Math.max(0, Number(e.target.value) || 0) }))
              }
            />
          </div>
        </div>
      </section>

      {/* Navigation Tabs */}
      <nav className="tabs-nav" role="tablist">
        {(['debts', 'compare', 'flatApr', 'consolidation'] as TabKey[]).map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={activeTab === key}
            className="tab-btn"
            onClick={() => setActiveTab(key)}
          >
            {t.tabs[key]}
          </button>
        ))}
      </nav>

      {/* Tab 1: Debts List */}
      {activeTab === 'debts' && (
        <section>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
            <button type="button" className="btn btn-primary" onClick={addDebt}>
              {t.addDebt}
            </button>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={() =>
                setState({
                  currency: 'HKD',
                  monthlyIncome: 30000,
                  fixedExpenses: 12000,
                  extraBudget: 1500,
                  debts: [],
                })
              }
            >
              {t.resetAll}
            </button>
          </div>

          {state.debts.map((debt, index) => {
            const prefix = `debt-${index}`;
            const unit = rateUnitOf(debt);
            const fixed = debt.model === 'apr' && !debt.monthlyPayment && debt.termMonths !== undefined;
            const analysis = analyzeDebt(debt);
            return (
              <article key={debt.id} className="debt-card">
                <div className="debt-card-header">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: '1 1 240px', minWidth: 0 }}>
                    <input
                      type="checkbox"
                      checked={debt.active}
                      aria-label={t.fields.active}
                      onChange={(e) => updateDebt(debt.id, { active: e.target.checked })}
                    />
                    <input
                      type="text"
                      value={debt.name}
                      aria-label={t.fields.name}
                      style={{
                        fontWeight: 700,
                        fontSize: '0.96rem',
                        border: '1px solid var(--border-hairline)',
                        borderRadius: 6,
                        padding: '5px 8px',
                        width: '100%',
                        minWidth: 0,
                        background: 'var(--bg-page)',
                        color: 'var(--text-primary)',
                      }}
                      onChange={(e) => updateDebt(debt.id, { name: e.target.value })}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => removeDebt(debt.id)}
                  >
                    {t.metrics.delete}
                  </button>
                </div>

                <div className="debt-grid">
                  <div className="field">
                    <label htmlFor={`${prefix}-model`}>{t.fields.model}</label>
                    <select
                      id={`${prefix}-model`}
                      value={debt.model}
                      onChange={(e) => {
                        const nextModel = e.target.value as DebtModel;
                        const patch: Partial<DebtItem> = { model: nextModel };
                        if (nextModel === 'flat' || debt.model === 'flat') {
                          // A flat quote cannot be reused as a reducing-balance rate.
                          patch.ratePct = null;
                          patch.rateUnit = nextModel === 'flat' ? 'monthly' : 'nominal_apr';
                          patch.rateUnitNeedsConfirm = false;
                        }
                        if (nextModel === 'flat') patch.termMonths = debt.termMonths ?? 24;
                        if (nextModel === 'interest_only') patch.monthlyPayment = undefined;
                        updateDebt(debt.id, patch);
                      }}
                    >
                      <option value="apr">{t.models.apr}</option>
                      <option value="flat">{t.models.flat}</option>
                      <option value="credit_card_minpay">{t.models.credit_card_minpay}</option>
                      <option value="interest_only">{t.models.interest_only}</option>
                    </select>
                  </div>

                  <div className="field">
                    <label htmlFor={`${prefix}-principal`}>{t.fields.principal}</label>
                    <input
                      id={`${prefix}-principal`}
                      type="number"
                      min={0}
                      step={500}
                      value={debt.principal}
                      onChange={(e) =>
                        updateDebt(debt.id, { principal: Math.max(0, Number(e.target.value) || 0) })
                      }
                    />
                  </div>

                  <div className="field">
                    <label htmlFor={`${prefix}-rate`}>
                      {debt.model === 'flat' ? t.fields.rateFlat : t.units[unit]}
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      id={`${prefix}-rate`}
                      disabled={Boolean(debt.rateUnknown)}
                      value={debt.ratePct ?? ''}
                      onChange={(e) =>
                        updateDebt(debt.id, {
                          ratePct: e.target.value === '' ? null : Math.max(0, Number(e.target.value)),
                        })
                      }
                    />
                    <label htmlFor={`${prefix}-unknown`} style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2 }}>
                      <input
                        type="checkbox"
                        id={`${prefix}-unknown`}
                        checked={Boolean(debt.rateUnknown)}
                        onChange={(e) => updateDebt(debt.id, { rateUnknown: e.target.checked })}
                      />
                      <span style={{ fontSize: '0.75rem' }}>{t.fields.rateUnknown}</span>
                    </label>
                  </div>

                  {debt.model !== 'flat' && (
                    <div className="field">
                      <label htmlFor={`${prefix}-unit`}>{t.fields.rateUnit}</label>
                      <select
                        id={`${prefix}-unit`}
                        value={unit}
                        onChange={(e) => updateDebt(debt.id, {
                          rateUnit: e.target.value as RateUnit, rateUnitNeedsConfirm: false,
                        })}
                      >
                        {(['monthly', 'nominal_apr', 'effective_apr'] as const).map((key) =>
                          <option key={key} value={key}>{t.units[key]}</option>
                        )}
                      </select>
                      {debt.rateUnitNeedsConfirm && (
                        <button type="button" className="btn btn-sm"
                          onClick={() => updateDebt(debt.id, { rateUnitNeedsConfirm: false })}>
                          {t.confirmUnit}
                        </button>
                      )}
                    </div>
                  )}

                  {debt.model === 'apr' && (
                    <div className="field">
                      <label htmlFor={`${prefix}-plan`}>{t.fields.plan}</label>
                      <select id={`${prefix}-plan`} value={fixed ? 'fixed' : 'custom'}
                        onChange={(e) => updateDebt(debt.id, e.target.value === 'fixed'
                          ? { monthlyPayment: undefined, termMonths: debt.termMonths ?? 12 }
                          : {
                              monthlyPayment: analysis.firstMonthPayment,
                              termMonths: analysis.firstMonthPayment > 0 ? debt.termMonths : undefined,
                            })}>
                        <option value="custom">{t.fields.custom}</option>
                        <option value="fixed">{t.fields.fixedTerm}</option>
                      </select>
                    </div>
                  )}

                  {(debt.model === 'flat' || fixed) && (
                    <div className="field">
                      <label htmlFor={`${prefix}-term`}>{t.fields.termMonths}</label>
                      <input id={`${prefix}-term`} type="number" min={1} max={MAX_SIM_MONTHS}
                        value={debt.termMonths}
                        onChange={(e) => updateDebt(debt.id, { termMonths: clampTerm(Number(e.target.value)) })}
                      />
                    </div>
                  )}

                  {debt.model === 'flat' && (
                    <div className="field">
                      <label htmlFor={`${prefix}-annualFeePct`}>{t.fields.annualFeePct}</label>
                      <input
                        id={`${prefix}-annualFeePct`}
                        type="number"
                        min={0}
                        step={0.1}
                        value={debt.annualFeePct ?? 0}
                        onChange={(e) =>
                          updateDebt(debt.id, {
                            annualFeePct: Math.max(0, Number(e.target.value) || 0),
                          })
                        }
                      />
                    </div>
                  )}

                  {((debt.model === 'apr' && !fixed) || debt.model === 'interest_only') && (
                    <div className="field">
                      <label htmlFor={`${prefix}-monthlyPayment`}>{t.fields.monthlyPayment}</label>
                      <input
                        id={`${prefix}-monthlyPayment`}
                        type="number"
                        min={0}
                        step="any"
                        placeholder={debt.model === 'interest_only' ? t.fields.interestOnly : undefined}
                        value={debt.monthlyPayment ?? ''}
                        onChange={(e) =>
                          updateDebt(debt.id, {
                            monthlyPayment: debt.model === 'interest_only' && !e.target.value
                              ? undefined : Math.max(0, Number(e.target.value) || 0),
                            termMonths: undefined,
                          })
                        }
                      />
                      {debt.model === 'interest_only' && <small>{t.fields.interestOnly}</small>}
                    </div>
                  )}

                  {debt.model === 'credit_card_minpay' && (
                    <>
                      <div className="field">
                        <label htmlFor={`${prefix}-minPayPct`}>{t.fields.minPayPct}</label>
                        <input
                          id={`${prefix}-minPayPct`}
                          type="number"
                          min={0.5}
                          step={0.5}
                          value={debt.minPayPrincipalPct ?? 1}
                          onChange={(e) =>
                            updateDebt(debt.id, {
                              minPayPrincipalPct: Math.max(0.1, Number(e.target.value) || 1),
                            })
                          }
                        />
                      </div>
                      <div className="field">
                        <label htmlFor={`${prefix}-minPayFloor`}>{t.fields.minPayFloor}</label>
                        <input
                          id={`${prefix}-minPayFloor`}
                          type="number"
                          min={0}
                          step={50}
                          value={debt.minPayFloor ?? DEFAULT_CARD_FLOOR}
                          onChange={(e) =>
                            updateDebt(debt.id, {
                              minPayFloor: Math.max(0, Number(e.target.value) || 0),
                            })
                          }
                        />
                      </div>
                    </>
                  )}
                </div>

                {debt.model === 'credit_card_minpay' && (
                  <p className="assumptions">{t.cardAssumptions.replace('{floor}', String(DEFAULT_CARD_FLOOR))}</p>
                )}
                {/* Warnings */}
                {analysis.rateMissing && (
                  <div className="banner banner-warn" style={{ marginTop: 10, marginBottom: 0 }}>
                    {t.warnings.missingRate}
                  </div>
                )}
                {!analysis.rateMissing && analysis.flatMetrics && (
                  <div className="banner banner-warn" style={{ marginTop: 10, marginBottom: 0 }}>
                    {t.warnings.flatTrap
                      .replace('{flat}', (debt.ratePct ?? 0).toFixed(2))
                      .replace('{flat12}', analysis.flatMetrics.flatTimes12Pct.toFixed(2))
                      .replace('{eff}', analysis.flatMetrics.withFeeEffectiveAprPct.toFixed(2))}
                  </div>
                )}
                {!analysis.rateMissing && analysis.isMinPayTrap && (
                  <div className="banner banner-danger" style={{ marginTop: 10, marginBottom: 0 }}>
                    {t.warnings.minPayTrap.replace(
                      '{share}',
                      analysis.firstMonthInterestSharePct.toFixed(1),
                    )}
                  </div>
                )}
                {!analysis.rateMissing && analysis.isZeroPrincipalReduction && (
                  <div className="banner banner-danger" style={{ marginTop: 10, marginBottom: 0 }}>
                    {t.warnings.zeroPrincipal}
                  </div>
                )}

                {/* Per-debt metrics */}
                {!analysis.rateMissing && (
                  <div className="debt-metrics">
                    <span className="metric-chip">
                      {t.metrics.effApr}:{' '}
                      <strong>{(analysis.effectiveAprPct ?? 0).toFixed(2)}%</strong>
                    </span>
                    <span className="metric-chip">
                      {t.metrics.firstPay}: <strong>{fmt(analysis.firstMonthPayment)}</strong>
                    </span>
                    <span className="metric-chip">
                      {t.metrics.firstInterest}:{' '}
                      <strong>{fmt(analysis.firstMonthInterest)}</strong>
                    </span>
                    <span className="metric-chip">
                      {t.metrics.payoffTime}:{' '}
                      <strong>
                        {analysis.payoffMonths === null
                          ? t.metrics.neverPayoff
                          : `${analysis.payoffMonths} ${t.metrics.monthsUnit} (${(
                              analysis.payoffMonths / 12
                            ).toFixed(1)} ${t.metrics.yearsUnit})`}
                      </strong>
                    </span>
                    <span className="metric-chip">
                      {t.metrics.totalInterest}: <strong>{analysis.payoffMonths === null ? '—' : fmt(analysis.totalInterest)}</strong>
                    </span>
                  </div>
                )}
              </article>
            );
          })}
        </section>
      )}

      {/* Tab 2: Avalanche vs Snowball */}
      {activeTab === 'compare' && (
        <section className="card">
          <h2 style={{ marginTop: 0, fontSize: '1.15rem' }}>{t.compare.title}</h2>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.88rem', marginTop: 4 }}>
            {t.compare.subtitle}
          </p>

          {avalanche.monthlyTotals.length === 0 ? (
            <p style={{ color: 'var(--text-secondary)' }}>{missingRateCount ? t.compare.excluded : t.compare.noValidDebts}</p>
          ) : (
            <>
              {!difference ? (
                <div className="banner banner-warn" role="status">
                  {missingRateCount > 0 && <div>{t.compare.excluded}</div>}
                  {(avalanche.payoffMonths === null || snowball.payoffMonths === null) &&
                    <div>{t.metrics.neverPayoff}</div>}
                </div>
              ) : (
                <div className="kpi-grid" style={{ marginTop: 14 }}>
                  <div className="kpi-box">
                    <div className="kpi-label">{t.compare.interestSaved}</div>
                    <div className="kpi-value tabular" style={{ color: difference.interest < 0 ? 'var(--warn)' : undefined }}>
                      {fmt(difference.interest)}
                    </div>
                  </div>
                  <div className="kpi-box">
                    <div className="kpi-label">{t.compare.monthsSaved}</div>
                    <div className="kpi-value tabular">
                      {difference.months} {t.metrics.monthsUnit}
                    </div>
                  </div>
                </div>
              )}
              <div className="strategy-grid">
                {[
                  {
                    res: avalanche,
                    title: t.compare.avalanche,
                    desc: t.compare.avalancheDesc,
                    color: 'var(--good)',
                  },
                  {
                    res: snowball,
                    title: t.compare.snowball,
                    desc: t.compare.snowballDesc,
                    color: 'var(--warn)',
                  },
                ].map(({ res, title, desc, color }) => (
                  <div key={res.strategy} className="card" style={{ marginBottom: 0 }}>
                    <h3 style={{ marginTop: 0, color }}>{title}</h3>
                    <p style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>{desc}</p>
                    <div style={{ display: 'grid', gap: 6, fontSize: '0.9rem' }}>
                      <div>
                        {t.metrics.payoffTime}:{' '}
                        <strong className="tabular">
                          {res.payoffMonths === null
                            ? t.metrics.neverPayoff
                            : `${res.payoffMonths} ${t.metrics.monthsUnit}`}
                        </strong>
                      </div>
                      <div>
                        {t.metrics.totalInterest}:{' '}
                        <strong className="tabular">{res.payoffMonths === null ? '—' : fmt(res.totalInterest)}</strong>
                      </div>
                      <div>
                        <div style={{ fontWeight: 600, marginTop: 4 }}>{t.compare.payoffOrder}:</div>
                        <ol style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                          {res.payoffOrder.map((id) => (
                            <li key={id}>{debtNameMap.get(id) ?? id}</li>
                          ))}
                        </ol>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <h3 style={{ marginTop: 18, marginBottom: 4, fontSize: '0.98rem' }}>
                {t.compare.chartTitle}
              </h3>
              <PayoffChart
                avalanche={avalanche}
                snowball={snowball}
                avalancheLabel={t.compare.avalanche}
                snowballLabel={t.compare.snowball}
                currency={state.currency}
              />
            </>
          )}
        </section>
      )}

      {/* Tab 3: Flat Rate & Rule of 78 */}
      {activeTab === 'flatApr' && (
        <FlatRateCalculator locale={locale} currency={state.currency} />
      )}

      {/* Tab 4: Consolidation */}
      {activeTab === 'consolidation' && (
        <ConsolidationTool debts={state.debts} locale={locale} currency={state.currency} />
      )}

      <footer className="footer">
        <span>{t.footer}</span>
        <a
          href="https://github.com/Kinfxhk/hk-debt-planner"
          target="_blank"
          rel="noreferrer"
          style={{ color: 'var(--accent)', fontWeight: 600 }}
        >
          GitHub: Kinfxhk/hk-debt-planner
        </a>
      </footer>
    </div>
  );
}

export default App;
