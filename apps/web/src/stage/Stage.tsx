import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { InvestigationResult, InvestigationStep, ReportDraft, Visual } from "@vera/investigation";
import { Disclosure } from "./Disclosure";
import { SYSTEM_NAME } from "./format";
import { SystemIcon } from "./icons";
import { EvidenceDrawer, ReceiptsProvider, type ReceiptTarget } from "./receipts";
import { IssueDetails, ReportView } from "./ReportView";
import { Trail } from "./Trail";
import { calculableTiles, explainerFromCalc, VisualPanel, type ScenarioHandler } from "./visuals";
import "./stage.css";

export interface StageProps {
  /** Steps streamed for the current investigation (any order; latest state per seq wins). */
  steps: InvestigationStep[];
  /** The finished result for the current investigation, or null while it runs. */
  result: InvestigationResult | null;
  /** The report as it is being written (summary, then findings), shown under the trail until the result lands. */
  draft?: ReportDraft | null | undefined;
  /** Earlier results in this conversation, oldest first. The current result may be included or not. */
  history?: InvestigationResult[];
  /** The question as the user asked it, shown while the investigation runs. */
  question?: string;
  questions?: Record<string, string>;
  activeId?: string;
  onAskFollowUp?: (question: string) => void;
  /** Notified when the evidence drawer opens or closes. */
  onDrawerChange?: (open: boolean) => void;
  /** Notified whenever a receipt opens (the drawer itself is built in). */
  onOpenEvidence?: (target: ReceiptTarget & { investigationId: string }) => void;
  /** Recalculate a scenario visual on the server. */
  onScenarioChange?: ScenarioHandler;
  /** VERA's character. Fills a square box that is large while idle/investigating and compact beside the headline. */
  characterSlot?: ReactNode;
  /** Transcript / caption line. */
  captionSlot?: ReactNode;
  /** Text input and mic bar. */
  inputSlot?: ReactNode;
  /** Name of the synthetic company, shown with the synthetic-data badge. */
  companyName?: string;
  /** Replaces the default idle copy (the app's opening moment). */
  idleSlot?: ReactNode;
  /** A visual animated in or is hovered: VERA may look or point at it (`anchorId` is its data-vera-anchor). */
  onVisualFocus?: (visualId: string, anchorId: string) => void;
  /** Open this evidence in the drawer (e.g. VERA's orbiting source was clicked); change `key` to reopen. */
  evidenceRequest?: { evidenceId: string; key: number } | null;
}

const SYSTEMS = ["documents", "tracker", "accounting"] as const;

function ChoiceVisual({ result, onScenarioChange }: { result: InvestigationResult; onScenarioChange?: ScenarioHandler | undefined }) {
  const render = (v: Visual) => <VisualPanel key={v.id} v={v} index={0} investigationId={result.investigationId} onScenarioChange={onScenarioChange} />;
  const inline = result.report || result.visuals.length > 4 ? undefined : result.visuals.find((v) =>
    (v.type === "bars" && v.bars.length <= 8) || (v.type === "trend" && v.series.length <= 3 && v.series.every((s) => s.points.length <= 36)) ||
    (v.type === "compare" && v.rows.length <= 4) || (v.type === "timeline" && v.events.length <= 5));
  const rest = result.visuals.filter((v) => v !== inline);
  const primaryTable = !result.report && !inline ? rest.find((v) => v.type === "table") : undefined;
  const more = rest.filter((v) => v !== primaryTable);
  return <>
    {inline ? render(inline) : null}
    {primaryTable ? <Disclosure label={primaryTable.title} hint={`${primaryTable.rows.length} rows`} lazy>{render(primaryTable)}</Disclosure> : null}
    {more.length ? <Disclosure label="Charts and tables" hint={more.length} lazy>
      {more.map((v) => <Disclosure key={v.id} label={v.title} hint={v.type === "table" ? `${v.rows.length} rows` : undefined} lazy>{render(v)}</Disclosure>)}
    </Disclosure> : null}
  </>;
}

function SourceButtons({ result, onOpen, pinned = false }: { result: InvestigationResult; onOpen: (t: ReceiptTarget) => void; pinned?: boolean }) {
  const groups = SYSTEMS.map((system) => ({ system, refs: result.evidence.filter((e) => e.system === system) })).filter((s) => s.refs.length);
  if (!groups.length) return null;
  return <div className={`vc-sources${pinned ? " vc-sources--pinned" : ""}`} role="group" aria-label={pinned ? "Sources for the latest answer" : "Sources for this answer"}>
    <span className="vc-muted">Sources</span>
    {groups.map(({ system, refs }) => <button key={system} type="button" onClick={() => onOpen({ evidenceIds: refs.map((e) => e.id), title: SYSTEM_NAME[system], sourceList: true })}>
      <SystemIcon system={system} size={14} />{SYSTEM_NAME[system]} <span>{refs.length}</span>
    </button>)}
  </div>;
}

