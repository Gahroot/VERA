import type { InvestigationStep } from "@vera/investigation";
import { describe, expect, test } from "vitest";
import { StepBus } from "../../investigations/steps.js";
import type { ToolContext } from "../registry.js";
import { portfolioBriefing } from "./portfolioBriefing.js";

function busCtx(bus: StepBus, id: string): ToolContext {
  return {
    investigationId: id,
    emitStep: (l, s) => void bus.emit(id, l, s),
    startTask: (tid, label, tool) => {
      const ref = { id: tid, label, ...(tool ? { tool } : {}) };
      bus.emit(id, label, undefined, { ...ref, phase: "started" });
      return {
        ctx: { investigationId: id, emitStep: (l, s) => void bus.emit(id, l, s, { ...ref, phase: "step" }) },
        done: (ok, summary) => void bus.emit(id, summary ?? label, undefined, { ...ref, phase: ok ? "done" : "failed" }),
      };
    },
  };
}

describe("portfolio_briefing", () => {
  test("runs every check as a real task and only carries over sub-results' receipts", async () => {
    const bus = new StepBus();
    const r = await portfolioBriefing.run({}, busCtx(bus, "brief1"));
    bus.end("brief1", true);
    const steps: InvestigationStep[] = bus.steps("brief1");
    const tasks = new Map<string, InvestigationStep[]>();
    for (const s of steps) if (s.task) tasks.set(s.task.id, [...(tasks.get(s.task.id) ?? []), s]);
    expect([...tasks.keys()].sort()).toEqual(["ar", "costs", "debt", "leasing", "recon"]);
    for (const [, ts] of tasks) {
      expect(ts[0]!.task!.phase).toBe("started");
      expect(ts.at(-1)!.task!.phase).toBe("done");
      expect(ts.filter((s) => s.task!.phase === "step").length).toBeGreaterThan(0);
    }
    const evidenceIds = new Set(r.evidence.map((e) => e.id));
    expect(evidenceIds.size).toBe(r.evidence.length);
    for (const c of r.claims) for (const e of c.evidenceIds) expect(evidenceIds.has(e)).toBe(true);
    const calcIds = new Set(r.calcs.map((c) => c.id));
    for (const c of r.claims) if (c.calcId) expect(calcIds.has(c.calcId)).toBe(true);
    const material = r.issues.filter((i) => i.severity === "material").length;
    expect(r.claims.find((c) => c.id === "b.material")!.value).toBe(String(material));
    expect(r.visuals.length).toBeGreaterThanOrEqual(3);
    for (const n of r.spoken.match(/\d[\d,.]*/g) ?? []) expect(r.claims.some((c) => c.value === n)).toBe(true);
  });
});
