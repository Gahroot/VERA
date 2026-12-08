import { describe, expect, it } from "vitest";
import {
  authorizeCanonicalEntityResolution,
  normalizeEntityAlias,
  normalizeEntityIdentifier,
  normalizeEntityName,
  normalizeUsPostalAddress,
  resolveCanonicalEntityCandidates,
  searchValueSpellings,
  searchWordSpellings,
} from "./canonical-entity-resolution.js";

const ENTITY_ID = "10000000-0000-4000-8000-000000000001";
const OTHER_ENTITY_ID = "10000000-0000-4000-8000-000000000002";
const MATCH_ID = "20000000-0000-4000-8000-000000000001";

function candidate(canonicalId: string, labels: string[], matchRecordId: string | null = MATCH_ID) {
  return {
    canonical_entity: { canonical_id: canonicalId, entity_type: "property" as const },
    match_record_id: matchRecordId,
    required_security_labels: labels,
  };
}

describe("canonical entity resolution", () => {
  it("normalizes aliases deterministically", () => {
    expect(normalizeEntityAlias("  COMMERCE\u00a0ＣＴＲ.  ")).toBe("commerce ctr.");
    expect(() => normalizeEntityAlias("Commerce", "2.0.0")).toThrow(
      "unsupported entity alias normalization version",
    );
  });

  it("normalizes governed names, identifiers, and US addresses by kind", () => {
    expect(normalizeEntityName("Harbor Industrial Partners, L.P.")).toBe(
      "harbor industrial partners lp",
    );
    expect(normalizeEntityIdentifier("000-84-A")).toBe("00084a");
    expect(
      normalizeUsPostalAddress("4100 North Harbor Boulevard, Suite 200, Dallas, TX 75201"),
    ).toBe("4100 n harbor blvd ste 200 dallas tx 75201");
  });

  it("resolves globally before applying security labels", () => {
    const resolution = resolveCanonicalEntityCandidates([
      candidate(ENTITY_ID, ["identity.read"]),
      candidate(ENTITY_ID, ["legal.restricted"]),
    ]);

    expect(resolution).toEqual({
      status: "resolved",
      canonical_entity: { canonical_id: ENTITY_ID, entity_type: "property" },
      matched_record_ids: [MATCH_ID],
      required_security_labels: ["identity.read", "legal.restricted"],
    });
    expect(authorizeCanonicalEntityResolution(resolution, ["identity.read"])).toEqual({
      status: "unavailable",
      canonical_entity: null,
    });
    expect(
      authorizeCanonicalEntityResolution(resolution, ["identity.read", "legal.restricted"]),
    ).toEqual({
      status: "resolved",
      canonical_entity: { canonical_id: ENTITY_ID, entity_type: "property" },
    });
  });

  it("authorizes an actor carrying Microsoft 365 m365.acl:* labels beyond 32", () => {
    const resolution = resolveCanonicalEntityCandidates([candidate(ENTITY_ID, ["identity.read"])]);
    const granted = [
      "identity.read",
      ...Array.from({ length: 1212 }, (_, index) => `m365.acl:root-${index}`),
    ];
    expect(authorizeCanonicalEntityResolution(resolution, granted)).toEqual({
      status: "resolved",
      canonical_entity: { canonical_id: ENTITY_ID, entity_type: "property" },
    });
  });

  it("does not substitute a visible candidate when the global result is ambiguous", () => {
    const resolution = resolveCanonicalEntityCandidates([
      candidate(ENTITY_ID, ["identity.read"]),
      candidate(OTHER_ENTITY_ID, ["legal.restricted"], null),
    ]);

    expect(resolution.status).toBe("ambiguous");
    expect(authorizeCanonicalEntityResolution(resolution, ["identity.read"])).toEqual({
      status: "unavailable",
      canonical_entity: null,
    });
    expect(
      authorizeCanonicalEntityResolution(resolution, ["identity.read", "legal.restricted"]),
    ).toEqual({ status: "ambiguous", canonical_entity: null });
  });

  it("returns a value-free not-found projection", () => {
    const resolution = resolveCanonicalEntityCandidates([]);
    expect(resolution).toEqual({
      status: "not_found",
      canonical_entity: null,
      matched_record_ids: [],
      required_security_labels: [],
    });
    expect(authorizeCanonicalEntityResolution(resolution, [])).toEqual({
      status: "not_found",
      canonical_entity: null,
    });
  });

  it("treats common address and name abbreviations as the same search word", () => {
    expect(searchWordSpellings("road")).toEqual(["rd", "road"]);
    expect(searchWordSpellings("rd")).toEqual(["rd", "road"]);
    expect(searchWordSpellings("bldg")).toEqual(["bld", "bldg", "building"]);
    expect(searchWordSpellings("katy")).toEqual(["katy"]);
    expect(searchWordSpellings("suite")).toEqual(["suite"]);
  });

  it("spells a value each equivalent way, the value itself first", () => {
    expect(searchValueSpellings("old katy rd")).toEqual(["old katy rd", "old katy road"]);
    expect(searchValueSpellings("1902 n 38th st")).toEqual([
      "1902 n 38th st",
      "1902 n 38th street",
      "1902 north 38th st",
      "1902 north 38th street",
    ]);
    const many = searchValueSpellings(Array.from({ length: 10 }, () => "rd").join(" "));
    expect(many.length).toBeLessThanOrEqual(32);
    expect(many[0]).toBe(Array.from({ length: 10 }, () => "rd").join(" "));
  });
});
