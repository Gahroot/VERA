import { describe, expect, test } from "vitest";
import { PEW_MOODS, advancePew, makePewBody, paintPew, type PewFrame, type PewPainter } from "../engine";
import { VERA_PEW } from "../veraLife";
import type { AccessoryAnim, BehaviorContext, PoseRequest, VeraEvent, WorldState } from "../kernel/types";
import { ACCESSORIES, ACCESSORY_SLOTS, makeAccessoryAnim, makeAccessoryTriggers, stepAccessory } from "./index";

function recorder() {
  let calls = 0;
  let bad = 0;
  const check = (...args: unknown[]) => {
    calls++;
    for (const x of args) {
      if (typeof x === "number" && !Number.isFinite(x)) bad++;
      if (Array.isArray(x)) for (const v of x as number[]) if (!Number.isFinite(v)) bad++;
    }
  };
  const painter: PewPainter = { dot: check, glow: check, oval: check, line: check, poly: check, shadow: check };
  return { painter, get calls() { return calls; }, get bad() { return bad; }, reset() { calls = 0; bad = 0; } };
}

/** A frame of VERA at size S in `mood`, after a little life. */
function frameAt(S: number, mood: (typeof PEW_MOODS)[number], seconds = 0.6): { frame: PewFrame; t: number } {
  const B = makePewBody(S);
  let t = 0;
  for (let i = 0; i < seconds * 60; i++) {
    t += 1 / 60;
    advancePew(B, t, 1 / 60, mood);
  }
  let F = null as PewFrame | null;
  const { painter } = recorder();
  paintPew(B, t, mood, VERA_PEW, painter, (f) => {
    // Freeze the frame's projection (face/view share one output object).
    F = { ...f };
  });
  return { frame: F!, t };
}

describe("accessory library", () => {
  test("ids unique, valid slots, contexts given, required set present", () => {
    const ids = ACCESSORIES.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of ACCESSORIES) {
      expect(ACCESSORY_SLOTS).toContain(d.slot);
      expect(d.contexts.length).toBeGreaterThan(0);
    }
    for (const id of ["glasses", "magnifier", "calculator", "headset", "detective-hat", "hard-hat", "grad-cap", "shield", "radar", "conductor-baton", "coffee", "umbrella", "crown"]) expect(ids).toContain(id);
    expect(ACCESSORIES.length).toBeGreaterThanOrEqual(17);
    expect(ACCESSORIES.filter((d) => d.playful).map((d) => d.id).sort()).toEqual(["crown", "party-hat"]);
  });

  test("one accessory per slot in any combination: each def claims exactly one slot", () => {
    const bySlot = new Map<string, string[]>();
    for (const d of ACCESSORIES) bySlot.set(d.slot, [...(bySlot.get(d.slot) ?? []), d.id]);
    // The hats share the head slot, so two hats can never be worn together.
    expect(bySlot.get("head")).toEqual(expect.arrayContaining(["detective-hat", "hard-hat", "grad-cap", "crown", "party-hat", "headset"]));
  });

  test("every accessory paints finite values at 40/96/420 px, enter 0..1.2, every mood", () => {
    const rec = recorder();
    for (const S of [40, 96, 420]) {
      for (const mood of PEW_MOODS) {
        const B = makePewBody(S);
        let t = 0;
        for (let i = 0; i < 20; i++) {
          t += 1 / 60;
          advancePew(B, t, 1 / 60, mood);
        }
        const anims = new Map<string, AccessoryAnim>(ACCESSORIES.map((d) => [d.id, makeAccessoryAnim()]));
        paintPew(B, t, mood, VERA_PEW, rec.painter, (F) => {
          for (const d of ACCESSORIES) {
            const a = anims.get(d.id)!;
            for (const enter of [0, 0.1, 0.5, 0.9, 1, 1.2]) {
              a.enter = enter;
              a.age += 0.37;
              a.t = t + a.age;
              a.bodyVel = { x: Math.sin(a.age), y: Math.cos(a.age * 1.3) };
              d.update?.(a, 1 / 60);
              d.paint(F, a, VERA_PEW, rec.painter);
              for (const v of Object.values(a.params)) if (typeof v === "number") expect(Number.isFinite(v)).toBe(true);
            }
          }
        });
        expect(rec.bad, `${S}px ${mood}`).toBe(0);
      }
    }
    expect(rec.calls).toBeGreaterThan(1000);
  });

  test("each accessory draws something when shown and nothing when gone", () => {
    const { frame } = frameAt(220, "idle");
    for (const d of ACCESSORIES) {
      const rec = recorder();
      const a = makeAccessoryAnim();
      for (let i = 0; i < 60; i++) stepAccessory(d, a, true, i / 60, 1 / 60);
      d.paint(frame, a, VERA_PEW, rec.painter);
      expect(rec.calls, d.id).toBeGreaterThan(8);
      for (let i = 0; i < 90; i++) stepAccessory(d, a, false, 1 + i / 60, 1 / 60);
      expect(a.enter, d.id).toBe(0);
    }
  });

  test("enter springs past 1 (pop) and exits without going negative", () => {
    const d = ACCESSORIES[0]!;
    const a = makeAccessoryAnim();
    let peak = 0;
    for (let i = 0; i < 60; i++) {
      stepAccessory(d, a, true, i / 60, 1 / 60);
      peak = Math.max(peak, a.enter);
    }
    expect(peak).toBeGreaterThan(1.05);
    let low = 1;
    for (let i = 0; i < 60; i++) {
      stepAccessory(d, a, false, 1 + i / 60, 1 / 60);
      low = Math.min(low, a.enter);
    }
    expect(low).toBeGreaterThanOrEqual(0);
  });

  test("paint cost stays under 0.6 ms per accessory at 420 px (recording painter)", () => {
    const { frame, t } = frameAt(420, "idle");
    const { painter } = recorder();
    for (const d of ACCESSORIES) {
      const a = makeAccessoryAnim();
      a.enter = 1;
      for (let i = 0; i < 20; i++) d.paint(frame, a, VERA_PEW, painter);
      const n = 200;
      const t0 = performance.now();
      for (let i = 0; i < n; i++) {
        a.t = t + i / 60;
        a.age = 2 + i / 60;
        d.paint(frame, a, VERA_PEW, painter);
      }
      expect((performance.now() - t0) / n, d.id).toBeLessThan(0.6);
    }
  });
});

