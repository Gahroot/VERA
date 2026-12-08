/**
 * Lab: VERA's kernel. A VERA driven by a bus, with a channel inspector (which
 * behaviour holds which channel), an event injector, a replay of a recorded
 * sequence, a mode switch and a pointing / travel demo over dummy anchored
 * boxes. Every event sent from here is a clearly labelled LAB event: it never
 * reaches the real app.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { VeraCharacter, veraPerf, type VeraHandle } from "../../Vera";
import { createVeraBus } from "../../kernel/bus";
import { describeStatus } from "../../kernel/status";
import { mkResult, mkStep, mkTask } from "../../kernel/testkit";
import type { ChannelHold } from "../../kernel/director";
import type { Channel, MotionMode, VeraEvent } from "../../kernel/types";

export const title = "Kernel";
export const provenance = "LAB · synthetic events (labelled) · plus a replay of recorded real events (labelled)";

const mono: CSSProperties = { fontFamily: "ui-monospace, monospace", fontSize: 12, letterSpacing: "0.08em" };
const btn: CSSProperties = { ...mono, background: "#141416", color: "#F2F2F0", border: "1px solid #26262A", borderRadius: 8, padding: "6px 10px", cursor: "pointer" };
const panel: CSSProperties = { border: "1px dashed #26262A", borderRadius: 12, padding: 14 };

const EV = mkResult().evidence;
const STEP = (seq: number, label: string, state: "running" | "done", extra = {}) => ({ type: "step", step: mkStep(seq, label, state, extra, "lab-1") }) as VeraEvent;

/** A synthetic ("Lab") investigation, timed in ms from the start. */
const SEQUENCE: [number, VeraEvent][] = [
  [0, { type: "session", state: "live" }],
  [600, { type: "investigation.start", investigationId: "lab-1", question: "Lab: what's our exposure?" }],
  [900, STEP(1, "Reading the Dallas rent roll", "running", { system: "accounting" })],
  [2200, STEP(1, "Reading the Dallas rent roll", "done", { system: "accounting" })],
  [2300, STEP(2, "Started", "running", { task: mkTask("a", "started", 0, "Checking receivables") })],
  [2400, STEP(3, "Started", "running", { task: mkTask("b", "started", 0, "Checking loans") })],
  [2700, STEP(4, "Reading the loan agreement", "running", { system: "documents", task: mkTask("b", "step", 0, "Checking loans") })],
  [3600, STEP(5, "Calculating total exposure", "running", { system: "accounting", task: mkTask("a", "step", 0, "Checking receivables") })],
  [5200, STEP(5, "Calculating total exposure", "done", { system: "accounting", task: mkTask("a", "done", 1, "Checking receivables") })],
  [5600, STEP(4, "Reading the loan agreement", "done", { system: "documents", task: mkTask("b", "done", 1, "Checking loans") })],
  [6200, { type: "result", result: { ...mkResult({ issues: [{ id: "i1", kind: "stale", severity: "material", text: "Lab: stale export", evidenceIds: ["e2"] }] }, "lab-1"), headline: "Lab: exposure is $4.2M" } }],
  [8800, { type: "vera.speaking", on: true }],
  [11000, { type: "vera.speaking", on: false }],
];

const INJECT: [string, VeraEvent][] = [
  ["session live", { type: "session", state: "live" }],
  ["session idle", { type: "session", state: "idle" }],
  ["session error", { type: "session", state: "error" }],
  ["speaking on", { type: "vera.speaking", on: true }],
  ["speaking off", { type: "vera.speaking", on: false }],
  ["thinking on", { type: "vera.thinking", on: true }],
  ["thinking off", { type: "vera.thinking", on: false }],
  ["investigation.start", { type: "investigation.start", investigationId: "lab-2", question: "Lab question" }],
  ["step: calculating", { type: "step", step: mkStep(1, "Calculating the total", "running", { system: "accounting" }, "lab-2") }],
  ["result: conflict", { type: "result", result: mkResult({ issues: [{ id: "c", kind: "conflict", severity: "watch", text: "Lab: sources disagree", evidenceIds: [] }] }, "lab-2") }],
  ["tool.error", { type: "tool.error", investigationId: "lab-2", message: "Lab: the tool timed out" }],
  ["evidence.open", { type: "evidence.open", evidence: EV[1]! }],
  ["evidence.close", { type: "evidence.close" }],
];

