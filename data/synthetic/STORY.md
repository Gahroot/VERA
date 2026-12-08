# Halvorsen Pike Realty Partners (Synthetic): the fixed story

Everything here is fictional. This file fixes the ids, names, terms and target figures every
generator module must honour. Generic filler (other tenants, ordinary GL activity, routine
documents) is generated around it, deterministically (seed 20261204, `lib.ts`).

- Company: **Halvorsen Pike Realty Partners** ("HPRP"), institutional commercial owner. CFO Dana Whitcombe; COO Marcus Ellery.
- Today: 2026-12-04. Books closed through **2026-11-30** (except P14, closed through 2026-10-31).
- Accounting history: GL/income statement Dec 2024 to Nov 2026; rent rolls month-end Nov 2025 to Nov 2026 (P13 last roll 2026-09-30).
- Tracker export timestamp: 2026-12-03T17:42:00Z. Document library modified dates vary.
- Join keys: property code (e.g. `DAL-TCO`), tenant id (`T-xxxx`), lease id (`L-<prop>-nnn`), loan id (`LN-01`..`LN-10`). Never names.

## Properties (P01..P14)

| Code | Name | City | Type | RSF | Owner LLC | Loan |
|---|---|---|---|---|---|---|
| DAL-TCO | Trinity Crossing Office Center | Dallas, TX | Office | 310,000 | HPRP Trinity Crossing LLC | LN-01 |
| HOU-BRP | Bayou Ridge Plaza | Houston, TX | Retail | 185,000 | HPRP Bayou Ridge LLC | LN-02 |
| PHX-SGL | Sonoran Gateway Logistics Park | Phoenix, AZ | Industrial | 420,000 | HPRP Sonoran Gateway LLC | LN-03 (pool) |
| ATL-CRD | Chattahoochee Ridge Distribution Center | Atlanta, GA | Industrial | 360,000 | HPRP Chattahoochee Ridge LLC | LN-03 (pool) |
| CLT-ICX | Catawba Interchange Industrial | Charlotte, NC | Industrial | 240,000 | HPRP Catawba Interchange LLC | LN-03 (pool) |
| DEN-LPT | Larimer Point Tower | Denver, CO | Office | 265,000 | HPRP Larimer Point LLC | LN-04 |
| CLT-SQO | Selwyn Quarter Offices | Charlotte, NC | Office | 150,000 | HPRP Selwyn Quarter LLC | LN-05 |
| NSH-GWX | Gulch West Exchange | Nashville, TN | Mixed-use | 210,000 | HPRP Gulch West LLC | LN-06 |
| TPA-WSC | Westshore Commons | Tampa, FL | Retail | 160,000 | HPRP Westshore Commons LLC | LN-07 |
| FTW-EFL | Elm Fork Logistics | Fort Worth, TX | Industrial | 300,000 | HPRP Elm Fork LLC | LN-08 |
| HOU-WCO | Westchase Commerce Office | Houston, TX | Office | 175,000 | HPRP Westchase Commerce LLC | LN-09 |
| PHX-CMS | Camelback Mesa Shops | Phoenix, AZ | Retail | 120,000 | HPRP Camelback Mesa LLC | none |
| DEN-SPI | South Platte Industrial | Denver, CO | Industrial | 210,000 | HPRP South Platte LLC | LN-10 |
| NSH-HVC | Harpeth Valley Center | Nashville, TN | Retail | 140,000 | HPRP Harpeth Valley LLC | none |

Dallas has exactly one property (Trinity Crossing). Asset managers: Priya Natarajan (TX), Owen Castellano (AZ/CO), Renee Okafor (GA/NC/TN/FL). Property managers: one fictional person per property.
Typical occupancy 88–96% except DEN-LPT (below). Rents: office $24–34/SF full-service, industrial $6.50–10/SF NNN, retail $18–32/SF NNN. Opex realistic per type.

## Loans (debt terms live on the tracker Loan Master; accounting has only GL interest + balance-sheet notes payable)

