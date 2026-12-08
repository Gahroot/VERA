import {
  DEFAULT_DIVISION_SCALE,
  Decimal,
  MAX_INPUT_INTEGER_DIGITS,
  MAX_INPUT_SCALE,
} from "./decimal.js";

export const HOUSE_FORMULA_MAX_LENGTH = 500;
export const HOUSE_FORMULA_MAX_TOKENS = 200;
export const HOUSE_FORMULA_MAX_DEPTH = 32;
/** Division in house formulas rounds half-even to this scale unless overridden. */
export const HOUSE_FORMULA_DIVISION_ROUNDING = "half-even" as const;

export type HouseFormulaFunction = "min" | "max" | "abs";
export type HouseFormulaOperator = "+" | "-" | "*" | "/";

export type HouseFormulaNode =
  | { readonly kind: "number"; readonly value: Decimal }
  | { readonly kind: "input"; readonly name: string }
  | { readonly kind: "negate"; readonly operand: HouseFormulaNode }
  | {
      readonly kind: "binary";
      readonly operator: HouseFormulaOperator;
      readonly left: HouseFormulaNode;
      readonly right: HouseFormulaNode;
    }
  | {
      readonly kind: "call";
      readonly name: HouseFormulaFunction;
      readonly args: readonly HouseFormulaNode[];
    };

export interface HouseFormula {
  readonly root: HouseFormulaNode;
  /** Deterministic text, stable across whitespace variants; used for hashing. */
  readonly canonical: string;
  readonly inputs: readonly string[];
}

export type HouseFormulaParseResult =
  | { readonly ok: true; readonly formula: HouseFormula }
  | { readonly ok: false; readonly problems: readonly string[] };

export type HouseFormulaEvaluation =
  | { readonly ok: true; readonly value: Decimal }
  | {
      readonly ok: false;
      readonly reason: "division_by_zero" | "missing_input";
      readonly input?: string;
    };

const FUNCTION_NAMES: ReadonlySet<string> = new Set(["min", "max", "abs"]);

type Token =
  | { readonly type: "number" | "ident"; readonly text: string; readonly position: number }
  | {
      readonly type: "op" | "lparen" | "rparen" | "comma";
      readonly text: string;
      readonly position: number;
    }
  | { readonly type: "end"; readonly text: ""; readonly position: number };

class SyntaxProblem {
  constructor(readonly message: string) {}
}

function tokenize(source: string): Token[] | string {
  const tokens: Token[] = [];
  let index = 0;
  while (index < source.length) {
    const char = source.charAt(index);
    const position = index + 1;
    if (/\s/u.test(char)) {
      index += 1;
      continue;
    }
    const rest = source.slice(index);
    const number = /^\d+(?:\.\d+)?/u.exec(rest);
    if (number) {
      if (/^[A-Za-z_.]/u.test(rest.slice(number[0].length))) {
        return `Unexpected "${rest.charAt(number[0].length)}" at position ${position + number[0].length}.`;
      }
      tokens.push({ type: "number", text: number[0], position });
      index += number[0].length;
      continue;
    }
    const word = /^[A-Za-z_][A-Za-z0-9_]*/u.exec(rest);
    if (word) {
      if (!/^[a-z][a-z0-9_]*$/u.test(word[0])) {
        return `"${word[0]}" at position ${position} isn't a valid name; use lowercase letters, digits and underscores, starting with a letter.`;
      }
      tokens.push({ type: "ident", text: word[0], position });
      index += word[0].length;
      continue;
    }
    if ("+-*/".includes(char)) tokens.push({ type: "op", text: char, position });
    else if (char === "(") tokens.push({ type: "lparen", text: char, position });
    else if (char === ")") tokens.push({ type: "rparen", text: char, position });
    else if (char === ",") tokens.push({ type: "comma", text: char, position });
    else return `Unexpected "${char}" at position ${position}.`;
    index += 1;
  }
  tokens.push({ type: "end", text: "", position: source.length + 1 });
  return tokens;
}

class Parser {
  private index = 0;
  private depth = 0;
  readonly identifiers: { name: string; position: number }[] = [];

  constructor(private readonly tokens: readonly Token[]) {}

  private peek(): Token {
    const token = this.tokens[this.index] ?? this.tokens[this.tokens.length - 1];
    if (token === undefined) throw new Error("token stream is empty");
    return token;
  }

  private next(): Token {
    const token = this.peek();
    if (token.type !== "end") this.index += 1;
    return token;
  }

  private unexpected(token: Token): SyntaxProblem {
    return new SyntaxProblem(
      token.type === "end"
        ? "The formula ends unexpectedly."
        : `Unexpected "${token.text}" at position ${token.position}.`,
    );
  }

  private enter(): void {
    this.depth += 1;
    if (this.depth > HOUSE_FORMULA_MAX_DEPTH) {
      throw new SyntaxProblem(
        `The formula is nested too deeply (at most ${HOUSE_FORMULA_MAX_DEPTH} levels).`,
      );
    }
  }

  parseFormula(): HouseFormulaNode {
    const node = this.expression();
    const token = this.peek();
    if (token.type !== "end") throw this.unexpected(token);
    return node;
  }

