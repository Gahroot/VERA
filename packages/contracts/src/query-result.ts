import { z } from "zod";
import {
  InstantSchema,
  NonEmptyKeySchema,
  PaginationSchema,
  Sha256Schema,
  UuidSchema,
} from "./common.js";
import { TypedValueSchema } from "./fact.js";
import { CoverageSnapshotSchema } from "./policy.js";
import { CitationSchema } from "./query.js";
import { QueryDefinitionReferenceSchema, QueryIrSchema, QueryValueTypeSchema } from "./query-ir.js";

const MAX_RESULT_COLUMNS = 128;
const MAX_RESULT_ROWS = 1_000;

export const QueryResultFieldSchema = z
  .object({
    output_key: NonEmptyKeySchema,
    label: z.string().trim().min(1).max(256),
    value_type: QueryValueTypeSchema,
    unit: z.string().trim().min(1).max(64).nullable(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/u)
      .nullable(),
  })
  .strict()
  .superRefine((field, context) => {
    if (field.unit !== null && !["decimal", "integer"].includes(field.value_type)) {
      context.addIssue({
        code: "custom",
        message: "units are only valid for decimal and integer fields",
        path: ["unit"],
      });
    }
    if (field.currency !== null && field.value_type !== "decimal") {
      context.addIssue({
        code: "custom",
        message: "currencies are only valid for decimal fields",
        path: ["currency"],
      });
    }
  });

export const QueryResultCellSchema = z
  .object({
    value: TypedValueSchema,
    citation_evidence_ids: z.array(UuidSchema).max(64),
  })
  .strict()
  .superRefine((cell, context) => {
    if (new Set(cell.citation_evidence_ids).size !== cell.citation_evidence_ids.length) {
      context.addIssue({
        code: "custom",
        message: "citation evidence ids must be unique",
        path: ["citation_evidence_ids"],
      });
    }
  });

export const QueryResultRowSchema = z
  .object({
    row_key: z.string().min(1).max(512),
    cells: z.record(NonEmptyKeySchema, QueryResultCellSchema),
  })
  .strict();

export const QueryResultWarningSchema = z
  .object({
    code: NonEmptyKeySchema,
    message: z.string().trim().min(1).max(1_000),
    output_keys: z.array(NonEmptyKeySchema).max(MAX_RESULT_COLUMNS),
  })
  .strict()
  .superRefine((warning, context) => {
    if (new Set(warning.output_keys).size !== warning.output_keys.length) {
      context.addIssue({
        code: "custom",
        message: "warning output keys must be unique",
        path: ["output_keys"],
      });
    }
  });

export const QueryResultAssumptionSchema = z
  .object({
    assumption_key: NonEmptyKeySchema,
    statement: z.string().trim().min(1).max(1_000),
    output_keys: z.array(NonEmptyKeySchema).max(MAX_RESULT_COLUMNS),
  })
  .strict()
  .superRefine((assumption, context) => {
    if (new Set(assumption.output_keys).size !== assumption.output_keys.length) {
      context.addIssue({
        code: "custom",
        message: "assumption output keys must be unique",
        path: ["output_keys"],
      });
    }
  });

function validateFieldsAndRows(
  columns: readonly z.infer<typeof QueryResultFieldSchema>[],
  rows: readonly z.infer<typeof QueryResultRowSchema>[],
  context: z.RefinementCtx,
): void {
  const fieldsByKey = new Map<string, z.infer<typeof QueryResultFieldSchema>>();
  columns.forEach((column, columnIndex) => {
    if (fieldsByKey.has(column.output_key)) {
      context.addIssue({
        code: "custom",
        message: "result output keys must be unique",
        path: ["columns", columnIndex, "output_key"],
      });
    }
    fieldsByKey.set(column.output_key, column);
  });

  const rowKeys = new Set<string>();
  rows.forEach((row, rowIndex) => {
    if (rowKeys.has(row.row_key)) {
      context.addIssue({
        code: "custom",
        message: "result row keys must be unique",
        path: ["rows", rowIndex, "row_key"],
      });
    }
    rowKeys.add(row.row_key);

    const cellKeys = Object.keys(row.cells);
    for (const fieldKey of fieldsByKey.keys()) {
      if (!(fieldKey in row.cells)) {
        context.addIssue({
          code: "custom",
          message: "every row must contain one cell for every result field",
          path: ["rows", rowIndex, "cells", fieldKey],
        });
      }
    }
    for (const cellKey of cellKeys) {
      const field = fieldsByKey.get(cellKey);
      if (field === undefined) {
        context.addIssue({
          code: "custom",
          message: "row cells must reference declared result fields",
          path: ["rows", rowIndex, "cells", cellKey],
        });
        continue;
      }

      const cell = row.cells[cellKey];
      if (cell === undefined || cell.value.kind === "absence") continue;
      if (cell.value.kind !== field.value_type) {
        context.addIssue({
          code: "custom",
          message: "cell value type must match its declared result field",
          path: ["rows", rowIndex, "cells", cellKey, "value", "kind"],
        });
      }
      if (
        cell.value.kind === "decimal" &&
        (cell.value.unit !== field.unit || cell.value.currency !== field.currency)
      ) {
        context.addIssue({
          code: "custom",
          message: "decimal cell unit and currency must match its result field",
          path: ["rows", rowIndex, "cells", cellKey, "value"],
        });
      }
      if (cell.value.kind === "integer" && cell.value.unit !== field.unit) {
        context.addIssue({
          code: "custom",
          message: "integer cell unit must match its result field",
          path: ["rows", rowIndex, "cells", cellKey, "value", "unit"],
        });
      }
    }
  });
}

