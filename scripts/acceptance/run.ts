/**
 * Acceptance runner: asks the question bank through the investigator in-process and grades it.
 *
 *   pnpm acceptance [--ids=Q01,Q37] [--variants] [--repeat=N] [--concurrency=4]
 *                   [--data=<variant>] [--data-root=<raw dir>] [--ground-truth=<answers.json>]
 *   pnpm acceptance --resume=artifacts/acceptance/<timestamp> [same options]   (skips runs in its runs.jsonl)
 *   pnpm acceptance --regrade=artifacts/acceptance/<timestamp> [--ground-truth=<answers.json>]
 *
 * Each run is graded as soon as it finishes: appended to <dir>/runs.jsonl, its report written to
 * <dir>/report-<run>.json (visual arrays capped at 50), and only a slim record kept in memory.
 * Run with NODE_OPTIONS=--expose-gc to log heap after a GC per run.
 *
 * Defaults to the v2 enterprise (data/v2/raw, or data/v2/variants/<name>/raw with --data).
 * Follow-ups run after their parent, in the parent's conversation. Writes
 * artifacts/acceptance/<timestamp>/results.json and summary.md (a re-grade writes
 * <dir>/regraded/). Exit 1 when any question fails.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { loadAliasIndex } from "./aliases.js";
import { gradeQuestion, gradeRun, runKey, setAliasIndex } from "./grade.js";
import { heapSample, type HeapSample, progress, RunLog, type RunLine, slim } from "./persist.js";
import { renderSummary, type SummaryMeta } from "./summary.js";
import type { GroundTruth, InvestigationResult, Phrasing, Question, RunRecord } from "./types.js";

const ROOT = resolve(import.meta.dirname, "../..");

export interface Options {
  ids: string[] | null;
  variants: boolean;
  repeat: number;
  concurrency: number;
  data: string;
  dataRoot: string | null;
  groundTruth: string | null;
  /** Re-grade a finished run's results.json offline (no model calls). */
  regrade: string | null;
  /** Continue an interrupted run in this folder: runs already in its runs.jsonl are skipped. */
  resume: string | null;
}

export function parseArgs(argv: readonly string[]): Options {
  const opts: Options = { ids: null, variants: false, repeat: 1, concurrency: 4, data: "base", dataRoot: null, groundTruth: null, regrade: null, resume: null };
  for (const arg of argv) {
    const [k, v = ""] = arg.replace(/^--/, "").split(/=(.*)/s) as [string, string?];
    if (k === "ids") opts.ids = v.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
    else if (k === "variants") opts.variants = v !== "false";
    else if (k === "repeat") opts.repeat = Math.max(1, Number(v) || 1);
    else if (k === "concurrency") opts.concurrency = Math.max(1, Number(v) || 4);
    else if (k === "data") opts.data = v || "base";
    else if (k === "data-root") opts.dataRoot = v || null;
    else if (k === "ground-truth") opts.groundTruth = v || null;
    else if (k === "regrade") opts.regrade = v || null;
    else if (k === "resume") opts.resume = v || null;
    else if (arg !== "--") throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

/** Selected questions plus every parent a follow-up needs, parents first. */
export function planQuestions(all: readonly Question[], ids: readonly string[] | null): { questions: Question[]; addedParents: string[] } {
  const byId = new Map(all.map((q) => [q.id, q]));
  if (ids) for (const id of ids) if (!byId.has(id)) throw new Error(`Unknown question id: ${id}`);
  const wanted = new Set(ids ?? all.map((q) => q.id));
  const added: string[] = [];
  for (const id of [...wanted]) {
    let parent = byId.get(id)?.followUpOf;
    while (parent && !wanted.has(parent)) {
      wanted.add(parent);
      added.push(parent);
      parent = byId.get(parent)?.followUpOf;
    }
  }
  return { questions: all.filter((q) => wanted.has(q.id)), addedParents: added };
}

/** The assistant's side of a finished investigation, as conversation history. */
export function historyText(r: InvestigationResult | undefined): string {
  if (!r) return "(The previous investigation failed.)";
  const findings = (r.report?.findings ?? []).map((f) => `${f.rank}. ${f.title}: ${f.text}${f.values.length ? ` (${f.values.map((v) => `${v.label} ${v.value}`).join("; ")})` : ""}`);
  return [r.headline, r.report?.executiveSummary ?? r.spoken, ...findings].filter(Boolean).join("\n");
}

class Semaphore {
  private queue: (() => void)[] = [];
  constructor(private readonly size: number, private free = size) {}
  /** Runs holding a slot now. */
  get busy(): number {
    return this.size - this.free;
  }
  async use<T>(fn: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free -= 1;
    else await new Promise<void>((r) => this.queue.push(r));
    try {
      return await fn();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.free += 1;
    }
  }
}

interface SavedRun {
  questionId: string;
  phrasing?: Phrasing;
  repeat?: number;
  wallSec: number;
  asked?: string;
  parentRun?: string;
  error?: string;
  result?: InvestigationResult;
}

/** Run records back from a results.json; null when it lacks what grading needs. */
export function recordsFromResults(saved: { runs?: SavedRun[] }): RunRecord[] | null {
  if (!Array.isArray(saved.runs) || saved.runs.length === 0) return null;
  if (saved.runs.some((r) => !r.questionId || typeof r.wallSec !== "number" || (!r.result && !r.error))) return null;
  return saved.runs.map((r) => ({
    questionId: r.questionId,
    phrasing: r.phrasing ?? "original",
    repeat: r.repeat ?? 1,
    asked: r.asked ?? "",
    wallMs: Math.round(r.wallSec * 1000),
    ...(r.parentRun ? { parentRun: r.parentRun } : {}),
    ...(r.result ? { result: r.result } : {}),
    ...(r.error ? { error: r.error } : {}),
  }));
}

const loadBank = () => (JSON.parse(readFileSync(join(ROOT, "acceptance/questions.json"), "utf8")) as { questions: Question[] }).questions;
const loadTruth = (path: string): GroundTruth | null => (path && existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as GroundTruth) : null);

/** Grade questions from already-graded runs and write results.json + summary.md into `dir`. Returns whether any question failed. */
export function finalize(dir: string, questions: readonly Question[], lines: readonly RunLine[], meta: SummaryMeta & Record<string, unknown>): boolean {
  const runs = lines.map(slim);
  const questionGrades = questions.filter((q) => runs.some((r) => r.questionId === q.id)).map((q) => gradeQuestion(q, runs.filter((g) => g.questionId === q.id)));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "results.json"), JSON.stringify({ meta, questions: questionGrades, runs }, null, 2));
  writeFileSync(join(dir, "summary.md"), renderSummary(meta, questionGrades, runs));
  progress(`[acceptance] ${questionGrades.filter((q) => q.status === "pass").length}/${questionGrades.length} questions pass → ${relative(ROOT, dir)}/summary.md`);
  return questionGrades.some((q) => q.status === "fail");
}

