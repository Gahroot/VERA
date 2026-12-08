/**
 * VERA's mini-selves: one small Pew body per REAL parallel task in
 * `world.tasks` (from `step.task` lanes), never more, never invented.
 *
 *   delegation    a task appears → a mini buds off her body (squash-pop) and flies to a formation slot
 *   execution     its mood follows the real step (reading / working / typing), a ring fills ONLY by stepsDone
 *   completion    done → hop + check sparkle; failed → oops, red tint, stays with the reason
 *   consolidation all tasks ended → done minis fly back and merge into her with a ripple
 *
 * Nothing here runs a timer that advances progress. Timing only paces how a
 * real change is shown (a bud flight, a hop, a short dwell before merging).
 *
 * Modes: full; professional (no hops or sparkles, smooth flights, chips stay);
 * reduced (static rows of state glyphs, crossfades only, no bodies or travel).
 *
 * Text (chip labels) goes through an optional `text`/`measure` on the painter
 * (`SwarmTextPainter`); painters without it still get the chip, icon and ring,
 * and `snapshot()` lists every mini's words for a DOM/live-region layer.
 */
import { advancePew, clamp, hash, makePewBody, paintPew, PEW_BODY_CY, type PewBody, type PewMood, type PewPainter, type PewPalette, type RGB } from "../engine";
import { PRIORITY, type Behavior, type BehaviorContext, type BehaviorTrigger, type FormState, type MotionMode, type PoseRequest, type TaskView, type WorldState } from "../kernel/types";
import { VERA_PEW } from "../veraLife";

// ───────────────────────── tuning ─────────────────────────

/** Box edge of a mini's body: 420 dots, enough for Pew's LED face (crisp, readable expressions). Drawn near 1:1. */
export const MINI_S = 120;
/** A mini's radius relative to VERA's. */
export const MINI_K = 0.28;
/** Most minis on screen at once; further tasks show as "+N". */
export const MAX_MINIS = 8;
const BOX_R = MINI_S * 0.29;
const BUD = 0.85;
const STAGGER = 0.12;
const DWELL = 1.3;
const MERGE = 0.75;
const MERGE_STAGGER = 0.1;
const RIPPLE = 0.9;
const FADE = 0.4;
const RING_N = 20;

const GOOD: RGB = [74, 222, 128];
const RISK: RGB = [255, 92, 92];
const INK: RGB = [16, 14, 10];
const PAPER: RGB = [242, 226, 190];
const DIM: RGB = [150, 132, 96];

/** VERA's gold, red-tinted for a failed task (the risk tone). */
export const MINI_FAILED: PewPalette = {
  light: [255, 180, 170],
  base: [255, 92, 92],
  dark: [62, 24, 22],
  glow: [255, 140, 130],
  eye: [255, 214, 208],
  off: [62, 24, 22],
  alert: [255, 92, 92],
};

// ───────────────────────── pure helpers (tested) ─────────────────────────

/**
 * How full a task's ring is, from real counts only: 1 only once the task's
 * phase is done; before that each finished step closes part of the remaining
 * gap (the total is unknown, so it never claims to be nearly finished).
 */
export function taskProgress(task: Pick<TaskView, "phase" | "stepsDone">): number {
  if (task.phase === "done") return 1;
  const n = Math.max(0, task.stepsDone);
  return Math.min(0.9, 1 - Math.pow(0.65, n));
}

export type MiniState = "waiting" | "working" | "done" | "failed";

export function miniState(task: TaskView): MiniState {
  if (task.phase === "done") return "done";
  if (task.phase === "failed") return "failed";
  if (task.phase === "step") return "working";
  return "waiting";
}

/** The mini's working mood from its real current step. */
export function workMood(step: string | undefined): PewMood {
  if (!step) return "idle";
  if (/^(reading|opening|scanning|looking)/i.test(step)) return "reading";
  if (/^(reconcil|check|measur|explain|compar|rank|comput|match|tracing)/i.test(step)) return "working";
  return "typing";
}

/**
 * Formation slots around and below VERA, in her radii (x right, y down).
 * An arc that widens with the count; flipped above her when there's no room below.
 */
export function formationSlots(n: number, out: Float32Array, below = true): Float32Array {
  const spread = n <= 1 ? 0 : Math.min(176, 46 * (n - 1));
  const rx = 2.05 + 0.2 * Math.max(0, n - 2);
  const ry = 1.65 + 0.02 * n;
  if (n >= 6) {
    // Many: a wide, shallow smile with alternate minis dropped half a row, so neighbours never stack.
    const rx = 3.3;
    for (let i = 0; i < n; i++) {
      const x = -rx + (2 * rx * i) / (n - 1);
      const y = 0.45 + 1.1 * Math.sqrt(Math.max(0, 1 - (x / (rx + 0.4)) ** 2)) + (i % 2) * 1.05;
      out[i * 2] = x;
      out[i * 2 + 1] = below ? y : -y;
    }
    return out;
  }
  for (let i = 0; i < n; i++) {
    const deg = 90 + (n <= 1 ? 0 : -spread / 2 + (spread * i) / (n - 1));
    const a = (deg * Math.PI) / 180;
    out[i * 2] = -Math.cos(a) * rx;
    out[i * 2 + 1] = Math.sin(a) * ry * (below ? 1 : -1);
  }
  return out;
}

/** A rectangle in overlay px. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
const hits = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Chip font size (px) for VERA at radius r. */
export function chipFont(r: number): number {
  return clamp(r * 0.1, 9, 12);
}

/** The box one mini takes (its ring plus the chip under it, up to two lines), centred on the mini at (x, y). */
export function miniCell(x: number, y: number, mr: number, chipW: number, fs: number, lines: 1 | 2 = 2): Box {
  const w = Math.max(mr * 2.8, chipW);
  const top = mr * 1.45;
  const bottom = mr * 1.55 + fs * (lines === 2 ? 3.1 : 2.0);
  return { x: x - w / 2, y: y - top, w, h: top + bottom };
}

export interface SwarmLayout {
  /** Slot centres relative to VERA, in her radii (x right, y down), in task order. */
  slots: Float32Array;
  /** Mini size multiplier (1, or smaller when space is tight). */
  fit: number;
  /** Widest a chip may be (px). */
  chipW: number;
  /** Chip label lines allowed (2 wraps, 1 truncates). */
  lines: 1 | 2;
  /** "arc": the default formation fits; "grid": placed in free space around obstacles; "forced": nothing fit, obstacles ignored. */
  kind: "arc" | "grid" | "forced";
}

/**
 * Where `n` minis go around VERA (origin, overlay px): the arc formation if
 * it's clear of her, the content (obstacles) and the viewport edge; else the
 * nearest free cells of a grid around her (any side), shrinking the minis
 * and chips a step at a time; as a last resort, ignoring obstacles.
 * Cells never overlap each other, chips included.
 */
