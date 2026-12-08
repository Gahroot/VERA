/**
 * The director: VERA's scheduler. Behaviours claim channels with a priority;
 * per channel the highest-priority active behaviour that asks for it this
 * frame wins. A non-interruptible holder keeps its channel until it stops
 * asking (its beat is finished) or ends. Lower behaviours are suspended, not
 * cancelled, and resume when the channel frees. Continuous outputs (gaze,
 * expression, gesture envelope) ease through critically damped springs, so
 * every hand-over blends.
 *
 * Triggers (from every module) react to each event and to a 250 ms tick and
 * return behaviours to start; the director dedupes by id and filters by mode.
 *
 * Pure: no DOM. Time comes in through `frame(t, dt)`.
 */
import { neutralExpression } from "./expression";
import { springTo, spring, type Spring } from "./spring";
import { initialWorld, reduceWorld } from "./world";
import type {
  AccessorySlot,
  AccessoryUse,
  AnchorRegistry,
  Behavior,
  BehaviorContext,
  BehaviorTrigger,
  Channel,
  ExpressionLayer,
  FormState,
  GestureState,
  MotionMode,
  PewMood,
  PoseRequest,
  VeraEvent,
  WorldState,
} from "./types";

export const CHANNELS: readonly Channel[] = ["mood", "expression", "gaze", "gesture", "accessory.head", "accessory.face", "accessory.hand", "accessory.body", "accessory.orbit", "accessory.ground", "locomotion", "form"];
export const SLOTS: readonly AccessorySlot[] = ["head", "face", "hand", "body", "orbit", "ground"];
const TICK = 0.25;

export interface ChannelHold {
  id: string;
  priority: number;
  /** Lower-priority behaviours asking for this channel, waiting. */
  suspended: string[];
}

export interface DirectorFrame {
  /** The winning mood, or null: none claimed (the host's own idle life shows). */
  mood: PewMood | null;
  /** Layered and eased. */
  expression: ExpressionLayer;
  /** 0..1, how strongly the tint shows (eased). */
  tintAmount: number;
  /** Eased gaze (-1..1 around self) and its weight 0..1 against the host's own gaze. */
  gaze: { x: number; y: number; w: number } | null;
  /** The anchor the gaze is on, if any. */
  gazeAnchor: string | null;
  /** The gesture with its amount eased (amount/angle/x,y scaled by the envelope); point is resolved to a -1..1 direction. */
  gesture: GestureState | null;
  /** For point: the direction (-1..1, unit-ish) from self toward the target. */
  pointDir: { x: number; y: number } | null;
  accessories: Record<AccessorySlot, AccessoryUse | null>;
  /** Priority of each slot's holder (for picking one legacy prop). */
  accessoryPriority: Record<AccessorySlot, number>;
  locomotion: NonNullable<PoseRequest["locomotion"]> | null;
  form: FormState;
  holders: Partial<Record<Channel, ChannelHold>>;
}

export interface DirectorOptions {
  mode?: MotionMode;
  seed?: number;
  anchors?: AnchorRegistry;
  triggers?: BehaviorTrigger[];
  /** Accessory ids hidden in professional mode. */
  isPlayful?: (accessoryId: string) => boolean;
}

interface Active {
  b: Behavior;
  startedAt: number;
  order: number;
  pose: PoseRequest | null;
}

const EMPTY_ANCHORS: AnchorRegistry = { get: () => null, list: () => [] };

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

/** Which channel a pose field stands for; true if the behaviour is asking for that channel this frame. */
function asks(p: PoseRequest, c: Channel): boolean {
  switch (c) {
    case "mood":
      return p.mood !== undefined;
    case "expression":
      return p.expression !== undefined;
    case "gaze":
      return p.gaze !== undefined;
    case "gesture":
      return p.gesture !== undefined;
    case "locomotion":
      return p.locomotion !== undefined;
    case "form":
      return p.form !== undefined;
    default:
      return p.accessories !== undefined && p.accessories[c.slice(10) as AccessorySlot] !== undefined;
  }
}

const EXPR_KEYS = ["browL", "browR", "squintL", "squintR", "smile", "blink", "glowBoost"] as const;

export class Director {
  world: WorldState = initialWorld();
  mode: MotionMode;
  cursor: { x: number; y: number } | null = null;
  self = { x: 0, y: 0, r: 100 };
  anchors: AnchorRegistry;
  private triggers: BehaviorTrigger[] = [];
  private active = new Map<string, Active>();
  private holders = new Map<Channel, string>();
  private t = 0;
  private dt = 0;
  private nextTick = 0;
  private order = 0;
  private rand: () => number;
  private isPlayful: (id: string) => boolean;
  // Eased outputs.
  private ex = Object.fromEntries(EXPR_KEYS.map((k) => [k, spring()])) as Record<(typeof EXPR_KEYS)[number], Spring>;
  private dartX = spring();
  private dartY = spring();
  private tintK = spring();
  private tint: ExpressionLayer["tint"] = "none";
  private gx = spring();
  private gy = spring();
  private gw = spring();
  private gestureEnv = spring();
  private gestureKind: GestureState | null = null;
  private lastGazeAnchor: string | null = null;
  private listeners = new Set<(e: VeraEvent) => void>();

