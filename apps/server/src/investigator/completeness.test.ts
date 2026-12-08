import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { legacyLayout, V1_ROOT } from "../data-root.js";
import { getStore } from "../store/index.js";
import { investigatorTools, LEGACY_ENGINE_TOOLS } from "../tools/registry.js";
import { V2_RUNS } from "../tools/v2/index.js";
import type { VeraTool } from "../tools/registry.js";
import { EntityIndex, findingEntities } from "./entities.js";
import { mergeReportArgs } from "./runtime.js";
import { buildEntityIndex, catalogBrief } from "./store-context.js";

const index = buildEntityIndex(getStore(V1_ROOT));

describe("finding entities", () => {
  it("the index knows v1 properties, tenants, leases and loans with their names", () => {
    expect(index.get("DAL-TCO")?.label).toBe("Trinity Crossing Office Center (DAL-TCO)");
    expect(index.get("T-1001")?.kind).toBe("tenant");
    expect(index.get("L-DAL-TCO-001")?.implies).toEqual(["DAL-TCO", "T-1001"]);
    expect(index.get("LN-03")?.label).toMatch(/Sonoran|PHX-SGL/);
  });

  it("fills entities from names in the title and from cited records, keeping the model's own", () => {
    const got = findingEntities({
      index,
      given: [{ id: "Larimer Point Tower", label: "Larimer Point Tower", kind: "entity" }],
      text: "Trinity Crossing Office Center — strongest overlap\nCorvane Logistics Group, Inc. owes the most.",
      directEvidence: ["acc:rent_roll row 3\nlease L-HOU-BRP-001"],
      expandedEvidence: [],
    });
    const ids = got.map((e) => e.id);
    expect(ids).toEqual(expect.arrayContaining(["DEN-LPT", "DAL-TCO", "T-1001", "L-HOU-BRP-001", "HOU-BRP"]));
    expect(got.find((e) => e.id === "DAL-TCO")).toEqual({ id: "DAL-TCO", label: "Trinity Crossing Office Center (DAL-TCO)", kind: "property" });
  });

  it("does not list every property behind a portfolio total, nor match ordinary words", () => {
    const all = [...new Set(["DAL-TCO", "HOU-BRP", "PHX-SGL", "ATL-CRD", "DEN-LPT"])].join("\n");
    expect(findingEntities({ index, given: [], text: "Portfolio NOI fell.", directEvidence: [], expandedEvidence: [all] })).toEqual([]);
    expect(new EntityIndex([{ id: "X-1", label: "Plaza", kind: "property" }], [{ name: "Plaza", id: "X-1" }]).find("the plaza")).toEqual([]);
  });
});

describe("store context", () => {
  it("the catalog brief names views and columns compactly", () => {
    const brief = catalogBrief(getStore(V1_ROOT));
    expect(brief).toMatch(/- gl \[\d+\]: .*journal_id/);
    expect(brief).toMatch(/noi:/);
    expect(brief.length).toBeLessThan(20_000);
  });
});

describe("data root", () => {
  const tool = (name: string) => ({ name }) as VeraTool;
  const all = [tool("investigate"), tool("describe_capabilities"), tool("store_sql"), ...[...LEGACY_ENGINE_TOOLS].map(tool)];

  it("v1 layout keeps the legacy engine tools; a nested (v2-style) root hides them", () => {
    expect(legacyLayout(V1_ROOT)).toBe(true);
    expect(investigatorTools(all, V1_ROOT).map((t) => t.name)).toEqual(all.slice(1).map((t) => t.name));
    const v2 = mkdtempSync(join(tmpdir(), "vera-v2-"));
    mkdirSync(join(v2, "accounting/gl"), { recursive: true });
    writeFileSync(join(v2, "accounting/properties.csv"), "code,name\n");
    writeFileSync(join(v2, "accounting/gl/gl_detail_2026-11.csv"), "x\n");
    expect(legacyLayout(v2)).toBe(false);
    // Legacy tools with a store implementation (withV2) stay; the rest are hidden.
    expect(investigatorTools(all, v2).map((t) => t.name)).toEqual(["describe_capabilities", "store_sql", ...[...LEGACY_ENGINE_TOOLS].filter((n) => n in V2_RUNS)]);
    expect(investigatorTools(all, v2).map((t) => t.name)).not.toContain("portfolio_risks");
    expect(investigatorTools(all, v2).map((t) => t.name)).toContain("receivables_aging");
    expect(LEGACY_ENGINE_TOOLS.has("receivables_aging")).toBe(true);
  });
});

describe("report corrections", () => {
  it("merge only the corrected fields and findings by rank", () => {
    const first = { headline: "H", spoken: "S 1.2", findings: [{ rank: 1, title: "A", text: "a" }, { rank: 2, title: "B", text: "b" }, { rank: 3, title: "C", text: "c" }] };
    const merged = mergeReportArgs(first, { spoken: "S", findings: [{ rank: 2, text: "b fixed" }, { rank: 3, remove: true }] });
    expect(merged.headline).toBe("H");
    expect(merged.spoken).toBe("S");
    expect(merged.findings).toEqual([{ rank: 1, title: "A", text: "a" }, { rank: 2, title: "B", text: "b fixed" }]);
    expect(mergeReportArgs(undefined, first)).toBe(first);
  });
});
