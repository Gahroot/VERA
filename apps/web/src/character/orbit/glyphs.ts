/**
 * Knowledge objects in VERA's LED-dot language: a document page (folded
 * corner, text lines, a signature seal), a ledger (columns of digit dots), a
 * board (kanban columns), a table and a chart. Plus a 3×5 dot font for short
 * tags and counts. Everything goes through `PewPainter`; gold only.
 */
import type { KnowledgeObject } from "../kernel/types";
import type { PewPainter, PewPalette, RGB } from "../engine";

export interface Glyph {
  P: PewPainter;
  pal: PewPalette;
  cx: number;
  cy: number;
  /** Box size in px. */
  w: number;
  h: number;
  /** Horizontal squeeze (a slow turn), 0..1. */
  kx: number;
  /** Overall alpha 0..1. */
  a: number;
  /** Brightness of the object's lit dots 0..1. */
  on: number;
  /** A reading sweep: the row (−0.5..0.5) being read, or null. */
  scan: number | null;
  /** Dot radius, px. */
  dr: number;
  /** Bright dots glow (off for small / dim objects). */
  glow: boolean;
  /** False where a dot is hidden behind VERA. */
  mask: (x: number, y: number) => boolean;
}

const C: RGB = [0, 0, 0];

/** One LED: unlit dark gold → gold → pale gold. */
export function led(G: Glyph, x: number, y: number, on: number, rMul = 1): void {
  if (!G.mask(x, y)) return;
  const pal = G.pal;
  const o = Math.max(0, Math.min(1, on));
  if (o > 0.92) {
    C[0] = pal.light[0];
    C[1] = pal.light[1];
    C[2] = pal.light[2];
  } else {
    C[0] = pal.off[0] + (pal.base[0] - pal.off[0]) * o;
    C[1] = pal.off[1] + (pal.base[1] - pal.off[1]) * o;
    C[2] = pal.off[2] + (pal.base[2] - pal.off[2]) * o;
  }
  G.P.dot(x, y, G.dr * (0.75 + 0.35 * o) * rMul, C, G.a * (0.6 + 0.4 * o));
  if (G.glow && o > 0.7) G.P.glow(x, y, G.dr * 3.2 * rMul, pal.base, G.a * o * 0.32);
}

const X = (G: Glyph, u: number) => G.cx + u * G.w * G.kx;
const Y = (G: Glyph, v: number) => G.cy + v * G.h;

/** Scan highlight for a row at `v`. */
function lit(G: Glyph, v: number, base: number): number {
  const s = G.scan === null ? 0 : Math.max(0, 1 - Math.abs(v - G.scan) / 0.11);
  return Math.min(1, base * G.on + s * 0.75);
}

/** Dots along a polyline in unit coords, about `gap` px apart. */
function trace(G: Glyph, uv: number[], gap: number, on: number): void {
  let carry = 0;
  for (let i = 0; i + 3 < uv.length; i += 2) {
    const x0 = X(G, uv[i]!);
    const y0 = Y(G, uv[i + 1]!);
    const dx = X(G, uv[i + 2]!) - x0;
    const dy = Y(G, uv[i + 3]!) - y0;
    const len = Math.hypot(dx, dy);
    let d = carry;
    while (d < len) {
      led(G, x0 + (dx * d) / len, y0 + (dy * d) / len, on);
      d += gap;
    }
    carry = d - len;
  }
}

/** A row of `n` dots from u0, `step` (unit) apart. */
function row(G: Glyph, u0: number, v: number, n: number, step: number, on: number): void {
  for (let i = 0; i < n; i++) led(G, X(G, u0 + i * step), Y(G, v), on);
}

/** Signed, unsigned or unknown, from the object's own words. */
export function signature(label: string): "signed" | "unsigned" | null {
  if (/\b(unsigned|unexecuted|not executed|none executed|draft)\b/i.test(label)) return "unsigned";
  if (/\b(signed|executed)\b/i.test(label) || /\b(agreement|amendment|guaranty|lease)\b/i.test(label)) return "signed";
  return null;
}

