import { describe, expect, it } from "vitest";
import {
  type PersonCandidate,
  personNameTokens,
  rankPersonCandidates,
  trigramSimilarity,
} from "./person-resolution.js";

const person = (
  entity_id: string,
  display_name: string,
  identifiers: Record<string, string> = {},
): PersonCandidate => ({ entity_id, display_name, identifiers });

const AVERY = person("p-avery", "Avery Example", { "monday-user-id": "4401" });
const AVERY_OTHER = person("p-avery-2", "Avery Sample");
const BLAKE = person("p-blake", "Blake Émile Tester");
const PEOPLE = [AVERY, AVERY_OTHER, BLAKE];

describe("rankPersonCandidates", () => {
  it.each([
    ["full name", "avery example", "p-avery", "exact"],
    ["Monday user id", "4401", "p-avery", "exact"],
    ["entity id", "p-blake", "p-blake", "exact"],
    ["first name", "Blake", "p-blake", "token"],
    ["accent-insensitive middle name", "emile", "p-blake", "token"],
    ["last-name prefix", "Exam", "p-avery", "token"],
    ["a close misspelling", "Blake Emile Testr", "p-blake", "similar"],
  ])("matches by %s", (_label, query, entityId, tier) => {
    const ranking = rankPersonCandidates(query, PEOPLE);

    expect(ranking.outcome).toBe("matched");
    expect(ranking.outcome === "matched" && ranking.match.candidate.entity_id).toBe(entityId);
    expect(ranking.outcome === "matched" && ranking.match.tier).toBe(tier);
  });

  it("is ambiguous when two people share the first name", () => {
    const ranking = rankPersonCandidates("Avery", PEOPLE);

    expect(ranking.outcome).toBe("ambiguous");
    expect(
      ranking.outcome === "ambiguous" &&
        ranking.candidates.map((entry) => entry.candidate.entity_id),
    ).toEqual(["p-avery", "p-avery-2"]);
  });

  it("lets an exact name win over a longer name sharing its tokens", () => {
    const junior = person("p-avery-jr", "Avery Example Junior");
    const ranking = rankPersonCandidates("Avery Example", [junior, AVERY]);

    expect(ranking.outcome === "matched" && ranking.match.candidate.entity_id).toBe("p-avery");
  });

  it.each([["Zed"], [""], ["   "]])("finds nobody for %j", (query) => {
    expect(rankPersonCandidates(query, PEOPLE)).toEqual({ outcome: "not_found" });
  });

  it("does not depend on candidate order and ignores duplicates", () => {
    const forward = rankPersonCandidates("Avery", PEOPLE);
    const reversed = rankPersonCandidates("Avery", [...PEOPLE, AVERY].reverse());

    expect(reversed).toEqual(forward);
  });
});

describe("name helpers", () => {
  it("tokenizes names without case, accents or punctuation", () => {
    expect(personNameTokens("  O'Neil-Émile, Avery ")).toEqual(["o", "neil", "emile", "avery"]);
  });

  it("scores identical names 1 and unrelated names near 0", () => {
    expect(trigramSimilarity("Avery Example", "avery example")).toBe(1);
    expect(trigramSimilarity("Avery", "Quinn")).toBeLessThan(0.1);
  });
});
