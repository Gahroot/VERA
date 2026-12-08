/**
 * Typed entity model of the synthetic enterprise (Halvorsen Pike Realty Partners, v2).
 * Conventions: dates are ISO `YYYY-MM-DD`; months are `YYYY-MM`; money fields end in `_c` and are integer cents;
 * rates are decimals (0.0535 = 5.35%). Every record is fictional.
 */
import type { Rng } from "../lib.ts";

export type VariantName = "base" | "corvane-paid" | "extension-signed" | "rates-up" | "late-close" | "negative-shuffle";
export interface VariantFlags {
  name: VariantName;
  corvanePaid: boolean;
  extensionSigned: boolean;
  ratesUp: boolean; // floating index +150 bps from 2026-07
  lateClose: boolean; // 2026-11 closed for every property
  negativeShuffle: boolean; // ids renamed/reordered, amounts shifted +-7% per property
}

export type PropType = "Industrial" | "Office" | "Retail" | "Mixed-use" | "Life Science/Flex";
export type Region = "Southwest" | "Southeast" | "Central" | "West" | "Northeast" | "Midwest";

export interface Market { code: string; city: string; state: string; region: Region; rentIndex: number; capAdj: number }

export interface Person {
  id: string; name: string;
  role: "CEO" | "CFO" | "COO" | "Controller" | "Asset Manager" | "Property Manager" | "Construction Manager" | "IC Member" | "Accountant" | "Leasing Director" | "Capital Markets";
  firm_id: string; // "HPRP" or a third-party PM firm id
  email: string;
  /** Executives see restricted records (JV partner economics). */
  executive: boolean;
}
export interface Firm { id: string; name: string; kind: "sponsor" | "third-party PM" }

export interface Vendor {
  id: string; name: string; category: VendorCategory; tax_id: string; pm_firm_id: string | null; markets: string[];
}
export type VendorCategory = "Utilities" | "R&M" | "HVAC" | "Roofing" | "Janitorial" | "Landscaping" | "Snow Removal" | "Security" | "Elevator"
  | "Insurance" | "Legal" | "Professional Services" | "General Contractor" | "Architect" | "Paving" | "Fire & Life Safety" | "Marketing" | "Office Supply" | "Tax Authority" | "Pest Control";

export interface Fund {
  id: "FUND-II" | "FUND-III" | "CPIF" | "JV-NORTHWALL" | "JV-TIDEWATER";
  name: string; kind: "closed-end fund" | "open-end fund" | "joint venture";
  vintage: number; status: "investing" | "harvesting" | "winding down" | "open";
  entity_id: string;
  committed_c: number;
  /** JV economics (restricted to executives). */
  partners: { name: string; entity_id: string; pct: number; from: string; to: string | null }[];
  promote: { hurdle_irr: number; promote_pct: number } | null;
  fees: FeeTerms;
  restricted: boolean;
}
export interface FeeTerms {
  am_fee_rate: number; am_fee_basis: "invested equity" | "effective gross revenue" | "gross asset value";
  am_fee_cap_annual_c: number | null;
  cm_fee_rate: number; cm_fee_basis: "hard costs"; cm_fee_cap_per_project_c: number | null;
  dev_fee_rate: number; leasing_fee_rate: number; // leasing fee as % of first-year base rent of new leases
  agreement_doc_hint: string; // which agreement governs (documents builder names the doc)
}

export interface LegalEntity {
  id: string; name: string;
  kind: "sponsor" | "operating partnership" | "fund" | "jv" | "holdco" | "property llc" | "jv partner" | "guarantor" | "tenant parent";
  state: string; formed: string; tax_id: string | null;
}
/** One ownership link through time: child is owned `pct` by parent between from..to (to = null => current). */
export interface OwnershipLink {
  id: string; child_id: string; parent_id: string; pct: number; from: string; to: string | null;
  /** When the change was recorded in accounting (may lag the legal effective date). */
  recorded_at: string;
  basis: "LLC agreement" | "transfer amendment" | "JV agreement" | "JV interest assignment" | "formation";
}

export interface Suite { id: string; property: string; name: string; rsf: number; floor: number | null }

export interface ICUnderwriting {
  memo_date: string; decision_date: string; price_c: number; closing_costs_c: number; going_in_cap: number;
  noi_y1_c: number; noi_y2_c: number; noi_y3_c: number; noi_y4_c: number; noi_y5_c: number;
  stabilized_occupancy: number; lease_up_months: number; capex_budget_c: number;
  ltv: number; rate: number; exit_cap: number; hold_years: number; irr_target: number;
  market_rent_psf: number; rent_growth: number; expense_growth: number;
}
export interface Acquisition {
  date: string; price_c: number; closing_costs_c: number; seller: string;
  land_c: number; building_c: number; site_improvements_c: number; intangibles_c: number;
  occupancy_at_close: number;
  ic: ICUnderwriting;
}
export interface Disposition { date: string; price_c: number; costs_c: number; buyer: string; ic_approval_date: string }

