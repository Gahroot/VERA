/**
 * Hats: built in head space (`headFrame`), so each one turns, nods, tilts,
 * squashes and hops with her. They drop on from above with the spring pop,
 * lag a sideways move (tilt about her head's centre) and lift off her head at
 * the top of a hop, then settle back.
 */
import { clamp } from "../engineBody";
import type { PewFrame } from "../enginePaint";
import type { AccessoryAnim, AccessoryDef } from "../kernel/types";
import {
  TAU, at3, bodyAccel, collect3, curve3, dots, ease, hash, headFrame, hullBacking, litDot, num, pendulum, pop, rot2, spring, steps, surface3,
  type Basis, type Dots, type Pop,
} from "./kit";

interface Hat {
  B: Basis;
  Q: Pop;
  D: Dots;
  /** Where the hat sits: base height on the head, forward perch (rad), side tilt (rad, incl. lag), lift (radii). */
  base: number;
  perch: number;
  tilt: number;
  lift: number;
}

/** Hat physics: a lift spring (inertia at the top of a hop) and a side-lag spring. */
function hatUpdate(a: AccessoryAnim, dt: number): void {
  const acc = bodyAccel(a, dt);
  // The head decelerating upward leaves the hat rising (bodyVel ×4 = radii/s).
  spring(a, "lift", 0, 120, 9, dt, -acc.y * 4 * 0.8);
  spring(a, "tilt", clamp(a.bodyVel.x, -1, 1) * 0.28, 110, 8, dt, -acc.x * 0.4);
}

function hatPose(F: PewFrame, a: AccessoryAnim, pal: Parameters<AccessoryDef["paint"]>[2], P: Parameters<AccessoryDef["paint"]>[3], base: number, perch: number, jaunty = 0): Hat {
  const B = headFrame(F);
  const D = dots(F, a, pal, P);
  // Hats stay dimmer than her face: fewer halos, a lower gain.
  D.gain = 0.78;
  D.glowAt = 0.74;
  const lift = clamp(num(a.params.lift, 0), 0, 0.35) + (1 - clamp(a.enter, 0, 1)) * 0.4;
  const tilt = jaunty + clamp(num(a.params.tilt, 0), -0.45, 0.45);
  const H: Hat = { B, D, base, perch, tilt, lift, Q: { ax: 0, ay: 0, sx: 1, sy: 1 } };
  const o = [0, 0, 0, NaN, 0, 0];
  put(H, o, 0, 0, 0);
  const [x, y] = at3(B, null, o[0]!, o[1]!, o[2]!);
  H.Q = pop(a.enter, x, y);
  return H;
}

/** Hat-local point (and normal) → head space: lift along the hat, sit on the head, tilt round her centre, perch forward. */
function put(H: Hat, o: number[], x: number, y: number, z: number, nx = NaN, ny = 0, nz = 0): void {
  o[0] = x;
  o[1] = y + H.base + H.lift;
  o[2] = z;
  rot2(o, 0, 1, H.tilt);
  rot2(o, 1, 2, H.perch);
  o[3] = nx;
  if (!Number.isNaN(nx)) {
    o[4] = ny;
    o[5] = nz;
    rot2(o, 3, 4, H.tilt);
    rot2(o, 4, 5, H.perch);
  }
}

/** A dome (half-ellipsoid) as rings of dots, evenly spaced on screen. */
function dome(H: Hat, rx: number, rz: number, h: number, phiMax: number, on: (theta: number, ring: number) => number, rs = 1): void {
  const { D, B, Q } = H;
  const R = B.R;
  const rings = steps(D, R, (h + rx) * 0.75, 1.5, 2, 12);
  for (let j = 0; j <= rings; j++) {
    const phi = (j / rings) * phiMax;
    const c = Math.cos(phi);
    const s = Math.sin(phi);
    const n = 72;
    const gap = D.gap * (D.small ? 1.25 : 1.45);
    curve3(D, B, Q, n, (k, out) => {
      const th = k * TAU;
      const x = rx * c * Math.sin(th);
      const z = rz * c * Math.cos(th);
      put(H, out, x, h * s, z, x / (rx * rx), (h * s) / (h * h), z / (rz * rz));
      const l = Math.hypot(out[3]!, out[4]!, out[5]!) || 1;
      out[3] = out[3]! / l;
      out[4] = out[4]! / l;
      out[5] = out[5]! / l;
    }, (k) => on(k * TAU, j), gap * (0.55 + 0.45 * Math.max(0.35, c)), rs);
  }
}

