/**
 * VERA's core behaviours, ported from the app's old state/prop/lookAt mapping
 * (Experience.tsx) into composable behaviours driven only by real events:
 *
 *   conversation  listening / speaking / thinking moods, the headset while live
 *   operation     investigating (thinking ⇄ reading + magnifier), the calculator
 *                 on steps that compute, a nod per source read, glasses while
 *                 the evidence drawer is open
 *   results       found → celebrate; material issue → alert beat then worried;
 *                 conflict → skeptical; tool error → an honest oops, then calm
 *   gaze          the cursor (ambient), the caption while speaking, the visual
 *                 she's talking about; `point` travels to an anchor and points
 */
import { fract } from "../../engineBody";
import { investigationOpen, isConcerning } from "../world";
import { PRIORITY, type Behavior, type BehaviorContext, type BehaviorTrigger, type MotionMode, type PoseRequest, type VeraEvent } from "../types";

const ALL: MotionMode[] = ["full", "professional", "reduced"];
const MOVING: MotionMode[] = ["full", "professional"];

/** How long the found cheer lasts (the app's FOUND_MS). */
export const FOUND_S = 1.8;
/** How long the calculator stays out after a computing step (the app's CALC_MS). */
export const CALC_S = 2.6;
export const COMPUTING = /\b(calculat|comput|summ|total|add(?:ing)? up|reconcil|work(?:ing)? out)/i;
/** Seconds between pointing gestures prompted by visuals. */
export const POINT_COOLDOWN = 6;

/** A behaviour that runs for `dur` seconds from its start, posing `f(age)` (age in seconds). */
export function timed(id: string, priority: number, channels: Behavior["channels"], dur: number, f: (age: number, ctx: BehaviorContext) => PoseRequest, opts: { interruptible?: boolean; modes?: MotionMode[] } = {}): Behavior {
  let t0 = -1;
  return {
    id,
    channels,
    priority,
    interruptible: opts.interruptible ?? true,
    modes: opts.modes ?? ALL,
    start(ctx) {
      t0 = ctx.t;
    },
    update(ctx) {
      if (t0 < 0) t0 = ctx.t;
      const age = ctx.t - t0;
      return age >= dur ? "done" : f(age, ctx);
    },
  };
}

/** Thinking ⇄ reading, as VERA's thinking state always cycled (look up in thought, then read). */
function thinkMood(age: number): "thinking" | "reading" {
  return fract(age / 6) < 0.42 ? "thinking" : "reading";
}

/** The visual she'd look at for the result: the KPI row if there is one, else the first visual. */
export function heroAnchor(ctx: BehaviorContext): { anchorId: string } | { x: number; y: number } {
  const r = ctx.world.result;
  if (r) {
    const k = r.visuals.find((v) => v.type === "kpis");
    for (const id of [k ? "kpis" : "", k?.id ?? "", r.visuals[0]?.id ?? ""]) if (id && ctx.anchors.get(id)) return { anchorId: id };
  }
  // The old fixed glance: down and right of her slot, where the visuals land.
  return { x: 0.8, y: 0.55 };
}

function caption(ctx: BehaviorContext): { anchorId: string } | { x: number; y: number } {
  return ctx.anchors.get("caption") ? { anchorId: "caption" } : { x: 0.1, y: 0.85 };
}

export function conversation(): Behavior {
  let thinkSince = -1;
  return {
    id: "conversation",
    channels: ["mood", "gaze", "accessory.head"],
    priority: PRIORITY.conversation,
    interruptible: true,
    modes: ALL,
    update(ctx) {
      const w = ctx.world;
      const live = w.session === "live";
      const pose: PoseRequest = {};
      if (live || w.session === "connecting") pose.accessories = { head: { id: "headset" } };
      const thinking = w.session === "connecting" || (live && !!w.veraThinking);
      if (thinking) {
        if (thinkSince < 0) thinkSince = ctx.t;
      } else thinkSince = -1;
      if (w.veraSpeaking && live) {
        pose.mood = "talking";
        pose.gaze = caption(ctx);
      } else if (thinking) pose.mood = thinkMood(ctx.t - thinkSince);
      else if (live) pose.mood = "listening";
      return pose;
    },
  };
}

