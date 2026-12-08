/**
 * Ranking a partial person name against search candidates.
 *
 * A question names a person loosely — a first name, a full name, a Monday user id. Search returns
 * candidates from everyone (never prefiltered by the asking actor); this ranks them and decides
 * whether exactly one person is meant. Scoring follows the usual tiered shape: an exact id or name
 * wins outright, every query token equal to or prefixing a name token comes next, and trigram
 * similarity above a cutoff comes last. More than one candidate at the top tier is ambiguous, so
 * the caller asks instead of guessing.
 */

export interface PersonCandidate {
  readonly entity_id: string;
  readonly display_name: string;
  /** Identifier values by type (for example the Monday user id). */
  readonly identifiers: Readonly<Record<string, string>>;
}

export type PersonMatchTier = "exact" | "token" | "similar";

export interface RankedPersonCandidate {
  readonly candidate: PersonCandidate;
  readonly tier: PersonMatchTier;
  readonly score: number;
}

export type PersonRanking =
  | { readonly outcome: "matched"; readonly match: RankedPersonCandidate }
  | { readonly outcome: "ambiguous"; readonly candidates: readonly RankedPersonCandidate[] }
  | { readonly outcome: "not_found" };

/** Trigram similarity below this is not a match (pg_trgm's default is 0.3; names need more). */
export const PERSON_SIMILARITY_THRESHOLD = 0.6;
/** Two similar-tier candidates this close to the best are indistinguishable. */
const SIMILAR_TIE_MARGIN = 0.05;
const TIER_SCORE: Readonly<Record<Exclude<PersonMatchTier, "similar">, number>> = {
  exact: 1,
  token: 0.75,
};

/** Lowercased, accent-free word tokens of a name. */
export function personNameTokens(value: string): string[] {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase("en-US")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length > 0);
}

function trigrams(value: string): Set<string> {
  const grams = new Set<string>();
  for (const word of personNameTokens(value)) {
    const padded = `  ${word} `;
    for (let index = 0; index + 3 <= padded.length; index += 1) {
      grams.add(padded.slice(index, index + 3));
    }
  }
  return grams;
}

/** pg_trgm-style similarity: shared trigrams over the union of both sides' trigrams. */
export function trigramSimilarity(left: string, right: string): number {
  const a = trigrams(left);
  const b = trigrams(right);
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const gram of a) if (b.has(gram)) shared += 1;
  return shared / (a.size + b.size - shared);
}

function scoreCandidate(query: string, candidate: PersonCandidate): RankedPersonCandidate | null {
  const trimmed = query.trim();
  const queryTokens = personNameTokens(trimmed);
  const nameTokens = personNameTokens(candidate.display_name);
  const identifierHit =
    candidate.entity_id === trimmed ||
    Object.values(candidate.identifiers).some(
      (value) => value.trim().toLocaleLowerCase("en-US") === trimmed.toLocaleLowerCase("en-US"),
    );
  if (identifierHit || (queryTokens.length > 0 && queryTokens.join(" ") === nameTokens.join(" "))) {
    return { candidate, tier: "exact", score: TIER_SCORE.exact };
  }
  if (
    queryTokens.length > 0 &&
    queryTokens.every((token) => nameTokens.some((name) => name.startsWith(token)))
  ) {
    return { candidate, tier: "token", score: TIER_SCORE.token };
  }
  const similarity = trigramSimilarity(trimmed, candidate.display_name);
  return similarity >= PERSON_SIMILARITY_THRESHOLD
    ? { candidate, tier: "similar", score: similarity }
    : null;
}

const byScore = (left: RankedPersonCandidate, right: RankedPersonCandidate): number =>
  right.score - left.score ||
  left.candidate.display_name.localeCompare(right.candidate.display_name, "en-US") ||
  left.candidate.entity_id.localeCompare(right.candidate.entity_id, "en-US");

/**
 * Picks the one person a query names, or reports that it names several or none. Candidates are
 * deduplicated by entity id; the result is independent of input order.
 */
export function rankPersonCandidates(
  query: string,
  candidates: readonly PersonCandidate[],
): PersonRanking {
  const unique = new Map<string, PersonCandidate>();
  for (const candidate of candidates) unique.set(candidate.entity_id, candidate);
  const ranked = [...unique.values()]
    .map((candidate) => scoreCandidate(query, candidate))
    .filter((entry): entry is RankedPersonCandidate => entry !== null)
    .sort(byScore);
  const best = ranked[0];
  if (best === undefined) return { outcome: "not_found" };
  const contenders = ranked.filter((entry) =>
    best.tier === "similar"
      ? entry.tier === "similar" && best.score - entry.score <= SIMILAR_TIE_MARGIN
      : entry.tier === best.tier,
  );
  return contenders.length === 1
    ? { outcome: "matched", match: best }
    : { outcome: "ambiguous", candidates: contenders };
}
