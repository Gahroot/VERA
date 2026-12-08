/**
 * The accessory toolkit: VERA's LED-dot language for things she wears or
 * holds. Every accessory is a few surfaces of dots (lit gold, the brightest
 * pale gold with a soft halo, the unlit ones a dark gold), a dark backing so
 * the body doesn't show through a solid object, and a pop transform for the
 * spring in and the shrink out.
 *
 * Geometry is anchored to her through `PewFrame`: `headFrame` turns the
 * frame's `face()` projection into a full 3-D head basis (so a hat follows
 * yaw, pitch, the body's tilt, squash and hop, with the engine's
 * perspective), `bodyFrame` does the same for `view()` (held things: they
 * follow the body but not the head's turn).
 */
import { clamp, type PewPainter, type PewPalette, type RGB } from "../engineBody";
import type { PewFrame } from "../enginePaint";
import type { AccessoryAnim } from "../kernel/types";

export const TAU = Math.PI * 2;
/** The engine's perspective distance (enginePaint `D`). */
const PERSP = 4.5;

/** Near-black backing for solid objects (the page's ink). */
export const INK: RGB = [11, 10, 9];
/** Meaningful tones only (docs/CHARACTER.md rule 3). */
export const TONE: Record<"risk" | "watch" | "good", RGB> = { risk: [255, 92, 92], watch: [255, 159, 67], good: [74, 222, 128] };

// ───────────── frames ─────────────

/** A projection basis: centre, three screen-space axis vectors (perspective divided out) and their depth components. */
export interface Basis {
  cx: number;
  cy: number;
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  cx3: number; cy3: number; cz: number;
  R: number;
}

function basis(F: PewFrame, P: (x: number, y: number, z: number) => { sx: number; sy: number; f: number; z: number }): Basis {
  const o = F.view(0, 0, 0);
  const cx = o.sx;
  const cy = o.sy;
  let q = P(1, 0, 0);
  const ax = (q.sx - cx) / q.f, ay = (q.sy - cy) / q.f, az = q.z;
  q = P(0, 1, 0);
  const bx = (q.sx - cx) / q.f, by = (q.sy - cy) / q.f, bz = q.z;
  q = P(0, 0, 1);
  const cx3 = (q.sx - cx) / q.f, cy3 = (q.sy - cy) / q.f, cz = q.z;
  return { cx, cy, ax, ay, az, bx, by, bz, cx3, cy3, cz, R: F.R };
}

/** Head-local frame (body radii; x her left = viewer's right when facing, y up, z out of the face). */
export function headFrame(F: PewFrame): Basis {
  return basis(F, (x, y, z) => (z > 0.5 ? F.face(0, 0, 0) : F.face(x, y, 0)));
}

/** Body frame (no head turn): x right, y up, z toward the viewer, in body radii. */
export function bodyFrame(F: PewFrame): Basis {
  return basis(F, (x, y, z) => F.view(x, y, z));
}

/** Projected point, reused: screen x, y, depth (+ toward viewer), perspective scale. */
export interface Pt {
  x: number;
  y: number;
  z: number;
  f: number;
}
export function pt(): Pt {
  return { x: 0, y: 0, z: 0, f: 1 };
}

export function project(B: Basis, x: number, y: number, z: number, out: Pt): Pt {
  const d = x * B.az + y * B.bz + z * B.cz;
  const f = PERSP / (PERSP - d);
  out.x = B.cx + f * (x * B.ax + y * B.bx + z * B.cx3);
  out.y = B.cy + f * (x * B.ay + y * B.by + z * B.cy3);
  out.z = d;
  out.f = f;
  return out;
}

/** Hidden behind her head/body sphere? (behind the centre plane and inside her silhouette). */
export function occluded(B: Basis, p: Pt): boolean {
  if (p.z >= -0.02) return false;
  const dx = p.x - B.cx;
  const dy = p.y - B.cy;
  return dx * dx + dy * dy < B.R * B.R * 0.96;
}

// ───────────── the pop ─────────────

/** Scale about an anchor with squash-and-stretch as the spring overshoots (veraLife `pop`). */
export interface Pop {
  ax: number;
  ay: number;
  sx: number;
  sy: number;
}
export function pop(p: number, ax: number, ay: number): Pop {
  const s = Math.max(0, p);
  return { ax, ay, sx: s, sy: s * (2 - Math.min(1.25, s)) };
}
export function popPt(Q: Pop, p: Pt): Pt {
  p.x = Q.ax + (p.x - Q.ax) * Q.sx;
  p.y = Q.ay + (p.y - Q.ay) * Q.sy;
  return p;
}

// ───────────── dots ─────────────

