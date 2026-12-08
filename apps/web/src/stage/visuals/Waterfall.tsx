import { formatValue } from "../format";
import { Figure } from "../receipts";
import type { VisualOf } from "./types";

export function WaterfallVisual({ v }: { v: VisualOf<"waterfall"> }) {
  let level = 0;
  const bars = v.steps.map((s) => {
    const n = Number(s.value) || 0;
    let from: number;
    let to: number;
    if (s.kind === "delta") {
      from = level;
      to = level + n;
    } else {
      from = 0;
      to = n;
    }
    level = to;
    return { ...s, n, from, to };
  });
  const lo = Math.min(0, ...bars.map((b) => Math.min(b.from, b.to)));
  const hi = Math.max(1, ...bars.map((b) => Math.max(b.from, b.to)));
  const pct = (n: number) => ((n - lo) / (hi - lo)) * 100;

  return (
    <div className="vs-wf" style={{ gridTemplateColumns: `repeat(${bars.length}, minmax(0, 1fr))` }}>
      {bars.map((b, i) => {
        const bottom = pct(Math.min(b.from, b.to));
        const height = pct(Math.max(b.from, b.to)) - bottom;
        const cls = b.kind === "delta" ? (b.n < 0 ? "is-neg" : "is-pos") : b.kind === "start" ? "is-start" : "is-total";
        const next = bars[i + 1];
        return (
          <div key={`${b.label}-${i}`} className={`vs-wf__col ${cls}`} style={{ "--i": i } as React.CSSProperties}>
            <div className="vs-wf__plot">
              <div className="vs-wf__bar" style={{ bottom: `${bottom}%`, height: `max(8px, ${height}%)` }}>
                <span className="vs-wf__val">
                  <Figure value={b.kind === "delta" ? String(Math.abs(b.n)) : b.value} unit={v.unit} claimId={b.claimId} prefix={b.kind === "delta" ? (b.n < 0 ? "−" : "+") : ""} />
                </span>
              </div>
              {next ? <div className="vs-wf__link" style={{ bottom: `${pct(b.to)}%` }} /> : null}
            </div>
            <div className="vs-wf__label" title={formatValue(b.value, v.unit, "full")}>
              {b.label}
            </div>
          </div>
        );
      })}
    </div>
  );
}
