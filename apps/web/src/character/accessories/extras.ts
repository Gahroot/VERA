/**
 * VERA's own analyst kit: a clipboard with a checklist that ticks as real
 * work completes, a ledger whose pages flip, a stopwatch, and a key that
 * turns to unlock.
 */
import { clamp } from "../engineBody";
import type { AccessoryDef } from "../kernel/types";
import { heldLag } from "./classic";
import { TAU, TONE, dots, ease, litDot, num, toneDot } from "./kit";
import { anchor, arc, ldot, lfill, lline, local, lp } from "./props";

// ───────────── clipboard ─────────────

export const clipboard: AccessoryDef = {
  id: "clipboard",
  label: "Clipboard checklist",
  slot: "hand",
  playful: false,
  contexts: ["task checklist", "steps completing", "audit trail"],
  update: heldLag,
  paint(F, a, pal, P) {
    const D = dots(F, a, pal, P);
    const c = anchor(F, a, -0.98, -0.42, 0.7);
    const L = local(c.x, c.y, F.R * 0.44 * c.f, -0.08 + Math.sin(a.t * 1.2) * 0.03, a.enter, 0, 1);
    const board = [-0.75, -1, 0.75, -1, 0.75, 1, -0.75, 1, -0.75, -1];
    lfill(D, L, board, 0.94);
    lline(D, L, board, 0.5);
    // The clip.
    lline(D, L, [-0.3, -1.08, 0.3, -1.08], 0.85, D.gap * 0.9, 1.2);
    lline(D, L, arc(0, -1.08, 0.16, 0.14, Math.PI, TAU, 6), 0.8, D.gap * 0.9);
    // Rows: a box, a line of text dots. Done rows tick (params.done / params.total from real steps; the lab cycles).
    const total = clamp(Math.round(num(a.params.total, 3)), 1, D.small ? 3 : 4);
    const done = clamp(num(a.params.done, (a.age * 0.7) % (total + 1.5)), 0, total);
    const rows = D.small ? Math.min(3, total) : total;
    for (let r = 0; r < rows; r++) {
      const y = -0.55 + (r * 1.3) / Math.max(1, rows - 1);
      const box = [-0.62, y - 0.17, -0.3, y - 0.17, -0.3, y + 0.17, -0.62, y + 0.17, -0.62, y - 0.17];
      const k = clamp(done - r, 0, 1);
      const all = done >= total;
      if (!D.small) lline(D, L, box, 0.4, D.gap * 1.05, 0.75);
      if (k > 0) {
        // The tick draws itself in.
        const k1 = Math.min(1, k / 0.35);
        const k2 = clamp((k - 0.35) / 0.65, 0, 1);
        const pts = [-0.62, y - 0.02, -0.62 + 0.14 * k1, y - 0.02 + 0.16 * k1];
        if (k2 > 0) pts.push(-0.48 + 0.3 * k2, y + 0.14 - 0.36 * k2);
        const scr: number[] = [];
        for (let i = 0; i < pts.length; i += 2) scr.push(...lp(L, pts[i]!, pts[i + 1]!));
        let carry = 0;
        for (let i = 0; i + 3 < scr.length; i += 2) {
          const len = Math.hypot(scr[i + 2]! - scr[i]!, scr[i + 3]! - scr[i + 1]!);
          let d = carry;
          for (; d < len; d += D.gap * 0.95) {
            const px = scr[i]! + ((scr[i + 2]! - scr[i]!) * d) / Math.max(1e-6, len);
            const py = scr[i + 1]! + ((scr[i + 3]! - scr[i + 1]!) * d) / Math.max(1e-6, len);
            if (all) toneDot(D, px, py, TONE.good, 0.9);
            else litDot(D, px, py, 0.95);
          }
          carry = d - len;
        }
      }
      if (!D.small) lline(D, L, [-0.15, y, 0.55 - (r % 2) * 0.2, y], k >= 1 ? 0.55 : 0.25, D.gap * 1.15, 0.8);
      else lline(D, L, [-0.15, y, 0.5, y], k >= 1 ? 0.6 : 0.25, D.gap * 1.2, 0.8);
    }
  },
};

// ───────────── ledger ─────────────

export const ledger: AccessoryDef = {
  id: "ledger",
  label: "Ledger book",
  slot: "hand",
  playful: false,
  contexts: ["general ledger", "gl_detail", "reconcile_rent_roll_to_gl", "reading accounts"],
  update: heldLag,
  paint(F, a, pal, P) {
    const D = dots(F, a, pal, P);
    const c = anchor(F, a, -0.95, -0.5, 0.75);
    const L = local(c.x, c.y, F.R * 0.34 * c.f, 0.06 + Math.sin(a.t * 0.8) * 0.03, a.enter, 0, 0.6);
    // An open book: two pages sagging toward the spine.
    const left = [0, -0.62, ...arc(-0.5, -0.62, 0.5, 0.14, 0, -Math.PI, 8).slice(2), -1, 0.72, ...arc(-0.5, 0.72, 0.5, 0.14, -Math.PI, 0, 8).slice(2)];
    const right = left.map((v, i) => (i % 2 ? v : -v));
    lfill(D, L, [...left, ...right], 0.94);
    lline(D, L, left, 0.55);
    lline(D, L, right, 0.55);
    lline(D, L, [0, -0.62, 0, 0.72], 0.95, D.gap * 0.9, 1.15);
    // Ruled rows: dots of figures, right-aligned columns.
    const rows = D.small ? 2 : 5;
    for (let side = -1; side <= 1; side += 2)
      for (let r = 0; r < rows; r++) {
        const y = -0.32 + (r * 0.75) / Math.max(1, rows - 1);
        const w = 0.35 + ((r * 7 + (side + 1) * 3) % 5) * 0.08;
        lline(D, L, [side * 0.92, y, side * (0.92 - w), y], r === rows - 1 ? 0.85 : 0.35, D.gap * 1.2, 0.75);
      }
    // A page flipping right to left every few seconds.
    const cyc = (a.age % 2.6) / 1.1;
    if (cyc < 1) {
      const k = ease(0, 1, cyc);
      const ang = k * Math.PI;
      const x = Math.cos(ang) * 1.1;
      const lift = Math.sin(ang) * 0.28;
      const edge = [x, -0.55 - lift, x, 0.55 - lift];
      lfill(D, L, [0, -0.6, ...edge, 0, 0.6], 0.96);
      lline(D, L, [0, -0.6, ...edge, 0, 0.6], 0.8, D.gap);
      lline(D, L, edge, 1, D.gap * 0.9, 1.05);
    }
  },
};

