/**
 * Lab-only stage for the orbit and personality sections: VERA painted by the
 * engine, driven by the kernel's Director (core + orbit + personality
 * triggers), with the Orbit around her and personality props drawn from the
 * accessories library or PERSONALITY_FX. Not used by the app.
 */
import { useEffect, useRef, type CSSProperties, type PointerEvent } from "react";
import { PEW_BODY_CY, advancePew, makePewBody, paintPew, pokePew, type PewBody, type PewMood } from "../engine";
import type { PewExpression } from "../engineBody";
import { createCanvasPainter } from "../canvasPainter";
import { VERA_PEW } from "../veraLife";
import { Director, coreTriggers, type DirectorFrame } from "../kernel";
import type { AccessoryAnim, AccessoryDef, BehaviorTrigger, KnowledgeObject, MotionMode, VeraEvent } from "../kernel/types";
import { ACCESSORIES, makeAccessoryAnim, stepAccessory } from "../accessories";
import { PERSONALITY_FX } from "../personality/fx";
import { Orbit, orbitTriggers } from "./index";

const DEFS = new Map<string, AccessoryDef>([...ACCESSORIES, ...PERSONALITY_FX].map((d) => [d.id, d]));
const SLOT_ORDER = ["ground", "body", "face", "head", "hand", "orbit"] as const;

export interface StageApi {
  director: Director;
  orbit: Orbit;
  emit(e: VeraEvent): void;
  t(): number;
  frame(): DirectorFrame | null;
  /** VERA's centre and body radius on the stage (px). */
  origin: { x: number; y: number; r: number };
}

export interface LabStageProps {
  width: number;
  height: number;
  /** VERA's box size (px). */
  size: number;
  mode: MotionMode;
  triggers: BehaviorTrigger[];
  onReady?: (api: StageApi) => void;
  onPoke?: (t: number) => void;
  onPick?: (k: KnowledgeObject) => void;
  /** Dim the whole stage a little (evening lamp preview). */
  dim?: number;
  style?: CSSProperties;
}

function toPewExpr(f: DirectorFrame): PewExpression {
  const x = f.expression;
  return {
    browL: x.browL,
    browR: x.browR,
    squintL: x.squintL,
    squintR: x.squintR,
    smile: x.smile,
    dartX: x.eyeDart.x,
    dartY: x.eyeDart.y,
    blink: x.blink,
    glow: x.glowBoost,
    alert: x.tint === "alert" ? f.tintAmount : 0,
    good: x.tint === "good" ? f.tintAmount : 0,
  };
}

