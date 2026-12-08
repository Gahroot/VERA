import {
  APPROVED_LINK_SURVIVOR_FEATURE,
  InstantSchema,
  NonEmptyKeySchema,
  REFERENCE_FEATURE_PREFIX,
  SecurityLabelsSchema,
  UuidSchema,
  VersionSchema,
} from "@vera/contracts";
import { z } from "zod";
import {
  createEntityMatchCandidateKey,
  type EntityMatchCandidate,
  EntityMatchCandidateSchema,
  type EntityMatchFeatureValue,
  EntityMatchFeatureValueSchema,
  EntityResolutionReferenceSchema,
} from "./entity-resolution.js";
import { canonicalSha256, deterministicUuid } from "./semantic-key.js";
import { deepFreeze } from "./typed-value.js";

const UniqueFeatureKeysSchema = z
  .array(NonEmptyKeySchema)
  .min(1)
  .max(32)
  .refine((keys) => new Set(keys).size === keys.length, {
    message: "entity match feature keys must be unique",
  });

const MatchFeaturesSchema = z
  .record(NonEmptyKeySchema, EntityMatchFeatureValueSchema)
  .superRefine((features, context) => {
    if (Object.keys(features).length > 128) {
      context.addIssue({
        code: "custom",
        message: "entity match records support at most 128 features",
      });
    }
  });

const EvidenceRevisionIdsSchema = z
  .array(UuidSchema)
  .min(1)
  .max(64)
  .refine((ids) => new Set(ids).size === ids.length, {
    message: "entity match evidence revision IDs must be unique",
  });

export const EntityMatchSourceRecordSchema = z
  .object({
    entity: EntityResolutionReferenceSchema,
    features: MatchFeaturesSchema,
    evidence_revision_ids: EvidenceRevisionIdsSchema,
    security_labels: SecurityLabelsSchema,
  })
  .strict();

export const DeterministicEntityMatchRuleSchema = z
  .object({
    generator_key: NonEmptyKeySchema,
    generator_version: VersionSchema,
    generation_method: z.enum(["exact_identifier", "governed_rule"]),
    match_feature_keys: UniqueFeatureKeysSchema,
    conflicting_feature_keys: z.array(NonEmptyKeySchema).max(32).default([]),
  })
  .strict();

export const ProbabilisticEntityMatchModelSchema = z
  .object({
    generator_key: NonEmptyKeySchema,
    generator_version: VersionSchema,
    blocking_feature_keys: UniqueFeatureKeysSchema,
    minimum_score: z.number().min(0).max(1),
  })
  .strict();

export const ProbabilisticEntityMatchScoreSchema = z
  .object({
    score: z.number().min(0).max(1),
    features: MatchFeaturesSchema.refine((features) => Object.keys(features).length > 0, {
      message: "probabilistic entity match scores must retain their features",
    }),
  })
  .strict();

const CandidateGenerationContextSchema = z
  .object({
    recorded_at: InstantSchema,
    recorded_by: z.string().trim().min(1).max(256),
  })
  .strict();

export type EntityMatchSourceRecord = z.infer<typeof EntityMatchSourceRecordSchema>;
export type DeterministicEntityMatchRule = z.input<typeof DeterministicEntityMatchRuleSchema>;
export type ProbabilisticEntityMatchModel = z.infer<typeof ProbabilisticEntityMatchModelSchema>;
export type ProbabilisticEntityMatchScore = z.infer<typeof ProbabilisticEntityMatchScoreSchema>;

export interface ProbabilisticEntityMatchGenerator extends ProbabilisticEntityMatchModel {
  readonly score_pair: (
    left: Readonly<EntityMatchSourceRecord>,
    right: Readonly<EntityMatchSourceRecord>,
  ) => ProbabilisticEntityMatchScore | null;
}

export interface GenerateEntityMatchCandidatesInput {
  readonly records: readonly EntityMatchSourceRecord[];
  readonly deterministic_rules?: readonly DeterministicEntityMatchRule[];
  readonly probabilistic_generator?: ProbabilisticEntityMatchGenerator;
  readonly recorded_at: string;
  readonly recorded_by: string;
}