export function swarmLayout(n: number, o: { x: number; y: number; r: number }, obstacles: readonly Box[], view: { x?: number; y?: number; w: number; h: number } | null): SwarmLayout {
  const slots = new Float32Array(Math.max(1, n) * 2);
  const fs = chipFont(o.r);
  const her: Box = { x: o.x - o.r * 1.12, y: o.y - o.r * 1.15, w: o.r * 2.24, h: o.r * 2.3 };
  const vx = view?.x ?? 0;
  const vy = view?.y ?? 0;
  const inView = (b: Box) => !view || (b.x >= vx + 4 && b.y >= vy + 4 && b.x + b.w <= vx + view.w - 4 && b.y + b.h <= vy + view.h - 4);
  const clearOf = (b: Box) => !obstacles.some((ob) => hits({ x: b.x - 8, y: b.y - 6, w: b.w + 16, h: b.h + 12 }, ob));
  // 1) The arc, if it fits as is.
  const mr0 = o.r * MINI_K;
  const arcChip = Math.max(fs * 7, Math.min(o.r * 2.4, fs * 12));
  if (n > 0) {
    const below = !view || o.y + o.r * 2.6 < vy + view.h;
    formationSlots(n, slots, below);
    const cells: Box[] = [];
    let ok = true;
    for (let i = 0; i < n && ok; i++) {
      const c = miniCell(o.x + slots[i * 2]! * o.r, o.y + slots[i * 2 + 1]! * o.r, mr0, n >= 6 ? fs * 7 : arcChip, fs);
      ok = inView(c) && clearOf(c) && !hits(c, her) && !cells.some((d) => hits(c, d));
      cells.push(c);
    }
    if (ok) return { slots, fit: 1, chipW: n >= 6 ? fs * 7 : arcChip, lines: 2, kind: "arc" };
  }
  // 2) Free cells of a grid around her, nearest first; shrink if too few.
  const tryGrid = (fit: number, chipW: number, lines: 1 | 2, useObstacles: boolean): Box[] | null => {
    const mr = mr0 * fit;
    const probe = miniCell(0, 0, mr, chipW, fs, lines);
    const cw = probe.w + 6;
    const ch = probe.h + 4;
    const cand: { c: Box; x: number; y: number; score: number }[] = [];
    for (let i = -9; i <= 9; i++)
      for (let j = -6; j <= 7; j++) {
        const x = o.x + i * cw;
        const y = o.y + o.r * 0.2 + j * ch;
        const c = miniCell(x, y, mr, chipW, fs, lines);
        if (hits(c, her) || !inView(c) || (useObstacles && !clearOf(c))) continue;
        // Nearest first; a touch of preference for beside/below over above.
        const dx = (x - o.x) / cw;
        const dy = (y - o.y) / ch;
        cand.push({ c, x, y, score: Math.hypot(dx, dy * 1.1) + (dy < -0.5 ? 0.35 : 0) });
      }
    if (cand.length < n) return null;
    cand.sort((a, b) => a.score - b.score);
    const pickd = cand.slice(0, n);
    // Task order reads left to right, then top to bottom.
    pickd.sort((a, b) => a.x - b.x || a.y - b.y);
    pickd.forEach((p, i) => {
      slots[i * 2] = (p.x - o.x) / o.r;
      slots[i * 2 + 1] = (p.y - o.y) / o.r;
    });
    return pickd.map((p) => p.c);
  };
  // Each step down: smaller minis, narrower chips, then one-line chips: always tighter, never on top of content.
  const LEVELS: [number, number, 1 | 2][] = [
    [1, 10.5, 2], // fits "Receivables", "maturities" whole at the chip font
    [1, 8.6, 2],
    [0.85, 7.6, 2],
    [0.72, 6.6, 2],
    [0.72, 7.6, 1],
    [0.6, 6.2, 1],
  ];
  for (const [fit, cw, lines] of LEVELS) {
    const chipW = Math.max(fs * cw, mr0 * fit * 2.8);
    if (tryGrid(fit, chipW, lines, true)) return { slots, fit, chipW, lines, kind: "grid" };
  }
  const [fit, cw, lines] = LEVELS[LEVELS.length - 1]!;
  const chipW = Math.max(fs * cw, mr0 * fit * 2.8);
  if (!tryGrid(fit, chipW, lines, false)) formationSlots(n, slots, true);
  return { slots, fit, chipW, lines, kind: "forced" };
}

function ease(x: number): number {
  return x * x * (3 - 2 * x);
}
function easeOutBack(x: number): number {
  const c = 1.7;
  const y = x - 1;
  return 1 + (c + 1) * y * y * y + c * y * y;
}
function bump(x: number): number {
  return x <= 0 || x >= 1 ? 0 : Math.sin(Math.PI * x);
}

// ───────────────────────── painters ─────────────────────────

/** Optional text on a painter (the lab's and the overlay's canvas painters can add it). */
export interface SwarmTextPainter extends PewPainter {
  text(x: number, y: number, s: string, size: number, c: RGB, a: number, align: "left" | "center" | "right"): void;
  measure?(s: string, size: number): number;
}
function hasText(P: PewPainter): P is SwarmTextPainter {
  return typeof (P as Partial<SwarmTextPainter>).text === "function";
}

/** Draws a mini's S×S box into overlay space: offset, scale, alpha. One instance, reused. */
class MiniPainter implements PewPainter {
  P: PewPainter = null as unknown as PewPainter;
  ox = 0;
  oy = 0;
  ax = 0;
  ay = 0;
  kx = 1;
  ky = 1;
  alpha = 1;
  private pts: number[] = [];
  private X(x: number) {
    return this.ox + (x - this.ax) * this.kx;
  }
  private Y(y: number) {
    return this.oy + (y - this.ay) * this.ky;
  }
  private map(pts: number[]) {
    const o = this.pts;
    o.length = pts.length;
    for (let i = 0; i + 1 < pts.length; i += 2) {
      o[i] = this.X(pts[i]!);
      o[i + 1] = this.Y(pts[i + 1]!);
    }
    return o;
  }
  /** Halo strength: minis keep their glow tight so the LED face reads at small size. */
  halo = 0.45;
  dot(x: number, y: number, r: number, c: RGB, a: number) {
    // The engine's far-side dots (alpha 0.22) barely show through a mini this size: skip them (half the cost).
    if (a < 0.23 && a > 0.21) return;
    this.P.dot(this.X(x), this.Y(y), r * Math.sqrt(this.kx * this.ky), c, a * this.alpha);
  }
  glow(x: number, y: number, r: number, c: RGB, a: number) {
    this.P.glow(this.X(x), this.Y(y), r * Math.sqrt(this.kx * this.ky) * 0.75, c, a * this.alpha * this.halo);
  }
  oval(cx: number, cy: number, rx: number, ry: number, rot: number, c: RGB, a: number, glowR: number, gc: RGB) {
    const k = Math.sqrt(this.kx * this.ky);
    this.P.oval(this.X(cx), this.Y(cy), rx * this.kx, ry * this.ky, rot, c, a * this.alpha, glowR * k * this.halo, gc);
  }
  line(pts: number[], width: number, c: RGB, a: number, glowR: number, gc: RGB) {
    const k = Math.sqrt(this.kx * this.ky);
    this.P.line(this.map(pts), width * k, c, a * this.alpha, glowR * k * this.halo, gc);
  }
  poly(pts: number[], c: RGB, a: number) {
    this.P.poly(this.map(pts), c, a * this.alpha);
  }
  shadow(cx: number, cy: number, w: number, h: number, a: number) {
    this.P.shadow(this.X(cx), this.Y(cy), w * this.kx, h * this.ky, a * this.alpha);
  }
}

