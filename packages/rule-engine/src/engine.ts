import {
  type BusinessRuleDefinition,
  type DateOperationDefinition,
  type LogicalCondition,
  type LogicalConditionDefinition,
  type RequiredRuleInputDefinition,
  type RuleCatalog,
  type RuleCatalogReference,
  RuleCatalogSchema,
  type RuleExceptionDefinition,
  type RuleOutcome,
  type ThresholdDefinition,
  type TypedValue,
  TypedValueSchema,
} from "@vera/contracts";
import { executeDateOperation } from "./dates.js";
import type {
  CatalogEvaluationRequest,
  ConditionEvaluation,
  ConditionState,
  ExplanationTrace,
  ExplanationTraceKind,
  RuleEvaluationRequest,
  RuleEvaluationResult,
  RuleInput,
} from "./types.js";
import {
  applyComparison,
  type ComparisonOperator,
  compareTypedValues,
  thresholdValueToTyped,
} from "./values.js";

interface ResolvedInput {
  readonly state: ConditionState;
  readonly value: TypedValue | null;
  readonly trace: ExplanationTrace;
}

interface CatalogIndexes {
  readonly requiredInputs: ReadonlyMap<string, RequiredRuleInputDefinition>;
  readonly thresholds: ReadonlyMap<string, ThresholdDefinition>;
  readonly dateOperations: ReadonlyMap<string, DateOperationDefinition>;
  readonly conditions: ReadonlyMap<string, LogicalConditionDefinition>;
  readonly exceptions: ReadonlyMap<string, RuleExceptionDefinition>;
  readonly rules: ReadonlyMap<string, BusinessRuleDefinition>;
}

function identity(reference: RuleCatalogReference): string {
  return `${reference.key}\u0000${reference.version}`;
}

export function ruleInputIdentity(reference: RuleCatalogReference): string {
  return `${reference.key}@${reference.version}`;
}

function reference(key: string, version: string): RuleCatalogReference {
  return { key, version };
}

function trace(
  kind: ExplanationTraceKind,
  state: ConditionState,
  code: string,
  message: string,
  options: {
    ref?: RuleCatalogReference;
    actual?: TypedValue;
    expected?: TypedValue;
    children?: readonly ExplanationTrace[];
  } = {},
): ExplanationTrace {
  return {
    kind,
    state,
    code,
    message,
    ref: options.ref ?? null,
    actual: options.actual ?? null,
    expected: options.expected ?? null,
    children: options.children ?? [],
  };
}

function isEffective(
  definition: { metadata: { effective_from: string; effective_to: string | null } },
  effectiveOn: string,
): boolean {
  return (
    definition.metadata.effective_from <= effectiveOn &&
    (definition.metadata.effective_to === null || effectiveOn <= definition.metadata.effective_to)
  );
}

function validateLocalDate(value: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    throw new TypeError("effective_on must be a local date formatted as YYYY-MM-DD");
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new TypeError("effective_on must be a valid local date");
  }
}

function blockingState(values: readonly ConditionState[]): ConditionState | null {
  if (values.includes("error")) return "error";
  if (values.includes("unavailable")) return "unavailable";
  if (values.includes("not_applicable")) return "not_applicable";
  return null;
}

function logicalState(kind: "all" | "any", states: readonly ConditionState[]): ConditionState {
  if (kind === "all" && states.includes("false")) return "false";
  if (kind === "any" && states.includes("true")) return "true";
  const blocked = blockingState(states);
  if (blocked !== null) return blocked;
  return kind === "all" ? "true" : "false";
}

function resultStatus(state: ConditionState): RuleEvaluationResult["status"] {
  switch (state) {
    case "true":
      return "triggered";
    case "false":
      return "not_triggered";
    case "unavailable":
      return "unavailable";
    case "not_applicable":
      return "not_applicable";
    case "error":
      return "error";
  }
}

function valueLabel(value: TypedValue): string {
  switch (value.kind) {
    case "decimal":
      return `${value.value}${value.currency === null ? "" : ` ${value.currency}`}${value.unit === null ? "" : ` ${value.unit}`}`;
    case "integer":
      return `${value.value}${value.unit === null ? "" : ` ${value.unit}`}`;
    case "json":
      return "structured JSON";
    default:
      return String(value.value);
  }
}

