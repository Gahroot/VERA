/**
 * Knowledge visualisation: while VERA investigates, the sources she is
 * ACTUALLY reading orbit her as small LED-dot objects, one per
 * `world.knowledge` item (stacked by title, kind or system past 16).
 *
 *   reading → close and bright on the inner ring, a dotted reading beam from her eye, her gaze on it
 *   read    → drifts to the slow outer ring, dimmed
 *   cited   → docks in a constellation beside her with a gold seal; `hit()` returns it for the evidence drawer
 *
 * State comes only from the world (real steps and the result). The kernel calls
 * `sync` on world changes, `advance` every frame, `paint` after VERA's body
 * (or `paint(…, "back")` before and `"front"` after), and `hit` on pointer events.
 */
import type { Behavior, BehaviorContext, BehaviorTrigger, KnowledgeObject, MotionMode, PewPainter, PoseRequest, WorldState } from "../kernel/types";
import { PRIORITY } from "../kernel/types";
import { VERA_PEW } from "../veraLife";
import { GLYPH_BOX, citedSeal, dotText, paintGlyph, shortTag, stackShadow, type Glyph } from "./glyphs";
import { DOCK_MAX, ORBIT_MAX, dockBox, dockGlyph, dockLayout, groupKnowledge, occluded, project, targetPolar, type Box, type OrbitItem, type Polar } from "./layout";

export { DOCK_MAX, dockLayout, groupKnowledge, normTitle, ORBIT_MAX, type Box, type OrbitItem } from "./layout";
export { shortTag, signature } from "./glyphs";

/** Orbiter size (box height) in body radii. */
const SIZE = 0.5;

interface Orbiter {
  key: string;
  item: OrbitItem;
  /** Index within its state, count of its state; index overall, count overall. */
  i: number;
  n: number;
  gi: number;
  N: number;
  pol: Polar;
  vel: Polar;
  alpha: number;
  on: number;
  scale: number;
  gone: boolean;
  /** When (orbit clock) its current state began, for the seal's stamp. */
  stateAt: number;
  seed: number;
  /** Last computed relative position. */
  x: number;
  y: number;
  z: number;
}

/** What `layout()` reports per orbiter (tests, the lab, a11y). */
export interface OrbiterView {
  key: string;
  state: KnowledgeObject["state"];
  kind: KnowledgeObject["kind"];
  label: string;
  /** Hover title. */
  title: string;
  /** Records it holds, and distinct sources (stacks). */
  count: number;
  sources: number;
  rep: KnowledgeObject;
  /** Glyph height, px. */
  size: number;
  /** Relative position (body radii) and depth. */
  x: number;
  y: number;
  z: number;
  alpha: number;
  tag: string;
}

function hashKey(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10000) / 10000;
}

function wrapPi(a: number): number {
  return a - Math.PI * 2 * Math.round(a / (Math.PI * 2));
}

function smooth(e0: number, e1: number, x: number): number {
  const k = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return k * k * (3 - 2 * k);
}

/** Critically damped step of `x` (with velocity `v`) toward `to`. */
function ease(o: Polar, v: Polar, k: keyof Polar, to: number, w: number, dt: number): void {
  const x = o[k] - to;
  const e = Math.exp(-w * dt);
  const tmp = (v[k] + w * x) * dt;
  o[k] = to + (x + tmp) * e;
  v[k] = (v[k] - w * tmp) * e;
}

let active: Orbit | null = null;

const MAX_ITEMS = ORBIT_MAX;

