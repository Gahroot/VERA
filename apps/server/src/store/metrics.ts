/**
 * Governed metrics over the canonical store, computed with the exact decimal
 * engine (never JS floats for money). Each result carries a CalcTrace
 * (inputs with evidence, formula, definition, period, exclusions) and flags.
 */
import type { CalcTrace, EvidenceRef } from "@vera/investigation";
import type { Decimal } from "@vera/metric-engine";
import { money, toDec } from "./decimal.js";
import type { Access, Store } from "./index.js";
import { periodEnd } from "./loader.js";
import { recoveryPoolMetric } from "./forensics.js";

export const METRIC_DEFINITIONS = [
  { metric: "noi", definition: "Accrual NOI = Σ revenue accounts in NOI (credit − debit) − Σ operating-expense accounts in NOI (debit − credit), from GL lines joined to chart_of_accounts.in_noi = 'Y'.", params: "properties, window (month | t3 | t3_annualized | t12 | ytd), end_month, same_store" },
  { metric: "cash_noi", definition: "Cash NOI = accrual NOI − increase in tenant receivables (GL receivable accounts) + increase in prepaid rent, excluding noncash revenue (straight-line) accounts when the chart flags them.", params: "as noi" },
  { metric: "dscr", definition: "Per loan, per the executed loan document's DSCR definition (NOI window/basis, debt service basis, threshold). Debt service = interest posted to GL for the loan over the same window (+ principal when the contract says P&I). Missing definition → default T12 accrual NOI / T12 GL interest, FLAGGED.", params: "loan_id, end_month" },
  { metric: "debt_yield", definition: "NOI (contract window, default T12) ÷ loan balance (accounting recorded balance, else tracker), as %. Missing contract definition → default FLAGGED.", params: "loan_id, end_month" },
  { metric: "ltv", definition: "Loan balance ÷ latest valuation of the collateral at or before as_of, as %. No valuation → unavailable (never assumed).", params: "loan_id" },
  { metric: "occupancy", definition: "Physical = occupied area ÷ total rent-roll area (sf). Economic = in-place annual base rent ÷ (in-place + vacant area × market rent psf); unavailable without market rent. Rent totals: monthly base, recoveries (separate), annual = 12 × monthly.", params: "properties, month" },
  { metric: "aging", definition: "AR aging at the latest report ≤ as_of: per tenant, positive buckets are owed, negative buckets are credits (never netted). Overdue ≥ N days = Σ positive buckets at or beyond N.", params: "properties, min_days_past_due (0|31|61|91)" },
  { metric: "noi_bridge", definition: "NOI change between two windows decomposed by account (revenue up = +, expense up = −); components sum exactly to the change.", params: "properties, window, end_month, compare_end_month" },
  { metric: "covenant_test", definition: "Every loan (or the loans given) tested at one test date on each of its own executed covenant definitions (DSCR, debt yield, LTV: NOI window and basis, reserves, debt-service basis, threshold). Status: breach (fails the threshold), near (passes within near_pct of it), pass. Cushion = value − threshold (threshold − value for LTV) and as % of the threshold. Each DSCR/debt yield also shows the generic T12 value, to expose where the contract definition differs. Counts: loans tested, in breach, near.", params: "loans (default all), end_month (test month; default latest closed quarter-end), near_pct (default 10), metrics (default dscr, debt_yield, ltv)" },
  { metric: "property_screen", definition: "One standard signal panel per property: accrual NOI T3 ending end_month vs the same T3 a year earlier (and annualized ×4, change $ and %); AR 61+ days (Σ positive 61–90 and 91+ buckets) at the latest aging report ≤ as_of vs the latest report at least a quarter earlier; share of in-place monthly base rent on occupied leases expiring within 12 and 24 months of as_of (latest rent roll ≤ as_of); physical occupancy; the worst covenant status of the loans it secures (covenant_test at its test date); the next loan maturity and loans maturing within maturity_months (executed documents govern the date); and the exception sweep's count, material count and USD for the property (excluding its own property_signals). Filter or rank the rows with calc or SQL; nothing is pre-judged.", params: "properties (default all), end_month (NOI; default latest closed month), include_covenants (default true), maturity_months (default 12), include_exceptions (default true)" },
  { metric: "recovery_pool", definition: "Recoverable pool = eligible expenses − exclusions, capped, grossed up, × tenant pro-rata share (needs recovery pool exports).", params: "property, year" },
  { metric: "debt_maturity_window", definition: "Loans outstanding at as_of (not paid off: no payoff on or before as_of in the register or an executed payoff letter) whose maturity falls after as_of and within N months. Maturity per the latest executed loan document known at as_of (originals, extensions, modifications; unsigned drafts never count), else the register (flagged). Principal = accounting recorded balance at the latest month ≤ as_of, else the register balance. Already-matured unpaid loans are listed separately.", params: "months (default 12), properties, loans" },
  { metric: "portfolio_ar", definition: "AR at the latest aging report ≤ as_of, by bucket (0–30, 31–60, 61–90, 91+) and property: gross receivables = Σ positive buckets; tenant credits = Σ negative buckets, reported separately and never netted; net = gross + credits (shown for reference only). Portfolio totals and per-property rows.", params: "properties" },
  { metric: "aging_change", definition: "AR aging per tenant and property at two report dates (each snapped to the latest aging report on or before it): buckets 0–30, 31–60, 61–90, 91+ at both, and the change. Positive buckets are owed, negative are credits (never netted). Totals by bucket (gross owed) at both dates and the change; rows ranked by growth in the oldest bucket.", params: "from_date (default the latest report a quarter before to_date), to_date (default latest report ≤ as_of), properties, limit" },
  { metric: "same_store_noi", definition: "Accrual NOI over two T12 windows (default: T12 ending the last closed month vs the T12 ending 12 months earlier) on the same-store set: properties visible to the role, owned for the whole of both windows (acquired on or before the first month of the earlier window, not disposed before the end of the later one) and with GL in every month of both windows. Both totals, the change ($ and %), and per-property rows; excluded properties listed with the reason.", params: "end_month, compare_end_month, properties" },
  { metric: "total_basis", definition: "Book basis from the basis ledger as of a date: Σ ledger amounts (acquisition allocations, capital projects, tenant improvements, fees, disposals) effective and recorded on or before as_of, by property and category. The total covers properties held at as_of; properties disposed by as_of are listed separately (flagged when the ledger shows no disposal entry).", params: "properties" },
] as const;

export type MetricName = (typeof METRIC_DEFINITIONS)[number]["metric"];

export interface MetricArgs {
  metric: MetricName;
  properties?: string[] | undefined;
  loan_id?: string | undefined;
  window?: "month" | "t3" | "t3_annualized" | "t6_annualized" | "t12" | "ytd" | undefined;
  end_month?: string | undefined;
  compare_end_month?: string | undefined;
  month?: string | undefined;
  min_days_past_due?: number | undefined;
  same_store?: boolean | undefined;
  /** covenant_test: loans to test (default all with executed covenants). */
  loans?: string[] | undefined;
  /** covenant_test: "near" band, % of the threshold (default 10). */
  near_pct?: number | undefined;
  /** covenant_test: which covenants (default dscr, debt_yield, ltv). */
  metrics?: ("dscr" | "debt_yield" | "ltv")[] | undefined;
  /** property_screen: add each property's worst covenant status (default true). */
  include_covenants?: boolean | undefined;
  /** property_screen signal thresholds: NOI T3 decline % (default 5), AR 61+ floor $ (default 25000, and rising), rent expiring in 12 months % (default 10). */
  noi_decline_pct?: number | undefined;
  ar61_min?: number | undefined;
  expiring_pct?: number | undefined;
  /** aging_change: the two dates (each snapped to the latest aging report on or before it). */
  from_date?: string | undefined;
  to_date?: string | undefined;
  /** aging_change: rows returned (default 200; totals cover all). */
  limit?: number | undefined;
  /** debt_maturity_window: months ahead of as_of (default 12). */
  months?: number | undefined;
  /** property_screen: months ahead a loan maturity counts as a signal (default 12). */
  maturity_months?: number | undefined;
  /** property_screen: attach the exception sweep's per-property counts (default true; needs sweep.ts loaded). */
  include_exceptions?: boolean | undefined;
}

export interface MetricRow {
  key: string;
  values: Record<string, string | null>;
  flags: string[];
  evidenceIds: string[];
}

export interface MetricResult {
  metric: MetricName;
  value: string | null;
  unit: CalcTrace["unit"];
  period: string;
  asOf: string;
  definition: string;
  definitionSource: "contract" | "default" | "governed";
  flags: string[];
  rows: MetricRow[];
  trace: CalcTrace;
  evidence: EvidenceRef[];
  withheld: string[];
  /** The value before display rounding (debt metrics), for exact covenant comparisons. */
  exact?: string;
}

type Row = Record<string, unknown>;
const ZERO = toDec("0")!;
const D = (v: unknown): Decimal => toDec(v) ?? ZERO;

export function monthsEnding(end: string, n: number): string[] {
  const [y, m] = end.split("-").map(Number);
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y!, m! - 1 - i, 1));
    out.push(d.toISOString().slice(0, 7));
  }
  return out;
}

class Ctx {
  ev = new Map<string, EvidenceRef>();
  private debtLineCache = new Map<string, Row[]>();
  /** Many loans in one call (covenant_test): read debt-service lines once per window. */
  batch = false;
  /**
   * GL lines on interest and liability accounts in `months` (one scan, cached per call), for
   * finding a loan's debt service by its id in the reference or description.
   */
  debtLines(months: string[]): Row[] {
    const key = months.join(",");
    let rows = this.debtLineCache.get(key);
    if (!rows) {
      // accounts first (the chart is small), then GL lines on them: joining the GL view to the chart
      // inside SQLite rescans the view per chart row (seconds on v2)
      const accts = this.q(`SELECT CAST(coa.account AS TEXT) AS a, coa.category AS cat, coa.account_name AS name FROM chart_of_accounts coa WHERE (lower(coa.category) LIKE '%interest%' OR lower(coa.account_name) LIKE '%interest%' OR (lower(coa.category) LIKE '%liab%' AND (lower(coa.account_name) LIKE '%note%' OR lower(coa.account_name) LIKE '%mortgage%' OR lower(coa.account_name) LIKE '%loan%' OR lower(coa.account_name) LIKE '%debt%')))`);
      const byAcct = new Map(accts.map((a) => [String(a.a), a]));
      rows = !accts.length
        ? []
        : this.q(`SELECT g._lid, g.period, g.reference AS ref, g.description AS descr, g.debit, g.credit, CAST(g.account AS TEXT) AS a FROM gl g WHERE g.period IN ${inList(months)} AND CAST(g.account AS TEXT) IN ${inList(accts.map((a) => String(a.a)))}`, ...months, ...accts.map((a) => String(a.a))).map((r) => ({ ...r, cat: byAcct.get(String(r.a))?.cat ?? null, name: byAcct.get(String(r.a))?.name ?? null }));
      this.debtLineCache.set(key, rows);
    }
    return rows;
  }
  private noiLineCache = new Map<string, Map<string, Row[]>>();
  /** Batch mode: GL lines of every property in `months` with their chart fields, read once and grouped by property. */
  noiLines(months: string[]): Map<string, Row[]> {
    const key = months.join(",");
    let byProp = this.noiLineCache.get(key);
    if (!byProp) {
      const coa = new Map(this.q("SELECT CAST(account AS TEXT) AS a, account_name AS name, category AS cat, in_noi, noncash FROM chart_of_accounts").map((r) => [String(r.a), r]));
      byProp = new Map();
      for (const r of this.q(`SELECT g._lid, g.property_code AS p, g.period, g.account, g.debit, g.credit FROM gl g WHERE g.period IN ${inList(months)}`, ...months)) {
        const a = coa.get(String(r.account));
        if (!a) continue;
        const row = { ...r, name: a.name, cat: a.cat, in_noi: a.in_noi, noncash: a.noncash };
        const k = String(r.p);
        const list = byProp.get(k);
        if (list) list.push(row);
        else byProp.set(k, [row]);
      }
      this.noiLineCache.set(key, byProp);
    }
    return byProp;
  }
  constructor(
    readonly store: Store,
    readonly access: Access,
  ) {}
  q(sql: string, ...params: (string | number | null)[]): Row[] {
    return this.store.withCtx(this.store.authCtx(this.access), () => this.store.db.prepare(sql).all(...params) as Row[]);
  }
  /** Same query resolved globally (as_of only) — to detect withheld inputs. */
  qAll(sql: string, ...params: (string | number | null)[]): Row[] {
    return this.store.withCtx(this.store.resolveCtx(this.access), () => this.store.db.prepare(sql).all(...params) as Row[]);
  }
  cite(lids: number[], max = 25): string[] {
    const ids: string[] = [];
    for (const lid of lids.slice(0, max)) {
      const e = this.store.evidence(lid);
      if (e) {
        this.ev.set(e.id, e);
        ids.push(e.id);
      }
    }
    return ids;
  }
  has(view: string): boolean {
    const v = this.store.views.get(view);
    return !!v && !v.source.startsWith("NOT");
  }
}

