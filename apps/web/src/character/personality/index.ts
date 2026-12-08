/**
 * VERA's personality: procedural, composable, restrained-by-default life.
 * Every behaviour claims expression/gaze/gesture/accessory/mood at
 * PRIORITY.ambient or PRIORITY.personality, so conversation and real
 * operations always win; idle ones end the instant something real starts.
 *
 * Inputs the event bus doesn't carry (pokes, keys, transcript text) come in
 * through `personalityInput` (the kernel/app calls it) or as Lab events:
 *   { type: "lab", name: "personality.poke" | "personality.key" | "personality.transcript" | "personality.content", payload }
 *
 * Professional mode: micro-expressions, gaze and nods only. Reduced: still
 * poses (time-of-day props), no motion comedy. Easter eggs: full mode only,
 * each rarer than 1/200 per eligible moment or behind a hidden input.
 */
import type { Behavior, BehaviorContext, BehaviorTrigger, MotionMode, VeraEvent } from "../kernel/types";
import { PRIORITY } from "../kernel/types";
import { nextLifeBeat } from "../homeLife";
import type { PewMood } from "../engine";
import * as B from "./behaviors";
import { now as wallClock, type DayContext } from "./clock";

export * from "./behaviors";
export { timeOfDay, setPersonalityClock, VERA_BIRTHDAY, type DayContext, type DayPart } from "./clock";
export { PERSONALITY_FX } from "./fx";

/** Chance of a rare moment (wink, sparkle) per eligible idle beat: under 1/200. */
export const RARE_CHANCE = 1 / 250;
/** Pokes within this window count together. */
export const POKE_WINDOW = 3;
export const KONAMI = ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowLeft", "ArrowRight", "b", "a"];
export const DANCE_WORDS = "vera dance";

/** What professional mode keeps: micro-expressions, gaze and nods. */
export function allowedIn(id: string, mode: MotionMode): boolean {
  if (mode === "professional") return id.startsWith("micro.") || id === "gesture.nod" || id === "curious.glance" || id === "curious.cursor" || id === "day.focus";
  if (mode === "reduced") return id.startsWith("day.") || id === "curious.glance" || id === "curious.cursor";
  return true;
}

/** The time-of-day behaviour for an idle moment (deterministic given the day and the quiet time). */
export function dayBehaviorId(d: DayContext, quietS: number): "day.sleepy" | "day.coffee" | "day.lamp" | "day.friday" | "day.focus" | null {
  if (d.part === "late" && quietS > 60) return "day.sleepy";
  if (d.part === "morning") return "day.coffee";
  if (d.part === "evening") return "day.lamp";
  if (d.fridayAfternoon) return "day.friday";
  if (d.part === "afternoon") return "day.focus";
  return null;
}

/** "not found": a real result that says nothing matched. */
export function isNotFound(e: VeraEvent): boolean {
  return e.type === "result" && e.result.coverage.state === "unavailable" && e.result.claims.length === 0;
}

const IDLE_SAFE = new Set<PewMood>(["happy", "listening"]);
const VERA_IDLE = ["idle.tidy", "idle.ledger", "idle.stretch", "idle.hum"] as const;

interface Input {
  pokes: number[];
  keys: string[];
  typed: string;
  transcript: string[];
  content: string[];
}

export interface PersonalityHandle {
  /** Pokes (taps on VERA) at time t (seconds, same clock as BehaviorContext.t). */
  poke(t: number): void;
  /** A key press (KeyboardEvent.key). */
  key(k: string): void;
  /** A final user transcript line (only if the app has one). */
  transcript(text: string): void;
  /** New on-screen content worth a glance (an anchor id). */
  content(anchorId: string): void;
}