export class Orbit {
  /** Which side the cited dock prefers: +1 the viewer's right, -1 left. */
  side: 1 | -1;
  private orbs = new Map<string, Orbiter>();
  private mode: MotionMode = "full";
  private clock = 0;
  private origin: { x: number; y: number; r: number } | null = null;
  private hover: { key: string; until: number } | null = null;
  /** Content VERA must not cover (overlay px). Read from [data-vera-obstacle] unless set explicitly. */
  private obstacles: Box[] = [];
  private fixedObstacles = false;
  private obstaclesAt = -1;
  private view: { x?: number; y?: number; w: number; h: number } = { w: 1920, h: 1080 };
  /** The overlay's bounds, when the host says (else the viewport). */
  private space: { x: number; y: number; w: number; h: number } | null = null;
  /** Dock targets (px) per cited key, and what they were computed for. */
  private dock = new Map<string, { x: number; y: number }>();
  private dockSig = "";
  private tip: HTMLDivElement | null = null;
  private resultShown = false;
  /** Some cited sources found no free dock slot (they're hidden until one frees up). */
  private dockFull = false;

  constructor(opts: { side?: 1 | -1 } = {}) {
    this.side = opts.side ?? 1;
    active = this;
  }

  /** Set the content to keep clear of (overlay px); null goes back to reading [data-vera-obstacle] from the page. */
  setObstacles(boxes: Box[] | null, view?: { x?: number; y?: number; w: number; h: number }): void {
    this.fixedObstacles = boxes !== null;
    this.obstacles = boxes ?? [];
    if (view) this.view = view;
    this.dockSig = "";
  }

