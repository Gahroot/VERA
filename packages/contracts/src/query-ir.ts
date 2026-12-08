import { z } from "zod";
import { NonEmptyKeySchema, VersionSchema } from "./common.js";
import { FactValueTypeSchema, TypedValueSchema } from "./fact.js";
import { withOpenApiRecursionRef } from "./openapi-recursion.js";

export const QueryNodeIdSchema = NonEmptyKeySchema;
export const QueryOutputKeySchema = NonEmptyKeySchema;
export const QueryValueTypeSchema = FactValueTypeSchema.exclude(["absence"]);
const MAX_FILTER_DEPTH = 12;
const MAX_FILTER_NODES = 256;

function requireUniqueOutputKeys(
  values: readonly { output_key: string }[],
  context: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  values.forEach((value, index) => {
    if (seen.has(value.output_key)) {
      context.addIssue({
        code: "custom",
        message: "output keys must be unique",
        path: [index, "output_key"],
      });
    }
    seen.add(value.output_key);
  });
}

/** A pinned semantic definition. Query IR never names a database table or column. */
export const QueryDefinitionReferenceSchema = z
  .object({
    key: NonEmptyKeySchema,
    version: VersionSchema,
  })
  .strict();

/** A typed, named parameter supplied separately when the query is executed. */
export const QueryParameterSchema = z
  .object({
    parameter_key: NonEmptyKeySchema,
    value_type: QueryValueTypeSchema,
    nullable: z.boolean(),
  })
  .strict();

/** Values can only come from a prior node, a declared parameter, or a typed literal. */
export const QueryFieldValueSchema = z
  .object({
    kind: z.literal("field"),
    node_id: QueryNodeIdSchema,
    field_key: NonEmptyKeySchema,
  })
  .strict();

export const QueryParameterValueSchema = z
  .object({ kind: z.literal("parameter"), parameter_key: NonEmptyKeySchema })
  .strict();

export const QueryLiteralValueSchema = z
  .object({ kind: z.literal("literal"), value: TypedValueSchema })
  .strict();

export const QueryValueSchema = z.discriminatedUnion("kind", [
  QueryFieldValueSchema,
  QueryParameterValueSchema,
  QueryLiteralValueSchema,
]);

export type QueryValue = z.infer<typeof QueryValueSchema>;

export type FilterExpression =
  | {
      kind: "compare";
      operator:
        | "equal"
        | "not_equal"
        | "greater_than"
        | "greater_than_or_equal"
        | "less_than"
        | "less_than_or_equal";
      left: QueryValue;
      right: QueryValue;
    }
  | {
      kind: "set";
      operator: "in" | "not_in";
      value: QueryValue;
      candidates: QueryValue[];
    }
  | {
      kind: "range";
      operator: "between_inclusive" | "between_exclusive" | "outside";
      value: QueryValue;
      lower: QueryValue;
      upper: QueryValue;
    }
  | { kind: "presence"; operator: "present" | "absent"; value: QueryValue }
  | {
      kind: "text";
      operator: "contains" | "starts_with" | "ends_with";
      value: QueryValue;
      pattern: QueryValue;
      case_sensitive: boolean;
    }
  | { kind: "all" | "any"; conditions: FilterExpression[] }
  | { kind: "not"; condition: FilterExpression };

/** A bounded logical tree; arbitrary expression text and executable callbacks are impossible. */
export const FilterExpressionSchema: z.ZodType<FilterExpression> = withOpenApiRecursionRef(
  z.lazy(() =>
    z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("compare"),
          operator: z.enum([
            "equal",
            "not_equal",
            "greater_than",
            "greater_than_or_equal",
            "less_than",
            "less_than_or_equal",
          ]),
          left: QueryValueSchema,
          right: QueryValueSchema,
        })
        .strict(),
      z
        .object({
          kind: z.literal("set"),
          operator: z.enum(["in", "not_in"]),
          value: QueryValueSchema,
          candidates: z.array(QueryValueSchema).min(1).max(128),
        })
        .strict(),
      z
        .object({
          kind: z.literal("range"),
          operator: z.enum(["between_inclusive", "between_exclusive", "outside"]),
          value: QueryValueSchema,
          lower: QueryValueSchema,
          upper: QueryValueSchema,
        })
        .strict(),
      z
        .object({
          kind: z.literal("presence"),
          operator: z.enum(["present", "absent"]),
          value: QueryValueSchema,
        })
        .strict(),
      z
        .object({
          kind: z.literal("text"),
          operator: z.enum(["contains", "starts_with", "ends_with"]),
          value: QueryValueSchema,
          pattern: QueryValueSchema,
          case_sensitive: z.boolean(),
        })
        .strict(),
      z
        .object({
          kind: z.literal("all"),
          conditions: z.array(FilterExpressionSchema).min(1).max(32),
        })
        .strict(),
      z
        .object({
          kind: z.literal("any"),
          conditions: z.array(FilterExpressionSchema).min(1).max(32),
        })
        .strict(),
      z.object({ kind: z.literal("not"), condition: FilterExpressionSchema }).strict(),
    ]),
  ),
  "FilterExpression",
);

