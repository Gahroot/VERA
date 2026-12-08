/** One loan: terms with the source of each field and conflict badges, cross-system comparison, maturity timeline. */
import { useNavigate, useParams } from "react-router-dom";
import { Page, PageHeader, PageSection } from "../../components/ui/page";
import { Pill } from "../../components/ui/pill";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/ui/table";
import { ISSUE_META, SYSTEM_NAME, severityTone } from "../../stage/format";
import { AskButton, DataTable, date, ErrorPanel, evidenceTitle, Kpi, LoadingRows, money, systemName, Tone, useApi } from "./_ui";
import { docColumns } from "./columns";
import { BackLink } from "./PropertyDetail";
import type { LoanDetailResponse } from "./types";
import { cn } from "../../lib/utils";

const isMoneyField = (f: string) => /balance/i.test(f);
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

export default function LoanDetail() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { data, error, loading, reload } = useApi<LoanDetailResponse>(`/api/records/loans/${encodeURIComponent(id)}`);
  if (error) return <Page width="wide" className="grid-cols-[minmax(0,1fr)]"><BackLink to="/records?tab=loans" label="Loans" /><ErrorPanel message={error} onRetry={reload} /></Page>;
  if (loading || !data) return <Page width="wide" className="grid-cols-[minmax(0,1fr)]"><BackLink to="/records?tab=loans" label="Loans" /><LoadingRows rows={8} /></Page>;
  const l = data.loan;
  const shown = (field: string, v: string | null) => (v === null ? <span className="text-muted-foreground">Not recorded</span> : isMoneyField(field) && /^-?\d+(\.\d+)?$/.test(v) ? money(v) : isDate(v) ? date(v) : v);
  const material = data.issues.filter((i) => i.severity !== "info");
  return (
    <Page width="wide" className="grid-cols-[minmax(0,1fr)]">
      <BackLink to="/records?tab=loans" label="Loans" />
      <PageHeader
        context="Loan"
        title={`${l.id} · ${l.lender}`}
        description={`Secured by ${l.collateral.join(", ")}. Executed documents outrank accounting, which outranks the tracker; unsigned drafts never count.`}
        actions={<AskButton question={`Walk me through loan ${l.id}: when does it really mature, do the sources agree, and how close is it to its covenants?`} />}
      >
        <div className="flex flex-wrap gap-2">
          <Pill>As of {date(data.asOf)}</Pill>
          {l.executedAgreement ? <Tone tone="good">Executed agreement on file</Tone> : <Tone tone="watch">No executed agreement</Tone>}
          {l.maturityConflict ? <Tone tone="risk">Maturity conflict</Tone> : null}
          {material.length ? <Tone tone="watch">{material.length} issue{material.length === 1 ? "" : "s"} to check</Tone> : <Tone tone="good">Sources agree</Tone>}
        </div>
      </PageHeader>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Balance" accent value={money(l.balance)} note={`Balance sheet ${date(l.balanceAsOf)}`} />
        <Kpi label="Maturity" value={date(l.maturity)} note={`Per ${l.maturityWhy}`} />
        <Kpi label="Days to maturity" value={l.daysToMaturity ?? "—"} note={l.daysToMaturity !== null && l.daysToMaturity <= 365 ? <span className="text-[var(--status-error)]">Within 12 months</span> : "From the as-of date"} />
        <Kpi label="DSCR (T12)" value={data.dscr.value ? `${data.dscr.value}×` : "—"} note={data.dscr.min ? <span className={cn(data.dscr.breach && "text-[var(--status-error)]")}>Covenant {data.dscr.min}× · {data.dscr.period}</span> : data.dscr.period} />
      </div>

      {material.length ? (
        <PageSection title="What disagrees" titleId="iss-h">
          <ul className="m-0 grid list-none gap-2 p-0">
            {material.map((i) => (
              <li key={i.id} className="grid gap-1.5 rounded-[var(--radius-panel)] bg-[var(--surface-muted)] p-3.5">
                <Tone tone={severityTone(i.severity)}>{ISSUE_META[i.kind]}</Tone>
                <p className="m-0 text-sm text-pretty">{i.text}</p>
              </li>
            ))}
          </ul>
        </PageSection>
      ) : null}

      <PageSection title="Maturity timeline" titleId="tl-h" description="Every date that bears on when this loan must be repaid, by source.">
        <Timeline events={data.timeline} />
      </PageSection>

      <PageSection title="Terms" titleId="terms-h" description="Each field shows which system it comes from. Conflicting fields are flagged.">
        <Table scrollLabel="Loan terms">
          <TableHeader>
            <TableRow>
              <TableHead>Field</TableHead>
              <TableHead>Value</TableHead>
              <TableHead>Source</TableHead>
              <TableHead className="hidden sm:table-cell">Basis</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.terms.map((t) => (
              <TableRow key={t.field} title={evidenceTitle(data.evidence, t.evidenceIds)}>
                <TableCell className="font-medium whitespace-normal">
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    {t.field}
                    {t.conflict ? <Tone tone="risk">Conflict</Tone> : null}
                  </span>
                </TableCell>
                <TableCell className={cn("min-w-[10rem] whitespace-normal", t.conflict && "font-semibold")}>{shown(t.field, t.value)}</TableCell>
                <TableCell>{t.system ? <Pill>{systemName(t.system)}</Pill> : <span className="text-muted-foreground">—</span>}</TableCell>
                <TableCell className="hidden max-w-[28rem] text-xs whitespace-normal text-muted-foreground sm:table-cell">{t.basis}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </PageSection>

      <PageSection title="Across systems" titleId="cmp-h" description="The same fields as each system records them.">
        <Table scrollLabel="Loan fields across systems">
          <TableHeader>
            <TableRow>
              <TableHead>Field</TableHead>
              {data.compare.columns.map((c) => (
                <TableHead key={c}>{SYSTEM_NAME[c]}</TableHead>
              ))}
              <TableHead>Agree</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.compare.rows.map((r) => (
              <TableRow key={r.label}>
                <TableCell className="font-medium">{r.label}</TableCell>
                {r.cells.map((c, i) => (
                  <TableCell key={i} className="min-w-[9rem] whitespace-normal">
                    {c ?? <span className="text-muted-foreground">—</span>}
                  </TableCell>
                ))}
                <TableCell>{r.agree ? <Tone tone="good">Agree</Tone> : <Tone tone="risk">Conflict</Tone>}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </PageSection>

      <PageSection title="Documents" titleId="docs-h" description={`Loan file for ${l.id} in the document library.`}>
        <DataTable label="Loan documents" columns={docColumns.filter((c) => c.key !== "rel")} rows={data.documents} rowKey={(d) => d.id} rowLabel={(d) => `Open ${d.title}`} onRowClick={(d) => navigate(`/records/documents/${encodeURIComponent(d.id)}`)} />
      </PageSection>
    </Page>
  );
}

const DOT: Record<string, string> = {
  risk: "bg-[var(--status-error)]",
  watch: "bg-[var(--status-warning)]",
  good: "bg-[var(--status-success)]",
  neutral: "bg-muted-foreground",
};

/** Dates in order on one line (wide) or a vertical list (narrow); maturity dates stand out. */
function Timeline({ events }: { events: LoanDetailResponse["timeline"] }) {
  const dot = (e: LoanDetailResponse["timeline"][number]) => cn("size-3 rounded-full ring-4 ring-[var(--surface)]", DOT[e.tone], e.kind === "asof" && "bg-primary");
  return (
    <>
      <ol className="relative m-0 hidden list-none gap-2 p-0 md:grid" style={{ gridTemplateColumns: `repeat(${events.length}, minmax(0, 1fr))` }}>
        <span aria-hidden="true" className="absolute top-[2.35rem] right-[calc(50%/var(--n))] left-[calc(50%/var(--n))] h-0.5 rounded-full bg-[var(--surface-muted)]" style={{ "--n": events.length } as React.CSSProperties} />
        {events.map((e) => (
          <li key={`${e.date}-${e.label}`} className="relative grid justify-items-center gap-2 text-center">
            <span className={cn("text-xs font-semibold [font-variant-numeric:tabular-nums]", e.kind === "maturity" && "text-[var(--status-error)]", e.kind === "asof" && "text-primary")}>{date(e.date)}</span>
            <span className={dot(e)} />
            <span className={cn("text-xs leading-snug text-pretty text-muted-foreground", (e.kind === "maturity" || e.kind === "conflict") && "font-medium text-foreground")}>{e.label}</span>
          </li>
        ))}
      </ol>
      <ol className="m-0 grid list-none gap-2 p-0 md:hidden">
        {events.map((e) => (
          <li key={`${e.date}-${e.label}`} className="flex items-start gap-3 rounded-[var(--radius-panel)] bg-[var(--surface-muted)] px-3.5 py-2.5">
            <span className={cn("mt-1.5 size-2.5 shrink-0 rounded-full", DOT[e.tone], e.kind === "asof" && "bg-primary")} />
            <span className="grid">
              <span className="text-sm font-semibold [font-variant-numeric:tabular-nums]">{date(e.date)}</span>
              <span className="text-sm text-muted-foreground">{e.label}</span>
            </span>
          </li>
        ))}
      </ol>
    </>
  );
}
