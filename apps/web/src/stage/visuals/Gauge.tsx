import type { Tone } from "@vera/investigation";
import { formatValue } from "../format";
import { Figure } from "../receipts";
import type { VisualOf } from "./types";

const CX = 200;
const CY = 190;
const R = 150;
const START = Math.PI; // left
const SWEEP = Math.PI; // half circle

const TONE: Record<Tone, string> = { neutral: "var(--vs-accent)", good: "var(--vs-good)", watch: "var(--vs-watch)", risk: "var(--vs-risk)" };

function pt(angle: number, r: number) {
  return [CX + Math.cos(angle) * r, CY - Math.sin(angle) * r] as const;
}

function arc(a0: number, a1: number, r: number) {
  const [x0, y0] = pt(a0, r);
  const [x1, y1] = pt(a1, r);
  return `M${x0.toFixed(2)},${y0.toFixed(2)} A${r},${r} 0 ${Math.abs(a0 - a1) > Math.PI ? 1 : 0} 1 ${x1.toFixed(2)},${y1.toFixed(2)}`;
}

/**
 * Arc gauge. Each threshold's tone colours the band *below* it (e.g. a risk
 * covenant at 1.25×: everything under 1.25× is red); above the last
 * threshold is "good".
 */
export function GaugeVisual({ v }: { v: VisualOf<"gauge"> }) {
  const min = Number(v.min);
  const max = Number(v.max);
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  const angle = (n: number) => START - ((clamp(n) - min) / (max - min || 1)) * SWEEP;
  const ths = [...v.thresholds].sort((a, b) => Number(a.value) - Number(b.value));
  const bands: { from: number; to: number; tone: Tone }[] = [];
  let prev = min;
  for (const t of ths) {
    bands.push({ from: prev, to: Number(t.value), tone: t.tone });
    prev = Number(t.value);
  }
  bands.push({ from: prev, to: max, tone: "good" });
  const value = Number(v.value);
  const valueTone = bands.find((b) => value >= b.from && value < b.to)?.tone ?? (value >= max ? "good" : (bands[0]?.tone ?? "neutral"));
  const needle = (n: number) => (angle(n) * 180) / Math.PI;
  const cmp = v.compareValue ? Number(v.compareValue.value) : null;

  return (
    <div className="vs-gauge">
      <svg viewBox="0 0 400 226" className="vs-svg vs-gauge__svg" role="img" aria-label={`${v.title}: ${formatValue(v.value, v.unit)}`}>
        <path d={arc(START, 0, R)} className="vs-gauge__track" />
        {bands.map((b, i) => (
          <path key={i} d={arc(angle(b.from), angle(b.to), R)} stroke={TONE[b.tone]} className="vs-gauge__band" style={{ animationDelay: `${300 + i * 140}ms` }} />
        ))}
        {ths.map((t) => {
          const a = angle(Number(t.value));
          const [x0, y0] = pt(a, R - 20);
          const [x1, y1] = pt(a, R + 16);
          return (
            <g key={t.label} className="vs-gauge__th">
              <line x1={x0} y1={y0} x2={x1} y2={y1} stroke={TONE[t.tone]} />
            </g>
          );
        })}
        {cmp !== null ? (
          <g className="vs-gauge__ghost" style={{ "--to": `${-needle(cmp)}deg` } as React.CSSProperties}>
            <line x1={CX} y1={CY} x2={CX + R - 26} y2={CY} />
          </g>
        ) : null}
        <g className="vs-gauge__needle" style={{ "--to": `${-needle(value)}deg`, color: TONE[valueTone] } as React.CSSProperties}>
          <line x1={CX} y1={CY} x2={CX + R - 14} y2={CY} />
          <circle cx={CX + R - 14} cy={CY} r={5} />
        </g>
        <circle cx={CX} cy={CY} r={10} className="vs-gauge__hub" />
        <text x={CX - R} y={CY + 30} className="vs-axis" textAnchor="middle">{formatValue(v.min, v.unit)}</text>
        <text x={CX + R} y={CY + 30} className="vs-axis" textAnchor="middle">{formatValue(v.max, v.unit)}</text>
      </svg>
      <div className="vs-gauge__readout">
        <span className={`vs-gauge__value vs-tone--${valueTone}`}>
          <Figure value={v.value} unit={v.unit} claimId={v.claimId} />
        </span>
        <ul className="vs-gauge__ths">
          {ths.map((t) => (
            <li key={t.label}>
              <i style={{ background: TONE[t.tone] }} />
              <span>{t.label.replace(/\s*\d+(\.\d+)?\s*[x×]?\s*$/i, "")}</span>
              <strong>{formatValue(t.value, v.unit)}</strong>
            </li>
          ))}
        </ul>
        {v.compareValue ? (
          <span className="vs-gauge__cmp">
            <i /> {v.compareValue.label}: <strong>{formatValue(v.compareValue.value, v.unit)}</strong>
          </span>
        ) : null}
      </div>
    </div>
  );
}
