/** Readable summary.md from graded runs (pure). */
import { median } from "./grade.js";
import { CRITERIA, type QuestionGrade, type RunGrade, type Status } from "./types.js";

const mark: Record<Status, string> = { pass: "pass", fail: "FAIL", skip: "skip" };
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

export interface SummaryMeta {
  startedAt: string;
  dataRoot: string;
  dataVariant: string;
  groundTruth: string | null;
  options: string;
}

export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]!;
}

export function renderSummary(meta: SummaryMeta, questions: QuestionGrade[], runs: RunGrade[]): string {
  const lines: string[] = [];
  const passed = questions.filter((q) => q.status === "pass").length;
  const failed = questions.filter((q) => q.status === "fail").length;
  const walls = runs.map((r) => r.wallSec);
  lines.push(`# Acceptance run ${meta.startedAt}`, "");
  lines.push(`- Data: \`${meta.dataRoot}\` (variant \`${meta.dataVariant}\`)`);
  lines.push(`- Ground truth: ${meta.groundTruth ? `\`${meta.groundTruth}\`` : "none yet (accuracy skipped)"}`);
  lines.push(`- Options: ${meta.options}`);
  lines.push(`- Questions: ${questions.length} (${passed} pass, ${failed} fail, ${questions.length - passed - failed} all-skipped); runs: ${runs.length}`);
  lines.push(`- Wall time: median ${median(walls)?.toFixed(1) ?? "-"} s, p95 ${percentile(walls, 0.95)?.toFixed(1) ?? "-"} s`, "");

  lines.push("## Totals per criterion", "", "| Criterion | pass | fail | skip |", "|---|---:|---:|---:|");
  for (const c of CRITERIA) {
    const n = (s: Status) => questions.filter((q) => q.criteria[c].status === s).length;
    lines.push(`| ${c} | ${n("pass")} | ${n("fail")} | ${n("skip")} |`);
  }

  const cats = [...new Set(questions.map((q) => q.category))];
  lines.push("", "## Wall time per category", "", "| Category | runs | p50 s | p95 s |", "|---|---:|---:|---:|");
  for (const cat of cats) {
    const ids = new Set(questions.filter((q) => q.category === cat).map((q) => q.questionId));
    const w = runs.filter((r) => ids.has(r.questionId)).map((r) => r.wallSec);
    lines.push(`| ${cat} | ${w.length} | ${median(w)?.toFixed(1) ?? "-"} | ${percentile(w, 0.95)?.toFixed(1) ?? "-"} |`);
  }

  lines.push("", "## Questions", "", `| Q | result | ${CRITERIA.join(" | ")} | median s |`, `|---|---|${CRITERIA.map(() => "---").join("|")}|---:|`);
  for (const q of questions) {
    lines.push(`| ${q.questionId} | ${mark[q.status]} | ${CRITERIA.map((c) => mark[q.criteria[c].status]).join(" | ")} | ${q.medianWallSec?.toFixed(1) ?? "-"} |`);
  }

  const rate = (b?: { matched: number; total: number }) => (b && b.total ? `${b.matched}/${b.total}` : "-");
  lines.push("", "## Runs", "", "| Run | s | tool calls | validator | numbers cited | required matched | optional matched | may_flag | entities optional | complete | traceable | accurate | disciplined | timely |", "|---|---:|---:|---|---:|---:|---:|---:|---:|---|---|---|---|---|");
  for (const r of runs) {
    lines.push(`| ${r.key} | ${r.wallSec.toFixed(1)} | ${r.toolCalls} | ${r.validator} | ${r.citedCount ?? r.citedNumbers.length} | ${rate(r.numbers?.required)} | ${rate(r.numbers?.optional)} | ${rate(r.optionalHits?.may_flag)} | ${rate(r.optionalHits?.entities_optional)} | ${(["complete", "traceable", "accurate", "disciplined", "timely"] as const).map((c) => mark[r.criteria[c].status]).join(" | ")} |`);
  }

  lines.push("", "## Details", "");
  for (const q of questions) {
    lines.push(`### ${q.questionId}: ${mark[q.status]}`, "");
    for (const c of CRITERIA) {
      const d = q.criteria[c].details;
      lines.push(`- **${c}** ${mark[q.criteria[c].status]}${d.length ? `: ${cell(d.slice(0, 8).join("; "))}${d.length > 8 ? ` (+${d.length - 8} more)` : ""}` : ""}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
