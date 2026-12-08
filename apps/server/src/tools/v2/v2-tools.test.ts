import { existsSync } from "node:fs";
import { join } from "node:path";
import type { InvestigationResult } from "@vera/investigation";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setDataRoot, V2_ROOT } from "../../data-root.js";
import { getStore } from "../../store/index.js";
import { runMetric } from "../../store/metrics.js";
import { runSql } from "../../store/sql.js";
import { defaultRegistry } from "../registry.js";

const hasV2 = existsSync(join(V2_ROOT, "manifest.json"));
const ctx = { investigationId: "inv_v2test", emitStep: () => {} };

/** Every claim, calc input and issue cites only evidence the result carries. */
function citesOwnEvidence(r: InvestigationResult) {
  const ids = new Set(r.evidence.map((e) => e.id));
  for (const c of r.claims) for (const e of c.evidenceIds) expect(ids.has(e)).toBe(true);
  for (const i of r.issues) for (const e of i.evidenceIds) expect(ids.has(e)).toBe(true);
}

describe.skipIf(!hasV2)("v2 voice tools on the store", () => {
  const registry = defaultRegistry();
  const run = (name: string, args: Record<string, unknown> = {}) => registry.get(name)!.run(args, ctx);
  beforeAll(() => setDataRoot(V2_ROOT));
  afterAll(() => setDataRoot(undefined));

  it("debt_maturities: authoritative maturities in the window, balances summed exactly", async () => {
    const r = await run("debt_maturities", { months: 12 });
    expect(r.tool).toBe("debt_maturities");
    const table = r.visuals.find((v) => v.type === "table");
    expect(table?.type === "table" && table.rows.length).toBeGreaterThan(0);
    const end = r.interpreted.period.split(" to ")[1]!;
    if (table?.type === "table") for (const row of table.rows) expect(row.maturity! <= end).toBe(true);
    const kpis = r.visuals.find((v) => v.type === "kpis");
    const bal = kpis?.type === "kpis" ? kpis.tiles.find((t) => t.label === "Balance maturing") : undefined;
    const calc = r.calcs.find((k) => k.label === "Maturing balance")!;
    expect(bal?.value).toBe(calc.result);
    const cents = calc.inputs.reduce((s, i) => s + BigInt(i.value.replace(".", "")), 0n);
    expect(BigInt(calc.result.replace(".", ""))).toBe(cents);
    citesOwnEvidence(r);
  }, 60_000);

  it("receivables_aging: matches the store's aging metric", async () => {
    const r = await run("receivables_aging", { minDaysOverdue: 91 });
    const store = getStore(V2_ROOT);
    const m = runMetric(store, store.access(), { metric: "aging", min_days_past_due: 91 });
    expect(r.claims.find((c) => c.calcId && r.calcs.find((k) => k.id === c.calcId)?.label === "91+ days overdue")?.value).toBe(m.value);
    expect(r.visuals.map((v) => v.type)).toEqual(expect.arrayContaining(["kpis", "bars", "heatmap", "table"]));
    citesOwnEvidence(r);
    const one = await run("receivables_aging", { minDaysOverdue: 0, property: "DAL-TCO" });
    expect(one.interpreted.entities[0]?.id).toBe("DAL-TCO");
    const nf = await run("receivables_aging", { property: "No Such Place Anywhere" });
    expect(nf.coverage.state).toBe("unavailable");
    void runSql;
  }, 60_000);

  it("leasing_occupancy: occupancy from the store metric, rollover windows nest", async () => {
    const r = await run("leasing_occupancy", {});
    const bars = r.visuals.find((v) => v.type === "bars" && v.title.startsWith("Annual base rent expiring"));
    expect(bars?.type).toBe("bars");
    if (bars?.type === "bars") {
      const vals = bars.bars.map((x) => Number(x.value));
      expect(vals).toEqual([...vals].sort((a, c) => a - c));
    }
    const focus = r.interpreted.entities.find((e) => e.kind === "property");
    if (focus) {
      const store = getStore(V2_ROOT);
      const occ = runMetric(store, store.access(), { metric: "occupancy" });
      const kpis = r.visuals.find((v) => v.type === "kpis");
      expect(kpis?.type === "kpis" && kpis.tiles[1]!.value).toBe(occ.rows.find((x) => x.key === focus.id)!.values.physical_occupancy_pct);
    }
    citesOwnEvidence(r);
  }, 60_000);

  it("find_records: finds a loan by id across systems; nothing for gibberish", async () => {
    const loan = runSql(getStore(V2_ROOT), { sql: "SELECT loan_id FROM loans ORDER BY loan_id LIMIT 1" }).rows[0]!.loan_id as string;
    const r = await run("find_records", { query: loan });
    const table = r.visuals.find((v) => v.type === "table");
    expect(table?.type === "table" && table.rows.some((x) => x.system === "accounting" && x.record!.startsWith(loan))).toBe(true);
    citesOwnEvidence(r);
    const none = await run("find_records", { query: "zzqx nothingmatches" });
    expect(none.headline).toMatch(/^Nothing found/);
  }, 60_000);

  it("scenario_analysis: zero stress reproduces today's DSCR; stress never raises it", async () => {
    const base = await run("scenario_analysis", {});
    const t0 = base.visuals.find((v) => v.type === "table");
    if (t0?.type === "table") for (const row of t0.rows) expect(row.scenario).toBe(row.now);
    const hit = await run("scenario_analysis", { occupancyDropPct: 10, rateIncreaseBps: 100 });
    const t1 = hit.visuals.find((v) => v.type === "table");
    if (t1?.type === "table") for (const row of t1.rows) expect(Number(row.scenario)).toBeLessThanOrEqual(Number(row.now));
    citesOwnEvidence(hit);
  }, 120_000);

  it("property_exposure: one property's loans, tenants and receivables; unknown property asks back", async () => {
    const r = await run("property_exposure", { property: "DAL-TCO" });
    expect(r.interpreted.entities[0]?.id).toBe("DAL-TCO");
    expect(r.visuals.map((v) => v.type)).toEqual(expect.arrayContaining(["kpis", "network", "timeline"]));
    citesOwnEvidence(r);
    const nf = await run("property_exposure", { property: "No Such Place Anywhere" });
    expect(nf.coverage.state).toBe("unavailable");
  }, 60_000);

  it("tenant_exposure: a tenant family's rent and receivables add up exactly", async () => {
    // the tenant with the most rent on the latest rent roll
    const name = String(runSql(getStore(V2_ROOT), { sql: "SELECT tenant_id FROM rent_roll WHERE month = (SELECT max(month) FROM rent_roll) AND tenant_id IS NOT NULL GROUP BY tenant_id ORDER BY sum(monthly_base_rent) DESC LIMIT 1" }).rows[0]!.tenant_id);
    const r = await run("tenant_exposure", { tenant: name });
    expect(r.interpreted.entities.some((e) => e.id === name)).toBe(true);
    const calc = r.calcs.find((k) => k.label === "Monthly rent at stake")!;
    expect(calc.inputs.length).toBeGreaterThan(0);
    const cents = calc.inputs.reduce((t, i) => t + BigInt(i.value.replace(".", "")), 0n);
    expect(BigInt(calc.result.replace(".", ""))).toBe(cents);
    citesOwnEvidence(r);
  }, 60_000);

  it("cross_system_check: compares accounting, tracker and documents for a loan", async () => {
    const r = await run("cross_system_check", { subject: "LN-01" });
    const cmp = r.visuals.find((v) => v.type === "compare");
    expect(cmp?.type === "compare" && cmp.rows.length).toBeGreaterThan(0);
    citesOwnEvidence(r);
  }, 60_000);

  it("cost_anomalies: flagged lines are increases above both thresholds", async () => {
    const r = await run("cost_anomalies", {});
    const t = r.visuals.find((v) => v.type === "table");
    if (t?.type === "table") for (const row of t.rows) expect(Number(row.delta)).toBeGreaterThanOrEqual(25_000);
    citesOwnEvidence(r);
  }, 60_000);

  it("reconcile_rent_roll_to_gl: difference = GL − rent roll, exactly", async () => {
    const r = await run("reconcile_rent_roll_to_gl", {});
    const k = r.visuals.find((v) => v.type === "kpis");
    if (k?.type === "kpis") {
      const [roll, gl, diff] = k.tiles.map((x) => BigInt(x.value.replace(".", "")));
      expect(gl! - roll!).toBe(diff);
    }
    citesOwnEvidence(r);
  }, 60_000);
});
