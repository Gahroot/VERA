/**
 * Everything the tools returned in one investigation run: the receipts the report may cite and
 * the pool of figures it may quote. Tool claim, calc, issue and visual ids are namespaced by call
 * ("t3:r.total") because two tools may both use "c1"; evidence ids name source records and stay
 * as they are.
 */
import type { CalcTrace, Claim, EvidenceRef, InvestigationResult, Issue, Visual } from "@vera/investigation";
import { type Figure, FigureStager } from "./figures.js";
import { NumberPool } from "./numbers.js";

export interface LedgerEntry {
  callId: string;
  tool: string;
  label: string;
  args: Record<string, unknown>;
  ok: boolean;
  ms: number;
  result?: InvestigationResult;
  error?: string;
}

export type Receipt =
  | { kind: "evidence"; evidence: EvidenceRef }
  | { kind: "claim"; id: string; claim: Claim; callId: string }
  | { kind: "calc"; id: string; calc: CalcTrace; callId: string };

export class RunLedger {
  readonly entries: LedgerEntry[] = [];
  readonly pool = new NumberPool();
  /** Numbers in the tools' own parameters (thresholds, windows, SQL literals): methodology may restate them. */
  readonly argsPool = new NumberPool();
  readonly evidence = new Map<string, EvidenceRef>();
  readonly claims = new Map<string, { claim: Claim; callId: string }>();
  readonly calcs = new Map<string, { calc: CalcTrace; callId: string }>();
  readonly visuals = new Map<string, { visual: Visual; callId: string }>();
  readonly issues = new Map<string, { issue: Issue; callId: string }>();
  /** Figure ids shown to the model (F1, F2, ...): what the report may cite instead of retyping numbers. */
  readonly figures = new Map<string, Figure>();
  /** ISO dates (YYYY-MM-DD) seen in the question and tool outputs, with the evidence of the first result showing each: calc days_between may use them. */
  readonly dates = new Map<string, string[]>();
  private seq = 0;

  private addDates(text: string, evidenceIds: string[]): void {
    for (const m of text.matchAll(/\b(\d{4}-\d{2}-\d{2})/g)) if (!this.dates.has(m[1]!)) this.dates.set(m[1]!, evidenceIds);
  }

  constructor(question: string, extraText: readonly string[] = []) {
    // Figures the executive said themselves ("top 20", "12 months") may be repeated.
    this.pool.addText(question);
    for (const text of extraText) this.pool.addText(text);
    this.addDates(question, []);
  }

  nextCallId(): string {
    this.seq += 1;
    return `t${this.seq}`;
  }

  record(entry: LedgerEntry): void {
    this.entries.push(entry);
    this.argsPool.addValue(entry.args);
    const result = entry.result;
    if (!result) return;
    this.pool.addValue(result);
    if (entry.tool !== "calc") this.addDates(JSON.stringify(result), result.evidence.slice(0, 3).map((e) => e.id));
    for (const ev of result.evidence) if (!this.evidence.has(ev.id)) this.evidence.set(ev.id, ev);
    for (const claim of result.claims) this.claims.set(`${entry.callId}:${claim.id}`, { claim, callId: entry.callId });
    for (const calc of result.calcs) this.calcs.set(`${entry.callId}:${calc.id}`, { calc, callId: entry.callId });
    for (const visual of result.visuals) this.visuals.set(`${entry.callId}:${visual.id}`, { visual, callId: entry.callId });
    for (const issue of result.issues) this.issues.set(`${entry.callId}:${issue.id}`, { issue, callId: entry.callId });
  }

  /** A cited id: an evidence id, a namespaced claim/calc id, or a bare claim/calc id unique in the run. */
  resolve(id: string): Receipt | undefined {
    const ev = this.evidence.get(id);
    if (ev) return { kind: "evidence", evidence: ev };
    const claim = this.claims.get(id);
    if (claim) return { kind: "claim", id, ...claim };
    const calc = this.calcs.get(id);
    if (calc) return { kind: "calc", id, ...calc };
    const claimHits = [...this.claims.entries()].filter(([key]) => key.endsWith(`:${id}`));
    if (claimHits.length === 1) return { kind: "claim", id: claimHits[0]![0], ...claimHits[0]![1] };
    const calcHits = [...this.calcs.entries()].filter(([key]) => key.endsWith(`:${id}`));
    if (calcHits.length === 1) return { kind: "calc", id: calcHits[0]![0], ...calcHits[0]![1] };
    return undefined;
  }

  resolveVisual(id: string): { id: string; visual: Visual; callId: string } | undefined {
    const direct = this.visuals.get(id);
    if (direct) return { id, ...direct };
    const hits = [...this.visuals.entries()].filter(([key]) => key.endsWith(`:${id}`));
    return hits.length === 1 ? { id: hits[0]![0], ...hits[0]![1] } : undefined;
  }
}

const cap = <T>(items: readonly T[], n: number) => items.slice(0, n);

function compactVisual(id: string, visual: Visual, rows: number): Record<string, unknown> {
  const base = { id, type: visual.type, title: visual.title };
  switch (visual.type) {
    case "table":
      return { ...base, columns: visual.columns.map((c) => c.key), rows: cap(visual.rows, rows), totalRows: visual.rows.length };
    case "bars":
      return { ...base, unit: visual.unit, bars: cap(visual.bars, rows).map((b) => ({ label: b.label, value: b.value })) };
    case "kpis":
      return { ...base, tiles: visual.tiles.map((t) => ({ label: t.label, value: t.value, unit: t.unit })) };
    case "share":
      return { ...base, unit: visual.unit, total: visual.total, slices: cap(visual.slices, rows).map((s) => ({ label: s.label, value: s.value })) };
    case "timeline":
      return { ...base, events: cap(visual.events, rows).map((e) => ({ date: e.date, label: e.label })) };
    default:
      return base;
  }
}

