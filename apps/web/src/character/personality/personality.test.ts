import { describe, expect, it } from "vitest";
import type { Behavior, BehaviorContext, MotionMode, VeraEvent, WorldState } from "../kernel/types";
import { PRIORITY } from "../kernel/types";
import { initialWorld, reduceWorld } from "../kernel/world";
import { mkResult, mkStep } from "../kernel/testkit";
import { KONAMI, PERSONALITY_BEHAVIORS, RARE_CHANCE, allowedIn, createPersonality, dayBehaviorId, personalityTriggers, timeOfDay } from "./index";

function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function ctx(o: { t?: number; mode?: MotionMode; world?: WorldState; cursor?: { x: number; y: number } | null; rand?: () => number } = {}): BehaviorContext {
  return { t: o.t ?? 1, dt: 0.25, mode: o.mode ?? "full", world: o.world ?? initialWorld(), cursor: o.cursor ?? null, self: { x: 500, y: 400, r: 100 }, anchors: { get: () => null, list: () => [] }, rand: o.rand ?? mulberry(1) };
}

const at = (iso: string) => () => timeOfDay(new Date(iso));

/** Run a personality for `secs` of ticks, returning every behaviour it started. */
function simulate(secs: number, mode: MotionMode, clockIso = "2026-06-10T15:00:00", seed = 3): Behavior[] {
  const P = createPersonality({ clock: at(clockIso) });
  const rand = mulberry(seed);
  const out: Behavior[] = [];
  for (let t = 0; t < secs; t += 0.25) out.push(...(P.triggers[0]!.react({ type: "tick" }, ctx({ t, mode, rand })) ?? []));
  return out;
}

