import { existsSync } from "node:fs";
import { join } from "node:path";
import { Decimal } from "@vera/metric-engine";
import { describe, expect, it } from "vitest";
import { getStore, V2_ROOT } from "./index.js";
import { portfolioScreen } from "./precompute.js";
import { runSweep, SWEEP_CATEGORIES } from "./sweep.js";
import { runMetric } from "./metrics.js";

const present = existsSync(join(V2_ROOT, "accounting")) && existsSync(join(V2_ROOT, "manifest.json"));
const SEV = { material: 0, watch: 1, info: 2 } as const;

describe.skipIf(!present)("exception sweep on v2", { timeout: 60_000 }, () => {
  const store = present ? getStore(V2_ROOT) : (null as never);
  const raw = (sql: string, ...p: string[]) => store.withCtx(store.authCtx(store.access()), () => store.db.prepare(sql).all(...p) as Record<string, unknown>[]);

  it("runs every source, ranks by severity then USD, and cites evidence and owners on every exception", () => {
    portfolioScreen(store, "covenant_test");
    portfolioScreen(store, "property_screen");
    const t = performance.now();
    const r = runSweep(store, store.access(), { limit: 1000 });
    expect(performance.now() - t).toBeLessThan(10_000);
    expect(r.sources.filter((x) => x.status !== "ok")).toEqual([]);
    expect(r.count).toBeGreaterThan(0);
    for (const c of r.totals) expect((SWEEP_CATEGORIES as readonly string[]).includes(c.category)).toBe(true);
    expect(r.totals.reduce((a, c) => a + c.count, 0)).toBe(r.count);
    expect(r.totals.reduce((a, c) => a.add(c.usd), Decimal.parse("0")).toFixed(2, "half-up")).toBe(r.usdTotal);
    const ids = new Set(r.evidence.map((e) => e.id));
    r.exceptions.forEach((x, i) => {
      expect(x.rank).toBe(i + 1);
      expect(x.evidenceIds.length).toBeGreaterThan(0);
      for (const id of x.evidenceIds) expect(ids.has(id)).toBe(true);
      expect(x.owners.asset_manager).toBeTruthy();
      const prev = r.exceptions[i - 1];
      if (prev) expect(SEV[prev.severity] < SEV[x.severity] || (prev.severity === x.severity && Decimal.parse(prev.usd).compare(x.usd) >= 0)).toBe(true);
    });
    // the categories the brief requires all surface on v2
    for (const c of ["covenant", "loan_reconciliation", "documents", "data_freshness", "duplicates", "gl_classification", "unapplied_cash", "tenant_credits", "intercompany", "recovery_pool"]) expect(r.totals.some((t) => t.category === c)).toBe(true);
  });

  it("is cached per store and as_of: a warm call is fast", () => {
    runSweep(store, store.access(), {});
    const t = performance.now();
    const r = runSweep(store, store.access(), { min_severity: "material" });
    expect(performance.now() - t).toBeLessThan(200);
    expect(r.cached).toBe(true);
    expect(r.exceptions.every((x) => x.severity === "material")).toBe(true);
  });

  it("unsigned documents and tracker maturity conflicts match the raw rows", () => {
    const r = runSweep(store, store.access(), { categories: ["documents", "loan_reconciliation"], limit: 1000 });
    const unsigned = raw("SELECT doc_id FROM documents WHERE executed = 0").map((x) => String(x.doc_id));
    const flagged = r.exceptions.filter((x) => x.check === "unsigned");
    expect(flagged.length).toBe(unsigned.length);
    for (const x of flagged) expect(unsigned.some((d) => x.statement.includes(d))).toBe(true);
    for (const x of r.exceptions.filter((e) => e.check === "maturity_conflict")) {
      const trk = String(raw("SELECT maturity_date FROM loan_tracker WHERE loan_id = ?", x.entities.loan!)[0]?.maturity_date ?? "").slice(0, 10);
      const doc = String(raw("SELECT value FROM loan_terms WHERE loan_id = ? AND field = 'maturity_date' AND executed = 1", x.entities.loan!)[0]?.value ?? "").slice(0, 10);
      expect(trk).not.toBe(doc);
      expect(x.statement).toContain(trk);
    }
    for (const x of r.exceptions.filter((e) => e.check === "balance_conflict")) {
      const trk = Decimal.parse(String(raw("SELECT current_balance FROM loan_tracker WHERE loan_id = ?", x.entities.loan!)[0]?.current_balance ?? "0"));
      expect(x.statement).toContain(trk.toFixed(2, "half-up"));
    }
  });

  it("scopes by asset manager, fund and property, and by role", () => {
    const am = runSweep(store, store.access(), { asset_manager: "Priya", limit: 1000 });
    expect(am.count).toBeGreaterThan(0);
    for (const x of am.exceptions) expect(x.owners.asset_manager).toMatch(/Priya/);
    const all = runSweep(store, store.access(), { limit: 1 });
    const p = all.exceptions[0]!.entities.property![0]!;
    const one = runSweep(store, store.access(), { properties: [p], limit: 1000 });
    expect(one.count).toBeLessThan(all.count);
    for (const x of one.exceptions) expect(x.entities.property).toContain(p);
    const fund = runSweep(store, store.access(), { fund: "FUND-II" });
    expect(fund.count).toBeGreaterThan(0);
    expect(fund.count).toBeLessThan(all.count);
    const analyst = runSweep(store, store.access({ role: "analyst" }), {});
    expect(analyst.totals.some((t) => t.category === "intercompany")).toBe(false);
  });

  it("an earlier as_of sees an earlier register", () => {
    const now = runSweep(store, store.access(), {});
    const then = runSweep(store, store.access({ asOf: "2025-06-30" }), { categories: ["documents"], limit: 1000 });
    expect(then.asOf).toBe("2025-06-30");
    expect(then.exceptions.some((x) => x.check === "unsigned")).toBe(false);
    expect(now.asOf).not.toBe(then.asOf);
  });
});

