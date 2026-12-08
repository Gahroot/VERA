import { useEffect, useState } from "react";
import type { InvestigationResult, InvestigationStep } from "@vera/investigation";
import { SYSTEM_NAME } from "./format";
import { CHECK, CROSS, Glyph } from "./icons";
import { Disclosure } from "./Disclosure";

function duration(ms: number) {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))} ms`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** Same collapsed status bar during and after a run. The full tool trail is opt-in. */
export function Trail({ steps, result, writing }: { steps: InvestigationStep[]; result?: InvestigationResult; writing: boolean }) {
  const list = [...new Map(steps.map((s) => [s.seq, s])).values()].sort((a, b) => a.seq - b.seq);
  const [start] = useState(Date.now);
  const [now, setNow] = useState(start);
  useEffect(() => {
    if (result) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [result]);
  const latest = list.findLast((s) => s.state === "running") ?? list.at(-1);
  const status = result ? "Investigation complete" : writing ? "Writing and checking the answer" : "Investigating";
  const coverage = result?.coverage;
  const warning = coverage?.state === "partial" ? "Partial coverage" : coverage?.state === "unavailable" ? "Data unavailable" : "";
  const unverified = !!result?.report && !result.report.run.validation.passed;
  const sources = result?.report?.coverage.sources ?? [...new Set(list.flatMap((s) => s.system ? [s.system] : []))];
  const elapsed = result ? duration(result.elapsedMs) : now - start >= 1000 ? duration(now - start) : "";
  return (
    <div className="vc-activity">
      <span className="sr-only" role="status">{status}{warning ? `. ${warning}` : ""}{unverified ? ". Some findings are unverified" : ""}</span>
      <Disclosure className="vc-activity__bar" label={<><span className={`vc-activity__dot${result ? "" : " is-running"}`} aria-hidden="true" />{status}</>} hint={elapsed}>
        {sources.length ? <p className="vc-muted">Sources: {sources.map((s) => SYSTEM_NAME[s]).join(" · ")}</p> : null}
        {coverage ? <p>{coverage.note}</p> : null}
        {!result && !list.length ? <p className="vc-muted">Getting started…</p> : null}
        {list.length ? (
          <ol className="vc-activity__steps" aria-label="Investigation steps" tabIndex={0}>
            {list.map((s) => <li key={s.seq}><span className="vc-step-icon" aria-hidden="true">{s.state === "done" ? <Glyph d={CHECK} size={12} /> : s.state === "failed" ? <Glyph d={CROSS} size={12} /> : "·"}</span><span>{s.system ? <strong>{SYSTEM_NAME[s.system]}: </strong> : null}{s.label}{s.state === "failed" ? " (could not complete)" : ""}</span></li>)}
          </ol>
        ) : null}
        {result && !list.length ? <p className="vc-muted">No live steps were saved for this answer.</p> : null}
      </Disclosure>
      {!result && latest?.system && !writing ? <span className="vc-activity__source">{SYSTEM_NAME[latest.system]}</span> : null}
      {warning ? <span className="vc-warning" title={coverage?.note}>{warning}</span> : null}
      {unverified ? <span className="vc-warning">Some findings unverified</span> : null}
    </div>
  );
}