/** Calculations are an allowlisted expression algebra rather than source-language strings. */
export const CalculationExpressionSchema = z.discriminatedUnion("operator", [
  z
    .object({
      operator: z.enum(["add", "subtract", "multiply", "divide", "remainder", "power"]),
      left: QueryValueSchema,
      right: QueryValueSchema,
    })
    .strict(),
  z
    .object({
      operator: z.enum(["negate", "absolute"]),
      value: QueryValueSchema,
    })
    .strict(),
  z
    .object({
      operator: z.literal("coalesce"),
      values: z.array(QueryValueSchema).min(2).max(32),
    })
    .strict(),
  z
    .object({
      operator: z.literal("date_offset"),
      value: QueryValueSchema,
      direction: z.enum(["add", "subtract"]),
      amount: QueryValueSchema,
      unit: z.enum(["day", "week", "month", "year"]),
    })
    .strict(),
  z
    .object({
      operator: z.literal("date_difference"),
      from: QueryValueSchema,
      to: QueryValueSchema,
      unit: z.enum(["day", "week", "month", "year"]),
    })
    .strict(),
  z
    .object({
      operator: z.literal("date_part"),
      value: QueryValueSchema,
      part: z.literal("year"),
    })
    .strict(),
  z
    .object({
      operator: z.literal("text_concat"),
      values: z.array(QueryValueSchema).min(2).max(32),
      separator: z.string().max(64),
    })
    .strict(),
]);

export const NamedCalculationSchema = z
  .object({
    output_key: QueryOutputKeySchema,
    value_type: QueryValueTypeSchema,
    expression: CalculationExpressionSchema,
  })
  .strict();

/**
 * Aggregate inputs and outputs are explicit, typed, and finite. Median sorts compatible, non-null
 * numeric values ascending, retains duplicates, selects the odd middle, and averages an even pair.
 * Weighted average computes Σ(value·weight)/Σ(weight) over rows where both inputs are non-null;
 * weights must be non-negative and a zero total weight yields null.
 * Authorization remains upstream: an unavailable governed input makes the query unavailable.
 */
export const AggregateExpressionSchema = z.discriminatedUnion("function", [
  z.object({ function: z.literal("count_rows") }).strict(),
  z
    .object({
      function: z.enum([
        "count",
        "count_distinct",
        "sum",
        "average",
        "median",
        "minimum",
        "maximum",
        "boolean_every",
        "boolean_any",
      ]),
      value: QueryValueSchema,
    })
    .strict(),
  z
    .object({
      function: z.literal("weighted_average"),
      value: QueryValueSchema,
      weight: QueryValueSchema,
    })
    .strict(),
]);

export const NamedAggregateSchema = z
  .object({
    output_key: QueryOutputKeySchema,
    value_type: QueryValueTypeSchema,
    expression: AggregateExpressionSchema,
  })
  .strict();

export const NamedQueryValueSchema = z
  .object({
    output_key: QueryOutputKeySchema,
    value_type: QueryValueTypeSchema,
    value: QueryValueSchema,
  })
  .strict();

export const QueryFieldSelectionSchema = z
  .object({
    output_key: QueryOutputKeySchema,
    value_type: QueryValueTypeSchema,
    field_ref: QueryDefinitionReferenceSchema,
  })
  .strict();