// ───────────────────────── the swarm ─────────────────────────

interface Mini {
  id: string;
  task: TaskView;
  order: number;
  body: PewBody | null;
  bornAt: number;
  endedAt: number;
  mergeAt: number;
  removeAt: number;
  /** Relative position (VERA radii) and velocity. */
  x: number;
  y: number;
  vx: number;
  vy: number;
  fromX: number;
  fromY: number;
  /** Shown ring fill: eases up toward taskProgress, never above it. */
  shown: number;
  stepsSeen: number;
  stepAt: number;
  mood: PewMood;
  // Last paint, for hit testing (overlay px).
  px: number;
  py: number;
  pr: number;
  chipX: number;
  chipY: number;
  chipW: number;
  chipH: number;
  chipText: string;
  chipSrc: string;
  chipText2: string;
  /** A failed task's own words (its failed step's label). */
  reason: string;
  chipFor: number;
}

export interface MiniSnapshot {
  id: string;
  label: string;
  state: MiniState;
  /** The ring's fill right now (never above taskProgress). */
  progress: number;
  stepsDone: number;
  currentStep?: string;
  /** Failed tasks: why, in the engine's words. */
  reason?: string;
  mood: PewMood;
  stage: "budding" | "out" | "merging" | "leaving";
}

let activeSwarm: Swarm | null = null;

export class Swarm {
  private minis: Mini[] = [];
  private free: PewBody[] = [];
  private absorbed = new Set<string>();
  private overflow = 0;
  private mode: MotionMode = "full";
  private now = 0;
  private splitAt = -1;
  private ripples = new Float32Array(8).fill(-99);
  private rippleI = 0;
  private slots = new Float32Array(MAX_MINIS * 2);
  private hovered: string | null = null;
  private origin = { x: 0, y: 0, r: 1 };
  private placed = false;
  /** One consolidation timeline (start, how many), so VERA's merge form runs once, smoothly. */
  private mergeStart = -1;
  private mergeCount = 0;
  private space: { x?: number; y?: number; w: number; h: number } | null = null;
  /** Content to keep clear of (overlay px): [data-vera-obstacle], nav, aside, re-read ~2×/s; or fixed via setObstacles. */
  private obstacles: Box[] = [];
  private fixedObstacles = false;
  private obstaclesAt = -1;
  private layout: SwarmLayout | null = null;
  private layoutSig = "";
  private orderSeq = 0;
  private lastStep: { id: string; at: number } | null = null;
  private painter = new MiniPainter();
  private scratch: number[] = [];

  /** Take the real tasks from the world. Minis exist only for these. */
  sync(world: WorldState, t: number): void {
    // The page changes with the world (a result lands, a rail appears): re-read what to keep clear of.
    this.obstaclesAt = -1;
    activeSwarm = this;
    this.now = t;
    const ids = new Set<string>();
    let fresh = 0;
    let shown = 0;
    for (const task of world.tasks) {
      ids.add(task.id);
      if (this.absorbed.has(task.id)) continue;
      let m = this.minis.find((x) => x.id === task.id);
      if (!m) {
        if (this.minis.filter((x) => x.removeAt < 0).length >= MAX_MINIS) {
          shown++;
          continue;
        }
        m = this.spawn(task, t + fresh * STAGGER);
        fresh++;
      }
      if (m.removeAt >= 0) continue;
      m.task = task;
      if ((task.phase === "done" || task.phase === "failed") && m.endedAt < 0) m.endedAt = t;
      if (task.phase === "failed" && !m.reason) {
        for (let k = world.steps.length - 1; k >= 0; k--) {
          const s = world.steps[k]!;
          if (s.task?.id === task.id && s.task.phase === "failed") {
            m.reason = s.label;
            break;
          }
        }
      }
      if (task.stepsDone > m.stepsSeen) {
        m.stepsSeen = task.stepsDone;
        m.stepAt = t;
        this.lastStep = { id: m.id, at: t };
      }
    }
    this.overflow = shown;
    for (const m of this.minis) if (!ids.has(m.id) && m.removeAt < 0) m.removeAt = t;
    for (const id of this.absorbed) if (!ids.has(id)) this.absorbed.delete(id);
  }

  private spawn(task: TaskView, at: number): Mini {
    const body = this.free.pop() ?? makePewBody(MINI_S, 17 + this.orderSeq * 7);
    if (this.splitAt < 0 || !this.minis.some((m) => m.removeAt < 0 && m.mergeAt < 0)) this.splitAt = at;
    const m: Mini = {
      id: task.id,
      task,
      order: this.orderSeq++,
      body,
      bornAt: at,
      endedAt: -1,
      mergeAt: -1,
      removeAt: -1,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      fromX: 0,
      fromY: 0,
      shown: 0,
      stepsSeen: task.stepsDone,
      stepAt: -99,
      mood: "idle",
      px: 0,
      py: 0,
      pr: 0,
      chipX: 0,
      chipY: 0,
      chipW: 0,
      chipH: 0,
      chipText: "",
      chipSrc: "",
      chipText2: "",
      reason: "",
      chipFor: -1,
    };
    this.minis.push(m);
    return m;
  }

  /** Tell the swarm how much room the overlay has (px, its origin at x, y); formation flips above or shifts in when tight. */
  setSpace(w: number, h: number, x = 0, y = 0): void {
    this.space = { x, y, w, h };
  }

  /** Set the content to keep clear of (overlay px); null goes back to reading the page. */
  setObstacles(boxes: Box[] | null, view?: { x?: number; y?: number; w: number; h: number }): void {
    this.fixedObstacles = boxes !== null;
    this.obstacles = boxes ?? [];
    if (view) this.space = view;
    this.layoutSig = "";
  }

  /** The current formation (for tests and the lab). */
  currentLayout(): SwarmLayout | null {
    return this.layout;
  }

