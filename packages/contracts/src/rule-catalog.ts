import { z } from "zod";
import {
  InstantSchema,
  LocalDateSchema,
  NonEmptyKeySchema,
  SecurityLabelsSchema,
  VersionSchema,
} from "./common.js";
import { FactValueTypeSchema, TypedValueSchema } from "./fact.js";
import { withOpenApiRecursionRef } from "./openapi-recursion.js";

const RuleLabelSchema = z.string().trim().min(1).max(160);
const RuleDescriptionSchema = z.string().trim().min(1).max(2_000);
const RuleActorKeySchema = z.string().trim().min(1).max(256);

/** Every rule-catalog edge identifies one immutable definition version. */
export const RuleCatalogReferenceSchema = z
  .object({
    key: NonEmptyKeySchema,
    version: VersionSchema,
  })
  .strict();

/** Effective-time metadata shared by every versioned rule-catalog definition. */
export const RuleVersionMetadataSchema = z
  .object({
    version: VersionSchema,
    effective_from: LocalDateSchema,
    effective_to: LocalDateSchema.nullable(),
    supersedes_version: VersionSchema.nullable(),
  })
  .strict()
  .superRefine((metadata, context) => {
    if (metadata.effective_to !== null && metadata.effective_to < metadata.effective_from) {
      context.addIssue({
        code: "custom",
        message: "effective_to must not precede effective_from",
        path: ["effective_to"],
      });
    }
    if (metadata.supersedes_version === metadata.version) {
      context.addIssue({
        code: "custom",
        message: "a definition cannot supersede its own version",
        path: ["supersedes_version"],
      });
    }
  });

const VersionedDefinitionShape = {
  metadata: RuleVersionMetadataSchema,
  label: RuleLabelSchema,
  description: RuleDescriptionSchema,
};

/** A governed semantic value that a rule must receive before it can be evaluated. */
export const RequiredRuleInputDefinitionSchema = z
  .object({
    required_input_key: NonEmptyKeySchema,
    ...VersionedDefinitionShape,
    semantic_kind: z.enum(["field", "fact", "dimension", "measure", "metric"]),
    semantic_ref: RuleCatalogReferenceSchema,
    value_type: FactValueTypeSchema.exclude(["absence"]),
    missing_behavior: z.enum(["unavailable", "not_applicable", "error"]),
  })
  .strict();

const DecimalThresholdValueSchema = z
  .object({
    kind: z.literal("decimal"),
    value: z.string().regex(/^-?(?:0|[1-9]\d{0,37})(?:\.\d{1,18})?$/u),
    unit: z.string().trim().min(1).max(64).nullable(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/u)
      .nullable(),
  })
  .strict();
const IntegerThresholdValueSchema = z
  .object({
    kind: z.literal("integer"),
    value: z.string().regex(/^-?(?:0|[1-9]\d*)$/u),
    unit: z.string().trim().min(1).max(64).nullable(),
  })
  .strict();
export const ThresholdValueSchema = z.discriminatedUnion("kind", [
  DecimalThresholdValueSchema,
  IntegerThresholdValueSchema,
]);

function compareNumericStrings(left: string, right: string): number {
  const leftFractionLength = left.split(".")[1]?.length ?? 0;
  const rightFractionLength = right.split(".")[1]?.length ?? 0;
  const scale = Math.max(leftFractionLength, rightFractionLength);
  const scaleValue = (value: string): bigint => {
    const negative = value.startsWith("-");
    const [whole = "0", fraction = ""] = (negative ? value.slice(1) : value).split(".");
    const magnitude = BigInt(`${whole}${fraction.padEnd(scale, "0")}`);
    return negative ? -magnitude : magnitude;
  };
  const leftValue = scaleValue(left);
  const rightValue = scaleValue(right);
  return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
}

const SingleThresholdSchema = z
  .object({
    kind: z.literal("single"),
    operator: z.enum(["greater_than", "greater_than_or_equal", "less_than", "less_than_or_equal"]),
    value: ThresholdValueSchema,
  })
  .strict();
