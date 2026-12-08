/**
 * The one contract between VERA's investigation engine (server), the voice
 * model (tool results) and the stage (web). Software computes every number in
 * here; the model only narrates it.
 *
 * Money is a decimal string in USD ("1234567.89"), never a float, so the
 * stage and the voice read the exact figure the engine computed.
 */

export type SourceSystem = "accounting" | "tracker" | "documents";
/** What each system imitates, for analyst-level detail only. */
export const SOURCE_LABEL: Record<SourceSystem, string> = {
  accounting: "Accounting system (Yardi-style exports)",
  tracker: "Project tracker (Monday-style boards)",
  documents: "Document library (SharePoint-style)",
};

/** One exact, openable pointer into a synthetic source record. */
export interface EvidenceRef {
  id: string;
  system: SourceSystem;
  /** e.g. "rent_roll", "gl_detail", "ar_aging", "loan_master", "lease_amendment" */
  recordType: string;
  /** Path relative to data/synthetic/raw, e.g. "accounting/rent_roll_2026-11.csv" */
  file: string;
  /** Row id / item id / clause, enough to find it again: "row 42 (lease L-DAL01-003)", "§4.2" */
  locator: string;
  /** The exact source text or cells that support the claim. */
  excerpt: string;
  /** When the source says this was true / as of when it was exported. */
  asOf: string;
  title: string;
}

/** Units: "pct" values are percentage points ("39.6" means 39.6%); "ratio" is a plain multiple ("1.31" means 1.31x). */
export type ClaimKind = "fact" | "computed" | "interpretation" | "estimate" | "assumption" | "recommendation";

export interface Claim {
  id: string;
  kind: ClaimKind;
  text: string;
  /** Decimal string for money or plain number; omitted for qualitative claims. */
  value?: string;
  unit?: "USD" | "pct" | "sf" | "count" | "days" | "ratio" | "date";
  evidenceIds: string[];
  calcId?: string;
}

export interface CalcInput {
  label: string;
  value: string;
  unit: Claim["unit"];
  evidenceIds: string[];
}

/** Reproducible arithmetic: inputs + formula + definition + period => result. */
export interface CalcTrace {
  id: string;
  label: string;
  /** Human-readable, e.g. "sum(open AR buckets ≥ 91 days)" */
  formula: string;
  definition: string;
  period: string;
  inputs: CalcInput[];
  result: string;
  unit: Claim["unit"];
  /** What was deliberately left out and why (prevents double counting). */
  excluded: { label: string; value?: string; reason: string }[];
}

/** conflict = sources disagree; risk = a computed exposure/covenant/contract risk; anomaly = a suspicious record (duplicate, misclassification, billing gap). */
export type IssueKind = "conflict" | "risk" | "anomaly" | "stale" | "missing" | "partial" | "ambiguous" | "unverified";

export interface Issue {
  id: string;
  kind: IssueKind;
  severity: "info" | "watch" | "material";
  text: string;
  evidenceIds: string[];
  claimIds?: string[];
  /**
   * Set by the investigator's report: "also-found" = an exception beyond the top findings (still a
   * problem, with its figures and receipts); "cleared" = a control checked and found fine (info).
   */
  group?: "also-found" | "cleared";
  /** Short name of the item (also-found / cleared entries). */
  title?: string;
}

export interface ScenarioOutput {
  label: string;
  value: string;
  unit: Claim["unit"];
  tone?: Tone;
  claimId?: string;
}

/** The stage calls the scenario tool with baseArgs + assumptions and renders the returned outputs. */
export type ScenarioCallback = (assumptions: Record<string, string>) => Promise<ScenarioOutput[]>;

export type Visual =
  | { type: "kpis"; id: string; title: string; tiles: { label: string; value: string; unit: Claim["unit"]; tone?: Tone; claimId?: string }[] }
  | { type: "bars"; id: string; title: string; unit: Claim["unit"]; bars: { label: string; value: string; tone?: Tone; claimId?: string }[] }
  | { type: "trend"; id: string; title: string; unit: Claim["unit"]; series: { label: string; points: { period: string; value: string; claimId?: string }[] }[]; annotations?: { period: string; text: string }[] }
  | { type: "waterfall"; id: string; title: string; unit: Claim["unit"]; steps: { label: string; value: string; kind: "start" | "delta" | "total"; claimId?: string }[] }
  | { type: "network"; id: string; title: string; nodes: { id: string; label: string; kind: "property" | "tenant" | "loan" | "lender" | "guarantor" | "entity" | "person"; value?: string; unit?: Claim["unit"]; tone?: Tone; claimId?: string; evidenceIds?: string[] }[]; edges: { from: string; to: string; label: string; value?: string; unit?: Claim["unit"]; tone?: Tone; claimId?: string; evidenceIds?: string[] }[]; focusNodeId?: string }
  | { type: "timeline"; id: string; title: string; events: { date: string; label: string; tone?: Tone; evidenceIds?: string[] }[] }
  | { type: "compare"; id: string; title: string; columns: SourceSystem[]; rows: { label: string; cells: (string | null)[]; agree: boolean; evidenceIds: string[]; claimId?: string }[] }
  | { type: "table"; id: string; title: string; columns: { key: string; label: string; unit?: Claim["unit"] }[]; rows: Record<string, string | null>[] }
  | { type: "document"; id: string; title: string; evidenceId: string; highlight: string }
  /** Mermaid source (flowchart, sequence, timeline, quadrant...), e.g. how money and obligations flow between entities. Labels must use figures from claims. */
  | { type: "diagram"; id: string; title: string; mermaid: string; caption?: string }
  /** A graphical explainer: how a figure was built, step by step (input -> operation -> result). */
  | { type: "explainer"; id: string; title: string; steps: { label: string; value?: string; unit?: Claim["unit"]; op?: "start" | "add" | "subtract" | "multiply" | "divide" | "compare" | "result" | "note"; note?: string; claimId?: string; evidenceIds?: string[] }[] }
  /** Part-of-whole (donut): concentration, mix, share of rent. */
  | { type: "share"; id: string; title: string; unit: Claim["unit"]; total?: string; slices: { label: string; value: string; tone?: Tone; claimId?: string }[] }
  /** Grid of values, e.g. tenants x aging buckets, properties x months. */
  | { type: "heatmap"; id: string; title: string; unit: Claim["unit"]; rows: string[]; columns: string[]; cells: (string | null)[][]; tones?: (Tone | null)[][] }
  /** A value against a threshold, e.g. DSCR vs covenant. */
  | { type: "gauge"; id: string; title: string; unit: Claim["unit"]; value: string; min: string; max: string; thresholds: { value: string; label: string; tone: Tone }[]; claimId?: string; compareValue?: { label: string; value: string } }
  | { type: "scenario"; id: string; title: string; assumptions: { key: string; label: string; value: string; unit: Claim["unit"]; min: string; max: string; step: string }[]; outputs: ScenarioOutput[]; scenarioTool?: string; baseArgs?: Record<string, unknown> };

