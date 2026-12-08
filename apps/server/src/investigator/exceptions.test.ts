import type { InvestigationResult } from "@vera/investigation";
import { describe, expect, it } from "vitest";
import { EntityIndex } from "./entities.js";
import { formatFigure } from "./figures.js";
import { addUncitedExceptions, numeralizeCounts, screenExceptions } from "./exceptions.js";
import { RunLedger } from "./ledger.js";
import { readReport } from "./report.js";
import { roleProblem } from "./runtime.js";

const ev = (id: string) => ({ id, system: "accounting" as const, recordType: "r", file: "f.csv", locator: id, excerpt: "", asOf: "2026-11-30", title: id });
const res = (tool: string, data: unknown, over: Partial<InvestigationResult> = {}): InvestigationResult =>
  ({ investigationId: "x", tool, interpreted: { question: "", entities: [], period: "", asOf: "" }, headline: "", spoken: "", claims: [], calcs: [], evidence: [ev("acc:a#1"), ev("acc:a#2"), ev("acc:a#3")], issues: [], visuals: [], followUps: [], coverage: { state: "complete", note: "" }, elapsedMs: 0, data, ...over }) as InvestigationResult;

function ledgerWith(...results: InvestigationResult[]) {
  const ledger = new RunLedger("q");
  for (const r of results) ledger.record({ callId: ledger.nextCallId(), tool: r.tool, label: r.tool, args: {}, ok: true, ms: 1, result: r });
  return ledger;
}

const forensics = res("store_forensics", {
  screen: "billing_vs_lease",
  rows: [
    { rank: 1, property_code: "DAL-TCO", kind: "unbilled_escalation", key: "L-DAL-TCO-001", amount: "42000.00", evidenceIds: ["acc:a#1"] },
    { rank: 2, property_code: "HOU-BRP", kind: "missed_burn_off", key: "L-HOU-BRP-002", amount: "9000.00", evidenceIds: ["acc:a#2"] },
  ],
});
const covenants = res("store_metric", {
  metric: "covenant_test",
  rows: [
    { key: "summary", values: { loans_tested: "3" }, flags: [], evidenceIds: [] },
    { key: "LN-02 dscr", values: { loan_id: "LN-02", covenant: "dscr", value: "1.05", threshold: "1.20", cushion_pct: "-12.50", status: "breach" }, flags: [], evidenceIds: ["acc:a#3"] },
    { key: "LN-03 dscr", values: { loan_id: "LN-03", covenant: "dscr", value: "1.60", threshold: "1.20", status: "pass" }, flags: [], evidenceIds: [] },
  ],
});

describe("no silent drops", () => {
  it("collects flagged rows from the screens called, material first", () => {
    const xs = screenExceptions(ledgerWith(forensics, covenants));
    expect(xs.map((x) => x.key)).toEqual(["LN-02", "L-DAL-TCO-001", "L-HOU-BRP-002"]);
    expect(xs[0]!.severity).toBe("material");
    expect(xs[1]!.text).toMatch(/unbilled escalation at DAL-TCO: \$42,000/);
  });

  it("adds uncited in-scope exceptions to alsoFound with receipts, skipping those the report names or cleared", () => {
    const ledger = ledgerWith(forensics, covenants);
    const { report } = readReport({ headline: "h", executiveSummary: "LN-02 breaches its DSCR covenant.", spoken: "s", findings: [{ title: "LN-02 DSCR breach", text: "x", kind: "fact", evidence: ["acc:a#3"] }], coverage: {}, cleared: [{ title: "L-HOU-BRP-002", text: "Burn-off billed later." }] });
    const added = addUncitedExceptions(report, ledger, "What is wrong across the portfolio?");
    expect(added.map((x) => x.key)).toEqual(["L-DAL-TCO-001"]);
    expect(report.alsoFound).toEqual([expect.objectContaining({ title: "L-DAL-TCO-001 (billing vs lease)", severity: "watch", evidence: ["acc:a#1"] })]);
  });

  it("matches ids as whole tokens and dedupes one item per entity and topic", () => {
    const ledger = ledgerWith(covenants, covenants);
    const { report } = readReport({ headline: "h", executiveSummary: "LN-20 and LN-021 are fine.", spoken: "s", findings: [], coverage: {} });
    expect(addUncitedExceptions(report, ledger, "q").map((x) => x.key)).toEqual(["LN-02"]);
  });

  it("keeps to the question's scope when it names entities, and caps", () => {
    const index = new EntityIndex([{ id: "HOU-BRP", kind: "property", label: "Bayou" }, { id: "L-HOU-BRP-002", kind: "lease", label: "L", implies: ["HOU-BRP"] }, { id: "L-DAL-TCO-001", kind: "lease", label: "L", implies: ["DAL-TCO"] }]);
    const { report } = readReport({ headline: "h", executiveSummary: "s", spoken: "s", findings: [], coverage: {} });
    expect(addUncitedExceptions(report, ledgerWith(forensics), "Billing problems at HOU-BRP?", index).map((x) => x.key)).toEqual(["L-HOU-BRP-002"]);
    const { report: r2 } = readReport({ headline: "h", executiveSummary: "s", spoken: "s", findings: [], coverage: {} });
    expect(addUncitedExceptions(r2, ledgerWith(forensics, covenants), "q", undefined, 1)).toHaveLength(1);
  });
});