const RangeThresholdSchema = z
  .object({
    kind: z.literal("range"),
    operator: z.enum(["between_inclusive", "between_exclusive", "outside"]),
    lower: ThresholdValueSchema,
    upper: ThresholdValueSchema,
  })
  .strict()
  .superRefine((range, context) => {
    if (range.lower.kind !== range.upper.kind) {
      context.addIssue({
        code: "custom",
        message: "threshold range bounds must use the same numeric kind",
        path: ["upper", "kind"],
      });
      return;
    }
    if (
      range.lower.unit !== range.upper.unit ||
      (range.lower.kind === "decimal" &&
        range.upper.kind === "decimal" &&
        range.lower.currency !== range.upper.currency)
    ) {
      context.addIssue({
        code: "custom",
        message: "threshold range bounds must use the same unit and currency",
        path: ["upper"],
      });
    }
    if (compareNumericStrings(range.lower.value, range.upper.value) >= 0) {
      context.addIssue({
        code: "custom",
        message: "threshold lower bound must be less than its upper bound",
        path: ["upper", "value"],
      });
    }
  });

/** A named numeric boundary; the input and boundary are both typed and version-pinned. */
export const ThresholdDefinitionSchema = z
  .object({
    threshold_key: NonEmptyKeySchema,
    ...VersionedDefinitionShape,
    input_ref: RuleCatalogReferenceSchema,
    test: z.discriminatedUnion("kind", [SingleThresholdSchema, RangeThresholdSchema]),
  })
  .strict();

const DateInputRefSchema = RuleCatalogReferenceSchema;

/** Declarative calendar operations supported by rule conditions. */
export const DateOperationDefinitionSchema = z
  .object({
    date_operation_key: NonEmptyKeySchema,
    ...VersionedDefinitionShape,
    operation: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("offset"),
          input_ref: DateInputRefSchema,
          direction: z.enum(["add", "subtract"]),
          amount: z.number().int().positive().max(100_000),
          unit: z.enum(["day", "week", "month", "year"]),
        })
        .strict(),
      z
        .object({
          kind: z.literal("difference"),
          from_input_ref: DateInputRefSchema,
          to_input_ref: DateInputRefSchema,
          unit: z.enum(["day", "week", "month", "year"]),
          rounding: z.enum(["floor", "ceiling", "nearest", "exact"]),
        })
        .strict(),
      z
        .object({
          kind: z.literal("boundary"),
          input_ref: DateInputRefSchema,
          boundary: z.enum([
            "start_of_month",
            "end_of_month",
            "start_of_quarter",
            "end_of_quarter",
            "start_of_year",
            "end_of_year",
          ]),
        })
        .strict(),
    ]),
  })
  .strict();

export type LogicalCondition =
  | { kind: "all"; conditions: LogicalCondition[] }
  | { kind: "any"; conditions: LogicalCondition[] }
  | { kind: "not"; condition: LogicalCondition }
  | {
      kind: "comparison";
      input_ref: z.infer<typeof RuleCatalogReferenceSchema>;
      operator:
        | "equal"
        | "not_equal"
        | "greater_than"
        | "greater_than_or_equal"
        | "less_than"
        | "less_than_or_equal";
      value: z.infer<typeof TypedValueSchema>;
    }
  | {
      kind: "presence";
      input_ref: z.infer<typeof RuleCatalogReferenceSchema>;
      operator: "present" | "absent";
    }
  | { kind: "threshold"; threshold_ref: z.infer<typeof RuleCatalogReferenceSchema> }
  | {
      kind: "date_operation";
      date_operation_ref: z.infer<typeof RuleCatalogReferenceSchema>;
      operator:
        | "equal"
        | "not_equal"
        | "greater_than"
        | "greater_than_or_equal"
        | "less_than"
        | "less_than_or_equal";
      value: z.infer<typeof TypedValueSchema>;
    };

/** A bounded recursive boolean tree with no executable expression strings. */
export const LogicalConditionSchema: z.ZodType<LogicalCondition> = withOpenApiRecursionRef(
  z.lazy(() =>
    z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("all"),
          conditions: z.array(LogicalConditionSchema).min(1).max(32),
        })
        .strict(),
      z
        .object({
          kind: z.literal("any"),
          conditions: z.array(LogicalConditionSchema).min(1).max(32),
        })
        .strict(),
      z.object({ kind: z.literal("not"), condition: LogicalConditionSchema }).strict(),
      z
        .object({
          kind: z.literal("comparison"),
          input_ref: RuleCatalogReferenceSchema,
          operator: z.enum([
            "equal",
            "not_equal",
            "greater_than",
            "greater_than_or_equal",
            "less_than",
            "less_than_or_equal",
          ]),
          value: TypedValueSchema,
        })
        .strict(),
      z
        .object({
          kind: z.literal("presence"),
          input_ref: RuleCatalogReferenceSchema,
          operator: z.enum(["present", "absent"]),
        })
        .strict(),
      z
        .object({
          kind: z.literal("threshold"),
          threshold_ref: RuleCatalogReferenceSchema,
        })
        .strict(),
      z
        .object({
          kind: z.literal("date_operation"),
          date_operation_ref: RuleCatalogReferenceSchema,
          operator: z.enum([
            "equal",
            "not_equal",
            "greater_than",
            "greater_than_or_equal",
            "less_than",
            "less_than_or_equal",
          ]),
          value: TypedValueSchema,
        })
        .strict(),
    ]),
  ),
  "LogicalCondition",
);