// ───────────── triggers ─────────────

function world(over: Partial<WorldState> = {}): WorldState {
  return {
    session: "live", micOn: true, userSpeaking: false, veraSpeaking: false, investigation: null, steps: [], tasks: [], knowledge: [],
    result: null, materialIssues: [], conflict: false, evidenceOpen: null, lastEventAt: 0, ...over,
  };
}
function ctx(t: number, w: WorldState, mode: BehaviorContext["mode"] = "full"): BehaviorContext {
  return { t, dt: 0.25, mode, world: w, cursor: null, self: { x: 0, y: 0, r: 100 }, anchors: { get: () => null, list: () => [] }, rand: () => 0.5 };
}
function result(over: Record<string, unknown> = {}) {
  return {
    investigationId: "inv1", tool: "portfolio_briefing", interpreted: { question: "", entities: [], period: "", asOf: "" }, headline: "", spoken: "", claims: [], calcs: [], evidence: [], issues: [], visuals: [],
    followUps: [], coverage: { state: "complete" as const, note: "" }, elapsedMs: 1, ...over,
  } as unknown as Extract<VeraEvent, { type: "result" }>["result"];
}
function fire(e: VeraEvent | { type: "tick" }, c: BehaviorContext, triggers = makeAccessoryTriggers({ hour: () => 14 })) {
  return triggers.flatMap((tr) => tr.react(e, c) ?? []);
}
const worn = (p: PoseRequest | "done") => (p === "done" ? null : Object.values(p.accessories ?? {})[0]?.id);