function document(G: Glyph, label: string): void {
  const gap = G.h / 9.5;
  trace(G, [-0.5, -0.5, 0.2, -0.5, 0.5, -0.2, 0.5, 0.5, -0.5, 0.5, -0.5, -0.5], gap, 0.75 * G.on);
  trace(G, [0.2, -0.5, 0.2, -0.2, 0.5, -0.2], gap, 0.6 * G.on);
  const lines: [number, number][] = [[-0.27, 0.08], [-0.12, 0.32], [0.03, 0.32], [0.18, 0.22], [0.33, -0.02]];
  const step = (gap * 0.85) / G.w;
  for (const [v, end] of lines) {
    const n = Math.max(1, Math.floor((end + 0.32) / step) + 1);
    row(G, -0.32, v, n, step, lit(G, v, 0.55));
  }
  const sig = signature(label);
  if (sig === "signed") {
    led(G, X(G, 0.27), Y(G, 0.32), G.on, 2.1);
    if (G.glow) G.P.glow(X(G, 0.27), Y(G, 0.32), G.dr * 5, G.pal.base, G.a * 0.35 * G.on);
  } else if (sig === "unsigned") {
    // A hollow seal: nobody has signed it.
    const r = G.h * 0.075;
    for (let i = 0; i < 7; i++) {
      const t = (i / 7) * Math.PI * 2;
      led(G, X(G, 0.27) + Math.cos(t) * r, Y(G, 0.31) + Math.sin(t) * r, 0.5 * G.on, 0.7);
    }
  }
}

function ledger(G: Glyph, seed: number): void {
  const gap = G.h / 9.5;
  trace(G, [-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5, -0.5, -0.5], gap, 0.65 * G.on);
  const step = (gap * 0.8) / G.w;
  row(G, -0.36, -0.36, Math.floor(0.72 / step) + 1, step, lit(G, -0.36, 0.85));
  trace(G, [-0.13, -0.27, -0.13, 0.42], gap * 1.2, 0.22 * G.on);
  for (let k = 0; k < 6; k++) {
    const v = -0.24 + k * 0.115;
    const total = k === 5;
    const on = lit(G, v, total ? 0.95 : 0.65);
    row(G, -0.37, v, total ? 0 : 2, step, on * 0.7);
    // Digits right-aligned in the amount column.
    const digits = total ? 5 : 2 + Math.floor(hash01(seed + k * 3.7) * 3);
    row(G, 0.37 - (digits - 1) * step, v, digits, step, on);
  }
  trace(G, [0.0, 0.29, 0.4, 0.29], gap * 0.9, 0.45 * G.on);
}

function table(G: Glyph): void {
  const gap = G.h / 9.5;
  trace(G, [-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5, -0.5, -0.5], gap, 0.65 * G.on);
  const cols = [-0.32, -0.1, 0.12, 0.33];
  const step = (gap * 0.7) / G.w;
  for (const u of cols) row(G, u - step / 2, -0.34, 2, step, lit(G, -0.34, 0.9));
  trace(G, [-0.42, -0.24, 0.42, -0.24], gap * 0.9, 0.3 * G.on);
  for (let k = 0; k < 5; k++) {
    const v = -0.12 + k * 0.125;
    for (const u of cols) row(G, u - step / 2, v, 2, step, lit(G, v, 0.6));
  }
}

function board(G: Glyph): void {
  const cards = [3, 2, 1];
  const step = (G.h / 11) / G.w;
  for (let c = 0; c < 3; c++) {
    const u = -0.33 + c * 0.33;
    row(G, u - step, -0.4, 3, step, 0.95 * G.on);
    for (let k = 0; k < cards[c]!; k++) {
      const v = -0.2 + k * 0.24;
      const on = lit(G, v, 0.7);
      row(G, u - step, v, 3, step, on);
      row(G, u - step, v + 0.09, 3, step, on * 0.6);
    }
  }
  const gap = G.h / 8;
  trace(G, [-0.16, -0.3, -0.16, 0.45], gap, 0.18 * G.on);
  trace(G, [0.17, -0.3, 0.17, 0.45], gap, 0.18 * G.on);
}

function chart(G: Glyph): void {
  const gap = G.h / 10;
  trace(G, [-0.45, -0.45, -0.45, 0.42, 0.48, 0.42], gap, 0.45 * G.on);
  const bars = [0.32, 0.55, 0.42, 0.74];
  const pts: number[] = [];
  for (let i = 0; i < bars.length; i++) {
    const u = -0.25 + i * 0.22;
    const top = 0.42 - bars[i]!;
    for (let v = 0.32; v >= top; v -= gap / G.h) led(G, X(G, u), Y(G, v), lit(G, v, 0.55));
    pts.push(u, top - 0.08);
  }
  trace(G, pts, gap * 0.8, 0.95 * G.on);
}

