/**
 * Personality's own little effects, as AccessoryDefs in the accessories
 * library's LED-dot kit: coffee cup, desk lamp, hum dots, music notes, snow.
 * The library (accessories/index.ts) doesn't have these; the kernel can
 * register PERSONALITY_FX next to ACCESSORIES. All playful except coffee/lamp
 * (and those are only used in full/reduced by the behaviours anyway).
 */
import type { AccessoryDef } from "../kernel/types";
import { TAU, dotLine, dots, hash, litDot } from "../accessories/kit";

const frac = (x: number) => x - Math.floor(x);

const coffee: AccessoryDef = {
  id: "coffee",
  label: "Morning coffee",
  slot: "hand",
  playful: false,
  contexts: ["morning, idle"],
  paint(F, a, pal, P) {
    const D = dots(F, a, pal, P);
    const sip = typeof a.params.sip === "number" ? a.params.sip : 0;
    const c = F.view(-1.05 + 0.35 * sip, -0.55 + 0.35 * sip, 0.6);
    const s = Math.max(0, Math.min(1.2, a.enter));
    const W = F.R * 0.42 * s;
    const H = F.R * 0.46 * s;
    const x0 = c.sx - W / 2;
    const y0 = c.sy - H / 2;
    dotLine(D, [x0, y0, x0 + W * 0.06, y0 + H, x0 + W * 0.94, y0 + H, x0 + W, y0], D.gap, 0.7);
    dotLine(D, [x0, y0, x0 + W, y0], D.gap, 0.95);
    const hx = x0 + W;
    const hy = y0 + H * 0.45;
    const hp: number[] = [];
    for (let i = 0; i <= 8; i++) {
      const q = -Math.PI / 2 + (i / 8) * Math.PI;
      hp.push(hx + Math.cos(q) * W * 0.24, hy + Math.sin(q) * H * 0.2);
    }
    dotLine(D, hp, D.gap, 0.55);
    // Steam: three rising wisps of dots.
    for (let k = 0; k < 3; k++)
      for (let j = 0; j < 4; j++) {
        const ph = frac(a.t * 0.45 + j / 4 + k * 0.33);
        litDot(D, c.sx + (k - 1) * W * 0.25 + Math.sin(ph * 6 + k) * W * 0.08, y0 - ph * H * 0.9, 0.7 * (1 - ph) * s);
      }
  },
};

const deskLamp: AccessoryDef = {
  id: "desk-lamp",
  label: "Desk lamp",
  slot: "ground",
  playful: false,
  contexts: ["evening, idle"],
  paint(F, a, pal, P) {
    const D = dots(F, a, pal, P);
    const g = F.S * 0.86;
    const bx = F.cx + F.R * 1.55;
    const s = Math.max(0, Math.min(1.2, a.enter));
    const top = g - F.R * 1.5 * s;
    dotLine(D, [bx - F.R * 0.25, g, bx + F.R * 0.25, g], D.gap, 0.6);
    dotLine(D, [bx, g, bx, top + F.R * 0.2, bx - F.R * 0.35, top], D.gap, 0.5);
    // The shade, then a soft pool of light down toward her.
    const sx = bx - F.R * 0.35;
    dotLine(D, [sx - F.R * 0.28, top + F.R * 0.22, sx, top - F.R * 0.05, sx + F.R * 0.18, top + F.R * 0.22], D.gap, 0.85);
    const flick = 0.92 + 0.08 * Math.sin(a.t * 1.3);
    P.glow(sx - F.R * 0.05, top + F.R * 0.3, F.R * 0.35, pal.light, 0.45 * D.a * flick);
    P.glow(F.cx + F.R * 0.5, F.cy - F.R * 0.2, F.R * 1.1, pal.base, 0.1 * D.a * flick);
  },
};

const humDots: AccessoryDef = {
  id: "hum-dots",
  label: "Humming",
  slot: "orbit",
  playful: true,
  contexts: ["idle"],
  paint(F, a, pal, P) {
    const D = dots(F, a, pal, P);
    for (let i = 0; i < 6; i++) {
      const ph = frac(a.t * 0.35 + i / 6);
      const x = F.cx + F.R * (0.75 + ph * 0.7) + Math.sin(ph * 9 + i) * F.R * 0.08;
      const y = F.cy - F.R * (0.1 + ph * 0.9);
      litDot(D, x, y, Math.sin(ph * Math.PI) * 0.9, 1, 0.9 + 0.5 * hash(i));
    }
  },
};

const musicNotes: AccessoryDef = {
  id: "music-notes",
  label: "Music notes",
  slot: "orbit",
  playful: true,
  contexts: ["easter egg: vera dance"],
  paint(F, a, pal, P) {
    const D = dots(F, a, pal, P);
    for (let i = 0; i < 4; i++) {
      const ph = frac(a.t * 0.3 + i / 4);
      const side = i % 2 ? 1 : -1;
      const x = F.cx + side * F.R * (1 + ph * 0.5);
      const y = F.cy - F.R * (0.2 + ph * 1.1);
      const on = Math.sin(ph * Math.PI);
      const h = F.R * 0.22;
      litDot(D, x, y, on, 1, 1.8);
      dotLine(D, [x + D.r * 1.6, y, x + D.r * 1.6, y - h, x + D.r * 1.6 + h * 0.45, y - h * 0.7], D.gap * 0.8, on * 0.8);
    }
  },
};

const snow: AccessoryDef = {
  id: "snow",
  label: "First snow",
  slot: "orbit",
  playful: true,
  contexts: ["easter egg: first snow (December)"],
  paint(F, a, pal, P) {
    const D = dots(F, a, pal, P);
    const n = 14;
    for (let i = 0; i < n; i++) {
      const sp = 0.12 + 0.08 * hash(i * 3.1);
      const ph = frac(a.age * sp + hash(i * 7.7));
      const x = F.cx + (hash(i * 1.3) - 0.5) * F.R * 3 + Math.sin(a.age * 1.3 + i) * F.R * 0.12;
      let y = F.cy - F.R * 1.8 + ph * F.R * 3.2;
      // Some settle on her head.
      const dx = (x - F.cx) / F.R;
      const crown = F.cy - F.R * Math.sqrt(Math.max(0, 1 - dx * dx)) * 1.02;
      if (Math.abs(dx) < 0.85 && y > crown && i % 3 === 0) y = crown;
      else if (Math.abs(dx) < 0.95 && y > crown && y < F.cy + F.R) continue;
      const tw = 0.6 + 0.4 * Math.sin(a.t * 3 + i);
      litDot(D, x, y, tw * (y === crown ? 1 : 0.85), 1, 1.1);
      if (i % 4 === 0) {
        for (let k = 0; k < 4; k++) {
          const q = (k / 4) * TAU;
          litDot(D, x + Math.cos(q) * D.r * 2.2, y + Math.sin(q) * D.r * 2.2, tw * 0.4, 1, 0.6);
        }
      }
    }
  },
};

export const PERSONALITY_FX: AccessoryDef[] = [coffee, deskLamp, humDots, musicNotes, snow];
