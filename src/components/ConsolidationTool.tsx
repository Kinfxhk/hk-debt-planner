import { useState } from 'react';
import { compareConsolidation, type DebtItem } from '../lib/debtMath';
import { COPY, type Locale } from '../lib/i18n';

interface ConsolidationToolProps {
  debts: DebtItem[];
  locale: Locale;
  currency: string;
}

export function ConsolidationTool({ debts, locale, currency }: ConsolidationToolProps) {
  const t = COPY[locale].consolidation;
  const activeValidDebts = debts.filter(
    (d) => d.active && d.principal > 0 && !d.rateUnknown && d.ratePct !== null,
  );

  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    activeValidDebts.map((d) => d.id),
  );
  const [model, setModel] = useState<'flat' | 'apr'>('flat');
  const [ratePct, setRatePct] = useState(0.45);
  const [termMonths, setTermMonths] = useState(48);
  const [annualFeePct, setAnnualFeePct] = useState(0);
  const [oneTimeFee, setOneTimeFee] = useState(0);

  const toggleId = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  // Keep selectedIds synced to valid IDs if user switched scenario
  const validSelectedIds = selectedIds.filter((id) =>
    activeValidDebts.some((d) => d.id === id),
  );
  const effectiveSelectedIds =
    validSelectedIds.length > 0 ? validSelectedIds : activeValidDebts.map((d) => d.id);

  const cmp = compareConsolidation(debts, effectiveSelectedIds, {
    model,
    ratePct,
    termMonths,
    annualFeePct,
    oneTimeFee,
  });

  const fmt = (n: number) =>
    `${currency} ${n.toLocaleString('en-HK', { maximumFractionDigits: 0 })}`;

  return (
    <div className="card">
      <h2 style={{ marginTop: 0, fontSize: '1.15rem' }}>{t.title}</h2>
      <p style={{ color: 'var(--text-secondary)', fontSize: '0.88rem', marginTop: 4 }}>
        {t.subtitle}
      </p>

      <div style={{ marginTop: 12 }}>
        <div style={{ fontSize: '0.82rem', fontWeight: 700, marginBottom: 6 }}>
          {t.selectDebts}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {activeValidDebts.map((d) => {
            const checked = effectiveSelectedIds.includes(d.id);
            return (
              <label
                key={d.id}
                className="pill"
                style={{ cursor: 'pointer', borderColor: checked ? 'var(--accent)' : undefined }}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleId(d.id)}
                />
                <span>
                  {d.name} ({fmt(d.principal)})
                </span>
              </label>
            );
          })}
        </div>
      </div>

      <div className="debt-grid" style={{ marginTop: 14 }}>
        <div className="field">
          <label htmlFor="bt-model">{t.newLoanType}</label>
          <select
            id="bt-model"
            value={model}
            onChange={(e) => {
              const next = e.target.value as 'flat' | 'apr';
              setModel(next);
              setRatePct(next === 'flat' ? 0.45 : 8.5);
            }}
          >
            <option value="flat">{COPY[locale].modelShort.flat}</option>
            <option value="apr">{COPY[locale].modelShort.apr}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="bt-rate">
            {model === 'flat' ? t.newRateFlat : t.newRateApr}
          </label>
          <input
            id="bt-rate"
            type="number"
            min={0}
            step={0.05}
            value={ratePct}
            onChange={(e) => setRatePct(Math.max(0, Number(e.target.value) || 0))}
          />
        </div>
        <div className="field">
          <label htmlFor="bt-term">{t.newTerm}</label>
          <input
            id="bt-term"
            type="number"
            min={1}
            max={120}
            value={termMonths}
            onChange={(e) => setTermMonths(Math.max(1, Math.round(Number(e.target.value) || 1)))}
          />
        </div>
        <div className="field">
          <label htmlFor="bt-annfee">{t.newAnnualFee}</label>
          <input
            id="bt-annfee"
            type="number"
            min={0}
            step={0.1}
            value={annualFeePct}
            onChange={(e) => setAnnualFeePct(Math.max(0, Number(e.target.value) || 0))}
          />
        </div>
        <div className="field">
          <label htmlFor="bt-onefee">{t.oneTimeFee}</label>
          <input
            id="bt-onefee"
            type="number"
            min={0}
            step={500}
            value={oneTimeFee}
            onChange={(e) => setOneTimeFee(Math.max(0, Number(e.target.value) || 0))}
          />
        </div>
      </div>

      {!cmp ? (
        <p style={{ marginTop: 14, color: 'var(--text-secondary)' }}>{t.selectPrompt}</p>
      ) : (
        <div style={{ marginTop: 16 }}>
          <div
            className={`banner ${cmp.netInterestSavings >= 0 ? 'banner-good' : 'banner-danger'}`}
          >
            {cmp.netInterestSavings >= 0 ? t.worthIt : t.notWorthIt}
          </div>

          <div
            tabIndex={0}
            role="region"
            aria-label={t.title}
            className="table-wrapper"
          >
            <table className="data-table">
              <thead>
                <tr>
                  <th></th>
                  <th>{t.currentTotal}</th>
                  <th>{t.newLoan}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>{t.monthlyPay}</td>
                  <td data-label={t.currentTotal} className="tabular">
                    {fmt(cmp.currentMonthlyPayment)}
                  </td>
                  <td data-label={t.newLoan} className="tabular">
                    {fmt(cmp.newMonthlyPayment)}
                  </td>
                </tr>
                <tr>
                  <td>{t.totalCost}</td>
                  <td data-label={t.currentTotal} className="tabular">
                    {fmt(cmp.currentTotalInterest)}
                  </td>
                  <td data-label={t.newLoan} className="tabular">
                    {fmt(cmp.newTotalInterestAndFees)}
                  </td>
                </tr>
                <tr>
                  <td>{t.effApr}</td>
                  <td data-label={t.currentTotal} className="tabular">
                    —
                  </td>
                  <td data-label={t.newLoan} className="tabular">
                    {cmp.newEffectiveAprPct.toFixed(2)}%
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="kpi-grid" style={{ marginTop: 14, marginBottom: 0 }}>
            <div className="kpi-box">
              <div className="kpi-label">{t.monthlyDiff}</div>
              <div
                className="kpi-value tabular"
                style={{
                  color: cmp.monthlyCashflowDiff >= 0 ? 'var(--good)' : 'var(--warn)',
                }}
              >
                {cmp.monthlyCashflowDiff >= 0 ? '+' : ''}
                {fmt(cmp.monthlyCashflowDiff)}
              </div>
            </div>
            <div className="kpi-box">
              <div className="kpi-label">{t.netSavings}</div>
              <div
                className="kpi-value tabular"
                style={{
                  color: cmp.netInterestSavings >= 0 ? 'var(--good)' : 'var(--danger)',
                }}
              >
                {cmp.netInterestSavings >= 0 ? '+' : ''}
                {fmt(cmp.netInterestSavings)}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
