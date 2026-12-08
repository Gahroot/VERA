/**
 * VERA's personality as small composable behaviours: each claims a few
 * channels at ambient or personality priority (so anything real, from
 * conversation up, always wins), eases in and out, and never says anything
 * operational (no "found", no tasks, no progress).
 */
import type { Behavior, BehaviorContext, Channel, ExpressionLayer, MotionMode, PewMood, PoseRequest } from "../kernel/types";
import { PRIORITY } from "../kernel/types";

const FULL: MotionMode[] = ["full"];
const CALM: MotionMode[] = ["full", "professional"];
const STILL_OK: MotionMode[] = ["full", "reduced"];

export function smooth(e0: number, e1: number, x: number): number {
  const k = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return k * k * (3 - 2 * k);
}

/** Something real is going on: an investigation running, someone speaking. Idle life steps aside at once. */
export function busy(ctx: BehaviorContext): boolean {
  const w = ctx.world;
  return (!!w.investigation && !w.result) || w.userSpeaking || w.veraSpeaking || w.evidenceOpen !== null;
}

interface Spec {
  id: string;
  channels: Channel[];
  priority?: number;
  modes: MotionMode[];
  /** Seconds; Infinity runs until `pose` returns "done". */
  dur: number;
  /** Ease in/out seconds. */
  ease?: number;
  /** Only while nothing real is happening (ends the moment something starts). */
  idle?: boolean;
  interruptible?: boolean;
  pose(age: number, env: number, ctx: BehaviorContext): PoseRequest | "done";
}

function make(s: Spec): Behavior {
  let t0 = Number.NaN;
  const ease = s.ease ?? 0.25;
  return {
    id: s.id,
    channels: s.channels,
    priority: s.priority ?? PRIORITY.personality,
    interruptible: s.interruptible ?? true,
    modes: s.modes,
    start(ctx) {
      t0 = ctx.t;
    },
    update(ctx) {
      if (Number.isNaN(t0)) t0 = ctx.t;
      const age = ctx.t - t0;
      if (s.idle && busy(ctx)) return "done";
      if (age > s.dur) return "done";
      const env = smooth(0, ease, age) * (Number.isFinite(s.dur) ? 1 - smooth(s.dur - ease, s.dur, age) : 1);
      return s.pose(age, env, ctx);
    },
  };
}

const bump = (age: number, dur: number) => (age < 0 || age > dur ? 0 : Math.sin((Math.PI * age) / dur));
const ex = (e: Partial<ExpressionLayer>): Partial<ExpressionLayer> => e;

// ── micro-expressions (full + professional) ─────────────────

export function browFlick(side: "left" | "right" | "both" = "both"): Behavior {
  return make({
    id: "micro.brow",
    channels: ["expression"],
    modes: CALM,
    dur: 0.6,
    ease: 0.1,
    pose: (age) => {
      const b = 0.4 * bump(age, 0.6);
      return { expression: ex({ browL: side !== "right" ? b : 0, browR: side !== "left" ? b : 0 }) };
    },
  });
}

export function asymSmile(side: "left" | "right" = "left"): Behavior {
  return make({
    id: "micro.smile",
    channels: ["expression"],
    modes: CALM,
    dur: 1.8,
    ease: 0.4,
    pose: (_a, env) => ({ expression: ex({ smile: 0.2 * env, squintL: (side === "left" ? 0.18 : 0.05) * env, squintR: (side === "right" ? 0.18 : 0.05) * env, browL: side === "left" ? 0.1 * env : 0 }) }),
  });
}

/** Little saccades while the user talks; ends when they stop. */
export function eyeDarts(rand: () => number = Math.random): Behavior {
  let next = 0;
  let from = { x: 0, y: 0 };
  let to = { x: 0, y: 0 };
  let at = 0;
  return make({
    id: "micro.eye-darts",
    channels: ["expression"],
    modes: CALM,
    dur: Number.POSITIVE_INFINITY,
    pose: (age, env, ctx) => {
      if (!ctx.world.userSpeaking) return "done";
      if (age >= next) {
        from = to;
        to = { x: (rand() - 0.5) * 0.24, y: (rand() - 0.5) * 0.12 };
        at = age;
        next = age + 0.6 + rand() * 0.9;
      }
      const k = smooth(0, 0.08, age - at); // saccades are quick
      return { expression: ex({ eyeDart: { x: (from.x + (to.x - from.x) * k) * env, y: (from.y + (to.y - from.y) * k) * env } }) };
    },
  });
}

