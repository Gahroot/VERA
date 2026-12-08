import { useTextInvestigation } from "./useTextInvestigation";
/**
 * THE VERA experience: the opening moment, then the conversation on the stage.
 * Driven by anything shaped like `useVeraVoice` (the live voice, or the mock).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type FormEvent } from "react";
import { ChevronDown, Lightbulb } from "lucide-react";
import type { InvestigationResult, InvestigationStep } from "@vera/investigation";
import type { MotionMode } from "../character/kernel/types";
import { VeraCharacter, type VeraHandle } from "../character";
import { createVeraBus } from "../character/kernel/bus";
import { personalityInput } from "../character/kernel/registry";
import type { VeraEvent } from "../character/kernel/types";
import { Stage, type ScenarioHandler } from "../stage";
import { ARROW, Glyph } from "../stage/icons";
import type { VeraVoice } from "../voice/useVeraVoice";
import { MOCK_LABEL } from "./useMockVoice";

export const STARTERS = [
  "What should I be worried about today?",
  "What's our exposure on the Dallas property?",
  "Who owes us money more than 90 days?",
  "Which loans mature in the next 12 months?",
];

const LONG_RUN_MS = 15_000;

const MIC = "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z M5.5 11a6.5 6.5 0 0 0 13 0 M12 17.5V21";
const MIC_OFF = "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z M5.5 11a6.5 6.5 0 0 0 13 0 M12 17.5V21 M4 4l16 16";
const STOP = "M7 7h10v10H7z";
const HANG_UP = "M6.5 6.5l11 11 M17.5 6.5l-11 11";

/** The sentence VERA is saying now: the last one, partial or not. */
function currentSentence(text: string): string {
  const parts = text.trim().split(/(?<=[.!?])\s+/).filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
}

export interface ExperienceTurn {
  question: string;
  result: InvestigationResult;
  steps: InvestigationStep[];
}

export interface ExperienceProps {
  voice: VeraVoice;
  mock?: boolean;
  onScenarioChange: ScenarioHandler;
  /** Earlier turns of a reopened conversation, shown in the stage's history. */
  initialTurns?: ExperienceTurn[] | undefined;
  /** Each finished investigation, once, with the question that asked it. */
  onTurn?: ((turn: ExperienceTurn) => void) | undefined;
  /** Context for a fresh voice session (a summary of the conversation so far). */
  seed?: (() => string | undefined) | undefined;
  /** Ask this as soon as the page opens (deep links: /ask?q=…). */
  initialQuestion?: string | undefined;
  motionMode?: MotionMode | undefined;
  voiceSignIn?: ReactNode;
}

