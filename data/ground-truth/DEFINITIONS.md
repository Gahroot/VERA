# Metric definitions

Conventions for every metric:
- **Dates.** As-of is 2026-11-30 and today is 2026-12-04.
- **Money.** Amounts are `decimal.Decimal`. Sums are taken first and the result is rounded ROUND_HALF_UP to cents.
- **Ratios.** DSCR and similar ratios are rounded ROUND_HALF_UP to 4 dp, with `dscr_2dp` given where a document reports 2 dp.
- **Percentages.** Percentages are stated as 0–100 and rounded to 2 dp.
- **Joins.** Records are joined only on ids: property code, tenant id, lease id and loan id. Names are never used as keys.

## Properties

| Metric | Formula / source | Period | Inclusions / exclusions |
|---|---|---|---|
| RSF | `properties.csv.rsf`. The tracker `property_list.rsf` is shown alongside. | static | — |
| Leased SF | Σ `area_sf` of rows with `status = Occupied` in the rent roll | each month-end roll from 2025-11 to 2026-11 | Vacant rows are excluded. |
| Occupancy % | leased SF ÷ Σ `area_sf` of all rows in the same roll × 100 | same | Uses the latest available roll. It is flagged `rent_roll_stale` when that roll is before 2026-11 (DEN-SPI 2026-09, NSH-HVC 2026-10). |
| In-place monthly base rent | Σ `monthly_base_rent` over Occupied rows of the latest roll | latest roll | Recoveries are excluded and shown separately as `in_place_monthly_recoveries`. Abatements are **not** applied, because the rent roll shows contract rent. |
| In-place annual base rent | monthly × 12 | — | — |
| Top tenant share | tenant monthly base ÷ property in-place monthly base × 100 | latest roll | The top 5 tenants by base rent are listed. |
| T12 revenue | Σ `income_statement_monthly.amount` over accounts with `chart_of_accounts.in_noi = Y` and `category = Revenue` (4000 base rent, 4100 recoveries, 4200 parking, 4300 other) | 2025-12 to 2026-11 | Accrual basis, as booked. |
| T12 opex | Σ over `in_noi = Y` and `category = Operating Expense` (5000–5500) | same | Excludes interest (7000), depreciation/amortization and balance-sheet capital (1550). |
| T12 NOI | revenue − opex | same | — |
| T12 interest | Σ account 7000 | same | — |
| Missing months | T12 months with no income-statement rows | same | NSH-HVC is missing 2026-11, so its T12 covers 11 months and is **not** annualized. |

## Loans

| Metric | Formula / source |
|---|---|
| Balance (accounting) | Σ balance-sheet account 2500 rows for the loan at the 2026-11 close, split current vs long-term by `classification`. Pool loans are summed across their collateral. |
| Tracker balance and as-of | `loan_master.current_balance` / `balance_as_of`. Stale when the as-of is before 2026-11-30. |
| Maturity (documents) | Executed loan agreement §2.5. An extension/modification replaces it only if `executed: true`; drafts are ignored, per §2.6.3. |
| Maturity (tracker / accounting) | `loan_master.maturity` / `notes_payable_2026.maturity_date` for 2026-11. The accounting classification is current vs long-term on the balance sheet. |
| Authoritative maturity | The executed documents. |
| Maturing within 12 months | authoritative maturity ≤ 2027-12-04 |
| Rate | Agreement §2.2 (fixed %, or spread over 1M Term SOFR). An executed modification overrides the spread from its effective date. The tracker all-in rate and the GL-implied rate (Nov interest × 12 ÷ opening balance) are reported too. |
| Interest basis | Agreement §2.4: 30/360, so monthly interest = principal × rate ÷ 12. This is checked against the GL for fixed-rate loans. |
| Covenant thresholds | §7.1 minimum DSCR and §7.3 cash-sweep level |
| Debt service | Per each agreement's §1.4. **Interest-only loans:** interest. **Amortizing loans (LN-05, LN-07, LN-10):** §1.4 says "scheduled principal and interest", so principal is **included**. Amounts are the GL interest (7000) and principal (2500 debit, "Principal …") booked under reference `LN-xx-YYYY-MM`. |
| DSCR | T12 accrual NOI of all collateral ÷ T12 debt service. It is computed for 2025-12 to 2026-11 (current) and for 2025-10 to 2026-09 (last Test Date, 2026-09-30). |
| Pool DSCR (LN-03) | (NOI PHX-SGL + ATL-CRD + CLT-ICX) ÷ LN-03 debt service |
| Rate cap expiry | Termination Date in the executed cap confirmation, compared with the maturity. The uncovered period is the day after expiry through maturity. |
| Extension test (LN-01 §2.6.2) | (c) DSCR **as of the most recent Test Date** (2026-09-30): the Q3 certificate's as-reported figure is the governing number. It is checked against the books, and the T12 to Nov 2026 is reported for information. Other terms: the fee is 0.25% × outstanding principal; the notice window runs from 180 to 60 days before the initial maturity; the extension takes effect only once fully executed. |
| Cross-default | Executed §9.3 text. It is triggered by other loans of the same lender above the principal threshold. |