/** A beat of thought before answering. */
export function thoughtfulSquint(): Behavior {
  return make({
    id: "micro.squint",
    channels: ["expression"],
    modes: CALM,
    dur: 1.1,
    ease: 0.3,
    pose: (_a, env) => ({ expression: ex({ squintL: 0.38 * env, squintR: 0.26 * env, browL: -0.18 * env, browR: 0.05 * env, eyeDart: { x: -0.1 * env, y: -0.12 * env } }) }),
  });
}

// ── contextual gestures ─────────────────────────────────────

export function nod(amount = 0.5): Behavior {
  return make({ id: "gesture.nod", channels: ["gesture"], modes: CALM, dur: 0.8, ease: 0.15, pose: (age) => ({ gesture: { kind: "nod", amount: amount * bump(age, 0.8) } }) });
}

export function tilt(dir: 1 | -1 = 1): Behavior {
  return make({ id: "gesture.tilt", channels: ["gesture", "expression"], modes: FULL, dur: 1.8, ease: 0.4, pose: (_a, env) => ({ gesture: { kind: "tilt", angle: 0.16 * dir * env }, expression: ex({ browR: 0.3 * env }) }) });
}

/** On a real "not found" result only. */
export function shrug(): Behavior {
  return make({ id: "gesture.shrug", channels: ["gesture", "expression"], modes: FULL, dur: 1.5, ease: 0.3, pose: (age, env) => ({ gesture: { kind: "shrug", amount: bump(age, 1.5) }, expression: ex({ browL: 0.35 * env, browR: 0.35 * env, smile: -0.08 * env }) }) });
}

/** A little bow (on a "thank you" in the transcript). */
export function bow(): Behavior {
  return make({ id: "gesture.bow", channels: ["gesture", "expression"], modes: FULL, dur: 1.4, ease: 0.3, pose: (age, env) => ({ gesture: { kind: "lean", x: 0, y: 0.55 * bump(age, 1.4) }, expression: ex({ blink: 0.7 * bump(age, 1.4), smile: 0.3 * env }) }) });
}

// ── curiosity & the cursor ──────────────────────────────────

export function glance(target: { x: number; y: number } | { anchorId: string }, dur = 1.3): Behavior {
  return make({ id: "curious.glance", channels: ["gaze"], priority: PRIORITY.ambient, modes: CALM, dur, ease: 0.2, pose: () => ({ gaze: target }) });
}

function rel(ctx: BehaviorContext): { x: number; y: number; d: number } | null {
  const c = ctx.cursor;
  if (!c) return null;
  const dx = (c.x - ctx.self.x) / ctx.self.r;
  const dy = (c.y - ctx.self.y) / ctx.self.r;
  return { x: dx, y: dy, d: Math.hypot(dx, dy) };
}

/** Eyes follow the cursor while it's near; let go when it leaves. */
export function followCursor(): Behavior {
  let far = 0;
  return make({
    id: "curious.cursor",
    channels: ["gaze"],
    priority: PRIORITY.ambient,
    modes: CALM,
    dur: Number.POSITIVE_INFINITY,
    pose: (_a, _e, ctx) => {
      const p = rel(ctx);
      far = !p || p.d > 4.5 ? far + ctx.dt : 0;
      if (far > 0.6) return "done";
      if (!p) return {};
      return { gaze: { x: Math.max(-1, Math.min(1, p.x / 3)), y: Math.max(-1, Math.min(1, p.y / 3)) } };
    },
  });
}

/** The cursor rushed at her: eyes wide, lean back. */
export function startle(from: { x: number; y: number }): Behavior {
  const n = Math.hypot(from.x, from.y) || 1;
  return make({
    id: "curious.startle",
    channels: ["expression", "gesture", "gaze"],
    modes: FULL,
    dur: 1.0,
    ease: 0.06,
    pose: (age, env) => ({
      expression: ex({ browL: 0.8 * env, browR: 0.8 * env, squintL: 0, squintR: 0, eyeDart: { x: (from.x / n) * 0.1 * env, y: (from.y / n) * 0.1 * env } }),
      gesture: { kind: "lean", x: (-from.x / n) * 0.6 * bump(age, 1), y: (-from.y / n) * 0.3 * bump(age, 1) },
      gaze: { x: from.x / n, y: from.y / n },
    }),
  });
}