| Loan | Collateral | Lender | Original | Rate | Maturity | Covenants / notes |
|---|---|---|---|---|---|---|
| LN-01 | DAL-TCO | Harborline National Bank | 48,500,000 IO | 1M Term SOFR + 2.75% (SOFR 4.05% all of 2026 → 6.80%) | **2027-08-31** | DSCR ≥ 1.25x T12 quarterly; cash sweep below 1.25x; one 12-mo extension option needs DSCR ≥ 1.35x + 0.25% fee |
| LN-02 | HOU-BRP | Cobalt Mutual Life | 31,200,000 IO | SOFR + 3.10%; rate cap strike 4.50% **expires 2027-01-31** | **2027-03-31** | DSCR ≥ 1.20x |
| LN-03 | PHX-SGL, ATL-CRD, CLT-ICX (cross-collateralized pool) | Harborline National Bank | 74,000,000 IO | 5.35% fixed | 2029-05-31 | Pool DSCR ≥ 1.30x; **§9.3 cross-default: default under any other loan by this lender to a borrower affiliate with principal > $10M is an Event of Default** |
| LN-04 | DEN-LPT | Granite Peak Bank | 41,000,000 IO | 4.85% fixed | 2028-11-30 | DSCR ≥ 1.20x |
| LN-05 | CLT-SQO | Sundial Capital Credit | 22,750,000 amortizing (25-yr) | 5.10% fixed | **2027-06-30** | Tracker balance is stale: last updated 2026-06-30 |
| LN-06 | NSH-GWX | Cumberland Trust Bank | 36,400,000 IO | 4.60% fixed | 2030-02-28 | |
| LN-07 | TPA-WSC | Gulfline Bank | 18,900,000 amortizing (30-yr) | 5.75% fixed | 2029-09-30 | |
| LN-08 | FTW-EFL | Cobalt Mutual Life | 27,300,000 IO | 4.40% fixed | 2031-01-31 | |
| LN-09 | HOU-WCO | Granite Peak Bank | 25,600,000 IO | SOFR + 2.90% | 2028-04-30 | |
| LN-10 | DEN-SPI | Sundial Capital Credit | 15,800,000 amortizing (30-yr) | 5.95% fixed | 2030-10-31 | |

Loans maturing within 12 months of 2026-12-04 per signed documents and accounting: LN-01, LN-02, LN-05.
**Conflict:** the tracker Loan Master shows LN-01 maturity **2028-08-31**, extension status "Executed". The only extension document is an **unsigned draft** (`executed: false`, dated 2026-10-15). The loan agreement and accounting (note payable classified current) still say 2027-08-31.

## The Corvane family (flagship + contagion)

Three separate tenant records; names alone don't link them. The link is in documents (lease recitals and the guaranty name Corvane Holdings, LLC as parent) and the tracker Tenant Watchlist (parent field).

| Tenant id | Legal name | Property / lease | Area | Rent | Term |
|---|---|---|---|---|---|
| T-1001 | Corvane Logistics Group, Inc. | DAL-TCO, L-DAL-TCO-001 (floors 9–14) | 98,000 SF | $27.50/SF/yr full-service = 224,583.33/mo | 2019-09-01 → 2029-08-31 |
| T-2001 | Corvane Logistics West, LLC | PHX-SGL, L-PHX-SGL-001 | 180,000 SF | $9.40/SF/yr NNN = 141,000.00/mo base + 36,000.00/mo NNN recoveries | 2021-04-01 → 2030-03-31 |
| T-3001 | Corvane Distribution Southeast, LLC | ATL-CRD, L-ATL-CRD-001 | 150,000 SF | $7.10/SF/yr NNN = 88,750.00/mo base + 27,500.00/mo recoveries | 2022-01-01 → 2028-12-31 |

