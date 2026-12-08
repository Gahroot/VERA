/**
 * Portfolio exception sweep: every generic screen in the store run once as of a date and merged
 * into one ranked exception register. Sources: the forensic screens (forensics.ts), covenant_test
 * and property_screen (metrics.ts via the precomputed cache), data freshness (rent roll / aging /
 * income statement lagging the portfolio, periods left open, tracker balances older than
 * accounting), the three-way loan reconciliation (executed documents vs accounting vs tracker),
 * unsigned and late-recorded documents, and the analyses in analysis.ts when that module exports a
 * runner. Each exception: category, severity (policy below), entity ids, USD at stake, one-line
 * statement, AM/PM owners from the tracker property list, evidence. Ranked by severity, then USD.
 *
 * The full executive register is computed once per store and as_of (precompute.ts cache); a call
 * then filters it by role, scope (properties, asset manager, fund), category and severity.
 */
import type { CalcTrace, EvidenceRef } from "@vera/investigation";
import type { Decimal } from "@vera/metric-engine";
import * as analysisModule from "./analysis.js";
import { money, toDec } from "./decimal.js";
import { FORENSIC_SCREENS, type ForensicResult, type ForensicRow, runForensics, type ScreenName } from "./forensics.js";
import type { Access, Store } from "./index.js";
import { type MetricResult, setPropertyExceptionCounter } from "./metrics.js";
import { cachedSweep, portfolioScreen } from "./precompute.js";

/* ------------------------------------------------------------- policy */

export type Severity = "material" | "watch" | "info";

/** Severity policy. USD bands apply unless a rule below sets the severity. */
export const SWEEP_POLICY = {
  /** USD at stake at or above which an exception is material / watch (else info). */
  usdMaterial: 100_000,
  usdWatch: 10_000,
  /** Covenant status → severity. */
  covenant: { breach: "material", near: "watch", unavailable: "info" } as Record<string, Severity>,
  /** Loan maturity (governing source) within this many months of as_of makes loan conflicts and unsigned loan documents material. */
  maturityHorizonMonths: 12,
  /** A property's extract (rent roll, aging, income statement) more than this many months behind the portfolio's latest is stale. */
  staleMonths: 1,
  /** A period still open this many days after its month-end is an exception; material past `openPeriodMaterialDays`. */
  openPeriodGraceDays: 30,
  openPeriodMaterialDays: 90,
  /** Tracker loan balance dated this many days before accounting's latest balance is stale. */
  trackerStaleDays: 45,
  /** Binding documents recorded this many days after they took effect are late-recorded. */
  lateRecordingDays: 30,
  lateRecordingWatchDays: 90,
  bindingDocTypes: /lease|loan|guarant|modification|extension|amendment|assignment|jv_|fund_agreement|payoff/i,
  /** Recurring reversals are at most watch (income statement) or info (balance sheet only): timing, not loss. */
  reversalCap: { income_statement: "watch", balance_sheet: "info" } as Record<string, Severity>,
  /** property_screen: signals needed for an exception, and for material. */
  propertySignalsMin: 2,
  propertySignalsMaterial: 3,
  /** Receipts held in the unapplied-cash account are at least this severe (cash in, AR not relieved). */
  unappliedHeldMin: "watch" as Severity,
  /** Tracker occupancy older than the latest rent roll by more than this many months, or off by more than this many points, is stale. */
  trackerOccupancyStaleMonths: 1,
  trackerOccupancyPoints: 2,
  /** Executed loan changes (pricing, maturity, amortization, principal, covenants) effective within this many months before as_of (or later) are reported. */
  loanChangeLookbackMonths: 12,
  /** Pipeline renewals at a stage that reads as agreed (verbal yes, LOI, executed, commenced, signed) need an executed lease or amendment. */
  committedStage: /execut|commenc|sign|verbal|agreed|\bloi\b|\byes\b/i,
  /** Ownership / transfer documents are listed with their recording lag when it is at least this many days (0 = all). */
  ownershipLagMinDays: 1,
  /** $ tolerance for balance comparisons. */
  balanceTolerance: 1,
} as const;

const SEV_ORDER: Record<Severity, number> = { material: 0, watch: 1, info: 2 };
const band = (usd: Decimal): Severity => (usd.compare(String(SWEEP_POLICY.usdMaterial)) >= 0 ? "material" : usd.compare(String(SWEEP_POLICY.usdWatch)) >= 0 ? "watch" : "info");
const minSev = (a: Severity, cap: Severity): Severity => (SEV_ORDER[a] < SEV_ORDER[cap] ? cap : a);

export const SWEEP_CATEGORIES = [
  ...FORENSIC_SCREENS.map((s) => s.screen),
  "tenant_credits",
  "covenant",
  "property_signals",
  "data_freshness",
  "loan_reconciliation",
  "documents",
  "ic_vs_actual",
  "budget_variance",
  "draw_eligibility",
  "tenants",
] as const;
export type SweepCategory = (typeof SWEEP_CATEGORIES)[number];

/** Categories built on executive-only views; dropped for other roles. */
const EXEC_ONLY: Set<string> = new Set(["intercompany"]);

/* ---------------------------------------------------------------- types */

export interface SweepException {
  rank: number;
  id: string;
  category: SweepCategory;
  check: string;
  severity: Severity;
  entities: { property?: string[]; lease?: string; loan?: string; tenant?: string; entity?: string };
  usd: string;
  statement: string;
  owners: { asset_manager: string | null; property_manager: string | null };
  source: string;
  evidenceIds: string[];
}

export interface SweepArgs {
  properties?: string[] | undefined;
  asset_manager?: string | undefined;
  fund?: string | undefined;
  categories?: string[] | undefined;
  min_severity?: Severity | undefined;
  limit?: number | undefined;
}

export interface SweepCategoryTotal {
  category: string;
  count: number;
  material: number;
  watch: number;
  info: number;
  usd: string;
}

export interface SweepSource {
  name: string;
  status: "ok" | "skipped" | "error";
  ms: number;
  note?: string;
}

export interface SweepResult {
  asOf: string;
  scope: { properties: number | "all"; asset_manager: string | null; fund: string | null; role: string };
  count: number;
  exceptions: SweepException[];
  totals: SweepCategoryTotal[];
  bySeverity: Record<Severity, { count: number; usd: string }>;
  usdTotal: string;
  sources: SweepSource[];
  flags: string[];
  policy: Record<string, unknown>;
  trace: CalcTrace;
  evidence: EvidenceRef[];
  elapsedMs: number;
  cached: boolean;
}

interface Full {
  asOf: string;
  items: (Omit<SweepException, "rank" | "owners"> & { usdDec: Decimal })[];
  owners: Map<string, { am: string | null; pm: string | null; fund: string | null }>;
  evidence: Map<string, EvidenceRef>;
  sources: SweepSource[];
  computedMs: number;
}

type Row = Record<string, unknown>;
const ZERO = toDec("0")!;
const D = (v: unknown): Decimal => toDec(v) ?? ZERO;
const s = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));
const ym = (d: unknown) => String(d ?? "").slice(0, 7);
const abs = (d: Decimal) => (d.compare(ZERO) < 0 ? d.negate() : d);
const monthsBetween = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));
const days = (a: string, b: string) => Math.round((Date.parse(`${b.slice(0, 10)}T00:00:00Z`) - Date.parse(`${a.slice(0, 10)}T00:00:00Z`)) / 86400000);
const monthEnd = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
const addMonthsDate = (d: string, n: number) => {
  const x = new Date(`${d.slice(0, 10)}T00:00:00Z`);
  x.setUTCMonth(x.getUTCMonth() + n);
  return x.toISOString().slice(0, 10);
};

/* -------------------------------------------------------------- builder */