/** The cursor hovers close and calm: she leans in, interested. */
export function leanToward(): Behavior {
  return make({
    id: "curious.lean",
    channels: ["gesture", "expression"],
    priority: PRIORITY.ambient,
    modes: FULL,
    dur: Number.POSITIVE_INFINITY,
    ease: 0.5,
    pose: (_a, env, ctx) => {
      const p = rel(ctx);
      if (!p || p.d > 2) return "done";
      return { gesture: { kind: "lean", x: (p.x / Math.max(1, p.d)) * 0.35 * env, y: (p.y / Math.max(1, p.d)) * 0.2 * env }, expression: ex({ smile: 0.12 * env, browL: 0.18 * env, browR: 0.12 * env }) };
    },
  });
}

/** Two pokes: a giggle wobble. */
export function giggle(): Behavior {
  return make({ id: "cursor.giggle", channels: ["gesture", "expression"], modes: FULL, dur: 1.2, ease: 0.1, pose: (age, env) => ({ gesture: { kind: "bounce", amount: 0.35 * env * Math.abs(Math.sin(age * 14)) }, expression: ex({ smile: 0.4 * env, squintL: 0.55 * env, squintR: 0.55 * env }) }) });
}

/** Poked again and again: shy, looks down and away, a warm glow. */
export function shy(away: 1 | -1 = 1): Behavior {
  return make({ id: "cursor.shy", channels: ["gaze", "expression", "gesture"], modes: FULL, dur: 2.6, ease: 0.35, pose: (_a, env) => ({ gaze: { x: 0.6 * away, y: 0.5 }, expression: ex({ squintL: 0.3 * env, squintR: 0.3 * env, smile: 0.15 * env, glowBoost: 0.3 * env }), gesture: { kind: "lean", x: 0.3 * away * env, y: 0.1 * env } }) });
}

// ── idle life ───────────────────────────────────────────────

/** One of Pew's home-life excursions (homeLife.ts): a mood held briefly. */
export function lifeExcursion(mood: PewMood, ms: number): Behavior {
  return make({ id: `idle.life.${mood}`, channels: ["mood"], priority: PRIORITY.ambient, modes: FULL, idle: true, dur: ms / 1000, ease: 0.3, pose: () => ({ mood }) });
}

export function tidyAccessories(): Behavior {
  return make({
    id: "idle.tidy",
    channels: ["gaze", "gesture", "expression"],
    priority: PRIORITY.ambient,
    modes: FULL,
    idle: true,
    dur: 3,
    ease: 0.4,
    pose: (age, env) => {
      const side = age < 1.5 ? 1 : -1;
      return { gaze: { x: 0.45 * side, y: 0.55 }, gesture: { kind: "tilt", angle: -0.08 * side * env }, expression: ex({ browL: 0.1 * env, smile: 0.08 * env }) };
    },
  });
}

/** Leafing through an imaginary ledger: idle-only, never during real work. */
export function imaginaryLedger(): Behavior {
  return make({ id: "idle.ledger", channels: ["mood", "accessory.face"], priority: PRIORITY.ambient, modes: FULL, idle: true, dur: 5, ease: 0.4, pose: () => ({ mood: "reading", accessories: { face: { id: "glasses" } } }) });
}

export function stretch(): Behavior {
  return make({ id: "idle.stretch", channels: ["gesture", "expression"], priority: PRIORITY.ambient, modes: FULL, idle: true, dur: 2.4, ease: 0.5, pose: (age, env) => ({ gesture: { kind: "lean", x: 0.1 * Math.sin(age * 2), y: -0.8 * env }, expression: ex({ blink: 0.85 * env, smile: 0.2 * env }) }) });
}