/** A tool's own JSON for the model (store tools put rows, values and per-row evidence ids here), arrays and long strings capped. */
function trimData(value: unknown, rows: number, depth = 0): unknown {
  if (depth > 8) return "…";
  if (typeof value === "string") return value.length > 600 ? `${value.slice(0, 600)}…` : value;
  if (Array.isArray(value)) {
    const out = value.slice(0, rows).map((v) => trimData(v, rows, depth + 1));
    return value.length > rows ? [...out, `… ${value.length - rows} more (narrow the call to see them)`] : out;
  }
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, trimData(v, rows, depth + 1)]));
  return value;
}

/**
 * What the model sees of one tool result: the figures and receipts it needs to reason and cite,
 * not the full evidence dump (the server keeps that for validation and rendering).
 */
export function compactForModel(callId: string, result: InvestigationResult, maxChars = 30_000, ledger?: RunLedger): string {
  const data = (result as InvestigationResult & { data?: unknown }).data;
  for (const limits of [
    { claims: 80, calcs: 30, evidence: 50, rows: 30, issues: 25 },
    { claims: 60, calcs: 20, evidence: 30, rows: 20, issues: 15 },
    { claims: 30, calcs: 10, evidence: 15, rows: 10, issues: 8 },
  ]) {
    const referenced = new Set<string>();
    for (const c of cap(result.claims, limits.claims)) for (const e of c.evidenceIds.slice(0, 4)) referenced.add(e);
    for (const i of cap(result.issues, limits.issues)) for (const e of i.evidenceIds.slice(0, 3)) referenced.add(e);
    const evidence = result.evidence.filter((e) => referenced.has(e.id)).slice(0, limits.evidence);
    const out = {
      callId,
      tool: result.tool,
      headline: result.headline,
      summary: result.spoken,
      period: result.interpreted.period,
      asOf: result.interpreted.asOf,
      coverage: result.coverage,
      claims: cap(result.claims, limits.claims).map((c) => ({
        id: `${callId}:${c.id}`,
        kind: c.kind,
        text: c.text,
        ...(c.value !== undefined ? { value: c.value } : {}),
        ...(c.unit ? { unit: c.unit } : {}),
        evidence: c.evidenceIds.slice(0, 4),
        ...(c.calcId ? { calc: `${callId}:${c.calcId}` } : {}),
      })),
      calcs: cap(result.calcs, limits.calcs).map((k) => ({
        id: `${callId}:${k.id}`,
        label: k.label,
        formula: k.formula,
        definition: k.definition,
        period: k.period,
        result: k.result,
        unit: k.unit,
        ...(k.excluded.length ? { excluded: k.excluded.slice(0, 5) } : {}),
      })),
      issues: cap(result.issues, limits.issues).map((i) => ({ kind: i.kind, severity: i.severity, text: i.text, evidence: i.evidenceIds.slice(0, 3) })),
      // With `data` the rows are already there: list the visuals by id only (for reuseVisuals).
      visuals: result.visuals.map((v) => (data === undefined ? compactVisual(`${callId}:${v.id}`, v, limits.rows) : { id: `${callId}:${v.id}`, type: v.type, title: v.title })),
      ...(data === undefined ? {} : { data: trimData(data, limits.rows) }),
      evidence: evidence.map((e) => ({ id: e.id, system: e.system, title: e.title, locator: e.locator, asOf: e.asOf, excerpt: e.excerpt.slice(0, 160) })),
      counts: { claims: result.claims.length, calcs: result.calcs.length, evidence: result.evidence.length, issues: result.issues.length },
    };
    let shown: Record<string, unknown> = out;
    let stager: FigureStager | undefined;
    if (ledger) {
      // Figure ids for every number shown: claims and calc results carry their receipt.
      stager = new FigureStager(ledger.figures.size, callId, result.tool, result.evidence.slice(0, 3).map((e) => e.id));
      const st = stager;
      shown = {
        ...out,
        claims: out.claims.map((c, i) => {
          const src = cap(result.claims, limits.claims)[i]!;
          return c.value === undefined ? c : { ...c, fig: st.add({ value: c.value, unit: src.unit, label: src.text.slice(0, 120), receipt: c.id, evidenceIds: src.evidenceIds.slice(0, 6) }) };
        }),
        calcs: out.calcs.map((k, i) => {
          const src = cap(result.calcs, limits.calcs)[i]!;
          return !/^-?\d+(\.\d+)?$/.test(k.result) ? k : { ...k, fig: st.add({ value: k.result, unit: src.unit, label: src.label.slice(0, 120), receipt: k.id, evidenceIds: [...new Set(src.inputs.flatMap((x) => x.evidenceIds))].slice(0, 6) }) };
        }),
        visuals: st.tag(out.visuals) as typeof out.visuals,
        ...("data" in out ? { data: st.tag(out.data) } : {}),
      };
    }
    const text = JSON.stringify(shown);
    if (text.length <= maxChars) {
      if (ledger && stager) for (const f of stager.staged) ledger.figures.set(f.id, f);
      return text;
    }
  }
  return JSON.stringify({ callId, tool: result.tool, headline: result.headline, summary: result.spoken, note: "Result too large to show; narrow the question (property, tenant, limit)." });
}
