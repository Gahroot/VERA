import {
  DecimalStringSchema,
  LocalDateSchema,
  type TypedValue,
  TypedValueSchema,
} from "@vera/contracts";

export type NormalizationErrorCode =
  | "conflicting_currency"
  | "conflicting_sign"
  | "invalid_currency"
  | "invalid_date"
  | "invalid_decimal"
  | "invalid_normalization_policy"
  | "invalid_unit";

export class TypedValueNormalizationError extends Error {
  readonly code: NormalizationErrorCode;
  readonly lexical_value: string;

  constructor(code: NormalizationErrorCode, message: string, lexicalValue: string) {
    super(message);
    this.name = "TypedValueNormalizationError";
    this.code = code;
    this.lexical_value = lexicalValue;
  }
}

export interface NullSemantics {
  readonly none?: readonly string[];
  readonly not_applicable?: readonly string[];
  readonly case_sensitive?: boolean;
  readonly trim?: boolean;
}

export const DEFAULT_NULL_SEMANTICS: Readonly<Required<NullSemantics>> = Object.freeze({
  none: Object.freeze(["null", "none", "nil"]),
  not_applicable: Object.freeze(["n/a", "na", "not applicable"]),
  case_sensitive: false,
  trim: true,
});

export interface DecimalNormalizationOptions {
  readonly decimal_separator?: "." | ",";
  readonly grouping_separator?: "," | "." | " " | "\u00a0" | "'" | null;
  readonly allow_parentheses?: boolean;
  readonly allow_trailing_sign?: boolean;
  readonly max_integer_digits?: number;
  readonly max_fraction_digits?: number;
}

export interface SignNormalizationOptions {
  readonly allow_parentheses?: boolean;
  readonly allow_trailing_sign?: boolean;
}

export interface NormalizedSign {
  readonly sign: 1 | -1;
  readonly magnitude: string;
}

export interface UnitNormalizationOptions {
  readonly aliases?: Readonly<Record<string, string>>;
  readonly allowed_units?: readonly string[];
}

export type DateOrder = "dmy" | "mdy" | "ymd";

export interface DateNormalizationOptions {
  readonly date_order?: DateOrder;
}

export type PercentageUnit = "basis_point" | "percent" | "ratio";

export interface NormalizedTypedValue {
  readonly value: TypedValue;
  /** The exact source text, before trimming, case folding, sign handling, or affix removal. */
  readonly original_lexical_value: string;
}

interface CommonValueNormalizationSpec {
  readonly nulls?: NullSemantics;
}

export type TypedValueNormalizationSpec =
  | (CommonValueNormalizationSpec & {
      readonly kind: "date";
      readonly date?: DateNormalizationOptions;
    })
  | (CommonValueNormalizationSpec & {
      readonly kind: "decimal";
      readonly number?: DecimalNormalizationOptions;
      readonly unit?: string | null;
      readonly currency?: string | null;
      readonly unit_options?: UnitNormalizationOptions;
    })
  | (CommonValueNormalizationSpec & {
      readonly kind: "integer";
      readonly number?: DecimalNormalizationOptions;
      readonly unit?: string | null;
      readonly unit_options?: UnitNormalizationOptions;
    })
  | (CommonValueNormalizationSpec & {
      readonly kind: "money";
      readonly currency?: string;
      readonly currency_symbols?: readonly string[];
      readonly number?: DecimalNormalizationOptions;
      readonly unit?: string | null;
      readonly unit_options?: UnitNormalizationOptions;
    })
  | (CommonValueNormalizationSpec & {
      readonly kind: "percentage";
      readonly input_unit?: PercentageUnit;
      readonly output_unit?: PercentageUnit;
      readonly number?: DecimalNormalizationOptions;
    });

const DEFAULT_NUMBER_OPTIONS: Required<DecimalNormalizationOptions> = Object.freeze({
  decimal_separator: ".",
  grouping_separator: ",",
  allow_parentheses: true,
  allow_trailing_sign: true,
  max_integer_digits: 38,
  max_fraction_digits: 18,
});