function hash01(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/** Box proportions per kind (× the orbiter size). */
export const GLYPH_BOX: Record<KnowledgeObject["kind"], { w: number; h: number }> = {
  document: { w: 0.78, h: 1 },
  ledger: { w: 0.82, h: 1 },
  table: { w: 0.9, h: 0.9 },
  board: { w: 1.05, h: 0.85 },
  chart: { w: 0.95, h: 0.85 },
};

export function paintGlyph(G: Glyph, kind: KnowledgeObject["kind"], label: string, seed: number): void {
  if (kind === "document") document(G, label);
  else if (kind === "ledger") ledger(G, seed);
  else if (kind === "table") table(G);
  else if (kind === "board") board(G);
  else chart(G);
}

/** Two faint offset outlines behind a stack. */
export function stackShadow(G: Glyph, depth: number): void {
  const gap = G.h / 8;
  for (let k = depth; k >= 1; k--) {
    const H = { ...G, cx: G.cx + k * G.w * 0.09, cy: G.cy - k * G.h * 0.08, on: G.on * (0.35 - k * 0.08) };
    trace(H, [-0.5, -0.5, 0.5, -0.5, 0.5, 0.5], gap, H.on);
  }
}

/** A gold seal: cited by the answer. `p` 0..1 stamps it in (big and bright, settling). */
export function citedSeal(G: Glyph, x: number, y: number, p: number): void {
  if (p <= 0.01) return;
  const k = 1 + (1 - p) * 1.4;
  const r = G.h * 0.13 * k;
  const a = G.a * Math.min(1, p * 1.6);
  const S = { ...G, a };
  G.P.glow(x, y, r * 2.2, G.pal.base, a * (0.35 + (1 - p) * 0.5));
  for (let i = 0; i < 8; i++) {
    const t = (i / 8) * Math.PI * 2 + 0.2;
    led(S, x + Math.cos(t) * r, y + Math.sin(t) * r, 0.85, 0.75);
  }
  led(S, x, y, 1, 1.9);
}

// ── a 3×5 dot font for tags and counts ──────────────────────

const FONT: Record<string, string> = {
  A: "010101111101101", B: "110101110101110", C: "011100100100011", D: "110101101101110", E: "111100110100111",
  F: "111100110100100", G: "011100101101011", H: "101101111101101", I: "111010010010111", J: "001001001101010",
  K: "101101110101101", L: "100100100100111", M: "101111111101101", N: "110101101101101", O: "010101101101010",
  P: "110101110100100", Q: "010101101110011", R: "110101110101101", S: "011100010001110", T: "111010010010010",
  U: "101101101101111", V: "101101101101010", W: "101101111111101", X: "101101010101101", Y: "101101010010010",
  Z: "111001010100111",
  "0": "111101101101111", "1": "010110010010111", "2": "111001111100111", "3": "111001111001111", "4": "101101111001001",
  "5": "111100111001111", "6": "111100111101111", "7": "111001001001001", "8": "111101111101111", "9": "111101111001111",
  "+": "000010111010000",
};

/** Width of `text` in px at dot pitch `pitch`. */
export function textWidth(text: string, pitch: number): number {
  return text.length ? (text.length * 4 - 1) * pitch : 0;
}

/** Draw `text` (A–Z, 0–9, space) in LED dots, centred on x, top at y. */
export function dotText(G: Glyph, text: string, x: number, y: number, pitch: number, on: number): void {
  const T = { ...G, dr: pitch * 0.36, glow: false };
  let x0 = x - textWidth(text, pitch) / 2;
  for (const ch of text.toUpperCase()) {
    const g = FONT[ch];
    if (g)
      for (let r = 0; r < 5; r++)
        for (let c = 0; c < 3; c++) if (g[r * 3 + c] === "1") led(T, x0 + c * pitch, y + r * pitch, on);
    x0 += pitch * 4;
  }
}

const TAGS: [RegExp, string][] = [
  [/compar/i, "CHECK"],
  [/rent roll/i, "RENT"],
  [/aging|receivable/i, "AR"],
  [/loan master/i, "LOANS"],
  [/extension/i, "EXT"],
  [/loan agreement/i, "LOAN"],
  [/guarant/i, "GTY"],
  [/amendment/i, "AMEND"],
  [/certificate/i, "CERT"],
  [/income statement|trailing 12/i, "INC"],
  [/balance sheet/i, "BS"],
  [/notes payable/i, "NOTES"],
  [/general ledger|gl detail/i, "GL"],
  [/property register/i, "PROP"],
  [/lease/i, "LEASE"],
  [/budget|forecast/i, "BUDGT"],
];

/** A short tag for an object (≤ 5 letters): "RENT", "GL", "LOAN"… */
export function shortTag(label: string, system: KnowledgeObject["system"]): string {
  for (const [re, tag] of TAGS) if (re.test(label)) return tag;
  return system === "accounting" ? "ACCT" : system === "documents" ? "DOCS" : "BOARD";
}
