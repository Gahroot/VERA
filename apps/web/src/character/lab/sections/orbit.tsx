/**
 * Lab: knowledge orbit. Replays a REAL property_exposure run ("Dallas"),
 * recorded by .local/capture-dallas.mts from the server tool itself: the
 * same steps in the same order with the same labels and systems, then the
 * real result. Only the spacing is stretched so it can be watched (the run
 * took ~0.26 s). Click a docked source to open its evidence.
 *
 * URL: ?section=orbit&mode=full|professional|reduced&gap=1.6
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { EvidenceRef, InvestigationResult, KnowledgeObject, MotionMode, VeraEvent } from "../../kernel/types";
import { LabStage, type StageApi } from "../../orbit/LabStage";
import fixture from "../../orbit/fixtures/dallas-exposure.json";

export const title = "Orbit";
export const provenance = "Recorded from a real property_exposure run · replayed on a lab clock";

const REC = fixture as unknown as { source: string; recordedAt: string; events: { at: number; event: VeraEvent }[]; result: InvestigationResult };

/** The recorded events on a watchable clock: each new running step `gap` s after the last. */
function schedule(gap: number): { at: number; event: VeraEvent }[] {
  const out: { at: number; event: VeraEvent }[] = [];
  let at = 0.6;
  let first = true;
  for (const { event } of REC.events) {
    if (event.type === "step" && event.step.state === "running") {
      if (!first) at += gap;
      first = false;
    }
    if (event.type === "result") at += gap * 0.9;
    // A step's "done" lands just before the next one starts, as it did live.
    out.push({ at: event.type === "step" && event.step.state === "done" ? at + gap * 0.92 : at, event });
  }
  return out.sort((a, b) => a.at - b.at);
}

const btn = (on = false) => ({ background: on ? "#F5C451" : "#141416", color: on ? "#0A0A0C" : "#F2F2F0", border: "1px solid #26262A", borderRadius: 8, padding: "6px 10px", font: "12px ui-monospace, monospace", cursor: "pointer" }) as const;

export default function OrbitLab() {
  const q = new URLSearchParams(location.search);
  const [mode, setMode] = useState<MotionMode>((q.get("mode") as MotionMode) ?? "full");
  const gap = Number(q.get("gap") ?? 1.6);
  const [run, setRun] = useState(0);
  const [status, setStatus] = useState("");
  const [open, setOpen] = useState<EvidenceRef | null>(null);
  const [rows, setRows] = useState<string[]>([]);
  const api = useRef<StageApi | null>(null);
  const plan = useMemo(() => schedule(gap), [gap]);

  useEffect(() => {
    const a = api.current;
    if (!a) return;
    setOpen(null);
    const t0 = a.t();
    let i = 0;
    a.emit({ type: "evidence.close" });
    const iv = setInterval(() => {
      const el = a.t() - t0;
      while (i < plan.length && plan[i]!.at <= el) {
        const e = plan[i++]!.event;
        a.emit(e);
        if (e.type === "step") setStatus(`${e.step.state === "running" ? "Reading" : "Read"} · ${e.step.system ?? ""} · ${e.step.label}`);
        if (e.type === "result") setStatus(`Result · ${e.result.headline}`);
      }
      setRows(a.orbit.layout().map((v) => `${v.state.padEnd(8)} ${v.tag.padEnd(6)} ×${v.count}  ${v.label}`));
    }, 100);
    (window as unknown as { __orbitLab?: unknown }).__orbitLab = { api: a, plan };
    return () => clearInterval(iv);
  }, [run, plan]);

  const pick = (k: KnowledgeObject) => {
    const ev = REC.result.evidence.find((e) => e.id === k.evidenceId);
    if (!ev) return;
    setOpen(ev);
    api.current?.emit({ type: "evidence.open", evidence: ev });
  };

  return (
    <div style={{ display: "flex", gap: 20, alignItems: "flex-start", flexWrap: "wrap" }}>
      <div>
        <div style={{ display: "flex", gap: 8, marginBottom: 10, alignItems: "center" }}>
          <span style={{ font: "11px ui-monospace, monospace", color: "#F5C451", letterSpacing: "0.12em", textTransform: "uppercase", border: "1px solid #3A2E12", borderRadius: 6, padding: "4px 8px" }}>Recorded from a real property_exposure run</span>
          <button type="button" style={btn()} onClick={() => setRun((r) => r + 1)}>Replay</button>
          {(["full", "professional", "reduced"] as const).map((m) => (
            <button key={m} type="button" style={btn(m === mode)} onClick={() => setMode(m)}>{m}</button>
          ))}
        </div>
        <LabStage width={900} height={640} size={300} mode={mode} triggers={[]} onReady={(a) => { api.current = a; setRun((r) => r + 1); }} onPick={pick} />
        <p aria-live="polite" style={{ font: "13px ui-monospace, monospace", color: "#BDBDB8", minHeight: 18 }}>{status}</p>
      </div>
      <aside style={{ width: 380, font: "12px ui-monospace, monospace", color: "#BDBDB8" }}>
        <p style={{ margin: "0 0 6px", color: "#8A8A85" }}>Question “Dallas”, recorded {REC.recordedAt.slice(0, 10)}; spacing stretched to {gap}s per step.</p>
        {open ? (
          <div style={{ border: "1px solid #3A2E12", borderRadius: 10, padding: 12, marginBottom: 12, color: "#F2F2F0" }}>
            <div style={{ color: "#F5C451", marginBottom: 4 }}>Evidence · {open.system}</div>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>{open.title}</div>
            <div style={{ color: "#8A8A85", marginBottom: 6 }}>{open.file} · {open.locator} · as of {open.asOf}</div>
            <div style={{ whiteSpace: "pre-wrap" }}>{open.excerpt.slice(0, 400)}</div>
            <button type="button" style={{ ...btn(), marginTop: 8 }} onClick={() => { setOpen(null); api.current?.emit({ type: "evidence.close" }); }}>Close</button>
          </div>
        ) : (
          <p style={{ color: "#8A8A85" }}>Click a docked (sealed) source to open its evidence.</p>
        )}
        <pre style={{ margin: 0, whiteSpace: "pre-wrap", lineHeight: 1.5 }}>{rows.join("\n")}</pre>
      </aside>
    </div>
  );
}