export class RuleEngine {
  readonly #catalog: RuleCatalog;
  readonly #indexes: CatalogIndexes;

  public constructor(catalog: unknown) {
    this.#catalog = RuleCatalogSchema.parse(catalog);
    this.#indexes = {
      requiredInputs: new Map(
        this.#catalog.required_inputs.map((item) => [
          identity(reference(item.required_input_key, item.metadata.version)),
          item,
        ]),
      ),
      thresholds: new Map(
        this.#catalog.thresholds.map((item) => [
          identity(reference(item.threshold_key, item.metadata.version)),
          item,
        ]),
      ),
      dateOperations: new Map(
        this.#catalog.date_operations.map((item) => [
          identity(reference(item.date_operation_key, item.metadata.version)),
          item,
        ]),
      ),
      conditions: new Map(
        this.#catalog.conditions.map((item) => [
          identity(reference(item.condition_key, item.metadata.version)),
          item,
        ]),
      ),
      exceptions: new Map(
        this.#catalog.exceptions.map((item) => [
          identity(reference(item.exception_key, item.metadata.version)),
          item,
        ]),
      ),
      rules: new Map(
        this.#catalog.rules.map((item) => [
          identity(reference(item.rule_key, item.metadata.version)),
          item,
        ]),
      ),
    };
  }

  public evaluateRule(request: RuleEvaluationRequest): RuleEvaluationResult {
    validateLocalDate(request.effective_on);
    const catalogRef = reference(this.#catalog.catalog_key, this.#catalog.catalog_version);
    const rule = this.#indexes.rules.get(identity(request.rule_ref));
    if (rule === undefined) {
      return {
        rule_ref: request.rule_ref,
        catalog_ref: catalogRef,
        effective_on: request.effective_on,
        status: "error",
        outcome: null,
        applied_exception_ref: null,
        trace: trace(
          "rule",
          "error",
          "rule_version_not_found",
          `Rule ${ruleInputIdentity(request.rule_ref)} does not exist in the catalog.`,
          { ref: request.rule_ref },
        ),
      };
    }

    const ruleRef = reference(rule.rule_key, rule.metadata.version);
    if (!isEffective(rule, request.effective_on)) {
      return this.#result(
        ruleRef,
        request.effective_on,
        "not_applicable",
        null,
        null,
        trace(
          "rule",
          "not_applicable",
          "rule_version_not_effective",
          `Rule version is not effective on ${request.effective_on}.`,
          { ref: ruleRef },
        ),
      );
    }
    if (rule.approval.state !== "approved") {
      return this.#result(
        ruleRef,
        request.effective_on,
        "not_applicable",
        null,
        null,
        trace(
          "rule",
          "not_applicable",
          "rule_not_approved",
          `Rule approval state is ${rule.approval.state}; only approved rules execute.`,
          { ref: ruleRef },
        ),
      );
    }

    const resolvedInputs = new Map<string, ResolvedInput>();
    const inputEvaluations = rule.required_input_refs.map((inputRef) => {
      const resolved = this.#resolveInput(inputRef, request.inputs, request.effective_on);
      resolvedInputs.set(identity(inputRef), resolved);
      return resolved;
    });
    const inputsState =
      blockingState(inputEvaluations.map((evaluation) => evaluation.state)) ?? "true";
    const inputsTrace = trace(
      "required_inputs",
      inputsState,
      inputsState === "true" ? "required_inputs_ready" : "required_input_blocked",
      inputsState === "true"
        ? "All version-pinned required inputs are available and valid."
        : "At least one required input prevents rule evaluation.",
      { children: inputEvaluations.map((evaluation) => evaluation.trace) },
    );
    if (inputsState !== "true") {
      return this.#result(
        ruleRef,
        request.effective_on,
        resultStatus(inputsState),
        null,
        null,
        trace(
          "rule",
          inputsState,
          "rule_input_blocked",
          "The rule was not evaluated because its required inputs were not ready.",
          { ref: ruleRef, children: [inputsTrace] },
        ),
      );
    }

    const condition = this.#evaluateConditionReference(
      rule.condition_ref,
      resolvedInputs,
      request.effective_on,
    );
    if (condition.state !== "true") {
      return this.#result(
        ruleRef,
        request.effective_on,
        resultStatus(condition.state),
        null,
        null,
        trace(
          "rule",
          condition.state,
          condition.state === "false" ? "rule_condition_false" : "rule_condition_blocked",
          condition.state === "false"
            ? "The rule condition did not match."
            : "The rule condition could not produce a boolean decision.",
          { ref: ruleRef, children: [inputsTrace, condition.trace] },
        ),
      );
    }

    const exceptionEvaluation = this.#evaluateExceptions(
      rule,
      resolvedInputs,
      request.effective_on,
    );
    if (exceptionEvaluation.blockedState !== null) {
      return this.#result(
        ruleRef,
        request.effective_on,
        resultStatus(exceptionEvaluation.blockedState),
        null,
        null,
        trace(
          "rule",
          exceptionEvaluation.blockedState,
          "rule_exception_blocked",
          "An exception could not be resolved, so the rule failed closed.",
          {
            ref: ruleRef,
            children: [inputsTrace, condition.trace, exceptionEvaluation.trace],
          },
        ),
      );
    }

    const applied = exceptionEvaluation.applied;
    if (applied?.resolution.kind === "exclude") {
      const exceptionRef = reference(applied.exception_key, applied.metadata.version);
      return this.#result(
        ruleRef,
        request.effective_on,
        "excluded",
        null,
        exceptionRef,
        trace(
          "rule",
          "false",
          "rule_excluded",
          `Exception ${ruleInputIdentity(exceptionRef)} excluded the matched rule.`,
          {
            ref: ruleRef,
            children: [inputsTrace, condition.trace, exceptionEvaluation.trace],
          },
        ),
      );
    }

    const outcome =
      applied?.resolution.kind === "override" ? applied.resolution.outcome : rule.outcome;
    const exceptionRef =
      applied === null || applied === undefined
        ? null
        : reference(applied.exception_key, applied.metadata.version);
    return this.#result(
      ruleRef,
      request.effective_on,
      "triggered",
      outcome,
      exceptionRef,
      trace(
        "rule",
        "true",
        applied?.resolution.kind === "override" ? "rule_outcome_overridden" : "rule_triggered",
        applied?.resolution.kind === "override"
          ? `The rule matched and exception ${ruleInputIdentity(exceptionRef as RuleCatalogReference)} replaced its outcome.`
          : "The rule matched and no exception suppressed or replaced its outcome.",
        {
          ref: ruleRef,
          children: [inputsTrace, condition.trace, exceptionEvaluation.trace],
        },
      ),
    );
  }

  public evaluateCatalog(request: CatalogEvaluationRequest): readonly RuleEvaluationResult[] {
    validateLocalDate(request.effective_on);
    return this.#catalog.rules
      .map((rule) => reference(rule.rule_key, rule.metadata.version))
      .sort((left, right) => ruleInputIdentity(left).localeCompare(ruleInputIdentity(right)))
      .map((ruleRef) =>
        this.evaluateRule({
          rule_ref: ruleRef,
          effective_on: request.effective_on,
          inputs: request.inputs,
        }),
      );
  }

  #result(
    ruleRef: RuleCatalogReference,
    effectiveOn: string,
    status: RuleEvaluationResult["status"],
    outcome: RuleOutcome | null,
    appliedExceptionRef: RuleCatalogReference | null,
    explanation: ExplanationTrace,
  ): RuleEvaluationResult {
    return {
      rule_ref: ruleRef,
      catalog_ref: reference(this.#catalog.catalog_key, this.#catalog.catalog_version),
      effective_on: effectiveOn,
      status,
      outcome,
      applied_exception_ref: appliedExceptionRef,
      trace: explanation,
    };
  }

  #resolveInput(
    inputRef: RuleCatalogReference,
    inputs: RuleEvaluationRequest["inputs"],
    effectiveOn: string,
  ): ResolvedInput {
    const definition = this.#indexes.requiredInputs.get(identity(inputRef));
    if (definition === undefined) {
      return {
        state: "error",
        value: null,
        trace: trace(
          "input",
          "error",
          "input_version_not_found",
          `Required input ${ruleInputIdentity(inputRef)} does not exist.`,
          { ref: inputRef },
        ),
      };
    }
    if (!isEffective(definition, effectiveOn)) {
      return {
        state: "error",
        value: null,
        trace: trace(
          "input",
          "error",
          "input_version_not_effective",
          `Required input version is not effective on ${effectiveOn}.`,
          { ref: inputRef },
        ),
      };
    }

    const versionedKey = ruleInputIdentity(inputRef);
    const supplied = Object.hasOwn(inputs, versionedKey)
      ? inputs[versionedKey]
      : Object.hasOwn(inputs, inputRef.key)
        ? inputs[inputRef.key]
        : undefined;
    if (supplied === undefined || supplied === null) {
      const state = definition.missing_behavior;
      return {
        state,
        value: null,
        trace: trace(
          "input",
          state,
          `input_missing_${definition.missing_behavior}`,
          `Input is missing; catalog behavior is ${definition.missing_behavior}.`,
          { ref: inputRef },
        ),
      };
    }

    const normalized = this.#normalizeSuppliedInput(supplied);
    if (normalized.state !== "true" || normalized.value === null) {
      return {
        state: normalized.state,
        value: null,
        trace: trace("input", normalized.state, `input_${normalized.state}`, normalized.reason, {
          ref: inputRef,
        }),
      };
    }

    const parsed = TypedValueSchema.safeParse(normalized.value);
    if (!parsed.success) {
      return {
        state: "error",
        value: null,
        trace: trace(
          "input",
          "error",
          "input_value_invalid",
          "Input does not satisfy the typed-value contract.",
          { ref: inputRef },
        ),
      };
    }
    if (parsed.data.kind !== definition.value_type) {
      return {
        state: "error",
        value: null,
        trace: trace(
          "input",
          "error",
          "input_kind_mismatch",
          `Expected ${definition.value_type}, received ${parsed.data.kind}.`,
          { ref: inputRef, actual: parsed.data },
        ),
      };
    }
    return {
      state: "true",
      value: parsed.data,
      trace: trace(
        "input",
        "true",
        "input_ready",
        `Input is available as ${valueLabel(parsed.data)}.`,
        { ref: inputRef, actual: parsed.data },
      ),
    };
  }

  #normalizeSuppliedInput(supplied: Exclude<RuleInput, null>): {
    state: ConditionState;
    value: TypedValue | null;
    reason: string;
  } {
    if ("state" in supplied) {
      if (supplied.state === "value") {
        return { state: "true", value: supplied.value, reason: "Input value is available." };
      }
      return {
        state: supplied.state,
        value: null,
        reason:
          supplied.reason ??
          (supplied.state === "unavailable"
            ? "The caller marked the input unavailable."
            : "The caller marked the input not applicable."),
      };
    }
    return { state: "true", value: supplied, reason: "Input value is available." };
  }

  #evaluateConditionReference(
    conditionRef: RuleCatalogReference,
    inputs: ReadonlyMap<string, ResolvedInput>,
    effectiveOn: string,
  ): ConditionEvaluation {
    const definition = this.#indexes.conditions.get(identity(conditionRef));
    if (definition === undefined) {
      return {
        state: "error",
        trace: trace(
          "condition",
          "error",
          "condition_version_not_found",
          `Condition ${ruleInputIdentity(conditionRef)} does not exist.`,
          { ref: conditionRef },
        ),
      };
    }
    if (!isEffective(definition, effectiveOn)) {
      return {
        state: "error",
        trace: trace(
          "condition",
          "error",
          "condition_version_not_effective",
          `Condition version is not effective on ${effectiveOn}.`,
          { ref: conditionRef },
        ),
      };
    }
    const root = this.#evaluateCondition(definition.root, inputs, effectiveOn);
    return {
      state: root.state,
      trace: trace(
        "condition",
        root.state,
        "condition_evaluated",
        `Condition evaluated to ${root.state}.`,
        { ref: conditionRef, children: [root.trace] },
      ),
    };
  }

  #evaluateCondition(
    condition: LogicalCondition,
    inputs: ReadonlyMap<string, ResolvedInput>,
    effectiveOn: string,
  ): ConditionEvaluation {
    if (condition.kind === "all" || condition.kind === "any") {
      const children = condition.conditions.map((child) =>
        this.#evaluateCondition(child, inputs, effectiveOn),
      );
      const state = logicalState(
        condition.kind,
        children.map((child) => child.state),
      );
      return {
        state,
        trace: trace(
          condition.kind,
          state,
          condition.kind === "all" ? "logical_all" : "logical_any",
          `${condition.kind === "all" ? "All" : "Any"} evaluated to ${state}.`,
          { children: children.map((child) => child.trace) },
        ),
      };
    }
    if (condition.kind === "not") {
      const child = this.#evaluateCondition(condition.condition, inputs, effectiveOn);
      const state =
        child.state === "true" ? "false" : child.state === "false" ? "true" : child.state;
      return {
        state,
        trace: trace("not", state, "logical_not", `Not evaluated to ${state}.`, {
          children: [child.trace],
        }),
      };
    }
    if (condition.kind === "comparison") {
      return this.#evaluateInputComparison(
        "comparison",
        condition.input_ref,
        condition.operator,
        condition.value,
        inputs,
      );
    }
    if (condition.kind === "presence") {
      const input = inputs.get(identity(condition.input_ref));
      if (input === undefined) {
        return {
          state: "error",
          trace: trace(
            "presence",
            "error",
            "presence_input_not_declared",
            "Presence checks require a declared, resolved rule input.",
            { ref: condition.input_ref },
          ),
        };
      }
      const present = input.value !== null;
      const state = (condition.operator === "present" ? present : !present) ? "true" : "false";
      return {
        state,
        trace: trace(
          "presence",
          state,
          "presence_evaluated",
          `Input is ${present ? "present" : "absent"}; expected ${condition.operator}.`,
          { ref: condition.input_ref, ...(input.value === null ? {} : { actual: input.value }) },
        ),
      };
    }
    if (condition.kind === "threshold") {
      return this.#evaluateThreshold(condition.threshold_ref, inputs, effectiveOn);
    }
    return this.#evaluateDateComparison(
      condition.date_operation_ref,
      condition.operator,
      condition.value,
      inputs,
      effectiveOn,
    );
  }

  #evaluateInputComparison(
    kind: "comparison" | "date_operation",
    inputRef: RuleCatalogReference,
    operator: ComparisonOperator,
    expected: TypedValue,
    inputs: ReadonlyMap<string, ResolvedInput>,
  ): ConditionEvaluation {
    const input = inputs.get(identity(inputRef));
    if (input === undefined || input.value === null) {
      const state = input?.state ?? "error";
      return {
        state,
        trace: trace(
          kind,
          state,
          "comparison_input_unavailable",
          "Comparison input is not available.",
          { ref: inputRef, expected },
        ),
      };
    }
    const comparison = compareTypedValues(input.value, expected);
    if (!comparison.ok) {
      return {
        state: "error",
        trace: trace(kind, "error", "comparison_invalid", comparison.reason, {
          ref: inputRef,
          actual: input.value,
          expected,
        }),
      };
    }
    const matches = applyComparison(comparison.order, operator);
    const state = matches ? "true" : "false";
    return {
      state,
      trace: trace(
        kind,
        state,
        "comparison_evaluated",
        `${valueLabel(input.value)} ${operator} ${valueLabel(expected)} is ${String(matches)}.`,
        { ref: inputRef, actual: input.value, expected },
      ),
    };
  }

  #evaluateThreshold(
    thresholdRef: RuleCatalogReference,
    inputs: ReadonlyMap<string, ResolvedInput>,
    effectiveOn: string,
  ): ConditionEvaluation {
    const threshold = this.#indexes.thresholds.get(identity(thresholdRef));
    if (threshold === undefined || !isEffective(threshold, effectiveOn)) {
      return {
        state: "error",
        trace: trace(
          "threshold",
          "error",
          threshold === undefined
            ? "threshold_version_not_found"
            : "threshold_version_not_effective",
          threshold === undefined
            ? `Threshold ${ruleInputIdentity(thresholdRef)} does not exist.`
            : `Threshold version is not effective on ${effectiveOn}.`,
          { ref: thresholdRef },
        ),
      };
    }
    const input = inputs.get(identity(threshold.input_ref));
    if (input === undefined || input.value === null) {
      const state = input?.state ?? "error";
      return {
        state,
        trace: trace(
          "threshold",
          state,
          "threshold_input_unavailable",
          "Threshold input is not available.",
          { ref: thresholdRef },
        ),
      };
    }

    const test = threshold.test;
    if (test.kind === "single") {
      const expected = thresholdValueToTyped(test.value);
      const comparison = compareTypedValues(input.value, expected);
      if (!comparison.ok) {
        return {
          state: "error",
          trace: trace("threshold", "error", "threshold_comparison_invalid", comparison.reason, {
            ref: thresholdRef,
            actual: input.value,
            expected,
          }),
        };
      }
      const matches = applyComparison(comparison.order, test.operator);
      return {
        state: matches ? "true" : "false",
        trace: trace(
          "threshold",
          matches ? "true" : "false",
          "threshold_evaluated",
          `${valueLabel(input.value)} ${test.operator} ${valueLabel(expected)} is ${String(matches)}.`,
          { ref: thresholdRef, actual: input.value, expected },
        ),
      };
    }

    const lower = thresholdValueToTyped(test.lower);
    const upper = thresholdValueToTyped(test.upper);
    const lowerComparison = compareTypedValues(input.value, lower);
    const upperComparison = compareTypedValues(input.value, upper);
    if (!lowerComparison.ok || !upperComparison.ok) {
      return {
        state: "error",
        trace: trace(
          "threshold",
          "error",
          "threshold_comparison_invalid",
          !lowerComparison.ok
            ? lowerComparison.reason
            : !upperComparison.ok
              ? upperComparison.reason
              : "invalid range",
          { ref: thresholdRef, actual: input.value },
        ),
      };
    }
    const matches =
      test.operator === "between_inclusive"
        ? lowerComparison.order >= 0 && upperComparison.order <= 0
        : test.operator === "between_exclusive"
          ? lowerComparison.order > 0 && upperComparison.order < 0
          : lowerComparison.order < 0 || upperComparison.order > 0;
    return {
      state: matches ? "true" : "false",
      trace: trace(
        "threshold",
        matches ? "true" : "false",
        "threshold_range_evaluated",
        `${valueLabel(input.value)} ${test.operator} ${valueLabel(lower)} and ${valueLabel(upper)} is ${String(matches)}.`,
        { ref: thresholdRef, actual: input.value, children: [] },
      ),
    };
  }

  #evaluateDateComparison(
    operationRef: RuleCatalogReference,
    operator: ComparisonOperator,
    expected: TypedValue,
    inputs: ReadonlyMap<string, ResolvedInput>,
    effectiveOn: string,
  ): ConditionEvaluation {
    const definition = this.#indexes.dateOperations.get(identity(operationRef));
    if (definition === undefined || !isEffective(definition, effectiveOn)) {
      return {
        state: "error",
        trace: trace(
          "date_operation",
          "error",
          definition === undefined
            ? "date_operation_version_not_found"
            : "date_operation_version_not_effective",
          definition === undefined
            ? `Date operation ${ruleInputIdentity(operationRef)} does not exist.`
            : `Date operation version is not effective on ${effectiveOn}.`,
          { ref: operationRef, expected },
        ),
      };
    }

    let missing: ResolvedInput | undefined;
    const operationResult = executeDateOperation(definition.operation, (inputRef) => {
      const input = inputs.get(identity(inputRef));
      if (input === undefined || input.value === null) {
        missing = input;
        return { kind: "absence", value: "none" };
      }
      return input.value;
    });
    if (missing !== undefined) {
      return {
        state: missing.state,
        trace: trace(
          "date_operation",
          missing.state,
          "date_operation_input_unavailable",
          "Date operation input is not available.",
          { ref: operationRef, expected },
        ),
      };
    }
    if (!operationResult.ok) {
      return {
        state: "error",
        trace: trace("date_operation", "error", "date_operation_failed", operationResult.reason, {
          ref: operationRef,
          expected,
        }),
      };
    }
    const comparison = compareTypedValues(operationResult.value, expected);
    if (!comparison.ok) {
      return {
        state: "error",
        trace: trace("date_operation", "error", "date_comparison_invalid", comparison.reason, {
          ref: operationRef,
          actual: operationResult.value,
          expected,
        }),
      };
    }
    const matches = applyComparison(comparison.order, operator);
    return {
      state: matches ? "true" : "false",
      trace: trace(
        "date_operation",
        matches ? "true" : "false",
        "date_operation_evaluated",
        `${valueLabel(operationResult.value)} ${operator} ${valueLabel(expected)} is ${String(matches)}.`,
        { ref: operationRef, actual: operationResult.value, expected },
      ),
    };
  }

  #evaluateExceptions(
    rule: BusinessRuleDefinition,
    inputs: ReadonlyMap<string, ResolvedInput>,
    effectiveOn: string,
  ): {
    applied: RuleExceptionDefinition | null;
    blockedState: ConditionState | null;
    trace: ExplanationTrace;
  } {
    const references = [...rule.exception_refs].sort((left, right) => {
      const leftDefinition = this.#indexes.exceptions.get(identity(left));
      const rightDefinition = this.#indexes.exceptions.get(identity(right));
      const priority = (rightDefinition?.priority ?? -1) - (leftDefinition?.priority ?? -1);
      return priority !== 0
        ? priority
        : ruleInputIdentity(left).localeCompare(ruleInputIdentity(right));
    });
    const children: ExplanationTrace[] = [];
    for (const exceptionRef of references) {
      const definition = this.#indexes.exceptions.get(identity(exceptionRef));
      if (definition === undefined || !isEffective(definition, effectiveOn)) {
        const child = trace(
          "exception",
          "error",
          definition === undefined
            ? "exception_version_not_found"
            : "exception_version_not_effective",
          definition === undefined
            ? `Exception ${ruleInputIdentity(exceptionRef)} does not exist.`
            : `Exception version is not effective on ${effectiveOn}.`,
          { ref: exceptionRef },
        );
        children.push(child);
        return {
          applied: null,
          blockedState: "error",
          trace: trace(
            "exceptions",
            "error",
            "exception_evaluation_blocked",
            "Exception evaluation stopped before a deterministic resolution was available.",
            { children },
          ),
        };
      }
      const condition = this.#evaluateConditionReference(
        definition.condition_ref,
        inputs,
        effectiveOn,
      );
      const child = trace(
        "exception",
        condition.state,
        condition.state === "true" ? "exception_applied" : "exception_not_applied",
        `Priority ${definition.priority} exception evaluated to ${condition.state}.`,
        { ref: exceptionRef, children: [condition.trace] },
      );
      children.push(child);
      if (condition.state === "true") {
        return {
          applied: definition,
          blockedState: null,
          trace: trace(
            "exceptions",
            "true",
            "exception_selected",
            "The first matching exception in deterministic priority order was selected.",
            { children },
          ),
        };
      }
      if (condition.state !== "false" && condition.state !== "not_applicable") {
        return {
          applied: null,
          blockedState: condition.state,
          trace: trace(
            "exceptions",
            condition.state,
            "exception_evaluation_blocked",
            "Exception evaluation stopped before a deterministic resolution was available.",
            { children },
          ),
        };
      }
    }
    return {
      applied: null,
      blockedState: null,
      trace: trace(
        "exceptions",
        "false",
        "no_exception_applied",
        "No cataloged exception matched.",
        { children },
      ),
    };
  }
}

export function createRuleEngine(catalog: unknown): RuleEngine {
  return new RuleEngine(catalog);
}

export function evaluateRule(
  catalog: unknown,
  request: RuleEvaluationRequest,
): RuleEvaluationResult {
  return new RuleEngine(catalog).evaluateRule(request);
}
