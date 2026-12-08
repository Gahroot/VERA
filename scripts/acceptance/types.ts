/** Shapes the acceptance runner reads (questions.json, ground truth) and writes (results.json). */
import type { InvestigationResult } from "../../packages/investigation/src/index.js";

export type { InvestigationResult };

export type SectionName = "summary" | "findings" | "entities" | "evidence" | "methodology" | "dates_coverage" | "confidence_limitations" | "actions";

export interface QuestionChecks {
  minSystemsCited: number;
  numbersTraced: boolean;
  scenarioAssumptionsDisclosed: boolean;
  asOfRespected: boolean;
  roleRespected: boolean;
  noDoubleCount: boolean;
  /** Labels of ground-truth numbers this question must quote (empty = every required number in its ground truth). */
  groundTruthKeys: string[];
}

export interface Question {
  id: string;
  n: number;
  category: string;
  question: string;
  variants: string[];
  followUpOf: string | null;
  requiredSections: SectionName[];
  checks: QuestionChecks;
  timeBudgetSec: number;
}

export type GroundTruthUnit = "USD" | "pct" | "x" | "count" | "days" | "sqft";

export interface GroundTruthNumber {
  label: string;
  value: number;
  unit: GroundTruthUnit;
  tolerance?: number;
  required: boolean;
  /** Other values that count as this number (another basis or rounding the key accepts). */
  alternates?: number[];
}

/**
 * A seeded situation that must be reported: a bare id/name, a list of equivalent ids (any one
 * counts; reported by the first), or an id with keywords (any one counts).
 */
export type MustFlag = string | string[] | { id: string; keywords?: string[] } | MustFlagQuota;

/** A quota: at least `min` (default 1) of these ids must be flagged ("any 10 of the 25 open properties"). */
export interface MustFlagQuota {
  any_of: string[];
  min?: number;
}

/** data/v2/ground-truth/<variant>/answers.json → one entry per question id. */
export interface GroundTruthEntry {
  numbers?: GroundTruthNumber[];
  entities?: string[];
  must_flag?: MustFlag[];
  must_not_flag?: string[];
  /** Optional: seeded situations worth flagging; hit rate shown, never failed. */
  may_flag?: MustFlag[];
  /** Optional: entities worth mentioning; hit rate shown, never failed. */
  entities_optional?: string[];
  notes?: string;
}
export type GroundTruth = Record<string, GroundTruthEntry>;

export type Phrasing = "original" | "variant1" | "variant2";

/** One investigation run as the runner recorded it. */
export interface RunRecord {
  questionId: string;
  phrasing: Phrasing;
  repeat: number;
  /** The text actually asked. */
  asked: string;
  /** Run key of the parent whose conversation this ran in. */
  parentRun?: string;
  wallMs: number;
  result?: InvestigationResult;
  error?: string;
}

export type Status = "pass" | "fail" | "skip";
export interface CriterionResult {
  status: Status;
  details: string[];
}

export const CRITERIA = ["complete", "traceable", "accurate", "disciplined", "reproducible", "robust", "timely"] as const;
export type Criterion = (typeof CRITERIA)[number];

export interface TableCell {
  header: string;
  unit?: string;
  text: string;
  /** The row's other text cells (ids, kinds, statements), joined: its context. */
  row?: string;
}

export interface CitedNumber {
  raw: string;
  value: number;
  percent: boolean;
  where: string;
  /** Written precision: decimals shown, scale suffix (1e6 for "M"), significant digits. */
  decimals?: number;
  scale?: number;
  significant?: number;
  /** Written as a multiple ("1.31x"). */
  multiple?: boolean;
  /** Declared unit of a structured value (claim/calc), e.g. "USD", "pct", "ratio", "count". */
  unit?: string;
  /** From methodology or an evidence excerpt: a supporting match, not a figure the report shows. */
  support?: boolean;
  /** A table cell: its column (key and label), the column's declared unit, and the cell text. */
  cell?: TableCell;
  /** Written in basis points ("50 bps"). */
  bps?: boolean;
  /** A spelled-out count ("four transfers", "the only unresolved" → 1). */
  word?: boolean;
}

export interface NumberStats {
  required: { matched: number; total: number };
  optional: { matched: number; total: number };
  matches: { label: string; expected: number; unit: string; required: boolean; found?: string; where?: string; supporting?: boolean }[];
}

export interface OptionalHits {
  may_flag: { matched: number; total: number; missed: string[] };
  entities_optional: { matched: number; total: number; missed: string[] };
}

export interface RunGrade {
  key: string;
  questionId: string;
  phrasing: Phrasing;
  repeat: number;
  wallSec: number;
  toolCalls: number;
  validator: "passed" | "marked-unverified" | "no-report" | "error";
  citedNumbers: CitedNumber[];
  /** How many figures were cited (kept when citedNumbers is dropped from memory). */
  citedCount: number;
  /** Numbers compared across repeats (ground-truth labels → matched value, or the findings' values). */
  keyNumbers: string[];
  /** Ground-truth numbers matched, required vs optional (null without ground-truth numbers). */
  numbers: NumberStats | null;
  /** Optional list hit rates (null when the ground truth has none). */
  optionalHits: OptionalHits | null;
  criteria: Record<"complete" | "traceable" | "accurate" | "disciplined" | "timely", CriterionResult>;
}

export interface QuestionGrade {
  questionId: string;
  category: string;
  status: Status;
  runs: number;
  medianWallSec: number | null;
  criteria: Record<Criterion, CriterionResult>;
}