/** A fresh, independent set of personality triggers (one per VERA). */
export function createPersonality(opts: { clock?: () => DayContext } = {}): { triggers: BehaviorTrigger[]; input: PersonalityHandle } {
  const clock = opts.clock ?? wallClock;
  const inbox: Input = { pokes: [], keys: [], typed: "", transcript: [], content: [] };
  let konami = 0;
  let nextIdle = -1;
  let nextMicro = -1;
  let lastLife: PewMood | undefined;
  let idleTurn = 0;
  let cursorPrev: { x: number; y: number; t: number } | null = null;
  let calmSince = -1;
  let startleAt = -99;
  const once = new Set<string>();

  const input: PersonalityHandle = {
    poke: (t) => void inbox.pokes.push(t),
    key: (k) => void inbox.keys.push(k),
    transcript: (text) => void inbox.transcript.push(text),
    content: (id) => void inbox.content.push(id),
  };

  function fromInput(ctx: BehaviorContext): Behavior[] {
    const out: Behavior[] = [];
    // Pokes: two → giggle, four → shy, seven quick ones → tries on a hat.
    if (inbox.pokes.length) {
      const t = ctx.t;
      const recent = inbox.pokes.filter((p) => t - p < POKE_WINDOW);
      const n = recent.length;
      if (n >= 7) {
        out.push(B.tryOnHat(B.HATS[Math.floor(ctx.rand() * B.HATS.length)]!));
        inbox.pokes.length = 0;
      } else {
        inbox.pokes = recent;
        if (n >= 4) out.push(B.shy(ctx.rand() < 0.5 ? 1 : -1));
        else if (n >= 2) out.push(B.giggle());
      }
    }
    for (const k of inbox.keys.splice(0)) {
      const want = KONAMI[konami]!;
      konami = k.toLowerCase() === want.toLowerCase() ? konami + 1 : k === KONAMI[0] ? 1 : 0;
      if (konami === KONAMI.length) {
        konami = 0;
        out.push(B.konamiCrown());
      }
      if (k.length === 1) {
        inbox.typed = (inbox.typed + k.toLowerCase()).slice(-DANCE_WORDS.length);
        if (inbox.typed === DANCE_WORDS) {
          inbox.typed = "";
          out.push(B.dance());
        }
      }
    }
    for (const line of inbox.transcript.splice(0)) {
      if (/\bthank(s| you)\b/i.test(line)) out.push(B.bow());
      else if (/\?\s*$/.test(line)) out.push(B.tilt(ctx.rand() < 0.5 ? 1 : -1));
    }
    for (const id of inbox.content.splice(0)) out.push(B.glance({ anchorId: id }));
    return out;
  }

  function onEvent(e: VeraEvent, ctx: BehaviorContext): Behavior[] {
    const out: Behavior[] = [];
    switch (e.type) {
      case "user.speaking":
        if (e.on) out.push(B.eyeDarts(ctx.rand));
        else {
          // A listener's nod in the pause; sometimes a thoughtful squint.
          if (ctx.rand() < 0.6) out.push(B.nod(0.35));
          if (ctx.rand() < 0.3) out.push(B.thoughtfulSquint());
        }
        break;
      case "result":
        if (isNotFound(e)) out.push(B.shrug());
        else out.push(B.thoughtfulSquint());
        break;
      case "visual.focus":
        out.push(B.glance(e.anchorId ? { anchorId: e.anchorId } : { x: 0.6, y: 0 }, 1));
        break;
      case "lab": {
        const p = e.payload;
        if (e.name === "personality.poke") input.poke(ctx.t);
        else if (e.name === "personality.key" && typeof p === "string") input.key(p);
        else if (e.name === "personality.transcript" && typeof p === "string") input.transcript(p);
        else if (e.name === "personality.content" && typeof p === "string") input.content(p);
        break;
      }
      default:
        break;
    }
    return out;
  }

  function cursorLife(ctx: BehaviorContext): Behavior[] {
    const c = ctx.cursor;
    const out: Behavior[] = [];
    if (!c) {
      cursorPrev = null;
      calmSince = -1;
      return out;
    }
    const x = (c.x - ctx.self.x) / ctx.self.r;
    const y = (c.y - ctx.self.y) / ctx.self.r;
    const d = Math.hypot(x, y);
    if (d < 4.5) out.push(B.followCursor());
    if (cursorPrev) {
      const dt = Math.max(1e-3, ctx.t - cursorPrev.t);
      const speed = Math.hypot(x - cursorPrev.x, y - cursorPrev.y) / dt;
      const approach = (Math.hypot(cursorPrev.x, cursorPrev.y) - d) / dt;
      if (approach > 8 && d < 2.2 && ctx.t - startleAt > 4) {
        startleAt = ctx.t;
        out.push(B.startle({ x, y }));
      }
      if (d < 2 && speed < 1) {
        if (calmSince < 0) calmSince = ctx.t;
        if (ctx.t - calmSince > 0.7) out.push(B.leanToward());
      } else calmSince = -1;
    }
    cursorPrev = { x, y, t: ctx.t };
    return out;
  }

  function idleLife(ctx: BehaviorContext): Behavior[] {
    const t = ctx.t;
    if (nextIdle < 0) nextIdle = t + 6 + ctx.rand() * 4;
    if (nextMicro < 0) nextMicro = t + 8 + ctx.rand() * 8;
    const out: Behavior[] = [];
    if (t >= nextMicro) {
      nextMicro = t + 9 + ctx.rand() * 10;
      out.push(ctx.rand() < 0.5 ? B.browFlick(ctx.rand() < 0.5 ? "left" : "right") : B.asymSmile(ctx.rand() < 0.5 ? "left" : "right"));
    }
    const day = clock();
    const quiet = t - ctx.world.lastEventAt;
    // Yearly and daily moments, once each.
    if (day.december && !once.has(`snow:${day.day.slice(0, 4)}`) && quiet > 5) {
      once.add(`snow:${day.day.slice(0, 4)}`);
      out.push(B.firstSnow());
    }
    if (day.birthday && !once.has(`bday:${day.day}`) && quiet > 5) {
      once.add(`bday:${day.day}`);
      out.push(B.birthday());
    }
    if (t < nextIdle) return out;
    // An eligible moment.
    let dur = 4;
    const dayId = dayBehaviorId(day, quiet);
    if (dayId === "day.sleepy") out.push(B.lateSleepy(() => clock().part === "late"));
    if (dayId === "day.lamp") out.push(B.eveningLamp(() => clock().part === "evening"));
    const r = ctx.rand();
    if (r < RARE_CHANCE) out.push(ctx.rand() < 0.5 ? B.rareWink() : B.rareSparkle());
    else if (dayId && dayId !== "day.lamp" && dayId !== "day.sleepy" && idleTurn % 3 === 0) {
      out.push(dayId === "day.coffee" ? B.morningCoffee() : dayId === "day.friday" ? B.fridayRelief() : B.focusedAfternoon());
      dur = 8;
    } else if (idleTurn % 2 === 0) {
      // Pew's excursions, minus the ones that would read as real work or a finding in VERA (thinking, reading, celebrate).
      let beat = nextLifeBeat("idle", lastLife, ctx.rand());
      for (let k = 0; k < 6 && !IDLE_SAFE.has(beat.mood); k++) beat = nextLifeBeat("idle", lastLife, ctx.rand());
      if (!IDLE_SAFE.has(beat.mood)) beat = { mood: "happy", ms: 2600 };
      lastLife = beat.mood;
      out.push(B.lifeExcursion(beat.mood, beat.ms));
      dur = beat.ms / 1000;
    } else {
      const id = VERA_IDLE[Math.floor(ctx.rand() * VERA_IDLE.length)]!;
      out.push(B.PERSONALITY_BEHAVIORS[id]!());
      dur = 4.5;
    }
    idleTurn++;
    nextIdle = t + dur + 6 + ctx.rand() * 4;
    return out;
  }

  const trigger: BehaviorTrigger = {
    id: "personality",
    react(e, ctx) {
      let out: Behavior[] = [];
      if (e.type !== "tick") out = onEvent(e, ctx);
      else {
        out = fromInput(ctx);
        if (!B.busy(ctx)) out.push(...cursorLife(ctx), ...idleLife(ctx));
        else {
          // Personality pauses at once; the idle clock restarts after.
          nextIdle = ctx.t + 4;
          cursorPrev = null;
        }
      }
      const kept = out.filter((b) => allowedIn(b.id, ctx.mode) && b.modes.includes(ctx.mode) && b.priority < PRIORITY.conversation);
      return kept.length ? kept : undefined;
    },
  };
  return { triggers: [trigger], input };
}

const main = createPersonality();
export const personalityTriggers: BehaviorTrigger[] = main.triggers;
/** Feed the default personality inputs it can't see on the bus (pokes, keys, transcript lines, new content). */
export const personalityInput: PersonalityHandle = main.input;