  private expression(): HouseFormulaNode {
    let left = this.term();
    for (;;) {
      const token = this.peek();
      if (token.type !== "op" || (token.text !== "+" && token.text !== "-")) return left;
      this.next();
      left = { kind: "binary", operator: token.text, left, right: this.term() };
    }
  }

  private term(): HouseFormulaNode {
    let left = this.unary();
    for (;;) {
      const token = this.peek();
      if (token.type !== "op" || (token.text !== "*" && token.text !== "/")) return left;
      this.next();
      left = { kind: "binary", operator: token.text, left, right: this.unary() };
    }
  }

  private unary(): HouseFormulaNode {
    const token = this.peek();
    if (token.type === "op" && (token.text === "-" || token.text === "+")) {
      this.next();
      this.enter();
      const operand = this.unary();
      this.depth -= 1;
      return token.text === "-" ? { kind: "negate", operand } : operand;
    }
    return this.primary();
  }

  private primary(): HouseFormulaNode {
    const token = this.next();
    if (token.type === "number") {
      const digits = token.text.replace(/^0+(?=\d)/u, "");
      try {
        return { kind: "number", value: Decimal.parse(digits) };
      } catch {
        throw new SyntaxProblem(
          `The number at position ${token.position} is too large or has too many decimal places.`,
        );
      }
    }
    if (token.type === "lparen") {
      this.enter();
      const inner = this.expression();
      this.depth -= 1;
      const close = this.next();
      if (close.type !== "rparen") throw this.unexpected(close);
      return inner;
    }
    if (token.type === "ident") {
      if (this.peek().type === "lparen") {
        if (!FUNCTION_NAMES.has(token.text)) {
          throw new SyntaxProblem(`"${token.text}" isn't a known function; use min, max or abs.`);
        }
        const name = token.text as HouseFormulaFunction;
        this.next();
        this.enter();
        const args: HouseFormulaNode[] = [this.expression()];
        while (this.peek().type === "comma") {
          this.next();
          args.push(this.expression());
        }
        this.depth -= 1;
        const close = this.next();
        if (close.type !== "rparen") throw this.unexpected(close);
        if (name === "abs" && args.length !== 1) {
          throw new SyntaxProblem("abs takes exactly one value.");
        }
        if (name !== "abs" && args.length < 2) {
          throw new SyntaxProblem(`${name} needs at least two values.`);
        }
        return { kind: "call", name, args };
      }
      if (FUNCTION_NAMES.has(token.text)) {
        throw new SyntaxProblem(`"${token.text}" is a function and must be followed by "(".`);
      }
      this.identifiers.push({ name: token.text, position: token.position });
      return { kind: "input", name: token.text };
    }
    throw this.unexpected(token);
  }
}

function precedence(node: HouseFormulaNode): number {
  if (node.kind !== "binary") return 3;
  return node.operator === "+" || node.operator === "-" ? 1 : 2;
}

function render(node: HouseFormulaNode): string {
  switch (node.kind) {
    case "number":
      return node.value.toString();
    case "input":
      return node.name;
    case "negate": {
      const inner = render(node.operand);
      return node.operand.kind === "binary" || node.operand.kind === "negate"
        ? `-(${inner})`
        : `-${inner}`;
    }
    case "call":
      return `${node.name}(${node.args.map(render).join(", ")})`;
    case "binary": {
      const own = precedence(node);
      const left = render(node.left);
      const right = render(node.right);
      const leftText = precedence(node.left) < own ? `(${left})` : left;
      // Right operands of equal precedence keep parentheses so a - (b - c) stays distinct.
      const rightText = precedence(node.right) <= own ? `(${right})` : right;
      return `${leftText} ${node.operator} ${rightText}`;
    }
  }
}

export function parseHouseFormula(
  source: string,
  inputs: readonly string[],
): HouseFormulaParseResult {
  const problems: string[] = [];
  for (const input of inputs) {
    if (!/^[a-z][a-z0-9_]*$/u.test(input)) {
      problems.push(
        `Input name "${input}" isn't valid; use lowercase letters, digits and underscores, starting with a letter.`,
      );
    } else if (FUNCTION_NAMES.has(input)) {
      problems.push(`"${input}" is a function name and can't be used as an input.`);
    }
  }
  if (new Set(inputs).size !== inputs.length) problems.push("Input names must be unique.");
  if (problems.length > 0) return { ok: false, problems };
  if (source.length > HOUSE_FORMULA_MAX_LENGTH) {
    return {
      ok: false,
      problems: [`The formula is too long (at most ${HOUSE_FORMULA_MAX_LENGTH} characters).`],
    };
  }
  if (source.trim() === "") return { ok: false, problems: ["The formula is empty."] };
  const tokens = tokenize(source);
  if (typeof tokens === "string") return { ok: false, problems: [tokens] };
  if (tokens.length - 1 > HOUSE_FORMULA_MAX_TOKENS) {
    return {
      ok: false,
      problems: [`The formula has too many parts (at most ${HOUSE_FORMULA_MAX_TOKENS}).`],
    };
  }
  const parser = new Parser(tokens);
  let root: HouseFormulaNode;
  try {
    root = parser.parseFormula();
  } catch (error) {
    if (error instanceof SyntaxProblem) return { ok: false, problems: [error.message] };
    throw error;
  }
  const declared = new Set(inputs);
  const used = new Set<string>();
  for (const { name } of parser.identifiers) {
    if (used.has(name)) continue;
    used.add(name);
    if (!declared.has(name)) problems.push(`"${name}" isn't one of this calculation's inputs.`);
  }
  for (const input of inputs) {
    if (!used.has(input)) problems.push(`Input "${input}" isn't used in the formula.`);
  }
  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    formula: { root, canonical: render(root), inputs: [...inputs].sort() },
  };
}

