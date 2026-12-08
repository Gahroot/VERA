import { normalizeEntityIdentifier } from "./canonical-entity-resolution.js";

const IDENTIFIER_LIST_SEPARATOR = /[,;&|]/u;
/** `/` separates codes too, but only after placeholders such as `N/A` are recognised whole. */
const IDENTIFIER_SLASH_SEPARATOR = "/";
/**
 * Text a source uses to say "no code". It is absence, never an identifier shared by records.
 * The source is also valid as a case-insensitive PostgreSQL regular expression (`~*`), so a read
 * can treat a stored placeholder code as no code without restating the list.
 */
export const IDENTIFIER_PLACEHOLDER_PATTERN = "^(?:n/?a|none|tbd|[-\\u2013\\u2014]+)$";
const IDENTIFIER_PLACEHOLDER = new RegExp(IDENTIFIER_PLACEHOLDER_PATTERN, "iu");

/**
 * The exact codes a cell that may list several codes carries ("code-a, code-b"): ordered as
 * written, de-duplicated by normalized identifier, placeholders and blanks removed.
 */
export function splitIdentifierList(text: string): readonly string[] {
  const trimmed = text.trim();
  if (IDENTIFIER_PLACEHOLDER.test(trimmed)) return [];
  const codes: string[] = [];
  const seen = new Set<string>();
  const parts = trimmed
    .split(IDENTIFIER_LIST_SEPARATOR)
    .map((part) => part.trim())
    .filter((part) => !IDENTIFIER_PLACEHOLDER.test(part))
    .flatMap((part) => part.split(IDENTIFIER_SLASH_SEPARATOR));
  for (const part of parts) {
    const code = part.trim();
    if (code.length === 0 || IDENTIFIER_PLACEHOLDER.test(code)) continue;
    const key = normalizeEntityIdentifier(code);
    if (key.length === 0 || seen.has(key)) continue;
    seen.add(key);
    codes.push(code);
  }
  return codes;
}

/**
 * A stored text value some sources kept as a JSON string literal (`"ag68th"`), read as the text it
 * encodes. Anything that is not exactly one JSON string is returned unchanged.
 */
export function unquoteStoredText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length < 2 || !trimmed.startsWith('"') || !trimmed.endsWith('"')) return text;
  try {
    const decoded: unknown = JSON.parse(trimmed);
    return typeof decoded === "string" ? decoded : text;
  } catch {
    return text;
  }
}

/** How a loan's stated Yardi codes compare with the codes of the properties linked to it. */
export interface CollateralCodeComparison {
  /** Stated codes that no linked property carries, sorted. */
  readonly statedNotLinked: readonly string[];
  /** Linked property codes the statement omits, sorted. */
  readonly linkedNotStated: readonly string[];
}

function codeIndex(cells: readonly string[]): Map<string, string> {
  const index = new Map<string, string>();
  for (const cell of cells) {
    for (const code of splitIdentifierList(unquoteStoredText(cell))) {
      const key = normalizeEntityIdentifier(code);
      if (!index.has(key)) index.set(key, code);
    }
  }
  return index;
}

function missingFrom(
  source: ReadonlyMap<string, string>,
  other: ReadonlyMap<string, string>,
): string[] {
  return [...source]
    .filter(([key]) => !other.has(key))
    .map(([, code]) => code)
    .sort((left, right) => left.localeCompare(right, "en"));
}

/**
 * Compare the Yardi codes a loan states (one cell, possibly a list) with the codes of its linked
 * collateral properties (one cell each, possibly a list). Codes are matched as identifiers, so case,
 * spaces, dots, dashes and stored JSON quotes do not count as differences.
 */
export function compareCollateralCodes(
  stated: string,
  linked: readonly string[],
): CollateralCodeComparison {
  const statedCodes = codeIndex([stated]);
  const linkedCodes = codeIndex(linked);
  return {
    statedNotLinked: missingFrom(statedCodes, linkedCodes),
    linkedNotStated: missingFrom(linkedCodes, statedCodes),
  };
}