const inList = (xs: string[]) => `(${xs.map(() => "?").join(",")})`;

function latestMonth(c: Ctx): string {
  if (c.has("close_status")) {
    const r = c.qAll("SELECT period, sum(status_at_as_of = 'closed') AS closed, count(*) AS n FROM close_status GROUP BY period ORDER BY period DESC");
    const best = Math.max(0, ...r.map((x) => Number(x.closed)));
    const hit = r.find((x) => Number(x.closed) >= 0.9 * best && best > 0);
    if (hit) return String(hit.period);
  }
  const r = c.qAll("SELECT max(period) AS p FROM gl");
  return String(r[0]?.p ?? c.access.asOf.slice(0, 7));
}

function windowMonths(win: string, end: string): { months: string[]; factor: Decimal; label: string } {
  switch (win) {
    case "month":
      return { months: [end], factor: D("1"), label: end };
    case "t3":
      return { months: monthsEnding(end, 3), factor: D("1"), label: `T3 ending ${end}` };
    case "t3_annualized":
      return { months: monthsEnding(end, 3), factor: D("4"), label: `T3 annualized (×4) ending ${end}` };
    case "t6_annualized":
      return { months: monthsEnding(end, 6), factor: D("2"), label: `T6 annualized (×2) ending ${end}` };
    case "ytd": {
      const n = Number(end.slice(5, 7));
      return { months: monthsEnding(end, n), factor: D("1"), label: `YTD ${end.slice(0, 4)} through ${end}` };
    }
    default:
      return { months: monthsEnding(end, 12), factor: D("1"), label: `T12 ending ${end}` };
  }
}

function allProperties(c: Ctx): string[] {
  return c.q("SELECT property_code FROM properties ORDER BY property_code").map((r) => String(r.property_code));
}

interface NoiCalc {
  byProp: Map<string, { revenue: Decimal; opex: Decimal; noi: Decimal | null; months: Set<string>; lids: number[]; byAccount: Map<string, { name: string; kind: "revenue" | "opex"; amount: Decimal }>; arDelta: Decimal; prepaidDelta: Decimal; noncash: Decimal }>;
  missing: Map<string, string[]>;
}

function noiCalc(c: Ctx, props: string[], months: string[], withCash = false): NoiCalc {
  const byProp: NoiCalc["byProp"] = new Map();
  for (const p of props) byProp.set(p, { revenue: ZERO, opex: ZERO, noi: null, months: new Set(), lids: [], byAccount: new Map(), arDelta: ZERO, prepaidDelta: ZERO, noncash: ZERO });
  if (!props.length) return { byProp, missing: new Map() };
  const rows = c.batch
    ? props.flatMap((p) => c.noiLines(months).get(p) ?? [])
    : c.q(
        `SELECT g._lid, g.property_code AS p, g.period, g.account, g.debit, g.credit, coa.account_name AS name, coa.category AS cat, coa.in_noi AS in_noi, coa.noncash AS noncash FROM gl g JOIN chart_of_accounts coa ON CAST(coa.account AS TEXT) = CAST(g.account AS TEXT) WHERE g.property_code IN ${inList(props)} AND g.period IN ${inList(months)}`,
        ...props,
        ...months,
      );
  for (const r of rows) {
    const e = byProp.get(String(r.p));
    if (!e) continue;
    e.months.add(String(r.period));
    const cat = String(r.cat ?? "");
    const name = String(r.name ?? "");
    const dr = D(r.debit).subtract(D(r.credit));
    if (withCash) {
      if (/asset/i.test(cat) && /receivable/i.test(name) && !/straight|intercompany/i.test(name)) e.arDelta = e.arDelta.add(dr);
      if (/liab/i.test(cat) && /prepaid rent|unearned|deferred rent|advance rent|unapplied cash/i.test(name)) e.prepaidDelta = e.prepaidDelta.subtract(dr);
    }
    if (String(r.in_noi ?? "").toUpperCase() !== "Y") continue;
    e.lids.push(Number(r._lid));
    const acct = String(r.account);
    if (/revenue|income/i.test(cat) && !/expense/i.test(cat)) {
      const amt = dr.negate();
      e.revenue = e.revenue.add(amt);
      if (String(r.noncash ?? "").toUpperCase() === "Y" || /straight|non-?cash/i.test(`${name} ${cat}`)) e.noncash = e.noncash.add(amt);
      const a = e.byAccount.get(acct) ?? { name, kind: "revenue" as const, amount: ZERO };
      a.amount = a.amount.add(amt);
      e.byAccount.set(acct, a);
    } else {
      e.opex = e.opex.add(dr);
      const a = e.byAccount.get(acct) ?? { name, kind: "opex" as const, amount: ZERO };
      a.amount = a.amount.add(dr);
      e.byAccount.set(acct, a);
    }
  }
  const missing = new Map<string, string[]>();
  for (const [p, e] of byProp) {
    // a month whose period end is after as_of is not complete yet: treat as missing, never as a full month
    const miss = months.filter((m) => !e.months.has(m) || periodEnd(m) > c.access.asOf);
    if (miss.length) missing.set(p, miss);
    else e.noi = e.revenue.subtract(e.opex);
  }
  return { byProp, missing };
}

function closeFlags(c: Ctx, props: string[], months: string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!c.has("close_status") || !props.length) return out;
  for (const r of c.q(`SELECT property_code AS p, period FROM close_status WHERE status_at_as_of = 'open' AND property_code IN ${inList(props)} AND period IN ${inList(months)}`, ...props, ...months)) {
    const k = String(r.p);
    out.set(k, [...(out.get(k) ?? []), String(r.period)]);
  }
  return out;
}

function resolveProps(c: Ctx, wanted: string[] | undefined): { props: string[]; withheld: string[]; unknown: string[] } {
  const visible = new Set(allProperties(c));
  const global = new Set(c.qAll("SELECT property_code FROM properties").map((r) => String(r.property_code)));
  if (!wanted?.length) return { props: [...visible], withheld: [...global].filter((p) => !visible.has(p)), unknown: [] };
  return { props: wanted.filter((p) => visible.has(p)), withheld: wanted.filter((p) => global.has(p) && !visible.has(p)), unknown: wanted.filter((p) => !global.has(p)) };
}

function result(c: Ctx, r: Omit<MetricResult, "evidence" | "asOf">): MetricResult {
  return { ...r, asOf: c.access.asOf, evidence: [...c.ev.values()] };
}

/* ------------------------------------------------------------------ NOI */

function noiMetric(c: Ctx, args: MetricArgs, cash: boolean): MetricResult {
  const end = args.end_month ?? latestMonth(c);
  const w = windowMonths(args.window ?? "t12", end);
  const { props: req, withheld, unknown } = resolveProps(c, args.properties);
  let props = req;
  const excluded: CalcTrace["excluded"] = [];
  const flags: string[] = [];
  if (withheld.length) flags.push(`withheld_properties:${withheld.length}`);
  if (unknown.length) flags.push(`property_not_resolved:${unknown.join(",")}`);
  if (args.same_store) {
    const prior = windowMonths(args.window ?? "t12", `${Number(end.slice(0, 4)) - 1}${end.slice(4)}`);
    const pc = noiCalc(c, props, prior.months);
    const keep = props.filter((p) => !pc.missing.has(p));
    for (const p of props.filter((x) => !keep.includes(x))) excluded.push({ label: p, reason: `not same-store: prior-year window ${prior.label} incomplete (${pc.missing.get(p)!.length} months missing)` });
    props = keep;
    flags.push(`same_store_set:${keep.length}`);
  }
  const calc = noiCalc(c, props, w.months, cash);
  const open = closeFlags(c, props, w.months);
  let total = ZERO;
  const inputs: CalcTrace["inputs"] = [];
  const rows: MetricRow[] = [];
  for (const [p, e] of calc.byProp) {
    const ev = c.cite(e.lids, 5);
    const f: string[] = [];
    if (calc.missing.has(p)) f.push(`missing_months:${calc.missing.get(p)!.join(",")}`);
    if (open.has(p)) f.push(`open_period:${open.get(p)!.join(",")}`);
    let v: Decimal | null = e.noi === null ? null : e.noi.multiply(w.factor);
    if (v !== null && cash) v = e.noi!.subtract(e.noncash).subtract(e.arDelta).add(e.prepaidDelta).multiply(w.factor);
    rows.push({ key: p, values: { revenue: money(e.revenue.multiply(w.factor)), operating_expenses: money(e.opex.multiply(w.factor)), noi: v === null ? null : money(v), ...(cash ? { receivable_increase: money(e.arDelta), prepaid_rent_increase: money(e.prepaidDelta), noncash_revenue: money(e.noncash) } : {}), gl_lines: String(e.lids.length) }, flags: f, evidenceIds: ev });
    if (v === null) {
      excluded.push({ label: p, reason: `incomplete window: ${f.join("; ")}` });
      continue;
    }
    total = total.add(v);
    inputs.push({ label: `${p} ${cash ? "cash " : ""}NOI (${e.lids.length} GL lines)`, value: money(v), unit: "USD", evidenceIds: ev });
  }
  if (excluded.some((x) => /incomplete/.test(x.reason))) flags.push("partial_total");
  if (open.size) flags.push("includes_open_periods");
  const def = METRIC_DEFINITIONS.find((d) => d.metric === (cash ? "cash_noi" : "noi"))!.definition;
  return result(c, {
    metric: cash ? "cash_noi" : "noi",
    value: inputs.length ? money(total) : null,
    unit: "USD",
    period: w.label,
    definition: def,
    definitionSource: "governed",
    flags,
    rows,
    withheld,
    trace: { id: `metric:${cash ? "cash_noi" : "noi"}:${end}`, label: `${cash ? "Cash" : "Accrual"} NOI, ${w.label}`, formula: cash ? "Σ property (accrual NOI − noncash revenue − Δ receivables + Δ prepaid rent)" + (w.factor.equals("1") ? "" : " × 4") : "Σ property (revenue − operating expenses)" + (w.factor.equals("1") ? "" : " × 4"), definition: def, period: w.label, inputs, result: inputs.length ? money(total) : "unavailable", unit: "USD", excluded },
  });
}

/* ------------------------------------------------------------ debt metrics */

interface LoanDef {
  source: "contract" | "default";
  noi_window: string;
  noi_basis: string;
  debt_service_basis: string;
  debt_service_window: string;
  reserve_psf: string | null;
  constant_rate: string | null;
  amortization_years: string | null;
  threshold: string | null;
  doc: string | null;
  clause: string | null;
  lid: number | null;
}