const DEFAULT_UNIT_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  "%": "percent",
  "basis point": "basis_point",
  "basis points": "basis_point",
  bp: "basis_point",
  bps: "basis_point",
  percent: "percent",
  percentage: "percent",
  ratio: "ratio",
  sf: "square_foot",
  sqft: "square_foot",
  "sq ft": "square_foot",
  "square feet": "square_foot",
  "square foot": "square_foot",
  sqm: "square_meter",
  "sq m": "square_meter",
  "square meter": "square_meter",
  "square meters": "square_meter",
});

const CURRENCY_SYMBOLS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  AUD: Object.freeze(["A$"]),
  CAD: Object.freeze(["C$", "CA$"]),
  CHF: Object.freeze(["CHF"]),
  CNY: Object.freeze(["CN¥", "RMB"]),
  EUR: Object.freeze(["€"]),
  GBP: Object.freeze(["£"]),
  INR: Object.freeze(["₹"]),
  JPY: Object.freeze(["JP¥", "¥"]),
  USD: Object.freeze(["$", "US$"]),
});

const ENGLISH_MONTHS: Readonly<Record<string, number>> = Object.freeze({
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
});

function fail(code: NormalizationErrorCode, lexicalValue: string, message: string): never {
  throw new TypedValueNormalizationError(code, message, lexicalValue);
}

function foldNullToken(value: string, semantics: Required<NullSemantics>): string {
  const trimmed = semantics.trim ? value.trim() : value;
  return semantics.case_sensitive ? trimmed : trimmed.toLocaleLowerCase("en-US");
}

function resolveNullSemantics(semantics: NullSemantics = {}): Required<NullSemantics> {
  return {
    none: semantics.none ?? DEFAULT_NULL_SEMANTICS.none,
    not_applicable: semantics.not_applicable ?? DEFAULT_NULL_SEMANTICS.not_applicable,
    case_sensitive: semantics.case_sensitive ?? DEFAULT_NULL_SEMANTICS.case_sensitive,
    trim: semantics.trim ?? DEFAULT_NULL_SEMANTICS.trim,
  };
}

/** Returns an explicit absence value for configured null tokens; ordinary text returns null. */
export function normalizeNull(
  lexicalValue: string,
  semanticsInput: NullSemantics = {},
): Extract<TypedValue, { kind: "absence" }> | null {
  const semantics = resolveNullSemantics(semanticsInput);
  const none = new Set(semantics.none.map((token) => foldNullToken(token, semantics)));
  const notApplicable = new Set(
    semantics.not_applicable.map((token) => foldNullToken(token, semantics)),
  );

  for (const token of none) {
    if (notApplicable.has(token)) {
      fail(
        "invalid_normalization_policy",
        lexicalValue,
        `null token ${JSON.stringify(token)} has conflicting meanings`,
      );
    }
  }

  const candidate = foldNullToken(lexicalValue, semantics);
  if (none.has(candidate)) return Object.freeze({ kind: "absence", value: "none" });
  if (notApplicable.has(candidate)) {
    return Object.freeze({ kind: "absence", value: "not_applicable" });
  }
  return null;
}