class Builder {
  items: Full["items"] = [];
  evidence = new Map<string, EvidenceRef>();
  sources: SweepSource[] = [];
  access: Access;
  constructor(
    readonly store: Store,
    readonly asOf: string,
  ) {
    this.access = store.access({ asOf });
  }
  q(sql: string, ...p: (string | number | null)[]): Row[] {
    return this.store.withCtx(this.store.authCtx(this.access), () => this.store.db.prepare(sql).all(...p) as Row[]);
  }
  has(view: string): boolean {
    const v = this.store.views.get(view);
    return !!v && !v.source.startsWith("NOT");
  }
  cite(lids: unknown[]): string[] {
    const out: string[] = [];
    for (const l of lids) {
      const lid = Number(l);
      if (!Number.isFinite(lid) || lid <= 0) continue;
      const e = this.store.evidence(lid);
      if (e) {
        this.evidence.set(e.id, e);
        out.push(e.id);
      }
    }
    return [...new Set(out)];
  }
  addEvidence(list: EvidenceRef[]) {
    for (const e of list) this.evidence.set(e.id, e);
  }
  push(x: { category: SweepCategory; check: string; key: string; severity?: Severity | undefined; entities: SweepException["entities"]; usd: Decimal; statement: string; source: string; evidenceIds: string[] }) {
    const usd = abs(x.usd);
    this.items.push({ id: `${x.category}:${x.key}`, category: x.category, check: x.check, severity: x.severity ?? band(usd), entities: x.entities, usd: money(usd), usdDec: usd, statement: x.statement, source: x.source, evidenceIds: x.evidenceIds.slice(0, 12) });
  }
  run(name: string, fn: () => void | string) {
    const t = performance.now();
    try {
      const note = fn();
      this.sources.push({ name, status: typeof note === "string" && note.startsWith("skipped") ? "skipped" : "ok", ms: Math.round(performance.now() - t), ...(typeof note === "string" ? { note } : {}) });
    } catch (e) {
      this.sources.push({ name, status: "error", ms: Math.round(performance.now() - t), note: e instanceof Error ? e.message : String(e) });
    }
  }
}

/* ------------------------------------------------------------ forensics */

function forensicStatement(screen: ScreenName, r: ForensicRow): string {
  const v = r.values;
  const k = r.kind.replace(/_/g, " ");
  switch (screen) {
    case "billing_vs_lease":
      return `${v.lease_id} ${k} ${v.from_month}–${v.to_month} (${v.months} mo): contract rent ${v.contract_total} vs billed ${v.billed_total}, shortfall ${v.shortfall}.`;
    case "occupancy_vs_billing":
      return r.kind === "vacant_billed" ? `${r.property_code} ${v.suite} vacant on the rent roll but billed on ${v.lease_id} ${v.from_month}–${v.to_month} (${v.months} mo): ${v.billed_while_vacant}.` : `${r.property_code} ${v.suite} occupied by ${v.lease_id} but not billed ${v.from_month}–${v.to_month} (${v.months} mo): ${v.expected_unbilled} expected (base rent ${v.expected_base_rent}, recurring charges ${v.expected_recurring_other}).`;
    case "duplicates":
      return `Duplicate ${r.kind === "vendor_invoice" ? "vendor invoice" : "tenant charge"} ${v.party} ${v.period}: ${v.copies} × ${v.amount_each}; later credits ${v.credits_applied_later}; net residual ${v.net_residual}.`;
    case "gl_classification":
      if (r.kind === "recurring_reversal") return `“${v.description}” booked and reversed ${v.months} months (${v.first_month}–${v.last_month}), avg ${v.average}, total ${v.total}${v.affects_income_statement === "yes" ? " through the income statement" : ""}.`;
      if (r.kind === "capex_in_opex" || r.kind === "opex_capitalized") return `“${v.description}” ${v.amount} posted to ${v.account} (${v.period}), journal ${v.journal_id}${v.reference_ids ? `, ref ${v.reference_ids}` : ""}${v.vendor_id ? `, vendor ${v.vendor_id}` : ""}; reads as ${r.kind === "capex_in_opex" ? "capital work in an operating account" : "routine opex capitalised"}.`;
      return `${r.kind === "topside_adjustment" ? "Top-side" : "Manual"} adjustment ${v.journal_id} ${v.amount} entered ${v.entry_date} at ${v.period} end${v.posted_after_period_end === "yes" ? " (posted after period end)" : ""}: ${v.description}.`;
    case "unapplied_cash":
      if (r.kind === "receipt_held_unapplied" || r.kind === "unapplied_without_receipt") return `${v.receipt_id ?? v.reference} (${v.lease_id ?? v.tenant_id ?? "no lease"}) ${v.held_in_gl} held in unapplied cash since ${v.posted} (${v.age_days} days); property unapplied-cash balance ${v.gl_unapplied_cash_balance_property}${v.receipt_id ? "" : "; no matching receipt"}.`;
      return `${v.lease_id ?? v.tenant_id} ${r.kind === "prepayment" ? "prepayment" : "credit balance"} ${v.unapplied_on_receipts} on ${v.receipts} receipts (${v.first_receipt}–${v.last_receipt}); not in the unapplied-cash account.`;
    case "intercompany":
      return `${v.entity} ↔ ${v.counterparty} (account ${v.account}) not netting: payable ${v.payable_per_property_gl} vs receivable ${v.receivable_per_counterparty}, difference ${v.difference} for ${v.consecutive_dates_not_netting} month-ends.`;
    case "project_status":
      if (r.kind === "over_budget") return `${v.job_id} ${v.project ?? ""} (${v.status}): EAC ${v.eac} vs approved ${v.approved_budget}, over by ${v.over_budget} (${v.over_budget_pct}%).`;
      if (r.kind === "late") return `${v.job_id} ${v.project ?? ""}: forecast completion ${v.forecast_completion} vs scheduled ${v.scheduled_completion} (${v.days_late} days late); remaining cost ${v.remaining_cost}.`;
      if (r.kind === "on_hold_unspent_commitments") return `${v.job_id} ${v.project ?? ""} is on hold with ${v.unspent_commitments} of commitments not yet invoiced (committed ${v.committed}, cost to date ${v.cost_to_date})${v.tracker_status && v.tracker_status !== v.status ? `; the tracker still shows ${v.tracker_status}` : ""}.`;
      return `${v.job_id} (${v.loan_id}): loan share of remaining cost ${v.loan_share_of_remaining} vs undrawn loan ${v.undrawn_loan}; shortfall ${v.loan_funding_shortfall}, equity to complete ${v.equity_required_to_complete}.`;
    case "duplicate_tenants":
      return `Tenant records ${v.tenant_ids} look like one party (${v.matched_on}; ${v.legal_names}): combined ${v.combined_monthly_base_rent} base + ${v.combined_monthly_recoveries} recoveries a month on ${v.leases ?? "no current leases"}, AR owed ${v.combined_ar_owed}, credits ${v.combined_ar_credits}.`;
    case "lease_amendments":
      return `${v.lease_id}: executed amendment ${v.amendment_doc_id ?? ""} sets base rent ${v.amended_rent} from ${v.effective}${v.through ? ` through ${v.through}` : ""} (was ${v.previous_rent ?? "n/a"}), but the ${v.source} shows ${v.shown_rent}: ${v.monthly_delta} a month over ${v.months_off} months (${v.months}), ${v.total_delta} in total.`;
    case "write_offs":
      return `${v.tenant_id} ${v.lease_id ?? ""} ${r.kind === "bad_debt_without_write_off_record" ? "bad-debt posting with no write-off record" : `written off${v.after_default === "yes" ? " after default" : ""}`} ${v.amount} on ${v.date}${v.prior_ar_total ? `; AR before ${v.prior_ar_total} (91+ ${v.prior_ar_91_plus}) at ${v.prior_ar_date}` : ""}${v.move_out ? `; moved out ${v.move_out} (${v.days_after_move_out} days earlier)` : ""}${v.lease_status ? `; lease ${v.lease_status}` : ""}${r.flags.includes("security_deposit_held") ? `; security deposit ${v.security_deposit} held` : ""}.`;
    case "recovery_pool":
      if (r.kind === "overbilled" || r.kind === "underbilled") return `${v.lease_id} ${v.year} recoveries ${k} by ${money(abs(D(r.amount)))}: billed ${v.billed_share_due} vs recomputed ${v.recomputed_share_due}${v.drivers ? ` (${v.drivers.slice(0, 160)})` : ""}.`;
      return `${v.lease_id} ${v.year} recovery balance ${r.amount} ${r.kind === "waived_above_threshold" ? "waived above the stated threshold" : "left unbilled"} (${v.reconciliation_status}).`;
  }
}

