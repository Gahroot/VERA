import { MOCK_SOURCE_NAME, sourcePreviewUrl } from "./source-preview";
import { splitRecordReferences } from "./report-copy";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CalcTrace, Claim, EvidenceRef, InvestigationResult } from "@vera/investigation";
import { SOURCE_LABEL } from "@vera/investigation";
import { formatDate, formatValue, ISSUE_META, KIND_META, severityTone, SYSTEM_NAME, type Unit } from "./format";
import { CROSS, Glyph, RECEIPT, SystemIcon } from "./icons";

/** What the Evidence drawer is asked to explain. */
export interface ReceiptTarget {
  claimId?: string;
  sourceList?: boolean;
  evidenceIds?: string[];
  /** Heading when there is no claim (e.g. a compare row or timeline event). */
  title?: string;
}

interface ReceiptsApi {
  result: InvestigationResult;
  open: (target: ReceiptTarget) => void;
}

const ReceiptsContext = createContext<ReceiptsApi | null>(null);

export function ReceiptsProvider({ value, children }: { value: ReceiptsApi; children: ReactNode }) {
  return <ReceiptsContext.Provider value={value}>{children}</ReceiptsContext.Provider>;
}

export function useReceipts(): ReceiptsApi {
  const ctx = useContext(ReceiptsContext);
  if (!ctx) throw new Error("useReceipts must be used inside <Stage>");
  return ctx;
}

/**
 * A number on the stage. With a claimId it becomes a receipt: click to see
 * where it came from.
 */
export function Figure({ value, unit, claimId, className, prefix }: { value: string; unit: Unit; claimId?: string | undefined; className?: string; prefix?: string }) {
  const { result, open } = useReceipts();
  const text = `${prefix ?? ""}${formatValue(value, unit)}`;
  const claim = claimId ? result.claims.find((c) => c.id === claimId) : undefined;
  if (!claim) return <span className={`vs-fig ${className ?? ""}`}>{text}</span>;
  return (
    <button
      type="button"
      className={`vs-fig vs-fig--receipt ${className ?? ""}`}
      title={`${formatValue(value, unit, "full")} · ${KIND_META[claim.kind].label} · show receipt`}
      onClick={(e) => {
        e.stopPropagation();
        open({ claimId: claim.id });
      }}
    >
      {text}
    </button>
  );
}

export function KindBadge({ kind }: { kind: Claim["kind"] }) {
  return <span className={`vs-kind vs-kind--${kind}`}>{KIND_META[kind].label}</span>;
}

export function SystemChip({ system }: { system: EvidenceRef["system"] }) {
  return (
    <span className={`vs-syschip vs-syschip--${system}`}>
      <SystemIcon system={system} size={14} />
      {SYSTEM_NAME[system]}
    </span>
  );
}

