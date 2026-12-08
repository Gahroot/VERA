import { NonEmptyKeySchema, VersionSchema } from "@vera/contracts";
import { z } from "zod";
import { deepFreeze } from "./typed-value.js";

export const DOMAIN_ONTOLOGY_KEY = "vera.property-domain";
export const DOMAIN_ONTOLOGY_VERSION = "1.0.0";

export const DOMAIN_ENTITY_TYPES = [
  "property",
  "person",
  "portfolio",
  "legal_entity",
  "tenant",
  "lease",
  "suite",
  "loan",
  "loan-draw",
  "deal",
  "lender",
  "borrower",
  "covenant",
  "document",
  "project",
  "account",
  "reporting_period",
] as const;

export const DomainEntityTypeSchema = z.enum(DOMAIN_ENTITY_TYPES);
export const DomainEntityKindSchema = z.enum([
  "physical_asset",
  "party",
  "party_role",
  "collection",
  "agreement",
  "transaction",
  "obligation",
  "content",
  "initiative",
  "ledger",
  "time_period",
]);

const OntologyTextSchema = z.string().trim().min(1).max(1_000);
const CardinalitySchema = z
  .object({
    minimum: z.union([z.literal(0), z.literal(1)]),
    maximum: z.enum(["one", "many"]),
  })
  .strict();

export const DomainEntityDefinitionSchema = z
  .object({
    entity_type: DomainEntityTypeSchema,
    version: VersionSchema,
    title: z.string().trim().min(1).max(100),
    plural_title: z.string().trim().min(1).max(100),
    kind: DomainEntityKindSchema,
    description: OntologyTextSchema,
    identity_guidance: OntologyTextSchema,
    fact_namespace: NonEmptyKeySchema,
  })
  .strict()
  .superRefine((definition, context) => {
    if (definition.fact_namespace !== definition.entity_type) {
      context.addIssue({
        code: "custom",
        message: "fact namespace must equal the entity type",
        path: ["fact_namespace"],
      });
    }
  });

export const DomainRelationshipDefinitionSchema = z
  .object({
    relationship_key: NonEmptyKeySchema,
    version: VersionSchema,
    source_type: DomainEntityTypeSchema,
    target_types: z
      .array(DomainEntityTypeSchema)
      .min(1)
      .max(DOMAIN_ENTITY_TYPES.length)
      .refine((types) => new Set(types).size === types.length, {
        message: "target types must be unique",
      }),
    targets_per_source: CardinalitySchema,
    sources_per_target: CardinalitySchema,
    inverse_name: NonEmptyKeySchema,
    description: OntologyTextSchema,
  })
  .strict()
  .superRefine((relationship, context) => {
    if (!relationship.relationship_key.startsWith(`${relationship.source_type}.`)) {
      context.addIssue({
        code: "custom",
        message: "relationship key must be namespaced by its source type",
        path: ["relationship_key"],
      });
    }
  });

export const DomainOntologySchema = z
  .object({
    ontology_key: z.literal(DOMAIN_ONTOLOGY_KEY),
    version: VersionSchema,
    status: z.enum(["active", "superseded"]),
    entities: z.array(DomainEntityDefinitionSchema).length(DOMAIN_ENTITY_TYPES.length),
    relationships: z.array(DomainRelationshipDefinitionSchema).min(1).max(100),
  })
  .strict()
  .superRefine((ontology, context) => {
    const entityTypes = ontology.entities.map((entity) => entity.entity_type);
    const uniqueEntityTypes = new Set(entityTypes);
    if (uniqueEntityTypes.size !== entityTypes.length) {
      context.addIssue({
        code: "custom",
        message: "entity types must be unique",
        path: ["entities"],
      });
    }

    for (const entityType of DOMAIN_ENTITY_TYPES) {
      if (!uniqueEntityTypes.has(entityType)) {
        context.addIssue({
          code: "custom",
          message: `missing entity definition for ${entityType}`,
          path: ["entities"],
        });
      }
    }

    const relationshipKeys = ontology.relationships.map(
      (relationship) => relationship.relationship_key,
    );
    if (new Set(relationshipKeys).size !== relationshipKeys.length) {
      context.addIssue({
        code: "custom",
        message: "relationship keys must be unique",
        path: ["relationships"],
      });
    }

    ontology.entities.forEach((entity, index) => {
      if (entity.version !== ontology.version) {
        context.addIssue({
          code: "custom",
          message: "entity definition version must equal ontology version",
          path: ["entities", index, "version"],
        });
      }
    });
    ontology.relationships.forEach((relationship, index) => {
      if (relationship.version !== ontology.version) {
        context.addIssue({
          code: "custom",
          message: "relationship definition version must equal ontology version",
          path: ["relationships", index, "version"],
        });
      }
    });
  });

