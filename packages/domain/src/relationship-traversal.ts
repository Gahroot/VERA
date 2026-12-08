import {
  ActorSecurityLabelsSchema,
  EntityProfileSchema,
  EntitySummarySchema,
  InstantSchema,
  RelationshipTraversalDirectionSchema,
  RelationshipTraversalProvenanceSchema,
  RelationshipTraversalResultSchema,
  SecurityLabelsSchema,
  TraversableRelationshipPredicateKeySchema,
  TraversedRelationshipEdgeSchema,
  UuidSchema,
} from "@vera/contracts";
import { z } from "zod";
import { DomainEntityTypeSchema } from "./ontology.js";
import {
  type RelationshipAssertion,
  RelationshipAssertionSchema,
} from "./relationship-assertions.js";
import { RELATIONSHIP_PREDICATE_KEYS } from "./relationship-predicates.js";
import { deepFreeze } from "./typed-value.js";

export const RELATIONSHIP_TRAVERSAL_POLICY_VERSION = "relationship-traversal-1.0.0";
export const DEFAULT_RELATIONSHIP_TRAVERSAL_DEPTH = 1;
export const MAX_RELATIONSHIP_TRAVERSAL_DEPTH = 3;
export const MAX_RELATIONSHIP_TRAVERSAL_NODES = 200;
export const MAX_RELATIONSHIP_TRAVERSAL_EDGES = 200;

export const TRAVERSABLE_RELATIONSHIP_PREDICATE_KEYS = RELATIONSHIP_PREDICATE_KEYS.filter(
  (predicateKey) => predicateKey !== "sourced-from",
) as Exclude<(typeof RELATIONSHIP_PREDICATE_KEYS)[number], "sourced-from">[];

export {
  RelationshipTraversalDirectionSchema,
  RelationshipTraversalProvenanceSchema,
  RelationshipTraversalResultSchema,
  TraversableRelationshipPredicateKeySchema,
  TraversedRelationshipEdgeSchema,
};

export const RelationshipTraversalRequestSchema = z
  .object({
    root_entity_id: UuidSchema,
    direction: RelationshipTraversalDirectionSchema.default("outbound"),
    predicate_keys: z
      .array(TraversableRelationshipPredicateKeySchema)
      .min(1)
      .max(TRAVERSABLE_RELATIONSHIP_PREDICATE_KEYS.length)
      .optional(),
    target_entity_types: z.array(DomainEntityTypeSchema).min(1).max(32).optional(),
    valid_at: InstantSchema,
    known_at: InstantSchema,
    max_depth: z
      .number()
      .int()
      .min(1)
      .max(MAX_RELATIONSHIP_TRAVERSAL_DEPTH)
      .default(DEFAULT_RELATIONSHIP_TRAVERSAL_DEPTH),
  })
  .strict()
  .superRefine((request, context) => {
    if (
      request.predicate_keys !== undefined &&
      new Set(request.predicate_keys).size !== request.predicate_keys.length
    ) {
      context.addIssue({
        code: "custom",
        message: "relationship traversal predicate keys must be unique",
        path: ["predicate_keys"],
      });
    }
    if (
      request.target_entity_types !== undefined &&
      new Set(request.target_entity_types).size !== request.target_entity_types.length
    ) {
      context.addIssue({
        code: "custom",
        message: "relationship traversal target entity types must be unique",
        path: ["target_entity_types"],
      });
    }
  });

export interface RelationshipTraversalEdgeCandidate {
  assertion: RelationshipAssertion;
  sourceEntity: z.infer<typeof EntityProfileSchema>;
  targetEntity: z.infer<typeof EntityProfileSchema>;
  evidenceSecurityLabels: readonly (readonly string[])[];
  direction: RelationshipTraversalDirection;
  depth: number;
}

/**
 * Selects one assertion per semantic relationship before any authorization decision.
 * Amendment priority and knowledge-time recording order provide a stable global winner;
 * rejected winners suppress the relationship rather than exposing an older assertion.
 */
export function resolveEffectiveRelationshipAssertions(
  assertionsInput: readonly RelationshipAssertion[],
): ReadonlyArray<Readonly<RelationshipAssertion>> {
  const winners = new Map<string, RelationshipAssertion>();
  for (const assertionInput of assertionsInput) {
    const assertion = RelationshipAssertionSchema.parse(assertionInput);
    const winner = winners.get(assertion.relationship_key);
    if (winner === undefined || compareAssertionPrecedence(assertion, winner) > 0) {
      winners.set(assertion.relationship_key, assertion);
    }
  }

  return deepFreeze(
    [...winners.values()]
      .filter(
        (assertion) =>
          assertion.assertion_state === "asserted" && assertion.review_state !== "rejected",
      )
      .sort(compareRelationshipAssertions),
  );
}