function addForensics(b: Builder) {
  for (const def of FORENSIC_SCREENS) {
    b.run(`forensics:${def.screen}`, () => {
      const r: ForensicResult = runForensics(b.store, b.access, { screen: def.screen, limit: 5000, ...(def.screen === "unapplied_cash" ? { include_credit_balances: true } : {}) });
      b.addEvidence(r.evidence);
      for (const row of r.rows) {
        const v = row.values;
        let severity: Severity | undefined;
        const creditBal = def.screen === "unapplied_cash" && (row.kind === "prepayment" || row.kind === "tenant_credit_balance");
        if (creditBal) severity = "info";
        else if (def.screen === "unapplied_cash") severity = SEV_ORDER[band(abs(D(row.amount)))] <= SEV_ORDER[SWEEP_POLICY.unappliedHeldMin] ? undefined : SWEEP_POLICY.unappliedHeldMin;
        if (row.kind === "recurring_reversal") severity = minSev(band(abs(D(row.amount))), SWEEP_POLICY.reversalCap[v.affects_income_statement === "yes" ? "income_statement" : "balance_sheet"]!);
        b.push({
          category: creditBal ? "tenant_credits" : def.screen === "write_offs" ? "tenants" : def.screen,
          check: row.kind,
          key: row.key,
          severity,
          entities: { property: v.properties ? v.properties.split(" ") : row.property_code === "portfolio" ? [] : [row.property_code], ...(v.lease_id ? { lease: v.lease_id } : {}), ...(v.loan_id ? { loan: v.loan_id } : {}), ...(v.tenant_id ? { tenant: v.tenant_id } : {}), ...(v.entity ? { entity: `${v.entity}${v.counterparty ? `|${v.counterparty}` : ""}` } : {}) },
          usd: D(row.amount),
          statement: forensicStatement(def.screen, row),
          source: `store_forensics ${def.screen}`,
          evidenceIds: row.evidenceIds,
        });
      }
      return r.flags.length ? r.flags.join("; ") : undefined;
    });
  }
}

/* ------------------------------------------------- loans (shared facts) */

interface LoanFacts {
  id: string;
  collateral: string[];
  balance: Decimal | null;
  balanceMonth: string | null;
  accMaturity: string | null;
  trkMaturity: string | null;
  trkBalance: Decimal | null;
  trkAsOf: string | null;
  docMaturity: string | null;
  lids: { acc: number[]; trk: number[]; doc: number[] };
}

const isDate = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

function loanFacts(b: Builder): Map<string, LoanFacts> {
  const out = new Map<string, LoanFacts>();
  if (!b.has("loans")) return out;
  const reg = b.q("SELECT _lid, loan_id, collateral_codes, maturity_date, status, payoff_date, current_balance FROM loans");
  const trk = new Map(b.has("loan_tracker") ? b.q("SELECT _lid, loan_id, maturity_date, current_balance, balance_as_of FROM loan_tracker").map((r) => [String(r.loan_id), r]) : []);
  const terms = b.has("loan_terms") ? b.q("SELECT _lid, loan_id, field, value FROM loan_terms WHERE field IN ('maturity_date','payoff')") : [];
  const rec = b.has("loans_recorded") ? b.q("SELECT r._lid, r.loan_id, r.property_code, r.month, r.balance, r.maturity_date FROM loans_recorded r WHERE r.month = (SELECT max(month) FROM loans_recorded x WHERE x.loan_id = r.loan_id)") : [];
  const coll = b.has("loan_collateral") ? b.q("SELECT loan_id, property_code FROM loan_collateral") : [];
  for (const r of reg) {
    const id = String(r.loan_id);
    const docs = terms.filter((t) => t.loan_id === id);
    if (/repaid|refinanced|paid off/i.test(String(r.status ?? "")) || isDate(r.payoff_date) || docs.some((d) => d.field === "payoff")) continue;
    const t = trk.get(id);
    const recs = rec.filter((x) => x.loan_id === id);
    const dm = docs.find((d) => d.field === "maturity_date");
    const collateral = [...new Set([...String(r.collateral_codes ?? "").split(/[,;|]/).map((x) => x.trim()).filter(Boolean), ...coll.filter((c) => c.loan_id === id).map((c) => String(c.property_code)), ...recs.map((x) => String(x.property_code ?? ""))].flatMap((x) => x.split(/[\s,;|]+/)).filter(Boolean))];
    const balance = recs.length ? recs.reduce((a, x) => a.add(D(x.balance)), ZERO) : toDec(r.current_balance);
    if (balance && balance.isZero() && !recs.length) continue;
    out.set(id, {
      id,
      collateral,
      balance,
      balanceMonth: recs.length ? ym(recs[0]!.month) : null,
      accMaturity: isDate(recs[0]?.maturity_date) ?? isDate(r.maturity_date),
      trkMaturity: isDate(t?.maturity_date),
      trkBalance: toDec(t?.current_balance),
      trkAsOf: isDate(t?.balance_as_of),
      docMaturity: isDate(dm?.value),
      lids: { acc: [r._lid, ...recs.slice(0, 2).map((x) => x._lid)].map(Number), trk: t ? [Number(t._lid)] : [], doc: dm ? [Number(dm._lid)] : [] },
    });
  }
  return out;
}

/* ------------------------------------------------- covenants & signals */

function addCovenants(b: Builder, loans: Map<string, LoanFacts>) {
  b.run("covenant_test", () => {
    const r: MetricResult = portfolioScreen(b.store, "covenant_test", b.asOf);
    b.addEvidence(r.evidence);
    for (const row of r.rows) {
      if (row.key === "summary") continue;
      const v = row.values;
      const status = String(v.status ?? "");
      const sev = SWEEP_POLICY.covenant[status];
      if (!sev) continue;
      const loan = String(v.loan_id ?? "");
      const lf = loans.get(loan);
      const props = String(v.collateral ?? "").split(/[,;|\s]+/).filter(Boolean);
      b.push({
        category: "covenant",
        check: status,
        key: row.key,
        severity: sev,
        entities: { property: props.length ? props : lf?.collateral ?? [], loan },
        usd: lf?.balance ?? ZERO,
        statement: status === "unavailable" ? `${loan} ${v.covenant} could not be tested (${row.flags.join("; ") || "inputs missing"}); balance ${lf?.balance ? money(lf.balance) : "n/a"}.` : `${loan} ${v.covenant} ${v.value} vs ${v.threshold} (${status}, cushion ${v.cushion_pct ?? v.cushion}%) on ${props.join(", ")}; generic T12 ${v.generic_t12 ?? "n/a"}.`,
        source: "store_metric covenant_test",
        evidenceIds: row.evidenceIds,
      });
    }
  });
}

function addPropertySignals(b: Builder) {
  b.run("property_screen", () => {
    const r: MetricResult = portfolioScreen(b.store, "property_screen", b.asOf);
    b.addEvidence(r.evidence);
    for (const row of r.rows) {
      const v = row.values;
      // the panel's material_exceptions signal echoes this register; it is not counted again here
      const sigs = String(v.signals ?? "").split(" ").filter((x) => x && x !== "material_exceptions");
      const n = sigs.length;
      if (n < SWEEP_POLICY.propertySignalsMin) continue;
      const usd = D(v.driver_total);
      b.push({
        category: "property_signals",
        check: sigs.join("+"),
        key: row.key,
        severity: n >= SWEEP_POLICY.propertySignalsMaterial ? "material" : "watch",
        entities: { property: [row.key] },
        usd,
        statement: `${row.key}: ${n} signals (${sigs.join(" ")}); NOI T3 ${v.noi_change_pct ?? "n/a"}% vs prior year, AR 61+ ${v.ar61_now ?? "n/a"}, ${v.rent_expiring_12m_pct ?? "n/a"}% of rent expiring in 12 months, occupancy ${v.occupancy_pct ?? "n/a"}%, covenant ${v.covenant_status ?? "n/a"}.`,
        source: "store_metric property_screen",
        evidenceIds: row.evidenceIds,
      });
    }
  });
}

/* ------------------------------------------------------ data freshness */

