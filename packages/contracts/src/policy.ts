import { z } from "zod";
import {
  InstantSchema,
  NonEmptyKeySchema,
  Sha256Schema,
  UuidSchema,
  VersionSchema,
} from "./common.js";
import { CoverageRequirementSchema, TypedValueSchema } from "./fact.js";
import { CatalogReferenceSchema } from "./semantic-catalog.js";
import { CoverageStateSchema } from "./source.js";

export const SourceAuthorityRuleSchema = z
  .object({
    source_key: NonEmptyKeySchema,
    rank: z.number().int().min(1).max(10_000),
    role: z.enum(["authority", "corroborating", "carrier"]),
    review_required: z.enum(["none", "verified", "approved"]),
    max_age_seconds: z.number().int().positive().nullable(),
  })
  .strict();

export const PolicyLineageIndependenceSchema = z
  .object({
    minimum_independent_groups: z.number().int().min(1).max(64),
    require_distinct_producer_sources: z.boolean(),
  })
  .strict();

export const AuthorityPolicySchema = z
  .object({
    policy_key: NonEmptyKeySchema,
    version: VersionSchema,
    content_sha256: Sha256Schema,
    fixture_only: z.boolean(),
    predicate_key: NonEmptyKeySchema,
    ownership_ref: CatalogReferenceSchema.optional(),
    effective_from: InstantSchema.optional(),
    effective_to: InstantSchema.nullable().optional(),
    source_rules: z.array(SourceAuthorityRuleSchema).min(1).max(64),
    comparison: z
      .object({
        mode: z.enum(["exact", "numeric_tolerance"]),
        absolute_tolerance: z
          .string()
          .regex(/^\d+(?:\.\d+)?$/u)
          .nullable(),
        relative_bps: z.number().int().min(0).max(10_000).nullable(),
      })
      .strict(),
    lineage_independence: PolicyLineageIndependenceSchema.optional(),
    conflict_behavior: z.enum(["select_and_flag", "abstain"]).optional(),
    coverage_requirements: z.array(CoverageRequirementSchema).max(32),
    fail_closed_on_required_coverage: z.boolean(),
    allow_provisional: z.boolean(),
  })
  .strict()
  .superRefine((value, context) => {
    const sourceKeys = value.source_rules.map((rule) => rule.source_key);
    if (new Set(sourceKeys).size !== sourceKeys.length) {
      context.addIssue({
        code: "custom",
        message: "source rules must be unique",
        path: ["source_rules"],
      });
    }
    const coverageKeys = value.coverage_requirements.map(
      (requirement) => `${requirement.source_key}\u0000${requirement.scope_key}`,
    );
    if (new Set(coverageKeys).size !== coverageKeys.length) {
      context.addIssue({
        code: "custom",
        message: "coverage requirements must be unique by source and scope",
        path: ["coverage_requirements"],
      });
    }
    if (value.comparison.mode === "exact" && value.comparison.absolute_tolerance !== null) {
      context.addIssue({
        code: "custom",
        message: "exact comparison cannot define absolute tolerance",
        path: ["comparison", "absolute_tolerance"],
      });
    }
    if (
      value.effective_from !== undefined &&
      value.effective_to != null &&
      Date.parse(value.effective_to) <= Date.parse(value.effective_from)
    ) {
      context.addIssue({
        code: "custom",
        message: "effective_to must be later than effective_from",
        path: ["effective_to"],
      });
    }
    if (!value.fixture_only) {
      for (const field of [
        "ownership_ref",
        "effective_from",
        "effective_to",
        "lineage_independence",
        "conflict_behavior",
      ] as const) {
        if (value[field] === undefined) {
          context.addIssue({
            code: "custom",
            message: `production authority policies require ${field}`,
            path: [field],
          });
        }
      }
      if (!value.source_rules.some((rule) => rule.role === "authority")) {
        context.addIssue({
          code: "custom",
          message: "production authority policies require an authority source",
          path: ["source_rules"],
        });
      }
      value.source_rules.forEach((rule, index) => {
        if (rule.max_age_seconds === null) {
          context.addIssue({
            code: "custom",
            message: "production source rules require an explicit freshness limit",
            path: ["source_rules", index, "max_age_seconds"],
          });
        }
      });
      if (!value.coverage_requirements.some((requirement) => requirement.required)) {
        context.addIssue({
          code: "custom",
          message: "production authority policies require at least one required coverage scope",
          path: ["coverage_requirements"],
        });
      }
    }
  });

export const CoverageSnapshotSchema = z
  .object({
    coverage_id: UuidSchema,
    source_key: NonEmptyKeySchema,
    scope_key: NonEmptyKeySchema,
    state: CoverageStateSchema,
    expected_count: z.number().int().min(0).nullable(),
    observed_count: z.number().int().min(0),
    captured_at: InstantSchema,
    complete_through: InstantSchema.nullable(),
    reason_code: NonEmptyKeySchema.nullable(),
    security_labels: z.array(NonEmptyKeySchema).max(32),
  })
  .strict();