export const ScalarQueryResultSchema = z
  .object({
    kind: z.literal("scalar"),
    field: QueryResultFieldSchema,
    cell: QueryResultCellSchema,
  })
  .strict()
  .superRefine((result, context) => {
    if (
      result.cell.value.kind !== "absence" &&
      result.cell.value.kind !== result.field.value_type
    ) {
      context.addIssue({
        code: "custom",
        message: "scalar value type must match its declared result field",
        path: ["cell", "value", "kind"],
      });
    }
    if (
      result.cell.value.kind === "decimal" &&
      (result.cell.value.unit !== result.field.unit ||
        result.cell.value.currency !== result.field.currency)
    ) {
      context.addIssue({
        code: "custom",
        message: "scalar unit and currency must match its result field",
        path: ["cell", "value"],
      });
    }
    if (result.cell.value.kind === "integer" && result.cell.value.unit !== result.field.unit) {
      context.addIssue({
        code: "custom",
        message: "scalar unit must match its result field",
        path: ["cell", "value", "unit"],
      });
    }
  });

export const TableQueryResultSchema = z
  .object({
    kind: z.literal("table"),
    columns: z.array(QueryResultFieldSchema).min(1).max(MAX_RESULT_COLUMNS),
    rows: z.array(QueryResultRowSchema).max(MAX_RESULT_ROWS),
  })
  .strict()
  .superRefine((result, context) => validateFieldsAndRows(result.columns, result.rows, context));

export const ChartTypeSchema = z.enum(["line", "bar", "area", "scatter", "pie"]);

export const ChartEncodingSchema = z
  .object({
    x_axis: NonEmptyKeySchema,
    y_axes: z.array(NonEmptyKeySchema).min(1).max(32),
    series: NonEmptyKeySchema.nullable(),
  })
  .strict()
  .superRefine((encoding, context) => {
    if (new Set(encoding.y_axes).size !== encoding.y_axes.length) {
      context.addIssue({
        code: "custom",
        message: "chart y-axis output keys must be unique",
        path: ["y_axes"],
      });
    }
  });

export const ChartReadyQueryResultSchema = z
  .object({
    kind: z.literal("chart"),
    chart_type: ChartTypeSchema,
    title: z.string().trim().min(1).max(256),
    columns: z.array(QueryResultFieldSchema).min(2).max(MAX_RESULT_COLUMNS),
    rows: z.array(QueryResultRowSchema).max(MAX_RESULT_ROWS),
    encoding: ChartEncodingSchema,
  })
  .strict()
  .superRefine((result, context) => {
    validateFieldsAndRows(result.columns, result.rows, context);
    const fieldsByKey = new Map(result.columns.map((column) => [column.output_key, column]));
    const xAxis = fieldsByKey.get(result.encoding.x_axis);
    if (xAxis === undefined) {
      context.addIssue({
        code: "custom",
        message: "chart x-axis must reference a declared result field",
        path: ["encoding", "x_axis"],
      });
    }

    result.encoding.y_axes.forEach((outputKey, index) => {
      const field = fieldsByKey.get(outputKey);
      if (field === undefined) {
        context.addIssue({
          code: "custom",
          message: "chart y-axes must reference declared result fields",
          path: ["encoding", "y_axes", index],
        });
      } else if (!["decimal", "integer"].includes(field.value_type)) {
        context.addIssue({
          code: "custom",
          message: "chart y-axes must reference numeric result fields",
          path: ["encoding", "y_axes", index],
        });
      }
    });

    const seriesKey = result.encoding.series;
    if (seriesKey !== null && !fieldsByKey.has(seriesKey)) {
      context.addIssue({
        code: "custom",
        message: "chart series must reference a declared result field",
        path: ["encoding", "series"],
      });
    }
    if (
      seriesKey !== null &&
      (seriesKey === result.encoding.x_axis || result.encoding.y_axes.includes(seriesKey))
    ) {
      context.addIssue({
        code: "custom",
        message: "chart series must use a field not assigned to an axis",
        path: ["encoding", "series"],
      });
    }
    if (result.encoding.y_axes.includes(result.encoding.x_axis)) {
      context.addIssue({
        code: "custom",
        message: "chart axes must reference different result fields",
        path: ["encoding"],
      });
    }
    if (
      result.chart_type === "scatter" &&
      !["decimal", "integer"].includes(xAxis?.value_type ?? "")
    ) {
      context.addIssue({
        code: "custom",
        message: "scatter chart x-axes must reference numeric result fields",
        path: ["encoding", "x_axis"],
      });
    }
    if (
      result.chart_type === "pie" &&
      (result.encoding.y_axes.length !== 1 || result.encoding.series !== null)
    ) {
      context.addIssue({
        code: "custom",
        message: "pie charts require exactly one value axis and no series field",
        path: ["encoding"],
      });
    }
  });

