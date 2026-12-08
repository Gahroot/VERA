/**
 * VERA's form transforms: a painter wrapper that remaps the engine's own
 * dot/glow calls, so the body she is (springs, face, moods) is the body that
 * dissolves, reassembles or morphs. Nothing is re-simulated here.
 *
 *   const P2 = formPainter(P, form, t, { cx, cy, R });
 *   paintPew(B, t, mood, VERA_PEW, P2);
 *
 * - dissolve: dots peel off along curl-noise paths into drifting gold motes and fade
 * - reconstruct: motes stream back on swirling paths and snap home; a glow flash lands it
 * - morph: dots ease toward a shape (sphere, card, ring, beacon), snapping onto an LED lattice
 * - squash / split / merge: a squash about the ground point (split and merge pop)
 *
 * Exact endpoints: progress 0 (dissolve, morph) and 1 (reconstruct) return the
 * base painter itself. Deterministic for (form, seed, t, frame). No allocation
 * per dot: one wrapper per base painter, scratch arrays reused, motes pooled.
 */
import { clamp, hash, type PewPainter, type RGB } from "../engineBody";
import type { FormState } from "../kernel/types";
import { VERA_PEW } from "../veraLife";

export interface FormFrame {
  cx: number;
  cy: number;
  R: number;
}

/** Fixed mote pool: the drifting particles beyond the body's own dots. */
export const FORM_MOTE_POOL = 64;
/** Last frame's counts, for tests and the lab readout. */
export const formStats = { motes: 0, poolSize: FORM_MOTE_POOL };

/** How big the main body draws for a form: she shrinks a little as minis bud off and grows back as they merge. */
export function formScale(form: FormState): number {
  if (form.kind === "split") return 1 - 0.2 * ease(clamp(form.progress, 0, 1)) * Math.min(1, form.count / 4);
  if (form.kind === "merge") return 1 - 0.2 * (1 - ease(clamp(form.progress, 0, 1))) * Math.min(1, form.count / 4);
  return 1;
}

function ease(x: number): number {
  return x * x * (3 - 2 * x);
}
function easeOutBack(x: number): number {
  const c = 1.9;
  const y = x - 1;
  return 1 + (c + 1) * y * y * y + c * y * y;
}
/** 0 at 0 and 1, 1 in the middle. */
function bump(x: number): number {
  return x <= 0 || x >= 1 ? 0 : Math.sin(Math.PI * x);
}

const SHAPES = { sphere: 1, card: 2, ring: 3, beacon: 4 } as const;
const K_DISSOLVE = 1;
const K_RECONSTRUCT = 2;
const K_MORPH = 3;
const K_SQUASH = 4;

const GOLD_HOT: RGB = [255, 214, 120];

class FormPainter implements PewPainter {
  base: PewPainter;
  kind = 0;
  p = 0;
  shape = 0;
  t = 0;
  cx = 0;
  cy = 0;
  R = 1;
  sx = 1;
  sy = 1;
  /** Fade for non-dot shapes (small faces, extras). */
  shapeA = 1;
  private seed = Number.NaN;
  // Curl potential: ψ = Σ sin(a_k x + b_k y + φ_k) / k.
  private ca = new Float64Array(3);
  private cb = new Float64Array(3);
  private cp = new Float64Array(3);
  private col: RGB = [0, 0, 0];
  private pts: number[] = [];
  // mapDot output
  private ox = 0;
  private oy = 0;
  private or = 0;
  private oa = 0;
  private ol = 0;

  constructor(base: PewPainter) {
    this.base = base;
  }

  setSeed(seed: number) {
    if (seed === this.seed) return;
    this.seed = seed;
    for (let k = 0; k < 3; k++) {
      const f = 1.3 + k * 1.1;
      const ang = hash(seed * 1.7 + k * 3.1) * Math.PI * 2;
      this.ca[k] = Math.cos(ang) * f;
      this.cb[k] = Math.sin(ang) * f;
      this.cp[k] = hash(seed * 0.37 + k * 7.7) * Math.PI * 2;
    }
  }

