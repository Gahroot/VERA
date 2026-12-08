export const DEFAULT_DIVISION_SCALE = 18;
export const MAX_INPUT_INTEGER_DIGITS = 38;
export const MAX_INPUT_SCALE = 18;
export const MAX_COMPUTATION_SCALE = 1_000;

export type DecimalInput = Decimal | string | bigint;

export type RoundingMode = "down" | "up" | "floor" | "ceiling" | "half-up" | "half-even";

export interface DecimalParseOptions {
  readonly max_integer_digits?: number;
  readonly max_scale?: number;
}

export interface PrecisionOptions {
  readonly scale?: number;
  readonly rounding?: RoundingMode;
}

export class DecimalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DecimalError";
  }
}

function assertScale(scale: number): void {
  if (!Number.isSafeInteger(scale) || scale < 0 || scale > MAX_COMPUTATION_SCALE) {
    throw new DecimalError(
      `decimal scale must be a safe integer between 0 and ${MAX_COMPUTATION_SCALE}`,
    );
  }
}

function powerOfTen(exponent: number): bigint {
  assertScale(exponent);
  return 10n ** BigInt(exponent);
}

function normalize(coefficient: bigint, scale: number): readonly [bigint, number] {
  if (coefficient === 0n) return [0n, 0];
  let normalizedCoefficient = coefficient;
  let normalizedScale = scale;
  while (normalizedScale > 0 && normalizedCoefficient % 10n === 0n) {
    normalizedCoefficient /= 10n;
    normalizedScale -= 1;
  }
  return [normalizedCoefficient, normalizedScale];
}

function roundingAdjustment(
  quotient: bigint,
  remainder: bigint,
  divisor: bigint,
  mode: RoundingMode,
): bigint {
  if (remainder === 0n) return 0n;
  const sign = remainder < 0n !== divisor < 0n ? -1n : 1n;
  const absoluteRemainder = remainder < 0n ? -remainder : remainder;
  const absoluteDivisor = divisor < 0n ? -divisor : divisor;

  switch (mode) {
    case "down":
      return 0n;
    case "up":
      return sign;
    case "floor":
      return sign < 0n ? -1n : 0n;
    case "ceiling":
      return sign > 0n ? 1n : 0n;
    case "half-up":
      return absoluteRemainder * 2n >= absoluteDivisor ? sign : 0n;
    case "half-even": {
      const doubled = absoluteRemainder * 2n;
      if (doubled > absoluteDivisor) return sign;
      if (doubled < absoluteDivisor) return 0n;
      return quotient % 2n === 0n ? 0n : sign;
    }
  }
}

function divideAndRound(numerator: bigint, denominator: bigint, mode: RoundingMode): bigint {
  if (denominator === 0n) throw new DecimalError("division by zero");
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  return quotient + roundingAdjustment(quotient, remainder, denominator, mode);
}

/** An immutable base-10 decimal backed by a bigint coefficient. JavaScript numbers are not accepted. */
export class Decimal {
  readonly coefficient: bigint;
  readonly scale: number;

  private constructor(coefficient: bigint, scale: number) {
    assertScale(scale);
    const [normalizedCoefficient, normalizedScale] = normalize(coefficient, scale);
    this.coefficient = normalizedCoefficient;
    this.scale = normalizedScale;
    Object.freeze(this);
  }

