import { z } from "zod";
import {
  BoundedJsonSchema,
  DecimalStringSchema,
  InstantSchema,
  NonEmptyKeySchema,
  PeriodSchema,
  SecurityLabelsSchema,
  Sha256Schema,
  TimeIntervalSchema,
  UuidSchema,
  VersionSchema,
} from "./common.js";

export const FactValueTypeSchema = z.enum([
  "decimal",
  "integer",
  "date",
  "instant",
  "text",
  "boolean",
  "entity",
  "json",
  "absence",
]);

export const TypedValueSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("decimal"),
      value: DecimalStringSchema,
      unit: z.string().min(1).max(64).nullable(),
      currency: z
        .string()
        .regex(/^[A-Z]{3}$/u)
        .nullable(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("integer"),
      value: z.string().regex(/^-?(?:0|[1-9]\d*)$/u),
      unit: z.string().min(1).max(64).nullable(),
    })
    .strict(),
  z.object({ kind: z.literal("date"), value: z.iso.date() }).strict(),
  z.object({ kind: z.literal("instant"), value: InstantSchema }).strict(),
  z.object({ kind: z.literal("text"), value: z.string().max(16_000) }).strict(),
  z.object({ kind: z.literal("boolean"), value: z.boolean() }).strict(),
  z.object({ kind: z.literal("entity"), value: UuidSchema }).strict(),
  z.object({ kind: z.literal("json"), value: BoundedJsonSchema }).strict(),
  z.object({ kind: z.literal("absence"), value: z.enum(["none", "not_applicable"]) }).strict(),
]);

export const CoverageRequirementSchema = z
  .object({
    source_key: NonEmptyKeySchema,
    scope_key: NonEmptyKeySchema,
    required: z.boolean(),
    max_age_seconds: z.number().int().positive().nullable(),
  })
  .strict();

export const FactDefinitionSchema = z
  .object({
    predicate_key: NonEmptyKeySchema,
    version: VersionSchema,
    entity_type: NonEmptyKeySchema,
    value_type: FactValueTypeSchema,
    scenario: NonEmptyKeySchema,
    grain: NonEmptyKeySchema,
    dimension_keys: z.array(NonEmptyKeySchema).max(32),
    period_behavior: z.enum(["none", "as_of", "range"]),
    unit_behavior: z.enum(["required", "optional", "forbidden"]),
    currency_behavior: z.enum(["required", "optional", "forbidden"]),
    tolerance: z
      .object({
        absolute: DecimalStringSchema.nullable(),
        relative_bps: z.number().int().min(0).max(10_000).nullable(),
      })
      .strict(),
    freshness_seconds: z.number().int().positive().nullable(),
    criticality: z.enum(["critical", "important", "informational"]),
    authority_policy_key: NonEmptyKeySchema,
    required_coverage: z.array(CoverageRequirementSchema).max(32),
    review_rule: z.enum(["none", "verified", "approved"]),
    evidence_required: z.boolean(),
    metric_definition_version: VersionSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.criticality === "critical" && !value.evidence_required) {
      context.addIssue({
        code: "custom",
        message: "critical facts require evidence",
        path: ["evidence_required"],
      });
    }
    if (
      value.criticality === "critical" &&
      !value.required_coverage.some((requirement) => requirement.required)
    ) {
      context.addIssue({
        code: "custom",
        message: "critical facts require at least one required coverage scope",
        path: ["required_coverage"],
      });
    }
    if (new Set(value.dimension_keys).size !== value.dimension_keys.length) {
      context.addIssue({
        code: "custom",
        message: "dimension keys must be unique",
        path: ["dimension_keys"],
      });
    }
  });

export const SemanticFactContextSchema = z
  .object({
    entity_id: UuidSchema,
    entity_type: NonEmptyKeySchema,
    predicate_key: NonEmptyKeySchema,
    fact_definition_version: VersionSchema,
    scenario: NonEmptyKeySchema,
    grain: NonEmptyKeySchema,
    dimensions: z.record(NonEmptyKeySchema, z.string().min(1).max(512)),
    period: PeriodSchema,
    effective_interval: TimeIntervalSchema,
    unit: z.string().min(1).max(64).nullable(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/u)
      .nullable(),
    metric_definition_version: VersionSchema,
  })
  .strict();

export const AssertionLineageSchema = z
  .object({
    producer_source_key: NonEmptyKeySchema,
    carrier_source_key: NonEmptyKeySchema,
    transformer_keys: z.array(NonEmptyKeySchema).max(32),
    lineage_roots: z.array(z.string().min(1).max(512)).min(1).max(32),
  })
  .strict();

export const ReviewStateSchema = z.enum(["unreviewed", "verified", "approved", "rejected"]);

export const FactAssertionSchema = z
  .object({
    assertion_id: UuidSchema,
    semantic_key: Sha256Schema,
    context: SemanticFactContextSchema,
    value: TypedValueSchema,
    original_lexical_value: z.string().min(1).max(16_000),
    source_revision_id: UuidSchema,
    source_key: NonEmptyKeySchema,
    evidence_ids: z.array(UuidSchema).min(1).max(64),
    lineage: AssertionLineageSchema,
    observed_at: InstantSchema,
    recorded_at: InstantSchema,
    extraction_version: VersionSchema,
    normalization_version: VersionSchema,
    review_state: ReviewStateSchema,
    security_labels: SecurityLabelsSchema,
    amendment_priority: z.number().int().min(0).max(1_000),
  })
  .strict()
  .superRefine((value, context) => {
    if (Date.parse(value.context.effective_interval.start) > Date.parse(value.observed_at)) {
      context.addIssue({
        code: "custom",
        message: "effective start cannot be after observation time",
        path: ["observed_at"],
      });
    }
    if (Date.parse(value.recorded_at) < Date.parse(value.observed_at)) {
      context.addIssue({
        code: "custom",
        message: "recorded_at cannot precede observed_at",
        path: ["recorded_at"],
      });
    }
  });

export type AssertionLineage = z.infer<typeof AssertionLineageSchema>;
export type CoverageRequirement = z.infer<typeof CoverageRequirementSchema>;
export type FactAssertion = z.infer<typeof FactAssertionSchema>;
export type FactDefinition = z.infer<typeof FactDefinitionSchema>;
export type FactValueType = z.infer<typeof FactValueTypeSchema>;
export type ReviewState = z.infer<typeof ReviewStateSchema>;
export type SemanticFactContext = z.infer<typeof SemanticFactContextSchema>;
export type TypedValue = z.infer<typeof TypedValueSchema>;
