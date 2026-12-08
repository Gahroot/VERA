/**
 * Ask VERA: the conversation panel beside the living stage (character, investigations, voice,
 * captions and composer). Conversations persist in this browser; New chat ends the voice
 * session cleanly and resets the stage; a reopened conversation shows its investigations and
 * seeds a fresh voice session with a summary of them; `/ask?q=…` starts a new chat and asks.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Experience, type ExperienceTurn } from "@/app/Experience";
import "@/app/app.css";
import { liveScenario } from "@/app/scenario";
import { mockScenario } from "@/app/useMockVoice";
import { appendTurn, conversationSummary, getConversation, newConversationId } from "@/lib/conversations";
import { useMotionMode } from "@/lib/preferences";
import { SignIn } from "@/voice/SignIn";
import { useVoice } from "@/voice/VoiceProvider";
import { ConversationPanel } from "./ConversationPanel";

/** The conversation the stage is showing, kept across page changes in this tab. */
const ACTIVE_KEY = "vera.activeConversation";

function storedActive(): string | null {
  try {
    return sessionStorage.getItem(ACTIVE_KEY);
  } catch {
    return null;
  }
}
function storeActive(id: string | null): void {
  try {
    if (id) sessionStorage.setItem(ACTIVE_KEY, id);
    else sessionStorage.removeItem(ACTIVE_KEY);
  } catch {
    // Storage blocked: nothing to remember.
  }
}

export default function AskPage() {
  const { voice, mock, status, statusError, refreshStatus } = useVoice();
  const { conversationId } = useParams();
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const motionMode = useMotionMode();

  const [activeId, setActiveId] = useState<string | null>(() => storedActive());
  const [stageKey, setStageKey] = useState(0);
  const [initialQuestion, setInitialQuestion] = useState<string | undefined>();
  const activeRef = useRef(activeId);
  activeRef.current = activeId;

  const reset = useCallback(
    (id: string | null) => {
      voice.clearConversation();
      setActiveId(id);
      storeActive(id);
      setStageKey((k) => k + 1);
    },
    [voice],
  );

  // The address decides what the stage shows: /ask?new=1 and /ask?q=… start fresh, /ask/:id opens
  // that conversation, and bare /ask resumes the one this tab was on.
  const q = search.get("q");
  const fresh = search.get("new");
  useEffect(() => {
    if (q !== null || fresh !== null) {
      reset(null);
      setInitialQuestion(q?.trim() || undefined);
      navigate("/ask", { replace: true });
      return;
    }
    if (conversationId) {
      if (conversationId !== activeRef.current) {
        setInitialQuestion(undefined);
        reset(getConversation(conversationId) ? conversationId : null);
      }
      if (!getConversation(conversationId) && conversationId !== activeRef.current) navigate("/ask", { replace: true });
      return;
    }
    if (activeRef.current && getConversation(activeRef.current)) navigate(`/ask/${activeRef.current}`, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, q, fresh]);

  const conversation = activeId ? getConversation(activeId) : undefined;
  // Turns as they were when this stage opened; new ones arrive through the live voice.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const initialTurns = useMemo<ExperienceTurn[]>(() => (conversation?.turns ?? []).map((t) => ({ question: t.question, result: t.result, steps: t.steps })), [stageKey]);

  const onTurn = useCallback(
    (turn: ExperienceTurn) => {
      let id = activeRef.current;
      if (!id) {
        id = newConversationId();
        activeRef.current = id;
        setActiveId(id);
        storeActive(id);
        appendTurn(id, turn);
        navigate(`/ask/${id}`, { replace: true });
        return;
      }
      appendTurn(id, turn);
    },
    [navigate],
  );
  const seed = useCallback(() => conversationSummary(activeRef.current ? getConversation(activeRef.current) : undefined), []);

  const newChat = useCallback(() => {
    reset(null);
    setInitialQuestion(undefined);
    navigate("/ask");
  }, [navigate, reset]);
  const select = useCallback((id: string) => navigate(`/ask/${id}`), [navigate]);

  let main;
  if (!mock && statusError && !status) {
    main = (
      <Notice title="VERA's server isn't reachable right now">
        <p className="m-0 text-sm text-muted-foreground">{statusError}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={refreshStatus} className="glass-control min-h-11 rounded-full px-4 text-sm font-semibold">
            Try again
          </button>
          <a href="/ask?demo=mock" className="inline-flex min-h-11 items-center rounded-full px-4 text-sm font-semibold text-primary hover:underline">
            Open the offline demo (mock data)
          </a>
        </div>
      </Notice>
    );
  } else {
    main = (
      <Experience
        key={stageKey}
        voice={voice}
        voiceSignIn={!mock && status && !status.signedIn ? <SignIn reason={status.expired ? "Sign in again to enable voice." : status.reason} onSignedIn={refreshStatus} /> : undefined}
        mock={mock}
        onScenarioChange={mock ? mockScenario : liveScenario}
        initialTurns={initialTurns}
        onTurn={onTurn}
        seed={seed}
        initialQuestion={initialQuestion}
        motionMode={motionMode}
      />
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
      <ConversationPanel activeId={activeId} onSelect={select} onNew={newChat} />
      <div className="relative flex min-h-0 min-w-0 flex-1" data-vera-bounds="">
        {main}
      </div>
    </div>
  );
}

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="grid flex-1 place-items-center p-4">
      <div className="surface-card grid w-[min(100%,32rem)] gap-3 rounded-[var(--radius-card)] p-6">
        <h1 className="m-0 text-xl font-semibold">{title}</h1>
        {children}
      </div>
    </div>
  );
}