  private readObstacles(t: number): void {
    if (this.fixedObstacles || typeof document === "undefined") return;
    // Wall time, not the animation clock: a still (reduced) VERA's clock doesn't advance, but the page does.
    const now = typeof performance !== "undefined" ? performance.now() / 1000 : t;
    if (this.obstaclesAt >= 0 && now - this.obstaclesAt < 0.15 && now >= this.obstaclesAt) return;
    this.obstaclesAt = now;
    const O = this.origin;
    const out: Box[] = [];
    const me = document.querySelector("[data-vera-self]");
    document.querySelectorAll("[data-vera-obstacle], nav, aside").forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      // A region that holds VERA herself isn't something to keep clear of .
      if (me ? el.contains(me) : this.placed && O.x >= r.left && O.x <= r.right && O.y >= r.top && O.y <= r.bottom) return;
      out.push({ x: r.left, y: r.top, w: r.width, h: r.height });
    });
    this.obstacles = out;
  }

  /** Where VERA is (overlay px), before the first paint; paint keeps it current. */
  place(origin: { x: number; y: number; r: number }): void {
    this.origin.x = origin.x;
    this.origin.y = origin.y;
    this.origin.r = origin.r;
    this.placed = true;
  }

  /** The mini under the pointer shows its current step. */
  hover(id: string | null): void {
    this.hovered = id;
  }

  advance(t: number, dt: number, mode: MotionMode): void {
    this.mode = mode;
    this.now = t;
    const live = this.minis.filter((m) => m.removeAt < 0 && m.mergeAt < 0);
    // Consolidation: every task ended (the minis have shown it), done ones fly home.
    if (live.length > 0 && live.every((m) => m.endedAt >= 0 && t - m.endedAt >= (mode === "full" ? 0.9 : 0.5) && t - m.bornAt >= BUD)) {
      const lastEnd = Math.max(...live.map((m) => m.endedAt));
      if (t - lastEnd >= (mode === "full" ? DWELL : DWELL * 0.7)) {
        let k = 0;
        for (const m of live)
          if (m.task.phase === "done") {
            m.mergeAt = t + k++ * MERGE_STAGGER;
            m.fromX = m.x;
            m.fromY = m.y;
          }
        if (k > 0) {
          this.mergeStart = t;
          this.mergeCount = k;
        }
      }
    }
    // Formation for those still out.
    const out = this.minis.filter((m) => m.removeAt < 0 && m.mergeAt < 0).sort((a, b) => a.order - b.order);
    this.readObstacles(t);
    const O = this.origin;
    const sig = `${out.length}#${Math.round(O.x / 4)},${Math.round(O.y / 4)},${Math.round(O.r)}#${this.placed ? 1 : 0}#${this.space ? `${this.space.x ?? 0},${this.space.y ?? 0},${this.space.w}x${this.space.h}` : "-"}#${this.obstacles.map((b) => `${b.x | 0},${b.y | 0},${b.w | 0},${b.h | 0}`).join(";")}`;
    if (sig !== this.layoutSig) {
      this.layoutSig = sig;
      if (this.placed) {
        this.layout = swarmLayout(out.length, O, this.obstacles, this.space);
        (globalThis as { __veraSwarmLayout?: unknown }).__veraSwarmLayout = { kind: this.layout.kind, fit: this.layout.fit, lines: this.layout.lines, n: out.length, obstacles: this.obstacles.length, origin: { ...O } };
        this.slots.set(this.layout.slots.subarray(0, Math.min(this.slots.length, this.layout.slots.length)));
      } else {
        this.layout = null;
        formationSlots(out.length, this.slots, true);
      }
    }
    const minD = MINI_K * this.fitK() * 3.4;
    for (let i = 0; i < out.length; i++) {
      const m = out[i]!;
      let sx = this.slots[i * 2]!;
      const sy = this.slots[i * 2 + 1]!;
      if (this.space && this.placed && !this.layout) {
        const r = this.origin.r;
        const sx0 = this.space.x ?? 0;
        const lo = (sx0 + MINI_K * 2.2 * r - this.origin.x) / r;
        const hi = (sx0 + this.space.w - MINI_K * 2.2 * r - this.origin.x) / r;
        sx = clamp(sx, lo, Math.max(lo, hi));
      }
      const q = (t - m.bornAt) / BUD;
      if (q < 1 || mode === "reduced") {
        // Bud flight: from her surface, up and out, to the slot.
        const e = mode === "reduced" ? 1 : ease(clamp(q, 0, 1));
        const d = Math.hypot(sx, sy) || 1;
        const x0 = (sx / d) * 0.55;
        const y0 = (sy / d) * 0.55;
        const cxp = sx * 0.55;
        const cyp = sy * 0.55 - 0.9;
        const u = 1 - e;
        m.x = u * u * x0 + 2 * u * e * cxp + e * e * sx;
        m.y = u * u * y0 + 2 * u * e * cyp + e * e * sy;
        m.vx = 0;
        m.vy = 0;
        continue;
      }
      let ax = 40 * (sx - m.x) - 11 * m.vx;
      let ay = 40 * (sy - m.y) - 11 * m.vy;
      for (const o of out) {
        if (o === m) continue;
        const dx = m.x - o.x;
        const dy = m.y - o.y;
        const dd = Math.hypot(dx, dy);
        if (dd > 1e-4 && dd < minD) {
          const f = (60 * (minD - dd)) / minD / dd;
          ax += dx * f;
          ay += dy * f;
        }
      }
      m.vx += ax * dt;
      m.vy += ay * dt;
      m.x += m.vx * dt;
      m.y += m.vy * dt;
    }
    // Merging and leaving minis; release bodies to the pool.
    for (let i = this.minis.length - 1; i >= 0; i--) {
      const m = this.minis[i]!;
      if (m.mergeAt >= 0 && t >= m.mergeAt) {
        const q = (t - m.mergeAt) / MERGE;
        if (q >= 1) {
          this.ripples[this.rippleI++ % this.ripples.length] = t;
          this.absorbed.add(m.id);
          this.release(i);
          continue;
        }
        const e = q * q;
        m.x = m.fromX * (1 - e);
        m.y = m.fromY * (1 - e) - Math.sin(Math.PI * q) * 0.35;
      }
      if (m.removeAt >= 0 && t - m.removeAt >= FADE) this.release(i);
    }
    // Ring and mood follow the real task.
    for (const m of this.minis) {
      const target = taskProgress(m.task);
      m.shown = Math.min(target, m.shown + (target - m.shown) * Math.min(1, dt * 5) + dt * 0.05);
      m.mood = this.moodOf(m, t);
      if (mode !== "reduced" && m.body) {
        const d = Math.hypot(m.x, m.y) || 1;
        const st = miniState(m.task);
        const lx = st === "working" ? 0 : -(m.x / d) * 0.6;
        const ly = st === "working" ? 0.35 : -(m.y / d) * 0.4;
        advancePew(m.body, t, dt, m.mood, lx, ly);
      }
    }
    if (!this.minis.some((m) => m.removeAt < 0)) this.splitAt = -1;
  }

  private release(i: number) {
    const m = this.minis[i]!;
    if (m.body && this.free.length < MAX_MINIS) this.free.push(m.body);
    m.body = null;
    this.minis.splice(i, 1);
  }

  private moodOf(m: Mini, t: number): PewMood {
    const st = miniState(m.task);
    const full = this.mode === "full";
    if (st === "done") return full && t - m.endedAt < 1.6 ? "happy" : "idle";
    if (st === "failed") return full && t - m.endedAt < 1.4 ? "oops" : "worried";
    if (st === "waiting") return "idle";
    return workMood(m.task.currentStep);
  }

  /** VERA's own form for the current stage: split while minis are out, merge while they come home, else null. */
  form(t: number = this.now): FormState | null {
    if (this.mergeStart >= 0) {
      const total = MERGE + MERGE_STAGGER * (this.mergeCount - 1) + 0.35;
      const p = (t - this.mergeStart) / total;
      if (p < 1) return { kind: "merge", count: this.mergeCount, progress: clamp(p, 0, 1) };
      this.mergeStart = -1;
    }
    const out = this.minis.filter((m) => m.removeAt < 0 && !(m.task.phase === "failed" && m.endedAt >= 0 && this.allEnded()));
    if (out.length > 0 && this.splitAt >= 0) return { kind: "split", count: out.length, progress: clamp((t - this.splitAt) / BUD, 0, 1) };
    return null;
  }

  private allEnded() {
    return this.minis.every((m) => m.endedAt >= 0);
  }

  /** Are any tasks still running? */
  running(): boolean {
    return this.minis.some((m) => m.removeAt < 0 && m.endedAt < 0);
  }

  /** Direction (-1..1, from VERA) to the mini whose real step just landed, for a conductor's point; null otherwise. */
  pointTarget(t: number = this.now): { x: number; y: number; amount: number } | null {
    const ls = this.lastStep;
    if (!ls || t - ls.at > 0.9) return null;
    const m = this.minis.find((x) => x.id === ls.id);
    if (!m) return null;
    return { x: clamp(m.x / 2.5, -1, 1), y: clamp(m.y / 2.5, -1, 1), amount: bump((t - ls.at) / 0.9) };
  }

  snapshot(): MiniSnapshot[] {
    const t = this.now;
    return this.minis.map((m) => ({
      id: m.id,
      label: m.task.label,
      state: miniState(m.task),
      progress: m.shown,
      stepsDone: m.task.stepsDone,
      ...(m.task.currentStep ? { currentStep: m.task.currentStep } : {}),
      ...(m.reason ? { reason: m.reason } : {}),
      mood: m.mood,
      stage: m.removeAt >= 0 ? "leaving" : m.mergeAt >= 0 ? "merging" : t - m.bornAt < BUD ? "budding" : "out",
    }));
  }

  hit(x: number, y: number): TaskView | null {
    for (let i = this.minis.length - 1; i >= 0; i--) {
      const m = this.minis[i]!;
      if (m.removeAt >= 0 || m.pr <= 0) continue;
      if (Math.hypot(x - m.px, y - m.py) <= m.pr * 1.3) return m.task;
      if (x >= m.chipX && x <= m.chipX + m.chipW && y >= m.chipY && y <= m.chipY + m.chipH) return m.task;
    }
    return null;
  }

  // ───────────────────────── paint ─────────────────────────

  paint(P: PewPainter, origin: { x: number; y: number; r: number }, t: number): void {
    this.place(origin);
    const r = origin.r;
    if (this.mode === "reduced") return this.paintReduced(P, origin, t);
    // Ripples where minis merged.
    for (let i = 0; i < this.ripples.length; i++) {
      const q = (t - this.ripples[i]!) / RIPPLE;
      if (q < 0 || q >= 1) continue;
      const rad = r * (1.02 + 0.6 * ease(q));
      const a = (1 - q) * 0.55;
      for (let k = 0; k < 40; k++) {
        const ang = (k / 40) * Math.PI * 2;
        P.dot(origin.x + Math.cos(ang) * rad, origin.y + Math.sin(ang) * rad, r * 0.018, VERA_PEW.base, a);
      }
      P.glow(origin.x, origin.y, rad, VERA_PEW.glow, a * 0.25);
    }
    const n = this.minis.length;
    const fs = chipFont(r);
    for (let i = 0; i < n; i++) this.paintTether(P, this.minis[i]!, origin, t);
    for (let i = 0; i < n; i++) this.paintMini(P, this.minis[i]!, origin, t, fs);
    if (this.overflow > 0 && hasText(P)) {
      P.text(origin.x, origin.y + r * 2.6, `+${this.overflow} more`, fs, DIM, 0.9, "center");
    }
  }

  private alphaOf(m: Mini, t: number): number {
    let a = 1;
    if (m.removeAt >= 0) a *= 1 - clamp((t - m.removeAt) / FADE, 0, 1);
    if (m.mergeAt >= 0 && t >= m.mergeAt) a *= 1 - ease(clamp((t - m.mergeAt) / MERGE - 0.55, 0, 0.45) / 0.45);
    return a;
  }

  private scaleOf(m: Mini, t: number): number {
    const q = (t - m.bornAt) / BUD;
    let s = 1;
    if (q < 0) return 0;
    if (q < 1) s = this.mode === "full" ? 0.15 + 0.85 * easeOutBack(clamp(q / 0.6, 0, 1)) : 0.15 + 0.85 * ease(clamp(q / 0.6, 0, 1));
    if (m.mergeAt >= 0 && t >= m.mergeAt) s *= 1 - 0.75 * clamp((t - m.mergeAt) / MERGE, 0, 1);
    return s;
  }

  private paintTether(P: PewPainter, m: Mini, o: { x: number; y: number; r: number }, t: number) {
    if (m.mergeAt >= 0 || t - m.bornAt < BUD * 0.8) return;
    const a = this.alphaOf(m, t);
    const d = Math.hypot(m.x, m.y);
    if (d < 1.5) return;
    const ux = m.x / d;
    const uy = m.y / d;
    const s0 = 1.08;
    const s1 = d - MINI_K * 1.5;
    const ended = m.endedAt >= 0;
    for (let k = 0; k <= 6; k++) {
      const s = s0 + ((s1 - s0) * k) / 6;
      P.dot(o.x + ux * s * o.r, o.y + uy * s * o.r, o.r * 0.014, VERA_PEW.base, (ended ? 0.1 : 0.2) * a);
    }
    // A real step landed: a spark runs home along the tether (the mini reporting back).
    const q = (t - m.stepAt) / 0.6;
    if (q >= 0 && q < 1) {
      const s = s1 + (s0 - s1) * ease(q);
      const x = o.x + ux * s * o.r;
      const y = o.y + uy * s * o.r;
      P.dot(x, y, o.r * 0.03, VERA_PEW.light, a * (1 - q * 0.5));
      P.glow(x, y, o.r * 0.1, VERA_PEW.glow, a * 0.5 * (1 - q));
    }
  }

  private paintMini(P: PewPainter, m: Mini, o: { x: number; y: number; r: number }, t: number, fs: number) {
    const a = this.alphaOf(m, t);
    const sc = this.scaleOf(m, t);
    m.pr = 0;
    if (a <= 0.01 || sc <= 0.01 || !m.body) return;
    const mr = o.r * MINI_K * this.fitK() * sc;
    const x = o.x + m.x * o.r;
    const y = o.y + m.y * o.r;
    const st = miniState(m.task);
    const waiting = st === "waiting";
    // Squash-pop as it buds; a hop when it finishes (full mode only).
    let sqx = 1;
    let sqy = 1;
    let hop = 0;
    if (this.mode === "full") {
      const pop = bump((t - m.bornAt) / (BUD * 0.35));
      sqx += 0.22 * pop;
      sqy -= 0.2 * pop;
      if (st === "done" && m.endedAt >= 0) hop = Math.max(0, Math.sin(Math.PI * clamp((t - m.endedAt) / 0.45, 0, 1))) * mr * 0.55;
    }
    const k = mr / BOX_R;
    const mp = this.painter;
    mp.P = P;
    mp.ax = MINI_S / 2;
    mp.ay = MINI_S * PEW_BODY_CY;
    mp.ox = x;
    mp.oy = y - hop;
    mp.kx = k * sqx;
    mp.ky = k * sqy;
    mp.alpha = a * (waiting ? 0.7 : 1);
    paintPew(m.body, t, m.mood, st === "failed" ? MINI_FAILED : VERA_PEW, mp);
    m.px = x;
    m.py = y - hop;
    m.pr = mr;
    if (sc < 0.6) return;
    this.paintRing(P, m, x, y - hop, mr, a, st);
    this.paintBadge(P, m, x, y - hop, mr, a, st, t);
    const home = m.mergeAt >= 0 ? clamp((t - m.mergeAt) / (MERGE * 0.35), 0, 1) : 0;
    if (home < 1) this.paintChip(P, m, x, y + mr * 1.55, a * (1 - home), fs, st);
  }

  private paintRing(P: PewPainter, m: Mini, x: number, y: number, mr: number, a: number, st: MiniState) {
    const rad = mr * 1.32;
    const lit = m.shown * RING_N;
    const col = st === "done" ? GOOD : st === "failed" ? RISK : VERA_PEW.base;
    for (let i = 0; i < RING_N; i++) {
      const ang = -Math.PI / 2 + (i / RING_N) * Math.PI * 2;
      const px = x + Math.cos(ang) * rad;
      const py = y + Math.sin(ang) * rad;
      const on = clamp(lit - i, 0, 1);
      P.dot(px, py, mr * 0.055, VERA_PEW.off, a * 0.8);
      if (on > 0.02) {
        P.dot(px, py, mr * 0.06, col, a * on);
        if (on > 0.5) P.glow(px, py, mr * 0.16, col, a * 0.35 * on);
      }
    }
  }

  private paintBadge(P: PewPainter, m: Mini, x: number, y: number, mr: number, a: number, st: MiniState, t: number) {
    if (st !== "done" && st !== "failed") return;
    const age = t - m.endedAt;
    const pop = this.mode === "full" ? easeOutBack(clamp(age / 0.35, 0, 1)) : ease(clamp(age / 0.3, 0, 1));
    if (pop <= 0) return;
    const bx = x + mr * 0.95;
    const by = y - mr * 0.95;
    const br = mr * 0.3 * pop;
    const col = st === "done" ? GOOD : RISK;
    P.oval(bx, by, br, br, 0, INK, a, br * 0.6, col);
    P.line(ringPts(this.scratch, bx, by, br, 14), mr * 0.05, col, a, 0, col);
    const s = br * 0.5;
    const pts = this.scratch;
    if (st === "done") {
      pts.length = 6;
      pts[0] = bx - s * 0.9;
      pts[1] = by + s * 0.05;
      pts[2] = bx - s * 0.25;
      pts[3] = by + s * 0.65;
      pts[4] = bx + s * 0.95;
      pts[5] = by - s * 0.6;
      P.line(pts, mr * 0.075, col, a, mr * 0.08, col);
    } else {
      pts.length = 4;
      pts[0] = bx - s * 0.7;
      pts[1] = by - s * 0.7;
      pts[2] = bx + s * 0.7;
      pts[3] = by + s * 0.7;
      P.line(pts, mr * 0.075, col, a, mr * 0.08, col);
      pts[0] = bx + s * 0.7;
      pts[2] = bx - s * 0.7;
      P.line(pts, mr * 0.075, col, a, mr * 0.08, col);
    }
    // Check sparkle (full mode): a burst of LEDs.
    if (st === "done" && this.mode === "full" && age < 0.9) {
      const q = age / 0.9;
      for (let i = 0; i < 8; i++) {
        const ang = (i / 8) * Math.PI * 2 + hash(i + m.order * 3.1) * 0.5;
        const d = mr * (1.15 + 0.9 * ease(q));
        const px = x + Math.cos(ang) * d;
        const py = y + Math.sin(ang) * d;
        P.dot(px, py, mr * 0.06 * (1 - q * 0.6), i % 2 ? GOOD : VERA_PEW.light, a * (1 - q));
        P.glow(px, py, mr * 0.18, VERA_PEW.glow, a * 0.4 * (1 - q));
      }
    }
  }

  private paintChip(P: PewPainter, m: Mini, cx: number, cy: number, a: number, fs: number, st: MiniState) {
    const hov = this.hovered === m.id;
    const maxW = this.chipRoom() - 6;
    const iconW = fs * 1.5;
    const pad = fs * 0.6;
    const label = m.task.label;
    const key = Math.round(maxW) * 4 + (this.layout?.lines ?? 2);
    if (m.chipFor !== key || m.chipSrc !== label) {
      m.chipSrc = label;
      const room = Math.max(fs * 4, maxW - iconW - pad * 2);
      const [l1, l2] = this.layout?.lines === 1 ? [fit(P, label, fs, room), ""] : wrap2(P, label, fs, room);
      m.chipText = l1;
      m.chipText2 = l2;
      m.chipFor = key;
    }
    const two = m.chipText2 !== "";
    const tw = Math.max(measure(P, m.chipText, fs), two ? measure(P, m.chipText2, fs) : 0);
    const w = Math.max(fs * 3, tw + iconW + pad * 2);
    const h = fs * (two ? 3.0 : 1.9);
    const x0 = cx - w / 2;
    const y0 = cy;
    m.chipX = x0;
    m.chipY = y0;
    m.chipW = w;
    m.chipH = h;
    const edge = st === "failed" ? RISK : st === "done" ? GOOD : VERA_PEW.base;
    const pts = pill(this.scratch, x0, y0, w, h, fs * 0.95);
    P.poly(pts, INK, a * 0.92);
    P.line(pts, 1, edge, a * (hov ? 0.9 : 0.4), 0, edge);
    toolIcon(P, this.scratch, m.task.tool ?? m.task.id, x0 + pad + fs * 0.45, y0 + h / 2, fs * 0.42, st === "failed" ? RISK : VERA_PEW.base, a);
    if (hasText(P)) {
      const ink = st === "waiting" ? DIM : PAPER;
      if (two) {
        P.text(x0 + pad + iconW, y0 + h * 0.33, m.chipText, fs, ink, a, "left");
        P.text(x0 + pad + iconW, y0 + h * 0.69, m.chipText2, fs, ink, a, "left");
      } else P.text(x0 + pad + iconW, y0 + h / 2, m.chipText, fs, ink, a, "left");
    }
    // Hover (and every failure): the real current step, or the reason it failed.
    const detail = st === "failed" ? m.reason || m.task.currentStep || "Failed" : hov ? (m.task.currentStep ?? (st === "waiting" ? "Waiting to start" : "")) : "";
    if (!detail || !hasText(P)) return;
    const steps = `${m.task.stepsDone} step${m.task.stepsDone === 1 ? "" : "s"} done`;
    const room = Math.max(maxW * 1.6, 180);
    const line = fit(P, detail, fs * 0.92, room - pad * 2);
    const dw = Math.max(measure(P, line, fs * 0.92), measure(P, steps, fs * 0.85)) + pad * 2;
    const dh = fs * 3.1;
    const dx = cx - dw / 2;
    const dy = y0 + h + 4;
    const dp = pill(this.scratch, dx, dy, dw, dh, fs * 0.5);
    P.poly(dp, INK, a * 0.95);
    P.line(dp, 1, edge, a * 0.35, 0, edge);
    P.text(dx + pad, dy + dh * 0.33, line, fs * 0.92, st === "failed" ? RISK : PAPER, a, "left");
    P.text(dx + pad, dy + dh * 0.72, steps, fs * 0.85, DIM, a, "left");
  }

  /** Horizontal room per chip: the spacing between neighbouring slots. */
  /** Mini size multiplier from the layout. */
  private fitK(): number {
    return this.layout?.fit ?? 1;
  }

  private chipRoom(): number {
    if (this.layout) return this.layout.chipW + 6;
    const n = this.minis.filter((m) => m.removeAt < 0 && m.mergeAt < 0).length;
    const r = this.origin.r;
    if (n <= 1) return r * 2.4;
    let best = Infinity;
    for (let i = 0; i + 1 < n; i++) {
      if (n >= 6) {
        // Staggered rows: a chip only meets the next one in its own row.
        if (i + 2 < n) best = Math.min(best, Math.abs(this.slots[(i + 2) * 2]! - this.slots[i * 2]!) * 0.96);
        continue;
      }
      const dx = this.slots[(i + 1) * 2]! - this.slots[i * 2]!;
      const dy = this.slots[(i + 1) * 2 + 1]! - this.slots[i * 2 + 1]!;
      // Chips sit under their minis: neighbours half a row apart only collide with the next one in their own row.
      best = Math.min(best, Math.abs(dy) > 0.45 ? Math.hypot(dx, dy) * 1.1 : Math.abs(dx));
    }
    return Math.max(r * 0.9, best * r);
  }

  /** Reduced motion: still rows of state glyphs under her, crossfades only. */
  private paintReduced(P: PewPainter, o: { x: number; y: number; r: number }, t: number) {
    const list = this.minis;
    const cols = Math.min(4, Math.max(1, list.length));
    const fs = clamp(o.r * 0.1, 9, 12);
    const gap = Math.max(o.r * 0.95, fs * 11);
    const gr = o.r * 0.16;
    for (let i = 0; i < list.length; i++) {
      const m = list[i]!;
      const a = this.alphaOf(m, t) * (m.mergeAt >= 0 ? 1 - clamp((t - m.mergeAt) / MERGE, 0, 1) : 1);
      if (a <= 0.01) continue;
      const row = Math.floor(i / cols);
      const col = i % cols;
      const inRow = Math.min(cols, list.length - row * cols);
      const x = o.x + (col - (inRow - 1) / 2) * gap;
      const y = o.y + o.r * 1.55 + row * (gr * 2 + fs * 3.2);
      const st = miniState(m.task);
      const colr = st === "done" ? GOOD : st === "failed" ? RISK : VERA_PEW.base;
      // Ring = real progress.
      m.shown = taskProgress(m.task);
      const lit = m.shown * 16;
      for (let k = 0; k < 16; k++) {
        const ang = -Math.PI / 2 + (k / 16) * Math.PI * 2;
        P.dot(x + Math.cos(ang) * gr, y + Math.sin(ang) * gr, gr * 0.09, lit - k > 0.5 ? colr : VERA_PEW.off, a);
      }
      const s = gr * 0.45;
      const pts = this.scratch;
      if (st === "done") {
        pts.length = 6;
        pts[0] = x - s;
        pts[1] = y;
        pts[2] = x - s * 0.3;
        pts[3] = y + s * 0.7;
        pts[4] = x + s;
        pts[5] = y - s * 0.7;
        P.line(pts, gr * 0.14, colr, a, 0, colr);
      } else if (st === "failed") {
        pts.length = 4;
        pts[0] = x - s;
        pts[1] = y - s;
        pts[2] = x + s;
        pts[3] = y + s;
        P.line(pts, gr * 0.14, colr, a, 0, colr);
        pts[0] = x + s;
        pts[2] = x - s;
        P.line(pts, gr * 0.14, colr, a, 0, colr);
      } else if (st === "working") {
        for (let k = 0; k < 3; k++) P.dot(x + (k - 1) * s * 0.8, y, gr * 0.1, colr, a);
      } else {
        P.dot(x, y, gr * 0.12, VERA_PEW.off, a);
      }
      m.px = x;
      m.py = y;
      m.pr = gr;
      m.chipX = x - gap / 2;
      m.chipY = y + gr * 1.3;
      m.chipW = gap;
      m.chipH = fs * 2;
      if (hasText(P)) {
        if (m.chipFor !== Math.round(gap)) {
          m.chipText = fit(P, m.task.label, fs, gap - 8);
          m.chipFor = Math.round(gap);
        }
        P.text(x, y + gr * 1.3 + fs * 0.6, m.chipText, fs, PAPER, a, "center");
        const detail = st === "failed" ? m.reason || m.task.currentStep || "Failed" : this.hovered === m.id ? m.task.currentStep : undefined;
        if (detail) P.text(x, y + gr * 1.3 + fs * 1.8, fit(P, detail, fs * 0.9, gap * 1.6), fs * 0.9, st === "failed" ? RISK : DIM, a, "center");
      }
    }
  }
}

