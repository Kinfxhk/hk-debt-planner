import { useState } from 'react';
import { clampTerm, MAX_SIM_MONTHS, calculateFlatLoan, calculateRuleOf78 } from '../lib/debtMath';
import { COPY, type Locale } from '../lib/i18n';

interface FlatRateCalculatorProps {
  locale: Locale;
  currency: string;
}

export function FlatRateCalculator({ locale, currency }: FlatRateCalculatorProps) {
  const t = COPY[locale].flatTool;
  const tw = COPY[locale].warnings;

  const [principal, setPrincipal] = useState(150000);
  const [flatRate, setFlatRate] = useState(0.14);
  const [termMonths, setTermMonths] = useState(24);
  const [annualFee, setAnnualFee] = useState(0);
  const [monthsPaid, setMonthsPaid] = useState(12);

  const flat = calculateFlatLoan(principal, flatRate, termMonths, annualFee);
  const r78 = calculateRuleOf78(principal, flatRate, termMonths, monthsPaid);

  const fmt = (n: number) =>
    `${currency} ${n.toLocaleString('en-HK', { maximumFractionDigits: 2, minimumFractionDigits: 0 })}`;

  return (
    <div>
      <div className="card">
        <h2 style={{ marginTop: 0, fontSize: '1.15rem' }}>{t.title}</h2>
        <p style={{ color: 'var(--text-secondary)', fontSize: '0.88rem', marginTop: 4 }}>
          {t.subtitle}
        </p>

        <div className="debt-grid" style={{ marginTop: 14 }}>
          <div className="field">
            <label htmlFor="flat-p">{t.principal}</label>
            <input
              id="flat-p"
              type="number"
              min={0}
              step={1000}
              value={principal}
              onChange={(e) => setPrincipal(Math.max(0, Number(e.target.value) || 0))}
            />
          </div>
          <div className="field">
            <label htmlFor="flat-r">{t.flatRate}</label>
            <input
              id="flat-r"
              type="number"
              min={0}
              step={0.01}
              value={flatRate}
              onChange={(e) => setFlatRate(Math.max(0, Number(e.target.value) || 0))}
            />
          </div>
          <div className="field">
            <label htmlFor="flat-n">{t.term}</label>
            <input
              id="flat-n"
              type="number"
              min={1}
              max={MAX_SIM_MONTHS}
              value={termMonths}
              onChange={(e) => {
                const v = clampTerm(Number(e.target.value));
                setTermMonths(v);
                if (monthsPaid > v) setMonthsPaid(v);
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="flat-fee">{t.annualFee}</label>
            <input
              id="flat-fee"
              type="number"
              min={0}
              step={0.1}
              value={annualFee}
              onChange={(e) => setAnnualFee(Math.max(0, Number(e.target.value) || 0))}
            />
          </div>
        </div>

        <p className="assumptions">{t.assumptions}</p>
        {!Number.isFinite(flat.withFeeEffectiveAprPct) ? (
          <div role="alert" className="banner banner-warn">{t.invalid}</div>
        ) : (
          <>
            <div className="banner banner-warn" style={{ marginTop: 14, marginBottom: 10 }}>
              {tw.flatTrap
                .replace('{flat}', flatRate.toFixed(2))
                .replace('{flat12}', flat.flatTimes12Pct.toFixed(2))
                .replace('{eff}', flat.withFeeEffectiveAprPct.toFixed(2))}
            </div>

            <div className="kpi-grid" style={{ marginTop: 12, marginBottom: 0 }}>
              <div className="kpi-box">
                <div className="kpi-label">{t.monthlyPmt}</div>
                <div className="kpi-value tabular">{fmt(flat.totalMonthlyPayment)}</div>
                {flat.monthlyFee > 0 && (
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                    {t.basePmt}: {fmt(flat.baseMonthlyPayment)} + {t.feePmt}: {fmt(flat.monthlyFee)}
                  </div>
                )}
              </div>
              <div className="kpi-box">
                <div className="kpi-label">{t.trueEffApr}</div>
                <div className="kpi-value tabular" style={{ color: 'var(--danger)' }}>
                  {flat.withFeeEffectiveAprPct.toFixed(2)}%
                </div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                  {t.trueNomApr}: {flat.withFeeNominalAprPct.toFixed(2)}%
                </div>
              </div>
              <div className="kpi-box">
                <div className="kpi-label">{t.flatX12}</div>
                <div className="kpi-value tabular" style={{ color: 'var(--text-muted)' }}>
                  {flat.flatTimes12Pct.toFixed(2)}%
                </div>
              </div>
              <div className="kpi-box">
                <div className="kpi-label">{t.totalIntFee}</div>
                <div className="kpi-value tabular">
                  {fmt(flat.totalInterest + flat.totalFees)}
                </div>
              </div>
            </div>
          </>
        )}
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0, fontSize: '1.05rem' }}>{t.rule78Title}</h3>
        <p style={{ color: 'var(--text-secondary)', fontSize: '0.86rem', marginTop: 4 }}>
          {t.rule78Desc}{' '}
          <a href="https://www.hkma.gov.hk/eng/smart-consumers/personal-credit/" target="_blank" rel="noreferrer">
            {t.hkma}
          </a>
        </p>

        <div className="field" style={{ maxWidth: 240, marginTop: 10 }}>
          <label htmlFor="r78-paid">
            {t.monthsPaid} (0 – {termMonths})
          </label>
          <input
            id="r78-paid"
            type="number"
            min={0}
            max={termMonths}
            value={monthsPaid}
            onChange={(e) =>
              setMonthsPaid(Math.max(0, Math.min(termMonths, Math.round(Number(e.target.value) || 0))))
            }
          />
        </div>

        <div className="kpi-grid" style={{ marginTop: 14, marginBottom: 0 }}>
          <div className="kpi-box">
            <div className="kpi-label">{t.earnedInt}</div>
            <div className="kpi-value tabular">{fmt(r78.earnedInterest)}</div>
          </div>
          <div className="kpi-box">
            <div className="kpi-label">{t.unearnedInt}</div>
            <div className="kpi-value tabular" style={{ color: 'var(--good)' }}>
              {fmt(r78.unearnedInterest)}
            </div>
          </div>
          <div className="kpi-box">
            <div className="kpi-label">{t.remainingPrin}</div>
            <div className="kpi-value tabular">{fmt(r78.remainingPrincipal)}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