function addFreshness(b: Builder, loans: Map<string, LoanFacts>) {
  b.run("data_freshness", () => {
    const props = b.q("SELECT _lid, property_code, acquisition_date, disposition_date FROM properties");
    const active = new Map(props.filter((p) => (!isDate(p.acquisition_date) || String(p.acquisition_date) <= b.asOf) && !(isDate(p.disposition_date) && String(p.disposition_date).slice(0, 10) <= b.asOf)).map((p) => [String(p.property_code), p]));
    const rent = new Map<string, Decimal>();
    const extracts: { view: string; col: string; label: string; usd?: (p: string, behind: number) => Decimal }[] = [
      // rent roll: checked below against each property's latest closed month
      // an aging report lists only tenants with balances, so a property's absence is not staleness: checked report-wide below

      { view: "income_statement", col: "month", label: "income statement" },
    ];
    const lastRoll = new Map<string, string>();
    for (const r of b.has("rent_roll") ? b.q("SELECT property_code, month, sum(monthly_base_rent) AS rent FROM rent_roll GROUP BY 1, 2") : []) {
      const p = String(r.property_code);
      if ((lastRoll.get(p) ?? "") > String(r.month)) continue;
      lastRoll.set(p, String(r.month));
      rent.set(p, D(r.rent));
    }
    for (const x of extracts) {
      if (!b.has(x.view)) continue;
      const latest = b.q(`SELECT property_code, max(${x.col}) AS m, max(_lid) AS lid FROM ${x.view} GROUP BY property_code`);
      const top = latest.map((r) => ym(r.m)).sort().pop();
      if (!top) continue;
      for (const r of latest) {
        const p = String(r.property_code);
        if (!active.has(p)) continue;
        const behind = monthsBetween(ym(r.m), top);
        if (behind <= SWEEP_POLICY.staleMonths) continue;
        b.push({ category: "data_freshness", check: `stale_${x.view}`, key: `${x.view}:${p}`, severity: behind > 3 ? "material" : "watch", entities: { property: [p] }, usd: x.usd ? x.usd(p, behind) : ZERO, statement: `${p} ${x.label} last received for ${ym(r.m)}, ${behind} months behind the portfolio (${top}); property still held.`, source: `store_sql ${x.view}`, evidenceIds: b.cite([r.lid]) });
      }
    }
    // missing rent roll: no rent roll for the property's latest closed month (close calendar), else the portfolio's latest rent-roll month
    if (b.has("rent_roll")) {
      const closed = new Map<string, { m: string; lid: number }>();
      if (b.has("close_status")) for (const r of b.q("SELECT property_code, max(period) AS m, max(_lid) AS lid FROM close_status WHERE lower(status_at_as_of) = 'closed' GROUP BY property_code")) closed.set(String(r.property_code), { m: ym(r.m), lid: Number(r.lid) });
      const rollLid = new Map(b.q("SELECT property_code, max(_lid) AS lid FROM rent_roll GROUP BY property_code").map((r) => [String(r.property_code), Number(r.lid)]));
      const top = [...lastRoll.values()].sort().pop();
      for (const p of active.keys()) {
        const want = closed.get(p)?.m ?? (top ? ym(top) : null);
        const have = lastRoll.has(p) ? ym(lastRoll.get(p)) : null;
        if (!want || (have && have >= want)) continue;
        const behind = have ? monthsBetween(have, want) : 0;
        const usd = (rent.get(p) ?? ZERO).multiply(String(Math.max(behind, 1)));
        b.push({ category: "data_freshness", check: "missing_rent_roll", key: `rent_roll:${p}`, severity: behind > 3 || !have ? "material" : "watch", entities: { property: [p] }, usd, statement: `${p} has no rent roll for its latest closed month ${want}${have ? ` (last received ${have}, ${behind} month${behind === 1 ? "" : "s"} missing)` : " (no rent roll at all)"}; property still held.`, source: "store_sql rent_roll vs close_status", evidenceIds: b.cite([rollLid.get(p) ?? 0, closed.get(p)?.lid ?? 0, Number(active.get(p)?._lid ?? 0)]) });
      }
    }
    // tracker vs property master: status (e.g. 'Active' for a sold property) and occupancy vs the latest rent roll
    if (b.has("property_tracker")) {
      const master = new Map(props.map((p) => [String(p.property_code), p]));
      const statusOf = new Map(b.q("SELECT property_code, status FROM properties").map((r) => [String(r.property_code), String(r.status ?? "")]));
      const norm = (st: string) => (/sold|dispos|exit/i.test(st) ? "disposed" : /active|held|operat|own/i.test(st) ? "active" : st.toLowerCase());
      // rent-roll physical occupancy by property and month (compared at the tracker's own as-of month, and its latest month)
      const occ = new Map<string, Map<string, { pct: number; lid: number }>>();
      if (b.has("rent_roll"))
        for (const r of b.q("SELECT property_code, month, sum(area_sf) AS tot, sum(CASE WHEN lower(status) LIKE '%vacant%' THEN 0 ELSE area_sf END) AS occ, max(_lid) AS lid FROM rent_roll GROUP BY 1, 2"))
          if (Number(r.tot) > 0) {
            const m = occ.get(String(r.property_code)) ?? new Map();
            m.set(ym(r.month), { pct: (Number(r.occ) * 100) / Number(r.tot), lid: Number(r.lid) });
            occ.set(String(r.property_code), m);
          }
      for (const tr of b.q("SELECT _lid, property_code, status, occupancy, occupancy_as_of, updated_at FROM property_tracker")) {
        const p = String(tr.property_code);
        const m = master.get(p);
        const disposed = !!m && isDate(m.disposition_date) !== null && String(m.disposition_date).slice(0, 10) <= b.asOf;
        const masterStatus = disposed ? "disposed" : norm(statusOf.get(p) ?? "");
        const trk = norm(String(tr.status ?? ""));
        if (m && trk && masterStatus && trk !== masterStatus) {
          b.push({ category: "data_freshness", check: "tracker_property_status", key: `trkstatus:${p}`, severity: "watch", entities: { property: [p] }, usd: ZERO, statement: `${p} tracker status “${tr.status}” disagrees with the property master (${statusOf.get(p) ?? "n/a"}${disposed ? `, disposed ${String(m.disposition_date).slice(0, 10)}` : ""}); tracker last updated ${String(tr.updated_at ?? "n/a").slice(0, 10)}.`, source: "store_sql property_tracker vs properties", evidenceIds: b.cite([tr._lid, m._lid]) });
          continue;
        }
        if (!active.has(p)) continue;
        const months = occ.get(p);
        const tp = Number(String(tr.occupancy ?? "").replace("%", ""));
        if (!months?.size || !Number.isFinite(tp) || tr.occupancy === null || tr.occupancy === "") continue;
        const latest = [...months.keys()].sort().pop()!;
        const tm = tr.occupancy_as_of ? ym(tr.occupancy_as_of) : null;
        const same = tm ? months.get(tm) : undefined;
        const now = months.get(latest)!;
        const lag = tm ? monthsBetween(tm, latest) : 0;
        const gapSame = same ? Math.abs(tp - same.pct) : null;
        const gapNow = Math.abs(tp - now.pct);
        const wrong = gapSame !== null && gapSame > SWEEP_POLICY.trackerOccupancyPoints;
        const stale = lag > SWEEP_POLICY.trackerOccupancyStaleMonths;
        if (!wrong && !stale) continue;
        b.push({ category: "data_freshness", check: wrong ? "tracker_occupancy_mismatch" : "stale_tracker_occupancy", key: `trkocc:${p}`, severity: wrong || gapNow > SWEEP_POLICY.trackerOccupancyPoints ? "watch" : "info", entities: { property: [p] }, usd: ZERO, statement: `${p} tracker occupancy ${tp.toFixed(1)}% as of ${tm ?? "n/a"}${same ? ` vs rent roll ${same.pct.toFixed(1)}% for the same month` : ""}${latest !== tm ? `; latest rent roll ${latest} shows ${now.pct.toFixed(1)}%` : ""}${stale ? ` (tracker ${lag} months behind)` : ""}.`, source: "store_sql property_tracker vs rent_roll", evidenceIds: b.cite([tr._lid, same?.lid ?? 0, now.lid]) });
      }
    }
    // tracker project status vs accounting job cost
    if (b.has("capex_tracker") && b.has("job_cost")) {
      const jc = new Map(b.q("SELECT job_id, property_code, max(status) AS status, max(_lid) AS lid, sum(CAST(round(committed * 100) AS INTEGER)) AS cm, sum(CAST(round(invoiced_to_date * 100) AS INTEGER)) AS inv FROM job_cost GROUP BY job_id, property_code").map((r) => [String(r.job_id), r]));
      for (const tr of b.q("SELECT _lid, job_id, project, property_code, status, updated_at FROM capex_tracker WHERE job_id IS NOT NULL")) {
        const j = jc.get(String(tr.job_id));
        if (!j || String(j.status ?? "").toLowerCase() === String(tr.status ?? "").toLowerCase()) continue;
        const unspent = D(String(Number(j.cm ?? 0) - Number(j.inv ?? 0))).divide("100", { scale: 2 });
        b.push({ category: "data_freshness", check: "tracker_project_status", key: `trkproj:${tr.job_id}`, severity: "watch", entities: { property: [String(tr.property_code)] }, usd: unspent.compare(ZERO) > 0 ? unspent : ZERO, statement: `${tr.job_id} ${tr.project ?? ""}: tracker shows “${tr.status}” but job cost (accounting) shows “${j.status}”; tracker updated ${String(tr.updated_at ?? "n/a").slice(0, 10)}.`, source: "store_sql capex_tracker vs job_cost", evidenceIds: b.cite([tr._lid, j.lid]) });
      }
    }
    // report-level extracts: the latest AR aging report vs the last completed month at as_of
    if (b.has("aging")) {
      const r = b.q("SELECT max(report_date) AS m, max(_lid) AS lid FROM aging")[0];
      const lastDone = ym(new Date(Date.UTC(Number(b.asOf.slice(0, 4)), Number(b.asOf.slice(5, 7)) - 1, 0)).toISOString());
      const behind = r?.m ? monthsBetween(ym(r.m), lastDone) : 0;
      if (r?.m && behind > SWEEP_POLICY.staleMonths) b.push({ category: "data_freshness", check: "stale_aging", key: "aging:portfolio", severity: behind > 3 ? "material" : "watch", entities: {}, usd: ZERO, statement: `Latest AR aging report is ${String(r.m).slice(0, 10)}, ${behind} months before the last completed month (${lastDone}).`, source: "store_sql aging", evidenceIds: b.cite([r.lid]) });
    }
    // periods still open well after month-end
    if (b.has("close_status")) {
      const open = new Map<string, Row[]>();
      for (const r of b.q("SELECT _lid, property_code, period, status_at_as_of FROM close_status WHERE status_at_as_of = 'open' AND period <= ?", ym(b.asOf))) {
        const age = days(monthEnd(ym(r.period)), b.asOf);
        if (age < SWEEP_POLICY.openPeriodGraceDays || !active.has(String(r.property_code))) continue;
        open.set(String(r.property_code), [...(open.get(String(r.property_code)) ?? []), r]);
      }
      for (const [p, rs] of open) {
        rs.sort((a, c) => String(a.period).localeCompare(String(c.period)));
        const age = days(monthEnd(ym(rs[0]!.period)), b.asOf);
        b.push({ category: "data_freshness", check: "open_period", key: `close:${p}`, severity: age >= SWEEP_POLICY.openPeriodMaterialDays ? "material" : "watch", entities: { property: [p] }, usd: ZERO, statement: `${p} has ${rs.length} period(s) still open (${rs.map((r) => ym(r.period)).join(", ")}); the oldest is ${age} days past month-end.`, source: "store_sql close_status", evidenceIds: b.cite(rs.slice(0, 4).map((r) => r._lid)) });
      }
    }
    // tracker loan balances older than accounting
    for (const l of loans.values()) {
      if (!l.trkAsOf || !l.balanceMonth) continue;
      const lag = days(l.trkAsOf, monthEnd(l.balanceMonth));
      if (lag < SWEEP_POLICY.trackerStaleDays) continue;
      const diff = l.trkBalance && l.balance ? l.balance.subtract(l.trkBalance) : ZERO;
      // a stale balance that also disagrees is reported once, as the loan_reconciliation balance_conflict (which shows the tracker date)
      if (abs(diff).compare(String(SWEEP_POLICY.balanceTolerance)) > 0) continue;
      b.push({ category: "data_freshness", check: "stale_tracker_balance", key: `tracker:${l.id}`, severity: "info", entities: { property: l.collateral, loan: l.id }, usd: ZERO, statement: `${l.id} tracker balance ${l.trkBalance ? money(l.trkBalance) : "n/a"} is as of ${l.trkAsOf}, ${lag} days older than accounting (${l.balance ? money(l.balance) : "n/a"} at ${l.balanceMonth}).`, source: "store_sql loan_tracker vs loans_recorded", evidenceIds: b.cite([...l.lids.trk, ...l.lids.acc]) });
    }
  });
}