export const ScanNodeSchema = z
  .object({
    kind: z.literal("scan"),
    node_id: QueryNodeIdSchema,
    entity_type: NonEmptyKeySchema,
    fields: z.array(QueryFieldSelectionSchema).min(1).max(128),
  })
  .strict()
  .superRefine((node, context) => requireUniqueOutputKeys(node.fields, context));

/**
 * Per-row effective-time binding for a traverse.
 *
 * When present, the hop and every field it selects resolve at this row-bound `valid_at` instead of
 * the request's, so a plan can ask a question like "scheduled rent as of each lease's own maturity".
 * A `date` binds to the end of that calendar day, matching how "as of <date>" reads in a question.
 * `known_at` is never rebindable: provenance stays on the request envelope so a plan cannot widen
 * what the caller is allowed to have known.
 *
 * Null (the default) keeps the request's `valid_at`, so existing plans keep their exact meaning.
 */
export const TraverseValidAtSchema = QueryValueSchema.nullable().default(null);

export const TraverseNodeSchema = z
  .object({
    kind: z.literal("traverse"),
    node_id: QueryNodeIdSchema,
    input_node_id: QueryNodeIdSchema,
    relationship_ref: QueryDefinitionReferenceSchema,
    direction: z.enum(["outbound", "inbound"]),
    cardinality: z.enum(["one", "optional_one", "many"]),
    target_entity_type: NonEmptyKeySchema,
    fields: z.array(QueryFieldSelectionSchema).min(1).max(128),
    valid_at: TraverseValidAtSchema,
  })
  .strict()
  .superRefine((node, context) => requireUniqueOutputKeys(node.fields, context));

export const FilterNodeSchema = z
  .object({
    kind: z.literal("filter"),
    node_id: QueryNodeIdSchema,
    input_node_id: QueryNodeIdSchema,
    predicate: FilterExpressionSchema,
  })
  .strict();

export const JoinNodeSchema = z
  .object({
    kind: z.literal("join"),
    node_id: QueryNodeIdSchema,
    left_node_id: QueryNodeIdSchema,
    right_node_id: QueryNodeIdSchema,
    join_type: z.enum(["inner", "left", "semi", "anti"]),
    condition: FilterExpressionSchema,
  })
  .strict()
  .superRefine((node, context) => {
    if (node.left_node_id === node.right_node_id) {
      context.addIssue({
        code: "custom",
        message: "join inputs must be different nodes",
        path: ["right_node_id"],
      });
    }
  });

export const GroupNodeSchema = z
  .object({
    kind: z.literal("group"),
    node_id: QueryNodeIdSchema,
    input_node_id: QueryNodeIdSchema,
    keys: z.array(NamedQueryValueSchema).min(1).max(64),
  })
  .strict()
  .superRefine((node, context) => requireUniqueOutputKeys(node.keys, context));

export const AggregateNodeSchema = z
  .object({
    kind: z.literal("aggregate"),
    node_id: QueryNodeIdSchema,
    input_node_id: QueryNodeIdSchema,
    values: z.array(NamedAggregateSchema).min(1).max(64),
  })
  .strict()
  .superRefine((node, context) => requireUniqueOutputKeys(node.values, context));

export const CalculateNodeSchema = z
  .object({
    kind: z.literal("calculate"),
    node_id: QueryNodeIdSchema,
    input_node_id: QueryNodeIdSchema,
    values: z.array(NamedCalculationSchema).min(1).max(64),
  })
  .strict()
  .superRefine((node, context) => requireUniqueOutputKeys(node.values, context));

export const RetrievalWindowSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("first"), limit: z.number().int().min(1).max(1_000) }).strict(),
  z
    .object({
      kind: z.literal("offset"),
      offset: z.number().int().min(0).max(1_000_000),
      limit: z.number().int().min(1).max(1_000),
    })
    .strict(),
  z
    .object({
      kind: z.literal("after"),
      cursor_parameter_key: NonEmptyKeySchema,
      limit: z.number().int().min(1).max(1_000),
    })
    .strict(),
]);

export const RetrievalOrderSchema = z
  .object({
    value: QueryValueSchema,
    direction: z.enum(["ascending", "descending"]),
    missing: z.enum(["first", "last"]),
  })
  .strict();

