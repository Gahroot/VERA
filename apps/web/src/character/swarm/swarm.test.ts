import { describe, expect, test } from "vitest";
import type { InvestigationStep, TaskRef } from "@vera/investigation";
import type { PewPainter, WorldState } from "../kernel/types";
import { initialWorld, reduceWorld } from "../kernel/world";
import recording from "./fixtures/briefing-steps.json";
import { MINI_K, Swarm, chipFont, formationSlots, miniCell, swarmLayout, taskProgress, type Box, type MiniSnapshot } from "./index";

const noop: PewPainter = { dot() {}, glow() {}, oval() {}, line() {}, poly() {}, shadow() {} };
const origin = { x: 960, y: 420, r: 130 };

function stepEv(seq: number, label: string, task?: Omit<TaskRef, "stepsDone"> & { stepsDone?: number }, state: InvestigationStep["state"] = "running"): InvestigationStep {
  return { investigationId: "inv", seq, label, state, ...(task ? { task: { stepsDone: 0, ...task } } : {}) };
}

/** Drive a swarm over time, applying events at given times. */
function run(events: { at: number; step: InvestigationStep }[], until: number, check?: (w: WorldState, s: Swarm, t: number) => void) {
  const s = new Swarm();
  let w = initialWorld();
  let i = 0;
  const dt = 1 / 60;
  for (let t = 0; t <= until; t += dt) {
    while (i < events.length && events[i]!.at <= t) w = reduceWorld(w, { type: "step", step: events[i++]!.step }, t);
    s.sync(w, t);
    s.advance(t, dt, "full");
    s.paint(noop, origin, t);
    check?.(w, s, t);
  }
  return { s, w };
}

const ref = (id: string) => ({ id, label: `Task ${id}`, tool: "receivables_aging" });
const twoTasks = [
  { at: 0.1, step: stepEv(1, "Task a", { ...ref("a"), phase: "started" }) },
  { at: 0.1, step: stepEv(2, "Task b", { ...ref("b"), phase: "started" }) },
  { at: 0.5, step: stepEv(3, "Reading the aging", { ...ref("a"), phase: "step" }) },
  { at: 1.5, step: stepEv(4, "Checking ledger", { ...ref("a"), phase: "step", stepsDone: 1 }) },
  { at: 2.0, step: stepEv(5, "Reading the rent roll", { ...ref("b"), phase: "step" }) },
  { at: 3.0, step: stepEv(6, "a finished", { ...ref("a"), phase: "done", stepsDone: 2 }, "done") },
  { at: 3.5, step: stepEv(7, "Ledger unavailable", { ...ref("b"), phase: "failed", stepsDone: 0 }, "failed") },
];

describe("swarm", () => {
  test("minis exist only for world tasks", () => {
    run(twoTasks, 6, (w, s) => {
      const ids = new Set(w.tasks.map((t) => t.id));
      for (const m of s.snapshot()) expect(ids.has(m.id)).toBe(true);
    });
    // No tasks: no minis, ever.
    run([{ at: 0, step: stepEv(1, "Planning") }], 2, (_w, s) => expect(s.snapshot()).toEqual([]));
  });

  test("ring never exceeds the stepsDone ratio and stays < 1 until the phase is done", () => {
    run(twoTasks, 6, (w, s) => {
      for (const m of s.snapshot()) {
        const task = w.tasks.find((t) => t.id === m.id)!;
        expect(m.progress).toBeLessThanOrEqual(taskProgress(task) + 1e-9);
        if (task.phase !== "done") expect(m.progress).toBeLessThan(1);
      }
    });
    expect(taskProgress({ phase: "step", stepsDone: 1000 })).toBeLessThan(1);
    expect(taskProgress({ phase: "started", stepsDone: 0 })).toBe(0);
    expect(taskProgress({ phase: "done", stepsDone: 0 })).toBe(1);
  });

  test("a task with no steps waits; failed shows failed and stays with its reason", () => {
    const seen: MiniSnapshot[][] = [];
    const { s } = run(twoTasks, 9, (_w, sw, t) => {
      if (Math.abs(t - 0.3) < 0.01 || Math.abs(t - 4) < 0.01) seen.push(sw.snapshot());
    });
    expect(seen[0]!.find((m) => m.id === "b")!.state).toBe("waiting");
    expect(seen[1]!.find((m) => m.id === "b")!.state).toBe("failed");
    const left = s.snapshot();
    expect(left.map((m) => m.id)).toEqual(["b"]);
    expect(left[0]!.state).toBe("failed");
    expect(left[0]!.reason).toBe("Ledger unavailable");
  });

  test("consolidation only after every task ended", () => {
    const forms: string[] = [];
    run(twoTasks, 9, (w, s, t) => {
      const f = s.form(t);
      if (f?.kind === "merge") expect(w.tasks.every((x) => x.phase === "done" || x.phase === "failed")).toBe(true);
      forms.push(f?.kind ?? "none");
    });
    expect(forms).toContain("split");
    expect(forms).toContain("merge");
    expect(forms.indexOf("merge")).toBeGreaterThan(forms.lastIndexOf("split"));
  });

  test("replaying the recorded briefing: five minis, all merge home", () => {
    const events = (recording.events as { at: number; step: InvestigationStep }[]).map((e) => ({ at: e.at / 100, step: e.step }));
    let max = 0;
    const { s } = run(events, 14, (_w, sw) => (max = Math.max(max, sw.snapshot().length)));
    expect(max).toBe(5);
    expect(s.snapshot()).toEqual([]);
  });

  test("formation slots for 1–8 keep minis apart and clear of VERA", () => {
    const out = new Float32Array(16);
    for (let n = 1; n <= 8; n++) {
      formationSlots(n, out);
      for (let i = 0; i < n; i++) {
        expect(Math.hypot(out[i * 2]!, out[i * 2 + 1]!)).toBeGreaterThan(1.5);
        for (let j = 0; j < i; j++) expect(Math.hypot(out[i * 2]! - out[j * 2]!, out[i * 2 + 1]! - out[j * 2 + 1]!)).toBeGreaterThan(0.95);
      }
    }
  });

  test("perf: 8 minis + split paint well under 3 ms (JS cost)", () => {
    const events = Array.from({ length: 8 }, (_, i) => ({ at: 0, step: stepEv(i + 1, `T${i}`, { ...ref(`t${i}`), phase: "step" }) }));
    const { s } = run(events, 2);
    const t0 = performance.now();
    for (let k = 0; k < 60; k++) {
      s.advance(2 + k / 60, 1 / 60, "full");
      s.paint(noop, origin, 2 + k / 60);
    }
    expect((performance.now() - t0) / 60).toBeLessThan(3);
  });
});

