import type { InvestigationResult } from "@vera/investigation";
import { describe, expect, it } from "vitest";
import { RunLedger } from "./ledger.js";
import { appendRecordIds, citedRecordIds, moveTimingAndGaps, recordIdsOf, stateRoleScope } from "./records.js";
import { readReport } from "./report.js";

const ev = (id: string, excerpt: string, locator = "row 1", title = "") => ({ id, system: "accounting" as const, recordType: "r", file: "f.csv", locator, excerpt, asOf: "2026-11-30", title });
const evidence = [
  ev("doc:DOC-LNA-LN-61#§2.5", "§2.5 Maturity Date is 2026-08-31.", "§2.5 (line 57)", "Loan Agreement - LN-61 (RDU-WSC)"),
  ev("acc:ar#1", "lease_id: L-DAL-TCO-001 · tenant_id: T-6142 · property: DAL-TCO · balance 1000"),
  ev("acc:ar#2", "lease_id: L-DAL-TCO-002 · tenant_id: T-6143 · property: DAL-TCO"),
];

function ledger(extra: Partial<InvestigationResult> = {}) {
  const l = new RunLedger("q");
  const result = { investigationId: "x", tool: "t", interpreted: { question: "", entities: [], period: "", asOf: "" }, headline: "", spoken: "", claims: [{ id: "c1", kind: "computed", text: "x", value: "2", unit: "count", evidenceIds: ["acc:ar#1", "acc:ar#2"] }], calcs: [], evidence, issues: [], visuals: [], followUps: [], coverage: { state: "complete", note: "" }, elapsedMs: 0, ...extra } as InvestigationResult;
  l.record({ callId: l.nextCallId(), tool: "t", label: "t", args: {}, ok: true, ms: 1, result });
  return l;
}

describe("record ids in text", () => {
  it("reads the record's own ids first, property codes last", () => {
    expect(recordIdsOf(evidence[0]!)).toEqual(["DOC-LNA-LN-61", "LN-61", "RDU-WSC"]);
    expect(recordIdsOf(evidence[1]!)).toEqual(["L-DAL-TCO-001", "T-6142", "DAL-TCO"]);
  });

  it("appends the cited records a finding doesn't name, through claims too", () => {
    const l = ledger();
    const claimId = [...l.claims.keys()][0]!;
    const { report } = readReport({ headline: "h", executiveSummary: "s", spoken: "s", coverage: {}, findings: [{ title: "T-6142 arrears", text: "Two tenants owe rent.", kind: "fact", evidence: [claimId] }], alsoFound: [{ title: "LN-61", text: "Matured.", evidence: ["doc:DOC-LNA-LN-61#§2.5"] }] });
    expect(appendRecordIds(report, l)).toBe(2);
    expect(report.findings[0]!.text).toBe("Two tenants owe rent. Records: L-DAL-TCO-001, L-DAL-TCO-002, T-6143, DAL-TCO.");
    expect(report.alsoFound[0]!.text).toBe("Matured. Records: DOC-LNA-LN-61, RDU-WSC.");
  });

  it("caps at 12, or 25 when the text states a count", () => {
    const many = Array.from({ length: 30 }, (_, i) => ev(`acc:x#${i}`, `lease_id: L-AAA-BBB-${String(i).padStart(3, "0")}`));
    const l = ledger({ evidence: many });
    const ids = many.map((e) => e.id);
    expect(citedRecordIds("Leases are underbilled.", ids, l)).toHaveLength(12);
    expect(citedRecordIds("30 leases are underbilled.", ids, l)).toHaveLength(25);
  });
});

describe("timing, data gaps and role scope", () => {
  it("moves timing items to cleared and data gaps to limitations", () => {
    const { report } = readReport({
      headline: "h", executiveSummary: "s", spoken: "s", coverage: {}, findings: [],
      issues: [
        { kind: "anomaly", severity: "watch", text: "November journal J-9 is an open-period accrual." },
        { kind: "anomaly", severity: "watch", text: "The calendar join returned no rows for 2026-11." },
        { kind: "anomaly", severity: "watch", text: "Duplicate vendor invoice INV-7." },
      ],
      alsoFound: [{ title: "Unapplied R-1", text: "Only a timing difference; applied on 12-02." }],
    });
    expect(moveTimingAndGaps(report)).toBe(3);
    expect(report.issues.map((i) => i.text)).toEqual(["Duplicate vendor invoice INV-7."]);
    expect(report.cleared).toHaveLength(2);
    expect(report.confidence.limitations).toContain("The calendar join returned no rows for 2026-11.");
  });

  it("states the AM scope with the withheld count", () => {
    const l = ledger({ coverage: { state: "partial", note: "3 properties withheld for this role." } });
    const { report } = readReport({ headline: "h", executiveSummary: "Two loans breach.", spoken: "s", coverage: {}, findings: [{ title: "a", text: "LN-02 breaches.", kind: "fact", evidence: [] }] });
    expect(stateRoleScope(report, "asset_manager:Ana Ruiz", l)).toBe(true);
    expect(report.executiveSummary).toBe("Two loans breach. Limited to Ana Ruiz's assigned properties; 3 withheld.");
    expect(report.findings[0]!.text).toMatch(/Limited to Ana Ruiz's assigned properties; 3 withheld\.$/);
    expect(stateRoleScope(report, "executive", l)).toBe(false);
  });
});