describe.skipIf(!present)("property_screen debt and exception columns, role errors (v2)", { timeout: 60_000 }, () => {
  const store = present ? getStore(V2_ROOT) : (null as never);

  it("property_screen carries maturity within 12 months, covenant status and the sweep's per-property counts", () => {
    const ps = runMetric(store, store.access(), { metric: "property_screen" });
    const sweep = runSweep(store, store.access(), { limit: 1000 });
    expect(ps.rows.some((r) => r.values.loans_maturing_window !== null)).toBe(true);
    for (const r of ps.rows) {
      const sig = (r.values.signals ?? "").split(" ");
      expect(sig.includes("maturity_12m")).toBe(r.values.loans_maturing_window !== null);
      for (const m of (r.values.loans_maturing_window ?? "").split(" ").filter(Boolean)) expect(m.split(":")[1]! <= `${Number(store.asOf.slice(0, 4)) + 1}${store.asOf.slice(4)}`).toBe(true);
      expect(r.values.sweep_exceptions).not.toBeNull();
      expect(sig.includes("material_exceptions")).toBe(Number(r.values.sweep_material) > 0);
      const mine = sweep.exceptions.filter((x) => x.category !== "property_signals" && x.entities.property?.includes(r.key));
      if (sweep.count <= 1000) expect(Number(r.values.sweep_exceptions)).toBe(mine.length);
    }
    expect(ps.rows.some((r) => r.values.covenant_status === "breach" && (r.values.signals ?? "").includes("covenant_breach"))).toBe(true);
  });

  it("project_status exceptions reach the sweep without a second funding shortfall per loan", () => {
    const r = runSweep(store, store.access(), { categories: ["project_status", "draw_eligibility"], limit: 1000 });
    expect(r.exceptions.some((x) => x.category === "project_status")).toBe(true);
    const short = r.exceptions.filter((x) => /funding_shortfall/.test(x.check)).map((x) => x.entities.loan);
    expect(new Set(short).size).toBe(short.length);
  });

  it("an asset_manager role without a known name throws and lists the asset managers", () => {
    expect(() => store.access({ role: "asset_manager" })).toThrow(/needs a name[\s\S]*Asset managers: .*Priya Natarajan/);
    expect(() => store.access({ role: "asset_manager:Nobody Here" })).toThrow(/No asset manager named[\s\S]*Priya Natarajan/);
    expect(store.access({ role: "asset_manager:priya natarajan" }).properties!.size).toBeGreaterThan(0);
  });
});

