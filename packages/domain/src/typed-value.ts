import {
  type FactAssertion,
  FactAssertionSchema,
  type FactDefinition,
  FactDefinitionSchema,
  type TypedValue,
} from "@vera/contracts";
import { createSemanticFactKey } from "./semantic-key.js";

export class DomainValidationError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("; "));
    this.name = "DomainValidationError";
    this.issues = issues;
  }
}

function valueUnit(value: TypedValue): string | null {
  if (value.kind === "decimal" || value.kind === "integer") return value.unit;
  return null;
}

function valueCurrency(value: TypedValue): string | null {
  return value.kind === "decimal" ? value.currency : null;
}

function validateBehavior(
  label: "unit" | "currency",
  behavior: "required" | "optional" | "forbidden",
  value: string | null,
  issues: string[],
): void {
  if (behavior === "required" && value === null) issues.push(`${label} is required`);
  if (behavior === "forbidden" && value !== null) issues.push(`${label} is forbidden`);
}

export function validateAssertionAgainstDefinition(
  assertionInput: FactAssertion,
  definitionInput: FactDefinition,
): Readonly<FactAssertion> {
  const assertion = FactAssertionSchema.parse(assertionInput);
  const definition = FactDefinitionSchema.parse(definitionInput);
  const issues: string[] = [];

  if (assertion.context.predicate_key !== definition.predicate_key) {
    issues.push("predicate does not match definition");
  }
  if (assertion.context.fact_definition_version !== definition.version) {
    issues.push("fact definition version does not match");
  }
  if (assertion.context.entity_type !== definition.entity_type) {
    issues.push("entity type does not match definition");
  }
  if (assertion.context.scenario !== definition.scenario) {
    issues.push("scenario does not match definition");
  }
  if (assertion.context.grain !== definition.grain) {
    issues.push("grain does not match definition");
  }
  if (assertion.context.metric_definition_version !== definition.metric_definition_version) {
    issues.push("metric definition version does not match");
  }
  if (assertion.context.period.kind !== definition.period_behavior) {
    issues.push("period behavior does not match definition");
  }
  if (assertion.value.kind !== definition.value_type) {
    issues.push("typed value does not match definition value type");
  }

  const actualDimensions = Object.keys(assertion.context.dimensions).sort();
  const expectedDimensions = [...definition.dimension_keys].sort();
  if (actualDimensions.join("\u0000") !== expectedDimensions.join("\u0000")) {
    issues.push("dimension set does not match definition");
  }

  validateBehavior("unit", definition.unit_behavior, valueUnit(assertion.value), issues);
  validateBehavior(
    "currency",
    definition.currency_behavior,
    valueCurrency(assertion.value),
    issues,
  );

  if (assertion.context.unit !== valueUnit(assertion.value)) {
    issues.push("semantic unit does not match typed value unit");
  }
  if (assertion.context.currency !== valueCurrency(assertion.value)) {
    issues.push("semantic currency does not match typed value currency");
  }
  if (assertion.semantic_key !== createSemanticFactKey(assertion.context)) {
    issues.push("semantic key does not match canonical context");
  }
  if (issues.length > 0) throw new DomainValidationError(issues);

  return deepFreeze(assertion);
}

export function deepFreeze<T>(value: T): Readonly<T> {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const member of Object.values(value)) deepFreeze(member);
    Object.freeze(value);
  }
  return value;
}