type EntityMatchPair = readonly [EntityMatchSourceRecord, EntityMatchSourceRecord];
type GenerationMethod = EntityMatchCandidate["generation_method"];

type CandidateGeneratorMetadata = Readonly<{
  generation_method: GenerationMethod;
  generator_key: string;
  generator_version: string;
}>;

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

function sortFeatureRecord(
  features: Readonly<Record<string, EntityMatchFeatureValue>>,
): Record<string, EntityMatchFeatureValue> {
  return Object.fromEntries(
    Object.entries(features).sort(([left], [right]) => left.localeCompare(right)),
  );
}

function matchValues(
  record: EntityMatchSourceRecord,
  featureKeys: readonly string[],
): EntityMatchFeatureValue[] | null {
  const values: EntityMatchFeatureValue[] = [];
  for (const featureKey of featureKeys) {
    if (!Object.hasOwn(record.features, featureKey)) return null;
    const value = record.features[featureKey];
    if (value === undefined || value === null) return null;
    values.push(value);
  }
  return values;
}

function collectBlockedPairs(
  records: readonly EntityMatchSourceRecord[],
  featureKeys: readonly string[],
): EntityMatchPair[] {
  const sortedFeatureKeys = [...featureKeys].sort((left, right) => left.localeCompare(right));
  const blocks = new Map<string, EntityMatchSourceRecord[]>();

  for (const record of records) {
    const values = matchValues(record, sortedFeatureKeys);
    if (values === null) continue;
    const blockKey = canonicalSha256({
      entity_type: record.entity.entity_type,
      feature_keys: sortedFeatureKeys,
      values,
    });
    const block = blocks.get(blockKey) ?? [];
    block.push(record);
    blocks.set(blockKey, block);
  }

  const pairs = new Map<string, EntityMatchPair>();
  for (const block of blocks.values()) {
    block.sort((left, right) => left.entity.canonical_id.localeCompare(right.entity.canonical_id));
    for (let leftIndex = 0; leftIndex < block.length; leftIndex += 1) {
      const left = block[leftIndex];
      if (left === undefined) continue;
      for (let rightIndex = leftIndex + 1; rightIndex < block.length; rightIndex += 1) {
        const right = block[rightIndex];
        if (right === undefined) continue;
        const candidateKey = createEntityMatchCandidateKey(left.entity, right.entity);
        pairs.set(candidateKey, [left, right]);
      }
    }
  }

  return [...pairs.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, pair]) => pair);
}

function deterministicFeatures(
  record: EntityMatchSourceRecord,
  featureKeys: readonly string[],
): Record<string, EntityMatchFeatureValue> {
  return Object.fromEntries(
    [...featureKeys]
      .sort((left, right) => left.localeCompare(right))
      .map((featureKey) => [featureKey, record.features[featureKey] as EntityMatchFeatureValue]),
  );
}

function conflictingFeatures(
  pair: EntityMatchPair,
  featureKeys: readonly string[],
): Record<string, EntityMatchFeatureValue> {
  const conflicts: Record<string, EntityMatchFeatureValue> = {};
  for (const featureKey of featureKeys) {
    const left = pair[0].features[featureKey];
    const right = pair[1].features[featureKey];
    if (
      left === undefined ||
      left === null ||
      right === undefined ||
      right === null ||
      left === right
    ) {
      continue;
    }
    conflicts[`${featureKey}.left`] = left;
    conflicts[`${featureKey}.right`] = right;
  }
  if (Object.keys(conflicts).length > 0) conflicts["identity.conflict.blocked"] = true;
  return conflicts;
}

