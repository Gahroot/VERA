import { describe, expect, test } from "vitest";
import { activeDataset } from "../../engine/dataset.js";
import { trackerProperties } from "../../engine/related.js";
import { portfolioRisks } from "./portfolioRisks.js";

const ctx = { investigationId: "t", emitStep: () => {} };

describe("portfolio_risks", () => {
  test("ranks every flagged finding, never pads, and owners come from the tracker property list", async () => {
    const r = await portfolioRisks.run({ limit: 50 }, ctx);
    const total = Number(r.claims.find((c) => c.id === "r.total")!.value);
    const table = r.visuals.find((v) => v.type === "table")!;
    if (table.type !== "table") throw new Error("table");
    expect(table.rows.length).toBe(total);
    expect(r.issues.some((i) => i.id === "r.fewer")).toBe(total < 50);
    // material first
    const sev = table.rows.map((row) => row.severity);
    expect(sev.indexOf("Watch") === -1 || sev.lastIndexOf("Material") < sev.indexOf("Watch")).toBe(true);
    // every owner shown matches the tracker row of that property
    const props = trackerProperties(activeDataset());
    for (const row of table.rows) {
      if (row.property === "Portfolio-wide") continue;
      const names = String(row.property).replace(/ \(via .*\)$/, "").split(", ");
      const ams = names.map((n) => props.find((p) => p.name === n)!.assetManager);
      expect(String(row.am).split(", ").sort()).toEqual([...new Set(ams)].sort());
    }
    // ownership claims cite the tracker
    const own = r.claims.filter((c) => c.id.startsWith("own."));
    expect(own.length).toBeGreaterThan(0);
    for (const c of own) expect(r.evidence.find((e) => e.id === c.evidenceIds[0])!.system).toBe("tracker");
    for (const n of r.spoken.match(/\d+/g) ?? []) expect(r.claims.some((c) => c.value === n)).toBe(true);
  });

  test("limit and asset-manager filter", async () => {
    const all = await portfolioRisks.run({ limit: 50 }, ctx);
    const top5 = await portfolioRisks.run({ limit: 5 }, ctx);
    const t5 = top5.visuals.find((v) => v.type === "table")!;
    if (t5.type !== "table") throw new Error("table");
    expect(t5.rows.length).toBe(5);
    const am = trackerProperties(activeDataset())[0]!.assetManager;
    const mine = await portfolioRisks.run({ limit: 50, assetManager: am.split(" ")[0] }, ctx);
    const tm = mine.visuals.find((v) => v.type === "table")!;
    if (tm.type !== "table") throw new Error("table");
    expect(tm.rows.every((row) => String(row.am).includes(am))).toBe(true);
    expect(tm.rows.length).toBeLessThan(Number(all.claims.find((c) => c.id === "r.total")!.value));
  });
});