/* ------------------------------------------------- loan reconciliation */

function addLoanRecon(b: Builder, loans: Map<string, LoanFacts>) {
  b.run("loan_reconciliation", () => {
    const horizon = addMonthsDate(b.asOf, SWEEP_POLICY.maturityHorizonMonths);
    for (const l of loans.values()) {
      const mats = { documents: l.docMaturity, accounting: l.accMaturity, tracker: l.trkMaturity };
      const present = Object.values(mats).filter((x): x is string => !!x);
      if (new Set(present).size > 1) {
        const [src, gov] = (Object.entries(mats).find(([, v]) => v) ?? ["none", null]) as [string, string | null];
        const later = Object.entries(mats).filter(([, v]) => v && gov && v > gov).map(([k]) => k);
        const soon = present.some((d) => d <= horizon);
        b.push({ category: "loan_reconciliation", check: "maturity_conflict", key: `${l.id}:maturity`, severity: soon || later.length ? (soon ? "material" : "watch") : "watch", entities: { property: l.collateral, loan: l.id }, usd: l.balance ?? ZERO, statement: `${l.id} maturity disagrees: documents ${l.docMaturity ?? "n/a"}, accounting ${l.accMaturity ?? "n/a"}, tracker ${l.trkMaturity ?? "n/a"}; governing ${src} ${gov}${later.length ? `; ${later.join(" and ")} overstate${later.length === 1 ? "s" : ""} the runway` : ""}.`, source: "cross_system_check (documents > accounting > tracker)", evidenceIds: b.cite([...l.lids.doc, ...l.lids.acc, ...l.lids.trk]) });
      }
      if (l.balance && l.trkBalance) {
        const diff = l.balance.subtract(l.trkBalance);
        if (abs(diff).compare(String(SWEEP_POLICY.balanceTolerance)) > 0) b.push({ category: "loan_reconciliation", check: "balance_conflict", key: `${l.id}:balance`, entities: { property: l.collateral, loan: l.id }, usd: diff, statement: `${l.id} balance: accounting ${money(l.balance)} (${l.balanceMonth ?? "register"}) vs tracker ${money(l.trkBalance)} (as of ${l.trkAsOf ?? "n/a"}), difference ${money(diff)}; accounting governs.`, source: "cross_system_check (accounting governs balances)", evidenceIds: b.cite([...l.lids.acc, ...l.lids.trk]) });
      }
    }
  });
}

/* ------------------------------------------------------------ documents */

