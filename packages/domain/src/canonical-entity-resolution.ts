import { ActorSecurityLabelsSchema, UuidSchema, VersionSchema } from "@vera/contracts";
import { z } from "zod";
import { EntityResolutionReferenceSchema } from "./entity-resolution.js";
import { deepFreeze } from "./typed-value.js";

export const ENTITY_ALIAS_NORMALIZATION_VERSION = "1.0.0" as const;
export const ENTITY_REFERENCE_NORMALIZATION_VERSION = "2.0.0" as const;

const US_ADDRESS_TOKENS: Readonly<Record<string, string>> = Object.freeze({
  north: "n",
  south: "s",
  east: "e",
  west: "w",
  northeast: "ne",
  northwest: "nw",
  southeast: "se",
  southwest: "sw",
  street: "st",
  avenue: "ave",
  boulevard: "blvd",
  road: "rd",
  drive: "dr",
  lane: "ln",
  court: "ct",
  highway: "hwy",
  parkway: "pkwy",
  place: "pl",
  terrace: "ter",
  circle: "cir",
  suite: "ste",
  apartment: "apt",
});

/**
 * Spellings a search treats as the same word, both ways ("rd" and "road"). Search only: stored
 * normalized values keep whatever spelling the source used, so neither side is rewritten.
 */
const SEARCH_WORD_SPELLINGS: ReadonlyMap<string, readonly string[]> = (() => {
  const groups: string[][] = Object.entries(US_ADDRESS_TOKENS)
    .filter(([long]) => long !== "suite" && long !== "apartment")
    .map(([long, short]) => [long, short]);
  groups.push(["building", "bldg", "bld"], ["center", "ctr"], ["company", "co"]);
  const spellings = new Map<string, string[]>();
  for (const group of groups) {
    for (const word of group) {
      spellings.set(word, [...new Set([...(spellings.get(word) ?? [word]), ...group])].sort());
    }
  }
  return spellings;
})();

/** Every spelling a search treats as `word`, `word` itself included, sorted. */
export function searchWordSpellings(word: string): readonly string[] {
  return SEARCH_WORD_SPELLINGS.get(word) ?? [word];
}

/** Most spellings of one value; words past that bound stay as written. */
const MAX_VALUE_SPELLINGS = 32;

/**
 * The value with its interchangeable words ("rd"/"road", "n"/"north", "st"/"street") written each
 * way, the value itself first: "1902 n 38th st" is also "1902 n 38th street", the spelling a
 * source stored. At most {@link MAX_VALUE_SPELLINGS}; later words then stay as written.
 */
export function searchValueSpellings(normalizedValue: string): readonly string[] {
  const words = normalizedValue.split(" ");
  let spellings = [""];
  for (const word of words) {
    const all = searchWordSpellings(word);
    const options = spellings.length * all.length <= MAX_VALUE_SPELLINGS ? all : [word];
    spellings = spellings.flatMap((prefix) =>
      options.map((option) => (prefix.length === 0 ? option : `${prefix} ${option}`)),
    );
  }
  return [normalizedValue, ...spellings.filter((spelling) => spelling !== normalizedValue)];
}

const AliasValueSchema = z.string().trim().min(1).max(512);
const RequiredSecurityLabelsSchema = z.array(z.string().trim().min(1).max(128)).max(10_000);

export const CanonicalEntityLookupCandidateSchema = z
  .object({
    canonical_entity: EntityResolutionReferenceSchema,
    match_record_id: UuidSchema.nullable(),
    required_security_labels: RequiredSecurityLabelsSchema,
  })
  .strict();

export const CanonicalEntityResolutionSchema = z
  .object({
    status: z.enum(["resolved", "not_found", "ambiguous"]),
    canonical_entity: EntityResolutionReferenceSchema.nullable(),
    matched_record_ids: z.array(UuidSchema).max(10_000),
    required_security_labels: RequiredSecurityLabelsSchema,
  })
  .strict()
  .superRefine((resolution, context) => {
    if ((resolution.status === "resolved") !== (resolution.canonical_entity !== null)) {
      context.addIssue({
        code: "custom",
        message: "only a resolved lookup may disclose a canonical entity",
        path: ["canonical_entity"],
      });
    }
    if (resolution.status === "not_found" && resolution.matched_record_ids.length !== 0) {
      context.addIssue({
        code: "custom",
        message: "a not-found lookup cannot contain matching records",
        path: ["matched_record_ids"],
      });
    }
  });

export const AuthorizedCanonicalEntityResolutionSchema = z
  .object({
    status: z.enum(["resolved", "not_found", "ambiguous", "unavailable"]),
    canonical_entity: EntityResolutionReferenceSchema.nullable(),
  })
  .strict()
  .superRefine((resolution, context) => {
    if ((resolution.status === "resolved") !== (resolution.canonical_entity !== null)) {
      context.addIssue({
        code: "custom",
        message: "only an authorized resolved lookup may disclose a canonical entity",
        path: ["canonical_entity"],
      });
    }
  });