const LIT: RGB = [0, 0, 0];

export interface Dots {
  P: PewPainter;
  pal: PewPalette;
  /** Dot radius in box pixels. */
  r: number;
  /** 0..1 how shown (alpha). */
  a: number;
  /** Halos on the brightest dots (off at chip size). */
  big: boolean;
  /** At chip size: fewer, fatter dots. */
  small: boolean;
  /** Dot spacing along lines. */
  gap: number;
  /** Brightness gain (hats < 1 so her face stays the focal point) and the level above which a dot gets a halo. */
  gain: number;
  glowAt: number;
}

/** The dot kit for an accessory at enter `p`. */
export function dots(F: PewFrame, a: AccessoryAnim, pal: PewPalette, P: PewPainter): Dots {
  const small = F.S < 56;
  const r = Math.max(0.7, F.R * (small ? 0.05 : 0.034));
  return { P, pal, r, a: clamp(a.enter, 0, 1), big: !small, small, gap: r * 2.3, gain: 1, glowAt: 0.5 };
}

/** A lit LED: `on` 0 (unlit dark gold) .. 1 (pale gold with a halo). `depth` 0..1 dims the far side. */
export function litDot(D: Dots, x: number, y: number, onIn: number, depth = 1, rs = 1): void {
  const { P, pal } = D;
  const on = Math.min(1, onIn * D.gain);
  if (on > 0.92) {
    LIT[0] = pal.light[0];
    LIT[1] = pal.light[1];
    LIT[2] = pal.light[2];
  } else {
    LIT[0] = pal.off[0] + (pal.base[0] - pal.off[0]) * on;
    LIT[1] = pal.off[1] + (pal.base[1] - pal.off[1]) * on;
    LIT[2] = pal.off[2] + (pal.base[2] - pal.off[2]) * on;
  }
  P.dot(x, y, D.r * rs * (0.75 + 0.35 * on), LIT, D.a * (0.55 + 0.45 * depth));
  if (D.big && on > D.glowAt) P.glow(x, y, D.r * rs * 3.2, pal.base, D.a * on * 0.45 * depth);
}

/** A dot in a tone (risk/watch/good), lit, with its own halo. */
export function toneDot(D: Dots, x: number, y: number, c: RGB, on: number, rs = 1): void {
  D.P.dot(x, y, D.r * rs * (0.75 + 0.35 * on), c, D.a * (0.4 + 0.6 * on));
  if (D.big && on > 0.4) D.P.glow(x, y, D.r * rs * 3.4, c, D.a * on * 0.5);
}

/** Dots along a polyline, `gap` apart. */
export function dotLine(D: Dots, pts: number[], gap: number, on: number, depth = 1, rs = 1): void {
  let carry = 0;
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const x0 = pts[i]!;
    const y0 = pts[i + 1]!;
    const dx = pts[i + 2]! - x0;
    const dy = pts[i + 3]! - y0;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    let d = carry;
    while (d < len) {
      litDot(D, x0 + (dx * d) / len, y0 + (dy * d) / len, on, depth, rs);
      d += gap;
    }
    carry = d - len;
  }
}

/**
 * Dots along a 3-D curve in basis `B`, placed by arc length on screen so the
 * spacing stays even in perspective; far-side dots dim, hidden ones skip.
 * `fn(k, out)` writes the local point for k in 0..1. `on(k)` sets brightness.
 */
export function curve3(D: Dots, B: Basis, Q: Pop | null, n: number, fn: (k: number, o: number[]) => void, on: number | ((k: number) => number), gap = D.gap, rs = 1): void {
  let lx = NaN;
  let ly = NaN;
  for (let i = 0; i <= n; i++) {
    const k = i / n;
    V3[3] = NaN;
    fn(k, V3);
    project(B, V3[0]!, V3[1]!, V3[2]!, P0);
    if (Q) popPt(Q, P0);
    if (i > 0 && Math.hypot(P0.x - lx, P0.y - ly) < gap) continue;
    lx = P0.x;
    ly = P0.y;
    let shade = 1;
    if (!Number.isNaN(V3[3]!)) {
      const fz = V3[3]! * B.az + V3[4]! * B.bz + V3[5]! * B.cz;
      if (fz < -0.05) continue;
      shade = 0.62 + 0.38 * Math.min(1, fz * 1.4);
    }
    if (occluded(B, P0)) continue;
    const depth = P0.z > -0.1 ? 1 : 0.45;
    litDot(D, P0.x, P0.y, (typeof on === "number" ? on : on(k)) * shade, depth, rs);
  }
}