export const RetrieveNodeSchema = z
  .object({
    kind: z.literal("retrieve"),
    node_id: QueryNodeIdSchema,
    input_node_id: QueryNodeIdSchema,
    order_by: z.array(RetrievalOrderSchema).max(32),
    window: RetrievalWindowSchema,
  })
  .strict();

export const ProjectNodeSchema = z
  .object({
    kind: z.literal("project"),
    node_id: QueryNodeIdSchema,
    input_node_id: QueryNodeIdSchema,
    fields: z.array(NamedQueryValueSchema).min(1).max(128),
  })
  .strict()
  .superRefine((node, context) => requireUniqueOutputKeys(node.fields, context));

/** Every relational operation is an explicit node in one closed union. */
export const QueryOperationSchema = z.discriminatedUnion("kind", [
  ScanNodeSchema,
  TraverseNodeSchema,
  FilterNodeSchema,
  JoinNodeSchema,
  GroupNodeSchema,
  AggregateNodeSchema,
  CalculateNodeSchema,
  RetrieveNodeSchema,
  ProjectNodeSchema,
]);

export type QueryOperation = z.infer<typeof QueryOperationSchema>;

function inputNodeIds(operation: QueryOperation): string[] {
  switch (operation.kind) {
    case "scan":
      return [];
    case "join":
      return [operation.left_node_id, operation.right_node_id];
    default:
      return [operation.input_node_id];
  }
}

export type QueryValueType = z.infer<typeof QueryValueTypeSchema>;

function declaredOutputTypes(operation: QueryOperation): Map<string, QueryValueType> {
  switch (operation.kind) {
    case "scan":
    case "traverse":
      return new Map(operation.fields.map((field) => [field.output_key, field.value_type]));
    case "group":
      return new Map(operation.keys.map((key) => [key.output_key, key.value_type]));
    case "aggregate":
    case "calculate":
      return new Map(operation.values.map((value) => [value.output_key, value.value_type]));
    case "project":
      return new Map(operation.fields.map((field) => [field.output_key, field.value_type]));
    case "filter":
    case "join":
    case "retrieve":
      return new Map();
  }
}

function visitFilterValues(
  expression: FilterExpression,
  visit: (value: QueryValue) => void,
  depth = 1,
): { depth: number; nodes: number } {
  switch (expression.kind) {
    case "compare":
      visit(expression.left);
      visit(expression.right);
      return { depth, nodes: 1 };
    case "set":
      visit(expression.value);
      expression.candidates.forEach(visit);
      return { depth, nodes: 1 };
    case "range":
      visit(expression.value);
      visit(expression.lower);
      visit(expression.upper);
      return { depth, nodes: 1 };
    case "presence":
      visit(expression.value);
      return { depth, nodes: 1 };
    case "text":
      visit(expression.value);
      visit(expression.pattern);
      return { depth, nodes: 1 };
    case "not": {
      const child = visitFilterValues(expression.condition, visit, depth + 1);
      return { depth: child.depth, nodes: child.nodes + 1 };
    }
    case "all":
    case "any": {
      let deepest = depth;
      let nodes = 1;
      for (const condition of expression.conditions) {
        const child = visitFilterValues(condition, visit, depth + 1);
        deepest = Math.max(deepest, child.depth);
        nodes += child.nodes;
      }
      return { depth: deepest, nodes };
    }
  }
}

function visitCalculationValues(
  expression: z.infer<typeof CalculationExpressionSchema>,
  visit: (value: QueryValue) => void,
): void {
  switch (expression.operator) {
    case "add":
    case "subtract":
    case "multiply":
    case "divide":
    case "remainder":
    case "power":
      visit(expression.left);
      visit(expression.right);
      break;
    case "negate":
    case "absolute":
      visit(expression.value);
      break;
    case "coalesce":
    case "text_concat":
      expression.values.forEach(visit);
      break;
    case "date_offset":
      visit(expression.value);
      visit(expression.amount);
      break;
    case "date_part":
      visit(expression.value);
      break;
    case "date_difference":
      visit(expression.from);
      visit(expression.to);
      break;
  }
}

