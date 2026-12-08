import type { InvestigationResult, Visual } from "@vera/investigation";
import { describe, expect, it } from "vitest";
import { renderFigures } from "./figures.js";
import { compactForModel, RunLedger } from "./ledger.js";
import { mergeLimitations, serverLimitations } from "./limitations.js";
import { looksCutOff, readReport, sourceTables, toInvestigationResult, validateReport } from "./report.js";

const ev = (id: string) => ({ id, system: "accounting" as const, recordType: "r", file: "f.csv", locator: id, excerpt: "", asOf: "2026-11-30", title: id });
const table: Visual = { type: "table", id: "v1", title: "Loans", columns: [{ key: "loan_id", label: "loan_id" }, { key: "balance", label: "balance" }], rows: [{ loan_id: "LN-01", balance: "48500000.00" }] };
function result(over: Partial<InvestigationResult & { data: unknown }> = {}): InvestigationResult & { data: unknown } {
  return {
    investigationId: "x",
    tool: "store_sql",
    interpreted: { question: "", entities: [], period: "", asOf: "2026-11-30" },
    headline: "h",
    spoken: "s",
    claims: [],
    calcs: [],
    evidence: [ev("acc:a#1"), ev("acc:a#2")],
    issues: [],
    visuals: [table],
    followUps: [],
    coverage: { state: "complete", note: "" },
    elapsedMs: 0,
    data: { rows: [{ loan_id: "LN-01", balance: "48500000.00", _evidence: "acc:a#1" }, { loan_id: "LN-02", balance: "31200000.00", _evidence: "acc:a#2" }] },
    ...over,
  };
}
function run(results: (InvestigationResult & { data?: unknown })[], args: Record<string, unknown>[] = []) {
  const ledger = new RunLedger("Which loans mature?");
  results.forEach((r, i) => {
    const callId = ledger.nextCallId();
    ledger.record({ callId, tool: r.tool, label: `read ${i + 1}`, args: args[i] ?? {}, ok: true, ms: 1, result: r });
    compactForModel(callId, r, undefined, ledger);
  });
  return ledger;
}
const base = (extra: Record<string, unknown> = {}) => ({
  headline: "Two loans",
  executiveSummary: "LN-01 owes $48,500,000.00.",
  spoken: "Two loans.",
  findings: [{ rank: 1, title: "LN-01", text: "Balance $48,500,000.00.", kind: "fact", evidence: [] }],
  coverage: { asOf: "2026-11-30", state: "complete", note: "All." },
  ...extra,
});

describe("limitations", () => {
  it("the server fills limitations from partial coverage, withheld rows and open periods; the model's come first", () => {
    const ledger = run([result({ coverage: { state: "partial", note: "3 rows withheld for this role." }, issues: [{ id: "f1", kind: "partial", severity: "watch", text: "period_open: 2026-11 is not closed", evidenceIds: [] }] })]);
    const server = serverLimitations(ledger, 1);
    expect(server.join("\n")).toMatch(/withheld/);
    expect(server.join("\n")).toMatch(/not closed/);
    expect(server.at(-1)).toMatch(/1 figure could not be traced/);
    expect(mergeLimitations(["Mine."], server, "2026-11-30")[0]).toBe("Mine.");
    expect(mergeLimitations([], [], "2026-11-30")).toHaveLength(1);
  });

  it("a report with no limitations comes out with some", () => {
    const ledger = run([result()]);
    const { report } = readReport(base());
    renderFigures(report, ledger.figures);
    const v = validateReport(report, ledger);
    const out = toInvestigationResult({ investigationId: "i", question: "q", report, validation: v, attempts: 1, ledger, model: "m", elapsedMs: 1 });
    expect(out.report!.confidence.limitations.length).toBeGreaterThan(0);
  });
});

describe("literal figures and methodology", () => {
  it("a literal that exactly matches a figure cites it; methodology may restate tool parameters; untraced numbers are still rejected", () => {
    const ledger = run([result()], [{ sql: "SELECT ... WHERE days_past_due >= 61 AND amount > 50000" }]);
    const { report } = readReport(base({ methodology: ["Counted 61+ day balances over $50,000."] }));
    expect(renderFigures(report, ledger.figures)).toEqual([]);
    expect(report.findings[0]!.evidence).toContain("acc:a#1");
    expect(validateReport(report, ledger).errors).toEqual([]);
    const bad = readReport(base({ methodology: ["Used a 73-day window."], executiveSummary: "Gap of $745,500.65." })).report;
    renderFigures(bad, ledger.figures);
    expect(validateReport(bad, ledger).errors.join("\n")).toMatch(/73[\s\S]*745,500\.65|745,500\.65[\s\S]*73/);
  });
});