function addDocuments(b: Builder, loans: Map<string, LoanFacts>) {
  b.run("documents", () => {
    if (!b.has("documents")) return "skipped: no documents view";
    const horizon = addMonthsDate(b.asOf, SWEEP_POLICY.maturityHorizonMonths);
    const pending = b.has("loan_terms_history") ? b.q("SELECT _lid, loan_id, field, value, doc_id FROM loan_terms_history WHERE executed = 0") : [];
    const superseded = new Set(b.q("SELECT supersedes FROM documents WHERE supersedes IS NOT NULL AND supersedes != ''").flatMap((r) => String(r.supersedes).split(/[,\s]+/)));
    for (const d of b.q("SELECT _lid, doc_id, title, doc_type, executed, signed_date, effective_date, uploaded_at, related, property_code, loan_id, tenant_id FROM documents")) {
      const id = String(d.doc_id);
      if (superseded.has(id)) continue;
      const loan = s(d.loan_id);
      const lf = loan ? loans.get(loan) : undefined;
      const props = [s(d.property_code), ...(lf?.collateral ?? [])].filter((x): x is string => !!x);
      const ents = { property: [...new Set(props)], ...(loan ? { loan } : {}), ...(s(d.tenant_id) ? { tenant: String(d.tenant_id) } : {}) };
      if (Number(d.executed) !== 1) {
        const terms = pending.filter((p) => p.doc_id === id);
        const reflected = terms.filter((t) => t.field === "maturity_date" && lf?.trkMaturity === isDate(t.value));
        const soon = !!lf && [lf.docMaturity, lf.accMaturity].some((m) => m && m <= horizon);
        b.push({ category: "documents", check: "unsigned", key: `unsigned:${id}`, severity: lf ? (soon || reflected.length ? "material" : "watch") : "watch", entities: ents, usd: lf?.balance ?? ZERO, statement: `${id} “${d.title}” is unsigned (uploaded ${String(d.uploaded_at ?? "").slice(0, 10)}, effective ${String(d.effective_date ?? "n/a").slice(0, 10)})${terms.length ? `; would change ${terms.map((t) => `${t.field} to ${t.value}`).join(", ")}` : ""}${reflected.length ? "; the tracker already shows it" : ""}. Not binding.`, source: "store_documents", evidenceIds: b.cite([d._lid, ...terms.map((t) => t._lid), ...(lf?.lids.trk ?? [])]) });
        continue;
      }
      const eff = isDate(d.effective_date) ?? isDate(d.signed_date);
      const up = isDate(d.uploaded_at);
      if (!eff || !up || !SWEEP_POLICY.bindingDocTypes.test(String(d.doc_type ?? "")) || OWNERSHIP_DOC.test(String(d.doc_type ?? ""))) continue;
      const lag = days(eff, up);
      if (lag < SWEEP_POLICY.lateRecordingDays) continue;
      b.push({ category: "documents", check: "late_recorded", key: `late:${id}`, severity: lag >= SWEEP_POLICY.lateRecordingWatchDays ? "watch" : "info", entities: ents, usd: lf?.balance ?? ZERO, statement: `${id} (${d.doc_type}) took effect ${eff} but was recorded ${up}, ${lag} days later; reports in between did not reflect it.`, source: "store_documents", evidenceIds: b.cite([d._lid]) });
    }
    addRecordingLag(b);
    addLoanChanges(b, loans);
    addPipelineSupport(b);
  });
}

const OWNERSHIP_DOC = /transfer|deed|jv_|ownership|conveyance|(?<!lease_)assignment/i;
/** Transfer and ownership documents: effective vs recorded (uploaded) date, lag in days, per entity. */
function addRecordingLag(b: Builder) {
  const own = b.q("SELECT _lid, doc_id, title, doc_type, signed_date, effective_date, uploaded_at, related, property_code FROM documents WHERE executed = 1 AND (doc_type LIKE '%transfer%' OR doc_type LIKE '%assignment%' OR doc_type LIKE '%deed%' OR doc_type LIKE '%jv_%' OR doc_type LIKE '%ownership%' OR doc_type LIKE '%llc%' OR doc_type LIKE '%conveyance%') AND doc_type NOT LIKE '%lease%'");
  for (const d of own) {
    const eff = isDate(d.effective_date) ?? isDate(d.signed_date);
    const up = isDate(d.uploaded_at);
    if (!eff || !up) continue;
    const lag = days(eff, up);
    if (lag < SWEEP_POLICY.ownershipLagMinDays) continue;
    const related = String(d.related ?? "").split(/[,\s]+/).filter(Boolean);
    const entities = related.filter((x) => /^E-/.test(x));
    const props = [s(d.property_code), ...related.filter((x) => /^[A-Z]{3}-[A-Z]{3}$/.test(x))].filter((x): x is string => !!x);
    b.push({ category: "documents", check: "ownership_recording_lag", key: `ownlag:${d.doc_id}`, severity: lag >= SWEEP_POLICY.lateRecordingWatchDays ? "watch" : "info", entities: { property: [...new Set(props)], ...(entities.length ? { entity: entities.join(" ") } : {}) }, usd: ZERO, statement: `${d.doc_id} (${d.doc_type}) “${d.title}”: effective ${eff}, recorded ${up}, ${lag} days later; entities ${entities.join(", ") || "n/a"}. Ownership reports between those dates did not reflect it.`, source: "store_documents", evidenceIds: b.cite([d._lid]) });
  }
}

const pctNum = (v: unknown): number | null => {
  const n = Number(String(v ?? "").replace(/[%\s]/g, ""));
  if (v === null || v === undefined || v === "" || !Number.isFinite(n)) return null;
  return Math.abs(n) < 1 && n !== 0 ? n * 100 : n;
};

/** Executed loan documents that changed pricing or terms (value vs previous value), recent or still to take effect. */
function addLoanChanges(b: Builder, loans: Map<string, LoanFacts>) {
  if (!b.has("loan_terms_history")) return;
  const since = addMonthsDate(b.asOf, -SWEEP_POLICY.loanChangeLookbackMonths);
  const reg = new Map(b.has("loans") ? b.q("SELECT _lid, loan_id, spread, fixed_rate, maturity_date, amortization_years FROM loans").map((r) => [String(r.loan_id), r]) : []);
  const trk = new Map(b.has("loan_tracker") ? b.q("SELECT _lid, loan_id, spread, fixed_rate, maturity_date FROM loan_tracker").map((r) => [String(r.loan_id), r]) : []);
  const changes = b.q("SELECT _lid, loan_id, field, value, previous_value, effective_date, signed_date, doc_id, doc_type FROM loan_terms_history WHERE executed = 1 AND previous_value IS NOT NULL AND previous_value != '' AND value IS NOT NULL AND value != previous_value AND COALESCE(effective_date, signed_date) >= ?", since);
  if (b.has("covenant_definitions")) {
    // covenant changes: a later executed definition of the same loan and metric with a different threshold
    const defs = b.q("SELECT _lid, loan_id, metric, threshold, doc_id, effective_date FROM covenant_definitions WHERE executed = 1 ORDER BY loan_id, metric, effective_date");
    for (let i = 1; i < defs.length; i++) {
      const [x, y] = [defs[i - 1]!, defs[i]!];
      if (x.loan_id !== y.loan_id || x.metric !== y.metric || String(x.threshold) === String(y.threshold) || String(y.effective_date ?? "") < since) continue;
      changes.push({ _lid: y._lid, loan_id: y.loan_id, field: `covenant_${y.metric}`, value: y.threshold, previous_value: x.threshold, effective_date: y.effective_date, signed_date: null, doc_id: y.doc_id, doc_type: "covenant" });
    }
  }
  for (const ch of changes) {
    const loan = String(ch.loan_id);
    const lf = loans.get(loan);
    const field = String(ch.field);
    const eff = isDate(ch.effective_date) ?? isDate(ch.signed_date) ?? "";
    const pricing = /spread|rate/i.test(field);
    let usd = lf?.balance ?? ZERO;
    let severity: Severity = "info";
    let detail = `${field.replace(/_/g, " ")} ${ch.previous_value} → ${ch.value}`;
    const lags: string[] = [];
    if (pricing) {
      const [a, c] = [pctNum(ch.previous_value), pctNum(ch.value)];
      if (a !== null && c !== null) {
        const bps = Math.round((c - a) * 100);
        const annual = (lf?.balance ?? ZERO).multiply(String(bps)).divide("10000", { scale: 2 });
        detail = `${field.replace(/_pct$/, "").replace(/_/g, " ")} ${a.toFixed(2)}% → ${c.toFixed(2)}% (${bps >= 0 ? "+" : ""}${bps} bps)${lf?.balance ? `, ${annual.compare(ZERO) >= 0 ? "+" : ""}${money(annual)} a year on ${money(lf.balance)}` : ""}`;
        usd = abs(annual);
        severity = bps > 0 ? minSev(band(usd), "watch") : "info";
        const col = /spread/i.test(field) ? "spread" : "fixed_rate";
        for (const [src, row] of [["accounting register", reg.get(loan)], ["tracker", trk.get(loan)]] as const) {
          const v = pctNum(row?.[col]);
          if (row && v !== null && eff <= b.asOf && Math.abs(v - c) > 0.001) lags.push(`${src} still shows ${v.toFixed(2)}%`);
        }
      }
    } else if (/maturity/i.test(field)) {
      severity = "watch";
      for (const [src, row] of [["accounting register", reg.get(loan)], ["tracker", trk.get(loan)]] as const) {
        const v = isDate(row?.maturity_date);
        if (row && v && eff <= b.asOf && v !== isDate(ch.value)) lags.push(`${src} still shows ${v}`);
      }
    } else if (/covenant/i.test(field)) severity = "watch";
    if (lags.length) severity = minSev(severity, "watch");
    b.push({ category: "documents", check: "loan_change", key: `loanchg:${ch.doc_id}:${field}`, severity, entities: { property: lf?.collateral ?? [], loan }, usd, statement: `${loan} ${detail}, effective ${eff || "n/a"} per executed ${ch.doc_type} ${ch.doc_id}${eff > b.asOf ? " (not yet in effect)" : ""}${lags.length ? `; ${lags.join(", ")}` : ""}.`, source: "store_documents loan_terms_history", evidenceIds: b.cite([ch._lid, ...(lf?.lids.acc.slice(0, 1) ?? []), ...(lf?.lids.trk ?? [])]) });
  }
}

