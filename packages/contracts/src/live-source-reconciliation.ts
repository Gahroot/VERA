import { z } from "zod";
import { InstantSchema, NonEmptyKeySchema, Sha256Schema, UuidSchema } from "./common.js";
import { FactAssertionSchema } from "./fact.js";

export const LiveSourceFindingCodeSchema = z.enum([
  "VALUE_CONFLICT",
  "SEMANTIC_MISMATCH",
  "STALE_COPY",
  "DEPENDENT_LINEAGE",
  "TEMPORAL_DIFFERENCE",
  "UNRESOLVED_SOURCE_MAPPING",
]);

export const LiveSourceValueComparisonSchema = z
  .object({
    mode: z.enum(["exact", "numeric_tolerance"]),
    absolute_tolerance: z
      .string()
      .regex(/^\d+(?:\.\d+)?$/u)
      .nullable(),
    relative_bps: z.number().int().min(0).max(10_000).nullable(),
  })
  .strict()
  .superRefine((comparison, context) => {
    if (comparison.mode === "exact" && comparison.absolute_tolerance !== null) {
      context.addIssue({
        code: "custom",
        message: "exact comparison cannot define absolute tolerance",
        path: ["absolute_tolerance"],
      });
    }
  });

export const LiveSourceMappingSchema = z
  .object({
    status: z.enum(["resolved", "unresolved"]),
    mapping_key: NonEmptyKeySchema.nullable(),
    canonical_entity_id: UuidSchema.nullable(),
    reason_code: NonEmptyKeySchema.nullable(),
  })
  .strict()
  .superRefine((mapping, context) => {
    if (mapping.status === "resolved") {
      if (mapping.mapping_key === null) {
        context.addIssue({ code: "custom", message: "resolved mappings require mapping_key" });
      }
      if (mapping.canonical_entity_id === null) {
        context.addIssue({
          code: "custom",
          message: "resolved mappings require canonical_entity_id",
        });
      }
      if (mapping.reason_code !== null) {
        context.addIssue({
          code: "custom",
          message: "resolved mappings cannot carry an unresolved reason",
        });
      }
      return;
    }

    if (mapping.mapping_key !== null || mapping.canonical_entity_id !== null) {
      context.addIssue({
        code: "custom",
        message: "unresolved mappings cannot claim a mapping or canonical entity",
      });
    }
    if (mapping.reason_code === null) {
      context.addIssue({ code: "custom", message: "unresolved mappings require reason_code" });
    }
  });

export const LiveSourceObservationSchema = z
  .object({
    observation_id: UuidSchema,
    source_key: NonEmptyKeySchema,
    source_record_id: z.string().trim().min(1).max(512),
    mapping: LiveSourceMappingSchema,
    assertion: FactAssertionSchema.nullable(),
  })
  .strict()
  .superRefine((observation, context) => {
    if (observation.mapping.status === "unresolved") {
      if (observation.assertion !== null) {
        context.addIssue({
          code: "custom",
          message: "unresolved source observations cannot publish canonical assertions",
          path: ["assertion"],
        });
      }
      return;
    }

    if (observation.assertion === null) {
      context.addIssue({
        code: "custom",
        message: "resolved source observations require an assertion",
        path: ["assertion"],
      });
      return;
    }
    if (observation.assertion.source_key !== observation.source_key) {
      context.addIssue({
        code: "custom",
        message: "observation and assertion source keys must match",
        path: ["assertion", "source_key"],
      });
    }
    if (observation.assertion.context.entity_id !== observation.mapping.canonical_entity_id) {
      context.addIssue({
        code: "custom",
        message: "assertion entity must match the resolved source mapping",
        path: ["assertion", "context", "entity_id"],
      });
    }
  });

export const LiveSourceReconciliationInputSchema = z
  .object({
    observations: z.array(LiveSourceObservationSchema).min(1).max(10_000),
    assessed_at: InstantSchema,
    stale_copy_threshold_seconds: z.number().int().positive(),
    comparison: LiveSourceValueComparisonSchema,
  })
  .strict()
  .superRefine((input, context) => {
    const observationIds = input.observations.map((observation) => observation.observation_id);
    if (new Set(observationIds).size !== observationIds.length) {
      context.addIssue({
        code: "custom",
        message: "live source observation IDs must be unique",
        path: ["observations"],
      });
    }
  });

export const LiveSourceFindingSchema = z
  .object({
    finding_key: Sha256Schema,
    code: LiveSourceFindingCodeSchema,
    source_keys: z.array(NonEmptyKeySchema).min(1).max(64),
    observation_ids: z.array(UuidSchema).min(1).max(256),
    assertion_ids: z.array(UuidSchema).max(256),
    reason_code: NonEmptyKeySchema,
  })
  .strict()
  .superRefine((finding, context) => {
    for (const [path, values] of [
      ["source_keys", finding.source_keys],
      ["observation_ids", finding.observation_ids],
      ["assertion_ids", finding.assertion_ids],
    ] as const) {
      if (new Set(values).size !== values.length) {
        context.addIssue({ code: "custom", message: `${path} must be unique`, path: [path] });
      }
      if ([...values].sort().some((value, index) => value !== values[index])) {
        context.addIssue({ code: "custom", message: `${path} must be sorted`, path: [path] });
      }
    }
    if (finding.code === "UNRESOLVED_SOURCE_MAPPING" && finding.assertion_ids.length !== 0) {
      context.addIssue({
        code: "custom",
        message: "unresolved mapping findings cannot reference canonical assertions",
        path: ["assertion_ids"],
      });
    }
  });

export const LiveSourceReconciliationReportSchema = z
  .object({
    assessed_at: InstantSchema,
    observation_count: z.number().int().min(1).max(10_000),
    source_count: z.number().int().min(1).max(10_000),
    findings: z.array(LiveSourceFindingSchema).max(100_000),
  })
  .strict()
  .superRefine((report, context) => {
    const findingKeys = report.findings.map((finding) => finding.finding_key);
    if (new Set(findingKeys).size !== findingKeys.length) {
      context.addIssue({
        code: "custom",
        message: "finding keys must be unique",
        path: ["findings"],
      });
    }
  });

export type LiveSourceFindingCode = z.infer<typeof LiveSourceFindingCodeSchema>;
export type LiveSourceFinding = z.infer<typeof LiveSourceFindingSchema>;
export type LiveSourceMapping = z.infer<typeof LiveSourceMappingSchema>;
export type LiveSourceObservation = z.infer<typeof LiveSourceObservationSchema>;
export type LiveSourceReconciliationInput = z.infer<typeof LiveSourceReconciliationInputSchema>;
export type LiveSourceReconciliationReport = z.infer<typeof LiveSourceReconciliationReportSchema>;
export type LiveSourceValueComparison = z.infer<typeof LiveSourceValueComparisonSchema>;
