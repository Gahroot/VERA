# v2 independent ground truth

`compute.py` recomputes answers for `acceptance/questions.json` from the raw exports only
(`data/v2/raw/`, `data/v2/variants/<name>/raw/`): accounting CSVs, `documents/*.md` + `documents/index.csv`,
and `tracker/*.json` boards and review snapshots. It never reads the generator or the server store/engine.
Python 3 standard library, `Decimal` arithmetic.

    python3 data/v2/ground-truth/compute.py --all            # every variant -> <variant>/answers.json
    python3 data/v2/ground-truth/compute.py --variant base

Each run asserts: GL debits equal credits; on base, the 2026-11-30 aging for T-1001 is 1,720,083.30 with
1,215,416.65 at 91+, and T-2001 is 354,000.00.

## Answer key use
`data/v2/answer-key/<variant>/seeds.json` is read **only** to fill `must_flag` (records of planted seeds) and
`must_not_flag` (records of negative controls). Every number comes from the raw data. Each run also prints and
writes `<variant>/seed_detection.json`, which records whether our own detectors find each seed:
detected / MISSED / control ok / FALSE POSITIVE / no detector.

## Library (importable; no work at import time)
- `Raw(root)` reads the exports. `Ctx(raw)` holds `today`, `nbm` (NOI by property, period and group), `loans`,
  `appr`, `bal_today`, `closed_through`, `aging_date`, `aging`, `latest_rr` and `cache`. It also has
  `loans_on(prop)`, `tenant_aging()` and the lazy `findings`, a list of
  `{kind, keys, property, amount, detail, ...}` from `all_findings`.
- AR aging (gross; credit memos not netted), NOI T1/T3/T12/YTD (posting-date and effective-date views),
  occupancy, loan terms (executed documents only), DSCR, debt yield and LTV under each loan's own
  definitions, maturities.
- Detectors: `det_payables`, `det_gl_patterns`, `det_intercompany`, `det_billing` (lease contract vs invoices
  vs rent roll), `det_cash`, `det_recoveries` (lease clauses vs reconciliations), `det_debt`, `det_covenants`,
  `det_capital`, `det_tracker`, `det_underwriting` (IC memos), `det_identity`, `det_lease_changes`,
  `det_late_payers`.
- Q31–Q60 come from `q31_60.py` (`answers(ctx, variant)`) if it is present; otherwise from local builders or pending.

## What each answer depends on (Q01–Q30)
| Q | Data |
|---|---|
| Q01 | all detectors |
| Q02, Q30 | tenants, leases, guaranties, estoppels, aging, write-offs, watchlist board |
| Q03, Q11, Q15, Q16, Q22 | invoices, receipts, credits, rent rolls, lease documents and amendments, GL |
| Q04, Q26, Q29 | loan agreements and amendments, payoff letters, rate caps, GL loan balances, loan master board |
| Q05 | tracker boards vs property master, loan register, leases, rent rolls |
| Q06, Q07, Q08 | IC memos, basis ledger, appraisals, GL NOI, review snapshots |
| Q09 | loan, lease and recovery documents vs records |
| Q12 | recovery terms, pools and reconciliations, lease clauses, payables |
| Q13, Q14 | aging, receipts, write-offs, rent roll, leasing pipeline board |
| Q17, Q18, Q21, Q23, Q24 | GL (manual entries and reversals), payables, basis ledger, intercompany balances |
| Q19 | budgets (no detector yet; seed OPS-065 has none) |
| Q20, Q28 | job cost lines and invoices, construction draws, capex board |
| Q25, Q27 | loan agreements (collateral, Article 1/7 definitions), GL, appraisals |

## Answer-key policy (`key_policy.py`)
Both `compute.run` and `q31_60.answers` apply this pass after the builders run, so the answers file and the self-test see the same key.
The key requires what a question actually asks. Where the question leaves a choice open, the key also accepts reasonable alternatives.
Numbers still come only from raw data. Seeds only decide flags.

- **C1, no contradictions.** No id may be in both `must_flag` and `must_not_flag`. A control drops out of a question when that id
  is a planted issue there, is already flagged, or appears in one of the key's own number labels. Controls stay scoped to the issue
  they test. Example: LN-22 is a valid "extension window later" control, but its term change is a real Q26 item.
