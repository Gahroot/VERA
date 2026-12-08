import { palsuAssistantMessage, palsuToolCall, registerPalsuProvider, type PalsuProviderHandle } from "@prestyj/ai";
import type { InvestigationResult } from "@vera/investigation";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { StepBus } from "../investigations/steps.js";
import type { ToolContext, VeraTool } from "../tools/registry.js";
import { runInvestigation } from "./runtime.js";

function fakeTool(name: string, value: string): VeraTool {
  return {
    name,
    description: `fake ${name}`,
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async run(_args, ctx) {
      ctx.emitStep(`Reading ${name}`, "accounting");
      return {
        investigationId: ctx.investigationId,
        tool: name,
        interpreted: { question: "q", entities: [], period: "Nov 2026", asOf: "2026-11-30" },
        headline: `${name} read`,
        spoken: "",
        claims: [{ id: "c1", kind: "computed", text: `${name} total`, value, unit: "USD", evidenceIds: [`ev-${name}`] }],
        calcs: [],
        evidence: [{ id: `ev-${name}`, system: "accounting", recordType: "ar_aging", file: "accounting/x.csv", locator: "row 1", excerpt: value, asOf: "2026-11-30", title: name }],
        issues: [],
        visuals: [{ type: "bars", id: "v1", title: `${name} bars`, unit: "USD", bars: [{ label: "A", value, claimId: "c1" }] }],
        followUps: [],
        coverage: { state: "complete", note: "all" },
        elapsedMs: 1,
      } satisfies InvestigationResult;
    },
  };
}

function ctxFor(bus: StepBus, id: string): ToolContext {
  return {
    investigationId: id,
    emitStep: (label, system) => void bus.emit(id, label, system),
    startTask: (taskId, label, tool) => {
      const ref = { id: taskId, label, ...(tool ? { tool } : {}) };
      bus.emit(id, label, undefined, { ...ref, phase: "started" });
      return {
        ctx: { investigationId: id, emitStep: (l, s) => void bus.emit(id, l, s, { ...ref, phase: "step" }) },
        done: (ok, summary) => void bus.emit(id, summary ?? label, undefined, { ...ref, phase: ok ? "done" : "failed" }),
      };
    },
  };
}

const goodReport = (spoken: string) =>
  palsuToolCall("report", {
    headline: "Two balances read",
    executiveSummary: "Receivables total $1,712,345.67; loans total $99.0M.",
    spoken,
    findings: [
      { rank: 1, title: "Overdue receivables", text: "About $1.7M is overdue.", kind: "computed", severity: "material", values: [{ label: "Overdue", value: "1712345.67", unit: "USD" }], evidence: ["t1:c1"] },
      { rank: 2, title: "Loans", text: "Loan balances of $99.0M.", kind: "fact", values: [{ label: "Balance", value: "99000000.00", unit: "USD" }], evidence: ["ev-loans"] },
    ],
    methodology: ["Read receivables and loans in parallel."],
    coverage: { asOf: "2026-11-30", period: "Nov 2026", state: "complete", note: "All properties." },
    confidence: { level: "high", limitations: ["Synthetic data."] },
    actions: [{ priority: 1, text: "Call the tenant.", evidence: ["t1:c1"] }],
    openQuestions: [],
    reuseVisuals: ["t1:v1"],
  });

describe("investigator end to end (mock model)", () => {
  let mock: PalsuProviderHandle;
  beforeEach(() => {
    mock = registerPalsuProvider();
  });
  afterEach(() => mock.unregister());

  test("parallel tool calls, a rejected report, then a valid InvestigationResult", async () => {
    mock.setResponses([
      palsuAssistantMessage(
        [
          { type: "tool_call", id: "a", name: "receivables", args: {} },
          { type: "tool_call", id: "b", name: "loans", args: {} },
        ],
        { stopReason: "tool_use" },
      ),
      goodReport("We lose $5.5M."), // untraced figure: rejected
      goodReport("About $1.7M is overdue and loans total $99.0M."),
    ]);
    const bus = new StepBus();
    const result = await runInvestigation({ question: "What do tenants owe and what do we owe?" }, ctxFor(bus, "inv_t1"), {
      tools: () => [fakeTool("receivables", "1712345.67"), fakeTool("loans", "99000000.00")],
      provider: "palsu",
      model: "test",
      log: () => {},
    });
    expect(result.tool).toBe("investigate");
    expect(result.spoken).toBe("About $1.7M is overdue and loans total $99.0M.");
    expect(result.report?.run.validation).toMatchObject({ passed: true, attempts: 2 });
    expect(result.report?.run.toolCalls.map((c) => c.tool).sort()).toEqual(["loans", "receivables"]);
    expect(result.report?.findings.map((f) => f.verified)).toEqual([true, true]);
    expect(result.evidence.map((e) => e.id).sort()).toEqual(["ev-loans", "ev-receivables"]);
    expect(result.claims.find((c) => c.id === "f1")).toMatchObject({ value: "1712345.67", evidenceIds: ["ev-receivables"] });
    expect(result.visuals[0]).toMatchObject({ id: "t1:v1", type: "bars" });
    const steps = bus.steps("inv_t1");
    const lanes = steps.filter((s) => s.task).map((s) => s.task!.phase);
    expect(lanes.filter((p) => p === "started")).toHaveLength(2);
    expect(lanes.filter((p) => p === "done")).toHaveLength(2);
    expect(steps.find((s) => s.task?.phase === "done")?.task?.stepsDone).toBe(1);
  });

  test("after two rejections the report is kept with untraced items marked unverified", async () => {
    mock.setResponses([palsuToolCall("receivables", {}), goodReport("We lose $5.5M."), goodReport("We lose $5.5M."), goodReport("We lose $5.5M.")]);
    const result = await runInvestigation({ question: "What do tenants owe?" }, ctxFor(new StepBus(), "inv_t2"), {
      tools: () => [fakeTool("receivables", "1712345.67")],
      provider: "palsu",
      model: "test",
      log: () => {},
    });
    expect(result.report?.run.validation.passed).toBe(false);
    expect(result.report?.run.validation.attempts).toBe(3);
    expect(result.report?.findings[1]?.verified).toBe(false); // ev-loans was never read
    expect(result.issues.some((i) => i.kind === "unverified")).toBe(true);
  });
});
