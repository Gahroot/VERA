# Ground truth (independent)

Answers that VERA's release gate checks against. They are computed by a separate code path
(`compute.py`, Python 3 standard library only). It reads **only** the raw exports:

- `data/synthetic/raw/` (accounting CSVs, tracker JSON boards, document markdown with front-matter and § clauses)
- `data/synthetic/variants/<name>/raw/`

It never reads VERA's engine (`apps/server`) or the generator (`data/synthetic/generator/*.ts`).
STORY.md was used only to write ANOMALIES.md. No figure is copied from it.

## Run

```bash
cd /Users/groot/VERA
python3 data/ground-truth/compute.py                      # base   -> data/ground-truth/answers.json
python3 data/ground-truth/compute.py --variant=dallas-refi # one    -> answers.dallas-refi.json
python3 data/ground-truth/compute.py --all                # base + every folder in data/synthetic/variants/
```

Each run prints a short headline summary. The script exits non-zero if a raw root is missing.

## Files

| File | What |
|---|---|
| `compute.py` | the computation, in sections: properties, loans, Corvane/Dallas, receivables, leasing, rent roll vs GL, cost anomalies, conflicts/coverage, consistency scan |
| `answers.json`, `answers.<variant>.json` | output. Money in USD with 2 decimals, ratios with 4 decimals; `headline` holds the gate's key numbers |
| `DEFINITIONS.md` | formula, period, inclusions, exclusions and rounding for each metric |
| `ANOMALIES.md` | each planted anomaly → the records that show it → the expected finding with exact figures; plus unintended inconsistencies |

As-of date is 2026-11-30 (books, rent rolls, aging); today is 2026-12-04 (maturity horizon, notice windows).

## Built-in self-checks (in `answers*.json` → `checks` and elsewhere)

- Income statement equals GL detail for every property/month/NOI and interest account (`income_statement_vs_gl_max_abs_diff` = 0.00).
- Every file's SHA-256 matches `manifest.json` (`manifest_sha256_mismatches` is empty).
- The tenant ledger, re-aged invoice by invoice, reconciles to the AR aging for every tenant (`receivables.all_tenants_reconcile`).
- GL interest equals principal × rate ÷ 12 (30/360, per each agreement's §2.4) for every fixed-rate loan (`interest_day_count_check`).
- Compliance certificates and IC memo DSCRs are compared with the books (`ties`).
