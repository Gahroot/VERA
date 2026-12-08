import { describe, expect, it } from "vitest";
import { Director, type DirectorFrame } from "./director";
import { coreTriggers, FOUND_S, timed } from "./behaviors/core";
import { mkResult, mkStep } from "./testkit";
import { PRIORITY, type AnchorRegistry, type Behavior, type PoseRequest } from "./types";

function beh(id: string, priority: number, pose: PoseRequest | (() => PoseRequest | "done"), o: Partial<Behavior> = {}): Behavior {
  return { id, priority, channels: ["mood", "expression", "gaze", "gesture", "accessory.hand", "locomotion"], interruptible: true, modes: ["full", "professional", "reduced"], update: typeof pose === "function" ? pose : () => pose, ...o };
}

function run(d: Director, from: number, to: number, dt = 1 / 60): DirectorFrame {
  let f!: DirectorFrame;
  for (let t = from; t <= to + 1e-9; t += dt) f = d.frame(t, dt);
  return f;
}

describe("director: priorities, interruption, resume", () => {
  it("per channel the highest priority wins; lower ones are suspended and resume", () => {
    const d = new Director();
    d.start(beh("ambient", PRIORITY.ambient, { mood: "idle", gaze: { x: -1, y: 0 } }));
    let f = d.frame(0, 1 / 60);
    expect(f.mood).toBe("idle");
    d.start(timed("op", PRIORITY.operation, ["mood"], 1, () => ({ mood: "reading" })));
    f = d.frame(0.1, 1 / 60);
    expect(f.mood).toBe("reading");
    expect(f.holders.mood).toEqual({ id: "op", priority: PRIORITY.operation, suspended: ["ambient"] });
    // The ambient behaviour keeps the channel the operation doesn't ask for.
    expect(f.holders.gaze?.id).toBe("ambient");
    f = run(d, 0.2, 1.2);
    expect(f.mood).toBe("idle");
    expect(d.has("op")).toBe(false);
    expect(d.has("ambient")).toBe(true);
  });

  it("a non-interruptible beat finishes before a higher priority takes the channel", () => {
    const d = new Director();
    d.start(timed("beat", PRIORITY.operation, ["mood"], 1, () => ({ mood: "celebrate" }), { interruptible: false }));
    d.frame(0, 1 / 60);
    d.start(beh("alert", PRIORITY.alert, { mood: "worried" }));
    let f = d.frame(0.5, 1 / 60);
    expect(f.mood).toBe("celebrate");
    expect(f.holders.mood?.suspended).toEqual(["alert"]);
    f = d.frame(1.01, 1 / 60);
    expect(f.mood).toBe("worried");
  });

  it("an interruptible holder is interrupted at once", () => {
    const d = new Director();
    d.start(beh("talk", PRIORITY.conversation, { mood: "talking" }));
    d.frame(0, 1 / 60);
    d.start(beh("alert", PRIORITY.alert, { mood: "worried" }));
    expect(d.frame(0.02, 1 / 60).mood).toBe("worried");
  });

  it("dedupes by id and filters by mode", () => {
    const d = new Director({ mode: "professional" });
    expect(d.start(beh("a", 10, {}))).toBe(true);
    expect(d.start(beh("a", 10, {}))).toBe(false);
    expect(d.start(beh("fun", 10, {}, { modes: ["full"] }))).toBe(false);
    d.setMode("full");
    expect(d.start(beh("fun", 10, {}, { modes: ["full"] }))).toBe(true);
    d.setMode("reduced");
    expect(d.has("fun")).toBe(false);
  });

  it("layers expressions field by field and eases them", () => {
    const d = new Director();
    d.start(beh("low", 10, { expression: { browL: 1, smile: 0.5 } }));
    d.start(beh("high", 50, { expression: { browL: -1 } }));
    const f0 = d.frame(0, 1 / 60);
    expect(Math.abs(f0.expression.browL)).toBeLessThan(0.1); // eased, not snapped
    const f = run(d, 1 / 60, 1.5);
    expect(f.expression.browL).toBeCloseTo(-1, 2);
    expect(f.expression.smile).toBeCloseTo(0.5, 2);
  });

  it("reduced mode: no travel, no gestures, outputs settle at once", () => {
    const d = new Director({ mode: "reduced" });
    d.start(beh("b", 50, { expression: { smile: 1 }, gesture: { kind: "nod", amount: 1 }, locomotion: { to: { x: 1, y: 1 } } }));
    const f = d.frame(0, 1 / 60);
    expect(f.expression.smile).toBeCloseTo(1, 5);
    expect(f.gesture).toBeNull();
    expect(f.locomotion).toBeNull();
  });

  it("professional mode drops locomotion but keeps pointing", () => {
    const anchors: AnchorRegistry = { get: (id) => (id === "v" ? new DOMRectReadOnlyish(500, 0, 100, 100) : null), list: () => ["v"] };
    const d = new Director({ mode: "professional", anchors });
    d.self = { x: 0, y: 50, r: 50 };
    d.start(beh("p", 60, { locomotion: { to: { anchorId: "v" } }, gesture: { kind: "point", toward: { anchorId: "v" }, amount: 1 } }));
    const f = run(d, 0, 1);
    expect(f.locomotion).toBeNull();
    expect(f.gesture?.kind).toBe("point");
    expect(f.pointDir!.x).toBeGreaterThan(0.9);
  });

  it("a gesture of a new kind eases the old one out first", () => {
    const d = new Director();
    let kind: "nod" | "shake" = "nod";
    d.start(beh("g", 50, () => ({ gesture: { kind, amount: 1 } })));
    let f = run(d, 0, 1);
    expect(f.gesture).toMatchObject({ kind: "nod" });
    kind = "shake";
    f = d.frame(1.02, 1 / 60);
    expect(f.gesture?.kind).toBe("nod");
    f = run(d, 1.04, 2.5);
    expect(f.gesture).toMatchObject({ kind: "shake" });
    expect((f.gesture as { amount: number }).amount).toBeGreaterThan(0.95);
  });

  it("a throwing trigger or behaviour never breaks the frame", () => {
    const d = new Director({ triggers: [{ id: "bad", react: () => { throw new Error("x"); } }] });
    const errs = console.error;
    console.error = () => undefined;
    try {
      d.start(beh("boom", 10, () => { throw new Error("y"); }));
      expect(() => d.frame(0, 1 / 60)).not.toThrow();
      expect(d.has("boom")).toBe(false);
    } finally {
      console.error = errs;
    }
  });
});

