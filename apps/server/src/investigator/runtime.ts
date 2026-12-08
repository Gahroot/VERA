/**
 * VERA's investigator: an agent loop (@prestyj/agent) over VERA's read-only tools, on the user's
 * own ChatGPT/Codex subscription. Each tool call runs in its own task lane so the stage and
 * VERA's minis show real, parallel work; the run ends only through the validated `report`.
 */
import { randomUUID } from "node:crypto";
import { Agent, type AgentTool } from "@prestyj/agent";
import type { Message, Provider, ThinkingLevel } from "@prestyj/ai";
import type { InvestigationResult } from "@vera/investigation";
import { z } from "zod";
import type { ToolContext, VeraTool } from "../tools/registry.js";
import { jwtClaims, resolveCredential, voicePaths, type FetchLike } from "../voice/credentials.js";
import { stripModelCitationMarkers } from "./citation-markers.js";
import { resolveCodexRequestShape } from "./codex-request-shape.js";
import type { EntityIndex } from "./entities.js";
import { withToolArgsTap } from "./delta-tap.js";
import { CALC_PARAMETERS, renderFigures, runCalc } from "./figures.js";
import { ReportStreamer } from "./report-stream.js";
import { compactForModel, RunLedger } from "./ledger.js";
import { AgentLoopGuard, DEFAULT_SOFT_CAP_TOOL_CALLS } from "./loop-guard.js";
import { chooseInvestigatorModel, ensureModelRegistered } from "./model-catalog.js";
import { INVESTIGATOR_SYSTEM_PROMPT, REPORT_REQUIRED_NOTICE, withPlaybooks } from "./prompt.js";
import { readReport, REPORT_PARAMETERS, toInvestigationResult, validateReport } from "./report.js";
import { addUncitedExceptions, moveClearedItems, numeralizeReport } from "./exceptions.js";
import { appendRecordIds, moveTimingAndGaps, stateRoleScope } from "./records.js";
import { questionCategories, questionTopics, sweepDigest } from "./topics.js";
import { failedSqlQueries, failuresFromError, sqlHintsFor, type ViewColumns } from "./sql-hints.js";

export interface InvestigateInput {
  question: string;
  /** Earlier turns of the conversation, oldest first. */
  history?: { role: "user" | "assistant"; text: string }[];
  /** Answer as known at this date (YYYY-MM-DD). */
  asOf?: string;
  /** Who is asking (e.g. "asset manager"); tools that apply roles receive it. */
  role?: string;
}

export interface InvestigatorAuth {
  token: string;
  accountId?: string | undefined;
}

export interface InvestigatorDeps {
  /** The tools the agent may call (the `investigate` tool itself is never among them). */
  tools: () => readonly VeraTool[];
  /** Defaults to the ChatGPT/Codex login on this Mac. */
  resolveAuth?: () => Promise<InvestigatorAuth>;
  /** Tests use the mock provider. */
  provider?: Provider;
  model?: string;
  thinking?: ThinkingLevel;
  /** Hard cap on one run. */
  maxDurationMs?: number;
  fetchImpl?: FetchLike;
  log?: (line: string) => void;
  /** Appended to the system prompt (e.g. the store catalog, so no catalog call is needed). Must be stable per data root. */
  systemContext?: () => string;
  /** Known properties, tenants, leases and loans: the server fills each finding's entities from it. */
  entityIndex?: () => EntityIndex | undefined;
  /** A faster model for the reading turns; the report is written by `model` (env VERA_INVESTIGATOR_READ_MODEL). */
  readModel?: string;
  /** Reading rounds (turns that call read tools) before the runtime says "report now"; later reads are refused. Default 3 (env VERA_INVESTIGATOR_READ_ROUNDS). */
  maxReadRounds?: number;
  /** Asset manager names: a tool call with an asset-manager role but no (known) name is refused with this list. */
  assetManagers?: () => readonly string[];
  /** Governed views and their columns: a failed store_sql query comes back with hints from them. */
  sqlViews?: () => readonly ViewColumns[];
}

export const DEFAULT_READ_ROUNDS = 3;

export const RETRY_HINT =
  "Retry this call with corrected parameters (per the error: a valid window, metric, id or month) before falling back to a weaker source; failed calls don't use up your reading rounds. If you do fall back, say so in limitations.";

/**
 * A role argument naming an asset manager must name a known one: "asset_manager" alone (or an
 * unknown name) would silently scope the read to nothing. Returns the refusal, or undefined.
 */
