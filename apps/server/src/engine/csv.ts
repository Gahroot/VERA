/** RFC 4180 CSV parsing (quoted fields, escaped quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

export interface CsvRow {
  /** 1-based data row number (header excluded), for citations. */
  __row: number;
  [column: string]: string | number;
}

export function csvObjects(text: string): { header: string[]; rows: CsvRow[] } {
  const [header = [], ...data] = parseCsv(text);
  const rows = data.map((cells, i) => {
    const o: CsvRow = { __row: i + 1 };
    header.forEach((h, j) => (o[h] = cells[j] ?? ""));
    return o;
  });
  return { header, rows };
}