/** Projects a globally selected edge only when every endpoint, assertion, and evidence label is granted. */
export function projectAuthorizedRelationshipEdge(
  candidateInput: RelationshipTraversalEdgeCandidate,
  grantedSecurityLabelsInput: readonly string[],
): Readonly<TraversedRelationshipEdge> | null {
  const assertion = RelationshipAssertionSchema.parse(candidateInput.assertion);
  const sourceEntity = EntityProfileSchema.parse(candidateInput.sourceEntity);
  const targetEntity = EntityProfileSchema.parse(candidateInput.targetEntity);
  const direction = RelationshipTraversalDirectionSchema.parse(candidateInput.direction);
  const depth = z
    .number()
    .int()
    .min(1)
    .max(MAX_RELATIONSHIP_TRAVERSAL_DEPTH)
    .parse(candidateInput.depth);
  const granted = new Set(ActorSecurityLabelsSchema.parse(grantedSecurityLabelsInput));
  const requiredLabels = [
    ...assertion.security_labels,
    ...sourceEntity.security_labels,
    ...targetEntity.security_labels,
    ...candidateInput.evidenceSecurityLabels.flatMap((labels) =>
      SecurityLabelsSchema.parse(labels),
    ),
  ];
  if (requiredLabels.some((label) => !granted.has(label))) return null;
  if (assertion.object.kind !== "entity") return null;
  if (
    assertion.subject.entity_id !== sourceEntity.entity_id ||
    assertion.object.entity_id !== targetEntity.entity_id
  ) {
    throw new Error("relationship traversal candidate endpoints do not match the assertion");
  }

  return deepFreeze(
    TraversedRelationshipEdgeSchema.parse({
      relationship_key: assertion.relationship_key,
      predicate_key: assertion.predicate_key,
      predicate_version: assertion.predicate_version,
      source_entity: toEntitySummary(sourceEntity),
      target_entity: toEntitySummary(targetEntity),
      direction,
      depth,
      effective_interval: assertion.effective_interval,
      resolution_status: "verified",
      provenance: {
        assertion_id: assertion.assertion_id,
        relationship_key: assertion.relationship_key,
        source_revision_id: assertion.source_revision_id,
        source_key: assertion.source_key,
        evidence_ids: assertion.evidence_ids,
        lineage: assertion.lineage,
        observed_at: assertion.observed_at,
        recorded_at: assertion.recorded_at,
        review_state: assertion.review_state,
      },
    }),
  );
}

export function compareTraversedRelationshipEdges(
  left: TraversedRelationshipEdge,
  right: TraversedRelationshipEdge,
): number {
  const leftNext =
    left.direction === "outbound" ? left.target_entity.entity_id : left.source_entity.entity_id;
  const rightNext =
    right.direction === "outbound" ? right.target_entity.entity_id : right.source_entity.entity_id;
  return (
    left.depth - right.depth ||
    left.predicate_key.localeCompare(right.predicate_key) ||
    leftNext.localeCompare(rightNext) ||
    left.relationship_key.localeCompare(right.relationship_key) ||
    left.provenance.assertion_id.localeCompare(right.provenance.assertion_id)
  );
}

function compareRelationshipAssertions(
  left: RelationshipAssertion,
  right: RelationshipAssertion,
): number {
  const leftObject = endpointKey(left.object);
  const rightObject = endpointKey(right.object);
  return (
    left.predicate_key.localeCompare(right.predicate_key) ||
    leftObject.localeCompare(rightObject) ||
    left.relationship_key.localeCompare(right.relationship_key) ||
    left.assertion_id.localeCompare(right.assertion_id)
  );
}

function compareAssertionPrecedence(
  left: RelationshipAssertion,
  right: RelationshipAssertion,
): number {
  return (
    left.amendment_priority - right.amendment_priority ||
    Date.parse(left.recorded_at) - Date.parse(right.recorded_at) ||
    left.assertion_id.localeCompare(right.assertion_id)
  );
}

function endpointKey(endpoint: RelationshipAssertion["object"]): string {
  return endpoint.kind === "entity" ? endpoint.entity_id : endpoint.revision_id;
}

function toEntitySummary(entity: z.infer<typeof EntityProfileSchema>) {
  const {
    security_labels: _securityLabels,
    property_attribution: _propertyAttribution,
    ...summary
  } = entity;
  return EntitySummarySchema.parse(summary);
}

export type RelationshipTraversalDirection = z.infer<typeof RelationshipTraversalDirectionSchema>;
export type RelationshipTraversalRequest = z.input<typeof RelationshipTraversalRequestSchema>;
export type ParsedRelationshipTraversalRequest = z.output<
  typeof RelationshipTraversalRequestSchema
>;
export type RelationshipTraversalProvenance = z.infer<typeof RelationshipTraversalProvenanceSchema>;
export type TraversedRelationshipEdge = z.infer<typeof TraversedRelationshipEdgeSchema>;
export type RelationshipTraversalResult = z.infer<typeof RelationshipTraversalResultSchema>;