// ───────────────────────── drawing helpers ─────────────────────────

function measure(P: PewPainter, s: string, size: number): number {
  return hasText(P) && P.measure ? P.measure(s, size) : s.length * size * 0.56;
}

function fit(P: PewPainter, s: string, size: number, maxW: number): string {
  if (measure(P, s, size) <= maxW) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (measure(P, s.slice(0, mid).trimEnd() + "…", size) <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return s.slice(0, Math.max(1, lo)).trimEnd() + "…";
}

/** Full label on one line if it fits, else two lines broken at a word (the second line fitted). */
function wrap2(P: PewPainter, s: string, size: number, maxW: number): [string, string] {
  if (measure(P, s, size) <= maxW) return [s, ""];
  const words = s.split(" ");
  let best = -1;
  for (let i = 1; i < words.length; i++) if (measure(P, words.slice(0, i).join(" "), size) <= maxW) best = i;
  if (best < 0) return [fit(P, s, size, maxW), ""];
  return [words.slice(0, best).join(" "), fit(P, words.slice(best).join(" "), size, maxW)];
}

function ringPts(o: number[], x: number, y: number, r: number, n: number): number[] {
  o.length = (n + 1) * 2;
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    o[i * 2] = x + Math.cos(a) * r;
    o[i * 2 + 1] = y + Math.sin(a) * r;
  }
  return o;
}

