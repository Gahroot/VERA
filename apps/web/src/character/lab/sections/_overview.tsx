/**
 * Lab overview: VERA in every state, every accessory, and a combination
 * builder (state × accessory per slot × form × mode), with links to every
 * section. Everything here is a synthetic Lab preview: no real events.
 *
 * URL: ?section=_overview&state=thinking&form=morph&shape=card&p=1&mode=professional&wear=head:crown,hand:magnifier
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { PEW_BODY_CY, advancePew, makePewBody, paintPew, settlePew, type PewBody, type PewMood } from "../../engine";
import { VeraCharacter } from "../../Vera";
import { VERA_PEW, VERA_STATES, type VeraState } from "../../veraLife";
import type { AccessoryAnim, AccessorySlot, FormState, MotionMode } from "../../kernel/types";
import { ACCESSORIES, ACCESSORY_SLOTS, accessoryById, makeAccessoryAnim, makeBodyTracker, stepAccessory, trackBody } from "../../accessories";
import type { BodyTracker } from "../../accessories/runtime";
import { formPainter, formScale } from "../../transform";
import { BoxPainter, createLabPainter, type LabPainter } from "../../swarm/labKit";

export const title = "Overview";
export const provenance = "LAB · synthetic previews · states, accessories and forms set here, never from or to the real app";

const GOLD = "#F5C451";
const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";
const DIM = "#8A8A90";

/** How each app state reads as an engine mood (as veraLife maps it, without the idle life). */
const STATE_MOOD: Record<VeraState, PewMood> = {
  idle: "idle",
  listening: "listening",
  thinking: "thinking",
  speaking: "talking",
  found: "happy",
  concerned: "worried",
  skeptical: "skeptical",
  offline: "sleepy",
};

const SECTIONS = Object.keys(import.meta.glob("./*.tsx"))
  .map((p) => p.replace("./", "").replace(".tsx", ""))
  .filter((n) => n !== "_overview")
  .sort();

const SLOT_ORDER: Record<AccessorySlot, number> = { ground: 0, body: 1, face: 2, head: 3, hand: 4, orbit: 5 };

type FormKind = "body" | "squash" | "dissolve" | "reconstruct" | "split" | "merge" | "morph";
const FORM_KINDS: FormKind[] = ["body", "squash", "dissolve", "reconstruct", "split", "merge", "morph"];
const SHAPES = ["card", "ring", "beacon", "sphere"] as const;

function formOf(kind: FormKind, p: number, shape: (typeof SHAPES)[number]): FormState {
  switch (kind) {
    case "body":
      return { kind: "body" };
    case "squash":
      return { kind: "squash", sx: 1 + 0.2 * p, sy: 1 - 0.2 * p };
    case "dissolve":
    case "reconstruct":
      return { kind, progress: p, seed: 3 };
    case "split":
    case "merge":
      return { kind, count: 4, progress: p };
    case "morph":
      return { kind: "morph", shape, progress: p };
  }
}

/** One VERA in a canvas cell: mood, worn accessories, form, mode. Shared by the grid and the builder. */
interface Cell {
  B: PewBody;
  S: number;
  x: number;
  y: number;
  mood: PewMood;
  wear: string[];
  form: FormState;
  anims: Map<string, AccessoryAnim>;
  tracker: BodyTracker;
  label: string;
}

function makeCell(S: number, x: number, y: number, mood: PewMood, wear: string[], label: string, seed: number): Cell {
  return { B: makePewBody(S, seed), S, x, y, mood, wear, form: { kind: "body" }, anims: new Map(), tracker: makeBodyTracker(), label };
}

function stepCell(c: Cell, t: number, dt: number, mode: MotionMode) {
  if (mode === "reduced") settlePew(c.B, t, c.mood);
  else advancePew(c.B, t, dt, c.mood, Math.sin(t * 0.5 + c.x) * 0.1, Math.sin(t * 0.37) * 0.06);
  for (const id of c.wear) if (!c.anims.has(id)) c.anims.set(id, makeAccessoryAnim());
  for (const [id, a] of c.anims) {
    const def = accessoryById(id);
    const on = c.wear.includes(id) && !(mode === "professional" && def?.playful);
    if (!def || !stepAccessory(def, a, on, t, mode === "reduced" ? 1 : dt)) c.anims.delete(id);
  }
}

