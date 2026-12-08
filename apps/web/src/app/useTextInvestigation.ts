import { useCallback, useEffect, useRef, useState } from "react";
import type { InvestigationResult, InvestigationStep, ReportDraft } from "@vera/investigation";

type Message = { role: "user" | "assistant"; text: string };
export function useTextInvestigation() {
  const [run, setRun] = useState<{ id: string; question: string; steps: InvestigationStep[]; draft?: ReportDraft } | null>(null);
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const send = useCallback((question: string, history: Message[], finish: (result: InvestigationResult, steps: InvestigationStep[]) => void) => {
    if (controller.current) return false;
    const abort = new AbortController();
    controller.current = abort;
    const id = `chat_${crypto.randomUUID().replaceAll("-", "")}`;
    const steps: InvestigationStep[] = [];
    setError("");
    setRun({ id, question, steps: [] });
    void (async () => {
      let events: EventSource | undefined;
      const closeEvents = () => events?.close();
      abort.signal.addEventListener("abort", closeEvents, { once: true });
      try {
        const start = await fetch("/api/investigate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question, history, investigationId: id }), signal: abort.signal });
        if (!start.ok) throw new Error((await start.json().catch(() => null))?.error || "Couldn't start the investigation.");
        if (abort.signal.aborted) return;
        const path = `/api/investigations/${id}`;
        events = new EventSource(`${path}/steps`);
        events.addEventListener("step", (e: MessageEvent<string>) => {
          const step = JSON.parse(e.data) as InvestigationStep;
          steps.push(step);
          setRun((r) => r?.id === id ? { ...r, steps: [...steps] } : r);
        });
        events.addEventListener("draft", (e: MessageEvent<string>) => {
          const draft = JSON.parse(e.data) as ReportDraft;
          setRun((r) => r?.id === id ? { ...r, draft } : r);
        });
        events.addEventListener("end", closeEvents);
        // Result retrieval does not depend on the connection to the activity stream.
        const response = await fetch(`${path}/result?wait=1`, { signal: abort.signal });
        const body = await response.json();
        if (!response.ok || response.status === 202) throw new Error(body.error || "The investigation didn't finish in time. Try a narrower question.");
        if (!abort.signal.aborted) finish(body as InvestigationResult, [...steps]);
      } catch (e) {
        if (!abort.signal.aborted) setError(e instanceof Error ? e.message : "Couldn't finish the investigation.");
      } finally {
        closeEvents();
        if (controller.current === abort) controller.current = null;
        if (!abort.signal.aborted) setRun(null);
      }
    })();
    return true;
  }, []);
  return { run, send, error, clearError: () => setError("") };
}