/** Grade one finished run into its runs.jsonl line (the result itself is not kept). */
export function lineFor(q: Question, record: RunRecord, truth: GroundTruth | null, heap?: HeapSample): Omit<RunLine, "reportFile"> {
  const grade = gradeRun(q, record, truth?.[q.id]);
  return {
    ...grade,
    asked: record.asked,
    ...(record.parentRun ? { parentRun: record.parentRun } : {}),
    ...(record.error ? { error: record.error } : {}),
    history: historyText(record.result),
    ...(heap ? { heap } : {}),
  };
}

function regrade(opts: Options): void {
  const from = resolve(opts.regrade!);
  const metaFile = join(from, "meta.json");
  const resultsFile = join(from, "results.json");
  const saved = existsSync(resultsFile) ? (JSON.parse(readFileSync(resultsFile, "utf8")) as { meta?: Partial<SummaryMeta>; runs?: SavedRun[] }) : {};
  const savedMeta = (existsSync(metaFile) ? JSON.parse(readFileSync(metaFile, "utf8")) : saved.meta ?? {}) as Partial<SummaryMeta>;
  const truthPath = opts.groundTruth ? resolve(opts.groundTruth) : savedMeta.groundTruth ? join(ROOT, savedMeta.groundTruth) : "";
  const truth = loadTruth(truthPath);
  // Mentions resolve aliases from the data the run used.
  const dataRoot = savedMeta.dataRoot ? resolve(ROOT, savedMeta.dataRoot) : join(ROOT, "data/v2/raw");
  if (existsSync(dataRoot)) setAliasIndex(loadAliasIndex(dataRoot));
  const bank = loadBank();
  const byId = new Map(bank.map((q) => [q.id, q]));
  const lines: RunLine[] = [];
  const log = new RunLog(from);
  if (existsSync(log.path)) {
    // Streamed run: one report file at a time (the trimmed copy: visuals capped).
    for (const old of log.read().values()) {
      const q = byId.get(old.questionId);
      if (!q) throw new Error(`Unknown question id in runs.jsonl: ${old.questionId}`);
      const result = old.reportFile && existsSync(join(from, old.reportFile)) ? (JSON.parse(readFileSync(join(from, old.reportFile), "utf8")) as InvestigationResult) : undefined;
      const record: RunRecord = { questionId: old.questionId, phrasing: old.phrasing, repeat: old.repeat, asked: old.asked, wallMs: Math.round(old.wallSec * 1000), ...(old.parentRun ? { parentRun: old.parentRun } : {}), ...(result ? { result } : { error: old.error ?? "report file missing" }) };
      lines.push({ ...lineFor(q, record, truth, old.heap), ...(old.reportFile ? { reportFile: old.reportFile } : {}) });
    }
  } else {
    const records = recordsFromResults(saved);
    if (!records) throw new Error(`${relative(ROOT, from)} has neither runs.jsonl nor a results.json with run data (each run needs questionId, wallSec and a result or error).`);
    for (const r of records) {
      const q = byId.get(r.questionId);
      if (!q) throw new Error(`Unknown question id in results: ${r.questionId}`);
      lines.push(lineFor(q, r, truth));
    }
  }
  const meta = {
    startedAt: savedMeta.startedAt ?? "unknown",
    dataRoot: savedMeta.dataRoot ?? "unknown",
    dataVariant: savedMeta.dataVariant ?? "base",
    groundTruth: truth ? relative(ROOT, truthPath) : null,
    options: `re-graded ${new Date().toISOString()} (originally: ${savedMeta.options ?? "?"})`,
    regradedFrom: relative(ROOT, from),
  };
  process.exitCode = finalize(join(from, "regraded"), bank, lines, meta) ? 1 : 0;
}