function domeHull(H: Hat, rx: number, rz: number, h: number, extra?: (o: number[], u: number, v: number) => void): number[] {
  const pts = collect3(H.B, H.Q, 16, 3, (u, v, o) => {
    const th = u * TAU;
    const phi = v * (Math.PI / 2);
    put(H, o, rx * Math.cos(phi) * Math.sin(th), h * Math.sin(phi), rz * Math.cos(phi) * Math.cos(th));
  });
  if (extra) collect3(H.B, H.Q, 12, 1, (u, v, o) => extra(o, u, v), pts);
  return pts;
}

// ───────────── detective hat (deerstalker) ─────────────

export const detectiveHat: AccessoryDef = {
  id: "detective-hat",
  label: "Detective hat",
  slot: "head",
  playful: false,
  contexts: ["cross_system_check", "conflicting sources", "reconciling systems"],
  update(a, dt) {
    hatUpdate(a, dt);
  },
  paint(F, a, pal, P) {
    const H = hatPose(F, a, pal, P, 0.8, 0.14);
    const { D, B, Q } = H;
    const rx = 0.64, rz = 0.62, h = 0.46;
    // The two peaks, front and back, drooping a little.
    const peak = (o: number[], u: number, v: number, back: number) => {
      const al = (u - 0.5) * Math.PI;
      const ix = rx * Math.sin(al), iz = rz * Math.cos(al);
      const ox = rx * 0.78 * Math.sin(al), oz = (rz + 0.5) * Math.cos(al);
      const oy = -0.24 * Math.cos(al);
      put(H, o, ix + (ox - ix) * v, oy * v + 0.02, back * (iz + (oz - iz) * v), 0, 1, 0.35 * back);
    };
    hullBacking(D, domeHull(H, rx, rz, h, (o, u, v) => peak(o, u, 1 - v * 0, v > 0.5 ? -1 : 1)), 0.92, D.r);
    const nu = steps(D, B.R, 1.2, 1.5, 3, 10);
    const nv = steps(D, B.R, 0.36, 1.5, 1, 4);
    // Back peak first (behind), then the crown in a tweed check, then the front peak.
    surface3(D, B, Q, nu, nv, (u, v, o) => peak(o, u, v, -1), (_u, v) => (v > 0.99 ? 0.9 : 0.35));
    dome(H, rx, rz, h, 1.32, (th, ring) => ((Math.floor(((th / TAU) * 14 + 0.5)) + ring) % 2 ? 0.62 : 0.24));
    surface3(D, B, Q, nu, nv, (u, v, o) => peak(o, u, v, 1), (_u, v, i, j) => (v > 0.99 ? 1.25 : (i + j) % 2 ? 0.7 : 0.3));
    // The ear flaps, tied up over the crown: a seam each side up to a bow on top.
    for (let side = -1; side <= 1; side += 2)
      curve3(D, B, Q, 24, (k, o) => {
        const phi = 0.12 + k * 1.2;
        put(H, o, side * rx * Math.cos(phi) * 0.98, h * Math.sin(phi) + 0.015, 0.04, side * Math.cos(phi), Math.sin(phi), 0.2);
      }, 0.9, D.gap * 1.05);
    const bow = Math.sin(a.t * 2.3) * 0.08;
    for (let side = -1; side <= 1; side += 2)
      curve3(D, B, Q, 14, (k, o) => {
        const an = k * TAU;
        put(H, o, side * (0.11 + 0.08 * Math.cos(an)), h + 0.05 + 0.055 * Math.sin(an) + side * bow * Math.cos(an) * 0.3, 0.02);
      }, 0.85, D.gap * 0.95, 0.85);
    const [kx, ky] = at3(B, Q, ...knot(H, h));
    litDot(D, kx, ky, 1, 1, 1.35);
  },
};

function knot(H: Hat, h: number): [number, number, number] {
  const o = [0, 0, 0, NaN, 0, 0];
  put(H, o, 0, h + 0.05, 0.02);
  return [o[0]!, o[1]!, o[2]!];
}

// ───────────── hard hat ─────────────

