import type { Message, StopReason } from "@prestyj/ai";

/**
 * Per-run stuck detection and turn-budget gating for the agent loop.
 *
 * Adapted from gg-framework's loop-breaker (same agent-loop API as `@prestyj/agent`): a run is
 * only called stuck on high-confidence evidence — a failure streak, the same call returning the
 * same result repeatedly, or a short cycle of calls that produces nothing new. A call whose result
 * changed is progress (paging, refinement), never a loop.
 *
 * Steering text is fixed runtime copy. It never echoes tool names, arguments, or results, so it
 * cannot carry governed data or an injection from tool output back into the conversation.
 */

const CONSECUTIVE_FAILURE_LIMIT = 3;
const NO_PROGRESS_REPEAT_LIMIT = 3;
const CYCLE_MAX_LENGTH = 5;
const CYCLE_REPEAT_THRESHOLD = 5;
const CYCLE_HISTORY_LIMIT = CYCLE_MAX_LENGTH * CYCLE_REPEAT_THRESHOLD;
const MAX_FAILURE_RATIO_FOR_EXTENSION = 0.5;
const MAX_ESCALATIONS = 2;

export const LOOP_GUARD_NUDGE =
  "[Runtime notice: you are repeating essentially the same tool action and it keeps failing or " +
  "returning the same result. Read the latest result literally, question the assumption behind " +
  "your approach (entity, predicate, date, or filter), and try a genuinely different approach. " +
  "If you cannot make progress, stop and tell the user plainly what is missing. Do not repeat " +
  "the previous call with minor changes.]";

export const LOOP_GUARD_STOP =
  "[Runtime notice: you are still repeating the same actions. Do not call that tool again in any " +
  "form. Answer now with only what the tool results already established, state plainly what " +
  "could not be verified and why, and end your turn.]";

export const FINAL_TURN_NOTICE =
  "[Runtime notice: your next response is your last one in this run. Do not call any tools. " +
  "Answer now using only what the tool results already established, and say explicitly which " +
  "parts of the question remain unanswered or unverified.]";

type LoopGuardSignal =
  | { readonly kind: "failure_streak"; readonly count: number }
  | { readonly kind: "repeated_call"; readonly count: number }
  | { readonly kind: "cycle"; readonly length: number };

/**
 * Soft cap on one run's work: once either bound is reached, the next steering poll tells the model
 * to answer now ({@link FINAL_TURN_NOTICE}) with what it has and to say what it did not check. A
 * soft cap never aborts: the hard tool-call, token and duration budgets still do that.
 */
export interface AgentSoftCap {
  /** Wall-clock milliseconds since the guard was created. Default {@link DEFAULT_SOFT_CAP_MS}. */
  readonly maxElapsedMs: number;
  /** Completed tool calls. Default {@link DEFAULT_SOFT_CAP_TOOL_CALLS}. */
  readonly maxToolCalls: number;
  /** Injected clock in milliseconds; defaults to `Date.now`. */
  readonly now?: () => number;
}

/** "Go through every single loan" ran 160 calls over 508 s and failed (2026-11-09). */
export const DEFAULT_SOFT_CAP_MS = 150_000;
export const DEFAULT_SOFT_CAP_TOOL_CALLS = 60;

/** Observable through the agent's own `steering_message` and `turn_budget_extended` events. */
export interface AgentLoopGuardOptions {
  readonly maxTurns: number;
  readonly maxTurnExtensions: number;
  /** Absent disables the soft cap. */
  readonly softCap?: AgentSoftCap;
}

/** Deterministic key for a tool call: name plus key-sorted canonical arguments. */
export function toolCallSignature(name: string, args: unknown): string {
  return `${name}\u0000${canonicalize(args)}`;
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  const entries = Object.entries(value).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalize(entry)}`).join(",")}}`;
}

function runtimeNotice(content: string): Message {
  return {
    role: "user",
    content,
    provenance: { source: "runtime", kind: "steering", visibility: "hidden" },
  };
}

export class AgentLoopGuard {
  private readonly pendingSignatures = new Map<string, string>();
  private consecutiveFailures = 0;
  private repeatSignature: string | undefined;
  private repeatResult: string | undefined;
  private repeatIsError: boolean | undefined;
  private repeatCount = 0;
  private cycleHistory: string[] = [];
  private cycleUnchanged: boolean[] = [];
  private readonly cycleLastResults = new Map<string, string>();
  private toolCalls = 0;
  private toolFailures = 0;
  private escalations = 0;
  private extensionsGranted = 0;
  private effectiveMaxTurns: number;
  private lastTurn = 0;
  private lastStopReason: StopReason | undefined;
  private finalNoticeForBudget: number | undefined;
  private pending: Message | undefined;
  private readonly startedAtMs: number | undefined;
  private softCapNoticeSent = false;

  public constructor(private readonly options: AgentLoopGuardOptions) {
    this.effectiveMaxTurns = options.maxTurns;
    this.startedAtMs = options.softCap === undefined ? undefined : this.nowMs();
  }

  private nowMs(): number {
    return (this.options.softCap?.now ?? Date.now)();
  }

  /** Whether the run has reached its soft cap on elapsed time or completed tool calls. */
  public softCapReached(): boolean {
    const cap = this.options.softCap;
    if (cap === undefined || this.startedAtMs === undefined) return false;
    return (
      this.toolCalls >= cap.maxToolCalls || this.nowMs() - this.startedAtMs >= cap.maxElapsedMs
    );
  }

  public recordToolStart(toolCallId: string, name: string, args: unknown): void {
    this.pendingSignatures.set(toolCallId, toolCallSignature(name, args));
  }

