/**
 * Hints for a failed store_sql query, from the catalog: the views the query names with their
 * columns, the views that do have a missing column, close spellings, and how to fix an ambiguous
 * column. The runtime returns them with the error so the model can fix the query and retry.
 */
export interface ViewColumns {
  name: string;
  columns: string[];
}

const MAX_COLS = 45;

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = dp[j]!;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return dp[b.length]!;
}

/** Names that look like `word`: same stem, contained, or a small edit away. */
function closeNames(word: string, names: readonly string[], n = 5): string[] {
  const w = word.toLowerCase();
  return names
    .map((name) => {
      const x = name.toLowerCase();
      const d = x === w ? 0 : x.includes(w) || w.includes(x) ? 1 : editDistance(w, x);
      return { name, d };
    })
    .filter((c) => c.d <= Math.max(2, Math.floor(w.length / 4)) || c.name.toLowerCase().split("_").some((p) => p.length > 3 && w.includes(p)))
    .sort((a, b) => a.d - b.d)
    .slice(0, n)
    .map((c) => c.name);
}

/** Views a query reads (FROM / JOIN targets that are catalog views). */
export function viewsInSql(sql: string, views: readonly ViewColumns[]): ViewColumns[] {
  const byName = new Map(views.map((v) => [v.name.toLowerCase(), v]));
  const out = new Map<string, ViewColumns>();
  for (const m of sql.matchAll(/\b(?:from|join)\s+["`[]?([A-Za-z_][A-Za-z0-9_]*)/gi)) {
    const v = byName.get(m[1]!.toLowerCase());
    if (v) out.set(v.name, v);
  }
  return [...out.values()];
}

const columnsLine = (v: ViewColumns) => `${v.name}(${v.columns.slice(0, MAX_COLS).join(", ")}${v.columns.length > MAX_COLS ? ", …" : ""})`;

/** A short hint for the error of one query, or "" when the catalog has nothing to add. */
export function sqlErrorHint(error: string, sql: string, views: readonly ViewColumns[]): string {
  const used = viewsInSql(sql, views);
  const hints: string[] = [];
  const noColumn = /no such column:\s*([A-Za-z0-9_."]+)/i.exec(error);
  const ambiguous = /ambiguous column name:\s*([A-Za-z0-9_."]+)/i.exec(error);
  const noTable = /no such table:\s*([A-Za-z0-9_."]+)|Not allowed: (?:table|view) ([A-Za-z0-9_]+)/i.exec(error);
  if (noColumn) {
    const col = noColumn[1]!.replace(/"/g, "").split(".").pop()!;
    const having = views.filter((v) => v.columns.includes(col)).map((v) => v.name);
    const near = closeNames(col, [...new Set(used.flatMap((v) => v.columns))]);
    if (near.length) hints.push(`Columns like "${col}" in the views you query: ${near.join(", ")}.`);
    if (having.length) hints.push(`"${col}" exists in: ${having.slice(0, 8).join(", ")} (join it, or select it from there).`);
    else hints.push(`No view has a column "${col}".`);
  } else if (ambiguous) {
    const col = ambiguous[1]!.replace(/"/g, "").split(".").pop()!;
    const both = used.filter((v) => v.columns.includes(col)).map((v) => v.name);
    hints.push(`"${col}" is in more than one view in this query (${both.join(", ") || "several"}): qualify it with the table alias (alias.${col}), also in GROUP BY, ORDER BY and SUM().`);
  } else if (noTable) {
    const name = (noTable[1] ?? noTable[2] ?? "").replace(/"/g, "");
    const near = closeNames(name, views.map((v) => v.name));
    hints.push(`"${name}" is not a governed view.${near.length ? ` Did you mean: ${near.join(", ")}?` : ""}`);
  }
  else if (/time limit|row-check budget/i.test(error))
    hints.push("The query is too heavy: join views on their full keys, filter early (properties, a month range) and aggregate each view in a CTE before joining, or split it into smaller queries.");
  if (used.length) hints.push(`Columns: ${used.map(columnsLine).join("; ")}.`);
  return hints.join(" ");
}

/** The (name, sql) of each query in a store_sql call's arguments. */
export function sqlOfArgs(args: Record<string, unknown>): { name: string; sql: string }[] {
  const out: { name: string; sql: string }[] = [];
  if (typeof args.sql === "string") out.push({ name: "q0", sql: args.sql });
  if (Array.isArray(args.queries))
    args.queries.forEach((q, i) => {
      const o = (q ?? {}) as Record<string, unknown>;
      out.push({ name: String(o.name ?? `q${i + 1}`), sql: String(o.sql ?? "") });
    });
  return out;
}

/** The failed queries of a store_sql result (a batch reports each query's error in data.results). */
export function failedSqlQueries(result: unknown): { name: string; error: string }[] {
  const data = (result as { data?: { results?: Record<string, unknown> } } | undefined)?.data;
  if (!data?.results || typeof data.results !== "object") return [];
  return Object.entries(data.results)
    .map(([name, r]) => ({ name, error: (r as { error?: unknown } | undefined)?.error }))
    .filter((x): x is { name: string; error: string } => typeof x.error === "string");
}

/**
 * Hints for every failed query of one call: from a thrown error ("name: error; name2: error" or a
 * single error) or from the failed queries of a batch result.
 */
export function sqlHintsFor(args: Record<string, unknown>, failures: readonly { name?: string; error: string }[], views: readonly ViewColumns[]): string {
  const queries = sqlOfArgs(args);
  const lines: string[] = [];
  for (const f of failures) {
    const q = (f.name ? queries.find((x) => x.name === f.name) : undefined) ?? (queries.length === 1 ? queries[0] : undefined);
    const hint = sqlErrorHint(f.error, q?.sql ?? queries.map((x) => x.sql).join("\n"), views);
    if (hint) lines.push(`- ${f.name ?? q?.name ?? "query"}: ${hint}`);
  }
  return lines.length ? `SQL hints from the catalog (fix and re-run only the failed queries; failed calls don't use up your reading rounds):\n${lines.join("\n")}` : "";
}

/** Splits a thrown store_sql error into per-query failures. */
export function failuresFromError(message: string, args: Record<string, unknown>): { name?: string; error: string }[] {
  const names = new Set(sqlOfArgs(args).map((q) => q.name));
  const parts = message.split(/;\s+(?=[A-Za-z0-9_ -]{1,60}:\s)/);
  const named = parts.map((p) => {
    const m = /^([A-Za-z0-9_ -]{1,60}):\s([\s\S]*)$/.exec(p);
    return m && names.has(m[1]!) ? { name: m[1]!, error: m[2]! } : null;
  });
  return named.every(Boolean) ? (named as { name: string; error: string }[]) : [{ error: message }];
}