/** What a finished (or resumed) run hands to its follow-ups. */
interface Done {
  key: string;
  asked: string;
  history: string;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.regrade) return regrade(opts);
  // Default to the v2 enterprise (the bank's dataset): data/v2/raw for base, data/v2/variants/<name>/raw otherwise.
  const v2Root = opts.data === "base" ? join(ROOT, "data/v2/raw") : join(ROOT, "data/v2/variants", opts.data, "raw");
  const root = opts.dataRoot ? resolve(opts.dataRoot) : v2Root;
  process.env.VERA_DATA_DIR = root;
  const isV2 = root.startsWith(join(ROOT, "data/v2"));
  // Import after VERA_DATA_DIR is set: the engine reads it when it loads data.
  const { legacyLayout } = await import("../../apps/server/src/data-root.js");
  const { defaultRegistry } = await import("../../apps/server/src/tools/registry.js");
  // The legacy engine (~1.7 GB heap on v2) only serves the flat v1 layout; its tools are hidden elsewhere.
  let engine = "store only (legacy engine not loaded)";
  if (legacyLayout(root)) {
    const { switchDataset } = await import("../../apps/server/src/engine/dataset.js");
    engine = `legacy engine as of ${switchDataset(opts.data).asOf}`;
  }
  const investigate = defaultRegistry().get("investigate");
  if (!investigate) throw new Error("investigate tool not registered");

  const { questions, addedParents } = planQuestions(loadBank(), opts.ids);
  // v2 answer keys only grade v2 data; a v1 root is graded without ground truth unless one is given.
  const truthPath = opts.groundTruth ? resolve(opts.groundTruth) : isV2 ? join(ROOT, "data/v2/ground-truth", opts.data, "answers.json") : "";
  const truth = loadTruth(truthPath);
  setAliasIndex(loadAliasIndex(root));

  const phrasings: Phrasing[] = opts.variants ? ["original", "variant1", "variant2"] : ["original"];
  const textFor = (q: Question, p: Phrasing) => (p === "original" ? q.question : (q.variants[p === "variant1" ? 0 : 1] ?? q.question));

  // Output folder: a new timestamped one, or the one being resumed (its meta.json keeps the start time).
  const dir = opts.resume ? resolve(opts.resume) : join(ROOT, "artifacts/acceptance", new Date().toISOString().replace(/[:.]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const metaPath = join(dir, "meta.json");
  const previousMeta = existsSync(metaPath) ? (JSON.parse(readFileSync(metaPath, "utf8")) as { startedAt?: string; options?: string }) : {};
  const meta = {
    startedAt: previousMeta.startedAt ?? new Date().toISOString(),
    dataRoot: relative(ROOT, root) || root,
    dataVariant: opts.data,
    groundTruth: truth ? relative(ROOT, truthPath) : null,
    options: [previousMeta.options, process.argv.slice(2).join(" ") || "(defaults)"].filter(Boolean).join(" ; resumed with: "),
    addedParents,
  };
  writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  const log = new RunLog(dir);
  const already = log.read();
  const finished = [...already.values()].filter((l) => !l.error).length;
  progress(`[acceptance] ${questions.length} questions × ${phrasings.length} phrasings × ${opts.repeat} repeats on ${root} (${engine}); ground truth: ${truth ? truthPath : "none yet"}${addedParents.length ? `; parents added: ${addedParents.join(", ")}` : ""}; output ${relative(ROOT, dir)}${opts.resume ? `; resuming, ${finished} runs already done` : ""}`);
  progress(`[acceptance] heap at start: ${JSON.stringify(heapSample())}`);

  const total = opts.repeat * questions.length * phrasings.length;
  let completed = 0;
  const sem = new Semaphore(opts.concurrency);
  const tasks = new Map<string, Promise<Done>>();
  const runOne = (q: Question, phrasing: Phrasing, repeat: number): Promise<Done> => {
    const key = runKey({ questionId: q.id, phrasing, repeat });
    const existing = tasks.get(key);
    if (existing) return existing;
    const prior = already.get(key);
    if (prior && !prior.error) {
      completed += 1;
      const done = Promise.resolve({ key, asked: prior.asked, history: prior.history });
      tasks.set(key, done);
      return done;
    }
    const parent = q.followUpOf ? questions.find((p) => p.id === q.followUpOf) : undefined;
    const task = (async (): Promise<Done> => {
      const parentRun = parent ? await runOne(parent, phrasing, repeat) : undefined;
      const asked = textFor(q, phrasing);
      return sem.use(async () => {
        const args: Record<string, unknown> = { question: asked };
        if (parentRun) args.history = [{ role: "user", text: parentRun.asked }, { role: "assistant", text: parentRun.history }];
        const id = `acc_${q.id}_${phrasing}_r${repeat}_${Date.now().toString(36)}`;
        progress(`[acceptance] start ${key}${parentRun ? ` (after ${parentRun.key})` : ""}`);
        const t0 = performance.now();
        const record: RunRecord = { questionId: q.id, phrasing, repeat, asked, wallMs: 0, ...(parentRun ? { parentRun: parentRun.key } : {}) };
        try {
          // When the report's summary and first finding would appear on screen (streamed drafts).
          const firstAt: { summary?: number; finding?: number } = {};
          record.result = await investigate.run(args, {
            investigationId: id,
            emitStep: () => {},
            emitDraft: (d) => {
              if (d.executiveSummary && firstAt.summary === undefined) firstAt.summary = d.elapsedMs;
              if (d.findings.length && firstAt.finding === undefined) firstAt.finding = d.elapsedMs;
            },
          });
          progress(`[acceptance] first-visible ${key} summary=${firstAt.summary ?? "-"}ms finding=${firstAt.finding ?? "-"}ms`);
        } catch (error) {
          record.error = error instanceof Error ? error.message : String(error);
        }
        record.wallMs = Math.round(performance.now() - t0);
        const result = record.result;
        const line = lineFor(q, record, truth);
        delete record.result;
        const stored = log.append(line, result);
        // Measured after the result is on disk and released.
        const heap = heapSample();
        appendFileSync(join(dir, "heap.jsonl"), `${JSON.stringify({ key, at: new Date().toISOString(), inFlight: sem.busy, ...heap })}\n`);
        completed += 1;
        progress(`[acceptance] done  ${key} ${(record.wallMs / 1000).toFixed(1)} s${record.error ? ` error: ${record.error}` : ""} [${completed}/${total}] heap ${heap.heapUsedMB} MB rss ${heap.rssMB} MB ext ${heap.externalMB} MB${heap.gc ? " (after gc)" : ""}`);
        return { key, asked, history: stored.history };
      });
    })();
    tasks.set(key, task);
    return task;
  };

  const all: Promise<Done>[] = [];
  for (let repeat = 1; repeat <= opts.repeat; repeat++) for (const q of questions) for (const p of phrasings) all.push(runOne(q, p, repeat));
  const keys = new Set((await Promise.all(all)).map((d) => d.key));

  // Every graded run comes back from runs.jsonl (last line per key), in plan order.
  const lines = [...log.read().values()].filter((l) => keys.has(l.key));
  process.exitCode = finalize(dir, questions, lines, meta) ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  // A dropped model connection can surface as a stray rejection outside the awaited run (e.g. a
  // streaming side channel). Log it and keep going: that run fails on its own, the others continue.
  process.on("unhandledRejection", (reason) => {
    console.error(`[acceptance] stray rejection (continuing): ${reason instanceof Error ? reason.message : String(reason)}`);
  });
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 2;
  });
}
