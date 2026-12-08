import { existsSync, readFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InvestigationResult } from "@vera/investigation";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../../app.js";
import { V2_ROOT } from "../../data-root.js";
import { switchDataset } from "../../engine/dataset.js";
import { getStore } from "../../store/index.js";
import { runV2Briefing } from "../../tools/briefing/v2/briefing.js";
import { compareIssues, v2Base } from "../../tools/briefing/v2/checks.js";
import { defaultRegistry } from "../../tools/registry.js";
import type { DashboardResponse, ReviewResponse } from "../dashboard.js";

const hasV2 = existsSync(join(V2_ROOT, "manifest.json"));
const T = 120_000;
const quiet = (id: string) => ({ investigationId: id, emitStep: () => {} });

function receiptsResolve(r: InvestigationResult) {
  const ids = new Set(r.evidence.map((e) => e.id));
  for (const c of r.claims) for (const e of c.evidenceIds) expect(ids.has(e)).toBe(true);
  for (const i of r.issues) for (const e of i.evidenceIds) expect(ids.has(e)).toBe(true);
}

describe.skipIf(!hasV2)("v2 routes on the canonical store", () => {
  let app: ReturnType<typeof createApp>;
  const get = async <J>(path: string, status = 200) => {
    const res = await app.request(path);
    expect(res.status, path).toBe(status);
    return (await res.json()) as J;
  };

  beforeAll(async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-v2-"));
    app = createApp({ paths: { ggAuth: join(root, "gg.json"), codexAuth: join(root, "codex.json"), voiceAuth: join(root, "own.json") }, fetchImpl: () => { throw new Error("must not fetch"); } });
    const res = await app.request("/api/dataset", { method: "POST", body: JSON.stringify({ variant: "v2" }), headers: { "content-type": "application/json" } });
    expect(res.status).toBe(200);
    const store = getStore();
    v2Base(store, store.access({}));
  }, T);
  afterAll(() => void switchDataset("base"));

  test("/api/dataset answers from the manifest", async () => {
    const s = performance.now();
    const d = await get<{ variant: string; asOf: string }>("/api/dataset");
    expect(performance.now() - s).toBeLessThan(1000);
    expect(d.variant).toBe("v2");
    expect(d.asOf).toBe(JSON.parse(readFileSync(join(V2_ROOT, "manifest.json"), "utf8")).as_of);
  });

  test("dashboard tabs are built from store metrics; KPIs are the results' own claims", async () => {
    for (const tab of ["overview", "leasing", "receivables", "debt", "expenses"]) {
      const d = await get<DashboardResponse>(`/api/dashboard?tab=${tab}`);
      expect(d.results.length).toBeGreaterThan(0);
      expect(d.kpis.length).toBeGreaterThan(0);
      for (const k of d.kpis) {
        const r = d.results.find((x) => x.investigationId === k.investigationId)!;
        if (k.claimId) expect(r.claims.find((c) => c.id === k.claimId)?.value).toBe(k.value);
      }
      for (const r of d.results) receiptsResolve(r);
    }
    const debt = await get<DashboardResponse>("/api/dashboard?tab=debt");
    const bal = debt.results[0]!.claims.find((c) => c.id === "debt.total")!;
    expect(Number(bal.value)).toBeGreaterThan(0);
    const calc = debt.results[0]!.calcs.find((c) => c.id === bal.calcId)!;
    expect(calc.result).toBe(bal.value);
    const ar = await get<DashboardResponse>("/api/dashboard?tab=receivables");
    expect(ar.results[0]!.coverage.state).toBe("complete");
    expect(Number(ar.results[0]!.claims.find((c) => c.id === "ar.overdue")!.value)).toBeGreaterThan(0);
  }, T);

  test("dashboard filters resolve through the tracker property list", async () => {
    const all = await get<DashboardResponse>("/api/dashboard?tab=receivables");
    const am = all.options.assetManagers[0]!;
    const mine = await get<DashboardResponse>(`/api/dashboard?tab=receivables&assetManager=${encodeURIComponent(am)}`);
    expect(mine.propertyCodes!.length).toBeGreaterThan(0);
    expect(mine.propertyCodes!.length).toBeLessThan(all.options.properties.length);
    await get("/api/dashboard?tab=receivables&property=NOPE", 400);
  }, T);

  test("review: a meaningful material count, ranked by severity then largest cited USD", async () => {
    const r = await get<ReviewResponse>("/api/review");
    expect(r.counts.material).toBeGreaterThan(0);
    expect(r.counts.material).toBeLessThan(100);
    expect(r.counts.total).toBe(r.items.length);
    expect(new Set(r.items.map((i) => i.id)).size).toBe(r.items.length);
    const evIds = new Set(r.investigation.evidence.map((e) => e.id));
    for (const it of r.items) for (const e of it.evidenceIds) expect(evIds.has(e)).toBe(true);
    const { ranked } = await runV2Briefing({}, quiet("rank"));
    for (let i = 1; i < ranked.length; i++) expect(compareIssues(ranked[i - 1]!, ranked[i]!)).toBeLessThanOrEqual(0);
  }, T);

  test("portfolio_briefing and portfolio_risks run on the store, with owners from the tracker", async () => {
    const reg = defaultRegistry();
    const b = await reg.get("portfolio_briefing")!.run({}, quiet("b"));
    receiptsResolve(b);
    expect(b.claims.find((c) => c.id === "b.material")!.value).toBe(String(b.issues.filter((i) => i.severity === "material").length));
    for (const n of b.spoken.match(/\d[\d,.]*/g) ?? []) expect(b.claims.some((c) => c.value === n)).toBe(true);
    const r = await reg.get("portfolio_risks")!.run({ limit: 50 }, quiet("r"));
    const table = r.visuals.find((v) => v.type === "table")!;
    if (table.type !== "table") throw new Error("table");
    const store = getStore();
    const owners = [...v2Base(store, store.access({})).owners.values()];
    for (const row of table.rows) {
      if (row.property === "Portfolio-wide") continue;
      const ams = String(row.property).split(", ").map((n) => owners.find((o) => o.name === n)!.assetManager);
      expect(String(row.am).split(", ").sort()).toEqual([...new Set(ams)].sort());
    }
    for (const c of r.claims.filter((x) => x.id.startsWith("own."))) expect(r.evidence.find((e) => e.id === c.evidenceIds[0])!.system).toBe("tracker");
  }, T);

  test("records are governed views with evidence", async () => {
    type Ev = { evidence: { id: string }[] };
    const props = await get<Ev & { properties: { code: string; evidenceIds: string[] }[] }>("/api/records/properties");
    expect(props.properties.length).toBeGreaterThan(100);
    const pIds = new Set(props.evidence.map((e) => e.id));
    for (const p of props.properties) {
      expect(p.evidenceIds.length).toBeGreaterThan(0);
      for (const e of p.evidenceIds) expect(pIds.has(e)).toBe(true);
    }
    const tenants = await get<Ev & { tenants: { id: string; evidenceIds: string[] }[] }>("/api/records/tenants");
    expect(tenants.evidence.length).toBeGreaterThan(0);
    for (const t of tenants.tenants) expect(t.evidenceIds.length).toBeGreaterThan(0);
    const loans = await get<Ev & { loans: { id: string; evidenceIds: string[] }[] }>("/api/records/loans");
    expect(loans.loans.every((l) => l.evidenceIds.length > 0)).toBe(true);
    const leases = await get<Ev & { leases: { leaseId: string }[] }>("/api/records/leases?property=" + props.properties[0]!.code);
    expect(leases.leases.length).toBeGreaterThan(0);
    const docs = await get<{ documents: { id: string }[]; types: string[] }>("/api/records/documents");
    expect(docs.types.length).toBeGreaterThan(1);
    await get(`/api/records/properties/${props.properties[0]!.code}`);
    await get(`/api/records/tenants/${tenants.tenants[0]!.id}`);
    const loan = await get<Ev & { terms: unknown[] }>(`/api/records/loans/${loans.loans[0]!.id}`);
    expect(loan.terms.length).toBeGreaterThan(0);
    const doc = await get<{ document: { body: string; sections: unknown[] } }>(`/api/records/documents/${docs.documents[0]!.id}`);
    expect(doc.document.body.length).toBeGreaterThan(0);
    await get("/api/records/properties/NOPE", 404);
    await get("/api/records/loans/NOPE", 404);
  }, T);

  test("sources come from the manifest and the catalog", async () => {
    const m = JSON.parse(readFileSync(join(V2_ROOT, "manifest.json"), "utf8")) as { files: unknown[] };
    const s = await get<{ synthetic: boolean; systems: { system: string; fileCount: number; views: unknown[] }[] }>("/api/sources");
    expect(s.synthetic).toBe(true);
    expect(s.systems.map((x) => x.system)).toEqual(["accounting", "tracker", "documents"]);
    expect(s.systems.reduce((a, x) => a + x.fileCount, 0)).toBeLessThanOrEqual(m.files.length);
    for (const x of s.systems) expect(x.views.length).toBeGreaterThan(0);
    type Sys = { system: string; rows: number; exportedAt: string | null; documents?: number; gaps: { subject: string; detail?: string }[] };
    const sys = (k: string) => (s.systems as unknown as Sys[]).find((x) => x.system === k)!;
    const store = getStore();
    const q = (sql: string) => Number(store.withCtx(store.authCtx(store.access({})), () => (store.db.prepare(sql).get() as { n: number }).n));
    // Tracker: item × column values in force (tracker_items), and an export/activity date.
    expect(sys("tracker").rows).toBeGreaterThan(40_000);
    expect(sys("tracker").exportedAt).toMatch(/^\d{4}-\d{2}-\d{2}/);
    // Stale Loan Master balances are grouped per balance date, never one card per loan.
    const stale = sys("tracker").gaps.filter((g) => g.subject.startsWith("Loan Master balances as of"));
    expect(new Set(stale.map((g) => g.subject)).size).toBe(stale.length);
    expect(sys("tracker").gaps.some((g) => /^LN-\d+$/.test(g.subject))).toBe(false);
    for (const g of stale) expect(g.detail).toMatch(/^LN-/);
    // Documents: sections are clauses, not the document count.
    expect(sys("documents").rows).toBe(q("SELECT count(*) AS n FROM clauses"));
    expect(sys("documents").rows).not.toBe(sys("documents").documents);
  }, T);
});