describe("accessory triggers (real events only)", () => {
  test("lab events, ticks and unrelated events start nothing", () => {
    const c = ctx(1, world());
    const quiet: (VeraEvent | { type: "tick" })[] = [
      { type: "lab", name: "baton", payload: { tool: "portfolio_briefing" } },
      { type: "tick" },
      { type: "mic", on: true },
      { type: "session", state: "live" },
      { type: "investigation.start", investigationId: "x", tool: "tenant_exposure" },
      { type: "investigation.start", investigationId: "x" },
      { type: "step", step: { investigationId: "x", seq: 1, label: "Reading", state: "running" } },
      { type: "visual.focus", visualId: "nope" },
      { type: "result", result: result({ tool: "tenant_exposure" }) },
    ];
    for (const e of quiet) expect(fire(e, c), e.type).toEqual([]);
  });

  test("behaviours claim accessory.<slot> at operation priority", () => {
    const c = ctx(1, world({ investigation: { id: "i", tool: "cross_system_check", startedAt: 0 } }));
    const [b] = fire({ type: "investigation.start", investigationId: "i", tool: "cross_system_check" }, c);
    expect(b!.channels).toEqual(["accessory.head"]);
    expect(b!.priority).toBe(60);
    expect(worn(b!.update(c))).toBe("detective-hat");
  });

  test("tool starts map to accessories and end with their result", () => {
    const map = { cross_system_check: "detective-hat", portfolio_briefing: "radar", cost_anomalies: "hard-hat", scenario_analysis: "calculator" };
    for (const [tool, id] of Object.entries(map)) {
      const w = world({ investigation: { id: "inv1", tool, startedAt: 0 } });
      const [b] = fire({ type: "investigation.start", investigationId: "inv1", tool }, ctx(0, w));
      expect(worn(b!.update(ctx(1, w)))).toBe(id);
      const done = world({ investigation: { id: "inv1", tool, startedAt: 0 }, result: result({ tool }) });
      b!.update(ctx(2, done));
      expect(b!.update(ctx(5, done))).toBe("done");
    }
  });

  test("baton only for real task steps, and only while tasks run", () => {
    const task = { id: "t1", label: "Checking receivables", phase: "started" as const, stepsDone: 0 };
    const running = world({ tasks: [{ id: "t1", label: "x", phase: "step", stepsDone: 1, startedAt: 0 }] });
    const [b] = fire({ type: "step", step: { investigationId: "i", seq: 1, label: "x", state: "running", task } }, ctx(0, running));
    expect(b!.channels).toEqual(["accessory.hand"]);
    const p = b!.update(ctx(1, running));
    expect(worn(p)).toBe("conductor-baton");
    expect(p !== "done" && p.accessories?.hand?.params?.tasks).toBe(1);
    const finished = world({ tasks: [{ id: "t1", label: "x", phase: "done", stepsDone: 3, startedAt: 0, endedAt: 2 }] });
    expect(b!.update(ctx(3, finished))).toBe("done");
    expect(fire({ type: "step", step: { investigationId: "i", seq: 2, label: "x", state: "done", task: { ...task, phase: "done" } } }, ctx(0, running))).toEqual([]);
  });

  test("results: material risk → umbrella, conflict → detective hat, flawless briefing → party hat (playful)", () => {
    const c = ctx(0, world());
    const material = fire({ type: "result", result: result({ tool: "debt_maturities", issues: [{ id: "a", kind: "partial", severity: "material", text: "", evidenceIds: [] }] }) }, c);
    expect(material.map((b) => worn(b.update(c)))).toEqual(["umbrella"]);
    const conflict = fire({ type: "result", result: result({ tool: "x", issues: [{ id: "a", kind: "conflict", severity: "watch", text: "", evidenceIds: [] }] }) }, c);
    expect(conflict.map((b) => worn(b.update(c)))).toEqual(["detective-hat"]);
    const party = fire({ type: "result", result: result() }, c);
    expect(party.map((b) => worn(b.update(c)))).toEqual(["party-hat"]);
    expect(party[0]!.modes).toEqual(["full"]);
    expect(material[0]!.update(ctx(6, world()))).toBe("done");
  });

  test("grad cap only on focus of a real explainer visual", () => {
    const w = world({ result: result({ visuals: [{ type: "explainer", id: "ex1", title: "How", steps: [] }, { type: "kpis", id: "k", title: "", tiles: [] }] }) });
    const tr = makeAccessoryTriggers({ hour: () => 14 });
    const [b] = fire({ type: "visual.focus", visualId: "ex1" }, ctx(0, w), tr);
    expect(worn(b!.update(ctx(1, w)))).toBe("grad-cap");
    expect(fire({ type: "visual.focus", visualId: "k" }, ctx(2, w), tr)).toEqual([]);
    expect(b!.update(ctx(2, w))).toBe("done");
  });

  test("glasses while evidence is open", () => {
    const ev = { id: "e1", system: "documents" as const, recordType: "lease", file: "", locator: "", excerpt: "", asOf: "", title: "" };
    const [b] = fire({ type: "evidence.open", evidence: ev }, ctx(0, world({ evidenceOpen: ev })));
    expect(worn(b!.update(ctx(1, world({ evidenceOpen: ev }))))).toBe("glasses");
    expect(b!.update(ctx(2, world()))).toBe("done");
  });

  test("coffee: mornings after real quiet, ambient priority, ends on activity", () => {
    let hour = 8;
    const tr = makeAccessoryTriggers({ hour: () => hour, coffeeAfter: 60 });
    const w = world();
    expect(fire({ type: "mic", on: true }, ctx(0, w), tr)).toEqual([]);
    expect(fire({ type: "tick" }, ctx(30, w), tr)).toEqual([]);
    const [b] = fire({ type: "tick" }, ctx(61, w), tr);
    expect(b!.priority).toBe(10);
    expect(worn(b!.update(ctx(62, w)))).toBe("coffee");
    fire({ type: "user.typing", on: true }, ctx(70, w), tr);
    expect(b!.update(ctx(70.1, w))).toBe("done");
    // Not in the afternoon, and not mid-investigation.
    hour = 15;
    expect(fire({ type: "tick" }, ctx(500, w), tr)).toEqual([]);
    hour = 8;
    expect(fire({ type: "tick" }, ctx(500, world({ investigation: { id: "i", startedAt: 0 } })), tr)).toEqual([]);
  });
});