  constructor(opts: DirectorOptions = {}) {
    this.mode = opts.mode ?? "full";
    this.anchors = opts.anchors ?? EMPTY_ANCHORS;
    this.rand = mulberry(opts.seed ?? 7);
    this.isPlayful = opts.isPlayful ?? (() => false);
    if (opts.triggers) this.addTriggers(opts.triggers);
  }

  ctx(): BehaviorContext {
    return { t: this.t, dt: this.dt, mode: this.mode, world: this.world, cursor: this.cursor, self: this.self, anchors: this.anchors, rand: this.rand };
  }

  addTriggers(ts: BehaviorTrigger[]): void {
    for (const tr of ts) if (!this.triggers.some((x) => x.id === tr.id)) this.triggers.push(tr);
  }

  /** Observe every event the director handles (the a11y live region, the lab). */
  onEvent(fn: (e: VeraEvent) => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  /** A real (or clearly labelled Lab) event: update the world, then let every trigger react. */
  emit(e: VeraEvent): void {
    this.world = reduceWorld(this.world, e, this.t);
    for (const fn of this.listeners) fn(e);
    this.react(e);
  }

  private react(e: VeraEvent | { type: "tick" }): void {
    const ctx = this.ctx();
    for (const tr of this.triggers) {
      let out: Behavior[] | void;
      try {
        out = tr.react(e, ctx);
      } catch (err) {
        console.error(`VERA trigger ${tr.id} failed`, err);
        continue;
      }
      if (out) for (const b of out) this.start(b);
    }
  }

  /** Start a behaviour unless one with its id is running or it doesn't run in this mode. Returns whether it started. */
  start(b: Behavior): boolean {
    if (this.active.has(b.id) || !b.modes.includes(this.mode)) return false;
    this.active.set(b.id, { b, startedAt: this.t, order: this.order++, pose: null });
    b.start?.(this.ctx());
    return true;
  }

  stop(id: string): void {
    const a = this.active.get(id);
    if (!a) return;
    this.active.delete(id);
    a.b.cancel?.();
    for (const [c, h] of this.holders) if (h === id) this.holders.delete(c);
  }

  has(id: string): boolean {
    return this.active.has(id);
  }

  setMode(mode: MotionMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    for (const [id, a] of [...this.active]) if (!a.b.modes.includes(mode)) this.stop(id);
  }

  /** Behaviours running now, highest priority first (for the lab's inspector). */
  list(): { id: string; priority: number; channels: Channel[]; interruptible: boolean; age: number }[] {
    return [...this.active.values()]
      .sort((a, b) => b.b.priority - a.b.priority || b.order - a.order)
      .map((a) => ({ id: a.b.id, priority: a.b.priority, channels: a.b.channels, interruptible: a.b.interruptible, age: this.t - a.startedAt }));
  }

  /** Resolve a gaze/point target to a -1..1 direction around self (y down). */
  direction(to: { x: number; y: number } | { anchorId: string }): { x: number; y: number } | null {
    if ("anchorId" in to) {
      const r = this.anchors.get(to.anchorId);
      if (!r) return null;
      const dx = r.x + r.width / 2 - this.self.x;
      const dy = r.y + r.height / 2 - this.self.y;
      const d = Math.hypot(dx, dy);
      if (d < 1) return { x: 0, y: 0 };
      // Far targets: a full turn of the eyes; near ones (within her radius) less.
      const k = Math.min(1, d / (this.self.r * 2.5)) / d;
      return { x: dx * k, y: dy * k };
    }
    return { x: Math.max(-1, Math.min(1, to.x)), y: Math.max(-1, Math.min(1, to.y)) };
  }

  /** Advance to `t` (seconds, monotonic): run ticks, update behaviours, arbitrate channels, ease outputs. */
  frame(t: number, dt: number): DirectorFrame {
    this.t = t;
    this.dt = dt;
    if (t >= this.nextTick) {
      this.nextTick = t + TICK;
      this.react({ type: "tick" });
    }
    const ctx = this.ctx();
    for (const [id, a] of [...this.active]) {
      let pose: PoseRequest | "done";
      try {
        pose = a.b.update(ctx);
      } catch (err) {
        console.error(`VERA behaviour ${id} failed`, err);
        pose = "done";
      }
      if (pose === "done") {
        this.active.delete(id);
        for (const [c, h] of this.holders) if (h === id) this.holders.delete(c);
      } else a.pose = pose;
    }
    // Arbitration, per channel.
    const ranked = [...this.active.values()].sort((a, b) => b.b.priority - a.b.priority || b.order - a.order);
    const holders: Partial<Record<Channel, ChannelHold>> = {};
    const winner = new Map<Channel, Active>();
    for (const c of CHANNELS) {
      const cands = ranked.filter((a) => a.pose && a.b.channels.includes(c) && asks(a.pose, c));
      if (cands.length === 0) {
        this.holders.delete(c);
        continue;
      }
      const prevId = this.holders.get(c);
      const prev = prevId ? cands.find((a) => a.b.id === prevId) : undefined;
      // A holder that must finish its beat keeps the channel while it still asks.
      const w = prev && !prev.b.interruptible ? prev : cands[0]!;
      this.holders.set(c, w.b.id);
      winner.set(c, w);
      holders[c] = { id: w.b.id, priority: w.b.priority, suspended: cands.filter((a) => a !== w).map((a) => a.b.id) };
    }
    return this.compose(winner, holders, ranked, dt);
  }

  private compose(winner: Map<Channel, Active>, holders: Partial<Record<Channel, ChannelHold>>, ranked: Active[], dt: number): DirectorFrame {
    const mode = this.mode;
    const reduced = mode === "reduced";
    // Reduced motion: no easing, outputs jump to their pose (a crossfade the engine already does for faces).
    const h = reduced ? 10 : dt;
    // Mood.
    const mood = winner.get("mood")?.pose?.mood ?? null;
    // Expression: layered field by field, the holder first, then lower behaviours fill what it leaves.
    const exHolder = winner.get("expression");
    const layers = exHolder ? [exHolder, ...ranked.filter((a) => a !== exHolder && a.pose?.expression && a.b.channels.includes("expression"))] : [];
    const want = neutralExpression();
    const set = new Set<string>();
    for (const a of layers) {
      const x = a.pose!.expression!;
      for (const k of EXPR_KEYS) if (x[k] !== undefined && !set.has(k)) (set.add(k), (want[k] = x[k]!));
      if (x.eyeDart && !set.has("dart")) (set.add("dart"), (want.eyeDart = x.eyeDart));
      if (x.tint && !set.has("tint")) (set.add("tint"), (want.tint = x.tint));
    }
    const expression = neutralExpression();
    for (const k of EXPR_KEYS) expression[k] = springTo(this.ex[k], want[k], k === "blink" ? 40 : 14, h);
    expression.eyeDart = { x: springTo(this.dartX, want.eyeDart.x, 32, h), y: springTo(this.dartY, want.eyeDart.y, 32, h) };
    if (want.tint !== "none") this.tint = want.tint;
    const tintAmount = Math.max(0, springTo(this.tintK, want.tint === "none" ? 0 : 1, 8, h));
    if (tintAmount < 0.02 && want.tint === "none") this.tint = "none";
    expression.tint = this.tint;
    // Gaze.
    const gz = winner.get("gaze")?.pose?.gaze ?? null;
    const dir = gz ? this.direction(gz) : null;
    if (dir) {
      springTo(this.gx, dir.x, 10, h);
      springTo(this.gy, dir.y, 10, h);
    }
    const gw = springTo(this.gw, dir ? 1 : 0, 8, h);
    if (gz && "anchorId" in gz) this.lastGazeAnchor = gz.anchorId;
    else if (!gz) this.lastGazeAnchor = null;
    const gaze = gw > 0.01 ? { x: this.gx.x, y: this.gy.x, w: Math.min(1, gw) } : null;
    // Gesture: the envelope eases out of the old gesture before easing into a new kind.
    const g = reduced ? null : (winner.get("gesture")?.pose?.gesture ?? null);
    if (g && (!this.gestureKind || g.kind === this.gestureKind.kind || this.gestureEnv.x < 0.04)) this.gestureKind = g;
    const env = springTo(this.gestureEnv, g && this.gestureKind === g ? 1 : 0, 12, h);
    let gesture: GestureState | null = null;
    let pointDir: { x: number; y: number } | null = null;
    const gk = this.gestureKind;
    if (gk && env > 0.01) {
      switch (gk.kind) {
        case "tilt":
          gesture = { kind: "tilt", angle: gk.angle * env };
          break;
        case "lean":
          gesture = { kind: "lean", x: gk.x * env, y: gk.y * env };
          break;
        case "point":
          pointDir = this.direction(gk.toward);
          gesture = pointDir ? { kind: "point", toward: gk.toward, amount: gk.amount * env } : null;
          break;
        default:
          gesture = { ...gk, amount: gk.amount * env };
      }
    }
    if (!g && env < 0.01) this.gestureKind = null;
    // Accessories, slot by slot (playful ones hidden in professional mode).
    const accessories = {} as Record<AccessorySlot, AccessoryUse | null>;
    const accessoryPriority = {} as Record<AccessorySlot, number>;
    for (const s of SLOTS) {
      const w = winner.get(`accessory.${s}` as Channel);
      let use = w?.pose?.accessories?.[s] ?? null;
      if (use && mode === "professional" && this.isPlayful(use.id)) use = null;
      accessories[s] = use;
      accessoryPriority[s] = use ? w!.b.priority : 0;
    }
    // Travel and geometry: none in professional (no travel) or reduced (still).
    const loco = mode === "full" ? (winner.get("locomotion")?.pose?.locomotion ?? null) : null;
    const form: FormState = reduced ? { kind: "body" } : (winner.get("form")?.pose?.form ?? { kind: "body" });
    return { mood, expression, tintAmount, gaze, gazeAnchor: gaze ? this.lastGazeAnchor : null, gesture, pointDir, accessories, accessoryPriority, locomotion: loco, form, holders };
  }
}
