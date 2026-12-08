import { NonEmptyKeySchema, VersionSchema } from "@vera/contracts";
import { z } from "zod";
import { DOMAIN_ENTITY_TYPES, type DomainEntityType, DomainEntityTypeSchema } from "./ontology.js";
import { deepFreeze } from "./typed-value.js";

export const RELATIONSHIP_PREDICATE_CATALOG_KEY = "vera.relationship-predicates";

/**
 * Published catalog versions are immutable. A new predicate ships as a new version; every already
 * recorded assertion keeps resolving against the exact version it cites.
 */
export const RELATIONSHIP_PREDICATE_CATALOG_VERSIONS = [
  "1.0.0",
  "1.1.0",
  "1.2.0",
  "1.3.0",
  "1.4.0",
  "1.5.0",
  "1.6.0",
] as const;
export const RELATIONSHIP_PREDICATE_VERSION = "1.6.0";

type RelationshipPredicateCatalogVersion = (typeof RELATIONSHIP_PREDICATE_CATALOG_VERSIONS)[number];

/** Published versions are ordered, so "from version X on" reads as a catalog-index comparison. */
const publishedSince = (
  version: RelationshipPredicateCatalogVersion,
  since: RelationshipPredicateCatalogVersion,
): boolean =>
  RELATIONSHIP_PREDICATE_CATALOG_VERSIONS.indexOf(version) >=
  RELATIONSHIP_PREDICATE_CATALOG_VERSIONS.indexOf(since);

const RELATIONSHIP_PREDICATE_KEYS_1_0_0 = [
  "manages",
  "owns",
  "occupies",
  "leases",
  "secures",
  "tracks",
  "borrows",
  "lends",
  "amends",
  "governs",
  "belongs-to",
  "sourced-from",
] as const;

const RELATIONSHIP_PREDICATE_KEYS_1_1_0 = [
  ...RELATIONSHIP_PREDICATE_KEYS_1_0_0,
  "canonical-identity",
] as const;

const RELATIONSHIP_PREDICATE_KEYS_1_4_0 = [...RELATIONSHIP_PREDICATE_KEYS_1_1_0, "funds"] as const;

export const RELATIONSHIP_PREDICATE_KEYS = [
  ...RELATIONSHIP_PREDICATE_KEYS_1_4_0,
  "documents",
] as const;

export const RelationshipPredicateKeySchema = z.enum(RELATIONSHIP_PREDICATE_KEYS);

/**
 * The exact predicate set each published version contains. A published version is immutable, so a
 * document claiming that version must carry precisely these predicates.
 */
const PREDICATE_KEYS_BY_CATALOG_VERSION: Readonly<
  Record<
    (typeof RELATIONSHIP_PREDICATE_CATALOG_VERSIONS)[number],
    readonly (typeof RELATIONSHIP_PREDICATE_KEYS)[number][]
  >
> = Object.freeze({
  "1.0.0": RELATIONSHIP_PREDICATE_KEYS_1_0_0,
  "1.1.0": RELATIONSHIP_PREDICATE_KEYS_1_1_0,
  "1.2.0": RELATIONSHIP_PREDICATE_KEYS_1_1_0,
  "1.3.0": RELATIONSHIP_PREDICATE_KEYS_1_1_0,
  // 1.4.0: loan draws fund the loan they advance proceeds under.
  "1.4.0": RELATIONSHIP_PREDICATE_KEYS_1_4_0,
  // 1.5.0: a Yardi construction job-detail line belongs to the ledger account and job cost code it
  // posts to, so `belongs-to` widens to project -> account. No predicate is added.
  "1.5.0": RELATIONSHIP_PREDICATE_KEYS_1_4_0,
  // 1.6.0: a document is evidenced as one of a loan's documents (ADR 0014).
  "1.6.0": RELATIONSHIP_PREDICATE_KEYS,
});

const RelationshipTextSchema = z.string().trim().min(1).max(1_000);
const EntityEndpointConstraintSchema = z
  .object({
    kind: z.literal("entity"),
    entity_types: z
      .array(DomainEntityTypeSchema)
      .min(1)
      .max(DOMAIN_ENTITY_TYPES.length)
      .refine((types) => new Set(types).size === types.length, {
        message: "entity endpoint types must be unique",
      }),
  })
  .strict();
