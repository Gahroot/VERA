/**
 * VERA on top of the Pew engine: her states, her colour, her idle life,
 * her reactions and her accessories. Pure and DOM-free (tested under vitest).
 *
 * The body, face, moods, sleep styles, touch and painting are Pew's, ported
 * 1:1 in `engineBody.ts` / `enginePaint.ts`. This file only decides which
 * mood she shows for an app state, and draws what she holds or wears in the
 * same LED-dot language.
 */
import { feedPew, hash, smooth, fract, clamp, TAU, type PewBody, type PewMood, type PewPainter, type PewPalette, type RGB } from "./engineBody";
import { nextLifeBeat } from "./homeLife";
import type { PewFrame } from "./enginePaint";

export const VERA_STATES = ["idle", "listening", "thinking", "speaking", "found", "concerned", "skeptical", "offline"] as const;
export type VeraState = (typeof VERA_STATES)[number];
export type PulseKind = "evidence" | "step" | "risk";

/** What she can wear or hold. */
export const VERA_PROPS = ["glasses", "magnifier", "calculator", "headset"] as const;
export type VeraPropName = (typeof VERA_PROPS)[number];
export type VeraProp = "none" | "auto" | VeraPropName;

/** VERA's signal gold: one hue, solid. Lit LEDs gold, the brightest a pale gold, the body a dark unlit gold. */
export const VERA_PEW: PewPalette = {
  light: [255, 227, 161],
  base: [245, 196, 81],
  dark: [58, 46, 18],
  glow: [255, 227, 161],
  eye: [255, 240, 204],
  off: [58, 46, 18],
  // Startled or worried: the brand's watch tone.
  alert: [255, 128, 84],
};

export function rgbCss([r, g, b]: RGB): string {
  return `rgb(${r | 0}, ${g | 0}, ${b | 0})`;
}

/** The accessory a state picks when the app leaves it to her. */
export function autoProp(state: VeraState): VeraPropName | "none" {
  return state === "thinking" ? "magnifier" : "none";
}

/** Everything VERA remembers on top of the Pew body. */
export interface VeraLife {
  state: VeraState | "";
  /** When the current state began. */
  since: number;
  /** Idle life: the excursion she's on (Pew's home life), until when, and the last one. */
  life: PewMood;
  lifeUntil: number;
  lastLife: PewMood | undefined;
  beats: number;
  /** Last poke, drag or pulse: dozing waits for quiet. */
  lastInteract: number;
  dozing: boolean;
  dozes: number;
  /** Per prop in `VERA_PROPS` order: shown 0..1 (springs past 1 for the pop) and its speed. */
  props: Float32Array;
  propV: Float32Array;
}

export function makeVeraLife(): VeraLife {
  return {
    state: "",
    since: 0,
    life: "idle",
    lifeUntil: 6,
    lastLife: undefined,
    beats: 0,
    lastInteract: 0,
    dozing: false,
    dozes: 0,
    props: new Float32Array(VERA_PROPS.length),
    propV: new Float32Array(VERA_PROPS.length),
  };
}

/** Seconds of quiet idling before she dozes off. */
export const DOZE_AFTER = 75;

/**
 * The Pew mood she shows for `state` at `t`. Idle has a life of its own
 * (Pew's home life: short excursions, then a doze after a long quiet);
 * investigating looks up in thought, then reads, or taps away on the
 * calculator; found cheers once, then beams.
 */