  /** The curl of ψ at (u, v), normalised, plus a wind; written to ox/oy as a direction. */
  private flow(u: number, v: number, windX: number, windY: number) {
    let dx = 0;
    let dy = 0;
    for (let k = 0; k < 3; k++) {
      const c = Math.cos(this.ca[k]! * u + this.cb[k]! * v + this.cp[k]!) / (k + 1);
      dx += c * this.cb[k]!; // ∂ψ/∂y
      dy -= c * this.ca[k]!; // −∂ψ/∂x
    }
    const m = Math.hypot(dx, dy) || 1;
    dx = dx / m + windX;
    dy = dy / m + windY;
    const n = Math.hypot(dx, dy) || 1;
    this.ox = dx / n;
    this.oy = dy / n;
  }

  /** Walk `dist` (body radii) along the flow from (u, v): 3 steps. Result in ox/oy (body radii). */
  private walk(u: number, v: number, dist: number, windX: number, windY: number) {
    const h = dist / 3;
    let x = u;
    let y = v;
    for (let i = 0; i < 3; i++) {
      this.flow(x, y, windX, windY);
      x += this.ox * h;
      y += this.oy * h;
    }
    this.ox = x;
    this.oy = y;
  }

  /** 0..1: when a body point lets go (dissolve) or lands (reconstruct). Smooth in (u, v). */
  private threshold(u: number, v: number, reverse: boolean): number {
    // A leading edge sweeping from the upper right, broken up by value noise.
    const s = reverse ? 0.5 + 0.42 * (v * 0.9 + Math.abs(u) * 0.2) : 0.5 + 0.42 * (-u * 0.5 + v * 0.85);
    const n = vnoise(u * 2.6 + this.seed * 0.71, v * 2.6 - this.seed * 0.29);
    return clamp(0.6 * clamp(reverse ? 1 - s : s, 0, 1) + 0.4 * n, 0, 1);
  }

  private mix(c: RGB, d: RGB, k: number): RGB {
    const o = this.col;
    o[0] = c[0] + (d[0] - c[0]) * k;
    o[1] = c[1] + (d[1] - c[1]) * k;
    o[2] = c[2] + (d[2] - c[2]) * k;
    return o;
  }

