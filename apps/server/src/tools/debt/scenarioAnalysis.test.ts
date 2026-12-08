import { afterAll, describe, expect, it } from "vitest";
import { loadDataset, switchDataset } from "../../engine/dataset.js";
import { runScenarioAnalysis } from "./scenarioAnalysis.js";
import { assertResultShape, cents, ctx, div, months12, t12 } from "./testkit.js";

const base = loadDataset("base");
const loan = base.boards.get("loan_master")!.items.find((i) => /float/i.test(i.values["Rate Type"]!) && !i.values.Collateral!.includes(","))!;
const code = loan.values.Collateral!;

function rentAndRec(props: string[]) {
  const ms = new Set(months12("2026-11"));
  return base.tables.get("income_statement_monthly")!.rows.filter((r) => props.includes(String(r.property)) && ms.has(String(r.month)) && r.category === "Revenue" && /rent|recover/i.test(String(r.account_name))).reduce((a, r) => a + cents(r.amount), 0n);
}

describe("scenario_analysis", () => {
  afterAll(() => void switchDataset("base"));

  it("occupancy drop and rate rise on a floating loan reproduce from raw rows", async () => {
    const r = await runScenarioAnalysis({ occupancyDropPct: 10, rateIncreaseBps: 200, property: code }, ctx(), base);
    const { noi, interest } = t12(base, [code], "2026-11");
    const lost = (rentAndRec([code]) * 10n + 50n) / 100n;
    const bal = base.tables.get("balance_sheet_2026-11")!.rows.filter((b) => b.loan_ref === loan.name).reduce((a, b) => a + cents(b.amount), 0n);
    const added = (bal * 200n + 5000n) / 10000n;
    const est = r.claims.find((c) => c.kind === "estimate" && c.text.startsWith(`ESTIMATE: ${loan.name} DSCR`))!;
    expect(est.value).toBe(div(noi - lost, interest + added));
    const sc = r.visuals.find((v) => v.type === "scenario");
    expect(sc?.type === "scenario" && sc.scenarioTool === "scenario_analysis" && sc.baseArgs?.property === code).toBe(true);
    expect(r.claims.filter((c) => c.kind === "assumption").length).toBeGreaterThanOrEqual(2);
    assertResultShape(r, expect);
    expect(r.visuals.map((v) => v.type)).toEqual(expect.arrayContaining(["scenario", "bars", "heatmap"]));
  });

  it("zero stress equals today's DSCR; a larger stress gives a lower DSCR; fixed loans not refinancing ignore rates", async () => {
    const zero = await runScenarioAnalysis({ property: code }, ctx(), base);
    const now = zero.claims.find((c) => c.text.startsWith(`${loan.name} DSCR: T12`))!.value;
    expect(zero.claims.find((c) => c.kind === "estimate" && c.text.startsWith(`ESTIMATE: ${loan.name}`))!.value).toBe(now);
    const all = await runScenarioAnalysis({ rateIncreaseBps: 300 }, ctx(), base);
    const fixedLong = base.boards.get("loan_master")!.items.find((i) => /fixed/i.test(i.values["Rate Type"]!) && i.values.Maturity! > "2028-01-01")!;
    const fNow = all.claims.find((c) => c.text.startsWith(`${fixedLong.name} DSCR: T12`))!.value;
    expect(all.claims.find((c) => c.kind === "estimate" && c.text.startsWith(`ESTIMATE: ${fixedLong.name}`))!.value).toBe(fNow);
    const est = (x: typeof all) => Number(x.claims.find((c) => c.kind === "estimate" && c.text.startsWith(`ESTIMATE: ${loan.name}`))!.value);
    expect(est(all)).toBeLessThan(Number(now));
  });

  it("dallas-refi lowers the stressed DSCR for the Dallas loan", async () => {
    const dallas = String(base.tables.get("properties")!.rows.find((p) => p.city === "Dallas")!.code);
    const a = await runScenarioAnalysis({ occupancyDropPct: 5, property: dallas }, ctx(), base);
    const b = await runScenarioAnalysis({ occupancyDropPct: 5, property: dallas }, ctx(), switchDataset("dallas-refi"));
    const v = (x: typeof a) => Number(x.claims.find((c) => c.kind === "estimate" && c.text.startsWith("ESTIMATE:") && c.unit === "ratio")!.value);
    expect(v(b)).toBeLessThan(v(a));
  });
});
