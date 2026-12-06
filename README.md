# HK Debt Payoff Planner (香港債務還款規劃器)

100% client-side, privacy-first Hong Kong debt payoff planner built with React, TypeScript, and Vite.

**Live App:** https://kinfxhk.github.io/hk-debt-planner/

## Features

- **4 Real Hong Kong Debt Math Models**:
  1. **APR (Reducing Balance / 息隨本減)**
  2. **Flat Rate (月平息)** with true **IRR-based Effective & Nominal APR** + **Rule of 78 (78 法則)** early settlement estimator
  3. **Credit Card Min Pay** trap detector (interest deducted first, 15–20+ year warning)
  4. **Interest-Only / Simple Daily Rate (財仔只還息)** with zero-principal-reduction warning
- **Avalanche vs Snowball** side-by-side comparison ranked by true IRR APR (never misled by flat rate × 12)
- **Balance Transfer / Debt Consolidation** calculator (including annual & one-time handling fees)
- **1-Click Anonymized HK Scenarios** (Tax Loan vs P-Loan, Credit Card Min Pay, 58% Finance Co, Consolidation)
- **Local-first**: `localStorage` auto-save + JSON export/import (backward-compatible with `pfd-debt-planner-v1` backups)
- **Bilingual (繁體中文 / English)** & **Light / Dark mode** (`color-scheme: light dark` + `light-dark()`)

## Development

```bash
npm install
npm test
npm run build
```

## License

MIT