describe("swarm layout around page content", () => {
  const hit = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  // The real app at 1920×1080: VERA top-left of the headline column, the headline/status block to her right, the result below.
  const view = { w: 1920, h: 1080 };
  const o = { x: 500, y: 160, r: 42 };
  const obstacles: Box[] = [
    { x: 580, y: 90, w: 900, h: 170 }, // headline + "Read Accounting…" status line
    { x: 440, y: 280, w: 1040, h: 700 }, // result column
  ];

  test("swarmLayout keeps every mini and chip clear of obstacles, VERA, each other and the viewport", () => {
    for (let n = 1; n <= 8; n++) {
      const L = swarmLayout(n, o, obstacles, view);
      expect(L.kind).not.toBe("forced");
      const fs = chipFont(o.r);
      const cells: Box[] = [];
      for (let i = 0; i < n; i++) {
        const c = miniCell(o.x + L.slots[i * 2]! * o.r, o.y + L.slots[i * 2 + 1]! * o.r, o.r * MINI_K * L.fit, L.chipW, fs, L.lines);
        for (const ob of obstacles) expect(hit(c, ob)).toBe(false);
        for (const d of cells) expect(hit(c, d)).toBe(false);
        expect(c.x >= 0 && c.y >= 0 && c.x + c.w <= view.w && c.y + c.h <= view.h).toBe(true);
        cells.push(c);
      }
    }
  });

  test("a Swarm with setObstacles places its minis clear of the obstacle (painted chips included)", () => {
    const s = new Swarm();
    s.setObstacles(obstacles, view);
    const events = Array.from({ length: 5 }, (_, i) => ({ at: 0, step: stepEv(i + 1, `T${i}`, { id: `t${i}`, label: ["Debt maturities", "Receivables", "Leasing & occupancy", "Unusual expenses", "Rent roll vs ledger"][i]!, tool: "debt_maturities", phase: "step" }) }));
    let w = initialWorld();
    for (const e of events) w = reduceWorld(w, { type: "step", step: e.step }, 0);
    const boxes: Box[] = [];
    const rec: PewPainter = { ...noop, poly: (pts) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i + 1 < pts.length; i += 2) { x0 = Math.min(x0, pts[i]!); x1 = Math.max(x1, pts[i]!); y0 = Math.min(y0, pts[i + 1]!); y1 = Math.max(y1, pts[i + 1]!); }
      boxes.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    } };
    for (let t = 0; t < 4; t += 1 / 60) {
      s.sync(w, t);
      s.place(o);
      s.advance(t, 1 / 60, "full");
    }
    expect(s.currentLayout()?.kind).toBe("grid");
    s.paint(rec, o, 4);
    const minis = s.snapshot();
    expect(minis).toHaveLength(5);
    expect(boxes.length).toBeGreaterThanOrEqual(5); // the chips
    for (const b of boxes) for (const ob of obstacles) expect(hit(b, ob)).toBe(false);
  });
});