function loanDefinition(c: Ctx, loan: string, metric: "dscr" | "debt_yield" | "ltv", flags: string[], generic = false): LoanDef {
  if (generic) return { source: "default", noi_window: "t12", noi_basis: "accrual", debt_service_basis: "interest_only", debt_service_window: "same", reserve_psf: null, constant_rate: null, amortization_years: null, threshold: null, doc: null, clause: null, lid: null };
  const r = c.q("SELECT _lid, threshold, noi_window, noi_basis, reserves, reserve_psf, debt_service_basis, debt_service_window, constant_rate, amortization_years, doc_id, clause_ref FROM covenant_definitions WHERE loan_id = ? AND metric = ? AND executed = 1 AND (effective_date IS NULL OR effective_date <= vera_asof()) ORDER BY effective_date DESC LIMIT 1", loan, metric)[0];
  const unsigned = c.q("SELECT doc_id FROM covenant_definitions WHERE loan_id = ? AND metric = ? AND executed = 0", loan, metric);
  if (unsigned.length) flags.push(`unexecuted_definition_ignored:${unsigned.map((u) => u.doc_id).join(",")}`);
  if (!r) {
    flags.push(`default_definition:${metric}`);
    return { source: "default", noi_window: "t12", noi_basis: "accrual", debt_service_basis: "interest_only", debt_service_window: "same", reserve_psf: null, constant_rate: null, amortization_years: null, threshold: null, doc: null, clause: null, lid: null };
  }
  if (!r.noi_window) flags.push("noi_window_not_stated:default_t12");
  if (metric === "dscr" && !r.debt_service_basis) flags.push("debt_service_basis_not_stated:default_interest_posted");
  if (r.reserves === "net_of_reserves" && !r.reserve_psf) flags.push("reserve_deduction_amount_not_parsed");
  return { source: "contract", noi_window: String(r.noi_window ?? "t12"), noi_basis: String(r.noi_basis ?? "accrual"), debt_service_basis: String(r.debt_service_basis ?? "interest_only"), debt_service_window: String(r.debt_service_window ?? "same"), reserve_psf: r.reserves === "net_of_reserves" && r.reserve_psf ? String(r.reserve_psf) : null, constant_rate: r.constant_rate === null ? null : String(r.constant_rate), amortization_years: r.amortization_years === null ? null : String(r.amortization_years), threshold: r.threshold === null ? null : String(r.threshold), doc: String(r.doc_id), clause: r.clause_ref === null ? null : String(r.clause_ref), lid: Number(r._lid) };
}

function collateral(c: Ctx, loan: string, flags: string[]): { props: string[]; lids: number[] } {
  const rows = c.q("SELECT _lid, property_code, source FROM loan_collateral WHERE loan_id = ?", loan);
  const all = c.qAll("SELECT property_code FROM loan_collateral WHERE loan_id = ?", loan);
  if (all.length > rows.length) flags.push(`collateral_withheld:${all.length - rows.length}`);
  const tracker = rows.filter((r) => String(r.source).startsWith("tracker"));
  const use = tracker.length ? tracker : rows;
  const known = new Set(c.qAll("SELECT property_code FROM properties").map((r) => String(r.property_code)));
  const props: string[] = [];
  for (const r of use) {
    const p = String(r.property_code);
    if (!known.has(p)) flags.push(`collateral_code_not_found:${p}`);
    else if (!props.includes(p)) props.push(p);
  }
  const acc = new Set(rows.filter((r) => String(r.source).startsWith("accounting")).map((r) => String(r.property_code)));
  if (tracker.length && acc.size && [...acc].sort().join() !== props.slice().sort().join()) flags.push(`collateral_sources_disagree:tracker=${props.join("+")};accounting=${[...acc].join("+")}`);
  return { props, lids: use.map((r) => Number(r._lid)) };
}

function loanBalance(c: Ctx, loan: string, end: string): { value: Decimal | null; source: string; lids: number[] } {
  const acc = c.q("SELECT _lid, month, balance FROM loans_recorded WHERE loan_id = ? AND month <= ? ORDER BY month DESC", loan, end);
  if (acc.length) {
    const m = acc[0]!.month;
    const same = acc.filter((r) => r.month === m);
    return { value: same.reduce((s, r) => s.add(D(r.balance)), ZERO), source: `accounting loans_recorded ${m}`, lids: same.map((r) => Number(r._lid)) };
  }
  const t = c.q("SELECT _lid, current_balance FROM loans WHERE loan_id = ?", loan)[0];
  if (t && t.current_balance) return { value: D(t.current_balance), source: "tracker loan master", lids: [Number(t._lid)] };
  return { value: null, source: "none", lids: [] };
}

function debtMetric(c: Ctx, args: MetricArgs, generic = false): MetricResult {
  const metric = args.metric as "dscr" | "debt_yield" | "ltv";
  const loan = String(args.loan_id ?? "");
  const flags: string[] = [];
  const excluded: CalcTrace["excluded"] = [];
  const end = args.end_month ?? latestMonth(c);
  const known = c.q("SELECT _lid FROM loans WHERE loan_id = ?", loan).length + c.q("SELECT _lid FROM loan_collateral WHERE loan_id = ?", loan).length;
  if (!loan || !known) {
    const hidden = loan ? c.qAll("SELECT 1 FROM loan_collateral WHERE loan_id = ?", loan).length : 0;
    return result(c, { metric, value: null, unit: metric === "dscr" ? "ratio" : "pct", period: end, definition: "", definitionSource: "default", flags: [hidden ? "loan_withheld" : "loan_not_resolved"], rows: [], withheld: hidden ? [loan] : [], trace: { id: `metric:${metric}:${loan}`, label: `${metric} ${loan}`, formula: "", definition: "", period: end, inputs: [], result: "unavailable", unit: "ratio", excluded: [] } });
  }
  const def = loanDefinition(c, loan, metric, flags, generic);
  const defEv = def.lid ? c.cite([def.lid]) : [];
  const coll = collateral(c, loan, flags);
  const collEv = c.cite(coll.lids);
  const w = windowMonths(["t3_annualized", "t6_annualized", "t3"].includes(def.noi_window) ? def.noi_window : "t12", end);
  const noi = noiCalc(c, coll.props, w.months, def.noi_basis === "cash");
  let noiTotal: Decimal | null = ZERO;
  const inputs: CalcTrace["inputs"] = [];
  const rows: MetricRow[] = [];
  for (const [p, e] of noi.byProp) {
    const ev = c.cite(e.lids, 5);
    let v = e.noi;
    if (v !== null && def.noi_basis === "cash") v = v.subtract(e.noncash).subtract(e.arDelta).add(e.prepaidDelta);
    rows.push({ key: p, values: { noi: v === null ? null : money(v.multiply(w.factor)) }, flags: noi.missing.has(p) ? [`missing_months:${noi.missing.get(p)!.join(",")}`] : [], evidenceIds: ev });
    if (v === null) {
      noiTotal = null;
      excluded.push({ label: p, reason: "NOI window incomplete: metric unavailable (missing is not zero)" });
    } else if (noiTotal) noiTotal = noiTotal.add(v);
    if (v !== null) inputs.push({ label: `${p} ${def.noi_basis} NOI ${w.label}`, value: money(v.multiply(w.factor)), unit: "USD", evidenceIds: ev });
  }
  if (!coll.props.length) noiTotal = null;
  let noiAnn = noiTotal?.multiply(w.factor) ?? null;
  if (noiAnn && def.reserve_psf && metric !== "ltv") {
    const rsf = c.q(`SELECT _lid, property_code, rsf FROM properties WHERE property_code IN ${inList(coll.props)}`, ...coll.props);
    const area = rsf.reduce((t, r) => t.add(D(r.rsf)), ZERO);
    if (rsf.length < coll.props.length || area.isZero()) {
      flags.push("reserve_rsf_missing");
      noiAnn = null;
    } else {
      const reserve = area.multiply(def.reserve_psf);
      noiAnn = noiAnn.subtract(reserve);
      inputs.push({ label: `Replacement reserve ${def.reserve_psf} $/RSF/yr × ${area.toString()} RSF (deducted per contract)`, value: money(reserve.negate()), unit: "USD", evidenceIds: c.cite(rsf.map((r) => Number(r._lid))) });
    }
  }
  let value: Decimal | null = null;
  /** Annual debt service behind a DSCR (reported for scenario tools). */
  let dsOut: Decimal | null = null;
  let formula = "";
  let unit: CalcTrace["unit"] = "pct";
  if (metric === "dscr" && def.debt_service_basis === "constant") {
    unit = "ratio";
    const bal = loanBalance(c, loan, end);
    const rate = def.constant_rate;
    const years = def.amortization_years;
    inputs.push({ label: `${loan} outstanding principal (${bal.source})`, value: bal.value === null ? "unavailable" : money(bal.value), unit: "USD", evidenceIds: c.cite(bal.lids) });
    if (!rate || !years) flags.push("constant_debt_service_terms_not_parsed");
    if (bal.value && rate && years) {
      const ds = constantAnnualDebtService(bal.value, rate, Number(years));
      dsOut = ds;
      inputs.push({ label: `Debt service (constant ${rate}% / ${years}-yr amortization on outstanding principal, annual)`, value: money(ds), unit: "USD", evidenceIds: [] });
      if (noiAnn && !ds.isZero()) value = noiAnn.divide(ds, { scale: 12 });
    }
    formula = `DSCR = ${def.noi_basis} NOI (${w.label}${def.reserve_psf ? `, less reserves ${def.reserve_psf} $/RSF` : ""}) ÷ constant debt service (${rate}% , ${years}-yr amortization on outstanding principal)`;
  } else if (metric === "dscr") {
    unit = "ratio";
    // debt service window per contract: "t12" = trailing twelve months even when NOI is annualized from T3/T6
    const dsw = def.debt_service_window === "t12" ? windowMonths("t12", end) : w;
    const needle = loan.toLowerCase();
    const like = `%${loan}%`;
    const ds = c.batch
      ? c.debtLines(dsw.months).filter((r) => String(r.ref ?? "").toLowerCase().includes(needle) || String(r.descr ?? "").toLowerCase().includes(needle))
      : c.q(`SELECT g._lid, g.period, g.debit, g.credit, coa.category AS cat, coa.account_name AS name FROM gl g JOIN chart_of_accounts coa ON CAST(coa.account AS TEXT) = CAST(g.account AS TEXT) WHERE g.period IN ${inList(dsw.months)} AND (g.reference LIKE ? OR g.description LIKE ?)`, ...dsw.months, like, like);
    const intRows = ds.filter((r) => /interest/i.test(`${r.cat} ${r.name}`));
    const prinRows = ds.filter((r) => /liab/i.test(String(r.cat)) && /note|mortgage|loan|debt/i.test(String(r.name)) && D(r.debit).compare(ZERO) > 0);
    let dsv = intRows.reduce((s, r) => s.add(D(r.debit).subtract(D(r.credit))), ZERO);
    const intMonths = new Set(ds.map((r) => String(r.period)));
    const dsEv = c.cite(intRows.map((r) => Number(r._lid)), 12);
    inputs.push({ label: `${loan} interest posted ${dsw.label} (${intRows.length} GL lines)`, value: money(dsv.multiply(dsw.factor)), unit: "USD", evidenceIds: dsEv });
    if (def.debt_service_basis === "principal_and_interest") {
      const pr = prinRows.reduce((s, r) => s.add(D(r.debit)), ZERO);
      if (prinRows.length) {
        dsv = dsv.add(pr);
        inputs.push({ label: `${loan} principal paid ${dsw.label}`, value: money(pr.multiply(dsw.factor)), unit: "USD", evidenceIds: c.cite(prinRows.map((r) => Number(r._lid)), 12) });
      } else flags.push("principal_payments_not_found:interest_only_used");
    }
    if (!intRows.length) flags.push("debt_service_not_in_gl");
    const missingDs = dsw.months.filter((m) => !intMonths.has(m) || periodEnd(m) > c.access.asOf);
    if (missingDs.length && intRows.length) flags.push(`debt_service_missing_months:${missingDs.join(",")}`);
    const dsAnn = dsv.multiply(dsw.factor);
    dsOut = dsAnn;
    if (noiAnn && intRows.length && !dsAnn.isZero() && !missingDs.length) value = noiAnn.divide(dsAnn, { scale: 12 });
    formula = `DSCR = ${def.noi_basis} NOI (${w.label}, collateral ${coll.props.join("+")}${def.reserve_psf ? `, less reserves ${def.reserve_psf} $/RSF` : ""}) ÷ debt service (${def.debt_service_basis.replace(/_/g, " ")}, ${dsw.label})`;
  } else {
    const bal = loanBalance(c, loan, end);
    inputs.push({ label: `${loan} balance (${bal.source})`, value: bal.value === null ? "unavailable" : money(bal.value), unit: "USD", evidenceIds: c.cite(bal.lids) });
    if (bal.value === null) flags.push("balance_unavailable");
    if (metric === "debt_yield") {
      if (noiAnn && bal.value && !bal.value.isZero()) value = noiAnn.multiply("100").divide(bal.value, { scale: 12 });
      formula = `Debt yield = ${def.noi_basis} NOI (${w.label}) ÷ loan balance × 100`;
    } else {
      inputs.splice(0, inputs.length - 1);
      const vals = c.has("valuations") && coll.props.length ? c.q(`SELECT v._lid, v.property_code AS p, v.valuation_date AS d, v.value FROM valuations v WHERE v.property_code IN ${inList(coll.props)} AND v.valuation_date <= vera_asof() ORDER BY v.valuation_date DESC`, ...coll.props) : [];
      let total: Decimal | null = ZERO;
      for (const p of coll.props) {
        const v = vals.find((r) => r.p === p);
        if (!v) {
          total = null;
          excluded.push({ label: p, reason: "no valuation at or before as_of" });
          continue;
        }
        if (total) total = total.add(D(v.value));
        inputs.push({ label: `${p} valuation ${v.d}`, value: money(D(v.value)), unit: "USD", evidenceIds: c.cite([Number(v._lid)]) });
      }
      if (total === null || !coll.props.length) flags.push("valuation_unavailable");
      if (total && bal.value && !total.isZero()) value = bal.value.multiply("100").divide(total, { scale: 12 });
      formula = "LTV = loan balance ÷ Σ latest collateral valuations × 100";
    }
  }
  if (def.source === "default" && !generic) flags.push("definition_flag: no executed contractual definition found; stated default used");
  const shown = value === null ? null : value.toFixed(metric === "dscr" ? 2 : 2, "half-up");
  let status: string | null = null;
  if (value !== null && def.threshold) {
    const cmp = toDec(value.toFixed(6, "half-up"))!.compare(def.threshold);
    status = metric === "ltv" ? (cmp > 0 ? "breach" : "pass") : cmp < 0 ? "breach" : "pass";
    flags.push(`covenant_${status}:threshold ${def.threshold}${metric === "dscr" ? "x" : "%"}`);
  }
  rows.push({ key: loan, values: { value: shown, threshold: def.threshold, status, noi: noiAnn ? money(noiAnn) : null, ...(dsOut ? { debt_service: money(dsOut) } : {}), collateral: coll.props.join(","), definition_doc: def.doc, clause: def.clause }, flags: [], evidenceIds: [...defEv, ...collEv] });
  const definition = def.source === "contract" ? `Per ${loan} executed document ${def.doc} ${def.clause ?? ""}: NOI ${def.noi_window}, ${def.noi_basis} basis${def.reserve_psf ? `, less replacement reserve ${def.reserve_psf} $/RSF/yr` : ", no reserve deduction"}${metric === "dscr" ? `; debt service ${def.debt_service_basis.replace(/_/g, " ")}${def.debt_service_basis === "constant" ? ` (${def.constant_rate}%, ${def.amortization_years}-yr)` : def.debt_service_window === "t12" ? " over trailing 12 months" : ""}` : ""}.` : `DEFAULT (flagged): T12 accrual NOI; debt service = interest posted to GL. No executed contractual ${metric} definition found for ${loan}.`;
  if (defEv.length) inputs.unshift({ label: `Definition ${def.doc} ${def.clause ?? ""}`, value: def.threshold ?? "n/a", unit: metric === "dscr" ? "ratio" : "pct", evidenceIds: defEv });
  return result(c, { metric, value: shown, ...(value === null ? {} : { exact: value.toFixed(6, "half-up") }), unit, period: w.label, definition, definitionSource: def.source, flags, rows, withheld: [], trace: { id: `metric:${metric}:${loan}:${end}`, label: `${metric.toUpperCase()} ${loan}`, formula, definition, period: w.label, inputs, result: shown ?? "unavailable", unit, excluded } });
}

