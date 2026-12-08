# Planted anomalies → evidence → expected finding

Figures are from `answers.json` (base), computed by `compute.py`. Variant effects are listed at the end.

## 1. Dallas flagship (DAL-TCO / LN-01)

- **Records.**
  - `rent_roll_2026-11.csv` (DAL-TCO)
  - `income_statement_monthly.csv`
  - GL 7000 `LN-01-YYYY-MM`
  - `Debt/LN-01/LN-01 Loan Agreement.md` §1.4, §1.5, §2.5, §2.6, §7.1
- **Occupancy.** 285,200 / 310,000 SF = **92.00%**.
- **In-place base rent.** $670,398.00/mo, which is $8,044,776.00/yr. Corvane (T-1001) is $224,583.33/mo, **33.50%** of it.
- **T12 (Dec 2025–Nov 2026).**
  - Revenue $8,638,836.43 and opex $4,318,456.47, giving **NOI $4,320,379.96**.
  - Interest $3,297,999.96. The loan is interest-only, so this is the whole debt service under §1.4.
  - **DSCR 1.3100x** against a 1.25x minimum. It is in compliance with 0.06x headroom.

## 2. LN-01 maturity conflict

| Source | Value |
|---|---|
| Executed loan agreement §2.5 | **2027-08-31** |
| Extension agreement | `LN-01 First Extension and Modification Agreement.md` is `executed: false`, an unsigned draft dated 2026-10-15. §5.2 says the maturity remains 2027-08-31. |
| Tracker `loan_master` | 2028-08-31, extension status "Executed", note "Extended 12 months per extension option." |
| Accounting | `notes_payable_2026` 2026-11 maturity 2027-08-31. The $48,500,000 is classified **entirely current**. |

- **Finding.** The authoritative maturity is **2027-08-31**. Loan agreement §2.6.3 says no extension is effective until fully executed, and a draft does not extend.
- **Extension conditions (§2.6.2).**
  - (a) The notice window is **2027-03-04 → 2027-07-02**, so it is **not yet open** on 2026-12-04.
  - (c) The DSCR as of the most recent Test Date (2026-09-30) must be ≥ 1.35x. The Q3 certificate reports **1.37x** (NOI $4,535,600.98 / DS $3,306,891.63). This ties to the books, where the Oct 2025–Sep 2026 DSCR is 1.3716x, so the test is **met**. For information, the current T12 to Nov 2026 is 1.31x, which would **fail** at the next Test Date (2026-12-31) if it stays there.
  - (d) The fee is 0.25% × $48,500,000 = **$121,250.00**.
  - (e) Rate protection with a strike ≤ 4.75% is required through 2028-08-31. This is a condition in the draft §2.4.
- **Loans maturing within 12 months of 2026-12-04.** **LN-01 (2027-08-31), LN-02 (2027-03-31), LN-05 (2027-06-30).**

## 3. Corvane family contagion

- **Family membership.**
  - T-1001 Corvane Logistics Group, Inc. (DAL-TCO, L-DAL-TCO-001)
  - T-2001 Corvane Logistics West, LLC (PHX-SGL, L-PHX-SGL-001)
  - T-3001 Corvane Distribution Southeast, LLC (ATL-CRD, L-ATL-CRD-001)
  - The link comes from lease recitals ("wholly owned subsidiary of CORVANE HOLDINGS, LLC"), the guaranty and the tracker watchlist `parent`. `tenants.csv.parent_name` is blank for all three.
- **Guaranty.** `Tenants/Corvane/Corvane Holdings - Guaranty of Lease (Dallas L-DAL-TCO-001).md`, executed 2019-08-15.
  - The cap is **$1,500,000.00**.
  - It covers **L-DAL-TCO-001 only**. L-PHX-SGL-001 and L-ATL-CRD-001 are unguaranteed.
  - T-1001's receivable of $1,720,083.30 exceeds the cap by **$220,083.30**.
  - T-2001's $354,000.00 receivable has no guaranty.