/** A reusable, versioned logical condition. */
export const LogicalConditionDefinitionSchema = z
  .object({
    condition_key: NonEmptyKeySchema,
    ...VersionedDefinitionShape,
    root: LogicalConditionSchema,
  })
  .strict();

/** A human-auditable source supporting a rule or one of its exceptions. */
export const RuleCitationDefinitionSchema = z
  .object({
    citation_key: NonEmptyKeySchema,
    ...VersionedDefinitionShape,
    source_kind: z.enum(["contract", "regulation", "policy", "source_record", "methodology"]),
    source_uri: z.string().trim().min(1).max(2_048).nullable(),
    locator: z
      .object({
        kind: z.enum(["page", "section", "clause", "cell", "record", "uri_fragment"]),
        value: z.string().trim().min(1).max(512),
      })
      .strict(),
    excerpt: z.string().trim().min(1).max(4_000).nullable(),
  })
  .strict();

/** Stable teams and roles accountable for a rule; personal contact details stay elsewhere. */
export const RuleOwnershipDefinitionSchema = z
  .object({
    ownership_key: NonEmptyKeySchema,
    ...VersionedDefinitionShape,
    business_owner_keys: z.array(NonEmptyKeySchema).min(1).max(16),
    data_steward_keys: z.array(NonEmptyKeySchema).min(1).max(16),
    technical_owner_keys: z.array(NonEmptyKeySchema).max(16),
    approver_keys: z.array(NonEmptyKeySchema).min(1).max(16),
    security_labels: SecurityLabelsSchema,
  })
  .strict()
  .superRefine((ownership, context) => {
    for (const key of [
      "business_owner_keys",
      "data_steward_keys",
      "technical_owner_keys",
      "approver_keys",
    ] as const) {
      if (new Set(ownership[key]).size !== ownership[key].length) {
        context.addIssue({ code: "custom", message: `${key} must be unique`, path: [key] });
      }
    }
  });

const PendingApprovalFields = {
  decision_by: z.null(),
  decision_at: z.null(),
  decision_note: z.null(),
};

/** Approval is structurally complete for each workflow state, avoiding ambiguous partial records. */
export const RuleApprovalStateSchema = z.discriminatedUnion("state", [
  z
    .object({
      state: z.literal("draft"),
      submitted_by: z.null(),
      submitted_at: z.null(),
      ...PendingApprovalFields,
    })
    .strict(),
  z
    .object({
      state: z.literal("in_review"),
      submitted_by: RuleActorKeySchema,
      submitted_at: InstantSchema,
      ...PendingApprovalFields,
    })
    .strict(),
  z
    .object({
      state: z.enum(["approved", "rejected"]),
      submitted_by: RuleActorKeySchema,
      submitted_at: InstantSchema,
      decision_by: RuleActorKeySchema,
      decision_at: InstantSchema,
      decision_note: z.string().trim().min(1).max(2_000),
    })
    .strict()
    .superRefine((approval, context) => {
      if (Date.parse(approval.decision_at) < Date.parse(approval.submitted_at)) {
        context.addIssue({
          code: "custom",
          message: "decision_at must not precede submitted_at",
          path: ["decision_at"],
        });
      }
    }),
]);

export const RuleOutcomeSchema = z
  .object({
    outcome_key: NonEmptyKeySchema,
    label: RuleLabelSchema,
    severity: z.enum(["informational", "warning", "critical"]),
  })
  .strict();