export function veraMood(L: VeraLife, B: PewBody, state: VeraState, t: number, prop: VeraPropName | "none", dozeAfter = DOZE_AFTER): PewMood {
  if (state !== L.state) {
    L.state = state;
    L.since = t;
    L.life = "idle";
    L.lifeUntil = t + 4;
    L.dozing = false;
  }
  const age = t - L.since;
  switch (state) {
    case "listening":
      return "listening";
    case "speaking":
      return "talking";
    case "thinking":
      if (prop === "calculator") return "typing";
      if (prop === "glasses") return "reading";
      return fract(age / 6) < 0.42 ? "thinking" : "reading";
    case "found":
      return age < 2.1 ? "celebrate" : "happy";
    case "concerned":
      return "worried";
    case "skeptical":
      return "skeptical";
    case "offline":
      return "sleepy";
    default:
      break;
  }
  // Idle.
  const quiet = t - Math.max(L.since, L.lastInteract);
  if (quiet > dozeAfter) {
    if (!L.dozing) {
      L.dozing = true;
      // A different sleeping style each time she nods off.
      B.sleep = (B.sleep + 3 + L.dozes++) % 10;
    }
    return "sleepy";
  }
  L.dozing = false;
  if (t >= L.lifeUntil) {
    const beat = nextLifeBeat(L.life, L.lastLife, hash(L.beats++ * 1.37 + 0.21));
    if (beat.mood !== "idle") L.lastLife = beat.mood;
    L.life = beat.mood;
    L.lifeUntil = t + beat.ms / 1000;
  }
  return L.life;
}

/** Ease the props toward the wanted one, with a spring so each pops in and out with a squash. */
export function advanceProps(L: VeraLife, want: VeraPropName | "none", dt: number): void {
  const h = clamp(dt, 0.001, 1 / 30);
  for (let k = 0; k < VERA_PROPS.length; k++) {
    const target = VERA_PROPS[k] === want ? 1 : 0;
    // Popping in springs past full size; going away is quicker and doesn't overshoot below nothing.
    const kk = target ? 260 : 380;
    const c = target ? 13 : 30;
    L.propV[k] = L.propV[k]! + ((target - L.props[k]!) * kk - L.propV[k]! * c) * h;
    L.props[k] = L.props[k]! + L.propV[k]! * h;
    if (!target && L.props[k]! < 0.01) {
      L.props[k] = 0;
      L.propV[k] = 0;
    }
  }
}

/** Jump the props straight to `want` (still poses). */
export function settleProps(L: VeraLife, want: VeraPropName | "none"): void {
  for (let k = 0; k < VERA_PROPS.length; k++) {
    L.props[k] = VERA_PROPS[k] === want ? 1 : 0;
    L.propV[k] = 0;
  }
}

/**
 * A one-shot reaction. Evidence: a feed ripple (Pew's packet landing) with a
 * happy nod and a sparkle. Step: a quick typing tap. Risk: startled wide eyes
 * (Pew's oops), then a worried look for a few seconds.
 */
export function veraPulse(B: PewBody, L: VeraLife, kind: PulseKind): void {
  const t = B.last;
  const S = B.S;
  L.lastInteract = t;
  switch (kind) {
    case "evidence":
      feedPew(B, S * (0.32 + 0.36 * hash(t * 3.1)), S * 0.3, 1.2);
      B.nodAt = t;
      B.sparkAt = t;
      break;
    case "step":
      feedPew(B, S * 0.5, S * 0.62, 0.5);
      B.tapAt = t;
      break;
    case "risk":
      feedPew(B, S * 0.5, S * 0.47, 1.5);
      B.startleAt = t;
      B.jiggle = 0.8;
      B.jiggleAt = t;
      break;
  }
}

// ── accessories, in LED dots ────────────────────────────────

const LIT: RGB = [0, 0, 0];

/** Small 3×5 LED digits for the calculator. */
const DIGITS = [
  "111101101101111", "010110010010111", "111001111100111", "111001111001111", "101101111001001",
  "111100111001111", "111100111101111", "111001001001001", "111101111101111", "111101111001111",
];

interface Dots {
  P: PewPainter;
  pal: PewPalette;
  /** Dot radius in box pixels. */
  r: number;
  /** 0..1 how shown (alpha). */
  a: number;
  /** Glow on the brightest dots. */
  big: boolean;
}