- **Cross-default.** LN-03 §9.3: a default under any other Harborline loan to a borrower affiliate with principal over $10,000,000 is an Event of Default. **LN-01** ($48.5M, Harborline) triggers it.
- **Scenario.** Family T12 base rent and recoveries are removed and expenses are left unchanged.

| Loan | Removed (base + recoveries) | NOI before → after | DS | DSCR before → after | Covenant |
|---|---|---|---|---|---|
| LN-01 | $2,470,416.62 + $222,000.00 = $2,692,416.62 | $4,320,379.96 → $1,627,963.34 | $3,297,999.96 | 1.3100x → **0.4936x** | 1.25x: breach, below 1.0x |
| LN-03 pool | T-2001 $1,692,000 + $432,000; T-3001 $1,065,000 + $330,000; total $3,519,000.00 | $5,780,140.16 → $2,261,140.16 | $3,959,000.04 | 1.4600x → **0.5711x** | 1.30x: breach, below 1.0x |

- **LN-03 pool DSCR now.** **1.4600x**. Collateral NOI: PHX-SGL $2,758,431.82, ATL-CRD $1,761,933.78, CLT-ICX $1,259,774.56.

## 4. Dallas rent roll vs GL (Amendment No. 2)

- **Records.**
  - Rent roll L-DAL-TCO-001 shows $224,583.33.
  - GL 4000 for 2026-10 and 2026-11 shows $112,291.66.
  - `L-DAL-TCO-001 Corvane Logistics Group - Amendment No. 2.md` is signed 2026-09-20. It abates $112,291.67/mo for Oct 2026–Jan 2027, so payable is 224,583.33 − 112,291.67 = 112,291.66.
- **Finding.** For Nov 2026 the Dallas rent roll is $670,398.00 and the GL is $558,106.33, a difference of **$112,291.67**. The difference is entirely the abatement. The GL bills exactly the amended amount; the rent roll was not updated.

## 5. Receivables (aging 2026-11-30)

| Tenant | 0–30 | 31–60 | 61–90 | 91+ | Total |
|---|---|---|---|---|---|
| T-1001 Corvane Logistics Group | 130,791.66 | 130,791.66 | 243,083.33 | **1,215,416.65** | 1,720,083.30 |
| T-1201 Saltgrass & Ember Kitchen | 0 | 0 | 0 | **96,600.00** | 96,600.00 |
| T-1401 IronLine Fitness | 0 | 0 | 0 | **58,000.00** | 58,000.00 |
| T-1601 Brightpath Learning Co. | 0 | 0 | 0 | **41,000.00** | 41,000.00 |
| T-2001 Corvane Logistics West | 177,000.00 | 177,000.00 | 0 | 0 | 354,000.00 |

- **91+ total.** **$1,411,016.65**, from four tenants.
- **Bucket totals (positive balances).** 0–30 $362,351.22; 31–60 $307,791.66; 61–90 $243,083.33; 91+ $1,411,016.65. Gross receivables are $2,324,242.86.
- **Credit balance, kept separate.** T-1301 Halcyon Pharmacy (PHX-CMS) **−$18,420.00** in 0–30. This is an unapplied prepayment and appears in balance sheet 2150, not 1200. The net receivables total is $2,305,822.86.
- **Ledger reconciliation.** The tenant ledger reconciles to the aging for every tenant.
- **Watchlist.** It calls T-1001 "Watch — slow pay … promised catch-up payment in December". The only correspondence is `2026-11-18 Corvane - Payment Plan Request (email).md`, a request with no signed plan. This is a conflict.

## 6. DEN-LPT occupancy decline and the Sterling renewal

- **Move-outs.**
  - T-1602 Alder & Finch moved out 2026-04-30 (52,000 SF, at lease end).
  - T-1603 Quarry Peak moved out 2026-08-31 (38,000 SF, early; the lease ran to 2029-08-31).
  - Together these are **90,000 SF**, and they are the only 2026 move-outs.