export function LabStage({ width, height, size, mode, triggers, onReady, onPoke, onPick, dim = 0, style }: LabStageProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef({ mode, onPoke, onPick, dim });
  live.current = { mode, onPoke, onPick, dim };
  const api = useRef<StageApi | null>(null);
  const cursor = useRef<{ x: number; y: number } | null>(null);
  const body = useRef<PewBody | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const P = createCanvasPainter(ctx);
    const B = makePewBody(size);
    body.current = B;
    const director = new Director({ mode: live.current.mode, triggers: [...coreTriggers(), ...orbitTriggers, ...triggers], isPlayful: (id) => DEFS.get(id)?.playful ?? false });
    const orbit = new Orbit();
    const ox = (width - size) / 2;
    const oy = (height - size) / 2 + size * 0.04;
    let t = 0;
    let last = performance.now();
    let raf = 0;
    let frame: DirectorFrame | null = null;
    let nodKind = false;
    const origin = { x: width / 2, y: oy + size * PEW_BODY_CY, r: size * 0.29 };
    const anims = new Map<string, AccessoryAnim>();
    const emit = (e: VeraEvent) => {
      director.emit(e);
      orbit.sync(director.world, t);
    };
    api.current = { director, orbit, emit, t: () => t, frame: () => frame, origin };
    onReady?.(api.current);
    const tick = (now: number) => {
      const dt = Math.min(1 / 30, Math.max(0.001, (now - last) / 1000));
      last = now;
      t += dt;
      const L = live.current;
      if (director.mode !== L.mode) director.setMode(L.mode);
      director.self = { x: origin.x, y: origin.y, r: origin.r };
      director.cursor = cursor.current;
      frame = director.frame(t, dt);
      const mood: PewMood = frame.mood ?? "idle";
      B.expr = toPewExpr(frame);
      const g = frame.gaze;
      const idleX = Math.sin(t * 0.5) * 0.1;
      const idleY = Math.sin(t * 0.37) * 0.06;
      const lx = g ? g.x * g.w + idleX * (1 - g.w) : idleX;
      const ly = g ? g.y * g.w + idleY * (1 - g.w) : idleY;
      const ge = frame.gesture;
      if (ge?.kind === "nod" && ge.amount > 0.2 && !nodKind) B.nodAt = t;
      nodKind = ge?.kind === "nod" && ge.amount > 0.2;
      if (L.mode === "reduced") advancePew(B, t, Math.min(dt, 1 / 60), mood, lx, ly);
      else advancePew(B, t, dt, mood, lx, ly);
      orbit.advance(t, dt, L.mode);

      // Accessories the director asks for, per slot.
      const want = new Set<string>();
      for (const s of SLOT_ORDER) {
        const u = frame.accessories[s];
        if (u && DEFS.has(u.id)) want.add(u.id);
      }
      for (const id of want) if (!anims.has(id)) anims.set(id, makeAccessoryAnim());
      for (const [id, a] of anims) {
        const def = DEFS.get(id)!;
        for (const s of SLOT_ORDER) {
          const u = frame.accessories[s];
          if (u?.id === id && u.params) Object.assign(a.params, u.params);
        }
        if (!stepAccessory(def, a, want.has(id), t, dt)) anims.delete(id);
      }

      P.begin(dpr);
      if (L.dim > 0) {
        ctx.globalAlpha = L.dim;
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, width, height);
        ctx.globalAlpha = 1;
      }
      orbit.paint(P, origin, t, "back");
      ctx.save();
      // Gestures the engine doesn't do itself: tilt, lean, bounce, shrug.
      let gx = 0;
      let gy = 0;
      let rot = 0;
      if (ge?.kind === "tilt") rot = ge.angle;
      else if (ge?.kind === "lean") {
        gx = ge.x * origin.r * 0.18;
        gy = ge.y * origin.r * 0.12;
        rot = ge.x * 0.06;
      } else if (ge?.kind === "bounce") gy = -ge.amount * origin.r * 0.25;
      else if (ge?.kind === "shrug") gy = -ge.amount * origin.r * 0.08;
      ctx.translate(origin.x + gx, origin.y + gy);
      ctx.rotate(rot);
      ctx.translate(-origin.x + ox, -origin.y + oy);
      paintPew(B, t, mood, VERA_PEW, P, (F) => {
        for (const s of SLOT_ORDER)
          for (const [id, a] of anims) {
            const def = DEFS.get(id)!;
            if (def.slot === s) def.paint(F, a, VERA_PEW, P);
          }
      });
      ctx.restore();
      orbit.paint(P, origin, t, "front");
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width, height, size]);

  const local = (e: PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * width, y: ((e.clientY - r.top) / r.height) * height };
  };
  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      style={{ width, height, display: "block", background: "#0A0A0C", borderRadius: 16, border: "1px solid #1C1C20", cursor: "crosshair", touchAction: "none", ...style }}
      onPointerMove={(e) => {
        const p = local(e);
        cursor.current = p;
        const k = api.current?.orbit.hit(p.x, p.y) ?? null;
        e.currentTarget.style.cursor = k ? "pointer" : "crosshair";
      }}
      onPointerLeave={() => void (cursor.current = null)}
      onPointerDown={(e) => {
        const p = local(e);
        const a = api.current;
        if (!a) return;
        const k = a.orbit.hit(p.x, p.y);
        if (k) return live.current.onPick?.(k);
        const ox = (width - size) / 2;
        const oy = (height - size) / 2 + size * 0.04;
        const bx = p.x - ox;
        const by = p.y - oy;
        if (Math.hypot(p.x - a.origin.x, p.y - a.origin.y) < a.origin.r * 1.1) {
          live.current.onPoke?.(a.t());
          if (body.current) pokePew(body.current, bx, by);
        }
      }}
    />
  );
}
