import { useEffect, useRef, useState } from "react";
import { formatValue } from "../format";
import { Figure } from "../receipts";
import type { ScenarioHandler, ScenarioOutput, VisualOf } from "./types";

function decimalsOf(step: string): number {
  const f = step.split(".")[1];
  return f ? f.length : 0;
}

export function ScenarioVisual({ v, investigationId, onScenarioChange }: { v: VisualOf<"scenario">; investigationId: string; onScenarioChange?: ScenarioHandler | undefined }) {
  const initial = () => Object.fromEntries(v.assumptions.map((a) => [a.key, a.value]));
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [outputs, setOutputs] = useState<ScenarioOutput[]>(v.outputs);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const seq = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const dirty = v.assumptions.some((a) => values[a.key] !== a.value);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const run = (next: Record<string, string>) => {
    if (!onScenarioChange) return;
    window.clearTimeout(timer.current);
    setState("loading");
    const mine = ++seq.current;
    timer.current = window.setTimeout(() => {
      onScenarioChange(next, { investigationId, visualId: v.id, scenarioTool: v.scenarioTool, baseArgs: v.baseArgs }).then(
        (out) => {
          if (mine !== seq.current) return;
          setOutputs(out);
          setState("idle");
        },
        () => mine === seq.current && setState("error"),
      );
    }, 260);
  };

  const update = (key: string, value: string) => {
    const next = { ...values, [key]: value };
    setValues(next);
    run(next);
  };

  return (
    <div className="vs-scn">
      <div className="vs-scn__controls">
        <p className="vs-scn__note">
          <span className="vs-kind vs-kind--assumption">Assumptions</span> Move these to test the case. Nothing here is a recorded fact.
        </p>
        {v.assumptions.map((a) => {
          const min = Number(a.min);
          const max = Number(a.max);
          const cur = Number(values[a.key] ?? a.value);
          const fill = ((cur - min) / (max - min || 1)) * 100;
          return (
            <label key={a.key} className="vs-scn__ctl">
              <span className="vs-scn__row">
                <span>{a.label}</span>
                <span className="vs-scn__val">{formatValue(values[a.key] ?? a.value, a.unit, a.unit === "USD" ? "full" : "compact")}</span>
              </span>
              <input
                type="range"
                min={a.min}
                max={a.max}
                step={a.step}
                value={cur}
                disabled={!onScenarioChange}
                style={{ "--fill": `${fill}%` } as React.CSSProperties}
                onChange={(e) => update(a.key, Number(e.target.value).toFixed(decimalsOf(a.step)))}
              />
              <span className="vs-scn__range">
                <span>{formatValue(a.min, a.unit)}</span>
                <span>{formatValue(a.max, a.unit)}</span>
              </span>
            </label>
          );
        })}
        <div className="vs-scn__actions">
          {dirty ? (
            <button
              type="button"
              className="vs-linkbtn"
              onClick={() => {
                const base = initial();
                setValues(base);
                if (onScenarioChange) run(base);
                else setOutputs(v.outputs);
              }}
            >
              Reset to base case
            </button>
          ) : null}
          {!onScenarioChange ? <span className="vs-muted">Scenario engine not connected.</span> : null}
        </div>
      </div>
      <div className={`vs-scn__outputs is-${state}`} aria-live="polite" aria-busy={state === "loading"}>
        <p className="vs-scn__note">
          <span className="vs-kind vs-kind--estimate">Estimate</span>
          {state === "loading" ? "Recalculating with the engine…" : state === "error" ? "The engine couldn't recalculate. Showing the last result." : "Conditional on the assumptions shown."}
        </p>
        {outputs.map((o, i) => (
          <div key={`${o.label}-${i}`} className="vs-scn__out">
            <span className="vs-kpi__label">{o.label}</span>
            <span className={`vs-scn__outval vs-tone--${o.tone ?? "neutral"}`}>{o.claimId && state === "idle" && outputs === v.outputs ? <Figure value={o.value} unit={o.unit} claimId={o.claimId} /> : formatValue(o.value, o.unit)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