export interface OpexProfile {
  /** Annual $/SF by account at 2024 levels. */
  psf: Record<string, number>;
  inflation: number; // annual
  tax_installments: number[]; // months (1-12) property tax is paid
  insurance_renewal_month: number;
  snow: boolean;
  mgmt_fee_rate: number; // % of cash revenue
}

export interface Property {
  code: string; name: string; market: string; city: string; state: string; region: Region; type: PropType;
  rsf: number; year_built: number; land_acres: number;
  owner_entity_id: string; fund_id: Fund["id"];
  am_id: string; pm_id: string; pm_firm_id: string;
  status: "active" | "disposed";
  acquisition: Acquisition; disposition: Disposition | null;
  suites: Suite[];
  opex: OpexProfile;
  cap_rate: number; // appraisal cap rate today
  story: boolean; // a v1 story asset
  /** AM/PM assignment history (last open-ended entry = current am_id/pm_id). */
  assignments: { role: "AM" | "PM"; person_id: string; from: string; to: string | null }[];
  /** Last month whose books are closed (2026-11 or 2026-10). */
  last_closed: string;
}

export interface TenantFamily {
  id: string; parent_name: string; parent_entity_id: string;
  confirmed: { tenant_id: string; evidence: ("guaranty" | "estoppel" | "lease recital" | "tax id")[] }[];
  suspected_lookalikes: string[]; // tenant ids that look related but aren't
}
export interface Tenant {
  id: string; legal_name: string; dba: string; tax_id: string | null; state_of_inc: string;
  industry: string; credit: "investment grade" | "national" | "regional" | "local";
  family_id: string | null; // confirmed family only
  /** Set when this record is a duplicate identity of another tenant record (same legal person). */
  duplicate_of: string | null;
  story: boolean;
}

export interface RentStep { from: string; monthly_c: number; annual_psf: number }
export interface Concession { kind: "free rent" | "abatement"; from: string; to: string; pct: number; repayable: boolean; note: string }
export interface LeaseOption {
  kind: "renewal" | "termination" | "expansion"; term_months: number; notice_months: number;
  window_open: string; notice_deadline: string; rent_basis: string; fee_c: number | null; exercised: string | null;
}
export interface RecoveryTerms {
  method: "NNN" | "base year" | "expense stop" | "none" | "fixed CAM";
  pools: ("CAM" | "TAX" | "INS")[];
  pro_rata_share: number; share_denominator_rsf: number;
  base_year: number | null; expense_stop_psf: number | null;
  cam_cap: { kind: "cumulative" | "non-cumulative"; pct: number; base_year: number } | null;
  exclusions: string[];
  gross_up_pct: number | null; admin_fee_pct: number;
  /** Monthly estimate billing by calendar year (cents). */
  estimates: { year: number; monthly_c: number }[];
}
export interface LeaseAmendment {
  id: string; lease_id: string; seq: number; title: string;
  signed_date: string; effective_date: string; recorded_date: string; executed: boolean;
  changes: { field: string; old: string; new: string }[];
}
export interface PaymentProfile {
  kind: "prompt" | "late" | "slowing" | "stopped" | "payment plan" | "written off" | "partial";
  pay_day: number; // typical day of month paid (may exceed month length => next month)
  distress_from: string | null; // month the behaviour starts
  stop_from: string | null; // month from which nothing is paid
  partial_pct: number; // share of each bill paid while distressed
  plan: { agreed: string; monthly_c: number; months: number; signed: boolean } | null;
  write_off: { date: string; amount_c: number } | null;
  catch_up: { date: string } | null; // pays all arrears on date
  disputes: { month: string; amount_c: number; reason: string }[];
}
export interface Lease {
  id: string; property: string; tenant_id: string; suite_ids: string[]; suite_label: string; rsf: number;
  type: "NNN" | "Full Service" | "Modified Gross" | "Industrial Gross";
  status: "active" | "expired" | "terminated" | "future";
  executed_date: string; start: string; end: string; move_out: string | null;
  rent_steps: RentStep[];
  escalation: { kind: "fixed pct" | "fixed step" | "flat"; pct: number; anniversary_month: number };
  concessions: Concession[];
  options: LeaseOption[];
  recovery: RecoveryTerms;
  security_deposit_c: number;
  guarantor_entity_id: string | null; guaranty_cap_c: number | null;
  ti_allowance_c: number; leasing_commission_c: number;
  amendments: LeaseAmendment[];
  payment: PaymentProfile;
  renewal_of: string | null;
  parking_monthly_c: number;
  story: boolean;
}

