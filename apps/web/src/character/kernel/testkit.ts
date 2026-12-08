/** Small builders for kernel tests and the lab's synthetic ("Lab") sequences. */
import type { InvestigationResult, InvestigationStep, TaskRef } from "@vera/investigation";

export function mkStep(seq: number, label: string, state: InvestigationStep["state"], extra: Partial<InvestigationStep> = {}, id = "inv-1"): InvestigationStep {
  return { investigationId: id, seq, label, state, ...extra };
}

export function mkTask(id: string, phase: TaskRef["phase"], stepsDone: number, label = `Task ${id}`): TaskRef {
  return { id, label, phase, stepsDone };
}

export function mkResult(over: Partial<InvestigationResult> = {}, id = "inv-1"): InvestigationResult {
  return {
    investigationId: id,
    tool: "exposure",
    interpreted: { question: "What's our exposure?", entities: [], period: "2026-11", asOf: "2026-11-30" },
    headline: "Exposure is $4.2M",
    spoken: "Exposure is 4.2 million.",
    claims: [{ id: "c1", kind: "computed", text: "Exposure", value: "4200000", unit: "USD", evidenceIds: ["e1"] }],
    calcs: [],
    evidence: [
      { id: "e1", system: "accounting", recordType: "rent_roll", file: "accounting/rent_roll.csv", locator: "row 4", excerpt: "…", asOf: "2026-11-30", title: "Dallas rent roll" },
      { id: "e2", system: "documents", recordType: "lease_amendment", file: "documents/a.md", locator: "§4.2", excerpt: "…", asOf: "2026-11-30", title: "Loan agreement" },
    ],
    issues: [],
    visuals: [{ type: "kpis", id: "v-kpis", title: "Exposure", tiles: [{ label: "Exposure", value: "4200000", unit: "USD" }] }],
    followUps: [],
    coverage: { state: "complete", note: "" },
    elapsedMs: 900,
    ...over,
  };
}