function litDot(D: Dots, x: number, y: number, on: number, depth = 1): void {
  const { P, pal } = D;
  LIT[0] = pal.off[0] + (pal.base[0] - pal.off[0]) * on;
  LIT[1] = pal.off[1] + (pal.base[1] - pal.off[1]) * on;
  LIT[2] = pal.off[2] + (pal.base[2] - pal.off[2]) * on;
  if (on > 0.92) {
    LIT[0] = pal.light[0];
    LIT[1] = pal.light[1];
    LIT[2] = pal.light[2];
  }
  P.dot(x, y, D.r * (0.75 + 0.35 * on), LIT, D.a * (0.55 + 0.45 * depth));
  if (D.big && on > 0.5) P.glow(x, y, D.r * 3.2, pal.base, D.a * on * 0.45 * depth);
}

/** Dots along a polyline, `gap` apart. */
function dotLine(D: Dots, pts: number[], gap: number, on: number, depth = 1): void {
  let carry = 0;
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const x0 = pts[i]!;
    const y0 = pts[i + 1]!;
    const dx = pts[i + 2]! - x0;
    const dy = pts[i + 3]! - y0;
    const len = Math.hypot(dx, dy);
    let d = carry;
    while (d < len) {
      litDot(D, x0 + (dx * d) / len, y0 + (dy * d) / len, on, depth);
      d += gap;
    }
    carry = d - len;
  }
}

/** A pop: scale about the anchor with a squash-and-stretch as the spring overshoots. */
interface Pop {
  ax: number;
  ay: number;
  sx: number;
  sy: number;
}
function pop(p: number, ax: number, ay: number): Pop {
  const s = Math.max(0, p);
  return { ax, ay, sx: s, sy: s * (2 - Math.min(1.25, s)) };
}
function at(Q: Pop, x: number, y: number): [number, number] {
  return [Q.ax + (x - Q.ax) * Q.sx, Q.ay + (y - Q.ay) * Q.sy];
}

/**
 * Draw what she wears or holds over the frame `paintPew` just painted.
 * `gu`/`gw` is where her face is looking (face units), so glasses follow her eyes.
 */
export function paintProps(F: PewFrame, L: VeraLife, t: number, pal: PewPalette, P: PewPainter, gu: number, gw: number): void {
  const small = F.S < 56;
  for (let k = 0; k < VERA_PROPS.length; k++) {
    const p = L.props[k]!;
    if (p < 0.02) continue;
    const name = VERA_PROPS[k]!;
    const D: Dots = { P, pal, r: Math.max(0.7, F.R * (small ? 0.05 : 0.034)), a: clamp(p, 0, 1), big: !small };
    if (name === "glasses") glasses(F, D, p, gu, gw);
    else if (name === "magnifier") magnifier(F, D, p, t);
    else if (name === "calculator") calculator(F, D, p, t, small);
    else headset(F, D, p, t);
  }
}

function glasses(F: PewFrame, D: Dots, p: number, gu: number, gw: number): void {
  const vis = smooth(0.05, 0.35, F.facing);
  if (vis <= 0) return;
  D.a *= vis;
  const c = F.face(gu, 0.17 + gw, 0.1);
  const Q = pop(p, c.sx, c.sy);
  const gap = D.r * 2.3;
  for (let side = -1; side <= 1; side += 2) {
    // A rounded-square lens round each eye.
    const pts: number[] = [];
    for (let i = 0; i <= 28; i++) {
      const a = (i / 28) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      // Superellipse: squarer than a circle.
      const u = side * 0.31 + gu + Math.sign(ca) * Math.pow(Math.abs(ca), 0.6) * 0.19;
      const w = 0.17 + gw + Math.sign(sa) * Math.pow(Math.abs(sa), 0.6) * 0.155;
      const q = F.face(u, w, 0.1);
      pts.push(...at(Q, q.sx, q.sy));
    }
    dotLine(D, pts, gap, 0.95);
    // A glint across the lens.
    const g0 = F.face(side * 0.31 + gu - 0.08, 0.17 + gw + 0.08, 0.1);
    const x0 = at(Q, g0.sx, g0.sy);
    D.P.glow(x0[0], x0[1], D.r * 4, D.pal.light, 0.25 * D.a);
  }
  const b: number[] = [];
  for (let i = 0; i <= 4; i++) {
    const u = gu - 0.12 + (i / 4) * 0.24;
    const q = F.face(u, 0.2 + gw + 0.03 * Math.sin((i / 4) * Math.PI), 0.1);
    b.push(...at(Q, q.sx, q.sy));
  }
  dotLine(D, b, gap, 0.95);
}