export const hardHat: AccessoryDef = {
  id: "hard-hat",
  label: "Hard hat",
  slot: "head",
  playful: false,
  contexts: ["capex", "construction", "cost_anomalies", "capital in opex"],
  update(a, dt) {
    hatUpdate(a, dt);
  },
  paint(F, a, pal, P) {
    const H = hatPose(F, a, pal, P, 0.78, 0.06);
    const { D, B, Q } = H;
    const rx = 0.72, rz = 0.7, h = 0.54;
    const brim = (o: number[], k: number, s: number) => {
      const th = k * TAU;
      const c = Math.cos(th);
      const ext = 0.12 + 0.2 * Math.max(0, c) * Math.max(0, c);
      put(H, o, (rx + 0.1 * s) * Math.sin(th), -0.02 - 0.03 * s * Math.max(0, c), (rz + ext * s) * c, 0, 1, 0.2);
    };
    hullBacking(D, domeHull(H, rx, rz, h, (o, u) => brim(o, u, 1)), 0.94, D.r);
    // The brim: an inner and an outer ring, the bill longer at the front.
    curve3(D, B, Q, 80, (k, o) => brim(o, k, 1), 0.95);
    curve3(D, B, Q, 80, (k, o) => brim(o, k, 0.45), 0.5);
    // The shell: smooth, lit, with a raised ridge front to back.
    dome(H, rx, rz, h, 1.38, () => 0.46);
    curve3(D, B, Q, 40, (k, o) => {
      const phi = 0.12 + k * (Math.PI - 0.24);
      put(H, o, 0, (h + 0.06) * Math.sin(phi), (rz + 0.05) * Math.cos(phi), 0, Math.sin(phi), Math.cos(phi));
    }, 1, D.gap * 0.95, 1.2);
    for (let side = -1; side <= 1; side += 2)
      curve3(D, B, Q, 30, (k, o) => {
        const phi = 0.25 + k * (Math.PI - 0.5);
        put(H, o, side * 0.24, (h - 0.02) * Math.sin(phi) * 0.96, (rz - 0.02) * Math.cos(phi), side * 0.3, Math.sin(phi), Math.cos(phi));
      }, 0.88, D.gap * 1.1);
    // A lamp on the front, breathing.
    const o = [0, 0, 0, NaN, 0, 0];
    put(H, o, 0, 0.2, rz + 0.03);
    const [lx, ly, lz] = at3(B, Q, o[0]!, o[1]!, o[2]!);
    if (lz > -0.05) {
      const pulse = 0.65 + 0.35 * Math.sin(a.t * 3.1);
      P.glow(lx, ly, D.r * 6, pal.light, 0.5 * D.a * pulse);
      litDot(D, lx, ly, 1, 1, 1.7);
    }
  },
};

// ───────────── graduation cap ─────────────

export const gradCap: AccessoryDef = {
  id: "grad-cap",
  label: "Graduation cap",
  slot: "head",
  playful: false,
  contexts: ["explaining a calculation", "calc trace", "how a number was built"],
  update(a, dt) {
    hatUpdate(a, dt);
  },
  paint(F, a, pal, P) {
    const H = hatPose(F, a, pal, P, 0.8, 0.34);
    const { D, B, Q } = H;
    const rx = 0.6, rz = 0.58, bh = 0.22, half = 0.74;
    const corner = (u: number, v: number, o: number[]) => {
      // Board: a square worn corner-front (a diamond), u, v in 0..1.
      const x = (u * 2 - 1) * half;
      const z = (v * 2 - 1) * half;
      const c = Math.SQRT1_2;
      put(H, o, (x - z) * c, bh + 0.04, (x + z) * c, 0, 1, 0);
    };
    const pts = collect3(B, Q, 1, 1, corner);
    collect3(B, Q, 10, 1, (u, v, o) => put(H, o, rx * Math.sin(u * TAU), v * bh, rz * Math.cos(u * TAU)), pts);
    hullBacking(D, pts, 0.94, D.r);
    // The skull cap: a band of dots.
    const rows = steps(D, B.R, bh, 1.4, 1, 3);
    for (let j = 0; j <= rows; j++)
      curve3(D, B, Q, 64, (k, o) => {
        const th = k * TAU;
        put(H, o, rx * Math.sin(th), (j / rows) * bh, rz * Math.cos(th), Math.sin(th), 0, Math.cos(th));
      }, j === 0 ? 0.7 : 0.4, D.gap * 1.3);
    // The board: a lattice, edges bright.
    const n = steps(D, B.R, half * 2, 1.45, 3, 12);
    surface3(D, B, Q, n, n, corner, (_u, _v, i, j) => (i === 0 || j === 0 || i === n || j === n ? 0.95 : 0.36));
    // The button, and the tassel: a cord to the right-hand corner, then hanging.
    const o = [0, 0, 0, NaN, 0, 0];
    put(H, o, 0, bh + 0.07, 0);
    const [bx, by] = at3(B, Q, o[0]!, o[1]!, o[2]!);
    corner(1, 0, o);
    const [cx, cy] = at3(B, Q, o[0]!, o[1]!, o[2]!);
    // (the corner at u=1, v=0 sits at her right-hand side of the diamond)
    const R = F.R * Math.max(0, Math.min(1.2, a.enter));
    const th = pendulum(a, "tas", cx, cy, F.R, 0.5);
    const cord: number[] = [bx, by, cx, cy];
    const len = R * 0.5;
    const ex = cx + Math.sin(th) * len;
    const ey = cy + Math.cos(th) * len;
    cord.push(ex, ey);
    for (let i = 0; i + 3 < cord.length; i += 2) {
      const x0 = cord[i]!, y0 = cord[i + 1]!, x1 = cord[i + 2]!, y1 = cord[i + 3]!;
      const L = Math.hypot(x1 - x0, y1 - y0);
      const m = Math.max(1, Math.floor(L / (D.gap * 0.9)));
      for (let s = 0; s < m; s++) litDot(D, x0 + ((x1 - x0) * s) / m, y0 + ((y1 - y0) * s) / m, 0.85, 1, 0.85);
    }
    litDot(D, bx, by, 1, 1, 1.5);
    litDot(D, ex, ey, 1, 1, 1.5);
    // The tassel's fringe fans from the knot and trails the swing.
    const w = num(a.params.tas_w, 0);
    for (let f = -2; f <= 2; f++) {
      const an = th + f * 0.13 - w * 0.03;
      for (let s = 1; s <= 3; s++) {
        const d = (s / 3) * R * 0.2;
        litDot(D, ex + Math.sin(an) * d, ey + Math.cos(an) * d, s === 3 ? 0.75 : 0.95, 1, 0.85);
      }
    }
  },
};

