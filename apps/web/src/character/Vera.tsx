/**
 * VERA's living character, for the web.
 *
 *   <VeraCharacter size={420} state="listening" inputLevel={() => mic} outputLevel={() => voice} ref={vera} />
 *   <VeraCharacter size={420} state="idle" bus={bus} />   // v3: driven by real app events
 *   vera.current?.pulse("evidence");
 *
 * The body is simulated and painted from one shared requestAnimationFrame loop
 * (`space/loop.ts`). Each frame the director (kernel/director.ts) arbitrates
 * her behaviours: mood, expression layer, gaze, gesture, accessories, form and
 * locomotion. With a `bus`, she also gets an overlay where she can travel to
 * and point at anchored content, and where her minis (real tasks) and
 * orbiters (real sources) are drawn, confined to her world: the element
 * marked `data-vera-bounds` (else the viewport); plus a polite live region
 * that states her status in words. Her home slot never covers marked
 * content (`data-vera-obstacle`): with no room she shrinks to a 64 px chip.
 *
 * The old props still work: `state` gives her mood when no behaviour claims
 * one; `prop`, `lookAt` and `mood` are user-priority requests.
 *
 * It sleeps when nobody can see it (tab hidden, `paused`) and holds still
 * poses in reduced mode (prefers-reduced-motion, `mode="reduced"`, `?vera=reduced`).
 */
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type Ref } from "react";
import { createPortal } from "react-dom";
import { PEW_BODY_CY, advancePew, dragPew, makePewBody, paintPew, pokePew, releasePew, settlePew, touchPew, type PewBody, type PewFrame, type PewMood, type PewPainter } from "./engine";
import type { PewExpression } from "./engineBody";
import { createCanvasPainter } from "./canvasPainter";
import { VERA_PEW, VERA_PROPS, advanceProps, autoProp, makeVeraLife, paintProps, settleProps, veraMood, veraPulse, type PulseKind, type VeraLife, type VeraProp, type VeraPropName, type VeraState } from "./veraLife";
import { Director, type DirectorFrame } from "./kernel/director";
import { coreTriggers } from "./kernel/behaviors/core";
import { LEGACY_SLOT, legacyProps } from "./kernel/behaviors/legacy";
import { describeStatus } from "./kernel/status";
import { ACCESSORIES, accessoryDef, formPainter, formScale, isPlayfulAccessory, makeOrbit, makeSwarm, moduleTriggers, personalityInput, stepAccessory, type Satellite } from "./kernel/registry";
import type { AccessoryAnim, AccessoryDef, AccessorySlot, FormState, KnowledgeObject, MotionMode, TaskView, VeraBus } from "./kernel/types";
import { DomAnchors } from "./space/anchors";
import { Glide, chooseSpot, type Box } from "./space/locomotion";
import { onFrame } from "./space/loop";
import { Overlay, measureBounds } from "./space/overlay";

export interface VeraHandle {
  /** A one-shot reaction: evidence arriving, an investigation step, a material risk. */
  pulse(kind: PulseKind): void;
  /** The director (lab inspector). */
  director(): Director | null;
}

export interface VeraCharacterProps {
  /** Edge of the square box, in CSS pixels. */
  size: number;
  state: VeraState;
  /** The user's mic level, 0..1, read every frame. */
  inputLevel?: (() => number) | undefined;
  /** VERA's voice level, 0..1, read every frame. */
  outputLevel?: (() => number) | undefined;
  /** Called after a tap or click (it pokes VERA first, so the press still feels physical). */
  onPress?: (() => void) | undefined;
  /** Stop animating (holds the current pose). */
  paused?: boolean | undefined;
  /** Where to look, -1..1 on each axis (x right, y down), read every frame; null for her own gaze. */
  lookAt?: (() => { x: number; y: number } | null) | undefined;
  /** What she wears or holds; "auto" (the default) picks from the state (thinking → magnifier). */
  prop?: VeraProp | undefined;
  /** Seconds of quiet idling before she dozes off (default 75). */
  dozeAfter?: number | undefined;
  /** Show this Pew mood outright instead of the state's (preview and tests). */
  mood?: PewMood | undefined;
  /** v3: real app events drive her (and enable the overlay, minis, orbiters, live region). */
  bus?: VeraBus | undefined;
  /** v3: motion mode (default full; `?vera=professional|reduced` and prefers-reduced-motion override). */
  mode?: MotionMode | undefined;
  /** v3: an orbiting source was clicked: open this evidence. */
  onOpenEvidence?: ((evidenceId: string) => void) | undefined;
  ref?: Ref<VeraHandle> | undefined;
  className?: string | undefined;
  style?: CSSProperties | undefined;
  /** Accessible name. */
  label?: string | undefined;
}

/** Rolling paint cost across every VERA on the page (ms per painted frame), for the preview's readout. */
export const veraPerf = { paintMs: 0, frameMs: 0, frames: 0, overlayMs: 0 };

