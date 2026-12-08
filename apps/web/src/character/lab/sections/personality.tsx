/**
 * Lab: VERA's personality. Trigger each behaviour, simulate the time of day,
 * play with the cursor (follow, lean, startle by rushing at her, poke her),
 * fire the easter eggs (7 pokes, Konami code, typing "vera dance"), switch
 * modes and watch the director's channels in the inspector. Events sent from
 * here are Lab events, never real ones.
 *
 * URL: ?section=personality&mode=full&hour=8.5&run=<behaviour id>
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { MotionMode } from "../../kernel/types";
import { mkResult } from "../../kernel/testkit";
import { LabStage, type StageApi } from "../../orbit/LabStage";
import { KONAMI, PERSONALITY_BEHAVIORS, createPersonality, dayBehaviorId, timeOfDay } from "../../personality";

export const title = "Personality";

const btn = (on = false) => ({ background: on ? "#F5C451" : "#141416", color: on ? "#0A0A0C" : "#F2F2F0", border: "1px solid #26262A", borderRadius: 8, padding: "5px 9px", font: "11px ui-monospace, monospace", cursor: "pointer" }) as const;
const h = { font: "11px ui-monospace, monospace", color: "#8A8A85", letterSpacing: "0.14em", textTransform: "uppercase" as const, margin: "14px 0 6px" };

function simDate(hour: number, friday: boolean, month: number, day: number): Date {
  const d = new Date(2026, month, day, Math.floor(hour), Math.round((hour % 1) * 60));
  if (friday) while (d.getDay() !== 5) d.setDate(d.getDate() + 1);
  else if (d.getDay() === 5) d.setDate(d.getDate() + 1);
  return d;
}

export default function PersonalityLab() {
  const q = new URLSearchParams(location.search);
  const [mode, setMode] = useState<MotionMode>((q.get("mode") as MotionMode) ?? "full");
  const [hour, setHour] = useState(Number(q.get("hour") ?? new Date().getHours() + new Date().getMinutes() / 60));
  const [friday, setFriday] = useState(false);
  const [inspect, setInspect] = useState<{ list: string[]; expr: string }>({ list: [], expr: "" });
  const api = useRef<StageApi | null>(null);
  const clock = useRef(() => timeOfDay(simDate(hour, friday, 5, 10)));
  clock.current = () => timeOfDay(simDate(hour, friday, 5, 10));
  const P = useMemo(() => createPersonality({ clock: () => clock.current() }), []);
  const day = clock.current();

  const run = (id: string) => {
    const a = api.current;
    const make = PERSONALITY_BEHAVIORS[id];
    if (!a || !make) return;
    a.director.stop(id);
    a.director.start(make());
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.tagName === "INPUT") return;
      P.input.key(e.key);
    };
    window.addEventListener("keydown", onKey);
    const iv = setInterval(() => {
      const a = api.current;
      const f = a?.frame();
      if (!a || !f) return;
      const x = f.expression;
      setInspect({
        list: a.director.list().map((b) => `${String(b.priority).padStart(2)} ${b.id.padEnd(20)} ${b.channels.join(",")}`),
        expr: `mood ${f.mood ?? "(idle life)"}\nbrow ${x.browL.toFixed(2)} / ${x.browR.toFixed(2)}  squint ${x.squintL.toFixed(2)} / ${x.squintR.toFixed(2)}\nsmile ${x.smile.toFixed(2)}  blink ${x.blink.toFixed(2)}  glow ${x.glowBoost.toFixed(2)}\ndart ${x.eyeDart.x.toFixed(2)}, ${x.eyeDart.y.toFixed(2)}\ngaze ${f.gaze ? `${f.gaze.x.toFixed(2)}, ${f.gaze.y.toFixed(2)} w${f.gaze.w.toFixed(2)}` : "-"}\ngesture ${f.gesture ? JSON.stringify(f.gesture).replace(/"/g, "").replace(/(\d\.\d\d)\d+/g, "$1") : "-"}\nprops ${Object.entries(f.accessories).filter(([, u]) => u).map(([s, u]) => `${s}:${u!.id}`).join(" ") || "-"}`,
      });
    }, 200);
    const first = q.get("run");
    const to = first ? setTimeout(() => run(first), 600) : undefined;
    (window as unknown as { __personalityLab?: unknown }).__personalityLab = { run, input: P.input, api: () => api.current };
    return () => {
      window.removeEventListener("keydown", onKey);
      clearInterval(iv);
      if (to) clearTimeout(to);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [P]);

  const groups: [string, string[]][] = [
    ["Micro-expressions", Object.keys(PERSONALITY_BEHAVIORS).filter((k) => k.startsWith("micro."))],
    ["Gestures", Object.keys(PERSONALITY_BEHAVIORS).filter((k) => k.startsWith("gesture."))],
    ["Curiosity & cursor", Object.keys(PERSONALITY_BEHAVIORS).filter((k) => k.startsWith("curious.") || k.startsWith("cursor."))],
    ["Idle life", Object.keys(PERSONALITY_BEHAVIORS).filter((k) => k.startsWith("idle."))],
    ["Time of day", Object.keys(PERSONALITY_BEHAVIORS).filter((k) => k.startsWith("day."))],
    ["Easter eggs", Object.keys(PERSONALITY_BEHAVIORS).filter((k) => k.startsWith("egg."))],
  ];
  const lab = (e: Parameters<StageApi["emit"]>[0]) => api.current?.emit(e);

  return (
    <div style={{ display: "flex", gap: 20, alignItems: "flex-start", flexWrap: "wrap" }}>
      <div>
        <div style={{ display: "flex", gap: 8, marginBottom: 10, alignItems: "center", flexWrap: "wrap" }}>
          {(["full", "professional", "reduced"] as const).map((m) => (
            <button key={m} type="button" style={btn(m === mode)} onClick={() => setMode(m)}>{m}</button>
          ))}
          <span style={{ font: "11px ui-monospace, monospace", color: "#8A8A85" }}>Move the cursor near her, hover still, rush at her, or click her (7 quick pokes…). Konami code and typing “vera dance” work here.</span>
        </div>
        <LabStage width={720} height={560} size={300} mode={mode} triggers={P.triggers} dim={day.part === "late" ? 0.25 : 0} onReady={(a) => void (api.current = a)} onPoke={(t) => P.input.poke(t)} />
      </div>
      <aside style={{ width: 430 }}>
        <div style={h}>Simulated local time</div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", font: "12px ui-monospace, monospace", color: "#F2F2F0" }}>
          <input type="range" min={0} max={23.99} step={0.25} value={hour} onChange={(e) => setHour(Number(e.target.value))} style={{ flex: 1 }} />
          <span>{String(Math.floor(hour)).padStart(2, "0")}:{String(Math.round((hour % 1) * 60)).padStart(2, "0")}</span>
          <label><input type="checkbox" checked={friday} onChange={(e) => setFriday(e.target.checked)} /> Friday</label>
        </div>
        <div style={{ font: "12px ui-monospace, monospace", color: "#BDBDB8", marginTop: 4 }}>{day.part}{day.fridayAfternoon ? " · Friday afternoon" : ""} → idle pick: {dayBehaviorId(day, 120) ?? "home life"}</div>
        {groups.map(([name, ids]) => (
          <div key={name}>
            <div style={h}>{name}</div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {ids.map((id) => <button key={id} type="button" style={btn()} onClick={() => run(id)}>{id}</button>)}
            </div>
          </div>
        ))}
        <div style={h}>Hidden inputs & Lab events</div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button type="button" style={btn()} onClick={() => { const t = api.current?.t() ?? 0; for (let i = 0; i < 7; i++) P.input.poke(t + i * 0.01); }}>7 pokes</button>
          <button type="button" style={btn()} onClick={() => KONAMI.forEach((k) => P.input.key(k))}>Konami</button>
          <button type="button" style={btn()} onClick={() => [..."vera dance"].forEach((k) => P.input.key(k))}>type “vera dance”</button>
          <button type="button" style={btn()} onClick={() => P.input.transcript("Is the Dallas loan in breach?")}>Lab: user asks “…?”</button>
          <button type="button" style={btn()} onClick={() => P.input.transcript("Thank you, VERA")}>Lab: “thank you”</button>
          <button type="button" style={btn()} onClick={() => { lab({ type: "user.speaking", on: true }); setTimeout(() => lab({ type: "user.speaking", on: false }), 2500); }}>Lab: user speaks 2.5s</button>
          <button type="button" style={btn()} onClick={() => lab({ type: "result", result: mkResult({ investigationId: `lab-${Date.now()}`, claims: [], coverage: { state: "unavailable", note: "Nothing named “Xyz” in the records." } }) })}>Lab: not-found result</button>
        </div>
        <div style={h}>Inspector</div>
        <pre style={{ font: "11px ui-monospace, monospace", color: "#F2F2F0", margin: 0, whiteSpace: "pre-wrap" }}>{inspect.expr}</pre>
        <pre style={{ font: "11px ui-monospace, monospace", color: "#BDBDB8", whiteSpace: "pre-wrap" }}>{inspect.list.join("\n")}</pre>
      </aside>
    </div>
  );
}
