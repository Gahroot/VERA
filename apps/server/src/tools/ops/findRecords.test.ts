import { describe, expect, it } from "vitest";
import { switchDataset } from "../../engine/dataset.js";
import { findRecords } from "./findRecords.js";
import { checkResult, raw, runTool } from "./testkit.js";

describe("find_records (base)", () => {
  it("finds an invoice reference across payables, the GL and documents, as evidence only", async () => {
    switchDataset("base");
    const ref = raw("accounting/payables_open_2026-11-30.csv").find((r) => /capital/i.test(r.description!) && r.account!.startsWith("5"))!.invoice_no!;
    const { result } = await runTool(findRecords, { query: ref });
    checkResult(result);
    const systems = new Set(result.evidence.map((e) => e.system));
    expect(systems.has("accounting") && systems.has("documents")).toBe(true);
    expect(result.evidence.filter((e) => e.system === "accounting").every((e) => e.excerpt.includes(ref))).toBe(true);
    expect(result.calcs).toHaveLength(0);
  });

  it("finds a guaranty clause by keyword and respects the system filter", async () => {
    switchDataset("base");
    const { result } = await runTool(findRecords, { query: "guaranty", system: "documents" });
    checkResult(result);
    expect(result.evidence.length).toBeGreaterThan(0);
    expect(result.evidence.every((e) => e.system === "documents")).toBe(true);
    expect(result.visuals.some((v) => v.type === "document")).toBe(true);
  });

  it("says not found, never invents", async () => {
    switchDataset("base");
    const { result } = await runTool(findRecords, { query: "zqxv flumbrage" });
    checkResult(result);
    expect(result.evidence).toHaveLength(0);
    expect(result.issues.some((i) => i.kind === "missing")).toBe(true);
  });
});
