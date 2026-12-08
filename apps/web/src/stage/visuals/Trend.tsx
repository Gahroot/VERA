import { formatAxis, formatDate, formatValue } from "../format";
import type { VisualOf } from "./types";

const W = 1000;
const H = 340;
const PAD = { l: 78, r: 120, t: 34, b: 46 };
const COLORS = ["var(--vs-accent)", "var(--vs-bar)", "var(--vs-dim)"];

function niceMax(n: number): number {
  if (n <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(n));
  const m = n / p;
  const step = m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10;
  return step * p;
}

export function TrendVisual({ v }: { v: VisualOf<"trend"> }) {
    const periods = [...new Set(v.series.flatMap((s) => s.points.map((p) => p.period)))];
  const all = v.series.flatMap((s) => s.points.map((p) => Number(p.value))).filter(Number.isFinite);
  const lo = Math.min(0, ...all);
  const hi = niceMax(Math.max(...all, 0) * 1.08);
  const x = (period: string) => {
    const i = periods.indexOf(period);
    return PAD.l + (periods.length <= 1 ? 0.5 : i / (periods.length - 1)) * (W - PAD.l - PAD.r);
  };
  const y = (n: number) => PAD.t + (1 - (n - lo) / (hi - lo || 1)) * (H - PAD.t - PAD.b);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => lo + f * (hi - lo));
  const label = (p: string) => formatDate(p).replace(/ \d{4}$/, "");

  // Only each series' latest value is labelled; when series end close together, push labels apart.
  const ends = v.series
    .map((s, si) => {
      const last = [...s.points].reverse().find((p) => Number.isFinite(Number(p.value)));
      return { si, y: last ? y(Number(last.value)) : 0 };
    })
    .sort((a, b) => a.y - b.y);
  for (let k = 1; k < ends.length; k++) ends[k]!.y = Math.max(ends[k]!.y, ends[k - 1]!.y + 24);
  const endLabelY: Record<number, number> = Object.fromEntries(ends.map((e) => [e.si, e.y]));
  // Annotations that sit near each other step down so their text never collides.
  const annotY = new Map<string, number>();
  {
    let lastX = -Infinity;
    let row = 0;
    for (const a of [...(v.annotations ?? [])].filter((a) => periods.includes(a.period)).sort((p, q) => x(p.period) - x(q.period))) {
      row = x(a.period) - lastX < 240 ? row + 1 : 0;
      lastX = x(a.period);
      annotY.set(a.period + a.text, PAD.t + 8 + row * 20);
    }
  }

  return (
    <div className="vs-trend">
      {v.series.length > 1 ? (
        <div className="vs-legend">
          {v.series.map((s, i) => (
            <span key={s.label}>
              <i style={{ background: COLORS[i % COLORS.length] }} />
              {s.label}
            </span>
          ))}
        </div>
      ) : null}
      <svg viewBox={`0 0 ${W} ${H}`} className="vs-svg" role="img" aria-label={v.title}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r + 20} y1={y(t)} y2={y(t)} className="vs-grid" />
            <text x={PAD.l - 14} y={y(t) + 5} className="vs-axis" textAnchor="end">
              {formatAxis(t, v.unit)}
            </text>
          </g>
        ))}
        {periods.map((p) => (
          <text key={p} x={x(p)} y={H - 14} className="vs-axis" textAnchor="middle">
            {label(p)}
          </text>
        ))}
        {(v.annotations ?? []).map((a) =>
          periods.includes(a.period) ? (
            <g key={a.period + a.text} className="vs-annot">
              <line x1={x(a.period)} x2={x(a.period)} y1={PAD.t - 6} y2={H - PAD.b} />
              <text x={x(a.period) + 10} y={annotY.get(a.period + a.text) ?? PAD.t + 8}>
                {a.text}
              </text>
            </g>
          ) : null,
        )}
        {v.series.map((s, si) => {
          const endY = endLabelY[si] ?? 0;
          const pts = s.points.filter((p) => Number.isFinite(Number(p.value))).map((p) => [x(p.period), y(Number(p.value))] as const);
          if (pts.length === 0) return null;
          const d = pts.map(([px, py], i) => `${i ? "L" : "M"}${px.toFixed(1)},${py.toFixed(1)}`).join(" ");
          const first = pts[0]!;
          const last = pts[pts.length - 1]!;
          const lastPoint = s.points[s.points.length - 1]!;
          return (
            <g key={s.label}>
              {si === 0 ? <path d={`${d} L${last[0]},${y(lo)} L${first[0]},${y(lo)} Z`} fill="color-mix(in srgb, var(--vs-accent) 8%, transparent)" className="vs-trend__area" /> : null}
              <path d={d} pathLength={1} className="vs-trend__line" stroke={COLORS[si % COLORS.length]} />
              {pts.map(([px, py], i) => (
                <circle key={i} cx={px} cy={py} r={i === pts.length - 1 ? 6 : 3.5} className={`vs-trend__dot ${i === pts.length - 1 ? "is-last" : ""}`} style={{ animationDelay: `${600 + i * 90}ms` }}>
                  <title>{`${s.label} · ${formatDate(s.points.filter((p) => Number.isFinite(Number(p.value)))[i]!.period)}: ${formatValue(s.points.filter((p) => Number.isFinite(Number(p.value)))[i]!.value, v.unit, "full")}`}</title>
                </circle>
              ))}
              <text x={last[0] + 14} y={endY + 6} className="vs-trend__end">
                {formatValue(lastPoint.value, v.unit)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