/** Offline: the voice connection failed (not a microphone problem). */
export function offline(): Behavior {
  return {
    id: "offline",
    channels: ["mood"],
    priority: PRIORITY.alert,
    interruptible: true,
    modes: ALL,
    update: (ctx) => (ctx.world.session === "error" ? { mood: "sleepy" } : {}),
  };
}

export function investigate(): Behavior {
  return {
    id: "operation.investigate",
    channels: ["mood", "accessory.hand", "expression"],
    priority: PRIORITY.operation,
    interruptible: true,
    modes: ALL,
    update(ctx) {
      const w = ctx.world;
      if (!investigationOpen(w)) return {};
      // While she speaks mid-investigation, the conversation owns her face.
      const age = ctx.t - w.investigation!.startedAt;
      return {
        ...(w.veraSpeaking ? {} : { mood: thinkMood(age) }),
        accessories: { hand: { id: "magnifier" } },
        expression: { browL: 0.12, browR: 0.12, squintL: 0.1, squintR: 0.1 },
      };
    },
  };
}

export function evidenceDrawer(): Behavior {
  return {
    id: "operation.evidence",
    channels: ["accessory.face", "expression"],
    priority: PRIORITY.operation,
    interruptible: true,
    modes: ALL,
    update: (ctx) => (ctx.world.evidenceOpen ? { accessories: { face: { id: "glasses" } }, expression: { squintL: 0.15, squintR: 0.15 } } : {}),
  };
}

/** Worried after a concerning result, skeptical after a conflict: held until the next investigation, quiet while she speaks or works. */
export function aftermath(): Behavior {
  return {
    id: "operation.aftermath",
    channels: ["mood", "gaze", "expression"],
    priority: PRIORITY.operation,
    interruptible: true,
    modes: ALL,
    update(ctx) {
      const w = ctx.world;
      if (!w.result || w.veraSpeaking || w.veraThinking || investigationOpen(w)) return {};
      if (isConcerning(w.result)) return { mood: "worried", gaze: heroAnchor(ctx) };
      if (w.conflict) return { mood: "skeptical", gaze: heroAnchor(ctx), expression: { browR: 0.3 } };
      return {};
    },
  };
}

export function cursorGaze(): Behavior {
  return {
    id: "gaze.cursor",
    channels: ["gaze"],
    priority: PRIORITY.ambient,
    interruptible: true,
    modes: MOVING,
    update(ctx) {
      const c = ctx.cursor;
      if (!c) return {};
      const dx = c.x - ctx.self.x;
      const dy = c.y - ctx.self.y;
      const d = Math.hypot(dx, dy);
      if (d > Math.max(520, ctx.self.r * 5) || d < 1) return {};
      const k = Math.min(1, d / (ctx.self.r * 2.5)) / d;
      return { gaze: { x: dx * k, y: dy * k } };
    },
  };
}

export interface PointOptions {
  id?: string;
  /** Seconds spent travelling there first (full mode only). */
  travel?: number;
  /** Seconds pointing. */
  hold?: number;
  side?: "left" | "right" | "above" | "below";
  priority?: number;
  /** Size multiplier while away from her slot (1 = her standard legible travel size). */
  scale?: number;
}

/** Go beside an anchor (full mode), look at it and point; then let go, so she returns home. */
export function pointAt(anchorId: string, o: PointOptions = {}): Behavior {
  const travel = o.travel ?? 1.1;
  const hold = o.hold ?? 3.2;
  let t0 = -1;
  return {
    id: o.id ?? "gesture.point",
    channels: ["locomotion", "gaze", "gesture"],
    priority: o.priority ?? PRIORITY.operation,
    interruptible: true,
    modes: MOVING,
    start(ctx) {
      t0 = ctx.t;
    },
    update(ctx) {
      if (t0 < 0) t0 = ctx.t;
      if (!ctx.anchors.get(anchorId)) return "done";
      const go = ctx.mode === "full" ? travel : 0;
      const age = ctx.t - t0;
      if (age > go + hold) return "done";
      const pose: PoseRequest = { gaze: { anchorId } };
      if (ctx.mode === "full") pose.locomotion = { to: { anchorId, ...(o.side ? { side: o.side } : {}) }, ...(o.scale ? { scale: o.scale } : {}) };
      if (age >= go * 0.8) pose.gesture = { kind: "point", toward: { anchorId }, amount: 1 };
      return pose;
    },
  };
}