describe.skipIf(!present)("round-3 sweep checks and metrics (v2)", { timeout: 60_000 }, () => {
  const store = present ? getStore(V2_ROOT) : (null as never);
  const raw = (sql: string, ...p: string[]) => store.withCtx(store.authCtx(store.access()), () => store.db.prepare(sql).all(...p) as Record<string, unknown>[]);
  const sweep = () => runSweep(store, store.access(), { limit: 1000, categories: ["data_freshness", "documents", "tenants"] });

  it("missing rent roll: every held property without a rent roll for its latest closed month is listed by id", () => {
    const r = sweep();
    const flagged = new Set(r.exceptions.filter((x) => x.check === "missing_rent_roll").map((x) => x.entities.property![0]));
    const expect_ = raw(`SELECT c.property_code p FROM (SELECT property_code, max(period) m FROM close_status WHERE lower(status_at_as_of) = 'closed' GROUP BY 1) c
      JOIN properties pr ON pr.property_code = c.property_code AND (pr.disposition_date IS NULL OR pr.disposition_date = '' OR pr.disposition_date > ?)
      LEFT JOIN (SELECT property_code, max(month) m FROM rent_roll GROUP BY 1) r ON r.property_code = c.property_code WHERE r.m IS NULL OR substr(r.m, 1, 7) < c.m`, store.asOf).map((x) => String(x.p));
    expect(flagged).toEqual(new Set(expect_));
    expect(flagged.has("DEN-SPI")).toBe(true);
  });

  it("tracker status that disagrees with the property master or job cost is reported", () => {
    const r = sweep();
    const st = r.exceptions.filter((x) => x.check === "tracker_property_status");
    expect(st.some((x) => x.entities.property![0] === "BOS-CBO" && /Active/.test(x.statement))).toBe(true);
    for (const x of st) {
      const p = raw("SELECT status, disposition_date FROM properties WHERE property_code = ?", x.entities.property![0]!)[0]!;
      expect(String(p.status)).toMatch(/dispos|sold/i);
    }
    const proj = r.exceptions.filter((x) => x.check === "tracker_project_status");
    expect(proj.some((x) => /KCY-BBP-02/.test(x.statement) && /On Hold/.test(x.statement))).toBe(true);
  });

  it("executed loan changes carry the document id and the pricing change in bps (LN-22 +50 bps)", () => {
    const r = sweep();
    const ch = r.exceptions.filter((x) => x.check === "loan_change");
    const ln22 = ch.find((x) => x.entities.loan === "LN-22")!;
    expect(ln22.statement).toMatch(/\+50 bps/);
    expect(ln22.statement).toContain("DOC-LNM-LN-22-A1");
    expect(ln22.usd).toBe("55500.00");
    for (const x of ch) expect(x.statement).toMatch(/DOC-/);
    expect(ch.some((x) => /unsigned|draft/i.test(x.statement))).toBe(false);
  });

  it("pipeline renewals marked agreed without an executed lease or amendment are flagged (L-DEN-LPT-004)", () => {
    const r = sweep();
    const pl = r.exceptions.filter((x) => x.check === "pipeline_unsupported_renewal");
    expect(pl.some((x) => x.entities.lease === "L-DEN-LPT-004")).toBe(true);
    for (const x of pl) expect(raw("SELECT count(*) n FROM leases WHERE renewal_of = ?", x.entities.lease!)[0]!.n).toBe(0);
  });

  it("write-offs after default appear in the tenants category", () => {
    const r = sweep();
    expect(r.exceptions.some((x) => x.category === "tenants" && x.check === "write_off_after_default")).toBe(true);
  });

  it("debt_maturity_window: executed maturities within N months with principal, ids and as_of", () => {
    const m = runMetric(store, store.access(), { metric: "debt_maturity_window", months: 12 });
    const tot = m.rows[0]!.values;
    const maturing = m.rows.slice(1).filter((r) => r.values.status === "maturing");
    expect(Number(tot.loans_maturing)).toBe(maturing.length);
    expect(maturing.reduce((a, r) => a.add(r.values.principal!), Decimal.parse("0")).toFixed(2, "half-up")).toBe(m.value);
    for (const r of maturing) {
      expect(r.values.maturity_date! > store.asOf && r.values.maturity_date! <= tot.window_end!).toBe(true);
      const doc = raw("SELECT value FROM loan_terms_history WHERE loan_id = ? AND field = 'maturity_date' AND executed = 1 ORDER BY effective_date DESC LIMIT 1", r.key)[0];
      if (doc) expect(String(doc.value).slice(0, 10)).toBe(r.values.maturity_date);
    }
    // the unsigned LN-01 extension does not move LN-01 out of the window
    expect(maturing.find((r) => r.key === "LN-01")?.values.maturity_date).toBe("2027-08-31");
    const earlier = runMetric(store, store.access({ asOf: "2025-12-31" }), { metric: "debt_maturity_window", months: 6 });
    expect(earlier.rows.slice(1).every((r) => r.values.maturity_date! <= "2026-06-30")).toBe(true);
  });

  it("portfolio_ar: gross by bucket and credits never netted, tied to the latest aging report", () => {
    const m = runMetric(store, store.access(), { metric: "portfolio_ar" });
    const t = m.rows[0]!.values;
    const date = String(raw("SELECT max(report_date) d FROM aging")[0]!.d);
    expect(m.period).toBe(date);
    for (const b of ["b0_30", "b31_60", "b61_90", "b91_plus"]) {
      const pos = raw(`SELECT sum(CAST(round(${b} * 100) AS INTEGER)) c FROM aging WHERE report_date = ? AND ${b} > 0`, date)[0]!.c;
      expect(t[`gross_${b}`]).toBe(Decimal.parse(String(pos ?? 0)).divide("100", { scale: 2 }).toFixed(2, "half-up"));
    }
    expect(Decimal.parse(t.gross_ar!).add(t.credits!).toFixed(2, "half-up")).toBe(t.net_for_reference);
    expect(Decimal.parse(t.credits!).compare("0")).toBeLessThanOrEqual(0);
    expect(m.rows.slice(1).reduce((a, r) => a.add(r.values.gross_ar!), Decimal.parse("0")).toFixed(2, "half-up")).toBe(m.value);
  });
});

