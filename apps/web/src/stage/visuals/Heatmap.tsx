import { useState } from "react";
import type { Tone } from "@vera/investigation";
import { formatValue } from "../format";
import type { VisualOf } from "./types";

const TONE: Record<Tone, string> = { neutral: "var(--vs-text)", good: "var(--vs-good)", watch: "var(--vs-watch)", risk: "var(--vs-risk)" };

export function HeatmapVisual({ v }: { v: VisualOf<"heatmap"> }) {
  const [sel, setSel] = useState<{ r: number; c: number } | null>(null);
  const nums = v.cells.flat().map((x) => (x === null ? NaN : Math.abs(Number(x)))).filter(Number.isFinite);
  const max = Math.max(1, ...nums);
  const selected = sel ? v.cells[sel.r]?.[sel.c] : undefined;
  return (
    <div className="vs-heat">
      <div className="vs-heat__scroll">
      <div className="vs-heat__grid" style={{ gridTemplateColumns: `minmax(150px, 1.4fr) repeat(${v.columns.length}, minmax(84px, 1fr))`, minWidth: `${170 + v.columns.length * 92}px` }}>
        <span />
        {v.columns.map((c) => (
          <span key={c} className="vs-heat__col">{c}</span>
        ))}
        {v.rows.map((row, r) => (
          <div key={row} className="vs-heat__row" style={{ "--i": r } as React.CSSProperties}>
            <span className="vs-heat__rowlabel">{row}</span>
            {v.columns.map((col, c) => {
              const raw = v.cells[r]?.[c] ?? null;
              const n = raw === null ? 0 : Math.abs(Number(raw)) || 0;
              const tone = v.tones?.[r]?.[c] ?? "neutral";
              const k = raw === null ? 0 : 0.08 + 0.62 * Math.sqrt(n / max);
              const isSel = sel?.r === r && sel.c === c;
              return (
                <button
                  type="button"
                  key={col}
                  className={`vs-heat__cell ${raw === null ? "is-null" : ""} ${isSel ? "is-sel" : ""} ${k > 0.45 ? "is-strong" : ""}`}
                  style={{ background: raw === null ? undefined : `color-mix(in srgb, ${TONE[tone]} ${(k * 100).toFixed(1)}%, transparent)`, borderColor: raw === null ? undefined : `color-mix(in srgb, ${TONE[tone]} ${(Math.min(0.9, k + 0.15) * 100).toFixed(1)}%, transparent)` }}
                  title={raw === null ? `${row} · ${col}: none` : `${row} · ${col}: ${formatValue(raw, v.unit, "full")}`}
                  onClick={() => setSel(isSel ? null : { r, c })}
                >
                  {raw === null || n === 0 ? "—" : formatValue(raw, v.unit)}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      </div>
      <p className="vs-heat__foot" aria-live="polite">
        {sel && selected !== undefined ? (
          <>
            <strong>{v.rows[sel.r]}</strong> · {v.columns[sel.c]}: <strong>{selected === null ? "none" : formatValue(selected, v.unit, "full")}</strong>
          </>
        ) : (
          "Stronger colour means more. Tap a cell for the exact figure."
        )}
      </p>
    </div>
  );
}
