/** Minimal YAML front-matter reader for the document library (scalars and string lists). */
export type FrontValue = string | number | boolean | null | string[];

function scalar(raw: string): string | number | boolean | null {
  const v = raw.trim();
  if (v === "" || v === "null" || v === "~") return null;
  if (v === "true") return true;
  if (v === "false") return false;
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1).replace(/\\"/g, '"');
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  return v;
}

export function splitFrontMatter(text: string): { meta: Record<string, FrontValue>; body: string; bodyStartLine: number } {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return { meta: {}, body: text, bodyStartLine: 1 };
  const end = lines.indexOf("---", 1);
  if (end < 0) return { meta: {}, body: text, bodyStartLine: 1 };
  const meta: Record<string, FrontValue> = {};
  let listKey: string | null = null;
  for (const line of lines.slice(1, end)) {
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && listKey) {
      (meta[listKey] as string[]).push(String(scalar(item[1]!)));
      continue;
    }
    const kv = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const [, key, rest] = kv;
    if (rest!.trim() === "" || rest!.trim() === "[]") {
      meta[key!] = [];
      listKey = key!;
    } else {
      const inline = /^\[(.*)\]$/.exec(rest!.trim());
      meta[key!] = inline ? inline[1]!.split(",").map((s) => String(scalar(s))).filter(Boolean) : scalar(rest!);
      listKey = null;
    }
  }
  return { meta, body: lines.slice(end + 1).join("\n"), bodyStartLine: end + 2 };
}
