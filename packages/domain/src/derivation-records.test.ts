import { describe, expect, it } from "vitest";
import {
  type DerivationRecord,
  DerivationRecordSchema,
  validateDerivationRecord,
} from "./derivation-records.js";

const RECORD: DerivationRecord = {
  derivation_id: "10000000-0000-4000-8000-000000000001",
  output_assertion_id: "20000000-0000-4000-8000-000000000001",
  formula: {
    formula_key: "formula.net-operating-income",
    formula_version: "1.0.0",
    formula_content_sha256: "a".repeat(64),
  },
  input_mappings: [
    {
      input_alias: "revenue",
      input_assertion_id: "20000000-0000-4000-8000-000000000002",
      source_revision_id: "30000000-0000-4000-8000-000000000001",
    },
    {
      input_alias: "expenses",
      input_assertion_id: "20000000-0000-4000-8000-000000000003",
      source_revision_id: "30000000-0000-4000-8000-000000000002",
    },
  ],
  source_revision_ids: [
    "30000000-0000-4000-8000-000000000001",
    "30000000-0000-4000-8000-000000000002",
  ],
  transformers: [{ transformer_key: "transformer.noi", transformer_version: "2.1.0" }],
  policy: {
    policy_key: "policy.noi",
    policy_version: "3.0.0",
    policy_content_sha256: "b".repeat(64),
  },
  recorded_at: "2026-07-01T00:00:00.000Z",
  security_labels: ["restricted.finance"],
};

describe("derivation records", () => {
  it("validates and freezes complete calculation provenance", () => {
    const record = validateDerivationRecord(RECORD);
    expect(record).toEqual(RECORD);
    expect(Object.isFrozen(record)).toBe(true);
    expect(Object.isFrozen(record.input_mappings)).toBe(true);
  });

  it("requires every mapped input revision to be linked", () => {
    expect(
      DerivationRecordSchema.safeParse({
        ...RECORD,
        source_revision_ids: ["30000000-0000-4000-8000-000000000001"],
      }).success,
    ).toBe(false);
  });

  it("rejects duplicate aliases, revisions, transformers, and output cycles", () => {
    const result = DerivationRecordSchema.safeParse({
      ...RECORD,
      input_mappings: [
        RECORD.input_mappings[0],
        {
          ...RECORD.input_mappings[1],
          input_alias: RECORD.input_mappings[0]?.input_alias,
          input_assertion_id: RECORD.output_assertion_id,
        },
      ],
      source_revision_ids: [
        "30000000-0000-4000-8000-000000000001",
        "30000000-0000-4000-8000-000000000001",
      ],
      transformers: [RECORD.transformers[0], RECORD.transformers[0]],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const messages = result.error.issues.map((issue) => issue.message);
      expect(messages).toContain("derivation input aliases must be unique");
      expect(messages).toContain("a derivation output cannot also be one of its inputs");
      expect(messages).toContain("derivation source revision IDs must be unique");
      expect(messages).toContain("derivation transformer keys must be unique");
    }
  });
});