function createGeneratedCandidate(
  pair: EntityMatchPair,
  metadata: CandidateGeneratorMetadata,
  featuresInput: Readonly<Record<string, EntityMatchFeatureValue>>,
  score: number | null,
  context: z.infer<typeof CandidateGenerationContextSchema>,
  proposedAction: EntityMatchCandidate["proposed_action"] = "review",
): Readonly<EntityMatchCandidate> {
  const [left, right] = [...pair].sort((leftRecord, rightRecord) =>
    leftRecord.entity.canonical_id.localeCompare(rightRecord.entity.canonical_id),
  );
  if (left === undefined || right === undefined) {
    throw new Error("entity match candidates require two source records");
  }

  const features = sortFeatureRecord(featuresInput);
  const candidateKey = createEntityMatchCandidateKey(left.entity, right.entity);
  const candidateWithoutId = {
    candidate_key: candidateKey,
    left_entity: left.entity,
    right_entity: right.entity,
    generation_method: metadata.generation_method,
    generator_key: metadata.generator_key,
    generator_version: metadata.generator_version,
    features,
    score,
    proposed_action: proposedAction,
    decision: "proposed" as const,
    review: {
      status: "pending" as const,
      requested_by: context.recorded_by,
      requested_at: context.recorded_at,
      required_approvals: 1,
      required_reviewer_roles: ["data_steward" as const],
      separation_of_duties: true,
      approvals: [],
      rejection_reason: null,
    },
    evidence_revision_ids: sortedUnique([
      ...left.evidence_revision_ids,
      ...right.evidence_revision_ids,
    ]),
    security_labels: sortedUnique([...left.security_labels, ...right.security_labels]),
    supersedes_candidate_id: null,
    recorded_at: context.recorded_at,
    recorded_by: context.recorded_by,
  };
  const candidateId = deterministicUuid(
    `entity-match-candidate:${canonicalSha256(candidateWithoutId)}`,
  );

  return deepFreeze(
    EntityMatchCandidateSchema.parse({
      candidate_id: candidateId,
      ...candidateWithoutId,
    }),
  );
}

export interface ReferralMatchCandidateInput {
  readonly retired: EntityMatchSourceRecord;
  readonly surviving: EntityMatchSourceRecord;
  readonly generator_key: string;
  readonly generator_version: string;
  /** The governed values both records share, which justified the referral. */
  readonly matched_features: Readonly<Record<string, EntityMatchFeatureValue>>;
  /** Per-record orientation values, keyed without the `reference.` prefix or side suffix. */
  readonly reference_features?: Readonly<{
    retired: Readonly<Record<string, EntityMatchFeatureValue>>;
    surviving: Readonly<Record<string, EntityMatchFeatureValue>>;
  }>;
  readonly recorded_at: string;
  readonly recorded_by: string;
}

/**
 * A governed-rule referral: two records that share no source identifier but agree on governed
 * values a steward should compare. It proposes linking `retired` onto `surviving`, and only a
 * steward's approval does so; the candidate itself merges nothing.
 */
export function createReferralMatchCandidate(
  input: ReferralMatchCandidateInput,
): Readonly<EntityMatchCandidate> {
  const context = CandidateGenerationContextSchema.parse({
    recorded_at: input.recorded_at,
    recorded_by: input.recorded_by,
  });
  const retired = EntityMatchSourceRecordSchema.parse(input.retired);
  const surviving = EntityMatchSourceRecordSchema.parse(input.surviving);
  const leftIsRetired =
    retired.entity.canonical_id.localeCompare(surviving.entity.canonical_id) < 0;
  const features: Record<string, EntityMatchFeatureValue> = {
    ...input.matched_features,
    [APPROVED_LINK_SURVIVOR_FEATURE]: surviving.entity.canonical_id,
  };
  for (const [side, values] of [
    [leftIsRetired ? "left" : "right", input.reference_features?.retired ?? {}],
    [leftIsRetired ? "right" : "left", input.reference_features?.surviving ?? {}],
  ] as const) {
    for (const [key, value] of Object.entries(values)) {
      features[`${REFERENCE_FEATURE_PREFIX}${key}.${side}`] = value;
    }
  }
  return createGeneratedCandidate(
    [retired, surviving],
    {
      generation_method: "governed_rule",
      generator_key: input.generator_key,
      generator_version: input.generator_version,
    },
    features,
    null,
    context,
    "merge",
  );
}

