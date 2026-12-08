import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InvestigationResult } from "@vera/investigation";
import { afterAll, describe, expect, test } from "vitest";
import { createApp } from "../app.js";
import { switchDataset } from "../engine/dataset.js";
import { defaultRegistry } from "../tools/registry.js";
import type { DashboardResponse, ReviewResponse } from "./dashboard.js";

const noFetch = () => {
  throw new Error("must not fetch");
};
async function app() {
  const root = await mkdtemp(join(tmpdir(), "vera-dash-"));
  return createApp({ paths: { ggAuth: join(root, "gg.json"), codexAuth: join(root, "codex.json"), voiceAuth: join(root, "own.json") }, fetchImpl: noFetch });
}
const quiet = (id: string) => ({ investigationId: id, emitStep: () => {} });
const claimValues = (r: InvestigationResult) => Object.fromEntries(r.claims.map((c) => [c.id, c.value ?? null]));

afterAll(() => {
  switchDataset("base");
});

describe("GET /api/dashboard", () => {
  test("overview runs the briefing, maturities and receivables; KPIs are the tools' own claims", async () => {
    switchDataset("base");
    const a = await app();
    const res = await a.request("/api/dashboard?tab=overview");
    expect(res.status).toBe(200);
    const d = (await res.json()) as DashboardResponse;
    expect(d.results.map((r) => r.tool)).toEqual(["portfolio_briefing", "debt_maturities", "receivables_aging"]);
    expect(d.asOf).toBe("2026-11-30");
    expect(d.kpis.length).toBeGreaterThan(0);
    for (const k of d.kpis) {
      const r = d.results.find((x) => x.investigationId === k.investigationId)!;
      if (k.claimId) expect(r.claims.find((c) => c.id === k.claimId)?.value).toBe(k.value);
    }
    // Same figures as running the tools directly.
    const reg = defaultRegistry();
    const direct = await reg.get("receivables_aging")!.run({ minDaysOverdue: 91 }, quiet("x"));
    expect(claimValues(d.results[2]!)).toEqual(claimValues(direct));
    const debt = await reg.get("debt_maturities")!.run({ months: 12 }, quiet("y"));
    expect(claimValues(d.results[1]!)).toEqual(claimValues(debt));
  });

  test("receivables runs thresholds 0 and 91; property filter maps to the tool's own arg", async () => {
    switchDataset("base");
    const a = await app();
    const all = (await (await a.request("/api/dashboard?tab=receivables")).json()) as DashboardResponse;
    expect(all.sections.map((s) => s.args.minDaysOverdue)).toEqual([0, 91]);
    const one = (await (await a.request("/api/dashboard?tab=receivables&property=DAL-TCO")).json()) as DashboardResponse;
    expect(one.propertyCodes).toEqual(["DAL-TCO"]);
    const direct = await defaultRegistry().get("receivables_aging")!.run({ minDaysOverdue: 0, property: "DAL-TCO" }, quiet("z"));
    expect(claimValues(one.results[0]!)).toEqual(claimValues(direct));
    expect((await a.request("/api/dashboard?tab=receivables&property=NOPE")).status).toBe(400);
    expect((await a.request("/api/dashboard?tab=nope")).status).toBe(400);
  });

  test("asset manager and type resolve to tracker properties; unsupported filters are said plainly", async () => {
    switchDataset("base");
    const a = await app();
    const d = (await (await a.request("/api/dashboard?tab=debt&assetManager=Owen%20Castellano&type=Office")).json()) as DashboardResponse;
    expect(d.propertyCodes).toEqual(["DEN-LPT"]);
    expect(d.sections.map((s) => s.tool)).toEqual(["debt_maturities", "scenario_analysis", "property_exposure"]);
    expect(d.sections[2]!.args).toEqual({ property: "DEN-LPT" });
    expect(d.notes.join(" ")).toMatch(/debt_maturities.*whole portfolio/);
    const unfiltered = (await (await a.request("/api/dashboard?tab=debt")).json()) as DashboardResponse;
    expect(unfiltered.sections.map((s) => s.tool)).toEqual(["debt_maturities", "scenario_analysis"]);
    expect(unfiltered.notes.join(" ")).toMatch(/pick a property/);
  });

  test("switching the variant changes results (cache cleared)", async () => {
    switchDataset("base");
    const a = await app();
    const base = (await (await a.request("/api/dashboard?tab=receivables")).json()) as DashboardResponse;
    switchDataset("corvane-paid");
    const paid = (await (await a.request("/api/dashboard?tab=receivables")).json()) as DashboardResponse;
    expect(paid.variant).toBe("corvane-paid");
    expect(paid.results[1]!.headline).not.toBe(base.results[1]!.headline);
    switchDataset("base");
    const again = (await (await a.request("/api/dashboard?tab=receivables")).json()) as DashboardResponse;
    expect(again.results[1]!.headline).toBe(base.results[1]!.headline);
  });
});

describe("GET /api/review", () => {
  test("flattens every briefing issue, material first, with stable ids and known material issues", async () => {
    switchDataset("base");
    const a = await app();
    const r = (await (await a.request("/api/review")).json()) as ReviewResponse;
    expect(r.items.length).toBe(r.investigation.issues.length);
    expect(r.counts.material).toBe(Number(r.investigation.claims.find((c) => c.id === "b.material")!.value));
    const sev = r.items.map((i) => i.severity);
    expect(sev.indexOf("watch")).toBeGreaterThan(sev.lastIndexOf("material"));
    expect(new Set(r.items.map((i) => i.id)).size).toBe(r.items.length);
    const material = r.items.filter((i) => i.severity === "material");
    const find = (re: RegExp) => material.find((i) => re.test(i.text));
    const ln01 = find(/LN-01 maturity disagrees/);
    expect(ln01?.tool).toBe("debt_maturities");
    expect(ln01?.related.some((e) => e.kind === "loan" && e.id === "LN-01")).toBe(true);
    expect(ln01?.evidence.length).toBe(ln01?.evidenceIds.length);
    const dup = find(/Possible duplicate/);
    expect(dup?.tool).toBe("cost_anomalies");
    expect(dup?.related.some((e) => e.kind === "property" && e.id === "HOU-WCO")).toBe(true);
    expect(dup?.suggestedQuestion).toContain("Westchase Commerce Office");
    expect(find(/Unbilled escalation/)?.tool).toBe("reconcile_rent_roll_to_gl");
    expect(find(/Sterling Ascent Advisors/)?.tool).toBe("leasing_occupancy");
    for (const i of r.items) expect(i.suggestedQuestion.length).toBeGreaterThan(10);

    // Stable: a fresh app on the same data gives the same ids.
    const again = (await (await (await app()).request("/api/review")).json()) as ReviewResponse;
    expect(again.items.map((i) => i.id)).toEqual(r.items.map((i) => i.id));
  });

  test("switching the variant changes the inbox", async () => {
    switchDataset("base");
    const a = await app();
    const base = (await (await a.request("/api/review")).json()) as ReviewResponse;
    switchDataset("dallas-refi");
    const refi = (await (await a.request("/api/review")).json()) as ReviewResponse;
    switchDataset("base");
    expect(refi.variant).toBe("dallas-refi");
    expect(refi.items.map((i) => i.id)).not.toEqual(base.items.map((i) => i.id));
  });
});