function normalizedInput(valueInput: string): string {
  return AliasValueSchema.parse(valueInput).normalize("NFKC").toLocaleLowerCase("en-US");
}

export function normalizeEntityName(valueInput: string): string {
  return normalizedInput(valueInput)
    .replace(/[.'’`-]/gu, "")
    .replace(/[^\p{L}\p{N}&]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export function normalizeEntityIdentifier(valueInput: string): string {
  return normalizedInput(valueInput).replace(/[\s./_-]+/gu, "");
}

export function normalizeUsPostalAddress(valueInput: string): string {
  const tokens = normalizedInput(valueInput)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/u);
  return tokens.map((token) => US_ADDRESS_TOKENS[token] ?? token).join(" ");
}

export function normalizeEntityReference(
  valueInput: string,
  algorithm: "name" | "identifier" | "us_address",
): string {
  if (algorithm === "identifier") return normalizeEntityIdentifier(valueInput);
  if (algorithm === "us_address") return normalizeUsPostalAddress(valueInput);
  return normalizeEntityName(valueInput);
}

/** Backward-compatible v1 exact alias normalization. */
export function normalizeEntityAlias(
  valueInput: string,
  normalizationVersionInput: string = ENTITY_ALIAS_NORMALIZATION_VERSION,
): string {
  const version = VersionSchema.parse(normalizationVersionInput);
  if (version !== ENTITY_ALIAS_NORMALIZATION_VERSION) {
    throw new RangeError(`unsupported entity alias normalization version: ${version}`);
  }
  return AliasValueSchema.parse(normalizedInput(valueInput).replace(/\s+/gu, " "));
}

export function resolveCanonicalEntityCandidates(
  candidatesInput: readonly CanonicalEntityLookupCandidate[],
): Readonly<CanonicalEntityResolution> {
  const candidates = candidatesInput.map((candidate) =>
    CanonicalEntityLookupCandidateSchema.parse(candidate),
  );
  if (candidates.length === 0) {
    return deepFreeze(
      CanonicalEntityResolutionSchema.parse({
        status: "not_found",
        canonical_entity: null,
        matched_record_ids: [],
        required_security_labels: [],
      }),
    );
  }

  const canonicalEntities = new Map<string, CanonicalEntityLookupCandidate["canonical_entity"]>();
  for (const candidate of candidates) {
    const prior = canonicalEntities.get(candidate.canonical_entity.canonical_id);
    if (prior !== undefined && prior.entity_type !== candidate.canonical_entity.entity_type) {
      throw new Error("a canonical entity ID resolved to multiple entity types");
    }
    canonicalEntities.set(candidate.canonical_entity.canonical_id, candidate.canonical_entity);
  }

  const canonicalEntity =
    canonicalEntities.size === 1 ? [...canonicalEntities.values()][0] : undefined;
  return deepFreeze(
    CanonicalEntityResolutionSchema.parse({
      status: canonicalEntity === undefined ? "ambiguous" : "resolved",
      canonical_entity: canonicalEntity ?? null,
      matched_record_ids: [
        ...new Set(
          candidates.flatMap((candidate) =>
            candidate.match_record_id === null ? [] : [candidate.match_record_id],
          ),
        ),
      ].sort(),
      required_security_labels: [
        ...new Set(candidates.flatMap((candidate) => candidate.required_security_labels)),
      ].sort(),
    }),
  );
}

export function authorizeCanonicalEntityResolution(
  resolutionInput: CanonicalEntityResolution,
  grantedSecurityLabels: readonly string[],
): Readonly<AuthorizedCanonicalEntityResolution> {
  const resolution = CanonicalEntityResolutionSchema.parse(resolutionInput);
  if (resolution.status === "not_found") {
    return deepFreeze({ status: "not_found", canonical_entity: null });
  }

  const granted = new Set(ActorSecurityLabelsSchema.parse(grantedSecurityLabels));
  if (resolution.required_security_labels.some((label) => !granted.has(label))) {
    return deepFreeze({ status: "unavailable", canonical_entity: null });
  }

  return deepFreeze(
    AuthorizedCanonicalEntityResolutionSchema.parse({
      status: resolution.status,
      canonical_entity: resolution.canonical_entity,
    }),
  );
}

export type CanonicalEntityLookupCandidate = z.infer<typeof CanonicalEntityLookupCandidateSchema>;
export type CanonicalEntityResolution = z.infer<typeof CanonicalEntityResolutionSchema>;
export type AuthorizedCanonicalEntityResolution = z.infer<
  typeof AuthorizedCanonicalEntityResolutionSchema
>;
