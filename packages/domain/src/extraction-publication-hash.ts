import { canonicalSha256 } from "./semantic-key.js";

export type ExtractionPublicationKind =
  | "entity"
  | "fact_definition"
  | "authority_policy"
  | "structured_record"
  | "evidence"
  | "assertion"
  | "derivation"
  | "relationship_assertion"
  | "entity_alias"
  | "identity_crosswalk";

/** Preserves the established idempotency envelopes while hashing extraction payloads up front. */
export function extractionPublicationSha256(
  kind: ExtractionPublicationKind,
  payload: unknown,
): string {
  switch (kind) {
    case "entity":
      return canonicalSha256({ kind, entity: payload });
    case "fact_definition":
      return canonicalSha256({ kind, definition: payload });
    case "authority_policy":
      return canonicalSha256({ kind, policy: payload });
    case "structured_record":
      return canonicalSha256({ kind, record: payload });
    case "evidence":
      return canonicalSha256({ kind, fragment: payload });
    case "assertion":
    case "relationship_assertion":
      return canonicalSha256({ kind, assertion: payload });
    case "derivation":
      return canonicalSha256({ kind, derivation: payload });
    case "entity_alias":
      return canonicalSha256({ kind, alias: payload });
    case "identity_crosswalk":
      return canonicalSha256({ kind, crosswalk: payload });
  }
}
