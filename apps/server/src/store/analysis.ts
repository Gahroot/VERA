import { readFileSync } from "node:fs";
import { join } from "node:path";
/**
 * Generic analysis screens over the canonical store (store_analysis): each returns ranked rows with
 * exact decimal figures, totals, a CalcTrace and evidence. Nothing here knows a property, loan or
 * amount: every threshold is a parameter and every input is read from the governed views with
 * as_of and role applied.
 */
import type { CalcTrace, EvidenceRef } from "@vera/investigation";
import { Decimal } from "@vera/metric-engine";
import { toDec } from "./decimal.js";
import type { Access, Store } from "./index.js";
import { monthsEnding } from "./metrics.js";
import { LID_BASE } from "./loader.js";
import { nameKey, Reader, type Row } from "./reader.js";

export const ANALYSES = ["ic_vs_actual", "draw_eligibility", "budget_variance", "debt_by_property", "revenue_bridge", "snapshot_diff", "document_links", "rate_ratio", "recovery_detail", "refinance_sizing", "rent_at_risk", "basis_vs_noi"] as const;
export type AnalysisName = (typeof ANALYSES)[number];

export interface AnalysisArgs {
  analysis: AnalysisName;
  properties?: string[] | undefined;
  loans?: string[] | undefined;
  /** YYYY-MM: T12 end (ic_vs_actual), window end (budget_variance), register month (debt_by_property). */
  end_month?: string | undefined;
  /** budget_variance: first month of the window (default January of end_month's year). */
  start_month?: string | undefined;
  /** budget_variance: budget version (default the latest prepared version covering the window). */
  version?: string | undefined;
  /** ic_vs_actual: NOI miss below this % of underwritten (90); occupancy miss more than N points below (5); cap miss when the appraisal cap exceeds the exit cap by more than N bps (0); capex miss above this % of budget (110). */
  noi_floor_pct?: number | undefined;
  noi_tolerance_pct?: number | undefined;
  occupancy_tolerance_pts?: number | undefined;
  cap_tolerance_bps?: number | undefined;
  capex_ceiling_pct?: number | undefined;
  /** ic_vs_actual: count tenant improvements / leasing commissions against the memo capex budget (default false: tracked separately). */
  capex_includes_ti_lc?: boolean | undefined;
  /** draw_eligibility: advance rate (0.62 or 62); default the median of the loan's draw history (flagged inferred). */
  advance_rate?: number | undefined;
  /** draw_eligibility: $ a draw may exceed its eligible advance before it is flagged (default 1). */
  tolerance?: number | undefined;
  /** budget_variance: open-period expense shortfall vs budget, %, that marks expenses as likely incomplete (default 20). */
  open_gap_pct?: number | undefined;
  /** revenue_bridge: window length in months (default 3: T3) and how far back the comparison window ends (default 12: same T3 last year). */
  window_months?: number | undefined;
  /** revenue_bridge: "T3" | "T6" | "T12" (sets window_months). */
  window?: string | undefined;
  /** revenue_bridge: explicit months (YYYY-MM) for period B, and optionally A (default: each B month minus compare_months_back). */
  months_b?: string[] | undefined;
  months_a?: string[] | undefined;
  compare_months_back?: number | undefined;
  /** revenue_bridge materiality: unexplained ≥ max(materiality_abs $, materiality_pct % of prior revenue) (defaults 25000 and 2). */
  materiality_abs?: number | undefined;
  materiality_pct?: number | undefined;
  /** revenue_bridge: month (1-12) when recovery estimates are re-set annually (default 1). */
  estimate_reset_month?: number | undefined;
  /** revenue_bridge: window END months (default period_b = latest closed month, period_a = 12 months earlier). snapshot_diff: package periods or, with view, as-of dates. */
  period_a?: string | undefined;
  period_b?: string | undefined;
  /** snapshot_diff on a governed view: compare numeric columns read at as_of = period_a vs period_b, keyed by key. */
  view?: string | undefined;
  key?: string[] | undefined;
  fields?: string[] | undefined;
  /** snapshot_diff: only |delta| ≥ this (default 0, any change). */
  min_abs_delta?: number | undefined;
  /** document_links: tenant id or name to resolve (default every family with a documented parent/guarantor). */
  tenant?: string | undefined;
  include_suspected?: boolean | undefined;
  /** rate_ratio: pm_firm (default) | property_manager | asset_manager | market | property_type | vendor. */
  group_by?: string | undefined;
  categories?: string[] | undefined;
  /** rate_ratio: age band edges in years (default 10, 20, 30). */
  age_bands?: number[] | undefined;
  start_date?: string | undefined;
  end_date?: string | undefined;
  /** rate_ratio with group_by vendor: an event is an incident with estimated cost ≥ min_cost (default 10000). */
  min_cost?: number | undefined;
  /** recovery_detail: calendar year(s) (default the latest full closed year); account groups treated as variable for gross-up. */
  year?: number | undefined;
  years?: number[] | undefined;
  variable_groups?: string[] | undefined;
  /** refinance_sizing: all-in rate % (overrides index + spread), index rate % (default SOFR from the market-rate view, else 4.30), spread bps (default the loan's), amortization years (default 30; 0 = interest-only), min DSCR (1.25), min debt yield % (8), max LTV % (65), NOI window (t12). */
  rate_pct?: number | undefined;
  index_rate_pct?: number | undefined;
  spread_bps?: number | undefined;
  amortization_years?: number | undefined;
  min_dscr?: number | undefined;
  min_debt_yield_pct?: number | undefined;
  max_ltv_pct?: number | undefined;
  /** rent_at_risk: lease ids; horizons in months (default 3, 6, 12); start_month (default the month after the latest rent roll). basis_vs_noi: window start. */
  leases?: string[] | undefined;
  horizons?: number[] | undefined;
  /** basis_vs_noi: NOI change at or below this % counts as "NOI didn't rise" (default 0); basis rise must be ≥ min_basis_increase (default 0). */
  noi_flat_pct?: number | undefined;
  min_basis_increase?: number | undefined;
  limit?: number | undefined;
}

export interface AnalysisRow {
  rank: number;
  key: string;
  values: Record<string, string | null>;
  flags: string[];
  evidenceIds: string[];
}

export interface AnalysisResult {
  analysis: AnalysisName;
  asOf: string;
  period: string;
  definition: string;
  parameters: Record<string, string | null>;
  totals: Record<string, string | null>;
  rows: AnalysisRow[];
  rowCount: number;
  truncated: boolean;
  flags: string[];
  trace: CalcTrace;
  evidence: EvidenceRef[];
  /** A complete, never-truncated companion table (e.g. every IC memo's NOI gap), independent of limit. */
  detail?: { title: string; rows: Record<string, string | null>[] } | undefined;
  /** Lease-level detail behind the property rows (revenue_bridge), for the returned properties. */
  leaseDetail?: { title: string; rows: Record<string, string | null>[] } | undefined;
}

const ZERO = Decimal.parse("0");
const D = (v: unknown): Decimal => toDec(v) ?? ZERO;
const f2 = (d: Decimal | null): string | null => (d === null ? null : d.toFixed(2, "half-up"));
const s = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));
const pct = (num: Decimal, den: Decimal): Decimal | null => (den.isZero() ? null : num.multiply("100").divide(den.abs(), { scale: 12 }));
const inList = (xs: readonly unknown[]) => `(${xs.map(() => "?").join(",")})`;
const dec2 = (v: string | null | undefined): Decimal => toDec(v) ?? Decimal.parse("0");
const max0 = (d: Decimal) => (d.compare(ZERO) < 0 ? ZERO : d);
const minD = (a: Decimal, b: Decimal) => (a.compare(b) <= 0 ? a : b);
const num = (v: unknown): Decimal | null => {
  const m = /(-|\()?\s*\$?\s*([\d,]+(?:\.\d+)?)/.exec(String(v ?? ""));
  return m ? toDec(`${m[1] ? "-" : ""}${m[2]!.replace(/,/g, "")}`) : null;
};
const monthsBetween = (fromDate: string, toMonth: string) => (Number(toMonth.slice(0, 4)) - Number(fromDate.slice(0, 4))) * 12 + Number(toMonth.slice(5, 7)) - Number(fromDate.slice(5, 7));
function median(xs: Decimal[]): Decimal | null {
  if (!xs.length) return null;
  const a = [...xs].sort((x, y) => x.compare(y));
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m]! : a[m - 1]!.add(a[m]!).divide("2", { scale: 12 });
}

interface Pending {
  key: string;
  values: Record<string, string | null>;
  flags: string[];
  lids: unknown[];
  sort: (number | string)[];
}

class Ctx extends Reader {
  constructor(store: Store, access: Access, readonly args: AnalysisArgs) {
    super(store, access);
  }
  /** Lineage ids to evidence; review-snapshot values (not resolved by Store.evidence) are cited from the package file and JSON path. */
  override cite(lids: unknown[], max = 25): string[] {
    const ids = super.cite(lids, max);
    for (const lid of lids) {
      if (ids.length >= max || (typeof lid !== "number" && typeof lid !== "bigint")) continue;
      const n = Number(lid);
      const f = this.store.raw.files[Math.floor(n / LID_BASE) - 1];
      if (f?.table !== "review_snapshot_raw") continue;
      const ord = n % LID_BASE;
      const r = this.q("SELECT package, period, prepared_date, field, value FROM review_snapshots WHERE _lid = ?", n)[0];
      const id = f.evidenceIds[ord];
      if (!r || !id || ids.includes(id)) continue;
      this.ev.set(id, { id, system: "tracker", recordType: f.recordType, file: f.file, locator: f.locators[ord] ?? `entry ${ord}`, excerpt: `${r.field}: ${r.value}`, asOf: String(r.prepared_date ?? r.period ?? ""), title: `Review package ${r.package} (${r.period})` });
      ids.push(id);
    }
    return ids;
  }
  want(p: unknown): boolean {
    return !this.args.properties?.length || this.args.properties.includes(String(p));
  }
  latestClosedMonth(): string {
    if (this.has("close_status")) {
      const r = this.qAll("SELECT period, sum(status_at_as_of = 'closed') AS closed FROM close_status GROUP BY period ORDER BY period DESC");
      const best = Math.max(0, ...r.map((x) => Number(x.closed)));
      const hit = r.find((x) => best > 0 && Number(x.closed) >= 0.9 * best);
      if (hit) return String(hit.period);
    }
    return String(this.qAll("SELECT max(month) AS m FROM income_statement")[0]?.m ?? this.access.asOf.slice(0, 7));
  }
  /** chart account → revenue | opex for NOI accounts. */
  noiAccounts(): Map<string, "revenue" | "opex"> {
    const m = new Map<string, "revenue" | "opex">();
    for (const c of this.q("SELECT CAST(account AS TEXT) AS a, category, in_noi FROM chart_of_accounts")) {
      if (String(c.in_noi ?? "").toUpperCase() !== "Y") continue;
      m.set(String(c.a), /revenue|income/i.test(String(c.category)) && !/expense/i.test(String(c.category)) ? "revenue" : "opex");
    }
    return m;
  }
  finish(name: AnalysisName, period: string, definition: string, parameters: Record<string, string | null>, totals: Record<string, string | null>, pending: Pending[], flags: string[], trace: Omit<CalcTrace, "inputs" | "period" | "definition"> & { inputs?: CalcTrace["inputs"] }, inputOf: (p: Pending) => CalcTrace["inputs"][number] | null): AnalysisResult {
    const cmp = (a: Pending, b: Pending) => {
      for (let i = 0; i < Math.max(a.sort.length, b.sort.length); i++) {
        const x = a.sort[i]!;
        const y = b.sort[i]!;
        if (x === y) continue;
        return typeof x === "number" && typeof y === "number" ? y - x : String(x) < String(y) ? -1 : 1;
      }
      return a.key < b.key ? -1 : 1;
    };
    pending.sort(cmp);
    const limit = Math.max(1, Math.min(this.args.limit ?? 25, 500));
    const rows = pending.slice(0, limit).map((p, i) => ({ rank: i + 1, key: p.key, values: p.values, flags: p.flags, evidenceIds: this.cite(p.lids, 6) }));
    const inputs = trace.inputs ?? pending.slice(0, limit).map((p, i) => { const x = inputOf(p); return x ? { ...x, evidenceIds: rows[i]!.evidenceIds } : null; }).filter((x): x is CalcTrace["inputs"][number] => !!x);
    return { analysis: name, asOf: this.access.asOf, period, definition, parameters, totals, rows, rowCount: pending.length, truncated: pending.length > limit, flags, trace: { ...trace, inputs, period, definition }, evidence: this.evidence() };
  }
}

/* --------------------------------------------------------------- ic_vs_actual */