function magnifier(F: PewFrame, D: Dots, p: number, t: number): void {
  // Held to her lower right, sweeping slowly as she searches.
  const lx = 0.8 + 0.1 * Math.sin(t * 0.9);
  const ly = -0.32 + 0.1 * Math.sin(t * 1.4 + 1);
  const c = F.view(lx, ly, 0.75);
  const R = F.R * 0.36;
  const Q = pop(p, c.sx, c.sy);
  const ring: number[] = [];
  for (let i = 0; i <= 36; i++) {
    const a = (i / 36) * TAU;
    ring.push(...at(Q, c.sx + Math.cos(a) * R, c.sy + Math.sin(a) * R));
  }
  // The glass: a faint pool of light, and a glint.
  D.P.glow(c.sx, c.sy, R * 0.8 * Math.max(0, p), D.pal.base, 0.22 * D.a);
  const g = at(Q, c.sx - R * 0.4, c.sy - R * 0.4);
  D.P.glow(g[0], g[1], R * 0.45, D.pal.light, 0.4 * D.a);
  dotLine(D, ring, D.r * 2.2, 1);
  // A scan line passing across the lens.
  const sy = Math.sin(t * 2.4) * R * 0.7;
  const half = Math.sqrt(Math.max(0, R * R * 0.8 - sy * sy));
  dotLine(D, [...at(Q, c.sx - half, c.sy + sy), ...at(Q, c.sx + half, c.sy + sy)], D.r * 2.6, 0.55);
  // The handle, down and out.
  const a = 0.85;
  const h0 = at(Q, c.sx + Math.cos(a) * R * 1.08, c.sy + Math.sin(a) * R * 1.08);
  const h1 = at(Q, c.sx + Math.cos(a) * R * 1.95, c.sy + Math.sin(a) * R * 1.95);
  dotLine(D, [...h0, ...h1], D.r * 1.7, 0.7);
  const D2 = { ...D, r: D.r * 1.25 };
  dotLine(D2, [...h0, ...h1], D.r * 3.4, 0.45);
}

