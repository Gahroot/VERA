import { describe, expect, it } from "vitest";
import type { BehaviorContext, PewPainter, VeraEvent, WorldState } from "../kernel/types";
import { initialWorld, reduceWorld } from "../kernel/world";
import { mkResult, mkStep } from "../kernel/testkit";
import { DOCK_MAX, Orbit, ORBIT_MAX, dockLayout, groupKnowledge, orbitTriggers, readingGaze, type Box } from "./index";
import fixture from "./fixtures/dallas-exposure.json";

const noop: PewPainter = { dot() {}, glow() {}, oval() {}, line() {}, poly() {}, shadow() {} };
const origin = { x: 500, y: 400, r: 100 };

function run(o: Orbit, w: WorldState, t: number, secs = 3) {
  o.sync(w, t);
  for (let k = 0; k < secs * 30; k++) o.advance(t + k / 30, 1 / 30, "full");
  o.paint(noop, origin, t + secs);
}

function ctx(world: WorldState, t = 1): BehaviorContext {
  return { t, dt: 1 / 60, mode: "full", world, cursor: null, self: { x: 500, y: 400, r: 100 }, anchors: { get: () => null, list: () => [] }, rand: Math.random };
}

describe("orbit", () => {
  it("shows nothing without knowledge, and an object per knowledge item", () => {
    const o = new Orbit();
    let w = initialWorld();
    run(o, w, 0);
    expect(o.layout()).toHaveLength(0);
    // Session/speaking events create no orbiters.
    w = reduceWorld(w, { type: "user.speaking", on: true }, 1);
    w = reduceWorld(w, { type: "step", step: mkStep(1, "Thinking about it", "running") }, 1); // no system → not a source
    run(o, w, 1);
    expect(o.layout()).toHaveLength(0);
    w = reduceWorld(w, { type: "step", step: mkStep(2, "Reading the Dallas rent roll", "running", { system: "accounting" }) }, 2);
    run(o, w, 2);
    expect(o.layout().map((v) => v.key)).toEqual(w.knowledge.map((k) => k.id));
  });

  it("follows real states: reading close, read outer and dimmer, cited docked with evidence", () => {
    const o = new Orbit();
    let w = initialWorld();
    w = reduceWorld(w, { type: "investigation.start", investigationId: "inv-1" }, 0);
    w = reduceWorld(w, { type: "step", step: mkStep(1, "Reading the Dallas rent roll", "running", { system: "accounting" }) }, 0);
    run(o, w, 0);
    const reading = o.layout()[0]!;
    expect(reading.state).toBe("reading");
    const rReading = Math.hypot(reading.x, reading.y);
    expect(o.gaze()).not.toBeNull();
    w = reduceWorld(w, { type: "step", step: mkStep(1, "Reading the Dallas rent roll", "done", { system: "accounting" }) }, 3);
    run(o, w, 3, 4);
    const read = o.layout()[0]!;
    expect(read.state).toBe("read");
    expect(Math.hypot(read.x, read.y)).toBeGreaterThan(rReading);
    expect(read.alpha).toBeLessThan(0.7);
    expect(o.gaze()).toBeNull();
    w = reduceWorld(w, { type: "result", result: mkResult() }, 7);
    run(o, w, 7, 4);
    const cited = o.layout().find((v) => v.state === "cited")!;
    expect(cited.rep.evidenceId).toBe("e1");
    expect(cited.alpha).toBeGreaterThan(0.9);
    expect(cited.x).toBeGreaterThan(0.5); // beside her, viewer's right
    // e2 isn't cited by a claim: once the answer is in, it fades away.
    expect(o.layout().find((v) => v.rep.id === "e2")).toBeUndefined();
  });

  it("hit-tests the object under the pointer and returns its evidence", () => {
    const o = new Orbit();
    let w = initialWorld();
    w = reduceWorld(w, { type: "result", result: mkResult() }, 0);
    run(o, w, 0, 4);
    const v = o.layout().find((x) => x.state === "cited")!;
    const hit = o.hit(origin.x + v.x * origin.r, origin.y + v.y * origin.r);
    expect(hit?.evidenceId).toBe("e1");
    expect(o.hit(origin.x, origin.y - origin.r * 0.2)).toBeNull(); // her face
    expect(o.hit(0, 0)).toBeNull();
  });

  it("never puts an object over her face", () => {
    const o = new Orbit();
    let w = initialWorld();
    for (let s = 1; s <= 5; s++) w = reduceWorld(w, { type: "step", step: mkStep(s, `Reading ledger ${s}`, "running", { system: "accounting", task: { id: `t${s}`, label: "x", phase: "step", stepsDone: 0 } }) }, 0);
    o.sync(w, 0);
    for (let k = 0; k < 600; k++) {
      o.advance(k / 30, 1 / 30, "full");
      for (const v of o.layout()) if (v.z > 0.05) expect(Math.abs(v.x) < 0.75 && v.y > -0.9 && v.y < 0.6).toBe(false);
    }
  });

  it("scales to 16 orbiting objects, and stacks beyond", () => {
    const o = new Orbit();
    const w = initialWorld();
    const kn = Array.from({ length: 16 }, (_, i) => ({ id: `k${i}`, kind: "ledger" as const, system: "accounting" as const, label: `Ledger ${i}`, state: (i ? "read" : "reading") as "read" | "reading", since: 0 }));
    run(o, { ...w, knowledge: kn }, 0, 5);
    expect(o.layout()).toHaveLength(16);
    expect(new Set(o.layout().map((v) => `${v.x.toFixed(2)},${v.y.toFixed(2)}`)).size).toBe(16);
    run(o, { ...w, knowledge: [...kn, ...kn.map((k) => ({ ...k, id: `${k.id}b`, label: `${k.label} (2026-01)` }))] }, 5, 5);
    expect(o.layout().length).toBeLessThanOrEqual(ORBIT_MAX);
  });

  it("docks cited sources calmly: ≤ 6 stacks of one size, apart, clear of VERA and the reading column", () => {
    let d = initialWorld();
    for (const { event } of (fixture as unknown as { events: { event: VeraEvent }[] }).events) d = reduceWorld(d, event, 1);
    expect(d.knowledge.length).toBeGreaterThan(100);
    const groups = groupKnowledge(d.knowledge.filter((k) => k.state === "cited"), DOCK_MAX);
    expect(groups.length).toBeLessThanOrEqual(DOCK_MAX);
    expect(groups.reduce((s, g) => s + g.members.length, 0)).toBe(d.knowledge.filter((k) => k.state === "cited").length);
    expect(groups.every((g) => g.title.length > 0)).toBe(true);
    // The real home: VERA small (r 35) at the left of the headline column.
    const home = { x: 370, y: 180, r: 35 };
    const column: Box = { x: 440, y: 90, w: 1100, h: 900 };
    const o = new Orbit({ side: 1 }); // prefers the right: must find room on the left instead
    o.setObstacles([column], { w: 1920, h: 1080 });
    o.sync(d, 0);
    for (let k = 0; k < 240; k++) {
      o.advance(k / 60, 1 / 60, "full");
      o.paint(noop, home, k / 60);
    }
    const docked = o.layout().filter((v) => v.state === "cited");
    expect(docked.length).toBe(groups.length);
    expect(new Set(docked.map((v) => v.size.toFixed(1))).size).toBe(1);
    const boxes = docked.map((v) => ({ v, b: { x: home.x + v.x * home.r - v.size * 0.55, y: home.y + v.y * home.r - v.size * 0.6, w: v.size * 1.1, h: v.size * 1.62 } }));
    const hits = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    for (const { v, b } of boxes) {
      expect(hits(b, column)).toBe(false);
      expect(Math.hypot(v.x, v.y)).toBeGreaterThan(1.2);
      expect(b.x).toBeGreaterThan(0);
      expect(b.y).toBeGreaterThan(0);
      for (const other of boxes) if (other.v !== v) expect(hits(b, other.b)).toBe(false);
      // Hover/click lands on it and names it.
      expect(o.hit(home.x + v.x * home.r, home.y + v.y * home.r)?.id).toBe(v.rep.id);
    }
    // Nothing else lingers after the result.
    expect(o.layout().every((v) => v.state === "cited")).toBe(true);
  });

  it("dock layout falls back to the other side, then ignores obstacles rather than drop a source", () => {
    const o = { x: 500, y: 300, r: 35 };
    const left = dockLayout(6, o, 1, 22, [{ x: 540, y: 0, w: 2000, h: 2000 }], { w: 1920, h: 1080 });
    expect(left).toHaveLength(6);
    expect(left.every((p) => p.x < o.x)).toBe(true);
    expect(dockLayout(4, o, 1, 22, [{ x: 0, y: 0, w: 1920, h: 1080 }], { w: 1920, h: 1080 })).toHaveLength(4);
  });

  it("gaze trigger claims gaze at operation priority only while a source is being read", () => {
    let w = initialWorld();
    expect(orbitTriggers[0]!.react({ type: "tick" }, ctx(w))).toBeUndefined();
    w = reduceWorld(w, { type: "step", step: mkStep(1, "Reading the rent roll", "running", { system: "accounting" }) }, 0);
    const bs = orbitTriggers[0]!.react({ type: "tick" }, ctx(w)) ?? [];
    expect(bs.map((b) => b.id)).toEqual(["orbit.gaze.reading"]);
    expect(bs[0]!.channels).toEqual(["gaze"]);
    expect(bs[0]!.priority).toBe(60);
    const pose = readingGaze().update(ctx(w));
    expect(pose).not.toBe("done");
    w = reduceWorld(w, { type: "step", step: mkStep(1, "Reading the rent roll", "done", { system: "accounting" }) }, 1);
    expect(readingGaze().update(ctx(w))).toBe("done");
  });
});
