import { Figure } from "../receipts";
import type { VisualOf } from "./types";

export function BarsVisual({ v }: { v: VisualOf<"bars"> }) {
  const vals = v.bars.map((b) => Math.abs(Number(b.value)) || 0);
  const max = Math.max(1, ...vals);
  return (
    <div className="vs-bars">
      {v.bars.map((b, i) => (
        <div key={`${b.label}-${i}`} className={`vs-bar vs-tone--${b.tone ?? "neutral"}`} style={{ "--i": i } as React.CSSProperties}>
          <span className="vs-bar__label">{b.label}</span>
          <span className="vs-bar__track">
            <span className="vs-bar__fill" style={{ width: `${Math.max(1.5, ((vals[i] ?? 0) / max) * 100)}%` }} />
          </span>
          <Figure className="vs-bar__value" value={b.value} unit={v.unit} claimId={b.claimId} />
        </div>
      ))}
    </div>
  );
}