export function roleProblem(role: unknown, managers: readonly string[]): string | undefined {
  if (typeof role !== "string") return undefined;
  const r = role.trim();
  if (!/^asset[_ -]?managers?\b/i.test(r)) return undefined;
  const name = /^asset[_ -]?managers?\s*[:=]\s*(.+)$/i.exec(r)?.[1]?.trim() ?? "";
  const list = managers.length ? ` Asset managers: ${managers.join(", ")}.` : "";
  if (!name) return `role "${role}" names no asset manager, so it would read nothing. Pass role "asset_manager:<Name>" for one of them, or omit role and break the answer down per asset manager (e.g. store_sweep asset_manager, or GROUP BY asset_manager).${list}`;
  if (managers.length && !managers.some((m) => m.toLowerCase().replace(/\s+/g, " ") === name.toLowerCase().replace(/\s+/g, " "))) return `asset manager "${name}" isn't in the tracker property list.${list}`;
  return undefined;
}

/** Where a validation error points: "finding 2 ...", "executiveSummary", "methodology 1". */
const errorPlace = (e: string) => /^(finding \d+|[a-zA-Z]+(?: \d+)?)/.exec(e)?.[1] ?? "report";

/**
 * A rejected report comes back as a patch request: the parts to resend, each with its problems.
 * The model sends only those parts; mergeReportArgs keeps everything else.
 */
export function patchRequest(errors: readonly string[]): string {
  const byPlace = new Map<string, string[]>();
  for (const e of errors.slice(0, 40)) {
    const place = errorPlace(e);
    const problem = e.slice(e.indexOf(":") + 1).replace(/^ /, "").trim() || e;
    const list = byPlace.get(place) ?? [];
    if (!list.includes(problem)) list.push(problem);
    byPlace.set(place, list);
  }
  const fields = [...byPlace.keys()].map((p) => {
    const f = /^finding (\d+)$/.exec(p);
    if (f) return `{"findings":[{"rank":${f[1]}, ...corrected fields}]}`;
    const m = /^(methodology|limitation|action|alsoFound|cleared|issue) (\d+)$/.exec(p);
    const whole: Record<string, string> = { limitation: "confidence", action: "actions", issue: "issues" };
    return m ? `the whole ${whole[m[1]!] ?? m[1]} list` : `"${p}"`;
  });
  return [
    `Report rejected: send a PATCH, not a rewrite. Call report with only: ${[...new Set(fields)].join(", ")}. Cite figures as {F…} ids or drop the number; everything else is kept.`,
    ...[...byPlace.entries()].map(([place, problems]) => `- ${place}: ${problems.join(" | ")}`),
  ].join("\n");
}
export const READ_PHASE_DONE_NOTICE = "[Runtime notice: reading is done. Do not call any more tools. Reply with one word: done.]";
export const REPORT_PHASE_PROMPT =
  "[Runtime: the reads above are complete. Write the report now: call `report`, citing figures by id. Use calc only for a derived number you still need. No more reads.]";

/** Reasoning from another model can't be replayed: keep text and tool calls only. */
export function withoutThinking(m: Message): Message | null {
  if (m.role !== "assistant" || typeof m.content === "string") return m;
  const content = m.content.filter((p) => (p as { type: string }).type !== "thinking");
  return content.length ? ({ ...m, content } as Message) : null;
}
export const READ_BUDGET_NOTICE =
  "[Runtime notice: your reading budget is spent. Do not call any more read tools (they will be refused). Call `report` now with what the tool results established; put anything unverified in limitations and open questions.]";

export function readRoundBudget(deps: Pick<InvestigatorDeps, "maxReadRounds">, env: NodeJS.ProcessEnv = process.env): number {
  const fromEnv = Number(env.VERA_INVESTIGATOR_READ_ROUNDS);
  const n = deps.maxReadRounds ?? (Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : DEFAULT_READ_ROUNDS);
  return Math.max(1, Math.floor(n));
}

export const READ_RETRY_NOTICE =
  "[Runtime notice: your reading budget is reached, but some SQL queries failed. You get ONE more round only to re-run the failed queries, fixed with the hints returned; then call `report`.]";

/**
 * Counts reading rounds: the agent polls for steering once after each turn's tool calls, so a poll
 * that finds new successful reads closes one round. A turn whose reads all failed doesn't count
 * (up to `freeFailedRounds` such turns), and when the budget is reached in a round with failed
 * queries, one grace round lets the model re-run them fixed. Once the budget is spent it returns
 * the notice (once) and closes reading.
 */