function visitOperationValues(
  operation: QueryOperation,
  visit: (value: QueryValue) => void,
): { filterDepth: number; filterNodes: number } | null {
  switch (operation.kind) {
    case "filter": {
      const complexity = visitFilterValues(operation.predicate, visit);
      return { filterDepth: complexity.depth, filterNodes: complexity.nodes };
    }
    case "join": {
      const complexity = visitFilterValues(operation.condition, visit);
      return { filterDepth: complexity.depth, filterNodes: complexity.nodes };
    }
    case "group":
      operation.keys.forEach((key) => {
        visit(key.value);
      });
      return null;
    case "aggregate":
      operation.values.forEach((aggregate) => {
        if (aggregate.expression.function !== "count_rows") {
          visit(aggregate.expression.value);
        }
        if (aggregate.expression.function === "weighted_average") {
          visit(aggregate.expression.weight);
        }
      });
      return null;
    case "calculate":
      operation.values.forEach((calculation) => {
        visitCalculationValues(calculation.expression, visit);
      });
      return null;
    case "retrieve":
      operation.order_by.forEach((order) => {
        visit(order.value);
      });
      return null;
    case "project":
      operation.fields.forEach((field) => {
        visit(field.value);
      });
      return null;
    case "traverse":
      if (operation.valid_at !== null) visit(operation.valid_at);
      return null;
    case "scan":
      return null;
  }
}

type RuntimeValueType = z.infer<typeof FactValueTypeSchema>;

function areCompatibleTypes(left: RuntimeValueType, right: RuntimeValueType): boolean {
  const numericTypes = new Set<RuntimeValueType>(["decimal", "integer"]);
  return left === right || (numericTypes.has(left) && numericTypes.has(right));
}

function validateFilterValueTypes(
  expression: FilterExpression,
  resolve: (value: QueryValue) => RuntimeValueType | undefined,
  report: (message: string) => void,
): void {
  switch (expression.kind) {
    case "compare": {
      const left = resolve(expression.left);
      const right = resolve(expression.right);
      if (left !== undefined && right !== undefined && !areCompatibleTypes(left, right)) {
        report("comparison operands must have compatible value types");
      }
      if (
        !["equal", "not_equal"].includes(expression.operator) &&
        left !== undefined &&
        !["decimal", "integer", "date", "instant", "text"].includes(left)
      ) {
        report("ordered comparisons require numeric, date, instant, or text operands");
      }
      break;
    }
    case "set": {
      const valueType = resolve(expression.value);
      for (const candidate of expression.candidates) {
        const candidateType = resolve(candidate);
        if (
          valueType !== undefined &&
          candidateType !== undefined &&
          !areCompatibleTypes(valueType, candidateType)
        ) {
          report("set candidates must match the tested value type");
        }
      }
      break;
    }
    case "range": {
      const valueType = resolve(expression.value);
      for (const bound of [expression.lower, expression.upper]) {
        const boundType = resolve(bound);
        if (
          valueType !== undefined &&
          boundType !== undefined &&
          !areCompatibleTypes(valueType, boundType)
        ) {
          report("range bounds must match the tested value type");
        }
      }
      if (
        valueType !== undefined &&
        !["decimal", "integer", "date", "instant", "text"].includes(valueType)
      ) {
        report("ranges require numeric, date, instant, or text values");
      }
      break;
    }
    case "text":
      if (resolve(expression.value) !== "text" || resolve(expression.pattern) !== "text") {
        report("text comparisons require text operands");
      }
      break;
    case "all":
    case "any":
      expression.conditions.forEach((condition) => {
        validateFilterValueTypes(condition, resolve, report);
      });
      break;
    case "not":
      validateFilterValueTypes(expression.condition, resolve, report);
      break;
    case "presence":
      break;
  }
}