- Guaranty: Corvane Holdings, LLC guarantees **only the Dallas lease**, capped at **$1,500,000** (signed 2019-08-15). PHX and ATL leases have no guaranty.
- Dallas Amendment No. 2 (signed 2026-09-20 by both parties): 50% base-rent abatement Oct 2026 → Jan 2027 (4 months), the abated amount to be repaid over 2028 if no default. **Accounting bills 112,291.67/mo base rent from Oct 2026; the rent roll still shows 224,583.33/mo** → rent roll vs GL difference for Nov 2026 is 112,291.67 at Dallas (explained by the signed amendment, which the rent roll didn't pick up).
- Payment behaviour: T-1001 paid nothing from 2026-04-01 onward (charges Apr–Nov unpaid; operating-expense pass-through 18,500/mo also billed). T-2001 paid through Sep 2026; Oct and Nov unpaid. T-3001 is current.
- Targets (generator tunes opex so these hold within ±0.02x, ground truth computes the exact values):
  - DAL-TCO trailing-12 NOI (Dec 2025–Nov 2026, accrual basis per loan agreement) / T12 LN-01 debt service: **current DSCR ≈ 1.29x–1.33x** (just above 1.25x), and **below 1.0x if Corvane's base rent and pass-throughs are removed**. Corvane ≈ 32–35% of DAL-TCO in-place base rent (Nov 2026 rent roll).
  - LN-03 pool DSCR ≈ 1.42x–1.50x now; **below 1.30x if T-2001 and T-3001 rent and recoveries are removed** (so a Corvane family default would breach the pool covenant too, and an LN-01 default can trigger LN-03 §9.3 cross-default: both loans are Harborline).
  - T-1001 AR at 2026-11-30: 91+ bucket = Apr–Aug charges (≈ $1.2M), plus 61–90 / 31–60 / 0–30 for Sep/Oct/Nov.
- Tracker Tenant Watchlist: Corvane Holdings family "Watch — slow pay", note optimistic ("promised catch-up payment in December"), no signed payment plan in documents.

## Other planted findings

1. Receivables 91+ (besides Corvane): Saltgrass & Ember Kitchen (T-1201, HOU-BRP restaurant) ≈ $96k; IronLine Fitness (T-1401, TPA-WSC) ≈ $58k; Brightpath Learning Co. (T-1601, DEN-LPT) ≈ $41k. Credit balance (must not be netted): Halcyon Pharmacy (T-1301, PHX-CMS) **−18,420.00** in 0–30. Everyone else mostly current with small normal 0–30 balances.
2. DEN-LPT occupancy decline: Alder & Finch LLP (T-1602, 52,000 SF) moved out 2026-04-30; Quarry Peak Software (T-1603, 38,000 SF) moved out 2026-08-31. Occupancy ~91% (Nov 2025) → ~57% (Nov 2026). Sterling Ascent Advisors (T-1604, 36,000 SF) lease expires **2027-02-28**; tracker Leasing Pipeline says "Renewal — verbal yes / LOI out", but there is **no signed renewal or LOI in the document library**.
3. TPA-WSC CAM anomaly: roof replacement (Suncoast Roofing Co., invoice SR-24417, $412,000.00, description "Roof replacement section B, capital") posted **2026-06** to CAM repairs & maintenance (opex), not capital improvements. CAM R&M for 2026 is far above its 2025 baseline and budget; the 2026 CAM estimate billed to tenants is inflated (CAM reconciliation letter draft shows tenant pro-rata shares).
4. Duplicate GL posting: HOU-WCO property insurance premium **$84,350.00** posted twice in 2026-09 (same vendor invoice no. PI-55120, two journal entries).
5. NSH-GWX rent escalation not billed: Harbor & Pine Outfitters (T-1501), 3% escalation effective 2026-07-01: rent roll shows new rent from Jul; GL billed old rent Jul–Nov (difference per month = 3% of old monthly base; old base 18,750.00/mo → difference 562.50/mo).
6. Ambiguous names: Meridian Health Partners, PLLC (T-1101, HOU-WCO) vs Meridian Health Partners of Texas, P.A. (T-1102, FTW-EFL flex suite). Different ids, different entities.
7. Coverage: DEN-SPI latest rent roll 2026-09-30 (stale); NSH-HVC has no Nov 2026 close (GL through 2026-10-31 only).
8. Construction: TI build-out job at DEN-LPT for a prospective tenant on hold; one CapEx job at FTW-EFL over budget (invoiced 1,180,000 vs revised budget 1,050,000).
9. Everything else is ordinary and healthy.

## Variants (evidence changes → answers must change)

- `corvane-paid`: T-1001 pays all arrears on 2026-11-20 (AR 91+ for T-1001 becomes 0).
- `extension-signed`: the LN-01 extension is executed 2026-11-15 (document executed: true, signed by both; accounting note reclassified long-term; maturity 2028-08-31 everywhere).
- `dallas-refi`: LN-01 spread steps to SOFR + 3.75% from 2026-09-01 (interest and DSCR change).
