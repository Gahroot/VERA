/**
 * Lenient parse of a JSON text that is still arriving (a tool call's arguments, token by token):
 * the longest prefix that ends after a complete value, with its open brackets closed. Strings and
 * numbers still being written are left out, so every value returned is complete.
 */
export function parsePartialJson(text: string): unknown {
  const stack: ("{" | "[")[] = [];
  const expectKey: boolean[] = [];
  let inString = false;
  let escape = false;
  let stringIsKey = false;
  let primitiveStart = -1;
  let safe = -1;
  let safeClosers = "";
  const closers = () =>
    stack
      .slice()
      .reverse()
      .map((c) => (c === "{" ? "}" : "]"))
      .join("");
  const markSafe = (at: number) => {
    safe = at;
    safeClosers = closers();
  };
  const endPrimitive = (at: number) => {
    if (primitiveStart >= 0) {
      primitiveStart = -1;
      markSafe(at);
    }
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') {
        inString = false;
        if (!stringIsKey) markSafe(i + 1);
      }
      continue;
    }
    const top = stack[stack.length - 1];
    switch (ch) {
      case '"':
        inString = true;
        stringIsKey = top === "{" && expectKey[expectKey.length - 1] === true;
        break;
      case "{":
      case "[":
        stack.push(ch);
        expectKey.push(ch === "{");
        if (ch === "[") markSafe(i + 1);
        break;
      case "}":
      case "]":
        endPrimitive(i);
        stack.pop();
        expectKey.pop();
        markSafe(i + 1);
        break;
      case ":":
        if (top === "{") expectKey[expectKey.length - 1] = false;
        break;
      case ",":
        endPrimitive(i);
        if (top === "{") expectKey[expectKey.length - 1] = true;
        break;
      default:
        if (/\s/.test(ch)) endPrimitive(i);
        else if (primitiveStart < 0) primitiveStart = i;
    }
  }
  if (safe < 0) return undefined;
  let prefix = text.slice(0, safe).replace(/,\s*$/, "");
  // A dangling key without its value ("{"a":1,"b"") is cut back to the last comma or bracket.
  prefix = prefix.replace(/,\s*"(?:[^"\\]|\\.)*"\s*:?\s*$/, "").replace(/([{[])\s*"(?:[^"\\]|\\.)*"\s*:?\s*$/, "$1");
  for (const candidate of [prefix + safeClosers, `${prefix}${closersFor(prefix)}`]) {
    try {
      return JSON.parse(candidate);
    } catch {
      // try the next closing
    }
  }
  return undefined;
}

/** Closers for an arbitrary prefix (outside strings). */
function closersFor(prefix: string): string {
  const stack: string[] = [];
  let inString = false;
  let escape = false;
  for (const ch of prefix) {
    if (inString) {
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") stack.push(ch);
    else if (ch === "}" || ch === "]") stack.pop();
  }
  return stack
    .reverse()
    .map((c) => (c === "{" ? "}" : "]"))
    .join("");
}