const SourceRevisionEndpointConstraintSchema = z
  .object({ kind: z.literal("source_revision") })
  .strict();

export const RelationshipEndpointConstraintSchema = z.discriminatedUnion("kind", [
  EntityEndpointConstraintSchema,
  SourceRevisionEndpointConstraintSchema,
]);

export const RelationshipPredicateSignatureSchema = z
  .object({
    subject: RelationshipEndpointConstraintSchema,
    object: RelationshipEndpointConstraintSchema,
  })
  .strict();

export const RelationshipPredicateDefinitionSchema = z
  .object({
    predicate_key: RelationshipPredicateKeySchema,
    version: VersionSchema,
    status: z.enum(["active", "superseded"]),
    description: RelationshipTextSchema,
    usage_guidance: RelationshipTextSchema,
    inverse_reading: NonEmptyKeySchema,
    temporal_semantics: z.enum(["state", "event", "lineage"]),
    inference: z
      .object({
        symmetric: z.literal(false),
        transitive: z.literal(false),
      })
      .strict(),
    evidence_required: z.literal(true),
    signatures: z.array(RelationshipPredicateSignatureSchema).min(1).max(16),
  })
  .strict()
  .superRefine((definition, context) => {
    const signatures = definition.signatures.map((signature) => JSON.stringify(signature));
    if (new Set(signatures).size !== signatures.length) {
      context.addIssue({
        code: "custom",
        message: "predicate signatures must be unique",
        path: ["signatures"],
      });
    }
  });

export const RelationshipPredicateCatalogSchema = z
  .object({
    catalog_key: z.literal(RELATIONSHIP_PREDICATE_CATALOG_KEY),
    // Enumerated so an unpublished version cannot claim to be a governed catalog at all.
    version: z.enum(RELATIONSHIP_PREDICATE_CATALOG_VERSIONS),
    status: z.enum(["active", "superseded"]),
    predicates: z
      .array(RelationshipPredicateDefinitionSchema)
      .min(1)
      .max(RELATIONSHIP_PREDICATE_KEYS.length),
  })
  .strict()
  .superRefine((catalog, context) => {
    const predicateKeys = catalog.predicates.map((predicate) => predicate.predicate_key);
    if (new Set(predicateKeys).size !== predicateKeys.length) {
      context.addIssue({
        code: "custom",
        message: "predicate keys must be unique",
        path: ["predicates"],
      });
    }

    // Completeness is enforced against the exact set the cited version published, so a superseded
    // document can neither quietly drop a predicate nor gain one it never shipped.
    const publishedKeys = PREDICATE_KEYS_BY_CATALOG_VERSION[catalog.version];
    for (const predicateKey of publishedKeys) {
      if (!predicateKeys.includes(predicateKey)) {
        context.addIssue({
          code: "custom",
          message: `missing relationship predicate ${predicateKey}`,
          path: ["predicates"],
        });
      }
    }
    for (const predicateKey of predicateKeys) {
      if (!publishedKeys.includes(predicateKey)) {
        context.addIssue({
          code: "custom",
          message: `predicate ${predicateKey} is not published at version ${catalog.version}`,
          path: ["predicates"],
        });
      }
    }

    catalog.predicates.forEach((predicate, index) => {
      if (predicate.version !== catalog.version) {
        context.addIssue({
          code: "custom",
          message: "predicate version must equal catalog version",
          path: ["predicates", index, "version"],
        });
      }
    });
  });

export const RelationshipEndpointReferenceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("entity"), entity_type: DomainEntityTypeSchema }).strict(),
  z.object({ kind: z.literal("source_revision") }).strict(),
]);

export type RelationshipPredicateKey = z.infer<typeof RelationshipPredicateKeySchema>;
export type RelationshipEndpointConstraint = z.infer<typeof RelationshipEndpointConstraintSchema>;
export type RelationshipPredicateSignature = z.infer<typeof RelationshipPredicateSignatureSchema>;
export type RelationshipPredicateDefinition = z.infer<typeof RelationshipPredicateDefinitionSchema>;
export type RelationshipPredicateCatalog = z.infer<typeof RelationshipPredicateCatalogSchema>;
export type RelationshipEndpointReference = z.infer<typeof RelationshipEndpointReferenceSchema>;