/** Extracts one accounting sign and rejects combinations such as `(-10)` or `10-+`. */
export function normalizeSign(
  lexicalValue: string,
  options: SignNormalizationOptions = {},
): NormalizedSign {
  const allowParentheses = options.allow_parentheses ?? true;
  const allowTrailingSign = options.allow_trailing_sign ?? true;
  let candidate = lexicalValue.trim();
  let sign: 1 | -1 = 1;
  let signCount = 0;

  const opens = candidate.startsWith("(");
  const closes = candidate.endsWith(")");
  if (opens || closes) {
    if (!allowParentheses || !opens || !closes) {
      fail("conflicting_sign", lexicalValue, "unbalanced or forbidden accounting parentheses");
    }
    sign = -1;
    signCount += 1;
    candidate = candidate.slice(1, -1).trim();
  }

  const leading = candidate.at(0);
  if (leading === "+" || leading === "-" || leading === "−") {
    sign = leading === "+" ? 1 : -1;
    signCount += 1;
    candidate = candidate.slice(1).trimStart();
  }

  const trailing = candidate.at(-1);
  if (trailing === "+" || trailing === "-" || trailing === "−") {
    if (!allowTrailingSign) {
      fail("conflicting_sign", lexicalValue, "trailing signs are forbidden");
    }
    sign = trailing === "+" ? 1 : -1;
    signCount += 1;
    candidate = candidate.slice(0, -1).trimEnd();
  }

  if (signCount > 1) {
    fail("conflicting_sign", lexicalValue, "multiple signs are ambiguous");
  }
  if (candidate.length === 0) {
    fail("invalid_decimal", lexicalValue, "a sign must be followed by a magnitude");
  }
  return Object.freeze({ sign, magnitude: candidate });
}

function resolveNumberOptions(
  lexicalValue: string,
  options: DecimalNormalizationOptions,
): Required<DecimalNormalizationOptions> {
  const decimalSeparator = options.decimal_separator ?? DEFAULT_NUMBER_OPTIONS.decimal_separator;
  const groupingSeparator =
    options.grouping_separator !== undefined
      ? options.grouping_separator
      : decimalSeparator === "."
        ? ","
        : ".";
  const resolved: Required<DecimalNormalizationOptions> = {
    ...DEFAULT_NUMBER_OPTIONS,
    ...options,
    decimal_separator: decimalSeparator,
    grouping_separator: groupingSeparator,
  };
  if (resolved.decimal_separator === resolved.grouping_separator) {
    fail(
      "invalid_normalization_policy",
      lexicalValue,
      "decimal and grouping separators must differ",
    );
  }
  if (
    !Number.isInteger(resolved.max_integer_digits) ||
    resolved.max_integer_digits < 1 ||
    resolved.max_integer_digits > 38
  ) {
    fail(
      "invalid_normalization_policy",
      lexicalValue,
      "max integer digits must be between 1 and 38",
    );
  }
  if (
    !Number.isInteger(resolved.max_fraction_digits) ||
    resolved.max_fraction_digits < 0 ||
    resolved.max_fraction_digits > 18
  ) {
    fail(
      "invalid_normalization_policy",
      lexicalValue,
      "max fraction digits must be between 0 and 18",
    );
  }
  return resolved;
}

function canonicalDecimalFromParts(
  sign: 1 | -1,
  wholeInput: string,
  fractionInput: string,
): string {
  const whole = wholeInput.replace(/^0+(?=\d)/u, "") || "0";
  const fraction = fractionInput.replace(/0+$/u, "");
  const magnitude = fraction.length === 0 ? whole : `${whole}.${fraction}`;
  return sign === -1 && /[1-9]/u.test(magnitude) ? `-${magnitude}` : magnitude;
}

