/**
 * Lab: VERA's accessories. Every accessory on her at 96 px with enter/exit,
 * a 420 px stage for one accessory or a combination (one per slot), a mood
 * picker and the professional-mode toggle (hides playful ones). Lab-only: it
 * drives the accessories itself, no real events.
 *
 * URL: ?section=accessories&focus=<id>&mood=<mood>&pro=1&combo=head:crown,hand:baton
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { PEW_MOODS, advancePew, makePewBody, paintPew, type PewMood } from "../../engine";
import { createCanvasPainter } from "../../canvasPainter";
import { VERA_PEW } from "../../veraLife";
import type { AccessoryAnim, AccessorySlot } from "../../kernel/types";
import { ACCESSORIES, ACCESSORY_SLOTS, accessoryById, makeAccessoryAnim, makeBodyTracker, stepAccessory, trackBody } from "../../accessories";

export const title = "Accessories";

const SLOT_ORDER: Record<AccessorySlot, number> = { ground: 0, body: 1, face: 2, head: 3, hand: 4, orbit: 5 };

/** Rolling per-accessory paint cost (ms) on the 420 px stage. */
const accPerf: Record<string, number> = {};
(globalThis as { __accPerf?: Record<string, number> }).__accPerf = accPerf;

function LabVera({ size, wear, mood, measure = false, replay = 0 }: { size: number; wear: string[]; mood: PewMood; measure?: boolean; replay?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef({ wear, mood });
  live.current = { wear, mood };
  const anims = useRef(new Map<string, AccessoryAnim>());
  useEffect(() => {
    // Replay: restart every worn accessory's enter.
    for (const a of anims.current.values()) {
      a.enter = 0;
      a.age = 0;
      a.params._ev = 0;
    }
  }, [replay]);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    const painter = createCanvasPainter(ctx);
    const B = makePewBody(size);
    const tracker = makeBodyTracker();
    let t = 0;
    let last = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const dt = Math.min(1 / 30, Math.max(0.001, (now - last) / 1000));
      last = now;
      t += dt;
      const { wear: w, mood: m } = live.current;
      advancePew(B, t, dt, m, Math.sin(t * 0.5) * 0.15, Math.sin(t * 0.37) * 0.08);
      const A = anims.current;
      for (const id of w) if (!A.has(id)) A.set(id, makeAccessoryAnim());
      for (const [id, a] of A) {
        const def = accessoryById(id);
        if (!def || !stepAccessory(def, a, w.includes(id), t, dt)) A.delete(id);
      }
      painter.begin(dpr);
      paintPew(B, t, m, VERA_PEW, painter, (F) => {
        const bv = trackBody(tracker, F, dt);
        const list = [...A.entries()].map(([id, a]) => [accessoryById(id)!, a] as const).sort((x, y) => SLOT_ORDER[x[0].slot] - SLOT_ORDER[y[0].slot]);
        for (const [def, a] of list) {
          a.bodyVel = bv;
          if (measure) {
            const t0 = performance.now();
            def.paint(F, a, VERA_PEW, painter);
            const ms = performance.now() - t0;
            accPerf[def.id] = accPerf[def.id] === undefined ? ms : accPerf[def.id]! * 0.95 + ms * 0.05;
          } else def.paint(F, a, VERA_PEW, painter);
        }
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [size, measure]);
  return <canvas ref={ref} aria-hidden="true" data-acc-canvas={size} style={{ width: size, height: size, display: "block" }} />;
}

const btn = (on = false) => ({ background: on ? "#F5C451" : "#141416", color: on ? "#0A0A0C" : "#F2F2F0", border: "1px solid #26262A", borderRadius: 6, padding: "4px 8px", font: "11px ui-monospace, monospace", cursor: "pointer" }) as const;
const tag = { font: "10px ui-monospace, monospace", color: "#8A8A90", letterSpacing: "0.08em" } as const;

function parseCombo(s: string | null): Partial<Record<AccessorySlot, string>> {
  const out: Partial<Record<AccessorySlot, string>> = {};
  for (const part of (s ?? "").split(",")) {
    const [slot, id] = part.split(":");
    if (slot && id && ACCESSORY_SLOTS.includes(slot as AccessorySlot)) out[slot as AccessorySlot] = id;
  }
  return out;
}

export default function AccessoriesLab() {
  const q = useMemo(() => new URLSearchParams(location.search), []);
  const [mood, setMood] = useState<PewMood>((q.get("mood") as PewMood) ?? "idle");
  const [pro, setPro] = useState(q.get("pro") === "1");
  const [focus, setFocus] = useState(q.get("focus") ?? ACCESSORIES[0]!.id);
  const [combo, setCombo] = useState<Partial<Record<AccessorySlot, string>>>(() => parseCombo(q.get("combo")));
  const [useCombo, setUseCombo] = useState(q.has("combo"));
  const [stageOn, setStageOn] = useState(true);
  const [off, setOff] = useState<Record<string, boolean>>({});
  const [replay, setReplay] = useState(0);
  const [perf, setPerf] = useState<Record<string, number>>({});
  const grid = q.get("grid") !== "0";
  useEffect(() => {
    const id = setInterval(() => setPerf({ ...accPerf }), 1000);
    return () => clearInterval(id);
  }, []);
  const allowed = (id: string) => !(pro && accessoryById(id)?.playful);
  const stageWear = !stageOn ? [] : (useCombo ? Object.values(combo).filter((x): x is string => !!x) : [focus]).filter(allowed);
  const focusDef = accessoryById(focus);

  return (
    <div style={{ display: "grid", gap: 18 }}>
      <section style={{ display: "flex", gap: 20, alignItems: "flex-start", flexWrap: "wrap" }}>
        <div data-acc-stage style={{ border: "1px dashed #26262A", borderRadius: 12, background: "#0A0A0C" }}>
          <LabVera size={420} wear={stageWear} mood={mood} measure replay={replay} />
        </div>
        <div style={{ display: "grid", gap: 10, maxWidth: 420, font: "12px ui-monospace, monospace" }}>
          <div style={{ color: "#F5C451", letterSpacing: "0.2em" }}>LAB · ACCESSORIES</div>
          <div>{useCombo ? "Combination" : `${focusDef?.label ?? focus} · ${focusDef?.slot}${focusDef?.playful ? " · playful" : ""}`}</div>
          {!useCombo && focusDef && <div style={tag}>{focusDef.contexts.join(" · ")}</div>}
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button type="button" style={btn(stageOn)} onClick={() => setStageOn(true)}>enter</button>
            <button type="button" style={btn(!stageOn)} onClick={() => setStageOn(false)}>exit</button>
            <button type="button" style={btn()} onClick={() => setReplay((r) => r + 1)}>replay pop</button>
            <button type="button" style={btn(pro)} onClick={() => setPro((p) => !p)} aria-pressed={pro}>professional mode</button>
            <button type="button" style={btn(useCombo)} onClick={() => setUseCombo((c) => !c)} aria-pressed={useCombo}>combination</button>
          </div>
          <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
            mood
            <select value={mood} onChange={(e) => setMood(e.target.value as PewMood)} style={{ background: "#141416", color: "#F2F2F0", border: "1px solid #26262A", borderRadius: 6, padding: 4 }}>
              {PEW_MOODS.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
          <div style={{ display: "grid", gridTemplateColumns: "60px 1fr", gap: 6, alignItems: "center" }}>
            {ACCESSORY_SLOTS.map((slot) => (
              <label key={slot} style={{ display: "contents" }}>
                <span style={tag}>{slot}</span>
                <select
                  value={combo[slot] ?? ""}
                  onChange={(e) => {
                    setCombo((c) => ({ ...c, [slot]: e.target.value || undefined }));
                    setUseCombo(true);
                  }}
                  style={{ background: "#141416", color: "#F2F2F0", border: "1px solid #26262A", borderRadius: 6, padding: 4 }}
                >
                  <option value="">none</option>
                  {ACCESSORIES.filter((d) => d.slot === slot).map((d) => (
                    <option key={d.id} value={d.id} disabled={!allowed(d.id)}>{d.label}{d.playful ? " (playful)" : ""}</option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <div style={tag}>
            paint ms @420:{" "}
            {Object.entries(perf).map(([id, ms]) => `${id} ${ms.toFixed(3)}`).join(" · ") || "…"}
          </div>
        </div>
      </section>
      {grid && (
        <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 10 }}>
          {ACCESSORIES.map((d) => {
            const hidden = !allowed(d.id);
            const on = !off[d.id] && !hidden;
            return (
              <div key={d.id} data-acc-card={d.id} style={{ border: `1px solid ${focus === d.id && !useCombo ? "#F5C451" : "#26262A"}`, borderRadius: 10, padding: 8, display: "grid", gap: 4, justifyItems: "center", opacity: hidden ? 0.45 : 1 }}>
                <button type="button" onClick={() => { setFocus(d.id); setUseCombo(false); setStageOn(true); }} style={{ background: "none", border: 0, padding: 0, cursor: "pointer" }} aria-label={`Show ${d.label} on the stage`}>
                  <LabVera size={96} wear={on ? [d.id] : []} mood={mood} />
                </button>
                <div style={{ font: "11px ui-monospace, monospace", color: "#F2F2F0" }}>{d.label}</div>
                <div style={tag}>{d.slot}{d.playful ? " · playful" : ""}{hidden ? " · hidden (pro)" : ""}</div>
                <div style={{ display: "flex", gap: 4 }}>
                  <button type="button" style={btn(on)} disabled={hidden} onClick={() => setOff((o) => ({ ...o, [d.id]: false }))}>enter</button>
                  <button type="button" style={btn(!on)} onClick={() => setOff((o) => ({ ...o, [d.id]: true }))}>exit</button>
                </div>
              </div>
            );
          })}
        </section>
      )}
    </div>
  );
}
