import { useState } from "react";
import type { Tone } from "@vera/investigation";
import { formatValue } from "../format";
import { Figure } from "../receipts";
import type { VisualOf } from "./types";

type Slice = VisualOf<"share">["slices"][number];

/** Named slices other than the focus one: calm greys, light to dark. */
/** Theme-aware greys: the ink mixed into the card at different strengths. */
const GREYS = ["color-mix(in srgb, var(--vs-text) 68%, var(--vs-surface))", "color-mix(in srgb, var(--vs-text) 50%, var(--vs-surface))", "color-mix(in srgb, var(--vs-text) 38%, var(--vs-surface))", "color-mix(in srgb, var(--vs-text) 58%, var(--vs-surface))", "color-mix(in srgb, var(--vs-text) 30%, var(--vs-surface))", "color-mix(in srgb, var(--vs-text) 44%, var(--vs-surface))"];
const OTHERS = "color-mix(in srgb, var(--vs-text) 16%, var(--vs-surface))";
const ACCENT = "var(--vs-accent)";
const TONE: Record<Exclude<Tone, "neutral">, string> = { good: "var(--vs-good)", watch: "var(--vs-watch)", risk: "var(--vs-risk)" };
const R = 80;
const C = 2 * Math.PI * R;

const isOthers = (s: Slice) => /^\s*\d+\s+other\b|^\s*(all\s+)?others?\b|^\s*rest\b/i.test(s.label);

export function ShareVisual({ v }: { v: VisualOf<"share"> }) {
  const [hover, setHover] = useState<number | null>(null);
  // The "N other …" bucket is always drawn last, in dark grey.
  const slices = [...v.slices.filter((s) => !isOthers(s)), ...v.slices.filter(isOthers)];
  const vals = slices.map((s) => Math.max(0, Number(s.value) || 0));
  const sum = vals.reduce((a, b) => a + b, 0) || 1;
  const total = v.total ?? String(sum);
  // Focus: a risk-toned named slice if there is one, else the largest named slice.
  const named = slices.map((s, i) => ({ s, i, val: vals[i]! })).filter(({ s }) => !isOthers(s));
  const focusIdx = (named.find(({ s }) => s.tone === "risk") ?? [...named].sort((a, b) => b.val - a.val)[0])?.i ?? -1;
  let g = 0;
  const colors = slices.map((s, i) => {
    if (isOthers(s)) return OTHERS;
    if (i === focusIdx) return s.tone && s.tone !== "neutral" ? TONE[s.tone] : ACCENT;
    if (s.tone === "risk" || s.tone === "watch") return TONE[s.tone];
    return GREYS[g++ % GREYS.length]!;
  });
  let acc = 0;
  const gap = slices.length > 1 ? 2.5 : 0;
  const hovered = hover !== null ? slices[hover] : undefined;
  return (
    <div className="vs-share">
      <div className="vs-share__ring">
        <svg viewBox="0 0 200 200" className="vs-share__svg" role="img" aria-label={v.title}>
          {vals.map((val, i) => {
            const len = (val / sum) * C;
            const off = acc;
            acc += len;
            return (
              <circle
                key={i}
                cx="100"
                cy="100"
                r={R}
                fill="none"
                className={`vs-share__slice ${hover !== null && hover !== i ? "is-dim" : ""}`}
                style={{ stroke: colors[i], animationDelay: `${400 + i * 140}ms` }}
                strokeDasharray={`${Math.max(0.1, len - gap)} ${C}`}
                strokeDashoffset={-off}
                transform="rotate(-90 100 100)"
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
              >
                <title>{`${slices[i]!.label}: ${formatValue(slices[i]!.value, v.unit, "full")}`}</title>
              </circle>
            );
          })}
        </svg>
        <div className="vs-share__center">
          <span className="vs-share__total">{formatValue(hovered ? hovered.value : total, v.unit)}</span>
          <span className="vs-share__caption">{hovered ? `${(((Number(hovered.value) || 0) / sum) * 100).toFixed(1)}%` : "Total"}</span>
        </div>
      </div>
      <ul className="vs-share__legend">
        {slices.map((s, i) => (
          <li
            key={`${s.label}-${i}`}
            className={`vs-tone--${s.tone ?? "neutral"} ${hover === i ? "is-hover" : ""} ${i === focusIdx ? "is-focus" : ""} ${isOthers(s) ? "is-others" : ""}`}
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
            style={{ "--i": i } as React.CSSProperties}
          >
            <i style={{ background: colors[i] }} />
            <span className="vs-share__label">{s.label}</span>
            <span className="vs-share__pct">{(((vals[i] ?? 0) / sum) * 100).toFixed(1)}%</span>
            <span className="vs-share__valcell">
              <Figure className="vs-share__val" value={s.value} unit={v.unit} claimId={s.claimId} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
