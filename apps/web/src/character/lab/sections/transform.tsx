/**
 * Lab: VERA's form transforms on a big VERA. Every FormState with its
 * parameters on sliders (or auto-play), drawn through `formPainter` exactly
 * as the overlay does. Lab-only: no real events.
 *
 * URL: ?section=transform&kind=dissolve&p=0.5&seed=3&shape=card&count=4&sx=1.1&sy=0.9&play=0&mood=idle
 */
import { useEffect, useRef, useState } from "react";
import { PEW_BODY_CY, PEW_MOODS, advancePew, makePewBody, paintPew, type PewMood } from "../../engine";
import type { FormState } from "../../kernel/types";
import { VERA_PEW } from "../../veraLife";
import { formPainter, formScale, formStats } from "../../transform";
import { BoxPainter, createLabPainter } from "../../swarm/labKit";

export const title = "Transform";
export const provenance = "LAB · synthetic · form states come from these controls, not from real events";

type Kind = FormState["kind"];
const KINDS: Kind[] = ["body", "squash", "dissolve", "reconstruct", "split", "merge", "morph"];
const SHAPES = ["card", "ring", "beacon", "sphere"] as const;
type Shape = (typeof SHAPES)[number];

interface Params {
  kind: Kind;
  p: number;
  seed: number;
  shape: Shape;
  count: number;
  sx: number;
  sy: number;
  play: boolean;
  mood: PewMood;
}

function formOf(q: Params): FormState {
  switch (q.kind) {
    case "body":
      return { kind: "body" };
    case "squash":
      return { kind: "squash", sx: q.sx, sy: q.sy };
    case "dissolve":
    case "reconstruct":
      return { kind: q.kind, progress: q.p, seed: q.seed };
    case "split":
    case "merge":
      return { kind: q.kind, count: q.count, progress: q.p };
    case "morph":
      return { kind: "morph", shape: q.shape, progress: q.p };
  }
}

const perf = { paintMs: 0, motes: 0 };
(globalThis as { __formPerf?: typeof perf }).__formPerf = perf;

function initial(): Params {
  const u = new URLSearchParams(location.search);
  const num = (k: string, d: number) => (u.has(k) ? Number(u.get(k)) : d);
  const kind = (u.get("kind") as Kind) ?? "dissolve";
  const shape = (u.get("shape") as Shape) ?? "card";
  return {
    kind: KINDS.includes(kind) ? kind : "dissolve",
    p: num("p", 0.5),
    seed: num("seed", 3),
    shape: SHAPES.includes(shape) ? shape : "card",
    count: num("count", 4),
    sx: num("sx", 1.15),
    sy: num("sy", 0.85),
    play: u.get("play") === "1",
    mood: (u.get("mood") as PewMood) ?? "idle",
  };
}

