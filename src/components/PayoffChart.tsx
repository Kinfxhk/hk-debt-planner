import type { StrategyResult } from '../lib/debtMath';

interface PayoffChartProps {
  avalanche: StrategyResult;
  snowball: StrategyResult;
  avalancheLabel: string;
  snowballLabel: string;
  currency: string;
}

export function PayoffChart({
  avalanche,
  snowball,
  avalancheLabel,
  snowballLabel,
  currency,
}: PayoffChartProps) {
  const maxMonths = Math.max(
    avalanche.monthlyTotals.length,
    snowball.monthlyTotals.length,
    1,
  );
  const maxBalance = Math.max(
    avalanche.initialBalance,
    snowball.initialBalance,
    ...avalanche.monthlyTotals.map((p) => p.totalBalance),
    ...snowball.monthlyTotals.map((p) => p.totalBalance),
    1,
  );

  const width = 680;
  const height = 230;
  const padL = 64;
  const padR = 20;
  const padT = 18;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const toPath = ({ initialBalance, monthlyTotals }: StrategyResult) => {
    return [{ month: 0, totalBalance: initialBalance }, ...monthlyTotals]
      .map((p, idx) => {
        const x = padL + (p.month / maxMonths) * plotW;
        const y = padT + (1 - p.totalBalance / maxBalance) * plotH;
        return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  };

  return (
    <div className="chart-box">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', maxWidth: '680px', height: 'auto', display: 'block' }}
        role="img"
        aria-label={`${avalancheLabel} vs ${snowballLabel}`}
      >
        {/* Grid lines */}
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const y = padT + t * plotH;
          const val = Math.round(maxBalance * (1 - t));
          return (
            <g key={t}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke="currentColor"
                strokeOpacity={0.12}
              />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                fontSize="11"
                fill="currentColor"
                opacity={0.65}
              >
                {val >= 1000 ? `${Math.round(val / 1000)}k` : val}
              </text>
            </g>
          );
        })}

        {/* X-axis ticks */}
        {(maxMonths === 1 ? [0, 1] : [0, Math.round(maxMonths / 2), maxMonths]).map((m) => {
          const x = padL + (m / maxMonths) * plotW;
          return (
            <text
              key={m}
              x={x}
              y={height - 10}
              textAnchor="middle"
              fontSize="11"
              fill="currentColor"
              opacity={0.65}
            >
              {m}m
            </text>
          );
        })}

        {/* Snowball curve */}
        <path
          d={toPath(snowball)}
          fill="none"
          stroke="var(--warn)"
          strokeWidth={2.5}
          strokeDasharray="6 4"
        />

        {/* Avalanche curve */}
        <path
          d={toPath(avalanche)}
          fill="none"
          stroke="var(--good)"
          strokeWidth={2.75}
        />

        {/* Legend */}
        <g transform={`translate(${padL + 10}, ${padT + 6})`}>
          <line x1={0} y1={6} x2={18} y2={6} stroke="var(--good)" strokeWidth={3} />
          <text x={24} y={10} fontSize="12" fill="currentColor" fontWeight="600">
            {avalancheLabel} ({currency})
          </text>
          <line
            x1={210}
            y1={6}
            x2={228}
            y2={6}
            stroke="var(--warn)"
            strokeWidth={2.5}
            strokeDasharray="6 4"
          />
          <text x={234} y={10} fontSize="12" fill="currentColor" fontWeight="600">
            {snowballLabel}
          </text>
        </g>
      </svg>
    </div>
  );
}