  /** Map one dot: writes ox, oy, or, oa (and ol: how far it is transformed, 0..1). */
  private mapDot(x: number, y: number, r: number, a: number) {
    const R = this.R;
    const u = (x - this.cx) / R;
    const v = (y - this.cy) / R;
    if (this.kind === K_DISSOLVE) {
      const l = clamp((this.p - 0.72 * this.threshold(u, v, false)) / 0.28, 0, 1);
      this.ol = l;
      if (l <= 0) return this.keep(x, y, r, a);
      this.walk(u, v, Math.pow(l, 1.5) * 1.8, 0.35, -0.75);
      this.ox = this.cx + this.ox * R;
      this.oy = this.cy + this.oy * R;
      this.or = r * (1 - 0.5 * l);
      this.oa = a * Math.pow(1 - l, 1.2) * (1 + 1.4 * bump(Math.min(1, l * 2.2)));
      return;
    }
    if (this.kind === K_RECONSTRUCT) {
      const s = clamp((this.p - 0.7 * this.threshold(u, v, true)) / 0.3, 0, 1); // arrival 0..1
      this.ol = 1 - s;
      if (s >= 1) return this.keep(x, y, r, a);
      // Overshoot inward a touch, then settle: the snap.
      const L = 1 - easeOutBack(s);
      const ang = L * 1.6;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const ru = u * ca - v * sa;
      const rv = u * sa + v * ca;
      if (L <= 0) {
        this.ox = this.cx + (u * (1 + L * 0.35)) * R;
        this.oy = this.cy + (v * (1 + L * 0.35)) * R;
      } else {
        this.walk(ru, rv, L * 2.1, -0.2, 0.55);
        this.ox = this.cx + (u + (this.ox - u) * Math.min(1, L * 1.2)) * R;
        this.oy = this.cy + (v + (this.oy - v) * Math.min(1, L * 1.2)) * R;
      }
      this.or = r * (0.55 + 0.45 * s);
      const land = s > 0.82 ? bump((s - 0.82) / 0.18) : 0;
      this.oa = a * ease(Math.min(1, s / 0.6)) * (1 + 1.6 * land);
      return;
    }
    if (this.kind === K_MORPH) {
      const n = hash(Math.round(u * 40) * 0.13 + Math.round(v * 40) * 0.71 + 3.3);
      const q = ease(clamp((this.p - 0.25 * n) / 0.75, 0, 1));
      this.ol = q;
      if (q <= 0) return this.keep(x, y, r, a);
      shapePoint(this.shape, u, v, this.t, q, morphOut);
      this.ox = x + (this.cx + morphOut.x * R - x) * q;
      this.oy = y + (this.cy + morphOut.y * R - y) * q;
      this.or = r + (Math.min(r, R * 0.042) * (0.7 + 0.5 * morphOut.lit) - r) * q;
      this.oa = a + (morphOut.a - a) * q;
      return;
    }
    // squash about the ground point
    const gy = this.cy + R;
    this.ox = this.cx + (x - this.cx) * this.sx;
    this.oy = gy + (y - gy) * this.sy;
    this.or = r * Math.sqrt(this.sx * this.sy);
    this.oa = a;
    this.ol = 0;
  }

  private keep(x: number, y: number, r: number, a: number) {
    this.ox = x;
    this.oy = y;
    this.or = r;
    this.oa = a;
  }

  dot(x: number, y: number, r: number, c: RGB, a: number): void {
    this.mapDot(x, y, r, a);
    if (this.oa <= 0.004) return;
    const l = this.ol;
    if (this.kind === K_MORPH) {
      const lit = morphOut.lit;
      const target = lit > 0.5 ? VERA_PEW.base : lit > 0.15 ? VERA_PEW.dark : c;
      this.base.dot(this.ox, this.oy, this.or, l > 0 ? this.mix(c, lit > 0.9 ? VERA_PEW.light : target, l * (lit > 0.15 ? 1 : 0.5)) : c, this.oa);
      if (l > 0.35 && lit > 0.6 && a > 0.3) this.base.glow(this.ox, this.oy, this.or * 2.4, VERA_PEW.glow, 0.35 * l * lit);
      return;
    }
    if (l <= 0 || this.kind === K_SQUASH) return void this.base.dot(this.ox, this.oy, this.or, c, this.oa);
    const hot = this.mix(c, GOLD_HOT, Math.min(1, l * 2.2));
    this.base.dot(this.ox, this.oy, this.or, hot, this.oa);
    if (this.oa > 0.06) this.base.glow(this.ox, this.oy, this.or * 2.6, hot, this.oa * 0.3);
  }

  glow(x: number, y: number, r: number, c: RGB, a: number): void {
    this.mapDot(x, y, r, a);
    if (this.oa <= 0.004) return;
    const k = this.kind === K_MORPH ? 1 - 0.5 * this.ol : 1;
    this.base.glow(this.ox, this.oy, this.or, c, this.oa * k);
  }

  oval(cx: number, cy: number, rx: number, ry: number, rot: number, c: RGB, a: number, glowR: number, gc: RGB): void {
    if (this.kind === K_SQUASH) {
      const gy = this.cy + this.R;
      return void this.base.oval(this.cx + (cx - this.cx) * this.sx, gy + (cy - gy) * this.sy, rx * this.sx, ry * this.sy, rot, c, a, glowR, gc);
    }
    if (a * this.shapeA > 0.004) this.base.oval(cx, cy, rx, ry, rot, c, a * this.shapeA, glowR, gc);
  }

