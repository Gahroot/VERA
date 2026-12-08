/**
 * Held and floating props, drawn in screen space around a point anchored to
 * her body with `F.view()` (so they follow hops, squash, tilt and
 * perspective), sized by `F.R`, popped about their own anchor and trailing
 * the body on a lag spring (`heldLag`).
 */
import { clamp } from "../engineBody";
import type { PewFrame } from "../enginePaint";
import type { AccessoryAnim, AccessoryDef } from "../kernel/types";
import { heldLag } from "./classic";
import { INK, TAU, TONE, dotLine, dots, ease, hash, litDot, num, pendulum, spring, str, toneDot, type Dots } from "./kit";

/** Anchor point in view space plus the held lag, in box px. */
export function anchor(F: PewFrame, a: AccessoryAnim, x: number, y: number, z: number): { x: number; y: number; f: number } {
  const c = F.view(x, y, z);
  return { x: c.sx + clamp(num(a.params.lagX, 0), -0.3, 0.3) * F.R, y: c.sy - clamp(num(a.params.lagY, 0), -0.3, 0.3) * F.R, f: c.f };
}

/** A local 2-D frame: origin, scale (px per unit), rotation, and the pop (about `pivot` in local units). */
export interface Local {
  ox: number;
  oy: number;
  s: number;
  c: number;
  sn: number;
  /** pop scale x / y and the pivot (local units). */
  px: number;
  py: number;
  sx: number;
  sy: number;
}
export function local(ox: number, oy: number, s: number, rot: number, enter: number, px = 0, py = 0): Local {
  const p = Math.max(0, enter);
  return { ox, oy, s, c: Math.cos(rot), sn: Math.sin(rot), px, py, sx: p, sy: p * (2 - Math.min(1.25, p)) };
}
/** Local (x right, y down, units) → box px. */
export function lp(L: Local, x: number, y: number): [number, number] {
  const ux = L.px + (x - L.px) * L.sx;
  const uy = L.py + (y - L.py) * L.sy;
  return [L.ox + (ux * L.c - uy * L.sn) * L.s, L.oy + (ux * L.sn + uy * L.c) * L.s];
}
/** Dots along a local polyline. */
export function lline(D: Dots, L: Local, pts: number[], on: number, gap = D.gap, rs = 1): void {
  const out: number[] = [];
  for (let i = 0; i + 1 < pts.length; i += 2) out.push(...lp(L, pts[i]!, pts[i + 1]!));
  dotLine(D, out, gap, on, 1, rs);
}
/** Local ellipse arc as a polyline. */
export function arc(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, n = 24): number[] {
  const pts: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = a0 + ((a1 - a0) * i) / n;
    pts.push(cx + Math.cos(t) * rx, cy + Math.sin(t) * ry);
  }
  return pts;
}
/** Dark backing behind a local outline. */
export function lfill(D: Dots, L: Local, pts: number[], a = 0.9): void {
  const out: number[] = [];
  for (let i = 0; i + 1 < pts.length; i += 2) out.push(...lp(L, pts[i]!, pts[i + 1]!));
  D.P.poly(out, INK, a * D.a);
}
export function ldot(D: Dots, L: Local, x: number, y: number, on: number, rs = 1): void {
  const [px, py] = lp(L, x, y);
  litDot(D, px, py, on, 1, rs);
}

// ───────────── shield ─────────────