/**
 * A surface patch of dots in basis `B`: `fn(u, v, out)` for u, v in 0..1 on
 * an nu×nv lattice. `on(u, v, i, j)` sets each LED's brightness (patterns,
 * shading). Hidden dots skip; back-facing ones dim.
 */
export function surface3(D: Dots, B: Basis, Q: Pop | null, nu: number, nv: number, fn: (u: number, v: number, o: number[]) => void, on: (u: number, v: number, i: number, j: number) => number, rs = 1): void {
  for (let j = 0; j <= nv; j++)
    for (let i = 0; i <= nu; i++) {
      const u = nu ? i / nu : 0.5;
      const v = nv ? j / nv : 0.5;
      V3[3] = NaN;
      fn(u, v, V3);
      let shade = 1;
      if (!Number.isNaN(V3[3]!)) {
        // A normal was given: cull the far side of a solid, shade by facing.
        const fz = V3[3]! * B.az + V3[4]! * B.bz + V3[5]! * B.cz;
        if (fz < -0.05) continue;
        shade = 0.62 + 0.38 * Math.min(1, fz * 1.4);
      }
      project(B, V3[0]!, V3[1]!, V3[2]!, P0);
      if (Q) popPt(Q, P0);
      if (occluded(B, P0)) continue;
      litDot(D, P0.x, P0.y, on(u, v, i, j) * shade, P0.z > -0.1 ? 1 : 0.5, rs);
    }
}

/** Collect projected lattice points (for a backing hull). */
export function collect3(B: Basis, Q: Pop | null, nu: number, nv: number, fn: (u: number, v: number, o: number[]) => void, into: number[] = []): number[] {
  for (let j = 0; j <= nv; j++)
    for (let i = 0; i <= nu; i++) {
      V3[3] = NaN;
      fn(nu ? i / nu : 0.5, nv ? j / nv : 0.5, V3);
      project(B, V3[0]!, V3[1]!, V3[2]!, P0);
      if (Q) popPt(Q, P0);
      into.push(P0.x, P0.y);
    }
  return into;
}

/** Fill the convex hull of flat points in the dark backing (the object reads as solid). */
export function hullBacking(D: Dots, pts: number[], a = 0.9, grow = 0): void {
  const n = pts.length >> 1;
  if (n < 3) return;
  const idx = Array.from({ length: n }, (_, i) => i).sort((i, j) => pts[i * 2]! - pts[j * 2]! || pts[i * 2 + 1]! - pts[j * 2 + 1]!);
  const cross = (o: number, a2: number, b: number) =>
    (pts[a2 * 2]! - pts[o * 2]!) * (pts[b * 2 + 1]! - pts[o * 2 + 1]!) - (pts[a2 * 2 + 1]! - pts[o * 2 + 1]!) * (pts[b * 2]! - pts[o * 2]!);
  const lower: number[] = [];
  for (const i of idx) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, i) <= 0) lower.pop();
    lower.push(i);
  }
  const upper: number[] = [];
  for (let k = idx.length - 1; k >= 0; k--) {
    const i = idx[k]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, i) <= 0) upper.pop();
    upper.push(i);
  }
  const h = lower.slice(0, -1).concat(upper.slice(0, -1));
  let mx = 0;
  let my = 0;
  for (const i of h) {
    mx += pts[i * 2]!;
    my += pts[i * 2 + 1]!;
  }
  mx /= h.length;
  my /= h.length;
  const out: number[] = [];
  for (const i of h) {
    const x = pts[i * 2]!;
    const y = pts[i * 2 + 1]!;
    const d = Math.hypot(x - mx, y - my) || 1;
    out.push(x + ((x - mx) / d) * grow, y + ((y - my) / d) * grow);
  }
  D.P.poly(out, INK, a * D.a);
}

/** A dark backing polygon from a 3-D outline (so the object reads solid). */
export function backing(D: Dots, B: Basis, Q: Pop | null, n: number, fn: (k: number, o: number[]) => void, a = 0.88): void {
  const pts: number[] = [];
  for (let i = 0; i < n; i++) {
    fn(i / n, V3);
    project(B, V3[0]!, V3[1]!, V3[2]!, P0);
    if (Q) popPt(Q, P0);
    pts.push(P0.x, P0.y);
  }
  D.P.poly(pts, INK, a * D.a);
}

/** Project one local point, popped. Returns a fresh [x, y, depth]. */
export function at3(B: Basis, Q: Pop | null, x: number, y: number, z: number): [number, number, number] {
  project(B, x, y, z, P0);
  if (Q) popPt(Q, P0);
  return [P0.x, P0.y, P0.z];
}

const V3: number[] = [0, 0, 0, NaN, 0, 0];
const P0: Pt = pt();

// ───────────── local transforms ─────────────