/** A versioned exception can suppress a rule or replace its outcome, but never run code. */
export const RuleExceptionDefinitionSchema = z
  .object({
    exception_key: NonEmptyKeySchema,
    ...VersionedDefinitionShape,
    priority: z.number().int().min(0).max(10_000),
    condition_ref: RuleCatalogReferenceSchema,
    resolution: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("exclude") }).strict(),
      z.object({ kind: z.literal("override"), outcome: RuleOutcomeSchema }).strict(),
    ]),
    citation_refs: z.array(RuleCatalogReferenceSchema).min(1).max(32),
  })
  .strict();

/** One approved business decision, fully pinned to its inputs, logic, governance, and evidence. */
export const BusinessRuleDefinitionSchema = z
  .object({
    rule_key: NonEmptyKeySchema,
    ...VersionedDefinitionShape,
    condition_ref: RuleCatalogReferenceSchema,
    required_input_refs: z.array(RuleCatalogReferenceSchema).min(1).max(128),
    exception_refs: z.array(RuleCatalogReferenceSchema).max(64),
    citation_refs: z.array(RuleCatalogReferenceSchema).min(1).max(64),
    ownership_ref: RuleCatalogReferenceSchema,
    approval: RuleApprovalStateSchema,
    outcome: RuleOutcomeSchema,
    security_labels: SecurityLabelsSchema,
  })
  .strict();

type VersionedItem = { metadata: { version: string; supersedes_version: string | null } };
type Reference = z.infer<typeof RuleCatalogReferenceSchema>;

function referenceIdentity(reference: Reference): string {
  return `${reference.key}\u0000${reference.version}`;
}

function definitionIdentity(key: string, item: VersionedItem): string {
  return `${key}\u0000${item.metadata.version}`;
}

function reportDuplicateIdentities<T extends VersionedItem>(
  values: readonly T[],
  keyOf: (value: T) => string,
  path: string,
  context: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  values.forEach((value, index) => {
    const identity = definitionIdentity(keyOf(value), value);
    if (seen.has(identity)) {
      context.addIssue({
        code: "custom",
        message: `${path} key and version pairs must be unique`,
        path: [path, index],
      });
    }
    seen.add(identity);
  });
}

function reportDuplicateReferences(
  references: readonly Reference[],
  path: (string | number)[],
  context: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  references.forEach((reference, index) => {
    const identity = referenceIdentity(reference);
    if (seen.has(identity)) {
      context.addIssue({
        code: "custom",
        message: "references must be unique",
        path: [...path, index],
      });
    }
    seen.add(identity);
  });
}

function visitCondition(
  condition: LogicalCondition,
  visitor: (condition: LogicalCondition) => void,
): void {
  visitor(condition);
  if (condition.kind === "all" || condition.kind === "any") {
    condition.conditions.forEach((child) => {
      visitCondition(child, visitor);
    });
  } else if (condition.kind === "not") {
    visitCondition(condition.condition, visitor);
  }
}

