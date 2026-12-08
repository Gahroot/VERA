/**
 * VERA's status in words, for the aria-live region: derived only from the
 * real world snapshot, so nothing essential is conveyed by animation alone.
 */
import { investigationOpen } from "./world";
import type { WorldState } from "./types";

function lowerFirst(s: string): string {
  return s ? s[0]!.toLowerCase() + s.slice(1) : s;
}

export function describeStatus(w: WorldState): string {
  if (w.session === "error") return "VERA lost her connection.";
  if (w.session === "connecting") return "VERA is connecting.";
  if (w.toolError && (!w.investigation || !w.toolError.investigationId || w.toolError.investigationId === w.investigation.id)) return `VERA couldn't finish: ${w.toolError.message}`;
  if (investigationOpen(w)) {
    const running = w.tasks.filter((t) => t.phase === "started" || t.phase === "step");
    if (running.length > 1) return `VERA is running ${running.length} checks at once: ${running.map((t) => lowerFirst(t.label)).join(", ")}.`;
    const step = [...w.steps].reverse().find((s) => s.state === "running");
    if (step) return /^\w+ing\b/.test(step.label) ? `VERA is ${lowerFirst(step.label)}.` : `VERA is working: ${step.label}.`;
    return "VERA is investigating.";
  }
  if (w.veraSpeaking) return "VERA is speaking.";
  if (w.veraThinking) return "VERA is thinking.";
  if (w.result) {
    const m = w.materialIssues.length;
    const extra = m > 0 ? ` She flagged ${m} material issue${m === 1 ? "" : "s"}.` : w.conflict ? " The sources disagree on something." : "";
    return `VERA found: ${w.result.headline}.${extra}`.replace("..", ".");
  }
  if (w.session === "live") return w.userSpeaking ? "VERA is listening to you." : "VERA is listening.";
  return "";
}