## Corvane family scenario

- **Family membership.** Tenants whose lease recital or guaranty names Corvane Holdings, LLC as parent, together with the tracker watchlist `parent` field. These are T-1001, T-2001 and T-3001.
- **Scenario.** For each loan whose collateral has a family lease, remove the family's T12 GL billings in 4000 (base rent) and 4100 (recoveries). These are credit − debit by `vendor_tenant`. NOI is then recomputed with expenses unchanged, and the result is divided by the unchanged T12 debt service.
- **Guaranty.** The executed guaranty §2.1 gives the cap. The leases it covers are those in its `related` front-matter, and §3 gives the scope.

## Receivables

| Metric | Definition |
|---|---|
| Buckets | `ar_aging_2026-11-30.csv` columns, used as given (0–30, 31–60, 61–90, 91+) |
| Bucket totals and 91+ total | Σ of **positive** bucket values. Credit balances are not netted. |
| Credit balances | Listed separately (rows with a negative bucket). The net total is also given. |
| Ledger reconciliation | Every tenant-ledger charge is grouped by invoice and receipts are applied via `applied_to`. Each open invoice is aged from its charge date to 2026-11-30 (≤30 / ≤60 / ≤90 / >90 days), and unapplied receipts are aged from their date. A tenant reconciles when every bucket and the total equal the aging. |
| Aging vs balance sheet | The aging net total per property is compared with balance-sheet 1200. Any difference is explained by 2150 Prepaid Rent (unapplied prepayments). |

## Leasing

- **Rollover N days.** Covers occupied leases on the latest roll with `as_of ≤ lease_to ≤ as_of + N` days. Windows are cumulative. A lease ending on 2026-11-30 is still in force and counts. Annual rent = monthly base × 12.
- **Move-outs 2026.** Taken from `leases.csv` rows with `status = Moved Out` and a 2026 `move_out`.
- **Occupancy change.** Measured from the 2025-11 roll to the latest roll, in percentage points.
- **Pipeline claim without a signed document.** A tracker stage implying commitment (verbal / LOI / drafting / signed) with no executed lease, amendment, LOI or renewal document signed in 2026 for that tenant id or prospect name.

## Rent roll vs GL

- **Per lease and month.** The rent-roll `monthly_base_rent` for Occupied rows is compared with GL account 4000 billed for that month, matched by the lease id in the description.
- **Signed amendment.** When an executed amendment has a rent schedule for the month, payable = scheduled − abated (exact cents). The GL is compared with that figure.
- **Escalation not billed.** The rent roll steps up while the GL stays at the prior roll's rent. Monthly shortfall = new − old, and the cumulative figure runs from the effective month through 2026-11.

## Cost anomalies

- **Opex comparison.** Per property and NOI opex account: Jan–Nov 2026 actual vs Jan–Nov 2025 actual and vs the Jan–Nov 2026 budget. Only months closed in 2026 are used, like-for-like.
- **Flag rule.** |variance| > $50,000 **and** |variance| > 25%.
- **Capital in opex.** GL debits to NOI opex accounts (and payables rows) whose description contains capital/capex/replace/replacement.
- **Duplicate posting.** The same property, vendor and reference debited to opex or 1550 in more than one journal entry. Duplicate amount = Σ postings after the first.

## Conflicts and coverage

- **Conflicts.** Each conflict states the field, the accounting value, the tracker value, the documents value, the authoritative value, and why it is authoritative. The precedence rules:
  - Executed documents win for terms.
  - The closed books win for balances and billings.
  - Tracker text is a claim, not evidence.
- **Coverage.** Coverage flags list stale rent rolls, missing month-end closes and stale tracker balances.