- **C2, resolved items.** Loans repaid or extended after maturity (LN-49, LN-56) and seeds marked `resolved_in_variant` are never
  `must_flag`. They go to `may_flag`, and their `maturity_passed_*` numbers become optional.
- **C3, controls the data contradicts.** FOR-020 (L-SAN-SHT-005 / T-6142, "credited next month") is not used as a control.
  Credit memo CM-SAN-SHT-202609-002 is 10,399.06 but the duplicate charge is 10,588.10, which leaves 189.04. The item moves to
  `may_flag`.
- **Question scope** (`SCOPE` in `key_policy.py`):
  - **Seeds required only where the question implies them:**
    - Q02: related-entity families CON-001/003/005.
    - Q07: nothing required, because the investigator picks the decisions.
    - Q09: contractual seeds only.
    - Q14: lease expirations (TRA-067) only.
    - Q21: opex/capex misclassification only. The V-0046 incident cluster belongs to Q34.
  - **Modeled assumptions are optional:**
    - Q20/Q28: EAC and remaining-cost figures.
    - Q31: implied SOFR.
    - Q35: gains on disposition, which use IC-memo prices.
    - Q36: board aggregates.
    - Q60: stress gaps and movers.
    - Q44: `must_flag` and required numbers only for assets that show no NOI improvement against both baselines (IC Year-1 and prior T12).
  - **Config fixes:**
    - Q51: signal counts are optional, and only assets ranked above the tie at #5 stay `must_flag`.
    - Q53: any reproduced largest finding is accepted, so all of its numbers are optional.
    - Q58: the day count is optional.
    - Q59: the withheld count is optional.
    - Q42: `must_flag` = open-period properties that beat budget.
    - `acceptance/questions.json`: `minSystemsCited` = 1 for Q42, Q43 and Q54 (their data is all accounting).
- **`alternates: [values]`** on a number entry lists other values the grader accepts, with the same tolerance. They are used where
  the question doesn't fix a window or definition:
  - Q04/Q29 principal: register primary, GL alternate.
  - Q14 lease count: rent roll vs lease master, 24 months vs end of the calendar year.
  - Q17 same-store: closed vs latest-reported end period, full-history vs year-over-year windows.
  - Q25/Q56 principal: GL primary, register alternate.
  - Q44 candidate count.
  - Q45: 6/18/24-month windows. `must_flag` = items in both the 6- and 12-month windows.
  - Q60 scope count: excluding loans already matured.
  - Every `LN-xx` balance number where the register and GL differ.

### Q04 principal basis
Both bases cover the same 32 loans maturing within 36 months. The loan register (`balance_2026_11`, lender-reported) totals
597,569,321.42. GL accounts 2500/2510/2520 total 574,656,919.92. The 22.9M gap comes from two loans:
- **LN-11 (pool):** the GL books only the KCY-MRD and SLC-CDC allocations, 18.2M against 38.8M.
- **LN-14 (construction):** the GL is 2,920,500.00, while funded draws in `construction_draws.csv` are 5,232,901.50.

The Q3 compliance certificates match the register (LN-11 38.8M, LN-14 5,215,848.50 at 2026-09-30). LN-12 differs the same way.
The **register is primary for maturity questions (Q04/Q29)** and the GL is an alternate. Q25/Q56 keep the GL as primary, with the
register as an alternate.

### Round 2
- **`must_flag` entry forms.** An entry is an id, a **list of equivalent ids** (any one satisfies it), or `{id, keywords}`, which
  is used for a required concept. `equivalence_links` builds the lists from raw data:
  - a lease and its tenant (`leases.csv`; a tenant only links to leases that are seed records);
  - an amendment or document and its base record (`X-A1`, `DOC-XXX-X`, `IC-X` -> `X`).

  Examples: `["L-DAL-TCO-001", "L-DAL-TCO-001-A2", "T-1001"]`, `["LN-22", "LN-22-A1"]`, `["HOU-GLP", "IC-HOU-GLP"]`. The `SCOPE`
  `must_groups` setting merges ids that any one of can satisfy. Q56: `["LN-03", "LN-11", "LN-12", "LN-13"]` (any multi-collateral
  loan) and `["T-4960", "T-5120"]`.