function paintCell(P: LabPainter, box: BoxPainter, c: Cell, t: number, dt: number, mode: MotionMode) {
  const form: FormState = mode === "reduced" ? { kind: "body" } : c.form;
  const k = formScale(form);
  box.k = k;
  box.ax = c.S / 2;
  box.ay = c.S * 0.86;
  box.ox = c.x;
  box.oy = c.y + c.S * 0.86 - c.S / 2;
  const FP = formPainter(box, form, t, { cx: c.S / 2, cy: c.S * PEW_BODY_CY, R: c.S * 0.29 });
  paintPew(c.B, t, c.mood, VERA_PEW, FP, (F) => {
    const bv = trackBody(c.tracker, F, dt);
    const list = [...c.anims.entries()].map(([id, a]) => [accessoryById(id)!, a] as const).sort((x, y) => SLOT_ORDER[x[0].slot] - SLOT_ORDER[y[0].slot]);
    for (const [def, a] of list) {
      a.bodyVel = bv;
      def.paint(F, a, VERA_PEW, box);
    }
  });
  if (c.label) P.text(c.x, c.y + c.S * 0.5 + 10, c.label.toUpperCase(), 10, [150, 132, 96], 1, "center");
}

/** A canvas of cells driven by one rAF loop. */
function CellCanvas({ w, h, cells, mode = "full", testid }: { w: number; h: number; cells: () => Cell[]; mode?: MotionMode; testid?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef({ cells, mode });
  live.current = { cells, mode };
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const P = createLabPainter(ctx);
    const box = new BoxPainter(P);
    let t = 1;
    let last = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const dt = Math.min(1 / 30, Math.max(0.001, (now - last) / 1000));
      last = now;
      t += dt;
      const { cells: get, mode: m } = live.current;
      const list = get();
      P.begin(dpr);
      for (const c of list) {
        stepCell(c, t, dt, m);
        paintCell(P, box, c, t, dt, m);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [w, h]);
  return <canvas ref={ref} aria-hidden="true" data-testid={testid} style={{ width: w, height: h, display: "block" }} />;
}

function H({ children }: { children: string }) {
  return <h2 style={{ font: `12px ${MONO}`, letterSpacing: "0.2em", textTransform: "uppercase", color: GOLD, margin: "28px 0 10px", fontWeight: 600 }}>{children}</h2>;
}

const pill = (on = false) =>
  ({ background: on ? GOLD : "#141416", color: on ? "#0A0A0C" : "#F2F2F0", border: "1px solid #26262A", borderRadius: 8, padding: "5px 9px", font: `11px ${MONO}`, textTransform: "uppercase", letterSpacing: "0.1em", cursor: "pointer", textDecoration: "none" }) as const;
const field = { display: "grid", gap: 4, font: `10px ${MONO}`, letterSpacing: "0.14em", textTransform: "uppercase", color: DIM } as const;
const select = { background: "#141416", color: "#F2F2F0", border: "1px solid #26262A", borderRadius: 6, padding: "4px 6px", font: `12px ${MONO}` } as const;

function parseWear(s: string | null): Partial<Record<AccessorySlot, string>> {
  const out: Partial<Record<AccessorySlot, string>> = {};
  for (const part of (s ?? "").split(",")) {
    const [slot, id] = part.split(":");
    if (slot && id && ACCESSORY_SLOTS.includes(slot as AccessorySlot) && accessoryById(id)) out[slot as AccessorySlot] = id;
  }
  return out;
}

export default function Overview() {
  const q = useMemo(() => new URLSearchParams(location.search), []);
  const [state, setState] = useState<VeraState>((VERA_STATES as readonly string[]).includes(q.get("state") ?? "") ? (q.get("state") as VeraState) : "thinking");
  const [wear, setWear] = useState<Partial<Record<AccessorySlot, string>>>(() => parseWear(q.get("wear") ?? "face:glasses"));
  const [formKind, setFormKind] = useState<FormKind>((q.get("form") as FormKind) ?? "body");
  const [shape, setShape] = useState<(typeof SHAPES)[number]>((q.get("shape") as (typeof SHAPES)[number]) ?? "card");
  const [p, setP] = useState(Number(q.get("p") ?? 0.5));
  const [mode, setMode] = useState<MotionMode>((q.get("mode") as MotionMode) ?? "full");

  // Accessories grid: one cell per accessory.
  const COLS = 8;
  const CW = 118;
  const accCells = useMemo(() => ACCESSORIES.map((a, i) => makeCell(96, (i % COLS) * CW + CW / 2, Math.floor(i / COLS) * 132 + 54, "idle", [a.id], a.label ?? a.id, 11 + i)), []);
  const accRows = Math.ceil(ACCESSORIES.length / COLS);

  // Builder: one big VERA.
  const builder = useMemo(() => makeCell(300, 180, 170, "thinking", [], "", 5), []);
  builder.mood = STATE_MOOD[state];
  builder.wear = Object.values(wear).filter((x): x is string => !!x);
  builder.form = formOf(formKind, p, shape);
  const hidden = mode === "professional" ? builder.wear.filter((id) => accessoryById(id)?.playful) : [];

  return (
    <div style={{ maxWidth: 1100 }}>
      <p style={{ margin: 0, color: DIM, fontSize: 13, lineHeight: 1.5 }}>
        Every preview on this page is a <strong style={{ color: GOLD }}>synthetic Lab preview</strong>. Sections that replay <strong style={{ color: GOLD }}>recorded real runs</strong> say so in their banner.
      </p>
      <nav style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 12 }} aria-label="Lab sections">
        {SECTIONS.map((n) => (
          <a key={n} href={`?section=${n}`} style={pill(false)}>
            {n} →
          </a>
        ))}
      </nav>

      <H>States · the real component</H>
      <div style={{ display: "grid", gridTemplateColumns: `repeat(${VERA_STATES.length}, 1fr)`, gap: 8 }}>
        {VERA_STATES.map((s) => (
          <figure key={s} style={{ margin: 0, display: "grid", justifyItems: "center", gap: 4 }}>
            <VeraCharacter size={120} state={s} label={`VERA, ${s}`} />
            <figcaption style={{ font: `10px ${MONO}`, letterSpacing: "0.14em", textTransform: "uppercase", color: DIM }}>{s}</figcaption>
          </figure>
        ))}
      </div>

      <H>{`Accessories · ${ACCESSORIES.length}`}</H>
      <CellCanvas w={COLS * CW} h={accRows * 132} cells={() => accCells} testid="overview-accessories" />

      <H>Combination builder</H>
      <div style={{ display: "flex", gap: 24, alignItems: "flex-start", flexWrap: "wrap" }}>
        <div style={{ border: "1px dashed #26262A", borderRadius: 12, background: "#0A0A0C" }}>
          <CellCanvas w={360} h={340} cells={() => [builder]} mode={mode} testid="overview-builder" />
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(150px, 1fr))", gap: 12, minWidth: 340 }}>
          <label style={field}>
            State
            <select style={select} value={state} onChange={(e) => setState(e.target.value as VeraState)}>
              {VERA_STATES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <label style={field}>
            Mode
            <select style={select} value={mode} onChange={(e) => setMode(e.target.value as MotionMode)}>
              <option value="full">full</option>
              <option value="professional">professional</option>
              <option value="reduced">reduced</option>
            </select>
          </label>
          {ACCESSORY_SLOTS.map((slot) => (
            <label key={slot} style={field}>
              {slot}
              <select style={select} value={wear[slot] ?? ""} onChange={(e) => setWear((w) => ({ ...w, [slot]: e.target.value || undefined }))}>
                <option value="">none</option>
                {ACCESSORIES.filter((a) => a.slot === slot).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                    {a.playful ? " ·playful" : ""}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <label style={field}>
            Form
            <select style={select} value={formKind} onChange={(e) => setFormKind(e.target.value as FormKind)}>
              {FORM_KINDS.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </label>
          {formKind === "morph" ? (
            <label style={field}>
              Shape
              <select style={select} value={shape} onChange={(e) => setShape(e.target.value as (typeof SHAPES)[number])}>
                {SHAPES.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
          ) : (
            <span />
          )}
          {formKind !== "body" && (
            <label style={{ ...field, gridColumn: "1 / -1" }}>
              {`Form progress · ${p.toFixed(2)}`}
              <input type="range" min={0} max={1} step={0.01} value={p} onChange={(e) => setP(Number(e.target.value))} />
            </label>
          )}
          <p style={{ gridColumn: "1 / -1", margin: 0, color: DIM, fontSize: 12, lineHeight: 1.5 }}>
            {mode === "reduced" ? "Reduced motion: a still pose, no forms or particles. " : ""}
            {hidden.length ? `Professional mode hides playful accessories: ${hidden.join(", ")}.` : ""}
          </p>
        </div>
      </div>
    </div>
  );
}
