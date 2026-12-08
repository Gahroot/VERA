# VERA data

All data here is **synthetic**. Halvorsen Pike Realty Partners and every person, tenant, lender, property and figure are fictional. The fixed story (ids, terms, targets and planted findings) is in `synthetic/STORY.md`.

## Regenerate

```sh
pnpm tsx data/synthetic/generator/generate.ts            # base -> data/synthetic/raw/
pnpm tsx data/synthetic/generator/generate.ts --variant=corvane-paid
pnpm tsx data/synthetic/generator/generate.ts --all      # base + all three variants
```

The output is deterministic (seed 20261204, see `generator/lib.ts`), so the same code always writes byte-identical files. Each raw root has a `manifest.json` with `synthetic: true`, `as_of`, `variant`, and each file's path, row count and sha256. CSVs have no comment header, so the synthetic marker lives in the manifest (and as `"synthetic": true` in the tracker JSON). Every run prints a quick self-check of the story targets. This is not ground truth; that lives in `ground-truth/`.

## Generator modules (`synthetic/generator/`)

| File | Role |
|---|---|
| `lib.ts` | seeded RNG, month helpers, integer-cent money, CSV writer |
| `model.ts` | story constants (properties, loans, named tenants and leases), filler tenants and leases, loan schedules, variant flags |
| `accounting.ts` | builds the journals, then writes every accounting file; opex is tuned so the DAL-TCO and LN-03 DSCR targets hold |
| `tracker.ts` | Monday-style board exports |
| `check.ts` | self-check printed after each run |
| `generate.ts` | entry point: writes the files, copies `documents-src/**` to `raw/documents/`, applies the variant overlays `overlays/<variant>/documents/**`, writes the manifest |

## Files (`synthetic/raw/`)

**accounting/** (Yardi-style; join on property code, `T-xxxx`, `L-<prop>-nnn`, `LN-xx`)
- `properties.csv`, `tenants.csv` (parent_name is always blank), `leases.csv` (status Active / Moved Out, move_out), `chart_of_accounts.csv` (in_noi flag)
- `rent_roll_YYYY-MM.csv`: month-end, Nov 2025 to Nov 2026, with VACANT rows; occupancy = Occupied area_sf / sum area_sf. DEN-SPI's last roll is 2026-09 and NSH-HVC's is 2026-10.
- `gl_detail_YYYY-MM.csv`: Dec 2024 to Nov 2026 (NSH-HVC ends 2026-10). Debits and credits balance per journal_id.
- `income_statement_monthly.csv`: summed from the GL, natural sign. NOI = Revenue - Operating Expense; interest is a separate line.
- `balance_sheet_2026-11.csv`: per property at its last close; notes payable split current / long-term by maturity. `notes_payable_2026.csv` gives the same split monthly by loan.
- `ar_aging_2026-11-30.csv` (0-30 / 31-60 / 61-90 / 91+) and `tenant_ledger.csv` (charges and receipts with applied_to), which reconcile exactly per tenant.
- `payables_open_2026-11-30.csv`: invoices open at 2026-11-30, plus 2026 capital/roof/replacement invoices already paid (status PAID).
- `budget_2026.csv`, `construction_jobs.csv` (original / revised / invoiced per job line).

**tracker/** (Monday-style, exported 2026-12-03T17:42:00Z): `loan_master.json`, `property_list.json`, `leasing_pipeline.json`, `capex_projects.json`, `tenant_watchlist.json`. Shape: `{board, columns, items:[{id,name,group,column_values:[{id,text,value}],updated_at}]}`.

**documents/**: copied from `generator/documents-src/`.

## Variants (`synthetic/variants/<name>/raw/`, same layout)

| Variant | Record changes |
|---|---|
| `corvane-paid` | T-1001 pays all arrears (Apr-Nov 2026) on 2026-11-20, so T-1001 drops out of the aging; the watchlist note changes; document overlay |
| `extension-signed` | LN-01 extension executed 2026-11-15: 0.25% fee posted, the note is reclassified long-term (maturity 2028-08-31), the tracker last_updated moves; executed extension document overlay |
| `dallas-refi` | LN-01 spread is SOFR + 3.75% from 2026-09-01: higher GL interest and lower DSCR (about 1.26x); tracker spread 3.75%; document overlay |
