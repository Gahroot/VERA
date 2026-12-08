import { Decimal } from "@vera/metric-engine";
import { describe, expect, it } from "vitest";
import { V1_ROOT, getStore } from "../../store/index.js";
import { runDocuments } from "../../store/documents.js";
import { runEntities } from "../../store/entities.js";
import { runMetric } from "../../store/metrics.js";
import { runReconcile } from "../../store/reconcile.js";
import { runScenario } from "../../store/scenario.js";
import { runSql } from "../../store/sql.js";

const store = getStore(V1_ROOT);
const exec = store.access();

describe("scenario", () => {
  it("rate shock on a loan adds balance × bps to debt service and recomputes DSCR exactly", () => {
    const base = runMetric(store, exec, { metric: "dscr", loan_id: "LN-01" });
    const r = runScenario(store, exec, { metric: "dscr", loan_id: "LN-01", rate_change_bps: 100 });
    expect(r.base.value).toBe(base.value);
    const ds = Decimal.parse(r.base.debt_service!);
    expect(r.stressed.debt_service).toBe(ds.add("485000").toFixed(2, "half-up")); // 48,500,000 × 1%
    expect(r.stressed.value).toBe(Decimal.parse(r.stressed.noi!).divide(r.stressed.debt_service!, { scale: 12 }).toFixed(2, "half-up"));
    expect(r.stressed.threshold).toBe("1.25");
    expect(["pass", "breach"]).toContain(r.stressed.status);
    expect(r.assumptions.some((a) => /100 bps/.test(a))).toBe(true);
    expect(r.trace.inputs.length).toBeGreaterThanOrEqual(3);
    expect(r.evidence.length).toBeGreaterThan(0);
  });

  it("new_rate_pct is converted against the recorded rate", () => {
    const a = runScenario(store, exec, { metric: "dscr", loan_id: "LN-01", new_rate_pct: 7.8 }); // recorded 6.80%
    const b = runScenario(store, exec, { metric: "dscr", loan_id: "LN-01", rate_change_bps: 100 });
    expect(a.stressed.debt_service).toBe(b.stressed.debt_service);
  });

  it("rent change on NOI moves it by exactly revenue × pct, and losing a tenant removes its rent-roll rent for the window", () => {
    const base = runMetric(store, exec, { metric: "noi", properties: ["DAL-TCO"] });
    const rev = Decimal.parse(base.rows[0]!.values.revenue!);
    const r = runScenario(store, exec, { metric: "noi", properties: ["DAL-TCO"], revenue_change_pct: -10 });
    expect(r.base.noi).toBe(base.value);
    expect(r.stressed.noi).toBe(Decimal.parse(base.value!).subtract(rev.multiply("10").divide("100", { scale: 12 })).toFixed(2, "half-up"));
    const lost = runScenario(store, exec, { metric: "noi", properties: ["DAL-TCO"], lose_tenants: ["T-1001"] });
    const rr = runSql(store, { sql: "SELECT monthly_base_rent b, monthly_recoveries c FROM rent_roll WHERE tenant_id = 'T-1001' AND property_code = 'DAL-TCO' AND month = (SELECT max(month) FROM rent_roll WHERE property_code = 'DAL-TCO' AND month <= '" + r.trace.id.split(":").pop() + "')" }).rows;
    const monthly = rr.reduce((s, x) => s.add(String(x.b ?? 0)).add(String(x.c ?? 0)), Decimal.parse("0"));
    expect(lost.lostTenants.length).toBe(rr.length);
    expect(Decimal.parse(lost.base.noi!).subtract(lost.stressed.noi!).toFixed(2, "half-up")).toBe(monthly.multiply("12").toFixed(2, "half-up"));
    expect(lost.lostTenants[0]!.evidenceIds[0]).toMatch(/^acc:/);
  });

  it("flags, never invents: a rate shock on NOI is ignored and a missing loan is unavailable", () => {
    const r = runScenario(store, exec, { metric: "noi", properties: ["DAL-TCO"], rate_change_bps: 200 });
    expect(r.flags).toContain("rate_shock_ignored:NOI is before debt service");
    expect(r.stressed.noi).toBe(r.base.noi);
    const x = runScenario(store, exec, { metric: "dscr", loan_id: "LN-99" });
    expect(x.stressed.value).toBeNull();
  });
});

