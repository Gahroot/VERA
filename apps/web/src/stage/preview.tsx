/**
 * Stage preview with MOCK data (development only). Plays a mock investigation:
 * steps stream in, then the result lands. URL params for screenshots:
 *   ?fx=0|1|2     which fixture to play first
 *   &at=trail     freeze mid-investigation
 *   &at=result    skip straight to the result
 *   &history=1    preload earlier fixtures into the conversation rail
 */
import "@fontsource-variable/instrument-sans";
import "../styles/globals.css";
import { StrictMode, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { InvestigationResult, InvestigationStep } from "@vera/investigation";
import { Stage, type ScenarioHandler } from "./index";
import { MOCK_RESULTS as MOCKS, mockStepEvents } from "./fixtures";

/** Recorded REAL engine results (apps/server, synthetic company), saved for layout testing. */
const REAL = Object.entries(import.meta.glob<InvestigationResult>("./fixtures/real/*.json", { eager: true, import: "default" }))
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([path, r]) => ({ r, name: path.replace(/^.*\/|\.json$/g, "") }));
const MOCK_RESULTS: InvestigationResult[] = [...MOCKS, ...REAL.map((x) => x.r)];
const LABELS = [...MOCKS.map((r, i) => `${i + 1}. mock · ${r.tool.replace(/_/g, " ")}`), ...REAL.map((x, i) => `${MOCKS.length + i + 1}. recorded · ${x.name}`)];

const params = new URLSearchParams(location.search);
// ?theme=light|dark mirrors the shell's sun/moon toggle (default dark).
document.documentElement.dataset.theme = params.get("theme") === "light" ? "light" : "dark";
const STEP_MS = 520;

/** Mock of the server's scenario tool: exact cents arithmetic, artificial latency. */
const mockScenario: ScenarioHandler = async (a) => {
  await new Promise((r) => setTimeout(r, 650));
  const over90 = 61140288n;
  const pct = BigInt(Math.round(Number(a.recoveryPct ?? "60") * 100));
  const deposits = BigInt(Math.round(Number(a.applyDeposits ?? "0") * 100));
  let recovered = (over90 * pct + 5000n) / 10000n + deposits;
  if (recovered > over90) recovered = over90;
  const cents = (n: bigint) => `${n / 100n}.${String(n % 100n).padStart(2, "0")}`;
  return [
    { label: "Expected write-off", value: cents(over90 - recovered), unit: "USD", tone: "risk" },
    { label: "Expected recovery", value: cents(recovered), unit: "USD", tone: "good" },
  ];
};

function MockCharacter({ busy }: { busy: boolean }) {
  return <div className={`pv-orb ${busy ? "is-busy" : ""}`} aria-label="VERA character placeholder" />;
}

function Preview() {
  const [steps, setSteps] = useState<InvestigationStep[]>([]);
  const [result, setResult] = useState<InvestigationResult | null>(null);
  const [history, setHistory] = useState<InvestigationResult[]>(() => {
    if (params.get("history") !== "1") return [];
    const fx = Number(params.get("fx") ?? 0);
    return MOCK_RESULTS.filter((_, i) => i !== fx);
  });
  const [question, setQuestion] = useState("");
  const [caption, setCaption] = useState("");
  const timers = useRef<number[]>([]);

  const play = useCallback((idx: number, mode: string | null = null) => {
    const fx = MOCK_RESULTS[idx];
    if (!fx) return;
    timers.current.forEach(clearTimeout);
    timers.current = [];
    setResult((prev) => {
      if (prev) setHistory((h) => (h.some((r) => r.investigationId === prev.investigationId) ? h : [...h, prev]));
      return null;
    });
    setQuestion(fx.interpreted.question);
    setCaption(`You: ${fx.interpreted.question}`);
    const events = mockStepEvents(fx.investigationId);
    if (mode === "result") {
      setSteps(events);
      setResult(fx);
      setCaption(fx.spoken);
      return;
    }
    const stopAt = mode === "trail" ? Math.ceil(events.length * 0.55) : events.length;
    setSteps([]);
    events.slice(0, stopAt).forEach((ev, i) => {
      timers.current.push(window.setTimeout(() => setSteps((s) => [...s, ev]), 300 + i * STEP_MS));
    });
    if (mode !== "trail") {
      timers.current.push(
        window.setTimeout(() => {
          setResult(fx);
          setCaption(fx.spoken);
        }, 300 + events.length * STEP_MS + 400),
      );
    }
  }, []);

  useEffect(() => {
    play(Number(params.get("fx") ?? 0), params.get("at"));
    const t = timers.current;
    return () => t.forEach(clearTimeout);
  }, [play]);

  const busy = steps.length > 0 && !result;
  return (
    <>
      <Stage
        steps={steps}
        result={result}
        history={history}
        question={question}
        onAskFollowUp={(q) => {
          const i = MOCK_RESULTS.findIndex((r) => r.interpreted.question === q);
          play(i >= 0 ? i : (MOCK_RESULTS.findIndex((r) => r.investigationId === result?.investigationId) + 1) % MOCK_RESULTS.length);
        }}
        onScenarioChange={mockScenario}
        characterSlot={<MockCharacter busy={busy} />}
        captionSlot={<span className="pv-caption">{caption}</span>}
        inputSlot={
          <div className="pv-input">
            <span className="pv-mic" />
            <span className="pv-placeholder">Ask VERA about the business…</span>
          </div>
        }
      />
      <div className="pv-switch" aria-label="Mock fixtures">
        <span>MOCK / RECORDED</span>
        {MOCK_RESULTS.map((r, i) => (
          <button key={r.investigationId} type="button" onClick={() => play(i)} title={r.interpreted.question}>
            {LABELS[i]}
          </button>
        ))}
      </div>
    </>
  );
}

const css = `
.pv-orb{width:62%;height:62%;margin:auto;border-radius:50%;background:#3A2E12;border:1px solid #5a4818;box-shadow:inset 0 0 0 6px #141416,0 0 0 1px #26262A;position:relative;animation:pvb 4s ease-in-out infinite}
.pv-orb::after{content:"";position:absolute;inset:34%;border-radius:50%;background:#F5C451;box-shadow:0 0 24px rgba(245,196,81,.6)}
.pv-orb.is-busy{animation-duration:1.2s}
@keyframes pvb{50%{opacity:.82}}
.pv-caption{display:block;font-size:19px;line-height:1.4;color:var(--ink-muted);max-width:860px;margin:0 auto;text-wrap:balance}
.pv-input{display:flex;align-items:center;gap:14px;height:54px;padding:0 20px;border-radius:999px;background:var(--surface);box-shadow:var(--card-shadow);max-width:720px;margin:0 auto}
.pv-mic{width:12px;height:12px;border-radius:50%;background:#F5C451;box-shadow:0 0 10px rgba(245,196,81,.6)}
.pv-placeholder{color:var(--ink-muted);font-size:16px}
.pv-switch{position:fixed;right:16px;bottom:16px;z-index:60;display:flex;flex-wrap:wrap;max-width:min(760px,calc(100vw - 32px));gap:6px;align-items:center;padding:6px;border-radius:12px;background:#141416;border:1px solid #26262A;font:11px ui-monospace,Menlo,monospace;color:#8E8E93}
.pv-switch span{padding:0 6px;letter-spacing:.1em;color:#FF9F43}
.pv-switch button{font:inherit;color:#F2F2F0;background:#18181B;border:1px solid #26262A;border-radius:8px;padding:5px 9px;cursor:pointer}
`;
const style = document.createElement("style");
style.textContent = css;
document.head.appendChild(style);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Preview />
  </StrictMode>,
);