/** Canonicalizes a fixed-precision lexical number without binary floating-point conversion. */
export function normalizeDecimal(
  lexicalValue: string,
  optionsInput: DecimalNormalizationOptions = {},
): string {
  if (lexicalValue.length > 16_000) {
    fail("invalid_decimal", lexicalValue, "decimal lexical value is too long");
  }
  const options = resolveNumberOptions(lexicalValue, optionsInput);
  const signed = normalizeSign(lexicalValue, options);
  if (!/\d/u.test(signed.magnitude)) {
    fail("invalid_decimal", lexicalValue, "decimal value must contain at least one digit");
  }
  const segments = signed.magnitude.split(options.decimal_separator);
  if (segments.length > 2) {
    fail("invalid_decimal", lexicalValue, "decimal value has multiple decimal separators");
  }

  let whole = segments[0] ?? "";
  const fraction = segments[1] ?? "";
  if (whole.length === 0) whole = "0";
  if (fraction.length > 0 && options.grouping_separator !== null) {
    if (fraction.includes(options.grouping_separator)) {
      fail(
        "invalid_decimal",
        lexicalValue,
        "grouping separators are not allowed after the decimal",
      );
    }
  }
  if (!/^\d*$/u.test(fraction)) {
    fail("invalid_decimal", lexicalValue, "fractional component must contain only digits");
  }

  const grouping = options.grouping_separator;
  if (grouping !== null && whole.includes(grouping)) {
    const groups = whole.split(grouping);
    const first = groups[0] ?? "";
    if (
      groups.length < 2 ||
      !/^\d{1,3}$/u.test(first) ||
      groups.slice(1).some((group) => !/^\d{3}$/u.test(group))
    ) {
      fail("invalid_decimal", lexicalValue, "grouping separators must delimit three digits");
    }
    whole = groups.join("");
  }
  if (!/^\d+$/u.test(whole)) {
    fail("invalid_decimal", lexicalValue, "integer component must contain only digits");
  }

  const canonical = canonicalDecimalFromParts(signed.sign, whole, fraction);
  const unsigned = canonical.startsWith("-") ? canonical.slice(1) : canonical;
  const [canonicalWhole = "", canonicalFraction = ""] = unsigned.split(".");
  if (canonicalWhole.length > options.max_integer_digits) {
    fail("invalid_decimal", lexicalValue, "decimal exceeds the configured integer precision");
  }
  if (canonicalFraction.length > options.max_fraction_digits) {
    fail("invalid_decimal", lexicalValue, "decimal exceeds the configured fractional precision");
  }
  return canonical;
}

function parseContractDecimal(value: string, lexicalValue: string): string {
  const parsed = DecimalStringSchema.safeParse(value);
  if (!parsed.success) {
    fail("invalid_decimal", lexicalValue, "normalized decimal exceeds contract precision");
  }
  return parsed.data;
}

export function normalizeCurrency(lexicalValue: string): string {
  const currency = lexicalValue.normalize("NFKC").trim().toUpperCase();
  if (!/^[A-Z]{3}$/u.test(currency)) {
    fail("invalid_currency", lexicalValue, "currency must be a three-letter ISO-style code");
  }
  return currency;
}

function unitLookupKey(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US");
}

export function normalizeUnit(
  lexicalValue: string,
  options: UnitNormalizationOptions = {},
): string {
  const aliases = { ...DEFAULT_UNIT_ALIASES, ...options.aliases };
  const aliasMap = new Map<string, string>();
  for (const [alias, canonical] of Object.entries(aliases)) {
    const key = unitLookupKey(alias);
    const existing = aliasMap.get(key);
    if (existing !== undefined && existing !== canonical) {
      fail(
        "invalid_normalization_policy",
        lexicalValue,
        `unit alias ${JSON.stringify(alias)} has conflicting canonical values`,
      );
    }
    aliasMap.set(key, canonical);
  }

  const normalizedWhitespace = lexicalValue.normalize("NFKC").trim().replace(/\s+/gu, " ");
  const canonical = aliasMap.get(unitLookupKey(normalizedWhitespace)) ?? normalizedWhitespace;
  if (canonical.length === 0 || canonical.length > 64) {
    fail("invalid_unit", lexicalValue, "unit must contain between 1 and 64 characters");
  }
  if (options.allowed_units !== undefined && !options.allowed_units.includes(canonical)) {
    fail("invalid_unit", lexicalValue, `unit ${JSON.stringify(canonical)} is not allowed`);
  }
  return canonical;
}

function normalizeDateParts(
  lexicalValue: string,
  year: number,
  month: number,
  day: number,
): string {
  if (year < 1 || year > 9999) {
    fail("invalid_date", lexicalValue, "date year must contain exactly four digits");
  }
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const maximumDay = daysInMonth[month - 1];
  if (maximumDay === undefined || day < 1 || day > maximumDay) {
    fail("invalid_date", lexicalValue, "date contains an invalid month or day");
  }
  const normalized = `${year.toString().padStart(4, "0")}-${month
    .toString()
    .padStart(2, "0")}-${day.toString().padStart(2, "0")}`;
  return LocalDateSchema.parse(normalized);
}