/** Annual P&I on `principal` at `ratePct` over `years` monthly amortization: 12 × P × i ÷ (1 − (1+i)^−n), exact decimals (scale 20). */
export function constantAnnualDebtService(principal: Decimal, ratePct: string, years: number): Decimal {
  const i = D(ratePct).divide("1200", { scale: 20 });
  const n = years * 12;
  let pow = D("1");
  const base = D("1").add(i);
  for (let k = 0; k < n; k++) pow = pow.multiply(base).round(20, "half-even");
  const factor = i.multiply(pow).divide(pow.subtract("1"), { scale: 20 });
  return principal.multiply(factor).multiply("12").round(2, "half-up");
}

/* ----------------------------------------------------- occupancy & aging */

function occupancyMetric(c: Ctx, args: MetricArgs): MetricResult {
  const { props, withheld } = resolveProps(c, args.properties);
  const month = args.month ?? args.end_month ?? String(c.q("SELECT max(month) AS m FROM rent_roll")[0]?.m ?? "");
  const flags: string[] = withheld.length ? [`withheld_properties:${withheld.length}`] : [];
  const rows: MetricRow[] = [];
  const inputs: CalcTrace["inputs"] = [];
  const excluded: CalcTrace["excluded"] = [];
  let occ = ZERO;
  let tot = ZERO;
  let base = ZERO;
  let rec = ZERO;
  let econDen: Decimal | null = ZERO;
  for (const p of props) {
    const m = c.q("SELECT max(month) AS m FROM rent_roll WHERE property_code = ? AND month <= ?", p, month)[0]?.m;
    if (!m) {
      excluded.push({ label: p, reason: `no rent roll at or before ${month}` });
      continue;
    }
    const rr = c.q("SELECT _lid, status, area_sf, monthly_base_rent, monthly_recoveries, market_rent_psf FROM rent_roll WHERE property_code = ? AND month = ?", p, String(m));
    let o = ZERO;
    let t = ZERO;
    let b = ZERO;
    let r2 = ZERO;
    let vacMkt: Decimal | null = ZERO;
    for (const r of rr) {
      const a = D(r.area_sf);
      t = t.add(a);
      if (/vacant/i.test(String(r.status ?? ""))) {
        const mk = toDec(r.market_rent_psf);
        vacMkt = vacMkt && mk ? vacMkt.add(a.multiply(mk)) : null;
      } else {
        o = o.add(a);
        b = b.add(D(r.monthly_base_rent));
        r2 = r2.add(D(r.monthly_recoveries));
      }
    }
    const ev = c.cite(rr.map((r) => Number(r._lid)), 8);
    const f = String(m) !== month ? [`stale_rent_roll:${m}`] : [];
    rows.push({ key: p, values: { month: String(m), occupied_sf: o.toString(), total_sf: t.toString(), physical_occupancy_pct: t.isZero() ? null : o.multiply("100").divide(t, { scale: 12 }).toFixed(1, "half-up"), monthly_base_rent: money(b), annual_base_rent: money(b.multiply("12")), monthly_recoveries: money(r2) }, flags: f, evidenceIds: ev });
    inputs.push({ label: `${p} occupied ${o} of ${t} sf (rent roll ${m})`, value: o.toString(), unit: "sf", evidenceIds: ev });
    occ = occ.add(o);
    tot = tot.add(t);
    base = base.add(b);
    rec = rec.add(r2);
    econDen = econDen && vacMkt ? econDen.add(b.multiply("12")).add(vacMkt) : null;
  }
  if (excluded.length) flags.push("partial_total");
  const phys = tot.isZero() ? null : occ.multiply("100").divide(tot, { scale: 12 });
  const econ = econDen && !econDen.isZero() ? base.multiply("12").multiply("100").divide(econDen, { scale: 12 }) : null;
  if (!econ) flags.push("economic_occupancy_unavailable:no_market_rent_for_vacant_suites");
  rows.unshift({ key: "TOTAL", values: { occupied_sf: occ.toString(), total_sf: tot.toString(), physical_occupancy_pct: phys?.toFixed(1, "half-up") ?? null, economic_occupancy_pct: econ?.toFixed(1, "half-up") ?? null, monthly_base_rent: money(base), annual_base_rent: money(base.multiply("12")), monthly_recoveries: money(rec) }, flags: [], evidenceIds: [] });
  const def = METRIC_DEFINITIONS.find((d) => d.metric === "occupancy")!.definition;
  const v = phys?.toFixed(1, "half-up") ?? null;
  return result(c, { metric: "occupancy", value: v, unit: "pct", period: month, definition: def, definitionSource: "governed", flags, rows, withheld, trace: { id: `metric:occupancy:${month}`, label: `Physical occupancy ${month}`, formula: "Σ occupied sf ÷ Σ rent-roll sf × 100 (same unit only)", definition: def, period: month, inputs, result: v ?? "unavailable", unit: "pct", excluded } });
}

function agingMetric(c: Ctx, args: MetricArgs): MetricResult {
  const { props, withheld } = resolveProps(c, args.properties);
  const min = args.min_days_past_due ?? 0;
  const date = String(c.q("SELECT max(report_date) AS d FROM aging")[0]?.d ?? "");
  const flags: string[] = withheld.length ? [`withheld_properties:${withheld.length}`] : [];
  if (!date) flags.push("no_aging_report_at_or_before_as_of");
  if (![0, 31, 61, 91].includes(min)) flags.push("min_days_not_a_bucket_boundary:rounded_up");
  const buckets = ["b0_30", "b31_60", "b61_90", "b91_plus"] as const;
  const starts = [0, 31, 61, 91];
  const rowsQ = date && props.length ? c.q(`SELECT _lid, tenant_id, tenant_name, property_code, b0_30, b31_60, b61_90, b91_plus, total FROM aging WHERE report_date = ? AND property_code IN ${inList(props)}`, date, ...props) : [];
  const rows: MetricRow[] = [];
  const inputs: CalcTrace["inputs"] = [];
  let overdue = ZERO;
  let credit = ZERO;
  const bucketTot = buckets.map(() => ZERO);
  for (const r of rowsQ) {
    let owed = ZERO;
    let cr = ZERO;
    buckets.forEach((b, i) => {
      const v = D(r[b]);
      if (v.compare(ZERO) > 0) {
        bucketTot[i] = bucketTot[i]!.add(v);
        if (starts[i]! >= min) owed = owed.add(v);
      } else cr = cr.add(v);
    });
    const ev = c.cite([Number(r._lid)]);
    overdue = overdue.add(owed);
    credit = credit.add(cr);
    rows.push({ key: `${r.tenant_id}@${r.property_code}`, values: { tenant_id: String(r.tenant_id), tenant_name: r.tenant_name ? String(r.tenant_name) : `unnamed tenant (${r.tenant_id})`, property_code: String(r.property_code), overdue: money(owed), credit_balance: money(cr), ...Object.fromEntries(buckets.map((b) => [b, r[b] === null ? null : money(D(r[b]))])) }, flags: cr.isZero() ? [] : ["credit_not_netted"], evidenceIds: ev });
    if (!owed.isZero()) inputs.push({ label: `${r.tenant_id} @ ${r.property_code}`, value: money(owed), unit: "USD", evidenceIds: ev });
  }
  rows.sort((a, b) => D(b.values.overdue).compare(D(a.values.overdue)));
  rows.unshift({ key: "TOTAL", values: { overdue: money(overdue), credit_balance: money(credit), ...Object.fromEntries(buckets.map((b, i) => [b, money(bucketTot[i]!)])) }, flags: [], evidenceIds: [] });
  const def = METRIC_DEFINITIONS.find((d) => d.metric === "aging")!.definition;
  return result(c, { metric: "aging", value: date ? money(overdue) : null, unit: "USD", period: date, definition: def, definitionSource: "governed", flags, rows, withheld, trace: { id: `metric:aging:${date}:${min}`, label: `AR overdue ≥ ${min} days at ${date}`, formula: `Σ max(bucket, 0) for buckets starting ≥ ${min} days; credits reported separately (${money(credit)})`, definition: def, period: date, inputs, result: date ? money(overdue) : "unavailable", unit: "USD", excluded: credit.isZero() ? [] : [{ label: "Tenant credits (negative buckets)", value: money(credit), reason: "credits are never netted against amounts owed" }] } });
}

