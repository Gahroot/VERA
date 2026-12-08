import { type PropertyRole, PropertyRoleSchema } from "@vera/contracts";
import { z } from "zod";
import type { DomainEntityType } from "./ontology.js";
import type { RelationshipPredicateKey } from "./relationship-predicates.js";
import { deepFreeze } from "./typed-value.js";

/**
 * The relationship map: named hops a linked-records read may follow.
 *
 * A hop names one published predicate read in one direction between two entity types, so a path
 * such as `loan.collateral_property -> property.tenant` is a chain of reviewed joins rather than a
 * free-form graph walk. Keys are `<from>.<role>`, and a hop's `to` type must be the next hop's
 * `from` type. Each end is expanded through its canonical identity group at read time, so a Monday
 * property reaches its Yardi tenants without the map naming either source.
 *
 * `direction` is the side of the edge the hop starts from: `forward` starts at the subject (a
 * tenant `occupies` its property), `inverse` starts at the object (a loan reached from the
 * property that `secures` it is `forward`; the property reached from the loan is `inverse`).
 *
 * `snapshot` says which edges are current:
 * - `latest_source_revision`: Monday restates the whole link list on every revision of the item
 *   holding the column, so a Monday edge counts only when it comes from that holder item's latest
 *   revision at `known_at` (`snapshot_anchor` names the holder side). A link removed in Monday is
 *   absent from that revision and is not followed. Other sources' edges on the hop, and reference
 *   links (`reference-links.ts`, which no Monday revision restates), stay bitemporal.
 * - `bitemporal`: the edge's own effective interval (at `valid_at`) and recording time (at
 *   `known_at`) decide.
 */
export const LINKED_RECORDS_MAX_HOPS = 3;

export const LinkedHopDirectionSchema = z.enum(["forward", "inverse"]);
export const LinkedHopCardinalitySchema = z.enum(["one_to_many", "many_to_one", "many_to_many"]);
export const LinkedHopSnapshotSchema = z.enum(["latest_source_revision", "bitemporal"]);
export const LinkedHopSnapshotAnchorSchema = z.enum(["subject", "object"]);

export interface LinkedHopDefinition {
  readonly hop_key: string;
  readonly description: string;
  readonly from_entity_type: DomainEntityType;
  readonly to_entity_type: DomainEntityType;
  readonly predicate_key: RelationshipPredicateKey;
  readonly direction: z.infer<typeof LinkedHopDirectionSchema>;
  readonly cardinality: z.infer<typeof LinkedHopCardinalitySchema>;
  readonly snapshot: z.infer<typeof LinkedHopSnapshotSchema>;
  /** The edge side holding the Monday column; null for `bitemporal` hops. */
  readonly snapshot_anchor: z.infer<typeof LinkedHopSnapshotAnchorSchema> | null;
  /**
   * When set, only edges whose producing transformer is this key are followed, so one predicate
   * (`manages`) can carry several typed roles. The filter applies before the per-relationship
   * winner is chosen, so a person's other role on the same property never shadows this one.
   */
  readonly role_transformer_key: string | null;
}

type HopSpec = Omit<LinkedHopDefinition, "hop_key">;

/**
 * People roles a Monday people column may name on an item (`<entity>.<role>_people`). The contract
 * enum is the one list, so a new role reaches the API, tools and extractor together.
 */
export const MONDAY_PERSON_ROLES: readonly MondayPersonRole[] = Object.freeze([
  ...PropertyRoleSchema.options,
]);

export type MondayPersonRole = PropertyRole;

export const MondayPersonRoleSchema = PropertyRoleSchema;

/**
 * The transformer key a Monday `manages` edge records for the people column it was read from. The
 * extractor writes it and role hops filter on it, so both sides share this one spelling.
 */
export function mondayPersonRoleTransformerKey(role: MondayPersonRole): string {
  return `monday.person-role.${role}`;
}

const ROLE_LABELS: Readonly<Record<MondayPersonRole, string>> = {
  asset_manager: "asset manager",
  property_manager: "property manager",
  portfolio_manager: "portfolio manager",
  analyst: "analyst",
  accountant: "accountant",
  principal: "principal",
};

/** The hop keys walking one Monday people role between a person and the property. */
export function personRoleHopKeys(role: MondayPersonRole): {
  readonly person_to_property: string;
  readonly property_to_person: string;
} {
  return { person_to_property: `person.${role}_property`, property_to_person: `property.${role}` };
}