export function normalizeLocalDate(
  lexicalValue: string,
  options: DateNormalizationOptions = {},
): string {
  const candidate = lexicalValue.trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/u.exec(candidate);
  if (iso !== null) {
    return normalizeDateParts(lexicalValue, Number(iso[1]), Number(iso[2]), Number(iso[3]));
  }

  const namedMonth = /^(\d{1,2})[\s-]+([A-Za-z]+)[,\s-]+(\d{4})$/u.exec(candidate);
  const leadingMonth = /^([A-Za-z]+)[\s-]+(\d{1,2})(?:,|\s)+\s*(\d{4})$/u.exec(candidate);
  const named = namedMonth ?? leadingMonth;
  if (named !== null) {
    const monthFirst = named === leadingMonth;
    const monthName = monthFirst ? named[1] : named[2];
    const dayText = monthFirst ? named[2] : named[1];
    const month = monthName === undefined ? undefined : ENGLISH_MONTHS[monthName.toLowerCase()];
    if (month === undefined || dayText === undefined || named[3] === undefined) {
      fail("invalid_date", lexicalValue, "date contains an unknown English month");
    }
    return normalizeDateParts(lexicalValue, Number(named[3]), month, Number(dayText));
  }

  const numeric = /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})$/u.exec(candidate);
  if (numeric === null || options.date_order === undefined) {
    fail("invalid_date", lexicalValue, "non-ISO numeric dates require an explicit date_order");
  }
  const parts = numeric.slice(1).map(Number);
  const positions: Record<DateOrder, readonly [number, number, number]> = {
    dmy: [2, 1, 0],
    mdy: [2, 0, 1],
    ymd: [0, 1, 2],
  };
  const [yearIndex, monthIndex, dayIndex] = positions[options.date_order];
  const yearText = numeric[yearIndex + 1];
  if (yearText?.length !== 4) {
    fail("invalid_date", lexicalValue, "date year must contain exactly four digits");
  }
  return normalizeDateParts(
    lexicalValue,
    parts[yearIndex] ?? 0,
    parts[monthIndex] ?? 0,
    parts[dayIndex] ?? 0,
  );
}

/** Alias emphasizing that date normalization always returns a calendar date, never an instant. */
export function normalizeDate(
  lexicalValue: string,
  options: DateNormalizationOptions = {},
): string {
  return normalizeLocalDate(lexicalValue, options);
}

function stripAffix(value: string, affix: string): string | null {
  if (value.startsWith(affix)) return value.slice(affix.length).trimStart();
  if (value.endsWith(affix)) return value.slice(0, -affix.length).trimEnd();
  return null;
}

function moneyMagnitude(
  lexicalValue: string,
  configuredCurrency: string | undefined,
  currencySymbols: readonly string[] | undefined,
): { readonly magnitude: string; readonly currency: string; readonly sign: 1 | -1 } {
  const signed = normalizeSign(lexicalValue);
  let magnitude = signed.magnitude;
  const leadingCode = /^([A-Za-z]{3})(?:\s+|(?=\d))/u.exec(magnitude)?.[1];
  const trailingCode = /(?:\s+|(?<=\d))([A-Za-z]{3})$/u.exec(magnitude)?.[1];
  if (leadingCode !== undefined && trailingCode !== undefined) {
    fail("conflicting_currency", lexicalValue, "money value contains multiple currency codes");
  }
  const lexicalCurrency = leadingCode ?? trailingCode;
  const currency = normalizeCurrency(configuredCurrency ?? lexicalCurrency ?? "");
  if (lexicalCurrency !== undefined && normalizeCurrency(lexicalCurrency) !== currency) {
    fail("conflicting_currency", lexicalValue, "money currency conflicts with configured currency");
  }
  if (lexicalCurrency !== undefined) {
    const stripped = stripAffix(magnitude, lexicalCurrency);
    if (stripped === null) {
      fail("invalid_currency", lexicalValue, "currency code must be a prefix or suffix");
    }
    magnitude = stripped;
  } else {
    const symbols = [...(currencySymbols ?? CURRENCY_SYMBOLS[currency] ?? [])].sort(
      (left, right) => right.length - left.length || left.localeCompare(right),
    );
    const symbol = symbols.find((candidate) => stripAffix(magnitude, candidate) !== null);
    if (symbol !== undefined) magnitude = stripAffix(magnitude, symbol) ?? magnitude;
  }
  return { magnitude, currency, sign: signed.sign };
}