/** Leasing-pipeline renewals the tracker treats as agreed that have no executed lease or amendment behind them. */
function addPipelineSupport(b: Builder) {
  if (!b.has("leasing_pipeline")) return;
  const docs = new Map<string, { eff: string; id: string }[]>();
  for (const d of b.q("SELECT doc_id, related, effective_date, signed_date FROM documents WHERE executed = 1 AND (doc_type LIKE 'lease%' OR doc_type LIKE '%renewal%' OR doc_type LIKE '%extension%')"))
    for (const id of String(d.related ?? "").split(/[,\s]+/).filter(Boolean)) docs.set(id, [...(docs.get(id) ?? []), { eff: isDate(d.effective_date) ?? isDate(d.signed_date) ?? "", id: String(d.doc_id) }]);
  const renewals = new Set(b.has("leases") ? b.q("SELECT renewal_of FROM leases WHERE renewal_of IS NOT NULL AND renewal_of != ''").map((r) => String(r.renewal_of)) : []);
  const rent = new Map<string, { rent: Decimal; to: string | null }>();
  if (b.has("rent_roll"))
    for (const r of b.q("SELECT r.lease_id, r.monthly_base_rent, r.lease_to FROM rent_roll r JOIN (SELECT lease_id, max(month) AS m FROM rent_roll GROUP BY lease_id) x ON x.lease_id = r.lease_id AND x.m = r.month")) rent.set(String(r.lease_id), { rent: D(r.monthly_base_rent), to: isDate(r.lease_to) });
  for (const p of b.q("SELECT _lid, deal, property_code, tenant_id, deal_type, stage, target_start, lease_id, notes, owner FROM leasing_pipeline")) {
    if (!/renew|extens/i.test(`${p.deal_type ?? ""}`) || !SWEEP_POLICY.committedStage.test(`${p.stage ?? ""}`)) continue;
    const lease = s(p.lease_id);
    if (!lease || renewals.has(lease)) continue;
    const start = isDate(p.target_start) ?? "";
    const floor = start ? addMonthsDate(start, -12) : "";
    if ((docs.get(lease) ?? []).some((d) => d.eff && d.eff >= floor)) continue;
    const r = rent.get(lease);
    const annual = (r?.rent ?? ZERO).multiply("12");
    b.push({ category: "documents", check: "pipeline_unsupported_renewal", key: `pipeline:${p._lid}`, entities: { property: [String(p.property_code)], lease, ...(s(p.tenant_id) ? { tenant: String(p.tenant_id) } : {}) }, usd: annual, statement: `${lease} renewal shows “${p.stage}” in the leasing pipeline (target start ${start || "n/a"}${r?.to ? `; current term ends ${r.to}` : ""}) but no executed renewal lease or amendment exists${p.notes ? ` (“${String(p.notes).slice(0, 80)}”)` : ""}; ${money(annual)} of annual base rent rests on it.`, source: "store_sql leasing_pipeline vs documents", evidenceIds: b.cite([p._lid]) });
  }
}

/* ------------------------------------------------------------ analyses */

type AnalysisRunner = (store: Store, access: Access, args: { analysis: string; limit?: number }) => { rows: { key: string; values: Record<string, string | null>; flags: string[]; evidenceIds: string[] }[]; evidence: EvidenceRef[] };

function addAnalyses(b: Builder) {
  const mod = analysisModule as unknown as { runAnalysis?: AnalysisRunner; ANALYSES?: readonly string[] };
  if (typeof mod.runAnalysis !== "function") {
    b.sources.push({ name: "analysis", status: "skipped", ms: 0, note: "analysis.ts exports no runner" });
    return;
  }
  const run = mod.runAnalysis;
  const known = new Set(mod.ANALYSES ?? []);
  const call = (name: string, fn: (rows: ReturnType<AnalysisRunner>["rows"]) => void) =>
    b.run(`analysis:${name}`, () => {
      if (known.size && !known.has(name)) return "skipped: analysis not available";
      const r = run(b.store, b.access, { analysis: name, limit: 5000 });
      b.addEvidence(r.evidence);
      fn(r.rows);
    });
  call("ic_vs_actual", (rows) => {
    for (const r of rows) {
      const v = r.values;
      const delta = D(v.noi_delta);
      if (v.noi_test !== "miss" || delta.compare(ZERO) >= 0) continue;
      b.push({ category: "ic_vs_actual", check: "noi_below_underwriting", key: r.key, entities: { property: [r.key] }, usd: delta, statement: `${r.key} T12 NOI ${v.actual_t12_noi} vs IC underwriting ${v.uw_noi} (year ${v.underwriting_year}): ${v.noi_delta} (${v.noi_delta_pct}%)${v.occupancy_test === "miss" ? `; occupancy ${v.actual_occupancy_pct}% vs ${v.uw_occupancy_pct}%` : ""}.`, source: "store_analysis ic_vs_actual", evidenceIds: r.evidenceIds });
    }
  });
  call("budget_variance", (rows) => {
    for (const r of rows) {
      const v = r.values;
      const suspect = D(v.apparent_beat_likely_missing_invoices);
      if (suspect.compare(ZERO) <= 0) continue;
      b.push({ category: "budget_variance", check: "open_period_expenses_incomplete", key: r.key, entities: { property: [r.key] }, usd: suspect, statement: `${r.key} open period ${v.open_months} beats budget by ${v.open_noi_variance}, of which ${v.apparent_beat_likely_missing_invoices} looks like missing expense invoices (${r.flags[0] ?? "expenses below typical"}).`, source: "store_analysis budget_variance", evidenceIds: r.evidenceIds });
    }
  });
  call("draw_eligibility", (rows) => {
    for (const r of rows) {
      const v = r.values;
      if (v.type !== "loan") continue;
      const short = D(v.loan_funding_shortfall);
      const ahead = D(v.ahead_amount);
      const loan = r.key;
      const ents = { property: v.property_code ? [v.property_code] : [], loan };
      if (short.compare(ZERO) > 0) b.push({ category: "draw_eligibility", check: "loan_funding_shortfall", key: `${loan}:shortfall`, entities: ents, usd: short, statement: `${loan} (${v.job_id}): undrawn commitment ${v.undrawn_commitment} vs loan share of remaining cost ${v.loan_share_of_remaining}; shortfall ${v.loan_funding_shortfall}, equity to complete ${v.equity_required_to_complete}.`, source: "store_analysis draw_eligibility", evidenceIds: r.evidenceIds });
      if (ahead.compare(ZERO) > 0) b.push({ category: "draw_eligibility", check: "draws_ahead_of_eligible", key: `${loan}:ahead`, entities: ents, usd: ahead, statement: `${loan}: ${v.draws_ahead} draws funded ahead of eligible cost (${v.draws_ahead_ids}), ${v.ahead_amount} ahead at ${v.advance_rate} advance rate (${v.advance_rate_source}).`, source: "store_analysis draw_eligibility", evidenceIds: r.evidenceIds });
    }
  });
}

/* --------------------------------------------------------------- compute */

function owners(b: Builder): Full["owners"] {
  const m: Full["owners"] = new Map();
  if (!b.has("property_tracker")) return m;
  for (const r of b.q("SELECT property_code, asset_manager, property_manager, fund_vehicle FROM property_tracker")) m.set(String(r.property_code), { am: s(r.asset_manager), pm: s(r.property_manager), fund: s(r.fund_vehicle) });
  return m;
}

