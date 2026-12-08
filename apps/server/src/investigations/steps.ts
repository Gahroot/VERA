/**
 * In-memory step streams, one per investigation. Steps are buffered so a
 * subscriber that arrives late (the browser opens the SSE stream while the
 * tool POST is in flight) still sees every step, in order.
 */
import type { InvestigationStep, ReportDraft, SourceSystem, TaskRef } from "@vera/investigation";

type Listener = (event: { kind: "step"; step: InvestigationStep } | { kind: "draft"; draft: ReportDraft } | { kind: "end" }) => void;

interface Stream {
  steps: InvestigationStep[];
  /** The latest report draft (the report as it is being written). */
  draft?: ReportDraft;
  ended: boolean;
  listeners: Set<Listener>;
  touched: number;
}

/** Finished streams are forgotten after this long. */
const RETAIN_MS = 10 * 60_000;

export class StepBus {
  private streams = new Map<string, Stream>();

  private stream(id: string): Stream {
    let stream = this.streams.get(id);
    if (!stream) {
      stream = { steps: [], ended: false, listeners: new Set(), touched: Date.now() };
      this.streams.set(id, stream);
      this.prune();
    }
    stream.touched = Date.now();
    return stream;
  }

  private publish(id: string, step: InvestigationStep) {
    const stream = this.stream(id);
    const index = stream.steps.findIndex((s) => s.seq === step.seq);
    if (index >= 0) stream.steps[index] = step;
    else stream.steps.push(step);
    for (const listener of stream.listeners) listener({ kind: "step", step });
  }

  /** Start a step; the previous running step of the same lane (main, or the same task) is marked done. */
  emit(id: string, label: string, system?: SourceSystem, task?: Omit<TaskRef, "stepsDone">): InvestigationStep {
    const stream = this.stream(id);
    const lane = task?.id;
    let previous: InvestigationStep | undefined;
    for (let i = stream.steps.length - 1; i >= 0; i--) {
      const s = stream.steps[i]!;
      if (s.task?.id === lane) {
        previous = s;
        break;
      }
    }
    if (previous?.state === "running") this.publish(id, { ...previous, state: "done" });
    const stepsDone = lane ? stream.steps.filter((s) => s.task?.id === lane && s.task.phase === "step" && (s.state === "done" || s === previous)).length : 0;
    const terminal = task?.phase === "done" || task?.phase === "failed";
    const step: InvestigationStep = {
      investigationId: id,
      seq: stream.steps.length + 1,
      label,
      state: terminal ? (task!.phase === "done" ? "done" : "failed") : "running",
    };
    if (system) step.system = system;
    if (task) step.task = { ...task, stepsDone };
    this.publish(id, step);
    return step;
  }

  /** The report so far; a late subscriber gets the latest one. */
  draft(id: string, draft: ReportDraft) {
    const stream = this.stream(id);
    if (stream.ended || (stream.draft && stream.draft.version >= draft.version)) return;
    stream.draft = draft;
    for (const listener of stream.listeners) listener({ kind: "draft", draft });
  }

  /** Close the stream: the last running step is done (or failed). */
  end(id: string, ok: boolean) {
    const stream = this.stream(id);
    for (const step of stream.steps) if (step.state === "running") this.publish(id, { ...step, state: ok ? "done" : "failed" });
    stream.ended = true;
    for (const listener of stream.listeners) listener({ kind: "end" });
  }

  /** Every step so far, then live ones; `end` once finished. Returns an unsubscribe. */
  subscribe(id: string, listener: Listener): () => void {
    const stream = this.stream(id);
    for (const step of stream.steps) listener({ kind: "step", step });
    if (stream.draft && !stream.ended) listener({ kind: "draft", draft: stream.draft });
    if (stream.ended) {
      listener({ kind: "end" });
      return () => {};
    }
    stream.listeners.add(listener);
    return () => stream.listeners.delete(listener);
  }

  steps(id: string): InvestigationStep[] {
    return [...(this.streams.get(id)?.steps ?? [])];
  }

  private prune() {
    const cutoff = Date.now() - RETAIN_MS;
    for (const [id, stream] of this.streams) {
      if (stream.ended && stream.listeners.size === 0 && stream.touched < cutoff) this.streams.delete(id);
    }
  }
}