/** Version 1 of the declarative business-rule catalog. */
export const RuleCatalogV1Schema = z
  .object({
    schema_version: z.literal("1.0"),
    catalog_key: NonEmptyKeySchema,
    catalog_version: VersionSchema,
    published_at: InstantSchema,
    security_labels: SecurityLabelsSchema,
    required_inputs: z.array(RequiredRuleInputDefinitionSchema).min(1).max(10_000),
    thresholds: z.array(ThresholdDefinitionSchema).max(10_000),
    date_operations: z.array(DateOperationDefinitionSchema).max(10_000),
    conditions: z.array(LogicalConditionDefinitionSchema).min(1).max(10_000),
    citations: z.array(RuleCitationDefinitionSchema).min(1).max(10_000),
    ownerships: z.array(RuleOwnershipDefinitionSchema).min(1).max(1_000),
    exceptions: z.array(RuleExceptionDefinitionSchema).max(10_000),
    rules: z.array(BusinessRuleDefinitionSchema).min(1).max(10_000),
  })
  .strict()
  .superRefine((catalog, context) => {
    const collections = {
      required_inputs: new Map(
        catalog.required_inputs.map((item) => [
          definitionIdentity(item.required_input_key, item),
          item,
        ]),
      ),
      thresholds: new Map(
        catalog.thresholds.map((item) => [definitionIdentity(item.threshold_key, item), item]),
      ),
      date_operations: new Map(
        catalog.date_operations.map((item) => [
          definitionIdentity(item.date_operation_key, item),
          item,
        ]),
      ),
      conditions: new Map(
        catalog.conditions.map((item) => [definitionIdentity(item.condition_key, item), item]),
      ),
      citations: new Map(
        catalog.citations.map((item) => [definitionIdentity(item.citation_key, item), item]),
      ),
      ownerships: new Map(
        catalog.ownerships.map((item) => [definitionIdentity(item.ownership_key, item), item]),
      ),
      exceptions: new Map(
        catalog.exceptions.map((item) => [definitionIdentity(item.exception_key, item), item]),
      ),
      rules: new Map(catalog.rules.map((item) => [definitionIdentity(item.rule_key, item), item])),
    };

    reportDuplicateIdentities(
      catalog.required_inputs,
      (item) => item.required_input_key,
      "required_inputs",
      context,
    );
    reportDuplicateIdentities(
      catalog.thresholds,
      (item) => item.threshold_key,
      "thresholds",
      context,
    );
    reportDuplicateIdentities(
      catalog.date_operations,
      (item) => item.date_operation_key,
      "date_operations",
      context,
    );
    reportDuplicateIdentities(
      catalog.conditions,
      (item) => item.condition_key,
      "conditions",
      context,
    );
    reportDuplicateIdentities(catalog.citations, (item) => item.citation_key, "citations", context);
    reportDuplicateIdentities(
      catalog.ownerships,
      (item) => item.ownership_key,
      "ownerships",
      context,
    );
    reportDuplicateIdentities(
      catalog.exceptions,
      (item) => item.exception_key,
      "exceptions",
      context,
    );
    reportDuplicateIdentities(catalog.rules, (item) => item.rule_key, "rules", context);

    const requireReference = (
      collection: Map<string, unknown>,
      reference: Reference,
      path: (string | number)[],
      label: string,
    ): void => {
      if (!collection.has(referenceIdentity(reference))) {
        context.addIssue({
          code: "custom",
          message: `${label} must reference an exact catalog definition version`,
          path,
        });
      }
    };

    const validateSupersedes = (
      collection: Map<string, unknown>,
      key: string,
      item: VersionedItem,
      path: (string | number)[],
    ): void => {
      const supersedes = item.metadata.supersedes_version;
      if (supersedes !== null && !collection.has(referenceIdentity({ key, version: supersedes }))) {
        context.addIssue({
          code: "custom",
          message: "supersedes_version must reference an included version of the same definition",
          path: [...path, "metadata", "supersedes_version"],
        });
      }
    };

    catalog.required_inputs.forEach((input, index) => {
      validateSupersedes(collections.required_inputs, input.required_input_key, input, [
        "required_inputs",
        index,
      ]);
    });

    catalog.thresholds.forEach((threshold, index) => {
      validateSupersedes(collections.thresholds, threshold.threshold_key, threshold, [
        "thresholds",
        index,
      ]);
      requireReference(
        collections.required_inputs,
        threshold.input_ref,
        ["thresholds", index, "input_ref"],
        "threshold input",
      );
      const input = collections.required_inputs.get(referenceIdentity(threshold.input_ref));
      if (input !== undefined && !["decimal", "integer"].includes(input.value_type)) {
        context.addIssue({
          code: "custom",
          message: "threshold inputs must be decimal or integer",
          path: ["thresholds", index, "input_ref"],
        });
      }
      const valueKind =
        threshold.test.kind === "single" ? threshold.test.value.kind : threshold.test.lower.kind;
      if (input !== undefined && input.value_type !== valueKind) {
        context.addIssue({
          code: "custom",
          message: "threshold value kind must match its input value type",
          path: ["thresholds", index, "test"],
        });
      }
    });

    catalog.date_operations.forEach((dateOperation, index) => {
      validateSupersedes(
        collections.date_operations,
        dateOperation.date_operation_key,
        dateOperation,
        ["date_operations", index],
      );
      const references =
        dateOperation.operation.kind === "difference"
          ? [dateOperation.operation.from_input_ref, dateOperation.operation.to_input_ref]
          : [dateOperation.operation.input_ref];
      const inputs = references.map((reference, referenceIndex) => {
        requireReference(
          collections.required_inputs,
          reference,
          ["date_operations", index, "operation", "input_ref", referenceIndex],
          "date operation input",
        );
        const input = collections.required_inputs.get(referenceIdentity(reference));
        if (input !== undefined && !["date", "instant"].includes(input.value_type)) {
          context.addIssue({
            code: "custom",
            message: "date operations require date or instant inputs",
            path: ["date_operations", index, "operation"],
          });
        }
        return input;
      });
      if (
        dateOperation.operation.kind === "difference" &&
        inputs[0] !== undefined &&
        inputs[1] !== undefined &&
        inputs[0].value_type !== inputs[1].value_type
      ) {
        context.addIssue({
          code: "custom",
          message: "date difference inputs must use the same value type",
          path: ["date_operations", index, "operation"],
        });
      }
      if (dateOperation.operation.kind === "boundary" && inputs[0]?.value_type === "instant") {
        context.addIssue({
          code: "custom",
          message: "calendar boundary operations require a local date input",
          path: ["date_operations", index, "operation"],
        });
      }
    });

    catalog.conditions.forEach((definition, index) => {
      validateSupersedes(collections.conditions, definition.condition_key, definition, [
        "conditions",
        index,
      ]);
      visitCondition(definition.root, (condition) => {
        if (condition.kind === "comparison" || condition.kind === "presence") {
          requireReference(
            collections.required_inputs,
            condition.input_ref,
            ["conditions", index, "root", "input_ref"],
            "condition input",
          );
          if (condition.kind === "comparison") {
            const input = collections.required_inputs.get(referenceIdentity(condition.input_ref));
            if (input !== undefined && input.value_type !== condition.value.kind) {
              context.addIssue({
                code: "custom",
                message: "comparison value kind must match its input value type",
                path: ["conditions", index, "root", "value"],
              });
            }
          }
        } else if (condition.kind === "threshold") {
          requireReference(
            collections.thresholds,
            condition.threshold_ref,
            ["conditions", index, "root", "threshold_ref"],
            "condition threshold",
          );
        } else if (condition.kind === "date_operation") {
          requireReference(
            collections.date_operations,
            condition.date_operation_ref,
            ["conditions", index, "root", "date_operation_ref"],
            "condition date operation",
          );
          const operation = collections.date_operations.get(
            referenceIdentity(condition.date_operation_ref),
          );
          const operationInput =
            operation !== undefined && operation.operation.kind !== "difference"
              ? collections.required_inputs.get(referenceIdentity(operation.operation.input_ref))
              : undefined;
          const expectedKind =
            operation?.operation.kind === "difference"
              ? "integer"
              : operation?.operation.kind === "boundary"
                ? "date"
                : operationInput?.value_type;
          if (expectedKind !== undefined && condition.value.kind !== expectedKind) {
            context.addIssue({
              code: "custom",
              message: "date operation comparison value must match the operation output",
              path: ["conditions", index, "root", "value"],
            });
          }
        }
      });
    });

    catalog.citations.forEach((citation, index) => {
      validateSupersedes(collections.citations, citation.citation_key, citation, [
        "citations",
        index,
      ]);
    });
    catalog.ownerships.forEach((ownership, index) => {
      validateSupersedes(collections.ownerships, ownership.ownership_key, ownership, [
        "ownerships",
        index,
      ]);
    });

    catalog.exceptions.forEach((exception, index) => {
      validateSupersedes(collections.exceptions, exception.exception_key, exception, [
        "exceptions",
        index,
      ]);
      requireReference(
        collections.conditions,
        exception.condition_ref,
        ["exceptions", index, "condition_ref"],
        "exception condition",
      );
      reportDuplicateReferences(
        exception.citation_refs,
        ["exceptions", index, "citation_refs"],
        context,
      );
      exception.citation_refs.forEach((reference, referenceIndex) => {
        requireReference(
          collections.citations,
          reference,
          ["exceptions", index, "citation_refs", referenceIndex],
          "exception citation",
        );
      });
    });

    const collectConditionInputs = (
      conditionRef: Reference,
      inputIdentities: Set<string>,
    ): void => {
      const definition = collections.conditions.get(referenceIdentity(conditionRef));
      if (definition === undefined) return;
      visitCondition(definition.root, (condition) => {
        if (condition.kind === "comparison" || condition.kind === "presence") {
          inputIdentities.add(referenceIdentity(condition.input_ref));
        } else if (condition.kind === "threshold") {
          const threshold = collections.thresholds.get(referenceIdentity(condition.threshold_ref));
          if (threshold !== undefined) inputIdentities.add(referenceIdentity(threshold.input_ref));
        } else if (condition.kind === "date_operation") {
          const operation = collections.date_operations.get(
            referenceIdentity(condition.date_operation_ref),
          );
          if (operation?.operation.kind === "difference") {
            inputIdentities.add(referenceIdentity(operation.operation.from_input_ref));
            inputIdentities.add(referenceIdentity(operation.operation.to_input_ref));
          } else if (operation !== undefined) {
            inputIdentities.add(referenceIdentity(operation.operation.input_ref));
          }
        }
      });
    };

    catalog.rules.forEach((rule, index) => {
      validateSupersedes(collections.rules, rule.rule_key, rule, ["rules", index]);
      requireReference(
        collections.conditions,
        rule.condition_ref,
        ["rules", index, "condition_ref"],
        "rule condition",
      );
      requireReference(
        collections.ownerships,
        rule.ownership_ref,
        ["rules", index, "ownership_ref"],
        "rule ownership",
      );
      const ownership = collections.ownerships.get(referenceIdentity(rule.ownership_ref));
      if (
        ownership !== undefined &&
        (rule.approval.state === "approved" || rule.approval.state === "rejected") &&
        !ownership.approver_keys.includes(rule.approval.decision_by)
      ) {
        context.addIssue({
          code: "custom",
          message: "approval decision_by must be listed by the referenced ownership",
          path: ["rules", index, "approval", "decision_by"],
        });
      }
      reportDuplicateReferences(
        rule.required_input_refs,
        ["rules", index, "required_input_refs"],
        context,
      );
      reportDuplicateReferences(rule.exception_refs, ["rules", index, "exception_refs"], context);
      reportDuplicateReferences(rule.citation_refs, ["rules", index, "citation_refs"], context);

      const declaredInputs = new Set(rule.required_input_refs.map(referenceIdentity));
      rule.required_input_refs.forEach((reference, referenceIndex) => {
        requireReference(
          collections.required_inputs,
          reference,
          ["rules", index, "required_input_refs", referenceIndex],
          "rule required input",
        );
      });
      const usedInputs = new Set<string>();
      collectConditionInputs(rule.condition_ref, usedInputs);

      rule.exception_refs.forEach((reference, referenceIndex) => {
        requireReference(
          collections.exceptions,
          reference,
          ["rules", index, "exception_refs", referenceIndex],
          "rule exception",
        );
        const exception = collections.exceptions.get(referenceIdentity(reference));
        if (exception !== undefined) collectConditionInputs(exception.condition_ref, usedInputs);
      });
      for (const identity of usedInputs) {
        if (!declaredInputs.has(identity)) {
          context.addIssue({
            code: "custom",
            message: "rule required_input_refs must include every input used by its conditions",
            path: ["rules", index, "required_input_refs"],
          });
        }
      }

      rule.citation_refs.forEach((reference, referenceIndex) => {
        requireReference(
          collections.citations,
          reference,
          ["rules", index, "citation_refs", referenceIndex],
          "rule citation",
        );
      });
    });
  });