class DOMRectReadOnlyish {
  constructor(public x: number, public y: number, public width: number, public height: number) {}
  get left() { return this.x; }
  get top() { return this.y; }
  get right() { return this.x + this.width; }
  get bottom() { return this.y + this.height; }
  toJSON() { return this; }
}

describe("core behaviours: the app's old mapping, from events", () => {
  function setup() {
    const d = new Director({ triggers: coreTriggers() });
    d.frame(0, 1 / 60);
    return d;
  }

  it("listening, thinking, speaking from the voice session", () => {
    const d = setup();
    d.emit({ type: "session", state: "connecting" });
    let f = run(d, 0.02, 0.2);
    expect(["thinking", "reading"]).toContain(f.mood);
    expect(f.accessories.head?.id).toBe("headset");
    d.emit({ type: "session", state: "live" });
    expect(run(d, 0.22, 0.3).mood).toBe("listening");
    d.emit({ type: "vera.speaking", on: true });
    expect(run(d, 0.32, 0.4).mood).toBe("talking");
    d.emit({ type: "session", state: "error" });
    expect(run(d, 0.42, 0.5).mood).toBe("sleepy");
  });

  it("investigating: magnifier and thinking/reading; calculator on a computing step", () => {
    const d = setup();
    d.emit({ type: "session", state: "live" });
    d.emit({ type: "investigation.start", investigationId: "inv-1" });
    let f = run(d, 0.02, 0.5);
    expect(f.accessories.hand?.id).toBe("magnifier");
    expect(f.mood).toBe("thinking");
    d.emit({ type: "step", step: mkStep(1, "Calculating total exposure", "running") });
    f = run(d, 0.52, 1);
    expect(f.accessories.hand?.id).toBe("calculator");
    expect(f.mood).toBe("typing");
    f = run(d, 1.02, 3.4);
    expect(f.accessories.hand?.id).toBe("magnifier");
  });

  it("found cheers, then a material issue leaves her worried; a new investigation clears it", () => {
    const d = setup();
    d.emit({ type: "session", state: "live" });
    d.emit({ type: "investigation.start", investigationId: "inv-1" });
    run(d, 0.02, 0.5);
    d.emit({ type: "result", result: mkResult({ issues: [{ id: "i", kind: "stale", severity: "material", text: "x", evidenceIds: [] }] }) });
    let f = run(d, 0.52, 1);
    expect(f.mood).toBe("celebrate");
    expect(f.accessories.hand).toBeNull();
    f = run(d, 1.02, 0.5 + 1.2);
    expect(f.expression.tint).toBe("alert");
    f = run(d, 1.72, 0.5 + FOUND_S + 0.3);
    expect(f.mood).toBe("worried");
    // Speaking takes her face back; then she's worried again.
    d.emit({ type: "vera.speaking", on: true });
    expect(run(d, 2.7, 2.8).mood).toBe("talking");
    d.emit({ type: "vera.speaking", on: false });
    expect(run(d, 2.82, 2.9).mood).toBe("worried");
    d.emit({ type: "investigation.start", investigationId: "inv-2" });
    expect(run(d, 2.92, 3).mood).toBe("thinking");
  });

  it("a conflict makes her skeptical", () => {
    const d = setup();
    d.emit({ type: "result", result: mkResult({ issues: [{ id: "i", kind: "conflict", severity: "watch", text: "x", evidenceIds: [] }] }) });
    expect(run(d, 0.02, FOUND_S + 0.2).mood).toBe("skeptical");
  });

  it("a tool error: an honest oops, then calm, never a cheer", () => {
    const d = setup();
    d.emit({ type: "investigation.start", investigationId: "inv-1" });
    run(d, 0.02, 0.3);
    d.emit({ type: "tool.error", investigationId: "inv-1", message: "Timed out" });
    let f = run(d, 0.32, 0.8);
    expect(f.mood).toBe("oops");
    expect(f.accessories.hand).toBeNull();
    f = run(d, 0.82, 2.5);
    expect(f.mood).toBe("idle");
    expect(f.expression.smile).toBeLessThan(0);
    f = run(d, 2.52, 5);
    expect(f.mood).toBeNull();
    expect(f.accessories.hand).toBeNull();
  });

  it("glasses while the evidence drawer is open, with a nod", () => {
    const d = setup();
    d.emit({ type: "evidence.open", evidence: mkResult().evidence[0]! });
    const f = run(d, 0.02, 0.3);
    expect(f.accessories.face?.id).toBe("glasses");
    expect(f.gesture?.kind).toBe("nod");
    d.emit({ type: "evidence.close" });
    expect(run(d, 0.32, 0.5).accessories.face).toBeNull();
  });

  it("visual.focus: travels and points (full), points without travel (professional), with a cooldown", () => {
    const anchors: AnchorRegistry = { get: (id) => (id === "v1" ? (new DOMRectReadOnlyish(800, 400, 200, 100) as unknown as DOMRectReadOnly) : null), list: () => ["v1"] };
    const d = new Director({ triggers: coreTriggers(), anchors });
    d.self = { x: 100, y: 100, r: 60 };
    d.frame(0, 1 / 60);
    d.emit({ type: "visual.focus", visualId: "v1" });
    let f = run(d, 0.02, 0.5);
    expect(f.locomotion?.to).toMatchObject({ anchorId: "v1" });
    expect(f.gaze!.x).toBeGreaterThan(0);
    f = run(d, 0.52, 2);
    expect(f.gesture?.kind).toBe("point");
    f = run(d, 2.02, 5);
    expect(f.locomotion).toBeNull();
    d.emit({ type: "visual.focus", visualId: "v1" });
    expect(d.has("gesture.point")).toBe(false); // cooldown
    d.setMode("professional");
    run(d, 5.02, 7);
    d.emit({ type: "visual.focus", visualId: "v1" });
    f = run(d, 7.02, 7.5);
    expect(f.locomotion).toBeNull();
    expect(f.gesture?.kind).toBe("point");
  });
});