export default function TransformLab() {
  const [q, setQ] = useState<Params>(initial);
  const live = useRef(q);
  live.current = q;
  const ref = useRef<HTMLCanvasElement>(null);
  const [readout, setReadout] = useState("");
  const SIZE = 560;
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = SIZE * dpr;
    canvas.height = SIZE * dpr;
    const P = createLabPainter(ctx);
    const box = new BoxPainter(P);
    const S = 360;
    const B = makePewBody(S, 5);
    let t = 0;
    let last = performance.now();
    let raf = 0;
    let frames = 0;
    const tick = (now: number) => {
      const dt = Math.min(1 / 30, Math.max(0.001, (now - last) / 1000));
      last = now;
      t += dt;
      const p = live.current;
      advancePew(B, t, dt, p.mood, Math.sin(t * 0.5) * 0.1, Math.sin(t * 0.37) * 0.06);
      let shown = p;
      if (p.play) {
        // Auto-play: a 0→1 sweep, held a moment at each end.
        const c = (t % 4.4) / 4.4;
        shown = { ...p, p: Math.min(1, Math.max(0, (c - 0.1) / 0.75)) };
      }
      const form = formOf(shown);
      const t0 = performance.now();
      P.begin(dpr);
      const k = formScale(form);
      box.k = k;
      box.ax = S / 2;
      box.ay = S * 0.86;
      box.ox = SIZE / 2;
      box.oy = SIZE * 0.5 + S * 0.36;
      const cx = box.ox;
      const cy = box.oy + (S * PEW_BODY_CY - S * 0.86) * k;
      const FP = formPainter(box, form, t, { cx: (cx - box.ox) / k + box.ax, cy: (cy - box.oy) / k + box.ay, R: S * 0.29 });
      paintPew(B, t, p.mood, VERA_PEW, FP);
      const ms = performance.now() - t0;
      perf.paintMs = frames++ === 0 ? ms : perf.paintMs * 0.9 + ms * 0.1;
      perf.motes = formStats.motes;
      if (frames % 20 === 0) setReadout(`paint ${perf.paintMs.toFixed(2)} ms · motes ${formStats.motes}/${formStats.poolSize} · scale ${k.toFixed(2)}${p.play ? ` · p ${"progress" in form ? form.progress.toFixed(2) : "–"}` : ""}`);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const set = (patch: Partial<Params>) => setQ((o) => ({ ...o, ...patch }));
  const slider = (label: string, key: "p" | "seed" | "count" | "sx" | "sy", min: number, max: number, step: number) => (
    <label style={row}>
      <span style={{ width: 90 }}>{label}</span>
      <input type="range" min={min} max={max} step={step} value={q[key]} onChange={(e) => set({ [key]: Number(e.target.value) } as Partial<Params>)} style={{ flex: 1 }} />
      <code style={{ width: 44, textAlign: "right" }}>{q[key].toFixed(step < 1 ? 2 : 0)}</code>
    </label>
  );
  return (
    <div style={{ display: "flex", gap: 24, alignItems: "flex-start", flexWrap: "wrap" }}>
      <canvas ref={ref} aria-hidden="true" style={{ width: SIZE, height: SIZE, background: "#0A0A0C", border: "1px dashed #26262A", borderRadius: 12 }} />
      <div style={{ width: 360, display: "grid", gap: 12 }}>
        <p style={{ margin: 0, color: "#9A9AA0", fontSize: 12 }}>Lab: form transforms driven by these controls, not by real events.</p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {KINDS.map((k) => (
            <button key={k} type="button" onClick={() => set({ kind: k })} style={chip(k === q.kind)}>
              {k}
            </button>
          ))}
        </div>
        {q.kind === "morph" && (
          <div style={{ display: "flex", gap: 6 }}>
            {SHAPES.map((s) => (
              <button key={s} type="button" onClick={() => set({ shape: s })} style={chip(s === q.shape)}>
                {s}
              </button>
            ))}
          </div>
        )}
        {q.kind !== "body" && q.kind !== "squash" && slider("progress", "p", 0, 1, 0.01)}
        {(q.kind === "dissolve" || q.kind === "reconstruct") && slider("seed", "seed", 0, 40, 1)}
        {(q.kind === "split" || q.kind === "merge") && slider("count", "count", 1, 8, 1)}
        {q.kind === "squash" && slider("sx", "sx", 0.6, 1.4, 0.01)}
        {q.kind === "squash" && slider("sy", "sy", 0.6, 1.4, 0.01)}
        <label style={row}>
          <input type="checkbox" checked={q.play} onChange={(e) => set({ play: e.target.checked })} /> auto-play progress 0 → 1
        </label>
        <label style={row}>
          <span style={{ width: 90 }}>mood</span>
          <select value={q.mood} onChange={(e) => set({ mood: e.target.value as PewMood })}>
            {PEW_MOODS.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <code style={{ color: "#9A9AA0", fontSize: 12 }}>{readout}</code>
      </div>
    </div>
  );
}

const row = { display: "flex", gap: 8, alignItems: "center", fontSize: 13 } as const;
function chip(on: boolean) {
  return { background: on ? "#F5C451" : "#141416", color: on ? "#0A0A0C" : "#F2F2F0", border: "1px solid #26262A", borderRadius: 8, padding: "5px 9px", font: "12px ui-monospace, monospace", cursor: "pointer" } as const;
}