export const shield: AccessoryDef = {
  id: "shield",
  label: "Shield",
  slot: "body",
  playful: false,
  contexts: ["guaranties", "coverage", "protection", "insurance", "guarantor exposure"],
  update: heldLag,
  paint(F, a, pal, P) {
    const D = dots(F, a, pal, P);
    const c = anchor(F, a, -0.78, -0.3, 0.85);
    const sway = Math.sin(a.t * 1.3) * 0.05 + clamp(num(a.params.lagX, 0), -0.3, 0.3) * 0.5;
    const L = local(c.x, c.y, F.R * 0.4 * c.f, sway, a.enter, 0, 1);
    // A heater shield: flat top, curved sides to a point.
    const out = [-0.8, -0.85, 0.8, -0.85, ...arc(0, -0.85, 0.8, 1.9, 0, Math.PI / 2, 12).slice(2), ...arc(0, -0.85, 0.8, 1.9, Math.PI / 2, Math.PI, 12).slice(2), -0.8, -0.85];
    lfill(D, L, out, 0.92);
    // Pulsing rim: a steady ring plus a bright wave running round it.
    const beat = 0.5 + 0.5 * Math.sin(a.t * 3.2);
    const scr: number[] = [];
    for (let i = 0; i + 1 < out.length; i += 2) scr.push(...lp(L, out[i]!, out[i + 1]!));
    const total = Math.max(1e-6, perimeter(scr));
    const wave = (a.t * 0.45) % 1;
    let carry = 0;
    let along = 0;
    for (let i = 0; i + 3 < scr.length; i += 2) {
      const x0 = scr[i]!, y0 = scr[i + 1]!, x1 = scr[i + 2]!, y1 = scr[i + 3]!;
      const len = Math.hypot(x1 - x0, y1 - y0);
      let d = carry;
      while (d < len) {
        const k = (along + d) / total;
        const dw = Math.min(Math.abs(k - wave), 1 - Math.abs(k - wave));
        litDot(D, x0 + ((x1 - x0) * d) / len, y0 + ((y1 - y0) * d) / len, 0.6 + 0.25 * beat + (dw < 0.06 ? 0.5 : 0), 1, 1.1);
        d += D.gap;
      }
      carry = d - len;
      along += len;
    }
    const [gx, gy] = lp(L, 0, 0);
    P.glow(gx, gy, F.R * 0.45 * Math.max(0, a.enter), pal.base, 0.12 * D.a * (0.6 + 0.4 * beat));
    // Emblem: a check (in the good tone when the app says it's covered), on a dim lattice.
    const good = str(a.params.state, "") === "covered";
    for (let y = -0.55; y <= 0.7; y += 0.3)
      for (let x = -0.55; x <= 0.56; x += 0.3) if (inShield(x, y, 0.78)) ldot(D, L, x, y, 0.18, 0.8);
    const chk = [-0.38, 0.05, -0.08, 0.38, 0.42, -0.35];
    if (good) {
      const pts: number[] = [];
      for (let i = 0; i < chk.length; i += 2) pts.push(...lp(L, chk[i]!, chk[i + 1]!));
      let cr = 0;
      for (let i = 0; i + 3 < pts.length; i += 2) {
        const len = Math.hypot(pts[i + 2]! - pts[i]!, pts[i + 3]! - pts[i + 1]!);
        for (let d = cr; d < len; d += D.gap) toneDot(D, pts[i]! + ((pts[i + 2]! - pts[i]!) * d) / len, pts[i + 1]! + ((pts[i + 3]! - pts[i + 1]!) * d) / len, TONE.good, 1, 1.15);
      }
    } else lline(D, L, chk, 1, D.gap, 1.15);
  },
};
function perimeter(p: number[]): number {
  let s = 0;
  for (let i = 0; i + 3 < p.length; i += 2) s += Math.hypot(p[i + 2]! - p[i]!, p[i + 3]! - p[i + 1]!);
  return s;
}
function inShield(x: number, y: number, w: number): boolean {
  if (y < -0.75) return false;
  if (y <= -0.85) return Math.abs(x) < w;
  const k = (y + 0.85) / 1.75;
  return Math.abs(x) < w * Math.sqrt(Math.max(0, 1 - k * k)) - 0.1;
}

// ───────────── radar ─────────────

