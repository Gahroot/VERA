import { describe, expect, test } from "vitest";
import { StepBus } from "./steps.js";

describe("StepBus task lanes", () => {
  test("parallel tasks keep their own running step and count only real finished steps", () => {
    const bus = new StepBus();
    bus.emit("x", "Planning the briefing");
    bus.emit("x", "Receivables", undefined, { id: "a", label: "Receivables", phase: "started" });
    bus.emit("x", "Debt", undefined, { id: "b", label: "Debt", phase: "started" });
    bus.emit("x", "Reading aging", "accounting", { id: "a", label: "Receivables", phase: "step" });
    bus.emit("x", "Reading loans", "tracker", { id: "b", label: "Debt", phase: "step" });
    bus.emit("x", "Ranking tenants", "accounting", { id: "a", label: "Receivables", phase: "step" });
    let steps = bus.steps("x");
    expect(steps.find((s) => s.label === "Reading loans")!.state).toBe("running");
    expect(steps.find((s) => s.label === "Reading aging")!.state).toBe("done");
    expect(steps.find((s) => s.label === "Ranking tenants")!.task!.stepsDone).toBe(1);
    bus.emit("x", "Receivables done", undefined, { id: "a", label: "Receivables", phase: "done" });
    steps = bus.steps("x");
    expect(steps.at(-1)!.state).toBe("done");
    expect(steps.at(-1)!.task!.stepsDone).toBe(2);
    expect(steps.find((s) => s.label === "Ranking tenants")!.state).toBe("done");
    bus.end("x", true);
    expect(bus.steps("x").every((s) => s.state !== "running")).toBe(true);
  });
});