const entityEndpoint = (...entityTypes: z.infer<typeof DomainEntityTypeSchema>[]) => ({
  kind: "entity" as const,
  entity_types: entityTypes,
});
const sourceRevisionEndpoint = () => ({ kind: "source_revision" as const });
const signature = (
  subject: RelationshipEndpointConstraint,
  object: RelationshipEndpointConstraint,
): RelationshipPredicateSignature => ({ subject, object });

type RelationshipPredicateSpec = Omit<RelationshipPredicateDefinition, "version" | "status">;

const predicate = (
  predicateKey: RelationshipPredicateKey,
  description: string,
  usageGuidance: string,
  inverseReading: string,
  temporalSemantics: "state" | "event" | "lineage",
  signatures: RelationshipPredicateSignature[],
): RelationshipPredicateSpec => ({
  predicate_key: predicateKey,
  description,
  usage_guidance: usageGuidance,
  inverse_reading: inverseReading,
  temporal_semantics: temporalSemantics,
  inference: { symmetric: false, transitive: false },
  evidence_required: true,
  signatures,
});

const PREDICATE_SPECS: readonly RelationshipPredicateSpec[] = [
  predicate(
    "manages",
    "A person or legal entity has an evidenced management responsibility for an asset, portfolio, or project.",
    "Use for an explicit management mandate only; assignment, employment, ownership, and informal involvement do not imply manages.",
    "managed-by",
    "state",
    [
      signature(
        entityEndpoint("person", "legal_entity"),
        entityEndpoint("property", "portfolio", "project"),
      ),
    ],
  ),
  predicate(
    "owns",
    "A person or legal entity holds an evidenced legal or beneficial ownership interest in a property or legal entity.",
    "The edge establishes ownership presence, not percentage, control, or authority; represent those as governed facts when available.",
    "owned-by",
    "state",
    [
      signature(
        entityEndpoint("person", "legal_entity"),
        entityEndpoint("property", "legal_entity"),
      ),
    ],
  ),
  predicate(
    "occupies",
    "A tenant role actually occupies or uses a property or suite during the asserted valid-time interval.",
    "Use for observed or operational occupancy; a contractual lease alone does not prove occupancy.",
    "occupied-by",
    "state",
    [signature(entityEndpoint("tenant"), entityEndpoint("property", "suite"))],
  ),
  predicate(
    "leases",
    "A tenant role has evidenced contractual lease rights to a property or suite during the asserted valid-time interval.",
    "Use for contractual rights and keep it distinct from actual occupancy; lease dates and economics remain facts about the lease agreement.",
    "leased-by",
    "state",
    [signature(entityEndpoint("tenant"), entityEndpoint("property", "suite"))],
  ),
  predicate(
    "secures",
    "A property serves as evidenced collateral securing a loan.",
    "The edge does not imply lien priority, collateral value, release status, or debt allocation.",
    "secured-by",
    "state",
    [signature(entityEndpoint("property"), entityEndpoint("loan"))],
  ),
  predicate(
    "tracks",
    "A governed deal record explicitly tracks a loan during the asserted valid-time interval.",
    "Use only for a source-provided deal-to-loan identifier; matching names or properties do not imply this edge.",
    "tracked-by",
    "state",
    [signature(entityEndpoint("deal"), entityEndpoint("loan"))],
  ),
  predicate(
    "borrows",
    "A borrower role is an evidenced obligor on a loan.",
    "Use the borrower role rather than its underlying party; guarantees and ownership do not imply borrowing.",
    "borrowed-by",
    "state",
    [signature(entityEndpoint("borrower"), entityEndpoint("loan"))],
  ),
  predicate(
    "lends",
    "A lender role is an evidenced financing provider on a loan.",
    "Use the lender role rather than its underlying party; servicing, syndication share, and administrative-agent status require separate facts.",
    "lent-by",
    "state",
    [signature(entityEndpoint("lender"), entityEndpoint("loan"))],
  ),
  predicate(
    "amends",
    "A document is an evidenced amendment instrument for another document, lease, or loan.",
    "Record the amendment act without overwriting the amended artifact; execution status, effective date, and changed terms remain evidenced facts.",
    "amended-by",
    "event",
    [signature(entityEndpoint("document"), entityEndpoint("document", "lease", "loan"))],
  ),
  predicate(
    "governs",
    "A covenant establishes an evidenced obligation, restriction, reporting requirement, or test governing a loan.",
    "The edge attaches the covenant to the loan; thresholds, testing periods, compliance results, and waiver state remain facts.",
    "governed-by",
    "state",
    [signature(entityEndpoint("covenant"), entityEndpoint("loan"))],
  ),
  predicate(
    "belongs-to",
    "A governed record is an explicitly evidenced member or contained part of another governed record.",
    "Use only for source-provided collection, hierarchy, or containment membership; do not infer legal ownership, management, or security from membership.",
    "contains",
    "state",
    [
      signature(entityEndpoint("property"), entityEndpoint("property", "portfolio")),
      signature(entityEndpoint("project"), entityEndpoint("property", "project")),
      signature(entityEndpoint("lease"), entityEndpoint("property", "suite")),
      signature(entityEndpoint("tenant"), entityEndpoint("lease")),
      signature(entityEndpoint("suite"), entityEndpoint("property")),
    ],
  ),
  predicate(
    "sourced-from",
    "A domain entity identity or classification is evidenced by a specific immutable source revision.",
    "Use for explicit entity lineage only; it never substitutes for assertion evidence, source coverage, authority policy, or security labels.",
    "source-of",
    "lineage",
    [signature(entityEndpoint(...DOMAIN_ENTITY_TYPES), sourceRevisionEndpoint())],
  ),
  predicate(
    "canonical-identity",
    "A source-native entity record denotes the same real-world entity as an evidenced canonical entity.",
    "Publish only from an exact governed source-native identifier crosswalk; matching names, addresses, or scores never justify this edge, and it never merges the two records or bypasses identity review.",
    "canonical-identity-of",
    "lineage",
    [signature(entityEndpoint("property"), entityEndpoint("property"))],
  ),
  predicate(
    "funds",
    "A loan draw is an evidenced advance of proceeds under a loan.",
    "Use only for a source-provided draw-to-loan link; draw amount, date, and cumulative funding remain facts, and matching amounts or dates never imply this edge.",
    "funded-by",
    "state",
    [signature(entityEndpoint("loan-draw"), entityEndpoint("loan"))],
  ),
  predicate(
    "documents",
    "A document is an evidenced part of a loan's documentation: its note, agreement, security instrument, guaranty, amendment or another loan document.",
    "Publish only through a governed loan-document link rule; an exact attachment, byte, loan-number, borrower-and-collateral or approved-folder match is verified, and a name, alias or proposed-folder match stays unreviewed until a steward approves it. The edge says which loan a document belongs to, not its type, execution status or terms.",
    "documented-by",
    "state",
    [signature(entityEndpoint("document"), entityEndpoint("loan"))],
  ),
];