function bridgeMetric(c: Ctx, args: MetricArgs): MetricResult {
  const end = args.end_month ?? latestMonth(c);
  const cmp = args.compare_end_month ?? `${Number(end.slice(0, 4)) - 1}${end.slice(4)}`;
  const win = args.window ?? "t12";
  const a = windowMonths(win, cmp);
  const b = windowMonths(win, end);
  const { props, withheld } = resolveProps(c, args.properties);
  const ca = noiCalc(c, props, a.months);
  const cb = noiCalc(c, props, b.months);
  const flags: string[] = withheld.length ? [`withheld_properties:${withheld.length}`] : [];
  const excluded: CalcTrace["excluded"] = [];
  const use = props.filter((p) => {
    const ok = !ca.missing.has(p) && !cb.missing.has(p);
    if (!ok) excluded.push({ label: p, reason: "incomplete in one of the two windows" });
    return ok;
  });
  if (excluded.length) flags.push("partial_total");
  const comp = new Map<string, { name: string; kind: string; a: Decimal; b: Decimal }>();
  let na = ZERO;
  let nb = ZERO;
  for (const p of use) {
    na = na.add(ca.byProp.get(p)!.noi!);
    nb = nb.add(cb.byProp.get(p)!.noi!);
    for (const [side, calc] of [["a", ca], ["b", cb]] as const)
      for (const [acct, x] of calc.byProp.get(p)!.byAccount) {
        const e = comp.get(acct) ?? { name: x.name, kind: x.kind, a: ZERO, b: ZERO };
        e[side] = e[side].add(x.amount);
        comp.set(acct, e);
      }
  }
  const rows: MetricRow[] = [...comp.entries()].map(([acct, e]) => {
    const delta = e.kind === "revenue" ? e.b.subtract(e.a) : e.a.subtract(e.b);
    return { key: acct, values: { account_name: e.name, kind: e.kind, prior: money(e.a), current: money(e.b), noi_impact: money(delta) }, flags: [], evidenceIds: [] };
  });
  rows.sort((x, y) => D(x.values.noi_impact).abs().compare(D(y.values.noi_impact).abs()) * -1);
  const change = nb.subtract(na);
  const def = METRIC_DEFINITIONS.find((d) => d.metric === "noi_bridge")!.definition;
  const lids = use.flatMap((p) => cb.byProp.get(p)!.lids.slice(0, 2));
  const ev = c.cite(lids, 10);
  return result(c, { metric: "noi_bridge", value: money(change), unit: "USD", period: `${a.label} → ${b.label}`, definition: def, definitionSource: "governed", flags, rows, withheld, trace: { id: `metric:noi_bridge:${cmp}:${end}`, label: `NOI bridge ${a.label} → ${b.label}`, formula: "Σ account NOI impacts = NOI(current) − NOI(prior)", definition: def, period: `${a.label} → ${b.label}`, inputs: [{ label: `NOI ${a.label}`, value: money(na), unit: "USD", evidenceIds: [] }, { label: `NOI ${b.label}`, value: money(nb), unit: "USD", evidenceIds: ev }], result: money(change), unit: "USD", excluded } });
}

/** The latest quarter-end month (03/06/09/12) at or before the latest closed month. */
function latestQuarterEnd(c: Ctx): string {
  const m = latestMonth(c);
  const [y, mo] = m.split("-").map(Number);
  const q = Math.floor(mo! / 3) * 3;
  return q === 0 ? `${y! - 1}-12` : `${y}-${String(q).padStart(2, "0")}`;
}

/** Portfolio covenant test: each loan's own executed definitions at one test date. */
function covenantTest(c: Ctx, args: MetricArgs): MetricResult {
  c.batch = true;
  const end = args.end_month ?? latestQuarterEnd(c);
  const nearPct = D(String(args.near_pct ?? 10));
  const wanted = new Set(args.metrics?.length ? args.metrics : ["dscr", "debt_yield", "ltv"]);
  const defs = c.q("SELECT DISTINCT loan_id, metric FROM covenant_definitions WHERE executed = 1 AND (effective_date IS NULL OR effective_date <= vera_asof()) ORDER BY loan_id, metric");
  const withheldAll = c.qAll("SELECT DISTINCT loan_id FROM covenant_definitions WHERE executed = 1").map((r) => String(r.loan_id));
  const filter = args.loans?.length ? new Set(args.loans.map((l) => l.toUpperCase())) : null;
  const byLoan = new Map<string, ("dscr" | "debt_yield" | "ltv")[]>();
  for (const d of defs) {
    const loan = String(d.loan_id);
    const metric = String(d.metric) as "dscr" | "debt_yield" | "ltv";
    if (!wanted.has(metric) || (filter && !filter.has(loan.toUpperCase()))) continue;
    byLoan.set(loan, [...(byLoan.get(loan) ?? []), metric]);
  }
  const visible = new Set(defs.map((d) => String(d.loan_id)));
  const withheld = withheldAll.filter((l) => !visible.has(l) && (!filter || filter.has(l.toUpperCase())));
  const flags: string[] = [];
  if (filter) for (const l of filter) if (!byLoan.has(l) && !withheld.includes(l)) flags.push(`no_executed_covenant:${l}`);
  const rows: MetricRow[] = [];
  const loanStatus = new Map<string, string>();
  const rank = { breach: 3, near: 2, pass: 1, unavailable: 0 } as const;
  for (const [loan, metrics] of [...byLoan.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))) {
    for (const metric of metrics) {
      const r = debtMetric(c, { metric, loan_id: loan, end_month: end });
      const row = r.rows.find((x) => x.key === loan);
      const v = row?.values ?? {};
      const exact = r.trace.result !== "unavailable" ? toDec(lastExact(r)) : null;
      const threshold = toDec(v.threshold);
      let status: keyof typeof rank = "unavailable";
      let cushion: Decimal | null = null;
      let cushionPct: Decimal | null = null;
      if (exact && threshold && !threshold.isZero()) {
        cushion = metric === "ltv" ? threshold.subtract(exact) : exact.subtract(threshold);
        cushionPct = cushion.multiply("100").divide(threshold, { scale: 12 });
        status = cushion.compare(ZERO) < 0 ? "breach" : cushionPct.compare(nearPct) <= 0 ? "near" : "pass";
      }
      let generic: string | null = null;
      if (metric !== "ltv") {
        const g = debtMetric(c, { metric, loan_id: loan, end_month: end }, true);
        generic = g.value;
      }
      const prev = loanStatus.get(loan);
      if (!prev || rank[status] > rank[prev as keyof typeof rank]) loanStatus.set(loan, status);
      rows.push({
        key: `${loan} ${metric}`,
        values: {
          loan_id: loan,
          covenant: metric,
          value: r.value,
          threshold: v.threshold ?? null,
          cushion: cushion ? cushion.toFixed(4, "half-up") : null,
          cushion_pct: cushionPct ? cushionPct.toFixed(2, "half-up") : null,
          status,
          generic_t12: generic,
          definition: r.definition.replace(/^Per \S+ executed document /, "").slice(0, 140),
          noi: v.noi ?? null,
          ...(v.debt_service ? { debt_service: v.debt_service } : {}),
          collateral: v.collateral ?? null,
        },
        flags: r.flags.filter((f) => !f.startsWith("covenant_")),
        evidenceIds: [...new Set(r.trace.inputs.flatMap((i) => i.evidenceIds))].slice(0, 8),
      });
    }
  }
  // Most severe first, so a truncated view still shows every breach.
  const sev = (s: string | null) => rank[(s ?? "unavailable") as keyof typeof rank] ?? 0;
  rows.sort((a, b) => sev(b.values.status ?? null) - sev(a.values.status ?? null) || Number(a.values.cushion_pct ?? 0) - Number(b.values.cushion_pct ?? 0));
  const count = (s: string) => [...loanStatus.values()].filter((x) => x === s).length;
  const tested = [...loanStatus.values()].filter((s) => s !== "unavailable").length;
  const breach = count("breach");
  const near = count("near");
  const unavailable = count("unavailable");
  const summary = `${tested} loans tested at ${end}: ${breach} in breach, ${near} near (within ${nearPct}% of the threshold), ${tested - breach - near} pass${unavailable ? `, ${unavailable} unavailable` : ""}`;
  rows.unshift({ key: "summary", values: { loans_tested: String(tested), loans_in_breach: String(breach), loans_near: String(near), loans_pass: String(tested - breach - near), loans_unavailable: String(unavailable), covenant_tests: String(rows.length) }, flags: [], evidenceIds: [] });
  const def = METRIC_DEFINITIONS.find((d) => d.metric === "covenant_test")!.definition;
  return result(c, {
    metric: "covenant_test",
    value: String(breach),
    unit: "count",
    period: `test date ${end}`,
    definition: def,
    definitionSource: "contract",
    flags,
    rows,
    withheld,
    trace: { id: `metric:covenant_test:${end}`, label: summary, formula: "per loan and covenant: status from value vs its executed threshold", definition: def, period: end, inputs: [{ label: "Loans tested", value: String(tested), unit: "count", evidenceIds: [] }, { label: "Loans in breach", value: String(breach), unit: "count", evidenceIds: [] }, { label: "Loans near breach", value: String(near), unit: "count", evidenceIds: [] }], result: String(breach), unit: "count", excluded: [] },
  });
}

const pctChange = (cur: Decimal, prior: Decimal): string | null => (prior.isZero() ? null : cur.subtract(prior).multiply("100").divide(prior.abs(), { scale: 12 }).toFixed(2, "half-up"));
const addMonthsIso = (date: string, n: number): string => {
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  // A month-end stays a month-end (2026-11-30 − 3 months = 2026-08-31).
  const wasMonthEnd = day === new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).getUTCDate();
  d.setUTCDate(wasMonthEnd ? last : Math.min(day, last));
  return d.toISOString().slice(0, 10);
};

