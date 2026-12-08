/**
 * VERA character preview (/character.html): VERA large and small, every
 * state, every Pew mood, every prop, the pulses, a lookAt pad, and mic and
 * voice levels (simulated, slider or your own mic).
 *
 * Query params for recordings and screenshots:
 *   ?state=thinking&prop=glasses&mood=celebrate&in=0.6&out=0.7&look=0.5,-0.2
 *   &pulse=evidence&pulseAt=1500  (fire a pulse after ms)
 *   &clean=1 (stage only)  &solo=1 (hero only)  &doze=5 (doze after 5s idle)
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { talkOpen } from "./engine";
import { PEW_MOODS, VERA_PROPS, VERA_STATES, VeraCharacter, veraPerf, type PewMood, type PulseKind, type VeraHandle, type VeraProp, type VeraState } from "./index";

const C = {
  canvas: "#0A0A0C",
  surface: "#141416",
  line: "#26262A",
  text: "#F2F2F0",
  muted: "#8E8E93",
  gold: "#F5C451",
  risk: "#FF5C5C",
};
const MONO = '"Departure Mono", "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace';

const STATE_NOTES: Record<VeraState, string> = {
  idle: "At rest",
  listening: "Listening",
  thinking: "Investigating",
  speaking: "Answering",
  found: "Evidence landed",
  concerned: "Material risk",
  skeptical: "Sources disagree",
  offline: "Asleep",
};

type Mode = "sim" | "manual" | "mic";

const params = new URLSearchParams(location.search);
const pick = <T extends string>(v: string | null, list: readonly T[]): T | undefined => (v && (list as readonly string[]).includes(v) ? (v as T) : undefined);
const qLook = params.get("look")?.split(",").map(Number);
const clean = params.get("clean") === "1";
const solo = params.get("solo") === "1";
const qDoze = params.get("doze");
(window as unknown as { __veraPerf: typeof veraPerf }).__veraPerf = veraPerf;

/** Mic level from getUserMedia + AnalyserNode, computed at most once a frame. */
class Mic {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private an: AnalyserNode | null = null;
  private buf = new Float32Array(1024);
  private at = -1;
  private value = 0;
  async start(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    this.ctx = new AudioContext();
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.an = this.ctx.createAnalyser();
    this.an.fftSize = 1024;
    src.connect(this.an);
  }
  stop(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.ctx?.close();
    this.ctx = null;
    this.an = null;
    this.stream = null;
    this.value = 0;
  }
  level(): number {
    if (!this.an) return 0;
    const now = performance.now();
    if (now - this.at < 8) return this.value;
    this.at = now;
    this.an.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (let i = 0; i < this.buf.length; i++) sum += this.buf[i]! * this.buf[i]!;
    const rms = Math.sqrt(sum / this.buf.length);
    this.value = Math.min(1, Math.max(0, (Math.log10(rms + 1e-4) + 2.6) / 1.9));
    return this.value;
  }
}

