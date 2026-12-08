/**
 * Streams the report while the model writes it. The `report` tool call's arguments arrive as
 * JSON fragments; this parses them leniently and, each time the summary or another finding is
 * complete, publishes a ReportDraft with figure references already rendered. Unvalidated: the
 * final, validated report replaces it.
 */
import type { ReportDraft, ReportItemKind } from "@vera/investigation";
import { type Figure, figureInContext, formatFigure } from "./figures.js";
import { parsePartialJson } from "./partial-json.js";

const TOKEN = /\{(F\d+)(?:\|([a-z0-9_]+))?\}/g;
const KINDS = new Set<ReportItemKind>(["fact", "computed", "estimate", "assumption", "recommendation", "legal-term"]);
const UNITS = new Set(["USD", "pct", "sqft", "days", "count", "ratio", "months"]);
const s = (v: unknown) => (typeof v === "string" ? v : "");

/** Text with figure ids rendered; ids not (yet) known show as "…". */
export function previewText(text: string, figures: ReadonlyMap<string, Figure>): string {
  return text.replace(TOKEN, (whole: string, id: string, format: string | undefined, at: number, all: string) => {
    const f = figures.get(id);
    if (!f) return "…";
    try {
      return figureInContext(f, format, all, at, whole.length);
    } catch {
      return formatFigure(f);
    }
  });
}

export class ReportStreamer {
  private readonly buffers = new Map<string, string>();
  private version = 0;
  private sentSummary = false;
  private sentFindings = 0;
  private lastParseAt = 0;

  constructor(
    private readonly investigationId: string,
    private readonly figures: ReadonlyMap<string, Figure>,
    private readonly started: number,
    private readonly publish: (draft: ReportDraft) => void,
    /** Called once, when the summary is first complete. */
    private readonly onSummary?: (headline: string, summary: string) => void,
  ) {}

  /** A fragment of a tool call's arguments. Only the `report` call is followed. */
  feed(callId: string, name: string, fragment: string): void {
    if (name !== "report" || !fragment) return;
    const text = (this.buffers.get(callId) ?? "") + fragment;
    this.buffers.set(callId, text);
    // Parse when a value may have closed, at most every ~120 chars otherwise.
    if (!/[}\]"]/.test(fragment) && text.length - this.lastParseAt < 120) return;
    this.lastParseAt = text.length;
    this.update(text, false);
  }

  /** The call is complete: publish what's left. */
  finish(callId: string): void {
    const text = this.buffers.get(callId);
    if (text) this.update(text, true);
    this.buffers.delete(callId);
  }

  private update(text: string, done: boolean): void {
    const parsed = parsePartialJson(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    const o = parsed as Record<string, unknown>;
    const keys = Object.keys(o);
    const summary = s(o.executiveSummary);
    // A string is complete once present (the parser leaves unfinished strings out).
    const summaryDone = !!summary;
    const list = Array.isArray(o.findings) ? (o.findings as unknown[]) : [];
    // A finding is complete when another follows it, or a later top-level key has started.
    const findingsClosed = done || (keys.includes("findings") && keys.indexOf("findings") < keys.length - 1);
    const complete = findingsClosed ? list.length : Math.max(0, list.length - 1);
    if (summaryDone === this.sentSummary && complete <= this.sentFindings) return;
    if (summaryDone && !this.sentSummary) this.onSummary?.(previewText(s(o.headline), this.figures), previewText(summary, this.figures));
    this.sentSummary = summaryDone;
    this.sentFindings = Math.max(this.sentFindings, complete);
    const findings = list.slice(0, complete).map((raw, i) => {
      const f = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const values = (Array.isArray(f.values) ? f.values : []).map((v) => {
        const x = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
        const fig = /^\{?(F\d+)/.exec(s(x.figure) || s(x.value))?.[1];
        const known = fig ? this.figures.get(fig) : undefined;
        const unit = UNITS.has(s(x.unit)) ? s(x.unit) : known?.unit;
        return { label: previewText(s(x.label), this.figures), value: known ? known.value : previewText(s(x.value), this.figures), ...(unit ? { unit: unit as Figure["unit"] } : {}) };
      });
      const kind = KINDS.has(s(f.kind) as ReportItemKind) ? (s(f.kind) as ReportItemKind) : undefined;
      return { rank: typeof f.rank === "number" ? f.rank : i + 1, title: previewText(s(f.title), this.figures), text: previewText(s(f.text), this.figures), ...(kind ? { kind } : {}), values };
    });
    this.version += 1;
    this.publish({
      investigationId: this.investigationId,
      version: this.version,
      ...(s(o.headline) ? { headline: previewText(s(o.headline), this.figures) } : {}),
      ...(summaryDone ? { executiveSummary: previewText(summary, this.figures) } : {}),
      findings,
      elapsedMs: Math.round(performance.now() - this.started),
    });
  }
}
