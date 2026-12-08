/**
 * Lab: VERA's mini-selves. Replays a RECORDED real event sequence (a
 * portfolio_briefing run captured through the server's StepBus, see
 * swarm/fixtures/briefing-steps.json) through the kernel's world reducer
 * into a Swarm, plus clearly labelled synthetic edge cases.
 *
 * URL: ?section=swarm&scenario=recorded|eight|failure|slow&speed=1&mode=full|professional|reduced&at=<s>&pause=1&big=1
 *   at + pause: fast-forward to a replay time and hold (for frame strips).
 *   big: a 1920×1080 stage at dpr 1 (paint-time measurement).
 */
import { useEffect, useRef, useState } from "react";
import type { InvestigationStep, TaskRef } from "@vera/investigation";
import { PEW_BODY_CY, advancePew, makePewBody, paintPew, type PewMood } from "../../engine";
import type { FormState, MotionMode, WorldState } from "../../kernel/types";
import { initialWorld, reduceWorld } from "../../kernel/world";
import { VERA_PEW } from "../../veraLife";
import { formPainter, formScale } from "../../transform";
import { Swarm, type MiniSnapshot } from "../../swarm";
import { BoxPainter, createLabPainter } from "../../swarm/labKit";
import recording from "../../swarm/fixtures/briefing-steps.json";

export const title = "Swarm";
export const provenance = "Recorded real portfolio_briefing run + synthetic LAB cases · each scenario says which";

interface Timed {
  at: number; // seconds into the replay
  step: InvestigationStep;
}

/** The real run took ~0.4 s; replayed at 1× its timings are stretched by this so you can see it. */
const STRETCH = 20;

const RECORDED: Timed[] = (recording.events as { at: number; step: InvestigationStep }[]).map((e) => ({ at: 0.6 + (e.at / 1000) * STRETCH, step: e.step }));

/** Synthetic sequences built with the StepBus's own rules (stepsDone counts finished steps of the lane). */
function synth(plan: { id: string; label: string; tool: string; start: number; steps: { at: number; label: string }[]; end: number; ok: boolean; reason?: string }[]): Timed[] {
  const raw: { at: number; label: string; task: Omit<TaskRef, "stepsDone">; stepsDone: number; terminal?: "done" | "failed" }[] = [];
  for (const p of plan) {
    const ref = { id: p.id, label: p.label, tool: p.tool };
    raw.push({ at: p.start, label: p.label, task: { ...ref, phase: "started" }, stepsDone: 0 });
    p.steps.forEach((s, i) => raw.push({ at: s.at, label: s.label, task: { ...ref, phase: "step" }, stepsDone: i }));
    raw.push({ at: p.end, label: p.ok ? `${p.label}: done` : p.reason ?? `${p.label} failed`, task: { ...ref, phase: p.ok ? "done" : "failed" }, stepsDone: p.ok ? p.steps.length : Math.max(0, p.steps.length - 1), terminal: p.ok ? "done" : "failed" });
  }
  raw.sort((a, b) => a.at - b.at);
  return raw.map((r, i) => ({
    at: r.at,
    step: { investigationId: "lab_synthetic", seq: i + 1, label: r.label, state: r.terminal ?? "running", task: { ...r.task, stepsDone: r.stepsDone } },
  }));
}

const TOOLS = ["debt_maturities", "receivables_aging", "leasing_occupancy", "cost_anomalies", "reconcile_rent_roll_to_gl", "scenario_analysis", "find_records", "tenant_exposure"];
const AREAS = ["Debt maturities", "Receivables", "Leasing & occupancy", "Unusual expenses", "Rent roll vs ledger", "Rate scenario", "Lease documents", "Tenant exposure"];