// ───────────── stopwatch ─────────────

export const stopwatch: AccessoryDef = {
  id: "stopwatch",
  label: "Stopwatch",
  slot: "hand",
  playful: false,
  contexts: ["timing", "latency", "deadline", "debt maturities"],
  update: heldLag,
  paint(F, a, pal, P) {
    const D = dots(F, a, pal, P);
    const c = anchor(F, a, 0.98, -0.45, 0.7);
    const press = Math.max(0, 1 - a.age * 4);
    const L = local(c.x, c.y, F.R * 0.3 * c.f, 0.12, a.enter);
    lfill(D, L, arc(0, 0, 1.02, 1.02, 0, TAU, 28), 0.94);
    lline(D, L, arc(0, 0, 1, 1, 0, TAU, 36), 0.85);
    // Crown and button.
    lline(D, L, [0, -1.02, 0, -1.25 + press * 0.08], 0.75, D.gap * 0.8, 1.2);
    ldot(D, L, 0, -1.32 + press * 0.08, 1, 1.5);
    ldot(D, L, 0.72, -0.85, 0.6, 1.1);
    // Ticks: 12, the quarters bright.
    for (let i = 0; i < 12; i++) {
      const an = (i / 12) * TAU;
      ldot(D, L, Math.sin(an) * 0.78, -Math.cos(an) * 0.78, i % 3 ? 0.3 : 0.85, i % 3 ? 0.75 : 1);
    }
    // The seconds hand: elapsed (params.seconds from the real clock) or her age; one turn a minute, ticking.
    const sec = num(a.params.seconds, a.age * 6);
    const an = (Math.floor(sec * 4) / 4 / 60) * TAU;
    lline(D, L, [0, 0, Math.sin(an) * 0.68, -Math.cos(an) * 0.68], 1, D.gap * 0.9);
    // The elapsed arc lights up the rim behind the hand.
    if (!D.small) lline(D, L, arc(0, 0, 0.9, 0.9, -Math.PI / 2, -Math.PI / 2 + an, Math.max(2, Math.round(an * 6))), 0.45, D.gap * 1.1, 0.7);
    ldot(D, L, 0, 0, 1, 1.3);
  },
};

// ───────────── key ─────────────

export const key: AccessoryDef = {
  id: "key",
  label: "Key",
  slot: "hand",
  playful: false,
  contexts: ["unlock", "access granted", "permission", "source connected"],
  update: heldLag,
  paint(F, a, pal, P) {
    const D = dots(F, a, pal, P);
    const c = anchor(F, a, 0.98, -0.42, 0.7);
    // It turns a quarter in the lock after it arrives, then glints.
    const turn = ease(0.5, 0.9, a.age);
    const L = local(c.x, c.y, F.R * 0.32 * c.f, -0.7 + Math.sin(a.t * 1.1) * 0.04, a.enter, -0.6, 0);
    const wx = 1 - 0.5 * Math.sin(turn * Math.PI);
    // Bow: a ring (seen edge-on as it turns), shaft, teeth.
    lfill(D, L, arc(-0.6, 0, 0.42 * wx, 0.42, 0, TAU, 20), 0.94);
    lline(D, L, arc(-0.6, 0, 0.42 * wx, 0.42, 0, TAU, 28), 0.95, D.gap, 1.1);
    if (!D.small) lline(D, L, arc(-0.6, 0, 0.16 * wx, 0.16, 0, TAU, 10), 0.4, D.gap);
    lline(D, L, [-0.18, 0, 1.05, 0], 0.85, D.gap * 0.95, 1.1);
    const teeth = [0.6, 0, 0.6, 0.26 * wx, 0.78, 0.26 * wx, 0.78, 0.14 * wx, 0.92, 0.14 * wx, 0.92, 0.3 * wx, 1.05, 0.3 * wx, 1.05, 0];
    lline(D, L, teeth, 0.75, D.gap * 0.95);
    const glint = Math.exp(-Math.max(0, a.age - 0.9) * 2.5) * (a.age > 0.85 ? 1 : 0) + 0.25 * (0.5 + 0.5 * Math.sin(a.t * 2));
    const [gx, gy] = lp(L, -0.6, -0.42);
    P.glow(gx, gy, D.r * 6, pal.light, D.a * 0.5 * glint);
    litDot(D, gx, gy, 1, 1, 1 + glint * 0.5);
  },
};

export const EXTRAS: AccessoryDef[] = [clipboard, ledger, stopwatch, key];