/**
 * Catalog version that first published each entity type added after 1.0.0. Earlier versions keep the
 * entity domain they shipped with, so `sourced-from` never widens an already published signature.
 */
const ENTITY_TYPE_PUBLISHED_SINCE: Readonly<
  Partial<Record<DomainEntityType, RelationshipPredicateCatalogVersion>>
> = Object.freeze({ "loan-draw": "1.4.0" });

function entityTypesPublishedAt(version: RelationshipPredicateCatalogVersion): DomainEntityType[] {
  return DOMAIN_ENTITY_TYPES.filter((entityType) => {
    const since = ENTITY_TYPE_PUBLISHED_SINCE[entityType];
    return since === undefined || publishedSince(version, since);
  });
}

/**
 * Entity types the canonical-identity edge may span, per published version. Both endpoints are
 * always the same type: identity never crosses kinds. Widening the domain is a new catalog version,
 * because an already published version keeps exactly the signatures it shipped with.
 */
const CANONICAL_IDENTITY_TYPES_BY_VERSION: Readonly<
  Record<RelationshipPredicateCatalogVersion, readonly DomainEntityType[]>
> = Object.freeze({
  "1.0.0": [],
  "1.1.0": ["property"],
  "1.2.0": ["property"],
  // 1.3.0: Yardi customer and aging rows denote one tenant through the (database, tenant) key.
  "1.3.0": ["property", "tenant"],
  "1.4.0": ["property", "tenant"],
  "1.5.0": ["property", "tenant"],
  "1.6.0": ["property", "tenant"],
});

