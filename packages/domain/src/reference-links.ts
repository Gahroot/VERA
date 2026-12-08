import { z } from "zod";
import { DomainEntityTypeSchema } from "./ontology.js";
import {
  createRelationshipKey,
  type RelationshipAssertion,
  RelationshipAssertionSchema,
} from "./relationship-assertions.js";
import { RelationshipPredicateKeySchema } from "./relationship-predicates.js";
import { deterministicUuid } from "./semantic-key.js";

/**
 * Text references turned into relationship edges, and the steward decisions on them.
 *
 * A rule in `catalog/relationships/reference-link-rules.v1.json` names a text predicate on one
 * record type whose value identifies another record. An exact code match publishes a `verified`
 * edge; a name match publishes an `unreviewed` suggestion that linked reads never follow. A steward
 * decision is an amendment on the same relationship (`approved` or `rejected`) that outranks the
 * suggestion; nothing is ever edited in place.
 *
 * An `exact_code_list` rule reads one parenthesized group of codes inside a name ("100 & 200
 * Example Rd (zzcl100 & zzcl200)"). It links the record to every coded target only when
 * each code names exactly one target; if any code names none or several, nothing is linked.
 */

export const REFERENCE_LINK_TRANSFORMER = "vera.reference-link";
export const REFERENCE_LINK_REVIEW_TRANSFORMER = "vera.reference-link-review";
export const REFERENCE_LINK_VERSION = "1.0.0";
/** Outranks the suggestion (priority 0) under the bitemporal winner's ordering. */
export const REFERENCE_LINK_REVIEW_PRIORITY = 100;

/** How an `exact_code_list` rule finds codes inside a name. */
export const ReferenceCodeListSchema = z
  .object({
    /** Each code, lowercased and unquoted, must match this whole pattern. */
    code_pattern: z
      .string()
      .min(1)
      .refine((pattern) => {
        try {
          new RegExp(pattern, "u");
          return true;
        } catch {
          return false;
        }
      }, "code_pattern must be a valid regular expression"),
    /** Literal separators between codes inside the group, such as "&" and ",". */
    separators: z.array(z.string().min(1).max(8)).min(1).max(8),
  })
  .strict();

export const ReferenceLinkRuleSchema = z
  .object({
    rule_key: z.string().regex(/^[a-z][a-z0-9_.-]*$/u),
    rule_version: z.string().regex(/^\d+\.\d+\.\d+$/u),
    description: z.string().min(1),
    /** Where the rule's evidence came from (a profile run, a checked-in fixture). */
    evidence: z.string().min(1),
    match: z.enum(["exact_code", "exact_code_list", "name"]),
    code_list: ReferenceCodeListSchema.optional(),
    reference: z
      .object({
        entity_type: DomainEntityTypeSchema,
        source_key: z.string().min(1),
        predicate_key: z.string().min(1),
      })
      .strict(),
    target: z
      .object({
        entity_type: DomainEntityTypeSchema,
        predicate_keys: z.array(z.string().min(1)).min(1).max(8),
        /** Only targets whose code fact came from this source count (e.g. the Yardi ledger). */
        source_key: z.string().min(1).optional(),
      })
      .strict(),
    link: z
      .object({
        predicate_key: RelationshipPredicateKeySchema,
        predicate_version: z.string().regex(/^\d+\.\d+\.\d+$/u),
        reference_is: z.enum(["subject", "object"]),
      })
      .strict(),
    max_targets_per_record: z.number().int().min(1).max(16),
  })
  .strict()
  .superRefine((rule, context) => {
    if ((rule.match === "exact_code_list") !== (rule.code_list !== undefined)) {
      context.addIssue({
        code: "custom",
        message: "code_list is required for, and only for, an exact_code_list rule",
        path: ["code_list"],
      });
    }
  });

export const ReferenceLinkCatalogSchema = z
  .object({
    schema_version: z.literal("1.0"),
    catalog_key: z.string().min(1),
    version: z.string().min(1),
    effective_date: z.string().min(1),
    policy: z.string().min(1),
    rules: z.array(ReferenceLinkRuleSchema).min(1),
  })
  .strict()
  .superRefine((catalog, context) => {
    const keys = catalog.rules.map((rule) => rule.rule_key);
    if (new Set(keys).size !== keys.length) {
      context.addIssue({ code: "custom", message: "rule keys must be unique", path: ["rules"] });
    }
  });

