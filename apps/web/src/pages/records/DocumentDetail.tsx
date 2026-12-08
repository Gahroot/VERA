/**
 * Document reader: front-matter facts, an executed/DRAFT banner, a section
 * outline, and clause anchors (#§2.5) that deep-link and highlight. `?hl=`
 * highlights an evidence excerpt in the text.
 */
import { FileCheck2Icon, FileWarningIcon } from "lucide-react";
import { Fragment, useEffect, useMemo, type ReactNode } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import { DescriptionItem, DescriptionList } from "../../components/ui/description-list";
import { Page, PageHeader, PageSection } from "../../components/ui/page";
import { Pill } from "../../components/ui/pill";
import { cn } from "../../lib/utils";
import { AskButton, date, docType, ErrorPanel, LoadingRows, useApi } from "./_ui";
import { BackLink } from "./PropertyDetail";
import type { DocumentDetailResponse } from "./types";
import "./records.css";

const CLAUSE = /^\s*(?:\*\*)?(§\s?\d+(?:\.\d+)*)(?:\*\*)?\.?\s+(.*)$/;

/** **bold** and an optional highlighted excerpt. */
function inline(text: string, hl: string): ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((p, i) => {
    const bold = p.startsWith("**") && p.endsWith("**");
    const t = bold ? p.slice(2, -2) : p;
    let node: ReactNode = t;
    if (hl && t.toLowerCase().includes(hl.toLowerCase())) {
      const at = t.toLowerCase().indexOf(hl.toLowerCase());
      node = (
        <>
          {t.slice(0, at)}
          <mark className="rounded bg-primary/30 px-0.5 text-foreground">{t.slice(at, at + hl.length)}</mark>
          {t.slice(at + hl.length)}
        </>
      );
    }
    if (bold) return <strong key={i}>{node}</strong>;
    if (typeof node === "string" && /^\*[^*]+\*$/.test(node.trim())) return <em key={i} className="text-muted-foreground">{node.trim().slice(1, -1)}</em>;
    return <Fragment key={i}>{node}</Fragment>;
  });
}