function publishCatalog(
  version: RelationshipPredicateCatalogVersion,
): Readonly<RelationshipPredicateCatalog> {
  const publishedKeys = PREDICATE_KEYS_BY_CATALOG_VERSION[version];
  return deepFreeze(
    RelationshipPredicateCatalogSchema.parse({
      catalog_key: RELATIONSHIP_PREDICATE_CATALOG_KEY,
      version,
      status: version === RELATIONSHIP_PREDICATE_VERSION ? "active" : "superseded",
      predicates: PREDICATE_SPECS.filter((spec) => publishedKeys.includes(spec.predicate_key)).map(
        (spec) => ({
          ...spec,
          // Account parent IDs are explicit source hierarchy, not inferred ownership.
          // Keep previously published endpoint signatures unchanged.
          ...(spec.predicate_key === "belongs-to" && publishedSince(version, "1.2.0")
            ? {
                signatures: [
                  ...spec.signatures,
                  signature(entityEndpoint("account"), entityEndpoint("account")),
                  ...(publishedSince(version, "1.5.0")
                    ? [signature(entityEndpoint("project"), entityEndpoint("account"))]
                    : []),
                ],
              }
            : {}),
          ...(spec.predicate_key === "canonical-identity"
            ? {
                signatures: CANONICAL_IDENTITY_TYPES_BY_VERSION[version].map((entityType) =>
                  signature(entityEndpoint(entityType), entityEndpoint(entityType)),
                ),
              }
            : {}),
          ...(spec.predicate_key === "sourced-from"
            ? {
                signatures: [
                  signature(
                    entityEndpoint(...entityTypesPublishedAt(version)),
                    sourceRevisionEndpoint(),
                  ),
                ],
              }
            : {}),
          version,
          status: version === RELATIONSHIP_PREDICATE_VERSION ? "active" : "superseded",
        }),
      ),
    }),
  );
}

export const PUBLISHED_RELATIONSHIP_PREDICATE_CATALOGS: Readonly<
  Record<string, Readonly<RelationshipPredicateCatalog>>
> = deepFreeze(
  Object.fromEntries(
    RELATIONSHIP_PREDICATE_CATALOG_VERSIONS.map((version) => [version, publishCatalog(version)]),
  ),
);

export const RELATIONSHIP_PREDICATE_CATALOG: Readonly<RelationshipPredicateCatalog> =
  PUBLISHED_RELATIONSHIP_PREDICATE_CATALOGS[
    RELATIONSHIP_PREDICATE_VERSION
  ] as Readonly<RelationshipPredicateCatalog>;

const predicateDefinitions = new Map(
  Object.values(PUBLISHED_RELATIONSHIP_PREDICATE_CATALOGS).flatMap((catalog) =>
    catalog.predicates.map(
      (definition) => [`${definition.predicate_key}@${definition.version}`, definition] as const,
    ),
  ),
);

/**
 * Resolves a predicate at an explicit published catalog version, defaulting to the active version.
 */
export function getRelationshipPredicateDefinition(
  predicateKeyInput: string,
  versionInput: string = RELATIONSHIP_PREDICATE_VERSION,
): Readonly<RelationshipPredicateDefinition> {
  const predicateKey = RelationshipPredicateKeySchema.parse(predicateKeyInput);
  const version = VersionSchema.parse(versionInput);
  const definition = predicateDefinitions.get(`${predicateKey}@${version}`);
  if (definition === undefined) {
    throw new RangeError(`missing relationship predicate: ${predicateKey}@${version}`);
  }
  return definition;
}

function endpointMatches(
  constraint: RelationshipEndpointConstraint,
  reference: RelationshipEndpointReference,
): boolean {
  if (constraint.kind !== reference.kind) return false;
  if (constraint.kind === "source_revision") return true;
  return reference.kind === "entity" && constraint.entity_types.includes(reference.entity_type);
}

export function relationshipPredicateAllowsEndpoints(
  predicateKeyInput: string,
  subjectInput: RelationshipEndpointReference,
  objectInput: RelationshipEndpointReference,
  versionInput: string = RELATIONSHIP_PREDICATE_VERSION,
): boolean {
  const definition = getRelationshipPredicateDefinition(predicateKeyInput, versionInput);
  const subject = RelationshipEndpointReferenceSchema.parse(subjectInput);
  const object = RelationshipEndpointReferenceSchema.parse(objectInput);
  return definition.signatures.some(
    (candidate) =>
      endpointMatches(candidate.subject, subject) && endpointMatches(candidate.object, object),
  );
}