export const radar: AccessoryDef = {
  id: "radar",
  label: "Radar scanner",
  slot: "orbit",
  playful: false,
  contexts: ["portfolio_briefing", "scanning many sources", "portfolio sweep"],
  update(a, dt) {
    // Floats: bobs and trails the body more loosely than a held thing.
    heldLag(a, dt * 0.7);
  },
  paint(F, a, pal, P) {
    const D = dots(F, a, pal, P);
    const bob = Math.sin(a.t * 1.6) * 0.05;
    const c = anchor(F, a, 1.05, 0.62 + bob, 0.2);
    const L = local(c.x, c.y, F.R * 0.36 * c.f, 0, a.enter);
    lfill(D, L, arc(0, 0, 1.02, 1.02, 0, TAU, 28), 0.9);
    // Scope: rim, two range rings, crosshair, all dim.
    lline(D, L, arc(0, 0, 1, 1, 0, TAU, 36), 0.72);
    if (!D.small) {
      lline(D, L, arc(0, 0, 0.64, 0.64, 0, TAU, 24), 0.34, D.gap * 1.25);
      lline(D, L, arc(0, 0, 0.3, 0.3, 0, TAU, 12), 0.34, D.gap * 1.25);
      lline(D, L, [-0.9, 0, 0.9, 0], 0.16, D.gap * 1.5);
      lline(D, L, [0, -0.9, 0, 0.9], 0.16, D.gap * 1.5);
    }
    // The beam sweeps clockwise; a fading wedge of dots trails it.
    const sweep = (a.t * 1.9) % TAU;
    const trail = D.small ? 2 : 7;
    for (let k = trail; k >= 0; k--) {
      const an = sweep - k * 0.14;
      const on = k === 0 ? 1 : 0.6 * (1 - k / (trail + 1));
      lline(D, L, [0, 0, Math.cos(an) * 0.94, Math.sin(an) * 0.94], on, D.gap * (k === 0 ? 1 : 1.3), k === 0 ? 1.05 : 0.85);
    }
    // Blips: sources at fixed bearings, lit as the beam passes, fading after. A risk source shows in the risk tone.
    const count = clamp(Math.round(num(a.params.sources, 6)), 1, 12);
    const risky = Math.round(num(a.params.risk, -1));
    for (let i = 0; i < count; i++) {
      const br = hash(i * 3.71 + 0.4) * TAU;
      const rr = 0.25 + hash(i * 1.93 + 0.2) * 0.62;
      const since = (((sweep - br) % TAU) + TAU) % TAU;
      const life = Math.exp(-since * 0.9);
      const [x, y] = lp(L, Math.cos(br) * rr, Math.sin(br) * rr);
      if (i === risky) toneDot(D, x, y, TONE.risk, 0.35 + 0.65 * life, 1.3);
      else litDot(D, x, y, 0.2 + 0.85 * life, 1, 1.25);
      if (life > 0.6 && D.big) P.glow(x, y, D.r * 5, pal.light, 0.35 * D.a * life);
    }
    ldot(D, L, 0, 0, 1, 1.2);
    // A short mast down toward her shoulder.
    lline(D, L, [0, 1.02, -0.12, 1.4], 0.5, D.gap, 0.9);
  },
};

// ───────────── conductor baton ─────────────

/** 4/4 conducting pattern: tip position (x right, y down) for beat phase 0..4. */
function conduct(ph: number): [number, number] {
  const b = ((Math.floor(ph) % 4) + 4) % 4;
  const f = ph - Math.floor(ph);
  // Beat points: 1 down, 2 left, 3 right, 4 up; each beat drops in, then rebounds out.
  const pts: [number, number][] = [[0, 0.55], [-0.6, 0.35], [0.7, 0.35], [0.05, -0.35]];
  const from = pts[(b + 3) % 4]!;
  const to = pts[b]!;
  const e = f < 0.5 ? ease(0, 0.5, f) : 1;
  const rebound = f >= 0.5 ? Math.sin(((f - 0.5) / 0.5) * Math.PI) * 0.18 : 0;
  return [from[0] + (to[0] - from[0]) * e, from[1] + (to[1] - from[1]) * e - rebound - Math.sin(e * Math.PI) * 0.2];
}