  line(pts: number[], width: number, c: RGB, a: number, glowR: number, gc: RGB): void {
    if (this.kind === K_SQUASH) return void this.base.line(this.squashPts(pts), width, c, a, glowR, gc);
    if (a * this.shapeA > 0.004) this.base.line(pts, width, c, a * this.shapeA, glowR, gc);
  }

  poly(pts: number[], c: RGB, a: number): void {
    if (this.kind === K_SQUASH) return void this.base.poly(this.squashPts(pts), c, a);
    if (a * this.shapeA > 0.004) this.base.poly(pts, c, a * this.shapeA);
  }

  private squashPts(pts: number[]): number[] {
    const o = this.pts;
    o.length = pts.length;
    const gy = this.cy + this.R;
    for (let i = 0; i + 1 < pts.length; i += 2) {
      o[i] = this.cx + (pts[i]! - this.cx) * this.sx;
      o[i + 1] = gy + (pts[i + 1]! - gy) * this.sy;
    }
    return o;
  }

  /** paintPew draws the shadow first: the frame's own extras (motes, flash, beacon cap) go with it. */
  shadow(cx: number, cy: number, w: number, h: number, a: number): void {
    const p = this.p;
    if (this.kind === K_SQUASH) return void this.base.shadow(cx, cy, w * this.sx, h, a);
    if (this.kind === K_DISSOLVE) this.base.shadow(cx, cy, w * (1 - 0.3 * p), h, a * (1 - ease(clamp((p - 0.2) / 0.7, 0, 1))));
    else if (this.kind === K_RECONSTRUCT) this.base.shadow(cx, cy, w, h, a * ease(clamp((p - 0.4) / 0.6, 0, 1)));
    else if (this.kind === K_MORPH) this.base.shadow(cx, cy, w * (this.shape === SHAPES.beacon ? 1 - 0.5 * p : this.shape === SHAPES.card ? 1 + 0.1 * p : 1), h, a);
    formStats.motes = 0;
    if (this.kind === K_DISSOLVE || this.kind === K_RECONSTRUCT) this.motes();
    if (this.kind === K_RECONSTRUCT && p > 0.8) {
      const f = bump((p - 0.8) / 0.2);
      this.base.glow(this.cx, this.cy, this.R * 1.55, VERA_PEW.glow, 0.5 * f);
      this.base.glow(this.cx, this.cy, this.R * 0.9, GOLD_HOT, 0.35 * f);
    }
    if (this.kind === K_MORPH && this.shape === SHAPES.beacon && p > 0.4) {
      const k = ease((p - 0.4) / 0.6);
      const pulse = 0.75 + 0.25 * Math.sin(this.t * 3.1);
      this.base.glow(this.cx, this.cy - this.R * 1.65, this.R * 0.75, VERA_PEW.glow, 0.45 * k * pulse);
    }
  }

  /** The pooled motes: analytic in (seed, i, progress, t), so nothing is stored or allocated. */
  private motes() {
    const R = this.R;
    const rev = this.kind === K_RECONSTRUCT;
    for (let i = 0; i < FORM_MOTE_POOL; i++) {
      const h1 = hash(i * 1.913 + this.seed * 0.17 + 0.3);
      const h2 = hash(i * 7.37 + this.seed * 0.53 + 1.1);
      const rr = Math.sqrt(h1) * 0.95;
      const u = Math.cos(h2 * Math.PI * 2) * rr;
      const v = Math.sin(h2 * Math.PI * 2) * rr;
      const th = this.threshold(u, v, rev);
      let L: number;
      if (rev) L = 1 - clamp((this.p - 0.7 * th) / 0.3, 0, 1);
      else L = clamp((this.p - 0.72 * th) / 0.28, 0, 1);
      if (L <= 0 || L >= 1) continue;
      const dist = rev ? 0.3 + L * 2.4 : 0.35 + L * 2.6;
      this.walk(u, v, dist, rev ? -0.2 : 0.35, rev ? 0.55 : -0.75);
      const x = this.cx + this.ox * R;
      const y = this.cy + this.oy * R;
      const tw = 0.7 + 0.3 * Math.sin(this.t * 7 + i * 1.7);
      const a = bump(L) * 0.85 * tw;
      const r = R * (0.012 + 0.012 * hash(i * 3.3 + 0.7));
      this.base.dot(x, y, r, GOLD_HOT, a);
      this.base.glow(x, y, r * 3.2, VERA_PEW.glow, a * 0.4);
      formStats.motes++;
    }
  }
}

