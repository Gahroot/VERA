/**
 * Fast RFC 4180 CSV reader for the store loader: lines without quotes are split
 * directly; quoted records (embedded commas, quotes, newlines) take the slow path.
 */
export function parseCsvFast(text: string): string[][] {
  const out: string[][] = [];
  const n = text.length;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (i < n) {
    let nl = text.indexOf("\n", i);
    if (nl < 0) nl = n;
    let line = text.slice(i, nl);
    if (line.indexOf('"') < 0) {
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (line !== "") out.push(line.split(","));
      i = nl + 1;
      continue;
    }
    // slow path: one quoted record, possibly spanning lines
    const row: string[] = [];
    let field = "";
    let quoted = false;
    let j = i;
    for (; j < n; j++) {
      const c = text[j]!;
      if (quoted) {
        if (c === '"') {
          if (text[j + 1] === '"') {
            field += '"';
            j++;
          } else quoted = false;
        } else field += c;
      } else if (c === '"') quoted = true;
      else if (c === ",") {
        row.push(field);
        field = "";
      } else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[j + 1] === "\n") j++;
        break;
      } else field += c;
    }
    row.push(field);
    out.push(row);
    i = j + 1;
  }
  return out;
}
