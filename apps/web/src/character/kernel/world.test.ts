import { describe, expect, it } from "vitest";
import { initialWorld, investigating, isConcerning, recordTypeOf, reduceWorld } from "./world";
import { mkResult, mkStep, mkTask } from "./testkit";
import type { VeraEvent, WorldState } from "./types";

function run(events: [number, VeraEvent][], w: WorldState = initialWorld()): WorldState {
  for (const [t, e] of events) w = reduceWorld(w, e, t);
  return w;
}

describe("world reducer", () => {
  it("tracks session, mic and speaking flags", () => {
    const w = run([
      [0, { type: "session", state: "live" }],
      [1, { type: "mic", on: true }],
      [2, { type: "vera.speaking", on: true }],
    ]);
    expect(w).toMatchObject({ session: "live", micOn: true, veraSpeaking: true, lastEventAt: 2 });
    expect(run([[3, { type: "session", state: "ended" }]], w).veraSpeaking).toBe(false);
  });

  it("builds tasks only from step.task lanes, with real stepsDone", () => {
    const w = run([
      [0, { type: "investigation.start", investigationId: "inv-1", question: "Briefing" }],
      [1, { type: "step", step: mkStep(1, "Reading the plan", "running") }],
      [2, { type: "step", step: mkStep(2, "Started", "running", { task: mkTask("a", "started", 0) }) }],
      [3, { type: "step", step: mkStep(3, "Reading the Dallas rent roll", "running", { system: "accounting", task: mkTask("a", "step", 0) }) }],
      [4, { type: "step", step: mkStep(4, "Reading loans", "done", { task: mkTask("b", "step", 1) }) }],
      [5, { type: "step", step: mkStep(5, "Done", "done", { task: mkTask("a", "done", 2) }) }],
      [6, { type: "step", step: mkStep(6, "late", "running", { task: mkTask("a", "step", 1) }) }],
    ]);
    expect(w.tasks.map((t) => t.id)).toEqual(["a", "b"]);
    const a = w.tasks[0]!;
    expect(a).toMatchObject({ phase: "done", stepsDone: 2, startedAt: 2, endedAt: 5, system: "accounting" });
    expect(w.tasks[1]).toMatchObject({ phase: "step", stepsDone: 1, currentStep: "Reading loans" });
    expect(w.steps).toHaveLength(6);
  });

  it("knowledge goes reading → read → cited, from steps and evidence", () => {
    let w = run([[0, { type: "step", step: mkStep(1, "Reading the Dallas rent roll", "running", { system: "accounting" }) }]]);
    expect(w.investigation?.id).toBe("inv-1");
    expect(w.knowledge).toEqual([expect.objectContaining({ id: "accounting:rent_roll", state: "reading", kind: "table" })]);
    expect(investigating(w)).toBe(true);
    w = run([[1, { type: "step", step: mkStep(1, "Reading the Dallas rent roll", "done", { system: "accounting" }) }]], w);
    expect(w.knowledge[0]!.state).toBe("read");
    w = run([[2, { type: "step", step: mkStep(2, "Reading the loan agreement", "running", { system: "documents" }) }]], w);
    w = run([[3, { type: "result", result: mkResult() }]], w);
    // The rent roll placeholder is replaced by the cited evidence; the document read but uncited is "read".
    expect(w.knowledge.find((k) => k.id === "accounting:rent_roll")).toBeUndefined();
    expect(w.knowledge.find((k) => k.id === "e1")).toMatchObject({ state: "cited", evidenceId: "e1" });
    expect(w.knowledge.find((k) => k.id === "e2")).toMatchObject({ state: "read", kind: "document" });
    expect(w.knowledge.find((k) => k.id === "documents:loan_master")).toMatchObject({ state: "read" });
    expect(investigating(w)).toBe(false);
  });

  it("flags material issues and conflicts from the result", () => {
    const r = mkResult({
      issues: [
        { id: "i1", kind: "conflict", severity: "watch", text: "Systems disagree", evidenceIds: ["e2"] },
        { id: "i2", kind: "stale", severity: "material", text: "Old data", evidenceIds: [] },
      ],
    });
    const w = run([[0, { type: "result", result: r }]]);
    expect(w.conflict).toBe(true);
    expect(w.materialIssues.map((i) => i.id)).toEqual(["i2"]);
    expect(isConcerning(w.result)).toBe(true);
    expect(isConcerning(mkResult())).toBe(false);
  });

  it("a new investigation clears the previous one's world", () => {
    const w = run([
      [0, { type: "result", result: mkResult() }],
      [1, { type: "investigation.start", investigationId: "inv-2" }],
    ]);
    expect(w).toMatchObject({ result: null, knowledge: [], tasks: [], steps: [], conflict: false });
    expect(w.investigation).toMatchObject({ id: "inv-2", startedAt: 1 });
  });

  it("tracks the evidence drawer", () => {
    const e = mkResult().evidence[1]!;
    let w = run([[0, { type: "investigation.start", investigationId: "inv-1" }], [1, { type: "evidence.open", evidence: e }]]);
    expect(w.evidenceOpen?.id).toBe("e2");
    w = run([[2, { type: "evidence.close" }]], w);
    expect(w.evidenceOpen).toBeNull();
  });

  it("names record types from plain labels", () => {
    expect(recordTypeOf("Reading the AR aging")).toBe("ar_aging");
    expect(recordTypeOf("Checking lease amendments")).toBe("lease_amendment");
    expect(recordTypeOf("Something else")).toBe("records");
  });
});

describe("world reducer: thinking and tool errors", () => {
  it("records a tool error and closes the open investigation honestly", async () => {
    const { investigationOpen } = await import("./world");
    let w = run([[0, { type: "investigation.start", investigationId: "inv-1" }], [1, { type: "vera.thinking", on: true }]]);
    expect(investigationOpen(w)).toBe(true);
    expect(w.veraThinking).toBe(true);
    w = run([[2, { type: "tool.error", investigationId: "inv-1", message: "Timed out" }]], w);
    expect(investigationOpen(w)).toBe(false);
    expect(w.toolError).toMatchObject({ message: "Timed out", at: 2 });
    w = run([[3, { type: "investigation.start", investigationId: "inv-2" }]], w);
    expect(w.toolError).toBeNull();
    expect(investigationOpen(w)).toBe(true);
  });
});
