/**
 * Governed views over the raw layer. Each view has a documented meaning and
 * grain; columns are mapped from the source by candidate names (adapters for
 * v1 and v2 export shapes). Every view row carries `_lid` (lineage → evidence)
 * and `known_at` (when it was recorded). Visibility is applied inside every view
 * through `vera_ok(known_at, property scope, restricted)`, which reads the
 * per-query access context (as_of, role) — so no query can bypass it.
 */
import type { DatabaseSync } from "node:sqlite";
import type { RawLoad, RawTable } from "./loader.js";

export interface ColSpec {
  name: string;
  meaning: string;
  /** Candidate source columns (sanitized names), first present wins. */
  from?: string[];
  /** SQL with {a|b} placeholders resolved to the first present source column (or NULL). */
  expr?: string;
  unit?: "USD" | "sf" | "pct" | "ratio" | "date" | "count" | "text";
}

export interface ViewSpec {
  name: string;
  grain: string;
  meaning: string;
  system: "accounting" | "tracker" | "documents" | "derived";
  /** Accounting record types (first present wins), board names, or a raw SQL body. */
  acc?: string[];
  board?: string[];
  sql?: string;
  columns: ColSpec[];
  /** Bitemporal semantics, documented in the catalog. */
  temporal: string;
  /** Resolve to the version in effect at as_of: one row per key, latest effective ≤ as_of. Also creates `<name>_history`. */
  current?: { key: string[]; effective: string; end?: string; onlyWhere?: string };
  /** When built from an accounting export, fill these (otherwise null) columns from another governed view joined on `key`; adds `<view>_lid` for citing them. */
  enrich?: { view: string; key: string; columns: string[] };
  execOnly?: boolean;
  /** Append unmapped source columns. Default true for accounting/board views. */
  passthrough?: boolean;
}

export interface ViewColumn {
  name: string;
  meaning: string;
  unit?: string;
  available: boolean;
  source?: string;
}

export interface ViewInfo {
  name: string;
  grain: string;
  meaning: string;
  system: string;
  temporal: string;
  source: string;
  columns: ViewColumn[];
  execOnly: boolean;
  kind: "governed" | "passthrough" | "history";
  rows?: number;
}

const P = (meaning = "Property code (the spine joining every system)."): ColSpec => ({ name: "property_code", meaning, from: ["property_code", "property", "prop_code", "property_id"] });

