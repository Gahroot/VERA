import type { RuleCatalogReference, RuleOutcome, TypedValue } from "@vera/contracts";

export type ConditionState = "true" | "false" | "unavailable" | "not_applicable" | "error";

export type RuleEvaluationStatus =
  | "triggered"
  | "not_triggered"
  | "excluded"
  | "unavailable"
  | "not_applicable"
  | "error";

export type RuleInput =
  | TypedValue
  | { state: "value"; value: TypedValue }
  | { state: "unavailable"; reason?: string }
  | { state: "not_applicable"; reason?: string }
  | null;

/**
 * Inputs may be addressed by `key` when only one version is evaluated, or by
 * the unambiguous `key@version` identity. The versioned identity wins when both exist.
 */
export type RuleInputMap = Readonly<Record<string, RuleInput | undefined>>;

export type ExplanationTraceKind =
  | "rule"
  | "required_inputs"
  | "input"
  | "condition"
  | "all"
  | "any"
  | "not"
  | "comparison"
  | "presence"
  | "threshold"
  | "date_operation"
  | "exceptions"
  | "exception";

export interface ExplanationTrace {
  readonly kind: ExplanationTraceKind;
  readonly state: ConditionState;
  readonly code: string;
  readonly message: string;
  readonly ref: RuleCatalogReference | null;
  readonly actual: TypedValue | null;
  readonly expected: TypedValue | null;
  readonly children: readonly ExplanationTrace[];
}

export interface RuleEvaluationRequest {
  readonly rule_ref: RuleCatalogReference;
  /** Effective date used to select versioned definitions, formatted as YYYY-MM-DD. */
  readonly effective_on: string;
  readonly inputs: RuleInputMap;
}

export interface RuleEvaluationResult {
  readonly rule_ref: RuleCatalogReference;
  readonly catalog_ref: RuleCatalogReference;
  readonly effective_on: string;
  readonly status: RuleEvaluationStatus;
  readonly outcome: RuleOutcome | null;
  readonly applied_exception_ref: RuleCatalogReference | null;
  readonly trace: ExplanationTrace;
}

export interface CatalogEvaluationRequest {
  readonly effective_on: string;
  readonly inputs: RuleInputMap;
}

export interface ConditionEvaluation {
  readonly state: ConditionState;
  readonly trace: ExplanationTrace;
}