  public recordToolEnd(toolCallId: string, result: string, isError: boolean): void {
    const signature = this.pendingSignatures.get(toolCallId);
    this.pendingSignatures.delete(toolCallId);
    if (signature === undefined) return;
    this.toolCalls += 1;
    if (isError) {
      this.toolFailures += 1;
      this.consecutiveFailures += 1;
    } else {
      this.consecutiveFailures = 0;
    }
    this.recordRepeat(signature, result, isError);
    this.recordCycle(signature, result);
    if (this.signals().length === 0 || this.escalations >= MAX_ESCALATIONS) return;
    this.escalations += 1;
    this.pending = runtimeNotice(this.escalations === 1 ? LOOP_GUARD_NUDGE : LOOP_GUARD_STOP);
    // The second stage must be earned by fresh evidence, not by the streak that fired the first.
    this.resetStreaks();
  }

  public recordTurnEnd(turn: number, stopReason: StopReason): void {
    this.lastTurn = turn;
    this.lastStopReason = stopReason;
  }

  /** Polled by the agent loop after tool execution. Consumes what it returns. */
  public takeSteering(): Message[] {
    const messages: Message[] = [];
    if (this.pending !== undefined) messages.push(this.pending);
    this.pending = undefined;
    if (!this.softCapNoticeSent && this.softCapReached()) {
      // Sent once; it also stands in for the turn-budget notice, which would repeat it.
      this.softCapNoticeSent = true;
      this.finalNoticeForBudget = this.effectiveMaxTurns;
      messages.push(runtimeNotice(FINAL_TURN_NOTICE));
    } else if (!this.softCapNoticeSent && this.shouldSendFinalTurnNotice()) {
      this.finalNoticeForBudget = this.effectiveMaxTurns;
      messages.push(runtimeNotice(FINAL_TURN_NOTICE));
    }
    return messages;
  }

  /** Turn-budget extension gate: grant only on evidence of progress. */
  public shouldExtendTurnBudget(): boolean {
    if (!this.canExtend()) return false;
    this.extensionsGranted += 1;
    this.effectiveMaxTurns += this.options.maxTurns;
    return true;
  }

  private canExtend(): boolean {
    if (this.extensionsGranted >= this.options.maxTurnExtensions) return false;
    // Stricter than the gg-framework gate: once a run has been caught spinning, it finishes within
    // its current budget rather than earning more turns.
    if (this.escalations > 0) return false;
    if (this.softCapNoticeSent) return false;
    if (this.signals().length > 0) return false;
    const failureRatio = this.toolCalls === 0 ? 0 : this.toolFailures / this.toolCalls;
    if (failureRatio > MAX_FAILURE_RATIO_FOR_EXTENSION) return false;
    return true;
  }

  private shouldSendFinalTurnNotice(): boolean {
    return (
      this.lastTurn > 0 &&
      this.lastStopReason === "tool_use" &&
      this.lastTurn === this.effectiveMaxTurns - 1 &&
      this.finalNoticeForBudget !== this.effectiveMaxTurns &&
      !this.canExtend()
    );
  }

  private signals(): LoopGuardSignal[] {
    const signals: LoopGuardSignal[] = [];
    if (this.consecutiveFailures >= CONSECUTIVE_FAILURE_LIMIT) {
      signals.push({ kind: "failure_streak", count: this.consecutiveFailures });
    }
    if (this.repeatCount >= NO_PROGRESS_REPEAT_LIMIT) {
      signals.push({ kind: "repeated_call", count: this.repeatCount });
    }
    const cycleLength = this.detectCycle();
    if (cycleLength !== undefined) signals.push({ kind: "cycle", length: cycleLength });
    return signals;
  }

  private recordRepeat(signature: string, result: string, isError: boolean): void {
    if (
      signature === this.repeatSignature &&
      result === this.repeatResult &&
      isError === this.repeatIsError
    ) {
      this.repeatCount += 1;
      return;
    }
    this.repeatSignature = signature;
    this.repeatResult = result;
    this.repeatIsError = isError;
    this.repeatCount = 1;
  }

  private recordCycle(signature: string, result: string): void {
    const previous = this.cycleLastResults.get(signature);
    this.cycleHistory.push(signature);
    this.cycleUnchanged.push(previous !== undefined && previous === result);
    this.cycleLastResults.set(signature, result);
    if (this.cycleHistory.length > CYCLE_HISTORY_LIMIT) {
      this.cycleHistory.shift();
      this.cycleUnchanged.shift();
    }
  }

  /** Length k when the last k×threshold calls repeat one k-cycle with unchanged results. */
  private detectCycle(): number | undefined {
    for (let length = 2; length <= CYCLE_MAX_LENGTH; length += 1) {
      const span = length * CYCLE_REPEAT_THRESHOLD;
      if (this.cycleHistory.length < span) continue;
      const start = this.cycleHistory.length - span;
      const unit = this.cycleHistory.slice(start, start + length);
      if (new Set(unit).size !== length) continue;
      let matches = true;
      for (let index = 0; index < span && matches; index += 1) {
        if (this.cycleHistory[start + index] !== unit[index % length]) matches = false;
        else if (index >= length && this.cycleUnchanged[start + index] !== true) matches = false;
      }
      if (matches) return length;
    }
    return undefined;
  }

  private resetStreaks(): void {
    this.consecutiveFailures = 0;
    this.repeatSignature = undefined;
    this.repeatResult = undefined;
    this.repeatIsError = undefined;
    this.repeatCount = 0;
    this.cycleHistory = [];
    this.cycleUnchanged = [];
    this.cycleLastResults.clear();
  }
}