/** The standard per-property signal panel (see METRIC_DEFINITIONS.property_screen). */
function propertyScreen(c: Ctx, args: MetricArgs): MetricResult {
  const { props, withheld } = resolveProps(c, args.properties);
  const end = args.end_month ?? latestMonth(c);
  const priorEnd = `${Number(end.slice(0, 4)) - 1}${end.slice(4)}`;
  const asOf = c.access.asOf;
  const flags: string[] = withheld.length ? [`withheld_properties:${withheld.length}`] : [];
  const cur = noiCalc(c, props, monthsEnding(end, 3));
  const prior = noiCalc(c, props, monthsEnding(priorEnd, 3));

  // AR 61+ now and a quarter earlier
  const arDate = c.has("aging") ? String(c.q("SELECT max(report_date) AS d FROM aging")[0]?.d ?? "") : "";
  const arPriorDate = arDate ? String(c.q("SELECT max(report_date) AS d FROM aging WHERE report_date <= ?", addMonthsIso(arDate, -3))[0]?.d ?? "") : "";
  if (!arDate) flags.push("no_aging_report_at_or_before_as_of");
  else if (!arPriorDate) flags.push("no_aging_report_a_quarter_earlier");
  const ar61 = (date: string) => {
    const m = new Map<string, { v: Decimal; lids: number[] }>();
    if (!date || !props.length) return m;
    for (const r of c.q(`SELECT _lid, property_code AS p, b61_90, b91_plus FROM aging WHERE report_date = ? AND property_code IN ${inList(props)}`, date, ...props)) {
      const e = m.get(String(r.p)) ?? { v: ZERO, lids: [] };
      for (const b of [r.b61_90, r.b91_plus]) {
        const v = D(b);
        if (v.compare(ZERO) > 0) e.v = e.v.add(v);
      }
      e.lids.push(Number(r._lid));
      m.set(String(r.p), e);
    }
    return m;
  };
  const arNow = ar61(arDate);
  const arThen = ar61(arPriorDate);

  // rollover and occupancy from the latest rent roll at or before as_of
  const in12 = addMonthsIso(asOf, 12);
  const in24 = addMonthsIso(asOf, 24);
  const rrMonth = asOf.slice(0, 7);

  // covenant status per property (worst across the loans it secures)
  const covStatus = new Map<string, { status: string; loans: string[] }>();
  let covPeriod = "";
  if (args.include_covenants !== false && c.has("covenant_definitions")) {
    const ct = covenantTest(c, { metric: "covenant_test" });
    covPeriod = ct.period;
    const rank: Record<string, number> = { breach: 3, near: 2, pass: 1, unavailable: 0 };
    const loanWorst = new Map<string, string>();
    for (const r of ct.rows) {
      const loan = r.values.loan_id;
      const st = r.values.status;
      if (!loan || !st) continue;
      if (!loanWorst.has(loan) || rank[st]! > rank[loanWorst.get(loan)!]!) loanWorst.set(loan, st);
    }
    for (const r of c.q("SELECT DISTINCT loan_id, property_code FROM loan_collateral")) {
      const st = loanWorst.get(String(r.loan_id));
      if (!st) continue;
      const p = String(r.property_code);
      const e = covStatus.get(p) ?? { status: "unavailable", loans: [] };
      if (rank[st]! > rank[e.status]!) e.status = st;
      e.loans.push(`${r.loan_id}:${st}`);
      covStatus.set(p, e);
    }
  }

  const rows: MetricRow[] = [];
  for (const p of props) {
    const a = cur.byProp.get(p)?.noi ?? null;
    const b = prior.byProp.get(p)?.noi ?? null;
    const rrm = c.q("SELECT max(month) AS m FROM rent_roll WHERE property_code = ? AND month <= ?", p, rrMonth)[0]?.m;
    const rr = rrm ? c.q("SELECT _lid, status, area_sf, monthly_base_rent, lease_to FROM rent_roll WHERE property_code = ? AND month = ?", p, String(rrm)) : [];
    let occSf = ZERO;
    let totSf = ZERO;
    let rent = ZERO;
    let exp12 = ZERO;
    let exp24 = ZERO;
    const expLids: number[] = [];
    for (const r of rr) {
      const area = D(r.area_sf);
      totSf = totSf.add(area);
      if (/vacant/i.test(String(r.status ?? ""))) continue;
      occSf = occSf.add(area);
      const base = D(r.monthly_base_rent);
      rent = rent.add(base);
      const to = r.lease_to ? String(r.lease_to).slice(0, 10) : "";
      if (to && to > asOf && to <= in24) {
        exp24 = exp24.add(base);
        if (to <= in12) {
          exp12 = exp12.add(base);
          expLids.push(Number(r._lid));
        }
      }
    }
    const share = (x: Decimal) => (rent.isZero() ? null : x.multiply("100").divide(rent, { scale: 12 }).toFixed(2, "half-up"));
    const nowAr = arNow.get(p);
    const thenAr = arThen.get(p);
    const cov = covStatus.get(p);
    const rowFlags: string[] = [];
    if (cur.missing.has(p) || prior.missing.has(p)) rowFlags.push("noi_window_incomplete");
    if (!rrm) rowFlags.push("no_rent_roll");
    else if (String(rrm) !== rrMonth) rowFlags.push(`rent_roll_month:${rrm}`);
    rows.push({
      key: p,
      values: {
        noi_t3: a === null ? null : money(a),
        noi_t3_prior_year: b === null ? null : money(b),
        noi_t3_annualized: a === null ? null : money(a.multiply("4")),
        noi_t3_prior_year_annualized: b === null ? null : money(b.multiply("4")),
        noi_change: a === null || b === null ? null : money(a.subtract(b)),
        noi_change_annualized: a === null || b === null ? null : money(a.subtract(b).multiply("4")),
        noi_change_pct: a === null || b === null ? null : pctChange(a, b),
        ar61_now: arDate ? money(nowAr?.v ?? ZERO) : null,
        ar61_quarter_ago: arPriorDate ? money(thenAr?.v ?? ZERO) : null,
        ar61_change: arDate && arPriorDate ? money((nowAr?.v ?? ZERO).subtract(thenAr?.v ?? ZERO)) : null,
        monthly_base_rent: money(rent),
        rent_expiring_12m: money(exp12),
        rent_expiring_12m_pct: share(exp12),
        rent_expiring_24m: money(exp24),
        rent_expiring_24m_pct: share(exp24),
        occupancy_pct: totSf.isZero() ? null : occSf.multiply("100").divide(totSf, { scale: 12 }).toFixed(1, "half-up"),
        covenant_status: cov?.status ?? null,
        covenant_loans: cov?.loans.join(" ") ?? null,
      },
      flags: rowFlags,
      evidenceIds: [...c.cite(cur.byProp.get(p)?.lids ?? [], 2), ...c.cite(prior.byProp.get(p)?.lids ?? [], 1), ...c.cite(nowAr?.lids ?? [], 2), ...c.cite(thenAr?.lids ?? [], 1), ...c.cite(expLids, 3)],
    });
  }
  // Debt maturity: outstanding loans on each property's collateral; executed documents govern the date, else the register.
  const matMonths = args.maturity_months ?? 12;
  const matHorizon = addMonthsIso(asOf, matMonths);
  const maturities = new Map<string, { loan: string; date: string; balance: Decimal; lid: number }[]>();
  if (c.has("loans") && c.has("loan_collateral")) {
    const docMat = new Map<string, string>();
    if (c.has("loan_terms")) for (const r of c.q("SELECT loan_id, value FROM loan_terms WHERE field = 'maturity_date' AND executed = 1")) docMat.set(String(r.loan_id), String(r.value).slice(0, 10));
    const reg = new Map(c.q("SELECT _lid, loan_id, maturity_date, status, payoff_date, current_balance FROM loans").map((r) => [String(r.loan_id), r]));
    for (const r of c.q("SELECT DISTINCT loan_id, property_code FROM loan_collateral")) {
      const l = reg.get(String(r.loan_id));
      if (!l || /repaid|refinanc|paid off/i.test(String(l.status ?? "")) || (l.payoff_date && String(l.payoff_date).slice(0, 10) <= asOf)) continue;
      const date = docMat.get(String(r.loan_id)) ?? (l.maturity_date ? String(l.maturity_date).slice(0, 10) : "");
      if (!date) continue;
      const list = maturities.get(String(r.property_code)) ?? [];
      list.push({ loan: String(r.loan_id), date, balance: D(l.current_balance), lid: Number(l._lid) });
      maturities.set(String(r.property_code), list);
    }
  }
  const exc = args.include_exceptions === false || !exceptionCounter ? null : exceptionCounter(c.store, asOf);
  if (args.include_exceptions !== false && !exc) flags.push("exception_counts_unavailable");
  for (const r of rows) {
    const ms = (maturities.get(r.key) ?? []).sort((x, y) => x.date.localeCompare(y.date));
    const soon = ms.filter((m) => m.date <= matHorizon);
    r.values.next_maturity = ms[0]?.date ?? null;
    r.values.next_maturity_loan = ms[0]?.loan ?? null;
    r.values.loans_maturing_window = soon.length ? soon.map((m) => `${m.loan}:${m.date}`).join(" ") : null;
    r.values.debt_maturing_window = ms.length ? money(soon.reduce((x, m) => x.add(m.balance), ZERO)) : null;
    if (soon.length) r.evidenceIds.push(...c.cite(soon.map((m) => m.lid), 2));
    const e = exc?.get(r.key);
    r.values.sweep_exceptions = exc ? String(e?.count ?? 0) : null;
    r.values.sweep_material = exc ? String(e?.material ?? 0) : null;
    r.values.sweep_usd = exc ? (e?.usd ?? "0.00") : null;
  }
  // Signals by the stated thresholds; rows ranked by signal count, then by combined dollar drivers
  // (annualized NOI decline + AR 61+ increase + annual rent expiring in 12 months).
  const decl = D(String(args.noi_decline_pct ?? 5));
  const arMin = D(String(args.ar61_min ?? 25000));
  const expPct = D(String(args.expiring_pct ?? 10));
  const driver = (r: MetricRow) => {
    const v = r.values;
    const noiDrop = v.noi_change_annualized && D(v.noi_change_annualized).compare(ZERO) < 0 ? D(v.noi_change_annualized).negate() : ZERO;
    const arUp = v.ar61_change && D(v.ar61_change).compare(ZERO) > 0 ? D(v.ar61_change) : ZERO;
    return noiDrop.add(arUp).add(D(v.rent_expiring_12m).multiply("12"));
  };
  for (const r of rows) {
    const v = r.values;
    const sig: string[] = [];
    if (v.noi_change_pct !== null && D(v.noi_change_pct).compare(decl.negate()) < 0) sig.push("noi_decline");
    if (v.ar61_now !== null && v.ar61_change !== null && D(v.ar61_change).compare(ZERO) > 0 && D(v.ar61_now).compare(arMin) >= 0) sig.push("ar61_rising");
    if (v.rent_expiring_12m_pct !== null && D(v.rent_expiring_12m_pct).compare(expPct) >= 0) sig.push("rollover_12m");
    if (v.covenant_status === "breach" || v.covenant_status === "near") sig.push(`covenant_${v.covenant_status}`);
    if (v.loans_maturing_window) sig.push(`maturity_${matMonths}m`);
    if (v.sweep_material && Number(v.sweep_material) > 0) sig.push("material_exceptions");
    v.signals = sig.join(" ") || null;
    v.signal_count = String(sig.length);
    v.driver_total = money(driver(r));
  }
  rows.sort((a, b) => Number(b.values.signal_count) - Number(a.values.signal_count) || driver(b).compare(driver(a)));
  const bySignals = (n: number) => rows.filter((r) => Number(r.values.signal_count) >= n).length;
  flags.push(`thresholds: NOI T3 decline > ${decl}%, AR 61+ rising and ≥ $${arMin}, rent expiring in 12 months ≥ ${expPct}%, loan maturity within ${matMonths} months, ≥ 1 material exception in the exception sweep`);
  const period = `NOI T3 ending ${end} vs ${priorEnd}; AR 61+ ${arDate || "n/a"} vs ${arPriorDate || "n/a"}; expiries after ${asOf}${covPeriod ? `; covenants ${covPeriod}` : ""}`;
  const def = METRIC_DEFINITIONS.find((d) => d.metric === "property_screen")!.definition;
  return result(c, { metric: "property_screen", value: String(rows.length), unit: "count", period, definition: def, definitionSource: "governed", flags, rows, withheld, trace: { id: `metric:property_screen:${end}`, label: `Property signal panel (${rows.length} properties)`, formula: "per property: NOI T3 vs prior-year T3; AR 61+ now vs a quarter earlier; rent expiring ≤12/24 months ÷ in-place rent; occupancy; worst covenant status", definition: def, period, inputs: [{ label: "Properties screened", value: String(rows.length), unit: "count", evidenceIds: [] }, ...[3, 2, 1].map((n) => ({ label: `Properties with ≥ ${n} signals`, value: String(bySignals(n)), unit: "count" as const, evidenceIds: [] }))], result: String(rows.length), unit: "count", excluded: [] } });
}