describe("source tables", () => {
  it("attaches the table of the call the findings cite, once, and not an uncited one", () => {
    const ledger = run([result(), result({ evidence: [ev("acc:b#1")], visuals: [{ ...table, title: "Other" }], data: { rows: [{ x: "999.5", _evidence: "acc:b#1" }] } })]);
    const { report } = readReport(base());
    renderFigures(report, ledger.figures);
    expect(sourceTables(report, ledger, new Set())).toEqual(["t1:v1"]);
    expect(sourceTables(report, ledger, new Set(["t1:v1"]))).toEqual([]);
    const v = validateReport(report, ledger);
    const out = toInvestigationResult({ investigationId: "i", question: "q", report, validation: v, attempts: 1, ledger, model: "m", elapsedMs: 1 });
    expect(out.visuals.map((x) => x.title)).toEqual(["Loans"]);
  });
});

describe("bucket labels", () => {
  it("numbers in tool output keys (aging buckets) trace", () => {
    const ledger = run([result({ data: { rows: [{ tenant_id: "T-1", days_61_90: "1200.00", over_90: "5.00" }] } })]);
    const { report } = readReport(base({ executiveSummary: "Balances 61-90 and over 90 days.", findings: [{ rank: 1, title: "T-1", text: "Balance 61-90 days.", kind: "fact", evidence: ["acc:a#1"] }] }));
    renderFigures(report, ledger.figures);
    expect(validateReport(report, ledger).errors).toEqual([]);
  });
});

describe("completeness: also found, cleared, actions, cut-off text", () => {
  it("extra exceptions and cleared items become grouped issues with receipts; empty actions are filled per material finding", () => {
    const ledger = run([result()]);
    const { report } = readReport(
      base({
        findings: [{ rank: 1, title: "LN-01 balance", text: "Balance {F1|usd}.", kind: "fact", severity: "material", evidence: [] }],
        alsoFound: [{ title: "LN-02", text: "Balance {F2|usdm}.", severity: "watch" }],
        cleared: [{ title: "Duplicate charge", text: "Reversed in the ledger.", evidence: ["acc:a#2"] }],
      }),
    );
    expect(renderFigures(report, ledger.figures)).toEqual([]);
    const v = validateReport(report, ledger);
    expect(v.errors).toEqual([]);
    const out = toInvestigationResult({ investigationId: "i", question: "q", report, validation: v, attempts: 1, ledger, model: "m", elapsedMs: 1 });
    const also = out.issues.find((i) => i.group === "also-found")!;
    expect(also).toMatchObject({ severity: "watch", title: "LN-02", text: "LN-02: Balance $31.20M." });
    expect(also.evidenceIds).toContain("acc:a#2");
    expect(out.issues.find((i) => i.group === "cleared")).toMatchObject({ severity: "info", evidenceIds: ["acc:a#2"] });
    expect(out.report!.actions).toHaveLength(1);
    expect(out.report!.actions[0]!.text).toMatch(/LN-01 balance/);
  });

  it("sends back text that stops mid-sentence", () => {
    expect(looksCutOff("…and $89.77M paid. 61")).toBe(true);
    expect(looksCutOff("Separately, 50")).toBe(true);
    expect(looksCutOff("50")).toBe(true);
    expect(looksCutOff("DSCR is 1.27x.")).toBe(false);
    expect(looksCutOff("Two loans mature, totalling $3.2M")).toBe(false);
    const ledger = run([result()]);
    const { report } = readReport(base({ executiveSummary: "LN-01 owes $48,500,000.00. 61", findings: [{ rank: 1, title: "LN-01", text: "Separately, 50", kind: "fact", evidence: ["acc:a#1"] }] }));
    renderFigures(report, ledger.figures);
    const errors = validateReport(report, ledger).errors.join("\n");
    expect(errors).toMatch(/executiveSummary: the text stops mid-sentence/);
    expect(errors).toMatch(/finding 1: the text stops mid-sentence/);
  });
});