export const QueryResultPayloadSchema = z.discriminatedUnion("kind", [
  ScalarQueryResultSchema,
  TableQueryResultSchema,
  ChartReadyQueryResultSchema,
]);

export const QueryResultStatusSchema = z.enum(["complete", "partial", "unavailable"]);

export const SemanticQueryParametersSchema = z
  .record(z.string().trim().min(1).max(128), TypedValueSchema.nullable())
  .superRefine((parameters, context) => {
    if (Object.keys(parameters).length > 64) {
      context.addIssue({ code: "custom", message: "at most 64 query parameters are allowed" });
    }
  });

export const SemanticQueryPresentationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("scalar") }).strict(),
  z.object({ kind: z.literal("table") }).strict(),
  z
    .object({
      kind: z.literal("comparison"),
      title: z.string().trim().min(1).max(256),
      baseline_output_key: z.string().trim().min(1).max(128),
      comparison_output_key: z.string().trim().min(1).max(128),
      delta_output_key: z.string().trim().min(1).max(128).nullable(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("chart"),
      chart_type: z.enum(["bar", "line", "area", "scatter", "pie"]),
      title: z.string().trim().min(1).max(256),
      x_axis: z.string().trim().min(1).max(128),
      y_axes: z.array(z.string().trim().min(1).max(128)).min(1).max(32),
      series: z.string().trim().min(1).max(128).nullable(),
    })
    .strict(),
]);

/** Shared REST/MCP request contract for bounded governed semantic queries. */
export const ExecuteSemanticQueryRequestSchema = z
  .object({
    plan: QueryIrSchema,
    catalog_ref: QueryDefinitionReferenceSchema,
    parameters: SemanticQueryParametersSchema.default({}),
    valid_at: InstantSchema,
    known_at: InstantSchema,
    presentation: SemanticQueryPresentationSchema.default({ kind: "table" }),
  })
  .strict();

function resultOutputKeys(result: z.infer<typeof QueryResultPayloadSchema> | null): Set<string> {
  if (result === null) return new Set();
  if (result.kind === "scalar") return new Set([result.field.output_key]);
  return new Set(result.columns.map((column) => column.output_key));
}

function resultCells(
  result: z.infer<typeof QueryResultPayloadSchema> | null,
): z.infer<typeof QueryResultCellSchema>[] {
  if (result === null) return [];
  if (result.kind === "scalar") return [result.cell];
  return result.rows.flatMap((row) => Object.values(row.cells));
}