function agingChange(c: Ctx, args: MetricArgs): MetricResult {
  const { props, withheld } = resolveProps(c, args.properties);
  const flags: string[] = withheld.length ? [`withheld_properties:${withheld.length}`] : [];
  const snap = (d: string) => String(c.q("SELECT max(report_date) AS d FROM aging WHERE report_date <= ?", d)[0]?.d ?? "").slice(0, 10);
  const to = snap(args.to_date ?? c.access.asOf);
  const from = to ? snap(args.from_date ?? addMonthsIso(to, -3)) : "";
  if (!to || !from) flags.push("no_aging_report_at_one_of_the_dates");
  if (args.to_date && to && to !== args.to_date.slice(0, 10)) flags.push(`to_date_snapped:${to}`);
  if (args.from_date && from && from !== args.from_date.slice(0, 10)) flags.push(`from_date_snapped:${from}`);
  const buckets = ["b0_30", "b31_60", "b61_90", "b91_plus"] as const;
  type T = { name: string; prop: string; tenant: string; a: Decimal[]; b: Decimal[]; lids: number[] };
  const by = new Map<string, T>();
  const load = (date: string, side: "a" | "b") => {
    if (!date || !props.length) return;
    for (const r of c.q(`SELECT _lid, tenant_id, tenant_name, property_code, b0_30, b31_60, b61_90, b91_plus FROM aging WHERE report_date = ? AND property_code IN ${inList(props)}`, date, ...props)) {
      const k = `${r.tenant_id}@${r.property_code}`;
      const e = by.get(k) ?? { name: String(r.tenant_name ?? r.tenant_id), prop: String(r.property_code), tenant: String(r.tenant_id), a: buckets.map(() => ZERO), b: buckets.map(() => ZERO), lids: [] };
      buckets.forEach((bk, i) => (e[side][i] = e[side][i]!.add(D(r[bk]))));
      e.lids.push(Number(r._lid));
      by.set(k, e);
    }
  };
  load(from, "a");
  load(to, "b");
  const pos = (x: Decimal) => (x.compare(ZERO) > 0 ? x : ZERO);
  const neg = (x: Decimal) => (x.compare(ZERO) < 0 ? x : ZERO);
  const totA = buckets.map(() => ZERO);
  const totB = buckets.map(() => ZERO);
  let credA = ZERO;
  let credB = ZERO;
  const rows: MetricRow[] = [];
  for (const [k, e] of by) {
    buckets.forEach((_, i) => {
      totA[i] = totA[i]!.add(pos(e.a[i]!));
      totB[i] = totB[i]!.add(pos(e.b[i]!));
      credA = credA.add(neg(e.a[i]!));
      credB = credB.add(neg(e.b[i]!));
    });
    const vals: Record<string, string | null> = { tenant_id: e.tenant, tenant_name: e.name, property_code: e.prop };
    buckets.forEach((bk, i) => {
      vals[`${bk}_from`] = money(e.a[i]!);
      vals[`${bk}_to`] = money(e.b[i]!);
      vals[`${bk}_change`] = money(e.b[i]!.subtract(e.a[i]!));
    });
    const ta = e.a.reduce((x, y) => x.add(y), ZERO);
    const tb = e.b.reduce((x, y) => x.add(y), ZERO);
    vals.total_from = money(ta);
    vals.total_to = money(tb);
    vals.total_change = money(tb.subtract(ta));
    rows.push({ key: k, values: vals, flags: [], evidenceIds: c.cite(e.lids, 2) });
  }
  rows.sort((x, y) => D(y.values.b91_plus_change).compare(D(x.values.b91_plus_change)) || D(y.values.total_change).compare(D(x.values.total_change)));
  const limit = args.limit ?? 200;
  const kept = rows.slice(0, limit);
  if (rows.length > limit) flags.push(`showing_top_${limit}_of_${rows.length}`);
  const tv: Record<string, string | null> = { from_date: from || null, to_date: to || null };
  buckets.forEach((bk, i) => {
    tv[`gross_${bk}_from`] = money(totA[i]!);
    tv[`gross_${bk}_to`] = money(totB[i]!);
    tv[`gross_${bk}_change`] = money(totB[i]!.subtract(totA[i]!));
  });
  const ga = totA.reduce((x, y) => x.add(y), ZERO);
  const gb = totB.reduce((x, y) => x.add(y), ZERO);
  Object.assign(tv, { gross_from: money(ga), gross_to: money(gb), gross_change: money(gb.subtract(ga)), credits_from: money(credA), credits_to: money(credB), tenants: String(by.size) });
  kept.unshift({ key: "TOTAL", values: tv, flags: [], evidenceIds: [] });
  const chg91 = totB[3]!.subtract(totA[3]!);
  const def = METRIC_DEFINITIONS.find((d) => d.metric === "aging_change")!.definition;
  const period = `${from} to ${to}`;
  return result(c, { metric: "aging_change", value: from && to ? money(chg91) : null, unit: "USD", period, definition: def, definitionSource: "governed", flags, rows: kept, withheld, trace: { id: `metric:aging_change:${from}:${to}`, label: `AR 91+ change ${from} → ${to}`, formula: "Σ positive 91+ bucket at to_date − Σ positive 91+ bucket at from_date (credits separate)", definition: def, period, inputs: [{ label: `Gross 91+ at ${from}`, value: money(totA[3]!), unit: "USD", evidenceIds: [] }, { label: `Gross 91+ at ${to}`, value: money(totB[3]!), unit: "USD", evidenceIds: [] }], result: money(chg91), unit: "USD", excluded: [] } });
}

function sameStoreNoi(c: Ctx, args: MetricArgs): MetricResult {
  c.batch = true;
  const end = args.end_month ?? latestMonth(c);
  const cmp = args.compare_end_month ?? `${Number(end.slice(0, 4)) - 1}${end.slice(4)}`;
  const cur = windowMonths("t12", end);
  const pri = windowMonths("t12", cmp);
  const { props, withheld } = resolveProps(c, args.properties);
  const flags: string[] = withheld.length ? [`withheld_properties:${withheld.length}`] : [];
  const first = [...pri.months, ...cur.months].sort()[0]!;
  const last = [...pri.months, ...cur.months].sort().pop()!;
  const own = new Map(c.q("SELECT property_code, acquisition_date, disposition_date FROM properties").map((r) => [String(r.property_code), r]));
  const excluded: CalcTrace["excluded"] = [];
  const held = props.filter((p) => {
    const o = own.get(p);
    const acq = o?.acquisition_date ? String(o.acquisition_date).slice(0, 7) : "";
    const dis = o?.disposition_date ? String(o.disposition_date).slice(0, 7) : "";
    if (acq && acq > first) excluded.push({ label: p, reason: `acquired ${String(o!.acquisition_date).slice(0, 10)}, after the earlier window starts (${first})` });
    else if (dis && dis <= last) excluded.push({ label: p, reason: `disposed ${String(o!.disposition_date).slice(0, 10)}, before the later window ends (${last})` });
    else return true;
    return false;
  });
  const a = noiCalc(c, held, pri.months);
  const b = noiCalc(c, held, cur.months);
  const rows: MetricRow[] = [];
  let ta = ZERO;
  let tb = ZERO;
  const inputs: CalcTrace["inputs"] = [];
  for (const p of held) {
    const miss = [...(a.missing.get(p) ?? []), ...(b.missing.get(p) ?? [])];
    if (miss.length) {
      excluded.push({ label: p, reason: `GL missing in ${miss.length} months (${miss.slice(0, 3).join(", ")}${miss.length > 3 ? ", …" : ""})` });
      continue;
    }
    const na = a.byProp.get(p)!.noi!;
    const nb = b.byProp.get(p)!.noi!;
    ta = ta.add(na);
    tb = tb.add(nb);
    const ev = [...c.cite(a.byProp.get(p)!.lids, 1), ...c.cite(b.byProp.get(p)!.lids, 2)];
    rows.push({ key: p, values: { noi_prior: money(na), noi_current: money(nb), change: money(nb.subtract(na)), change_pct: pctChange(nb, na) }, flags: [], evidenceIds: ev });
    inputs.push({ label: `${p} T12 NOI ${cmp} → ${end}`, value: money(nb.subtract(na)), unit: "USD", evidenceIds: ev });
  }
  rows.sort((x, y) => D(x.values.change).compare(D(y.values.change)));
  rows.unshift({ key: "TOTAL", values: { same_store_properties: String(rows.length), noi_prior: money(ta), noi_current: money(tb), change: money(tb.subtract(ta)), change_pct: pctChange(tb, ta), prior_window: pri.label, current_window: cur.label, excluded: String(excluded.length) }, flags: [], evidenceIds: [] });
  const def = METRIC_DEFINITIONS.find((d) => d.metric === "same_store_noi")!.definition;
  const period = `${pri.label} vs ${cur.label}`;
  flags.push(`same_store_set:${rows.length - 1}`);
  return result(c, { metric: "same_store_noi", value: money(tb), unit: "USD", period, definition: def, definitionSource: "governed", flags, rows, withheld, trace: { id: `metric:same_store_noi:${cmp}:${end}`, label: `Same-store T12 NOI (${rows.length - 1} properties): ${money(ta)} → ${money(tb)}`, formula: "Σ same-store properties T12 NOI ending end_month; change vs T12 ending compare_end_month", definition: def, period, inputs, result: money(tb), unit: "USD", excluded } });
}

function totalBasis(c: Ctx, args: MetricArgs): MetricResult {
  const { props, withheld } = resolveProps(c, args.properties);
  const asOf = c.access.asOf;
  const flags: string[] = withheld.length ? [`withheld_properties:${withheld.length}`] : [];
  if (!c.has("basis")) flags.push("no_basis_ledger");
  const own = new Map(c.q("SELECT property_code, disposition_date FROM properties").map((r) => [String(r.property_code), r]));
  type B = { total: Decimal; cats: Map<string, Decimal>; disposal: boolean; lids: number[]; last: string };
  const by = new Map<string, B>();
  if (c.has("basis") && props.length)
    for (const r of c.q(`SELECT _lid, property_code, effective_date, category, event, amount FROM basis WHERE effective_date <= ? AND property_code IN ${inList(props)} ORDER BY effective_date`, asOf, ...props)) {
      const p = String(r.property_code);
      const e: B = by.get(p) ?? { total: ZERO, cats: new Map(), disposal: false, lids: [], last: "" };
      const amt = D(r.amount);
      e.total = e.total.add(amt);
      e.cats.set(String(r.category ?? "other"), (e.cats.get(String(r.category ?? "other")) ?? ZERO).add(amt));
      if (/dispos|sale/i.test(String(r.event ?? ""))) e.disposal = true;
      e.lids.push(Number(r._lid));
      e.last = String(r.effective_date).slice(0, 10);
      by.set(p, e);
    }
  const rows: MetricRow[] = [];
  let held = ZERO;
  let disposedResidual = ZERO;
  const catTot = new Map<string, Decimal>();
  const inputs: CalcTrace["inputs"] = [];
  const excluded: CalcTrace["excluded"] = [];
  for (const [p, e] of by) {
    const dis = own.get(p)?.disposition_date ? String(own.get(p)!.disposition_date).slice(0, 10) : null;
    const disposed = !!dis && dis <= asOf;
    const f: string[] = [];
    if (disposed && !e.disposal && !e.total.isZero()) f.push("disposed_without_disposal_entry");
    const ev = c.cite(e.lids.slice(-3), 2);
    rows.push({ key: p, values: { property_code: p, basis: money(e.total), status: disposed ? `disposed ${dis}` : "held", last_entry: e.last, ...Object.fromEntries([...e.cats].map(([k, v]) => [`basis_${k.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`, money(v)])) }, flags: f, evidenceIds: ev });
    if (disposed) {
      disposedResidual = disposedResidual.add(e.total);
      excluded.push({ label: p, value: money(e.total), reason: `disposed ${dis}${f.length ? "; ledger shows no disposal entry" : ""}` });
      continue;
    }
    held = held.add(e.total);
    for (const [k, v] of e.cats) catTot.set(k, (catTot.get(k) ?? ZERO).add(v));
    inputs.push({ label: `${p} basis`, value: money(e.total), unit: "USD", evidenceIds: ev });
  }
  if (excluded.some((x) => /no disposal/.test(x.reason))) flags.push("disposed_properties_with_residual_basis");
  rows.sort((x, y) => D(y.values.basis).compare(D(x.values.basis)));
  rows.unshift({ key: "TOTAL", values: { properties_held: String(inputs.length), total_basis_held: money(held), ledger_total_all: money(held.add(disposedResidual)), disposed_residual: money(disposedResidual), ...Object.fromEntries([...catTot].map(([k, v]) => [`basis_${k.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`, money(v)])) }, flags: [], evidenceIds: [] });
  const def = METRIC_DEFINITIONS.find((d) => d.metric === "total_basis")!.definition;
  return result(c, { metric: "total_basis", value: c.has("basis") ? money(held) : null, unit: "USD", period: `as of ${asOf}`, definition: def, definitionSource: "governed", flags, rows, withheld, trace: { id: `metric:total_basis:${asOf}`, label: `Total basis of ${inputs.length} held properties as of ${asOf}`, formula: "Σ basis-ledger amounts effective ≤ as_of, properties held at as_of", definition: def, period: `as of ${asOf}`, inputs, result: money(held), unit: "USD", excluded } });
}

