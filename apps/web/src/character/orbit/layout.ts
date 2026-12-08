/**
 * Orbit layout: which orbiters exist for `world.knowledge` (grouped into
 * stacks when there are many), and where each one wants to be. Pure: no
 * painting, no DOM. Positions are in units of VERA's body radius, relative
 * to her centre (x right, y down, z toward the viewer).
 */
import type { KnowledgeObject, MotionMode } from "../kernel/types";

/** Most orbiters on screen at once; beyond it knowledge is stacked. */
export const ORBIT_MAX = 16;

export interface OrbitItem {
  /** Stable while the grouping level holds: the knowledge id, or a stack key. */
  key: string;
  state: KnowledgeObject["state"];
  kind: KnowledgeObject["kind"];
  system: KnowledgeObject["system"];
  label: string;
  /** Every knowledge object this orbiter stands for (one unless stacked). */
  members: KnowledgeObject[];
  /** The member a click opens: a cited one with evidence first. */
  rep: KnowledgeObject;
  since: number;
  /** Tag for a merged stack ("ACCT"); otherwise derived from the label. */
  tag?: string;
  /** Distinct sources it stands for (a title stack of 15 rent-roll rows is one source). */
  sources: number;
  /** Plain-words title for the hover: what it is and how much it holds. */
  title: string;
}

/** Most docked (cited) items visible at once; the rest stack by kind, then by system. */
export const DOCK_MAX = 6;