export const VIEW_SPECS: ViewSpec[] = [
  {
    name: "properties",
    grain: "one row per property (accounting property master)",
    meaning: "Property master as recorded in accounting: name, location, type, rentable area, owning LLC, acquisition/disposition.",
    system: "accounting",
    acc: ["properties", "property_master"],
    temporal: "known_at = recorded date if exported, else always visible. Disposed properties stay listed with disposition_date.",
    columns: [
      { name: "property_code", meaning: "Property code.", from: ["code", "property_code", "property"] },
      { name: "name", meaning: "Property name.", from: ["name", "property_name"] },
      { name: "city", meaning: "City.", from: ["city"] },
      { name: "state", meaning: "State.", from: ["state"] },
      { name: "market", meaning: "Market.", from: ["market", "msa"] },
      { name: "property_type", meaning: "Industrial / office / retail / mixed-use / life-science.", from: ["type", "property_type"] },
      { name: "rsf", meaning: "Rentable square feet per accounting.", from: ["rsf", "rentable_sf", "area_sf"], unit: "sf" },
      { name: "owner_llc", meaning: "Owning property LLC.", from: ["owner_llc", "owner_entity", "entity_name", "owner_entity_id"] },
      { name: "fund", meaning: "Fund / vehicle per accounting (see ownership for % and dates).", from: ["fund", "vehicle", "fund_id"] },
      { name: "acquisition_date", meaning: "Acquisition closing date.", from: ["acquisition_date", "acquired", "acquired_date", "acquired_on"], unit: "date" },
      { name: "disposition_date", meaning: "Sale/disposition date (null = still owned).", from: ["disposition_date", "disposed_date", "sale_date", "sold_date"], unit: "date" },
      { name: "status", meaning: "Status per accounting (active/disposed).", from: ["status"] },
    ],
  },
  {
    name: "property_tracker",
    grain: "one row per tracker property item",
    meaning: "Operations' property list (tracker): asset manager, property manager, status, RSF and occupancy as maintained by ops. May disagree with accounting; never merged.",
    system: "tracker",
    board: ["property_list", "properties", "property_master"],
    temporal: "Cell values reconstructed at as_of from the board activity log (values changed later are shown as they were).",
    columns: [
      { name: "property_code", meaning: "Property code.", from: ["property_code", "code"] },
      { name: "name", meaning: "Property name on the board.", from: ["property_name", "item_name"] },
      { name: "asset_manager", meaning: "Assigned asset manager (drives role scoping).", from: ["asset_manager"] },
      { name: "property_manager", meaning: "Property manager / PM firm.", from: ["property_manager", "pm", "pm_firm"] },
      { name: "status", meaning: "Status per ops.", from: ["status", "property_status"] },
      { name: "rsf", meaning: "RSF per ops.", from: ["rsf"], unit: "sf" },
      { name: "occupancy", meaning: "Occupancy as maintained by ops (text as entered).", from: ["occupancy", "occupancy_pct", "occupancy_"] },
    ],
  },
  {
    name: "ownership",
    grain: "one row per ownership link (child entity/property → parent entity/fund) in effect at as_of",
    meaning: "Ownership chain property → LLC → holdco → fund/JV with percentage and effective dates. `ownership_history` keeps every version.",
    system: "accounting",
    acc: ["ownership", "owner_entities", "ownership_chain", "entity_ownership", "ownership_interests"],
    temporal: "Resolved at as_of: effective_from ≤ as_of < effective_to, latest version known at as_of.",
    current: { key: ["child_id", "parent_id"], effective: "effective_from", end: "effective_to" },
    columns: [
      { name: "child_id", meaning: "Owned entity or property code.", from: ["entity_id", "child_id", "owned_entity_id", "child_entity_id", "property_code", "property"] },
      { name: "child_name", meaning: "Owned entity name.", from: ["entity_name", "child_name", "owned_entity"] },
      { name: "parent_id", meaning: "Owner entity / fund / JV id.", from: ["parent_id", "parent_entity_id", "owner_entity_id", "owner_id", "fund_id", "vehicle_id"] },
      { name: "parent_name", meaning: "Owner name.", from: ["parent_name", "parent_entity", "owner_name", "fund", "vehicle"] },
      P("Property code when the link is at property level."),
      { name: "ownership_pct", meaning: "Ownership percentage (percentage points).", from: ["ownership_pct", "pct", "percent", "percentage", "ownership_percent", "interest_pct"], unit: "pct" },
      { name: "effective_from", meaning: "Effective date of this link/version.", from: ["effective_date", "effective_from", "start_date", "from_date"], unit: "date" },
      { name: "effective_to", meaning: "End date (null = open).", from: ["effective_to", "end_date", "to_date"], unit: "date" },
    ],
  },
  {
    name: "tenants",
    grain: "one row per tenant record (accounting tenant id); duplicates of one company may exist",
    meaning: "Tenant master: legal name, DBA, parent/family, tax id. Identity links must be confirmed by tax id/guaranty/recital, never by name.",
    system: "accounting",
    acc: ["tenants", "tenant_master"],
    temporal: "known_at = recorded date if exported, else always visible.",
    columns: [
      { name: "tenant_id", meaning: "Tenant id.", from: ["tenant_id"] },
      { name: "legal_name", meaning: "Legal name.", from: ["legal_name", "tenant_name", "name"] },
      { name: "dba", meaning: "Doing-business-as name.", from: ["dba"] },
      { name: "parent_name", meaning: "Parent company as recorded.", from: ["parent_name", "parent", "parent_company"] },
      { name: "tax_id", meaning: "Tax id (EIN) when recorded: the strongest identity link.", from: ["tax_id", "ein", "tin"] },
    ],
  },
  {
    name: "leases",
    grain: "one row per lease",
    meaning: "Lease register: tenant, property, suite, area, term dates, type, status, move-out.",
    system: "accounting",
    acc: ["leases", "lease_master"],
    temporal: "start_date/end_date are the lease term (valid time); known_at = recorded date if exported.",
    columns: [
      { name: "lease_id", meaning: "Lease id.", from: ["lease_id"] },
      P(),
      { name: "tenant_id", meaning: "Tenant id.", from: ["tenant_id"] },
      { name: "suite", meaning: "Suite / unit.", from: ["suite", "unit"] },
      { name: "area_sf", meaning: "Leased area (sf).", from: ["area_sf", "rsf", "area"], unit: "sf" },
      { name: "start_date", meaning: "Commencement.", from: ["start", "start_date", "commencement_date", "lease_from"], unit: "date" },
      { name: "end_date", meaning: "Expiration (null = open-ended).", from: ["end", "end_date", "expiration_date", "lease_to"], unit: "date" },
      { name: "lease_type", meaning: "NNN / gross / full service.", from: ["lease_type"] },
      { name: "status", meaning: "Status as recorded.", from: ["status"] },
      { name: "move_out", meaning: "Move-out date if vacated.", from: ["move_out", "move_out_date"], unit: "date" },
    ],
  },
  {
    name: "charges",
    grain: "one row per recurring charge line per lease and effective window",
    meaning: "Scheduled recurring charges (base rent steps, recoveries, concessions/free rent) by lease.",
    system: "accounting",
    acc: ["charges", "charges_schedule", "recurring_charges", "charge_schedule", "lease_charges"],
    temporal: "valid time = from_date..to_date (the charge window); known_at = recorded date.",
    columns: [
      { name: "lease_id", meaning: "Lease id.", from: ["lease_id"] },
      P(),
      { name: "tenant_id", meaning: "Tenant id.", from: ["tenant_id"] },
      { name: "charge_code", meaning: "Charge code (RNT, CAM, TAX, INS, FREE...).", from: ["charge_code", "code", "charge_type"] },
      { name: "monthly_amount", meaning: "Monthly amount (negative = concession).", from: ["monthly_amount", "amount", "monthly"], unit: "USD" },
      { name: "from_date", meaning: "Window start.", from: ["from_date", "effective_from", "start_date", "start", "effective_date"], unit: "date" },
      { name: "to_date", meaning: "Window end.", from: ["to_date", "effective_to", "end_date", "end"], unit: "date" },
    ],
  },
  {
    name: "invoices",
    grain: "one row per tenant invoice line",
    meaning: "Monthly tenant billing.",
    system: "accounting",
    acc: ["tenant_invoices", "invoices", "billing"],
    temporal: "known_at = posting date.",
    columns: [
      { name: "invoice_id", meaning: "Invoice id.", from: ["invoice_id", "invoice_no", "invoice_number"] },
      P(),
      { name: "tenant_id", meaning: "Tenant id.", from: ["tenant_id"] },
      { name: "lease_id", meaning: "Lease id.", from: ["lease_id"] },
      { name: "invoice_date", meaning: "Invoice date.", from: ["invoice_date", "date"], unit: "date" },
      { name: "period", meaning: "Billing period (YYYY-MM).", from: ["period", "month", "billing_period"] },
      { name: "charge_code", meaning: "Charge code.", from: ["charge_code"] },
      { name: "amount", meaning: "Amount billed.", from: ["amount"], unit: "USD" },
    ],
  },
  {
    name: "receipts",
    grain: "one row per cash receipt / application",
    meaning: "Cash receipts: applied, unapplied, NSF/reversed.",
    system: "accounting",
    acc: ["cash_receipts", "receipts"],
    temporal: "known_at = posting/receipt date.",
    columns: [
      { name: "receipt_id", meaning: "Receipt id.", from: ["receipt_id", "id"] },
      P(),
      { name: "tenant_id", meaning: "Tenant id.", from: ["tenant_id"] },
      { name: "receipt_date", meaning: "Receipt date.", from: ["receipt_date", "date"], unit: "date" },
      { name: "lease_id", meaning: "Lease id.", from: ["lease_id"] },
      { name: "applied_amount", meaning: "Applied amount.", from: ["applied_amount"], unit: "USD" },
      { name: "unapplied_amount", meaning: "Unapplied amount (cash on account).", from: ["unapplied_amount"], unit: "USD" },
      { name: "reversal_of", meaning: "Receipt reversed (NSF).", from: ["reversal_of"] },
      { name: "amount", meaning: "Amount received.", from: ["amount"], unit: "USD" },
      { name: "applied_to", meaning: "Invoice applied to (null = unapplied).", from: ["applied_to", "invoice_id", "applied_invoice"] },
      { name: "status", meaning: "applied / unapplied / nsf.", from: ["status", "type"] },
    ],
  },
  {
    name: "credits",
    grain: "one row per tenant credit memo",
    meaning: "Credits issued to tenants (reason, approver, GL journal).",
    system: "accounting",
    acc: ["credits", "credit_memos"],
    temporal: "known_at = credit date.",
    columns: [{ name: "credit_id", meaning: "Credit id.", from: ["id", "credit_id"] }, { name: "credit_date", meaning: "Date.", from: ["date"], unit: "date" }, { name: "period", meaning: "Period.", from: ["period"] }, P(), { name: "tenant_id", meaning: "Tenant id.", from: ["tenant_id"] }, { name: "lease_id", meaning: "Lease id.", from: ["lease_id"] }, { name: "account", meaning: "Account credited.", from: ["account"] }, { name: "reason", meaning: "Reason.", from: ["reason"] }, { name: "amount", meaning: "Amount.", from: ["amount"], unit: "USD" }, { name: "journal_id", meaning: "GL journal.", from: ["journal_id"] }],
  },
  {
    name: "write_offs",
    grain: "one row per AR write-off",
    meaning: "Tenant receivable write-offs.",
    system: "accounting",
    acc: ["write_offs", "writeoffs"],
    temporal: "known_at = write-off date.",
    columns: [{ name: "write_off_id", meaning: "Id.", from: ["id", "write_off_id"] }, { name: "write_off_date", meaning: "Date.", from: ["date"], unit: "date" }, { name: "period", meaning: "Period.", from: ["period"] }, P(), { name: "tenant_id", meaning: "Tenant id.", from: ["tenant_id"] }, { name: "lease_id", meaning: "Lease id.", from: ["lease_id"] }, { name: "reason", meaning: "Reason.", from: ["reason"] }, { name: "amount", meaning: "Amount written off.", from: ["amount"], unit: "USD" }, { name: "journal_id", meaning: "GL journal.", from: ["journal_id"] }],
  },
  {
    name: "vendors",
    grain: "one row per vendor",
    meaning: "Vendor master (category, tax id).",
    system: "accounting",
    acc: ["vendors", "vendor_master"],
    temporal: "Static reference.",
    columns: [{ name: "vendor_id", meaning: "Vendor id.", from: ["vendor_id", "id"] }, { name: "name", meaning: "Name.", from: ["name", "vendor_name"] }, { name: "category", meaning: "Category.", from: ["category"] }, { name: "tax_id", meaning: "Tax id.", from: ["tax_id"] }],
  },
  {
    name: "tenant_ledger",
    grain: "one row per tenant ledger transaction",
    meaning: "Tenant ledger: charges, payments, credits, write-offs with running balance.",
    system: "accounting",
    acc: ["tenant_ledger"],
    temporal: "known_at = transaction date.",
    columns: [
      { name: "tenant_id", meaning: "Tenant id.", from: ["tenant_id"] },
      P(),
      { name: "lease_id", meaning: "Lease id.", from: ["lease_id"] },
      { name: "txn_date", meaning: "Transaction date.", from: ["date", "txn_date"], unit: "date" },
      { name: "txn_type", meaning: "Charge / Payment / Credit / Write-off / NSF.", from: ["type", "txn_type"] },
      { name: "charge_code", meaning: "Charge code.", from: ["charge_code"] },
      { name: "amount", meaning: "Signed amount (charges positive, payments negative).", from: ["amount"], unit: "USD" },
      { name: "balance", meaning: "Running balance after the transaction.", from: ["balance"], unit: "USD" },
    ],
  },
  {
    name: "aging",
    grain: "one row per tenant × property × aging report date",
    meaning: "AR aging snapshots. Negative buckets are credits: never net them against amounts owed.",
    system: "accounting",
    acc: ["ar_aging", "aging"],
    temporal: "report_date = snapshot date (from the file); known_at = report date.",
    columns: [
      { name: "report_date", meaning: "Aging report date.", expr: "COALESCE({report_date|as_of}, s._period)", unit: "date" },
      { name: "tenant_id", meaning: "Tenant id.", from: ["tenant_id"] },
      { name: "tenant_name", meaning: "Tenant name on the report.", from: ["tenant_name"] },
      P(),
      { name: "b0_30", meaning: "Current / 0–30 days.", from: ["current_0_30", "b0_30", "current", "days_0_30"], unit: "USD" },
      { name: "b31_60", meaning: "31–60 days.", from: ["days_31_60", "b31_60"], unit: "USD" },
      { name: "b61_90", meaning: "61–90 days.", from: ["days_61_90", "b61_90"], unit: "USD" },
      { name: "b91_plus", meaning: "91+ days.", from: ["days_91_plus", "b91_plus", "over_90"], unit: "USD" },
      { name: "total", meaning: "Total balance per report.", from: ["total", "balance"], unit: "USD" },
    ],
  },
  {
    name: "rent_roll",
    grain: "one row per suite × rent-roll month (occupied and vacant)",
    meaning: "Monthly rent roll exports: suite, lease, tenant, status, area, monthly base rent and recoveries.",
    system: "accounting",
    acc: ["rent_roll", "rent_rolls"],
    temporal: "month = rent roll month (file); known_at = export period end. Exports can be stale; compare with leases.",
    columns: [
      { name: "month", meaning: "Rent roll month (YYYY-MM).", expr: "COALESCE({month|period}, substr(s._period, 1, 7))" },
      P(),
      { name: "unit", meaning: "Suite / unit.", from: ["unit", "suite"] },
      { name: "lease_id", meaning: "Lease id (null for vacant).", from: ["lease_id"] },
      { name: "tenant_id", meaning: "Tenant id.", from: ["tenant_id"] },
      { name: "tenant_name", meaning: "Tenant name.", from: ["tenant_name"] },
      { name: "status", meaning: "Occupied / Vacant / ...", from: ["status"] },
      { name: "area_sf", meaning: "Area (sf).", from: ["area_sf", "rsf"], unit: "sf" },
      { name: "monthly_base_rent", meaning: "Monthly base rent in place.", from: ["monthly_base_rent", "base_rent"], unit: "USD" },
      { name: "monthly_recoveries", meaning: "Monthly recoveries billed (separate from rent).", from: ["monthly_recoveries", "recoveries"], unit: "USD" },
      { name: "market_rent_psf", meaning: "Market/asking rent psf (for vacant suites), if exported.", from: ["market_rent_psf", "asking_rent_psf", "market_rent"] },
      { name: "lease_from", meaning: "Lease start per rent roll.", from: ["lease_from"], unit: "date" },
      { name: "lease_to", meaning: "Lease end per rent roll.", from: ["lease_to"], unit: "date" },
    ],
  },
  {
    name: "gl",
    grain: "one row per GL journal line",
    meaning: "General ledger detail. amount = debit − credit (natural debit sign). Revenue lines are credits.",
    system: "accounting",
    acc: ["gl_detail", "gl", "general_ledger"],
    temporal: "period = accounting period; entry_date = journal date; known_at = posting date (or entry date). Lines posted after as_of are invisible.",
    columns: [
      { name: "journal_id", meaning: "Journal entry id.", from: ["journal_id", "je_id"] },
      { name: "entry_date", meaning: "Journal / effective date (valid time).", from: ["effective_date", "date", "entry_date", "journal_date"], unit: "date" },
      { name: "period", meaning: "Accounting period (YYYY-MM).", expr: "COALESCE({period|month}, substr(s._period, 1, 7))" },
      { name: "posting_date", meaning: "Date the line was posted.", from: ["posting_date", "posted_at", "posted_date"], unit: "date" },
      P(),
      { name: "account", meaning: "GL account number (join chart_of_accounts).", from: ["account", "account_number", "gl_account"] },
      { name: "account_name", meaning: "Account name.", from: ["account_name"] },
      { name: "description", meaning: "Line description.", from: ["description", "memo"] },
      { name: "counterparty", meaning: "Vendor / tenant on the line (v1 combined column).", from: ["vendor_tenant", "counterparty"] },
      { name: "tenant_id", meaning: "Tenant id on the line.", from: ["tenant_id"] },
      { name: "vendor_id", meaning: "Vendor id on the line.", from: ["vendor_id", "vendor"] },
      { name: "lease_id", meaning: "Lease id on the line.", from: ["lease_id"] },
      { name: "reversal_of", meaning: "Journal this line reverses (null = not a reversal).", from: ["reversal_of"] },
      { name: "adjustment_flag", meaning: "Y for manual/period-end adjustments.", from: ["adjustment_flag", "is_adjustment"] },
      { name: "reference", meaning: "Reference (invoice, loan id-period...).", from: ["reference", "ref"] },
      { name: "debit", meaning: "Debit.", from: ["debit"], unit: "USD" },
      { name: "credit", meaning: "Credit.", from: ["credit"], unit: "USD" },
      { name: "amount", meaning: "debit − credit (use dsum for exact totals).", expr: "COALESCE({debit}, 0) - COALESCE({credit}, 0)", unit: "USD" },
    ],
  },
  {
    name: "chart_of_accounts",
    grain: "one row per GL account",
    meaning: "Chart of accounts with category and whether the account is in NOI.",
    system: "accounting",
    acc: ["chart_of_accounts", "coa"],
    temporal: "Static reference.",
    columns: [
      { name: "account", meaning: "Account number.", from: ["account", "account_number"] },
      { name: "account_name", meaning: "Name.", from: ["account_name", "name"] },
      { name: "category", meaning: "Revenue / Operating Expense / Asset / Liability / ...", from: ["category", "classification", "type"] },
      { name: "in_noi", meaning: "Y when the account is part of NOI.", from: ["in_noi"] },
      { name: "account_group", meaning: "Account group (rent, recoveries, debt, cash...).", from: ["group", "account_group"] },
      { name: "noncash", meaning: "Y for noncash accounts (straight-line, depreciation).", from: ["noncash"] },
      { name: "restricted_cash", meaning: "Y for restricted cash accounts (escrows, reserves, lockbox).", from: ["restricted"] },
    ],
  },
  {
    name: "income_statement",
    grain: "one row per property × month × account",
    meaning: "Monthly income statement. Amounts natural-sign (revenue and expense positive).",
    system: "accounting",
    acc: ["income_statement_monthly", "income_statement", "income_statements"],
    temporal: "month = period; known_at = period end (or posting date if exported).",
    columns: [
      P(),
      { name: "month", meaning: "Period (YYYY-MM).", from: ["month", "period"] },
      { name: "account", meaning: "Account.", from: ["account"] },
      { name: "account_name", meaning: "Account name.", from: ["account_name"] },
      { name: "category", meaning: "Revenue / Operating Expense / ...", from: ["category"] },
      { name: "amount", meaning: "Natural-sign amount.", from: ["amount"], unit: "USD" },
      { name: "period_status", meaning: "Closed / Open when exported.", from: ["period_status"] },
    ],
  },
  {
    name: "fund_income_statement",
    grain: "one row per fund/vehicle × month × account",
    meaning: "Fund-level monthly income statement (natural sign). Not property-scoped: asset managers see fund totals, not other properties' detail.",
    system: "accounting",
    acc: ["income_statement_fund_monthly", "fund_income_statement"],
    temporal: "month = period; known_at = period end.",
    columns: [{ name: "fund", meaning: "Fund / vehicle id.", from: ["fund", "vehicle", "fund_id"] }, { name: "month", meaning: "Period.", from: ["month", "period"] }, { name: "account", meaning: "Account.", from: ["account"] }, { name: "account_name", meaning: "Account name.", from: ["account_name"] }, { name: "category", meaning: "Category.", from: ["category"] }, { name: "amount", meaning: "Amount.", from: ["amount"], unit: "USD" }],
  },
  {
    name: "fund_balance_sheet",
    grain: "one row per fund/vehicle × month-end × account",
    meaning: "Fund-level monthly balance sheet.",
    system: "accounting",
    acc: ["balance_sheet_fund_monthly", "fund_balance_sheet"],
    temporal: "as_of_date = balance date; known_at = balance date.",
    columns: [{ name: "fund", meaning: "Fund / vehicle id.", from: ["fund", "vehicle", "fund_id"] }, { name: "as_of_date", meaning: "Balance date.", from: ["as_of", "balance_date"], unit: "date" }, { name: "account", meaning: "Account.", from: ["account"] }, { name: "account_name", meaning: "Account name.", from: ["account_name"] }, { name: "amount", meaning: "Balance.", from: ["amount", "balance"], unit: "USD" }],
  },
  {
    name: "balance_sheet",
    grain: "one row per property × month-end × account",
    meaning: "Monthly balance sheet.",
    system: "accounting",
    acc: ["balance_sheet", "balance_sheets", "balance_sheet_monthly"],
    temporal: "as_of_date = balance date; known_at = balance date.",
    columns: [
      P(),
      { name: "as_of_date", meaning: "Balance date.", expr: "COALESCE({as_of|balance_date}, s._period)", unit: "date" },
      { name: "account", meaning: "Account.", from: ["account"] },
      { name: "account_name", meaning: "Account name.", from: ["account_name"] },
      { name: "classification", meaning: "Classification.", from: ["classification", "category"] },
      { name: "amount", meaning: "Balance.", from: ["amount", "balance"], unit: "USD" },
      { name: "loan_id", meaning: "Loan reference on debt lines.", from: ["loan_ref", "loan_id"] },
    ],
  },
  {
    name: "close_status",
    grain: "one row per property × period",
    meaning: "Close calendar: whether a property's month is closed. status_at_as_of recomputes the status as it stood at as_of.",
    system: "accounting",
    acc: ["close_calendar", "close_status", "period_close"],
    temporal: "status_at_as_of = closed only if closed_at ≤ as_of.",
    columns: [
      P(),
      { name: "period", meaning: "Period (YYYY-MM).", from: ["period", "month"] },
      { name: "status", meaning: "Status as exported.", from: ["status"] },
      { name: "closed_at", meaning: "When the period was closed.", from: ["closed_at", "close_date", "closed_date"], unit: "date" },
      { name: "status_at_as_of", meaning: "closed/open as of the query as_of.", expr: "CASE WHEN {closed_at|close_date|closed_date} IS NOT NULL AND substr({closed_at|close_date|closed_date},1,10) <= vera_asof() THEN 'closed' ELSE 'open' END" },
    ],
  },
  {
    name: "budgets",
    grain: "one row per property × month × account × budget version",
    meaning: "Budgets and reforecasts by account.",
    system: "accounting",
    acc: ["budget", "budgets"],
    temporal: "Budgets are known in advance; version distinguishes original vs reforecast.",
    columns: [
      P(),
      { name: "month", meaning: "Month (YYYY-MM).", from: ["month", "period"] },
      { name: "account", meaning: "Account.", from: ["account"] },
      { name: "account_name", meaning: "Account name.", from: ["account_name"] },
      { name: "version", meaning: "Budget / reforecast version.", from: ["version", "budget_version", "scenario"] },
      { name: "amount", meaning: "Budget amount (natural sign).", from: ["amount"], unit: "USD" },
    ],
  },
  {
    name: "cash_balances",
    grain: "one row per cash account × month",
    meaning: "Month-end cash balances by account (operating, lockbox, escrows, reserves). restricted_cash = 1 for restricted accounts (not freely available).",
    system: "accounting",
    acc: ["cash_balances_monthly", "cash_balances", "cash"],
    temporal: "month-end balances; known_at = month end.",
    columns: [
      { name: "month", meaning: "Month.", expr: "COALESCE({month|period}, substr(s._period,1,7))" },
      P(),
      { name: "cash_account_id", meaning: "Cash account id.", from: ["cash_account_id", "account_id", "bank_account_id"] },
      { name: "gl_account", meaning: "GL cash account.", from: ["gl_account", "account"] },
      { name: "account_type", meaning: "Operating / Lockbox / escrow / reserve.", from: ["account_type", "type", "cash_type"] },
      { name: "restricted_cash", meaning: "1 when the cash is restricted (escrow/reserve/lockbox).", expr: "CASE WHEN lower(CAST({restricted_cash|is_restricted|restricted_flag|restricted} AS TEXT)) IN ('1','y','yes','true','restricted') THEN 1 ELSE 0 END" },
      { name: "activity", meaning: "Net activity in the month.", from: ["activity"], unit: "USD" },
      { name: "balance", meaning: "Month-end balance.", from: ["balance", "amount"], unit: "USD" },
    ],
  },
  {
    name: "cash_accounts",
    grain: "one row per cash account",
    meaning: "Cash account master: bank, GL account, type, restriction and the loan it is pledged to.",
    system: "accounting",
    acc: ["cash_accounts"],
    temporal: "Static reference.",
    columns: [
      { name: "cash_account_id", meaning: "Cash account id.", from: ["cash_account_id", "account_id"] },
      P(),
      { name: "gl_account", meaning: "GL account.", from: ["gl_account"] },
      { name: "account_type", meaning: "Type.", from: ["account_type"] },
      { name: "bank", meaning: "Bank.", from: ["bank"] },
      { name: "restricted_cash", meaning: "1 when restricted.", expr: "CASE WHEN lower(CAST({restricted} AS TEXT)) IN ('1','y','yes','true') THEN 1 ELSE 0 END" },
      { name: "restriction", meaning: "Restriction description.", from: ["restriction"] },
      { name: "loan_id", meaning: "Loan the account is pledged to.", from: ["loan_ref", "loan_id"] },
    ],
  },
  {
    name: "basis",
    grain: "one row per fixed-asset/basis ledger entry",
    meaning: "Fixed-asset / basis ledger: acquisition cost allocation, capitalized improvements, disposals, impairments, with cumulative basis.",
    system: "accounting",
    acc: ["basis_ledger", "fixed_assets", "fixed_asset_ledger", "basis"],
    temporal: "effective_date = valid date; known_at = recorded_date.",
    columns: [
      P(),
      { name: "effective_date", meaning: "Effective date of the entry.", from: ["effective_date", "date", "entry_date"], unit: "date" },
      { name: "recorded_date", meaning: "Recorded date.", from: ["recorded_date", "recorded_at"], unit: "date" },
      { name: "account", meaning: "Asset account.", from: ["account"] },
      { name: "category", meaning: "Land / building / improvements / ...", from: ["category", "type", "entry_type"] },
      { name: "event", meaning: "Acquisition allocation / capitalized improvement / disposal / impairment.", from: ["event"] },
      { name: "amount", meaning: "Amount.", from: ["amount", "cost"], unit: "USD" },
      { name: "cumulative_basis", meaning: "Cumulative basis after the entry.", from: ["cumulative_basis"], unit: "USD" },
      { name: "acquisition_price", meaning: "Acquisition price (acquisition rows).", from: ["acquisition_price"], unit: "USD" },
    ],
  },
  {
    name: "job_cost",
    grain: "one row per capital job × cost code line",
    meaning: "Capital project budget lines: original/revised budget, committed, invoiced to date, retainage, approved budget, planned vs forecast completion, construction loan.",
    system: "accounting",
    acc: ["job_cost_lines", "job_cost", "construction_jobs", "job_budget", "job_costs"],
    temporal: "Snapshot as exported (current); approval_date = valid date.",
    columns: [
      { name: "job_id", meaning: "Job id.", from: ["job_id", "job_code"] },
      P(),
      { name: "job_name", meaning: "Job name.", from: ["job_name"] },
      { name: "status", meaning: "Job status.", from: ["status"] },
      { name: "cost_code", meaning: "Cost code.", from: ["cost_code"] },
      { name: "original_budget", meaning: "Original line budget.", from: ["original_budget", "original"], unit: "USD" },
      { name: "revised_budget", meaning: "Revised line budget.", from: ["revised_budget", "revised"], unit: "USD" },
      { name: "committed", meaning: "Committed (POs/contracts).", from: ["committed", "commitments", "committed_cost"], unit: "USD" },
      { name: "invoiced_to_date", meaning: "Invoiced to date.", from: ["invoiced_to_date", "invoiced"], unit: "USD" },
      { name: "retainage", meaning: "Retainage held.", from: ["retainage_held", "retainage", "retention"], unit: "USD" },
      { name: "approved_budget", meaning: "Job-level approved budget (repeated per line: never sum across lines).", from: ["approved_budget"], unit: "USD" },
      { name: "loan_id", meaning: "Construction loan funding the job.", from: ["loan_ref", "loan_id"] },
    ],
  },
  {
    name: "job_commitments",
    grain: "one row per purchase order / commitment",
    meaning: "Capital job commitments (POs) by vendor and cost code.",
    system: "accounting",
    acc: ["job_cost_commitments"],
    temporal: "known_at = PO date.",
    columns: [{ name: "po_number", meaning: "PO number.", from: ["po_number"] }, { name: "job_id", meaning: "Job id.", from: ["job_id"] }, P(), { name: "vendor_id", meaning: "Vendor id.", from: ["vendor_id"] }, { name: "cost_code", meaning: "Cost code.", from: ["cost_code"] }, { name: "po_date", meaning: "PO date.", from: ["po_date"], unit: "date" }, { name: "amount", meaning: "Committed amount.", from: ["amount"], unit: "USD" }],
  },
  {
    name: "job_invoices",
    grain: "one row per job-cost (contractor) invoice",
    meaning: "Capital job invoices with retainage and payment status.",
    system: "accounting",
    acc: ["job_cost_invoices"],
    temporal: "invoice_date = valid date; known_at = posted_date.",
    columns: [{ name: "invoice_id", meaning: "Invoice id.", from: ["invoice_id"] }, { name: "job_id", meaning: "Job id.", from: ["job_id"] }, P(), { name: "vendor_id", meaning: "Vendor id.", from: ["vendor_id"] }, { name: "po_number", meaning: "PO.", from: ["po_number"] }, { name: "cost_code", meaning: "Cost code.", from: ["cost_code"] }, { name: "invoice_date", meaning: "Invoice date.", from: ["invoice_date"], unit: "date" }, { name: "posted_date", meaning: "Posted date.", from: ["posted_date"], unit: "date" }, { name: "amount", meaning: "Amount.", from: ["amount"], unit: "USD" }, { name: "retainage", meaning: "Retainage withheld.", from: ["retainage"], unit: "USD" }, { name: "status", meaning: "Status.", from: ["status"] }],
  },
  {
    name: "draws",
    grain: "one row per construction draw (accounting)",
    meaning: "Construction loan draws: requested, approved, funded, eligible costs to date and loan commitment.",
    system: "accounting",
    acc: ["construction_draws", "draws", "draw_requests"],
    temporal: "requested_date = valid date; known_at = requested date.",
    columns: [
      { name: "draw_id", meaning: "Draw id.", from: ["draw_id", "draw_no"] },
      { name: "loan_id", meaning: "Loan id.", from: ["loan_id", "loan_ref"] },
      { name: "job_id", meaning: "Job id.", from: ["job_id", "job_code"] },
      P(),
      { name: "draw_number", meaning: "Draw number.", from: ["draw_number"] },
      { name: "requested_date", meaning: "Requested.", from: ["requested_date"], unit: "date" },
      { name: "requested", meaning: "Requested amount.", from: ["requested_amount", "requested", "amount_requested"], unit: "USD" },
      { name: "approved", meaning: "Approved amount.", from: ["approved_amount", "approved", "amount_approved"], unit: "USD" },
      { name: "funded_date", meaning: "Funded.", from: ["funded_date"], unit: "date" },
      { name: "funded", meaning: "Funded amount.", from: ["funded_amount", "funded", "amount_funded"], unit: "USD" },
      { name: "eligible_costs_to_date", meaning: "Eligible project costs to date at the draw.", from: ["eligible_costs_to_date"], unit: "USD" },
      { name: "status", meaning: "Status.", from: ["status"] },
      { name: "loan_commitment", meaning: "Construction loan commitment.", from: ["loan_commitment"], unit: "USD" },
    ],
  },
  {
    name: "loans",
    grain: "one row per loan (accounting loan register; includes repaid/refinanced historical loans)",
    meaning: "Loan register as recorded in accounting: type, lender, borrower entity, fund, collateral codes with allocated amounts, original amount, commitment, origination, maturity as booked, rate terms, status, payoff date, current balance. Join loan_terms (executed documents) for contractual terms and loans_recorded for monthly balances/interest; loan_tracker is the ops view.",
    system: "accounting",
    acc: ["loan_register", "loans"],
    board: ["loan_master", "loans"],
    enrich: { view: "loan_tracker", key: "loan_id", columns: ["all_in_rate", "guarantor", "extension_status", "covenants"] },
    temporal: "Static register as exported; all_in_rate, guarantor, extension_status and covenants are joined from loan_tracker at as_of (cite via loan_tracker_lid) (falls back to the tracker loan master when no register is exported); maturity_date here is as booked (check loan_terms for executed extensions/modifications).",
    columns: [
      { name: "loan_id", meaning: "Loan id.", from: ["loan_ref", "loan_id", "item_name"] },
      { name: "loan_name", meaning: "Loan name.", from: ["loan_name"] },
      { name: "loan_type", meaning: "mortgage / pool / construction / mezzanine / subscription line.", from: ["loan_type", "type", "item_group"] },
      { name: "lender", meaning: "Lender.", from: ["lender"] },
      { name: "borrower_entity_id", meaning: "Borrowing entity.", from: ["borrower_entity_id", "borrower"] },
      { name: "fund", meaning: "Fund / vehicle.", from: ["fund"] },
      { name: "collateral_codes", meaning: "Collateral property codes (space-separated; see loan_collateral).", from: ["collateral_codes", "collateral"] },
      { name: "allocated_amounts", meaning: "Allocated loan amounts per collateral code (same order).", from: ["allocated_amounts"] },
      { name: "original_amount", meaning: "Original amount.", from: ["original_amount", "original_balance"], unit: "USD" },
      { name: "commitment", meaning: "Commitment.", from: ["commitment"], unit: "USD" },
      { name: "origination_date", meaning: "Origination.", from: ["origination_date"], unit: "date" },
      { name: "maturity_date", meaning: "Maturity as booked.", from: ["maturity_date", "maturity"], unit: "date" },
      { name: "rate_type", meaning: "fixed / floating.", from: ["rate_type"] },
      { name: "fixed_rate", meaning: "Fixed rate as a decimal (0.0535 = 5.35%).", from: ["fixed_rate"] },
      { name: "index_name", meaning: "Floating index.", from: ["index"] },
      { name: "spread", meaning: "Spread as a decimal (0.0275 = 2.75%).", from: ["spread"] },
      { name: "amortization_years", meaning: "Amortization years (null = interest-only).", from: ["amortization_years"] },
      { name: "status", meaning: "active / repaid / refinanced / ...", from: ["status"] },
      { name: "payoff_date", meaning: "Payoff date.", from: ["payoff_date"], unit: "date" },
      { name: "current_balance", meaning: "Balance at 2026-11 per register (see loans_recorded for monthly).", from: ["balance_2026_11", "current_balance", "balance"], unit: "USD" },
      { name: "all_in_rate", meaning: "All-in rate as entered in the tracker loan master (percent text, provisional; executed terms in loan_terms).", from: ["all_in_rate", "current_rate"] },
      { name: "guarantor", meaning: "Guarantor per the tracker loan master (see guaranties for executed documents).", from: ["guarantor"] },
      { name: "extension_status", meaning: "Extension status per the tracker loan master (provisional; executed extensions in loan_terms).", from: ["extension_status"] },
      { name: "covenants", meaning: "Covenant text per the tracker loan master (see covenant_definitions).", from: ["covenants"] },
    ],
  },
  {
    name: "loan_tracker",
    grain: "one row per loan (tracker loan master)",
    meaning: "Loan master as maintained in the tracker: lender, collateral, balances, rate, maturity, extension status, rate cap expiry, covenants (text), guarantor. Ops view: provisional vs accounting and executed documents.",
    system: "tracker",
    board: ["loan_master"],
    temporal: "Cell values reconstructed at as_of from the board activity log.",
    columns: [
      { name: "loan_id", meaning: "Loan id.", from: ["loan_id", "item_name"] },
      { name: "lender", meaning: "Lender.", from: ["lender"] },
      { name: "collateral", meaning: "Collateral property codes as listed.", from: ["collateral", "collateral_codes"] },
      { name: "loan_type", meaning: "Loan type.", from: ["loan_type", "item_group"] },
      { name: "fund", meaning: "Fund.", from: ["fund"] },
      { name: "original_balance", meaning: "Original balance.", from: ["original_balance"], unit: "USD" },
      { name: "current_balance", meaning: "Current balance per tracker.", from: ["current_balance"], unit: "USD" },
      { name: "balance_as_of", meaning: "Balance as of.", from: ["balance_as_of"], unit: "date" },
      { name: "rate_type", meaning: "Fixed / floating.", from: ["rate_type"] },
      { name: "index_name", meaning: "Index.", from: ["index"] },
      { name: "spread", meaning: "Spread as entered.", from: ["spread"] },
      { name: "fixed_rate", meaning: "Fixed rate as entered.", from: ["fixed_rate"] },
      { name: "all_in_rate", meaning: "All-in rate as entered.", from: ["current_rate", "all_in_rate"] },
      { name: "amortization", meaning: "Amortization as entered.", from: ["amortization"] },
      { name: "maturity_date", meaning: "Maturity per tracker.", from: ["maturity", "maturity_date"], unit: "date" },
      { name: "extension_status", meaning: "Extension status per tracker.", from: ["extension_status"] },
      { name: "rate_cap_expiry", meaning: "Rate cap expiry per tracker.", from: ["rate_cap_expiry"], unit: "date" },
      { name: "covenants", meaning: "Covenant summary text.", from: ["covenants"] },
      { name: "guarantor", meaning: "Guarantor.", from: ["guarantor"] },
      { name: "status", meaning: "Status.", from: ["status"] },
      { name: "notes", meaning: "Notes.", from: ["notes"] },
    ],
  },
  {
    name: "loans_recorded",
    grain: "one row per loan × property × month (accounting notes payable)",
    meaning: "Loans as recorded in accounting each month: balance, current/long-term split, maturity and rate as recorded, interest posted, principal paid.",
    system: "accounting",
    acc: ["notes_payable_monthly", "notes_payable", "loans_recorded", "loan_balances"],
    temporal: "month = balance month; known_at = month end.",
    columns: [
      { name: "month", meaning: "Month.", expr: "COALESCE({month|period}, substr(s._period,1,7))" },
      P(),
      { name: "loan_id", meaning: "Loan id.", from: ["loan_ref", "loan_id"] },
      { name: "lender", meaning: "Lender.", from: ["lender"] },
      { name: "balance", meaning: "Recorded balance (this property's share for pools).", from: ["balance", "principal_balance"], unit: "USD" },
      { name: "current_portion", meaning: "Current portion (due within 12 months).", from: ["current_portion"], unit: "USD" },
      { name: "long_term_portion", meaning: "Long-term portion.", from: ["long_term_portion"], unit: "USD" },
      { name: "maturity_date", meaning: "Maturity as recorded.", from: ["maturity_date", "maturity"], unit: "date" },
      { name: "rate", meaning: "Rate as recorded, in percent (6.8 = 6.80%).", from: ["rate_recorded", "rate", "interest_rate"], unit: "pct" },
      { name: "interest_posted", meaning: "Interest posted in the month.", from: ["interest_posted"], unit: "USD" },
      { name: "principal_paid", meaning: "Principal paid in the month.", from: ["principal_paid"], unit: "USD" },
      { name: "loan_type", meaning: "Loan type.", from: ["loan_type"] },
    ],
  },
  {
    name: "loan_terms",
    grain: "one row per loan × term field (maturity_date, fixed_rate_pct, spread_pct, principal, amortization, payoff) in effect at as_of",
    meaning: "Contractual loan terms from EXECUTED loan documents (agreement, then modifications/extensions/payoff letters), each with effective date, signed and uploaded dates and the clause. `loan_terms_history` keeps every version including unexecuted drafts (executed = 0 never governs).",
    system: "documents",
    sql: `SELECT t._lid AS _lid, t.loan_id, t.field, t.value, t.previous_value, t.effective_date, t.signed_date, t.uploaded_at, t.doc_id, t.doc_type, t.executed, t.clause_ref, t._known_at AS known_at FROM loan_doc_terms_raw t WHERE vera_ok(t._known_at, t._prop, 0)`,
    temporal: "effective_date = when the term took effect; known_at = upload date (a document uploaded later is unknown before). Resolved at as_of among executed documents.",
    current: { key: ["loan_id", "field"], effective: "effective_date", onlyWhere: "executed = 1" },
    columns: [
      { name: "loan_id", meaning: "Loan id." },
      { name: "field", meaning: "maturity_date | fixed_rate_pct | spread_pct | principal | amortization | payoff." },
      { name: "value", meaning: "Value (rates in percent)." },
      { name: "previous_value", meaning: "Previous value stated by the amending document." },
      { name: "effective_date", meaning: "Effective date.", unit: "date" },
      { name: "signed_date", meaning: "Signed date.", unit: "date" },
      { name: "uploaded_at", meaning: "Uploaded to the library.", unit: "date" },
      { name: "doc_id", meaning: "Document." },
      { name: "doc_type", meaning: "Document type." },
      { name: "executed", meaning: "1 when executed." },
      { name: "clause_ref", meaning: "Clause." },
    ],
  },
  {
    name: "loan_terms_recorded",
    grain: "one row per loan in effect at as_of (accounting loan term history)",
    meaning: "Loan term versions as recorded in accounting (rate/maturity changes) with effective and recorded dates; `loan_terms_recorded_history` keeps every version. Executed documents (loan_terms) govern on conflict.",
    system: "accounting",
    acc: ["loan_history", "loan_term_history", "loan_modifications"],
    temporal: "effective_date = when the term took effect; known_at = when recorded. Resolved at as_of.",
    current: { key: ["loan_id"], effective: "effective_date" },
    columns: [
      { name: "loan_id", meaning: "Loan id.", from: ["loan_id", "loan_ref"] },
      { name: "effective_date", meaning: "Effective date of the version.", from: ["effective_date", "effective_from"], unit: "date" },
      { name: "recorded_date", meaning: "Recorded date.", from: ["recorded_at", "recorded_date", "posting_date", "entered_at"], unit: "date" },
    ],
  },
  {
    name: "valuations",
    grain: "one row per property × valuation",
    meaning: "Appraisals and internal marks with cap rate.",
    system: "accounting",
    acc: ["appraisals", "valuations", "marks"],
    temporal: "valuation_date = valid date; known_at = recorded_date.",
    columns: [
      { name: "appraisal_id", meaning: "Id.", from: ["appraisal_id", "id"] },
      P(),
      { name: "valuation_date", meaning: "Valuation date.", from: ["valuation_date", "appraisal_date", "date", "as_of"], unit: "date" },
      { name: "value", meaning: "Value.", from: ["value", "appraised_value", "market_value", "amount"], unit: "USD" },
      { name: "cap_rate", meaning: "Cap rate (percent).", from: ["cap_rate"], unit: "pct" },
      { name: "appraiser", meaning: "Appraiser.", from: ["appraiser"] },
      { name: "source_type", meaning: "external / internal mark.", from: ["valuation_type", "source", "type"] },
      { name: "recorded_date", meaning: "Recorded.", from: ["recorded_date"], unit: "date" },
    ],
  },
  {
    name: "payables",
    grain: "one row per vendor invoice",
    meaning: "Payables (open and paid) by vendor.",
    system: "accounting",
    acc: ["payables_open", "payables", "ap_invoices"],
    temporal: "known_at = invoice/posting date.",
    columns: [P(), { name: "vendor_id", meaning: "Vendor id.", from: ["vendor_id", "vendor_code"] },
      { name: "vendor", meaning: "Vendor name.", from: ["vendor"] },
      { name: "posted_date", meaning: "Posted date (known_at).", from: ["posted_date", "posting_date"], unit: "date" },
      { name: "period", meaning: "Period.", from: ["period"] },
      { name: "account", meaning: "Expense account.", from: ["account"] }, { name: "invoice_no", meaning: "Invoice number.", from: ["invoice_no", "invoice_id"] }, { name: "invoice_date", meaning: "Invoice date.", from: ["invoice_date"], unit: "date" }, { name: "amount", meaning: "Amount.", from: ["amount", "total_amount"], unit: "USD" }, { name: "status", meaning: "OPEN / PAID.", from: ["status"] }],
  },
  {
    name: "fees",
    grain: "one row per fee invoice",
    meaning: "AM/CM/development/leasing fees billed to funds and JVs. Executive only (JV partner economics).",
    system: "accounting",
    acc: ["fee_invoices", "fees"],
    execOnly: true,
    temporal: "known_at = invoice date.",
    columns: [P(), { name: "fee_type", meaning: "Fee type.", from: ["fee_type", "type"] }, { name: "billed_to", meaning: "Fund / JV billed.", from: ["billed_to", "vehicle", "fund", "jv"] }, { name: "basis_amount", meaning: "Fee base.", from: ["basis_amount", "fee_base", "base_amount"], unit: "USD" }, { name: "rate", meaning: "Rate.", from: ["rate", "fee_rate"] }, { name: "amount", meaning: "Fee amount.", from: ["amount", "fee_amount"], unit: "USD" }],
  },
  {
    name: "intercompany",
    grain: "one row per intercompany balance",
    meaning: "Intercompany balances between entities (should net to zero). Executive only.",
    system: "accounting",
    acc: ["intercompany", "intercompany_balances"],
    execOnly: true,
    temporal: "known_at = balance date.",
    columns: [P(), { name: "amount", meaning: "Balance.", from: ["amount", "balance"], unit: "USD" }],
  },
  {
    name: "fee_allocations",
    grain: "one row per fee invoice × property allocation",
    meaning: "Fee invoices allocated to properties/jobs (fee type, amount, posted period).",
    system: "accounting",
    acc: ["fee_allocations"],
    execOnly: true,
    temporal: "posted_period = period posted; known_at = period end.",
    columns: [{ name: "fee_invoice_id", meaning: "Fee invoice.", from: ["fee_invoice_id"] }, { name: "fund", meaning: "Fund / JV.", from: ["fund"] }, { name: "quarter", meaning: "Quarter.", from: ["quarter"] }, P(), { name: "fee_type", meaning: "Fee type.", from: ["fee_type"] }, { name: "job_id", meaning: "Job (development/CM fees).", from: ["job_id"] }, { name: "amount", meaning: "Allocated amount.", from: ["amount"], unit: "USD" }, { name: "posted_period", meaning: "Posted period.", from: ["posted_period"] }],
  },
  {
    name: "recovery_terms",
    grain: "one row per lease (recovery terms)",
    meaning: "Lease recovery terms: method, pools, pro-rata share and its RSF denominator, base year amounts, CAM cap type/%/base, exclusions, gross-up %, admin fee, monthly estimates by year.",
    system: "accounting",
    acc: ["lease_recovery_terms"],
    temporal: "Current terms as exported.",
    columns: [{ name: "lease_id", meaning: "Lease id.", from: ["lease_id"] }, P(), { name: "tenant_id", meaning: "Tenant id.", from: ["tenant_id"] }, { name: "method", meaning: "Recovery method (NNN, base year, fixed CAM...).", from: ["method"] }, { name: "pro_rata_share", meaning: "Pro-rata share (fraction).", from: ["pro_rata_share"] }, { name: "share_denominator_rsf", meaning: "RSF used as the share denominator.", from: ["share_denominator_rsf"], unit: "sf" }, { name: "lease_rsf", meaning: "Lease RSF.", from: ["lease_rsf"], unit: "sf" }, { name: "base_year", meaning: "Base year.", from: ["base_year"] }, { name: "cam_cap_type", meaning: "CAM cap type.", from: ["cam_cap_type"] }, { name: "cam_cap_pct", meaning: "CAM cap %.", from: ["cam_cap_pct"] }, { name: "exclusions", meaning: "Excluded cost categories.", from: ["exclusions"] }, { name: "gross_up_pct", meaning: "Gross-up occupancy (fraction).", from: ["gross_up_pct"] }],
  },
  {
    name: "recovery_pools",
    grain: "one row per property × year × pool × account",
    meaning: "Recovery pools: actual, excluded and eligible amounts per account, average occupancy, gross-up.",
    system: "accounting",
    acc: ["recovery_pools"],
    temporal: "year = pool year; known_at = year end.",
    columns: [P(), { name: "year", meaning: "Year.", from: ["year"] }, { name: "scope", meaning: "Full year / partial.", from: ["scope"] }, { name: "pool", meaning: "CAM / TAX / INS.", from: ["pool"] }, { name: "account", meaning: "Account.", from: ["account"] }, { name: "actual_amount", meaning: "Actual.", from: ["actual_amount"], unit: "USD" }, { name: "excluded_amount", meaning: "Excluded.", from: ["excluded_amount"], unit: "USD" }, { name: "eligible_amount", meaning: "Eligible.", from: ["eligible_amount"], unit: "USD" }, { name: "occupancy_avg", meaning: "Average occupancy (fraction).", from: ["occupancy_avg"] }, { name: "gross_up_amount", meaning: "Gross-up.", from: ["gross_up_amount"], unit: "USD" }],
  },
  {
    name: "recovery_reconciliations",
    grain: "one row per property × year × lease × pool",
    meaning: "Annual recovery reconciliations: tenant share due vs estimates billed, balance due, cap, base-year amount, status and billing.",
    system: "accounting",
    acc: ["recovery_reconciliations"],
    temporal: "year = reconciliation year; known_at = billed date when billed.",
    columns: [P(), { name: "year", meaning: "Year.", from: ["year"] }, { name: "lease_id", meaning: "Lease.", from: ["lease_id"] }, { name: "tenant_id", meaning: "Tenant.", from: ["tenant_id"] }, { name: "pool", meaning: "Pool.", from: ["pool"] }, { name: "method", meaning: "Method.", from: ["method"] }, { name: "pro_rata_share", meaning: "Share used.", from: ["pro_rata_share"] }, { name: "pool_eligible", meaning: "Pool eligible.", from: ["pool_eligible"], unit: "USD" }, { name: "cap_amount", meaning: "Cap amount.", from: ["cap_amount"], unit: "USD" }, { name: "tenant_share_due", meaning: "Tenant share due.", from: ["tenant_share_due"], unit: "USD" }, { name: "estimates_billed", meaning: "Estimates billed.", from: ["estimates_billed"], unit: "USD" }, { name: "balance_due", meaning: "Balance due (+ owed by tenant, − refund).", from: ["balance_due"], unit: "USD" }, { name: "status", meaning: "Status.", from: ["status"] }, { name: "billed_date", meaning: "Billed.", from: ["billed_date"], unit: "date" }],
  },
  {
    name: "incidents",
    grain: "one row per operations incident (tracker)",
    meaning: "Operations incidents log: property, date, category, vendor, PM firm, estimated cost, status.",
    system: "tracker",
    board: ["operations_incidents", "incidents"],
    temporal: "Cell values at as_of (activity log).",
    columns: [{ name: "incident", meaning: "Incident name.", from: ["item_name"] }, P(), { name: "incident_date", meaning: "Date.", from: ["incident_date"], unit: "date" }, { name: "category", meaning: "Category.", from: ["category"] }, { name: "vendor", meaning: "Vendor.", from: ["vendor"] }, { name: "vendor_id", meaning: "Vendor id.", from: ["vendor_id"] }, { name: "pm_firm", meaning: "PM firm.", from: ["pm_firm"] }, { name: "estimated_cost", meaning: "Estimated cost.", from: ["estimated_cost"], unit: "USD" }, { name: "status", meaning: "Status.", from: ["status"] }],
  },
  {
    name: "watchlist",
    grain: "one row per tenant watchlist / collections item",
    meaning: "Tenant watchlist & collections notes (disputes, payment plans) as kept by ops; AR figures here are provisional (aging governs).",
    system: "tracker",
    board: ["tenant_watchlist_and_collections", "tenant_watchlist"],
    temporal: "Cell values at as_of (activity log).",
    columns: [{ name: "tenant_name", meaning: "Tenant name.", from: ["item_name"] }, { name: "tenant_id", meaning: "Tenant id.", from: ["tenant_id"] }, P(), { name: "parent", meaning: "Parent / guarantor as noted (not a confirmed identity link).", from: ["parent"] }, { name: "status", meaning: "Status.", from: ["status"] }, { name: "past_due_61_plus", meaning: "61+ past due as noted.", from: ["past_due_61_plus"], unit: "USD" }, { name: "total_ar", meaning: "Total AR as noted.", from: ["total_ar"], unit: "USD" }, { name: "note", meaning: "Note.", from: ["note"] }, { name: "next_step", meaning: "Next step.", from: ["next_step"] }, { name: "aging_as_of", meaning: "Aging as of.", from: ["as_of"], unit: "date" }],
  },
  {
    name: "leasing_pipeline",
    grain: "one row per leasing deal (new, renewal, expansion)",
    meaning: "Leasing pipeline & renewals: stage, suite, area, proposed rent, target start, lease link.",
    system: "tracker",
    board: ["leasing_pipeline_and_renewals", "leasing_pipeline"],
    temporal: "Cell values at as_of (activity log).",
    columns: [{ name: "deal", meaning: "Deal name.", from: ["item_name"] }, P(), { name: "tenant_id", meaning: "Tenant id.", from: ["tenant_id"] }, { name: "deal_type", meaning: "Deal type.", from: ["deal_type"] }, { name: "stage", meaning: "Stage.", from: ["stage"] }, { name: "suite", meaning: "Suite.", from: ["suite"] }, { name: "area_sf", meaning: "Area.", from: ["area_sf"], unit: "sf" }, { name: "proposed_rent_psf", meaning: "Proposed rent $/SF.", from: ["proposed_rent_psf"] }, { name: "target_start", meaning: "Target start.", from: ["target_start"], unit: "date" }, { name: "lease_id", meaning: "Lease id.", from: ["lease_id"] }],
  },
  {
    name: "capex_tracker",
    grain: "one row per capital project (tracker)",
    meaning: "Capex/project tracker: status, budgets as maintained by construction managers, % complete, planned vs forecast completion. Provisional vs job_cost.",
    system: "tracker",
    board: ["capex_and_project_tracker", "capex_projects"],
    temporal: "Cell values at as_of (activity log).",
    columns: [{ name: "project", meaning: "Project name.", from: ["item_name"] }, P(), { name: "job_id", meaning: "Job id.", from: ["job_id"] }, { name: "status", meaning: "Status.", from: ["status"] }, { name: "approved_budget", meaning: "Approved budget.", from: ["approved_budget"], unit: "USD" }, { name: "revised_budget", meaning: "Revised budget.", from: ["revised_budget"], unit: "USD" }, { name: "invoiced_to_date", meaning: "Invoiced.", from: ["invoiced_to_date"], unit: "USD" }, { name: "committed", meaning: "Committed.", from: ["committed"], unit: "USD" }, { name: "pct_complete", meaning: "% complete.", from: ["pct_complete"] }, { name: "planned_completion", meaning: "Planned completion.", from: ["planned_completion"], unit: "date" }, { name: "forecast_completion", meaning: "Forecast completion.", from: ["forecast_completion"], unit: "date" }],
  },
  {
    name: "draw_log",
    grain: "one row per construction draw (tracker)",
    meaning: "Construction draw log as kept by ops (status, inspector notes). Accounting draws govern amounts.",
    system: "tracker",
    board: ["construction_draw_log"],
    temporal: "Cell values at as_of (activity log).",
    columns: [{ name: "draw_id", meaning: "Draw id.", from: ["item_name"] }, { name: "loan_id", meaning: "Loan.", from: ["loan_id"] }, { name: "job_id", meaning: "Job.", from: ["job_id"] }, P(), { name: "status", meaning: "Status.", from: ["status"] }, { name: "funded_amount", meaning: "Funded amount as logged.", from: ["funded_amount"], unit: "USD" }, { name: "inspector_note", meaning: "Inspector note.", from: ["inspector_note"] }],
  },
  {
    name: "lender_reporting",
    grain: "one row per lender reporting requirement × period",
    meaning: "Lender reporting calendar: covenant tests, compliance certificates, extension notice deadlines; due vs submitted dates.",
    system: "tracker",
    board: ["lender_reporting_calendar"],
    temporal: "Cell values at as_of (activity log).",
    columns: [{ name: "requirement_name", meaning: "Item.", from: ["item_name"] }, { name: "loan_id", meaning: "Loan.", from: ["loan_id"] }, { name: "lender", meaning: "Lender.", from: ["lender"] }, { name: "requirement", meaning: "Requirement.", from: ["requirement"] }, { name: "period_end", meaning: "Period end.", from: ["period_end"], unit: "date" }, { name: "due_date", meaning: "Due.", from: ["due_date"], unit: "date" }, { name: "status", meaning: "Status.", from: ["status"] }, { name: "submitted_date", meaning: "Submitted.", from: ["submitted_date"], unit: "date" }, { name: "notes", meaning: "Notes.", from: ["notes"] }],
  },
  {
    name: "am_reviews",
    grain: "one row per property (asset manager review board, current)",
    meaning: "Asset manager reviews: risk rating, T3 NOI, occupancy, AR 61+, next maturity, top issue and next action as reported by the AM (provisional).",
    system: "tracker",
    board: ["asset_manager_reviews"],
    temporal: "Cell values at as_of (activity log).",
    columns: [{ name: "property_name", meaning: "Property.", from: ["item_name"] }, P(), { name: "asset_manager", meaning: "AM.", from: ["asset_manager"] }, { name: "risk_rating", meaning: "Risk rating.", from: ["risk_rating"] }, { name: "noi_t3", meaning: "NOI T3 as reported.", from: ["noi_t3"], unit: "USD" }, { name: "occupancy", meaning: "Occupancy % as reported.", from: ["occupancy"] }, { name: "ar_61_plus", meaning: "AR 61+ as reported.", from: ["ar_61_plus"], unit: "USD" }, { name: "next_maturity", meaning: "Next loan maturity.", from: ["next_maturity"], unit: "date" }, { name: "top_issue", meaning: "Top issue.", from: ["top_issue"] }, { name: "next_action", meaning: "Next action.", from: ["next_action"] }, { name: "review_date", meaning: "Review date.", from: ["review_date"], unit: "date" }],
  },
  {
    name: "review_snapshots",
    grain: "one row per review package × section × item × field (as reported then)",
    meaning: "Monthly portfolio review packages (portfolio KPIs, ranked top risks, per-property rows, notes) exactly as reported. Compare packages with history mode=snapshots. Reported figures are claims to verify, not facts.",
    system: "tracker",
    sql: `SELECT r._lid AS _lid, r.package, r.period, r.prepared_date, r.section, r.item_key, r.property_code, r.field, r.value, r._known_at AS known_at FROM review_snapshot_raw r WHERE vera_ok(r._known_at, r._prop, 0)`,
    temporal: "known_at = prepared date: a package is invisible before it was prepared.",
    columns: [{ name: "package", meaning: "Package name." }, { name: "period", meaning: "Reporting period (YYYY-MM)." }, { name: "prepared_date", meaning: "Prepared.", unit: "date" }, { name: "section", meaning: "kpi | top_risk | property | note." }, { name: "item_key", meaning: "portfolio | rank N | property code | note N." }, { name: "property_code", meaning: "Property (when applicable)." }, { name: "field", meaning: "Reported field." }, { name: "value", meaning: "Reported value (text as reported)." }],
  },
  {
    name: "documents",
    grain: "one row per document version",
    meaning: "Document library: type, version, executed flag, signed/effective/uploaded dates, supersedes, linked ids (only front-matter ids link).",
    system: "documents",
    sql: `SELECT d._lid AS _lid, d.doc_id, d.title, d.doc_type, d.version, d.executed, d.signed_date, d.effective_date, d.uploaded_at, d.supersedes, d.related, d.property_code, d.loan_id, d.tenant_id, d.file, d._known_at AS known_at FROM doc_documents d WHERE vera_ok(d._known_at, d._prop, d._restricted)`,
    temporal: "effective_date = legal effect; uploaded_at = known_at (documents uploaded after as_of are invisible).",
    columns: [
      { name: "doc_id", meaning: "Document id." },
      { name: "title", meaning: "Title." },
      { name: "doc_type", meaning: "loan_agreement, lease, amendment, guaranty, estoppel, ic_memo, ..." },
      { name: "version", meaning: "Version." },
      { name: "executed", meaning: "1 when executed (drafts do not bind)." },
      { name: "signed_date", meaning: "Signed date.", unit: "date" },
      { name: "effective_date", meaning: "Effective date.", unit: "date" },
      { name: "uploaded_at", meaning: "Uploaded (known) date.", unit: "date" },
      { name: "supersedes", meaning: "Superseded document id." },
      { name: "related", meaning: "Related ids from front-matter (comma list)." },
      { name: "property_code", meaning: "Property code(s) linked by front-matter." },
      { name: "loan_id", meaning: "Loan id linked by front-matter." },
      { name: "tenant_id", meaning: "Tenant id linked by front-matter." },
      { name: "file", meaning: "File path." },
    ],
  },
  {
    name: "clauses",
    grain: "one row per numbered clause (§) of a document",
    meaning: "Clause text for search (use LIKE / instr). Join documents on doc_id.",
    system: "documents",
    sql: `SELECT c._lid AS _lid, c.doc_id, c.ref, c.heading, c.text, c.line, c._known_at AS known_at FROM doc_clauses c WHERE vera_ok(c._known_at, c._prop, c._restricted)`,
    temporal: "known_at = document upload date.",
    columns: [
      { name: "doc_id", meaning: "Document id." },
      { name: "ref", meaning: "Clause reference (§2.6.2)." },
      { name: "heading", meaning: "First line of the clause." },
      { name: "text", meaning: "Full clause text." },
      { name: "line", meaning: "Line in the file." },
    ],
  },
  {
    name: "guaranties",
    grain: "one row per guaranty document",
    meaning: "Guaranty documents (recourse carve-out, completion, payment) with linked loan/tenant ids.",
    system: "documents",
    sql: `SELECT d._lid AS _lid, d.doc_id, d.title, d.doc_type, d.executed, d.signed_date, d.effective_date, d.loan_id, d.tenant_id, d.property_code, d.related, d._known_at AS known_at FROM doc_documents d WHERE (d.doc_type LIKE '%guarant%' OR d.title LIKE '%guarant%') AND vera_ok(d._known_at, d._prop, d._restricted)`,
    temporal: "known_at = upload date.",
    columns: [{ name: "doc_id", meaning: "Document id." }, { name: "title", meaning: "Title." }, { name: "doc_type", meaning: "Type." }, { name: "executed", meaning: "Executed flag." }, { name: "signed_date", meaning: "Signed.", unit: "date" }, { name: "effective_date", meaning: "Effective.", unit: "date" }, { name: "loan_id", meaning: "Loan id." }, { name: "tenant_id", meaning: "Tenant id." }, { name: "property_code", meaning: "Property code(s)." }, { name: "related", meaning: "Related ids." }],
  },
  {
    name: "loan_collateral",
    grain: "one row per loan × collateral property × source",
    meaning: "Collateral links as stated by each source (tracker loan master, accounting loan records). Pools list several properties: dedupe shared collateral.",
    system: "derived",
    sql: `SELECT c._lid AS _lid, c.loan_id, c.property_code, c.source, c._known_at AS known_at FROM loan_collateral_raw c WHERE vera_ok(c._known_at, c._prop, 0)`,
    temporal: "As stated by the source at load (tracker current value).",
    columns: [{ name: "loan_id", meaning: "Loan id." }, { name: "property_code", meaning: "Collateral property code (may not exist in accounting: check)." }, { name: "source", meaning: "tracker:<board> or accounting:<table>." }],
  },
  {
    name: "covenant_definitions",
    grain: "one row per loan × metric × defining document",
    meaning: "Contractual metric definitions parsed from loan agreements/amendments (DSCR, debt yield, LTV): NOI window (t12/t3_annualized), NOI basis (accrual/cash), reserves, debt service basis, threshold.",
    system: "documents",
    sql: `SELECT d._lid AS _lid, d.loan_id, d.metric, d.threshold, d.noi_window, d.noi_basis, d.reserves, d.reserve_psf, d.debt_service_basis, d.debt_service_window, d.constant_rate, d.amortization_years, d.value_basis, d.threshold_clause_ref, d.ds_clause_ref, d.doc_id, d.clause_ref, d.executed, d.effective_date, d._known_at AS known_at FROM covenant_definitions_raw d WHERE vera_ok(d._known_at, d._prop, 0)`,
    temporal: "effective_date = document effective date; only executed documents bind. known_at = upload date.",
    columns: [
      { name: "loan_id", meaning: "Loan id." },
      { name: "metric", meaning: "dscr / debt_yield / ltv." },
      { name: "threshold", meaning: "Covenant threshold (x for DSCR, % for DY/LTV)." },
      { name: "noi_window", meaning: "t12 / t6_annualized / t3_annualized / null." },
      { name: "noi_basis", meaning: "accrual / cash." },
      { name: "reserves", meaning: "net_of_reserves / before_reserves." },
      { name: "reserve_psf", meaning: "Replacement reserve deducted from NOI, $ per RSF per year (net_of_reserves)." },
      { name: "debt_service_basis", meaning: "interest_only / principal_and_interest / constant (assumed rate & amortization)." },
      { name: "debt_service_window", meaning: "t12 (trailing twelve months) / same (same window as NOI)." },
      { name: "constant_rate", meaning: "Assumed constant rate % (constant basis)." },
      { name: "amortization_years", meaning: "Assumed amortization years (constant basis)." },
      { name: "threshold_clause_ref", meaning: "Clause with the covenant threshold." },
      { name: "ds_clause_ref", meaning: "Clause defining Debt Service." },
      { name: "value_basis", meaning: "LTV value basis (appraisal...)." },
      { name: "doc_id", meaning: "Defining document." },
      { name: "clause_ref", meaning: "Clause." },
      { name: "executed", meaning: "1 when the defining document is executed." },
      { name: "effective_date", meaning: "Effective date.", unit: "date" },
    ],
  },
  {
    name: "tracker_items",
    grain: "one row per tracker item × column (value as of as_of)",
    meaning: "Every tracker board in long form, values reconstructed at as_of from activity logs.",
    system: "tracker",
    sql: `SELECT i._lid AS _lid, i.board, i.item_id, i.item_name, i.item_group, c.column_id, c.column_title, c.value, c.known_from, i.updated_at AS known_at FROM trk_items i JOIN trk_cells c ON c.board = i.board AND c.item_id = i.item_id WHERE (c.known_from IS NULL OR c.known_from <= vera_asof()) AND (c.known_to IS NULL OR c.known_to > vera_asof()) AND vera_ok(i.created_at, i._prop, i._restricted)`,
    temporal: "Cell value in force at as_of (activity log replay).",
    columns: [{ name: "board", meaning: "Board name." }, { name: "item_id", meaning: "Item id." }, { name: "item_name", meaning: "Item name." }, { name: "item_group", meaning: "Group." }, { name: "column_id", meaning: "Column id." }, { name: "column_title", meaning: "Column title." }, { name: "value", meaning: "Displayed text." }, { name: "known_from", meaning: "Date this value was set (null = since creation/unknown).", unit: "date" }],
  },
  {
    name: "activity_log",
    grain: "one row per tracker column change",
    meaning: "Tracker activity logs: who changed which column from what to what, when.",
    system: "tracker",
    sql: `SELECT a._lid AS _lid, a.board, a.item_id, a.column_id, a.column_title, a.old_value, a.new_value, a.changed_at, a.changed_by, a._known_at AS known_at FROM trk_activity a WHERE vera_ok(a._known_at, a._prop, 0)`,
    temporal: "changed_at = known_at; changes after as_of are invisible.",
    columns: [{ name: "board", meaning: "Board." }, { name: "item_id", meaning: "Item id." }, { name: "column_id", meaning: "Column id." }, { name: "column_title", meaning: "Column title." }, { name: "old_value", meaning: "Previous value." }, { name: "new_value", meaning: "New value." }, { name: "changed_at", meaning: "Timestamp." }, { name: "changed_by", meaning: "User." }],
  },
];