/** Below this size VERA repaints at 30fps, as Pew does: nobody can tell at chip size. */
const HALF_RATE_BELOW = 40;
const SLOT_ORDER: Record<AccessorySlot, number> = { ground: 0, body: 1, face: 2, head: 3, hand: 4, orbit: 5 };
/** Her smallest home size (CSS px edge): the chip she shrinks to when her slot would cover text. */
const CHIP_PX = 64;
const SR_ONLY: CSSProperties = { position: "absolute", width: 1, height: 1, margin: -1, padding: 0, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap", border: 0 };

function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState !== "hidden");
  useEffect(() => {
    const on = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return visible;
}

function useReducedMotion(): boolean {
  const [reduce, setReduce] = useState(() => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduce(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduce;
}

/** The motion mode: prefers-reduced-motion wins, then `?vera=`, then the prop. */
export function useMotionMode(prop: MotionMode | undefined): MotionMode {
  const reduce = useReducedMotion();
  const url = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("vera");
  if (reduce || url === "reduced") return "reduced";
  if (url === "professional" || url === "full") return url;
  return prop ?? "full";
}

function useDevicePixelRatio(): number {
  const [dpr, setDpr] = useState(() => (typeof window === "undefined" ? 1 : window.devicePixelRatio || 1));
  useEffect(() => {
    const mq = matchMedia(`(resolution: ${dpr}dppx)`);
    const on = () => setDpr(window.devicePixelRatio || 1);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [dpr]);
  return Math.min(3, Math.max(1, dpr));
}

const EXPR: PewExpression = { browL: 0, browR: 0, squintL: 0, squintR: 0, smile: 0, dartX: 0, dartY: 0, blink: 0, glow: 0, alert: 0, good: 0 };

/** The director's expression layer, in the engine's terms. */
function applyExpression(B: PewBody, f: DirectorFrame): void {
  const x = f.expression;
  const e = (B.expr ??= { ...EXPR });
  e.browL = x.browL;
  e.browR = x.browR;
  e.squintL = x.squintL;
  e.squintR = x.squintR;
  e.smile = x.smile;
  e.dartX = x.eyeDart.x;
  e.dartY = x.eyeDart.y;
  e.blink = x.blink;
  e.glow = x.glowBoost;
  e.alert = x.tint === "alert" ? f.tintAmount : 0;
  e.good = x.tint === "good" ? f.tintAmount : 0;
}

/** Whole-body offsets for a gesture (box px): nod, shake, shrug, tilt, bounce, lean, point. */
function gestureMotion(f: DirectorFrame, t: number, R: number): { dx: number; dy: number; rot: number; sy: number } {
  const g = f.gesture;
  const m = { dx: 0, dy: 0, rot: 0, sy: 1 };
  if (!g) return m;
  switch (g.kind) {
    case "nod":
      m.dy = Math.sin(t * 9) * g.amount * R * 0.07 + g.amount * R * 0.04;
      break;
    case "shake":
      m.dx = Math.sin(t * 16) * g.amount * R * 0.08;
      break;
    case "shrug":
      m.sy = 1 - 0.07 * g.amount;
      m.dy = -g.amount * R * 0.05;
      break;
    case "tilt":
      m.rot = g.angle;
      break;
    case "bounce":
      m.dy = -Math.abs(Math.sin(t * 7)) * g.amount * R * 0.18;
      break;
    case "lean":
      m.dx = g.x * R * 0.2;
      m.dy = g.y * R * 0.12;
      m.rot = g.x * 0.12;
      break;
    case "point":
      if (f.pointDir) {
        m.dx = f.pointDir.x * R * 0.1 * g.amount;
        m.dy = f.pointDir.y * R * 0.05 * g.amount;
        m.rot = f.pointDir.x * 0.08 * g.amount;
      }
      break;
  }
  return m;
}

/** The pointing "hand": a short ray of LED dots out of her side toward the target, brightest at the tip. */
function paintPoint(F: PewFrame, f: DirectorFrame, P: PewPainter, t: number): void {
  const g = f.gesture;
  const d = f.pointDir;
  if (!g || g.kind !== "point" || !d || g.amount < 0.03) return;
  const len = Math.hypot(d.x, d.y) || 1;
  const ux = d.x / len;
  const uy = d.y / len;
  const R = F.R;
  const r = Math.max(0.8, R * 0.045);
  const reach = g.amount * (1 + 0.04 * Math.sin(t * 5));
  for (let i = 0; i < 5; i++) {
    const k = i / 4;
    const dist = R * (1.12 + 0.42 * k * reach);
    const x = F.cx + ux * dist;
    const y = F.cy + uy * dist;
    const a = g.amount * (0.35 + 0.65 * k);
    P.dot(x, y, r * (0.8 + 0.5 * k), i === 4 ? VERA_PEW.light : VERA_PEW.base, a);
    P.glow(x, y, r * 3, VERA_PEW.glow, a * (i === 4 ? 0.8 : 0.35));
  }
}

/** A painter that draws everything at `k` of its alpha (the orbit stepping back while minis work). */
function dimmed(P: PewPainter, k: number): PewPainter {
  const T = P as PewPainter & { text?: (...a: unknown[]) => void };
  const out: PewPainter & { text?: (...a: unknown[]) => void; measure?: unknown } = {
    dot: (x, y, r, c, a) => P.dot(x, y, r, c, a * k),
    glow: (x, y, r, c, a) => P.glow(x, y, r, c, a * k),
    oval: (cx, cy, rx, ry, rot, c, a, g, gc) => P.oval(cx, cy, rx, ry, rot, c, a * k, g, gc),
    line: (pts, w, c, a, g, gc) => P.line(pts, w, c, a * k, g, gc),
    poly: (pts, c, a) => P.poly(pts, c, a * k),
    shadow: (cx, cy, w, h, a) => P.shadow(cx, cy, w, h, a * k),
  };
  if (T.text) {
    const tx = T.text.bind(P) as (x: number, y: number, s: string, size: number, c: unknown, a: number, al: unknown) => void;
    out.text = ((x: number, y: number, s: string, size: number, c: unknown, a: number, al: unknown) => tx(x, y, s, size, c, a * k, al)) as (...a: unknown[]) => void;
    out.measure = (P as { measure?: unknown }).measure;
  }
  return out;
}

interface Worn {
  def: AccessoryDef;
  slot: AccessorySlot;
  a: AccessoryAnim;
}

export function VeraCharacter({ size, state, inputLevel, outputLevel, onPress, paused = false, lookAt, prop, dozeAfter, mood: moodOverride, bus, mode: modeProp, onOpenEvidence, ref, className, style, label = "VERA" }: VeraCharacterProps) {
  const S = Math.max(10, Math.round(size));
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bodyRef = useRef<{ B: PewBody; L: VeraLife } | null>(null);
  const clock = useRef(0);
  const hover = useRef<{ x: number; y: number } | null>(null);
  const live = useRef({ state, inputLevel, outputLevel, onPress, lookAt, prop, dozeAfter, moodOverride, onOpenEvidence });
  live.current = { state, inputLevel, outputLevel, onPress, lookAt, prop, dozeAfter, moodOverride, onOpenEvidence };
  const visible = usePageVisible();
  const mode = useMotionMode(modeProp);
  const dpr = useDevicePixelRatio();
  const animate = visible && !paused && mode !== "reduced";
  const repaint = useRef<() => void>(() => undefined);
  const [status, setStatus] = useState("");

  const body = useCallback(() => {
    if (!bodyRef.current || bodyRef.current.B.S !== S) bodyRef.current = { B: makePewBody(S), L: makeVeraLife() };
    return bodyRef.current;
  }, [S]);

  // The director: core behaviours, every module's triggers, and the old props as user-priority requests.
  const director = useMemo(() => {
    const d = new Director({ mode, triggers: [...coreTriggers(), ...moduleTriggers()], isPlayful: isPlayfulAccessory, ...(typeof document !== "undefined" ? { anchors: new DomAnchors() } : {}) });
    d.start(
      legacyProps(() => {
        const L = live.current;
        const p = L.prop;
        return {
          mood: L.moodOverride ?? null,
          prop: p && p !== "auto" && p !== "none" ? { slot: LEGACY_SLOT[p]!, id: p } : null,
          look: L.lookAt?.() ?? null,
        };
      }),
    );
    return d;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    // Reconnect on (re)mount: StrictMode runs this cleanup once in dev and the director outlives it.
    const a = director.anchors as Partial<DomAnchors>;
    a.connect?.();
    return () => a.destroy?.();
  }, [director]);
  useEffect(() => director.setMode(mode), [director, mode]);

  // Satellites and the overlay exist only for a VERA driven by real events.
  const sat = useRef<{ swarm: Satellite<TaskView> | null; orbit: Satellite<KnowledgeObject> | null; dirty: boolean }>({ swarm: null, orbit: null, dirty: true });
  const overlay = useRef<Overlay | null>(null);
  useEffect(() => {
    if (!bus) return;
    sat.current = { swarm: makeSwarm(), orbit: makeOrbit(), dirty: true };
    // Dev only: let browser checks inspect the director.
    if (import.meta.env.DEV) (window as unknown as { __veraDirector?: Director }).__veraDirector = director;
    overlay.current = new Overlay();
    const ov = overlay.current;
    const off1 = bus.on((e) => director.emit(e));
    const off2 = director.onEvent(() => {
      sat.current.dirty = true;
      setStatus(describeStatus(director.world));
      repaint.current();
    });
    const move = (e: globalThis.PointerEvent) => {
      director.cursor = { x: e.clientX, y: e.clientY };
      const { swarm, orbit } = sat.current;
      // Only what's painted can be hit: nothing outside her bounds.
      const inside = ov.contains(e.clientX, e.clientY);
      const k = inside ? (orbit?.hit(e.clientX, e.clientY) ?? null) : null;
      const task = k || !inside ? null : (swarm?.hit(e.clientX, e.clientY) ?? null);
      (swarm as { hover?: (id: string | null) => void } | null)?.hover?.(task?.id ?? null);
      ov.interactive(!!(k?.evidenceId || task));
    };
    const leave = () => void (director.cursor = null);
    const click = (e: MouseEvent) => {
      const k = sat.current.orbit?.hit(e.clientX, e.clientY);
      if (k?.evidenceId) live.current.onOpenEvidence?.(k.evidenceId);
    };
    const key = (e: globalThis.KeyboardEvent) => personalityInput.key(e.key);
    window.addEventListener("keydown", key);
    window.addEventListener("pointermove", move, { passive: true });
    document.documentElement.addEventListener("pointerleave", leave);
    ov.canvas.addEventListener("click", click);
    return () => {
      off1();
      off2();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("keydown", key);
      document.documentElement.removeEventListener("pointerleave", leave);
      ov.destroy();
      (sat.current.orbit as { destroy?: () => void } | null)?.destroy?.();
      overlay.current = null;
      sat.current = { swarm: null, orbit: null, dirty: true };
    };
  }, [bus, director]);

  useImperativeHandle(
    ref,
    () => ({
      pulse(kind: PulseKind) {
        const { B, L } = body();
        veraPulse(B, L, kind);
        if (!animate) repaint.current();
      },
      director: () => director,
    }),
    [body, animate, director],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const w = Math.round(S * dpr);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== w) canvas.height = w;
    const painter = createCanvasPainter(ctx);
    const { B, L } = body();
    const R = S * 0.29;
    const box = { cx: S / 2, cy: S * PEW_BODY_CY, R };
    let mood: PewMood = "idle";
    let F: DirectorFrame | null = null;
    let legacyWant: VeraPropName | "none" = "none";
    let form: FormState = { kind: "body" };
    const worn = new Map<string, Worn>();
    // Glide scale = overlay px per box px (home: her slot's own scale).
    const glide = new Glide(0, 0, 1);
    let home = { x: 0, y: 0, r: R, k: 1 };
    // Home scale (1, or down to the chip when her slot would cover text), eased.
    let chipTo = 1;
    let chipS = 1;
    let homeK = 1;
    // Even the chip would cover text at her slot: she's parked at the nearest free spot (painted in the overlay).
    let parked = false;
    const orbDim = { k: 1 };
    let away = false;
    let to0: { id: string; spot: { x: number; y: number; s: number } | null } | null = null;
    let t0Frames = 0;
    let slotClear = false;
    let frames = 0;
    // The current locomotion leg (anchor id, "home") and whether it travels by winking out.
    let legKey = "";
    let blink: "" | "out" = "";

    const measureHome = (snap = false) => {
      const r = canvas.getBoundingClientRect();
      const k = r.width / S || 1;
      const x = r.left + r.width / 2;
      const y = r.top + S * PEW_BODY_CY * k;
      let hx = x;
      let hy = y;
      parked = false;
      if (bus && typeof document !== "undefined") {
        // Her full-size painted body vs marked content and navigation (that doesn't hold her slot): no room → the chip.
        const obs: DOMRect[] = [];
        document.querySelectorAll("[data-vera-obstacle], nav").forEach((el) => {
          if (el.contains(canvas)) return;
          const o = el.getBoundingClientRect();
          if (o.width > 0 && o.height > 0) obs.push(o);
        });
        const clear = (cx: number, cy: number, pr: number, pad = 0) => !obs.some((o) => cx - pr - pad < o.right && cx + pr + pad > o.left && cy - pr - pad < o.bottom && cy + pr + pad > o.top);
        const chipK = r.width > CHIP_PX ? CHIP_PX / r.width : 1;
        chipTo = clear(x, y, R * k * 1.18) ? 1 : chipK;
        // Not even the chip fits: the nearest free spot inside her bounds.
        const cr = R * k * chipK * 1.18;
        if (chipTo < 1 && !clear(x, y, cr)) {
          const b = measureBounds();
          let best: { x: number; y: number; d: number } | null = null;
          for (let ring = 1; ring <= 40 && !best; ring++) {
            const d = ring * 6;
            for (let i = 0; i < 24; i++) {
              const a = (i / 24) * Math.PI * 2;
              const cx = x + Math.cos(a) * d;
              const cy = y + Math.sin(a) * d;
              if (cx - cr < b.x + 6 || cy - cr < b.y + 6 || cx + cr > b.x + b.w - 6 || cy + cr > b.y + b.h - 6) continue;
              if (clear(cx, cy, cr, 4) && (!best || d < best.d)) best = { x: cx, y: cy, d };
            }
          }
          if (best) {
            hx = best.x;
            hy = best.y;
            parked = true;
            chipTo = chipK;
          }
        }
      } else chipTo = 1;
      if (snap || parked) chipS = chipTo;
      homeK = k;
      home = { x: hx, y: hy, r: R * k * chipS, k: k * chipS };
    };

    /** Accessories from the director's slots: the library's defs when present, else the four classics. */
    const wantAccessories = (f: DirectorFrame, t: number, dt: number, still: boolean) => {
      const wanted = new Map<string, AccessorySlot>();
      for (const [slot, use] of Object.entries(f.accessories) as [AccessorySlot, { id: string } | null][]) if (use) wanted.set(use.id, slot);
      // The old "auto" prop: the state's accessory when no behaviour put one in that slot.
      const p = live.current.prop;
      if (p === undefined || p === "auto") {
        const auto = autoProp(live.current.state);
        if (auto !== "none" && !f.accessories[LEGACY_SLOT[auto]!]) wanted.set(auto, LEGACY_SLOT[auto]!);
      }
      if (ACCESSORIES.length > 0) {
        for (const [id, slot] of wanted) {
          if (worn.has(id)) continue;
          const def = accessoryDef(id);
          if (def) worn.set(id, { def, slot, a: { enter: still ? 1 : 0, age: 0, t, params: { _ev: 0 }, bodyVel: { x: 0, y: 0 } } });
        }
        for (const [id, w] of worn) {
          const on = wanted.has(id);
          if (still) {
            w.a.enter = on ? 1 : 0;
            if (!on) worn.delete(id);
            continue;
          }
          const use = Object.values(f.accessories).find((u) => u?.id === id);
          if (use?.params) Object.assign(w.a.params, use.params);
          w.a.bodyVel.x = Math.max(-1, Math.min(1, glide.x.v / (home.r * 4 || 1)));
          w.a.bodyVel.y = Math.max(-1, Math.min(1, -glide.y.v / (home.r * 4 || 1)));
          if (!stepAccessory(w.def, w.a, on, t, dt)) worn.delete(id);
        }
      } else {
        // Classic props only: the highest-priority one.
        let best: VeraPropName | "none" = "none";
        let bp = -1;
        for (const [id, slot] of wanted) {
          const pr = f.accessoryPriority[slot];
          if ((VERA_PROPS as readonly string[]).includes(id) && pr > bp) (best = id as VeraPropName), (bp = pr);
        }
        legacyWant = best;
        if (still) settleProps(L, best);
        else advanceProps(L, best, dt);
      }
    };

    const after = (P: PewPainter, t: number) => (Fr: PewFrame) => {
      if (ACCESSORIES.length > 0) {
        const list = [...worn.values()].sort((a, b) => SLOT_ORDER[a.slot] - SLOT_ORDER[b.slot]);
        for (const w of list) if (w.a.enter > 0.01) w.def.paint(Fr, w.a, VERA_PEW, P);
      } else paintProps(Fr, L, t, VERA_PEW, P, 0, 0);
      if (F) paintPoint(Fr, F, P, t);
    };

    /** Paint VERA's box into `c` (whose transform maps box px to its own). */
    const paintBody = (P: PewPainter, c: CanvasRenderingContext2D, t: number) => {
      const g = F ? gestureMotion(F, t, R) : { dx: 0, dy: 0, rot: 0, sy: 1 };
      const fs = formScale ? formScale(form) : 1;
      c.save();
      c.translate(box.cx + g.dx, box.cy + g.dy);
      c.rotate(g.rot);
      c.scale(fs, fs * g.sy);
      c.translate(-box.cx, -box.cy);
      const PP = formPainter && form.kind !== "body" ? formPainter(P, form, t, box) : P;
      paintPew(B, t, mood, VERA_PEW, PP, after(PP, t));
      c.restore();
    };

    const drawSlot = (t: number) => {
      painter.begin(dpr);
      if (chipS < 0.999) {
        ctx.translate(box.cx, box.cy);
        ctx.scale(chipS, chipS);
        ctx.translate(-box.cx, -box.cy);
      }
      if (away) {
        // Her empty slot: a faint dashed ring of unlit LEDs, so it reads as "VERA's place", not a hole.
        slotClear = true;
        if (parked) return;
        const n = 36;
        const rr = R * 1.02;
        for (let i = 0; i < n; i++) {
          if (i % 3 === 2) continue;
          const a = (i / n) * Math.PI * 2;
          painter.dot(box.cx + Math.cos(a) * rr, box.cy + Math.sin(a) * rr, Math.max(0.8, R * 0.022), VERA_PEW.base, 0.28);
        }
        return;
      }
      slotClear = false;
      paintBody(painter, ctx, t);
    };

    const drawOverlay = (t: number) => {
      const ov = overlay.current;
      if (!ov) return;
      const { swarm, orbit } = sat.current;
      const self = away ? { x: glide.x.x, y: glide.y.x - glide.hop, r: Math.max(2, R * glide.s.x) } : { x: home.x, y: home.y, r: home.r };
      const world = director.world;
      const need = away || world.tasks.length > 0 || world.knowledge.length > 0;
      if (import.meta.env.DEV) {
        // Dev only: where her body is painted (client px), for browser checks.
        const pr = self.r * 1.18;
        (window as unknown as { __veraBody?: unknown }).__veraBody = { x: self.x - pr, y: self.y - pr, w: pr * 2, h: pr * 2, away, chip: chipS < 0.999 };
      }
      if (!ov.begin(need)) return;
      const P = ov.painter;
      // Cited sources dock away from the reading column (her left at home), unless that's off-screen.
      if (orbit && "side" in orbit) (orbit as { side: 1 | -1 }).side = self.x > ov.x + ov.w / 2 || self.x - ov.x < self.r * 4 ? 1 : -1;
      const orb = orbit as (Satellite<KnowledgeObject> & { paint(P: PewPainter, o: { x: number; y: number; r: number }, t: number, layer?: "all" | "back" | "front"): void }) | null;
      // While real tasks run, the minis lead: the orbit dims to a quiet ring behind them.
      const tasksRunning = world.tasks.some((k) => k.phase === "started" || k.phase === "step");
      orbDim.k += ((tasksRunning ? 0.28 : 1) - orbDim.k) * 0.08;
      const OP = orbDim.k < 0.98 ? dimmed(P, orbDim.k) : P;
      if (away) {
        orb?.paint(OP, self, t, "back");
        const k = glide.s.x;
        ov.ctx.save();
        ov.ctx.translate(glide.x.x, glide.y.x - glide.hop);
        ov.ctx.scale(k * glide.sx, k * glide.sy);
        ov.ctx.translate(-box.cx, -box.cy);
        paintBody(P, ov.ctx, t);
        ov.ctx.restore();
        orb?.paint(OP, self, t, "front");
      } else orb?.paint(OP, self, t);
      swarm?.paint(P, self, t);
    };

    /** Where she should be: beside the anchor the director's locomotion names (if a free side exists), else home. */
    const travelTarget = (f: DirectorFrame): { x: number; y: number; s: number } | null => {
      const loco = f.locomotion;
      if (!loco || !overlay.current) return null;
      // Her world is the overlay's bounds: she never travels outside them.
      const ov = overlay.current;
      const bx = ov.x;
      const by = ov.y;
      const bw = ov.w;
      const bh = ov.h;
      // A legible size away from home: ~140 px at 1080p (her painted body), whatever her slot's size.
      const px = Math.max(96, Math.min(150, Math.min(window.innerWidth, window.innerHeight) * 0.13)) * (loco.scale ?? 1);
      const k = px / (R * 2.3);
      const size = S * k * 0.8;
      if ("anchorId" in loco.to) {
        if (to0 && to0.id === loco.to.anchorId && t0Frames++ % 15 !== 0) return to0.spot;
        const rect = director.anchors.get(loco.to.anchorId);
        if (!rect) return null;
        const obstacles: Box[] = [];
        for (const id of director.anchors.list()) if (id !== loco.to.anchorId) obstacles.push(director.anchors.get(id)!);
        const targetEl = document.querySelector(`[data-vera-anchor="${CSS.escape(loco.to.anchorId)}"]`);
        // Other content she must not cover: elements marked data-vera-obstacle (the reading column), unless they hold the target.
        document.querySelectorAll("[data-vera-obstacle]").forEach((el) => {
          if (targetEl && el.contains(targetEl)) return;
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) obstacles.push(r);
        });
        // Only the part of the target that's on screen and above the dock counts.
        const dock = director.anchors.get("caption") ?? director.anchors.get("input");
        const floor = dock && dock.y > rect.y ? Math.min(dock.y, by + bh) : by + bh;
        const bottom = Math.min(rect.y + rect.height, floor);
        const top = Math.max(rect.y, by);
        if (bottom - top < 60) return (to0 = { id: loco.to.anchorId, spot: null }).spot;
        // Beside its header, not its middle: where the eye starts reading.
        const vis = { x: rect.x, y: top, width: rect.width, height: Math.min(bottom - top, size * 1.4) };
        const spot = chooseSpot(vis, size, { x: bx, y: by, width: bw, height: Math.max(0, floor - by) }, obstacles, loco.to.side);
        to0 = { id: loco.to.anchorId, spot: spot ? { x: spot.x, y: spot.y, s: k } : null };
        return to0.spot;
      }
      const h = size / 2;
      if (bw < size || bh < size) return null;
      return { x: Math.min(Math.max(loco.to.x, bx + h), bx + bw - h), y: Math.min(Math.max(loco.to.y, by + h), by + bh - h), s: k };
    };

    /**
     * Would she cross marked content flying straight from (x0, y0) to (x1, y1)? Her painted
     * radius eases from r0 to r1 on the way. Containers of her slot or of the target don't count.
     */
    const crossesContent = (x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): boolean => {
      const targetEl = to0 ? document.querySelector(`[data-vera-anchor="${CSS.escape(to0.id)}"]`) : null;
      const boxes: DOMRect[] = [];
      document.querySelectorAll("[data-vera-obstacle]").forEach((el) => {
        if (el.contains(canvas) || (targetEl && el !== targetEl && el.contains(targetEl))) return;
        const b = el.getBoundingClientRect();
        if (b.width > 0 && b.height > 0) boxes.push(b);
      });
      const n = Math.max(2, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 8));
      for (let i = 0; i <= n; i++) {
        const u = i / n;
        const x = x0 + (x1 - x0) * u;
        const y = y0 + (y1 - y0) * u;
        const rr = r0 + (r1 - r0) * u;
        if (boxes.some((b) => x + rr > b.left && x - rr < b.right && y + rr > b.top && y - rr < b.bottom)) return true;
      }
      return false;
    };

    /** Tell the satellites their world (the overlay's bounds). */
    const space = () => {
      const ov = overlay.current;
      if (!ov) return;
      ov.resize();
      for (const s of [sat.current.swarm, sat.current.orbit]) (s as { setSpace?: (w: number, h: number, x: number, y: number) => void } | null)?.setSpace?.(ov.w, ov.h, ov.x, ov.y);
    };

    const sync = (t: number) => {
      const s = sat.current;
      if (s.dirty) {
        s.dirty = false;
        s.swarm?.sync(director.world, t);
        s.orbit?.sync(director.world, t);
      }
    };

    /** One frame of decisions (mood, gaze, accessories, form) from the director. */
    const decide = (t: number, dt: number, still: boolean) => {
      const Lv = live.current;
      frames++;
      measureHome(still);
      if (!still) {
        // Shrink at once (never over text), grow back eased.
        chipS = chipTo < chipS ? chipTo : chipS + (chipTo - chipS) * Math.min(1, dt * 14);
        if (Math.abs(chipTo - chipS) < 0.002) chipS = chipTo;
        home.r = R * homeK * chipS;
        home.k = homeK * chipS;
      }
      director.self = away ? { x: glide.x.x, y: glide.y.x, r: Math.max(2, R * glide.s.x) } : { x: home.x, y: home.y, r: home.r };
      F = director.frame(t, dt);
      applyExpression(B, F);
      const auto = Lv.prop === undefined || Lv.prop === "auto" ? autoProp(Lv.state) : Lv.prop === "none" ? "none" : Lv.prop;
      mood = Lv.moodOverride ?? F.mood ?? veraMood(L, B, Lv.state, t, auto === "none" ? legacyWant : auto, Lv.dozeAfter);
      wantAccessories(F, t, dt, still);
      const sf = (sat.current.swarm as { form?: (t: number) => FormState | null } | null)?.form?.(t) ?? null;
      form = F.form.kind !== "body" ? F.form : (sf ?? { kind: "body" });
      if (mode === "reduced") form = { kind: "body" };
      return F;
    };

    const lookOf = (f: DirectorFrame, t: number) => {
      const dx = Math.sin(t * 0.5) * 0.1;
      const dy = Math.sin(t * 0.37) * 0.06;
      const own = hover.current;
      const bx = own?.x ?? dx;
      const by = own?.y ?? dy;
      if (!f.gaze) return { x: bx, y: by };
      return { x: bx + (f.gaze.x - bx) * f.gaze.w, y: by + (f.gaze.y - by) * f.gaze.w };
    };

    if (!animate) {
      // Still: one settled pose, repainted on every event (reduced motion holds poses, crossfades only).
      const still = () => {
        if (clock.current === 0) clock.current = 1.2;
        const t = clock.current;
        measureHome(true);
        space();
        sync(t);
        const f = decide(t, 1 / 60, true);
        const look = lookOf(f, t);
        settlePew(B, t, mood, look.x, look.y);
        away = parked;
        glide.jump(home.x, home.y, home.k);
        sat.current.swarm?.advance(t, 0, mode);
        sat.current.orbit?.advance(t, 0, mode);
        drawSlot(t);
        drawOverlay(t);
      };
      repaint.current = still;
      still();
      if (!bus || typeof window === "undefined") return () => void (repaint.current = () => undefined);
      // Still, but her world can move (a panel opens, the sidebar collapses, the page scrolls): repaint once per change.
      let queued = 0;
      const again = () => {
        if (!queued) queued = requestAnimationFrame(() => ((queued = 0), still()));
      };
      const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(again) : null;
      const watched = [document.querySelector("[data-vera-bounds]"), canvas.parentElement].filter((e): e is Element => !!e);
      for (const el of watched) ro?.observe(el);
      window.addEventListener("resize", again);
      document.addEventListener("scroll", again, { capture: true, passive: true });
      return () => {
        repaint.current = () => undefined;
        if (queued) cancelAnimationFrame(queued);
        ro?.disconnect();
        window.removeEventListener("resize", again);
        document.removeEventListener("scroll", again, { capture: true });
      };
    }
    repaint.current = () => undefined;
    let last = performance.now();
    let sinceDraw = 1;
    const minGap = S < HALF_RATE_BELOW ? 1 / 31 : 1 / 61;
    measureHome(true);
    glide.jump(home.x, home.y, home.k);
    const tick = (now: number) => {
      const dt = Math.min(1 / 30, Math.max(0.001, (now - last) / 1000));
      last = now;
      clock.current += dt;
      const t = clock.current;
      const Lv = live.current;
      sync(t);
      const f = decide(t, dt, false);
      B.voice = mood === "talking" && Lv.outputLevel ? Lv.outputLevel() : -1;
      B.hear = mood === "listening" && Lv.inputLevel ? Lv.inputLevel() : -1;
      const look = lookOf(f, t);
      advancePew(B, t, dt, mood, look.x, look.y);
      // Locomotion: glide out to the spot, or home (tracking her slot as the page scrolls).
      const to = travelTarget(f);
      if (!f.locomotion) to0 = null;
      const dest = to ?? (away ? { x: home.x, y: home.y, s: home.k } : null);
      const leg = to ? (to0?.id ?? "point") : away ? "home" : "";
      if (leg !== legKey) {
        legKey = leg;
        // A leg whose straight line would cross text: she winks out and reappears there instead.
        blink = !!dest && crossesContent(glide.x.x, glide.y.x, R * glide.s.x * 1.18, dest.x, dest.y, R * dest.s * 1.18) ? "out" : "";
      }
      if (dest) {
        away = true;
        // Parked (no room at her slot): she stays put on her free spot, following it without flying over text.
        if (!to && parked && glide.s.x > home.k * 0.5) glide.jump(home.x, home.y, home.k);
        // Professional: no travel across content, so back home from a spot is a cut, not a flight.
        else if (!to && mode !== "full") {
          glide.jump(home.x, home.y, home.k);
          away = parked;
        }
        else if (blink === "out") {
          glide.step(glide.x.x, glide.y.x, 0, S * glide.s.x, dt);
          if (glide.s.x < dest.s * 0.06) {
            glide.jump(dest.x, dest.y, Math.max(0, glide.s.x));
            blink = "";
          }
        } else glide.step(dest.x, dest.y, dest.s, S * Math.max(0, glide.s.x), dt);
        if (!to && glide.settled(home.x, home.y, home.k)) away = parked;
      } else if (parked) {
        away = true;
        glide.jump(home.x, home.y, home.k);
      } else glide.jump(home.x, home.y, home.k);
      if (overlay.current) {
        space();
        const sw = sat.current.swarm;
        (sw as { place?: (o: { x: number; y: number; r: number }) => void } | null)?.place?.(away ? { x: glide.x.x, y: glide.y.x - glide.hop, r: Math.max(2, R * glide.s.x) } : { x: home.x, y: home.y, r: home.r });
        sw?.advance(t, dt, mode);
        sat.current.orbit?.advance(t, dt, mode);
      }
      sinceDraw += dt;
      if (sinceDraw >= minGap) {
        sinceDraw = 0;
        const t0 = performance.now();
        if (!(away && slotClear)) drawSlot(t);
        const t1 = performance.now();
        drawOverlay(t);
        const t2 = performance.now();
        veraPerf.paintMs = veraPerf.frames === 0 ? t2 - t0 : veraPerf.paintMs * 0.95 + (t2 - t0) * 0.05;
        veraPerf.overlayMs = veraPerf.overlayMs * 0.95 + (t2 - t1) * 0.05;
        veraPerf.frameMs = veraPerf.frameMs * 0.95 + dt * 1000 * 0.05;
        veraPerf.frames++;
      }
    };
    return onFrame(tick);
    // While still, a change of state or prop repaints the settled pose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [S, dpr, animate, body, mode, bus, animate ? "" : state, animate ? "" : prop, animate ? "" : moodOverride]);

  // Pointer: as Pew's gestures. Press dents, a drag spins, a tap pokes (and presses).
  const drag = useRef<{ id: number; x: number; y: number; at: number; moved: number } | null>(null);
  const local = (e: PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * S, y: ((e.clientY - r.top) / r.height) * S };
  };
  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    const { x, y } = local(e);
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x, y, at: performance.now(), moved: 0 };
    const { B, L } = body();
    touchPew(B, x, y, true);
    L.lastInteract = B.last;
  };
  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const { x, y } = local(e);
    hover.current = { x: Math.max(-1, Math.min(1, (x / S - 0.5) * 2.4)), y: Math.max(-1, Math.min(1, (y / S - 0.5) * 2.4)) };
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const now = performance.now();
    d.moved += Math.hypot(x - d.x, y - d.y);
    const { B, L } = body();
    touchPew(B, x, y, true);
    if (d.moved > 4) dragPew(B, x - d.x, y - d.y, Math.max(1 / 120, (now - d.at) / 1000));
    L.lastInteract = B.last;
    d.x = x;
    d.y = y;
    d.at = now;
  };
  const end = (e: PointerEvent<HTMLCanvasElement>, cancelled: boolean) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    const { B } = body();
    const { x, y } = local(e);
    touchPew(B, x, y, false);
    releasePew(B);
    if (!cancelled && d.moved <= 4) {
      pokePew(B, x, y);
      personalityInput.poke(clock.current);
      live.current.onPress?.();
    }
    if (!animate) repaint.current();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLCanvasElement>) => {
    if (!onPress || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    pokePew(body().B, S / 2, S * 0.47);
    onPress();
  };

  const canvas = (
    <canvas
      ref={canvasRef}
      className={className}
      role={onPress ? "button" : "img"}
      aria-label={label}
      data-vera-self={bus ? "" : undefined}
      tabIndex={onPress ? 0 : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerLeave={() => void (hover.current = null)}
      onPointerUp={(e) => end(e, false)}
      onPointerCancel={(e) => end(e, true)}
      onKeyDown={onKeyDown}
      style={{ width: S, height: S, display: "block", touchAction: "none", cursor: onPress ? "pointer" : "grab", ...style }}
    />
  );
  if (!bus) return canvas;
  return (
    <>
      {canvas}
      {typeof document !== "undefined"
        ? createPortal(
            <div role="status" aria-live="polite" className="vera-status" style={SR_ONLY}>
              {status}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
