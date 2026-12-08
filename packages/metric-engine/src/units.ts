import { Decimal, type DecimalInput, type PrecisionOptions } from "./decimal.js";

export interface MetricValue<UnitKey extends string = string> {
  readonly amount: Decimal;
  readonly unit: UnitKey;
}

export interface UnitDefinition<UnitKey extends string = string> {
  readonly key: UnitKey;
  /** Values may be converted only inside the same dimension. Use currency-specific dimensions. */
  readonly dimension: string;
  /** Multiplicative factor from this unit to the dimension's base unit. */
  readonly scale_to_base: DecimalInput;
  readonly symbol?: string;
}

export class UnitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnitError";
  }
}

export function metricValue<UnitKey extends string>(
  amount: DecimalInput,
  unit: UnitKey,
): MetricValue<UnitKey> {
  return Object.freeze({ amount: Decimal.from(amount), unit });
}

export function assertSameUnit(left: MetricValue, right: MetricValue, operation = "combine"): void {
  if (left.unit !== right.unit) {
    throw new UnitError(`cannot ${operation} ${left.unit} and ${right.unit}`);
  }
}

/** Explicit, immutable unit conversions. No currency exchange is inferred. */
export class UnitRegistry<UnitKey extends string = string> {
  readonly #definitions = new Map<UnitKey, Readonly<UnitDefinition<UnitKey>>>();

  constructor(definitions: readonly UnitDefinition<UnitKey>[] = []) {
    for (const definition of definitions) this.register(definition);
  }

  register(definition: UnitDefinition<UnitKey>): this {
    if (definition.key.length === 0 || definition.dimension.length === 0) {
      throw new UnitError("unit key and dimension must be non-empty");
    }
    if (this.#definitions.has(definition.key)) {
      throw new UnitError(`unit already registered: ${definition.key}`);
    }
    const scaleToBase = Decimal.from(definition.scale_to_base);
    if (scaleToBase.compare("0") <= 0) {
      throw new UnitError(`unit scale must be positive: ${definition.key}`);
    }
    this.#definitions.set(
      definition.key,
      Object.freeze({ ...definition, scale_to_base: scaleToBase }),
    );
    return this;
  }

  get(key: UnitKey): Readonly<UnitDefinition<UnitKey>> {
    const definition = this.#definitions.get(key);
    if (definition === undefined) throw new UnitError(`unknown unit: ${key}`);
    return definition;
  }

  compatible(left: UnitKey, right: UnitKey): boolean {
    return this.get(left).dimension === this.get(right).dimension;
  }

  convert(
    value: MetricValue<UnitKey>,
    targetUnit: UnitKey,
    precision: PrecisionOptions = {},
  ): MetricValue<UnitKey> {
    const source = this.get(value.unit);
    if (value.unit === targetUnit) return value;
    const target = this.get(targetUnit);
    if (source.dimension !== target.dimension) {
      throw new UnitError(`cannot convert ${value.unit} to ${targetUnit}`);
    }
    const amount = value.amount
      .multiply(source.scale_to_base)
      .divide(target.scale_to_base, precision);
    return metricValue(amount, targetUnit);
  }
}

export function addMetricValues<UnitKey extends string>(
  left: MetricValue<UnitKey>,
  right: MetricValue<UnitKey>,
): MetricValue<UnitKey> {
  assertSameUnit(left, right, "add");
  return metricValue(left.amount.add(right.amount), left.unit);
}

export function subtractMetricValues<UnitKey extends string>(
  left: MetricValue<UnitKey>,
  right: MetricValue<UnitKey>,
): MetricValue<UnitKey> {
  assertSameUnit(left, right, "subtract");
  return metricValue(left.amount.subtract(right.amount), left.unit);
}
