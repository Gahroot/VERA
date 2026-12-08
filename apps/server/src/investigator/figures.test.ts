import type { InvestigationResult } from "@vera/investigation";
import { describe, expect, it } from "vitest";
import { figureIndex, formatFigure, literalFigures, renderFigures, runCalc } from "./figures.js";
import { compactForModel, RunLedger } from "./ledger.js";
import { readReport, validateReport } from "./report.js";

const ev = (id: string) => ({ id, system: "accounting" as const, recordType: "r", file: "f.csv", locator: id, excerpt: "", asOf: "2026-11-30", title: id });
function toolResult(): InvestigationResult & { data: unknown } {
  return {
    investigationId: "x",
    tool: "store_sql",
    interpreted: { question: "", entities: [], period: "", asOf: "2026-11-30" },
    headline: "h",
    spoken: "s",
    claims: [{ id: "c1", kind: "computed", text: "Total balance", value: "79700000.00", unit: "USD", evidenceIds: ["acc:a#1"] }],
    calcs: [],
    evidence: [ev("acc:a#1"), ev("acc:a#2"), ev("acc:a#3")],
    issues: [],
    visuals: [],
    followUps: [],
    coverage: { state: "complete", note: "" },
    elapsedMs: 0,
    data: { rows: [{ loan_id: "LN-01", balance: "48500000.00", months: 12, _evidence: "acc:a#2" }, { loan_id: "LN-02", balance: 31200000, _evidence: "acc:a#3" }] },
  };
}

function setup() {
  const ledger = new RunLedger("Which loans?");
  const callId = ledger.nextCallId();
  const result = toolResult();
  ledger.record({ callId, tool: "store_sql", label: "sql", args: {}, ok: true, ms: 1, result });
  const shown = JSON.parse(compactForModel(callId, result, undefined, ledger));
  return { ledger, shown };
}

describe("figure ids", () => {
  it("tags claim values and numeric cells with ids carrying their receipts; small counts stay literal", () => {
    const { ledger, shown } = setup();
    expect(shown.claims[0].fig).toBe("F1");
    expect(shown.data.rows[0]).toEqual({ loan_id: "LN-01", balance: "F2=48500000.00", months: 12, _evidence: "acc:a#2" });
    expect(shown.data.rows[1].balance).toBe("F3=31200000");
    expect(ledger.figures.get("F1")).toMatchObject({ receipt: "t1:c1", unit: "USD" });
    expect(ledger.figures.get("F2")).toMatchObject({ value: "48500000.00", evidenceIds: ["acc:a#2"], label: "LN-01 balance (store_sql)" });
  });

  it("formats exactly", () => {
    const f = (value: string, fmt?: string, unit?: "USD" | "pct" | "ratio") => formatFigure({ value, unit }, fmt);
    expect(f("48500000.00", undefined, "USD")).toBe("$48,500,000.00");
    expect(f("48500000", "usdm")).toBe("$48.50M");
    expect(f("-1234.567", "usd0")).toBe("-$1,235");
    expect(f("0.3961", "pct_ratio")).toBe("39.6%");
    expect(f("1.2644", "x")).toBe("1.26x");
    expect(f("152345.5", "usdk")).toBe("$152K");
  });

  it("calc derives exact figures with a CalcTrace, and the report renders and validates them", () => {
    const { ledger } = setup();
    const r = runCalc({ op: "difference", figures: ["F2", "F3"], label: "LN-01 over LN-02" }, ledger.figures, ledger.evidence, "x");
    expect(r.claims[0]!.value).toBe("17300000");
    expect(r.calcs[0]!.formula).toBe("F2 − F3");
    expect(r.calcs[0]!.inputs[0]!.evidenceIds).toEqual(["acc:a#2"]);
    const callId = ledger.nextCallId();
    ledger.record({ callId, tool: "calc", label: "calc", args: {}, ok: true, ms: 0, result: r });
    const shown = JSON.parse(compactForModel(callId, r, undefined, ledger));
    const diff = shown.claims[0].fig as string;
    expect(runCalc({ op: "share", figures: ["F2", "F1"], label: "LN-01 share" }, ledger.figures, ledger.evidence, "x").claims[0]!.value).toBe("60.85");
    expect(() => runCalc({ op: "ratio", figures: ["F2"], label: "x" }, ledger.figures, ledger.evidence, "x")).toThrow(/exactly two/);
    expect(() => runCalc({ op: "sum", figures: ["F99"], label: "x" }, ledger.figures, ledger.evidence, "x")).toThrow(/F99/);
    // A stated constant (monthly × 12) and a lag in days between dates from tool outputs.
    expect(runCalc({ op: "product", figures: ["F2", "12"], label: "annualized" }, ledger.figures, ledger.evidence, "x").calcs[0]!.inputs[1]!.label).toBe("constant 12");
    expect(() => runCalc({ op: "product", figures: ["12", "3"], label: "x" }, ledger.figures, ledger.evidence, "x")).toThrow(/figure id/);
    const known = new Map([["2026-01-15", ["acc:a#1"]], ["2026-03-01", []]]);
    const lag = runCalc({ op: "days_between", dates: ["2026-01-15", "2026-03-01"], label: "lag" }, ledger.figures, ledger.evidence, "x", { dateEvidence: (d) => known.get(d) });
    expect(lag.claims[0]).toMatchObject({ value: "45", unit: "days" });
    expect(() => runCalc({ op: "days_between", dates: ["2026-01-15", "2026-12-31"], label: "x" }, ledger.figures, ledger.evidence, "x", { dateEvidence: (d) => known.get(d) })).toThrow(/2026-12-31/);

    const { report } = readReport({
      headline: "LN-01 is {F2|usdm}",
      executiveSummary: "LN-01 exceeds LN-02 by {" + diff + "|usd}.",
      spoken: "LN-01 is {F2|usdm}.",
      findings: [{ rank: 1, title: "LN-01 balance", text: "Balance {F2|usd}; total {F1}.", kind: "fact", values: [{ label: "LN-01", figure: "F2" }, { label: "Gap", figure: diff }] }],
      coverage: { asOf: "2026-11-30", state: "complete", note: "All loans." },
    });
    expect(renderFigures(report, ledger.figures)).toEqual([]);
    expect(report.headline).toBe("LN-01 is $48.50M");
    expect(report.findings[0]!.text).toBe("Balance $48,500,000.00; total $79,700,000.00.");
    expect(report.findings[0]!.values).toEqual([{ label: "LN-01", value: "48500000.00" }, { label: "Gap", value: "17300000" }]);
    expect(report.findings[0]!.evidence).toEqual(expect.arrayContaining(["acc:a#2", "t1:c1", "t2:c1"]));
    expect(validateReport(report, ledger).errors).toEqual([]);

    const bad = readReport({ headline: "{F404}", executiveSummary: "e {F2|weird}", spoken: "s", findings: [{ rank: 1, title: "t", text: "x", values: [{ label: "v", figure: "F405" }] }], coverage: { asOf: "a", state: "complete", note: "n" } }).report;
    expect(renderFigures(bad, ledger.figures).join("\n")).toMatch(/F404[\s\S]*weird[\s\S]*F405/);
  });
});