export function hum(): Behavior {
  return make({ id: "idle.hum", channels: ["gesture", "expression", "accessory.orbit"], priority: PRIORITY.ambient, modes: FULL, idle: true, dur: 4.5, ease: 0.5, pose: (age, env) => ({ gesture: { kind: "tilt", angle: 0.07 * Math.sin(age * 2.6) * env }, expression: ex({ smile: 0.18 * env, squintL: 0.3 * env, squintR: 0.3 * env }), accessories: { orbit: { id: "hum-dots" } } }) });
}

// ── time of day ─────────────────────────────────────────────

export function morningCoffee(): Behavior {
  return make({ id: "day.coffee", channels: ["accessory.hand", "expression"], priority: PRIORITY.ambient, modes: STILL_OK, idle: true, dur: 9, ease: 0.5, pose: (age, env) => ({ accessories: { hand: { id: "coffee", params: { sip: bump((age % 3) - 1.6, 0.9) } } }, expression: ex({ squintL: 0.3 * bump((age % 3) - 1.6, 0.9), squintR: 0.3 * bump((age % 3) - 1.6, 0.9), smile: 0.12 * env }) }) });
}

export function focusedAfternoon(): Behavior {
  return make({ id: "day.focus", channels: ["expression"], priority: PRIORITY.ambient, modes: CALM, idle: true, dur: 8, ease: 1, pose: (_a, env) => ({ expression: ex({ squintL: 0.12 * env, squintR: 0.12 * env, browL: -0.08 * env, browR: -0.08 * env }) }) });
}

/** Evening: a little desk lamp and a dimmer glow, while the evening lasts and nothing's going on. */
export function eveningLamp(stillEvening: () => boolean): Behavior {
  return make({ id: "day.lamp", channels: ["accessory.ground"], priority: PRIORITY.ambient, modes: STILL_OK, idle: true, dur: Number.POSITIVE_INFINITY, ease: 0.8, pose: () => (stillEvening() ? { accessories: { ground: { id: "desk-lamp" } } } : "done") });
}

/** After 22:00, idle and quiet: she dozes (until anything happens). */
export function lateSleepy(stillQuiet: () => boolean): Behavior {
  return make({ id: "day.sleepy", channels: ["mood"], priority: PRIORITY.ambient, modes: STILL_OK, idle: true, dur: Number.POSITIVE_INFINITY, pose: () => (stillQuiet() ? { mood: "sleepy" } : "done") });
}

export function fridayRelief(): Behavior {
  return make({ id: "day.friday", channels: ["mood", "expression", "gesture"], priority: PRIORITY.ambient, modes: FULL, idle: true, dur: 3, ease: 0.4, pose: (age, env) => ({ mood: "happy", expression: ex({ smile: 0.25 * env, glowBoost: 0.2 * env }), gesture: { kind: "bounce", amount: 0.2 * bump(age, 1.2) } }) });
}

// ── easter eggs (full mode only) ────────────────────────────

/** Hats from the accessories library (crown is kept for the Konami code). */
export const HATS = ["party-hat", "detective-hat", "hard-hat", "grad-cap"] as const;

export function tryOnHat(hat: string): Behavior {
  return make({ id: "egg.hat", channels: ["accessory.head", "mood"], modes: FULL, idle: true, dur: 5, ease: 0.3, pose: (age) => ({ accessories: { head: { id: hat } }, mood: age < 1.2 ? "celebrate" : "happy" }) });
}

export function dance(): Behavior {
  return make({ id: "egg.dance", channels: ["mood", "gesture", "expression", "accessory.orbit"], modes: FULL, idle: true, dur: 6, ease: 0.3, pose: (age, env) => ({ mood: "celebrate", gesture: { kind: "tilt", angle: 0.2 * Math.sin(age * 6) * env }, expression: ex({ smile: 0.4 * env, glowBoost: 0.3 * env }), accessories: { orbit: { id: "music-notes" } } }) });
}

export function konamiCrown(): Behavior {
  return make({ id: "egg.konami", channels: ["accessory.head", "mood", "expression"], modes: FULL, idle: true, dur: 7, ease: 0.3, pose: (age, env) => ({ accessories: { head: { id: "crown" } }, mood: age < 2.2 ? "celebrate" : "happy", expression: ex({ glowBoost: 0.6 * env, smile: 0.3 * env }) }) });
}