  private readObstacles(t: number): void {
    if (this.fixedObstacles || typeof document === "undefined" || typeof window === "undefined") return;
    // Wall time, not the animation clock: a still (reduced) VERA's clock doesn't advance, but the page does.
    const now = typeof performance !== "undefined" ? performance.now() / 1000 : t;
    if (this.obstaclesAt >= 0 && now - this.obstaclesAt < 0.15 && now >= this.obstaclesAt) return;
    this.obstaclesAt = now;
    this.view = this.space ?? { w: window.innerWidth, h: window.innerHeight };
    const O = this.origin;
    const out: Box[] = [];
    // Marked content, plus page navigation (the conversation rail): the dock never covers either.
    const me = document.querySelector("[data-vera-self]");
    document.querySelectorAll("[data-vera-obstacle], nav, aside").forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      // A region that holds VERA herself isn't something to keep clear of .
      if (me ? el.contains(me) : O && O.x >= r.left && O.x <= r.right && O.y >= r.top && O.y <= r.bottom) return;
      out.push({ x: r.left, y: r.top, w: r.width, h: r.height });
    });
    this.obstacles = out;
  }

  /** The overlay's bounds (client px): the dock stays inside them. */
  setSpace(w: number, h: number, x = 0, y = 0): void {
    const s = this.space;
    if (s && s.x === x && s.y === y && s.w === w && s.h === h) return;
    this.space = { x, y, w, h };
    if (!this.fixedObstacles) this.view = this.space;
  }

  /** Reconcile orbiters with `world.knowledge` (call on every world change; cheap). */
  sync(world: WorldState, t: number): void {
    // The page changes with the world (a result lands, a rail appears): re-read what to keep clear of.
    this.obstaclesAt = -1;
    this.clock = Math.max(this.clock, t);
    this.resultShown = world.result !== null;
    // Once the answer is in, only what it cites stays: the rest has done its job and fades.
    const cited = world.knowledge.filter((k) => k.state === "cited");
    const rest = this.resultShown ? [] : world.knowledge.filter((k) => k.state !== "cited");
    const dockItems = groupKnowledge(cited, DOCK_MAX);
    const items = [...groupKnowledge(rest, Math.max(1, MAX_ITEMS - dockItems.length)), ...dockItems];
    const want = new Set(items.map((it) => it.key));
    // Orbiters that are about to vanish: a new orbiter standing for the same source takes over their place.
    const leaving = [...this.orbs.values()].filter((o) => !o.gone && !want.has(o.key));
    const byMember = new Map<string, Orbiter>();
    for (const o of leaving) for (const m of o.item.members) byMember.set(m.id, o);
    const counts = { reading: 0, read: 0, cited: 0 };
    for (const it of items) counts[it.state]++;
    const idx = { reading: 0, read: 0, cited: 0 };
    items.forEach((it, gi) => {
      let o = this.orbs.get(it.key);
      const i = idx[it.state]++;
      if (o) {
        if (o.item.state !== it.state) o.stateAt = t;
        o.item = it;
        o.gone = false;
      } else {
        const from = it.members.map((m) => byMember.get(m.id)).find(Boolean) ?? leaving.find((l) => !l.gone && l.item.system === it.system && l.item.kind === it.kind) ?? null;
        const tp = targetPolar(it.state, i, counts[it.state], gi, items.length, t, this.mode, this.side);
        let pol: Polar;
        if (from) {
          pol = { ...from.pol };
          from.gone = true;
          from.alpha = 0; // taken over, not faded: one object, moving on
        } else if (it.state === "reading") pol = { ...tp, a: tp.a + 1.3, rho: tp.rho * 1.5 };
        else if (it.state === "cited") pol = { a: this.side === 1 ? -0.2 : Math.PI + 0.2, rho: 1.3, yc: 0, tau: 0, flat: 1 };
        else pol = { ...tp };
        o = {
          key: it.key,
          item: it,
          i,
          n: 0,
          gi,
          N: 0,
          pol,
          vel: { a: 0, rho: 0, yc: 0, tau: 0, flat: 0 },
          alpha: from ? Math.max(0.3, from.item.state === "read" ? 0.42 : 1) : 0,
          on: from ? from.on : 0.3,
          scale: from ? from.scale : this.mode === "reduced" ? 1 : 0.4,
          gone: false,
          stateAt: t,
          seed: hashKey(it.key),
          x: 0,
          y: 0,
          z: 0,
        };
        this.orbs.set(it.key, o);
      }
      o.i = i;
      o.n = counts[it.state];
      o.gi = gi;
      o.N = items.length;
    });
    for (const o of this.orbs.values()) if (!want.has(o.key)) o.gone = true;
    for (const [k, o] of this.orbs) if (o.gone && o.alpha <= 0.001) this.orbs.delete(k);
    this.dockSig = "";
    this.place();
  }

  /** Recompute the dock when the cited set, VERA's place or the obstacles change. */
  private layoutDock(): void {
    const O = this.origin;
    if (!O) return;
    const docked = [...this.orbs.values()].filter((o) => !o.gone && o.item.state === "cited").sort((a, b) => a.i - b.i);
    const g = dockGlyph(O.r);
    const sig = `${docked.map((o) => o.key).join("|")}#${Math.round(O.x / 4)},${Math.round(O.y / 4)},${Math.round(O.r)}#${this.side}#${this.obstacles.map((b) => `${b.x | 0},${b.y | 0},${b.w | 0},${b.h | 0}`).join(";")}#${this.view.x ?? 0},${this.view.y ?? 0},${this.view.w}x${this.view.h}`;
    if (sig === this.dockSig) return;
    this.dockSig = sig;
    // Never over content: what doesn't fit beside her waits, hidden (the drawer still lists it).
    const slots = dockLayout(docked.length, O, this.side, g, this.obstacles, this.view, false);
    this.dockFull = slots.length < docked.length;
    if (typeof window !== "undefined") (window as unknown as { __veraDock?: unknown }).__veraDock = slots.map((s) => dockBox(s.x, s.y, g));
    this.dock.clear();
    docked.forEach((o, k) => {
      const s = slots[k];
      if (s) this.dock.set(o.key, s);
    });
  }

  /** The target for one orbiter: its dock slot (cited, once laid out) or its ring. */
  private target(o: Orbiter, t: number, mode: MotionMode): Polar {
    const O = this.origin;
    const d = o.item.state === "cited" && O ? this.dock.get(o.key) : undefined;
    if (d && O) {
      const x = (d.x - O.x) / O.r;
      const y = (d.y - O.y) / O.r;
      return { a: Math.atan2(y, x), rho: Math.hypot(x, y), yc: 0, tau: 0, flat: 1 };
    }
    return targetPolar(o.item.state, o.i, o.n, o.gi, o.N, t, mode, this.side);
  }

  /** Move every orbiter one frame toward its target. */
  advance(t: number, dt: number, mode: MotionMode): void {
    this.mode = mode;
    this.clock = t;
    const h = Math.min(0.1, Math.max(0, dt));
    const w = mode === "professional" ? 2.1 : 3.0;
    for (const [k, o] of this.orbs) {
      const st = o.item.state;
      const tp = this.target(o, t, mode);
      if (mode === "reduced") {
        o.pol = { ...tp };
        o.vel = { a: 0, rho: 0, yc: 0, tau: 0, flat: 0 };
        o.scale = 1;
      } else {
        // Angles take the short way round.
        const ta = o.pol.a + wrapPi(tp.a - o.pol.a);
        ease(o.pol, o.vel, "a", ta, w, h);
        ease(o.pol, o.vel, "rho", tp.rho, w, h);
        ease(o.pol, o.vel, "yc", tp.yc, w, h);
        ease(o.pol, o.vel, "tau", tp.tau, w, h);
        ease(o.pol, o.vel, "flat", tp.flat, w, h);
        o.scale += ((st === "reading" ? 1.12 : st === "read" ? 0.82 : 1) - o.scale) * (1 - Math.exp(-5 * h));
      }
      const ta = o.gone || (st === "cited" && this.dockFull && !this.dock.has(o.key)) ? 0 : st === "read" ? 0.62 : 1;
      const fade = mode === "reduced" ? 4 : o.gone ? 2.5 : 5;
      o.alpha += (ta - o.alpha) * (1 - Math.exp(-fade * h));
      const tOn = st === "reading" ? 1 : st === "read" ? 0.62 : 0.95;
      o.on += (tOn - o.on) * (1 - Math.exp(-4 * h));
      if (o.gone && o.alpha < 0.01) this.orbs.delete(k);
    }
    this.place();
  }

  private place(): void {
    const r = this.origin?.r ?? 100;
    for (const o of this.orbs.values()) {
      const p = project(o.pol);
      o.x = p.x;
      o.y = p.y;
      o.z = p.z;
      // Docked: only a gentle breath of drift (a pixel or two).
      if (o.item.state === "cited" && o.pol.flat > 0.9 && this.mode === "full") o.y += (1.2 * Math.sin(this.clock * 0.6 + o.seed * 6.28)) / r;
    }
  }

  /** Glyph height (px) for an orbiter: docked ones share one legible size. */
  private sizePx(o: Orbiter, r: number): number {
    const free = SIZE * r * o.scale * (this.mode === "reduced" ? 1 : 0.86 + 0.14 * o.z);
    if (o.item.state !== "cited") return free;
    const k = Math.max(0, Math.min(1, o.pol.flat));
    return free + (dockGlyph(r) - free) * k;
  }

  /** The orbiters as they stand, for the lab, tests and a live region. */
  layout(): OrbiterView[] {
    return [...this.orbs.values()]
      .filter((o) => !o.gone)
      .map((o) => ({ key: o.key, state: o.item.state, kind: o.item.kind, label: o.item.label, title: o.item.title, count: o.item.members.length, sources: o.item.sources, rep: o.item.rep, x: o.x, y: o.y, z: o.z, alpha: o.alpha, size: this.origin ? this.sizePx(o, this.origin.r) : 0, tag: o.item.tag ?? shortTag(o.item.label, o.item.system) }));
  }

  /** Where VERA should look (−1..1 relative to her): the source she's reading now, or null. */
  gaze(): { x: number; y: number } | null {
    let best: Orbiter | null = null;
    for (const o of this.orbs.values()) if (!o.gone && o.item.state === "reading" && (!best || o.item.since > best.item.since)) best = o;
    if (!best) return null;
    return { x: Math.max(-1, Math.min(1, best.x / 1.7)), y: Math.max(-1, Math.min(1, (best.y + 0.1) / 1.4)) };
  }

  /** Paint every orbiter around `origin` (VERA's centre and body radius, px). `layer` splits the pass around her body. */
  paint(P: PewPainter, origin: { x: number; y: number; r: number }, t: number, layer: "all" | "back" | "front" = "all"): void {
    const moved = !this.origin || Math.abs(this.origin.x - origin.x) > 2 || Math.abs(this.origin.y - origin.y) > 2 || Math.abs(this.origin.r - origin.r) > 1;
    this.origin = { ...origin };
    if (layer !== "front") {
      this.readObstacles(t);
      if (moved) this.dockSig = "";
      this.layoutDock();
    }
    const { x: ox, y: oy, r } = origin;
    const mode = this.mode;
    const pal = VERA_PEW;
    const list = [...this.orbs.values()].filter((o) => o.alpha > 0.01 && (layer === "all" || (layer === "back") === o.z < 0)).sort((a, b) => a.z - b.z);
    const hoverKey = this.hover && this.hover.until > t ? this.hover.key : null;
    if (!hoverKey) this.showTip(null);

    for (const o of list) {
      const st = o.item.state;
      const size = this.sizePx(o, r);
      const box = GLYPH_BOX[o.item.kind];
      const cx = ox + o.x * r;
      const cy = oy + o.y * r;
      const behind = o.z < 0;
      const dim = behind ? 0.45 + 0.55 * (1 + o.z) : 1;
      // Orbiting through the reading column: step back so the text stays clear.
      const inText = st !== "cited" && this.obstacles.some((b) => cx > b.x - size * 0.3 && cx < b.x + b.w + size * 0.3 && cy > b.y - size * 0.3 && cy < b.y + b.h + size * 0.3);
      const docked = st === "cited" && o.pol.flat > 0.9;
      const wob = mode === "full" && st !== "cited" ? 0.3 * Math.sin(t * 0.6 + o.seed * 6.28) : 0;
      const G: Glyph = {
        P,
        pal,
        cx,
        cy,
        w: size * box.w,
        h: size * box.h,
        kx: Math.cos(wob),
        a: o.alpha * dim * (inText ? 0.15 : 1),
        on: o.on * (hoverKey === o.key ? 1.15 : 1),
        scan: st === "reading" ? (mode === "reduced" ? 0 : ((t * (mode === "professional" ? 0.35 : 0.6) + o.seed) % 1) - 0.5) : null,
        dr: Math.max(0.75, size * 0.042),
        glow: st !== "read" && !behind && size > 14,
        mask: behind ? (x, y) => !occluded((x - ox) / r, (y - oy) / r, o.z) : () => true,
      };
      if (st === "reading" && !behind && !inText) P.glow(cx, cy, size * 0.95, pal.base, o.alpha * (mode === "full" ? 0.14 + 0.05 * Math.sin(t * 3) : 0.12));
      if (o.item.sources > 1 || (docked && o.item.members.length > 1)) stackShadow(G, o.item.sources > 2 ? 2 : 1);
      paintGlyph(G, o.item.kind, o.item.label, o.seed * 97);

      // Reading beam: thin dots from her eye to the page, a pulse flowing in.
      if (st === "reading" && o.z > -0.25 && !o.gone && !inText) this.beam(P, ox, oy, r, cx, cy, size, o.alpha * smooth(-0.25, 0.2, o.z), t);

      const pitch = Math.max(1.3, size * 0.07);
      if (st === "cited" && !o.gone) {
        const p = mode === "reduced" ? 1 : smooth(0.55, 1.15, t - o.stateAt);
        citedSeal(G, cx + G.w * 0.5, cy - G.h * 0.5, p);
      }
      const showTag = mode === "reduced" || docked || hoverKey === o.key;
      if (showTag && !inText) {
        const tag = (o.item.tag ?? shortTag(o.item.label, o.item.system)) + (o.item.sources > 1 ? ` ${Math.min(99, o.item.sources)}` : "");
        dotText(G, tag, cx, cy + size * 0.5 + pitch * 2.4, pitch, st === "read" ? 0.55 : 0.8);
      }
      if (hoverKey === o.key) {
        const R = Math.max(G.w, G.h) * 0.8;
        for (let k = 0; k < 18; k++) {
          const q = (k / 18) * Math.PI * 2 + t * 0.6;
          P.dot(cx + Math.cos(q) * R, cy + Math.sin(q) * R * 0.95, G.dr * 0.8, pal.light, 0.5 * o.alpha);
        }
        this.showTip(o, cx, cy - size * 0.5 - R * 0.35);
      }
    }
  }

  /** A small DOM tooltip with the hovered source's title (the dot font can't carry a sentence). */
  private showTip(o: Orbiter | null, x = 0, y = 0): void {
    if (typeof document === "undefined") return;
    if (!o) {
      if (this.tip) this.tip.style.opacity = "0";
      return;
    }
    if (!this.tip) {
      const d = document.createElement("div");
      d.className = "vera-orbit-tip";
      d.setAttribute("role", "tooltip");
      Object.assign(d.style, { position: "fixed", left: "0", top: "0", zIndex: "41", pointerEvents: "none", maxWidth: "300px", padding: "6px 9px", borderRadius: "8px", background: "rgba(10,10,12,0.94)", border: "1px solid #3A2E12", color: "#F2F2F0", font: "12px/1.35 Inter, system-ui, sans-serif", opacity: "0", transition: "opacity 120ms ease", whiteSpace: "normal" });
      document.body.appendChild(d);
      this.tip = d;
    }
    const d = this.tip;
    const text = o.item.title + (o.item.rep.evidenceId ? " · click to open" : "");
    if (d.textContent !== text) d.textContent = text;
    const w = d.offsetWidth || 220;
    const vw = typeof window !== "undefined" ? window.innerWidth : this.view.w;
    const left = Math.max(8, Math.min(vw - w - 8, x - w / 2));
    d.style.transform = `translate(${Math.round(left)}px, ${Math.round(Math.max(8, y - (d.offsetHeight || 30) - 4))}px)`;
    d.style.opacity = "1";
  }

  /** Remove the tooltip (when VERA unmounts). */
  destroy(): void {
    this.tip?.remove();
    this.tip = null;
    if (active === this) active = null;
  }

  private beam(P: PewPainter, ox: number, oy: number, r: number, tx: number, ty: number, size: number, a: number, t: number): void {
    if (a <= 0.02) return;
    const g = this.gaze() ?? { x: 0, y: 0 };
    const ex = ox + g.x * r * 0.32;
    const ey = oy - r * 0.08 + g.y * r * 0.22;
    const dx = tx - ex;
    const dy = ty - ey;
    const len = Math.hypot(dx, dy);
    const gap = Math.max(3, r * 0.075);
    const start = r * 0.42; // clear of her face
    const end = len - size * 0.55;
    const calm = this.mode !== "full";
    const pulse = this.mode === "reduced" ? -1 : ((t * (calm ? 0.45 : 0.9)) % 1) * (end - start);
    for (let d = start; d < end; d += gap) {
      const k = (end - d) / Math.max(1, end - start); // 0 at the page, 1 at her eye
      const hot = pulse < 0 ? 0 : Math.max(0, 1 - Math.abs(end - d - pulse) / (r * 0.18));
      const x = ex + (dx * d) / len;
      const y = ey + (dy * d) / len;
      P.dot(x, y, Math.max(0.7, r * (0.018 + 0.01 * hot)), hot > 0.3 ? VERA_PEW.light : VERA_PEW.base, a * (0.4 + 0.25 * (1 - k) + 0.35 * hot));
      if (hot > 0.4 && r > 40) P.glow(x, y, r * 0.06, VERA_PEW.base, a * 0.35 * hot);
    }
  }

  /** The knowledge object under (x, y) in overlay px (the same space as `paint`'s origin), or null. Front-most wins. */
  hit(x: number, y: number): KnowledgeObject | null {
    const O = this.origin;
    if (!O) return null;
    const list = [...this.orbs.values()].filter((o) => !o.gone && o.alpha > 0.2).sort((a, b) => b.z - a.z);
    for (const o of list) {
      const rx = (x - O.x) / O.r;
      const ry = (y - O.y) / O.r;
      if (occluded(rx, ry, o.z)) continue;
      const size = this.sizePx(o, O.r) / O.r;
      const box = GLYPH_BOX[o.item.kind];
      const pad = 6 / O.r;
      // Docked items count their tag too.
      const below = o.item.state === "cited" ? size * 0.55 : 0;
      if (Math.abs(rx - o.x) <= (size * box.w) / 2 + pad && ry - o.y >= -(size * box.h) / 2 - pad && ry - o.y <= (size * box.h) / 2 + pad + below) {
        this.hover = { key: o.key, until: this.clock + 0.4 };
        return o.item.rep;
      }
    }
    this.hover = null;
    return null;
  }
}