export type ReferenceLinkRuleDefinition = z.infer<typeof ReferenceLinkRuleSchema>;
export type ReferenceLinkCatalog = z.infer<typeof ReferenceLinkCatalogSchema>;
export type ReferenceCodeList = z.infer<typeof ReferenceCodeListSchema>;
export type ReferenceLinkMatchKind = ReferenceLinkRuleDefinition["match"];

/** Review state of a newly proposed reference link: exact codes are verified, names suggested. */
export function referenceLinkReviewState(match: ReferenceLinkMatchKind): "verified" | "unreviewed" {
  return match === "name" ? "unreviewed" : "verified";
}

/** A code compared case-insensitively, without surrounding quotes or whitespace. */
export function normalizeReferenceCode(value: string): string {
  return value.replace(/^[\s"']+|[\s"']+$/gu, "").toLowerCase();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * The codes in a name's single parenthesized group, normalized and de-duplicated in order, or
 * `null` when the name has no group, several groups, or a group that is not a list of codes
 * ("Tranche A"). Never guesses: one token that is not a code makes the whole group not a list.
 */
export function parseReferenceCodeList(
  value: string,
  codeList: ReferenceCodeList,
): string[] | null {
  const groups = [...value.matchAll(/\(([^()]*)\)/gu)];
  if (groups.length !== 1 || /[()]/u.test(value.replace(/\([^()]*\)/gu, ""))) return null;
  const inner = groups[0]?.[1] ?? "";
  const separator = new RegExp(codeList.separators.map(escapeRegExp).join("|"), "u");
  const pattern = new RegExp(`^(?:${codeList.code_pattern})$`, "u");
  const codes: string[] = [];
  for (const token of inner.split(separator)) {
    const code = normalizeReferenceCode(token);
    if (!pattern.test(code)) return null;
    if (!codes.includes(code)) codes.push(code);
  }
  return codes.length === 0 ? null : codes;
}

export type ReferenceCodeListResolution =
  | { readonly status: "skipped" }
  | { readonly status: "unmatched"; readonly codes: string[]; readonly unmatched_codes: string[] }
  | {
      readonly status: "over_cap";
      readonly codes: string[];
      readonly ambiguous_codes: string[];
      readonly target_count: number;
    }
  | {
      readonly status: "matched";
      readonly codes: string[];
      /** One per distinct target, in code order. */
      readonly targets: { readonly code: string; readonly target_entity_id: string }[];
    };

/**
 * Resolves a name's code list against the targets each normalized code names (canonical ids).
 * All or nothing: a code naming several targets makes the record `over_cap`; otherwise a code
 * naming none makes it `unmatched`; only when every code names exactly one target is it matched.
 */
export function resolveReferenceCodeList(input: {
  readonly value: string;
  readonly codeList: ReferenceCodeList;
  readonly maxTargets: number;
  readonly targetsByCode: ReadonlyMap<string, readonly string[]>;
}): ReferenceCodeListResolution {
  const codes = parseReferenceCodeList(input.value, input.codeList);
  if (codes === null) return { status: "skipped" };
  const resolved = codes.map((code) => ({
    code,
    targets: [...new Set(input.targetsByCode.get(code) ?? [])].sort(),
  }));
  const ambiguous = resolved.filter(({ targets }) => targets.length > 1);
  const distinct = new Set(resolved.flatMap(({ targets }) => targets));
  if (ambiguous.length > 0 || distinct.size > input.maxTargets) {
    return {
      status: "over_cap",
      codes,
      ambiguous_codes: ambiguous.map(({ code }) => code),
      target_count: distinct.size,
    };
  }
  const unmatched = resolved.filter(({ targets }) => targets.length === 0);
  if (unmatched.length > 0) {
    return { status: "unmatched", codes, unmatched_codes: unmatched.map(({ code }) => code) };
  }
  const seen = new Set<string>();
  const targets: { code: string; target_entity_id: string }[] = [];
  for (const {
    code,
    targets: [target],
  } of resolved) {
    if (target === undefined || seen.has(target)) continue;
    seen.add(target);
    targets.push({ code, target_entity_id: target });
  }
  return { status: "matched", codes, targets };
}

export interface ReferenceLinkMatch {
  readonly reference_entity_id: string;
  readonly target_entity_id: string;
  readonly source_revision_id: string;
  readonly source_key: string;
  readonly lineage_roots: readonly string[];
  readonly evidence_ids: readonly string[];
  readonly effective_start: string;
  readonly observed_at: string;
  readonly security_labels: readonly string[];
}

/**
 * The edge a rule proposes for one match. Its id depends only on the rule, the revision the text
 * came from and the two records, so a re-run of the same data proposes the identical assertion.
 */
export function createReferenceLinkAssertion(input: {
  readonly rule: ReferenceLinkRuleDefinition;
  readonly match: ReferenceLinkMatch;
  readonly recordedAt: string;
}): RelationshipAssertion {
  const { rule, match } = input;
  const reference = {
    kind: "entity" as const,
    entity_id: match.reference_entity_id,
    entity_type: rule.reference.entity_type,
  };
  const target = {
    kind: "entity" as const,
    entity_id: match.target_entity_id,
    entity_type: rule.target.entity_type,
  };
  const [subject, object] =
    rule.link.reference_is === "subject" ? [reference, target] : [target, reference];
  return RelationshipAssertionSchema.parse({
    assertion_id: deterministicUuid(
      `reference-link:${rule.rule_key}:${rule.rule_version}:${match.source_revision_id}:${match.reference_entity_id}:${match.target_entity_id}`,
    ),
    relationship_key: createRelationshipKey(subject, rule.link.predicate_key, object),
    subject,
    predicate_key: rule.link.predicate_key,
    predicate_version: rule.link.predicate_version,
    object,
    assertion_state: "asserted",
    effective_interval: { start: match.effective_start, end: null },
    source_revision_id: match.source_revision_id,
    source_key: match.source_key,
    evidence_ids: [...match.evidence_ids],
    lineage: {
      producer_source_key: match.source_key,
      carrier_source_key: match.source_key,
      transformer_keys: [`${REFERENCE_LINK_TRANSFORMER}:${rule.rule_key}`],
      lineage_roots: [...match.lineage_roots],
    },
    observed_at: match.observed_at,
    recorded_at: input.recordedAt,
    extraction_version: rule.rule_version,
    normalization_version: REFERENCE_LINK_VERSION,
    review_state: referenceLinkReviewState(rule.match),
    security_labels: [...match.security_labels],
    amendment_priority: 0,
    supersedes_assertion_id: null,
  });
}

/**
 * A steward's decision on a suggested link: an amendment of the same relationship that outranks
 * the suggestion. Approval makes linked reads follow it; rejection keeps it unfollowed and stops
 * the rule proposing it again. The decision cites the suggestion's own evidence and revision; who
 * decided is recorded in the audit log, not in the edge. Other suggestion families (loan document
 * links) name their own review transformer, so their decisions stay distinguishable.
 */
export function createReferenceLinkDecision(input: {
  readonly suggestion: RelationshipAssertion;
  readonly decision: "approved" | "rejected";
  readonly decidedBy: string;
  readonly decidedAt: string;
  readonly reviewTransformer?: string;
}): RelationshipAssertion {
  const { suggestion } = input;
  if (suggestion.review_state !== "unreviewed") {
    throw new Error("only an unreviewed suggestion can be decided");
  }
  return RelationshipAssertionSchema.parse({
    ...suggestion,
    assertion_id: deterministicUuid(
      `reference-link-decision:${suggestion.assertion_id}:${input.decision}:${input.decidedBy}:${input.decidedAt}`,
    ),
    lineage: {
      ...suggestion.lineage,
      transformer_keys: [
        ...suggestion.lineage.transformer_keys,
        input.reviewTransformer ?? REFERENCE_LINK_REVIEW_TRANSFORMER,
      ],
    },
    recorded_at: input.decidedAt,
    review_state: input.decision,
    amendment_priority: REFERENCE_LINK_REVIEW_PRIORITY,
    supersedes_assertion_id: suggestion.assertion_id,
  });
}