describe("personality", () => {
  it("exports triggers and every behaviour factory", () => {
    expect(personalityTriggers.length).toBeGreaterThan(0);
    expect(Object.keys(PERSONALITY_BEHAVIORS).length).toBeGreaterThan(20);
  });

  it("never claims priority at or above conversation", () => {
    for (const make of Object.values(PERSONALITY_BEHAVIORS)) expect(make().priority).toBeLessThan(PRIORITY.conversation);
    for (const mode of ["full", "professional", "reduced"] as const) for (const b of simulate(600, mode)) expect(b.priority).toBeLessThan(PRIORITY.conversation);
  });

  it("professional mode keeps only micro-expressions, gaze and nods; no eggs or comedy", () => {
    const P = createPersonality({ clock: at("2026-12-04T09:00:00") });
    const tr = P.triggers[0]!;
    const all: Behavior[] = [...simulate(900, "professional", "2026-12-04T09:00:00")];
    for (let i = 0; i < 7; i++) P.input.poke(1 + i * 0.1);
    for (const k of KONAMI) P.input.key(k);
    for (const k of "vera dance") P.input.key(k);
    P.input.transcript("thank you");
    all.push(...(tr.react({ type: "tick" }, ctx({ t: 2, mode: "professional" })) ?? []));
    all.push(...(tr.react({ type: "user.speaking", on: false }, ctx({ mode: "professional", rand: () => 0.1 })) ?? []));
    expect(all.length).toBeGreaterThan(0);
    for (const b of all) {
      expect(b.id).toMatch(/^(micro\.|gesture\.nod$|curious\.(glance|cursor)$|day\.focus$)/);
      expect(b.modes).toContain("professional");
    }
    expect(allowedIn("egg.konami", "professional")).toBe(false);
    expect(allowedIn("gesture.shrug", "professional")).toBe(false);
  });

  it("hidden inputs: konami → crown, 'vera dance', 7 pokes → a hat, 2 → giggle", () => {
    const P = createPersonality({ clock: at("2026-06-10T15:00:00") });
    const tr = P.triggers[0]!;
    const ids = (t: number) => (tr.react({ type: "tick" }, ctx({ t })) ?? []).map((b) => b.id);
    for (const k of KONAMI) P.input.key(k);
    expect(ids(1)).toContain("egg.konami");
    for (const k of "xx vera dance") P.input.key(k);
    expect(ids(2)).toContain("egg.dance");
    P.input.poke(3);
    P.input.poke(3.2);
    expect(ids(3.3)).toContain("cursor.giggle");
    for (let i = 0; i < 5; i++) P.input.poke(3.4 + i * 0.2);
    expect(ids(4.5)).toContain("egg.hat");
    // Lab events reach the same inputs.
    tr.react({ type: "lab", name: "personality.transcript", payload: "Is that right?" }, ctx({ t: 5 }));
    expect(ids(5.1)).toContain("gesture.tilt");
  });

  it("easter-egg rarity is bounded (< 1/200 per eligible moment)", () => {
    expect(RARE_CHANCE).toBeLessThan(1 / 200);
    // 20 hours of idle: count eligible moments (idle beats) vs rare ones.
    const bs = simulate(20 * 3600, "full", "2026-06-10T15:00:00", 11);
    const rare = bs.filter((b) => b.id.startsWith("egg.rare")).length;
    const beats = bs.filter((b) => /^(idle\.|day\.(coffee|focus|friday)|egg\.rare)/.test(b.id)).length;
    expect(beats).toBeGreaterThan(1000);
    expect(rare / beats).toBeLessThan(1 / 200);
    // No other eggs fire on their own (outside December / the birthday).
    expect(bs.filter((b) => b.id.startsWith("egg.") && !b.id.startsWith("egg.rare"))).toHaveLength(0);
  });

  it("time of day is deterministic given a clock", () => {
    const d = (iso: string) => timeOfDay(new Date(iso));
    expect(d("2026-12-04T08:30:00").part).toBe("morning");
    expect(d("2026-12-04T15:00:00").part).toBe("afternoon");
    expect(d("2026-12-04T15:00:00").fridayAfternoon).toBe(true); // a Friday
    expect(d("2026-12-03T15:00:00").fridayAfternoon).toBe(false);
    expect(d("2026-12-04T19:00:00").part).toBe("evening");
    expect(d("2026-12-04T23:10:00").part).toBe("late");
    expect(d("2026-11-24T12:00:00").birthday).toBe(true);
    expect(dayBehaviorId(d("2026-12-04T08:30:00"), 0)).toBe("day.coffee");
    expect(dayBehaviorId(d("2026-12-04T15:00:00"), 0)).toBe("day.friday");
    expect(dayBehaviorId(d("2026-12-03T15:00:00"), 0)).toBe("day.focus");
    expect(dayBehaviorId(d("2026-12-04T19:00:00"), 0)).toBe("day.lamp");
    expect(dayBehaviorId(d("2026-12-04T23:10:00"), 30)).toBe(null);
    expect(dayBehaviorId(d("2026-12-04T23:10:00"), 90)).toBe("day.sleepy");
    // Same clock, same seed → same behaviours.
    expect(simulate(300, "full", "2026-12-04T08:30:00", 5).map((b) => b.id)).toEqual(simulate(300, "full", "2026-12-04T08:30:00", 5).map((b) => b.id));
    expect(simulate(300, "full", "2026-12-04T08:30:00", 5).map((b) => b.id)).toContain("day.coffee");
  });

  it("pauses instantly when something real starts, and never shows operational meaning", () => {
    let w = initialWorld();
    const idle = PERSONALITY_BEHAVIORS["idle.hum"]!();
    idle.start?.(ctx({ t: 0 }));
    expect(idle.update(ctx({ t: 1, world: w }))).not.toBe("done");
    w = reduceWorld(w, { type: "step", step: mkStep(1, "Reading the rent roll", "running", { system: "accounting" }) }, 1);
    expect(idle.update(ctx({ t: 1.1, world: w }))).toBe("done");
    const P = createPersonality({ clock: at("2026-06-10T15:00:00") });
    expect(P.triggers[0]!.react({ type: "tick" }, ctx({ t: 30, world: w }))).toBeUndefined();
    // Idle excursions never use the moods that mean work or a finding.
    for (const b of simulate(3600, "full")) {
      const pose = (b.start?.(ctx({ t: 0 })), b.update(ctx({ t: 0.5 })));
      if (pose !== "done" && b.id.startsWith("idle.life")) expect(["happy", "listening"]).toContain(pose.mood);
    }
  });

  it("gestures follow real events: shrug only on a not-found result, nod in a pause", () => {
    const tr = createPersonality().triggers[0]!;
    const notFound: VeraEvent = { type: "result", result: mkResult({ claims: [], coverage: { state: "unavailable", note: "Nothing named “Xyz” in the records." } }) };
    expect((tr.react(notFound, ctx()) ?? []).map((b) => b.id)).toContain("gesture.shrug");
    expect((tr.react({ type: "result", result: mkResult() }, ctx()) ?? []).map((b) => b.id)).not.toContain("gesture.shrug");
    expect((tr.react({ type: "user.speaking", on: false }, ctx({ rand: () => 0.1 })) ?? []).map((b) => b.id)).toContain("gesture.nod");
  });
});