/** The orbit the triggers read (the most recently created). */
export function activeOrbit(): Orbit | null {
  return active;
}

/** Fallback gaze when no Orbit instance is painting: where the newest reading source's target is. */
function gazeFromWorld(world: WorldState, t: number, mode: MotionMode): { x: number; y: number } | null {
  const reading = world.knowledge.filter((k) => k.state === "reading");
  if (!reading.length) return null;
  const p = project(targetPolar("reading", reading.length - 1, reading.length, 0, 1, t, mode, 1));
  return { x: Math.max(-1, Math.min(1, p.x / 1.7)), y: Math.max(-1, Math.min(1, (p.y + 0.1) / 1.4)) };
}

/** Look at the source being read, for as long as any source is being read. */
export function readingGaze(): Behavior {
  return {
    id: "orbit.gaze.reading",
    channels: ["gaze"],
    priority: PRIORITY.operation,
    interruptible: true,
    modes: ["full", "professional", "reduced"],
    update(ctx: BehaviorContext): PoseRequest | "done" {
      if (!ctx.world.knowledge.some((k) => k.state === "reading")) return "done";
      const g = active?.gaze() ?? gazeFromWorld(ctx.world, ctx.t, ctx.mode);
      return g ? { gaze: g } : "done";
    },
  };
}

/** When the answer cites sources: one glance across the constellation as they dock. */
export function citedGlance(side: 1 | -1 = 1): Behavior {
  let t0 = -1;
  return {
    id: "orbit.gaze.cited",
    channels: ["gaze"],
    priority: PRIORITY.operation,
    interruptible: true,
    modes: ["full", "professional"],
    start(ctx) {
      t0 = ctx.t;
    },
    update(ctx) {
      if (t0 < 0) t0 = ctx.t;
      const age = ctx.t - t0;
      if (age > 1.6 || !ctx.world.knowledge.some((k) => k.state === "cited")) return "done";
      const s = active?.side ?? side;
      return { gaze: { x: s * (0.35 + 0.35 * smooth(0, 1.2, age)), y: -0.55 + 0.3 * smooth(0.3, 1.4, age) } };
    },
  };
}

export const orbitTriggers: BehaviorTrigger[] = [
  {
    id: "orbit.gaze",
    react(e, ctx) {
      const out: Behavior[] = [];
      if (ctx.world.knowledge.some((k) => k.state === "reading")) out.push(readingGaze());
      if (e.type === "result" && ctx.world.knowledge.some((k) => k.state === "cited")) out.push(citedGlance());
      return out.length ? out : undefined;
    },
  },
];
