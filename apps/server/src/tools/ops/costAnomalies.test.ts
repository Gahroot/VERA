import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { switchDataset } from "../../engine/dataset.js";
import { costAnomalies } from "./costAnomalies.js";
import { cents, checkResult, RAW, raw, runTool, toUsd } from "./testkit.js";

const gl2026 = readdirSync(`${RAW}/accounting`).filter((f) => /^gl_detail_2026-\d\d\.csv$/.test(f)).flatMap((f) => raw(`accounting/${f}`));
const opex = new Set(raw("accounting/chart_of_accounts.csv").filter((a) => a.category === "Operating Expense").map((a) => a.account));

describe("cost_anomalies (base)", () => {
  it("finds the capital roof invoice in CAM opex with its CAM impact, and the duplicate posting", async () => {
    switchDataset("base");
    const { result } = await runTool(costAnomalies, {});
    checkResult(result);

    // Capital work booked to opex, found independently from the raw GL.
    const capital = gl2026.filter((r) => opex.has(r.account!) && /\bcapital\b/i.test(r.description!));
    expect(capital).toHaveLength(1);
    const roof = capital[0]!;
    const capClaim = result.claims.find((c) => c.text.includes(roof.reference!) && /booked on/.test(c.text))!;
    expect(capClaim.value).toBe(toUsd(cents(roof.debit)));
    expect(result.issues.some((i) => /misclassification/i.test(i.text) && i.text.includes(roof.reference!))).toBe(true);

    // CAM impact: amount × leased SF ÷ GLA from the property register (the CAM document's shares use the same base).
    const rsf = BigInt(raw("accounting/properties.csv").find((p) => p.code === roof.property)!.rsf!);
    const camClaim = result.claims.find((c) => /charges tenants/.test(c.text))!;
    const leased = BigInt(/\(([\d,]+) of/.exec(camClaim.text)![1]!.replace(/,/g, ""));
    expect(leased).toBeLessThanOrEqual(rsf);
    expect(camClaim.value).toBe(toUsd((cents(roof.debit) * leased) / rsf));

    // Duplicate: same vendor + reference in two journals on an expense account.
    const groups = new Map<string, Set<string>>();
    for (const r of gl2026.filter((x) => opex.has(x.account!) && x.reference)) groups.set(`${r.vendor_tenant}|${r.reference}`, (groups.get(`${r.vendor_tenant}|${r.reference}`) ?? new Set()).add(r.journal_id!));
    const dups = [...groups].filter(([, j]) => j.size > 1);
    expect(dups).toHaveLength(1);
    const [key] = dups[0]!;
    const ref = key.split("|")[1]!;
    const lines = gl2026.filter((r) => r.reference === ref && opex.has(r.account!));
    const dupClaim = result.claims.find((c) => c.text.includes(ref) && /likely duplicate/.test(c.text))!;
    expect(dupClaim.value).toBe(toUsd(cents(lines[1]!.debit)));

    expect(result.visuals.map((v) => v.type)).toEqual(expect.arrayContaining(["heatmap", "bars", "trend", "table", "diagram", "explainer"]));
    const diagram = result.visuals.find((v) => v.type === "diagram");
    expect(diagram?.type === "diagram" && diagram.mermaid.startsWith("flowchart")).toBe(true);
  });

  it("a single property without anomalies reports none", async () => {
    switchDataset("base");
    const { result } = await runTool(costAnomalies, { property: "ATL-CRD" });
    checkResult(result);
    expect(result.issues.filter((i) => i.kind === "conflict")).toHaveLength(0);
  });
});