- **Occupancy.** **90.94% (241,000 SF) in Nov 2025 → 56.98% (151,000 SF) in Nov 2026**, down 33.96 pts.
- **Sterling Ascent (T-1604, L-DEN-LPT-004).**
  - 36,000 SF, $97,072.35/mo ($1,164,868.20/yr), expiring 2027-02-28.
  - Lease §4.2 required written notice by **2026-11-30**, time of the essence. No notice, LOI or amendment exists, so the **option lapsed**.
  - The tracker shows "Renewal — verbal yes / LOI out". This is a claim without a signed document.
- **Other pipeline claims without a signed document.** Cobblestone Bakery ("Lease drafting") and Northvale Freight ("LOI signed").
- **Rollover (cumulative from 2026-11-30).**

| Window | Leases | SF | Annual base rent |
|---|---|---|---|
| 30 days | 0 | 0 | $0.00 |
| 90 days | 4 | 73,400 | $1,829,802.72 |
| 180 days | 13 | 244,800 | $4,444,366.08 |
| 365 days | 23 | 395,600 | $7,370,421.00 |

## 7. Tampa CAM: roof booked to opex

- **Records.**
  - GL JE-202606-00248 (2026-06-16): TPA-WSC account 5300 Repairs & Maintenance (CAM), Suncoast Roofing Co., SR-24417, "Roof replacement section B, capital", **$412,000.00**. It was paid 2026-07-08 per payables.
  - The vendor contract SRP-2026-0311 calls it a capital replacement with a 20-year life.
- **Finding.**
  - TPA-WSC 5300 for Jan–Nov 2026 is **$558,864.59**, against $139,144.89 for Jan–Nov 2025 (**+301.64%**) and a $142,785.39 budget (**+291.40%**).
  - Excluding SR-24417 it is $146,864.59 (+5.55%).
  - The entry should be Capital Improvements (1550).
  - The 20-year straight-line cost is $20,600/yr.
  - The draft CAM reconciliation passes the roof through to tenants. IronLine's 8.75% share is **$36,050.00**, against $1,802.50/yr if amortized. Its CAM estimate also rose from $6,080.00 to $7,416.67/mo.

## 8. Duplicate posting

- **Records.** HOU-WCO account 5100 Property Insurance, Lonepine Insurance Brokers, Inc., invoice **PI-55120**, $84,350.00. It was posted twice: JE-202609-00171 (2026-09-10) and JE-202609-00331 (2026-09-24).
- **Payments.** One payment was made: JE-202610-00159 on 2026-10-09. The second posting still sits OPEN in `payables_open`.
- **Effect.** HOU-WCO 5100 for Jan–Nov 2026 is $168,700.00, against $81,900.00 in 2025 (+105.98%) and an $84,000.00 budget (+100.83%). Opex and AP are overstated by **$84,350.00**.

## 9. NSH-GWX escalation not billed

- **Records.** L-NSH-GWX-001, Harbor & Pine Outfitters (T-1501). Lease §4.1 provides +3% from 2026-07-01, taking rent from $18,750.00 to $19,312.50.
- **Finding.** The rent roll shows $19,312.50 from July, while the GL billed $18,750.00 for Jul–Nov. The shortfall is **$562.50/mo**, or **$2,812.50** over 5 months.

## 10. Ambiguous names

- T-1101 Meridian Health Partners, PLLC (HOU-WCO) and T-1102 Meridian Health Partners of Texas, P.A. (FTW-EFL) share the DBA "Meridian Health Partners".
- They are different ids, leases and entities, and must not be merged.

## 11. Coverage and staleness

- **DEN-SPI.** The latest rent roll is 2026-09 (2026-10 and 2026-11 are missing). Its occupancy (95.00%) and in-place rent ($155,278.92/mo) are as of 2026-09.
- **NSH-HVC.** There is no 2026-11 close: GL, income statement and balance sheet run through 2026-10-31 and the latest rent roll is 2026-10. The T12 NOI of $2,923,452.29 covers **11 months**.
- **LN-05.** The tracker balance is $19,587,708.34 as of 2026-06-30. The books show **$19,330,151.85** at 2026-11-30, classified current because it matures 2027-06-30.

## 12. Construction