function validateOperationValueTypes(
  operation: QueryOperation,
  resolve: (value: QueryValue) => RuntimeValueType | undefined,
  report: (message: string) => void,
): void {
  const requireDeclaredType = (value: QueryValue, declared: QueryValueType): void => {
    const actual = resolve(value);
    if (actual !== undefined && !areCompatibleTypes(actual, declared)) {
      report("declared output types must match their value expressions");
    }
  };

  switch (operation.kind) {
    case "filter":
      validateFilterValueTypes(operation.predicate, resolve, report);
      break;
    case "join":
      validateFilterValueTypes(operation.condition, resolve, report);
      break;
    case "group":
      operation.keys.forEach((key) => {
        requireDeclaredType(key.value, key.value_type);
      });
      break;
    case "project":
      operation.fields.forEach((field) => {
        requireDeclaredType(field.value, field.value_type);
      });
      break;
    case "calculate":
      operation.values.forEach((calculation) => {
        const operator = calculation.expression.operator;
        const arithmeticOperators = [
          "add",
          "subtract",
          "multiply",
          "divide",
          "remainder",
          "power",
          "negate",
          "absolute",
        ];
        visitCalculationValues(calculation.expression, (value) => {
          const valueType = resolve(value);
          if (
            arithmeticOperators.includes(operator) &&
            valueType !== undefined &&
            !["decimal", "integer"].includes(valueType)
          ) {
            report("arithmetic calculations require numeric operands");
          }
          if (operator === "text_concat" && valueType !== undefined && valueType !== "text") {
            report("text concatenation requires text operands");
          }
        });
        if (
          arithmeticOperators.includes(operator) &&
          !["decimal", "integer"].includes(calculation.value_type)
        ) {
          report("arithmetic calculations must declare numeric outputs");
        }
        if (operator === "text_concat" && calculation.value_type !== "text") {
          report("text concatenation must declare a text output");
        }
        if (
          ["date_difference", "date_part"].includes(operator) &&
          calculation.value_type !== "integer"
        ) {
          report("date calculations must declare an integer output");
        }
        if (operator === "coalesce") {
          calculation.expression.values.forEach((value) => {
            requireDeclaredType(value, calculation.value_type);
          });
        }
      });
      break;
    case "aggregate":
      operation.values.forEach((aggregate) => {
        const aggregateFunction = aggregate.expression.function;
        if (
          ["count_rows", "count", "count_distinct"].includes(aggregateFunction) &&
          aggregate.value_type !== "integer"
        ) {
          report("count aggregates must declare an integer output");
        }
        if (
          ["boolean_every", "boolean_any"].includes(aggregateFunction) &&
          aggregate.value_type !== "boolean"
        ) {
          report("boolean aggregates must declare a boolean output");
        }
        if (aggregate.expression.function === "weighted_average") {
          const valueType = resolve(aggregate.expression.value);
          const weightType = resolve(aggregate.expression.weight);
          if (
            [valueType, weightType].some(
              (inputType) => inputType !== undefined && !["decimal", "integer"].includes(inputType),
            )
          ) {
            report("weighted_average aggregates require numeric value and weight inputs");
          }
          if (aggregate.value_type !== "decimal") {
            report("weighted_average aggregates must declare a decimal output");
          }
        } else if (aggregateFunction !== "count_rows") {
          const inputType = resolve(aggregate.expression.value);
          if (
            ["sum", "average", "median"].includes(aggregateFunction) &&
            inputType !== undefined &&
            !["decimal", "integer"].includes(inputType)
          ) {
            report("sum, average, and median aggregates require numeric inputs");
          }
          if (
            !["count", "count_distinct", "boolean_every", "boolean_any"].includes(
              aggregateFunction,
            ) &&
            inputType !== undefined &&
            !areCompatibleTypes(inputType, aggregate.value_type)
          ) {
            report("aggregate output types must match their inputs");
          }
        }
      });
      break;
    case "retrieve":
      operation.order_by.forEach((order) => {
        const valueType = resolve(order.value);
        if (valueType !== undefined && ["json", "absence"].includes(valueType)) {
          report("retrieval ordering does not support json or absence values");
        }
      });
      break;
    case "traverse": {
      if (operation.valid_at === null) break;
      const boundType = resolve(operation.valid_at);
      if (boundType !== undefined && !["date", "instant"].includes(boundType)) {
        report("a traverse valid_at binding must be a date or instant");
      }
      break;
    }
    case "scan":
      break;
  }
}

/**
 * Version 1 of the execution-neutral query IR.
 *
 * Nodes are topologically ordered. Cross-node validation rejects cycles, missing inputs,
 * undeclared parameters, invalid types, and field references outside each node's input scope.
 */