function nod(id: string, amount = 0.6): Behavior {
  return timed(id, PRIORITY.operation, ["gesture"], 0.7, (a) => ({ gesture: { kind: "nod", amount: amount * Math.sin(Math.PI * Math.min(1, a / 0.7)) } }), { modes: MOVING });
}

/** The triggers that start VERA's core behaviours from real events. */
export function coreTriggers(): BehaviorTrigger[] {
  let lastPoint = -Infinity;
  return [
    {
      id: "core.persistent",
      react(e) {
        // Started once; the director dedupes by id.
        if (e.type === "tick") return [conversation(), offline(), investigate(), evidenceDrawer(), aftermath(), cursorGaze()];
      },
    },
    {
      id: "core.operation",
      react(e: VeraEvent | { type: "tick" }, ctx) {
        switch (e.type) {
          case "step": {
            const s = e.step;
            const out: Behavior[] = [];
            if (s.state === "running" && COMPUTING.test(s.label))
              out.push(timed(`operation.calc:${s.investigationId}:${s.seq}`, PRIORITY.operation, ["mood", "accessory.hand"], CALC_S, (_, c) => ({ ...(c.world.veraSpeaking ? {} : { mood: "typing" as const }), accessories: { hand: { id: "calculator" } } })));
            if (s.state === "done" && s.system) out.push(nod(`operation.nod:${s.investigationId}:${s.seq}`, 0.5));
            return out;
          }
          case "evidence.open":
            return [nod(`operation.nod:evidence:${e.evidence.id}`, 0.7)];
          case "result": {
            const r = e.result;
            // A new answer deserves its own glance, whatever was pointed at before.
            lastPoint = -Infinity;
            const out: Behavior[] = [
              timed(`operation.found:${r.investigationId}`, PRIORITY.operation, ["mood", "expression", "gaze"], FOUND_S, (a, c) => ({ mood: "celebrate", expression: { glowBoost: 0.7 * (1 - a / FOUND_S), smile: 0.3 }, gaze: heroAnchor(c) }), { interruptible: false }),
            ];
            if (r.issues.some((i) => i.severity === "material"))
              out.push(
                // The alert beat lands just after the cheer (the app's 900 ms risk pulse), then she stays worried (aftermath).
                timed(`operation.alert:${r.investigationId}`, PRIORITY.alert, ["expression", "gesture"], 2.4, (a) => (a < 0.9 ? {} : { expression: { tint: "alert", browL: -0.3, browR: -0.3 }, gesture: { kind: "shake", amount: a < 1.6 ? 0.5 : 0 } }), { modes: ALL }),
              );
            return out;
          }
          case "tool.error":
            return [
              timed(`operation.oops:${e.investigationId ?? "tool"}`, PRIORITY.alert, ["mood", "expression", "accessory.hand"], 4, (a) =>
                a < 1.4
                  ? { mood: "oops", expression: { tint: "alert" }, accessories: { hand: null } }
                  : // Then calm: an honest, slightly rueful resting face (no cheer, no fake success).
                    { mood: "idle", expression: { smile: -0.2, browL: 0.15, browR: 0.15 }, accessories: { hand: null } },
              { interruptible: false }),
            ];
          case "visual.focus": {
            const w = ctx.world;
            if (ctx.t - lastPoint < POINT_COOLDOWN || w.userSpeaking || investigationOpen(w)) return;
            const anchorId = e.anchorId ?? e.visualId;
            const r = ctx.anchors.get(anchorId);
            if (!r) return;
            // Only at something on screen: never point at content scrolled away.
            if (typeof window !== "undefined" && (r.y + r.height < 40 || r.y > window.innerHeight - 40)) return;
            lastPoint = ctx.t;
            return [pointAt(anchorId)];
          }
        }
      },
    },
  ];
}