function shiftDecimal(value: string, places: number): string {
  const sign: 1 | -1 = value.startsWith("-") ? -1 : 1;
  const unsigned = sign === -1 ? value.slice(1) : value;
  const [whole = "0", fraction = ""] = unsigned.split(".");
  const digits = `${whole}${fraction}`;
  const point = whole.length + places;
  if (point <= 0) return canonicalDecimalFromParts(sign, "0", `${"0".repeat(-point)}${digits}`);
  if (point >= digits.length) {
    return canonicalDecimalFromParts(sign, `${digits}${"0".repeat(point - digits.length)}`, "");
  }
  return canonicalDecimalFromParts(sign, digits.slice(0, point), digits.slice(point));
}

function percentageMarker(lexicalValue: string): {
  readonly magnitude: string;
  readonly unit: PercentageUnit | null;
} {
  const candidate = lexicalValue.trim();
  const markers: readonly [RegExp, PercentageUnit][] = [
    [/\s*(?:basis\s+points?|bps?|bp)\s*$/iu, "basis_point"],
    [/\s*(?:%|percent(?:age)?)\s*$/iu, "percent"],
  ];
  for (const [pattern, unit] of markers) {
    if (pattern.test(candidate))
      return { magnitude: candidate.replace(pattern, "").trimEnd(), unit };
  }
  return { magnitude: candidate, unit: null };
}

function normalizedResult(value: TypedValue, lexicalValue: string): NormalizedTypedValue {
  const parsed = TypedValueSchema.parse(value);
  return Object.freeze({ value: Object.freeze(parsed), original_lexical_value: lexicalValue });
}

export function normalizeTypedValue(
  lexicalValue: string,
  spec: TypedValueNormalizationSpec,
): NormalizedTypedValue {
  const absence = normalizeNull(lexicalValue, spec.nulls);
  if (absence !== null) return normalizedResult(absence, lexicalValue);

  switch (spec.kind) {
    case "date":
      return normalizedResult(
        { kind: "date", value: normalizeLocalDate(lexicalValue, spec.date) },
        lexicalValue,
      );
    case "decimal": {
      const unit = spec.unit == null ? null : normalizeUnit(spec.unit, spec.unit_options);
      const currency = spec.currency == null ? null : normalizeCurrency(spec.currency);
      return normalizedResult(
        { kind: "decimal", value: normalizeDecimal(lexicalValue, spec.number), unit, currency },
        lexicalValue,
      );
    }
    case "integer": {
      const value = normalizeDecimal(lexicalValue, {
        ...spec.number,
        max_fraction_digits: 0,
      });
      const unit = spec.unit == null ? null : normalizeUnit(spec.unit, spec.unit_options);
      return normalizedResult({ kind: "integer", value, unit }, lexicalValue);
    }
    case "money": {
      const money = moneyMagnitude(lexicalValue, spec.currency, spec.currency_symbols);
      const unsignedValue = normalizeDecimal(money.magnitude, spec.number);
      const value =
        money.sign === -1 && unsignedValue !== "0" ? `-${unsignedValue}` : unsignedValue;
      const unit = spec.unit == null ? null : normalizeUnit(spec.unit, spec.unit_options);
      return normalizedResult(
        {
          kind: "decimal",
          value: parseContractDecimal(value, lexicalValue),
          unit,
          currency: money.currency,
        },
        lexicalValue,
      );
    }
    case "percentage": {
      const marked = percentageMarker(lexicalValue);
      const inputUnit = marked.unit ?? spec.input_unit ?? "percent";
      if (
        marked.unit !== null &&
        spec.input_unit !== undefined &&
        marked.unit !== spec.input_unit
      ) {
        fail(
          "invalid_unit",
          lexicalValue,
          "percentage marker conflicts with configured input unit",
        );
      }
      const outputUnit = spec.output_unit ?? "ratio";
      const inputPlaces: Record<PercentageUnit, number> = {
        basis_point: -4,
        percent: -2,
        ratio: 0,
      };
      const outputPlaces: Record<PercentageUnit, number> = {
        basis_point: 4,
        percent: 2,
        ratio: 0,
      };
      const parsed = normalizeDecimal(marked.magnitude, spec.number);
      const value = shiftDecimal(parsed, inputPlaces[inputUnit] + outputPlaces[outputUnit]);
      return normalizedResult(
        {
          kind: "decimal",
          value: parseContractDecimal(value, lexicalValue),
          unit: outputUnit,
          currency: null,
        },
        lexicalValue,
      );
    }
  }
}