- **Controls scoped to their issue** (`CONTROL_SCOPE`):
  - FOR-017 (DEN-NTX, standard accrual reversals) is `must_not_flag` only in Q03, Q17, Q22 and Q24, the reversal questions.
    Elsewhere it is neutral.
  - OPS-076 (RDU-CSC / T-6429, two of three signals) is a control only in Q37. Elsewhere its records are `may_flag`, because the
    arrears are real.
- **Optional:**
  - Q19: no single open property is required.
  - Q25: `must_flag` is the LN-17 collateral mismatch only. Tenant ids and names are optional entities.
  - Q06: IC memo and document ids are optional entities; property codes suffice.
  - Q59: the question names no asset manager, so all persona numbers and entities are optional. The only required item is the
    concept `{id: "per-asset-manager scoping", keywords: [...]}`.
- **More alternates:**
  - `occupied_unbilled` findings also accept the base-rent-only amount, recoveries excluded. L-DEN-DPL-002: 489,614.04 vs 670,308.57
    (Q01/Q03/Q11/Q15).
  - Q37: the T3 change (annualised ÷ 4) is accepted for each annualised T3 NOI decline.
  - Q17: alternates include T12 ending 2026-11 (latest reported) and year-over-year windows.
  - Q23: the basis total also accepts the total through 2026-11, as of today, and by effective date. The distinct values are listed.

### Round 3
- **Quota entry** in `must_flag`: `{"any_of": [ids...], "min": N}` is satisfied when at least N of the ids are flagged.
  Q54 uses `{"any_of": <the 25 open properties>, "min": 10}`; the count of 25 stays required.
- **Control scope:** FOR-008 (HOU-IPX, two legitimate insurance invoices) is a control only in Q03, the duplicate-charge question.
  Elsewhere it is neutral, and it can be required (Q54). Separately, a control becomes neutral in any question where a related
  record is flagged. Related records come from `related_links` (`construction_draws.csv`, project <-> funding loan): CP-SAN-VLS-DEV
  is not a control wherever LN-14 or its draws are findings (Q01, Q08, Q20, Q28).
- **`minSystemsCited` = 1** for Q17, Q19, Q21 and Q24, whose data is all GL.
- **Q42:** 1,080,560.89 is the **sum of favourable variances at the open properties that beat budget**. The net over all 25 open
  properties, 1,024,770.34, is accepted as an alternate.
- **Q46:** the 95-day staleness cutoff is ours. Counts at 60, 90 and 120 days are alternates when they differ; the notes list them
  (on base they all equal 1).
- **Q50:** rent including recoveries (base + `monthly_recoveries` from the rent roll) is an alternate for the monthly rent and for
  rent lost over 3, 6 and 12 months.
- **Q56:** the November reported basis is a further alternate. It uses the November notes-payable balance per loan, except pools
  whose GL books only part of the collateral, which use the lender (register) balance. The naive sum links each property through
  the register **or** the agreement collateral, so LN-17 counts for both TPA-ILC and TPA-GIC. Result: 1,161,539,535.96 /
  1,598,964,778.03 / 437,425,242.07.
- **Q60:** the in-scope count of 33 (GL balance > 0, which includes the past-due LN-61) also accepts 32 (future maturities only)
  and 34 (loan register: every loan not repaid or refinanced, which adds the zero-balance LN-76).
- **Q13 portfolio gross AR:** the primary figure, 6,355,525.65, is recomputed from invoices less receipts, with credit memos
  excluded. The exported aging report (`ar_aging_2026-11-30.csv`) gives positive tenant balances of 6,209,715.53 (net
  5,466,279.99). The positive-balance total is accepted as an alternate, computed in `ans_aging` from the export. No other
  question requires a portfolio-wide gross AR.

### Round 4
- **Q21:** V-0046 moves to `entities_optional`; it was already `may_flag`.
- **Q34:** the question says not to blame individuals, so the named employee is `may_flag` / `entities_optional`. They are never required.
- **Q59:** the scoping keywords are restricted, scoped to, limited to, assigned, withheld, not authorized, your properties,
  portfolio of, asset manager's properties, plus the persona's name taken from the notes.
- **Q25:** total principal also accepts the property-schedule counted-once total, 1,161,539,535.96. It is computed from the November
  notes payable, with pools whose schedule omits collateral at the lender balance.
- **Q43:** the question names no window, so the count and the per-property amounts are optional (T3 vs prior-year T3 here). The
  properties stay `must_flag`.
