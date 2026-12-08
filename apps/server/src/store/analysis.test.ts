/** store_analysis on v2, checked against raw rows. Skipped until data/v2/raw exists. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Decimal } from "@vera/metric-engine";
import { describe, expect, it } from "vitest";
import { type AnalysisArgs, runAnalysis } from "./analysis.js";
import { toDec } from "./decimal.js";
import { Store, V2_ROOT } from "./index.js";

const present = existsSync(join(V2_ROOT, "accounting")) && existsSync(join(V2_ROOT, "manifest.json"));
type R = Record<string, unknown>;

describe.skipIf(!present)("store_analysis on v2", () => {
  const store = present ? new Store(V2_ROOT) : (null as unknown as Store);
  const q = (sql: string, ...p: (string | number)[]) => store.db.prepare(sql).all(...p) as R[];
  const run = (args: AnalysisArgs) => {
    const t = performance.now();
    const r = runAnalysis(store, store.access(), args);
    const ms = performance.now() - t;
    console.log(`[analysis] ${args.analysis} ${Math.round(ms)} ms, ${r.rowCount} rows`, JSON.stringify(r.totals));
    expect(ms).toBeLessThan(2000);
    expect(r.trace.inputs.length).toBeGreaterThan(0);
    expect(r.evidence.length).toBeGreaterThan(0);
    return r;
  };
  const dec = (v: unknown) => toDec(v) ?? Decimal.parse("0");

  it("ic_vs_actual: underwriting parsed from the memo, actuals re-summed from the income statement", () => {
    const r = run({ analysis: "ic_vs_actual", limit: 500 });
    expect(r.rowCount).toBeGreaterThan(100);
    const row = r.rows[0]!;
    const memo = String(q("SELECT text FROM clauses WHERE doc_id = ? AND text LIKE '%Purchase price%'", row.values.ic_memo!)[0]!.text);
    const uw = new RegExp(`\\| Year-${row.values.underwriting_year} NOI \\| (-?)\\$([\\d,.]+)`).exec(memo)!.slice(1).join("").replace(/,/g, "");
    expect(row.values.uw_noi).toBe(dec(uw).toFixed(2, "half-up"));
    const end = r.parameters.end_month!;
    const lines = q("SELECT i.amount, c.category FROM income_statement i JOIN chart_of_accounts c ON c.account = i.account WHERE c.in_noi = 'Y' AND i.property_code = ? AND i.month > ? AND i.month <= ?", row.key, `${Number(end.slice(0, 4)) - 1}${end.slice(4)}`, end);
    const noi = lines.reduce((s, l) => (String(l.category) === "Revenue" ? s.add(dec(l.amount)) : s.subtract(dec(l.amount))), Decimal.parse("0"));
    expect(row.values.actual_t12_noi).toBe(noi.toFixed(2, "half-up"));
    expect(row.values.noi_delta).toBe(noi.subtract(uw).toFixed(2, "half-up"));
    // standard-practice defaults: NOI floor 90%, occupancy 5 points, capex 110%, cap: any expansion over the exit cap
    expect(r.parameters).toMatchObject({ noi_floor_pct: "90", occupancy_tolerance_pts: "5", capex_ceiling_pct: "110", cap_tolerance_bps: "0" });
    for (const x of r.rows) {
      if (x.values.noi_test) expect(x.values.noi_test === "miss").toBe(dec(x.values.actual_t12_noi).compare(dec(x.values.uw_noi).subtract(dec(x.values.uw_noi).abs().multiply("0.1"))) < 0);
      if (x.values.capex_test) expect(x.values.capex_test === "miss").toBe(dec(x.values.capex_spent).compare(dec(x.values.capex_budget).multiply("1.1")) > 0);
      if (x.values.exit_cap_test) expect(x.values.exit_cap_test === "miss").toBe(dec(x.values.latest_cap_pct).compare(dec(x.values.uw_exit_cap_pct)) > 0);
    }
    expect(Number(r.totals.missing_3_or_more)).toBe(r.rows.filter((x) => Number(x.values.misses) >= 3).length);
    for (const x of r.rows) expect(Number(x.values.misses)).toBe(["noi", "occupancy", "exit_cap", "capex"].filter((t) => x.values[`${t}_test`] === "miss").length);
    expect(Number(r.totals.noi_misses)).toBe(r.rows.filter((x) => x.values.noi_test === "miss").length);
  });

  it("draw_eligibility: inferred rate is the median draw rate, commitment from the executed agreement, undrawn = commitment − funded", () => {
    const r = run({ analysis: "draw_eligibility", limit: 500 });
    const loans = r.rows.filter((x) => x.values.type === "loan");
    expect(loans.length).toBe(Number(q("SELECT count(DISTINCT loan_id) AS n FROM draws")[0]!.n));
    for (const l of loans) {
      expect(l.flags).toContain("advance_rate_inferred_from_draw_history_median");
      expect(l.values.commitment_source).toMatch(/§/);
      const funded = q("SELECT funded FROM draws WHERE loan_id = ?", l.key).reduce((s, d) => s.add(dec(d.funded)), Decimal.parse("0"));
      expect(l.values.funded_to_date).toBe(funded.toFixed(2, "half-up"));
      expect(l.values.undrawn_commitment).toBe(dec(l.values.commitment).subtract(funded).toFixed(2, "half-up"));
    }
    const ahead = r.rows.filter((x) => x.values.type === "draw");
    expect(ahead.length).toBe(Number(r.totals.draws_ahead));
    for (const d of ahead) expect(dec(d.values.requested).subtract(dec(d.values.eligible_advance)).toFixed(2, "half-up")).toBe(d.values.ahead_of_eligible);
    // an explicit rate overrides the inferred one
    const p = run({ analysis: "draw_eligibility", advance_rate: 90 });
    expect(p.rows.find((x) => x.values.type === "loan")!.values.advance_rate).toBe("0.9000");
    expect(p.rows.find((x) => x.values.type === "loan")!.flags).not.toContain("advance_rate_inferred_from_draw_history_median");
  });

  it("budget_variance: open/closed split follows the close calendar; open beats are flagged as incomplete", () => {
    const r = run({ analysis: "budget_variance", limit: 500 });
    const start = r.parameters.start_month!;
    const end = r.parameters.end_month!;
    // status_at_as_of depends on the query as_of: read the calendar at the store's as_of
    const open = Number(store.withCtx(store.authCtx(store.access()), () => q("SELECT count(*) AS n FROM close_status c WHERE c.period BETWEEN ? AND ? AND c.status_at_as_of = 'open' AND EXISTS (SELECT 1 FROM income_statement i WHERE i.property_code = c.property_code AND i.month = c.period)", start, end))[0]!.n);
    expect(Number(r.totals.open_property_months)).toBe(open);
    expect(open).toBeGreaterThan(0);
    const flagged = r.rows.filter((x) => x.flags.some((f) => f.startsWith("expenses_likely_incomplete")));
    expect(flagged.length).toBeGreaterThan(0);
    for (const x of flagged) expect(dec(x.values.apparent_beat_likely_missing_invoices).compare("0")).toBe(1);
    const sum = r.rows.reduce((s, x) => s.add(dec(x.values.closed_noi_variance)).add(dec(x.values.open_noi_variance)), Decimal.parse("0"));
    expect(sum.toFixed(2, "half-up")).toBe(r.totals.total_noi_variance);
  });

  it("budget_variance: the latest budget version in effect per property-month is used and named", () => {
    const r = run({ analysis: "budget_variance", limit: 500 });
    const [start, end] = [r.parameters.start_month!, r.parameters.end_month!];
    const latest = new Map<string, string>();
    for (const b of q("SELECT property_code, month, version, max(prepared_date) AS pd FROM budgets WHERE month BETWEEN ? AND ? GROUP BY 1, 2, 3 ORDER BY pd", start, end)) latest.set(`${b.property_code}|${b.month}`, String(b.version));
    const counts = new Map<string, number>();
    for (const v of latest.values()) counts.set(v, (counts.get(v) ?? 0) + 1);
    for (const [v, n] of counts) expect(r.totals[`budget_months:${v}`]).toBe(String(n));
    expect(r.parameters.version).toMatch(/latest in effect/);
    for (const x of r.rows.slice(0, 20)) expect(x.values.budget_version).toBeTruthy();
    // a named version is used throughout
    const o = run({ analysis: "budget_variance", version: "Original Budget", limit: 500 });
    expect(Object.keys(o.totals).filter((k) => k.startsWith("budget_months:"))).toEqual(["budget_months:Original Budget"]);
  });

  it("draw_eligibility: funding gap = remaining cost − undrawn commitment; on-hold projects show unspent commitments", () => {
    const r = run({ analysis: "draw_eligibility", limit: 500 });
    let gap = Decimal.parse("0");
    for (const l of r.rows.filter((x) => x.values.type === "loan")) {
      const d = dec(l.values.remaining_cost).subtract(dec(l.values.undrawn_commitment));
      expect(l.values.remaining_minus_undrawn).toBe(d.toFixed(2, "half-up"));
      expect(l.values.funding_gap).toBe((d.compare("0") > 0 ? d : Decimal.parse("0")).toFixed(2, "half-up"));
      gap = gap.add(dec(l.values.funding_gap));
    }
    expect(r.totals.funding_gap).toBe(gap.toFixed(2, "half-up"));
    const hold = q("SELECT job_id, sum(committed) AS c, sum(invoiced_to_date) AS i FROM job_cost WHERE status LIKE '%Hold%' GROUP BY job_id");
    expect(r.totals.on_hold_projects).toBe(String(hold.length));
    const unspent = hold.reduce((s, h) => { const u = dec(h.c).subtract(dec(h.i)); return s.add(u.compare("0") > 0 ? u : Decimal.parse("0")); }, Decimal.parse("0"));
    expect(r.totals.on_hold_unspent_commitments).toBe(unspent.toFixed(2, "half-up"));
  });

  it("debt_by_property: each loan once, naive sum and double count avoided, executed maturities only", () => {
    const r = run({ analysis: "debt_by_property", limit: 500 });
    const once = r.rows.reduce((s, x) => s.add(dec(x.values.debt_counted_once)), Decimal.parse("0"));
    expect(once.add(dec(r.totals.unallocated_cross_collateral)).toFixed(2, "half-up")).toBe(r.totals.debt_counted_once);
    expect(dec(r.totals.naive_sum).subtract(dec(r.totals.debt_counted_once)).toFixed(2, "half-up")).toBe(r.totals.double_count_avoided);
    expect(dec(r.totals.double_count_avoided).compare("0")).toBe(1);
    const exec = new Map(q("SELECT loan_id, value FROM loan_terms WHERE field = 'maturity_date' AND executed = 1 ORDER BY effective_date").map((t) => [String(t.loan_id), String(t.value)]));
    for (const x of r.rows) for (const m of String(x.values.loans).matchAll(/(\S+?)(?: \([^)]*\))? matures (\d{4}-\d{2}-\d{2})/g)) expect(exec.get(m[1]!)).toBe(m[2]);
  });

  it("revenue_bridge: T3 vs same T3 last year; only lease events and contract terms explain; components sum to the reported change", () => {
    const r = run({ analysis: "revenue_bridge", limit: 500 });
    expect(r.parameters).toMatchObject({ window_months: "3", compare_months_back: "12", materiality_abs: "25000", materiality_pct: "2" });
    const comps = ["new_leases", "expirations_move_outs", "scheduled_escalations", "abatements", "recovery_estimate_resets", "reconciliations", "unexplained_vs_contract", "unexplained_no_lease_document", "unexplained_not_billed_to_lease"];
    for (const x of r.rows) {
      expect(comps.reduce((s, k) => s.add(dec(x.values[k])), Decimal.parse("0")).toFixed(2, "half-up")).toBe(x.values.change);
      const u = dec(x.values.unexplained);
      const thr = dec(x.values.revenue_a).abs().multiply("0.02");
      expect(x.values.material).toBe(u.abs().compare(thr.compare("25000") > 0 ? thr : Decimal.parse("25000")) >= 0 ? "yes" : "no");
    }
    // reported revenue: income statement NOI revenue accounts over the two T3 windows
    const end = r.parameters.period_b!;
    const months = (e: string) => [0, 1, 2].map((i) => new Date(Date.UTC(Number(e.slice(0, 4)), Number(e.slice(5, 7)) - 1 - i, 1)).toISOString().slice(0, 7));
    const rev = (ms: string[]) => q(`SELECT i.amount FROM income_statement i JOIN chart_of_accounts c ON c.account = i.account WHERE c.in_noi = 'Y' AND c.category = 'Revenue' AND i.month IN (?, ?, ?)`, ...ms).reduce((s, l) => s.add(dec(l.amount)), Decimal.parse("0"));
    expect(r.totals.revenue_b).toBe(rev(months(end)).toFixed(2, "half-up"));
    expect(r.totals.revenue_a).toBe(rev(months(r.parameters.period_a!)).toFixed(2, "half-up"));
    // not everything is explained: billing that no event or contract backs is left over
    expect(dec(r.totals.unexplained).isZero()).toBe(false);
    // a lease still billed after its recorded move-out is unexplained, not an expiration
    const moved = q("SELECT l.lease_id, l.property_code FROM leases l WHERE l.move_out IS NOT NULL AND l.move_out < ? AND EXISTS (SELECT 1 FROM invoices i WHERE i.lease_id = l.lease_id AND i.period = ? AND i.charge_code = 'RNT')", `${end}-01`, end);
    for (const m of moved) {
      const row = r.rows.find((x) => x.key === String(m.property_code));
      expect(row?.values.top_unexplained_leases ?? "").toContain(String(m.lease_id));
    }
    // a lease abatement executed in the lease (concession) is explained: billed ABT on continuing documented leases matches the contract
    expect(dec(r.totals.abatements).isZero()).toBe(false);
    // tighter materiality flags at least as many properties
    const tight = run({ analysis: "revenue_bridge", materiality_abs: 1000, materiality_pct: 0.1 });
    expect(Number(tight.totals.material_unexplained_properties)).toBeGreaterThanOrEqual(Number(r.totals.material_unexplained_properties));
  });

  it("snapshot_diff: deltas between review packages match the raw values; property deltas reconcile to KPIs", () => {
    const r = run({ analysis: "snapshot_diff", limit: 500 });
    const pa = r.parameters.period_a!;
    const v = (p: string, item: string, f: string) => q("SELECT value FROM review_snapshot_raw WHERE period = ? AND section || ':' || item_key = ? AND field = ?", p, item, f)[0]?.value;
    for (const x of r.rows.slice(0, 50)) {
      expect(x.values.value_a).toBe(dec(v(pa, x.values.item!, x.values.field!)).toString());
      expect(x.values.delta).toBe(dec(x.values.value_b).subtract(dec(x.values.value_a)).toString());
    }
    const noi = r.rows.find((x) => x.key === "kpi:portfolio|noi_month");
    if (noi?.values.sum_of_property_deltas) expect(noi.values.sum_of_property_deltas).toBe(r.totals.sum_delta_noi_month);
    // a governed view at two as-of dates
    const w = runAnalysis(store, store.access(), { analysis: "snapshot_diff", view: "loans", key: ["loan_id"], period_a: "2025-06-30", period_b: "2026-11-30" });
    expect(Number(w.totals.compared)).toBeGreaterThan(0);
    for (const x of w.rows) expect(x.values.delta).toBe(dec(x.values.value_b).subtract(dec(x.values.value_a)).toString());
  });

  it("document_links: guaranty-confirmed families with AR from the latest aging; look-alikes stay suspected", () => {
    const r = run({ analysis: "document_links", limit: 500 });
    const conf = q("SELECT count(*) AS n FROM guaranties WHERE executed = 1 AND tenant_id IS NOT NULL")[0]!.n;
    expect(r.rows.length).toBeGreaterThanOrEqual(Math.min(1, Number(conf)));
    const d = r.totals.aging_date!;
    for (const x of r.rows) {
      const ids = [...String(x.values.members).matchAll(/(T-\d+) [^[]*\[confirmed/g)].map((m) => m[1]!);
      const ar = ids.reduce((s, id) => q("SELECT total FROM aging WHERE report_date = ? AND tenant_id = ?", d, id).reduce((y, a) => y.add(dec(a.total)), s), Decimal.parse("0"));
      expect(x.values.confirmed_ar).toBe(ar.toFixed(2, "half-up"));
      expect(Number(x.values.confirmed_tenants)).toBe(ids.length);
    }
    expect(r.rows.some((x) => Number(x.values.suspected_tenants) > 0)).toBe(true);
  });

  it("rate_ratio: observed by group equals raw counts; Σ expected = Σ observed (indirect standardisation)", () => {
    const r = run({ analysis: "rate_ratio", group_by: "pm_firm", limit: 500 });
    const raw = new Map(q("SELECT pm_firm, count(*) AS n FROM incidents GROUP BY pm_firm").map((x) => [String(x.pm_firm), String(x.n)]));
    for (const x of r.rows) expect(x.values.observed).toBe(raw.get(x.key));
    expect(dec(r.totals.expected).toFixed(0, "half-up")).toBe(r.totals.observed);
    for (const x of r.rows) expect(x.values.ratio).toBe(dec(x.values.observed).divide(dec(x.values.expected), { scale: 12 }).toFixed(2, "half-up"));
    const v = run({ analysis: "rate_ratio", group_by: "vendor", min_cost: 5000 });
    expect(Number(v.totals.groups)).toBeGreaterThan(10);
  });

  it("ic_vs_actual: every executed IC memo gets its NOI gap (memo id, property, $ and %), not only the ranked rows", () => {
    const r = run({ analysis: "ic_vs_actual", limit: 2 });
    const memos = q("SELECT d.doc_id, d.property_code FROM documents d JOIN clauses c ON c.doc_id = d.doc_id WHERE d.doc_type = 'ic_memo' AND d.executed = 1 AND c.text LIKE '%Purchase price%'");
    expect(r.rows.length).toBe(2);
    expect(r.detail!.rows.length).toBe(memos.length);
    expect(r.totals.ic_memos).toBe(String(memos.length));
    const byMemo = new Map(r.detail!.rows.map((x) => [x.ic_memo, x]));
    for (const m of memos) expect(byMemo.get(String(m.doc_id))?.property_code).toBe(String(m.property_code));
    for (const x of r.detail!.rows) {
      if (x.noi_gap === null) {
        expect(x.note).toMatch(/no T12/);
        continue;
      }
      expect(x.noi_gap).toBe(dec(x.actual_t12_noi).subtract(dec(x.uw_noi)).toFixed(2, "half-up"));
      expect(x.noi_gap_pct).toBe(dec(x.noi_gap).multiply("100").divide(dec(x.uw_noi).abs(), { scale: 12 }).toFixed(2, "half-up"));
    }
    // ranked rows agree with the detail
    for (const x of r.rows) expect(byMemo.get(x.values.ic_memo!)?.noi_gap).toBe(x.values.noi_delta);
  });

  it("document_links: families confirmed through estoppel and lease recitals, with gross AR by bucket and annual rent", () => {
    const r = run({ analysis: "document_links", limit: 500 });
    // every tenant whose executed lease or estoppel recital names a parent is a confirmed member of that parent's family
    const recital = r.rows.flatMap((x) => [...String(x.values.members).matchAll(/(T-\d+) [^[]*\[confirmed: [^\]]*(?:estoppel|lease) DOC-\S+ recital/g)].map((m) => [x.key, m[1]!] as const));
    expect(recital.length).toBeGreaterThan(0);
    const d = r.totals.aging_date!;
    const rr = r.totals.rent_roll_month!;
    for (const x of r.rows) {
      const ids = String(x.values.member_tenant_ids).split(" ");
      expect(x.values.member_count).toBe(String(ids.length));
      const aging = q(`SELECT b0_30, b31_60, b61_90, b91_plus FROM aging WHERE report_date = ? AND tenant_id IN (${ids.map(() => "?").join(",")})`, d, ...ids);
      const pos = (k: string) => aging.reduce((s, a) => (dec(a[k]).compare("0") > 0 ? s.add(dec(a[k])) : s), Decimal.parse("0")).toFixed(2, "half-up");
      expect([x.values.ar_0_30, x.values.ar_31_60, x.values.ar_61_90, x.values.ar_91_plus]).toEqual([pos("b0_30"), pos("b31_60"), pos("b61_90"), pos("b91_plus")]);
      const rent = q(`SELECT monthly_base_rent AS b, monthly_recoveries AS r FROM rent_roll WHERE month = ? AND tenant_id IN (${ids.map(() => "?").join(",")})`, rr, ...ids);
      const base = rent.reduce((s, y) => s.add(dec(y.b)), Decimal.parse("0")).multiply("12");
      expect(x.values.annual_base_rent).toBe(base.toFixed(2, "half-up"));
      expect(x.values.annual_rent_with_recoveries).toBe(rent.reduce((s, y) => s.add(dec(y.b)).add(dec(y.r)), Decimal.parse("0")).multiply("12").toFixed(2, "half-up"));
      if (Number(x.values.suspected_tenants) > 0) expect(x.values.suspected_reasons).toMatch(/look-alike name/);
    }
  });

  it("revenue_bridge: T3 window with explicit months; every property's unexplained amount by code", () => {
    const r = run({ analysis: "revenue_bridge", window: "T3", limit: 3 });
    expect(r.parameters.months_b!.split(",")).toHaveLength(3);
    expect(r.parameters.months_a!.split(",").map((m) => `${Number(m.slice(0, 4)) + 1}${m.slice(4)}`)).toEqual(r.parameters.months_b!.split(","));
    expect(r.detail!.rows.length).toBe(r.rowCount);
    const sum = r.detail!.rows.reduce((s, x) => s.add(dec(x.unexplained)), Decimal.parse("0"));
    expect(sum.toFixed(2, "half-up")).toBe(r.totals.unexplained);
    for (const x of r.detail!.rows) expect(x.property_code).toMatch(/^[A-Z]{3}-[A-Z]{3}$/);
    const e = run({ analysis: "revenue_bridge", months_b: ["2026-04", "2026-05", "2026-06"], months_a: ["2025-04", "2025-05", "2025-06"] });
    expect(e.parameters.months_b).toBe("2026-04,2026-05,2026-06");
    const rev = (ms: string[]) => q(`SELECT i.amount FROM income_statement i JOIN chart_of_accounts c ON c.account = i.account WHERE c.in_noi = 'Y' AND c.category = 'Revenue' AND i.month IN (?, ?, ?)`, ...ms).reduce((s, l) => s.add(dec(l.amount)), Decimal.parse("0"));
    expect(e.totals.change).toBe(rev(["2026-04", "2026-05", "2026-06"]).subtract(rev(["2025-04", "2025-05", "2025-06"])).toFixed(2, "half-up"));
  });

  it("recovery_detail: per lease-year share, cap, gross-up and computed vs billed from the lease and raw rows", () => {
    const r = run({ analysis: "recovery_detail", limit: 500 });
    expect(Number(r.totals.lease_years)).toBeGreaterThan(100);
    expect(dec(r.totals.computed_share).subtract(dec(r.totals.billed_total)).toFixed(2, "half-up")).toBe(r.totals.computed_minus_billed);
    const y = r.parameters.years!;
    for (const x of r.rows.slice(0, 40)) {
      const lease = String(q("SELECT text FROM clauses WHERE doc_id = ? AND text LIKE '%Tenant''s Share.%'", x.values.lease_doc!)[0]!.text);
      expect(lease).toContain(`${x.values.pro_rata_share_pct}%`);
      const billed = q("SELECT amount FROM invoices WHERE lease_id = ? AND substr(period, 1, 4) = ? AND charge_code IN ('CAM', 'RET', 'INS', 'TAX')", x.values.lease_id!, y).reduce((s, i) => s.add(dec(i.amount)), Decimal.parse("0"));
      expect(x.values.billed_estimates).toBe(billed.toFixed(2, "half-up"));
      const tax = q("SELECT i.amount FROM income_statement i JOIN chart_of_accounts c ON c.account = i.account WHERE c.account_group = 'taxes' AND i.property_code = ? AND substr(i.month, 1, 4) = ?", x.values.property_code!, y).reduce((s, i) => s.add(dec(i.amount)), Decimal.parse("0"));
      expect(x.values.tax_pool).toBe(tax.toFixed(2, "half-up"));
      if (x.values.computed_share) expect(x.values.computed_minus_billed).toBe(dec(x.values.computed_share).subtract(dec(x.values.billed_total)).toFixed(2, "half-up"));
    }
    const capped = r.rows.filter((x) => x.values.cap_pool);
    for (const x of capped) expect(x.values.cap_per_sf).toBe(dec(x.values.cap_pool).divide(dec(x.values.building_rsf), { scale: 12 }).toFixed(4, "half-up"));
    expect(r.rows.some((x) => dec(x.values.gross_up_adjustment).compare("0") > 0) || Number(r.totals.grossed_up_lease_years) === 0).toBe(true);
  });

  it("refinance_sizing: every loan sized; max proceeds = the binding (minimum) constraint; gap vs balance", () => {
    const r = run({ analysis: "refinance_sizing", limit: 500 });
    expect(r.rowCount).toBe(Number(q("SELECT count(*) AS n FROM loans")[0]!.n));
    for (const x of r.rows.filter((y) => y.values.max_proceeds)) {
      const c = [x.values.max_by_dscr, x.values.max_by_debt_yield, x.values.max_by_ltv].filter((v): v is string => v !== null).map(dec);
      const min = c.reduce((m, v) => (v.compare(m) < 0 ? v : m));
      expect(x.values.max_proceeds).toBe(min.toFixed(2, "half-up"));
      expect(x.values.gap_vs_balance).toBe(min.subtract(dec(x.values.current_balance)).toFixed(2, "half-up"));
      if (x.values.max_by_debt_yield) expect(dec(x.values.max_by_debt_yield).subtract(dec(x.values.t12_noi).compare("0") > 0 ? dec(x.values.t12_noi).multiply("12.5") : Decimal.parse("0")).abs().compare("1")).toBe(-1);
      if (x.values.max_by_ltv) expect(x.values.max_by_ltv).toBe(dec(x.values.value).multiply("0.65").toFixed(2, "half-up"));
    }
    // explicit all-in rate and interest-only: DSCR constraint = NOI ÷ DSCR ÷ rate
    const io = run({ analysis: "refinance_sizing", rate_pct: 6, amortization_years: 0, min_dscr: 1.3 });
    // (t12_noi is shown rounded to cents; allocated NOI on shared collateral carries more places, so allow < $1)
    for (const x of io.rows.filter((y) => y.values.max_by_dscr)) {
      const want = dec(x.values.t12_noi).compare("0") > 0 ? dec(x.values.t12_noi).divide("1.3", { scale: 12 }).divide("0.06", { scale: 12 }) : Decimal.parse("0");
      expect(dec(x.values.max_by_dscr).subtract(want).abs().compare("1")).toBe(-1);
      expect(x.values.debt_constant).toBe("0.060000");
    }
  });

  it("document_links: family AR by bucket and annual rent are row values; same-tax-id duplicates form one family", () => {
    const r = run({ analysis: "document_links", limit: 500 });
    for (const x of r.rows) for (const k of ["member_count", "gross_ar", "ar_0_30", "ar_31_60", "ar_61_90", "ar_91_plus", "annual_base_rent", "annual_rent_with_recoveries"]) expect(x.values[k]).not.toBeNull();
    const dup = q("SELECT tax_id, group_concat(tenant_id) AS ids FROM tenants WHERE tax_id IS NOT NULL GROUP BY tax_id HAVING count(*) > 1");
    for (const d of dup) {
      const ids = String(d.ids).split(",").sort();
      const fam = r.rows.find((x) => ids.every((id) => String(x.values.member_tenant_ids).split(" ").includes(id)));
      expect(fam, `tax id ${d.tax_id}`).toBeTruthy();
      const rent = q(`SELECT monthly_base_rent AS b FROM rent_roll WHERE month = ? AND tenant_id IN (${ids.map(() => "?").join(",")})`, r.totals.rent_roll_month!, ...ids).reduce((s, y) => s.add(dec(y.b)), Decimal.parse("0"));
      if (String(fam!.values.member_tenant_ids).split(" ").length === ids.length) expect(fam!.values.annual_base_rent).toBe(rent.multiply("12").toFixed(2, "half-up"));
    }
    expect(Number(r.totals.families)).toBe(r.rows.length);
  });

  it("rent_at_risk: executed schedule with amendment and abatement applied, base and with recoveries, over 3/6/12 months", () => {
    const r = run({ analysis: "rent_at_risk", limit: 2000 });
    expect(r.parameters.horizons).toBe("3,6,12");
    const rrMonth = r.totals.rent_roll_month!;
    for (const x of r.rows.slice(0, 50)) {
      expect(dec(x.values.base_rent_3m).compare(dec(x.values.base_rent_6m))).toBeLessThanOrEqual(0);
      expect(dec(x.values.with_recoveries_12m).compare(dec(x.values.base_rent_12m))).toBeGreaterThanOrEqual(0);
    }
    // a lease with an executed amendment fixing rent for a period: those months use the amended amount
    const mod = q("SELECT d.related, c.text FROM clauses c JOIN documents d ON d.doc_id = c.doc_id WHERE d.doc_type = 'lease_amendment' AND d.executed = 1 AND c.text LIKE '%base rent%changed from%'");
    let checked = 0;
    for (const m of mod) {
      const lease = String(m.related).split(",").find((x) => x.startsWith("L-") && !/-A\d+$/.test(x));
      const row = r.rows.find((x) => String(x.values.lease_detail).startsWith(`${lease}:`) || String(x.values.lease_detail).includes(` ${lease}:`));
      if (!row) continue;
      const amt = /to \*\*([\d.]+)\*\*/.exec(String(m.text))![1]!;
      expect(String(row.values.lease_detail)).toContain(`${r.totals.start_month} ${dec(amt).toFixed(2, "half-up")}`);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
    // totals are the sum of rows; with recoveries = base + in-place recoveries
    const one = run({ analysis: "rent_at_risk", tenant: r.rows[0]!.key });
    expect(one.totals.base_12m).toBe(r.rows[0]!.values.base_rent_12m);
    expect(one.totals.with_recoveries_3m).toBe(r.rows[0]!.values.with_recoveries_3m);
    expect(rrMonth).toMatch(/^\d{4}-\d{2}$/);
  });

  it("revenue_bridge: default is the last 3 closed months vs the same months last year; lease detail reconciles to the property rows", () => {
    const r = run({ analysis: "revenue_bridge", limit: 5 });
    const closed = q("SELECT period, sum(status_at_as_of = 'closed') AS c, count(*) AS n FROM close_status GROUP BY period ORDER BY period DESC");
    expect(r.parameters.months_b!.split(",").every((m) => closed.some((x) => x.period === m))).toBe(true);
    for (let i = 1; i < r.rows.length; i++) expect(dec(r.rows[i - 1]!.values.unexplained).abs().compare(dec(r.rows[i]!.values.unexplained).abs())).toBeGreaterThanOrEqual(0);
    for (const x of r.rows) {
      const leases = r.leaseDetail!.rows.filter((l) => l.property_code === x.key);
      const u = leases.reduce((s, l) => s.add(dec(l.unexplained)), Decimal.parse("0"));
      expect(u.add(dec(x.values.unexplained_not_billed_to_lease)).toFixed(2, "half-up")).toBe(x.values.unexplained);
      for (const l of leases) expect(dec(l.billed_change).subtract(dec(l.contract_change)).toFixed(2, "half-up")).toBe(l.unexplained);
    }
  });

  it("basis_vs_noi: basis additions vs T12 NOI change from raw rows; flags basis up with NOI flat or down", () => {
    const r = run({ analysis: "basis_vs_noi", limit: 500 });
    expect(Number(r.totals.flagged_basis_up_noi_flat)).toBe(r.rows.filter((x) => x.values.basis_up_noi_flat === "yes").length);
    for (const x of r.rows.slice(0, 20)) {
      const added = q("SELECT amount, event FROM basis WHERE property_code = ? AND substr(effective_date, 1, 7) >= ? AND substr(effective_date, 1, 7) <= ?", x.key, x.values.noi_window_start ?? "9999", r.parameters.end_month!).filter((b) => !/acquisition|dispos|sale/i.test(String(b.event))).reduce((s, b) => s.add(dec(b.amount)), Decimal.parse("0"));
      if (x.values.noi_window_start) expect(x.values.basis_added_in_noi_window).toBe(added.toFixed(2, "half-up"));
      if (x.values.noi_change) expect(x.values.noi_change).toBe(dec(x.values.end_t12_noi).subtract(dec(x.values.start_t12_noi)).toFixed(2, "half-up"));
      if (x.values.basis_up_noi_flat === "yes") {
        expect(dec(x.values.basis_added_in_noi_window).compare("0")).toBe(1);
        expect(dec(x.values.noi_change_pct).compare("0")).toBeLessThanOrEqual(0);
      }
    }
  });
});