export type DomainEntityType = z.infer<typeof DomainEntityTypeSchema>;
export type DomainEntityKind = z.infer<typeof DomainEntityKindSchema>;
export type DomainEntityDefinition = z.infer<typeof DomainEntityDefinitionSchema>;
export type DomainRelationshipDefinition = z.infer<typeof DomainRelationshipDefinitionSchema>;
export type DomainOntology = z.infer<typeof DomainOntologySchema>;

const entity = (
  entityType: DomainEntityType,
  title: string,
  pluralTitle: string,
  kind: DomainEntityKind,
  description: string,
  identityGuidance: string,
): DomainEntityDefinition => ({
  entity_type: entityType,
  version: DOMAIN_ONTOLOGY_VERSION,
  title,
  plural_title: pluralTitle,
  kind,
  description,
  identity_guidance: identityGuidance,
  fact_namespace: entityType,
});

const cardinality = (maximum: "one" | "many") => ({ minimum: 0 as const, maximum });

const relationship = (
  relationshipKey: string,
  sourceType: DomainEntityType,
  targetTypes: DomainEntityType[],
  targetsPerSource: "one" | "many",
  sourcesPerTarget: "one" | "many",
  inverseName: string,
  description: string,
): DomainRelationshipDefinition => ({
  relationship_key: relationshipKey,
  version: DOMAIN_ONTOLOGY_VERSION,
  source_type: sourceType,
  target_types: targetTypes,
  targets_per_source: cardinality(targetsPerSource),
  sources_per_target: cardinality(sourcesPerTarget),
  inverse_name: inverseName,
  description,
});

