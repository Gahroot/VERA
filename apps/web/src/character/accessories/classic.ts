/**
 * VERA's first four props (veraLife `paintProps`), migrated 1:1 to
 * AccessoryDefs: same geometry, same dots, same pop. New: a lag on the held
 * ones (they trail a hop) and optional params.
 */
import { clamp, hash as hashD } from "../engineBody";
import type { PewFrame } from "../enginePaint";
import type { AccessoryAnim, AccessoryDef } from "../kernel/types";
import { TAU, bodyAccel, dotLine, dots, litDot, num, spring, str, type Dots } from "./kit";

interface Pop2 {
  ax: number;
  ay: number;
  sx: number;
  sy: number;
}
function pop(p: number, ax: number, ay: number): Pop2 {
  const s = Math.max(0, p);
  return { ax, ay, sx: s, sy: s * (2 - Math.min(1.25, s)) };
}
function at(Q: Pop2, x: number, y: number): [number, number] {
  return [Q.ax + (x - Q.ax) * Q.sx, Q.ay + (y - Q.ay) * Q.sy];
}

/** Small 3×5 LED digits. */
export const DIGITS = [
  "111101101101111", "010110010010111", "111001111100111", "111001111001111", "101101111001001",
  "111100111001111", "111100111101111", "111001001001001", "111101111101111", "111101111001111",
];

/** A held thing trails the body: a lag offset in body radii (params lagX/lagY). */
export function heldLag(a: AccessoryAnim, dt: number): void {
  const acc = bodyAccel(a, dt);
  spring(a, "lagX", 0, 140, 11, dt, -acc.x * 0.35);
  spring(a, "lagY", 0, 140, 11, dt, -acc.y * 0.35);
}
function lag(a: AccessoryAnim, F: PewFrame): [number, number] {
  return [clamp(num(a.params.lagX, 0), -0.3, 0.3) * F.R, -clamp(num(a.params.lagY, 0), -0.3, 0.3) * F.R];
}

export const glasses: AccessoryDef = {
  id: "glasses",
  label: "Reading glasses",
  slot: "face",
  playful: false,
  contexts: ["reading evidence", "document open", "close reading"],
  paint(F, a, pal, P) {
    const D = dots(F, a, pal, P);
    const p = a.enter;
    const gu = clamp(num(a.params.gu, 0), -0.4, 0.4);
    const gw = clamp(num(a.params.gw, 0), -0.4, 0.4);
    const vis = clamp((F.facing - 0.05) / 0.3, 0, 1);
    if (vis <= 0) return;
    D.a *= vis * vis * (3 - 2 * vis);
    const c = F.face(gu, 0.17 + gw, 0.1);
    const Q = pop(p, c.sx, c.sy);
    const gap = D.r * 2.3;
    for (let side = -1; side <= 1; side += 2) {
      const pts: number[] = [];
      for (let i = 0; i <= 28; i++) {
        const an = (i / 28) * TAU;
        const ca = Math.cos(an);
        const sa = Math.sin(an);
        const u = side * 0.31 + gu + Math.sign(ca) * Math.pow(Math.abs(ca), 0.6) * 0.19;
        const w = 0.17 + gw + Math.sign(sa) * Math.pow(Math.abs(sa), 0.6) * 0.155;
        const q = F.face(u, w, 0.1);
        pts.push(...at(Q, q.sx, q.sy));
      }
      dotLine(D, pts, gap, 0.95);
      const g0 = F.face(side * 0.31 + gu - 0.08, 0.17 + gw + 0.08, 0.1);
      const x0 = at(Q, g0.sx, g0.sy);
      P.glow(x0[0], x0[1], D.r * 4, pal.light, 0.25 * D.a);
    }
    const b: number[] = [];
    for (let i = 0; i <= 4; i++) {
      const u = gu - 0.12 + (i / 4) * 0.24;
      const q = F.face(u, 0.2 + gw + 0.03 * Math.sin((i / 4) * Math.PI), 0.1);
      b.push(...at(Q, q.sx, q.sy));
    }
    dotLine(D, b, gap, 0.95);
  },
};

export const magnifier: AccessoryDef = {
  id: "magnifier",
  label: "Magnifier",
  slot: "hand",
  playful: false,
  contexts: ["searching records", "find_records", "investigating"],
  update: heldLag,
  paint(F, a, pal, P) {
    const D = dots(F, a, pal, P);
    const p = a.enter;
    const t = a.t;
    const lx = 0.8 + 0.1 * Math.sin(t * 0.9);
    const ly = -0.32 + 0.1 * Math.sin(t * 1.4 + 1);
    const c0 = F.view(lx, ly, 0.75);
    const [ox, oy] = lag(a, F);
    const c = { sx: c0.sx + ox, sy: c0.sy + oy };
    const R = F.R * 0.36;
    const Q = pop(p, c.sx, c.sy);
    const ring: number[] = [];
    for (let i = 0; i <= 36; i++) {
      const an = (i / 36) * TAU;
      ring.push(...at(Q, c.sx + Math.cos(an) * R, c.sy + Math.sin(an) * R));
    }
    P.glow(c.sx, c.sy, R * 0.8 * Math.max(0, p), pal.base, 0.22 * D.a);
    const g = at(Q, c.sx - R * 0.4, c.sy - R * 0.4);
    P.glow(g[0], g[1], R * 0.45, pal.light, 0.4 * D.a);
    dotLine(D, ring, D.r * 2.2, 1);
    const sy = Math.sin(t * 2.4) * R * 0.7;
    const half = Math.sqrt(Math.max(0, R * R * 0.8 - sy * sy));
    dotLine(D, [...at(Q, c.sx - half, c.sy + sy), ...at(Q, c.sx + half, c.sy + sy)], D.r * 2.6, 0.55);
    const an = 0.85;
    const h0 = at(Q, c.sx + Math.cos(an) * R * 1.08, c.sy + Math.sin(an) * R * 1.08);
    const h1 = at(Q, c.sx + Math.cos(an) * R * 1.95, c.sy + Math.sin(an) * R * 1.95);
    dotLine(D, [...h0, ...h1], D.r * 1.7, 0.7);
    const D2 = { ...D, r: D.r * 1.25 };
    dotLine(D2, [...h0, ...h1], D.r * 3.4, 0.45);
  },
};