export default function KernelLab() {
  const bus = useMemo(() => createVeraBus({ record: 500 }), []);
  const vera = useRef<VeraHandle>(null);
  const [mode, setMode] = useState<MotionMode>("full");
  const [holders, setHolders] = useState<Partial<Record<Channel, ChannelHold>>>({});
  const [active, setActive] = useState<{ id: string; priority: number }[]>([]);
  const [log, setLog] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const [perf, setPerf] = useState("");
  const timers = useRef<number[]>([]);

  useEffect(() => {
    const off = bus.on((e) => setLog((l) => [`LAB ${e.type}${"on" in e ? ` ${e.on}` : "state" in e ? ` ${e.state}` : ""}`, ...l].slice(0, 14)));
    const iv = window.setInterval(() => {
      const d = vera.current?.director();
      if (!d) return;
      setActive(d.list().map((b) => ({ id: b.id, priority: b.priority })));
      setHolders(lastHolders.current);
      setStatus(describeStatus(d.world));
      setPerf(`paint ${veraPerf.paintMs.toFixed(2)} ms · overlay ${veraPerf.overlayMs.toFixed(2)} ms · frame ${veraPerf.frameMs.toFixed(1)} ms`);
    }, 200);
    return () => {
      off();
      clearInterval(iv);
      timers.current.forEach(clearTimeout);
    };
  }, [bus]);

  // Peek at the holders by wrapping the director's frame once.
  const lastHolders = useRef<Partial<Record<Channel, ChannelHold>>>({});
  useEffect(() => {
    const iv = window.setInterval(() => {
      const d = vera.current?.director() as (ReturnType<NonNullable<VeraHandle["director"]>> & { __wrapped?: boolean }) | null;
      if (!d || d.__wrapped) return;
      const orig = d.frame.bind(d);
      d.frame = (t, dt) => {
        const out = orig(t, dt);
        lastHolders.current = out.holders;
        return out;
      };
      d.__wrapped = true;
    }, 100);
    return () => clearInterval(iv);
  }, []);

  const replay = (seq: [number, VeraEvent][]) => {
    timers.current.forEach(clearTimeout);
    timers.current = seq.map(([ms, e]) => window.setTimeout(() => bus.emit(e), ms));
  };
  const replayRecorded = () => {
    const rec = bus.log.slice(-60);
    if (rec.length === 0) return;
    const t0 = rec[0]!.at;
    replay(rec.map((r) => [r.at - t0, r.e]));
  };

  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(300px, 420px) 1fr", gap: 20 }}>
      <div style={{ display: "grid", gap: 12, alignContent: "start" }}>
        <div style={{ ...panel, display: "grid", justifyItems: "center" }}>
          <div style={{ width: 300, height: 300 }}>
            <VeraCharacter ref={vera} size={300} state="idle" bus={bus} mode={mode} onOpenEvidence={(id) => setLog((l) => [`orbiter clicked → evidence ${id}`, ...l])} />
          </div>
          <div style={{ ...mono, color: "#8E8E93", textAlign: "center", minHeight: 32 }} data-testid="lab-status">
            {status || "—"}
          </div>
        </div>
        <div style={panel}>
          <div style={{ ...mono, color: "#F5C451", marginBottom: 8 }}>MODE</div>
          {(["full", "professional", "reduced"] as const).map((m) => (
            <button key={m} type="button" style={{ ...btn, marginRight: 6, background: m === mode ? "#F5C451" : "#141416", color: m === mode ? "#0A0A0C" : "#F2F2F0" }} onClick={() => setMode(m)}>
              {m}
            </button>
          ))}
          <div style={{ ...mono, color: "#8E8E93", marginTop: 8 }} data-testid="lab-perf">{perf}</div>
        </div>
        <div style={panel}>
          <div style={{ ...mono, color: "#F5C451", marginBottom: 8 }}>CHANNELS</div>
          <table style={{ ...mono, width: "100%", borderCollapse: "collapse" }} data-testid="lab-channels">
            <tbody>
              {Object.entries(holders).map(([c, h]) => (
                <tr key={c}>
                  <td style={{ color: "#8E8E93", padding: "2px 6px 2px 0" }}>{c}</td>
                  <td>{h!.id} <span style={{ color: "#8E8E93" }}>({h!.priority}){h!.suspended.length ? ` · waiting: ${h!.suspended.join(", ")}` : ""}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ ...mono, color: "#8E8E93", marginTop: 8 }}>active: {active.map((a) => `${a.id}(${a.priority})`).join(" · ")}</div>
        </div>
      </div>
      <div style={{ display: "grid", gap: 12, alignContent: "start" }}>
        <div style={panel}>
          <div style={{ ...mono, color: "#F5C451", marginBottom: 8 }}>LAB EVENT · synthetic, never sent to the app</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {INJECT.map(([label, e]) => (
              <button key={label} type="button" style={btn} onClick={() => bus.emit(e)}>
                Lab event: {label}
              </button>
            ))}
          </div>
          <div style={{ display: "flex", gap: 6, marginTop: 10 }}>
            <button type="button" style={{ ...btn, borderColor: "#F5C451" }} onClick={() => replay(SEQUENCE)} data-testid="lab-run">
              Run Lab investigation
            </button>
            <button type="button" style={btn} onClick={replayRecorded}>
              Replay recorded events
            </button>
          </div>
        </div>
        <div style={panel}>
          <div style={{ ...mono, color: "#F5C451", marginBottom: 8 }}>POINTING / TRAVEL · dummy anchors</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 40, padding: "10px 120px 10px 0" }}>
            {["lab-a", "lab-b"].map((id) => (
              <div key={id} data-vera-anchor={id} style={{ height: 120, border: "1px solid #26262A", borderRadius: 12, background: "#141416", display: "grid", placeItems: "center", ...mono }}>
                <button type="button" style={btn} onClick={() => bus.emit({ type: "visual.focus", visualId: id })}>
                  Lab event: visual.focus {id}
                </button>
              </div>
            ))}
          </div>
        </div>
        <div style={{ ...panel, ...mono, color: "#8E8E93", whiteSpace: "pre" }}>{log.join("\n")}</div>
      </div>
    </div>
  );
}
