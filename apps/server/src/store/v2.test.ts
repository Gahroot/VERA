/** Ties the store to the v2 generator's own facts. Skipped until data/v2/raw/accounting exists. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runHistory } from "./history.js";
import { Store, V2_ROOT } from "./index.js";
import { constantAnnualDebtService, runMetric } from "./metrics.js";
import { toDec } from "./decimal.js";
import { runSql } from "./sql.js";

const present = existsSync(join(V2_ROOT, "accounting")) && existsSync(join(V2_ROOT, "manifest.json"));

describe.skipIf(!present)("v2 store", () => {
  const t0 = performance.now();
  const store = present ? new Store(V2_ROOT) : (null as unknown as Store);
  const ms = Math.round(performance.now() - t0);

  it("loads within a few seconds (cold or cached) and reports timings", () => {
    console.log(`[store] v2 load ${ms} ms, ${(store.raw.bytes / 1e6).toFixed(1)} MB, ${store.raw.files.length} files:`, JSON.stringify(store.timings));
    expect(ms).toBeLessThan(15000);
    expect(store.asOf).toBe("2026-12-04");
  });

  it("aging 2026-11-30 matches the generator's Corvane facts", () => {
    const r = runSql(store, { sql: "SELECT _lid, tenant_id, b91_plus, total FROM aging WHERE report_date = '2026-11-30' AND tenant_id IN ('T-1001','T-2001') ORDER BY tenant_id" });
    expect(r.rows.map((x) => [x.tenant_id, x.total])).toEqual([["T-1001", 1720083.3], ["T-2001", 354000]]);
    expect(r.rows[0]!.b91_plus).toBe(1215416.65);
    expect(r.evidence[0]!.file).toBe("accounting/ar_aging/ar_aging_2026-11-30.csv");
    const m = runMetric(store, store.access(), { metric: "aging", properties: ["DAL-TCO"], min_days_past_due: 91 });
    expect(m.rows.find((x) => x.key === "T-1001@DAL-TCO")!.values.overdue).toBe("1215416.65");
  });

  it("GL debits equal credits (exact cents), overall and per journal", () => {
    const r = runSql(store, { sql: "SELECT sum(CAST(round(COALESCE(debit,0)*100) AS INTEGER)) AS dr, sum(CAST(round(COALESCE(credit,0)*100) AS INTEGER)) AS cr, count(*) AS n FROM gl" });
    expect(Number(r.rows[0]!.n)).toBeGreaterThan(100000);
    expect(r.rows[0]!.dr).toBe(r.rows[0]!.cr);
    const bad = runSql(store, { sql: "SELECT journal_id FROM gl GROUP BY journal_id HAVING sum(CAST(round(COALESCE(debit,0)*100) AS INTEGER)) <> sum(CAST(round(COALESCE(credit,0)*100) AS INTEGER))" });
    expect(bad.rowCount).toBe(0);
  });

  it("GL known_at is the posting date: a late-posted line is invisible before it was posted", () => {
    const late = runSql(store, { sql: "SELECT _lid, journal_id, period, posting_date FROM gl WHERE posting_date > period || '-31' ORDER BY posting_date DESC LIMIT 1" });
    if (!late.rowCount) return;
    const row = late.rows[0]!;
    const day = String(row.posting_date);
    const prev = new Date(Date.parse(`${day}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
    const q = `SELECT count(*) AS n FROM gl WHERE _lid = ${row._lid}`;
    expect(runSql(store, { sql: q, as_of: prev }).rows[0]!.n).toBe(0);
    expect(runSql(store, { sql: q, as_of: day }).rows[0]!.n).toBe(1);
  });

  it("close calendar: 2026-10 closed everywhere, 2026-11 partly open", () => {
    const r = runSql(store, { sql: "SELECT period, sum(status_at_as_of = 'closed') AS closed, count(*) AS n FROM close_status WHERE period IN ('2026-10','2026-11') GROUP BY period ORDER BY period" });
    expect(r.rows[0]!.closed).toBe(r.rows[0]!.n);
    expect(Number(r.rows[1]!.closed)).toBeLessThan(Number(r.rows[1]!.n));
  });

  it("every present accounting export is mapped to a governed view", () => {
    const mapped = new Set([...store.views.values()].filter((v) => v.kind === "governed" && v.source.startsWith("accounting/")).map((v) => v.source.split("*")[0]));
    const unmapped = [...store.raw.tables.values()].filter((t) => !mapped.has(`accounting/${t.recordType}`)).map((t) => t.recordType);
    expect(unmapped).toEqual([]);
  });

  it("every tracker board and review package feeds a governed view", () => {
    const boardsUsed = new Set([...store.views.values()].filter((v) => v.kind === "governed" && v.source.startsWith("tracker/")).map((v) => v.source.slice(8, -5)));
    const unmappedBoards = [...store.raw.boards.keys()].filter((b) => !boardsUsed.has(b));
    expect(unmappedBoards).toEqual([]);
    const pk = runSql(store, { sql: "SELECT DISTINCT period FROM review_snapshots ORDER BY period" });
    expect(pk.rows.map((r) => r.period)).toEqual(["2026-09", "2026-10"]);
    expect(runSql(store, { sql: "SELECT count(*) AS n FROM review_snapshots", as_of: "2026-11-01" }).rows[0]!.n).toBeGreaterThan(0);
    expect(runSql(store, { sql: "SELECT count(*) AS n FROM review_snapshots WHERE period = '2026-10'", as_of: "2026-11-18" }).rows[0]!.n).toBe(0);
  });

  it("LN-01 DSCR under its executed definition ties to the borrower's 2026-Q3 compliance certificate (1.26x)", () => {
    const r = runMetric(store, store.access(), { metric: "dscr", loan_id: "LN-01", end_month: "2026-09" });
    expect(r.definitionSource).toBe("contract");
    expect(r.definition).toContain("DOC-LNA-LN-01");
    expect(r.value).toBe("1.26");
    const vals = r.trace.inputs.map((i) => i.value);
    expect(vals).toContain("4181213.02");
    expect(vals).toContain("3306891.63");
    const cert = runSql(store, { sql: "SELECT _lid, text FROM clauses WHERE doc_id = 'DOC-CC-LN-01-2026-Q3' AND ref = '§3'" });
    expect(cert.rowCount).toBe(1);
  });

  it("parses DSCR, debt yield and LTV definitions per loan (windows, reserves, debt-service basis, thresholds)", () => {
    const q = (sql: string) => runSql(store, { sql, limit: 500 }).rows;
    const kinds = q("SELECT metric, count(*) AS n, sum(threshold IS NULL) AS no_thr FROM covenant_definitions WHERE executed = 1 GROUP BY metric ORDER BY metric");
    expect(kinds.map((k) => k.metric)).toEqual(["debt_yield", "dscr", "ltv"]);
    for (const k of kinds) expect(k.no_thr).toBe(0);
    const windows = q("SELECT DISTINCT noi_window AS w FROM covenant_definitions WHERE metric = 'dscr'").map((r) => r.w).sort();
    expect(windows).toEqual(["t12", "t3_annualized", "t6_annualized"]);
    const ln35 = q("SELECT metric, threshold, reserves, reserve_psf FROM covenant_definitions WHERE loan_id = 'LN-35' ORDER BY metric");
    expect(ln35).toEqual([
      { metric: "debt_yield", threshold: "9.00", reserves: "net_of_reserves", reserve_psf: "0.20" },
      { metric: "dscr", threshold: "1.30", reserves: "net_of_reserves", reserve_psf: "0.20" },
    ]);
    const constant = q("SELECT loan_id, constant_rate, amortization_years FROM covenant_definitions WHERE debt_service_basis = 'constant'");
    expect(constant.length).toBeGreaterThan(0);
    expect(constant[0]).toMatchObject({ constant_rate: "7.00", amortization_years: "30" });
    // debt yield per contract: T12 NOI less reserves ÷ balance
    const dy = runMetric(store, store.access(), { metric: "debt_yield", loan_id: "LN-35", end_month: "2026-09" });
    expect(dy.definitionSource).toBe("contract");
    expect(dy.flags.some((f) => f.startsWith("default_definition"))).toBe(false);
    const ltvLoan = String(q("SELECT loan_id FROM covenant_definitions WHERE metric = 'ltv' AND executed = 1 LIMIT 1")[0]!.loan_id);
    const ltv = runMetric(store, store.access(), { metric: "ltv", loan_id: ltvLoan, end_month: "2026-09" });
    expect(ltv.definitionSource).toBe("contract");
  });

  it("constant debt service is the standard annuity (7%, 30 years)", () => {
    // 1,000,000 at 7%/30y: monthly payment 6,653.0249 → annual 79,836.30 (exact annuity, rounded once at the end)
    expect(constantAnnualDebtService(toDec("1000000")!, "7.00", 30).toFixed(2)).toBe("79836.30");
  });

  it("loan_terms come from executed documents only, resolved at as_of", () => {
    const q = (sql: string, as_of?: string) => runSql(store, { sql, as_of }).rows;
    // LN-01: unexecuted extension draft never governs
    expect(q("SELECT value FROM loan_terms WHERE loan_id = 'LN-01' AND field = 'maturity_date'")[0]!.value).toBe("2027-08-31");
    expect(q("SELECT count(*) AS n FROM loan_terms_history WHERE loan_id = 'LN-01' AND field = 'maturity_date' AND executed = 0")[0]!.n).toBe(1);
    // LN-56 executed extension: 2026-09-30 → 2027-09-30, known once uploaded (2026-10-06)
    expect(q("SELECT value FROM loan_terms WHERE loan_id = 'LN-56' AND field = 'maturity_date'", "2026-10-05")[0]!.value).toBe("2026-09-30");
    expect(q("SELECT value, previous_value FROM loan_terms WHERE loan_id = 'LN-56' AND field = 'maturity_date'", "2026-10-06")[0]).toEqual({ value: "2027-09-30", previous_value: "2026-09-30" });
    // loans = accounting register incl. historical loans
    const reg = q("SELECT loan_id, status, collateral_codes FROM loans WHERE loan_id IN ('LN-03','LN-H01') ORDER BY loan_id");
    expect(reg.map((r) => r.status)).toEqual(["active", "refinanced"]);
    expect(q("SELECT property_code FROM loan_collateral WHERE loan_id = 'LN-03' AND source = 'accounting:loan_register' ORDER BY property_code").map((r) => r.property_code)).toEqual(["ATL-CRD", "CLT-ICX", "PHX-SGL"]);
  });

  it("asset-manager scoping uses the tracker (as of the date) and reaches loans, documents and snapshots", () => {
    const mine = runSql(store, { sql: "SELECT property_code FROM property_tracker WHERE asset_manager = 'Priya Natarajan'", limit: 500 }).rows.map((r) => String(r.property_code)).sort();
    expect(mine.length).toBeGreaterThan(5);
    const am = runSql(store, { sql: "SELECT _lid, property_code FROM properties", role: "asset_manager:Priya Natarajan", limit: 500 });
    expect(am.rows.map((r) => String(r.property_code)).sort()).toEqual(mine);
    expect(am.withheldCount).toBe(162 - mine.length);
    const loans = runSql(store, { sql: "SELECT _lid, loan_id FROM loans", role: "asset_manager:Priya Natarajan", limit: 500 });
    expect(loans.rows.map((r) => r.loan_id)).toContain("LN-01");
    expect(loans.rows.map((r) => r.loan_id)).not.toContain("LN-03");
    expect(loans.withheldCount).toBeGreaterThan(50);
    const snaps = runSql(store, { sql: "SELECT _lid, property_code FROM review_snapshots WHERE section = 'property'", role: "asset_manager:Priya Natarajan", limit: 2000 });
    expect(new Set(snaps.rows.map((r) => String(r.property_code))).size).toBeLessThanOrEqual(mine.length);
    expect(snaps.withheldCount).toBeGreaterThan(0);
    // reassignment history: the board activity log changes who sees what at an earlier date
    const moved = runSql(store, { sql: "SELECT item_id, old_value, new_value, changed_at FROM activity_log WHERE board = 'property_list' AND column_id = 'asset_manager' AND old_value = 'Priya Natarajan' ORDER BY changed_at LIMIT 1" }).rows[0];
    if (moved) {
      const before = String(moved.changed_at).slice(0, 10);
      const prev = new Date(Date.parse(`${before}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
      const was = runSql(store, { sql: "SELECT count(*) AS n FROM property_tracker WHERE asset_manager = 'Priya Natarajan'", as_of: prev }).rows[0]!.n;
      expect(Number(was)).toBeGreaterThan(0);
    }
    expect(runSql(store, { sql: "SELECT count(*) AS n FROM fees" })).toBeTruthy();
    expect(() => runSql(store, { sql: "SELECT count(*) AS n FROM fees", role: "asset_manager:Priya Natarajan" })).toThrow(/Not allowed/);
  });

  it("history compares the 2026-09 and 2026-10 review packages", () => {
    // expected values come from the package files themselves (data may be regenerated)
    const pkg = (p: string) => JSON.parse(readFileSync(join(V2_ROOT, "tracker", `portfolio_review_${p}.json`), "utf8")) as { prepared_date: string; portfolio_kpis: Record<string, string>; notes: string[]; properties: { property_code: string; ar_61_plus: string }[] };
    const a = pkg("2026-09");
    const b = pkg("2026-10");
    const h = runHistory(store, store.access(), { mode: "snapshots", date_a: "2026-09", date_b: "2026-10", limit: 2000 });
    const kpi = h.changes.find((c) => c.key === "review:kpi:portfolio" && c.field === "noi_t3");
    if (a.portfolio_kpis.noi_t3 !== b.portfolio_kpis.noi_t3) expect(kpi).toMatchObject({ previous: a.portfolio_kpis.noi_t3, current: b.portfolio_kpis.noi_t3, recordedDate: b.prepared_date });
    else expect(kpi).toBeUndefined();
    if (b.notes.length) expect(h.changes.some((c) => c.key === "review:note:note 1")).toBe(true);
    const pa = a.properties.find((p) => p.property_code === "DAL-TCO")!;
    const pb = b.properties.find((p) => p.property_code === "DAL-TCO")!;
    const ar = h.changes.find((c) => c.key === "review:property:DAL-TCO" && c.field === "ar_61_plus");
    if (pa.ar_61_plus !== pb.ar_61_plus) expect(ar).toMatchObject({ previous: pa.ar_61_plus, current: pb.ar_61_plus });
    else expect(ar).toBeUndefined();
  });

});

describe.skipIf(!present)("v2 loans enrichment", () => {
  const store = present ? new Store(V2_ROOT) : (null as unknown as Store);
  it("loans (register) carries the tracker's all-in rate, guarantor and extension status, citable via loan_tracker_lid", () => {
    const r = runSql(store, { sql: "SELECT l._lid, l.loan_id, l.all_in_rate, l.guarantor, l.extension_status, l.loan_tracker_lid, t.all_in_rate AS t_rate, t.guarantor AS t_guar, t.extension_status AS t_ext FROM loans l JOIN loan_tracker t ON t.loan_id = l.loan_id WHERE l.loan_id = 'LN-01'" });
    const row = r.rows[0]!;
    expect(row.all_in_rate).toBe(row.t_rate);
    expect(row.guarantor).toBe(row.t_guar);
    expect(row.extension_status).toBe(row.t_ext);
    expect(row.all_in_rate).not.toBeNull();
    expect(r.evidence.some((e) => e.system === "tracker")).toBe(true);
    const n = runSql(store, { sql: "SELECT count(*) AS n, sum(guarantor IS NOT NULL) AS g FROM loans WHERE status = 'active'" }).rows[0]!;
    expect(Number(n.g)).toBeGreaterThan(0);
    expect(() => runSql(store, { sql: "SELECT * FROM loans__base" })).toThrow(/Not allowed/);
  });
  it("entities and scenario read the enriched loans", async () => {
    const { runEntities } = await import("./entities.js");
    const { runScenario } = await import("./scenario.js");
    const e = runEntities(store, store.access(), { id: "LN-01", depth: 1 });
    expect(e.edges.some((x) => x.from === "loan:LN-01" && x.relation === "guaranteed_by")).toBe(true);
    const sc = runScenario(store, store.access(), { metric: "dscr", loan_id: "LN-01", new_rate_pct: 7.8, end_month: "2026-09" } as never);
    expect(sc.flags.join()).not.toMatch(/current_rate_not_recorded/);
  });
});