export const calculator: AccessoryDef = {
  id: "calculator",
  label: "Calculator",
  slot: "hand",
  playful: false,
  contexts: ["computing", "scenario_analysis", "what-if"],
  update: heldLag,
  paint(F, a, pal, P) {
    const D = dots(F, a, pal, P);
    const p = a.enter;
    const t = a.t;
    const small = D.small;
    const c0 = F.view(-0.98, -0.48, 0.7);
    const [ox, oy] = lag(a, F);
    const c = { sx: c0.sx + ox, sy: c0.sy + oy };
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
    const gap = D.r * 2.3;
    const edge = [x0, y0, x0 + W, y0, x0 + W, y0 + H, x0, y0 + H, x0, y0];
    const pts: number[] = [];
    for (let i = 0; i < edge.length; i += 2) pts.push(...place(edge[i]!, edge[i + 1]!));
    dotLine(D, pts, gap, 0.5);
    // The display: running digits, or the figure the app passes (params.digits).
    const fixed = str(a.params.digits, "").replace(/[^0-9]/g, "");
    const n = small ? 2 : 4;
    const cell = (W * 0.8) / (n * 4);
    const dx0 = c.sx - (n * 4 - 1) * cell * 0.5;
    const dy0 = y0 + H * 0.12;
    const tick = Math.floor(t * 9);
    const Dd: Dots = { ...D, r: Math.max(0.6, cell * 0.36) };
    for (let d = 0; d < n; d++) {
      const fd = fixed ? fixed.slice(-n).padStart(n, " ")[d] : undefined;
      const digit = fd !== undefined && fd !== " " ? Number(fd) : fixed ? -1 : Math.floor(hashD(tick * 1.7 + d * (d === n - 1 ? 3.1 : 0.37 * Math.floor(t * 2.2))) * 10);
      const g = digit >= 0 ? DIGITS[digit]! : "";
      for (let r = 0; r < 5; r++)
        for (let col = 0; col < 3; col++) {
          const on = g[r * 3 + col] === "1";
          const [x, y] = place(dx0 + (d * 4 + col) * cell, dy0 + r * cell);
          litDot(Dd, x, y, on ? 1 : 0.08);
        }
    }
    const key = Math.floor(hashD(Math.floor(t * 7) * 0.91) * 9);
    for (let r = 0; r < 3; r++)
      for (let col = 0; col < 3; col++) {
        const [x, y] = place(c.sx + (col - 1) * W * 0.26, y0 + H * (0.55 + r * 0.15));
        litDot({ ...D, r: D.r * 1.3 }, x, y, r * 3 + col === key ? 1 : 0.3);
      }
  },
};


export const headset: AccessoryDef = {
  id: "headset",
  label: "Headset",
  slot: "head",
  playful: false,
  contexts: ["live voice session", "listening", "speaking"],
  paint(F, a, pal, P) {
    const D = dots(F, a, pal, P);
    const p = a.enter;
    const t = a.t;
    const top = F.face(0, 1, 0.12);
    const Q = pop(p, top.sx, top.sy);
    const gap = D.r * 2.2;
    let last: [number, number] | null = null;
    for (let i = 0; i <= 40; i++) {
      const an = -1.45 + (i / 40) * 2.9;
      const q = F.face(Math.sin(an) * 0.97, Math.cos(an) * 0.9, 0.2);
      const depth = q.z > 0 ? 1 : 0.4;
      const pt = at(Q, q.sx, q.sy);
      if (!last || Math.hypot(pt[0] - last[0], pt[1] - last[1]) >= gap) {
        litDot(D, pt[0], pt[1], 0.9, depth);
        last = pt;
      }
    }
    for (let side = -1; side <= 1; side += 2) {
      const e = F.face(side * 0.98, 0.02, 0.14);
      const depth = e.z > -0.2 ? 1 : 0.45;
      const ef = e.f;
      const [ex, ey] = at(Q, e.sx, e.sy);
      const rr = F.R * 0.2 * ef;
      litDot({ ...D, r: D.r * 1.6 }, ex, ey, 1, depth);
      for (let ring = 1; ring <= 2; ring++)
        for (let i = 0; i < 6 * ring; i++) {
          const an = (i / (6 * ring)) * TAU;
          litDot(D, ex + Math.cos(an) * rr * 0.32 * ring, ey + Math.sin(an) * rr * 0.5 * ring, ring === 2 ? 0.8 : 0.55, depth);
        }
    }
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
    P.glow(tip[0]!, tip[1]!, D.r * 5, pal.base, 0.5 * D.a * live);
    litDot({ ...D, r: D.r * 1.5 }, tip[0]!, tip[1]!, 1);
  },
};
