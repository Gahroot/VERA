/**
 * Context triggers: pick an accessory from REAL app events only (rule zero,
 * docs/CHARACTER.md). Each returns a Behavior that claims `accessory.<slot>`
 * and holds the accessory while the real condition lasts:
 *
 *   step with step.task (started/step)     → conductor baton while tasks run
 *   investigation.start cross_system_check  → detective hat until its result
 *   result with a conflict issue            → detective hat, briefly
 *   investigation.start portfolio_briefing  → radar until its result
 *   investigation.start cost_anomalies      → hard hat (capex) until its result
 *   investigation.start scenario_analysis   → calculator until its result
 *   investigation.start reconcile_rent_roll_to_gl → ledger until its result
 *   visual.focus on an explainer visual     → graduation cap while it's focused
 *   evidence.open                           → glasses until evidence.close
 *   result with a material issue            → umbrella, briefly
 *   result: briefing, complete, no issues   → party hat (playful), briefly
 *   before 10:00 local, a minute of quiet   → coffee (ambient)
 *
 * "lab" events never trigger anything.
 */
import { PRIORITY, type AccessorySlot, type Behavior, type BehaviorContext, type BehaviorTrigger, type Channel, type MotionMode, type VeraEvent } from "../kernel/types";
import { ACCESSORY_BY_ID } from "./registry";

type Hold = (ctx: BehaviorContext, age: number) => boolean | Record<string, number | string>;

const ALL: MotionMode[] = ["full", "professional", "reduced"];

/**
 * A behaviour wearing `id` in its slot while `hold` says so. `hold` returns
 * false to end, true to keep, or params to keep with those params.
 */
export function wear(id: string, priority: number, hold: Hold, t0: number, interruptible = true): Behavior {
  const def = ACCESSORY_BY_ID.get(id);
  if (!def) throw new Error(`unknown accessory ${id}`);
  const slot: AccessorySlot = def.slot;
  const channel = `accessory.${slot}` as Channel;
  return {
    id: `accessory:${id}`,
    channels: [channel],
    priority,
    interruptible,
    modes: def.playful ? ["full"] : ALL,
    update(ctx) {
      const h = hold(ctx, ctx.t - t0);
      if (h === false) return "done";
      return { accessories: { [slot]: h === true ? { id } : { id, params: h } } };
    },
  };
}

const tool = (e: VeraEvent | { type: "tick" }) => (e.type === "investigation.start" ? e.tool : undefined);

/** Held until this investigation's result arrives (plus a beat), or another investigation replaces it. */
function untilResult(invId: string, linger = 1.2): Hold {
  let doneAt = -1;
  return (ctx, age) => {
    const w = ctx.world;
    if (w.investigation && w.investigation.id !== invId) return false;
    if (w.result?.investigationId === invId || (!w.investigation && age > 1)) {
      if (doneAt < 0) doneAt = ctx.t;
      return ctx.t - doneAt < linger;
    }
    return age < 600;
  };
}

const forSeconds = (s: number): Hold => (_ctx, age) => age < s;

export interface AccessoryTriggerOptions {
  /** Local hour 0..23 (default: the browser clock). */
  hour?: () => number;
  /** Seconds of quiet before morning coffee. */
  coffeeAfter?: number;
}

export function makeAccessoryTriggers(opts: AccessoryTriggerOptions = {}): BehaviorTrigger[] {
  const hour = opts.hour ?? (() => new Date().getHours());
  const coffeeAfter = opts.coffeeAfter ?? 60;
  const OP = PRIORITY.operation;

  const tools: Record<string, string> = {
    cross_system_check: "detective-hat",
    portfolio_briefing: "radar",
    cost_anomalies: "hard-hat",
    scenario_analysis: "calculator",
    reconcile_rent_roll_to_gl: "ledger",
  };

  let explainer: string | null = null;
  let lastActive = -Infinity;
  let coffeeUntil = -Infinity;

  return [
    {
      id: "accessory.tool",
      react(e, ctx) {
        const t = tool(e);
        if (e.type !== "investigation.start" || !t || !tools[t]) return;
        return [wear(tools[t], OP, untilResult(e.investigationId), ctx.t)];
      },
    },
    {
      id: "accessory.tasks",
      react(e, ctx) {
        if (e.type !== "step" || !e.step.task || (e.step.task.phase !== "started" && e.step.task.phase !== "step")) return;
        return [
          wear("conductor-baton", OP, (c, age) => {
            const running = c.world.tasks.filter((k) => k.phase !== "done" && k.phase !== "failed" && k.endedAt === undefined).length;
            // The world may lag the event by a frame; give it a moment before ending.
            if (running === 0) return age < 0.8;
            return { tasks: running, bpm: Math.min(132, 76 + running * 10) };
          }, ctx.t),
        ];
      },
    },
    {
      id: "accessory.result",
      react(e, ctx) {
        if (e.type !== "result") return;
        const r = e.result;
        const out: Behavior[] = [];
        if (r.issues.some((i) => i.severity === "material")) out.push(wear("umbrella", OP, forSeconds(5), ctx.t));
        if (r.issues.some((i) => i.kind === "conflict")) out.push(wear("detective-hat", OP, forSeconds(6), ctx.t));
        else if (r.tool === "portfolio_briefing" && r.issues.length === 0 && r.coverage.state === "complete") out.push(wear("party-hat", OP, forSeconds(4), ctx.t));
        return out.length ? out : undefined;
      },
    },
    {
      id: "accessory.explainer",
      react(e, ctx) {
        if (e.type !== "visual.focus") return;
        const v = ctx.world.result?.visuals.find((x) => x.id === e.visualId);
        if (!v || v.type !== "explainer") {
          explainer = null;
          return;
        }
        const id = e.visualId;
        explainer = id;
        return [wear("grad-cap", OP, (c, age) => explainer === id && c.world.result?.visuals.some((x) => x.id === id) === true && age < 20, ctx.t)];
      },
    },
    {
      id: "accessory.evidence",
      react(e, ctx) {
        if (e.type !== "evidence.open") return;
        const evId = e.evidence.id;
        return [wear("glasses", OP, (c, age) => (c.world.evidenceOpen ? c.world.evidenceOpen.id === evId : age < 0.3), ctx.t)];
      },
    },
    {
      id: "accessory.coffee",
      react(e, ctx) {
        // Any real activity resets the quiet clock (idle reports and ticks don't).
        if (!Number.isFinite(lastActive)) lastActive = ctx.t;
        if (e.type !== "tick" && e.type !== "user.idle" && e.type !== "lab") lastActive = ctx.t;
        if (e.type === "lab") return;
        const w = ctx.world;
        const quiet = e.type === "user.idle" ? e.seconds >= coffeeAfter : e.type === "tick" && Number.isFinite(lastActive) && ctx.t - lastActive >= coffeeAfter;
        if (!quiet || hour() >= 10 || w.investigation || w.userSpeaking || w.veraSpeaking || ctx.t < coffeeUntil) return;
        const since = lastActive;
        coffeeUntil = ctx.t + 300;
        return [wear("coffee", PRIORITY.ambient, (c) => lastActive === since && !c.world.investigation && !c.world.userSpeaking && hour() < 10, ctx.t)];
      },
    },
  ];
}

export const accessoryTriggers: BehaviorTrigger[] = makeAccessoryTriggers();
