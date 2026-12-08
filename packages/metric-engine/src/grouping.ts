import {
  type AggregateOperation,
  type AggregateOptions,
  aggregateMetricValues,
  countMetricValues,
} from "./aggregates.js";
import type { MetricValue } from "./units.js";

export type DimensionValue = string | number | boolean | null;
export type DimensionSelectors<Row> = Readonly<Record<string, (row: Row) => DimensionValue>>;

export interface MetricGroup<Row> {
  readonly key: string;
  readonly dimensions: Readonly<Record<string, DimensionValue>>;
  readonly rows: readonly Row[];
}

export interface GroupedMetric<UnitKey extends string = string> {
  readonly key: string;
  readonly dimensions: Readonly<Record<string, DimensionValue>>;
  readonly value: MetricValue<UnitKey> | null;
}

function canonicalDimensions(dimensions: Readonly<Record<string, DimensionValue>>): string {
  return JSON.stringify(
    Object.keys(dimensions)
      .sort()
      .map((key) => [key, dimensions[key]]),
  );
}

function selectDimensions<Row>(
  row: Row,
  selectors: DimensionSelectors<Row>,
): Readonly<Record<string, DimensionValue>> {
  const dimensions: Record<string, DimensionValue> = {};
  for (const name of Object.keys(selectors).sort()) {
    const selector = selectors[name];
    if (selector === undefined) continue;
    const value = selector(row);
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new TypeError(`grouping dimension ${name} must be finite`);
    }
    Object.defineProperty(dimensions, name, {
      value: Object.is(value, -0) ? 0 : value,
      enumerable: true,
    });
  }
  return Object.freeze(dimensions);
}

/** Groups rows by typed dimensions. Output order and keys are deterministic. */
export function groupBy<Row>(
  rows: readonly Row[],
  selectors: DimensionSelectors<Row>,
): readonly MetricGroup<Row>[] {
  const groups = new Map<
    string,
    { dimensions: Readonly<Record<string, DimensionValue>>; rows: Row[] }
  >();
  for (const row of rows) {
    const dimensions = selectDimensions(row, selectors);
    const key = canonicalDimensions(dimensions);
    const existing = groups.get(key);
    if (existing === undefined) groups.set(key, { dimensions, rows: [row] });
    else existing.rows.push(row);
  }
  return [...groups]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, group]) =>
      Object.freeze({ key, dimensions: group.dimensions, rows: Object.freeze(group.rows) }),
    );
}

export interface AggregateByOptions<Row, UnitKey extends string> extends AggregateOptions<UnitKey> {
  readonly dimensions: DimensionSelectors<Row>;
  readonly value: (row: Row) => MetricValue<UnitKey> | null | undefined;
  readonly operation: AggregateOperation;
}

type ValueAggregateByOptions<Row, UnitKey extends string> = AggregateByOptions<Row, UnitKey> & {
  readonly operation: Exclude<AggregateOperation, "count">;
};

type CountAggregateByOptions<Row, UnitKey extends string> = AggregateByOptions<Row, UnitKey> & {
  readonly operation: "count";
};

export function aggregateBy<Row, UnitKey extends string>(
  rows: readonly Row[],
  options: CountAggregateByOptions<Row, UnitKey>,
): readonly GroupedMetric<"count">[];
export function aggregateBy<Row, UnitKey extends string>(
  rows: readonly Row[],
  options: ValueAggregateByOptions<Row, UnitKey>,
): readonly GroupedMetric<UnitKey>[];
export function aggregateBy<Row, UnitKey extends string>(
  rows: readonly Row[],
  options: AggregateByOptions<Row, UnitKey>,
): readonly GroupedMetric<UnitKey | "count">[] {
  return groupBy(rows, options.dimensions).map((group) => {
    const values = group.rows.map(options.value);
    const value =
      options.operation === "count"
        ? countMetricValues(values, options.null_behavior)
        : aggregateMetricValues(values, options.operation, options);
    return Object.freeze({
      key: group.key,
      dimensions: group.dimensions,
      value,
    });
  });
}