/* --------------------------------------------------------------- building */

const IDENT = (s: string) => `"${s.replace(/"/g, '""')}"`;

function resolveExpr(expr: string, has: (c: string) => boolean): { sql: string; ok: boolean } {
  let ok = true;
  const sql = expr.replace(/\{([a-z0-9_|]+)\}/g, (_, alts: string) => {
    const hit = alts.split("|").find(has);
    if (!hit) {
      ok = false;
      return "NULL";
    }
    return `s.${IDENT(hit)}`;
  });
  return { sql, ok };
}

function selectList(spec: ViewSpec, srcCols: string[], internal: Set<string>): { sel: string[]; cols: ViewColumn[] } {
  const has = (c: string) => srcCols.includes(c);
  const sel: string[] = [];
  const cols: ViewColumn[] = [];
  const used = new Set<string>();
  for (const c of spec.columns) {
    let sql = "NULL";
    let available = false;
    let source: string | undefined;
    if (c.from) {
      const hit = c.from.find(has);
      if (hit) {
        sql = `s.${IDENT(hit)}`;
        available = true;
        source = hit;
        used.add(hit);
      }
    } else if (c.expr) {
      const r = resolveExpr(c.expr, has);
      sql = r.sql;
      available = r.ok || /COALESCE|CASE/.test(c.expr);
      for (const m of c.expr.matchAll(/\{([a-z0-9_|]+)\}/g)) for (const a of m[1]!.split("|")) if (has(a)) used.add(a);
    }
    sel.push(`${sql} AS ${IDENT(c.name)}`);
    cols.push({ name: c.name, meaning: c.meaning, ...(c.unit ? { unit: c.unit } : {}), available, ...(source ? { source } : {}) });
  }
  if (spec.passthrough !== false) {
    const names = new Set(spec.columns.map((c) => c.name));
    for (const sc of srcCols) {
      if (used.has(sc) || names.has(sc) || internal.has(sc)) continue;
      sel.push(`s.${IDENT(sc)} AS ${IDENT(sc)}`);
      cols.push({ name: sc, meaning: "Source column (unmapped).", available: true, source: sc });
      names.add(sc);
    }
  }
  return { sel, cols };
}