/** A versioned, execution-neutral analytical result with complete provenance and audit linkage. */
export const QueryResultEnvelopeV1Schema = z
  .object({
    schema_version: z.literal("1.0"),
    query_id: UuidSchema,
    requested_at: InstantSchema,
    valid_at: InstantSchema,
    known_at: InstantSchema,
    status: QueryResultStatusSchema,
    normalized_plan: QueryIrSchema,
    normalized_plan_hash: Sha256Schema,
    result: QueryResultPayloadSchema.nullable(),
    citations: z.array(CitationSchema).max(512),
    coverage: z.array(CoverageSnapshotSchema).max(256),
    warnings: z.array(QueryResultWarningSchema).max(128),
    assumptions: z.array(QueryResultAssumptionSchema).max(128),
    pagination: PaginationSchema.nullable(),
    result_hash: Sha256Schema,
    audit_event_ids: z.array(UuidSchema).min(1).max(256),
  })
  .strict()
  .superRefine((envelope, context) => {
    if (envelope.status === "unavailable") {
      if (envelope.result !== null) {
        context.addIssue({
          code: "custom",
          message: "unavailable query results cannot expose a payload",
          path: ["result"],
        });
      }
      if (
        envelope.citations.length > 0 ||
        envelope.coverage.length > 0 ||
        envelope.pagination !== null
      ) {
        context.addIssue({
          code: "custom",
          message: "unavailable query results cannot expose citations, coverage, or pagination",
        });
      }
    }
    if (envelope.status !== "unavailable" && envelope.result === null) {
      context.addIssue({
        code: "custom",
        message: `${envelope.status} query results require a payload`,
        path: ["result"],
      });
    }
    if (envelope.result?.kind === "scalar" && envelope.pagination !== null) {
      context.addIssue({
        code: "custom",
        message: "scalar query results cannot be paginated",
        path: ["pagination"],
      });
    }
    if (
      envelope.pagination !== null &&
      envelope.result !== null &&
      envelope.result.kind !== "scalar"
    ) {
      if (envelope.pagination.returned !== envelope.result.rows.length) {
        context.addIssue({
          code: "custom",
          message: "pagination returned count must match the result row count",
          path: ["pagination", "returned"],
        });
      }
    }

    const citationIds = new Set<string>();
    envelope.citations.forEach((citation, index) => {
      if (citationIds.has(citation.evidence_id)) {
        context.addIssue({
          code: "custom",
          message: "citation evidence ids must be unique",
          path: ["citations", index, "evidence_id"],
        });
      }
      citationIds.add(citation.evidence_id);
    });
    resultCells(envelope.result).forEach((cell) => {
      cell.citation_evidence_ids.forEach((evidenceId) => {
        if (!citationIds.has(evidenceId)) {
          context.addIssue({
            code: "custom",
            message: "result cells may only reference citations included in the envelope",
            path: ["result"],
          });
        }
      });
    });

    const outputKeys = resultOutputKeys(envelope.result);
    const validateOutputReferences = (
      entries: readonly { output_keys: readonly string[] }[],
      path: "warnings" | "assumptions",
    ): void => {
      entries.forEach((entry, entryIndex) => {
        entry.output_keys.forEach((outputKey, outputIndex) => {
          if (!outputKeys.has(outputKey)) {
            context.addIssue({
              code: "custom",
              message: `${path} must reference output keys present in the result`,
              path: [path, entryIndex, "output_keys", outputIndex],
            });
          }
        });
      });
    };
    validateOutputReferences(envelope.warnings, "warnings");
    validateOutputReferences(envelope.assumptions, "assumptions");

    const uniqueFields: Array<[readonly string[], string]> = [
      [envelope.audit_event_ids, "audit event ids"],
      [envelope.warnings.map((warning) => warning.code), "warning codes"],
      [envelope.assumptions.map((assumption) => assumption.assumption_key), "assumption keys"],
      [envelope.coverage.map((snapshot) => snapshot.coverage_id), "coverage ids"],
    ];
    uniqueFields.forEach(([values, label]) => {
      if (new Set(values).size !== values.length) {
        context.addIssue({ code: "custom", message: `${label} must be unique` });
      }
    });
  });

/** Current analytical result contract. New representations require an explicit schema version. */
export const QueryResultEnvelopeSchema = QueryResultEnvelopeV1Schema;
export const AnalyticalQueryResultSchema = QueryResultEnvelopeSchema;

export type QueryResultField = z.infer<typeof QueryResultFieldSchema>;
export type QueryResultCell = z.infer<typeof QueryResultCellSchema>;
export type QueryResultRow = z.infer<typeof QueryResultRowSchema>;
export type QueryResultWarning = z.infer<typeof QueryResultWarningSchema>;
export type QueryResultAssumption = z.infer<typeof QueryResultAssumptionSchema>;
export type ScalarQueryResult = z.infer<typeof ScalarQueryResultSchema>;
export type TableQueryResult = z.infer<typeof TableQueryResultSchema>;
export type ChartReadyQueryResult = z.infer<typeof ChartReadyQueryResultSchema>;
export type QueryResultPayload = z.infer<typeof QueryResultPayloadSchema>;
export type QueryResultEnvelopeV1 = z.infer<typeof QueryResultEnvelopeV1Schema>;
export type QueryResultEnvelope = z.infer<typeof QueryResultEnvelopeSchema>;
export type AnalyticalQueryResult = QueryResultEnvelope;
export type ExecuteSemanticQueryRequest = z.input<typeof ExecuteSemanticQueryRequestSchema>;
export type SemanticQueryPresentation = z.output<typeof SemanticQueryPresentationSchema>;