export type Tone = "neutral" | "good" | "watch" | "risk";

/** What the stage shows while an investigation runs (streamed). */
export interface InvestigationStep {
  investigationId: string;
  seq: number;
  /** Plain business words: "Reading the Dallas rent roll: 14 leases" */
  label: string;
  system?: SourceSystem;
  state: "running" | "done" | "failed";
  /**
   * Set when the step belongs to a sub-task the engine is genuinely running in
   * parallel (e.g. the briefing runs several investigations at once). The stage
   * and VERA's mini-selves may visualise tasks ONLY from these real events.
   */
  task?: TaskRef;
}

export interface TaskRef {
  id: string;
  /** Plain words: "Checking receivables" */
  label: string;
  /** The tool the sub-task runs. */
  tool?: string;
  /** Lifecycle of the task itself: a "started" marker step, then work steps, then "done" or "failed". */
  phase: "started" | "step" | "done" | "failed";
  /** Real count of steps finished in this task so far (never estimated). */
  stepsDone: number;
}

export interface InvestigationResult {
  investigationId: string;
  tool: string;
  /** Echo of the interpreted question: entities, period, definition used. */
  interpreted: { question: string; entities: { id: string; label: string; kind: string }[]; period: string; asOf: string };
  headline: string;
  /** 1–3 short sentences for VERA to say; every number in it appears in claims. */
  spoken: string;
  claims: Claim[];
  calcs: CalcTrace[];
  evidence: EvidenceRef[];
  issues: Issue[];
  visuals: Visual[];
  followUps: string[];
  /** Did the engine see everything it needed? */
  coverage: { state: "complete" | "partial" | "unavailable"; note: string };
  /** Milliseconds the engine took, for latency reports. */
  elapsedMs: number;
  /** The investigator's executive report, when the answer came from a multi-step investigation. */
  report?: InvestigationReport;
}

/** Kinds kept apart in a report: extracted contract terms are not legal advice. */
export type ReportItemKind = "fact" | "computed" | "estimate" | "assumption" | "recommendation" | "legal-term";

export interface ReportFinding {
  id: string;
  /** 1 = most important. */
  rank: number;
  title: string;
  text: string;
  kind: ReportItemKind;
  severity?: "info" | "watch" | "material";
  values: { label: string; value: string; unit?: Claim["unit"] }[];
  entities: { id: string; label: string; kind: string }[];
  /** Evidence ids (and claim ids) the finding rests on; every one exists in `evidence` or `claims`. */
  evidenceIds: string[];
  /** Claim ids in `claims` that carry this finding's values. */
  claimIds: string[];
  /** False when the server couldn't trace a figure or a receipt; `problems` says what. */
  verified: boolean;
  problems?: string[];
}

/**
 * The report as the investigator writes it, before the server has validated it: pushed on the
 * live-progress stream as each part completes (the summary first, then each finding). Figures
 * cited by id are already rendered. The validated InvestigationResult replaces it.
 */
export interface ReportDraft {
  investigationId: string;
  /** Increases with every update; the latest wins. */
  version: number;
  headline?: string;
  executiveSummary?: string;
  findings: { rank: number; title: string; text: string; kind?: ReportItemKind; values: { label: string; value: string; unit?: Claim["unit"] }[] }[];
  /** Ms since the investigation started. */
  elapsedMs: number;
}

/**
 * The universal acceptance shape of an investigation: summary, ranked findings, methodology,
 * dates and coverage, confidence and limitations, prioritized actions, open questions. Every
 * figure in it was traced by the server to a tool output of the same run.
 */
export interface InvestigationReport {
  executiveSummary: string;
  findings: ReportFinding[];
  methodology: string[];
  coverage: { asOf: string; period: string; note: string; sources: SourceSystem[] };
  confidence: { level: "high" | "medium" | "low"; limitations: string[] };
  actions: { priority: number; text: string; owner?: string; evidenceIds: string[] }[];
  openQuestions: string[];
  /** Assumptions a scenario rests on, disclosed. */
  assumptions: string[];
  /** How the investigation ran: the model and each tool call. */
  run: {
    model: string;
    toolCalls: { id: string; tool: string; label: string; ok: boolean; ms: number }[];
    validation: { passed: boolean; attempts: number; unverified: string[] };
    /** Per model turn: provider time and tokens, for latency work. */
    turns?: { turn: number; stopReason: string; ms: number; inputTokens: number; outputTokens: number }[];
  };
}