export class ReadBudget {
  rounds = 0;
  closed = false;
  freeFailed = 0;
  graceUsed = 0;
  private seenOk = 0;
  private seenFailed = 0;
  constructor(
    readonly max: number,
    readonly freeFailedRounds = 2,
    readonly graceRounds = 1,
  ) {}
  /** okReads: successful reads so far; failedReads: failed calls so far; retryNeeded: this round had failed queries. */
  poll(okReads: number, failedReads = 0, retryNeeded = false): string | undefined {
    const newOk = okReads > this.seenOk;
    const newFailed = failedReads > this.seenFailed;
    this.seenOk = Math.max(this.seenOk, okReads);
    this.seenFailed = Math.max(this.seenFailed, failedReads);
    if (!newOk && !newFailed) return undefined;
    if (!newOk && this.freeFailed < this.freeFailedRounds) {
      this.freeFailed += 1;
      return undefined;
    }
    this.rounds += 1;
    if (this.closed || this.rounds < this.max) return undefined;
    if (retryNeeded && this.graceUsed < this.graceRounds) {
      this.graceUsed += 1;
      return READ_RETRY_NOTICE;
    }
    this.closed = true;
    return READ_BUDGET_NOTICE;
  }
}

/**
 * A corrected report may resend only what it fixes: top-level fields replace the previous
 * submission's, findings replace by rank (a finding with only {rank, remove: true} drops it).
 */
export function mergeReportArgs(previous: Record<string, unknown> | undefined, next: Record<string, unknown>): Record<string, unknown> {
  if (!previous) return next;
  const merged: Record<string, unknown> = { ...previous, ...next };
  if (Array.isArray(next.findings) && Array.isArray(previous.findings)) {
    const byRank = new Map<number, Record<string, unknown>>();
    for (const f of previous.findings as Record<string, unknown>[]) byRank.set(Number(f.rank), f);
    for (const f of next.findings as Record<string, unknown>[]) {
      const rank = Number(f.rank);
      if (f.remove === true) byRank.delete(rank);
      else byRank.set(rank, f.title === undefined && byRank.has(rank) ? { ...byRank.get(rank), ...f } : f);
    }
    merged.findings = [...byRank.entries()].sort((a, b) => a[0] - b[0]).map(([, f]) => f);
  }
  // Ranks as the validator numbers them, so its messages and the next correction agree.
  if (Array.isArray(merged.findings))
    merged.findings = (merged.findings as Record<string, unknown>[])
      .map((f, i) => ({ f, rank: typeof f.rank === "number" ? f.rank : i + 1 }))
      .sort((a, b) => a.rank - b.rank)
      .map(({ f }, i) => ({ ...f, rank: i + 1 }));
  return merged;
}

/** Report rejections returned to the model before the report is accepted with marks. */
export const MAX_REPORT_RETRIES = 2;
const MAX_TURNS = 24;
const HARD_CAP_MS = 10 * 60_000;
const SOFT_CAP_MS = 150_000;

/** The Codex login on this Mac (never refreshed here, never logged). */
export async function defaultInvestigatorAuth(): Promise<InvestigatorAuth> {
  const result = await resolveCredential(voicePaths());
  if (!result.ok) throw new Error(result.reason);
  const claims = jwtClaims(result.credential.token) as { "https://api.openai.com/auth"?: { chatgpt_account_id?: unknown } } | undefined;
  const accountId = claims?.["https://api.openai.com/auth"]?.chatgpt_account_id;
  return { token: result.credential.token, accountId: typeof accountId === "string" ? accountId : undefined };
}

function plainLabel(tool: VeraTool, args: Record<string, unknown>): string {
  const name = tool.name.replace(/_/g, " ");
  const subject = ["property", "tenant", "loan", "loanId", "query", "metric", "view", "question", "assetManager"]
    .map((k) => args[k])
    .find((v): v is string => typeof v === "string" && v.length > 0);
  const label = subject ? `${name}: ${subject}` : name;
  return label.charAt(0).toUpperCase() + label.slice(1, 90);
}

const textOf = (message: Message | undefined): string => {
  if (!message || message.role !== "assistant") return "";
  if (typeof message.content === "string") return message.content;
  return message.content.map((p) => (p.type === "text" ? p.text : "")).join("");
};

