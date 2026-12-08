/**
 * Streaming persistence for long acceptance runs: each graded run is appended to runs.jsonl as
 * soon as it finishes, its report goes to its own trimmed file, and only a slim record stays in
 * memory. `--resume` reads runs.jsonl back.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { InvestigationResult, RunGrade } from "./types.js";

/** One line of runs.jsonl: the graded run plus what a resume or a follow-up needs. */
export interface RunLine extends RunGrade {
  asked: string;
  parentRun?: string;
  error?: string;
  /** The assistant turn a follow-up gets as conversation history. */
  history: string;
  /** report-<id>.json in the same folder (absent when the run failed). */
  reportFile?: string;
  /** Process memory after the run (after a GC when --expose-gc). */
  heap?: HeapSample;
}

export interface HeapSample {
  heapUsedMB: number;
  rssMB: number;
  externalMB: number;
  arrayBuffersMB: number;
  gc: boolean;
}

const MB = (n: number) => Math.round(n / 1048576);

/** Memory now; collects garbage first when the process runs with --expose-gc. */
export function heapSample(): HeapSample {
  const gc = (globalThis as { gc?: () => void }).gc;
  if (gc) gc();
  const m = process.memoryUsage();
  return { heapUsedMB: MB(m.heapUsed), rssMB: MB(m.rss), externalMB: MB(m.external), arrayBuffersMB: MB(m.arrayBuffers), gc: !!gc };
}

/** A file-name-safe run id: "Q01/original/r1" → "Q01-original-r1". */
export const runFileId = (key: string) => key.replace(/[^A-Za-z0-9_-]+/g, "-");

/**
 * A copy of the result for the per-run file: every array inside a visual capped at `cap` items
 * (the count dropped is noted on the visual), evidence excerpts capped at 600 characters.
 */
export function trimResult(r: InvestigationResult, cap = 50): InvestigationResult {
  const capArrays = (value: unknown, dropped: Record<string, number>, key = ""): unknown => {
    if (Array.isArray(value)) {
      if (value.length > cap) dropped[key || "items"] = (dropped[key || "items"] ?? 0) + value.length - cap;
      return value.slice(0, cap).map((v) => capArrays(v, dropped));
    }
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) out[k] = capArrays(v, dropped, k);
      return out;
    }
    return value;
  };
  const visuals = r.visuals.map((v) => {
    const dropped: Record<string, number> = {};
    const out = capArrays(v, dropped) as Record<string, unknown>;
    return (Object.keys(dropped).length ? { ...out, _truncated: dropped } : out) as unknown as InvestigationResult["visuals"][number];
  });
  const evidence = r.evidence.map((e) => (e.excerpt.length > 600 ? { ...e, excerpt: `${e.excerpt.slice(0, 600)}…` } : e));
  return { ...r, visuals, evidence };
}

/** Graded run without the bulky per-number list (runs.jsonl keeps it). */
export function slim<T extends RunGrade>(g: T): T {
  return { ...g, citedNumbers: [] };
}

export class RunLog {
  readonly path: string;
  constructor(readonly dir: string) {
    this.path = join(dir, "runs.jsonl");
  }

  /** Writes the trimmed report file and appends the line; returns the line as stored. */
  append(line: Omit<RunLine, "reportFile">, result: InvestigationResult | undefined): RunLine {
    const stored: RunLine = { ...line };
    if (result) {
      stored.reportFile = `report-${runFileId(line.key)}.json`;
      writeFileSync(join(this.dir, stored.reportFile), JSON.stringify(trimResult(result)));
    }
    appendFileSync(this.path, `${JSON.stringify(stored)}\n`);
    return stored;
  }

  /** Lines already written; the last line per run key wins (a resumed retry supersedes a failure). */
  read(): Map<string, RunLine> {
    return parseRunLines(existsSync(this.path) ? readFileSync(this.path, "utf8") : "");
  }
}

export function parseRunLines(text: string): Map<string, RunLine> {
  const out = new Map<string, RunLine>();
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    try {
      const line = JSON.parse(raw) as RunLine;
      if (line.key) out.set(line.key, line);
    } catch {
      // A line cut off by a crash: that run simply runs again.
    }
  }
  return out;
}

/** Progress straight to stdout, unbuffered (a crash never swallows the last lines). */
export function progress(line: string): void {
  try {
    writeSync(1, `${line}\n`);
  } catch {
    console.log(line);
  }
}
