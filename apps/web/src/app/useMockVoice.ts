/**
 * MOCK voice for `/?demo=mock`: the same shape as `useVeraVoice`, replaying
 * RECORDED REAL tool runs (steps with their real relative timing, then the
 * real result) with a simulated voice. No server, no microphone, no OpenAI.
 *
 * Recordings: `stage/fixtures/recorded/*.json`, made by
 * `.local/record-tools.mts` running the server's tools through its StepBus.
 * The typed question picks a recording by keywords (else the briefing).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { InvestigationResult } from "@vera/investigation";
import type { InvestigationStep } from "@vera/investigation";
import type { ScenarioHandler } from "../stage";
import type { VeraVoice, VoiceSnapshot } from "../voice/useVeraVoice";

const WORD_MS = 210;

/** UI label for this mode. */
export const MOCK_LABEL = "MOCK DEMO · recorded real results · simulated voice";

/** One recorded real run (see `.local/record-tools.mts`). */
export interface Recording {
  recorded: true;
  source: string;
  tool: string;
  question: string;
  /** Regex source matched against the typed question. */
  keywords: string;
  totalMs: number;
  events: { at: number; step: InvestigationStep }[];
  result: InvestigationResult;
}

const RECORDINGS = import.meta.glob<Recording>("../stage/fixtures/recorded/*.json", { import: "default" });
const recName = (path: string) => path.replace(/^.*\//, "").replace(/\.json$/, "");
/** Keywords per recording, so we only load the one we replay (the files are large). */
const KEYWORDS: Record<string, RegExp> = {
  "dallas-exposure": /dallas|trinity|property exposure|guarant/,
  "corvane-stops-paying": /corvane|stops? paying|tenant exposure|default/,
  receivables: /owe|90|receivab|collect|arrear|aging|overdue/,
  "cost-anomalies": /cost|expens|anomal|unusual|invoice|vendor|duplicate|cam\b/,
  // The briefing runs the debt-maturity check among its five, so loan questions land there too.
  briefing: /today|attention|brief|worr|overview|morning|portfolio|loan|matur/,
};

/** Which recording answers a question: keywords first, else the briefing. */
export function pickRecording(question: string): string {
  const q = question.toLowerCase();
  for (const [name, re] of Object.entries(KEYWORDS)) if (re.test(q)) return name;
  return "briefing";
}

async function loadRecording(name: string): Promise<Recording> {
  const path = Object.keys(RECORDINGS).find((p) => recName(p) === name) ?? Object.keys(RECORDINGS).find((p) => recName(p) === "briefing")!;
  return RECORDINGS[path]!();
}

/** Real runs take 10–300 ms; replay them stretched to a watchable 2.5–6 s, keeping their real proportions. */
export function replayScale(totalMs: number): number {
  return Math.max(1, Math.min(6000, Math.max(2500, totalMs * 8)) / Math.max(1, totalMs));
}

const INITIAL: VoiceSnapshot = { state: "idle", reconnecting: false, muted: false, textOnly: false, transcripts: [], steps: [] };

export function useMockVoice(): VeraVoice {
  const [snap, setSnap] = useState<VoiceSnapshot>(INITIAL);
  const live = useRef(snap);
  live.current = snap;
  const timers = useRef<number[]>([]);
  const turn = useRef(0);
  const set = useCallback((patch: Partial<VoiceSnapshot> | ((s: VoiceSnapshot) => Partial<VoiceSnapshot>)) => {
    setSnap((s) => ({ ...s, ...(typeof patch === "function" ? patch(s) : patch) }));
  }, []);
  const later = (ms: number, fn: () => void) => timers.current.push(window.setTimeout(fn, ms));
  const clear = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };
  useEffect(() => clear, []);

  const speak = useCallback(
    (text: string, then?: () => void) => {
      const id = `mock_vera_${Date.now()}`;
      const words = text.split(" ");
      set((s) => ({ state: "speaking", transcripts: [...s.transcripts, { id, role: "vera", text: "", final: false }] }));
      words.forEach((_, i) => {
        later(250 + i * WORD_MS, () =>
          set((s) => ({ transcripts: s.transcripts.map((t) => (t.id === id ? { ...t, text: words.slice(0, i + 1).join(" "), final: i === words.length - 1 } : t)) })),
        );
      });
      later(250 + words.length * WORD_MS + 500, () => {
        set({ state: "listening" });
        then?.();
      });
    },
    [set],
  );

  const ask = useCallback(
    (text: string, typed: boolean) => {
      clear();
      const n = turn.current++;
      const name = pickRecording(text);
      set((s) => ({
        state: "thinking",
        steps: [],
        toolError: undefined,
        transcripts: [...s.transcripts, { id: `mock_user_${Date.now()}`, role: "user", text, final: true, ...(typed ? { typed } : {}) }],
      }));
      const ticket = n;
      void loadRecording(name).then((rec) => {
        if (turn.current !== ticket + 1) return; // a newer question superseded this one
        // A fresh id per ask, so asking the same thing twice lands as a new investigation.
        const investigationId = `${rec.result.investigationId}-t${n}`;
        const fx: InvestigationResult = { ...rec.result, investigationId };
        const k = replayScale(rec.totalMs);
        set({ activeTool: fx.tool, investigationId });
        for (const ev of rec.events) {
          const step = { ...ev.step, investigationId };
          later(300 + ev.at * k, () => set((s) => ({ steps: [...s.steps.filter((x) => x.seq !== step.seq), step].sort((a, b) => a.seq - b.seq) })));
        }
        later(300 + rec.totalMs * k + 400, () => {
          set({ lastResult: fx, activeTool: undefined });
          later(600, () => speak(fx.spoken));
        });
      });
    },
    [set, speak],
  );

  const connect = useCallback(
    async (options?: { microphone?: boolean; seed?: string }) => {
      if (live.current.state !== "idle" && live.current.state !== "error") return;
      set({ state: "connecting", textOnly: options?.microphone === false, error: undefined });
      later(700, () => set({ state: "listening" }));
    },
    [set],
  );

  // Simulated levels: a speech-like envelope while VERA speaks; a soft murmur while listening.
  const inputLevel = useCallback(() => {
    const s = live.current;
    if (s.state !== "listening" || s.muted || s.textOnly) return 0;
    const t = performance.now() / 1000;
    return Math.max(0, 0.12 + 0.1 * Math.sin(t * 2.1) * Math.sin(t * 7.3));
  }, []);
  const outputLevel = useCallback(() => {
    if (live.current.state !== "speaking") return 0;
    const t = performance.now() / 1000;
    const syllable = Math.abs(Math.sin(t * 9.5)) * (0.55 + 0.45 * Math.sin(t * 1.7));
    return Math.min(1, 0.15 + 0.6 * syllable);
  }, []);

  return useMemo<VeraVoice>(
    () => ({
      ...snap,
      model: "mock",
      connect,
      end: () => {
        clear();
        set({ state: "idle", activeTool: undefined });
      },
      reset: () => set({ state: "idle", error: undefined }),
      clearConversation: () => {
        clear();
        setSnap(INITIAL);
      },
      sendText: (text: string) => {
        const s = live.current;
        if (!text.trim() || s.state === "idle" || s.state === "connecting" || s.state === "error") return false;
        ask(text.trim(), true);
        return true;
      },
      interrupt: () => {
        if (live.current.state !== "speaking") return;
        clear();
        set((s) => ({ state: "listening", transcripts: s.transcripts.map((t) => ({ ...t, final: true })) }));
      },
      setMuted: (muted: boolean) => set({ muted }),
      inputLevel,
      outputLevel,
    }),
    [snap, connect, set, ask, inputLevel, outputLevel],
  );
}

/**
 * MOCK scenario tool. The recorded real results carry no scenario visuals, so
 * this only answers the stage preview's hand-made receivables fixture
 * (labelled mock there): exact cents arithmetic, artificial latency.
 */
export const mockScenario: ScenarioHandler = async (a) => {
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