/** Runs one investigation end to end and returns its InvestigationResult. */
export async function runInvestigation(input: InvestigateInput, ctx: ToolContext, deps: InvestigatorDeps): Promise<InvestigationResult> {
  const started = performance.now();
  const log = deps.log ?? ((line: string) => console.log(line));
  const question = input.question.trim();
  const ledger = new RunLedger(question, (input.history ?? []).filter((h) => h.role === "user").map((h) => h.text));
  ctx.emitStep("Planning the investigation");

  const safeIndex = () => {
    try {
      return deps.entityIndex?.();
    } catch {
      return undefined;
    }
  };
  const provider: Provider = deps.provider ?? "openai";
  let auth: InvestigatorAuth | undefined;
  let model = deps.model ?? "";
  if (provider !== "palsu") {
    auth = await (deps.resolveAuth ?? defaultInvestigatorAuth)();
    model = deps.model ?? (await chooseInvestigatorModel(auth, process.env, deps.fetchImpl));
  }
  if (provider === "openai") ensureModelRegistered(model);

  let attempts = 0;
  let final: InvestigationResult | undefined;
  let lastReportArgs: Record<string, unknown> | undefined;
  const rejections: string[] = [];
  const report: AgentTool = {
    name: "report",
    description: "Finish the investigation: submit the executive report. The server checks every figure and receipt; fix what it returns and call again.",
    parameters: z.record(z.string(), z.unknown()),
    rawInputSchema: REPORT_PARAMETERS,
    executionMode: "sequential",
    execute: async (args) => {
      attempts += 1;
      ctx.emitStep(attempts === 1 ? "Checking every figure against the sources" : "Re-checking the corrected report");
      const merged = mergeReportArgs(lastReportArgs, args as Record<string, unknown>);
      lastReportArgs = merged;
      const { report: raw, errors: shapeErrors } = readReport(merged);
      const figureErrors = renderFigures(raw, ledger.figures);
      const validation = validateReport(raw, ledger);
      const errors = [...shapeErrors, ...figureErrors, ...validation.errors];
      validation.ok = errors.length === 0;
      if (!validation.ok && attempts <= MAX_REPORT_RETRIES) {
        ctx.emitStep(`Sending back ${errors.length} item${errors.length === 1 ? "" : "s"} that didn't trace to a source`);
        rejections.push(...errors.slice(0, 40).map((e) => `#${attempts} ${e}`));
        throw new Error(patchRequest(errors));
      }
      // Counts as numerals; then every screen exception of this run the report doesn't name yet.
      numeralizeReport(raw);
      const moved = moveClearedItems(raw);
      if (moved) log(`[investigator] ${ctx.investigationId} moved ${moved} cleared items out of findings/issues`);
      const autoAdded = addUncitedExceptions(raw, ledger, question, safeIndex(), undefined, categories);
      if (autoAdded.length) log(`[investigator] ${ctx.investigationId} added ${autoAdded.length} uncited screen exceptions to alsoFound: ${autoAdded.map((x) => x.key).join(", ")}`);
      // Timing items to cleared, data gaps to limitations; record ids next to what each item cites; the role scope.
      moveTimingAndGaps(raw);
      appendRecordIds(raw, ledger);
      stateRoleScope(raw, input.role, ledger);
      final = toInvestigationResult({
        investigationId: ctx.investigationId,
        question,
        report: raw,
        validation,
        attempts,
        ledger,
        model: provider === "palsu" ? `${provider}:${model}` : model,
        elapsedMs: Math.round(performance.now() - started),
        entityIndex: safeIndex(),
      });
      ctx.emitStep(validation.ok ? "Every figure traced to a source" : "Report kept, untraced items marked unverified");
      return { content: "Report accepted.", endRun: true };
    },
  };

  const calc: AgentTool = {
    name: "calc",
    description:
      "Exact arithmetic over figure ids from tool outputs (sum, difference, ratio, share, percent_change, average, min, max, product; a plain number in figures is a stated constant, e.g. monthly × 12), and days_between two dates from tool outputs (a lag or delay in days). Returns a new figure id with a CalcTrace. Use it for every derived number; never compute in your head. Doesn't count as a read.",
    parameters: z.record(z.string(), z.unknown()),
    rawInputSchema: CALC_PARAMETERS,
    execute: async (rawArgs: unknown) => {
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      const callId = ledger.nextCallId();
      const t0 = performance.now();
      try {
        const result = runCalc(args, ledger.figures, ledger.evidence, ctx.investigationId, { dateEvidence: (d) => ledger.dates.get(d) });
        ledger.record({ callId, tool: "calc", label: `Calc: ${result.headline}`.slice(0, 90), args, ok: true, ms: Math.round(performance.now() - t0), result });
        return compactForModel(callId, result, undefined, ledger);
      } catch (error) {
        const message = error instanceof Error ? error.message : "calc failed.";
        ledger.record({ callId, tool: "calc", label: "Calc", args, ok: false, ms: 0, error: message });
        throw new Error(`calc failed: ${message}`);
      }
    },
  };
  const budget = new ReadBudget(readRoundBudget(deps));
  let refusedReads = 0;
  const requestedRole = input.role?.trim();
  const scopedRole = requestedRole && !/^(executive|asset[_ -]?managers?)$/i.test(requestedRole) ? requestedRole : undefined;
  const followUp = (input.history ?? []).some((h) => h.role === "user");
  const categories = questionCategories(question, { followUp });
  /**
   * Topic coverage pre-read: the exception sweep (cached in the store) for the question's
   * categories, scoped to the properties the question names, recorded as a read of this run so its
   * figures and receipts can be cited. The model gets a compact digest; the report later keeps
   * every uncited exception of these categories (alsoFound).
   */
  const preReadSweep = async (): Promise<string> => {
    const sweep = deps.tools().find((t) => t.name === "store_sweep");
    if (!sweep) return "";
    const named = safeIndex()?.find(question, true) ?? [];
    const properties = [...new Set(named.filter((e) => e.kind === "property").map((e) => e.id))];
    const args: Record<string, unknown> = { min_severity: "watch", limit: 300, ...(properties.length ? { properties } : {}), ...(input.asOf ? { as_of: input.asOf } : {}), ...(scopedRole ? { role: scopedRole } : {}) };
    const callId = ledger.nextCallId();
    const t0 = performance.now();
    try {
      const result = await sweep.run(args, ctx);
      const label = `Exception sweep (pre-read${categories ? `: ${questionTopics(question).join(", ")}` : ": all categories"})`;
      ledger.record({ callId, tool: "store_sweep", label, args, ok: true, ms: Math.round(performance.now() - t0), result });
      const shown = compactForModel(callId, sweepDigest(result, categories), 14_000, ledger);
      return `\n\n[Exceptions already found (${callId}, the exception sweep${properties.length ? ` for ${properties.join(", ")}` : ""}, ${categories ? `categories: ${[...categories].join(", ")}` : "all categories"}). Cite its figures and ids; cover these in findings or alsoFound, or clear them with evidence; read deeper where the question needs it.]\n${shown}`;
    } catch (error) {
      ledger.record({ callId, tool: "store_sweep", label: "Exception sweep (pre-read)", args, ok: false, ms: Math.round(performance.now() - t0), error: error instanceof Error ? error.message : String(error) });
      return "";
    }
  };
  /** Failed SQL queries since the last budget poll: the round may earn one retry. */
  let readFailuresThisRound = 0;
  const safeViews = (): readonly ViewColumns[] => {
    try {
      return deps.sqlViews?.() ?? [];
    } catch {
      return [];
    }
  };
  const safeManagers = (): readonly string[] => {
    try {
      return deps.assetManagers?.() ?? [];
    } catch {
      return [];
    }
  };
  const isSql = (name: string) => /(^|_)sql$/.test(name);
  const tools: AgentTool[] = deps.tools().filter((t) => t.name !== "investigate" && t.name !== "report" && (!scopedRole || (t.name.startsWith("store_") && Object.hasOwn(t.parameters.properties ?? {}, "role")))).map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: z.record(z.string(), z.unknown()),
    rawInputSchema: tool.parameters,
    timeoutMs: 120_000,
    execute: async (rawArgs: unknown) => {
      const args = { ...((rawArgs ?? {}) as Record<string, unknown>), ...(scopedRole ? { role: scopedRole } : {}) };
      if (budget.closed) {
        refusedReads += 1;
        throw new Error(`Reading budget spent (${budget.max} rounds): call report now with what you have.`);
      }
      const roleIssue = roleProblem(args.role, safeManagers());
      if (roleIssue) throw new Error(`${tool.name} refused: ${roleIssue}`);
      const callId = ledger.nextCallId();
      const label = plainLabel(tool, args);
      const sub = ctx.startTask?.(`${ctx.investigationId}-${callId}`, label, tool.name);
      const toolCtx: ToolContext = sub ? { ...sub.ctx, ...(ctx.startTask ? { startTask: ctx.startTask } : {}) } : ctx;
      const t0 = performance.now();
      try {
        const result = await tool.run(args, toolCtx);
        const ms = Math.round(performance.now() - t0);
        ledger.record({ callId, tool: tool.name, label, args, ok: true, ms, result });
        sub?.done(true, `${label}: ${result.headline}`.slice(0, 140));
        const compact = compactForModel(callId, result, undefined, ledger);
        const failed = isSql(tool.name) ? failedSqlQueries(result) : [];
        if (!failed.length) return compact;
        readFailuresThisRound += failed.length;
        const hints = sqlHintsFor(args, failed, safeViews());
        return hints ? `${compact}\n${hints}` : compact;
      } catch (error) {
        const message = error instanceof Error ? error.message : "The tool failed.";
        ledger.record({ callId, tool: tool.name, label, args, ok: false, ms: Math.round(performance.now() - t0), error: message });
        sub?.done(false, `${label}: failed`);
        if (isSql(tool.name)) {
          readFailuresThisRound += 1;
          const hints = sqlHintsFor(args, failuresFromError(message, args), safeViews());
          throw new Error(`${tool.name} failed: ${message}${hints ? `\n${hints}` : ""}`);
        }
        readFailuresThisRound += 1;
        throw new Error(`${tool.name} failed: ${message}\n${RETRY_HINT}`);
      }
    },
  }));

  const loopGuard = new AgentLoopGuard({
    maxTurns: MAX_TURNS,
    maxTurnExtensions: 1,
    softCap: { maxElapsedMs: SOFT_CAP_MS, maxToolCalls: DEFAULT_SOFT_CAP_TOOL_CALLS },
  });
  let reportReminders = 0;
  const codexShape = resolveCodexRequestShape({}, { provider, model, codexAccount: auth?.accountId !== undefined });
  const signal = AbortSignal.timeout(deps.maxDurationMs ?? HARD_CAP_MS);
  const context = [
    input.asOf ? `Answer as known on ${input.asOf}; pass as_of/asOf to tools that accept it.` : "",
    input.role
      ? roleProblem(input.role, []) && !/[:=]\s*\S/.test(input.role)
        ? `The person asking is an asset manager, not named: don't pass role; show the answer broken down per asset manager and ask which one in openQuestions.`
        : `The person asking is: ${input.role}. Pass role to tools that accept it.`
      : "",
  ].filter(Boolean);
  if (followUp) context.push("This is a follow-up: re-run the reads it needs in this run (figures from the earlier answer can't be cited and may be stale); don't reuse the earlier answer's numbers.");
  const digest = await preReadSweep();
  const prompt = withPlaybooks(context.length ? `${question}\n\n${context.join("\n")}` : question) + digest;
  const priorMessages: Message[] = (input.history ?? []).slice(-12).map((h) => ({ role: h.role, content: h.text }) as Message);

  const readModel = deps.readModel ?? (provider === "openai" ? process.env.VERA_INVESTIGATOR_READ_MODEL?.trim() || undefined : undefined);
  const split = !!readModel && readModel !== model;
  if (split && provider === "openai") ensureModelRegistered(readModel!);
  const steeringMessage = (content: string): Message => ({ role: "user", content, provenance: { source: "runtime", kind: "steering", visibility: "hidden" } }) as Message;

  /** One agent: "read" (fast model, reads and calc, ends when reading is done) or "report" / "all" (main model, can report). */
  const makeAgent = (phase: "all" | "read" | "report", agentModel: string, prior: Message[]): Agent => {
    const shape = phase === "read" ? resolveCodexRequestShape({}, { provider, model: agentModel, codexAccount: auth?.accountId !== undefined }) : codexShape;
    return new Agent({
      provider,
      model: agentModel,
      system: INVESTIGATOR_SYSTEM_PROMPT + (deps.systemContext?.() ?? ""),
      tools: phase === "read" ? [...tools, calc] : [...tools, calc, report],
      maxTurns: MAX_TURNS,
      maxTurnExtensions: 1,
      onTurnBudgetExhausted: () => loopGuard.shouldExtendTurnBudget(),
      getSteeringMessages: () => {
        const steering = loopGuard.takeSteering();
        const reads = ledger.entries.filter((e) => e.tool !== "calc");
        const notice = final ? undefined : budget.poll(reads.filter((e) => e.ok).length, reads.filter((e) => !e.ok).length, readFailuresThisRound > 0);
        readFailuresThisRound = 0;
        if (notice === READ_RETRY_NOTICE) {
          ctx.emitStep("Fixing the failed queries");
          return [...(steering ?? []), steeringMessage(notice)];
        }
        if (notice) ctx.emitStep("Enough read: writing the report");
        return notice ? [...(steering ?? []), steeringMessage(phase === "read" ? READ_PHASE_DONE_NOTICE : notice)] : steering;
      },
      getFollowUpMessages: () => {
        if (phase === "read" || final || reportReminders >= 2) return null;
        reportReminders += 1;
        return [{ role: "user", content: REPORT_REQUIRED_NOTICE, provenance: { source: "runtime", kind: "completion_gate", visibility: "hidden" } }];
      },
      // Every turn is a tool call: reads, then `report`. A plain-text answer would be discarded and
      // cost a whole extra turn to rewrite as a report. The read phase ends with a plain reply.
      ...(phase === "read" ? {} : { toolChoice: "required" as const }),
      maxToolResultChars: 60_000,
      maxTurnToolResultChars: 240_000,
      transportSessionId: randomUUID(),
      promptCacheKey: phase === "read" ? "vera-investigator-read" : "vera-investigator",
      signal,
      thinking: deps.thinking ?? ((process.env.VERA_INVESTIGATOR_THINKING as ThinkingLevel | undefined) || "low"),
      ...(prior.length ? { priorMessages: prior } : {}),
      ...(auth ? { apiKey: auth.token } : {}),
      ...(auth?.accountId ? { accountId: auth.accountId } : {}),
      ...(auth && provider === "openai" && !deps.resolveAuth
        ? {
            // A long run may outlive a token Codex rotates; re-read the login (never refresh it).
            resolveCredentials: async () => {
              const next = await defaultInvestigatorAuth();
              return { apiKey: next.token, ...(next.accountId ? { accountId: next.accountId } : {}) };
            },
          }
        : {}),
      ...(shape.responsesLite === undefined ? {} : { responsesLite: shape.responsesLite }),
      ...(shape.strictTools === undefined ? {} : { strictTools: shape.strictTools }),
    });
  };

  // The report streams to the stage as the model writes it (summary, then each finding).
  const toolNames = new Map<string, string>();
  const streamer = ctx.emitDraft
    ? new ReportStreamer(ctx.investigationId, ledger.figures, started, (d) => ctx.emitDraft!(d), () => ctx.emitStep("Summary written: finishing the findings"))
    : undefined;
  const tap = streamer
    ? (e: { id: string; name: string; fragment: string } | { id: string; done: true }) => {
        if ("done" in e) {
          if (toolNames.get(e.id) === "report") streamer.finish(e.id);
          return;
        }
        if (e.name) toolNames.set(e.id, e.name);
        streamer.feed(e.id, toolNames.get(e.id) ?? e.name, e.fragment);
      }
    : undefined;
  let turns = 0;
  let pendingReads = 0;
  let draftingAnnounced = false;
  const turnLog: { turn: number; stopReason: string; ms: number; inputTokens: number; outputTokens: number; model?: string }[] = [];
  let failure: string | undefined;
  const drive = (agent: Agent, text: string, agentModel: string): Promise<void> => (tap ? withToolArgsTap(provider, tap, () => driveInner(agent, text, agentModel)) : driveInner(agent, text, agentModel));
  const driveInner = async (agent: Agent, text: string, agentModel: string): Promise<void> => {
    const stream = agent.prompt(text);
    try {
      for await (const event of stream) {
        if (event.type === "tool_call_start") {
          loopGuard.recordToolStart(event.toolCallId, event.name, event.args);
          if (event.name !== "report") pendingReads += 1;
        } else if (event.type === "tool_call_end") {
          loopGuard.recordToolEnd(event.toolCallId, event.result, event.isError);
          if (pendingReads > 0 && (pendingReads -= 1) === 0 && !final) ctx.emitStep("Weighing what the reads show");
        } else if (event.type === "toolcall_delta") {
          if (!draftingAnnounced && !final && ledger.entries.length > 0 && pendingReads === 0) {
            draftingAnnounced = true;
            ctx.emitStep(attempts === 0 ? "Writing up the findings" : "Correcting the report");
          }
        } else if (event.type === "turn_end") {
          draftingAnnounced = false;
          turns += 1;
          loopGuard.recordTurnEnd(turns, event.stopReason);
          turnLog.push({ turn: turns, stopReason: event.stopReason, ms: Math.round(event.timing.providerDurationMs), inputTokens: event.usage.inputTokens, outputTokens: event.usage.outputTokens, ...(split ? { model: agentModel } : {}) });
        } else if (event.type === "error") failure = event.error instanceof Error ? event.error.message : String(event.error);
        else if (event.type === "max_turns") failure = `stopped after ${event.maxTurns} turns`;
      }
      await stream;
    } catch (error) {
      try {
        await stream;
      } catch {
        // The iterator and the result share one failure.
      }
      failure ??= signal.aborted ? "the investigation hit its 10-minute cap" : error instanceof Error ? error.message : "the model call failed";
    }
  };

  let agent: Agent;
  if (split) {
    // Reading turns on the fast model; the report on the main one, with the whole conversation.
    const reader = makeAgent("read", readModel!, priorMessages);
    await drive(reader, prompt, readModel!);
    budget.closed = true;
    failure = undefined;
    const transcript = reader.getMessages().map(withoutThinking).filter((m): m is Message => m !== null);
    agent = makeAgent("report", model, transcript);
    await drive(agent, REPORT_PHASE_PROMPT, model);
  } else {
    agent = makeAgent("all", model, priorMessages);
    await drive(agent, prompt, model);
  }

  const elapsedMs = Math.round(performance.now() - started);
  const calls = ledger.entries.map((e) => `${e.tool}${e.ok ? "" : "(failed)"}`).join(", ");
  log(
    `[investigator] ${ctx.investigationId} model=${model}${split ? ` readModel=${readModel}` : ""} turns=${turns} readRounds=${budget.rounds}${refusedReads ? ` refused=${refusedReads}` : ""} reports=${attempts} tools=[${calls}] ms=${elapsedMs} turns=[${turnLog.map((t) => `${t.turn}:${t.ms}ms/out${t.outputTokens}${t.model ? `@${t.model}` : ""}`).join(" ")}] report=${final ? (final.report?.run.validation.passed ? "validated" : "marked-unverified") : "missing"}${failure ? ` error=${failure.slice(0, 160)}` : ""}`,
  );
  if (rejections.length) log(`[investigator] ${ctx.investigationId} report rejections:\n  ${rejections.join("\n  ")}`);
  if (final) return { ...final, elapsedMs, ...(final.report ? { report: { ...final.report, run: { ...final.report.run, turns: turnLog } } } : {}) };

  const lastText = stripModelCitationMarkers(textOf(agent.getMessages().findLast((m) => m.role === "assistant")));
  if (failure && ledger.entries.length === 0) throw new Error(`The investigation couldn't run: ${failure}`);
  return {
    investigationId: ctx.investigationId,
    tool: "investigate",
    interpreted: { question, entities: [], period: "n/a", asOf: input.asOf ?? new Date().toISOString().slice(0, 10) },
    headline: "The investigation didn't finish with a checked report",
    spoken: "I couldn't finish a checked report on that one, so I won't quote figures. Ask again, or narrow the question.",
    claims: [],
    calcs: [],
    evidence: [],
    issues: [
      {
        id: "unfinished",
        kind: "unverified",
        severity: "watch",
        text: `No validated report${failure ? ` (${failure})` : ""}. ${ledger.entries.length} tool reads ran.${lastText ? " The model's draft was discarded because its figures weren't checked." : ""}`,
        evidenceIds: [],
      },
    ],
    visuals: [],
    followUps: [],
    coverage: { state: "unavailable", note: "The investigator stopped before a report passed the figure check." },
    elapsedMs,
  };
}