function renderBody(body: string, hl: string, target: string): ReactNode[] {
  const lines = body.split(/\r?\n/);
  const out: ReactNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      const Tag = (`h${Math.min(3, h[1]!.length + 1)}`) as "h2" | "h3";
      out.push(<Tag key={i} id={`h-${i}`}>{inline(h[2]!, hl)}</Tag>);
      continue;
    }
    if (line.startsWith("|")) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.startsWith("|")) {
        const cells = lines[i]!.split("|").slice(1, -1).map((c) => c.trim());
        if (!cells.every((c) => /^:?-+:?$/.test(c))) rows.push(cells);
        i++;
      }
      i--;
      const [head, ...rest] = rows;
      out.push(
        <div key={i} className="vr-tablescroll">
          <table>
            <thead>
              <tr>{head?.map((c, k) => <th key={k}>{inline(c, hl)}</th>)}</tr>
            </thead>
            <tbody>
              {rest.map((r, k) => (
                <tr key={k}>{r.map((c, m) => <td key={m}>{inline(c, hl)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (line.startsWith(">")) {
      out.push(<blockquote key={i}>{inline(line.replace(/^>\s?/, ""), hl)}</blockquote>);
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i]!)) items.push(lines[i++]!.replace(/^\s*[-*]\s+/, ""));
      i--;
      out.push(
        <ul key={i}>
          {items.map((it, k) => (
            <li key={k}>{inline(it, hl)}</li>
          ))}
        </ul>,
      );
      continue;
    }
    const c = CLAUSE.exec(line);
    if (c) {
      const ref = c[1]!.replace(/\s/g, "");
      out.push(
        <p key={i} id={ref} className={cn("vr-clause", target === ref && "is-target")}>
          <a className="vr-clause__ref" href={`#${ref}`} aria-label={`Link to ${ref}`}>
            {ref}
          </a>{" "}
          {inline(c[2]!, hl)}
        </p>,
      );
      continue;
    }
    out.push(<p key={i}>{inline(line, hl)}</p>);
  }
  return out;
}

export default function DocumentDetail() {
  const { docId = "" } = useParams();
  const [params] = useSearchParams();
  const { hash } = useLocation();
  const hl = params.get("hl") ?? "";
  const target = decodeURIComponent(hash.slice(1));
  const { data, error, loading, reload } = useApi<DocumentDetailResponse>(`/api/records/documents/${encodeURIComponent(docId)}`);
  const d = data?.document;
  const body = useMemo(() => (d ? renderBody(d.body, hl, target) : []), [d, hl, target]);
  const outline = useMemo(() => {
    if (!d) return [];
    // Top-level clauses only (§2, §2.5 but not §2.6.1) to keep the outline readable.
    return d.sections.filter((s) => s.ref.split(".").length <= 2);
  }, [d]);

  useEffect(() => {
    if (!d || !target) return;
    document.getElementById(target)?.scrollIntoView({ block: "start" });
  }, [d, target]);

  if (error) return <Page width="wide" className="grid-cols-[minmax(0,1fr)]"><BackLink to="/records?tab=documents" label="Documents" /><ErrorPanel message={error} onRetry={reload} /></Page>;
  if (loading || !d) return <Page width="wide" className="grid-cols-[minmax(0,1fr)]"><BackLink to="/records?tab=documents" label="Documents" /><LoadingRows rows={10} /></Page>;
  const draft = !d.executed;
  return (
    <Page width="wide" className="grid-cols-[minmax(0,1fr)]">
      <BackLink to="/records?tab=documents" label="Documents" />
      <PageHeader
        context={docType(d.docType)}
        title={d.title}
        actions={<AskButton question={`What does "${d.title}" say, and does it change anything elsewhere in the records?`} />}
      >
        <div className="flex flex-wrap gap-2">
          <Pill>{d.id}</Pill>
          {d.related.map((r) => (
            <Link key={r} to={/^LN-/.test(r) ? `/records/loans/${r}` : /^T-/.test(r) ? `/records/tenants/${r}` : /^[A-Z]{3}-[A-Z]{3}$/.test(r) ? `/records/properties/${r}` : "/records"} className="rounded-full">
              <Pill className="hover:bg-[var(--glass-hover)]">{r}</Pill>
            </Link>
          ))}
        </div>
      </PageHeader>

      <div
        role="note"
        className={cn(
          "flex items-start gap-3 rounded-[var(--radius-region)] p-4",
          draft ? "bg-status-error text-[var(--status-ink)]" : "bg-status-success text-[var(--status-success-ink)]",
        )}
      >
        {draft ? <FileWarningIcon className="mt-0.5 size-5 shrink-0" aria-hidden="true" /> : <FileCheck2Icon className="mt-0.5 size-5 shrink-0" aria-hidden="true" />}
        <div className="grid gap-0.5">
          <strong className="text-sm">{draft ? "Draft: not executed" : `Executed${d.signedDate ? ` ${date(d.signedDate)}` : ""}`}</strong>
          <span className="text-sm">
            {draft ? "Unsigned. VERA never treats its terms as in force; the executed documents govern." : "Signed and in force. Its clauses outrank accounting and the tracker."}
          </span>
        </div>
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <aside className="grid gap-4 lg:sticky lg:top-4">
          <PageSection title="Outline" titleId="outline-h" className="vr-outline">
            {outline.length ? (
              <nav aria-labelledby="outline-h" className="grid max-h-[50vh] gap-0.5 overflow-y-auto">
                {outline.map((s) => (
                  <a
                    key={s.ref}
                    href={`#${s.ref}`}
                    className={cn(
                      "grid grid-cols-[3.25rem_minmax(0,1fr)] gap-1 rounded-[var(--radius-control)] px-2 py-1.5 text-sm hover:bg-[var(--glass-hover)]",
                      target === s.ref && "bg-[var(--surface-muted)] font-semibold",
                    )}
                  >
                    <span className="text-primary [font-variant-numeric:tabular-nums]">{s.ref}</span>
                    <span className="truncate text-muted-foreground">{s.text.replace(/\*\*/g, "")}</span>
                  </a>
                ))}
              </nav>
            ) : (
              <p className="m-0 text-sm text-muted-foreground">No numbered clauses.</p>
            )}
          </PageSection>
          <PageSection title="Details" titleId="meta-h">
            <DescriptionList columns={1}>
              <DescriptionItem label="Status">{draft ? "Draft" : "Executed"}</DescriptionItem>
              <DescriptionItem label="Signed">{date(d.signedDate)}</DescriptionItem>
              <DescriptionItem label="Modified">{date(d.modified)}</DescriptionItem>
              {d.parties.length ? <DescriptionItem label="Parties">{d.parties.join("; ")}</DescriptionItem> : null}
              <DescriptionItem label="Library path" technical>
                {d.sharepointPath || d.file}
              </DescriptionItem>
            </DescriptionList>
          </PageSection>
        </aside>
        <article className="vr-paper surface-card rounded-[var(--radius-region)] p-5 sm:p-8" data-draft={draft}>
          <div className="vr-prose">{body}</div>
        </article>
      </div>
    </Page>
  );
}
