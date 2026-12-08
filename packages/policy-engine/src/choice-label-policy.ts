import type { AuthorityPolicy } from "@vera/contracts";

/**
 * The oldest observation a choice label may come from. A street, city or property code rarely
 * changes, and on live data the median such detail is two to three weeks old, so a one-day answer
 * freshness limit would leave almost every choice unlabeled.
 */
export const CHOICE_LABEL_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

/**
 * The freshness limit of a standing read (`ageLimit: false`): effectively none, but explicit,
 * since production policies must carry one.
 */
export const STANDING_LABEL_MAX_AGE_SECONDS = 100 * 365 * 24 * 60 * 60;

/**
 * Derives the policy used to label a clarifying choice (e.g. "Houston, TX · code 0412"), never to
 * answer a question. Only two gates loosen: a source's freshness limit widens to
 * {@link CHOICE_LABEL_MAX_AGE_SECONDS} (a stricter limit than that is kept as is), and incomplete
 * or stale required coverage no longer suppresses the value, since a label describes one record
 * rather than totalling a scope. Authority ranking, review gates, conflict handling, lineage and
 * the caller's authorization are unchanged, so a conflicted, unreviewed or hidden value still
 * yields no label.
 *
 * `ageLimit: false` drops the freshness limit altogether, for a record's standing (a Monday
 * property's status) where the source re-lists the record on every snapshot but its observation
 * time is when the item was last edited: a property sold and never touched since stays Sold.
 */
export function choiceLabelPolicy(
  policy: AuthorityPolicy,
  options: { readonly ageLimit?: boolean } = {},
): AuthorityPolicy {
  return {
    ...policy,
    source_rules: policy.source_rules.map((rule) => ({
      ...rule,
      max_age_seconds:
        rule.max_age_seconds === null
          ? null
          : Math.max(
              rule.max_age_seconds,
              options.ageLimit === false
                ? STANDING_LABEL_MAX_AGE_SECONDS
                : CHOICE_LABEL_MAX_AGE_SECONDS,
            ),
    })),
    fail_closed_on_required_coverage: false,
  };
}
