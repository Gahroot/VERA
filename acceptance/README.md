# Acceptance: the 60-question bank

`questions.json`: every question from docs/QUESTION_BANK.md with two reworded variants (unseen phrasing), its follow-up parent (adversarial questions are asked in a conversation after their parent), required report sections, and automated checks.

A run (`pnpm acceptance [--ids=Q01,Q37] [--variants] [--data=<variant>]`, runner to be built) asks each question through `POST /api/investigate` and records wall time, tool calls, and the result. A question passes when:
1. **Complete:** every required section is present and non-empty (summary, findings, entities, evidence, methodology, dates & coverage, confidence & limitations, actions).
2. **Traceable:** the report validator passed (every number traces to a tool output); every finding cites evidence that resolves to a real source row/item/clause; at least `minSystemsCited` systems cited.
3. **Accurate:** every `groundTruthKeys` value (from data/v2/ground-truth, computed independently in Python from raw files) appears in the result within its stated tolerance, and every seeded situation relevant to the question (SEEDS.md → ground truth) is found; negative controls are NOT reported as problems.
4. **Disciplined:** scenarios disclose assumptions; as-of re-runs never use later-recorded facts; restricted-role runs never reveal withheld rows; totals don't double count shared loans or duplicate tenants (checked against ground-truth dedup totals).
5. **Reproducible:** re-running gives the same quantified findings (numbers equal; wording may differ).
6. **Robust:** both variants pass the same checks; on changed data (variants of the dataset) the affected numbers change as ground truth says.
7. **Timely:** within `timeBudgetSec`; we report p50/p95 wall time per category. These are VERA's own measured times only; no manual-baseline comparison is claimed.