const SCENARIOS: Record<string, { label: string; recorded: boolean; events: Timed[] }> = {
  recorded: { label: `Recorded from a real portfolio_briefing run (timings ×${STRETCH})`, recorded: true, events: RECORDED },
  eight: {
    label: "Lab (synthetic): 8 parallel tasks",
    recorded: false,
    events: synth(
      TOOLS.map((tool, i) => ({
        id: `t${i}`,
        label: AREAS[i]!,
        tool,
        start: 0.6 + i * 0.08,
        steps: [0, 1, 2].map((k) => ({ at: 2 + i * 0.35 + k * (1.1 + (i % 3) * 0.4), label: ["Reading the source export", "Checking each record", "Comparing with the ledger"][k]! })),
        end: 6.2 + i * 0.5 + (i % 3) * 0.6,
        ok: true,
      })),
    ),
  },
  failure: {
    label: "Lab (synthetic): one task fails",
    recorded: false,
    events: synth([
      { id: "ar", label: "Receivables", tool: "receivables_aging", start: 0.6, steps: [{ at: 1.8, label: "Reading the receivables aging" }, { at: 3.2, label: "Reconciling to the tenant ledger" }], end: 5, ok: true },
      { id: "debt", label: "Debt maturities", tool: "debt_maturities", start: 0.6, steps: [{ at: 2.2, label: "Reading the Loan Master" }, { at: 3.6, label: "Reading loan agreements" }], end: 4.4, ok: false, reason: "Loan Master export is missing for Nov 2026" },
      { id: "recon", label: "Rent roll vs ledger", tool: "reconcile_rent_roll_to_gl", start: 0.6, steps: [{ at: 2.6, label: "Reading the Nov 2026 rent roll" }, { at: 4.4, label: "Explaining differences" }], end: 6.0, ok: true },
    ]),
  },
  slow: {
    label: "Lab (synthetic): one slow task, others quick",
    recorded: false,
    events: synth([
      { id: "fast1", label: "Receivables", tool: "receivables_aging", start: 0.6, steps: [{ at: 1.6, label: "Reading the receivables aging" }], end: 2.8, ok: true },
      { id: "fast2", label: "Leasing & occupancy", tool: "leasing_occupancy", start: 0.6, steps: [{ at: 1.9, label: "Reading 13 rent rolls" }], end: 3.2, ok: true },
      { id: "slow", label: "Unusual expenses", tool: "cost_anomalies", start: 0.6, steps: [{ at: 6, label: "Reading 2026 general-ledger detail" }, { at: 12, label: "Checking vendor contracts" }, { at: 18, label: "Checking invoices for capital work" }], end: 22, ok: true },
    ]),
  },
};

const perf = { paintMs: 0, frames: 0, minis: 0 };
(globalThis as { __swarmPerf?: typeof perf }).__swarmPerf = perf;

function veraMoodFor(w: WorldState, form: FormState | null, t: number): PewMood {
  if (w.tasks.length === 0) return "idle";
  const running = w.tasks.some((x) => x.phase !== "done" && x.phase !== "failed");
  if (running) return "thinking";
  if (form?.kind === "merge") return "idle";
  const lastEnd = Math.max(...w.tasks.map((x) => x.endedAt ?? 0));
  if (w.tasks.some((x) => x.phase === "failed")) return "worried";
  return t - lastEnd < 6 ? "happy" : "idle";
}