/** A hop and its reverse, so every join can be walked from either end. */
function pair(
  forwardKey: string,
  inverseKey: string,
  spec: Omit<HopSpec, "direction" | "description" | "cardinality"> & {
    readonly forward: {
      readonly description: string;
      readonly cardinality: HopSpec["cardinality"];
    };
    readonly inverse: {
      readonly description: string;
      readonly cardinality: HopSpec["cardinality"];
    };
  },
): [string, HopSpec][] {
  const { forward, inverse, ...shared } = spec;
  return [
    [forwardKey, { ...shared, ...forward, direction: "forward" }],
    [
      inverseKey,
      {
        ...shared,
        ...inverse,
        from_entity_type: shared.to_entity_type,
        to_entity_type: shared.from_entity_type,
        direction: "inverse",
      },
    ],
  ];
}

const HOP_SPECS: [string, HopSpec][] = [
  ...pair("property.loan", "loan.collateral_property", {
    from_entity_type: "property",
    to_entity_type: "loan",
    predicate_key: "secures",
    snapshot: "latest_source_revision",
    snapshot_anchor: "object",
    role_transformer_key: null,
    forward: { description: "Loans the property secures.", cardinality: "many_to_many" },
    inverse: { description: "Properties securing the loan.", cardinality: "many_to_many" },
  }),
  // A Monday Loan Master item restates its attachment list on every revision, so its attachment
  // links count only from the loan item's latest revision; links from SharePoint documents and the
  // loan-document resolver stay bitemporal.
  ...pair("document.loan", "loan.document", {
    from_entity_type: "document",
    to_entity_type: "loan",
    predicate_key: "documents",
    snapshot: "latest_source_revision",
    snapshot_anchor: "object",
    role_transformer_key: null,
    forward: { description: "Loans the document belongs to.", cardinality: "many_to_many" },
    inverse: {
      description: "Reviewed loan documents: notes, agreements, security instruments, guaranties.",
      cardinality: "many_to_many",
    },
  }),
  ...pair("tenant.property", "property.tenant", {
    from_entity_type: "tenant",
    to_entity_type: "property",
    predicate_key: "occupies",
    snapshot: "bitemporal",
    snapshot_anchor: null,
    role_transformer_key: null,
    forward: { description: "Properties the tenant occupies.", cardinality: "many_to_many" },
    inverse: { description: "Tenants occupying the property.", cardinality: "many_to_many" },
  }),
  ...pair("lease.property", "property.lease", {
    from_entity_type: "lease",
    to_entity_type: "property",
    predicate_key: "belongs-to",
    snapshot: "bitemporal",
    snapshot_anchor: null,
    role_transformer_key: null,
    forward: { description: "The property the lease belongs to.", cardinality: "many_to_one" },
    inverse: { description: "Leases on the property.", cardinality: "one_to_many" },
  }),
  ...pair("tenant.lease", "lease.tenant", {
    from_entity_type: "tenant",
    to_entity_type: "lease",
    predicate_key: "belongs-to",
    snapshot: "bitemporal",
    snapshot_anchor: null,
    role_transformer_key: null,
    forward: { description: "Leases the tenant belongs to.", cardinality: "many_to_many" },
    inverse: { description: "Tenants on the lease.", cardinality: "many_to_many" },
  }),
  ...pair("lease.suite", "suite.lease", {
    from_entity_type: "lease",
    to_entity_type: "suite",
    predicate_key: "belongs-to",
    snapshot: "bitemporal",
    snapshot_anchor: null,
    role_transformer_key: null,
    forward: { description: "The suite the lease belongs to.", cardinality: "many_to_one" },
    inverse: { description: "Leases on the suite.", cardinality: "one_to_many" },
  }),
  ...pair("suite.property", "property.suite", {
    from_entity_type: "suite",
    to_entity_type: "property",
    predicate_key: "belongs-to",
    snapshot: "bitemporal",
    snapshot_anchor: null,
    role_transformer_key: null,
    forward: { description: "The property the suite belongs to.", cardinality: "many_to_one" },
    inverse: { description: "Suites in the property.", cardinality: "one_to_many" },
  }),
  ...pair("property.parent_property", "property.child_property", {
    from_entity_type: "property",
    to_entity_type: "property",
    predicate_key: "belongs-to",
    snapshot: "latest_source_revision",
    snapshot_anchor: "subject",
    role_transformer_key: null,
    forward: {
      description:
        "The property a suite, unit, building or site record is part of (a campus, a yard).",
      cardinality: "many_to_one",
    },
    inverse: {
      description:
        "Suite, unit, building or site records that are part of the property; answers about the whole property cover these.",
      cardinality: "one_to_many",
    },
  }),
  ...pair("project.property", "property.project", {
    from_entity_type: "project",
    to_entity_type: "property",
    predicate_key: "belongs-to",
    snapshot: "latest_source_revision",
    snapshot_anchor: "subject",
    role_transformer_key: null,
    forward: { description: "Properties the project is for.", cardinality: "many_to_many" },
    inverse: { description: "Projects for the property.", cardinality: "many_to_many" },
  }),
  ...pair("person.managed_property", "property.manager", {
    from_entity_type: "person",
    to_entity_type: "property",
    predicate_key: "manages",
    snapshot: "latest_source_revision",
    snapshot_anchor: "object",
    role_transformer_key: null,
    forward: { description: "Properties the person manages.", cardinality: "many_to_many" },
    inverse: { description: "People managing the property.", cardinality: "many_to_many" },
  }),
  ...MONDAY_PERSON_ROLES.flatMap((role) => {
    const keys = personRoleHopKeys(role);
    return pair(keys.person_to_property, keys.property_to_person, {
      from_entity_type: "person",
      to_entity_type: "property",
      predicate_key: "manages",
      snapshot: "latest_source_revision",
      snapshot_anchor: "object",
      role_transformer_key: mondayPersonRoleTransformerKey(role),
      forward: {
        description: `Properties where the person is the ${ROLE_LABELS[role]}.`,
        cardinality: "many_to_many",
      },
      inverse: {
        description: `The property's ${ROLE_LABELS[role]} (people).`,
        cardinality: "many_to_many",
      },
    });
  }),
];