export interface Lender { id: string; name: string; kind: "bank" | "life company" | "debt fund" | "CMBS"; }
export interface Covenant {
  id: string; loan_id: string; metric: "DSCR" | "Debt Yield" | "LTV";
  threshold: number; direction: ">=" | "<="; frequency: "quarterly" | "annual";
  definition: {
    noi_basis: "T12 actual" | "T3 annualized" | "T6 annualized" | "in-place annualized";
    reserves_deducted_psf: number | null; // replacement reserves deducted from NOI ($/SF/yr), null = not deducted
    debt_service_basis: "actual" | "constant 30-yr amortizing" | "interest only";
    constant_rate: number | null;
    clause: string;
  };
  consequence: "cash sweep" | "cash trap" | "event of default" | "additional collateral";
}
export interface ExtensionOption {
  seq: number; months: number; fee_pct: number;
  conditions: { dscr_min: number | null; debt_yield_min: number | null; ltv_max: number | null; no_default: boolean };
  notice_window_open: string; notice_window_close: string;
  status: "available" | "exercised" | "expired unexercised" | "not available";
  election_date: string | null;
}
export interface LoanAmendment {
  id: string; loan_id: string; seq: number; kind: "modification" | "extension" | "rate change" | "amortization change" | "partial release" | "forbearance";
  title: string; drafted_date: string; signed_date: string | null; effective_date: string; recorded_date: string | null; executed: boolean;
  changes: { field: "maturity" | "spread" | "fixed_rate" | "amortization_years" | "covenant" | "collateral" | "balance"; old: string; new: string }[];
}
export interface Guaranty {
  id: string; kind: "recourse carve-out" | "completion" | "payment" | "lease";
  guarantor_entity_id: string; loan_id: string | null; lease_id: string | null;
  cap_c: number | null; signed_date: string; burn_down: string | null;
}
export interface RateCap { provider: string; strike: number; notional_c: number; start: string; expiry: string; cost_c: number }
export interface Draw {
  id: string; loan_id: string; project_id: string; seq: number;
  requested_date: string; requested_c: number; approved_c: number; funded_date: string | null; funded_c: number;
  eligible_costs_to_date_c: number; // cumulative eligible (invoiced, approved) costs at request time
  status: "funded" | "approved" | "pending" | "rejected";
}
export interface LoanMonth { month: string; open_c: number; rate: number; interest_c: number; principal_c: number; draw_c: number; close_c: number }
export interface Loan {
  id: string; name: string;
  kind: "mortgage" | "pool" | "construction" | "subscription line" | "mezzanine";
  borrower_entity_id: string; lender_id: string; fund_id: Fund["id"];
  collateral: { property: string; allocated_c: number }[];
  original_c: number; commitment_c: number; origination_date: string;
  maturity_original: string; maturity_current: string; // current per executed documents
  rate: { type: "fixed" | "floating"; fixed: number | null; index: "1M Term SOFR" | null; spread: number | null; floor: number | null };
  amort_years: number | null; io_until: string | null;
  status: "active" | "repaid" | "refinanced" | "matured - unresolved";
  payoff: { date: string; amount_c: number; letter_date: string | null; refinanced_by: string | null; reason: string } | null;
  amendments: LoanAmendment[]; extensions: ExtensionOption[]; covenants: Covenant[];
  guaranty_ids: string[]; rate_cap: RateCap | null;
  cross_default_clause: string | null;
  construction: { project_id: string; retainage_pct: number; interest_reserve_c: number } | null;
  schedule: LoanMonth[]; // origination month .. min(payoff, 2026-11)
  story: boolean;
}

export interface BudgetLine { code: string; description: string; original_c: number; revised_c: number }
export interface Commitment { id: string; project_id: string; vendor_id: string; line_code: string; date: string; amount_c: number }
export interface ProjectInvoice {
  id: string; project_id: string; vendor_id: string; commitment_id: string | null; line_code: string;
  invoice_date: string; posted_date: string; amount_c: number; retainage_c: number; paid_date: string | null;
}
export interface Milestone { name: string; planned: string; forecast: string; actual: string | null }
export interface CapitalProject {
  id: string; property: string; name: string;
  kind: "Tenant improvements" | "Roof" | "HVAC" | "Parking" | "Lobby & amenities" | "Development" | "Redevelopment" | "Building systems" | "Life-science conversion";
  approval_date: string; approved_by: string[]; approved_budget_c: number;
  lines: BudgetLine[]; commitments: Commitment[]; invoices: ProjectInvoice[]; milestones: Milestone[];
  start: string; planned_completion: string; forecast_completion: string; actual_completion: string | null;
  status: "Planning" | "In Progress" | "On Hold" | "Complete";
  pct_complete: number; loan_id: string | null; manager_id: string;
}

export interface Appraisal { id: string; property: string; date: string; value_c: number; cap_rate: number; appraiser: string; kind: "external" | "internal mark" }


export interface Model {
  seed: number; variant: VariantFlags;
  company: string; today: string; gl_start: string; last_closed_all: string;
  markets: Market[];
  firms: Firm[]; people: Person[]; vendors: Vendor[];
  entities: LegalEntity[]; funds: Fund[]; ownership: OwnershipLink[];
  properties: Property[];
  tenants: Tenant[]; families: TenantFamily[];
  leases: Lease[];
  lenders: Lender[]; loans: Loan[]; guaranties: Guaranty[]; draws: Draw[];
  projects: CapitalProject[];
  appraisals: Appraisal[];
  sofr: Record<string, number>; // month -> 1M Term SOFR
  seeds: import("../seeds/types.ts").Seeds;
  /** id remap applied in negative-shuffle (old -> new); identity otherwise. */
  idmap: Record<string, string>;
  rng(label: string): Rng;
}