/** Shape target for a body point (u, v in body radii): position, lit 0..1, alpha. */
const morphOut = { x: 0, y: 0, lit: 0, a: 1 };

function shapePoint(shape: number, u: number, v: number, t: number, q: number, out: typeof morphOut) {
  const rho = Math.hypot(u, v);
  const k = rho > 1 ? 1 / rho : 1;
  const du = u * k;
  const dv = v * k;
  if (shape === SHAPES.card || shape === SHAPES.beacon) {
    // Disc → square (elliptical grid mapping), then snap onto an LED lattice.
    let su = squareOf(du, dv);
    let sv = squareOf(dv, du);
    if (shape === SHAPES.card) {
      const W = 0.78; // 6 lattice steps each side
      const H = 1.04; // 8
      const step = 0.13;
      const gx = Math.round((su * W) / step) * step;
      const gy = Math.round((sv * H) / step) * step;
      const snap = q * q;
      out.x = su * W + (gx - su * W) * snap;
      out.y = sv * H + (gy - sv * H) * snap;
      // A document: a title bar, then lines of text of varying length.
      const row = Math.round((gy + H) / step);
      const col = (gx + W) / (2 * W);
      const edge = Math.abs(gx) > W - step * 0.6 || Math.abs(gy) > H - step * 0.6;
      let lit = 0.2;
      if (edge) lit = 0.55;
      else if (row === 2) lit = col < 0.62 ? 1 : 0.2;
      else if (row >= 4 && row <= 13 && row !== 8) lit = col < 0.35 + 0.55 * hash(row * 3.7 + 0.2) ? 0.7 : 0.2;
      out.lit = lit;
      out.a = 0.35 + 0.65 * lit;
    } else {
      const top = -1.82; // 14 lattice steps up
      const bottom = 1.04; // 8 down
      const W = 0.26;
      const step = 0.13;
      su = su * W;
      sv = top + ((sv + 1) / 2) * (bottom - top);
      const gx = Math.round(su / step) * step;
      const gy = Math.round(sv / step) * step;
      const snap = q * q;
      out.x = su + (gx - su) * snap;
      out.y = sv + (gy - sv) * snap;
      // Light climbs the column.
      const climb = ((((gy - bottom) / (top - bottom) - t * 0.55) % 1) + 1) % 1;
      const lit = gy < top + 0.3 ? 1 : climb < 0.14 ? 0.92 : 0.52;
      out.lit = lit;
      out.a = lit > 0.9 ? 1 : 0.42;
    }
    return;
  }
  if (shape === SHAPES.ring) {
    const ang = Math.atan2(v, u);
    const step = (Math.PI * 2) / 48;
    const ga = Math.round(ang / step) * step;
    const band = Math.min(2, Math.floor(Math.min(0.999, rho) * 3));
    const r0 = 0.7 + band * 0.12;
    const r1 = 0.7 + Math.min(1, rho) * 0.3;
    const snap = q * q;
    const rad = r1 + (r0 - r1) * snap;
    const a2 = ang + (ga - ang) * snap;
    out.x = Math.cos(a2) * rad;
    out.y = Math.sin(a2) * rad;
    out.lit = band === 1 ? 0.95 : 0.55;
    out.a = 0.55 + 0.45 * out.lit;
    return;
  }
  // sphere: a still, evenly lit orb with a soft highlight (the face goes quiet).
  out.x = du * 0.96;
  out.y = dv * 0.96;
  const hl = Math.max(0, 1 - Math.hypot(du + 0.38, dv + 0.42) * 1.6);
  out.lit = 0.55 + 0.45 * hl;
  out.a = 0.5 + 0.5 * (1 - rho * 0.4);
}

