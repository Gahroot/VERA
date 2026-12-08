import {
  AssertionLineageSchema,
  InstantSchema,
  NonEmptyKeySchema,
  ReviewStateSchema,
  SecurityLabelsSchema,
  Sha256Schema,
  TimeIntervalSchema,
  UuidSchema,
  VersionSchema,
} from "@vera/contracts";
import { z } from "zod";
import { DomainEntityTypeSchema } from "./ontology.js";
import {
  PUBLISHED_RELATIONSHIP_PREDICATE_CATALOGS,
  RelationshipPredicateKeySchema,
  relationshipPredicateAllowsEndpoints,
} from "./relationship-predicates.js";
import { canonicalSha256 } from "./semantic-key.js";
import { deepFreeze } from "./typed-value.js";

export const RelationshipEntityEndpointSchema = z
  .object({
    kind: z.literal("entity"),
    entity_id: UuidSchema,
    entity_type: DomainEntityTypeSchema,
  })
  .strict();

export const RelationshipSourceRevisionEndpointSchema = z
  .object({
    kind: z.literal("source_revision"),
    revision_id: UuidSchema,
  })
  .strict();

export const RelationshipAssertionEndpointSchema = z.discriminatedUnion("kind", [
  RelationshipEntityEndpointSchema,
  RelationshipSourceRevisionEndpointSchema,
]);

export const RelationshipAssertionStateSchema = z.enum(["asserted", "retracted"]);

const RelationshipAssertionBaseSchema = z
  .object({
    assertion_id: UuidSchema,
    relationship_key: Sha256Schema,
    subject: RelationshipEntityEndpointSchema,
    predicate_key: RelationshipPredicateKeySchema,
    predicate_version: VersionSchema,
    object: RelationshipAssertionEndpointSchema,
    assertion_state: RelationshipAssertionStateSchema,
    effective_interval: TimeIntervalSchema,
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
    supersedes_assertion_id: UuidSchema.nullable(),
  })
  .strict();

export type RelationshipEntityEndpoint = z.infer<typeof RelationshipEntityEndpointSchema>;
export type RelationshipSourceRevisionEndpoint = z.infer<
  typeof RelationshipSourceRevisionEndpointSchema
>;
export type RelationshipAssertionEndpoint = z.infer<typeof RelationshipAssertionEndpointSchema>;
export type RelationshipAssertionState = z.infer<typeof RelationshipAssertionStateSchema>;
export type RelationshipAssertion = z.infer<typeof RelationshipAssertionBaseSchema>;

export function createRelationshipKey(
  subject: RelationshipEntityEndpoint,
  predicateKey: string,
  object: RelationshipAssertionEndpoint,
): string {
  return canonicalSha256({
    subject: { kind: subject.kind, entity_id: subject.entity_id },
    predicate_key: RelationshipPredicateKeySchema.parse(predicateKey),
    object:
      object.kind === "entity"
        ? { kind: object.kind, entity_id: object.entity_id }
        : { kind: object.kind, revision_id: object.revision_id },
  });
}

export const RelationshipAssertionSchema = RelationshipAssertionBaseSchema.superRefine(
  (assertion, context) => {
    // Every published catalog version stays resolvable, so an already recorded assertion keeps
    // validating against the exact predicate version it cites.
    const published = PUBLISHED_RELATIONSHIP_PREDICATE_CATALOGS[assertion.predicate_version];
    const definition = published?.predicates.find(
      (candidate) => candidate.predicate_key === assertion.predicate_key,
    );
    if (definition === undefined) {
      context.addIssue({
        code: "custom",
        message: "predicate version does not match the governed relationship predicate",
        path: ["predicate_version"],
      });
      return;
    }
    const subjectReference = {
      kind: assertion.subject.kind,
      entity_type: assertion.subject.entity_type,
    };
    const objectReference =
      assertion.object.kind === "entity"
        ? { kind: assertion.object.kind, entity_type: assertion.object.entity_type }
        : { kind: assertion.object.kind };
    if (
      !relationshipPredicateAllowsEndpoints(
        assertion.predicate_key,
        subjectReference,
        objectReference,
        assertion.predicate_version,
      )
    ) {
      context.addIssue({
        code: "custom",
        message: "relationship predicate does not allow these endpoint types",
        path: ["object"],
      });
    }
    if (
      assertion.relationship_key !==
      createRelationshipKey(assertion.subject, assertion.predicate_key, assertion.object)
    ) {
      context.addIssue({
        code: "custom",
        message: "relationship key does not match the canonical endpoints and predicate",
        path: ["relationship_key"],
      });
    }
    if (new Set(assertion.evidence_ids).size !== assertion.evidence_ids.length) {
      context.addIssue({
        code: "custom",
        message: "relationship evidence IDs must be unique",
        path: ["evidence_ids"],
      });
    }
    if (new Set(assertion.security_labels).size !== assertion.security_labels.length) {
      context.addIssue({
        code: "custom",
        message: "relationship security labels must be unique",
        path: ["security_labels"],
      });
    }
    if (Date.parse(assertion.effective_interval.start) > Date.parse(assertion.observed_at)) {
      context.addIssue({
        code: "custom",
        message: "effective start cannot be after observation time",
        path: ["observed_at"],
      });
    }
    if (Date.parse(assertion.recorded_at) < Date.parse(assertion.observed_at)) {
      context.addIssue({
        code: "custom",
        message: "recorded_at cannot precede observed_at",
        path: ["recorded_at"],
      });
    }
    if (assertion.assertion_id === assertion.supersedes_assertion_id) {
      context.addIssue({
        code: "custom",
        message: "a relationship assertion cannot supersede itself",
        path: ["supersedes_assertion_id"],
      });
    }
    if (assertion.assertion_state === "retracted" && assertion.supersedes_assertion_id === null) {
      context.addIssue({
        code: "custom",
        message: "a retraction must supersede an earlier relationship assertion",
        path: ["supersedes_assertion_id"],
      });
    }
  },
);

export function validateRelationshipAssertion(
  input: RelationshipAssertion,
): Readonly<RelationshipAssertion> {
  return deepFreeze(RelationshipAssertionSchema.parse(input));
}