export const conductorBaton: AccessoryDef = {
  id: "conductor-baton",
  label: "Conductor baton",
  slot: "hand",
  playful: false,
  contexts: ["parallel tasks", "orchestrating sub-tasks", "briefing with several lanes"],
  update: heldLag,
  paint(F, a, pal, P) {
    const D = dots(F, a, pal, P);
    const c = anchor(F, a, 0.95, -0.38, 0.65);
    const bpm = clamp(num(a.params.bpm, 92), 40, 160);
    const ph = (a.t * bpm) / 60;
    const L = local(c.x, c.y, F.R * 0.55 * c.f, 0, a.enter);
    // The trail: where the tip was over the last beat, fading.
    const trail = D.small ? 4 : 12;
    for (let k = trail; k >= 1; k--) {
      const [tx, ty] = conduct(ph - k * 0.06);
      ldot(D, L, tx * 0.75 + 0.15, ty * 0.75 - 0.9, 0.55 * (1 - k / (trail + 1)), 0.75);
    }
    const [tx, ty] = conduct(ph);
    const tip: [number, number] = [tx * 0.75 + 0.15, ty * 0.75 - 0.9];
    // The baton: a grip at the hand, a thin shaft to the tip.
    lline(D, L, [0, 0, tip[0], tip[1]], 0.85, D.gap * 0.95, 0.85);
    const gdx = tip[0], gdy = tip[1];
    const gl = Math.hypot(gdx, gdy) || 1;
    lline(D, L, [0, 0, (gdx / gl) * 0.22, (gdy / gl) * 0.22], 0.6, D.gap * 0.8, 1.45);
    const [px, py] = lp(L, tip[0], tip[1]);
    const downbeat = Math.exp(-(ph % 4) * 3) + Math.exp(-(4 - (ph % 4)) * 12);
    P.glow(px, py, D.r * (4 + 3 * downbeat), pal.light, D.a * (0.35 + 0.35 * downbeat));
    litDot(D, px, py, 1, 1, 1.4);
    // Each beat lands with a small ring of dots at the tip.
    const fb = ph % 1;
    if (fb > 0.45 && fb < 0.85 && !D.small) {
      const k = (fb - 0.45) / 0.4;
      for (let i = 0; i < 6; i++) {
        const an = (i / 6) * TAU;
        litDot({ ...D, a: D.a * (1 - k) }, px + Math.cos(an) * D.r * (2 + 6 * k), py + Math.sin(an) * D.r * (2 + 6 * k), 0.9, 1, 0.7);
      }
    }
  },
};

// ───────────── coffee ─────────────

/** Sip cycle: 0 resting .. 1 at her mouth, every ~9 s for ~1.6 s. */
export function sipAmount(age: number): number {
  const cyc = (age + 4) % 9;
  return cyc < 1.6 ? Math.sin((cyc / 1.6) * Math.PI) ** 0.6 : 0;
}

export const coffee: AccessoryDef = {
  id: "coffee",
  label: "Coffee cup",
  slot: "hand",
  playful: false,
  contexts: ["morning", "long idle", "before 10:00"],
  update(a, dt) {
    heldLag(a, dt);
    // Steam leans away from motion and drifts back.
    spring(a, "lean", clamp(-a.bodyVel.x * 1.8, -1, 1), 18, 5, dt);
  },
  paint(F, a, pal, P) {
    const D = dots(F, a, pal, P);
    const sip = sipAmount(a.age);
    const rest = anchor(F, a, -0.98, -0.46, 0.7);
    const m = F.view(-0.12, -0.42, 1.05);
    const cx = rest.x + (m.sx - F.R * 0.2 - rest.x) * sip;
    const cy = rest.y + (m.sy + F.R * 0.12 - rest.y) * sip;
    const L = local(cx, cy, F.R * 0.25 * rest.f, sip * 0.55, a.enter, 0, 1);
    // A mug: straight sides, a rounded foot, an elliptical rim, a handle on the left.
    const body = [-0.8, -0.75, ...arc(0, 0.75, 0.8, 0.25, Math.PI, 0, 10), 0.8, -0.75];
    lfill(D, L, [...body, ...arc(0, -0.75, 0.8, 0.22, 0, Math.PI, 10)], 0.94);
    lline(D, L, body, 0.62);
    lline(D, L, arc(0, -0.75, 0.8, 0.22, 0, TAU, 24), 0.95);
    lline(D, L, arc(-0.8, -0.05, 0.42, 0.38, Math.PI / 2, (Math.PI * 3) / 2, 10), 0.6, D.gap, 0.95);
    // The coffee's surface and a band.
    if (!D.small) {
      lline(D, L, arc(0, -0.72, 0.6, 0.12, 0, TAU, 16), 0.32, D.gap * 1.2, 0.8);
      lline(D, L, [-0.78, 0.1, 0.78, 0.1], 0.38, D.gap * 1.2, 0.85);
    }
    // Steam: three wisps of dots rising, swaying, bending with her motion; quiet while she sips.
    const lean = clamp(num(a.params.lean, 0), -1, 1);
    const puffs = D.small ? 3 : 6;
    const steam = 1 - sip;
    for (let w = -1; w <= 1; w++) {
      for (let i = 0; i < puffs; i++) {
        const k = ((a.t * 0.45 + i / puffs + (w + 1) * 0.17) % 1 + 1) % 1;
        const h = k * 1.9;
        const x = w * 0.3 + Math.sin(k * 6 + a.t * 1.7 + w * 2) * 0.16 * (0.4 + k) + lean * h * h * 0.35;
        const y = -1.05 - h;
        const life = Math.sin(k * Math.PI);
        const [sx, sy] = lp(L, x, y);
        litDot({ ...D, a: D.a * steam * life * 0.85 }, sx, sy, 0.7 - 0.35 * k, 1, 0.75 + 0.5 * k);
      }
    }
  },
};