describe.skipIf(!present)("round-4 sweep checks and metrics (v2)", { timeout: 60_000 }, () => {
  const store = present ? getStore(V2_ROOT) : (null as never);
  const raw = (sql: string, ...p: string[]) => store.withCtx(store.authCtx(store.access()), () => store.db.prepare(sql).all(...p) as Record<string, unknown>[]);
  const all = () => runSweep(store, store.access(), { limit: 1000, categories: ["duplicate_tenants", "lease_amendments", "gl_classification", "documents"] });

  it("surfaces duplicate identities, amendment-vs-rent-roll gaps, ownership recording lags and capex-in-opex with its document id", () => {
    const r = all();
    expect(r.exceptions.some((x) => x.category === "duplicate_tenants" && /T-4960/.test(x.statement) && /T-5120/.test(x.statement))).toBe(true);
    expect(r.exceptions.some((x) => x.category === "lease_amendments" && x.entities.lease === "L-DAL-TCO-001" && /DOC-LSA-L-DAL-TCO-001-A2/.test(x.statement))).toBe(true);
    expect(r.exceptions.some((x) => x.category === "gl_classification" && /SR-24417/.test(x.statement))).toBe(true);
    const lags = r.exceptions.filter((x) => x.check === "ownership_recording_lag");
    const docs = raw("SELECT doc_id, effective_date, uploaded_at FROM documents WHERE executed = 1 AND (doc_type LIKE '%transfer%' OR doc_type LIKE 'jv_%')");
    for (const d of docs) {
      const lag = Math.round((Date.parse(String(d.uploaded_at).slice(0, 10)) - Date.parse(String(d.effective_date).slice(0, 10))) / 86400000);
      const x = lags.find((e) => e.statement.startsWith(String(d.doc_id)));
      if (lag >= 1) expect(x?.statement).toContain(`${lag} days later`);
    }
    for (const x of lags) expect(x.entities.entity).toMatch(/^E-/);
    // not listed twice as a generic late recording
    expect(r.exceptions.some((x) => x.check === "late_recorded" && lags.some((l) => l.statement.split(" ")[0] === x.statement.split(" ")[0]))).toBe(false);
  });

  it("unapplied cash exceptions carry lease and tenant", () => {
    const r = runSweep(store, store.access(), { categories: ["unapplied_cash"], limit: 100 });
    expect(r.count).toBeGreaterThan(0);
    for (const x of r.exceptions) expect(x.entities.lease && x.entities.tenant).toBeTruthy();
  });

  it("aging_change: buckets at both report dates tie to the raw aging rows", () => {
    const m = runMetric(store, store.access(), { metric: "aging_change", from_date: "2026-05-31", limit: 1000 });
    const t = m.rows[0]!.values;
    expect(t.from_date).toBe("2026-05-31");
    for (const [d, side] of [[t.from_date!, "from"], [t.to_date!, "to"]] as const) {
      const pos = raw("SELECT sum(CAST(round(b91_plus * 100) AS INTEGER)) c FROM aging WHERE report_date = ? AND b91_plus > 0", d)[0]!.c;
      expect(t[`gross_b91_plus_${side}`]).toBe(Decimal.parse(String(pos ?? 0)).divide("100", { scale: 2 }).toFixed(2, "half-up"));
    }
    expect(Decimal.parse(t.gross_b91_plus_to!).subtract(t.gross_b91_plus_from!).toFixed(2, "half-up")).toBe(m.value);
    for (const r of m.rows.slice(1, 20)) expect(Decimal.parse(r.values.b91_plus_to!).subtract(r.values.b91_plus_from!).toFixed(2, "half-up")).toBe(r.values.b91_plus_change);
  });

  it("same_store_noi: both T12 totals on one property set held and complete in both windows", () => {
    const m = runMetric(store, store.access(), { metric: "same_store_noi" });
    const t = m.rows[0]!.values;
    const props = m.rows.slice(1).map((r) => r.key);
    expect(Number(t.same_store_properties)).toBe(props.length);
    expect(m.rows.slice(1).reduce((a, r) => a.add(r.values.noi_current!), Decimal.parse("0")).toFixed(2, "half-up")).toBe(t.noi_current);
    expect(m.rows.slice(1).reduce((a, r) => a.add(r.values.noi_prior!), Decimal.parse("0")).toFixed(2, "half-up")).toBe(t.noi_prior);
    expect(Decimal.parse(t.noi_current!).subtract(t.noi_prior!).toFixed(2, "half-up")).toBe(t.change);
    const end = /T12 ending (\d{4}-\d{2})$/.exec(t.current_window!)![1]!;
    const one = runMetric(store, store.access(), { metric: "noi", properties: [props[0]!], window: "t12", end_month: end });
    expect(m.rows[1]!.values.noi_current).toBe(one.value);
    const own = new Map(raw("SELECT property_code, acquisition_date, disposition_date FROM properties").map((r) => [String(r.property_code), r]));
    for (const p of props) expect(own.get(p)?.disposition_date ?? null).toBeNull();
  });

  it("total_basis: Σ basis ledger effective by as_of over held properties", () => {
    const m = runMetric(store, store.access(), { metric: "total_basis" });
    const t = m.rows[0]!.values;
    const ledger = raw("SELECT sum(CAST(round(amount * 100) AS INTEGER)) c FROM basis WHERE effective_date <= ?", store.asOf)[0]!.c;
    expect(t.ledger_total_all).toBe(Decimal.parse(String(ledger)).divide("100", { scale: 2 }).toFixed(2, "half-up"));
    expect(Decimal.parse(t.total_basis_held!).add(t.disposed_residual!).toFixed(2, "half-up")).toBe(t.ledger_total_all);
    expect(m.value).toBe(t.total_basis_held);
    const earlier = runMetric(store, store.access({ asOf: "2025-06-30" }), { metric: "total_basis" });
    expect(Decimal.parse(earlier.value!).compare(m.value!)).toBe(-1);
  });
});
