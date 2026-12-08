import {
  InstantSchema,
  NonEmptyKeySchema,
  SecurityLabelsSchema,
  Sha256Schema,
  UuidSchema,
  VersionSchema,
} from "@vera/contracts";
import { z } from "zod";
import { deepFreeze } from "./typed-value.js";

export const DerivationFormulaReferenceSchema = z
  .object({
    formula_key: NonEmptyKeySchema,
    formula_version: VersionSchema,
    formula_content_sha256: Sha256Schema,
  })
  .strict();

export const DerivationInputMappingSchema = z
  .object({
    input_alias: NonEmptyKeySchema,
    input_assertion_id: UuidSchema,
    source_revision_id: UuidSchema,
  })
  .strict();

export const DerivationTransformerReferenceSchema = z
  .object({
    transformer_key: NonEmptyKeySchema,
    transformer_version: VersionSchema,
  })
  .strict();

export const DerivationPolicyReferenceSchema = z
  .object({
    policy_key: NonEmptyKeySchema,
    policy_version: VersionSchema,
    policy_content_sha256: Sha256Schema,
  })
  .strict();

export const DerivationRecordSchema = z
  .object({
    derivation_id: UuidSchema,
    output_assertion_id: UuidSchema,
    formula: DerivationFormulaReferenceSchema,
    input_mappings: z.array(DerivationInputMappingSchema).min(1).max(64),
    source_revision_ids: z.array(UuidSchema).min(1).max(64),
    transformers: z.array(DerivationTransformerReferenceSchema).min(1).max(32),
    policy: DerivationPolicyReferenceSchema,
    recorded_at: InstantSchema,
    security_labels: SecurityLabelsSchema,
  })
  .strict()
  .superRefine((record, context) => {
    const aliases = record.input_mappings.map((mapping) => mapping.input_alias);
    if (new Set(aliases).size !== aliases.length) {
      context.addIssue({
        code: "custom",
        message: "derivation input aliases must be unique",
        path: ["input_mappings"],
      });
    }

    if (
      record.input_mappings.some(
        (mapping) => mapping.input_assertion_id === record.output_assertion_id,
      )
    ) {
      context.addIssue({
        code: "custom",
        message: "a derivation output cannot also be one of its inputs",
        path: ["input_mappings"],
      });
    }

    const sourceRevisionIds = new Set(record.source_revision_ids);
    if (sourceRevisionIds.size !== record.source_revision_ids.length) {
      context.addIssue({
        code: "custom",
        message: "derivation source revision IDs must be unique",
        path: ["source_revision_ids"],
      });
    }
    record.input_mappings.forEach((mapping, index) => {
      if (!sourceRevisionIds.has(mapping.source_revision_id)) {
        context.addIssue({
          code: "custom",
          message: "every mapped input revision must be linked by the derivation",
          path: ["input_mappings", index, "source_revision_id"],
        });
      }
    });

    const transformerKeys = record.transformers.map((transformer) => transformer.transformer_key);
    if (new Set(transformerKeys).size !== transformerKeys.length) {
      context.addIssue({
        code: "custom",
        message: "derivation transformer keys must be unique",
        path: ["transformers"],
      });
    }

    if (new Set(record.security_labels).size !== record.security_labels.length) {
      context.addIssue({
        code: "custom",
        message: "derivation security labels must be unique",
        path: ["security_labels"],
      });
    }
  });

export type DerivationFormulaReference = z.infer<typeof DerivationFormulaReferenceSchema>;
export type DerivationInputMapping = z.infer<typeof DerivationInputMappingSchema>;
export type DerivationTransformerReference = z.infer<typeof DerivationTransformerReferenceSchema>;
export type DerivationPolicyReference = z.infer<typeof DerivationPolicyReferenceSchema>;
export type DerivationRecord = z.infer<typeof DerivationRecordSchema>;

export function validateDerivationRecord(input: DerivationRecord): Readonly<DerivationRecord> {
  return deepFreeze(DerivationRecordSchema.parse(input));
}