export const QueryIrV1Schema = z
  .object({
    schema_version: z.literal("1.0"),
    query_key: NonEmptyKeySchema,
    parameters: z.array(QueryParameterSchema).max(64),
    nodes: z.array(QueryOperationSchema).min(1).max(128),
    root_node_id: QueryNodeIdSchema,
  })
  .strict()
  .superRefine((query, context) => {
    const parametersByKey = new Map<string, z.infer<typeof QueryParameterSchema>>();
    query.parameters.forEach((parameter, index) => {
      if (parametersByKey.has(parameter.parameter_key)) {
        context.addIssue({
          code: "custom",
          message: "parameter keys must be unique",
          path: ["parameters", index, "parameter_key"],
        });
      } else {
        parametersByKey.set(parameter.parameter_key, parameter);
      }
    });

    const allNodeIds = new Set(query.nodes.map((node) => node.node_id));
    if (!allNodeIds.has(query.root_node_id)) {
      context.addIssue({
        code: "custom",
        message: "root_node_id must reference a query node",
        path: ["root_node_id"],
      });
    }

    if (!query.nodes.some((node) => node.kind === "scan")) {
      context.addIssue({
        code: "custom",
        message: "a query must contain at least one scan node",
        path: ["nodes"],
      });
    }

    const availableFieldNodesByNode = new Map<string, Set<string>>();
    const outputTypesByNode = new Map<string, Map<string, QueryValueType>>();
    const operationByNode = new Map<string, QueryOperation>();
    query.nodes.forEach((operation, index) => {
      const operationPath = ["nodes", index] as const;
      if (availableFieldNodesByNode.has(operation.node_id)) {
        context.addIssue({
          code: "custom",
          message: "node ids must be unique",
          path: [...operationPath, "node_id"],
        });
        return;
      }

      const inputIds = inputNodeIds(operation);
      const allowedFieldNodes = new Set<string>();
      for (const inputId of inputIds) {
        const inputScope = availableFieldNodesByNode.get(inputId);
        if (inputScope === undefined) {
          context.addIssue({
            code: "custom",
            message: "input nodes must exist and precede their consumer",
            path: [...operationPath],
          });
          continue;
        }
        inputScope.forEach((nodeId) => {
          allowedFieldNodes.add(nodeId);
        });
      }

      const referencedFieldNodes = new Set<string>();
      const filterComplexity = visitOperationValues(operation, (value) => {
        if (value.kind === "parameter" && !parametersByKey.has(value.parameter_key)) {
          context.addIssue({
            code: "custom",
            message: "parameter references must be declared",
            path: [...operationPath],
          });
        }
        if (value.kind === "field") {
          referencedFieldNodes.add(value.node_id);
          if (!allowedFieldNodes.has(value.node_id)) {
            context.addIssue({
              code: "custom",
              message: "field references must belong to the node's input scope",
              path: [...operationPath],
            });
          } else if (!outputTypesByNode.get(value.node_id)?.has(value.field_key)) {
            context.addIssue({
              code: "custom",
              message: "field keys must name an output of the referenced node",
              path: [...operationPath],
            });
          }
        }
      });

      if (operation.kind === "filter" && referencedFieldNodes.size === 0) {
        context.addIssue({
          code: "custom",
          message: "filter predicates must reference an entity field",
          path: [...operationPath, "predicate"],
        });
      }

      const resolveValueType = (value: QueryValue): RuntimeValueType | undefined => {
        switch (value.kind) {
          case "literal":
            return value.value.kind;
          case "parameter":
            return parametersByKey.get(value.parameter_key)?.value_type;
          case "field":
            return outputTypesByNode.get(value.node_id)?.get(value.field_key);
        }
      };
      validateOperationValueTypes(operation, resolveValueType, (message) => {
        context.addIssue({ code: "custom", message, path: [...operationPath] });
      });

      if (
        filterComplexity !== null &&
        (filterComplexity.filterDepth > MAX_FILTER_DEPTH ||
          filterComplexity.filterNodes > MAX_FILTER_NODES)
      ) {
        context.addIssue({
          code: "custom",
          message: `filter trees are limited to depth ${MAX_FILTER_DEPTH} and ${MAX_FILTER_NODES} nodes`,
          path: [...operationPath],
        });
      }

      if (operation.kind === "retrieve" && operation.window.kind === "after") {
        const cursorParameter = parametersByKey.get(operation.window.cursor_parameter_key);
        if (cursorParameter === undefined) {
          context.addIssue({
            code: "custom",
            message: "cursor parameters must be declared",
            path: [...operationPath, "window", "cursor_parameter_key"],
          });
        } else if (cursorParameter.value_type !== "text" || cursorParameter.nullable) {
          context.addIssue({
            code: "custom",
            message: "cursor parameters must be non-nullable text",
            path: [...operationPath, "window", "cursor_parameter_key"],
          });
        }
      }

      outputTypesByNode.set(operation.node_id, declaredOutputTypes(operation));
      operationByNode.set(operation.node_id, operation);

      let outputScope: Set<string>;
      switch (operation.kind) {
        case "scan":
          outputScope = new Set([operation.node_id]);
          break;
        case "traverse":
        case "calculate":
        case "group":
          outputScope = new Set([...allowedFieldNodes, operation.node_id]);
          break;
        case "aggregate": {
          const inputOperation = operationByNode.get(operation.input_node_id);
          outputScope =
            inputOperation?.kind === "group"
              ? new Set([inputOperation.node_id, operation.node_id])
              : new Set([operation.node_id]);
          break;
        }
        case "project":
          outputScope = new Set([operation.node_id]);
          break;
        case "filter":
        case "join":
        case "retrieve":
          outputScope = allowedFieldNodes;
          break;
      }
      availableFieldNodesByNode.set(operation.node_id, outputScope);
    });

    const rootAncestors = new Set<string>();
    const pending = [query.root_node_id];
    while (pending.length > 0) {
      const nodeId = pending.pop();
      if (nodeId === undefined || rootAncestors.has(nodeId)) continue;
      rootAncestors.add(nodeId);
      const operation = operationByNode.get(nodeId);
      if (operation !== undefined) pending.push(...inputNodeIds(operation));
    }
    query.nodes.forEach((operation, index) => {
      if (!rootAncestors.has(operation.node_id)) {
        context.addIssue({
          code: "custom",
          message: "every query node must contribute to the root result",
          path: ["nodes", index],
        });
      }
    });
  });