/** A rounded rectangle as a closed point list (reused array). */
function pill(o: number[], x: number, y: number, w: number, h: number, rad = h / 2): number[] {
  const r = Math.min(rad, h / 2, w / 2);
  const seg = 5;
  o.length = 0;
  const corner = (cx: number, cy: number, a0: number) => {
    for (let i = 0; i <= seg; i++) {
      const a = a0 + (i / seg) * (Math.PI / 2);
      o.push(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
  };
  corner(x + w - r, y + r, -Math.PI / 2);
  corner(x + w - r, y + h - r, 0);
  corner(x + r, y + h - r, Math.PI / 2);
  corner(x + r, y + r, Math.PI);
  o.push(o[0]!, o[1]!);
  return o;
}

/** A tiny glyph for the task's tool, in strokes. */
function toolIcon(P: PewPainter, o: number[], tool: string, x: number, y: number, s: number, c: RGB, a: number) {
  const w = s * 0.22;
  const L = (...p: number[]) => {
    o.length = p.length;
    for (let i = 0; i < p.length; i++) o[i] = p[i]!;
    P.line(o, w, c, a, 0, c);
  };
  const t = tool.toLowerCase();
  if (/debt|loan|matur/.test(t)) {
    // a bank: roof and three columns
    L(x - s, y - s * 0.35, x, y - s, x + s, y - s * 0.35, x - s, y - s * 0.35);
    for (const dx of [-0.6, 0, 0.6]) L(x + dx * s, y - s * 0.15, x + dx * s, y + s * 0.6);
    L(x - s, y + s * 0.85, x + s, y + s * 0.85);
  } else if (/receiv|aging|\bar\b|^ar/.test(t)) {
    // a coin
    L(...ringPts([], x, y, s * 0.9, 12));
    L(x, y - s * 0.5, x, y + s * 0.5);
  } else if (/leas|occup/.test(t)) {
    // a key
    L(...ringPts([], x - s * 0.45, y, s * 0.42, 10));
    L(x, y, x + s, y, x + s, y + s * 0.4);
    L(x + s * 0.55, y, x + s * 0.55, y + s * 0.3);
  } else if (/cost|expens|anomal/.test(t)) {
    // a receipt
    L(x - s * 0.7, y - s, x + s * 0.7, y - s, x + s * 0.7, y + s, x + s * 0.35, y + s * 0.75, x, y + s, x - s * 0.35, y + s * 0.75, x - s * 0.7, y + s, x - s * 0.7, y - s);
    L(x - s * 0.35, y - s * 0.4, x + s * 0.35, y - s * 0.4);
    L(x - s * 0.35, y + s * 0.15, x + s * 0.2, y + s * 0.15);
  } else if (/recon|ledger|rent_roll|match/.test(t)) {
    // two arrows: reconcile
    L(x - s, y - s * 0.4, x + s, y - s * 0.4, x + s * 0.55, y - s * 0.85);
    L(x + s, y + s * 0.4, x - s, y + s * 0.4, x - s * 0.55, y + s * 0.85);
  } else if (/scenario|trend|chart|budget/.test(t)) {
    L(x - s * 0.7, y + s, x - s * 0.7, y + s * 0.1);
    L(x, y + s, x, y - s * 0.5);
    L(x + s * 0.7, y + s, x + s * 0.7, y - s);
  } else {
    // a document
    L(x - s * 0.7, y - s, x + s * 0.3, y - s, x + s * 0.7, y - s * 0.6, x + s * 0.7, y + s, x - s * 0.7, y + s, x - s * 0.7, y - s);
    L(x - s * 0.35, y - s * 0.1, x + s * 0.35, y - s * 0.1);
    L(x - s * 0.35, y + s * 0.4, x + s * 0.35, y + s * 0.4);
  }
}

// ───────────────────────── triggers (behaviours on VERA herself) ─────────────────────────

/** Tasks running according to the world alone (when no Swarm is synced). */
function worldRunning(w: WorldState): number {
  return w.tasks.filter((t) => t.phase !== "done" && t.phase !== "failed").length;
}

function splitBehavior(): Behavior {
  let since = -1;
  return {
    id: "swarm.split",
    channels: ["form"],
    priority: PRIORITY.operation,
    interruptible: true,
    modes: ["full", "professional"],
    start(ctx) {
      since = ctx.t;
    },
    update(ctx): PoseRequest | "done" {
      if (activeSwarm) {
        const f = activeSwarm.form(ctx.t);
        return f?.kind === "split" ? { form: f } : "done";
      }
      const n = worldRunning(ctx.world);
      if (n === 0) return "done";
      if (since < 0) since = ctx.t;
      return { form: { kind: "split", count: n, progress: clamp((ctx.t - since) / BUD, 0, 1) } };
    },
  };
}

function mergeBehavior(): Behavior {
  let since = -1;
  let count = 1;
  return {
    id: "swarm.merge",
    channels: ["form"],
    priority: PRIORITY.operation,
    interruptible: false,
    modes: ["full", "professional"],
    start(ctx) {
      since = ctx.t;
      count = Math.max(1, ctx.world.tasks.filter((t) => t.phase === "done").length);
    },
    update(ctx): PoseRequest | "done" {
      if (activeSwarm) {
        const f = activeSwarm.form(ctx.t);
        return f?.kind === "merge" ? { form: f } : "done";
      }
      if (since < 0) since = ctx.t;
      const p = (ctx.t - since) / (MERGE + MERGE_STAGGER * (count - 1));
      return p >= 1 ? "done" : { form: { kind: "merge", count, progress: p } };
    },
  };
}

function conductBehavior(): Behavior {
  return {
    id: "swarm.conduct",
    channels: ["gesture"],
    priority: PRIORITY.operation,
    interruptible: true,
    modes: ["full", "professional"],
    update(ctx): PoseRequest | "done" {
      const running = activeSwarm ? activeSwarm.running() : worldRunning(ctx.world) > 0;
      if (!running) return "done";
      const pt = activeSwarm?.pointTarget(ctx.t);
      if (ctx.mode === "professional") return pt ? { gesture: { kind: "nod", amount: 0.4 * pt.amount } } : {};
      // A conductor: a nod-point toward the mini whose step just landed, else a gentle sway.
      if (pt) return { gesture: { kind: "point", toward: { x: pt.x, y: pt.y }, amount: 0.6 * pt.amount } };
      return { gesture: { kind: "tilt", angle: 0.07 * Math.sin(ctx.t * 1.4) } };
    },
  };
}

export const swarmTriggers: BehaviorTrigger[] = [
  {
    id: "swarm.split",
    react(e, ctx: BehaviorContext) {
      if (ctx.mode === "reduced") return;
      if (e.type !== "tick" && e.type !== "step") return;
      const f = activeSwarm?.form(ctx.t);
      if (activeSwarm ? f?.kind === "split" : worldRunning(ctx.world) > 0) return [splitBehavior()];
    },
  },
  {
    id: "swarm.conduct",
    react(e, ctx) {
      if (ctx.mode === "reduced") return;
      if (e.type !== "tick" && e.type !== "step") return;
      if (activeSwarm ? activeSwarm.running() : worldRunning(ctx.world) > 0) return [conductBehavior()];
    },
  },
  {
    id: "swarm.merge",
    react(e, ctx) {
      if (ctx.mode === "reduced") return;
      if (e.type !== "tick" && e.type !== "step") return;
      if (activeSwarm) {
        if (activeSwarm.form(ctx.t)?.kind === "merge") return [mergeBehavior()];
        return;
      }
      const w = ctx.world;
      if (w.tasks.length > 0 && worldRunning(w) === 0 && w.tasks.some((t) => t.phase === "done" && t.endedAt !== undefined && ctx.t - t.endedAt < 3)) return [mergeBehavior()];
    },
  },
];

/** For tests: forget the swarm the triggers follow. */
export function _resetActiveSwarm(): void {
  activeSwarm = null;
}
