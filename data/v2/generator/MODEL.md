# v2 model API (`data/v2/generator/model.ts`)

```ts
import { buildModel, variantFlags, VARIANTS, contractRent, contractRecovery, concessionAmt, leaseActive, rateAt, maturityNow } from "./model.ts";
import type { Model, Property, Lease, Loan, ... } from "./model.ts"; // all entity types re-exported from model/types.ts
const m: Model = buildModel(20261204, "base"); // or "corvane-paid" | "extension-signed" | "rates-up" | "late-close" | "negative-shuffle"
```

Pure and deterministic: same seed + variant gives the same model (about 60 ms). Everything is fictional.
Conventions: dates `YYYY-MM-DD`, months `YYYY-MM`, money fields end in `_c` (integer cents), rates are decimals.
`m.rng(label)` gives an independent seeded stream per label; use your own labels (e.g. `"docs:lease:L-DAL-TCO-001"`) so you never shift other modules' draws.

## Model fields
| field | type | notes |
|---|---|---|
| `today`, `gl_start`, `last_closed_all` | string | 2026-12-04, 2023-12, 2026-10 |
| `markets` | `Market[]` | 21 US markets (code, city, state, region) |
| `firms`, `people` | `Firm[]`, `Person[]` | HPRP + 3 third-party PM firms; executives (`executive: true`), 8 AMs (`AM-01..08`), 30 PMs, 3 CMs, accountants |
| `vendors` | `Vendor[]` | ~230, category, tax id, optional PM-firm tie |
| `funds` | `Fund[]` | FUND-II, FUND-III, CPIF, JV-NORTHWALL (80/20), JV-TIDEWATER (70/30 → 75/25 from 2025-07-01); `fees` = fee terms (basis, rate, caps); `restricted` = JV partner economics (executives only) |
| `entities` | `LegalEntity[]` | sponsor, funds, JVs, partners, holdcos, property LLCs (`E-<code>`), mezz borrowers, tenant parent `E-CORVH` |
| `ownership` | `OwnershipLink[]` | child → parent, pct, `from`/`to` (effective), `recorded_at`, basis; includes 3 inter-vehicle transfers |
| `properties` | `Property[]` | 150 active + 12 disposed; `acquisition` (price, closing costs, cost allocation, `ic` underwriting table), `disposition`, `suites`, `opex` profile ($/SF by account), `cap_rate`, `am_id`, `pm_id`, `pm_firm_id`, `fund_id` (current), `last_closed` (`2026-10` = Nov still open) |
| `tenants`, `families` | `Tenant[]`, `TenantFamily[]` | tax id, DBA, credit, `family_id` (confirmed only), `duplicate_of`; families list confirmed members with evidence kind and suspected look-alikes |
| `leases` | `Lease[]` | lease chains per suite (renewals via `renewal_of`), `rent_steps`, `escalation`, `concessions`, `options` (notice deadlines), `recovery` (method, pools, share, base year, cap, exclusions, gross-up, admin fee, yearly `estimates`), `amendments` (signed/effective/recorded), `payment` profile (behaviour that drives receipts), guarantor |
| `lenders`, `loans`, `guaranties`, `draws` | | loans incl. pools, construction, mezz, subscription line, 15 historical; `amendments` (drafted/signed/effective/recorded, executed flag), `extensions` (conditions, notice window, status), `covenants` (contract-specific `definition`), `rate_cap`, `payoff`, `cross_default_clause`, `schedule` (monthly open/rate/interest/principal/draw/close through 2026-11) |
| `projects` | `CapitalProject[]` | budget lines (original/revised), commitments (POs), invoices (retainage, posted/paid dates), milestones (planned/forecast/actual), status, % complete, `loan_id` for construction |
| `appraisals` | `Appraisal[]` | acquisition + annual marks + external appraisals; latest 2026-09-30 per active asset |
| `sofr` | `Record<month, rate>` | 1M Term SOFR path (rates-up: +150 bps from 2026-07) |
| `seeds` | `Seeds` | planted situations (private; consumed by writers and the answer key, never exported) |
| `idmap` | | negative-shuffle id remap (identity otherwise) |

## Helpers
- `contractRent(lease, monthIndex)`, `concessionAmt`, `contractRecovery`, `leaseActive` (month index = `year*12 + month-1`, see `lib.ts` `ym`/`mIdx`).
- `rateAt(loan, monthIndex, m.sofr)`, `maturityNow(loan)` (latest executed maturity).

## Story continuity (v1 ids kept)
Properties DAL-TCO … NSH-HVC, tenants T-1001 … T-1604, leases L-DAL-TCO-001 etc., loans LN-01 … LN-10 with v1 terms. LN-01's extension amendment `LN-01-A1` is an unsigned draft (`executed: false`, drafted 2026-10-15) except in `extension-signed`.
New: KCY-MRD (JV-Northwall) with Corvane Freight Midwest (T-3101) in the Harborline JV-Northwall pool.

## Documents builder notes
Write documents from `leases[].amendments`, `loans[].amendments/extensions/payoff/rate_cap`, `guaranties`, `funds[].fees` and `partners`, `ownership` (transfer amendments), `properties[].acquisition.ic` (IC memos), `projects` (capital approval memos), `appraisals`. Use the `recorded_at`/`recorded_date` values as upload dates where documents arrive late.