function calculator(F: PewFrame, D: Dots, p: number, t: number, small: boolean): void {
  // On her right (the viewer's left), where she looks as she taps.
  const c = F.view(-0.98, -0.48, 0.7);
  const W = F.R * 0.62;
  const H = F.R * 0.82;
  const x0 = c.sx - W / 2;
  const y0 = c.sy - H / 2;
  const Q = pop(p, c.sx, c.sy + H / 2);
  const tilt = Math.sin(t * 1.1) * 0.03;
  const place = (x: number, y: number): [number, number] => {
    const rx = x - c.sx;
    const ry = y - c.sy;
    return at(Q, c.sx + rx - ry * tilt, c.sy + ry + rx * tilt);
  };
  // The case: a dotted outline.
  const gap = D.r * 2.3;
  const edge = [x0, y0, x0 + W, y0, x0 + W, y0 + H, x0, y0 + H, x0, y0];
  const pts: number[] = [];
  for (let i = 0; i < edge.length; i += 2) pts.push(...place(edge[i]!, edge[i + 1]!));
  dotLine(D, pts, gap, 0.5);
  // The display: running digits.
  const n = small ? 2 : 4;
  const cell = (W * 0.8) / (n * 4);
  const dx0 = c.sx - (n * 4 - 1) * cell * 0.5;
  const dy0 = y0 + H * 0.12;
  const tick = Math.floor(t * 9);
  const Dd = { ...D, r: Math.max(0.6, cell * 0.36) };
  for (let d = 0; d < n; d++) {
    const digit = Math.floor(hash(tick * 1.7 + d * (d === n - 1 ? 3.1 : 0.37 * Math.floor(t * 2.2))) * 10);
    const g = DIGITS[digit]!;
    for (let r = 0; r < 5; r++)
      for (let col = 0; col < 3; col++) {
        const on = g[r * 3 + col] === "1";
        const [x, y] = place(dx0 + (d * 4 + col) * cell, dy0 + r * cell);
        litDot(Dd, x, y, on ? 1 : 0.08);
      }
  }
  // Keys: a 3×3 grid of dots, one lighting as it's pressed.
  const key = Math.floor(hash(Math.floor(t * 7) * 0.91) * 9);
  for (let r = 0; r < 3; r++)
    for (let col = 0; col < 3; col++) {
      const [x, y] = place(c.sx + (col - 1) * W * 0.26, y0 + H * (0.55 + r * 0.15));
      litDot({ ...D, r: D.r * 1.3 }, x, y, r * 3 + col === key ? 1 : 0.3);
    }
}

function headset(F: PewFrame, D: Dots, p: number, t: number): void {
  const top = F.face(0, 1, 0.12);
  const Q = pop(p, top.sx, top.sy);
  const gap = D.r * 2.2;
  // The band over the top of the head, ear to ear, front dots brighter.
  let last: [number, number] | null = null;
  for (let i = 0; i <= 40; i++) {
    const a = -1.45 + (i / 40) * 2.9;
    // Over the crown, tipped a little back so it reads as a band, not an outline.
    const q = F.face(Math.sin(a) * 0.97, Math.cos(a) * 0.9, 0.2);
    const pt = at(Q, q.sx, q.sy);
    const depth = q.z > 0 ? 1 : 0.4;
    if (!last || Math.hypot(pt[0] - last[0], pt[1] - last[1]) >= gap) {
      litDot(D, pt[0], pt[1], 0.9, depth);
      last = pt;
    }
  }
  // Ear cups: a disc of dots each side.
  for (let side = -1; side <= 1; side += 2) {
    const e = F.face(side * 0.98, 0.02, 0.14);
    const depth = e.z > -0.2 ? 1 : 0.45;
    const [ex, ey] = at(Q, e.sx, e.sy);
    const rr = F.R * 0.2 * e.f;
    litDot({ ...D, r: D.r * 1.6 }, ex, ey, 1, depth);
    for (let ring = 1; ring <= 2; ring++)
      for (let i = 0; i < 6 * ring; i++) {
        const a = (i / (6 * ring)) * TAU;
        litDot(D, ex + Math.cos(a) * rr * 0.32 * ring, ey + Math.sin(a) * rr * 0.5 * ring, ring === 2 ? 0.8 : 0.55, depth);
      }
  }
  // The mic boom, from her left ear round toward her mouth, its tip blinking while live.
  const boom: number[] = [];
  for (let i = 0; i <= 10; i++) {
    const k = i / 10;
    const u = -0.98 + k * 0.72;
    const w = 0.0 - k * 0.32 - Math.sin(k * Math.PI) * 0.06;
    const q = F.face(u, w, 0.16 + 0.06 * k);
    boom.push(...at(Q, q.sx, q.sy));
  }
  dotLine(D, boom, gap, 0.8);
  const tip = boom.slice(-2);
  const live = 0.6 + 0.4 * Math.sin(t * 5);
  D.P.glow(tip[0]!, tip[1]!, D.r * 5, D.pal.base, 0.5 * D.a * live);
  litDot({ ...D, r: D.r * 1.5 }, tip[0]!, tip[1]!, 1);
}
