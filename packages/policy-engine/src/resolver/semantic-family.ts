import type { AuthorityPolicy, FactAssertion } from "@vera/contracts";
import { canonicalJson } from "@vera/domain";

export function semanticFamilyKey(assertion: FactAssertion): string {
  return canonicalJson({
    entity_id: assertion.context.entity_id,
    entity_type: assertion.context.entity_type,
    predicate_key: assertion.context.predicate_key,
    fact_definition_version: assertion.context.fact_definition_version,
    scenario: assertion.context.scenario,
    grain: assertion.context.grain,
    dimensions: assertion.context.dimensions,
    period: assertion.context.period,
    unit: assertion.context.unit,
    currency: assertion.context.currency,
    metric_definition_version: assertion.context.metric_definition_version,
  });
}

export function selectSemanticFamily(
  assertions: readonly FactAssertion[],
  policy: AuthorityPolicy,
): string | undefined {
  const rules = new Map(policy.source_rules.map((rule) => [rule.source_key, rule]));
  const families = new Map<string, { rank: number; count: number }>();

  for (const assertion of assertions) {
    if (assertion.context.predicate_key !== policy.predicate_key) continue;
    const key = semanticFamilyKey(assertion);
    const rank = rules.get(assertion.source_key)?.rank ?? Number.MAX_SAFE_INTEGER;
    const current = families.get(key);
    families.set(key, {
      rank: Math.min(current?.rank ?? Number.MAX_SAFE_INTEGER, rank),
      count: (current?.count ?? 0) + 1,
    });
  }

  return [...families.entries()].sort(([leftKey, left], [rightKey, right]) => {
    const byRank = left.rank - right.rank;
    if (byRank !== 0) return byRank;
    const byCount = right.count - left.count;
    return byCount === 0 ? leftKey.localeCompare(rightKey) : byCount;
  })[0]?.[0];
}