// ───────────── crown ─────────────

export const crown: AccessoryDef = {
  id: "crown",
  label: "Crown",
  slot: "head",
  playful: true,
  contexts: ["rare celebration", "flawless result", "easter egg"],
  update(a, dt) {
    hatUpdate(a, dt);
  },
  paint(F, a, pal, P) {
    const H = hatPose(F, a, pal, P, 0.84, 0.06, -0.1);
    const { D, B, Q } = H;
    const rx = 0.56, rz = 0.54;
    const top = (th: number) => {
      const s = (((th / TAU) * 5 + 0.5) % 1 + 1) % 1;
      const tri = 1 - 2 * Math.abs(s - 0.5);
      return 0.17 + 0.34 * Math.pow(tri, 1.6);
    };
    hullBacking(D, collect3(B, Q, 40, 1, (u, v, o) => {
      const th = u * TAU;
      put(H, o, rx * Math.sin(th), v * top(th), rz * Math.cos(th));
    }), 0.9, D.r * 0.6);
    const n = steps(D, B.R, rx * TAU, 1.3, 10, 48);
    const rows = steps(D, B.R, 0.5, 1.4, 2, 6);
    surface3(D, B, Q, n, rows, (u, v, o) => {
      const th = u * TAU;
      put(H, o, rx * Math.sin(th), v * top(th), rz * Math.cos(th), Math.sin(th), 0, Math.cos(th));
    }, (_u, v) => (v < 0.01 ? 0.95 : 0.42 + 0.2 * v));
    const o = [0, 0, 0, NaN, 0, 0];
    for (let k = 0; k < 5; k++) {
      const th = (k / 5) * TAU;
      put(H, o, rx * 1.02 * Math.sin(th), top(th) + 0.05, rz * 1.02 * Math.cos(th), Math.sin(th), 0.3, Math.cos(th));
      const fz = o[3]! * B.az + o[4]! * B.bz + o[5]! * B.cz;
      const [x, y] = at3(B, Q, o[0]!, o[1]!, o[2]!);
      if (fz > -0.2) litDot(D, x, y, 1, 1, 1.55);
      // Jewels in the band under each point; the front one large.
      put(H, o, rx * 1.03 * Math.sin(th), 0.09, rz * 1.03 * Math.cos(th), Math.sin(th), 0, Math.cos(th));
      const fz2 = o[3]! * B.az + o[4]! * B.bz + o[5]! * B.cz;
      const [jx, jy] = at3(B, Q, o[0]!, o[1]!, o[2]!);
      if (fz2 > 0) {
        const tw = 0.75 + 0.25 * Math.sin(a.t * 4 + k * 2);
        P.glow(jx, jy, D.r * (k === 0 ? 5 : 3.5), pal.light, 0.45 * D.a * tw * fz2);
        litDot(D, jx, jy, 1, 1, k === 0 ? 1.9 : 1.3);
      }
    }
    // Sparkles round it, twinkling one after another.
    if (!D.small) {
      for (let s = 0; s < 3; s++) {
        const ph = a.t * 0.9 + s / 3;
        const cyc = Math.floor(ph);
        const f = ph - cyc;
        const life = Math.sin(f * Math.PI);
        const th = (hash(cyc * 3.1 + s) - 0.5) * 2.4;
        put(H, o, Math.sin(th) * 0.8, 0.35 + hash(cyc * 1.7 + s) * 0.4, Math.cos(th) * 0.5);
        const [x, y] = at3(B, Q, o[0]!, o[1]!, o[2]!);
        const L = D.r * (1.5 + 2.5 * life);
        P.glow(x, y, D.r * 4 * life, pal.light, 0.5 * D.a * life);
        litDot(D, x, y, life, 1, 1.1);
        for (let q = 0; q < 4; q++) {
          const an = (q / 4) * TAU;
          litDot(D, x + Math.cos(an) * L, y + Math.sin(an) * L, life * 0.8, 1, 0.6);
        }
      }
    }
  },
};