class EvaluationFailure {
  constructor(
    readonly reason: "division_by_zero" | "missing_input",
    readonly input?: string,
  ) {}
}

export function evaluateHouseFormula(
  formula: HouseFormula,
  values: ReadonlyMap<string, Decimal>,
  options: { readonly divisionScale?: number } = {},
): HouseFormulaEvaluation {
  const scale = options.divisionScale ?? DEFAULT_DIVISION_SCALE;
  const evaluate = (node: HouseFormulaNode): Decimal => {
    switch (node.kind) {
      case "number":
        return node.value;
      case "input": {
        const value = values.get(node.name);
        if (value === undefined) throw new EvaluationFailure("missing_input", node.name);
        return value;
      }
      case "negate":
        return evaluate(node.operand).negate();
      case "call": {
        const args = node.args.map(evaluate);
        const [first, ...rest] = args;
        if (first === undefined) throw new Error("function call without arguments");
        if (node.name === "abs") return first.abs();
        return rest.reduce((best, value) => {
          const order = value.compare(best);
          return (node.name === "min" ? order < 0 : order > 0) ? value : best;
        }, first);
      }
      case "binary": {
        const left = evaluate(node.left);
        const right = evaluate(node.right);
        switch (node.operator) {
          case "+":
            return left.add(right);
          case "-":
            return left.subtract(right);
          case "*":
            return left.multiply(right);
          case "/":
            if (right.isZero()) throw new EvaluationFailure("division_by_zero");
            return left.divide(right, { scale, rounding: HOUSE_FORMULA_DIVISION_ROUNDING });
        }
      }
    }
  };
  try {
    return { ok: true, value: evaluate(formula.root) };
  } catch (error) {
    if (error instanceof EvaluationFailure) {
      return error.input === undefined
        ? { ok: false, reason: error.reason }
        : { ok: false, reason: error.reason, input: error.input };
    }
    throw error;
  }
}

const MAX_EXPONENT = MAX_INPUT_INTEGER_DIGITS + MAX_INPUT_SCALE;

/**
 * Parses a number as shown in a report or spreadsheet cell. Accepts a leading currency
 * symbol ($, €, £), validly grouped thousands commas, `-` or `(x)` negatives and exponent
 * forms. Percentages are rejected (ambiguous between 5 and 0.05), as are placeholders like
 * "-", "—" and "N/A". Values beyond Decimal's input limits return null.
 */
export function parseReportedNumber(text: string): Decimal | null {
  let rest = text.trim();
  let negative = false;
  if (rest.startsWith("(") && rest.endsWith(")")) {
    negative = true;
    rest = rest.slice(1, -1).trim();
  }
  if (rest.startsWith("-")) {
    if (negative) return null;
    negative = true;
    rest = rest.slice(1).trim();
  }
  if (/^[$€£]/u.test(rest)) rest = rest.slice(1).trim();
  if (rest.startsWith("-")) {
    if (negative) return null;
    negative = true;
    rest = rest.slice(1).trim();
  }
  const match = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/u.exec(rest);
  if (!match) return null;
  const whole = (match[1] ?? "").replaceAll(",", "");
  let fraction = match[2] ?? "";
  const exponentText = match[3];
  let digits = `${whole}${fraction}`;
  if (exponentText !== undefined) {
    const unsignedExponent = exponentText.replace(/^[+-]/u, "").replace(/^0+(?=\d)/u, "");
    if (unsignedExponent.length > 3) return null;
    const magnitude = Number.parseInt(unsignedExponent, 10);
    if (magnitude > MAX_EXPONENT) return null;
    const exponent = exponentText.startsWith("-") ? -magnitude : magnitude;
    const pointAt = whole.length + exponent;
    if (pointAt <= 0) {
      fraction = `${"0".repeat(-pointAt)}${digits}`;
      digits = "0";
    } else if (pointAt >= digits.length) {
      digits = digits.padEnd(pointAt, "0");
      fraction = "";
    } else {
      fraction = digits.slice(pointAt);
      digits = digits.slice(0, pointAt);
    }
  } else {
    digits = whole;
  }
  const integer = digits.replace(/^0+(?=\d)/u, "");
  const trimmedFraction = fraction.replace(/0+$/u, "");
  const canonical = trimmedFraction === "" ? integer : `${integer}.${trimmedFraction}`;
  try {
    const value = Decimal.parse(canonical);
    return negative ? value.negate() : value;
  } catch {
    return null;
  }
}