function debtMaturityWindow(c: Ctx, args: MetricArgs): MetricResult {
  const months = args.months ?? 12;
  const asOf = c.access.asOf;
  const end = addMonthsIso(asOf, months);
  const { props, withheld } = resolveProps(c, args.properties);
  const visible = new Set(props);
  const flags: string[] = withheld.length ? [`withheld_properties:${withheld.length}`] : [];
  const want = args.loans?.length ? new Set(args.loans) : null;
  const iso = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
  // latest executed maturity / payoff per loan (the history view is already limited to what was known at as_of)
  const docMat = new Map<string, { date: string; doc: string; lid: number }>();
  const paidOff = new Map<string, { date: string; lid: number }>();
  if (c.has("loan_terms_history"))
    for (const r of c.q("SELECT _lid, loan_id, field, value, effective_date, signed_date, doc_id FROM loan_terms_history WHERE executed = 1 AND field IN ('maturity_date', 'payoff') ORDER BY COALESCE(effective_date, signed_date), signed_date")) {
      const id = String(r.loan_id);
      if (r.field === "payoff") {
        const d = iso(r.effective_date) ?? iso(r.signed_date);
        if (d && d <= asOf) paidOff.set(id, { date: d, lid: Number(r._lid) });
      } else if (iso(r.value)) docMat.set(id, { date: iso(r.value)!, doc: String(r.doc_id), lid: Number(r._lid) });
    }
  const coll = new Map<string, string[]>();
  if (c.has("loan_collateral")) for (const r of c.q("SELECT DISTINCT loan_id, property_code FROM loan_collateral")) coll.set(String(r.loan_id), [...(coll.get(String(r.loan_id)) ?? []), String(r.property_code)]);
  const recorded = new Map<string, { bal: Decimal; month: string; lids: number[] }>();
  if (c.has("loans_recorded"))
    for (const r of c.q("SELECT r._lid, r.loan_id, r.month, r.balance FROM loans_recorded r WHERE r.month = (SELECT max(month) FROM loans_recorded x WHERE x.loan_id = r.loan_id AND x.month <= ?)", asOf.slice(0, 7))) {
      const e = recorded.get(String(r.loan_id)) ?? { bal: ZERO, month: String(r.month), lids: [] };
      e.bal = e.bal.add(D(r.balance));
      e.lids.push(Number(r._lid));
      recorded.set(String(r.loan_id), e);
    }
  const rows: MetricRow[] = [];
  const inputs: CalcTrace["inputs"] = [];
  let total = ZERO;
  let count = 0;
  let overdueCount = 0;
  let overdue = ZERO;
  for (const l of c.has("loans") ? c.q("SELECT _lid, loan_id, collateral_codes, maturity_date, status, payoff_date, current_balance, origination_date FROM loans") : []) {
    const id = String(l.loan_id);
    if (want && !want.has(id)) continue;
    const pay = iso(l.payoff_date);
    // the register's status is current; with a payoff date, only a payoff on or before as_of counts
    if (paidOff.has(id) || (pay ? pay <= asOf : /repaid|refinanc|paid off/i.test(String(l.status ?? "")))) continue;
    const orig = iso(l.origination_date);
    if (orig && orig > asOf) continue;
    const collateral = [...new Set([...(coll.get(id) ?? []), ...String(l.collateral_codes ?? "").split(/[\s,;|]+/).filter(Boolean)])];
    if (collateral.length && !collateral.some((p) => visible.has(p))) continue;
    const dm = docMat.get(id);
    const maturity = dm?.date ?? iso(l.maturity_date);
    if (!maturity || maturity > end) continue;
    const rec = recorded.get(id);
    const bal = rec?.bal ?? D(l.current_balance);
    if (!rec && bal.isZero()) continue; // undrawn / no recorded balance: nothing maturing
    const matured = maturity <= asOf;
    const rowFlags = [...(dm ? [] : ["maturity_from_register"]), ...(rec ? [] : ["balance_from_register"]), ...(matured ? ["matured_unpaid"] : [])];
    const ev = [...c.cite([dm?.lid ?? 0].filter((x) => x > 0), 1), ...c.cite(rec?.lids ?? [Number(l._lid)], 2)];
    rows.push({ key: id, values: { loan_id: id, maturity_date: maturity, maturity_source: dm ? `executed ${dm.doc}` : "register", principal: money(bal), balance_month: rec?.month ?? null, collateral: collateral.join(" "), months_to_maturity: String(Math.max(0, Math.round(daysBetweenIso(asOf, maturity) / 30.44))), status: matured ? "matured_unpaid" : "maturing" }, flags: rowFlags, evidenceIds: ev });
    if (matured) {
      overdueCount++;
      overdue = overdue.add(bal);
      continue;
    }
    count++;
    total = total.add(bal);
    inputs.push({ label: `${id} matures ${maturity}`, value: money(bal), unit: "USD", evidenceIds: ev });
  }
  rows.sort((a, b) => String(a.values.maturity_date).localeCompare(String(b.values.maturity_date)));
  rows.unshift({ key: "TOTAL", values: { loans_maturing: String(count), principal_maturing: money(total), window_end: end, matured_unpaid: String(overdueCount), matured_unpaid_principal: money(overdue) }, flags: [], evidenceIds: [] });
  if (rows.some((r) => r.flags.includes("maturity_from_register"))) flags.push("some_maturities_from_register");
  const def = METRIC_DEFINITIONS.find((d) => d.metric === "debt_maturity_window")!.definition;
  const period = `${asOf} to ${end}`;
  return result(c, { metric: "debt_maturity_window", value: money(total), unit: "USD", period, definition: def, definitionSource: "governed", flags, rows, withheld, trace: { id: `metric:debt_maturity_window:${asOf}:${months}`, label: `Principal maturing within ${months} months of ${asOf} (${count} loans)`, formula: "Σ principal of outstanding loans with executed maturity in (as_of, as_of + months]", definition: def, period, inputs, result: money(total), unit: "USD", excluded: overdueCount ? [{ label: `${overdueCount} loans already past maturity and unpaid`, value: money(overdue), reason: "matured before as_of; listed separately" }] : [] } });
}

function portfolioAr(c: Ctx, args: MetricArgs): MetricResult {
  const { props, withheld } = resolveProps(c, args.properties);
  const date = String(c.q("SELECT max(report_date) AS d FROM aging")[0]?.d ?? "");
  const flags: string[] = withheld.length ? [`withheld_properties:${withheld.length}`] : [];
  if (!date) flags.push("no_aging_report_at_or_before_as_of");
  const buckets = ["b0_30", "b31_60", "b61_90", "b91_plus"] as const;
  type Acc = { gross: Decimal[]; credit: Decimal[]; tenants: number; lids: number[] };
  const blank = (): Acc => ({ gross: buckets.map(() => ZERO), credit: buckets.map(() => ZERO), tenants: 0, lids: [] });
  const byProp = new Map<string, Acc>();
  const all = blank();
  for (const r of date && props.length ? c.q(`SELECT _lid, property_code, b0_30, b31_60, b61_90, b91_plus FROM aging WHERE report_date = ? AND property_code IN ${inList(props)}`, date, ...props) : []) {
    const a = byProp.get(String(r.property_code)) ?? blank();
    a.tenants++;
    all.tenants++;
    if (a.lids.length < 3) a.lids.push(Number(r._lid));
    buckets.forEach((b, i) => {
      const v = D(r[b]);
      const side = v.compare(ZERO) > 0 ? "gross" : "credit";
      a[side][i] = a[side][i]!.add(v);
      all[side][i] = all[side][i]!.add(v);
    });
    byProp.set(String(r.property_code), a);
  }
  const vals = (a: Acc) => {
    const g = a.gross.reduce((x, y) => x.add(y), ZERO);
    const cr = a.credit.reduce((x, y) => x.add(y), ZERO);
    return { gross_ar: money(g), credits: money(cr), net_for_reference: money(g.add(cr)), ...Object.fromEntries(buckets.map((b, i) => [`gross_${b}`, money(a.gross[i]!)])), ...Object.fromEntries(buckets.map((b, i) => [`credit_${b}`, money(a.credit[i]!)])), over_60: money(a.gross[2]!.add(a.gross[3]!)), tenants_on_report: String(a.tenants) };
  };
  const rows: MetricRow[] = [...byProp].map(([p, a]) => ({ key: p, values: { property_code: p, ...vals(a) }, flags: a.credit.some((x) => !x.isZero()) ? ["credit_not_netted"] : [], evidenceIds: c.cite(a.lids, 2) }));
  rows.sort((a, b) => D(b.values.gross_ar).compare(D(a.values.gross_ar)));
  const tot = vals(all);
  rows.unshift({ key: "TOTAL", values: tot, flags: [], evidenceIds: [] });
  const def = METRIC_DEFINITIONS.find((d) => d.metric === "portfolio_ar")!.definition;
  return result(c, { metric: "portfolio_ar", value: date ? tot.gross_ar : null, unit: "USD", period: date, definition: def, definitionSource: "governed", flags, rows, withheld, trace: { id: `metric:portfolio_ar:${date}`, label: `Gross AR at ${date}`, formula: "Σ positive aging buckets (0–30, 31–60, 61–90, 91+); credits separate", definition: def, period: date, inputs: buckets.map((b, i) => ({ label: `Gross ${b}`, value: money(all.gross[i]!), unit: "USD" as const, evidenceIds: [] })), result: date ? tot.gross_ar : "unavailable", unit: "USD", excluded: tot.credits === "0.00" ? [] : [{ label: "Tenant credits (negative buckets)", value: tot.credits, reason: "credits are never netted against receivables" }] } });
}

const daysBetweenIso = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

/** Per-property exception counts from the exception sweep, registered by sweep.ts (kept out of this module to avoid a cycle). */
export type PropertyExceptionCounter = (store: Store, asOf: string) => Map<string, { count: number; material: number; usd: string }> | null;
let exceptionCounter: PropertyExceptionCounter | null = null;
export function setPropertyExceptionCounter(fn: PropertyExceptionCounter | null): void {
  exceptionCounter = fn;
}

/** The unrounded metric value from a debt metric's trace (the shown value is rounded to 2). */
function lastExact(r: MetricResult): string | null {
  return r.exact ?? r.value;
}

export function runMetric(store: Store, access: Access, args: MetricArgs): MetricResult {
  const c = new Ctx(store, access);
  switch (args.metric) {
    case "noi":
      return noiMetric(c, args, false);
    case "cash_noi":
      return noiMetric(c, args, true);
    case "dscr":
    case "debt_yield":
    case "ltv":
      return debtMetric(c, args);
    case "occupancy":
      return occupancyMetric(c, args);
    case "aging":
      return agingMetric(c, args);
    case "noi_bridge":
      return bridgeMetric(c, args);
    case "covenant_test":
      return covenantTest(c, args);
    case "property_screen":
      return propertyScreen(c, args);
    case "recovery_pool":
      return recoveryPoolMetric(store, access, args);
    case "debt_maturity_window":
      return debtMaturityWindow(c, args);
    case "aging_change":
      return agingChange(c, args);
    case "same_store_noi":
      return sameStoreNoi(c, args);
    case "total_basis":
      return totalBasis(c, args);
    case "portfolio_ar":
      return portfolioAr(c, args);
    default: {
      const def = METRIC_DEFINITIONS.find((d) => d.metric === args.metric)?.definition ?? "unknown metric";
      return result(c, { metric: args.metric, value: null, unit: "USD", period: "", definition: def, definitionSource: "governed", flags: ["unavailable: no recovery-pool exports in this dataset"], rows: [], withheld: [], trace: { id: `metric:${args.metric}`, label: args.metric, formula: "", definition: def, period: "", inputs: [], result: "unavailable", unit: "USD", excluded: [] } });
    }
  }
}