/** A title without its period, so "General ledger detail (2026-03)" and "(2026-04)" stack together. */
export function normTitle(label: string): string {
  return label
    .replace(/\s*\((?:\d{4}(?:-\d{2}){0,2}|as of [^)]*|as reported)\)/gi, "")
    .replace(/\s+\d{4}(?:-\d{2}){0,2}$/, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function pickRep(members: KnowledgeObject[]): KnowledgeObject {
  return members.find((m) => m.state === "cited" && m.evidenceId) ?? members.find((m) => m.evidenceId) ?? members[0]!;
}

const KIND_WORD: Record<KnowledgeObject["kind"], [string, string]> = {
  document: ["DOCS", "documents"],
  ledger: ["LEDGR", "ledgers"],
  table: ["TABLE", "tables"],
  board: ["BOARD", "boards"],
  chart: ["CHART", "charts"],
};
const SYS_TAG: Record<KnowledgeObject["system"], string> = { accounting: "ACCT", tracker: "TRACK", documents: "DOCS" };
/** A source's title without its period ("General ledger detail"), keeping its words' case. */
function titleOf(k: KnowledgeObject): string {
  return k.label.replace(/\s*\((?:\d{4}(?:-\d{2}){0,2})\)/g, "").trim();
}
const SYS_WORD: Record<KnowledgeObject["system"], string> = { accounting: "Accounting", tracker: "Project tracker", documents: "Document library" };

/**
 * Group knowledge into at most `max` orbiters: one per object; past `max`,
 * same-titled objects stack ("General ledger detail" across months), then the
 * busiest state+system+kind bucket collapses into one stack, then state+system.
 */
export function groupKnowledge(knowledge: readonly KnowledgeObject[], max = ORBIT_MAX): OrbitItem[] {
  type G = { key: string; members: KnowledgeObject[]; tag?: string; label?: string; parts?: string[] };
  const byKey = (list: KnowledgeObject[], keyOf: (k: KnowledgeObject) => string): G[] => {
    const m = new Map<string, KnowledgeObject[]>();
    for (const k of list) {
      const key = keyOf(k);
      const g = m.get(key);
      if (g) g.push(k);
      else m.set(key, [k]);
    }
    return [...m].map(([key, members]) => ({ key, members }));
  };
  let groups: G[] = byKey([...knowledge], (k) => k.id);
  if (groups.length > max) groups = byKey([...knowledge], (k) => `stack:${k.state}|${k.system}|${k.kind}|${normTitle(k.label)}`);
  const bucketOf = (g: G, lvl: 2 | 3) => {
    const k = g.members[0]!;
    return lvl === 2 ? `${k.state}|${k.system}|${k.kind}` : `${k.state}|${k.system}`;
  };
  for (const lvl of [2, 3] as const) {
    while (groups.length > max) {
      const counts = new Map<string, number>();
      for (const g of groups) counts.set(bucketOf(g, lvl), (counts.get(bucketOf(g, lvl)) ?? 0) + 1);
      const [worst, n] = [...counts].sort((a, b) => b[1] - a[1])[0]!;
      if (n < 2) break;
      const take = groups.filter((g) => bucketOf(g, lvl) === worst);
      const members = take.flatMap((g) => g.members);
      const k = members[0]!;
      const parts = [...new Set(take.flatMap((g) => g.parts ?? [titleOf(g.members[0]!)]))];
      const word = lvl === 2 ? KIND_WORD[k.kind][1] : "sources";
      const merged: G = { key: `stack:${worst}`, members, tag: SYS_TAG[k.system], label: `${SYS_WORD[k.system]}: ${parts.length} ${word}`, parts };
      groups = [...groups.filter((g) => bucketOf(g, lvl) !== worst), merged];
    }
  }
  return groups.map((g) => {
    const rep = pickRep(g.members);
    const k = g.members[0]!;
    const sources = g.parts?.length ?? 1;
    const rows = g.members.length;
    const verb = k.state === "cited" ? "cited" : k.state === "reading" ? "being read" : "read";
    const title = g.parts
      ? `${g.label} · ${g.parts.slice(0, 4).join(", ")}${g.parts.length > 4 ? ", …" : ""}`
      : `${rows > 1 ? titleOf(k) : k.label}${rows > 1 ? ` · ${rows} records ${verb}` : ""}`;
    return {
      key: g.key,
      state: k.state,
      kind: k.kind,
      system: k.system,
      label: g.label ?? k.label,
      sources,
      title,
      ...(g.tag ? { tag: g.tag } : {}),
      members: g.members,
      rep,
      since: Math.min(...g.members.map((m) => m.since)),
    };
  });
}

/** Where an orbiter wants to be: an angle on a tilted ellipse (flat = 0) or a flat circle (flat = 1). */
export interface Polar {
  a: number;
  rho: number;
  /** Ellipse centre offset (down) and tilt (how far the front dips below). */
  yc: number;
  tau: number;
  flat: number;
}

export const RING = {
  reading: { rho: 1.7, yc: 0.15, tau: 0.42 },
  read: { rho: 2.3, yc: 0.05, tau: 0.3 },
  /** The cited constellation: arcs beside her, first arc this far out, then every `step` further. */
  dock: { rho: 1.9, step: 0.72, spacing: 0.74, from: -Math.PI / 2 + 0.28, to: 0.12 },
  reduced: { rho: 1.9 },
};

/** Slots of the cited constellation (side +1 = her left / the viewer's right). */
export function dockSlot(i: number, side: 1 | -1): { a: number; rho: number } {
  const D = RING.dock;
  let k = 0;
  let left = i;
  for (;;) {
    const rho = D.rho + D.step * k;
    const fit = Math.max(1, Math.floor(((D.to - D.from) * rho) / D.spacing) + 1);
    if (left < fit) {
      const a = D.from + (left * D.spacing) / rho + (k % 2 ? D.spacing / rho / 2 : 0);
      return { a: side === 1 ? a : Math.PI - a, rho };
    }
    left -= fit;
    k++;
  }
}

/**
 * The target for orbiter `i` of `n` in its state (`gi` of `N` overall, for the reduced ring).
 * Reading: close, swinging across her front (several: evenly round the inner ring).
 * Read: the slow outer ring. Cited: docked in the constellation.
 */
export function targetPolar(state: KnowledgeObject["state"], i: number, n: number, gi: number, N: number, t: number, mode: MotionMode, side: 1 | -1): Polar {
  if (mode === "reduced") return { a: -Math.PI / 2 + (Math.PI * 2 * gi) / Math.max(1, N), rho: RING.reduced.rho, yc: 0, tau: 0, flat: 1 };
  const calm = mode === "professional";
  if (state === "reading") {
    const R = RING.reading;
    // One source: held up at her side (the viewer's right, opposite the magnifier's sweep is fine), swaying gently.
    // Several: they circle her, passing below her chin in front and behind her head at the back.
    const a = n <= 1 ? -0.12 + 0.3 * Math.sin(t * (calm ? 0.32 : 0.5)) : Math.PI / 2 + t * (calm ? 0.2 : 0.32) + (Math.PI * 2 * i) / n;
    return { a, rho: R.rho, yc: R.yc, tau: R.tau, flat: 0 };
  }
  if (state === "read") {
    const R = RING.read;
    const w = (Math.PI * 2) / (calm ? 95 : 55);
    return { a: -t * w + (Math.PI * 2 * i) / Math.max(1, n) + 0.4, rho: R.rho, yc: R.yc, tau: R.tau, flat: 0 };
  }
  const d = dockSlot(i, side);
  return { a: d.a, rho: d.rho + (calm ? 0 : 0.025 * Math.sin(t * 0.9 + i * 1.7)), yc: 0, tau: 0, flat: 1 };
}

/** Polar → relative position (body radii) and depth -1 (behind) .. 1 (in front). */
export function project(p: Polar): { x: number; y: number; z: number } {
  const c = Math.cos(p.a);
  const s = Math.sin(p.a);
  const f = Math.min(1, Math.max(0, p.flat));
  const x = p.rho * c;
  let y = (p.yc + p.tau * p.rho * s) * (1 - f) + p.rho * s * f;
  const z = s * (1 - f) + f;
  // Never over her face (or much of her body): anything in front of her is nudged below her or above her head.
  const half = 1.2;
  if (z > 0 && Math.abs(x) < half && y > -1.25 && y < 1.2) {
    const k = Math.min(1, z * 3) * Math.min(1, (half - Math.abs(x)) / 0.35);
    if (y > -0.3) y = y + (1.2 - y) * k;
    else y = y + (-1.25 - y) * k;
  }
  return { x, y, z };
}

/** Is a relative point hidden behind her body (z < 0 and inside her disc)? */
export function occluded(x: number, y: number, z: number): boolean {
  return z < 0 && x * x + y * y < 1.02;
}

// ── the cited dock (px, overlay space) ─────────────────────

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const hits = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The box one docked item takes (glyph plus its tag underneath, which is wider than the glyph), centred at (x, y) on the glyph. */
export function dockBox(x: number, y: number, g: number): Box {
  return { x: x - g * 1.05, y: y - g * 0.62, w: g * 2.1, h: g * 1.68 };
}

/** Glyph size (px) of a docked item at VERA's body radius `r`: the same for every item, legible at her small home size. */
export function dockGlyph(r: number): number {
  return Math.max(20, Math.min(34, r * 0.62));
}

/**
 * A calm grid of `n` dock slots beside VERA (centres, px), nearest first:
 * clear of her body, of every obstacle (the reading column, marked
 * data-vera-obstacle) and of the viewport edge, never overlapping each other.
 * Tries `side` first, then the other; if nothing fits it ignores obstacles
 * rather than drop a cited source, unless `overlap` is false: then it
 * searches wider (above and below her too) and returns fewer slots
 * than asked when the free space runs out.
 */
export function dockLayout(n: number, o: { x: number; y: number; r: number }, side: 1 | -1, g: number, obstacles: readonly Box[], view: { x?: number; y?: number; w: number; h: number }, overlap = true): { x: number; y: number }[] {
  if (n <= 0) return [];
  // Cells hold a glyph and its tag ("ACCT 5") with clear air between neighbours.
  const cw = g * 2.45;
  const ch = g * 2.05;
  const vx = view.x ?? 0;
  const vy = view.y ?? 0;
  const her: Box = { x: o.x - o.r * 1.45, y: o.y - o.r * 1.5, w: o.r * 2.9, h: o.r * 2.95 };
  const reach = overlap ? 4 : 9;
  const pick = (s: 1 | -1, useObstacles: boolean) => {
    const out: { x: number; y: number; score: number }[] = [];
    for (let c = 0; c < (overlap ? 8 : 12); c++)
      for (let j = -reach; j <= reach; j++) {
        const x = o.x + s * (o.r * 1.45 + g * 1.25 + c * cw);
        const y = o.y - g * 0.2 + j * ch;
        const b = dockBox(x, y, g);
        if (hits(b, her)) continue;
        if (b.x < vx + 6 || b.y < vy + 6 || b.x + b.w > vx + view.w - 6 || b.y + b.h > vy + view.h - 6) continue;
        const pad: Box = { x: b.x - 14, y: b.y - 10, w: b.w + 28, h: b.h + 20 };
        if (useObstacles && obstacles.some((ob) => hits(pad, ob))) continue;
        out.push({ x, y, score: c + Math.abs(j) * 1.15 + (j > 0 ? 0.1 : 0) });
      }
    return out.sort((a, b) => a.score - b.score);
  };
  let slots = pick(side, true);
  if (slots.length < n) slots = [...slots, ...pick(side === 1 ? -1 : 1, true)];
  if (slots.length < n && overlap) slots = [...slots, ...pick(side, false).filter((p) => !slots.some((q) => q.x === p.x && q.y === p.y))];
  // Nearest n, then in reading order (row, then outward) so the dock fills tidily.
  return slots
    .slice(0, n)
    .sort((a, b) => a.y - b.y || Math.abs(a.x - o.x) - Math.abs(b.x - o.x))
    .map(({ x, y }) => ({ x, y }));
}