export const DOMAIN_ONTOLOGY: Readonly<DomainOntology> = deepFreeze(
  DomainOntologySchema.parse({
    ontology_key: DOMAIN_ONTOLOGY_KEY,
    version: DOMAIN_ONTOLOGY_VERSION,
    status: "active",
    entities: [
      entity(
        "property",
        "Property",
        "Properties",
        "physical_asset",
        "A real-property asset, parcel, building, or managed site at the property reporting grain.",
        "Keep the same identity through renames; split physically or legally distinct assets when a source provides stable identifiers for each.",
      ),
      entity(
        "person",
        "Person",
        "People",
        "party",
        "A natural person relevant to ownership, operations, financing, tenancy, or projects.",
        "Resolve people with source-scoped person identifiers; names and email addresses are attributes, not durable identities.",
      ),
      entity(
        "portfolio",
        "Portfolio",
        "Portfolios",
        "collection",
        "A governed grouping of properties or investments used for ownership, management, or reporting.",
        "Use the source's stable portfolio identifier and do not merge portfolios merely because their memberships currently match.",
      ),
      entity(
        "legal_entity",
        "Legal entity",
        "Legal entities",
        "party",
        "A corporation, partnership, trust, fund, or other juridical organization.",
        "Prefer registration or source master-data identifiers; legal name changes do not create a new entity.",
      ),
      entity(
        "tenant",
        "Tenant",
        "Tenants",
        "party_role",
        "A tenancy role held by a person or legal entity and referenced by lease and occupancy records.",
        "Preserve a source tenant-role identifier and link the role to its underlying party; do not use the party name as identity.",
      ),
      entity(
        "lease",
        "Lease",
        "Leases",
        "agreement",
        "An agreement granting occupancy or use rights for property or suites over time.",
        "Use the source lease identifier; amendments and renewals remain the same lease unless the source creates a new agreement identity.",
      ),
      entity(
        "suite",
        "Suite",
        "Suites",
        "physical_asset",
        "A leasable or occupiable subdivision of a property, including units and spaces.",
        "Scope source suite identifiers to their containing property when they are not globally unique.",
      ),
      entity(
        "loan",
        "Loan",
        "Loans",
        "agreement",
        "A debt financing agreement, facility, or mortgage associated with one or more assets.",
        "Use the lender, servicer, or source system's stable loan identifier; do not identify a loan from balance or terms.",
      ),
      entity(
        "loan-draw",
        "Loan draw",
        "Loan draws",
        "transaction",
        "A single advance of loan proceeds disbursed against a loan commitment (for example a construction draw).",
        "Use the lender's or servicer's draw number scoped to its loan; amount and date never establish identity.",
      ),
      entity(
        "deal",
        "Deal",
        "Deals",
        "initiative",
        "A governed financing workflow record that tracks a prospective or active loan transaction.",
        "Use the deal system's stable identifier; status, terms, and linked loans do not establish identity.",
      ),
      entity(
        "lender",
        "Lender",
        "Lenders",
        "party_role",
        "A financing-provider role held by a person or legal entity for one or more loans.",
        "Keep the lender role distinct from the underlying party so role-specific facts and source identifiers remain addressable.",
      ),
      entity(
        "borrower",
        "Borrower",
        "Borrowers",
        "party_role",
        "A financing-obligor role held by a person or legal entity for one or more loans.",
        "Keep the borrower role distinct from the underlying party so role-specific facts and source identifiers remain addressable.",
      ),
      entity(
        "covenant",
        "Covenant",
        "Covenants",
        "obligation",
        "A contractual obligation, restriction, reporting requirement, or financial test attached to a loan.",
        "Use the source covenant identifier scoped to its loan; repeated tests across reporting periods remain facts about one covenant.",
      ),
      entity(
        "document",
        "Document",
        "Documents",
        "content",
        "A logical content artifact such as a lease, statement, report, drawing, or correspondence item.",
        "Identify the logical document separately from immutable source-object revisions and evidence fragments.",
      ),
      entity(
        "project",
        "Project",
        "Projects",
        "initiative",
        "A coordinated capital, maintenance, development, or operational initiative.",
        "Use the project system's stable identifier; phases are facts or separate projects only when independently identified upstream.",
      ),
      entity(
        "account",
        "Account",
        "Accounts",
        "ledger",
        "An accounting or reporting ledger account, not a user login or bank account.",
        "Use the chart-of-accounts code within its source ledger scope; preserve distinct ledgers even when account codes match.",
      ),
      entity(
        "reporting_period",
        "Reporting period",
        "Reporting periods",
        "time_period",
        "A named fiscal or calendar interval used to organize accounting and performance facts.",
        "Identify by calendar, period kind, and boundaries within the governing reporting scope; labels alone are not durable identities.",
      ),
    ],
    relationships: [
      relationship(
        "portfolio.contains_property",
        "portfolio",
        ["property"],
        "many",
        "many",
        "member_of_portfolio",
        "Associates a governed portfolio with its property members.",
      ),
      relationship(
        "legal_entity.owns_property",
        "legal_entity",
        ["property"],
        "many",
        "many",
        "owned_by",
        "Associates legal owners with properties without asserting ownership percentage.",
      ),
      relationship(
        "property.contains_suite",
        "property",
        ["suite"],
        "many",
        "one",
        "located_in_property",
        "Places a suite within its canonical containing property.",
      ),
      relationship(
        "person.associated_with_legal_entity",
        "person",
        ["legal_entity"],
        "many",
        "many",
        "associated_person",
        "Records a business association without implying employment, ownership, or authority.",
      ),
      relationship(
        "tenant.represents_party",
        "tenant",
        ["person", "legal_entity"],
        "one",
        "many",
        "tenant_role",
        "Links a tenant role to the natural or legal party that holds it.",
      ),
      relationship(
        "lease.has_tenant",
        "lease",
        ["tenant"],
        "many",
        "many",
        "party_to_lease",
        "Associates a lease with each tenant role party to it.",
      ),
      relationship(
        "lease.demises_space",
        "lease",
        ["suite", "property"],
        "many",
        "many",
        "demised_by_lease",
        "Associates a lease with its demised suites or whole property.",
      ),
      relationship(
        "deal.tracks_loan",
        "deal",
        ["loan"],
        "one",
        "many",
        "tracked_by_deal",
        "Links a deal workflow record to the loan identifier explicitly supplied by its source.",
      ),
      relationship(
        "loan.has_lender",
        "loan",
        ["lender"],
        "many",
        "many",
        "lender_on_loan",
        "Associates a loan with its lender roles.",
      ),
      relationship(
        "loan.has_borrower",
        "loan",
        ["borrower"],
        "many",
        "many",
        "borrower_on_loan",
        "Associates a loan with its borrower roles.",
      ),
      relationship(
        "lender.represents_party",
        "lender",
        ["person", "legal_entity"],
        "one",
        "many",
        "lender_role",
        "Links a lender role to the natural or legal party that holds it.",
      ),
      relationship(
        "borrower.represents_party",
        "borrower",
        ["person", "legal_entity"],
        "one",
        "many",
        "borrower_role",
        "Links a borrower role to the natural or legal party that holds it.",
      ),
      relationship(
        "loan.secured_by_property",
        "loan",
        ["property"],
        "many",
        "many",
        "secures_loan",
        "Associates collateral properties with a loan without asserting lien priority or allocation.",
      ),
      relationship(
        "loan.governed_by_covenant",
        "loan",
        ["covenant"],
        "many",
        "one",
        "governs_loan",
        "Attaches a covenant definition to its governing loan.",
      ),
      relationship(
        "loan.funded_by_draw",
        "loan",
        ["loan-draw"],
        "many",
        "one",
        "funds_loan",
        "Attaches each advance of loan proceeds to the loan under which it was disbursed.",
      ),
      relationship(
        "document.describes_entity",
        "document",
        DOMAIN_ENTITY_TYPES.filter((type) => type !== "document"),
        "many",
        "many",
        "described_by_document",
        "Links a logical document to domain entities that it substantively describes.",
      ),
      relationship(
        "project.affects_asset",
        "project",
        ["property", "portfolio", "suite"],
        "many",
        "many",
        "affected_by_project",
        "Associates an initiative with the assets or portfolio it affects.",
      ),
      relationship(
        "person.assigned_to_project",
        "person",
        ["project"],
        "many",
        "many",
        "assigned_person",
        "Associates people with projects without implying a specific responsibility.",
      ),
      relationship(
        "account.scoped_to_entity",
        "account",
        ["property", "portfolio", "legal_entity", "project", "loan"],
        "many",
        "many",
        "reporting_account",
        "Places a ledger account in one or more domain reporting scopes.",
      ),
      relationship(
        "account.has_reporting_period",
        "account",
        ["reporting_period"],
        "many",
        "many",
        "period_for_account",
        "Associates accounts with the reporting periods in which they can carry facts.",
      ),
    ],
  }),
);

const entityDefinitions = new Map(
  DOMAIN_ONTOLOGY.entities.map((definition) => [definition.entity_type, definition]),
);

export function getDomainEntityDefinition(
  entityTypeInput: string,
): Readonly<DomainEntityDefinition> {
  const entityType = DomainEntityTypeSchema.parse(entityTypeInput);
  const definition = entityDefinitions.get(entityType);
  if (definition === undefined) throw new RangeError(`missing ontology entity: ${entityType}`);
  return definition;
}

export function getDomainRelationships(
  entityTypeInput: string,
): readonly Readonly<DomainRelationshipDefinition>[] {
  const entityType = DomainEntityTypeSchema.parse(entityTypeInput);
  return DOMAIN_ONTOLOGY.relationships.filter(
    (definition) =>
      definition.source_type === entityType || definition.target_types.includes(entityType),
  );
}