describe("counts as numerals", () => {
  it("writes set sizes as numbers and leaves idioms alone", () => {
    expect(numeralizeCounts("Eleven projects have invoiced above approval; four transfers and one unresolved transfer remain.")).toBe("11 projects have invoiced above approval; 4 transfers and 1 unresolved transfer remain.");
    expect(numeralizeCounts("Twenty-two loans, three of the loans")).toBe("22 loans, 3 of the loans");
    expect(numeralizeCounts("one of the largest; a one-off charge; no one knows; two-thirds of rent")).toBe("one of the largest; a one-off charge; no one knows; two-thirds of rent");
  });
  it("basis points from percentage points or fractions", () => {
    expect(formatFigure({ value: "0.35" }, "bps")).toBe("35 bps");
    expect(formatFigure({ value: "0.0125" }, "bps_ratio")).toBe("125 bps");
  });
});

describe("roles", () => {
  it("refuses a nameless or unknown asset-manager role, listing the managers", () => {
    expect(roleProblem("asset_manager", ["Ana Ruiz", "Ben Cole"])).toMatch(/names no asset manager[\s\S]*Ana Ruiz, Ben Cole/);
    expect(roleProblem("asset_manager:Zed", ["Ana Ruiz"])).toMatch(/isn't in the tracker/);
    expect(roleProblem("asset_manager:ana ruiz", ["Ana Ruiz"])).toBeUndefined();
    expect(roleProblem("executive", [])).toBeUndefined();
  });
});

describe("topics and cleared items", () => {
  it("maps question topics to sweep categories; broad questions and follow-ups get all", async () => {
    const { questionCategories } = await import("./topics.js");
    expect([...questionCategories("Which tenants are being under-billed against their leases?")!]).toEqual(expect.arrayContaining(["billing_vs_lease", "unapplied_cash"]));
    expect(questionCategories("Which loans are close to their covenants?")!.has("covenant")).toBe(true);
    expect(questionCategories("Which loans are close to their covenants?")!.has("billing_vs_lease")).toBe(false);
    expect(questionCategories("Prepare the board risk pack")).toBeNull();
    expect(questionCategories("And for Dallas?", { followUp: true })).toBeNull();
  });

  it("only the question's categories come from the sweep", () => {
    const sweep = res("store_sweep", {}, {
      issues: [
        { id: "x1", kind: "anomaly", severity: "material", text: "#1 [covenant] LN-02 dscr 0.94 vs 1.20 (breach).", evidenceIds: ["acc:a#1"] },
        { id: "x2", kind: "anomaly", severity: "watch", text: "#2 [duplicates] Invoice INV-77 at DAL-TCO billed twice.", evidenceIds: ["acc:a#2"] },
      ],
    });
    const { report } = readReport({ headline: "h", executiveSummary: "s", spoken: "s", findings: [], coverage: {} });
    expect(addUncitedExceptions(report, ledgerWith(sweep), "q", undefined, 15, new Set(["covenant"])).map((x) => x.key)).toEqual(["LN-02"]);
  });

  it("moves cleared, look-alike and suspected-only items to cleared", async () => {
    const { moveClearedItems } = await import("./exceptions.js");
    const { report } = readReport({
      headline: "h", executiveSummary: "s", spoken: "s", coverage: {},
      findings: [{ title: "LN-02 breach", text: "DSCR below covenant.", kind: "fact", evidence: ["e"] }, { title: "Possible affiliate", text: "Acme Ltd is a look-alike name; suspected only.", kind: "fact", evidence: ["e"] }],
      issues: [{ kind: "anomaly", severity: "watch", text: "J-1 accrual was a routine accrual reversal." }],
    });
    expect(moveClearedItems(report)).toBe(2);
    expect(report.findings.map((f) => f.title)).toEqual(["LN-02 breach"]);
    expect(report.cleared).toHaveLength(2);
    expect(report.issues).toEqual([]);
  });
});

describe("topic table", () => {
  it("names only real sweep categories", async () => {
    const { TOPIC_CATEGORIES } = await import("./topics.js");
    const { SWEEP_CATEGORIES } = await import("../store/sweep.js");
    const known = new Set<string>(SWEEP_CATEGORIES);
    expect(TOPIC_CATEGORIES.flatMap((t) => t.categories).filter((c) => !known.has(c))).toEqual([]);
  });
});