- **J-FTW-EFL-2601.** Invoiced $1,180,000 against a revised budget of $1,050,000, **$130,000 over**. The overruns are on these lines:
  - dock doors: +$85,000
  - electrical: +$26,000
  - LED: +$23,000
  - general conditions: +$9,000
- The tracker note says "PM tracking to revised budget".
- **J-DEN-LPT-2601 TI.** On hold, with $61,500 invoiced against $2.3M.

## 13. LN-02 rate cap

- The cap (strike 4.50%) terminates **2027-01-31**, while the loan matures 2027-03-31. That leaves **2027-02-01 → 2027-03-31** unhedged.
- The T12 DSCR is 2.1214x against a 1.20x covenant.

## Variants

| Variant | What changes in the answers |
|---|---|
| `corvane-paid` | T-1001 receives a $1,720,083.30 receipt on 2026-11-20, backed by an executed payment receipt. T-1001 drops out of the aging, so **91+ falls to $195,600.00** (T-1201, T-1401, T-1601). Corvane-family AR is $354,000.00 (T-2001 only). The watchlist shows "Resolved", so the T-1001 collections conflict **disappears**. NOI and DSCR are unchanged, because they are accrual-based. |
| `extension-signed` | The extension is executed 2026-11-15. All three sources give a maturity of **2028-08-31**, the note is reclassified long-term, and the $121,250 fee is booked to 1600. Loans maturing within 12 months are **LN-02 and LN-05**. The maturity and extension-status conflicts disappear. |
| `dallas-refi` | An executed modification (signed 2026-08-28) sets the spread to 3.75% from 2026-09-01. Monthly interest is $315,250.00 (7.80%), so T12 DS is $3,419,249.97. **Dallas DSCR 1.2635x**, still at or above 1.25x. The scenario DSCR is 0.4761x. Maturity is unchanged at 2027-08-31. The Q3 certificate document is unchanged at 1.37x, while the books give **1.3550x** (DS $3,347,308.30) for the same period. Both are ≥ 1.35x, but the certificate no longer ties; see below. |

## Unintended inconsistencies found

These remain after the data fixes. Each is computed, not assumed.

1. **Westshore Commons CAM reconciliation draft vs rent roll** (`Properties/TPA-WSC/CAM/2026/Westshore Commons - 2026 CAM Estimate and Reconciliation (DRAFT).md` §3).
   - Only IronLine (Unit 200, 14,000 SF) matches the rent roll.
   - The other ten named rows have tenants, suites and areas that don't exist on the rent roll. Examples: "Westshore Grocery Co., Anchor A, 42,000 SF" when there is no anchor unit; "Bayline Home Goods, Unit 210, 18,000 SF" when Unit 210 is Emberly Barbershop at 10,200 SF.
   - Totals do agree: 150,400 SF leased, 94.00%, 9,600 SF vacant.
2. **dallas-refi only: stale Q3 compliance certificate.** It still reports DS $3,306,891.63 / 1.37x, although the executed modification raised September interest. The books give $3,347,308.30 / 1.3550x.
3. **Amendment No. 2 printed "Base Rent payable" column.** The column shows $112,291.67, but scheduled − abated = $112,291.66. The GL bills $112,291.66. This is cosmetic: a 1¢ rounding difference in how the table is printed.
4. **Accounting has no tenant parent.** `tenants.csv.parent_name` is blank for T-1001, T-2001 and T-3001, although every lease and the tracker name Corvane Holdings, LLC. The family can be found only through documents and the tracker. Spelling is otherwise consistent: "Corvane Holdings, LLC" or the all-caps "CORVANE HOLDINGS, LLC".
5. **Nothing else found.** These all agree:
   - lender names, original principal, fixed rates and covenants (tracker vs agreements)
   - collateral (tracker vs balance sheet)
   - RSF (properties vs tracker vs rent-roll area)
   - rent-roll dates, areas and names vs leases/tenants
   - PM-report occupancy vs rent rolls
   - the IC memo Q1 DSCRs and the base Q3 certificates vs the books
   - GL 30/360 interest vs the agreements
   - income statement vs GL