export default function SwarmLab() {
  const u = new URLSearchParams(location.search);
  const [scenario, setScenario] = useState(SCENARIOS[u.get("scenario") ?? ""] ? u.get("scenario")! : "recorded");
  const [speed, setSpeed] = useState(Number(u.get("speed") ?? 1));
  const [mode, setMode] = useState<MotionMode>((u.get("mode") as MotionMode) ?? "full");
  const [run, setRun] = useState(0);
  const [snap, setSnap] = useState<{ t: number; minis: MiniSnapshot[]; status: string }>({ t: 0, minis: [], status: "" });
  const big = u.get("big") === "1";
  const W = big ? 1920 : 1040;
  const H = big ? 1080 : 620;
  const live = useRef({ speed, mode });
  live.current = { speed, mode };
  const ref = useRef<HTMLCanvasElement>(null);
  const hoverAt = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const dpr = big ? 1 : Math.min(2, window.devicePixelRatio || 1);
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const P = createLabPainter(ctx);
    const box = new BoxPainter(P);
    const S = big ? 420 : 300;
    const B = makePewBody(S, 9);
    const swarm = new Swarm();
    // The lab canvas is its own space: nothing on the page is an obstacle here.
    swarm.setObstacles([], { w: W, h: H });
    swarm.place({ x: W / 2, y: H * 0.12 + S * PEW_BODY_CY, r: S * 0.29 });
    const events = SCENARIOS[scenario]!.events;
    let world = initialWorld();
    let i = 0;
    let t = 0; // wall clock (animation)
    let rt = 0; // replay clock
    const ox = W / 2;
    const groundY = H * 0.12 + S * 0.86;
    const R = S * 0.29;
    const step = (dt: number, rdt: number) => {
      t += dt;
      rt += rdt;
      while (i < events.length && events[i]!.at <= rt) world = reduceWorld(world, { type: "step", step: events[i++]!.step }, t);
      swarm.sync(world, t);
      swarm.advance(t, dt, live.current.mode);
      const form = live.current.mode === "reduced" ? null : swarm.form(t);
      advancePew(B, t, dt, veraMoodFor(world, form, t), 0, form?.kind === "split" ? 0.25 : 0);
      return form;
    };
    const draw = (form: FormState | null) => {
      P.begin(dpr);
      const f: FormState = form ?? { kind: "body" };
      const k = formScale(f);
      box.k = k;
      box.ax = S / 2;
      box.ay = S * 0.86;
      box.ox = ox;
      box.oy = groundY;
      const mood = veraMoodFor(world, form, t);
      paintPew(B, t, mood, VERA_PEW, formPainter(box, f, t, { cx: S / 2, cy: S * PEW_BODY_CY, R }));
      const origin = { x: ox, y: groundY - (S * 0.86 - S * PEW_BODY_CY) * k, r: R * k };
      swarm.paint(P, origin, t);
    };
    // Fast-forward for frame strips.
    const at = Number(u.get("at") ?? 0);
    let form: FormState | null = null;
    while (rt < at) form = step(1 / 60, 1 / 60);
    const pause = u.get("pause") === "1";
    let last = performance.now();
    let raf = 0;
    let n = 0;
    const tick = (now: number) => {
      const dt = Math.min(1 / 30, Math.max(0.001, (now - last) / 1000));
      last = now;
      if (!pause) form = step(dt, dt * live.current.speed);
      const h = hoverAt.current;
      const hit = h ? swarm.hit(h.x, h.y) : null;
      swarm.hover(hit?.id ?? null);
      canvas.style.cursor = hit ? "pointer" : "default";
      const t0 = performance.now();
      draw(form);
      const ms = performance.now() - t0;
      perf.paintMs = perf.frames++ === 0 ? ms : perf.paintMs * 0.95 + ms * 0.05;
      perf.minis = swarm.snapshot().length;
      if (n++ % 15 === 0) {
        const minis = swarm.snapshot();
        const done = minis.filter((m) => m.state === "done").length;
        const failed = minis.filter((m) => m.state === "failed").length;
        const status = world.tasks.length === 0 ? "VERA is idle." : minis.length ? `VERA is running ${minis.length} task${minis.length > 1 ? "s" : ""}: ${done} done${failed ? `, ${failed} failed` : ""}.` : "All tasks finished; VERA has the result.";
        setSnap({ t: rt, minis, status });
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scenario, run, W, H]);

  const sc = SCENARIOS[scenario]!;
  const total = sc.events.at(-1)?.at ?? 0;
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        {Object.entries(SCENARIOS).map(([k, v]) => (
          <button key={k} type="button" onClick={() => { setScenario(k); history.replaceState(null, "", `?section=swarm&scenario=${k}`); }} style={chip(k === scenario)}>
            {v.recorded ? "Recorded briefing" : v.label.replace("Lab (synthetic): ", "Lab: ")}
          </button>
        ))}
        <button type="button" onClick={() => setRun((r) => r + 1)} style={chip(false)}>
          ↺ replay
        </button>
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
          speed
          <input type="range" min={-2} max={2} step={1} value={Math.log2(speed)} onChange={(e) => setSpeed(2 ** Number(e.target.value))} />
          <code>{speed}×</code>
        </label>
        <select value={mode} onChange={(e) => setMode(e.target.value as MotionMode)}>
          <option value="full">full</option>
          <option value="professional">professional</option>
          <option value="reduced">reduced</option>
        </select>
      </div>
      <div style={{ font: "12px ui-monospace, monospace", color: sc.recorded ? "#F5C451" : "#FF9F43", letterSpacing: "0.06em" }} data-testid="swarm-label">
        {sc.label} · {snap.t.toFixed(1)} / {total.toFixed(1)} s
      </div>
      <canvas
        ref={ref}
        aria-hidden="true"
        style={{ width: W, height: H, background: "#0A0A0C", border: "1px dashed #26262A", borderRadius: 12 }}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          hoverAt.current = { x: e.clientX - r.left, y: e.clientY - r.top };
        }}
        onPointerLeave={() => void (hoverAt.current = null)}
      />
      <p role="status" aria-live="polite" style={{ margin: 0, fontSize: 13, color: "#C8C8CC" }}>
        {snap.status}
      </p>
      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: "#9A9AA0" }}>
        {snap.minis.map((m) => (
          <li key={m.id}>
            {m.label}: {m.state}, {m.stepsDone} step{m.stepsDone === 1 ? "" : "s"} done{m.currentStep ? ` (${m.currentStep})` : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}

function chip(on: boolean) {
  return { background: on ? "#F5C451" : "#141416", color: on ? "#0A0A0C" : "#F2F2F0", border: "1px solid #26262A", borderRadius: 8, padding: "5px 9px", font: "12px ui-monospace, monospace", cursor: "pointer" } as const;
}
