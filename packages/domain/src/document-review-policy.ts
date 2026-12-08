import {
  type AuthorityPolicy,
  AuthorityPolicySchema,
  DocumentExecutionStatusSchema,
  type ExtractionReviewDesignation,
  ExtractionReviewDesignationSchema,
  type FactAssertion,
  type FactDefinition,
  FactDefinitionSchema,
} from "@vera/contracts";
import { canonicalSha256 } from "./semantic-key.js";
import { validateAssertionAgainstDefinition } from "./typed-value.js";

export const DOCUMENT_REVIEW_PREDICATES = Object.freeze({
  class: "document.class",
  effectiveDate: "document.effective-date",
  executionStatus: "document.execution-status",
} as const);

const REVIEW_CONTROLS = Object.freeze({
  policy_key: "vera.document-classification-review",
  policy_version: "1.0.0",
  subject_kind: "extracted_fact",
  review_ttl_seconds: 1_209_600,
  approval_ttl_seconds: null,
  allow_correction: true,
  allow_requester_decision: false,
  publication_mode: "manual",
} as const);
export const DOCUMENT_REVIEW_POLICY_SHA256 = canonicalSha256({
  ...REVIEW_CONTROLS,
  predicates: Object.values(DOCUMENT_REVIEW_PREDICATES),
});

export function documentReviewDesignation(predicate: string): ExtractionReviewDesignation {
  if (!isDocumentReviewPredicate(predicate))
    throw new Error("document review predicate is not registered");
  return ExtractionReviewDesignationSchema.parse({
    ...REVIEW_CONTROLS,
    subject_key: predicate,
    policy_sha256: DOCUMENT_REVIEW_POLICY_SHA256,
  });
}

export function isDocumentReviewPredicate(predicate: string): boolean {
  return Object.values(DOCUMENT_REVIEW_PREDICATES).some((allowed) => allowed === predicate);
}

export const DOCUMENT_REVIEW_FACT_DEFINITIONS: readonly FactDefinition[] = Object.freeze(
  Object.values(DOCUMENT_REVIEW_PREDICATES).map((predicate) =>
    FactDefinitionSchema.parse({
      predicate_key: predicate,
      version: "1.0.0",
      entity_type: "document",
      value_type: predicate === DOCUMENT_REVIEW_PREDICATES.effectiveDate ? "date" : "text",
      scenario: "actual",
      grain: "document",
      dimension_keys: [],
      period_behavior: "none",
      unit_behavior: "forbidden",
      currency_behavior: "forbidden",
      tolerance: { absolute: null, relative_bps: null },
      freshness_seconds: null,
      criticality: "important",
      authority_policy_key: `policy.reviewed-${predicate}`,
      required_coverage: [],
      review_rule: "approved",
      evidence_required: true,
      metric_definition_version: "1.0.0",
    }),
  ),
);

export function validateDocumentReviewAssertion(assertion: FactAssertion): void {
  const definition = DOCUMENT_REVIEW_FACT_DEFINITIONS.find(
    (item) => item.predicate_key === assertion.context.predicate_key,
  );
  if (definition === undefined) throw new Error("document fact definition is not registered");
  validateAssertionAgainstDefinition(assertion, definition);
  if (definition.predicate_key === DOCUMENT_REVIEW_PREDICATES.executionStatus) {
    if (assertion.value.kind !== "text") throw new Error("execution status must be text");
    DocumentExecutionStatusSchema.parse(assertion.value.value);
  }
}

export interface DocumentReviewAuthorityConfiguration {
  readonly sourceKey: string;
  readonly version: string;
  readonly ownershipRef: NonNullable<AuthorityPolicy["ownership_ref"]>;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly maxAgeSeconds: number;
  readonly coverageScopes: readonly string[];
}

export function documentReviewAuthorityPolicies(
  configuration: DocumentReviewAuthorityConfiguration,
): readonly AuthorityPolicy[] {
  // simplification: v1 binds one configured Graph source; additional sources need versioned rules.
  return DOCUMENT_REVIEW_FACT_DEFINITIONS.map((definition) => {
    const policy = {
      policy_key: definition.authority_policy_key,
      version: configuration.version,
      fixture_only: false,
      predicate_key: definition.predicate_key,
      ownership_ref: configuration.ownershipRef,
      effective_from: configuration.effectiveFrom,
      effective_to: configuration.effectiveTo,
      source_rules: [
        {
          source_key: configuration.sourceKey,
          rank: 1,
          role: "authority",
          review_required: "approved",
          max_age_seconds: configuration.maxAgeSeconds,
        },
      ],
      comparison: { mode: "exact", absolute_tolerance: null, relative_bps: null },
      lineage_independence: {
        minimum_independent_groups: 1,
        require_distinct_producer_sources: false,
      },
      conflict_behavior: "abstain",
      coverage_requirements: [...configuration.coverageScopes].sort().map((scopeKey) => ({
        source_key: configuration.sourceKey,
        scope_key: scopeKey,
        required: true,
        max_age_seconds: configuration.maxAgeSeconds,
      })),
      fail_closed_on_required_coverage: true,
      allow_provisional: false,
    };
    return AuthorityPolicySchema.parse({ ...policy, content_sha256: canonicalSha256(policy) });
  });
}