// ───────────── umbrella ─────────────

export const umbrella: AccessoryDef = {
  id: "umbrella",
  label: "Umbrella",
  slot: "hand",
  playful: false,
  contexts: ["risk incoming", "covenant breach scenario", "material risk", "downside case"],
  update: heldLag,
  paint(F, a, pal, P) {
    const D = dots(F, a, pal, P);
    // Opens after it pops in, unless the app sets params.open.
    const open = clamp(num(a.params.open, ease(0.25, 1.05, a.age)), 0, 1);
    const hand = anchor(F, a, 0.82, -0.55, 0.6);
    const top = F.view(0.12, 1.42, 0.1);
    const swing = pendulum(a, "umb", top.sx, top.sy, F.R, 0.9, 1.6);
    const sway = Math.sin(a.t * 0.9) * 0.05 - swing * 0.6;
    const dx = top.sx - hand.x;
    const dy = top.sy - hand.y;
    const len = Math.hypot(dx, dy) / F.R;
    const rot = Math.atan2(dy, dx) + Math.PI / 2 + sway;
    // Local frame: origin at the hand, y down the shaft (canopy at y = -len).
    const L = local(hand.x, hand.y, F.R, rot, a.enter, 0, 0);
    const span = 0.12 + 0.98 * open;
    const drop = 0.75 - 0.42 * open;
    const cy = -len;
    // Canopy: an arched top over a scalloped hem; ribs fan from the crown to the tips.
    const ribs = 6;
    const hem = cy + drop;
    const ry = drop * 0.65 + 0.3;
    const topArc = arc(0, hem, span, ry, Math.PI, TAU, 18);
    const scallop: number[] = [];
    for (let i = 0; i < ribs; i++) {
      const x0 = (i / ribs) * 2 - 1;
      const x1 = ((i + 1) / ribs) * 2 - 1;
      for (let s2 = 0; s2 <= 4; s2++) {
        const k = s2 / 4;
        scallop.push((x0 + (x1 - x0) * k) * span, hem - Math.sin(k * Math.PI) * 0.1 * open);
      }
    }
    const back: number[] = [];
    for (let i = scallop.length - 2; i >= 0; i -= 2) back.push(scallop[i]!, scallop[i + 1]!);
    lfill(D, L, [...topArc, ...back], 0.93);
    const crownY = hem - ry;
    for (let i = 0; i <= ribs; i++) lline(D, L, [0, crownY, ((i / ribs) * 2 - 1) * span, hem], i % 2 ? 0.26 : 0.45, D.gap * 1.25, 0.85);
    lline(D, L, topArc, 0.95);
    lline(D, L, scallop, 0.8);
    ldot(D, L, 0, crownY - 0.08, 1, 1.4);
    // Shaft and a J handle.
    lline(D, L, [0, crownY, 0, 0.1], 0.6, D.gap * 1.05, 0.9);
    lline(D, L, arc(0.14, 0.1, 0.14, 0.16, Math.PI, 0, 6), 0.75, D.gap, 1.05);
    // Rain in the risk tone, stopping at the canopy (only once it's open).
    if (open > 0.6 && !D.small) {
      for (let i = 0; i < 7; i++) {
        const x = (hash(i * 4.3) * 2 - 1) * span * 0.95;
        const k = ((a.t * 1.3 + hash(i * 9.1)) % 1 + 1) % 1;
        const yTop = crownY - 1.1;
        const yHit = hem - ry * Math.sqrt(Math.max(0, 1 - (x / span) ** 2));
        const y = yTop + (yHit - yTop) * k;
        const [qx, qy] = lp(L, x, y);
        toneDot({ ...D, a: D.a * (open - 0.6) * 2.5 * (k < 0.92 ? 0.75 : 0.3) }, qx, qy, TONE.risk, 0.75, 0.75);
      }
    }
  },
};

export const PROPS: AccessoryDef[] = [shield, radar, conductorBaton, coffee, umbrella];