function Preview() {
  const [state, setState] = useState<VeraState>(pick(params.get("state"), VERA_STATES) ?? "idle");
  const [mood, setMood] = useState<PewMood | undefined>(pick(params.get("mood"), PEW_MOODS));
  const [prop, setProp] = useState<VeraProp>(pick(params.get("prop"), ["none", "auto", ...VERA_PROPS] as const) ?? "auto");
  const [inMode, setInMode] = useState<Mode>(params.get("in") ? "manual" : "sim");
  const [outMode, setOutMode] = useState<Mode>(params.get("out") ? "manual" : "sim");
  const [inManual, setInManual] = useState(Number(params.get("in") ?? 0.4));
  const [outManual, setOutManual] = useState(Number(params.get("out") ?? 0.5));
  const [paused, setPaused] = useState(false);
  const [micError, setMicError] = useState("");
  const [perf, setPerf] = useState("–");
  const [presses, setPresses] = useState(0);
  const [lookOn, setLookOn] = useState(Boolean(qLook));
  const look = useRef<{ x: number; y: number }>({ x: qLook?.[0] ?? 0, y: qLook?.[1] ?? 0 });
  const hero = useRef<VeraHandle>(null);
  const chips = useRef<(VeraHandle | null)[]>([]);
  const mic = useRef(new Mic());
  const levels = useRef({ inMode, outMode, inManual, outManual, lookOn });
  levels.current = { inMode, outMode, inManual, outManual, lookOn };
  const t0 = useRef(performance.now());

  const inputLevel = useRef(() => {
    const L = levels.current;
    if (L.inMode === "mic") return mic.current.level();
    if (L.inMode === "manual") return L.inManual;
    return talkOpen((performance.now() - t0.current) / 1000 * 0.8 + 7.3) * 0.8;
  }).current;
  const outputLevel = useRef(() => {
    const L = levels.current;
    if (L.outMode === "manual") return L.outManual;
    return talkOpen((performance.now() - t0.current) / 1000);
  }).current;
  const lookAt = useRef(() => (levels.current.lookOn ? look.current : null)).current;

  const pulse = (kind: PulseKind) => {
    hero.current?.pulse(kind);
    for (const c of chips.current) c?.pulse(kind);
  };

  useEffect(() => {
    const kind = pick(params.get("pulse"), ["evidence", "step", "risk"] as const);
    if (!kind) return;
    const id = setTimeout(() => pulse(kind), Number(params.get("pulseAt") ?? 1200));
    return () => clearTimeout(id);
  }, []);

  useEffect(() => {
    const id = setInterval(() => {
      if (veraPerf.frames > 0) setPerf(`${veraPerf.paintMs.toFixed(2)} ms paint · ${(1000 / Math.max(1, veraPerf.frameMs)).toFixed(0)} fps`);
    }, 500);
    return () => clearInterval(id);
  }, []);

  const useMic = async () => {
    try {
      setMicError("");
      await mic.current.start();
      setInMode("mic");
      setState("listening");
      setMood(undefined);
    } catch (e) {
      setMicError(e instanceof Error ? e.message : "Microphone unavailable");
    }
  };
  const setIn = (m: Mode) => {
    if (m === "mic") return void useMic();
    if (inMode === "mic") mic.current.stop();
    setInMode(m);
  };

  const common = { state, inputLevel, outputLevel, paused, lookAt, prop, mood, ...(qDoze ? { dozeAfter: Number(qDoze) } : {}) };
  const stage = (
    <section style={s.stage}>
      <div style={s.heroWrap}>
        <VeraCharacter ref={hero} size={420} {...common} onPress={() => setPresses((n) => n + 1)} label={`VERA, ${STATE_NOTES[state]}`} />
      </div>
      <div style={s.caption}>
        <span style={s.wordmark}>VERA</span>
        <span style={s.sep}>·</span>
        <span style={s.note}>{mood ? `mood: ${mood}` : STATE_NOTES[state]}</span>
      </div>
      {!solo && (
        <div style={s.chipRow}>
          {[96, 64, 40].map((size, i) => (
            <div key={size} style={s.chipCell}>
              <div style={{ ...s.chip, height: size + 12, borderRadius: (size + 12) / 2 }}>
                <VeraCharacter ref={(h: VeraHandle | null) => void (chips.current[i] = h)} size={size} {...common} />
                <span style={{ ...s.chipLabel, fontSize: size >= 64 ? 13 : 11 }}>VERA</span>
              </div>
              <span style={s.chipSize}>{size}PX</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );

  if (clean) return <main style={{ ...s.page, gridTemplateColumns: "1fr" }}>{stage}</main>;

  return (
    <main style={s.page}>
      {stage}
      <aside style={s.panel}>
        <header>
          <div style={s.label}>Character preview</div>
          <p style={s.lede}>Tap to poke, press to squish, drag to spin (spin hard: dizzy).</p>
        </header>

        <Group title="State">
          <div style={s.grid}>
            {VERA_STATES.map((st) => (
              <Btn key={st} on={!mood && st === state} onClick={() => (setState(st), setMood(undefined))}>
                {st}
              </Btn>
            ))}
          </div>
        </Group>

        <Group title="Mood (override)">
          <div style={s.grid3}>
            {PEW_MOODS.map((m) => (
              <Btn key={m} small on={m === mood} onClick={() => setMood(m === mood ? undefined : m)}>
                {m}
              </Btn>
            ))}
          </div>
        </Group>

        <Group title="Prop">
          <div style={s.grid3}>
            {(["auto", "none", ...VERA_PROPS] as const).map((p) => (
              <Btn key={p} small on={p === prop} onClick={() => setProp(p)}>
                {p}
              </Btn>
            ))}
          </div>
        </Group>

        <Group title="Pulses">
          <div style={s.row}>
            {(["evidence", "step", "risk"] as const).map((k) => (
              <Btn key={k} onClick={() => pulse(k)} style={{ flex: 1, ...(k === "risk" ? { color: C.risk } : null) }}>
                {k}
              </Btn>
            ))}
          </div>
        </Group>

        <Group title="Look at">
          <LookPad look={look} on={lookOn} onToggle={setLookOn} />
        </Group>

        <Group title="Mic level (listening)">
          <ModeSwitch mode={inMode} onChange={setIn} withMic />
          <Slider value={inManual} disabled={inMode !== "manual"} onChange={setInManual} getter={inputLevel} />
          {micError && <div style={s.error}>{micError}</div>}
        </Group>

        <Group title="Voice level (speaking)">
          <ModeSwitch mode={outMode} onChange={setOutMode} />
          <Slider value={outManual} disabled={outMode !== "manual"} onChange={setOutManual} getter={outputLevel} />
        </Group>

        <Group title="Runtime">
          <label style={s.check}>
            <input type="checkbox" checked={paused} onChange={(e) => setPaused(e.target.checked)} /> Paused
          </label>
          <div style={s.stat}>{perf}</div>
          <div style={s.stat}>Presses: {presses}</div>
        </Group>
      </aside>
    </main>
  );
}

function Btn({ on, small, onClick, children, style }: { on?: boolean; small?: boolean; onClick: () => void; children: ReactNode; style?: CSSProperties }) {
  return (
    <button type="button" onClick={onClick} style={{ ...s.button, ...(small ? s.buttonSmall : null), ...(on ? s.buttonOn : null), ...style }}>
      {children}
    </button>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={s.group}>
      <div style={s.label}>{title}</div>
      {children}
    </section>
  );
}

/** Drag in the pad to set where she looks. */
function LookPad({ look, on, onToggle }: { look: { current: { x: number; y: number } }; on: boolean; onToggle: (v: boolean) => void }) {
  const dot = useRef<HTMLDivElement>(null);
  const place = () => {
    if (dot.current) dot.current.style.transform = `translate(${look.current.x * 60}px, ${look.current.y * 40}px)`;
  };
  useEffect(place, []);
  const set = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    look.current = { x: Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1)), y: Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1)) };
    place();
    if (!on) onToggle(true);
  };
  return (
    <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
      <div
        style={s.pad}
        onPointerDown={(e) => (e.currentTarget.setPointerCapture(e.pointerId), set(e))}
        onPointerMove={(e) => e.buttons && set(e)}
      >
        <div style={s.padCross} />
        <div ref={dot} style={{ ...s.padDot, opacity: on ? 1 : 0.3 }} />
      </div>
      <Btn small on={!on} onClick={() => onToggle(!on)}>
        {on ? "release" : "free"}
      </Btn>
    </div>
  );
}