function icVsActual(c: Ctx): AnalysisResult {
  const a = c.args;
  const end = a.end_month ?? c.latestClosedMonth();
  const months = monthsEnding(end, 12);
  const tol = { noi: D(String(a.noi_floor_pct ?? 90)), occ: D(String(a.occupancy_tolerance_pts ?? 5)), cap: D(String(a.cap_tolerance_bps ?? 0)), capex: D(String(a.capex_ceiling_pct ?? 110)) };
  const withTi = a.capex_includes_ti_lc === true;
  const flags: string[] = [];
  // underwriting tables from executed IC memos (latest per property)
  const memo = new Map<string, { lid: unknown; doc: string; date: string; t: Map<string, string> }>();
  for (const m of c.q("SELECT c._lid AS lid, d.doc_id, d.property_code AS p, d.effective_date AS d, c.text FROM clauses c JOIN documents d ON d.doc_id = c.doc_id WHERE d.doc_type = 'ic_memo' AND d.executed = 1 AND c.text LIKE '%|%Purchase price%|%'")) {
    if (!c.want(m.p)) continue;
    const t = new Map<string, string>();
    for (const x of String(m.text).matchAll(/^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|/gm)) t.set(x[1]!.toLowerCase(), x[2]!);
    const prev = memo.get(String(m.p));
    if (!prev || String(m.d ?? "") >= prev.date) memo.set(String(m.p), { lid: m.lid, doc: String(m.doc_id), date: String(m.d ?? ""), t });
  }
  const props = [...memo.keys()];
  if (!props.length) flags.push("no_executed_ic_memos_with_underwriting");
  const accts = c.noiAccounts();
  const act = new Map<string, { rev: Decimal; opex: Decimal; months: Set<string>; lids: unknown[] }>();
  for (const r of c.q(`SELECT _lid, property_code AS p, month, CAST(account AS TEXT) AS a, amount FROM income_statement WHERE month IN ${inList(months)}`, ...months)) {
    const k = accts.get(String(r.a));
    if (!k || !memo.has(String(r.p))) continue;
    const e = act.get(String(r.p)) ?? { rev: ZERO, opex: ZERO, months: new Set(), lids: [] };
    e.months.add(String(r.month));
    if (k === "revenue") e.rev = e.rev.add(D(r.amount));
    else e.opex = e.opex.add(D(r.amount));
    if (e.lids.length < 2) e.lids.push(r._lid);
    act.set(String(r.p), e);
  }
  const occ = new Map<string, Row>();
  for (const r of c.q("SELECT rr.property_code AS p, rr.month AS m, sum(rr.area_sf) AS tot, sum(CASE WHEN lower(COALESCE(rr.status, '')) LIKE '%vacant%' THEN 0 ELSE rr.area_sf END) AS occ, min(rr._lid) AS lid FROM rent_roll rr JOIN (SELECT property_code, max(month) AS m FROM rent_roll WHERE month <= ? GROUP BY property_code) x ON x.property_code = rr.property_code AND x.m = rr.month GROUP BY rr.property_code", c.access.asOf.slice(0, 7))) occ.set(String(r.p), r);
  const val = new Map<string, Row>();
  for (const v of c.q("SELECT _lid, property_code AS p, valuation_date, cap_rate, source_type FROM valuations WHERE cap_rate IS NOT NULL ORDER BY valuation_date")) {
    // appraisals only: internal marks are not an appraisal cap
    if (/external|apprais/i.test(String(v.source_type ?? ""))) val.set(String(v.p), v);
  }
  const basis = new Map<string, { total: Decimal; capex: Decimal; tilc: Decimal; acq: string | null; price: Decimal | null; lids: unknown[] }>();
  for (const b of c.q("SELECT _lid, property_code AS p, effective_date AS d, category, event, reference, amount, acquisition_price FROM basis ORDER BY effective_date")) {
    const e = basis.get(String(b.p)) ?? { total: ZERO, capex: ZERO, tilc: ZERO, acq: null, price: null, lids: [] };
    e.total = e.total.add(D(b.amount));
    if (/acquisition/i.test(String(b.event ?? "")) && !e.acq) {
      e.acq = s(b.d);
      e.lids.push(b._lid);
    }
    const ev = String(b.event ?? "");
    if (/capital|improvement|construction/i.test(String(b.category ?? "")) && !/disposal|sale/i.test(ev)) {
      // memo capex budgets cover building capital work; TI and leasing commissions are leasing costs, tracked separately unless told otherwise
      if (/tenant improvement|leasing commission|\bTI\b|\bLC\b/i.test(`${ev} ${b.reference ?? ""}`.replace(/TI-|LC-/g, " TI ")) && !withTi) e.tilc = e.tilc.add(D(b.amount));
      else e.capex = e.capex.add(D(b.amount));
    }
    if (b.acquisition_price !== null && b.acquisition_price !== undefined) e.price = D(b.acquisition_price);
    basis.set(String(b.p), e);
  }
  const pending: Pending[] = [];
  const excluded: CalcTrace["excluded"] = [];
  const miss = { noi: 0, occupancy: 0, exit_cap: 0, capex: 0 };
  let uwSum = ZERO;
  let actSum = ZERO;
  for (const p of props) {
    const m = memo.get(p)!;
    const e = act.get(p);
    if (!e || e.months.size < 12) {
      excluded.push({ label: p, reason: `no complete T12 actuals ending ${end} (${e?.months.size ?? 0} months)` });
      continue;
    }
    const f: string[] = [];
    const b = basis.get(p);
    const acq = b?.acq ?? m.date;
    const held = monthsBetween(acq, end);
    const years = [...m.t.keys()].map((k) => /^year-?(\d+) noi$/.exec(k)).filter((x): x is RegExpExecArray => !!x).map((x) => Number(x[1])).sort((x, y) => x - y);
    let yr = Math.max(1, Math.floor(held / 12));
    if (years.length && yr > years[years.length - 1]!) {
      f.push(`beyond_underwriting_years:held ${held} months, compared with year ${years[years.length - 1]}`);
      yr = years[years.length - 1]!;
    }
    const uwNoi = num(m.t.get(`year-${yr} noi`));
    const actNoi = e.rev.subtract(e.opex);
    const v: Record<string, string | null> = { ic_memo: m.doc, acquired: acq, months_held: String(held), underwriting_year: String(yr) };
    let misses = 0;
    const test = (name: keyof typeof miss, ok: boolean | null) => {
      v[`${name}_test`] = ok === null ? "n/a" : ok ? "pass" : "miss";
      if (ok === false) {
        misses++;
        miss[name]++;
      }
    };
    v.uw_noi = f2(uwNoi);
    v.actual_t12_noi = f2(actNoi);
    let noiPct: Decimal | null = null;
    if (uwNoi) {
      const d = actNoi.subtract(uwNoi);
      noiPct = pct(d, uwNoi);
      v.noi_delta = f2(d);
      v.noi_delta_pct = noiPct?.toFixed(2, "half-up") ?? null;
      // floor = underwritten − (100 − floor%) of |underwritten| (equals floor% × underwritten when positive)
      test("noi", actNoi.compare(uwNoi.subtract(uwNoi.abs().multiply(Decimal.parse("100").subtract(tol.noi)).divide("100", { scale: 12 }))) >= 0);
      uwSum = uwSum.add(uwNoi);
      actSum = actSum.add(actNoi);
    } else test("noi", null);
    const uwOcc = num(m.t.get("stabilized occupancy"));
    const leaseUp = Number(num(m.t.get("lease-up period"))?.toString() ?? "0");
    const o = occ.get(p);
    const aOcc = o && !D(o.tot).isZero() ? D(o.occ).multiply("100").divide(D(o.tot), { scale: 12 }) : null;
    v.uw_occupancy_pct = uwOcc?.toString() ?? null;
    v.actual_occupancy_pct = aOcc?.toFixed(1, "half-up") ?? null;
    v.occupancy_month = s(o?.m);
    v.lease_up_months = String(leaseUp);
    if (uwOcc && aOcc) {
      v.occupancy_delta_pts = aOcc.subtract(uwOcc).toFixed(1, "half-up");
      test("occupancy", held < leaseUp ? null : aOcc.add(tol.occ).compare(uwOcc) >= 0);
      if (held < leaseUp) f.push(`in_lease_up:${held} of ${leaseUp} months`);
    } else test("occupancy", null);
    const uwCap = num(m.t.get("exit cap rate"));
    const vr = val.get(p);
    const cap = vr ? D(vr.cap_rate) : null;
    v.uw_exit_cap_pct = uwCap?.toString() ?? null;
    v.latest_cap_pct = cap?.toString() ?? null;
    v.valuation = vr ? `${vr.valuation_date} ${vr.source_type}` : null;
    if (!vr) f.push("no_external_appraisal");
    if (uwCap && cap) {
      const bps = cap.subtract(uwCap).multiply("100");
      v.cap_delta_bps = bps.toFixed(0, "half-up");
      test("exit_cap", bps.compare(tol.cap) <= 0);
    } else test("exit_cap", null);
    const uwCapex = num(m.t.get("capex budget"));
    v.capex_budget = f2(uwCapex);
    v.capex_spent = b ? f2(b.capex) : null;
    v.ti_lc_spent_separately = b && !withTi ? f2(b.tilc) : null;
    if (uwCapex && b) {
      v.capex_delta = f2(b.capex.subtract(uwCapex));
      test("capex", b.capex.compare(uwCapex.multiply(tol.capex).divide("100", { scale: 12 })) <= 0);
    } else test("capex", null);
    const price = num(m.t.get("purchase price"));
    v.uw_price = f2(price);
    v.recorded_price = f2(b?.price ?? null);
    v.basis = b ? f2(b.total) : null;
    v.basis_vs_uw_price = price && b ? f2(b.total.subtract(price)) : null;
    if (price && b?.price && !price.equals(b.price)) f.push("recorded_price_differs_from_ic_memo");
    v.misses = String(misses);
    pending.push({ key: p, values: v, flags: f, lids: [m.lid, ...e.lids, o?.lid, vr?._lid, ...(b?.lids ?? [])], sort: [misses, -Number(noiPct?.toFixed(4, "half-up") ?? "0") ] });
  }
  if (excluded.length) flags.push(`excluded_properties:${excluded.length}`);
  // every IC memo: NOI gap vs the memo's underwritten NOI for the hold year. Properties without a full T12 at end_month
  // (sold, or acquired later) use the last 12 months of actuals they have, labelled with that window.
  const tested = new Map(pending.map((x) => [x.key, x]));
  const fallback = new Map<string, Map<string, Decimal>>();
  const missing = props.filter((p) => !tested.has(p));
  if (missing.length)
    for (const r of c.q(`SELECT property_code AS p, month, CAST(account AS TEXT) AS a, amount FROM income_statement WHERE month <= ? AND property_code IN ${inList(missing)}`, end, ...missing)) {
      const k = accts.get(String(r.a));
      if (!k) continue;
      const pm = fallback.get(String(r.p)) ?? new Map<string, Decimal>();
      pm.set(String(r.month), (pm.get(String(r.month)) ?? ZERO).add(k === "revenue" ? D(r.amount) : D(r.amount).negate()));
      fallback.set(String(r.p), pm);
    }
  const sold = new Map(missing.length ? c.q(`SELECT property_code AS p, disposition_date AS d FROM properties WHERE disposition_date IS NOT NULL AND property_code IN ${inList(missing)}`, ...missing).map((r) => [String(r.p), String(r.d)]) : []);
  const memoRows: Record<string, string | null>[] = [];
  for (const p of props) {
    const m = memo.get(p)!;
    const x = tested.get(p);
    if (x) {
      memoRows.push({ ic_memo: m.doc, property_code: p, t12_end: end, underwriting_year: x.values.underwriting_year ?? null, uw_noi: x.values.uw_noi ?? null, actual_t12_noi: x.values.actual_t12_noi ?? null, noi_gap: x.values.noi_delta ?? null, noi_gap_pct: x.values.noi_delta_pct ?? null, noi_test: x.values.noi_test ?? null, note: null });
      continue;
    }
    const pm = fallback.get(p);
    const ms = [...(pm?.keys() ?? [])].sort().slice(-12);
    const tEnd = ms[ms.length - 1] ?? null;
    const b = basis.get(p);
    const acq = b?.acq ?? m.date;
    const years = [...m.t.keys()].map((k) => /^year-?(\d+) noi$/.exec(k)).filter((y): y is RegExpExecArray => !!y).map((y) => Number(y[1]));
    if (!pm || ms.length < 12 || !tEnd || monthsBetween(`${ms[0]}-01`, tEnd) !== 11) {
      memoRows.push({ ic_memo: m.doc, property_code: p, t12_end: null, underwriting_year: "1", uw_noi: f2(num(m.t.get("year-1 noi"))), actual_t12_noi: null, noi_gap: null, noi_gap_pct: null, noi_test: "n/a", note: `only ${ms.length} month(s) of actuals in the store through ${end}${sold.get(p) ? ` (sold ${sold.get(p)})` : ""}: no T12` });
      continue;
    }
    const yr = Math.min(Math.max(1, Math.floor(monthsBetween(acq, tEnd) / 12)), Math.max(1, ...years));
    const uw = num(m.t.get(`year-${yr} noi`));
    const actual = ms.reduce((y, mm) => y.add(pm.get(mm)!), ZERO);
    const gap = uw ? actual.subtract(uw) : null;
    memoRows.push({ ic_memo: m.doc, property_code: p, t12_end: tEnd, underwriting_year: String(yr), uw_noi: f2(uw), actual_t12_noi: f2(actual), noi_gap: f2(gap), noi_gap_pct: gap && uw ? (pct(gap, uw)?.toFixed(2, "half-up") ?? null) : null, noi_test: uw ? (actual.compare(uw.subtract(uw.abs().multiply(Decimal.parse("100").subtract(tol.noi)).divide("100", { scale: 12 }))) >= 0 ? "pass" : "miss") : "n/a", note: `last full T12 of actuals ends ${tEnd}, not ${end}${sold.get(p) ? ` (sold ${sold.get(p)})` : ""}` });
  }
  memoRows.sort((x, y) => (x.property_code! < y.property_code! ? -1 : 1));
  const totals = { ic_memos: String(memoRows.length), memo_noi_gaps_computed: String(memoRows.filter((r) => r.noi_gap !== null).length), properties_tested: String(pending.length), missing_3_or_more: String(pending.filter((p) => Number(p.values.misses) >= 3).length), noi_misses: String(miss.noi), occupancy_misses: String(miss.occupancy), exit_cap_misses: String(miss.exit_cap), capex_misses: String(miss.capex), uw_noi_total: f2(uwSum), actual_t12_noi_total: f2(actSum), noi_delta_total: f2(actSum.subtract(uwSum)) };
  const def = "Per acquisition, the executed IC memo's underwriting table vs actuals: T12 accrual NOI (income statement, NOI accounts) vs the underwritten NOI for the hold year (capped at the last underwritten year); physical occupancy (latest rent roll) vs stabilized occupancy (n/a during lease-up); latest valuation cap rate (external preferred) vs exit cap; capital improvements and construction in the basis ledger (tenant improvements and leasing commissions tracked separately unless capex_includes_ti_lc) vs capex budget; basis vs price. Defaults: NOI miss when T12 < noi_floor_pct (90)% of underwritten; occupancy miss when more than occupancy_tolerance_pts (5) below; cap miss when the latest cap exceeds the exit cap by more than cap_tolerance_bps (0); capex miss when spent > capex_ceiling_pct (110)% of budget.";
  const res = c.finish("ic_vs_actual", `T12 ending ${end}`, def, { end_month: end, noi_floor_pct: tol.noi.toString(), occupancy_tolerance_pts: tol.occ.toString(), cap_tolerance_bps: tol.cap.toString(), capex_ceiling_pct: tol.capex.toString(), capex_includes_ti_lc: String(withTi) }, totals, pending, flags, { id: `analysis:ic_vs_actual:${end}`, label: `IC underwriting vs actual, T12 ending ${end}`, formula: "Σ actual T12 NOI − Σ underwritten NOI (properties with both)", result: totals.noi_delta_total ?? "unavailable", unit: "USD", excluded }, (p) => (p.values.noi_delta ? { label: `${p.key} T12 NOI ${p.values.actual_t12_noi} vs underwritten ${p.values.uw_noi} (year ${p.values.underwriting_year})`, value: p.values.noi_delta, unit: "USD", evidenceIds: [] } : null));
  res.detail = { title: "Every executed IC memo: actual T12 NOI − underwritten NOI for the hold year", rows: memoRows };
  return res;
}

/* ------------------------------------------------------------ draw_eligibility */

function drawEligibility(c: Ctx): AnalysisResult {
  const a = c.args;
  const tol = D(String(a.tolerance ?? 1));
  const given = a.advance_rate === undefined ? null : D(String(a.advance_rate > 1 ? a.advance_rate / 100 : a.advance_rate));
  const flags: string[] = [];
  const draws = c.q("SELECT _lid, draw_id, loan_id, job_id, property_code AS p, CAST(draw_number AS INTEGER) AS n, requested_date, requested, funded, eligible_costs_to_date AS e, status, loan_commitment FROM draws ORDER BY loan_id, n").filter((d) => c.want(d.p) && (!a.loans?.length || a.loans.includes(String(d.loan_id))));
  const byLoan = new Map<string, Row[]>();
  for (const d of draws) byLoan.set(String(d.loan_id), [...(byLoan.get(String(d.loan_id)) ?? []), d]);
  const principal = new Map<string, Row>();
  if (c.has("loan_terms")) for (const t of c.q("SELECT _lid, loan_id, value, doc_id, clause_ref, effective_date FROM loan_terms WHERE field = 'principal' AND executed = 1 ORDER BY effective_date")) principal.set(String(t.loan_id), t);
  // construction facilities state the commitment as "advance up to $X" in the executed loan agreement
  const loanIds = [...byLoan.keys()];
  if (loanIds.length && c.has("clauses"))
    for (const cl of c.q(`SELECT c._lid, c.text, c.ref AS clause_ref, d.doc_id, d.loan_id FROM clauses c JOIN documents d ON d.doc_id = c.doc_id WHERE d.executed = 1 AND d.loan_id IN ${inList(loanIds)} AND (c.text LIKE '%advance up to%' OR c.text LIKE '%loan of $%') ORDER BY d.effective_date`, ...loanIds)) {
      const m = /(?:advance up to|loan of) \$([\d,]+(?:\.\d+)?)/i.exec(String(cl.text));
      if (m) principal.set(String(cl.loan_id), { _lid: cl._lid, loan_id: cl.loan_id, value: m[1]!.replace(/,/g, ""), doc_id: cl.doc_id, clause_ref: cl.clause_ref });
    }
  const jobs = new Map<string, { revised: Decimal; approved: Decimal; invoiced: Decimal; committed: Decimal; status: string; p: string; loan: string | null; lids: unknown[] }>();
  for (const j of c.q("SELECT _lid, job_id, property_code, loan_id, status, revised_budget, approved_budget, invoiced_to_date, committed FROM job_cost")) {
    const e = jobs.get(String(j.job_id)) ?? { revised: ZERO, approved: ZERO, invoiced: ZERO, committed: ZERO, status: String(j.status ?? ""), p: String(j.property_code ?? ""), loan: s(j.loan_id), lids: [] };
    e.revised = e.revised.add(D(j.revised_budget));
    e.invoiced = e.invoiced.add(D(j.invoiced_to_date));
    e.committed = e.committed.add(D(j.committed));
    if (D(j.approved_budget).compare(e.approved) > 0) e.approved = D(j.approved_budget);
    if (e.lids.length < 2) e.lids.push(j._lid);
    jobs.set(String(j.job_id), e);
  }
  const pending: Pending[] = [];
  const tot = { commitment: ZERO, funded: ZERO, undrawn: ZERO, remaining: ZERO, gap: ZERO, loanShortfall: ZERO, equityNeeded: ZERO, ahead: ZERO, aheadDraws: 0, onHold: ZERO, onHoldJobs: 0 };
  for (const [loan, ds] of byLoan) {
    const rates: Decimal[] = [];
    let prevE = ZERO;
    const incs: { d: Row; inc: Decimal }[] = [];
    for (const d of ds) {
      const inc = D(d.e).subtract(prevE);
      prevE = D(d.e);
      incs.push({ d, inc });
      if (inc.compare(ZERO) > 0 && D(d.requested).compare(ZERO) > 0) rates.push(D(d.requested).divide(inc, { scale: 12 }));
    }
    const inferred = median(rates);
    const rate = given ?? inferred;
    const lf: string[] = [];
    if (!given) lf.push(inferred ? "advance_rate_inferred_from_draw_history_median" : "advance_rate_unavailable");
    if (!rate) {
      flags.push(`no_rate:${loan}`);
      continue;
    }
    const pr = principal.get(loan);
    const commitment = pr ? D(pr.value) : D(ds[ds.length - 1]!.loan_commitment);
    if (!pr) lf.push("commitment_from_draw_log_not_executed_document");
    let funded = ZERO;
    let cumReq = ZERO;
    let aheadCount = 0;
    let aheadAmt = ZERO;
    let worstCum = ZERO;
    const aheadDraws: string[] = [];
    for (const { d, inc } of incs) {
      funded = funded.add(D(d.funded));
      if (!/reject|denied|cancel/i.test(String(d.status ?? ""))) cumReq = cumReq.add(D(d.requested));
      const over = D(d.requested).subtract(max0(inc).multiply(rate));
      const cumOver = cumReq.subtract(D(d.e).multiply(rate));
      if (cumOver.compare(worstCum) > 0) worstCum = cumOver;
      if (over.compare(tol) > 0) {
        aheadCount++;
        aheadAmt = aheadAmt.add(over);
        aheadDraws.push(String(d.draw_id));
        pending.push({ key: String(d.draw_id), values: { type: "draw", loan_id: loan, draw_number: s(d.n), requested_date: s(d.requested_date), status: s(d.status), requested: f2(D(d.requested)), incremental_eligible_cost: f2(inc), advance_rate: rate.toFixed(4, "half-up"), eligible_advance: f2(max0(inc).multiply(rate)), ahead_of_eligible: f2(over), cumulative_requested: f2(cumReq), cumulative_eligible_advance: f2(D(d.e).multiply(rate)), cumulative_ahead: f2(cumOver) }, flags: lf.filter((x) => /inferred/.test(x)), lids: [d._lid], sort: [0, Number(over.toFixed(2, "half-up"))] });
      }
    }
    const last = ds[ds.length - 1]!;
    const eligible = D(last.e);
    const job = jobs.get(String(last.job_id));
    const budget = job?.revised ?? null;
    const remaining = budget ? max0(budget.subtract(eligible)) : null;
    const undrawn = max0(commitment.subtract(funded));
    const pendingReq = ds.filter((d) => /pending|submitted|requested/i.test(String(d.status ?? ""))).reduce((x, d) => x.add(D(d.requested)), ZERO);
    const loanShare = remaining ? remaining.multiply(rate) : null;
    const shortfall = loanShare ? max0(loanShare.subtract(undrawn)) : null;
    const equityNeeded = remaining ? remaining.subtract(minD(undrawn, remaining)) : null;
    if (!job) lf.push("no_job_cost_budget");
    if (job && job.revised.compare(job.approved) > 0) lf.push(`budget_overrun:${f2(job.revised.subtract(job.approved))}`);
    tot.commitment = tot.commitment.add(commitment);
    tot.funded = tot.funded.add(funded);
    tot.undrawn = tot.undrawn.add(undrawn);
    tot.remaining = tot.remaining.add(remaining ?? ZERO);
    const gapAmt = remaining ? remaining.subtract(undrawn) : null;
    tot.gap = tot.gap.add(gapAmt ? max0(gapAmt) : ZERO);
    tot.loanShortfall = tot.loanShortfall.add(shortfall ?? ZERO);
    tot.equityNeeded = tot.equityNeeded.add(equityNeeded ?? ZERO);
    tot.ahead = tot.ahead.add(aheadAmt);
    tot.aheadDraws += aheadCount;
    pending.push({
      key: loan,
      values: { type: "loan", job_id: s(last.job_id), property_code: s(last.p), advance_rate: rate.toFixed(4, "half-up"), advance_rate_source: given ? "parameter" : "inferred (median of draw history)", inferred_rate: inferred?.toFixed(4, "half-up") ?? null, draws: String(ds.length), commitment: f2(commitment), commitment_source: pr ? `${pr.doc_id} ${pr.clause_ref ?? ""}`.trim() : "draw log", funded_to_date: f2(funded), undrawn_commitment: f2(undrawn), funding_gap: f2(gapAmt ? max0(gapAmt) : null), remaining_minus_undrawn: f2(gapAmt), pending_requests: f2(pendingReq), eligible_cost_to_date: f2(eligible), equity_in_to_date: f2(eligible.subtract(funded)), approved_budget: f2(job?.approved ?? null), revised_budget: f2(budget), remaining_cost: f2(remaining), loan_share_of_remaining: f2(loanShare), loan_funding_shortfall: f2(shortfall), equity_required_to_complete: f2(equityNeeded), draws_ahead: String(aheadCount), ahead_amount: f2(aheadAmt), max_cumulative_ahead: f2(worstCum), draws_ahead_ids: aheadDraws.join(" ") || null },
      flags: lf,
      lids: [pr?._lid, last._lid, ...(job?.lids ?? [])],
      sort: [2, Number((gapAmt ?? ZERO).toFixed(2, "half-up")), Number(aheadAmt.toFixed(2, "half-up"))],
    });
  }
  // on-hold projects: committed but not yet invoiced (POs still open while work is stopped)
  for (const [job, j] of jobs) {
    if (!/hold|suspend|paus/i.test(j.status) || !c.want(j.p) || (a.loans?.length && !(j.loan && a.loans.includes(j.loan)))) continue;
    const unspent = max0(j.committed.subtract(j.invoiced));
    tot.onHold = tot.onHold.add(unspent);
    tot.onHoldJobs++;
    pending.push({ key: job, values: { type: "on_hold_project", property_code: j.p, loan_id: j.loan, status: j.status, revised_budget: f2(j.revised), committed: f2(j.committed), invoiced_to_date: f2(j.invoiced), unspent_commitments: f2(unspent), uncommitted_budget: f2(max0(j.revised.subtract(j.committed))) }, flags: [`on_hold_with_open_commitments:${f2(unspent)}`], lids: j.lids, sort: [1, Number(unspent.toFixed(2, "half-up"))] });
  }
  const totals = { loans: String(byLoan.size), commitment: f2(tot.commitment), funded_to_date: f2(tot.funded), undrawn_commitment: f2(tot.undrawn), remaining_cost: f2(tot.remaining), funding_gap: f2(tot.gap), on_hold_projects: String(tot.onHoldJobs), on_hold_unspent_commitments: f2(tot.onHold), loan_funding_shortfall: f2(tot.loanShortfall), equity_required_to_complete: f2(tot.equityNeeded), draws_ahead: String(tot.aheadDraws), ahead_amount: f2(tot.ahead) };
  const def = "Each draw vs its eligible advance = incremental eligible cost (eligible costs to date, net of retainage, minus the prior draw's) × advance rate (parameter, else the median requested ÷ incremental eligible cost over the loan's draws, flagged inferred). Funding: remaining cost = revised job budget − eligible cost to date; loan share = remaining × rate; funding gap = max(0, remaining cost − undrawn commitment) (commitment from the executed loan agreement − funded), the headline shortfall; advance-rate view: loan share = remaining × rate, loan funding shortfall = loan share − undrawn; equity required = remaining − undrawn. On-hold projects (job status on hold): unspent commitments = committed − invoiced to date.";
  return c.finish("draw_eligibility", `draws through ${c.access.asOf}`, def, { advance_rate: given?.toString() ?? "inferred", tolerance: tol.toString() }, totals, pending, flags, { id: "analysis:draw_eligibility", label: "Construction draws vs eligible cost and funding gap", formula: "Σ loans max(0, (revised budget − eligible cost to date) − (commitment − funded))", result: totals.funding_gap ?? "0.00", unit: "USD", excluded: [] }, (p) => (p.values.type === "loan" ? { label: `${p.key} funding gap (remaining ${p.values.remaining_cost} − undrawn ${p.values.undrawn_commitment}; advance-rate shortfall ${p.values.loan_funding_shortfall})`, value: p.values.funding_gap ?? "0.00", unit: "USD", evidenceIds: [] } : null));
}