describe("entities", () => {
  it("builds the Corvane family from recorded parents, confirming the link an executed guaranty names", () => {
    const r = runEntities(store, exec, { id: "T-1001", depth: 2 });
    expect(r.focus).toBe("tenant:T-1001");
    const fam = r.families.find((f) => f.tenants.some((t) => t.id === "T-1001"))!;
    expect(fam.tenants.map((t) => t.id).sort()).toEqual(["T-1001", "T-2001", "T-3001"]);
    expect(fam.parent).toMatch(/Corvane Holdings/);
    expect(fam.tenants.find((t) => t.id === "T-1001")!.link).toBe("confirmed");
    const g = r.edges.find((e) => e.from === "tenant:T-1001" && e.relation === "guaranteed_by")!;
    expect(g).toMatchObject({ status: "confirmed", source: "documents:DOC-0022" });
    expect(r.nodes.find((n) => n.id === g.to)!.label).toBe("Corvane Holdings, LLC");
    expect(r.edges.some((e) => e.relation === "leases" && e.to === "property:DAL-TCO")).toBe(true);
  });

  it("links loans to collateral, lender, guarantor and properties to managers", () => {
    const r = runEntities(store, exec, { id: "LN-03", depth: 2 });
    expect(r.edges.filter((e) => e.from === "loan:LN-03" && e.relation === "secured_by").map((e) => e.to).sort()).toEqual(["property:ATL-CRD", "property:CLT-ICX", "property:PHX-SGL"]);
    expect(r.edges.some((e) => e.from === "loan:LN-03" && e.relation === "guaranteed_by" && e.status === "confirmed")).toBe(true);
    expect(r.edges.some((e) => e.from === "property:ATL-CRD" && e.relation === "asset_manager")).toBe(true);
    expect(r.edges.every((e) => e.evidenceIds.length > 0)).toBe(true);
  });

  it("labels look-alike names as suspected, never merged into a family", () => {
    const r = runEntities(store, exec, {});
    const s = r.suspected.find((e) => [e.from, e.to].sort().join() === "tenant:T-1101,tenant:T-1102");
    expect(s?.status).toBe("suspected");
    expect(r.families.some((f) => f.tenants.some((t) => t.id === "T-1101"))).toBe(false);
    expect(runEntities(store, exec, { id: "nobody-here" }).note).toMatch(/No tenant/);
  });
});

describe("documents", () => {
  it("search finds the draft extension with its unsigned status and dates", () => {
    const r = runDocuments(store, exec, { mode: "search", query: '"extended maturity date"' });
    const hit = r.clauses.find((c) => c.doc_id === "DOC-0012")!;
    expect(hit.status).toBe("unexecuted");
    expect(hit.flags.join()).toMatch(/not_executed/);
    expect(hit.uploaded_at).toBe("2026-10-15");
    expect(hit.clauseEvidenceId).toMatch(/^doc:DOC-0012#§/);
  });

  it("clause returns full text; versions list a loan's documents with effective vs uploaded dates; as_of hides later uploads", () => {
    const c = runDocuments(store, exec, { mode: "clause", doc_id: "DOC-0001", ref: "§1.5" });
    expect(c.clauses).toHaveLength(1);
    expect(c.clauses[0]!.text).toMatch(/Debt Service Coverage Ratio/i);
    const v = runDocuments(store, exec, { mode: "versions", loan_id: "LN-01" });
    const ids = v.documents.map((d) => d.doc_id);
    expect(ids).toEqual(expect.arrayContaining(["DOC-0001", "DOC-0012", "DOC-0013"]));
    expect(v.documents.find((d) => d.doc_id === "DOC-0001")!.flags.join()).toMatch(/recorded_after_effective: effective 2022-08-31, uploaded 2022-09-06/);
    const before = runDocuments(store, store.access({ asOf: "2026-10-01" }), { mode: "versions", loan_id: "LN-01" });
    expect(before.documents.map((d) => d.doc_id)).not.toContain("DOC-0012");
  });
});

describe("reconcile", () => {
  const sources = [
    { label: "tracker", view: "loan_tracker", key: ["loan_id"], fields: { balance: "current_balance" } },
    { label: "accounting", view: "balance_sheet", key: ["loan_id"], fields: { balance: "amount" }, where: { as_of_date: "2026-11-30" }, aggregate: "sum" as const },
  ];
  it("tracker vs accounting loan balances: lists the mismatch with both sides' evidence and accounting governing", () => {
    const r = runReconcile(store, exec, { sources });
    expect(r.authority).toEqual(["accounting", "tracker"]);
    const m = r.mismatches.find((x) => x.key === "LN-05" && x.field === "balance")!;
    expect(m.kind).toBe("value_mismatch");
    expect(m.governing).toBe("accounting");
    expect(m.governingValue).toBe("19330151.85");
    expect(m.difference).toBe("257556.49");
    expect(m.values.every((v) => v.evidenceIds.length > 0)).toBe(true);
    expect(r.mismatches.some((x) => x.key === "LN-07" || x.key === "LN-03")).toBe(false); // LN-07: current + long-term sum matches
    expect(r.compared.matched).toBeGreaterThan(0);
  });
  it("rejects unknown views and columns instead of guessing", () => {
    expect(() => runReconcile(store, exec, { sources: [sources[0]!, { view: "loans", key: ["nope"], fields: { b: "current_balance" } }] })).toThrow(/not in view/);
    expect(() => runReconcile(store, exec, { sources: [sources[0]!] })).toThrow(/two or three/);
  });
});