/** One coordinate of the disc → square elliptical grid mapping. */
function squareOf(a: number, b: number): number {
  const t = 2 + a * a - b * b;
  const s = 2 * Math.SQRT2 * a;
  return clamp(0.5 * Math.sqrt(Math.max(0, t + s)) - 0.5 * Math.sqrt(Math.max(0, t - s)), -1, 1);
}

function vnoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const h = (i: number, j: number) => hash(i * 0.1731 + j * 0.0917 + 0.5);
  const a = h(ix, iy);
  const b = h(ix + 1, iy);
  const c = h(ix, iy + 1);
  const d = h(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

const wrappers = new WeakMap<PewPainter, FormPainter>();

/**
 * A painter that draws the engine's frame in `form`. `frame` is the body's
 * centre and radius in the painter's coordinates (for a paintPew box of edge
 * S: cx = S/2, cy = S·PEW_BODY_CY, R = S·0.29, unless scaled by the caller).
 * Returns `base` itself whenever the form is the plain body.
 */
export function formPainter(base: PewPainter, form: FormState, t: number, frame: FormFrame): PewPainter {
  let kind = 0;
  let p = 0;
  let sx = 1;
  let sy = 1;
  let shape = 0;
  let seed = 0;
  switch (form.kind) {
    case "body":
      return base;
    case "squash":
      if (form.sx === 1 && form.sy === 1) return base;
      kind = K_SQUASH;
      sx = form.sx;
      sy = form.sy;
      break;
    case "split":
    case "merge": {
      const q = clamp(form.progress, 0, 1);
      // Split: a squash-pop as the minis bud off. Merge: the bounce as they land.
      // Gentle: she stays herself, the minis do the popping.
      const pop = form.kind === "split" ? bump(q / 0.35) : q > 0.62 ? bump((q - 0.62) / 0.38) : 0;
      if (pop <= 0) return base;
      kind = K_SQUASH;
      sx = 1 + 0.035 * pop;
      sy = 1 - 0.045 * pop;
      break;
    }
    case "dissolve":
      p = clamp(form.progress, 0, 1);
      if (p <= 0) return base;
      kind = K_DISSOLVE;
      seed = form.seed ?? 0;
      break;
    case "reconstruct":
      p = clamp(form.progress, 0, 1);
      if (p >= 1) return base;
      kind = K_RECONSTRUCT;
      seed = form.seed ?? 0;
      break;
    case "morph":
      p = clamp(form.progress, 0, 1);
      if (p <= 0) return base;
      kind = K_MORPH;
      shape = SHAPES[form.shape];
      break;
  }
  let w = wrappers.get(base);
  if (!w) {
    w = new FormPainter(base);
    wrappers.set(base, w);
  }
  w.kind = kind;
  w.p = p;
  w.sx = sx;
  w.sy = sy;
  w.shape = shape;
  w.t = t;
  w.cx = frame.cx;
  w.cy = frame.cy;
  w.R = Math.max(1e-3, frame.R);
  w.setSeed(seed);
  w.shapeA =
    kind === K_DISSOLVE ? 1 - ease(clamp(p / 0.45, 0, 1)) : kind === K_RECONSTRUCT ? ease(clamp((p - 0.6) / 0.4, 0, 1)) : kind === K_MORPH ? 1 - ease(clamp(p / 0.5, 0, 1)) : 1;
  if (kind !== K_DISSOLVE && kind !== K_RECONSTRUCT) formStats.motes = 0;
  return w;
}