function listJoin(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function dateKey(asOf: string): string {
  return asOf.slice(0, 10);
}

function EvidenceCard({ ev, runId }: { ev: EvidenceRef; runId: string }) {
  return (
    <article className="vs-evcard" id={`vs-ev-${ev.id}`}>
      <header className="vs-evcard__head">
        <SystemChip system={ev.system} />
        <span className="vs-evcard__asof">as of {formatDate(ev.asOf)}</span>
      </header>
      <h4 className="vs-evcard__title">{ev.title}</h4>
      <blockquote className="vs-evcard__excerpt">{ev.excerpt}</blockquote>
      <a className="vc-link" href={sourcePreviewUrl(runId, ev.id)} target="_blank" rel="noopener noreferrer">Open demo {MOCK_SOURCE_NAME[ev.system]} ↗</a>
      <details className="vs-analyst">
        <summary>Record details</summary>
        <dl className="vs-dl">
          <dt>Source</dt>
          <dd>{SOURCE_LABEL[ev.system]}</dd>
          <dt>Record type</dt>
          <dd className="vs-mono">{ev.recordType}</dd>
          <dt>File</dt>
          <dd className="vs-mono">{ev.file}</dd>
          <dt>Locator</dt>
          <dd className="vs-mono">{ev.locator}</dd>
          <dt>As of</dt>
          <dd className="vs-mono">{ev.asOf}</dd>
          <dt>Evidence id</dt>
          <dd className="vs-mono">{ev.id}</dd>
        </dl>
      </details>
    </article>
  );
}

function scrollToEvidence(id: string) {
  const el = document.getElementById(`vs-ev-${id}`);
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.remove("vs-evcard--ping");
  void el.offsetWidth;
  el.classList.add("vs-evcard--ping");
}

function EvidenceLinks({ ids, byId }: { ids: string[]; byId: Map<string, EvidenceRef> }) {
  return (
    <span className="vs-evlinks">
      {ids.map((id) => {
        const ev = byId.get(id);
        return (
          <button key={id} type="button" className="vs-evlink" onClick={() => scrollToEvidence(id)} title={ev ? ev.title : `Missing reference ${id}`}>
            {ev ? <SystemIcon system={ev.system} size={12} /> : null}
            {ev ? ev.locator : "reference not found"}
          </button>
        );
      })}
    </span>
  );
}

/** The receipt: claim, calculation, sources. Plain words first, analyst detail on expand. */
export function EvidenceDrawer({ result, target, onClose }: { result: InvestigationResult; target: ReceiptTarget; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [page, setPage] = useState(0);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const raf = requestAnimationFrame(() => setShown(true));
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKey);
      previous?.focus();
    };
  }, [onClose]);

  const model = useMemo(() => {
    const claim = target.claimId ? result.claims.find((c) => c.id === target.claimId) : undefined;
    const calc: CalcTrace | undefined = claim?.calcId ? result.calcs.find((c) => c.id === claim.calcId) : undefined;
    const ids = new Set<string>([...(claim?.evidenceIds ?? []), ...(calc?.inputs.flatMap((i) => i.evidenceIds) ?? []), ...(target.evidenceIds ?? [])]);
    const byId = new Map(result.evidence.map((e) => [e.id, e] as const));
    const refs = [...ids].map((id) => byId.get(id)).filter((e): e is EvidenceRef => !!e);
    const missing = [...ids].filter((id) => !byId.has(id));
    const issues = result.issues.filter((i) => i.evidenceIds.some((id) => ids.has(id)));
    return { claim, calc, refs, missing, issues, byId };
  }, [result, target]);

  const { claim, calc, refs, missing, issues, byId } = model;
  const systems = [...new Set(refs.map((r) => SYSTEM_NAME[r.system]))];
  const dates = [...new Set(refs.map((r) => dateKey(r.asOf)))].sort();
  const oldest = dates[0];
  const newest = dates[dates.length - 1];
  const staleIssue = issues.find((i) => i.kind === "stale");

  const unit: Unit = claim?.unit ?? calc?.unit;
  const bigValue = claim?.value ?? calc?.result;

  const where =
    refs.length === 0
      ? "No source records are attached to this item."
      : `${claim?.kind === "computed" ? "Calculated from" : claim?.kind === "fact" ? "Taken from" : "Based on"} ${refs.length} source record${refs.length === 1 ? "" : "s"} in ${listJoin(systems)}.`;

  return (
    <div className={`vs-drawer ${shown ? "is-open" : ""}`} role="dialog" aria-modal="true" aria-label="Sources and evidence">
      <button type="button" className="vs-drawer__scrim" aria-label="Close receipt" onClick={onClose} tabIndex={-1} />
      <section className="vs-drawer__sheet">
        <header className="vs-drawer__head">
          <span className="vs-drawer__eyebrow">
            <Glyph d={RECEIPT} size={16} /> Sources and evidence
          </span>
          <button ref={closeRef} type="button" className="vs-iconbtn" onClick={onClose} aria-label="Close">
            <Glyph d={CROSS} size={18} />
          </button>
        </header>

        <div className="vs-drawer__claim">
          {claim ? <KindBadge kind={claim.kind} /> : null}
          {bigValue !== undefined ? <div className="vs-drawer__value">{formatValue(bigValue, unit, "full")}</div> : null}
          <p className="vs-drawer__text">{claim?.text ?? target.title ?? "Supporting records"}</p>
          {claim ? <p className="vs-drawer__plain">{KIND_META[claim.kind].plain}</p> : null}
        </div>

        <div className="vs-answers">
          <div className="vs-answer">
            <h5>Where it came from</h5>
            <p>{where}</p>
          </div>
          <div className={`vs-answer ${staleIssue ? "vs-tone--watch" : ""}`}>
            <h5>How current</h5>
            <p>
              {!oldest || !newest
                ? "No dated source."
                : oldest === newest
                  ? `Sources as of ${formatDate(newest)}.`
                  : `Sources range from ${formatDate(oldest)} to ${formatDate(newest)}.`}
              {staleIssue ? ` ${staleIssue.text}` : ""}
            </p>
          </div>
          {calc && !/^\s*(n\/?a|none|-+)\s*$/i.test(calc.period) ? (
            <div className="vs-answer">
              <h5>Period</h5>
              <p>{calc.period}</p>
            </div>
          ) : null}
        </div>

        {missing.length > 0 ? (
          <p className="vs-integrity vs-tone--risk">
            {missing.length} referenced source{missing.length === 1 ? " is" : "s are"} not in this result ({missing.join(", ")}). Treat the figure as unverified.
          </p>
        ) : null}

        {calc ? (
          <section className="vs-calc">
            <h5 className="vs-section-label">What's included</h5>
            <ul className="vs-inputs">
              {calc.inputs.map((inp, i) => (
                <li key={`${inp.label}-${i}`} className="vs-input">
                  <span className="vs-input__op" aria-hidden="true">·</span>
                  <span className="vs-input__label">
                    {inp.label}
                    <EvidenceLinks ids={inp.evidenceIds} byId={byId} />
                  </span>
                  <span className="vs-input__value">{formatValue(inp.value, inp.unit, "full")}</span>
                </li>
              ))}
              <li className="vs-input vs-input--result">
                <span className="vs-input__op">=</span>
                <span className="vs-input__label">{calc.label}</span>
                <span className="vs-input__value">{formatValue(calc.result, calc.unit, "full")}</span>
              </li>
            </ul>

            {calc.excluded.length > 0 ? (
              <>
                <h5 className="vs-section-label">What's left out, and why</h5>
                <ul className="vs-excluded">
                  {calc.excluded.map((x, i) => (
                    <li key={`${x.label}-${i}`}>
                      <div className="vs-excluded__row">
                        <span>{x.label}</span>
                        {x.value ? <span className="vs-excluded__value">{formatValue(x.value, "USD", "full")}</span> : null}
                      </div>
                      <p>{x.reason}</p>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}

            <details className="vs-analyst">
              <summary>Analyst detail</summary>
              <dl className="vs-dl">
                <dt>Formula</dt>
                <dd className="vs-mono">{calc.formula}</dd>
                <dt>Definition</dt>
                <dd>{calc.definition}</dd>
                <dt>Period</dt>
                <dd>{calc.period}</dd>
                <dt>Result</dt>
                <dd className="vs-mono">
                  {calc.result} {calc.unit ?? ""}
                </dd>
                <dt>Calculation id</dt>
                <dd className="vs-mono">{calc.id}</dd>
                {claim ? (
                  <>
                    <dt>Claim id</dt>
                    <dd className="vs-mono">{claim.id}</dd>
                  </>
                ) : null}
                <dt>Engine</dt>
                <dd className="vs-mono">
                  {result.tool} · {result.investigationId} · {result.elapsedMs} ms
                </dd>
              </dl>
            </details>
          </section>
        ) : null}

        {issues.length > 0 ? (
          <section>
            <h5 className="vs-section-label">Caveats on these sources</h5>
            {issues.map((i) => (
              <p key={i.id} className={`vs-caveat vs-tone--${severityTone(i.severity)}`}>
                <strong>{ISSUE_META[i.kind]}.</strong> {splitRecordReferences(i.text).prose}
              </p>
            ))}
          </section>
        ) : null}

        <section>
          <h5 className="vs-section-label">Source records ({refs.length})</h5>
          <div className="vs-evlist">
            {(target.sourceList ? refs.slice(page * 8, (page + 1) * 8) : refs).map((ev) => (
              <EvidenceCard key={ev.id} ev={ev} runId={result.investigationId} />
            ))}
          </div>
          {target.sourceList && refs.length > 8 ? <div className="vc-pagination">
            <button className="vc-link" type="button" disabled={!page} onClick={() => setPage(page - 1)}>Previous</button>
            <span aria-live="polite">{page * 8 + 1}–{Math.min((page + 1) * 8, refs.length)} of {refs.length}</span>
            <button className="vc-link" type="button" disabled={(page + 1) * 8 >= refs.length} onClick={() => setPage(page + 1)}>Next</button>
          </div> : null}
        </section>
      </section>
    </div>
  );
}
