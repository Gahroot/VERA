/** Display only: legacy reports append a machine-generated trailing list to the prose. */
export function splitRecordReferences(text: string): { prose: string; records: string } {
  const marker = /(?:^|\s)Records:\s+/g;
  const matches = [...text.matchAll(marker)];
  const last = matches.at(-1);
  if (!last) return { prose: text, records: "" };
  const rest = text.slice(last.index + last[0].length).trim();
  // The server appends a comma-separated id list; don't rewrite an ordinary sentence.
  if (!/^[\w#§.:/-]+(?:,\s*[\w#§.:/-]+)*\.?$/.test(rest)) return { prose: text, records: "" };
  return { prose: text.slice(0, last.index).trimEnd(), records: rest };
}
