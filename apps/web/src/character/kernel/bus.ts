/**
 * VeraBus: the one way the app tells VERA what's really happening. The app
 * emits `VeraEvent`s from real state (voice session, investigation steps,
 * results, the evidence drawer); VERA's director listens. Synchronous and tiny.
 */
import type { VeraBus, VeraEvent } from "./types";

export interface RecordingBus extends VeraBus {
  /** Events emitted so far with their emit time (ms, performance clock), for the lab's replay. */
  readonly log: { at: number; e: VeraEvent }[];
}

export function createVeraBus(opts: { record?: number } = {}): RecordingBus {
  const subs = new Set<(e: VeraEvent) => void>();
  const log: { at: number; e: VeraEvent }[] = [];
  const keep = opts.record ?? 0;
  return {
    log,
    emit(e) {
      if (keep > 0) {
        log.push({ at: typeof performance !== "undefined" ? performance.now() : Date.now(), e });
        if (log.length > keep) log.splice(0, log.length - keep);
      }
      for (const fn of [...subs]) {
        try {
          fn(e);
        } catch (err) {
          // One bad listener must never break the app's event flow.
          console.error("VeraBus listener failed", err);
        }
      }
    },
    on(fn) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
  };
}