function parseRecords(
  recordsInput: readonly EntityMatchSourceRecord[],
): readonly EntityMatchSourceRecord[] {
  const records = recordsInput.map((record) =>
    deepFreeze(EntityMatchSourceRecordSchema.parse(record)),
  );
  const canonicalIds = records.map((record) => record.entity.canonical_id);
  if (new Set(canonicalIds).size !== canonicalIds.length) {
    throw new Error("entity match source records require unique canonical entity IDs");
  }
  return records.sort((left, right) =>
    left.entity.canonical_id.localeCompare(right.entity.canonical_id),
  );
}

function parseProbabilisticModel(
  generator: ProbabilisticEntityMatchGenerator,
): ProbabilisticEntityMatchModel {
  return ProbabilisticEntityMatchModelSchema.parse({
    generator_key: generator.generator_key,
    generator_version: generator.generator_version,
    blocking_feature_keys: generator.blocking_feature_keys,
    minimum_score: generator.minimum_score,
  });
}

/**
 * Generates review-only match proposals. Inputs must contain governed, normalized feature values;
 * this function never emits aliases, crosswalks, merge records, or approved decisions.
 */
export function generateEntityMatchCandidates(
  input: GenerateEntityMatchCandidatesInput,
): readonly Readonly<EntityMatchCandidate>[] {
  const context = CandidateGenerationContextSchema.parse({
    recorded_at: input.recorded_at,
    recorded_by: input.recorded_by,
  });
  const records = parseRecords(input.records);
  const rules = (input.deterministic_rules ?? [])
    .map((rule) => DeterministicEntityMatchRuleSchema.parse(rule))
    .sort((left, right) => {
      const methodOrder =
        Number(right.generation_method === "exact_identifier") -
        Number(left.generation_method === "exact_identifier");
      if (methodOrder !== 0) return methodOrder;
      const keyOrder = left.generator_key.localeCompare(right.generator_key);
      if (keyOrder !== 0) return keyOrder;
      const versionOrder = left.generator_version.localeCompare(right.generator_version);
      if (versionOrder !== 0) return versionOrder;
      return canonicalSha256(left.match_feature_keys).localeCompare(
        canonicalSha256(right.match_feature_keys),
      );
    });

  const candidatesByPair = new Map<string, Readonly<EntityMatchCandidate>>();
  for (const rule of rules) {
    for (const pair of collectBlockedPairs(records, rule.match_feature_keys)) {
      const candidateKey = createEntityMatchCandidateKey(pair[0].entity, pair[1].entity);
      if (candidatesByPair.has(candidateKey)) continue;
      const conflicts = conflictingFeatures(pair, rule.conflicting_feature_keys);
      candidatesByPair.set(
        candidateKey,
        createGeneratedCandidate(
          pair,
          {
            generation_method: rule.generation_method,
            generator_key: rule.generator_key,
            generator_version: rule.generator_version,
          },
          { ...deterministicFeatures(pair[0], rule.match_feature_keys), ...conflicts },
          rule.generation_method === "exact_identifier" ? 1 : null,
          context,
          Object.keys(conflicts).length > 0
            ? "keep_separate"
            : rule.generation_method === "exact_identifier"
              ? "merge"
              : "review",
        ),
      );
    }
  }

  if (input.probabilistic_generator !== undefined) {
    const generator = input.probabilistic_generator;
    const model = parseProbabilisticModel(generator);
    for (const pair of collectBlockedPairs(records, model.blocking_feature_keys)) {
      const candidateKey = createEntityMatchCandidateKey(pair[0].entity, pair[1].entity);
      if (candidatesByPair.has(candidateKey)) continue;
      const scored = generator.score_pair(pair[0], pair[1]);
      if (scored === null) continue;
      const result = ProbabilisticEntityMatchScoreSchema.parse(scored);
      if (result.score < model.minimum_score) continue;
      candidatesByPair.set(
        candidateKey,
        createGeneratedCandidate(
          pair,
          {
            generation_method: "probabilistic_model",
            generator_key: model.generator_key,
            generator_version: model.generator_version,
          },
          result.features,
          result.score,
          context,
        ),
      );
    }
  }

  return deepFreeze(
    [...candidatesByPair.values()].sort((left, right) =>
      left.candidate_key.localeCompare(right.candidate_key),
    ),
  );
}