/** Everything except the property signal panel (which itself reads this core's per-property counts). */
function computeCore(store: Store, asOf: string): Full {
  const t = performance.now();
  const b = new Builder(store, asOf);
  let loans = new Map<string, LoanFacts>();
  b.run("loan_facts", () => {
    loans = loanFacts(b);
  });
  addForensics(b);
  addCovenants(b, loans);
  addFreshness(b, loans);
  addLoanRecon(b, loans);
  addDocuments(b, loans);
  addAnalyses(b);
  // one funding shortfall per loan: the draw_eligibility analysis (draw-history advance rate) supersedes project_status's
  const drawShort = new Set(b.items.filter((x) => x.category === "draw_eligibility" && x.check === "loan_funding_shortfall").map((x) => x.entities.loan));
  b.items = b.items.filter((x) => !(x.category === "project_status" && x.check === "funding_shortfall" && drawShort.has(x.entities.loan)));
  return { asOf, items: b.items, owners: owners(b), evidence: b.evidence, sources: b.sources, computedMs: Math.round(performance.now() - t) };
}

const coreOf = (store: Store, asOf: string): Full => cachedSweep(store, `core|${asOf}`, () => computeCore(store, asOf));

/** The full executive register at asOf (uncached; the core is cached). */
export function computeSweep(store: Store, asOf: string): Full {
  const t = performance.now();
  const core = coreOf(store, asOf);
  const b = new Builder(store, asOf);
  addPropertySignals(b);
  return { ...core, items: [...core.items, ...b.items], evidence: new Map([...core.evidence, ...b.evidence]), sources: [...core.sources, ...b.sources], computedMs: core.computedMs + Math.round(performance.now() - t) };
}

/** Per-property exception counts (core register: every category except property_signals), for property_screen. */
export function propertyExceptionCounts(store: Store, asOf: string): Map<string, { count: number; material: number; usd: string }> {
  const out = new Map<string, { count: number; material: number; d: Decimal }>();
  for (const x of coreOf(store, asOf).items)
    for (const p of new Set(x.entities.property ?? [])) {
      const e = out.get(p) ?? { count: 0, material: 0, d: ZERO };
      e.count++;
      if (x.severity === "material") e.material++;
      e.d = e.d.add(x.usdDec);
      out.set(p, e);
    }
  return new Map([...out].map(([p, e]) => [p, { count: e.count, material: e.material, usd: money(e.d) }]));
}
setPropertyExceptionCounter(propertyExceptionCounts);

export function runSweep(store: Store, access: Access, args: SweepArgs = {}): SweepResult {
  const started = performance.now();
  let fresh = false;
  const full = cachedSweep(store, access.asOf, () => {
    fresh = true;
    return computeSweep(store, access.asOf);
  });
  const flags: string[] = [];
  // scope: role, then properties / asset manager / fund
  let allowed: Set<string> | null = access.properties ? new Set(access.properties) : null;
  const narrow = (ps: Iterable<string>) => {
    const next = new Set(ps);
    allowed = allowed ? new Set([...allowed].filter((p) => next.has(p))) : next;
  };
  if (args.properties?.length) narrow(args.properties);
  const am = args.asset_manager?.trim().toLowerCase();
  if (am) narrow([...full.owners].filter(([, o]) => (o.am ?? "").toLowerCase().includes(am)).map(([p]) => p));
  const fund = args.fund?.trim().toLowerCase();
  if (fund) narrow([...full.owners].filter(([, o]) => (o.fund ?? "").toLowerCase() === fund || (o.fund ?? "").toLowerCase().endsWith(fund)).map(([p]) => p));
  const scoped = allowed as Set<string> | null;
  if (scoped && !scoped.size) flags.push("scope_matches_no_property");
  const cats = args.categories?.length ? new Set(args.categories) : null;
  const unknownCats = (args.categories ?? []).filter((c) => !(SWEEP_CATEGORIES as readonly string[]).includes(c));
  if (unknownCats.length) flags.push(`unknown_categories:${unknownCats.join(",")}`);
  const floor = SEV_ORDER[args.min_severity ?? "info"];
  const kept = full.items.filter((x) => {
    if (!access.executive && EXEC_ONLY.has(x.category)) return false;
    if (cats && !cats.has(x.category)) return false;
    if (SEV_ORDER[x.severity] > floor) return false;
    if (scoped) {
      const ps = x.entities.property ?? [];
      if (!ps.some((p) => scoped.has(p))) return false;
    }
    return true;
  });
  kept.sort((a, c) => SEV_ORDER[a.severity] - SEV_ORDER[c.severity] || c.usdDec.compare(a.usdDec) || a.id.localeCompare(c.id));
  const limit = Math.max(1, Math.min(args.limit ?? 50, 1000));
  const ownerOf = (ps: string[] | undefined) => {
    const list = ps ?? [];
    const o = [...list.filter((p) => !scoped || scoped.has(p)), ...list].map((p) => full.owners.get(p)).find(Boolean);
    return { asset_manager: o?.am ?? null, property_manager: o?.pm ?? null };
  };
  const exceptions: SweepException[] = kept.slice(0, limit).map((x, i) => {
    const { usdDec: _u, ...rest } = x;
    return { rank: i + 1, ...rest, owners: ownerOf(x.entities.property) };
  });
  const totals = new Map<string, SweepCategoryTotal & { d: Decimal }>();
  const sev: Record<Severity, { count: number; d: Decimal }> = { material: { count: 0, d: ZERO }, watch: { count: 0, d: ZERO }, info: { count: 0, d: ZERO } };
  for (const x of kept) {
    const t = totals.get(x.category) ?? { category: x.category, count: 0, material: 0, watch: 0, info: 0, usd: "0.00", d: ZERO };
    t.count++;
    t[x.severity]++;
    t.d = t.d.add(x.usdDec);
    totals.set(x.category, t);
    sev[x.severity].count++;
    sev[x.severity].d = sev[x.severity].d.add(x.usdDec);
  }
  const totalRows = [...totals.values()].map(({ d, ...t }) => ({ ...t, usd: money(d) })).sort((a, c) => c.material - a.material || D(c.usd).compare(a.usd));
  const usdTotal = money([...totals.values()].reduce((a, t) => a.add(t.d), ZERO));
  if (kept.length > limit) flags.push(`showing_top_${limit}_of_${kept.length}`);
  for (const src of full.sources) if (src.status === "error") flags.push(`source_failed:${src.name}: ${src.note}`);
  const evidence = [...new Set(exceptions.flatMap((x) => x.evidenceIds))].map((id) => full.evidence.get(id)).filter((e): e is EvidenceRef => !!e);
  const definition = "Every generic screen run once as of the date and merged into one exception register; severity by SWEEP_POLICY (USD bands and rules), ranked by severity then USD at stake. USD at stake is per exception and overlaps across categories (a loan balance can appear in covenant, loan and document exceptions), so category totals are not additive.";
  return {
    asOf: access.asOf,
    scope: { properties: scoped ? scoped.size : "all", asset_manager: args.asset_manager ?? null, fund: args.fund ?? null, role: access.role },
    count: kept.length,
    exceptions,
    totals: totalRows,
    bySeverity: { material: { count: sev.material.count, usd: money(sev.material.d) }, watch: { count: sev.watch.count, usd: money(sev.watch.d) }, info: { count: sev.info.count, usd: money(sev.info.d) } },
    usdTotal,
    sources: full.sources,
    flags,
    policy: { ...SWEEP_POLICY, bindingDocTypes: String(SWEEP_POLICY.bindingDocTypes) },
    trace: {
      id: `sweep:${access.asOf}`,
      label: `Exception sweep: ${kept.length} exceptions (${sev.material.count} material)`,
      formula: "per category: count and Σ USD at stake of its exceptions; ranked severity, then USD",
      definition,
      period: `as of ${access.asOf}`,
      inputs: totalRows.map((t) => ({ label: `${t.category}: ${t.count} (${t.material} material, ${t.watch} watch, ${t.info} info)`, value: t.usd, unit: "USD" as const, evidenceIds: [] })),
      result: String(kept.length),
      unit: "count",
      excluded: kept.length > limit ? [{ label: `${kept.length - limit} lower-ranked exceptions`, reason: "below the row limit; included in totals" }] : [],
    },
    evidence,
    elapsedMs: Math.round(performance.now() - started),
    cached: !fresh,
  };
}

export type { Full as SweepRegister };

/** Fill the sweep cache for the store's as-of (called by precompute after the screens). */
export function warmSweep(store: Store): void {
  cachedSweep(store, store.asOf, () => computeSweep(store, store.asOf));
}