/** The voice and API entry: `investigate {question}` runs the investigator. */
export function investigateTool(deps: InvestigatorDeps): VeraTool {
  return {
    name: "investigate",
    description:
      "Run a full investigation for anything multi-step: cross-system questions, rankings, audits, history or as-of questions, scenarios, 'why' questions, or anything combining several areas. Reads every source it needs in parallel and returns a checked executive report. Takes seconds to a few minutes.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "The executive's question in their own words; for a follow-up, add only the names it refers to. No added instructions." },
        asOf: { type: "string", description: "Only for 'as of' / 'what did we know on' questions: the date, YYYY-MM-DD." },
      },
      required: ["question"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      const question = typeof args.question === "string" ? args.question.trim() : "";
      if (!question) throw new Error("investigate needs a question.");
      const history = Array.isArray(args.history)
        ? (args.history as unknown[])
            .map((h) => h as { role?: unknown; text?: unknown; content?: unknown })
            .filter((h) => (h.role === "user" || h.role === "assistant") && typeof (h.text ?? h.content) === "string")
            .map((h) => ({ role: h.role as "user" | "assistant", text: String(h.text ?? h.content) }))
        : undefined;
      return runInvestigation(
        {
          question,
          ...(history ? { history } : {}),
          ...(typeof args.asOf === "string" && args.asOf ? { asOf: args.asOf } : {}),
          ...(typeof args.role === "string" && args.role ? { role: args.role } : {}),
        },
        ctx,
        deps,
      );
    },
  };
}