const INTERNAL_COLS = new Set(["_lid", "_period", "_known_at", "_prop", "_restricted", "known_at"]);

/** Wide pivot of one board at as_of. */
function boardViewSql(raw: RawLoad, name: string): { sql: string; cols: ViewColumn[] } {
  const b = raw.boards.get(name)!;
  const sel = [`i._lid AS _lid`, `i.item_id`, `i.item_name`, `i.item_group`, `i.created_at`, `i.updated_at`, `i.updated_at AS known_at`];
  const cols: ViewColumn[] = [
    { name: "item_id", meaning: "Tracker item id.", available: true },
    { name: "item_name", meaning: "Item name.", available: true },
    { name: "item_group", meaning: "Board group.", available: true },
    { name: "created_at", meaning: "Item created (if exported).", available: true },
    { name: "updated_at", meaning: "Item last updated (export).", available: true },
  ];
  for (const c of b.columns) {
    if (c.id === "name") continue;
    sel.push(`(SELECT value FROM trk_cells c WHERE c.board = '${name}' AND c.item_id = i.item_id AND c.column_id = ${sqlStr(c.id)} AND (c.known_from IS NULL OR c.known_from <= vera_asof()) AND (c.known_to IS NULL OR c.known_to > vera_asof())) AS ${IDENT(c.name)}`);
    cols.push({ name: c.name, meaning: `Board column “${c.title}”.`, available: true, source: c.id });
  }
  return { sql: `SELECT ${sel.join(", ")} FROM trk_items i WHERE i.board = '${name}' AND vera_ok(i.created_at, i._prop, i._restricted)`, cols };
}

