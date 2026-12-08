import type { InvestigationReport, InvestigationResult, Issue, ReportFinding, ReportItemKind } from "@vera/investigation";
import { Disclosure } from "./Disclosure";
import { formatDate, formatValue, SYSTEM_NAME } from "./format";
import { splitRecordReferences } from "./report-copy";
import type { ReceiptTarget } from "./receipts";

const KIND_LABEL: Record<ReportItemKind, string> = {
  fact: "Fact", computed: "Calculated", estimate: "Estimate", assumption: "Assumption", recommendation: "Recommendation", "legal-term": "Contract term",
};
type Open = (target: ReceiptTarget) => void;
const TOP_FINDINGS = 3;
const TOP_ACTIONS = 2;

function Sources({ ids, title, onOpen }: { ids: string[]; title: string; onOpen: Open }) {
  return ids.length ? <button className="vc-link" type="button" onClick={() => onOpen({ evidenceIds: ids, title })}>View sources ({ids.length})</button> : null;
}

function Finding({ f, onOpen }: { f: ReportFinding; onOpen: Open }) {
  const { prose, records } = splitRecordReferences(f.text);
  const hint = !f.verified ? <span className="vc-warning">Unverified</span> : f.kind === "estimate" || f.kind === "assumption" ? KIND_LABEL[f.kind] : null;
  return (
    <li>
      <Disclosure label={f.title} hint={hint}>
        {prose ? <p>{prose}</p> : null}
        {f.values.length ? <ul className="vc-values">{f.values.map((v, i) => (
          <li key={`${v.label}-${i}`}>{v.label}: <strong>{v.unit ? formatValue(v.value, v.unit) : v.value}</strong></li>
        ))}</ul> : null}
        {!f.verified && f.problems?.length ? <p className="vc-warning">{f.problems.join(" · ")}</p> : null}
        <Sources ids={f.evidenceIds} title={f.title} onOpen={onOpen} />
        {records || f.entities.length ? (
          <Disclosure label="Record references">
            {records ? <p className="vc-records">{records}</p> : null}
            {f.entities.length ? <ul className="vc-list">{f.entities.map((e) => <li key={e.id}>{e.label}</li>)}</ul> : null}
          </Disclosure>
        ) : null}
      </Disclosure>
    </li>
  );
}

function Actions({ actions, onOpen }: { actions: InvestigationReport["actions"]; onOpen: Open }) {
  return <ol className="vc-rows">
    {actions.map((a, i) => {
      const date = a.text.match(/^By (\d{4}-\d{2}-\d{2})\b/i)?.[1];
      const sentence = a.text.match(/^.{1,118}?[.!?](?=\s|$)/)?.[0];
      const label = a.text.length <= 120 ? a.text : sentence ?? a.owner ?? `Action ${a.priority}`;
      return <li key={`${a.priority}-${i}`}><Disclosure label={label} hint={date && !label.startsWith("By ") ? `By ${formatDate(date)}` : undefined}>
        {label !== a.text ? <p>{a.text}</p> : null}
        {a.owner && a.owner !== label ? <p className="vc-muted">{a.owner}</p> : null}
        <Sources ids={a.evidenceIds} title={a.text} onOpen={onOpen} />
      </Disclosure></li>;
    })}
  </ol>;
}

export function IssueDetails({ label, items, onOpen }: { label: string; items: Issue[]; onOpen: Open }) {
  return items.length ? (
    <Disclosure label={label} hint={items.length} lazy>
      <ul className="vc-rows">
        {items.map((x) => {
          const { prose, records } = splitRecordReferences(x.text);
          const prefix = x.title ? `${x.title}: ` : "";
          const text = prefix && prose.startsWith(prefix) ? prose.slice(prefix.length) : prose;
          return (
            <li key={x.id}>
              <Disclosure label={x.title || prose} hint={x.severity === "material" ? "Material" : undefined}>
                {x.title && text ? <p>{text}</p> : null}
                <Sources ids={x.evidenceIds} title={x.title || prose} onOpen={onOpen} />
                {records ? <Disclosure label="Record references"><p className="vc-records">{records}</p></Disclosure> : null}
              </Disclosure>
            </li>
          );
        })}
      </ul>
    </Disclosure>
  ) : null;
}

function Notes({ title, items }: { title: string; items: string[] }) {
  return items.length ? <section><h4>{title}</h4><ul className="vc-list">{items.map((item, i) => <li key={i}>{item}</li>)}</ul></section> : null;
}

/** A short chat answer, with the complete report still available by section. */
export function ReportView({ result, report, onOpen }: { result: InvestigationResult; report: InvestigationReport; onOpen: Open }) {
  const findings = [...report.findings].sort((a, b) => a.rank - b.rank);
  const actions = [...report.actions].sort((a, b) => a.priority - b.priority);
  const sources = report.coverage.sources.map((s) => SYSTEM_NAME[s]).join(" · ");
  return (
    <div className="vc-report">
      {actions.length ? <section aria-label="Next steps">
        <h3>Next steps</h3>
        <Actions actions={actions.slice(0, TOP_ACTIONS)} onOpen={onOpen} />
        {actions.length > TOP_ACTIONS ? <Disclosure label="More next steps" hint={actions.length - TOP_ACTIONS}><Actions actions={actions.slice(TOP_ACTIONS)} onOpen={onOpen} /></Disclosure> : null}
      </section> : null}
      {findings.length ? <section aria-label="Key findings">
        <h3>Key findings</h3>
        <ol className="vc-rows">{findings.slice(0, TOP_FINDINGS).map((f) => <Finding key={f.id} f={f} onOpen={onOpen} />)}</ol>
        {findings.length > TOP_FINDINGS ? <Disclosure label="More findings" hint={findings.length - TOP_FINDINGS}><ol className="vc-rows" start={TOP_FINDINGS + 1}>{findings.slice(TOP_FINDINGS).map((f) => <Finding key={f.id} f={f} onOpen={onOpen} />)}</ol></Disclosure> : null}
      </section> : null}
      <IssueDetails label="Other exceptions" items={result.issues.filter((x) => x.group === "also-found")} onOpen={onOpen} />
      <IssueDetails label="Source conflicts and data gaps" items={result.issues.filter((x) => !x.group)} onOpen={onOpen} />
      <IssueDetails label="Checked and cleared" items={result.issues.filter((x) => x.group === "cleared")} onOpen={onOpen} />
      <Disclosure label="Full summary and coverage">
        <p>{report.executiveSummary}</p>
        <p className="vc-muted">{[report.coverage.asOf ? `As of ${formatDate(report.coverage.asOf)}` : "", report.coverage.period, sources, `Confidence: ${report.confidence.level}`].filter(Boolean).join(" · ")}</p>
        <p>{report.coverage.note}</p>
        {report.run.validation.passed ? <p className="vc-muted">Figures traced to sources</p> : <Notes title="Unverified" items={report.run.validation.unverified} />}
        <Notes title="Limitations" items={report.confidence.limitations} />
        <Notes title="Assumptions" items={report.assumptions} />
        <Notes title="Open questions" items={report.openQuestions} />
        <Notes title="How it was investigated" items={report.methodology} />
      </Disclosure>
    </div>
  );
}