/** Current query IR contract. New representations require an explicit schema version. */
export const QueryIrSchema = QueryIrV1Schema;
export const QueryIntermediateRepresentationSchema = QueryIrSchema;

export type QueryNodeId = z.infer<typeof QueryNodeIdSchema>;
export type QueryOutputKey = z.infer<typeof QueryOutputKeySchema>;
export type QueryDefinitionReference = z.infer<typeof QueryDefinitionReferenceSchema>;
export type QueryParameter = z.infer<typeof QueryParameterSchema>;
export type QueryFieldValue = z.infer<typeof QueryFieldValueSchema>;
export type QueryParameterValue = z.infer<typeof QueryParameterValueSchema>;
export type QueryLiteralValue = z.infer<typeof QueryLiteralValueSchema>;
export type CalculationExpression = z.infer<typeof CalculationExpressionSchema>;
export type NamedCalculation = z.infer<typeof NamedCalculationSchema>;
export type AggregateExpression = z.infer<typeof AggregateExpressionSchema>;
export type NamedAggregate = z.infer<typeof NamedAggregateSchema>;
export type NamedQueryValue = z.infer<typeof NamedQueryValueSchema>;
export type QueryFieldSelection = z.infer<typeof QueryFieldSelectionSchema>;
export type RetrievalWindow = z.infer<typeof RetrievalWindowSchema>;
export type RetrievalOrder = z.infer<typeof RetrievalOrderSchema>;
export type TraverseValidAt = z.infer<typeof TraverseValidAtSchema>;
export type ScanNode = z.infer<typeof ScanNodeSchema>;
export type TraverseNode = z.infer<typeof TraverseNodeSchema>;
export type FilterNode = z.infer<typeof FilterNodeSchema>;
export type JoinNode = z.infer<typeof JoinNodeSchema>;
export type GroupNode = z.infer<typeof GroupNodeSchema>;
export type AggregateNode = z.infer<typeof AggregateNodeSchema>;
export type CalculateNode = z.infer<typeof CalculateNodeSchema>;
export type RetrieveNode = z.infer<typeof RetrieveNodeSchema>;
export type ProjectNode = z.infer<typeof ProjectNodeSchema>;
export type QueryIrV1 = z.infer<typeof QueryIrV1Schema>;
export type QueryIr = z.infer<typeof QueryIrSchema>;
export type QueryIntermediateRepresentation = QueryIr;
