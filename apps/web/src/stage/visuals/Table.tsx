import { useState } from "react";
import { formatValue } from "../format";
import type { VisualOf } from "./types";

/** Column width class from its content: prose gets room to read, short values never wrap. */
function widthClass(values: (string | null)[], label: string): string {
  const lens = values.map((x) => (x ?? "").length);
  const avg = lens.length ? lens.reduce((a, b) => a + b, 0) / lens.length : 0;
  const max = Math.max(label.length, ...lens, 0);
  if (avg > 60) return "is-prose";
  if (max <= 24) return "is-tight";
  return "is-mid";
}

export function TableVisual({ v }: { v: VisualOf<"table"> }) {
  const [page, setPage] = useState(0);
  const size = 10;
  const start = page * size;
  const end = Math.min(start + size, v.rows.length);
  const widths = v.columns.map((c) => (c.unit && c.unit !== "date" ? "" : widthClass(v.rows.map((r) => r[c.key] ?? null), c.label)));
  const hasProse = widths.includes("is-prose");
  return (
    <>
    <div className="vs-tablewrap" tabIndex={0} aria-label={`${v.title} table`}>
      <table className={`vs-table${hasProse ? " has-prose" : ""}`}>
        <thead>
          <tr>
            {v.columns.map((c) => (
              <th key={c.key} className={`${c.unit && c.unit !== "date" ? "is-num" : ""} ${widths[v.columns.indexOf(c)]}`}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {v.rows.slice(start, end).map((r, i) => (
            <tr key={i} style={{ "--i": i } as React.CSSProperties}>
              {v.columns.map((c, ci) => {
                const raw = r[c.key] ?? null;
                return (
                  <td key={c.key} className={`${c.unit && c.unit !== "date" ? "is-num" : ""} ${widths[ci]} ${ci === 0 ? "is-first" : ""} ${raw === null ? "is-null" : ""}`}>
                    {raw === null ? "—" : c.unit ? formatValue(raw, c.unit, c.unit === "USD" ? "full" : "compact") : raw}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    {v.rows.length > size ? <div className="vc-pagination">
      <button type="button" className="vc-link" onClick={() => setPage(page - 1)} disabled={page === 0}>Previous rows</button>
      <span aria-live="polite">{start + 1}–{end} of {v.rows.length}</span>
      <button type="button" className="vc-link" onClick={() => setPage(page + 1)} disabled={end >= v.rows.length}>Next rows</button>
    </div> : null}
    </>
  );
}
