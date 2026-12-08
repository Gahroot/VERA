# `@vera/rule-engine`

Deterministic execution for the declarative, version-pinned definitions in `RuleCatalogSchema`.

## Behavior

- Only exact, effective, approved rule versions execute.
- Required inputs accept either `key` or `key@version`; the versioned key wins.
- Missing inputs apply their cataloged `unavailable`, `not_applicable`, or `error` behavior before logic runs.
- Decimal and integer comparisons use exact string-to-`bigint` scaling, never binary floating point.
- Date offsets clip to the last valid calendar day; boundaries and differences use UTC calendar semantics.
- `all`, `any`, and `not` use deterministic multi-state logic and preserve blocked states.
- Exceptions run by descending priority and then exact reference identity. An unresolved higher-priority exception fails closed.
- Every result includes a recursive, timestamp-free explanation trace with exact definition references.

```ts
import { readFile } from "node:fs/promises";
import { RuleEngine } from "@vera/rule-engine";

const catalog = JSON.parse(await readFile("catalog/rule-catalog.v1.json", "utf8"));
const engine = new RuleEngine(catalog);

const result = engine.evaluateRule({
  rule_ref: { key: "loan.flag_material_near_term_maturity", version: "1.0.0" },
  effective_on: "2026-08-03",
  inputs: {
    "loan.current_balance": {
      kind: "decimal",
      value: "1500000",
      unit: null,
      currency: "USD",
    },
    "loan.maturity_date": { kind: "date", value: "2026-12-31" },
    "query.as_of_date": { kind: "date", value: "2026-08-03" },
    "loan.extension_exercised": { kind: "boolean", value: false },
  },
});

void result;
```