/** Rotate (x, y) by angle a, in place on o[ix], o[iy]. */
export function rot2(o: number[], ix: number, iy: number, a: number): void {
  const c = Math.cos(a);
  const s = Math.sin(a);
  const x = o[ix]!;
  const y = o[iy]!;
  o[ix] = x * c - y * s;
  o[iy] = x * s + y * c;
}

// ───────────── secondary motion ─────────────

/** A damped spring stored in the anim's params under `key` (value) and `key_v` (speed). */
export function spring(a: AccessoryAnim, key: string, target: number, k: number, c: number, dt: number, force = 0): number {
  const h = clamp(dt, 0, 1 / 30);
  let x = num(a.params[key], target);
  let v = num(a.params[key + "_v"], 0);
  // Two half-steps keep stiff springs stable at 30 fps.
  for (let s = 0; s < 2; s++) {
    v += ((target - x) * k - v * c + force) * (h / 2);
    x += v * (h / 2);
  }
  if (!Number.isFinite(x) || !Number.isFinite(v)) {
    x = target;
    v = 0;
  }
  a.params[key] = x;
  a.params[key + "_v"] = v;
  return x;
}

/** Body acceleration from the change in `bodyVel` since the last update (per second, clamped). */
export function bodyAccel(a: AccessoryAnim, dt: number): { x: number; y: number } {
  const px = num(a.params._bvx, a.bodyVel.x);
  const py = num(a.params._bvy, a.bodyVel.y);
  a.params._bvx = a.bodyVel.x;
  a.params._bvy = a.bodyVel.y;
  const h = Math.max(dt, 1 / 240);
  return { x: clamp((a.bodyVel.x - px) / h, -40, 40), y: clamp((a.bodyVel.y - py) / h, -40, 40) };
}

/**
 * Screen-space pendulum for things that hang (tassel, umbrella): driven by
 * how its pivot moved on screen since the last paint (head nods, hops, tilt),
 * stored in params under `key`. Returns the swing angle (radians, + swings right).
 */
export function pendulum(a: AccessoryAnim, key: string, px: number, py: number, R: number, len = 0.5, damp = 2.2): number {
  const lastT = num(a.params[key + "_t"], NaN);
  const lx = num(a.params[key + "_x"], px);
  const ly = num(a.params[key + "_y"], py);
  const lvx = num(a.params[key + "_vx"], 0);
  const lvy = num(a.params[key + "_vy"], 0);
  let th = num(a.params[key], 0);
  let w = num(a.params[key + "_w"], 0);
  const dt = Number.isFinite(lastT) ? a.t - lastT : 0;
  if (dt > 0 && dt < 0.25) {
    const vx = (px - lx) / R / dt;
    const vy = (py - ly) / R / dt;
    const axl = clamp((vx - lvx) / dt, -60, 60);
    const ayl = clamp((vy - lvy) / dt, -60, 60);
    const g = 9 / len;
    const steps = 3;
    const h = dt / steps;
    for (let s = 0; s < steps; s++) {
      // Pivot accelerating right swings the bob left; a lift (ay < 0 on screen) is extra gravity.
      const acc = -(g + (ayl * 0.6) / len) * Math.sin(th) - (axl * 0.6 * Math.cos(th)) / len - w * damp;
      w += acc * h;
      th += w * h;
    }
    th = clamp(th, -1.3, 1.3);
    a.params[key + "_vx"] = vx;
    a.params[key + "_vy"] = vy;
  } else if (dt !== 0) {
    a.params[key + "_vx"] = 0;
    a.params[key + "_vy"] = 0;
  }
  if (!Number.isFinite(th) || !Number.isFinite(w)) {
    th = 0;
    w = 0;
  }
  a.params[key] = th;
  a.params[key + "_w"] = w;
  a.params[key + "_x"] = px;
  a.params[key + "_y"] = py;
  a.params[key + "_t"] = a.t;
  return th;
}

export function num(v: number | string | undefined, d: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v !== "" && Number.isFinite(Number(v)) ? Number(v) : d;
}
export function str(v: number | string | undefined, d: string): string {
  return typeof v === "string" ? v : d;
}

/** Smoothstep. */
export function ease(e0: number, e1: number, x: number): number {
  const k = clamp((x - e0) / (e1 - e0), 0, 1);
  return k * k * (3 - 2 * k);
}

export { hash } from "../engineBody";

/** How many lattice steps fit a length of `lenR` body radii at this size (spacing `k` × the line gap). */
export function steps(D: Dots, R: number, lenR: number, k = 1.45, min = 2, max = 64): number {
  return Math.max(min, Math.min(max, Math.round((lenR * R) / (D.gap * (D.small ? 1.25 : k)))));
}