  static parse(value: string, options: DecimalParseOptions = {}): Decimal {
    const maxIntegerDigits = options.max_integer_digits ?? MAX_INPUT_INTEGER_DIGITS;
    const maxScale = options.max_scale ?? MAX_INPUT_SCALE;
    if (!Number.isSafeInteger(maxIntegerDigits) || maxIntegerDigits < 1) {
      throw new DecimalError("max_integer_digits must be a positive safe integer");
    }
    assertScale(maxScale);
    if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value)) {
      throw new DecimalError(`invalid fixed-precision decimal: ${value}`);
    }

    const negative = value.startsWith("-");
    const unsigned = negative ? value.slice(1) : value;
    const [whole = "0", fraction = ""] = unsigned.split(".");
    if (whole.length > maxIntegerDigits) {
      throw new DecimalError(`decimal exceeds ${maxIntegerDigits} integer digits`);
    }
    if (fraction.length > maxScale) {
      throw new DecimalError(`decimal exceeds scale ${maxScale}`);
    }
    const coefficient = BigInt(`${whole}${fraction}`) * (negative ? -1n : 1n);
    return new Decimal(coefficient, fraction.length);
  }

  static from(value: DecimalInput): Decimal {
    if (value instanceof Decimal) return value;
    if (typeof value === "bigint") return new Decimal(value, 0);
    if (typeof value === "string") return Decimal.parse(value);
    throw new DecimalError("decimal input must be a string, bigint, or Decimal");
  }

  /** Creates an exact decimal for internal and advanced callers; no contract precision limit is applied. */
  static fromScaledInteger(coefficient: bigint, scale: number): Decimal {
    assertScale(scale);
    return new Decimal(coefficient, scale);
  }

  add(otherInput: DecimalInput): Decimal {
    const other = Decimal.from(otherInput);
    const scale = Math.max(this.scale, other.scale);
    return new Decimal(
      this.coefficient * powerOfTen(scale - this.scale) +
        other.coefficient * powerOfTen(scale - other.scale),
      scale,
    );
  }

  subtract(otherInput: DecimalInput): Decimal {
    return this.add(Decimal.from(otherInput).negate());
  }

  multiply(otherInput: DecimalInput): Decimal {
    const other = Decimal.from(otherInput);
    return new Decimal(this.coefficient * other.coefficient, this.scale + other.scale);
  }

  divide(otherInput: DecimalInput, options: PrecisionOptions = {}): Decimal {
    const other = Decimal.from(otherInput);
    if (other.coefficient === 0n) throw new DecimalError("division by zero");
    const outputScale = options.scale ?? DEFAULT_DIVISION_SCALE;
    const rounding = options.rounding ?? "half-even";
    assertScale(outputScale);

    const exponent = other.scale + outputScale - this.scale;
    const numerator = exponent >= 0 ? this.coefficient * powerOfTen(exponent) : this.coefficient;
    const denominator =
      exponent >= 0 ? other.coefficient : other.coefficient * powerOfTen(-exponent);
    return new Decimal(divideAndRound(numerator, denominator, rounding), outputScale);
  }

  round(scale: number, rounding: RoundingMode = "half-even"): Decimal {
    assertScale(scale);
    if (scale >= this.scale) return this;
    const divisor = powerOfTen(this.scale - scale);
    return new Decimal(divideAndRound(this.coefficient, divisor, rounding), scale);
  }

  compare(otherInput: DecimalInput): -1 | 0 | 1 {
    const other = Decimal.from(otherInput);
    const scale = Math.max(this.scale, other.scale);
    const left = this.coefficient * powerOfTen(scale - this.scale);
    const right = other.coefficient * powerOfTen(scale - other.scale);
    return left < right ? -1 : left > right ? 1 : 0;
  }

  equals(otherInput: DecimalInput): boolean {
    return this.compare(otherInput) === 0;
  }

  abs(): Decimal {
    return this.coefficient < 0n ? this.negate() : this;
  }

  negate(): Decimal {
    return new Decimal(-this.coefficient, this.scale);
  }

  isZero(): boolean {
    return this.coefficient === 0n;
  }

  toString(): string {
    const negative = this.coefficient < 0n;
    const digits = (negative ? -this.coefficient : this.coefficient).toString();
    if (this.scale === 0) return `${negative ? "-" : ""}${digits}`;
    const padded = digits.padStart(this.scale + 1, "0");
    const splitAt = padded.length - this.scale;
    return `${negative ? "-" : ""}${padded.slice(0, splitAt)}.${padded.slice(splitAt)}`;
  }

  toFixed(scale: number, rounding: RoundingMode = "half-even"): string {
    assertScale(scale);
    const rounded = this.round(scale, rounding);
    const [whole, fraction = ""] = rounded.toString().split(".");
    return scale === 0 ? (whole ?? "0") : `${whole ?? "0"}.${fraction.padEnd(scale, "0")}`;
  }

  toJSON(): string {
    return this.toString();
  }
}

export function decimal(value: DecimalInput): Decimal {
  return Decimal.from(value);
}