/* ------------------------------------------------------------- budget_variance */

function budgetVariance(c: Ctx): AnalysisResult {
  const a = c.args;
  const end = a.end_month ?? String(c.q("SELECT max(month) AS m FROM income_statement WHERE month <= ?", c.access.asOf.slice(0, 7))[0]?.m ?? c.access.asOf.slice(0, 7));
  const start = a.start_month ?? `${end.slice(0, 4)}-01`;
  const months = monthsEnding(end, Math.max(1, monthsBetween(`${start}-01`, end) + 1));
  const gap = D(String(a.open_gap_pct ?? 20));
  const flags: string[] = [];
  // budget in effect per property-month: the latest-prepared version known at as_of (a reforecast when one exists, else the original), unless a version is given
  const inEffect = new Map<string, { version: string; pd: string }>();
  for (const v of c.q(`SELECT property_code AS p, month, version, max(prepared_date) AS pd FROM budgets WHERE month IN ${inList(months)}${a.version ? " AND version = ?" : ""} GROUP BY property_code, month, version`, ...months, ...(a.version ? [a.version] : []))) {
    const k = `${v.p}|${v.month}`;
    const cur = inEffect.get(k);
    if (!cur || String(v.pd ?? "") > cur.pd) inEffect.set(k, { version: String(v.version), pd: String(v.pd ?? "") });
  }
  const versionUse = new Map<string, number>();
  for (const v of inEffect.values()) versionUse.set(v.version, (versionUse.get(v.version) ?? 0) + 1);
  const version = a.version ?? (versionUse.size ? `latest in effect per property-month (${[...versionUse].map(([k, n]) => `${k}: ${n}`).join(", ")})` : "");
  if (!inEffect.size) flags.push("no_budget_for_window");
  const accts = c.noiAccounts();
  type Cell = { arev: Decimal; aopex: Decimal; brev: Decimal; bopex: Decimal; lines: number; actual: boolean; lids: unknown[] };
  const cells = new Map<string, Map<string, Cell>>();
  const cell = (p: string, m: string) => {
    let pm = cells.get(p);
    if (!pm) cells.set(p, (pm = new Map()));
    let x = pm.get(m);
    if (!x) pm.set(m, (x = { arev: ZERO, aopex: ZERO, brev: ZERO, bopex: ZERO, lines: 0, actual: false, lids: [] }));
    return x;
  };
  for (const r of c.q(`SELECT _lid, property_code AS p, month, CAST(account AS TEXT) AS a, amount FROM income_statement WHERE month IN ${inList(months)}`, ...months)) {
    const k = accts.get(String(r.a));
    if (!k || !c.want(r.p)) continue;
    const x = cell(String(r.p), String(r.month));
    x.actual = true;
    if (k === "revenue") x.arev = x.arev.add(D(r.amount));
    else {
      x.aopex = x.aopex.add(D(r.amount));
      x.lines++;
    }
    if (x.lids.length < 1) x.lids.push(r._lid);
  }
  for (const r of c.q(`SELECT _lid, property_code AS p, month, CAST(account AS TEXT) AS a, amount, version FROM budgets WHERE month IN ${inList(months)}`, ...months)) {
    const k = accts.get(String(r.a));
    if (!k || !c.want(r.p) || inEffect.get(`${r.p}|${r.month}`)?.version !== String(r.version)) continue;
    const x = cell(String(r.p), String(r.month));
    if (k === "revenue") x.brev = x.brev.add(D(r.amount));
    else x.bopex = x.bopex.add(D(r.amount));
    if (x.lids.length < 2) x.lids.push(r._lid);
  }
  const close = new Map<string, Row>();
  for (const r of c.q(`SELECT _lid, property_code AS p, period, status_at_as_of AS st FROM close_status WHERE period IN ${inList(months)}`, ...months)) close.set(`${r.p}|${r.period}`, r);
  const pending: Pending[] = [];
  const T = { closedVar: ZERO, openVar: ZERO, suspect: ZERO, openPM: 0, closedPM: 0, flaggedPM: 0 };
  for (const [p, pm] of cells) {
    const sums = { closed: { a: ZERO, b: ZERO }, open: { a: ZERO, b: ZERO } };
    let suspect = ZERO;
    const f: string[] = [];
    const lids: unknown[] = [];
    const closedLines = [...pm].filter(([m, x]) => x.actual && close.get(`${p}|${m}`)?.st === "closed").map(([, x]) => x.lines).sort((x, y) => x - y);
    const typical = closedLines.length ? closedLines[Math.floor(closedLines.length / 2)]! : 0;
    const openMonths: string[] = [];
    for (const [m, x] of [...pm].sort()) {
      if (!x.actual) continue;
      const cs = close.get(`${p}|${m}`);
      const isClosed = cs?.st === "closed";
      const noiA = x.arev.subtract(x.aopex);
      const noiB = x.brev.subtract(x.bopex);
      const side = isClosed ? sums.closed : sums.open;
      side.a = side.a.add(noiA);
      side.b = side.b.add(noiB);
      if (isClosed) T.closedPM++;
      else {
        T.openPM++;
        openMonths.push(m);
        if (!cs) f.push(`no_close_record:${m}`);
        const beat = x.bopex.subtract(x.aopex);
        const fewer = typical > 0 && x.lines < typical;
        const big = !x.bopex.isZero() && beat.compare(x.bopex.multiply(gap).divide("100", { scale: 12 })) > 0;
        if (beat.compare(ZERO) > 0 && (fewer || big)) {
          suspect = suspect.add(beat);
          T.flaggedPM++;
          f.push(`expenses_likely_incomplete:${m} (${x.lines} expense lines vs typical ${typical}; opex ${f2(x.aopex)} vs budget ${f2(x.bopex)})`);
          lids.push(cs?._lid, ...x.lids);
        }
      }
    }
    if (!lids.length) lids.push(...[...pm.values()].slice(-1).flatMap((x) => x.lids));
    const cv = sums.closed.a.subtract(sums.closed.b);
    const ov = sums.open.a.subtract(sums.open.b);
    T.closedVar = T.closedVar.add(cv);
    T.openVar = T.openVar.add(ov);
    T.suspect = T.suspect.add(suspect);
    const used = [...new Set([...pm.keys()].map((m) => inEffect.get(`${p}|${m}`)?.version).filter(Boolean))].join(" + ") || null;
    if (!used) f.push("no_budget");
    pending.push({
      key: p,
      values: { budget_version: used, closed_months: String(closedLines.length), open_months: openMonths.join(" ") || null, closed_actual_noi: f2(sums.closed.a), closed_budget_noi: f2(sums.closed.b), closed_noi_variance: f2(cv), closed_variance_pct: pct(cv, sums.closed.b)?.toFixed(2, "half-up") ?? null, open_actual_noi: f2(sums.open.a), open_budget_noi: f2(sums.open.b), open_noi_variance: f2(ov), apparent_beat_likely_missing_invoices: f2(suspect), noi_variance_excluding_suspect: f2(cv.add(ov).subtract(suspect)) },
      flags: f,
      lids,
      sort: [Number(suspect.toFixed(2, "half-up")), Math.abs(Number(cv.toFixed(2, "half-up")))],
    });
  }
  const totals = { properties: String(pending.length), ...Object.fromEntries([...versionUse].map(([k, n]) => [`budget_months:${k}`, String(n)])), closed_property_months: String(T.closedPM), open_property_months: String(T.openPM), open_months_flagged_incomplete: String(T.flaggedPM), closed_noi_variance: f2(T.closedVar), open_noi_variance: f2(T.openVar), apparent_beat_likely_missing_invoices: f2(T.suspect), total_noi_variance: f2(T.closedVar.add(T.openVar)) };
  const def = `NOI actual (income statement, NOI accounts) vs budget (${a.version ? `version "${version}"` : "the latest version in effect for each property-month as of as_of: a reforecast where one exists, else the original budget"}) per property and month, split by close status as of as_of. An open month whose operating expenses come in under budget with fewer expense lines than the property's typical closed month, or by more than ${gap}% of budget, is flagged as likely incomplete (missing invoices): that beat is shown separately, not as savings.`;
  return c.finish("budget_variance", `${months[0]} to ${end}`, def, { version, start_month: months[0]!, end_month: end, open_gap_pct: gap.toString() }, totals, pending, flags, { id: `analysis:budget_variance:${end}`, label: `NOI vs ${a.version ?? "budget in effect"}, ${months[0]}–${end}`, formula: "Σ (actual NOI − budget NOI), closed months + open months; apparent beat = Σ flagged open months (budget opex − actual opex)", result: totals.total_noi_variance ?? "0.00", unit: "USD", excluded: [] }, (p) => ({ label: `${p.key} closed NOI variance (open: ${p.values.open_noi_variance}, suspect beat ${p.values.apparent_beat_likely_missing_invoices})`, value: p.values.closed_noi_variance ?? "0.00", unit: "USD", evidenceIds: [] }));
}

/* ------------------------------------------------------------ debt_by_property */

function debtByProperty(c: Ctx): AnalysisResult {
  const a = c.args;
  const month = a.end_month ?? String(c.q("SELECT max(month) AS m FROM loans_recorded WHERE month <= ?", c.access.asOf.slice(0, 7))[0]?.m ?? "");
  const flags: string[] = [];
  const recorded = new Map<string, Row[]>();
  for (const r of c.q("SELECT _lid, loan_id, property_code AS p, balance FROM loans_recorded WHERE month = ?", month)) recorded.set(String(r.loan_id), [...(recorded.get(String(r.loan_id)) ?? []), r]);
  const loans = new Map(c.q("SELECT _lid, loan_id, loan_type, status, collateral_codes, allocated_amounts, current_balance, maturity_date FROM loans").map((l) => [String(l.loan_id), l]));
  const tracker = new Map(c.has("loan_tracker") ? c.q("SELECT _lid, loan_id, maturity_date FROM loan_tracker").map((l) => [String(l.loan_id), l]) : []);
  const executed = new Map<string, Row>();
  if (c.has("loan_terms")) for (const t of c.q("SELECT _lid, loan_id, value, doc_id, clause_ref, effective_date FROM loan_terms WHERE field = 'maturity_date' AND executed = 1 ORDER BY effective_date, known_at")) executed.set(String(t.loan_id), t);
  const ids = new Set([...recorded.keys(), ...[...loans.values()].filter((l) => /active|matured/i.test(String(l.status ?? "")) && D(l.current_balance).compare(ZERO) > 0).map((l) => String(l.loan_id))]);
  const byProp = new Map<string, { debt: Decimal; loans: string[]; maturity: string | null; flags: string[]; lids: unknown[] }>();
  let once = ZERO;
  let naive = ZERO;
  let pools = 0;
  let unallocated = ZERO;
  for (const id of ids) {
    if (a.loans?.length && !a.loans.includes(id)) continue;
    const l = loans.get(id);
    const rec = recorded.get(id) ?? [];
    const codes = new Set([...rec.map((r) => String(r.p)), ...String(l?.collateral_codes ?? "").split(/[\s,;]+/).filter(Boolean)]);
    const recSum = rec.reduce((x, r) => x.add(D(r.balance)), ZERO);
    const lf: string[] = [];
    let balance = rec.length ? recSum : D(l?.current_balance);
    let alloc = new Map<string, Decimal>(rec.map((r) => [String(r.p), D(r.balance)]));
    if (!rec.length) lf.push(`not_in_register_${month}:balance from loan record`);
    if (rec.length && l && l.current_balance !== null && !D(l.current_balance).equals(recSum) && codes.size > 1) {
      balance = D(l.current_balance);
      lf.push(`recorded_allocation_incomplete:${f2(recSum)} recorded vs ${f2(balance)} loan balance`);
      alloc = new Map();
    }
    if (balance.isZero()) continue;
    if (alloc.size === 0 || [...alloc.values()].reduce((x, y) => x.add(y), ZERO).compare(balance) !== 0) {
      const parts = String(l?.allocated_amounts ?? "").split(/[\s,;]+/).filter(Boolean).map((x) => D(x));
      const cl = String(l?.collateral_codes ?? "").split(/[\s,;]+/).filter(Boolean);
      const partSum = parts.reduce((x, y) => x.add(y), ZERO);
      alloc = new Map();
      if (cl.length === 1) alloc.set(cl[0]!, balance);
      else if (parts.length === cl.length && !partSum.isZero()) {
        let left = balance;
        cl.forEach((p, i) => {
          const v = i === cl.length - 1 ? left : balance.multiply(parts[i]!).divide(partSum, { scale: 12 }).round(2, "half-up");
          left = left.subtract(v);
          alloc.set(p, v);
        });
        lf.push("allocated_pro_rata_to_documented_allocations");
      } else {
        lf.push("cross_collateral_unallocated");
        unallocated = unallocated.add(balance);
      }
    }
    if (codes.size > 1) pools++;
    once = once.add(balance);
    naive = naive.add(balance.multiply(String(Math.max(1, codes.size))));
    const ex = executed.get(id);
    const tr = tracker.get(id);
    const mat = s(ex?.value);
    if (!ex) lf.push("no_executed_maturity_document");
    if (ex && tr?.maturity_date && String(tr.maturity_date) !== mat) lf.push(`tracker_maturity_${tr.maturity_date}_not_on_executed_document`);
    if (ex && l?.maturity_date && String(l.maturity_date) !== mat) lf.push(`loan_record_maturity_${l.maturity_date}_differs`);
    for (const p of codes) {
      if (!c.want(p)) continue;
      const share = alloc.get(p) ?? null;
      const e = byProp.get(p) ?? { debt: ZERO, loans: [], maturity: null, flags: [], lids: [] };
      if (share) e.debt = e.debt.add(share);
      e.loans.push(`${id}${codes.size > 1 ? ` (${l?.loan_type ?? "pool"}, ${share ? f2(share) : "unallocated"} of ${f2(balance)})` : ""}${mat ? ` matures ${mat}` : ""}`);
      if (mat && (!e.maturity || mat < e.maturity)) e.maturity = mat;
      e.flags.push(...lf.map((x) => `${id}:${x}`));
      e.lids.push(...rec.filter((r) => String(r.p) === p).map((r) => r._lid), ex?._lid, l?._lid);
      byProp.set(p, e);
    }
  }
  const pending: Pending[] = [...byProp].map(([p, e]) => ({ key: p, values: { debt_counted_once: f2(e.debt), loans: e.loans.join("; "), loan_count: String(e.loans.length), earliest_executed_maturity: e.maturity }, flags: e.flags, lids: e.lids, sort: [Number(e.debt.toFixed(2, "half-up"))] }));
  const totals = { loans: String(ids.size), properties: String(byProp.size), debt_counted_once: f2(once), naive_sum: f2(naive), double_count_avoided: f2(naive.subtract(once)), multi_property_loans: String(pools), unallocated_cross_collateral: f2(unallocated) };
  if (!unallocated.isZero()) flags.push("some_cross_collateral_debt_unallocated");
  const def = `Debt per property from the loan register at ${month}: each loan counted once; multi-property loans split by the register's property balances, else pro rata to the documented allocated amounts, else flagged unallocated. Naive sum = each loan's balance repeated on every collateral property. Maturity from executed loan documents only (later executed extensions/modifications override); tracker dates that differ are flagged.`;
  return c.finish("debt_by_property", month, def, { end_month: month }, totals, pending, flags, { id: `analysis:debt_by_property:${month}`, label: `Debt by property, ${month}`, formula: "Σ loans balance (once) vs Σ loans balance × collateral count", result: totals.debt_counted_once ?? "0.00", unit: "USD", excluded: [] }, (p) => ({ label: `${p.key} debt (${p.values.loans})`, value: p.values.debt_counted_once ?? "0.00", unit: "USD", evidenceIds: [] }));
}

/* -------------------------------------------------------------- revenue_bridge */

const addMonths = (m: string, n: number) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 7);
const RB_COMPONENTS = ["new_leases", "expirations_move_outs", "scheduled_escalations", "abatements", "recovery_estimate_resets", "reconciliations", "unexplained_vs_contract", "unexplained_no_lease_document", "unexplained_not_billed_to_lease"] as const;
type RbComp = (typeof RB_COMPONENTS)[number];

interface LeaseContract {
  doc: string;
  start: string | null;
  end: string | null;
  schedule: { from: string; rent: Decimal }[];
  concessions: { pct: Decimal; from: string; to: string }[];
  parking: Decimal | null;
  recoveries: boolean;
  lids: unknown[];
}