// ───────────── party hat ─────────────

export const partyHat: AccessoryDef = {
  id: "party-hat",
  label: "Party hat",
  slot: "head",
  playful: true,
  contexts: ["perfect all-clear briefing", "nothing flagged", "celebration"],
  update(a, dt) {
    hatUpdate(a, dt);
    // The pom-pom on a stiff spring, kicked by the body and by its own little wobble.
    spring(a, "pomX", 0, 90, 5, dt, -a.bodyVel.x * 6 + Math.sin(a.t * 5.3) * 0.6);
    spring(a, "pomY", 0, 110, 6, dt, a.bodyVel.y * 8);
  },
  paint(F, a, pal, P) {
    const H = hatPose(F, a, pal, P, 0.9, 0.04, -0.32);
    const { D, B, Q } = H;
    const r0 = 0.4, hh = 0.84;
    hullBacking(D, collect3(B, Q, 18, 1, (u, v, o) => {
      const th = u * TAU;
      const r = r0 * (1 - v);
      put(H, o, r * Math.sin(th), v * hh, r * Math.cos(th));
    }), 0.92, D.r * 0.5);
    const rings = steps(D, B.R, hh, 1.35, 3, 12);
    for (let j = 0; j < rings; j++) {
      const v = j / rings;
      const r = r0 * (1 - v);
      curve3(D, B, Q, 48, (k, o) => {
        const th = k * TAU;
        put(H, o, r * Math.sin(th), v * hh, r * Math.cos(th), Math.sin(th) * hh, r0, Math.cos(th) * hh);
        const l = Math.hypot(o[3]!, o[4]!, o[5]!) || 1;
        o[3] = o[3]! / l;
        o[4] = o[4]! / l;
        o[5] = o[5]! / l;
      }, (k) => (j === 0 ? 1.1 : (((k * 3 + v * 1.6) % 1) + 1) % 1 < 0.5 ? 1 : 0.3), D.gap * (D.small ? 1.25 : 1.4) * (0.6 + 0.4 * (1 - v)));
    }
    // The pom-pom at the tip, bouncing on its spring.
    const o = [0, 0, 0, NaN, 0, 0];
    put(H, o, 0, hh + 0.06, 0);
    let [px, py] = at3(B, Q, o[0]!, o[1]!, o[2]!);
    px += clamp(num(a.params.pomX, 0), -0.25, 0.25) * F.R;
    py -= clamp(num(a.params.pomY, 0), -0.25, 0.25) * F.R;
    const pr = F.R * 0.075 * Math.max(0, Math.min(1.2, a.enter));
    P.glow(px, py, pr * 2.6, pal.light, 0.4 * D.a);
    litDot(D, px, py, 1, 1, 1.4);
    for (let i = 0; i < 7; i++) {
      const an = (i / 7) * TAU + a.t * 0.8;
      litDot(D, px + Math.cos(an) * pr, py + Math.sin(an) * pr, 0.95, 1, 1.05);
    }
    // A burst of confetti as it lands.
    const age = a.age;
    if (age < 1.2 && !D.small) {
      const k = ease(0, 1.2, age);
      for (let i = 0; i < 10; i++) {
        const an = -Math.PI / 2 + (hash(i * 7.1) - 0.5) * 2.6;
        const sp = F.R * (0.5 + hash(i * 3.3) * 0.5);
        const x = px + Math.cos(an) * sp * k;
        const y = py + Math.sin(an) * sp * k + F.R * 0.9 * k * k;
        litDot({ ...D, a: D.a * (1 - k) }, x, y, 0.95, 1, 0.9);
      }
    }
  },
};

export const HATS: AccessoryDef[] = [detectiveHat, hardHat, gradCap, crown, partyHat];