export function Experience({ voice, mock = false, onScenarioChange, initialTurns, onTurn, seed, initialQuestion, motionMode, voiceSignIn }: ExperienceProps) {
  const vera = useRef<VeraHandle>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const textChat = useTextInvestigation();
  const [showVoiceSignIn, setShowVoiceSignIn] = useState(false);
  const [questions, setQuestions] = useState<Record<string, string>>(() => Object.fromEntries((initialTurns ?? []).map((t) => [t.result.investigationId, t.question])));
  const [typedSteps, setTypedSteps] = useState<InvestigationStep[]>([]);
  const [pending, setPending] = useState<string | null>(null);
  const [history, setHistory] = useState<InvestigationResult[]>(() => (initialTurns ?? []).map((t) => t.result));
  const pastSteps = useMemo(() => (initialTurns ?? []).flatMap((t) => t.steps), [initialTurns]);
  const [examplesOpen, setExamplesOpen] = useState(false);
  const connectVoice = useCallback(
    (microphone: boolean) => {
      const context = seed?.();
      return voice.connect({ microphone, ...(context ? { seed: context } : {}) });
    },
    [seed, voice],
  );
  const [dismissedError, setDismissedError] = useState<string | undefined>();
  const [longRun, setLongRun] = useState(false);

  const { state, lastResult, steps, toolError, error, transcripts } = voice;
  const live = state === "listening" || state === "thinking" || state === "speaking";

  // ── Asking ──────────────────────────────────────────────────────
  /** Ask a question: straight over the live session, or connect (text only) and ask once it's ready. */
  const ask = useCallback(
    (question: string): boolean => {
      const q = question.trim();
      if (!q || textChat.run) return false;
      if (!mock && !live) {
        if (state === "connecting") voice.end();
        const context = history.slice(-6).flatMap((r) => [
          { role: "user" as const, text: questions[r.investigationId] || r.interpreted.question },
          { role: "assistant" as const, text: r.report?.executiveSummary || r.spoken || r.headline },
        ]);
        return textChat.send(q, context, (result, steps) => {
          setHistory((h) => [...h, result]);
          setTypedSteps((previous) => [...previous, ...steps]);
          setQuestions((previous) => ({ ...previous, [result.investigationId]: q }));
          onTurnRef.current?.({ question: q, result, steps });
        });
      }
      if (live) return voice.sendText(q);
      if (state === "connecting") {
        setPending(q);
        return true;
      }
      setPending(q);
      voice.reset();
      void connectVoice(false);
      return true;
    },
    [live, state, voice, connectVoice, mock, history, questions, textChat.run, textChat.send],
  );

  // A deep-linked question is asked once, as the page opens.
  const askedInitial = useRef(false);
  useEffect(() => {
    if (!initialQuestion || askedInitial.current) return;
    const timer = window.setTimeout(() => {
      if (ask(initialQuestion)) askedInitial.current = true;
    }, 0);
    return () => window.clearTimeout(timer);
  }, [initialQuestion, ask]);

  // A question asked before the session was ready goes out as soon as it is.
  useEffect(() => {
    if (!pending) return;
    if (state === "listening") {
      voice.sendText(pending);
      setPending(null);
    } else if (state === "error") setPending(null);
  }, [pending, state, voice]);

  const talk = useCallback(() => {
    if (textChat.run) return;
    if (voiceSignIn) { setShowVoiceSignIn((s) => !s); return; }
    voice.reset();
    void connectVoice(true);
  }, [voice, connectVoice, textChat.run, voiceSignIn]);

  const toggleMic = useCallback(() => {
    if (state === "connecting") { voice.end(); return; }
    if (!live) return talk();
    if (voice.textOnly) {
      voice.end();
      void connectVoice(true);
    } else voice.setMuted(!voice.muted);
  }, [state, talk, voice, connectVoice, live]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ask(text)) setText("");
  };

  // Space talks (or mutes), Escape interrupts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (state === "speaking" || state === "thinking") voice.interrupt();
      } else if (e.key === " " && !e.repeat && !isTyping(e.target) && !(e.target instanceof Element && e.target.closest("button, a, summary, [role=button]")) && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (document.querySelector(".vs-drawer")) return;
        e.preventDefault();
        toggleMic();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state, toggleMic, voice]);

  // ── VERA's events: real app state → VeraBus (her director decides how she looks) ──
  const bus = useMemo(() => createVeraBus({ record: 400 }), []);
  const emit = useCallback((e: VeraEvent) => bus.emit(e), [bus]);
  const running = !!voice.activeTool;

  const session = state === "error" ? (error?.kind === "microphone" ? "idle" : "error") : state === "connecting" || voice.reconnecting ? "connecting" : live ? "live" : state === "idle" ? "idle" : "ended";
  useEffect(() => emit({ type: "session", state: session, ...(error?.message ? { detail: error.message } : {}) }), [emit, session, error?.message]);
  const micOn = live && !voice.textOnly && !voice.muted;
  useEffect(() => emit({ type: "mic", on: micOn }), [emit, micOn]);
  useEffect(() => emit({ type: "vera.speaking", on: state === "speaking" }), [emit, state]);
  useEffect(() => emit({ type: "vera.thinking", on: state === "thinking" }), [emit, state]);
  useEffect(() => {
    if (voice.investigationId) emit({ type: "investigation.start", investigationId: voice.investigationId, ...(voice.activeTool ? { tool: voice.activeTool } : {}) });
  }, [emit, voice.investigationId, voice.activeTool]);

  // Every step (and every change of a step's state) once, with a physical pulse.
  const seenSteps = useRef(new Map<string, string>());
  useEffect(() => {
    for (const step of steps) {
      const key = `${step.investigationId}:${step.seq}`;
      if (seenSteps.current.get(key) === step.state) continue;
      const fresh = !seenSteps.current.has(key);
      seenSteps.current.set(key, step.state);
      const { task: _task, ...activity } = step;
      emit({ type: "step", step: activity });
      if (fresh) vera.current?.pulse("step");
    }
  }, [steps, emit]);

  const landed = useRef<string | undefined>(undefined);
  const askedRef = useRef("");
  const onTurnRef = useRef(onTurn);
  onTurnRef.current = onTurn;
  useEffect(() => {
    if (!lastResult || landed.current === lastResult.investigationId) return;
    landed.current = lastResult.investigationId;
    setHistory((h) => (h.some((r) => r.investigationId === lastResult.investigationId) ? h : [...h, lastResult]));
    const asked = askedRef.current || lastResult.interpreted.question;
    setQuestions((previous) => ({ ...previous, [lastResult.investigationId]: asked }));
    onTurnRef.current?.({ question: asked, result: lastResult, steps: steps.filter((s) => s.investigationId === lastResult.investigationId) });
    // Citations belong to the chat, not the floating character.
    emit({ type: "result", result: { ...lastResult, evidence: [], visuals: [] } });
    vera.current?.pulse("evidence");
    if (!lastResult.issues.some((i) => i.severity === "material")) return;
    const timer = window.setTimeout(() => vera.current?.pulse("risk"), 900);
    return () => clearTimeout(timer);
  }, [lastResult, emit]);

  const errored = useRef<string | undefined>(undefined);
  useEffect(() => {
    const te = voice.toolError;
    if (!te || errored.current === `${te.investigationId}:${te.message}`) return;
    errored.current = `${te.investigationId}:${te.message}`;
    emit({ type: "tool.error", investigationId: te.investigationId, message: te.message });
  }, [voice.toolError, emit]);

  useEffect(() => {
    setLongRun(false);
    if (!running) return;
    const timer = window.setTimeout(() => setLongRun(true), LONG_RUN_MS);
    return () => clearTimeout(timer);
  }, [running, voice.investigationId]);

  // The evidence drawer: open (with the record it shows) and close.
  const [drawerOpen, setDrawerOpen] = useState(false);
  const onOpenEvidence = useCallback(
    (target: { evidenceIds?: string[]; investigationId: string }) => {
      const r = history.find((h) => h.investigationId === target.investigationId) ?? lastResult;
      const ev = r?.evidence.find((e) => target.evidenceIds?.includes(e.id));
      if (ev) emit({ type: "evidence.open", evidence: ev });
    },
    [emit, history, lastResult],
  );
  useEffect(() => {
    if (!drawerOpen) emit({ type: "evidence.close" });
  }, [drawerOpen, emit]);
  // The user: speaking (the voice session's open, unfinished user turn), typing in the box, idle.
  const lastEntry = transcripts[transcripts.length - 1];
  const userSpeaking = state === "listening" && lastEntry?.role === "user" && !lastEntry.final && !lastEntry.typed;
  useEffect(() => emit({ type: "user.speaking", on: userSpeaking }), [emit, userSpeaking]);
  const typing = text.trim().length > 0;
  useEffect(() => emit({ type: "user.typing", on: typing }), [emit, typing]);
  const toldLines = useRef(new Set<string>());
  useEffect(() => {
    for (const t of transcripts) {
      if (t.role !== "user" || !t.final || toldLines.current.has(t.id)) continue;
      toldLines.current.add(t.id);
      personalityInput.transcript(t.text);
    }
  }, [transcripts]);
  const lastInput = useRef(0);
  useEffect(() => {
    // Real inactivity: no pointer, key or voice for a while (reported each 30 s of quiet).
    lastInput.current = performance.now();
    const mark = () => void (lastInput.current = performance.now());
    const opts = { passive: true, capture: true } as const;
    for (const ev of ["pointermove", "pointerdown", "keydown", "wheel"] as const) window.addEventListener(ev, mark, opts);
    const iv = window.setInterval(() => {
      const quiet = (performance.now() - lastInput.current) / 1000;
      if (quiet >= 30) emit({ type: "user.idle", seconds: Math.round(quiet) });
    }, 30_000);
    return () => {
      for (const ev of ["pointermove", "pointerdown", "keydown", "wheel"] as const) window.removeEventListener(ev, mark, opts);
      clearInterval(iv);
    };
  }, [emit]);
  useEffect(() => {
    if (userSpeaking || state === "speaking") lastInput.current = performance.now();
  }, [userSpeaking, state]);
  const [evidenceRequest, setEvidenceRequest] = useState<{ evidenceId: string; key: number } | null>(null);
  const openFromVera = useCallback((evidenceId: string) => setEvidenceRequest((r) => ({ evidenceId, key: (r?.key ?? 0) + 1 })), []);

  // A failed investigation leaves the trail; the failure card says why.
  const failed = toolError && toolError.investigationId === voice.investigationId ? toolError : undefined;
  const trailSteps = failed ? steps.filter((s) => s.investigationId !== failed.investigationId) : steps;
  const opening = history.length === 0 && trailSteps.length === 0 && !lastResult && !textChat.run;
  const stageSteps = useMemo(() => [...pastSteps, ...typedSteps, ...trailSteps.filter((s) => !pastSteps.some((p) => p.investigationId === s.investigationId)), ...(textChat.run?.steps ?? [])], [pastSteps, typedSteps, trailSteps, textChat.run]);
  const stageResult = history.at(-1) ?? lastResult ?? null;

  let lastUser = -1;
  let lastVera = -1;
  transcripts.forEach((t, i) => (t.role === "user" ? (lastUser = i) : (lastVera = i)));
  const userLine = lastUser >= 0 ? transcripts[lastUser]!.text : "";
  const veraLine = lastVera > lastUser ? currentSentence(transcripts[lastVera]!.text) : "";
  const question = userLine || pending || "";
  askedRef.current = question;
  const hint = voice.reconnecting
    ? "The connection dropped. Reconnecting…"
    : state === "connecting"
      ? "Connecting to VERA…"
      : state === "thinking"
        ? running
          ? longRun
            ? "Still working. This one reads a lot of records."
            : "Investigating…"
          : "Thinking…"
        : state === "listening"
          ? voice.textOnly
            ? "Type a question below, or press the mic to talk."
            : voice.muted
              ? "Mic muted. Type, or press Space to unmute."
              : "Listening…"
          : "";

  const showError = state === "error" && error && error.kind !== "login";
  const card =
    failed && dismissedError !== failed.investigationId ? (
      <div className="va-card va-card--fail" role="alert">
        <div className="va-card__title">I couldn't finish that</div>
        <p className="va-card__text">{failed.message}</p>
        <p className="va-card__note">No figures were guessed. Try again, or ask it another way.</p>
        <button type="button" className="va-link" onClick={() => setDismissedError(failed.investigationId)}>
          Dismiss
        </button>
      </div>
    ) : showError ? (
      <div className={`va-card ${error.kind === "microphone" ? "va-card--watch" : "va-card--fail"}`} role="alert">
        <div className="va-card__title">{error.kind === "microphone" ? "VERA can't hear you" : "VERA lost her voice connection"}</div>
        <p className="va-card__text">{error.kind === "microphone" ? "The microphone is blocked or missing. You can still type your questions." : error.message}</p>
        <div className="va-card__actions">
          {error.kind === "microphone" ? (
            <button
              type="button"
              className="va-btn va-btn--quiet"
              onClick={() => {
                voice.reset();
                voice.end();
                inputRef.current?.focus();
              }}
            >
              Continue by typing
            </button>
          ) : (
            <button type="button" className="va-btn va-btn--quiet" onClick={talk}>
              Reconnect
            </button>
          )}
        </div>
      </div>
    ) : null;

  const caption = card || textChat.error || (live && !voice.textOnly) || (showVoiceSignIn && voiceSignIn) ? (
    <div className="va-caption" aria-live="polite">
      {card}
      {textChat.error ? <div className="va-notice" role="alert">{textChat.error} <button type="button" className="vc-link" onClick={textChat.clearError}>Dismiss</button></div> : null}
      {showVoiceSignIn && voiceSignIn ? <div className="va-signin">{voiceSignIn}</div> : null}
      {live && !voice.textOnly && (state === "speaking" || (opening && hint)) ? <div className="va-caption__vera">{veraLine || hint}</div> : null}
    </div>
  ) : null;

  const fillExample = (q: string) => {
    setText(q);
    setExamplesOpen(false);
    inputRef.current?.focus();
  };
  const example = STARTERS[0]!;
  const examples = opening && !text ? (
    <div className="va-examples">
      <div className="va-example">
        <button type="button" className="va-example__main" onClick={() => fillExample(example)}>
          <Lightbulb className="va-example__icon" aria-hidden="true" />
          <span>{example}</span>
        </button>
        <button type="button" className="va-example__more" aria-label="More example questions" aria-expanded={examplesOpen} aria-controls="va-example-menu" onClick={() => setExamplesOpen((o) => !o)}>
          <ChevronDown aria-hidden="true" />
        </button>
      </div>
      {examplesOpen ? (
        <ul id="va-example-menu" className="va-example__menu" role="menu" aria-label="Example questions">
          {STARTERS.map((s) => (
            <li key={s} role="none">
              <button type="button" role="menuitem" onClick={() => fillExample(s)}>
                {s}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  ) : null;

  const micLabel = state === "connecting" ? "Cancel voice connection" : !live ? "Enable voice (Space)" : voice.textOnly ? "Switch to voice" : voice.muted ? "Unmute (Space)" : "Mute (Space)";
  const input = (
    <div className="va-composer">
    <form className="va-bar" onSubmit={submit}>
      <button type="button" className={`va-mic ${micOn ? "is-on" : ""} ${state === "connecting" ? "is-busy" : ""}`} onClick={toggleMic} disabled={!!textChat.run} aria-label={micLabel} title={micLabel} aria-pressed={micOn}>
        <MicRing level={voice.inputLevel} on={micOn} />
        <Glyph d={live && !micOn ? MIC_OFF : MIC} size={20} />
      </button>
      <input
        ref={inputRef}
        className="va-text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={opening ? "Message VERA…" : "Ask a follow-up…"}
        aria-label="Type a question for VERA"
        enterKeyHint="send"
      />
      {state === "speaking" ? (
        <button type="button" className="va-pill" onClick={voice.interrupt} title="Interrupt (Esc)">
          <Glyph d={STOP} size={14} />
          Interrupt
        </button>
      ) : null}
      {text.trim() ? (
        <button type="submit" className="va-send" aria-label="Send" disabled={!!textChat.run}>
          <Glyph d={ARROW} size={18} />
        </button>
      ) : live ? (
        <button type="button" className="va-end" onClick={voice.end} aria-label="End the session" title="End the session">
          <Glyph d={HANG_UP} size={16} />
        </button>
      ) : null}
    </form>
    {examples}
    </div>
  );

  const hero = (
    <div className="va-hero">
      <h1 className="va-hero__title">What do you want to know about the business?</h1>
      <p className="va-hero__sub">Ask across your financials, project tracker and documents. VERA shows you where the answer came from.</p>
      {live && !voice.textOnly ? <p className="vc-muted">{voice.muted ? "Voice is muted." : "Voice session is on."}</p> : null}
    </div>
  );

  return (
    <div className="vera-app" data-opening={opening ? "" : undefined}>
      <Stage
        steps={stageSteps}
        result={stageResult}
        draft={textChat.run?.draft ?? voice.draft}
        questions={questions}
        {...(textChat.run ? { activeId: textChat.run.id } : {})}
        history={history}
        question={textChat.run?.question ?? question}
        onAskFollowUp={(q) => void ask(q)}
        onScenarioChange={onScenarioChange}
        onDrawerChange={setDrawerOpen}
        onOpenEvidence={onOpenEvidence}
        evidenceRequest={evidenceRequest}
        characterSlot={
          <div className="va-vera">
            <VeraCharacter
              ref={vera}
              size={420}
              state="idle"
              bus={bus}
              {...(motionMode ? { mode: motionMode } : {})}
              onOpenEvidence={openFromVera}
              inputLevel={voice.inputLevel}
              outputLevel={voice.outputLevel}
              label="VERA"
              style={{ width: "100%", height: "100%" }}
            />
          </div>
        }
        idleSlot={hero}
        captionSlot={caption}
        inputSlot={input}
      />
      {mock ? (
        <div className="va-mock" title="No server, no microphone, no OpenAI: results and step timings recorded from real runs of VERA's tools; the voice is simulated.">
          {MOCK_LABEL}
        </div>
      ) : null}
    </div>
  );
}

/** The mic button's ring, swelling with the mic level (read each frame, no re-render). */
function MicRing({ level, on }: { level: () => number; on: boolean }) {
  const ring = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!on) {
      if (ring.current) ring.current.style.transform = "scale(1)";
      return;
    }
    let raf = 0;
    let v = 0;
    const tick = () => {
      v = v * 0.7 + level() * 0.3;
      if (ring.current) ring.current.style.transform = `scale(${1 + v * 0.9})`;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [level, on]);
  return <span ref={ring} className="va-mic__ring" style={{ "--on": on ? 1 : 0 } as CSSProperties} aria-hidden="true" />;
}