export const LINKED_HOP_KEYS = HOP_SPECS.map(([key]) => key).sort() as [string, ...string[]];

export const LinkedHopKeySchema = z.enum(LINKED_HOP_KEYS);

export const LINKED_HOPS: Readonly<Record<string, Readonly<LinkedHopDefinition>>> = deepFreeze(
  Object.fromEntries(
    [...HOP_SPECS]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([hopKey, spec]) => [hopKey, { hop_key: hopKey, ...spec }]),
  ),
);

export type LinkedHopKey = z.infer<typeof LinkedHopKeySchema>;

export type HopChainError =
  | { readonly code: "HOP_CHAIN_EMPTY" }
  | { readonly code: "HOP_CHAIN_TOO_LONG"; readonly max_hops: number }
  | { readonly code: "HOP_UNKNOWN"; readonly position: number; readonly hop_key: string }
  | {
      readonly code: "HOP_TYPE_MISMATCH";
      readonly position: number;
      readonly expected_entity_type: string;
      readonly actual_entity_type: string;
    };

export type HopChainResult =
  | { readonly ok: true; readonly hops: readonly Readonly<LinkedHopDefinition>[] }
  | { readonly ok: false; readonly error: HopChainError };

/**
 * Checks that a requested chain names known hops that join end to end, within the hop bound.
 * The first failing position is reported, so a caller can repair the chain it sent.
 */
export function validateHopChain(hopKeys: readonly string[]): HopChainResult {
  if (hopKeys.length === 0) return { ok: false, error: { code: "HOP_CHAIN_EMPTY" } };
  if (hopKeys.length > LINKED_RECORDS_MAX_HOPS) {
    return { ok: false, error: { code: "HOP_CHAIN_TOO_LONG", max_hops: LINKED_RECORDS_MAX_HOPS } };
  }
  const hops: Readonly<LinkedHopDefinition>[] = [];
  for (const [position, hopKey] of hopKeys.entries()) {
    const hop = Object.hasOwn(LINKED_HOPS, hopKey) ? LINKED_HOPS[hopKey] : undefined;
    if (hop === undefined) {
      return { ok: false, error: { code: "HOP_UNKNOWN", position, hop_key: hopKey } };
    }
    const previous = hops.at(-1);
    if (previous !== undefined && previous.to_entity_type !== hop.from_entity_type) {
      return {
        ok: false,
        error: {
          code: "HOP_TYPE_MISMATCH",
          position,
          expected_entity_type: previous.to_entity_type,
          actual_entity_type: hop.from_entity_type,
        },
      };
    }
    hops.push(hop);
  }
  return { ok: true, hops };
}

/**
 * Review states a linked read follows. Name-matched links stay `unreviewed` until a steward
 * approves them, and a `rejected` amendment suppresses the link, so neither is ever followed. This
 * is deliberately stricter than single-root traversal, which only drops `rejected`.
 */
export const LINKED_READ_REVIEW_STATES = Object.freeze(["verified", "approved"] as const);

export function linkedReadFollowsReviewState(reviewState: string): boolean {
  return (LINKED_READ_REVIEW_STATES as readonly string[]).includes(reviewState);
}