export const sqlStr = (s: string) => `'${s.replace(/'/g, "''")}'`;

function currentWrap(base: string, cur: NonNullable<ViewSpec["current"]>): string {
  const end = (cur.end ? ` AND (${IDENT(cur.end)} IS NULL OR ${IDENT(cur.end)} > vera_asof())` : "") + (cur.onlyWhere ? ` AND (${cur.onlyWhere.replace(/\b([a-z_]+)\s*=/g, "h.$1 =")})` : "");
  return `SELECT * FROM (SELECT h.*, ROW_NUMBER() OVER (PARTITION BY ${cur.key.map((k) => `h.${IDENT(k)}`).join(", ")} ORDER BY h.${IDENT(cur.effective)} DESC, h.known_at DESC) AS _rn FROM ${base} h WHERE (h.${IDENT(cur.effective)} IS NULL OR h.${IDENT(cur.effective)} <= vera_asof())${end}) WHERE _rn = 1`;
}

/** Rebuild the view metadata over an already-created schema (cache hit): same specs, no DDL. */
export function buildViewInfo(db: DatabaseSync, raw: RawLoad): Map<string, ViewInfo> {
  const noDdl = { prepare: db.prepare.bind(db), exec: () => undefined } as unknown as DatabaseSync;
  return buildViews(noDdl, raw);
}