/** A chronological chat: one activity control and one concise answer per question. */
export function Stage({ steps, result, draft, history = [], question, questions, activeId, onAskFollowUp, onOpenEvidence, onDrawerChange, onScenarioChange, characterSlot, captionSlot, inputSlot, companyName = "Halvorsen Pike Realty Partners", idleSlot, evidenceRequest }: StageProps) {
  const items = useMemo(() => [...new Map([...history, ...(result ? [result] : [])].map((r) => [r.investigationId, r])).values()], [history, result]);
  const lastStep = steps.at(-1);
  const candidate = activeId ?? lastStep?.investigationId;
  const pending = candidate && !items.some((r) => r.investigationId === candidate) ? candidate : null;
  const latest = items.at(-1);
  const phase = pending ? "investigating" : latest ? "result" : "idle";
  const runs = [...items.map((r) => ({ id: r.investigationId, r })), ...(pending ? [{ id: pending, r: undefined }] : [])];
  const [receipt, setReceipt] = useState<{ result: InvestigationResult; target: ReceiptTarget } | null>(null);
  const open = useCallback((r: InvestigationResult, target: ReceiptTarget) => {
    setReceipt({ result: r, target });
    if (!target.sourceList) onOpenEvidence?.({ ...target, investigationId: r.investigationId });
  }, [onOpenEvidence]);
  const close = useCallback(() => setReceipt(null), []);
  useEffect(() => onDrawerChange?.(!!receipt), [onDrawerChange, receipt]);
  useEffect(() => {
    if (!evidenceRequest || !latest) return;
    const ev = latest.evidence.find((e) => e.id === evidenceRequest.evidenceId);
    if (ev) open(latest, { evidenceIds: [ev.id], title: ev.title });
  }, [evidenceRequest, latest, open]);

  const scroller = useRef<HTMLDivElement>(null);
  const current = useRef<HTMLElement>(null);
  const shownId = pending ?? latest?.investigationId;
  useEffect(() => {
    const container = scroller.current;
    const turn = current.current;
    if (container && turn) container.scrollTop += turn.getBoundingClientRect().top - container.getBoundingClientRect().top - 12;
  }, [shownId]);

  return (
    <div className="vera-stage vc-stage" data-phase={phase}>
      <div className="vs-column">
        <header className="vs-top">
          <div className="vs-brand"><span className="vs-wordmark">VERA</span></div>
          <div className="vs-synthetic" title="All company and source records in this demo are fictional."><span className="vs-synthetic__dot" />Synthetic demo company<span className="vs-synthetic__name"> · {companyName}</span></div>
        </header>
        <div className="vs-scroll" ref={scroller}>
          {phase === "idle" ? <div className="vs-presence" data-phase="idle"><div className="vs-character vs-porthole">{characterSlot}</div><div className="vs-presence__body">{idleSlot ?? <h1>Ask about {companyName}</h1>}</div></div> : null}
          {runs.map(({ id, r }) => {
            const currentTurn = id === shownId;
            const asked = r ? questions?.[id] || r.interpreted.question : question;
            const onOpen = (target: ReceiptTarget) => { if (r) open(r, target); };
            return <article key={id} className="vc-turn" ref={currentTurn ? current : undefined} aria-label="Conversation turn">
              {asked ? <p className="vc-question">{asked}</p> : null}
              <div className="vc-answer">
                <div className="vc-answer__byline">
                  {currentTurn ? <div className="vs-character vc-avatar">{characterSlot}</div> : null}<span>VERA</span>
                </div>
                {r && <p className="vc-answer__text" aria-live={currentTurn ? "polite" : undefined}>{(r.report ? r.spoken || r.headline : r.headline || r.spoken).trim()}</p>}
                <Trail steps={steps.filter((s) => s.investigationId === id)} {...(r ? { result: r } : {})} writing={draft?.investigationId === id} />
                {!r && draft?.investigationId === id && (draft.executiveSummary || draft.headline) ? <Disclosure label="Draft answer · being checked">
                  <p>{draft.executiveSummary || draft.headline}</p>
                  {draft.findings.length ? <ul className="vc-list">{draft.findings.map((f, i) => <li key={i}><strong>{f.title}</strong>{f.text ? <p>{f.text}</p> : null}</li>)}</ul> : null}
                </Disclosure> : null}
                {r ? <ReceiptsProvider value={{ result: r, open: onOpen }}>
                  {!currentTurn || !inputSlot ? <SourceButtons result={r} onOpen={onOpen} /> : null}
                  {r.report ? <ReportView result={r} report={r.report} onOpen={onOpen} /> : <IssueDetails label="What to check" items={r.issues} onOpen={onOpen} />}
                  <ChoiceVisual result={r} onScenarioChange={onScenarioChange} />
                  {!r.visuals.some((v) => v.type === "explainer") && calculableTiles(r).length ? <Disclosure label="How the numbers were calculated" lazy>
                    {calculableTiles(r).map((t) => <Disclosure key={t.calc.id} label={t.label} lazy><VisualPanel v={explainerFromCalc(t.calc, t.claimId)} index={0} investigationId={id} /></Disclosure>)}
                  </Disclosure> : null}
                  {r.followUps.length && onAskFollowUp ? <Disclosure label="Suggested follow-ups">
                    <ul className="vc-list">{r.followUps.map((q) => <li key={q}><button type="button" className="vc-link" onClick={() => onAskFollowUp(q)}>{q}</button></li>)}</ul>
                  </Disclosure> : null}
                </ReceiptsProvider> : null}
              </div>
            </article>;
          })}
        </div>
        <footer className="vs-dock">
          {latest && !pending && inputSlot ? <SourceButtons pinned result={latest} onOpen={(t) => open(latest, t)} /> : null}
          {captionSlot ? <div className="vs-caption" data-vera-anchor="caption">{captionSlot}</div> : null}
          {inputSlot ? <div className="vs-inputslot" data-vera-anchor="input">{inputSlot}</div> : null}
        </footer>
      </div>
      {receipt ? <EvidenceDrawer key={`${receipt.result.investigationId}:${receipt.target.title ?? receipt.target.claimId ?? "source"}`} result={receipt.result} target={receipt.target} onClose={close} /> : null}
    </div>
  );
}