export function firstSnow(): Behavior {
  return make({ id: "egg.snow", channels: ["accessory.orbit", "gaze", "expression"], modes: FULL, idle: true, dur: 8, ease: 0.6, pose: (_a, env) => ({ accessories: { orbit: { id: "snow" } }, gaze: { x: 0.1, y: -0.8 }, expression: ex({ browL: 0.4 * env, browR: 0.4 * env, smile: 0.3 * env }) }) });
}

export function birthday(): Behavior {
  return make({ id: "egg.birthday", channels: ["accessory.head", "mood", "expression"], modes: FULL, idle: true, dur: 6, ease: 0.4, pose: (age, env) => ({ accessories: { head: { id: "party-hat" } }, mood: age < 2 ? "celebrate" : "happy", expression: ex({ glowBoost: 0.4 * env }) }) });
}

export function rareWink(): Behavior {
  return make({ id: "egg.rare.wink", channels: ["expression"], modes: FULL, idle: true, dur: 1.2, ease: 0.15, pose: (age, env) => ({ expression: ex({ squintL: bump(age - 0.2, 0.6), smile: 0.3 * env, glowBoost: 0.2 * env }) }) });
}

export function rareSparkle(): Behavior {
  return make({ id: "egg.rare.sparkle", channels: ["mood", "expression"], modes: FULL, idle: true, dur: 2, ease: 0.2, pose: (age, env) => ({ mood: "happy", expression: ex({ glowBoost: 0.7 * bump(age, 2), smile: 0.2 * env }) }) });
}

/** Every behaviour by id, for the lab's buttons. */
export const PERSONALITY_BEHAVIORS: Record<string, () => Behavior> = {
  "micro.brow": () => browFlick("both"),
  "micro.smile": () => asymSmile("left"),
  "micro.squint": thoughtfulSquint,
  "gesture.nod": () => nod(0.6),
  "gesture.tilt": () => tilt(1),
  "gesture.shrug": shrug,
  "gesture.bow": bow,
  "curious.glance": () => glance({ x: 0.8, y: -0.3 }),
  "curious.startle": () => startle({ x: 1, y: -0.2 }),
  "cursor.giggle": giggle,
  "cursor.shy": () => shy(1),
  "idle.life.happy": () => lifeExcursion("happy", 2600),
  "idle.life.thinking": () => lifeExcursion("thinking", 3200),
  "idle.tidy": tidyAccessories,
  "idle.ledger": imaginaryLedger,
  "idle.stretch": stretch,
  "idle.hum": hum,
  "day.coffee": morningCoffee,
  "day.focus": focusedAfternoon,
  "day.friday": fridayRelief,
  "day.lamp": () => {
    const end = Date.now() + 12000;
    return eveningLamp(() => Date.now() < end);
  },
  "day.sleepy": () => {
    const end = Date.now() + 8000;
    return lateSleepy(() => Date.now() < end);
  },
  "egg.hat": () => tryOnHat("party-hat"),
  "egg.dance": dance,
  "egg.konami": konamiCrown,
  "egg.snow": firstSnow,
  "egg.birthday": birthday,
  "egg.rare.wink": rareWink,
  "egg.rare.sparkle": rareSparkle,
};

/** Accessory ids personality asks for (the accessories module should define them; unknown ids are simply not drawn). */
export const PERSONALITY_ACCESSORIES: { id: string; slot: "head" | "face" | "hand" | "orbit" | "ground"; use: string }[] = [
  // From the accessories library (accessories/index.ts ACCESSORIES).
  { id: "glasses", slot: "face", use: "imaginary ledger review" },
  { id: "crown", slot: "head", use: "Konami code" },
  // Personality's own effects (personality/fx.ts PERSONALITY_FX), not in the library.
  { id: "coffee", slot: "hand", use: "morning coffee before 10:00 (params.sip 0..1)" },
  { id: "desk-lamp", slot: "ground", use: "evening lamp 18:00–22:00" },
  { id: "hum-dots", slot: "orbit", use: "humming" },
  { id: "music-notes", slot: "orbit", use: "'vera dance' easter egg" },
  { id: "snow", slot: "orbit", use: "first snow in December" },
  ...HATS.map((id) => ({ id, slot: "head" as const, use: "7 quick pokes: tries on a hat" })),
];