export const ResolutionStatusSchema = z.enum([
  "verified",
  "corroborated",
  "provisional",
  "conflicted",
  "unresolved",
  "unavailable",
]);

export const ResolutionIssueCodeSchema = z.enum([
  "VALUE_CONFLICT",
  "DEPENDENT_CARRIER",
  "NO_APPROVED_AUTHORITY",
  "POLICY_NOT_EFFECTIVE",
  "REVIEW_REQUIRED",
  "STALE_ASSERTION",
  "SNAPSHOT_ONLY",
  "SEMANTIC_MISMATCH",
  "NOT_EFFECTIVE_AT_VALID_TIME",
  "NOT_KNOWN_AT_KNOWLEDGE_TIME",
  "REQUIRED_COVERAGE_MISSING",
  "REQUIRED_COVERAGE_PARTIAL",
  "REQUIRED_COVERAGE_STALE",
  "REQUIRED_COVERAGE_DENIED",
  "SELECTED_ASSERTION_UNAUTHORIZED",
  "REQUIRED_EVIDENCE_UNAUTHORIZED",
  // The predicate carries assertions but is not bound to a published semantic catalog field, so
  // no authored authority, freshness or required-coverage rule governed the value. A reader may
  // use it only as `provisional` with the pending condition stated.
  "CATALOG_GOVERNANCE_PENDING",
  // The predicate is re-asserted once per report date, so its values are semi-additive: additive
  // across every dimension except time. The request named no report date, so any total would have
  // spanned every snapshot and counted each subject once per period. No value is returned.
  "SNAPSHOT_SCOPE_REQUIRED",
  // The request named a report date that no readable value of the predicate carries, although
  // other report dates do. No value is returned: an empty answer is "no data", never zero. The
  // payload lists the report dates that do carry values, newest first.
  "SNAPSHOT_PERIOD_HAS_NO_DATA",
  // Advisory readiness answered without a current proof certifying the value. The value is
  // authorized and resolved as usual; only the certification is missing.
  "UNCERTIFIED",
  // Name resolution is held for review roles until identity acceptance passes (shadow rollout).
  // Nothing was denied or inferred; no match is returned.
  "REFERENCE_RESOLUTION_NOT_ENABLED",
]);

export const ResolutionMemberSchema = z
  .object({
    assertion_id: UuidSchema,
    source_key: NonEmptyKeySchema,
    lineage_roots: z.array(z.string().min(1).max(512)).min(1).max(32),
    value: TypedValueSchema,
    disposition: z.enum(["selected", "supporting", "conflicting", "excluded"]),
    reasons: z.array(ResolutionIssueCodeSchema).max(32),
    evidence_ids: z.array(UuidSchema).max(64),
    security_labels: z.array(NonEmptyKeySchema).max(32),
  })
  .strict();

export const SelectedFactSchema = z
  .object({
    assertion_id: UuidSchema,
    value: TypedValueSchema,
    evidence_ids: z.array(UuidSchema).min(1).max(64),
    security_labels: z.array(NonEmptyKeySchema).max(32),
  })
  .strict();

export const FactResolutionSchema = z
  .object({
    resolution_id: UuidSchema,
    semantic_key: Sha256Schema,
    valid_at: InstantSchema,
    known_at: InstantSchema,
    status: ResolutionStatusSchema,
    policy_key: NonEmptyKeySchema,
    policy_version: VersionSchema,
    policy_content_sha256: Sha256Schema,
    selected: SelectedFactSchema.nullable(),
    members: z.array(ResolutionMemberSchema).max(256),
    issues: z.array(ResolutionIssueCodeSchema).max(64),
    coverage: z.array(CoverageSnapshotSchema).max(128),
    resolved_at: InstantSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (["unresolved", "unavailable"].includes(value.status) && value.selected !== null) {
      context.addIssue({
        code: "custom",
        message: `${value.status} resolutions cannot select a value`,
        path: ["selected"],
      });
    }
    if (!["unresolved", "unavailable"].includes(value.status) && value.selected === null) {
      context.addIssue({
        code: "custom",
        message: `${value.status} resolutions require a selected value`,
        path: ["selected"],
      });
    }
    if (new Set(value.issues).size !== value.issues.length) {
      context.addIssue({ code: "custom", message: "issue codes must be unique", path: ["issues"] });
    }
  });

export type AuthorityPolicy = z.infer<typeof AuthorityPolicySchema>;
export type CoverageSnapshot = z.infer<typeof CoverageSnapshotSchema>;
export type FactResolution = z.infer<typeof FactResolutionSchema>;
export type ResolutionIssueCode = z.infer<typeof ResolutionIssueCodeSchema>;
export type ResolutionMember = z.infer<typeof ResolutionMemberSchema>;
export type ResolutionStatus = z.infer<typeof ResolutionStatusSchema>;
