/**
 * Source health: one card per system (Accounting, Project tracker, Document
 * library) with files, rows, as-of / export time, freshness and gaps. All
 * freshness is computed by the server against the data set's as-of date.
 */
import { BookOpenIcon, DatabaseIcon, KanbanSquareIcon, RefreshCwIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "../../components/ui/button";
import { Disclosure } from "../../components/ui/disclosure";
import { Page, PageHeader } from "../../components/ui/page";
import { Pill } from "../../components/ui/pill";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/ui/table";
import { date, ErrorPanel, LoadingRows, Tone, useApi } from "../records/_ui";
import type { SourceSystemHealth, SourcesResponse } from "../records/types";

const ICON = { accounting: DatabaseIcon, tracker: KanbanSquareIcon, documents: BookOpenIcon } as const;
const NAME = { accounting: "Accounting", tracker: "Project tracker", documents: "Document library" } as const;
const HEALTH = { good: "Healthy", watch: "Needs attention", risk: "Gaps found" } as const;
const n = (x: number | null | undefined) => (x == null ? "—" : x.toLocaleString("en-US"));
const when = (s: string | null) => (s ? (s.length > 10 ? `${date(s.slice(0, 10))}, ${s.slice(11, 16)}` : date(s)) : "—");

export default function SourcesPage() {
  const { data, error, loading, reload } = useApi<SourcesResponse>("/api/sources");
  return (
    <Page width="wide" className="grid-cols-[minmax(0,1fr)]">
      <PageHeader
        context="Synthetic company"
        title="Sources"
        description="The three systems VERA reads, how much of each it has, and how current each feed is against the data set's as-of date."
        actions={
          <Button type="button" variant="outline" onClick={reload}>
            <RefreshCwIcon aria-hidden="true" />
            Refresh
          </Button>
        }
      >
        {data ? (
          <div className="flex flex-wrap gap-2">
            <Pill>As of {date(data.asOf)}</Pill>
            <Pill>Data set · {data.variant}</Pill>
            {data.synthetic ? <Tone tone="watch" title="Every company, person and record here is fictional.">Synthetic · {data.company.replace(/\s*\(synthetic\)\s*$/i, "")}</Tone> : null}
          </div>
        ) : null}
      </PageHeader>
      {error ? (
        <ErrorPanel message={error} onRetry={reload} />
      ) : loading && !data ? (
        <LoadingRows rows={6} />
      ) : data ? (
        <>
          <div className="grid gap-4 lg:grid-cols-3">
            {data.systems.map((s) => (
              <SystemCard key={s.system} s={s} />
            ))}
          </div>
          {data.systems
            .filter((s) => s.coverage?.length)
            .map((s) => (
              <section key={`${s.system}-cov`} className="surface-card grid gap-4 rounded-[var(--radius-region)] p-4 sm:p-5" aria-labelledby="cov-h">
                <div className="grid gap-0.5">
                  <h2 id="cov-h" className="m-0 text-base font-semibold tracking-[-0.01em]">
                    Accounting coverage by property
                  </h2>
                  <p className="m-0 text-sm text-muted-foreground">Latest rent roll and general-ledger month per property. A missing close is missing, not zero.</p>
                </div>
                <Table scrollLabel="Coverage by property">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Property</TableHead>
                      <TableHead>Rent roll</TableHead>
                      <TableHead>General ledger</TableHead>
                      <TableHead>State</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {s.coverage!.map((c) => (
                      <TableRow key={c.property}>
                        <TableCell>
                          <Link to={`/records/properties/${c.property}`} className="font-medium hover:underline">
                            {c.property}
                          </Link>
                          <span className="ms-2 hidden text-muted-foreground sm:inline">{c.name}</span>
                        </TableCell>
                        <TableCell>{c.rentRollMonth ?? "—"}</TableCell>
                        <TableCell>{c.glMonth ?? "—"}</TableCell>
                        <TableCell>{c.current ? <Tone tone="good">Current</Tone> : <Tone tone={c.glMonth && c.glMonth < data.asOf.slice(0, 7) ? "risk" : "watch"}>{c.glMonth && c.glMonth < data.asOf.slice(0, 7) ? "Missing close" : "Stale"}</Tone>}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </section>
            ))}
        </>
      ) : null}
    </Page>
  );
}

function SystemCard({ s }: { s: SourceSystemHealth }) {
  const Icon = ICON[s.system];
  return (
    <article className="surface-card grid content-start gap-4 rounded-[var(--radius-region)] p-4 sm:p-5">
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[var(--surface-muted)]">
            <Icon className="size-5 text-primary" aria-hidden="true" />
          </span>
          <div className="grid min-w-0">
            <h2 className="m-0 text-base font-semibold">{NAME[s.system]}</h2>
            {s.label !== NAME[s.system] ? <span className="truncate text-xs text-muted-foreground">{s.label}</span> : null}
          </div>
        </div>
        <Tone tone={s.health}>{HEALTH[s.health]}</Tone>
      </header>
      <dl className="m-0 grid grid-cols-3 gap-2">
        {[
          ["Files", n(s.fileCount)],
          [s.system === "documents" ? "Sections" : s.system === "tracker" ? "Items" : "Rows", n(s.rows)],
          [s.asOf ? "As of" : "Exported", s.asOf ? date(s.asOf.slice(0, 10)) : s.exportedAt ? date(s.exportedAt.slice(0, 10)) : "—"],
        ].map(([k, v]) => (
          <div key={k} className="grid gap-0.5 rounded-[var(--radius-panel)] bg-[var(--surface-muted)] px-3 py-2.5">
            <dt className="text-xs text-muted-foreground">{k}</dt>
            <dd className="m-0 font-semibold [font-variant-numeric:tabular-nums]">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap gap-2">
        {s.exportedAt ? <Pill>Exported {when(s.exportedAt)}</Pill> : null}
        {s.latest ? <Pill>Rent roll {s.latest.rentRoll ?? "—"} · GL {s.latest.gl ?? "—"}</Pill> : null}
        {s.executed !== undefined ? <Pill>{s.executed} executed</Pill> : null}
        {s.drafts ? <Tone tone="watch">{s.drafts} draft{s.drafts === 1 ? "" : "s"}</Tone> : null}
      </div>
      {s.gaps.length ? (
        <ul className="m-0 grid list-none gap-2 p-0">
          {s.gaps.map((g, i) => (
            <li key={i} className="grid gap-1 rounded-[var(--radius-panel)] bg-[var(--surface-muted)] p-3">
              <span className="flex flex-wrap items-center gap-2">
                <Tone tone={g.severity === "material" ? "risk" : g.severity === "watch" ? "watch" : "neutral"}>{g.kind === "stale" ? "Stale" : g.kind === "missing" ? "Missing" : "Unverified"}</Tone>
                <span className="text-sm font-medium">{g.subject}</span>
              </span>
              <span className="text-sm text-pretty text-muted-foreground">{g.text}</span>
              {g.detail ? <span className="text-xs text-pretty text-muted-foreground [font-variant-numeric:tabular-nums]">{g.detail}</span> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-sm text-muted-foreground">No gaps against the as-of date.</p>
      )}
      <Disclosure summary="Files" meta={`${s.fileCount}`}>
        <ul className="m-0 grid max-h-72 list-none gap-1 overflow-y-auto p-0 text-sm">
          {s.files.map((f) => (
            <li key={f.file} className="flex items-baseline justify-between gap-3">
              {f.docId ? (
                <Link to={`/records/documents/${encodeURIComponent(f.docId)}`} className="min-w-0 truncate hover:underline">
                  {f.title ?? f.file}
                </Link>
              ) : (
                <span className="min-w-0 truncate font-mono text-xs">{f.file}</span>
              )}
              <span className="shrink-0 text-xs text-muted-foreground [font-variant-numeric:tabular-nums]">
                {f.executed === false ? "Draft · " : ""}
                {n(f.rows)}
              </span>
            </li>
          ))}
        </ul>
      </Disclosure>
    </article>
  );
}