export function buildViews(db: DatabaseSync, raw: RawLoad): Map<string, ViewInfo> {
  const views = new Map<string, ViewInfo>();
  const usedTables = new Set<string>();
  const usedBoards = new Set<string>();
  const enrichLater: { spec: ViewSpec; cols: ViewColumn[] }[] = [];
  const bodies = new Map<string, string>();
  const tableFor = (rts: string[]): RawTable | undefined => {
    for (const rt of rts) {
      const t = [...raw.tables.values()].find((x) => x.recordType === rt);
      if (t) return t;
    }
    return undefined;
  };
  // board pivots first (canonical tracker views select from them)
  for (const name of raw.boards.keys()) {
    const v = boardViewSql(raw, name);
    db.exec(`CREATE VIEW ${IDENT(`board_${name}`)} AS ${v.sql}`);
    const b = raw.boards.get(name)!;
    views.set(`board_${name}`, { name: `board_${name}`, grain: "one row per board item", meaning: `Tracker board “${b.title}” (${b.items} items${b.logEntries ? `, ${b.logEntries} activity-log entries` : ""}), values as of as_of.`, system: "tracker", temporal: "Cell values reconstructed at as_of from the activity log.", source: `tracker/${name}.json`, columns: v.cols, execOnly: false, kind: "passthrough" });
  }
  for (const spec of VIEW_SPECS) {
    let body: string | null = null;
    let cols: ViewColumn[] = [];
    let source = "";
    if (spec.sql) {
      body = spec.sql;
      cols = spec.columns.map((c) => ({ name: c.name, meaning: c.meaning, ...(c.unit ? { unit: c.unit } : {}), available: true }));
      source = "derived from loaded sources";
    } else if (spec.acc) {
      const t = tableFor(spec.acc);
      if (t) {
        usedTables.add(t.table);
        const srcCols = t.columns.map((c) => c.name);
        const { sel, cols: c2 } = selectList(spec, srcCols, INTERNAL_COLS);
        body = `SELECT s._lid AS _lid, ${sel.join(", ")}, s._period AS file_period, s._known_at AS known_at FROM ${IDENT(t.table)} s WHERE vera_ok(s._known_at, s._prop, s._restricted)`;
        cols = [...c2, { name: "file_period", meaning: "Period end in the export file name.", unit: "date", available: true }];
        source = `accounting/${t.recordType}*.csv (known_at: ${t.knownRule})`;
        if (spec.enrich) enrichLater.push({ spec, cols });
      }
    }
    if (!body && spec.board) {
      const bn = spec.board.find((b) => raw.boards.has(b));
      if (bn) {
        usedBoards.add(bn);
        const bv = views.get(`board_${bn}`)!;
        const srcCols = bv.columns.map((c) => c.name);
        const { sel, cols: c2 } = selectList(spec, srcCols, INTERNAL_COLS);
        body = `SELECT s._lid AS _lid, ${sel.join(", ")}, s.known_at AS known_at FROM ${IDENT(`board_${bn}`)} s`;
        cols = c2;
        source = `tracker/${bn}.json`;
      }
    }
    if (!body) {
      views.set(spec.name, { name: spec.name, grain: spec.grain, meaning: spec.meaning, system: spec.system, temporal: spec.temporal, source: "NOT IN THIS DATASET (no source export)", columns: spec.columns.map((c) => ({ name: c.name, meaning: c.meaning, available: false })), execOnly: !!spec.execOnly, kind: "governed" });
      continue;
    }
    bodies.set(spec.name, body);
    const allCols = [...cols, { name: "known_at", meaning: "When this row was recorded/known (bitemporal transaction time).", unit: "date", available: true }];
    if (spec.current) {
      db.exec(`CREATE VIEW ${IDENT(`${spec.name}_history`)} AS ${body}`);
      db.exec(`CREATE VIEW ${IDENT(spec.name)} AS ${currentWrap(IDENT(`${spec.name}_history`), spec.current)}`);
      views.set(`${spec.name}_history`, { name: `${spec.name}_history`, grain: spec.grain.replace(" in effect at as_of", "") + " (every version known at as_of)", meaning: spec.meaning, system: spec.system, temporal: "All versions known at as_of (effective dates not resolved).", source, columns: allCols, execOnly: !!spec.execOnly, kind: "history" });
    } else db.exec(`CREATE VIEW ${IDENT(spec.name)} AS ${body}`);
    views.set(spec.name, { name: spec.name, grain: spec.grain, meaning: spec.meaning, system: spec.system, temporal: spec.temporal, source, columns: allCols, execOnly: !!spec.execOnly, kind: "governed" });
  }
  // enrich accounting-built views with columns only another source has (e.g. register + tracker loan master)
  for (const { spec, cols } of enrichLater) {
    const e = spec.enrich!;
    const ev = views.get(e.view);
    const v = views.get(spec.name);
    if (!ev || ev.source.startsWith("NOT") || !v) continue;
    const evCols = new Set(ev.columns.filter((c) => c.available).map((c) => c.name));
    const fill = e.columns.filter((c) => evCols.has(c) && cols.some((x) => x.name === c));
    if (!fill.length) continue;
    // <name>__base = the accounting body; <name> = base LEFT JOIN the enrich view (internal helper, not in the catalog)
    const base = `${spec.name}__base`;
    const sel = [...cols.map((c) => (fill.includes(c.name) ? `COALESCE(b.${IDENT(c.name)}, t.${IDENT(c.name)}) AS ${IDENT(c.name)}` : `b.${IDENT(c.name)}`)), "b.file_period", "b.known_at", `t._lid AS ${IDENT(`${e.view}_lid`)}`];
    db.exec(`DROP VIEW ${IDENT(spec.name)}`);
    db.exec(`CREATE VIEW ${IDENT(base)} AS ${bodies.get(spec.name)!}`);
    db.exec(`CREATE VIEW ${IDENT(spec.name)} AS SELECT b._lid AS _lid, ${sel.join(", ")} FROM ${IDENT(base)} b LEFT JOIN ${IDENT(e.view)} t ON t.${IDENT(e.key)} = b.${IDENT(e.key)}`);
    for (const c of v.columns) if (fill.includes(c.name)) c.available = true;
    v.columns.splice(v.columns.length - 1, 0, { name: `${e.view}_lid`, meaning: `Lineage of the ${e.view} row the columns ${fill.join(", ")} were joined from (cite it).`, available: true });
    v.source += ` + ${fill.join(", ")} from ${e.view}`;
  }
  // passthrough views for every accounting export without a governed mapping
  for (const t of raw.tables.values()) {
    if (usedTables.has(t.table)) continue;
    const name = `acc_${t.recordType.replace(/[^a-z0-9_]/gi, "_").toLowerCase()}`;
    const vname = views.has(name) ? `${name}_v` : name;
    const sel = t.columns.map((c) => `s.${IDENT(c.name)}`);
    db.exec(`CREATE VIEW ${IDENT(vname)} AS SELECT s._lid AS _lid, ${sel.join(", ")}, s._period AS file_period, s._known_at AS known_at FROM ${IDENT(t.table)} s WHERE vera_ok(s._known_at, s._prop, s._restricted)`);
    views.set(vname, {
      name: vname,
      grain: "one row per exported row",
      meaning: `Accounting export ${t.recordType} (no governed mapping yet: columns as exported).`,
      system: "accounting",
      temporal: `known_at: ${t.knownRule}`,
      source: `accounting/${t.recordType}*.csv`,
      columns: [...t.columns.map((c) => ({ name: c.name, meaning: `Source column “${c.source}”.`, available: true, ...(c.numeric ? { unit: "number" } : {}) })), { name: "file_period", meaning: "Period in the file name.", available: true }, { name: "known_at", meaning: "Recorded/known date.", available: true }],
      execOnly: false,
      kind: "passthrough",
    });
  }
  return views;
}
