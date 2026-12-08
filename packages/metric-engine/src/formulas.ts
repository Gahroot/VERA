import { Decimal } from "./decimal.js";
import type { NullBehavior } from "./nulls.js";
import type { MetricValue } from "./units.js";

export interface FormulaContext {
  /** Versions of result-determining semantic or metric inputs, keyed by stable input name. */
  readonly input_versions?: Readonly<Record<string, string>>;
}

export interface VersionedFormula<Inputs, UnitKey extends string = string> {
  readonly metric_key: string;
  readonly version: string;
  readonly output_unit: UnitKey;
  readonly null_behavior: NullBehavior;
  readonly evaluate: (
    inputs: Inputs,
    context: Readonly<FormulaContext>,
  ) => MetricValue<UnitKey> | null;
}

export interface FormulaEvaluation<UnitKey extends string = string> {
  readonly metric_key: string;
  readonly formula_version: string;
  readonly output_unit: UnitKey;
  readonly input_versions: Readonly<Record<string, string>>;
  readonly value: MetricValue<UnitKey> | null;
}

export class FormulaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FormulaError";
  }
}

function assertFormulaIdentity(metricKey: string, version: string): void {
  if (!/^[a-z][a-z0-9_.-]*$/u.test(metricKey)) {
    throw new FormulaError(`invalid metric key: ${metricKey}`);
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_.+-]*$/u.test(version)) {
    throw new FormulaError(`invalid formula version: ${version}`);
  }
}

export function defineFormula<Inputs, UnitKey extends string>(
  formula: VersionedFormula<Inputs, UnitKey>,
): Readonly<VersionedFormula<Inputs, UnitKey>> {
  assertFormulaIdentity(formula.metric_key, formula.version);
  if (formula.output_unit.length === 0) throw new FormulaError("formula output unit is required");
  return Object.freeze({ ...formula });
}

/** Evaluates a statically typed formula and records its exact formula/input versions. */
export function evaluateFormula<Inputs, UnitKey extends string>(
  formula: VersionedFormula<Inputs, UnitKey>,
  inputs: Inputs,
  context: FormulaContext = {},
): FormulaEvaluation<UnitKey> {
  assertFormulaIdentity(formula.metric_key, formula.version);
  const inputVersions = Object.freeze({ ...(context.input_versions ?? {}) });
  const evaluationContext = Object.freeze({ ...context, input_versions: inputVersions });
  const value = formula.evaluate(inputs, evaluationContext);
  if (value !== null) {
    if (!(value.amount instanceof Decimal)) {
      throw new FormulaError(
        `formula ${formula.metric_key}@${formula.version} returned a non-decimal`,
      );
    }
    if (value.unit !== formula.output_unit) {
      throw new FormulaError(
        `formula ${formula.metric_key}@${formula.version} returned ${value.unit}; expected ${formula.output_unit}`,
      );
    }
  }
  return Object.freeze({
    metric_key: formula.metric_key,
    formula_version: formula.version,
    output_unit: formula.output_unit,
    input_versions: inputVersions,
    value,
  });
}

type ErasedFormula = VersionedFormula<unknown, string>;

/** Append-only in-memory registry: the same metric/version cannot be replaced. */
export class FormulaRegistry {
  readonly #formulas = new Map<string, ErasedFormula>();

  register<Inputs, UnitKey extends string>(formula: VersionedFormula<Inputs, UnitKey>): this {
    const defined = defineFormula(formula);
    const identity = FormulaRegistry.identity(defined.metric_key, defined.version);
    if (this.#formulas.has(identity)) {
      throw new FormulaError(`formula already registered: ${identity}`);
    }
    this.#formulas.set(identity, defined as ErasedFormula);
    return this;
  }

  has(metricKey: string, version: string): boolean {
    return this.#formulas.has(FormulaRegistry.identity(metricKey, version));
  }

  versions(metricKey: string): readonly string[] {
    return [...this.#formulas.values()]
      .filter((formula) => formula.metric_key === metricKey)
      .map((formula) => formula.version)
      .sort();
  }

  get<Inputs = unknown, UnitKey extends string = string>(
    metricKey: string,
    version: string,
  ): Readonly<VersionedFormula<Inputs, UnitKey>> {
    const identity = FormulaRegistry.identity(metricKey, version);
    const formula = this.#formulas.get(identity);
    if (formula === undefined) throw new FormulaError(`unknown formula: ${identity}`);
    return formula as VersionedFormula<Inputs, UnitKey>;
  }

  evaluate<Inputs, UnitKey extends string = string>(
    metricKey: string,
    version: string,
    inputs: Inputs,
    context: FormulaContext = {},
  ): FormulaEvaluation<UnitKey> {
    return evaluateFormula(this.get<Inputs, UnitKey>(metricKey, version), inputs, context);
  }

  static identity(metricKey: string, version: string): string {
    assertFormulaIdentity(metricKey, version);
    return `${metricKey}@${version}`;
  }
}