describe("dates and ids are never figures", () => {
  it("date, year and id fields are not tagged; year-like numbers are not tagged", () => {
    const ledger = new RunLedger("When do loans mature?");
    const callId = ledger.nextCallId();
    const r = toolResult();
    (r as { data: unknown }).data = { rows: [{ loan_id: "LN-01", maturity_year: 2027, maturity_month: "08", maturity_date: "2027-08-31", tenant_num: "1001", maturity_yr: 2027, balance: "48500000.00", _evidence: "acc:a#1" }] };
    ledger.record({ callId, tool: "store_sql", label: "sql", args: {}, ok: true, ms: 1, result: r });
    const shown = JSON.parse(compactForModel(callId, r, undefined, ledger));
    const row = shown.data.rows[0];
    expect(row).toMatchObject({ loan_id: "LN-01", maturity_year: 2027, maturity_month: "08", maturity_date: "2027-08-31", tenant_num: "1001", maturity_yr: 2027 });
    expect(row.balance).toMatch(/^F\d+=48500000.00$/);
  });

  it("a figure inside a date or id renders as raw digits, never '2,027-08-31'", async () => {
    const { previewText } = await import("./report-stream.js");
    const figs = new Map([["F1", { id: "F1", value: "2027", label: "y", callId: "t1", evidenceIds: [] }], ["F2", { id: "F2", value: "48500000", unit: "USD" as const, label: "b", callId: "t1", evidenceIds: [] }]]);
    const { report } = readReport({ headline: "LN-01 matures {F1}-08-31", executiveSummary: "Balance {F2}; due {F1}-08-31.", spoken: "s", findings: [{ rank: 1, title: "LN-01", text: "Matures {F1}-08-31 with {F2|usdm}.", evidence: ["acc:a#1"] }], coverage: { asOf: "a", state: "complete", note: "n" } });
    expect(renderFigures(report, figs)).toEqual([]);
    expect(report.headline).toBe("LN-01 matures 2027-08-31");
    expect(report.findings[0]!.text).toBe("Matures 2027-08-31 with $48.50M.");
    expect(previewText("LN-01 matures {F1}-08-31; {F2}", figs)).toBe("LN-01 matures 2027-08-31; $48,500,000");
  });

  it("literal mapping ignores dates and ids (2027-08-31, LN-01, T-1001)", () => {
    const figs = new Map([["F1", { id: "F1", value: "2027", label: "y", callId: "t1", evidenceIds: [] }], ["F2", { id: "F2", value: "1001", label: "n", callId: "t1", evidenceIds: [] }], ["F3", { id: "F3", value: "31.00", label: "d", callId: "t1", evidenceIds: [] }]]);
    expect(literalFigures("LN-01 matures 2027-08-31; tenant T-1001; FY2027", figureIndex(figs))).toEqual([]);
  });
});