/** Executed lease documents → contract terms (term, rent schedule, concessions, parking, recovery clause), keyed by lease id. */
function leaseContracts(c: Ctx, leaseIds: Set<string>): Map<string, LeaseContract> {
  const out = new Map<string, LeaseContract>();
  if (!c.has("clauses") || !c.has("documents")) return out;
  for (const r of c.q("SELECT c._lid, c.text, d.doc_id, d.title, d.related, d.effective_date FROM clauses c JOIN documents d ON d.doc_id = c.doc_id WHERE d.doc_type = 'lease' AND d.executed = 1 ORDER BY d.effective_date, c._lid")) {
    const ids = [...`${r.title ?? ""} ${r.related ?? ""}`.matchAll(/[A-Za-z0-9][A-Za-z0-9-]*[A-Za-z0-9]/g)].map((m) => m[0]).filter((x) => leaseIds.has(x));
    const lease = ids[0];
    if (!lease) continue;
    // documents come in effective-date order: a later executed lease for the same id replaces the earlier one
    let k = out.get(lease);
    if (!k || k.doc !== String(r.doc_id)) out.set(lease, (k = { doc: String(r.doc_id), start: null, end: null, schedule: [], concessions: [], parking: null, recoveries: false, lids: [] }));
    const t = String(r.text ?? "");
    const term = /Commencement Date\W+(\d{4}-\d{2}-\d{2})\W+Expiration Date\W+(\d{4}-\d{2}-\d{2})/i.exec(t);
    if (term) [k.start, k.end] = [term[1]!, term[2]!];
    if (/base rent/i.test(t) && /\|/.test(t)) {
      for (const m of t.matchAll(/^\|\s*(\d{4}-\d{2}-\d{2})\s*\|\s*\$?([\d,]+(?:\.\d+)?)\s*\|/gm)) k.schedule.push({ from: m[1]!, rent: D(m[2]!.replace(/,/g, "")) });
      k.lids.unshift(r._lid);
    }
    for (const m of t.matchAll(/(?:free rent|abatement) of ([\d.]+)% of base rent from (\d{4}-\d{2}-\d{2}) through (\d{4}-\d{2}-\d{2})/gi)) {
      k.concessions.push({ pct: D(m[1]!), from: m[2]!, to: m[3]! });
      k.lids.push(r._lid);
    }
    const pk = /Parking\.\s*(?:\$([\d,]+(?:\.\d+)?) per month|(included|none|n\/a))/i.exec(t);
    if (pk) k.parking = pk[1] ? D(pk[1].replace(/,/g, "")) : ZERO;
    if (/pools?:|recover(y|ies)|operating expenses|tenant's share/i.test(t)) k.recoveries = true;
  }
  for (const k of out.values()) k.schedule.sort((x, y) => (x.from < y.from ? -1 : 1));
  return out;
}

function revenueBridge(c: Ctx): AnalysisResult {
  const a = c.args;
  const back = Math.max(1, a.compare_months_back ?? 12);
  const flags: string[] = [];
  const winN = a.window ? Number(/^T?(\d+)$/i.exec(a.window.trim())?.[1] ?? NaN) : NaN;
  const validM = (xs: string[] | undefined) => (xs ?? []).filter((m) => /^\d{4}-\d{2}$/.test(m)).sort();
  const explicitB = validM(a.months_b);
  const explicitA = validM(a.months_a);
  let mA: string[];
  let mB: string[];
  if (explicitB.length) {
    mB = explicitB;
    mA = explicitA.length === mB.length ? explicitA : mB.map((m) => addMonths(m, -back));
    if (explicitA.length && explicitA.length !== mB.length) flags.push(`months_a ignored: ${explicitA.length} months vs ${mB.length} in months_b`);
  } else {
    const n0 = Math.max(1, Math.min(12, Number.isFinite(winN) ? winN : (a.window_months ?? 3)));
    // default: the last n closed months (latest month closed at most properties as of as_of) vs the same months a year earlier
    const endB0 = a.period_b ?? a.end_month ?? c.latestClosedMonth();
    mB = monthsEnding(endB0, n0);
    mA = a.period_a ? monthsEnding(a.period_a, n0) : mB.map((m) => addMonths(m, -back));
  }
  const n = mB.length;
  const endB = mB[n - 1]!;
  const endA = mA[n - 1]!;
  const first = [...mA, ...mB].sort()[0]!;
  const last = [...mA, ...mB].sort()[2 * n - 1]!;
  const matAbs = D(String(a.materiality_abs ?? 25000));
  const matPct = D(String(a.materiality_pct ?? 2));
  const reset = String(a.estimate_reset_month ?? 1).padStart(2, "0");
  const accts = c.noiAccounts();
  // billed charges per lease and month, by class
  const CLS = (code: string): "rent" | "abt" | "est" | "recon" | "park" | "other" =>
    /^(RNT|RENT|BASE)$/i.test(code) ? "rent" : /^(ABT|FREE|ABATE)/i.test(code) ? "abt" : /^(CAM|RET|INS|TAX|OPX|UTL)$/i.test(code) ? "est" : /^(REC|RECON)/i.test(code) ? "recon" : /^(PRK|PARK)/i.test(code) ? "park" : "other";
  type Bill = Record<"rent" | "abt" | "est" | "recon" | "park" | "other", Decimal>;
  const zeroBill = (): Bill => ({ rent: ZERO, abt: ZERO, est: ZERO, recon: ZERO, park: ZERO, other: ZERO });
  const bills = new Map<string, { p: string; months: Map<string, Bill>; lids: Map<string, unknown> }>();
  const billed = new Map<string, { a: Decimal; b: Decimal }>();
  const inA = new Set(mA);
  const inB = new Set(mB);
  const leaseTenant = new Map<string, string>();
  for (const r of c.q("SELECT _lid, property_code AS p, lease_id, tenant_id, period, charge_code, CAST(account AS TEXT) AS acct, amount FROM invoices WHERE period BETWEEN ? AND ?", first, last)) {
    if (r.lease_id && r.tenant_id) leaseTenant.set(String(r.lease_id), String(r.tenant_id));
    if (!c.want(r.p)) continue;
    const id = String(r.lease_id ?? `tenant:${r.tenant_id}`);
    let l = bills.get(id);
    if (!l) bills.set(id, (l = { p: String(r.p), months: new Map(), lids: new Map() }));
    const m = String(r.period);
    const b = l.months.get(m) ?? zeroBill();
    const k = CLS(String(r.charge_code ?? ""));
    b[k] = b[k].add(D(r.amount));
    l.months.set(m, b);
    if (!l.lids.has(`${m}|${k}`)) l.lids.set(`${m}|${k}`, r._lid);
    if (inA.has(m) || inB.has(m)) {
      const e = billed.get(String(r.p)) ?? { a: ZERO, b: ZERO };
      if (inA.has(m)) e.a = e.a.add(D(r.amount));
      if (inB.has(m)) e.b = e.b.add(D(r.amount));
      billed.set(String(r.p), e);
    }
  }
  const leaseRows = new Map(c.q("SELECT _lid, lease_id, property_code, start_date, end_date, move_out, status FROM leases").map((l) => [String(l.lease_id), l]));
  const contracts = leaseContracts(c, new Set([...leaseRows.keys(), ...bills.keys()]));
  // executed reconciliation documents per lease
  const reconDocs = new Map<string, { doc: string; lid: unknown }[]>();
  for (const d of c.q("SELECT _lid, doc_id, title, related FROM documents WHERE doc_type LIKE '%reconcil%' AND executed = 1")) {
    for (const id of `${d.title ?? ""} ${d.related ?? ""}`.split(/[\s,]+/)) if (bills.has(id)) reconDocs.set(id, [...(reconDocs.get(id) ?? []), { doc: String(d.doc_id), lid: d._lid }]);
  }
  // reported revenue (income statement, NOI revenue accounts)
  const reported = new Map<string, { a: Decimal; b: Decimal; lids: unknown[] }>();
  for (const r of c.q(`SELECT _lid, property_code AS p, month, CAST(account AS TEXT) AS acct, amount FROM income_statement WHERE month IN ${inList([...mA, ...mB])}`, ...mA, ...mB)) {
    if (accts.get(String(r.acct)) !== "revenue" || !c.want(r.p)) continue;
    const e = reported.get(String(r.p)) ?? { a: ZERO, b: ZERO, lids: [] };
    if (inA.has(String(r.month))) e.a = e.a.add(D(r.amount));
    if (inB.has(String(r.month))) e.b = e.b.add(D(r.amount));
    if (e.lids.length < 1) e.lids.push(r._lid);
    reported.set(String(r.p), e);
  }
  // acquisitions and dispositions bound every lease's term at the property (an ownership event)
  const owned = new Map(c.q("SELECT _lid, property_code AS p, acquisition_date AS acq, disposition_date AS dis FROM properties").map((r) => [String(r.p), r]));
  const mStart = (m: string) => `${m}-01`;
  const mEnd = (m: string) => `${m}-31`;
  const termOf = (id: string, k: LeaseContract | undefined, p: string) => {
    const l = leaseRows.get(id);
    const o = owned.get(p);
    const start = [s(l?.start_date) ?? k?.start ?? null, s(o?.acq)].filter((x): x is string => !!x).sort().pop() ?? null;
    const ends = [s(l?.end_date) ?? k?.end ?? null, s(l?.move_out), s(o?.dis)].filter((x): x is string => !!x).sort();
    return { start, end: ends[0] ?? null, known: !!(l || k) };
  };
  const props = new Map<string, { v: Record<RbComp, Decimal>; lids: unknown[]; leases: { id: string; amt: Decimal; why: string }[]; nNew: number; nEnd: number; rows: Record<string, string | null>[] }>();
  const prop = (p: string) => {
    let x = props.get(p);
    if (!x) props.set(p, (x = { v: Object.fromEntries(RB_COMPONENTS.map((k) => [k, ZERO])) as Record<RbComp, Decimal>, lids: [], leases: [], nNew: 0, nEnd: 0, rows: [] }));
    return x;
  };
  for (const [id, l] of bills) {
    const P = prop(l.p);
    const k = contracts.get(id);
    const term = termOf(id, k, l.p);
    const inTerm = (m: string) => term.known && (!term.start || term.start <= mEnd(m)) && (!term.end || term.end >= mStart(m));
    const sched = (m: string) => {
      let r = ZERO;
      for (const x of k?.schedule ?? []) if (x.from <= mEnd(m)) r = x.rent;
      return r;
    };
    const cRent = (m: string) => (inTerm(m) ? sched(m) : ZERO);
    const cAbt = (m: string) => (inTerm(m) ? (k?.concessions ?? []).filter((x) => x.from <= mEnd(m) && x.to >= mStart(m)).reduce((y, x) => y.subtract(Decimal.parse(sched(m).multiply(x.pct).divide("100", { scale: 12 }).toFixed(2, "half-up"))), ZERO) : ZERO);
    const cPark = (m: string) => (inTerm(m) && k?.parking ? k.parking : ZERO);
    const bill = (m: string) => l.months.get(m) ?? zeroBill();
    let unexpl = ZERO;
    const why = new Set<string>();
    const add = (comp: RbComp, amt: Decimal, reason?: string) => {
      if (amt.isZero()) return;
      P.v[comp] = P.v[comp].add(amt);
      if (comp.startsWith("unexplained")) {
        unexpl = unexpl.add(amt);
        if (reason) why.add(reason);
      }
    };
    let isNew = false;
    let isEnd = false;
    for (let i = 0; i < n; i++) {
      const ma = mA[i]!;
      const mb = mB[i]!;
      const ta = inTerm(ma);
      const tb = inTerm(mb);
      const ba = bill(ma);
      const bb = bill(mb);
      const noDoc: RbComp = k ? "unexplained_vs_contract" : "unexplained_no_lease_document";
      // event-backed: a lease starting / ending between the two months carries its whole billing
      if (!ta && tb) {
        isNew = true;
        add("new_leases", bb.rent.add(bb.abt).add(bb.est).add(bb.park));
        add(noDoc, ZERO.subtract(ba.rent.add(ba.abt).add(ba.est).add(ba.park)), "billed before lease start");
      } else if (ta && !tb) {
        isEnd = true;
        add("expirations_move_outs", ZERO.subtract(ba.rent.add(ba.abt).add(ba.est).add(ba.park)));
        add(noDoc, bb.rent.add(bb.abt).add(bb.est).add(bb.park), "billed after expiration or move-out");
      } else if (!ta && !tb) {
        add(term.known ? noDoc : "unexplained_no_lease_document", bb.rent.add(bb.abt).add(bb.est).add(bb.park).subtract(ba.rent.add(ba.abt).add(ba.est).add(ba.park)), term.known ? "billed outside the lease term" : "no lease record");
      } else if (k) {
        // continuing lease with an executed contract: escalations, abatements and parking per the lease
        const dRent = cRent(mb).subtract(cRent(ma));
        add("scheduled_escalations", dRent.add(cPark(mb).subtract(cPark(ma))));
        add("abatements", cAbt(mb).subtract(cAbt(ma)));
        const offRent = bb.rent.subtract(ba.rent).subtract(dRent);
        const offAbt = bb.abt.subtract(ba.abt).subtract(cAbt(mb).subtract(cAbt(ma)));
        const offPark = bb.park.subtract(ba.park).subtract(cPark(mb).subtract(cPark(ma)));
        add("unexplained_vs_contract", offRent, "base rent billed differs from the lease rent schedule");
        add("unexplained_vs_contract", offAbt, "abatement billed differs from the lease concessions");
        add("unexplained_vs_contract", offPark, "parking billed differs from the lease");
      } else {
        add("unexplained_no_lease_document", bb.rent.add(bb.abt).add(bb.park).subtract(ba.rent.add(ba.abt).add(ba.park)), "rent change with no executed lease on file");
      }
      // recovery estimates on a continuing lease: steps at the annual re-estimate month under a recovery clause are explained
      if (ta && tb) {
        const [lo, hi] = ma < mb ? [ma, mb] : [mb, ma];
        const sign = ma < mb ? 1 : -1;
        let prev = bill(lo).est;
        for (let m = addMonths(lo, 1); m <= hi; m = addMonths(m, 1)) {
          const cur = l.months.has(m) ? bill(m).est : prev;
          const step = sign > 0 ? cur.subtract(prev) : prev.subtract(cur);
          if (!step.isZero()) {
            if (k?.recoveries && m.slice(5, 7) === reset) add("recovery_estimate_resets", step);
            else add(k ? "unexplained_vs_contract" : "unexplained_no_lease_document", step, k?.recoveries ? `recovery estimate changed in ${m}, outside the annual re-estimate` : "recovery estimate change with no recovery clause on file");
          }
          prev = cur;
        }
        // months missing in between: close the telescoping sum exactly
        const gapFix = bb.est.subtract(ba.est).subtract(sign > 0 ? prev.subtract(bill(lo).est) : bill(lo).est.subtract(prev));
        add(k ? "unexplained_vs_contract" : "unexplained_no_lease_document", gapFix, "recovery estimate change not billed monthly");
      }
      // reconciliation billings: explained by an executed reconciliation; other charges: not backed by a term
      const rd = reconDocs.get(id);
      const dRec = bb.recon.subtract(ba.recon);
      if (rd?.length) add("reconciliations", dRec);
      else add(k ? "unexplained_vs_contract" : "unexplained_no_lease_document", dRec, "reconciliation billed with no executed reconciliation");
      add(k ? "unexplained_vs_contract" : "unexplained_no_lease_document", bb.other.subtract(ba.other), "one-off charge not in the lease");
    }
    if (isNew) P.nNew++;
    if (isEnd) P.nEnd++;
    if (!unexpl.isZero()) P.leases.push({ id, amt: unexpl, why: [...why].join("; ") || "unexplained" });
    // lease level: billed (invoices) change vs the change the lease events and contract terms account for
    const tot = (b: Bill) => b.rent.add(b.abt).add(b.est).add(b.recon).add(b.park).add(b.other);
    const billedChg = mB.reduce((x, m) => x.add(tot(bill(m))), ZERO).subtract(mA.reduce((x, m) => x.add(tot(bill(m))), ZERO));
    if (!billedChg.isZero() || !unexpl.isZero())
      P.rows.push({ property_code: l.p, lease_id: id, tenant_id: leaseTenant.get(id) ?? null, lease_document: k?.doc ?? null, event: isNew ? "new lease" : isEnd ? "ended" : "continuing", billed_a: f2(mA.reduce((x, m) => x.add(tot(bill(m))), ZERO)), billed_b: f2(mB.reduce((x, m) => x.add(tot(bill(m))), ZERO)), billed_change: f2(billedChg), contract_change: f2(billedChg.subtract(unexpl)), unexplained: f2(unexpl), reason: unexpl.isZero() ? null : [...why].join("; ") || "unexplained" });
    if (isNew || isEnd || !unexpl.isZero()) {
      P.lids.push(leaseRows.get(id)?._lid, ...(k?.lids.slice(0, 2) ?? []), ...(reconDocs.get(id) ?? []).map((x) => x.lid).slice(0, 1));
      const mm = [...mB, ...mA].find((m) => l.lids.has(`${m}|rent`));
      if (mm) P.lids.push(l.lids.get(`${mm}|rent`));
    }
  }
  const pending: Pending[] = [];
  const T = Object.fromEntries(RB_COMPONENTS.map((k) => [k, ZERO])) as Record<RbComp, Decimal>;
  let totA = ZERO;
  let totB = ZERO;
  let material = 0;
  for (const p of new Set([...props.keys(), ...reported.keys()])) {
    const P = prop(p);
    const rep = reported.get(p);
    const bl = billed.get(p) ?? { a: ZERO, b: ZERO };
    const revA = rep?.a ?? bl.a;
    const revB = rep?.b ?? bl.b;
    // revenue posted to the GL but not billed to a lease (or billed but not posted)
    P.v.unexplained_not_billed_to_lease = revB.subtract(bl.b).subtract(revA.subtract(bl.a));
    const change = revB.subtract(revA);
    const unexplained = P.v.unexplained_vs_contract.add(P.v.unexplained_no_lease_document).add(P.v.unexplained_not_billed_to_lease);
    const threshold = (() => {
      const pctAmt = revA.abs().multiply(matPct).divide("100", { scale: 12 });
      return pctAmt.compare(matAbs) > 0 ? pctAmt : matAbs;
    })();
    const isMaterial = unexplained.abs().compare(threshold) >= 0;
    const f: string[] = [];
    if (!rep) f.push("no_income_statement_revenue:bridge on billed charges only");
    const o = owned.get(p);
    if (o?.dis && String(o.dis) <= mEnd(mB[n - 1]!) && String(o.dis) >= mStart(mA[0]!)) {
      f.push(`disposed ${o.dis}: leases end at the sale`);
      P.lids.push(o._lid);
    }
    if (isMaterial) {
      material++;
      f.push(`material_unexplained:${f2(unexplained)} (threshold ${f2(threshold)} = max of $${matAbs} and ${matPct}% of prior revenue)`);
    }
    const top = [...P.leases].sort((x, y) => y.amt.abs().compare(x.amt.abs())).slice(0, 3);
    totA = totA.add(revA);
    totB = totB.add(revB);
    for (const k of RB_COMPONENTS) T[k] = T[k].add(P.v[k]);
    pending.push({
      key: p,
      values: { revenue_a: f2(revA), revenue_b: f2(revB), change: f2(change), ...Object.fromEntries(RB_COMPONENTS.map((k) => [k, f2(P.v[k])])), unexplained: f2(unexplained), unexplained_pct_of_prior: pct(unexplained, revA)?.toFixed(2, "half-up") ?? null, material: isMaterial ? "yes" : "no", new_lease_count: String(P.nNew), ended_lease_count: String(P.nEnd), top_unexplained_leases: top.map((x) => `${x.id} ${f2(x.amt)} (${x.why})`).join("; ") || null },
      flags: f,
      lids: [...P.lids, ...(rep?.lids ?? [])],
      sort: [Math.abs(Number(unexplained.toFixed(2, "half-up"))), Math.abs(Number(change.toFixed(2, "half-up")))],
    });
  }
  const unexplainedTotal = T.unexplained_vs_contract.add(T.unexplained_no_lease_document).add(T.unexplained_not_billed_to_lease);
  const totals = { properties: String(pending.length), material_unexplained_properties: String(material), revenue_a: f2(totA), revenue_b: f2(totB), change: f2(totB.subtract(totA)), ...Object.fromEntries(RB_COMPONENTS.map((k) => [k, f2(T[k])])), unexplained: f2(unexplainedTotal), leases_with_contract: String([...bills.keys()].filter((x) => contracts.has(x)).length), leases_billed: String(bills.size) };
  const label = explicitB.length ? `${mA.join(", ")} vs ${mB.join(", ")}` : `T${n} ending ${endA} vs T${n} ending ${endB}`;
  const def = `Revenue ${label} per property (income statement, NOI revenue accounts), bridged lease by lease, month against the same month ${back} months earlier. Explained only when backed by an event or a contract term: new leases (lease starts between the months), expirations/move-outs (lease ends, tenant moves out, or the property is sold; acquisitions likewise start leases), scheduled escalations (rent schedule and parking in the executed lease), abatements (concessions in the executed lease), recovery estimate resets (step in the annual re-estimate month ${reset} under a lease recovery clause), reconciliations (reconciliation billings with an executed reconciliation). Everything else is unexplained: billing that differs from the lease (unexplained_vs_contract), changes on leases with no executed lease on file, and revenue posted but not billed to a lease. Material when |unexplained| ≥ max($${matAbs}, ${matPct}% of prior-window revenue). Components sum exactly to the change.`;
  const res = c.finish("revenue_bridge", label, def, { period_a: endA, period_b: endB, months_a: mA.join(","), months_b: mB.join(","), window: `T${n}`, window_months: String(n), compare_months_back: String(back), materiality_abs: matAbs.toString(), materiality_pct: matPct.toString(), estimate_reset_month: reset }, totals, pending, flags, { id: `analysis:revenue_bridge:${endA}:${endB}:${n}`, label: `Revenue bridge, ${label}`, formula: "revenue B − revenue A = new + expirations + scheduled escalations + abatements + recovery resets + reconciliations + unexplained (vs contract + no lease document + not billed to a lease)", result: totals.unexplained ?? "0.00", unit: "USD", excluded: [] }, (p) => ({ label: `${p.key} unexplained revenue change (change ${p.values.change}; ${p.values.top_unexplained_leases ?? "no lease detail"})`, value: p.values.unexplained ?? "0.00", unit: "USD", evidenceIds: [] }));
  // lease-level detail for the returned properties, largest unexplained first
  const shown = new Set(res.rows.map((x) => x.key));
  res.leaseDetail = { title: "Lease-level billed change vs the change backed by lease events and contract terms", rows: [...props.entries()].filter(([p]) => shown.has(p)).flatMap(([, x]) => x.rows).sort((x, y) => dec2(y.unexplained).abs().compare(dec2(x.unexplained).abs()) || (x.lease_id! < y.lease_id! ? -1 : 1)) };
  // every property's unexplained amount, by property code (not limited)
  res.detail = { title: "Unexplained revenue change per property", rows: pending.map((x) => ({ property_code: x.key, change: x.values.change ?? null, unexplained: x.values.unexplained ?? null, unexplained_vs_contract: x.values.unexplained_vs_contract ?? null, unexplained_no_lease_document: x.values.unexplained_no_lease_document ?? null, unexplained_not_billed_to_lease: x.values.unexplained_not_billed_to_lease ?? null, material: x.values.material ?? null })) };
  return res;
}

/* --------------------------------------------------------------- snapshot_diff */

function snapshotDiff(c: Ctx): AnalysisResult {
  const a = c.args;
  const flags: string[] = [];
  const minAbs = D(String(a.min_abs_delta ?? 0));
  const wantField = (f: string) => !a.fields?.length || a.fields.includes(f);
  type Side = Map<string, { v: Decimal; lid: unknown; field: string; item: string }>;
  let A: Side = new Map();
  let B: Side = new Map();
  let pa: string;
  let pb: string;
  let label: string;
  if (a.view) {
    const v = c.store.visibleViews(c.access).find((x) => x.name === a.view);
    if (!v || v.source.startsWith("NOT")) throw new Error(`View ${a.view} not available.`);
    const cols = new Set(v.columns.map((x) => x.name));
    const key = (a.key ?? []).filter((k) => cols.has(k));
    if (!key.length) throw new Error("snapshot_diff on a view needs key columns.");
    pb = (a.period_b ?? c.access.asOf).slice(0, 10);
    pa = (a.period_a ?? c.access.asOf).slice(0, 10);
    const read = (d: string): Side => {
      const m: Side = new Map();
      const rows = c.store.withCtx(c.store.authCtx({ ...c.access, asOf: d }), () => c.store.db.prepare(`SELECT * FROM "${v.name}" LIMIT 50000`).all() as Row[]);
      for (const r of rows) {
        if (cols.has("property_code") && !c.want(r.property_code)) continue;
        const item = key.map((k) => String(r[k])).join("|");
        for (const [f, val] of Object.entries(r)) {
          if (f.startsWith("_") || key.includes(f) || /known_at|file_period|_date$|^month$|^period$/.test(f) || !wantField(f)) continue;
          const d2 = typeof val === "number" || (typeof val === "string" && /^-?\d+(\.\d+)?$/.test(val)) ? toDec(val) : null;
          if (d2) m.set(`${item}|${f}`, { v: d2, lid: r._lid, field: f, item });
        }
      }
      return m;
    };
    A = read(pa);
    B = read(pb);
    label = `${v.name} as of ${pa} vs ${pb}`;
  } else {
    const periods = c.q("SELECT DISTINCT period FROM review_snapshots ORDER BY period").map((r) => String(r.period));
    pb = a.period_b?.slice(0, 7) ?? periods[periods.length - 1] ?? "";
    pa = a.period_a?.slice(0, 7) ?? periods[periods.indexOf(pb) - 1] ?? "";
    if (!pa || !pb) flags.push("fewer_than_two_review_snapshots");
    const read = (p: string): Side => {
      const m: Side = new Map();
      for (const r of c.q("SELECT _lid, section, item_key, property_code, field, value FROM review_snapshots WHERE period = ? AND section IN ('kpi', 'property')", p)) {
        if (r.section === "property" && !c.want(r.property_code)) continue;
        const d2 = /^-?\d+(\.\d+)?$/.test(String(r.value ?? "").trim()) ? toDec(r.value) : null;
        if (!d2 || !wantField(String(r.field))) continue;
        const item = `${r.section}:${r.item_key}`;
        m.set(`${item}|${r.field}`, { v: d2, lid: r._lid, field: String(r.field), item });
      }
      return m;
    };
    A = read(pa);
    B = read(pb);
    label = `review snapshots ${pa} vs ${pb}`;
  }
  const pending: Pending[] = [];
  let added = 0;
  let removed = 0;
  const sumByField = new Map<string, Decimal>();
  for (const [k, b] of B) {
    const x = A.get(k);
    if (!x) {
      added++;
      continue;
    }
    const d = b.v.subtract(x.v);
    if (d.isZero() || d.abs().compare(minAbs) < 0) continue;
    if (!b.item.startsWith("kpi:")) sumByField.set(b.field, (sumByField.get(b.field) ?? ZERO).add(d));
    pending.push({ key: `${b.item}|${b.field}`, values: { item: b.item, field: b.field, value_a: x.v.toString(), value_b: b.v.toString(), delta: d.toString(), delta_pct: pct(d, x.v)?.toFixed(2, "half-up") ?? null }, flags: [], lids: [x.lid, b.lid], sort: [b.item.startsWith("kpi:") ? 1 : 0, Math.abs(Number(d.toString()))] });
  }
  for (const k of A.keys()) if (!B.has(k)) removed++;
  // a KPI whose change differs from the change of its per-property sum is a reconciling item
  for (const p of pending.filter((x) => x.values.item!.startsWith("kpi:"))) {
    const s2 = sumByField.get(p.values.field!);
    if (s2) {
      p.values.sum_of_property_deltas = s2.toString();
      if (!s2.equals(D(p.values.delta))) p.flags.push(`kpi_delta_differs_from_property_sum:${D(p.values.delta).subtract(s2).toString()}`);
    }
  }
  const totals = { compared: String([...B.keys()].filter((k) => A.has(k)).length), changed: String(pending.length), added: String(added), removed: String(removed), ...Object.fromEntries([...sumByField].map(([f, d]) => [`sum_delta_${f}`, d.toString()])) };
  const def = "Numeric differences between two review snapshots (kpi and per-property figures) or, with view, a governed view read at as_of = period_a vs period_b keyed by key: value A, value B, delta = B − A and %, ranked KPIs first then by |delta|. Per-field sums of per-property deltas are compared with the KPI delta.";
  return c.finish("snapshot_diff", `${pa} → ${pb}`, def, { period_a: pa, period_b: pb, view: a.view ?? null, min_abs_delta: minAbs.toString() }, totals, pending, flags, { id: `analysis:snapshot_diff:${pa}:${pb}`, label, formula: "delta = value B − value A per item and field", result: `${pending.length} changed`, unit: "count", excluded: [] }, (p) => ({ label: `${p.values.item} ${p.values.field}: ${p.values.value_a} → ${p.values.value_b}`, value: p.values.delta!, unit: /pct/.test(p.values.field!) ? "pct" : /count|properties/.test(p.values.field!) ? "count" : "USD", evidenceIds: [] }));
}

/* -------------------------------------------------------------- document_links */

const STOPWORDS = new Set(["the", "and", "of", "inc", "llc", "lp", "llp", "co", "corp", "company", "group", "holdings", "partners"]);
const stemOf = (name: string) => nameKey(name).split(" ").find((w) => w.length >= 4 && !STOPWORDS.has(w)) ?? null;

function documentLinks(c: Ctx): AnalysisResult {
  const a = c.args;
  const flags: string[] = [];
  const tenants = c.q("SELECT _lid, tenant_id, legal_name, tax_id FROM tenants");
  const byId = new Map(tenants.map((t) => [String(t.tenant_id), t]));
  const byName = new Map(tenants.map((t) => [nameKey(String(t.legal_name ?? "")), t]));
  type Link = { tenant: string; status: "confirmed" | "recorded" | "suspected"; source: string; lids: unknown[] };
  const fams = new Map<string, { parent: string; links: Map<string, Link>; docs: Set<string>; sameTax: boolean }>();
  const fam = (parent: string) => {
    const k = nameKey(parent);
    let f = fams.get(k);
    if (!f) fams.set(k, (f = { parent, links: new Map(), docs: new Set(), sameTax: false }));
    return f;
  };
  const link = (parent: string, l: Link) => {
    const f = fam(parent);
    const prev = f.links.get(l.tenant);
    const rank = { confirmed: 3, recorded: 2, suspected: 1 };
    if (!prev || rank[l.status] > rank[prev.status]) f.links.set(l.tenant, prev ? { ...l, source: `${l.source}; ${prev.source}`, lids: [...l.lids, ...prev.lids] } : l);
    else prev.source.includes(l.source) || (prev.source = `${prev.source}; ${l.source}`, prev.lids.push(...l.lids));
  };
  // executed guaranties: "<Guarantor> ... the parent of <Tenant> (\"Tenant\")"
  for (const g of c.q("SELECT c._lid, c.text, d.doc_id, d.tenant_id FROM clauses c JOIN documents d ON d.doc_id = c.doc_id WHERE d.doc_type = 'guaranty' AND d.executed = 1 AND c.text LIKE '%Guarantor%' AND c.text LIKE '%Tenant%'")) {
    const m = /^§\S*\s*(?:Guaranty\.\s*)?(.+?), an? [^,]+? entity \("Guarantor"\),? (?:the )?(parent|affiliate|owner|principal) of (.+?) \("Tenant"\)/.exec(String(g.text));
    if (!m) continue;
    const t = g.tenant_id ? String(g.tenant_id) : String(byName.get(nameKey(m[3]!))?.tenant_id ?? "");
    if (!t) continue;
    link(m[1]!, { tenant: t, status: "confirmed", source: `guaranty ${g.doc_id}`, lids: [g._lid] });
    fam(m[1]!).docs.add(String(g.doc_id));
  }
  // recitals in executed leases and estoppels: "<Tenant> ... (\"Tenant\"), a wholly owned subsidiary of <Parent>, a ..."
  // The preamble sits above the numbered clauses, so it is read from the document file itself (cited as the document).
  for (const d of c.q("SELECT _lid, doc_id, doc_type, tenant_id, file FROM documents WHERE executed = 1 AND doc_type IN ('lease', 'estoppel', 'lease_amendment') AND tenant_id IS NOT NULL AND file IS NOT NULL")) {
    const pre = documentPreamble(c.store.raw.root, String(d.file));
    if (!pre) continue;
    const m = /\("Tenant"\)\)?,?\s*(?:a |an )?(wholly[- ]owned subsidiary|subsidiary|affiliate|division) of ([^,]+?(?:,\s*(?:LLC|L\.L\.C\.|Inc\.|LP|L\.P\.|Ltd\.|Corp\.|Co\.))?)(?:,|\.| \(|$)/i.exec(pre);
    if (!m) continue;
    const parent = m[2]!.trim();
    link(parent, { tenant: String(d.tenant_id), status: "confirmed", source: `${d.doc_type} ${d.doc_id} recital (${m[1]!.toLowerCase()})`, lids: [d._lid] });
    fam(parent).docs.add(String(d.doc_id));
  }
  // lease clauses and amendment recitals that reference a parent guaranty corroborate the link
  const corroborate = c.q("SELECT c._lid, c.text, d.doc_id, d.doc_type, d.tenant_id, d.related FROM clauses c JOIN documents d ON d.doc_id = c.doc_id WHERE d.executed = 1 AND d.doc_type IN ('lease', 'lease_amendment', 'estoppel') AND (c.text LIKE '%guaranteed by its parent%' OR c.text LIKE '%Recitals%')");
  // system field: watchlist parent/guarantor (recorded)
  const wl = c.has("watchlist") ? c.q("SELECT _lid, tenant_id, parent_guarantor FROM watchlist WHERE parent_guarantor IS NOT NULL AND parent_guarantor != ''") : [];
  for (const w of wl) link(String(w.parent_guarantor), { tenant: String(w.tenant_id), status: "recorded", source: "tracker watchlist parent/guarantor", lids: [w._lid] });
  // shared tax id: confirmed same company
  const byTax = new Map<string, Row[]>();
  for (const t of tenants) if (t.tax_id) byTax.set(String(t.tax_id), [...(byTax.get(String(t.tax_id)) ?? []), t]);
  // confirmed duplicate identities: tenants sharing a tax id are one company; when no documented parent family holds them, they form their own family
  for (const [tax, ts] of byTax) {
    if (ts.length < 2 || [...fams.values()].some((f) => ts.some((x) => f.links.has(String(x.tenant_id))))) continue;
    const name = `${String(ts[0]!.legal_name)} (tax id ${tax})`;
    for (const x of ts) link(name, { tenant: String(x.tenant_id), status: "confirmed", source: `same tax id ${tax} (duplicate identity: ${ts.map((y) => y.tenant_id).join(", ")})`, lids: [x._lid] });
    fam(name).sameTax = true;
  }
  for (const f of [...fams.values()]) {
    for (const l of [...f.links.values()]) {
      const t = byId.get(l.tenant);
      for (const o of t?.tax_id ? (byTax.get(String(t.tax_id)) ?? []) : []) if (String(o.tenant_id) !== l.tenant) link(f.parent, { tenant: String(o.tenant_id), status: "confirmed", source: `same tax id as ${l.tenant}`, lids: [o._lid] });
      for (const cl of corroborate) {
        const rel = `,${String(cl.related ?? "").replace(/\s/g, "")},`;
        if (String(cl.tenant_id) === l.tenant || rel.includes(`,${l.tenant},`)) {
          if (/guaranteed by its parent/.test(String(cl.text)) || nameKey(String(cl.text)).includes(nameKey(String(t?.legal_name ?? "~")))) {
            l.source.includes(String(cl.doc_id)) || (l.source = `${l.source}; ${cl.doc_type} ${cl.doc_id} ${/Recitals/.test(String(cl.text)) ? "recital" : "clause"}`);
            if (l.lids.length < 4) l.lids.push(cl._lid);
          }
        }
      }
    }
    // look-alike names: suspected only, never merged
    if (a.include_suspected !== false && !f.sameTax) {
      const st = stemOf(f.parent);
      if (st) for (const t of tenants) if (!f.links.has(String(t.tenant_id)) && nameKey(String(t.legal_name ?? "")).split(" ").includes(st)) link(f.parent, { tenant: String(t.tenant_id), status: "suspected", source: `look-alike name: shares "${st}" with the parent but no guaranty, lease or estoppel recital links it${t.tax_id ? ` and its tax id ${t.tax_id} matches no confirmed member` : ""}`, lids: [t._lid] });
    }
  }
  // linked AR (latest aging ≤ as_of) and in-place rent (latest rent roll ≤ as_of)
  const agingDate = String(c.q("SELECT max(report_date) AS d FROM aging")[0]?.d ?? "");
  const BUCKETS = ["b0_30", "b31_60", "b61_90", "b91_plus"] as const;
  type Ar = { total: Decimal; d61: Decimal; credits: Decimal; b: Record<(typeof BUCKETS)[number], Decimal>; lid: unknown };
  const ar = new Map<string, Ar>();
  for (const r of c.q("SELECT _lid, tenant_id, b0_30, b31_60, b61_90, b91_plus, total FROM aging WHERE report_date = ?", agingDate)) {
    const e = ar.get(String(r.tenant_id)) ?? { total: ZERO, d61: ZERO, credits: ZERO, b: { b0_30: ZERO, b31_60: ZERO, b61_90: ZERO, b91_plus: ZERO }, lid: r._lid };
    e.total = e.total.add(D(r.total));
    // gross receivables by bucket: positive amounts owed; credits (negative buckets) are shown separately, never netted
    for (const k of BUCKETS) {
      const v = D(r[k]);
      if (v.compare(ZERO) >= 0) e.b[k] = e.b[k].add(v);
      else e.credits = e.credits.add(v);
    }
    e.d61 = e.b.b61_90.add(e.b.b91_plus);
    ar.set(String(r.tenant_id), e);
  }
  const rrMonth = String(c.q("SELECT max(month) AS m FROM rent_roll WHERE month <= ?", c.access.asOf.slice(0, 7))[0]?.m ?? "");
  const rent = new Map<string, { m: Decimal; rec: Decimal; lid: unknown }>();
  for (const r of c.q("SELECT _lid, tenant_id, monthly_base_rent, monthly_recoveries FROM rent_roll WHERE month = ? AND tenant_id IS NOT NULL", rrMonth)) {
    const e = rent.get(String(r.tenant_id)) ?? { m: ZERO, rec: ZERO, lid: r._lid };
    e.m = e.m.add(D(r.monthly_base_rent));
    e.rec = e.rec.add(D(r.monthly_recoveries));
    rent.set(String(r.tenant_id), e);
  }
  const want = a.tenant ? nameKey(a.tenant) : null;
  const pending: Pending[] = [];
  const T = { confirmedAr: ZERO, recordedAr: ZERO, suspectedAr: ZERO, confirmedRent: ZERO, members: 0, grossAr: ZERO, annualBase: ZERO, annualWithRec: ZERO };
  for (const f of fams.values()) {
    if (![...f.links.values()].some((l) => l.status !== "suspected")) continue;
    if (want && !nameKey(f.parent).includes(want) && ![...f.links.keys()].some((t) => t === a.tenant || nameKey(String(byId.get(t)?.legal_name ?? "")).includes(want))) continue;
    const z = () => ({ ar: ZERO, d61: ZERO, rent: ZERO, rec: ZERO, credits: ZERO, b: { b0_30: ZERO, b31_60: ZERO, b61_90: ZERO, b91_plus: ZERO } as Record<(typeof BUCKETS)[number], Decimal>, n: 0 });
    const sums = { confirmed: z(), recorded: z(), suspected: z() };
    const members: string[] = [];
    const lids: unknown[] = [];
    for (const l of [...f.links.values()].sort((x, y) => (x.status < y.status ? -1 : 1))) {
      const e = sums[l.status];
      const r1 = ar.get(l.tenant);
      const r2 = rent.get(l.tenant);
      e.ar = e.ar.add(r1?.total ?? ZERO);
      e.d61 = e.d61.add(r1?.d61 ?? ZERO);
      e.rent = e.rent.add(r2?.m ?? ZERO);
      e.rec = e.rec.add(r2?.rec ?? ZERO);
      e.credits = e.credits.add(r1?.credits ?? ZERO);
      for (const k of BUCKETS) e.b[k] = e.b[k].add(r1?.b[k] ?? ZERO);
      e.n++;
      members.push(`${l.tenant} ${byId.get(l.tenant)?.legal_name ?? ""} [${l.status}: ${l.source}] AR ${f2(r1?.total ?? ZERO)}, base rent ${f2(r2?.m ?? ZERO)}/mo`);
      if (l.status !== "suspected") lids.push(...l.lids, r1?.lid, r2?.lid);
    }
    T.confirmedAr = T.confirmedAr.add(sums.confirmed.ar);
    T.recordedAr = T.recordedAr.add(sums.recorded.ar);
    T.suspectedAr = T.suspectedAr.add(sums.suspected.ar);
    T.confirmedRent = T.confirmedRent.add(sums.confirmed.rent);
    const fl = sums.recorded.n ? [`${sums.recorded.n} tenant(s) linked only by a system field, no executed document`] : [];
    if (sums.suspected.n) fl.push(`${sums.suspected.n} look-alike name(s) suspected, not merged`);
    const cf = sums.confirmed;
    const grossAr = BUCKETS.reduce((x, k) => x.add(cf.b[k]), ZERO);
    T.members += cf.n;
    T.grossAr = T.grossAr.add(grossAr);
    T.annualBase = T.annualBase.add(cf.rent.multiply("12"));
    T.annualWithRec = T.annualWithRec.add(cf.rent.add(cf.rec).multiply("12"));
    pending.push({ key: f.parent, values: { member_count: String(cf.n), member_tenant_ids: [...f.links.values()].filter((l) => l.status === "confirmed").map((l) => l.tenant).sort().join(" "), gross_ar: f2(grossAr), ar_0_30: f2(cf.b.b0_30), ar_31_60: f2(cf.b.b31_60), ar_61_90: f2(cf.b.b61_90), ar_91_plus: f2(cf.b.b91_plus), ar_credits: f2(cf.credits), annual_base_rent: f2(cf.rent.multiply("12")), annual_rent_with_recoveries: f2(cf.rent.add(cf.rec).multiply("12")), suspected_reasons: [...f.links.values()].filter((l) => l.status === "suspected").map((l) => `${l.tenant} ${byId.get(l.tenant)?.legal_name ?? ""}: ${l.source}`).join("; ") || null, confirmed_tenants: String(sums.confirmed.n), recorded_tenants: String(sums.recorded.n), suspected_tenants: String(sums.suspected.n), confirmed_ar: f2(sums.confirmed.ar), confirmed_ar_61_plus: f2(sums.confirmed.d61), confirmed_monthly_rent: f2(sums.confirmed.rent), recorded_ar: f2(sums.recorded.ar), recorded_monthly_rent: f2(sums.recorded.rent), suspected_ar: f2(sums.suspected.ar), suspected_monthly_rent: f2(sums.suspected.rent), confirmed_plus_recorded_ar: f2(sums.confirmed.ar.add(sums.recorded.ar)), documents: [...f.docs].join(" "), members: members.join("; ") }, flags: fl, lids, sort: [Number(sums.confirmed.ar.add(sums.recorded.ar).toFixed(2, "half-up"))] });
  }
  if (!pending.length) flags.push("no_documented_tenant_families");
  const totals = { families: String(pending.length), confirmed_members: String(T.members), family_gross_ar: f2(T.grossAr), family_annual_base_rent: f2(T.annualBase), family_annual_rent_with_recoveries: f2(T.annualWithRec), confirmed_ar: f2(T.confirmedAr), recorded_ar: f2(T.recordedAr), suspected_ar: f2(T.suspectedAr), confirmed_monthly_rent: f2(T.confirmedRent), aging_date: agingDate || null, rent_roll_month: rrMonth || null };
  const def = "Tenant families resolved from executed documents: a guaranty naming the guarantor as parent/affiliate of the tenant, or a lease or estoppel recital stating the tenant is a (wholly owned) subsidiary or affiliate of the parent (confirmed), corroborated by lease guaranty clauses and amendment recitals; a shared tax id (confirmed); a tracker parent/guarantor field alone (recorded); look-alike names (suspected, never merged). Family receivables = gross AR by aging bucket of confirmed members on the latest aging (credits shown separately, never netted); annual base rent = 12 × monthly base rent on the latest rent roll, with recoveries shown separately (12 × (base + recoveries)).";
  return c.finish("document_links", `aging ${agingDate}, rent roll ${rrMonth}`, def, { tenant: a.tenant ?? null, include_suspected: String(a.include_suspected !== false) }, totals, pending, flags, { id: "analysis:document_links", label: "Tenant families from documents, with linked AR and rent", formula: "Σ families AR of confirmed members (recorded and suspected shown separately)", result: totals.confirmed_ar ?? "0.00", unit: "USD", excluded: [] }, (p) => ({ label: `${p.key}: ${p.values.confirmed_tenants} confirmed tenant(s) AR`, value: p.values.confirmed_ar ?? "0.00", unit: "USD", evidenceIds: [] }));
}

/* ------------------------------------------------------------- recovery_detail */

interface RecoveryTerms {
  doc: string;
  lid: unknown;
  method: string | null;
  pools: string[];
  sharePct: Decimal | null;
  shareText: string | null;
  tenantSf: Decimal | null;
  buildingSf: Decimal | null;
  baseYear: number | null;
  capPct: Decimal | null;
  capOver: number | null;
  capCumulative: boolean;
  grossUpPct: Decimal | null;
  adminPct: Decimal | null;
  mgmtCapPct: Decimal | null;
  start: string | null;
  end: string | null;
  lids: unknown[];
}

function recoveryDetail(c: Ctx): AnalysisResult {
  const a = c.args;
  const flags: string[] = [];
  const lastFull = (() => {
    const m = c.latestClosedMonth();
    return Number(m.slice(5, 7)) === 12 ? Number(m.slice(0, 4)) : Number(m.slice(0, 4)) - 1;
  })();
  const years = (a.years?.length ? a.years : [a.year ?? lastFull]).map(Number).filter((y) => Number.isFinite(y)).sort();
  const tol = D(String(a.tolerance ?? 1));
  const leaseIds = new Set(c.q("SELECT lease_id FROM leases").map((l) => String(l.lease_id)));
  // lease recovery terms from executed leases (Article 3 and the term clause)
  const terms = new Map<string, RecoveryTerms>();
  for (const r of c.q("SELECT c._lid, c.text, d.doc_id, d.title, d.related, d.property_code FROM clauses c JOIN documents d ON d.doc_id = c.doc_id WHERE d.doc_type = 'lease' AND d.executed = 1 AND (c.text LIKE '%Method.%' OR c.text LIKE '%Tenant''s Share.%' OR c.text LIKE '%Base Year.%' OR c.text LIKE '%CAM Cap.%' OR c.text LIKE '%Exclusions.%' OR c.text LIKE '%Gross-Up.%' OR c.text LIKE '%Administrative Fee.%' OR c.text LIKE '%Commencement Date%') ORDER BY d.effective_date, c._lid")) {
    if (!c.want(r.property_code)) continue;
    const id = `${r.title ?? ""} ${r.related ?? ""}`.split(/[\s,()]+/).find((x) => leaseIds.has(x));
    if (!id) continue;
    let k = terms.get(id);
    if (!k || k.doc !== String(r.doc_id)) terms.set(id, (k = { doc: String(r.doc_id), lid: r._lid, method: null, pools: [], sharePct: null, shareText: null, tenantSf: null, buildingSf: null, baseYear: null, capPct: null, capOver: null, capCumulative: false, grossUpPct: null, adminPct: null, mgmtCapPct: null, start: null, end: null, lids: [] }));
    const t = String(r.text);
    let m: RegExpExecArray | null;
    if ((m = /Method\.\s*([^;.]+)(?:;\s*pools:\s*([^.]+))?/i.exec(t))) {
      k.method = m[1]!.trim();
      k.pools = (m[2] ?? "").split(/,\s*/).map((x) => x.trim().toUpperCase()).filter(Boolean);
      k.lids.push(r._lid);
    }
    if ((m = /Tenant's Share\.\s*([\d.]+)%(?:\s*\(([\d,]+)\s*\/\s*([\d,]+)\s*RSF\))?/i.exec(t))) {
      k.sharePct = D(m[1]!);
      k.shareText = m[1]!;
      if (m[2]) [k.tenantSf, k.buildingSf] = [D(m[2].replace(/,/g, "")), D(m[3]!.replace(/,/g, ""))];
      k.lids.push(r._lid);
    }
    if ((m = /Base Year\.\s*(?:Calendar year\s*)?(\d{4})/i.exec(t))) k.baseYear = Number(m[1]);
    if ((m = /CAM Cap\.[^%]*?([\d.]+)%[^.]*?(non-cumulative|cumulative)?\)?\s*over\s*(\d{4})/i.exec(t))) {
      k.capPct = D(m[1]!);
      k.capCumulative = /^cumulative/i.test(m[2] ?? "") || (/cumulative/i.test(t) && !/non-cumulative/i.test(t));
      k.capOver = Number(m[3]);
      k.lids.push(r._lid);
    }
    if ((m = /management fees above ([\d.]+)% of gross receipts/i.exec(t))) k.mgmtCapPct = D(m[1]!);
    if ((m = /grossed up to ([\d.]+)% occupancy/i.exec(t))) {
      k.grossUpPct = D(m[1]!);
      k.lids.push(r._lid);
    }
    if ((m = /Administrative Fee\.\s*([\d.]+)%/i.exec(t))) k.adminPct = D(m[1]!);
    if ((m = /Commencement Date\W+(\d{4}-\d{2}-\d{2})\W+Expiration Date\W+(\d{4}-\d{2}-\d{2})/i.exec(t))) [k.start, k.end] = [m[1]!, m[2]!];
  }
  // property pools per calendar year from the income statement (NOI expense accounts by account group)
  const groupOf = new Map(c.q("SELECT CAST(account AS TEXT) AS a, account_group AS g, category, in_noi FROM chart_of_accounts").filter((r) => String(r.in_noi).toUpperCase() === "Y").map((r) => [String(r.a), { g: String(r.g ?? "").toLowerCase(), rev: /revenue/i.test(String(r.category)) }]));
  const poolOf = (g: string): "TAX" | "INS" | "CAM" | null => (/tax/.test(g) ? "TAX" : /insur/.test(g) ? "INS" : /bad debt|depreciation/.test(g) ? null : "CAM");
  const VARIABLE = new RegExp(a.variable_groups?.length ? a.variable_groups.join("|") : "utilit|repair|contract services", "i");
  type Pool = { TAX: Decimal; INS: Decimal; CAM: Decimal; mgmt: Decimal; variable: Decimal; controllable: Decimal; revenue: Decimal; months: Set<string>; lid: unknown };
  const pools = new Map<string, Pool>();
  const yearsNeeded = new Set<number>(years.flatMap((y) => [y, y - 1]));
  for (const tm of terms.values()) {
    if (tm.baseYear) yearsNeeded.add(tm.baseYear);
    if (tm.capOver) yearsNeeded.add(tm.capOver);
  }
  const yrs = [...yearsNeeded].map(String);
  for (const r of c.q(`SELECT property_code AS p, substr(month, 1, 4) AS y, CAST(account AS TEXT) AS a, sum(amount) AS amt, group_concat(DISTINCT month) AS ms, min(_lid) AS lid FROM income_statement WHERE substr(month, 1, 4) IN ${inList(yrs)} GROUP BY property_code, y, account`, ...yrs)) {
    const g = groupOf.get(String(r.a));
    if (!g) continue;
    const k = `${r.p}|${r.y}`;
    const e = pools.get(k) ?? { TAX: ZERO, INS: ZERO, CAM: ZERO, mgmt: ZERO, variable: ZERO, controllable: ZERO, revenue: ZERO, months: new Set<string>(), lid: r.lid };
    for (const m of String(r.ms ?? "").split(",")) e.months.add(m);
    const amt = D(r.amt);
    if (g.rev) e.revenue = e.revenue.add(amt);
    else {
      const p = poolOf(g.g);
      if (p) e[p] = e[p].add(amt);
      if (p === "CAM") {
        if (/manage/.test(g.g)) e.mgmt = e.mgmt.add(amt);
        if (VARIABLE.test(g.g)) e.variable = e.variable.add(amt);
        // controllable CAM excludes utilities (non-controllable by convention)
        if (!/utilit/.test(g.g)) e.controllable = e.controllable.add(amt);
      }
    }
    pools.set(k, e);
  }
  // average physical occupancy per property-year (rent roll area), for gross-up
  const occ = new Map<string, Decimal>();
  for (const r of c.q(`SELECT property_code AS p, substr(month, 1, 4) AS y, sum(CASE WHEN lower(COALESCE(status, '')) LIKE '%vacant%' THEN 0 ELSE area_sf END) AS o, sum(area_sf) AS t FROM rent_roll WHERE substr(month, 1, 4) IN ${inList(years.map(String))} GROUP BY property_code, y`, ...years.map(String))) if (!D(r.t).isZero()) occ.set(`${r.p}|${r.y}`, D(r.o).multiply("100").divide(D(r.t), { scale: 12 }));
  // billed recovery estimates per lease-year, and reconciliation billings for the year (billed the following year)
  const billed = new Map<string, { est: Decimal; recon: Decimal; lids: unknown[] }>();
  const ys = years.map(String);
  for (const r of c.q(`SELECT lease_id, substr(period, 1, 4) AS y, charge_code, description, sum(amount) AS amt, min(_lid) AS lid FROM invoices WHERE lease_id IS NOT NULL AND (substr(period, 1, 4) IN ${inList(ys)} OR substr(period, 1, 4) IN ${inList(ys.map((y) => String(Number(y) + 1)))}) AND charge_code IN ('CAM', 'RET', 'INS', 'TAX', 'REC') GROUP BY lease_id, y, charge_code, description`, ...ys, ...ys.map((y) => String(Number(y) + 1)))) {
    const isRec = String(r.charge_code) === "REC";
    const forYear = isRec ? /(\d{4})/.exec(String(r.description ?? ""))?.[1] ?? String(Number(r.y) - 1) : String(r.y);
    if (!ys.includes(forYear)) continue;
    const k = `${r.lease_id}|${forYear}`;
    const e = billed.get(k) ?? { est: ZERO, recon: ZERO, lids: [] };
    if (isRec) e.recon = e.recon.add(D(r.amt));
    else e.est = e.est.add(D(r.amt));
    if (e.lids.length < 2) e.lids.push(r.lid);
    billed.set(k, e);
  }
  // executed reconciliation statements, where present: the share the landlord presented
  const reconDoc = new Map<string, { doc: string; share: Decimal | null; pools: Map<string, Decimal>; lid: unknown }>();
  for (const r of c.q("SELECT c._lid, c.text, d.doc_id, d.title, d.related, d.effective_date FROM clauses c JOIN documents d ON d.doc_id = c.doc_id WHERE d.doc_type LIKE '%reconcil%' AND d.executed = 1 AND (c.text LIKE '%Tenant''s share $%' OR c.text LIKE '%Property pool cost%') ORDER BY c._lid")) {
    const id = `${r.title ?? ""} ${r.related ?? ""}`.split(/[\s,()]+/).find((x) => leaseIds.has(x));
    const y = /(\d{4})/.exec(String(r.title ?? ""))?.[1] ?? String(r.effective_date ?? "").slice(0, 4);
    if (!id) continue;
    const e = reconDoc.get(`${id}|${y}`) ?? { doc: String(r.doc_id), share: null, pools: new Map<string, Decimal>(), lid: r._lid };
    const m = /Tenant's share \$([\d,]+(?:\.\d+)?)/.exec(String(r.text));
    if (m) e.share = D(m[1]!.replace(/,/g, ""));
    for (const pm of String(r.text).matchAll(/^\|\s*([A-Z]{2,})\s*\|\s*\$([\d,]+(?:\.\d+)?)\s*\|/gm)) e.pools.set(pm[1]!, D(pm[2]!.replace(/,/g, "")));
    reconDoc.set(`${id}|${y}`, e);
  }
  const leaseRows = new Map(c.q("SELECT lease_id, property_code AS p, start_date, end_date, move_out FROM leases").map((l) => [String(l.lease_id), l]));
  const pending: Pending[] = [];
  const T = { computed: ZERO, billed: ZERO, diff: ZERO, leaseYears: 0, over: 0, under: 0, capped: 0, grossed: 0 };
  for (const [lease, k] of terms) {
    const lr = leaseRows.get(lease);
    const p = String(lr?.p ?? "");
    if (!p || !k.sharePct || /gross/i.test(k.method ?? "") && !k.pools.length) continue;
    for (const y of years) {
      const st = s(lr?.start_date) ?? k.start;
      const en = [s(lr?.end_date) ?? k.end, s(lr?.move_out)].filter((x): x is string => !!x).sort()[0] ?? null;
      const from = st && st > `${y}-01-01` ? st : `${y}-01-01`;
      const to = en && en < `${y}-12-31` ? en : `${y}-12-31`;
      if (from > to) continue;
      const months = monthsBetween(from, to.slice(0, 7)) + 1;
      const pr = pools.get(`${p}|${y}`);
      const f: string[] = [];
      if (!pr || pr.months.size < 12) {
        if (!flags.includes(`incomplete_actuals:${p} ${y}`)) flags.push(`incomplete_actuals:${p} ${y}`);
        continue;
      }
      const share = k.sharePct.divide("100", { scale: 12 });
      const prorate = Decimal.parse(String(months)).divide("12", { scale: 12 });
      // CAM: management fees above the lease cap are excluded
      let cam = pr.CAM;
      let mgmtExcl = ZERO;
      if (k.mgmtCapPct && !pr.revenue.isZero()) {
        const allowed = pr.revenue.multiply(k.mgmtCapPct).divide("100", { scale: 12 });
        if (pr.mgmt.compare(allowed) > 0) mgmtExcl = pr.mgmt.subtract(allowed);
        cam = cam.subtract(mgmtExcl);
      }
      // gross-up of variable expenses to the stated occupancy
      const o = occ.get(`${p}|${y}`) ?? null;
      let grossUp = ZERO;
      if (k.grossUpPct && o && o.compare(k.grossUpPct) < 0 && !o.isZero()) {
        grossUp = pr.variable.multiply(k.grossUpPct.divide(o, { scale: 12 }).subtract("1"));
        cam = cam.add(grossUp);
        T.grossed++;
      }
      // cap on controllable CAM: prior year's controllable × (1 + cap) (non-cumulative), or the cap-base year compounded (cumulative)
      let capPool: Decimal | null = null;
      let capReduction = ZERO;
      if (k.capPct && k.capOver && y > k.capOver) {
        const base = k.capCumulative ? pools.get(`${p}|${k.capOver}`) : pools.get(`${p}|${y - 1}`);
        if (base && base.months.size >= 12) {
          const steps = k.capCumulative ? y - k.capOver : 1;
          let cap = base.controllable;
          for (let i = 0; i < steps; i++) cap = cap.multiply(Decimal.parse("1").add(k.capPct.divide("100", { scale: 12 })));
          capPool = cap;
          const controllable = pr.controllable.add(grossUp).subtract(mgmtExcl);
          if (controllable.compare(cap) > 0) {
            capReduction = controllable.subtract(cap);
            cam = cam.subtract(capReduction);
            T.capped++;
          }
        } else f.push(`cap_base_year_${k.capCumulative ? k.capOver : y - 1}_actuals_unavailable`);
      }
      // base-year leases pay only the increase over the base year's pools
      let baseAmt: Decimal | null = null;
      const byPool = { CAM: cam, TAX: pr.TAX, INS: pr.INS };
      if (/base year/i.test(k.method ?? "") && k.baseYear) {
        const b = pools.get(`${p}|${k.baseYear}`);
        if (y <= k.baseYear) baseAmt = cam.add(pr.TAX).add(pr.INS);
        else if (b && b.months.size >= 12) baseAmt = b.CAM.add(b.TAX).add(b.INS);
        else f.push(`base_year_${k.baseYear}_actuals_unavailable`);
      }
      const admin = k.adminPct ? byPool.CAM.multiply(k.adminPct).divide("100", { scale: 12 }) : ZERO;
      const recoverable = (k.pools.length ? k.pools : ["CAM", "TAX", "INS"]).reduce((x, q) => x.add(byPool[q as keyof typeof byPool] ?? ZERO), ZERO).add(k.pools.includes("CAM") || !k.pools.length ? admin : ZERO);
      let computed: Decimal | null;
      if (/fixed/i.test(k.method ?? "")) {
        computed = null;
        f.push("fixed CAM: billed amount is the contract amount");
      } else if (baseAmt !== null) computed = max0(recoverable.subtract(baseAmt)).multiply(share).multiply(prorate);
      else if (/base year/i.test(k.method ?? "")) computed = null;
      else computed = recoverable.multiply(share).multiply(prorate);
      const b = billed.get(`${lease}|${y}`);
      const billedEst = b?.est ?? ZERO;
      const billedTotal = billedEst.add(b?.recon ?? ZERO);
      const diff = computed ? computed.subtract(billedTotal) : null;
      const rd = reconDoc.get(`${lease}|${y}`);
      if (diff && diff.abs().compare(tol) > 0) {
        diff.compare(ZERO) > 0 ? T.over++ : T.under++;
        f.push(diff.compare(ZERO) > 0 ? `under-billed by ${f2(diff)}` : `over-billed by ${f2(diff.negate())}`);
      }
      if (rd?.share && computed && rd.share.subtract(computed).abs().compare(tol) > 0) f.push(`reconciliation ${rd.doc} share ${f2(rd.share)} differs from computed by ${f2(rd.share.subtract(computed))}`);
      for (const [q, v] of rd?.pools ?? []) {
        const mine = (pr as unknown as Record<string, Decimal>)[q];
        if (mine && v.subtract(mine).abs().compare(tol) > 0) f.push(`reconciliation ${q} pool ${f2(v)} vs actual ${f2(mine)} (${f2(v.subtract(mine))})`);
      }
      T.leaseYears++;
      if (computed) {
        T.computed = T.computed.add(computed);
        T.billed = T.billed.add(billedTotal);
      }
      T.diff = T.diff.add(diff ?? ZERO);
      const sf = k.buildingSf && !k.buildingSf.isZero() ? k.buildingSf : null;
      pending.push({
        key: `${lease} ${y}`,
        values: { lease_id: lease, property_code: p, year: String(y), method: k.method, pools: k.pools.join(" ") || null, pro_rata_share_pct: k.shareText ?? k.sharePct.toString(), tenant_rsf: k.tenantSf?.toString() ?? null, building_rsf: k.buildingSf?.toString() ?? null, months_in_year: String(months), cam_pool: f2(pr.CAM), tax_pool: f2(pr.TAX), ins_pool: f2(pr.INS), management_fee_excluded: f2(mgmtExcl), occupancy_pct: o?.toFixed(1, "half-up") ?? null, gross_up_to_pct: k.grossUpPct?.toString() ?? null, gross_up_adjustment: f2(grossUp), cap_pct: k.capPct?.toString() ?? null, cap_basis: k.capPct ? (k.capCumulative ? `cumulative over ${k.capOver}` : `non-cumulative over ${k.capOver}`) : null, cap_pool: f2(capPool), cap_per_sf: capPool && sf ? capPool.divide(sf, { scale: 12 }).toFixed(4, "half-up") : null, cap_reduction: f2(capReduction), base_year: k.baseYear ? String(k.baseYear) : null, base_year_amount: f2(baseAmt), admin_fee_pct: k.adminPct?.toString() ?? null, admin_fee: f2(admin), recoverable_pool: f2(recoverable), computed_share: f2(computed), billed_estimates: f2(billedEst), billed_reconciliation: f2(b?.recon ?? null), billed_total: f2(billedTotal), computed_minus_billed: f2(diff), reconciliation_doc: rd?.doc ?? null, reconciliation_doc_share: f2(rd?.share ?? null), reconciliation_cam_pool: f2(rd?.pools.get("CAM") ?? null), reconciliation_tax_pool: f2(rd?.pools.get("TAX") ?? null), reconciliation_ins_pool: f2(rd?.pools.get("INS") ?? null), lease_doc: k.doc },
        flags: f,
        lids: [...k.lids.slice(0, 3), pr.lid, ...(b?.lids ?? []), rd?.lid],
        sort: [Math.abs(Number((diff ?? ZERO).toFixed(2, "half-up")))],
      });
    }
  }
  const totals = { lease_years: String(T.leaseYears), computed_share: f2(T.computed), billed_total: f2(T.billed), computed_minus_billed: f2(T.diff), under_billed_lease_years: String(T.over), over_billed_lease_years: String(T.under), capped_lease_years: String(T.capped), grossed_up_lease_years: String(T.grossed) };
  const def = "Per lease and calendar year, the tenant's recovery share computed from the executed lease (Article 3: method and pools, pro-rata share and RSF, base year, CAM cap, exclusions, gross-up, administrative fee) and the property's actual pools (income statement: TAX = tax accounts, INS = insurance, CAM = other operating expenses except bad debt; management fees above the lease cap excluded). Gross-up: variable expenses (utilities, repairs, contract services) × (gross-up % ÷ average occupancy − 1) when occupancy is below the stated level. Cap: controllable CAM (CAM less utilities) limited to the prior year's × (1 + cap) (non-cumulative) or the cap year's compounded (cumulative); cap_per_sf = cap pool ÷ building RSF. Base year: share of the increase over the base year's pools. Admin fee on the CAM pool. Computed = recoverable × share × months/12; billed = recovery estimates for the year + reconciliation billed for the year.";
  return c.finish("recovery_detail", years.join(", "), def, { years: years.join(","), tolerance: tol.toString(), variable_groups: a.variable_groups?.join(",") ?? "utilities,repairs,contract services" }, totals, pending, flags.length > 20 ? [...flags.slice(0, 20), `…${flags.length - 20} more`] : flags, { id: `analysis:recovery_detail:${years.join("-")}`, label: `Recovery detail ${years.join(", ")}`, formula: "Σ lease-years (computed share − billed)", result: totals.computed_minus_billed ?? "0.00", unit: "USD", excluded: [] }, (x) => ({ label: `${x.key} computed ${x.values.computed_share} vs billed ${x.values.billed_total}`, value: x.values.computed_minus_billed ?? "0.00", unit: "USD", evidenceIds: [] }));
}

/* ------------------------------------------------------------ refinance_sizing */

function refinanceSizing(c: Ctx): AnalysisResult {
  const a = c.args;
  const flags: string[] = [];
  const P = (v: unknown) => (v === null || v === undefined || v === "" ? null : D(String(v).replace(/[%,$\s]/g, "")));
  const pctOf = (v: unknown) => {
    const d = P(v);
    return d && d.compare("1") < 0 && !d.isZero() ? d.multiply("100") : d;
  };
  const dscr = D(String(a.min_dscr ?? 1.25));
  const dy = D(String(a.min_debt_yield_pct ?? 8));
  const ltv = D(String(a.max_ltv_pct ?? 65));
  const loans = c.q("SELECT _lid, loan_id, loan_type, status, collateral_codes, allocated_amounts, current_balance, rate_type, fixed_rate, index_name, spread, all_in_rate, amortization_years, maturity_date FROM loans ORDER BY loan_id").filter((l) => !a.loans?.length || a.loans.includes(String(l.loan_id)));
  const terms = new Map<string, Map<string, Row>>();
  if (c.has("loan_terms")) for (const t of c.q("SELECT _lid, loan_id, field, value, doc_id, clause_ref FROM loan_terms WHERE executed = 1 ORDER BY effective_date")) {
    const m = terms.get(String(t.loan_id)) ?? new Map<string, Row>();
    m.set(String(t.field), t);
    terms.set(String(t.loan_id), m);
  }
  const spreadOf = (l: Row) => pctOf(terms.get(String(l.loan_id))?.get("spread_pct")?.value) ?? pctOf(l.spread);
  // index: parameter, else implied by the floating loans (all-in rate − spread), median, flagged inferred
  const implied = loans.filter((l) => /float/i.test(String(l.rate_type)) && l.all_in_rate && spreadOf(l)).map((l) => pctOf(l.all_in_rate)!.subtract(spreadOf(l)!));
  const index = a.index_rate_pct !== undefined ? D(String(a.index_rate_pct)) : median(implied);
  const indexSource = a.index_rate_pct !== undefined ? "parameter" : index ? `implied by ${implied.length} floating loans (all-in − spread, median)` : "unavailable";
  if (a.index_rate_pct === undefined) flags.push(index ? `index_rate_inferred:${index.toFixed(4, "half-up")}% (${indexSource})` : "index_rate_unavailable: pass index_rate_pct or rate_pct");
  const floatSpreads = loans.filter((l) => /float/i.test(String(l.rate_type))).map(spreadOf).filter((x): x is Decimal => !!x);
  const medSpread = median(floatSpreads);
  // NOI: T12 ending the latest closed month; value: latest external appraisal
  const end = a.end_month ?? c.latestClosedMonth();
  const months = monthsEnding(end, 12);
  const accts = c.noiAccounts();
  const noi = new Map<string, { v: Decimal; months: Set<string>; lid: unknown }>();
  for (const r of c.q(`SELECT property_code AS p, month, CAST(account AS TEXT) AS a, sum(amount) AS amt, min(_lid) AS lid FROM income_statement WHERE month IN ${inList(months)} GROUP BY property_code, month, account`, ...months)) {
    const k = accts.get(String(r.a));
    if (!k) continue;
    const e = noi.get(String(r.p)) ?? { v: ZERO, months: new Set<string>(), lid: r.lid };
    e.v = k === "revenue" ? e.v.add(D(r.amt)) : e.v.subtract(D(r.amt));
    e.months.add(String(r.month));
    noi.set(String(r.p), e);
  }
  const val = new Map<string, Row>();
  for (const v of c.q("SELECT _lid, property_code AS p, valuation_date, value, source_type FROM valuations WHERE value IS NOT NULL ORDER BY valuation_date")) if (/external|apprais/i.test(String(v.source_type ?? "")) || !val.has(String(v.p))) val.set(String(v.p), v);
  // collateral shared by several outstanding loans: each loan gets its allocated share of the property's NOI and value
  const outstanding = (l: Row) => !/repaid|refinanced|paid/i.test(String(l.status ?? "")) && D(l.current_balance).compare(ZERO) > 0;
  const alloc = (l: Row) => {
    const codes = String(l.collateral_codes ?? "").split(/[\s,;]+/).filter(Boolean);
    const amts = String(l.allocated_amounts ?? "").split(/[\s,;]+/).filter(Boolean).map((x) => D(x));
    return codes.map((p, i) => ({ p, amt: amts[i] ?? (codes.length === 1 ? D(l.current_balance) : ZERO) }));
  };
  const onProp = new Map<string, Decimal>();
  for (const l of loans) if (outstanding(l)) for (const x of alloc(l)) onProp.set(x.p, (onProp.get(x.p) ?? ZERO).add(x.amt));
  const pending: Pending[] = [];
  const T = { balance: ZERO, maxProceeds: ZERO, gap: ZERO, shortfallLoans: 0, sized: 0, bind: { DSCR: 0, "debt yield": 0, LTV: 0 } as Record<string, number> };
  for (const l of loans) {
    const id = String(l.loan_id);
    const f: string[] = [];
    const tm = terms.get(id);
    const bal = D(l.current_balance);
    const isOut = outstanding(l);
    if (!isOut) f.push(`not outstanding (${l.status ?? "no balance"}): sizing shown against its collateral for reference`);
    // rate: parameter all-in, else index + spread (loan's executed spread; fixed loans use the floating median spread or spread_bps)
    let spread = a.spread_bps !== undefined ? D(String(a.spread_bps)).divide("100", { scale: 12 }) : spreadOf(l);
    if (!spread && a.spread_bps === undefined) {
      spread = medSpread;
      if (spread) f.push(`fixed-rate loan: spread ${spread.toFixed(2, "half-up")}% = median of floating loans' executed spreads`);
    }
    const rate = a.rate_pct !== undefined ? D(String(a.rate_pct)) : index && spread ? index.add(spread) : null;
    const amortTerm = tm?.get("amortization")?.value;
    const amortYears = a.amortization_years ?? (amortTerm && /^\d+/.test(String(amortTerm)) ? Number(/^(\d+)/.exec(String(amortTerm))![1]) : P(l.amortization_years)?.toString() ? Number(P(l.amortization_years)!.toString()) : 30);
    // annual debt constant: rate for interest-only, else the mortgage constant (computed in binary floating point, rounded to 12 places)
    const constant = rate ? (amortYears > 0 ? (() => { const r = Number(rate.toString()) / 1200; const n = amortYears * 12; return Decimal.parse(((r / (1 - (1 + r) ** -n)) * 12).toFixed(12)); })() : rate.divide("100", { scale: 12 })) : null;
    let n = ZERO;
    let v = ZERO;
    let noiOk = true;
    const lids: unknown[] = [l._lid, tm?.get("spread_pct")?._lid];
    const shares: string[] = [];
    const parts = alloc(l);
    if (!parts.length) f.push("no collateral recorded");
    for (const x of parts) {
      const tot = onProp.get(x.p);
      const share = isOut && tot && !tot.isZero() ? x.amt.divide(tot, { scale: 12 }) : Decimal.parse("1");
      if (!share.equals("1")) shares.push(`${x.p} ${share.multiply("100").toFixed(1, "half-up")}%`);
      const e = noi.get(x.p);
      if (!e || e.months.size < 12) noiOk = false;
      else {
        n = n.add(e.v.multiply(share));
        lids.push(e.lid);
      }
      const vr = val.get(x.p);
      if (vr) {
        v = v.add(D(vr.value).multiply(share));
        lids.push(vr._lid);
      }
    }
    if (shares.length) f.push(`collateral shared with other loans: allocated share ${shares.join(", ")}`);
    if (!noiOk) f.push(`no complete T12 NOI ending ${end} for all collateral`);
    const byDscr = noiOk && constant && !constant.isZero() ? max0(n).divide(dscr, { scale: 12 }).divide(constant, { scale: 12 }) : null;
    const byDy = noiOk ? max0(n).multiply("100").divide(dy, { scale: 12 }) : null;
    const byLtv = v.isZero() ? null : v.multiply(ltv).divide("100", { scale: 12 });
    const cands = [["DSCR", byDscr], ["debt yield", byDy], ["LTV", byLtv]].filter((x): x is [string, Decimal] => !!x[1]);
    const binding = cands.length ? cands.reduce((x, y) => (y[1].compare(x[1]) < 0 ? y : x)) : null;
    const gap = binding ? binding[1].subtract(bal) : null;
    if (cands.length < 3) f.push(`constraints unavailable: ${["DSCR", "debt yield", "LTV"].filter((k) => !cands.some((x) => x[0] === k)).join(", ")}`);
    if (binding && isOut) {
      T.sized++;
      T.balance = T.balance.add(bal);
      T.maxProceeds = T.maxProceeds.add(binding[1]);
      T.gap = T.gap.add(gap!);
      T.bind[binding[0]]!++;
      if (gap!.compare(ZERO) < 0) {
        T.shortfallLoans++;
        f.push(`refinance shortfall ${f2(gap!.negate())}: paydown needed`);
      }
    }
    pending.push({
      key: id,
      values: { loan_type: s(l.loan_type), status: s(l.status), collateral: parts.map((x) => x.p).join(" ") || null, maturity_date: s(tm?.get("maturity_date")?.value ?? l.maturity_date), current_balance: f2(bal), rate_type: s(l.rate_type), index_rate_pct: index?.toFixed(4, "half-up") ?? null, spread_pct: spread?.toFixed(4, "half-up") ?? null, sizing_rate_pct: rate?.toFixed(4, "half-up") ?? null, current_all_in_rate: s(l.all_in_rate), amortization_years: amortYears > 0 ? String(amortYears) : "interest-only", debt_constant: constant?.toFixed(6, "half-up") ?? null, t12_noi: noiOk ? f2(n) : null, value: v.isZero() ? null : f2(v), max_by_dscr: f2(byDscr), max_by_debt_yield: f2(byDy), max_by_ltv: f2(byLtv), max_proceeds: f2(binding?.[1] ?? null), binding_constraint: binding?.[0] ?? null, gap_vs_balance: f2(gap), implied_dscr_at_balance: noiOk && constant && !bal.isZero() ? n.divide(bal.multiply(constant), { scale: 12 }).toFixed(2, "half-up") : null, implied_debt_yield_pct: noiOk && !bal.isZero() ? n.multiply("100").divide(bal, { scale: 12 }).toFixed(2, "half-up") : null, implied_ltv_pct: !v.isZero() ? bal.multiply("100").divide(v, { scale: 12 }).toFixed(1, "half-up") : null },
      flags: f,
      lids,
      sort: [isOut ? 1 : 0, gap ? -Number(gap.toFixed(2, "half-up")) : -Infinity],
    });
  }
  const totals = { loans: String(pending.length), outstanding_sized: String(T.sized), outstanding_balance: f2(T.balance), max_proceeds: f2(T.maxProceeds), net_gap: f2(T.gap), loans_with_shortfall: String(T.shortfallLoans), binding_dscr: String(T.bind.DSCR), binding_debt_yield: String(T.bind["debt yield"]), binding_ltv: String(T.bind.LTV), index_rate_pct: index?.toFixed(4, "half-up") ?? null };
  const def = `Per loan (all loans by default), maximum refinance proceeds = min of: DSCR — T12 NOI ending ${end} ÷ min DSCR ${dscr} ÷ annual debt constant; debt yield — NOI ÷ ${dy}%; LTV — latest appraisal value × ${ltv}%. Rate = rate_pct, else index (index_rate_pct, else implied by floating loans: all-in − executed spread, median) + the loan's executed spread (fixed loans: spread_bps, else the median floating spread). Debt constant: interest-only = rate; amortizing = monthly mortgage constant × 12 (amortization from the executed terms, else 30 years). Collateral shared by several outstanding loans contributes NOI and value in proportion to each loan's allocated amount. Gap = max proceeds − current balance (negative = paydown needed).`;
  return c.finish("refinance_sizing", `T12 ending ${end}`, def, { end_month: end, rate_pct: a.rate_pct?.toString() ?? null, index_rate_pct: index?.toFixed(4, "half-up") ?? null, index_source: indexSource, spread_bps: a.spread_bps?.toString() ?? null, amortization_years: a.amortization_years?.toString() ?? "per loan terms, else 30", min_dscr: dscr.toString(), min_debt_yield_pct: dy.toString(), max_ltv_pct: ltv.toString() }, totals, pending, flags, { id: `analysis:refinance_sizing:${end}`, label: `Refinance sizing, T12 ending ${end}`, formula: "Σ outstanding loans (min(NOI ÷ DSCR ÷ constant, NOI ÷ debt yield, value × LTV) − balance)", result: totals.net_gap ?? "0.00", unit: "USD", excluded: [] }, (x) => (x.values.max_proceeds ? { label: `${x.key} max proceeds (${x.values.binding_constraint}) vs balance ${x.values.current_balance}`, value: x.values.gap_vs_balance ?? "0.00", unit: "USD", evidenceIds: [] } : null));
}

/** Text between a document's front matter/title block and its first numbered clause (the recital/preamble). */
function documentPreamble(root: string, file: string): string | null {
  try {
    const raw = readFileSync(join(root, file), "utf8");
    const body = raw.replace(/^---[\s\S]*?\n---\n/, "");
    const cut = body.search(/^\s*§|^## /m);
    return (cut >= 0 ? body.slice(0, cut) : body).replace(/^>.*$/gm, "").replace(/\s+/g, " ").trim() || null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ rate_ratio */

function rateRatio(c: Ctx): AnalysisResult {
  const a = c.args;
  const by = a.group_by ?? "pm_firm";
  const bands = [...(a.age_bands ?? [10, 20, 30])].sort((x, y) => x - y);
  const flags: string[] = [];
  const incAll = c.q("SELECT _lid, property_code AS p, incident_date AS d, category, vendor, vendor_id, pm_firm, estimated_cost FROM incidents WHERE incident_date IS NOT NULL ORDER BY incident_date");
  const start = a.start_date ?? String(incAll[0]?.d ?? c.access.asOf).slice(0, 10);
  const end = a.end_date ?? c.access.asOf;
  const inc = incAll.filter((i) => String(i.d) >= start && String(i.d) <= end && c.want(i.p) && (!a.categories?.length || a.categories.includes(String(i.category))));
  const props = new Map(c.q("SELECT p._lid, p.property_code, p.property_type, p.year_built, p.acquisition_date, p.disposition_date, t.pm_firm, t.property_manager, t.asset_manager, t.market, t.item_id FROM properties p LEFT JOIN property_tracker t ON t.property_code = p.property_code").map((p) => [String(p.property_code), p]));
  const yearOf = Number(end.slice(0, 4));
  const ageBand = (built: unknown) => {
    const age = yearOf - Number(built);
    if (!Number.isFinite(age)) return "age unknown";
    const i = bands.findIndex((b) => age < b);
    return i === 0 ? `<${bands[0]}y` : i < 0 ? `${bands[bands.length - 1]}y+` : `${bands[i - 1]}-${bands[i]}y`;
  };
  const stratum = (p: Row | undefined) => `${p?.property_type ?? "type unknown"} × ${ageBand(p?.year_built)}`;
  const strata = new Map<string, { obs: Decimal; exp: Decimal }>();
  const groups = new Map<string, { obs: Decimal; exposure: Decimal; byStratum: Map<string, Decimal>; lids: unknown[] }>();
  const g = (k: string) => {
    let e = groups.get(k);
    if (!e) groups.set(k, (e = { obs: ZERO, exposure: ZERO, byStratum: new Map(), lids: [] }));
    return e;
  };
  const st = (k: string) => {
    let e = strata.get(k);
    if (!e) strata.set(k, (e = { obs: ZERO, exp: ZERO }));
    return e;
  };
  let unit: string;
  if (by === "vendor") {
    // event rate among the incidents each vendor handled: event = estimated cost ≥ min_cost; strata add the incident category
    const min = D(String(a.min_cost ?? 10000));
    unit = `incidents handled (event: estimated cost ≥ ${min})`;
    for (const i of inc) {
      const k = `${stratum(props.get(String(i.p)))} × ${i.category}`;
      const ev = D(i.estimated_cost).compare(min) >= 0 ? Decimal.parse("1") : ZERO;
      st(k).obs = st(k).obs.add(ev);
      st(k).exp = st(k).exp.add("1");
      const e = g(String(i.vendor ?? i.vendor_id ?? "unknown"));
      e.obs = e.obs.add(ev);
      e.exposure = e.exposure.add("1");
      e.byStratum.set(k, (e.byStratum.get(k) ?? ZERO).add("1"));
      if (ev.compare(ZERO) > 0 && e.lids.length < 4) e.lids.push(i._lid);
    }
  } else {
    // exposure = property-months in the window, attributed to the group in force each month (tracker activity log)
    unit = "incidents per property-year";
    const col = { pm_firm: "PM Firm", property_manager: "Property Manager", asset_manager: "Asset Manager" }[by as "pm_firm"];
    if (!col && !["market", "property_type"].includes(by)) throw new Error(`group_by must be one of pm_firm, property_manager, asset_manager, market, property_type, vendor.`);
    const changes = new Map<string, Row[]>();
    if (col && c.has("activity_log")) for (const r of c.q("SELECT item_id, old_value, new_value, changed_at FROM activity_log WHERE board = 'property_list' AND column_title = ? ORDER BY changed_at", col)) changes.set(String(r.item_id), [...(changes.get(String(r.item_id)) ?? []), r]);
    const groupAt = (p: Row | undefined, date: string): string => {
      if (!p) return "unknown";
      const cur = String(p[by] ?? "unknown");
      const ch = changes.get(String(p.item_id)) ?? [];
      if (!ch.length) return cur;
      let v = String(ch[0]!.old_value ?? cur);
      for (const x of ch) if (String(x.changed_at).slice(0, 10) <= date) v = String(x.new_value ?? v);
      return v;
    };
    if (changes.size) flags.push(`${by}_history_from_activity_log:${[...changes.values()].reduce((n, x) => n + x.length, 0)} changes`);
    const twelfth = Decimal.parse("1").divide("12", { scale: 12 });
    for (const [code, p] of props) {
      if (!c.want(code)) continue;
      const from = [start, String(p.acquisition_date ?? start)].sort()[1]!.slice(0, 7);
      const to = [end, String(p.disposition_date ?? end)].sort()[0]!.slice(0, 7);
      const k = stratum(p);
      for (let m = from; m <= to; m = addMonths(m, 1)) {
        const e = g(groupAt(p, `${m}-15`));
        e.exposure = e.exposure.add(twelfth);
        e.byStratum.set(k, (e.byStratum.get(k) ?? ZERO).add(twelfth));
        st(k).exp = st(k).exp.add(twelfth);
      }
    }
    for (const i of inc) {
      const p = props.get(String(i.p));
      const k = stratum(p);
      st(k).obs = st(k).obs.add("1");
      const e = g(by === "pm_firm" && i.pm_firm ? String(i.pm_firm) : groupAt(p, String(i.d).slice(0, 10)));
      e.obs = e.obs.add("1");
      if (e.lids.length < 4) e.lids.push(i._lid);
    }
  }
  const rate = new Map([...strata].map(([k, v]) => [k, v.exp.isZero() ? ZERO : v.obs.divide(v.exp, { scale: 12 })]));
  const pending: Pending[] = [];
  let O = ZERO;
  let E = ZERO;
  for (const [k, e] of groups) {
    const expected = [...e.byStratum].reduce((x, [s2, n]) => x.add(n.multiply(rate.get(s2) ?? ZERO)), ZERO);
    O = O.add(e.obs);
    E = E.add(expected);
    const ratio = expected.isZero() ? null : e.obs.divide(expected, { scale: 12 });
    const f: string[] = expected.compare("5") < 0 ? ["small_expected_count:ratio unstable"] : [];
    pending.push({ key: k, values: { observed: e.obs.toString(), expected: expected.toFixed(2, "half-up"), ratio: ratio?.toFixed(2, "half-up") ?? null, excess: f2(e.obs.subtract(expected)), exposure: e.exposure.toFixed(2, "half-up"), crude_rate: e.exposure.isZero() ? null : e.obs.divide(e.exposure, { scale: 12 }).toFixed(4, "half-up"), strata: String(e.byStratum.size) }, flags: f, lids: e.lids, sort: [f.length ? 0 : 1, Number(ratio?.toFixed(4, "half-up") ?? "0")] });
  }
  const totals = { groups: String(groups.size), observed: O.toString(), expected: E.toFixed(2, "half-up"), strata: String(strata.size), incidents_in_window: String(inc.length) };
  const def = `Indirect standardisation: stratum rates (property type × age band${by === "vendor" ? " × incident category" : ""}) over the whole portfolio; expected for a group = Σ its exposure per stratum × stratum rate; ratio = observed ÷ expected (1.00 = as the mix predicts). Exposure unit: ${unit}. Groups with expected < 5 are flagged unstable and ranked last.`;
  return c.finish("rate_ratio", `${start} to ${end}`, def, { group_by: by, age_bands: bands.join(","), start_date: start, end_date: end, categories: a.categories?.join(",") ?? null, min_cost: by === "vendor" ? String(a.min_cost ?? 10000) : null }, totals, pending, flags, { id: `analysis:rate_ratio:${by}`, label: `Mix-standardised incident ratio by ${by}`, formula: "ratio = observed ÷ Σ (group exposure in stratum × portfolio stratum rate)", result: `${O.toString()} observed vs ${E.toFixed(2, "half-up")} expected`, unit: "ratio", excluded: [] }, (p) => (p.values.ratio ? { label: `${p.key}: ${p.values.observed} observed vs ${p.values.expected} expected`, value: p.values.ratio, unit: "ratio", evidenceIds: [] } : null));
}

/* ---------------------------------------------------------------- rent_at_risk */

const MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function rentAtRisk(c: Ctx): AnalysisResult {
  const a = c.args;
  const flags: string[] = [];
  const horizons = (a.horizons?.length ? a.horizons : [3, 6, 12]).map(Number).filter((h) => h > 0).sort((x, y) => x - y);
  const maxH = horizons[horizons.length - 1]!;
  const rrMonth = String(c.q("SELECT max(month) AS m FROM rent_roll WHERE month <= ?", c.access.asOf.slice(0, 7))[0]?.m ?? c.access.asOf.slice(0, 7));
  // default: rent not yet billed, i.e. from the month after the latest rent roll on or before as_of
  const start = a.start_month ?? addMonths(rrMonth, 1);
  const months = Array.from({ length: maxH }, (_, i) => addMonths(start, i));
  const want = a.tenant ? nameKey(a.tenant) : null;
  const tenants = new Map(c.q("SELECT tenant_id, legal_name FROM tenants").map((t) => [String(t.tenant_id), String(t.legal_name ?? "")]));
  const rr = c.q("SELECT _lid, lease_id, tenant_id, property_code AS p, monthly_base_rent AS b, monthly_recoveries AS r FROM rent_roll WHERE month = ? AND lease_id IS NOT NULL AND COALESCE(monthly_base_rent, 0) > 0", rrMonth).filter((x) => c.want(x.p) && (!a.leases?.length || a.leases.includes(String(x.lease_id))) && (!want || String(x.tenant_id) === a.tenant || nameKey(tenants.get(String(x.tenant_id)) ?? "").includes(want)));
  if (!rr.length) flags.push(`no in-place leases on the ${rrMonth} rent roll match`);
  const ids = new Set(rr.map((x) => String(x.lease_id)));
  const contracts = leaseContracts(c, ids);
  const leaseRows = new Map(c.q("SELECT lease_id, end_date, move_out FROM leases").map((l) => [String(l.lease_id), l]));
  // executed amendments that set base rent for a stated period ("Effective <date>, base rent <mon><yyyy> <mon><yyyy> is changed from X to Y")
  const mods = new Map<string, { from: string; to: string | null; rent: Decimal; doc: string; lid: unknown }[]>();
  for (const r of c.q("SELECT c._lid, c.text, d.doc_id, d.title, d.related FROM clauses c JOIN documents d ON d.doc_id = c.doc_id WHERE d.doc_type = 'lease_amendment' AND d.executed = 1 AND lower(c.text) LIKE '%base rent%changed from%'")) {
    const id = `${r.title ?? ""} ${r.related ?? ""}`.split(/[\s,()]+/).find((x) => ids.has(x));
    if (!id) continue;
    const m = /Effective (\d{4}-\d{2}-\d{2}), base rent([^.]*?) is changed from \**\$?([\d,.]+)\** to \**\$?([\d,.]+)\**/i.exec(String(r.text));
    if (!m) continue;
    const tokens = [...m[2]!.toLowerCase().matchAll(/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s*(\d{4})/g)].map((x) => `${x[2]}-${String(MON.indexOf(x[1]!) + 1).padStart(2, "0")}`);
    mods.set(id, [...(mods.get(id) ?? []), { from: m[1]!.slice(0, 7), to: tokens.length >= 2 ? tokens[tokens.length - 1]! : null, rent: D(m[4]!.replace(/,/g, "")), doc: String(r.doc_id), lid: r._lid }]);
  }
  type Acc = { tenant: string; leases: string[]; base: Decimal[]; rec: Decimal[]; detail: string[]; lids: unknown[]; adjusted: number };
  const byTenant = new Map<string, Acc>();
  for (const x of rr) {
    const id = String(x.lease_id);
    const k = contracts.get(id);
    const l = leaseRows.get(id);
    const ends = [s(l?.end_date) ?? k?.end ?? null, s(l?.move_out)].filter((e): e is string => !!e).sort();
    const end = ends[0]?.slice(0, 7) ?? null;
    const t = String(x.tenant_id ?? `lease:${id}`);
    const e = byTenant.get(t) ?? { tenant: t, leases: [], base: months.map(() => ZERO), rec: months.map(() => ZERO), detail: [], lids: [], adjusted: 0 };
    e.leases.push(id);
    e.lids.push(x._lid, ...(k?.lids.slice(0, 2) ?? []));
    const notes: string[] = [];
    months.forEach((m, i) => {
      if (end && m > end) return;
      // contract base: the executed lease's rent schedule for the month, else the in-place rent roll amount
      let base = D(x.b);
      for (const s0 of k?.schedule ?? []) if (s0.from.slice(0, 7) <= m) base = s0.rent;
      const mod = (mods.get(id) ?? []).filter((d) => d.from <= m && (!d.to || m <= d.to)).pop();
      if (mod) {
        base = mod.rent;
        notes.push(`${m} ${f2(base)} per ${mod.doc}`);
        e.lids.push(mod.lid);
      } else {
        const con = (k?.concessions ?? []).find((cn) => cn.from.slice(0, 7) <= m && m <= cn.to.slice(0, 7));
        if (con) {
          base = base.subtract(base.multiply(con.pct).divide("100", { scale: 12 }));
          notes.push(`${m} ${f2(base)} (lease abatement ${con.pct}%)`);
        }
      }
      e.base[i] = e.base[i]!.add(base);
      e.rec[i] = e.rec[i]!.add(D(x.r));
    });
    if (notes.length) e.adjusted++;
    if (end && end < months[maxH - 1]!) notes.push(`lease ends ${end}`);
    e.detail.push(`${id}${notes.length ? `: ${notes.join("; ")}` : ""}`);
    byTenant.set(t, e);
  }
  const pending: Pending[] = [];
  const T = Object.fromEntries(horizons.flatMap((h) => [[`base_${h}m`, ZERO], [`with_recoveries_${h}m`, ZERO]])) as Record<string, Decimal>;
  for (const e of byTenant.values()) {
    const v: Record<string, string | null> = { tenant_name: tenants.get(e.tenant) ?? null, leases: String(e.leases.length), monthly_base_now: f2(e.base[0]!) };
    for (const h of horizons) {
      const b = e.base.slice(0, h).reduce((x, y) => x.add(y), ZERO);
      const r = e.rec.slice(0, h).reduce((x, y) => x.add(y), ZERO);
      v[`base_rent_${h}m`] = f2(b);
      v[`with_recoveries_${h}m`] = f2(b.add(r));
      T[`base_${h}m`] = T[`base_${h}m`]!.add(b);
      T[`with_recoveries_${h}m`] = T[`with_recoveries_${h}m`]!.add(b.add(r));
    }
    v.lease_detail = e.detail.join(" | ");
    pending.push({ key: e.tenant, values: v, flags: e.adjusted ? ["schedule adjusted by executed abatement or amendment"] : [], lids: e.lids, sort: [Number(v[`base_rent_${maxH}m`])] });
  }
  const totals: Record<string, string | null> = { tenants: String(pending.length), start_month: start, rent_roll_month: rrMonth, ...Object.fromEntries(Object.entries(T).map(([k, d]) => [k, f2(d)])) };
  const def = `Rent lost if a tenant stops paying from ${start}: per month, the executed lease's base rent schedule (else the ${rrMonth} rent roll), replaced by an executed amendment's modified rent for its stated period, else reduced by the lease's abatement for the month; nothing after lease expiration or move-out. Base rent only, and separately with the in-place monthly recoveries. Summed over ${horizons.join(", ")} months.`;
  return c.finish("rent_at_risk", `${horizons.join("/")} months from ${start}`, def, { tenant: a.tenant ?? null, leases: a.leases?.join(",") ?? null, start_month: start, horizons: horizons.join(",") }, totals, pending, flags, { id: `analysis:rent_at_risk:${start}`, label: `Rent at risk from ${start}`, formula: `Σ months ${start}… contract base rent (schedule → amendment → abatement)`, result: totals[`base_${maxH}m`] ?? "0.00", unit: "USD", excluded: [] }, (p) => ({ label: `${p.key} base rent over ${maxH} months`, value: p.values[`base_rent_${maxH}m`] ?? "0.00", unit: "USD", evidenceIds: [] }));
}

/* ---------------------------------------------------------------- basis_vs_noi */

function basisVsNoi(c: Ctx): AnalysisResult {
  const a = c.args;
  const flags: string[] = [];
  const end = a.end_month ?? c.latestClosedMonth();
  const flat = D(String(a.noi_flat_pct ?? 0));
  const minBasis = D(String(a.min_basis_increase ?? 0));
  const accts = c.noiAccounts();
  // monthly NOI per property through end
  const noi = new Map<string, Map<string, Decimal>>();
  const noiLid = new Map<string, unknown>();
  for (const r of c.q("SELECT property_code AS p, month, CAST(account AS TEXT) AS a, sum(amount) AS amt, min(_lid) AS lid FROM income_statement WHERE month <= ? GROUP BY property_code, month, account", end)) {
    const k = accts.get(String(r.a));
    if (!k || !c.want(r.p)) continue;
    const pm = noi.get(String(r.p)) ?? new Map<string, Decimal>();
    pm.set(String(r.month), (pm.get(String(r.month)) ?? ZERO).add(k === "revenue" ? D(r.amt) : D(r.amt).negate()));
    noi.set(String(r.p), pm);
    if (!noiLid.has(String(r.p))) noiLid.set(String(r.p), r.lid);
  }
  const t12 = (pm: Map<string, Decimal>, last: string) => {
    const ms = monthsEnding(last, 12);
    return ms.every((m) => pm.has(m)) ? ms.reduce((x, m) => x.add(pm.get(m)!), ZERO) : null;
  };
  // basis ledger: additions after acquisition (or within the window), excluding the acquisition itself and dispositions
  const basis = new Map<string, { acq: string | null; total: Decimal; added: Decimal; lids: unknown[]; byCat: Map<string, Decimal>; adds: { m: string; amt: Decimal; lid: unknown }[] }>();
  for (const b of c.q("SELECT _lid, property_code AS p, effective_date AS d, category, event, amount FROM basis WHERE effective_date <= ? ORDER BY effective_date", `${end}-31`)) {
    if (!c.want(b.p)) continue;
    const e = basis.get(String(b.p)) ?? { acq: null, total: ZERO, added: ZERO, lids: [], byCat: new Map<string, Decimal>(), adds: [] };
    e.total = e.total.add(D(b.amount));
    const ev = String(b.event ?? "");
    if (/acquisition/i.test(ev) && !e.acq) e.acq = String(b.d ?? "").slice(0, 10) || null;
    const inWindow = a.start_month ? String(b.d ?? "").slice(0, 7) >= a.start_month : !/acquisition/i.test(ev);
    if (inWindow && !/dispos|sale/i.test(ev) && !/acquisition/i.test(ev)) {
      e.added = e.added.add(D(b.amount));
      e.adds.push({ m: String(b.d ?? "").slice(0, 7), amt: D(b.amount), lid: b._lid });
      const cat = String(b.category ?? "other");
      e.byCat.set(cat, (e.byCat.get(cat) ?? ZERO).add(D(b.amount)));
      if (e.lids.length < 4) e.lids.push(b._lid);
    }
    basis.set(String(b.p), e);
  }
  const pending: Pending[] = [];
  const T = { added: ZERO, noiChange: ZERO, flagged: 0 };
  let flaggedAdded = ZERO;
  for (const [p, b] of basis) {
    const pm = noi.get(p);
    const f: string[] = [];
    if (!pm) continue;
    const ms = [...pm.keys()].sort();
    // starting T12: ending at the window start (start_month − 1), else the first full T12 of actuals after acquisition
    let startEnd: string | null = null;
    if (a.start_month) startEnd = addMonths(a.start_month, -1);
    else {
      const first = ms.find((m) => !b.acq || m >= b.acq.slice(0, 7));
      startEnd = first ? addMonths(first, 11) : null;
    }
    const n0 = startEnd ? t12(pm, startEnd) : null;
    const n1 = t12(pm, end);
    if (n0 === null || n1 === null || !startEnd || startEnd >= end) {
      f.push(`no two full T12 windows (start T12 ending ${startEnd ?? "n/a"}, end ${end})`);
    }
    const dNoi = n0 !== null && n1 !== null ? n1.subtract(n0) : null;
    const dPct = dNoi && n0 ? pct(dNoi, n0) : null;
    // basis added over the same span as the NOI comparison (after the starting T12 began): the flag tests this, not additions from before actuals exist
    const spanStart = startEnd ? addMonths(startEnd, -11) : null;
    const spanAdds = spanStart ? b.adds.filter((x) => x.m >= spanStart) : [];
    const addedSpan = spanAdds.reduce((x, y) => x.add(y.amt), ZERO);
    for (const x of spanAdds.slice(-3)) b.lids.push(x.lid);
    const rose = addedSpan.compare(ZERO) > 0 && addedSpan.compare(minBasis) >= 0;
    const noiFlat = dPct !== null && dPct.compare(flat) <= 0;
    const flag = rose && noiFlat;
    if (flag) {
      f.push(`basis rose ${f2(addedSpan)} since ${spanStart} while T12 NOI changed ${dPct!.toFixed(2, "half-up")}%`);
      T.flagged++;
      flaggedAdded = flaggedAdded.add(addedSpan);
    }
    if (dNoi) T.noiChange = T.noiChange.add(dNoi);
    T.added = T.added.add(b.added);
    const yieldOnAdded = dNoi && !addedSpan.isZero() ? dNoi.multiply("100").divide(addedSpan, { scale: 12 }) : null;
    pending.push({ key: p, values: { acquired: b.acq, basis_added: f2(b.added), basis_added_by_category: [...b.byCat].map(([k, v]) => `${k} ${f2(v)}`).join("; ") || null, basis_added_in_noi_window: f2(addedSpan), noi_window_start: spanStart, basis_total: f2(b.total), start_t12_end: startEnd, start_t12_noi: f2(n0), end_t12_noi: f2(n1), noi_change: f2(dNoi), noi_change_pct: dPct?.toFixed(2, "half-up") ?? null, noi_change_per_100_basis_added_in_window: yieldOnAdded?.toFixed(2, "half-up") ?? null, basis_up_noi_flat: flag ? "yes" : "no" }, flags: f, lids: [...b.lids, noiLid.get(p)], sort: [flag ? 1 : 0, Number(addedSpan.toFixed(2, "half-up"))] });
  }
  const totals = { properties: String(pending.length), flagged_basis_up_noi_flat: String(T.flagged), basis_added_flagged: f2(flaggedAdded), basis_added_total: f2(T.added), noi_change_total: f2(T.noiChange) };
  const def = `Per property, basis ledger additions ${a.start_month ? `from ${a.start_month}` : "since acquisition"} through ${end} (acquisition and disposition entries excluded) vs the T12 NOI change (income statement, NOI accounts) from ${a.start_month ? "the T12 ending the month before the window" : "the first full T12 of actuals after acquisition"} to the T12 ending ${end}. Flagged when basis added since the starting T12 began (basis_added_in_noi_window) is at least min_basis_increase (${minBasis}) and NOI changed by no more than noi_flat_pct (${flat}%).`;
  return c.finish("basis_vs_noi", `through ${end}`, def, { end_month: end, start_month: a.start_month ?? null, noi_flat_pct: flat.toString(), min_basis_increase: minBasis.toString() }, totals, pending, flags, { id: `analysis:basis_vs_noi:${end}`, label: "Basis increase vs NOI change", formula: "per property: Σ basis additions vs T12 NOI(end) − T12 NOI(start)", result: totals.basis_added_flagged ?? "0.00", unit: "USD", excluded: [] }, (p) => ({ label: `${p.key} basis added ${p.values.basis_added} vs NOI change ${p.values.noi_change ?? "n/a"}`, value: p.values.basis_added ?? "0.00", unit: "USD", evidenceIds: [] }));
}

export function runAnalysis(store: Store, access: Access, args: AnalysisArgs): AnalysisResult {
  const c = new Ctx(store, access, args);
  switch (args.analysis) {
    case "ic_vs_actual":
      return icVsActual(c);
    case "draw_eligibility":
      return drawEligibility(c);
    case "budget_variance":
      return budgetVariance(c);
    case "debt_by_property":
      return debtByProperty(c);
    case "revenue_bridge":
      return revenueBridge(c);
    case "snapshot_diff":
      return snapshotDiff(c);
    case "document_links":
      return documentLinks(c);
    case "rate_ratio":
      return rateRatio(c);
    case "recovery_detail":
      return recoveryDetail(c);
    case "rent_at_risk":
      return rentAtRisk(c);
    case "basis_vs_noi":
      return basisVsNoi(c);
    case "refinance_sizing":
      return refinanceSizing(c);
    default:
      throw new Error(`Unknown analysis "${String(args.analysis)}". One of: ${ANALYSES.join(", ")}.`);
  }
}