function ModeSwitch({ mode, onChange, withMic }: { mode: Mode; onChange: (m: Mode) => void; withMic?: boolean }) {
  const modes: Mode[] = withMic ? ["sim", "manual", "mic"] : ["sim", "manual"];
  const names: Record<Mode, string> = { sim: "Simulated", manual: "Slider", mic: "Use my mic" };
  return (
    <div style={s.seg}>
      {modes.map((m) => (
        <button key={m} type="button" onClick={() => onChange(m)} style={{ ...s.segButton, ...(m === mode ? s.segOn : null) }}>
          {names[m]}
        </button>
      ))}
    </div>
  );
}

/** A slider plus a live meter of the getter (updated from rAF, no re-render). */
function Slider({ value, disabled, onChange, getter }: { value: number; disabled: boolean; onChange: (v: number) => void; getter: () => number }) {
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      if (bar.current) bar.current.style.transform = `scaleX(${Math.max(0, Math.min(1, getter()))})`;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [getter]);
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <input type="range" min={0} max={1} step={0.01} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} style={{ width: "100%", accentColor: C.gold, opacity: disabled ? 0.4 : 1 }} />
      <div style={s.meter}>
        <div ref={bar} style={s.meterBar} />
      </div>
    </div>
  );
}

const dotGrid = `radial-gradient(${C.line} 1px, transparent 1px)`;
const s: Record<string, CSSProperties> = {
  page: { minHeight: "100vh", display: "grid", gridTemplateColumns: "minmax(560px, 1fr) 360px", background: C.canvas, color: C.text, fontFamily: "Inter, system-ui, -apple-system, sans-serif" },
  stage: { display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 20, padding: "40px 24px" },
  heroWrap: { position: "relative" },
  caption: { display: "flex", alignItems: "center", gap: 10, fontFamily: MONO, fontSize: 12, letterSpacing: "0.24em", textTransform: "uppercase" },
  wordmark: { color: C.gold },
  sep: { color: C.muted },
  note: { color: C.muted },
  chipRow: { display: "flex", gap: 24, alignItems: "flex-end", marginTop: 12 },
  chipCell: { display: "flex", flexDirection: "column", alignItems: "center", gap: 8 },
  chip: { display: "flex", alignItems: "center", gap: 4, padding: "6px 18px 6px 6px", background: C.surface, border: `1px dashed ${C.line}` },
  chipLabel: { fontFamily: MONO, letterSpacing: "0.24em", color: C.gold },
  chipSize: { color: C.muted, fontSize: 10, fontFamily: MONO, letterSpacing: "0.16em" },
  panel: { borderLeft: `1px dashed ${C.line}`, background: C.surface, padding: "28px 22px", display: "flex", flexDirection: "column", gap: 20, overflowY: "auto", maxHeight: "100vh", boxSizing: "border-box" },
  label: { color: C.muted, fontSize: 11, letterSpacing: "0.22em", textTransform: "uppercase", fontFamily: MONO },
  lede: { margin: "8px 0 0", color: C.muted, fontSize: 13, lineHeight: 1.5 },
  group: { display: "grid", gap: 10 },
  grid: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 },
  grid3: { display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6 },
  row: { display: "flex", gap: 6 },
  button: { background: C.canvas, color: C.text, border: `1px solid ${C.line}`, borderRadius: 10, padding: "8px 10px", fontSize: 13, textTransform: "capitalize", cursor: "pointer", fontFamily: "inherit" },
  buttonSmall: { fontSize: 12, padding: "6px 6px" },
  buttonOn: { borderColor: C.gold, color: C.gold },
  seg: { display: "flex", background: C.canvas, border: `1px solid ${C.line}`, borderRadius: 10, padding: 3, gap: 3 },
  segButton: { flex: 1, background: "transparent", color: C.muted, border: 0, borderRadius: 7, padding: "6px 8px", fontSize: 12, cursor: "pointer", fontFamily: "inherit" },
  segOn: { background: C.line, color: C.text },
  meter: { height: 4, borderRadius: 2, background: C.canvas, overflow: "hidden" },
  meterBar: { height: "100%", transformOrigin: "left", background: C.gold },
  check: { display: "flex", alignItems: "center", gap: 8, fontSize: 13 },
  stat: { color: C.muted, fontSize: 12, fontVariantNumeric: "tabular-nums", fontFamily: MONO },
  error: { color: C.risk, fontSize: 12 },
  pad: { position: "relative", width: 140, height: 100, borderRadius: 12, border: `1px dashed ${C.line}`, background: C.canvas, backgroundImage: dotGrid, backgroundSize: "10px 10px", touchAction: "none", cursor: "crosshair", display: "grid", placeItems: "center" },
  padCross: { position: "absolute", left: "50%", top: "50%", width: 6, height: 6, marginLeft: -3, marginTop: -3, borderRadius: 3, background: C.line },
  padDot: { width: 12, height: 12, borderRadius: 6, background: C.gold },
};

document.body.style.margin = "0";
document.body.style.background = C.canvas;
createRoot(document.getElementById("root")!).render(<Preview />);