/** Current rule-catalog contract. Future schema versions must be introduced explicitly. */
export const RuleCatalogSchema = RuleCatalogV1Schema;

export type RuleCatalogReference = z.infer<typeof RuleCatalogReferenceSchema>;
export type RuleVersionMetadata = z.infer<typeof RuleVersionMetadataSchema>;
export type RequiredRuleInputDefinition = z.infer<typeof RequiredRuleInputDefinitionSchema>;
export type ThresholdValue = z.infer<typeof ThresholdValueSchema>;
export type ThresholdDefinition = z.infer<typeof ThresholdDefinitionSchema>;
export type DateOperationDefinition = z.infer<typeof DateOperationDefinitionSchema>;
export type LogicalConditionDefinition = z.infer<typeof LogicalConditionDefinitionSchema>;
export type RuleCitationDefinition = z.infer<typeof RuleCitationDefinitionSchema>;
export type RuleOwnershipDefinition = z.infer<typeof RuleOwnershipDefinitionSchema>;
export type RuleApprovalState = z.infer<typeof RuleApprovalStateSchema>;
export type RuleOutcome = z.infer<typeof RuleOutcomeSchema>;
export type RuleExceptionDefinition = z.infer<typeof RuleExceptionDefinitionSchema>;
export type BusinessRuleDefinition = z.infer<typeof BusinessRuleDefinitionSchema>;
export type RuleCatalogV1 = z.infer<typeof RuleCatalogV1Schema>;
export type RuleCatalog = z.infer<typeof RuleCatalogSchema>;