export function normalizeMoney(
  lexicalValue: string,
  spec: Omit<Extract<TypedValueNormalizationSpec, { kind: "money" }>, "kind"> = {},
): NormalizedTypedValue {
  return normalizeTypedValue(lexicalValue, { ...spec, kind: "money" });
}

export function normalizePercentage(
  lexicalValue: string,
  spec: Omit<Extract<TypedValueNormalizationSpec, { kind: "percentage" }>, "kind"> = {},
): NormalizedTypedValue {
  return normalizeTypedValue(lexicalValue, { ...spec, kind: "percentage" });
}

export function normalizeDecimalValue(
  lexicalValue: string,
  spec: Omit<Extract<TypedValueNormalizationSpec, { kind: "decimal" }>, "kind"> = {},
): NormalizedTypedValue {
  return normalizeTypedValue(lexicalValue, { ...spec, kind: "decimal" });
}

export function normalizeDateValue(
  lexicalValue: string,
  spec: Omit<Extract<TypedValueNormalizationSpec, { kind: "date" }>, "kind"> = {},
): NormalizedTypedValue {
  return normalizeTypedValue(lexicalValue, { ...spec, kind: "date" });
}

const US_STATES: Readonly<Record<string, string>> = Object.freeze({
  alabama: "al",
  alaska: "ak",
  arizona: "az",
  arkansas: "ar",
  california: "ca",
  colorado: "co",
  connecticut: "ct",
  delaware: "de",
  "district of columbia": "dc",
  florida: "fl",
  georgia: "ga",
  hawaii: "hi",
  idaho: "id",
  illinois: "il",
  indiana: "in",
  iowa: "ia",
  kansas: "ks",
  kentucky: "ky",
  louisiana: "la",
  maine: "me",
  maryland: "md",
  massachusetts: "ma",
  michigan: "mi",
  minnesota: "mn",
  mississippi: "ms",
  missouri: "mo",
  montana: "mt",
  nebraska: "ne",
  nevada: "nv",
  "new hampshire": "nh",
  "new jersey": "nj",
  "new mexico": "nm",
  "new york": "ny",
  "north carolina": "nc",
  "north dakota": "nd",
  ohio: "oh",
  oklahoma: "ok",
  oregon: "or",
  pennsylvania: "pa",
  "rhode island": "ri",
  "south carolina": "sc",
  "south dakota": "sd",
  tennessee: "tn",
  texas: "tx",
  utah: "ut",
  vermont: "vt",
  virginia: "va",
  washington: "wa",
  "west virginia": "wv",
  wisconsin: "wi",
  wyoming: "wy",
});

/** US state name/code equivalence, shared by selection and filtering. Unknown regions stay unknown. */
export function normalizeUsState(value: string): string | undefined {
  const normalized = value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[.'’`]/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  if (Object.values(US_STATES).includes(normalized)) return normalized.toUpperCase();
  return US_STATES[normalized]?.toUpperCase();
}
