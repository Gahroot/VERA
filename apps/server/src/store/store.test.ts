import { describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { storeAgentTools, storeTools } from "../tools/store/index.js";
import { catalog } from "./catalog.js";
import { Store, V1_ROOT } from "./index.js";

describe("load", () => {
  it("loads v1 raw data in well under a few seconds and reports timings", () => {
    const t0 = performance.now();
    const s = new Store(V1_ROOT, { cache: false });
    const ms = performance.now() - t0;
    console.log(`[store] v1 load ${Math.round(ms)} ms for ${(s.raw.bytes / 1e6).toFixed(1)} MB (${s.raw.files.length} files):`, JSON.stringify(s.timings));
    expect(ms).toBeLessThan(3000);
    expect(s.raw.files.length).toBeGreaterThan(100);
  });
});

describe("catalog", () => {
  const s = new Store(V1_ROOT);
  it("lists governed views with grain, columns and metric definitions; hides exec-only views from other roles", () => {
    const c = catalog(s, s.access());
    const gl = c.views.find((v) => v.name === "gl")!;
    expect(gl.available).toBe(true);
    expect(gl.rows).toBeGreaterThan(20000);
    expect(gl.columns.find((x) => x.name === "amount")!.meaning).toMatch(/debit − credit/);
    expect(c.metrics.map((m) => m.metric)).toContain("dscr");
    expect(c.views.find((v) => v.name === "fees")!.available).toBe(false);
    const am = catalog(s, s.access({ role: "asset_manager:Priya Natarajan" }));
    expect(am.views.some((v) => v.name === "fees")).toBe(false);
    expect(am.access.hiddenViews).toBeGreaterThan(0);
  });
});

describe("tools", () => {
  it("exposes catalog/sql/metric/history as VeraTools with a table visual and agent JSON", async () => {
    expect(storeTools.map((t) => t.name).slice(0, 4)).toEqual(["store_catalog", "store_sql", "store_metric", "store_history"]);
    const ctx = { investigationId: "t1", emitStep: () => {} };
    const r = await storeTools[1]!.run({ sql: "SELECT _lid, property_code, name FROM properties ORDER BY property_code" }, ctx);
    expect(r.visuals[0]!.type).toBe("table");
    expect(r.evidence.length).toBe(14);
    const m = await storeTools[2]!.run({ metric: "dscr", loan_id: "LN-01" }, ctx);
    expect(m.calcs[0]!.inputs.length).toBeGreaterThan(1);
    const j = storeAgentTools[1]!.json({ sql: "SELECT count(*) AS n FROM leases", role: "asset_manager:Priya Natarajan" });
    expect(j.withheldCount).toBe(1);
  });
  it("serves GET /api/store/catalog", async () => {
    const app = createApp({ fetchImpl: (() => Promise.reject(new Error("no network"))) as typeof fetch });
    const res = await app.request("/api/store/catalog?role=executive");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { views: { name: string }[] };
    expect(body.views.some((v) => v.name === "rent_roll")).toBe(true);
  });
});
