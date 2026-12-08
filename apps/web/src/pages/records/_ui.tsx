/**
 * Records & Sources helpers on top of the shared glass UI (components/ui):
 * data loading, a sortable table that becomes a compact card list on phones,
 * segmented tabs, the "Ask VERA about this" action and figure formatting.
 * Formatting only: every figure comes from the server.
 */
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon, SearchIcon, SparklesIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import type { SourceSystem, Tone } from "@vera/investigation";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { segmentedItemClass, segmentedTrackClass } from "../../components/ui/segmented";
import { StatePanel } from "../../components/ui/state-panel";
import { StatusBadge, type StatusTone } from "../../components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/ui/table";
import { Skeleton } from "../../components/ui/skeleton";
import { formatDate, formatValue, SYSTEM_NAME } from "../../stage/format";
import { cn } from "../../lib/utils";

/* ------------------------------------------------------------------ data */

export function useApi<T>(url: string | null): { data: T | null; error: string | null; loading: boolean; reload: () => void } {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: Boolean(url) });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!url) return;
    const ctl = new AbortController();
    setState((s) => ({ data: s.data, error: null, loading: true }));
    fetch(url, { signal: ctl.signal })
      .then(async (r) => {
        const body = (await r.json().catch(() => ({}))) as T & { error?: string };
        if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
        setState({ data: body, error: null, loading: false });
      })
      .catch((e: unknown) => {
        if (ctl.signal.aborted) return;
        setState({ data: null, error: e instanceof Error ? e.message : "Request failed", loading: false });
      });
    return () => ctl.abort();
  }, [url, n]);
  const reload = useCallback(() => setN((x) => x + 1), []);
  return { ...state, reload };
}

/* ------------------------------------------------------------------ format */

export const money = (v: string | null | undefined) => formatValue(v, "USD", "full");
export const moneyShort = (v: string | null | undefined) => formatValue(v, "USD", "compact");
export const sf = (v: string | null | undefined) => formatValue(v, "sf", "full");
export const pctText = (v: string | null | undefined) => (v == null ? "—" : `${v}%`);
export const date = (v: string | null | undefined) => (v ? formatDate(v) : "—");
export const isZero = (v: string | null | undefined) => !v || Number(v) === 0;

export const toneToStatus: Record<Tone, StatusTone> = { good: "success", watch: "warning", risk: "error", neutral: "info" };

export function occupancyTone(pct: string | null | undefined): Tone {
  if (pct == null) return "neutral";
  const n = Number(pct);
  return n >= 90 ? "good" : n >= 80 ? "watch" : "risk";
}

export const DOC_TYPE: Record<string, string> = {
  loan_agreement: "Loan agreement",
  loan_extension: "Loan extension",
  loan_modification: "Loan modification",
  rate_cap_confirmation: "Rate cap",
  compliance_certificate: "Compliance certificate",
  lease: "Lease",
  lease_amendment: "Lease amendment",
  guaranty: "Guaranty",
  estoppel: "Estoppel",
  pm_report: "PM report",
  ic_memo: "IC memo",
  cam_reconciliation: "CAM reconciliation",
  payment_plan_request: "Payment plan request",
  surrender_letter: "Surrender letter",
  termination_notice: "Termination notice",
  vendor_contract: "Vendor contract",
};
export const docType = (t: string) => DOC_TYPE[t] ?? t.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
export const systemName = (s: SourceSystem | null) => (s ? SYSTEM_NAME[s] : "No source");

/* ------------------------------------------------------------------ bits */

export function Tone({ tone, children, title }: { tone: Tone; children: ReactNode; title?: string }) {
  return (
    <StatusBadge tone={toneToStatus[tone]} title={title}>
      {children}
    </StatusBadge>
  );
}

export function AskButton({ question }: { question: string }) {
  const navigate = useNavigate();
  return (
    <Button type="button" onClick={() => navigate(`/ask?q=${encodeURIComponent(question)}`)} title={question}>
      <SparklesIcon aria-hidden="true" />
      Ask VERA about this
    </Button>
  );
}

export function LoadingRows({ rows = 6 }: { rows?: number }) {
  return (
    <div className="grid gap-2" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-11 rounded-[var(--radius-panel)]" />
      ))}
    </div>
  );
}

export function ErrorPanel({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <StatePanel kind="unexpected-error" title="Couldn't load these records" description={message}>
      {onRetry ? (
        <Button type="button" variant="outline" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </StatePanel>
  );
}

export function Kpi({ label, value, note, accent }: { label: string; value: ReactNode; note?: ReactNode; accent?: boolean }) {
  return (
    <div className="surface-card grid min-w-0 content-start gap-1 rounded-[var(--radius-region)] p-4">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <span className={cn("text-2xl font-semibold tracking-[-0.02em] [font-variant-numeric:tabular-nums]", accent && "text-primary")}>{value}</span>
      {note ? <span className="text-xs text-muted-foreground">{note}</span> : null}
    </div>
  );
}

export function Segmented<K extends string>({ items, value, onChange, label }: { items: { key: K; label: string; count?: number | undefined }[]; value: K; onChange: (k: K) => void; label: string }) {
  return (
    <div className={cn(segmentedTrackClass, "flex-nowrap overflow-x-auto")} role="tablist" aria-label={label}>
      {items.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          aria-selected={t.key === value}
          className={segmentedItemClass}
          onClick={() => onChange(t.key)}
          onKeyDown={(e) => {
            const i = items.findIndex((x) => x.key === value);
            if (e.key === "ArrowRight") onChange(items[(i + 1) % items.length]!.key);
            if (e.key === "ArrowLeft") onChange(items[(i - 1 + items.length) % items.length]!.key);
          }}
        >
          {t.label}
          {t.count !== undefined ? <span className="text-xs text-muted-foreground [font-variant-numeric:tabular-nums]">{t.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function FilterInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="relative min-w-0 flex-1 sm:max-w-sm">
      <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <Input type="search" value={value} placeholder={placeholder} aria-label={placeholder} onChange={(e) => onChange(e.target.value)} className="rounded-full pl-9" />
    </div>
  );
}

export function SelectPill({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <label className="inline-flex h-11 items-center gap-2 rounded-full bg-[var(--surface-muted)] pr-2 pl-4 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className="h-9 max-w-[14rem] cursor-pointer rounded-full bg-transparent pr-1 font-medium text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/* ------------------------------------------------------------------ table */

export interface Column<T> {
  key: string;
  label: string;
  render: (row: T) => ReactNode;
  /** Sort key; numbers sort numerically. Omit to make the column unsortable. */
  sort?: (row: T) => string | number | null;
  align?: "right" | "left";
  /** The card title on phones (one per table). */
  primary?: boolean;
  /** Left out of the phone card. */
  hideOnCard?: boolean;
}

/**
 * Sortable table with a sticky header on wide screens; below `md` it recomposes
 * into labelled cards (the primary column is the card title).
 */
export function DataTable<T>({ columns, rows, rowKey, onRowClick, rowLabel, initialSort, empty, label }: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  rowLabel?: (row: T) => string;
  initialSort?: { key: string; dir: "asc" | "desc" };
  empty?: ReactNode;
  label: string;
}) {
  const [sort, setSort] = useState(initialSort ?? null);
  const sorted = useMemo(() => {
    const col = sort ? columns.find((c) => c.key === sort.key) : undefined;
    if (!col?.sort || !sort) return rows;
    const get = col.sort;
    const dir = sort.dir === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
      const x = get(a);
      const y = get(b);
      if (x === null && y === null) return 0;
      if (x === null) return 1;
      if (y === null) return -1;
      return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * dir;
    });
  }, [rows, columns, sort]);
  const toggle = (key: string) => setSort((s) => (s?.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: key === sort?.key ? "asc" : "desc" }));
  if (!rows.length) return <>{empty ?? <StatePanel kind="empty" title="Nothing matches" description="Try a different filter." />}</>;
  const primary = columns.find((c) => c.primary) ?? columns[0]!;
  const keyAct = (r: T) => (e: React.KeyboardEvent) => {
    if (onRowClick && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      onRowClick(r);
    }
  };
  return (
    <>
      <div className="hidden min-w-0 md:block">
        <Table scrollLabel={label} className="[&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:z-10 [&_thead_th]:bg-[var(--surface)]">
          <TableHeader>
            <TableRow>
              {columns.map((c) => (
                <TableHead key={c.key} className={c.align === "right" ? "text-right" : undefined} aria-sort={sort?.key === c.key ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}>
                  {c.sort ? (
                    <button type="button" onClick={() => toggle(c.key)} className={cn("inline-flex items-center gap-1 rounded-full hover:text-foreground", sort?.key === c.key && "text-foreground", c.align === "right" && "flex-row-reverse")}>
                      {c.label}
                      {sort?.key === c.key ? sort.dir === "asc" ? <ArrowUpIcon className="size-3" aria-hidden="true" /> : <ArrowDownIcon className="size-3" aria-hidden="true" /> : <ArrowUpDownIcon className="size-3 opacity-50" aria-hidden="true" />}
                    </button>
                  ) : (
                    c.label
                  )}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((r) => (
              <TableRow key={rowKey(r)} className={onRowClick ? "cursor-pointer focus-visible:bg-[var(--glass-hover)] focus-visible:outline-none" : undefined} tabIndex={onRowClick ? 0 : undefined} aria-label={onRowClick && rowLabel ? rowLabel(r) : undefined} onClick={onRowClick ? () => onRowClick(r) : undefined} onKeyDown={keyAct(r)}>
                {columns.map((c) => (
                  <TableCell key={c.key} className={c.align === "right" ? "text-right" : undefined}>
                    {c.render(r)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ol className="m-0 grid list-none gap-2 p-0 md:hidden" aria-label={label}>
        {sorted.map((r) => (
          <li key={rowKey(r)}>
            <div
              role={onRowClick ? "link" : undefined}
              tabIndex={onRowClick ? 0 : undefined}
              aria-label={onRowClick && rowLabel ? rowLabel(r) : undefined}
              onClick={onRowClick ? () => onRowClick(r) : undefined}
              onKeyDown={keyAct(r)}
              className={cn("grid gap-2 rounded-[var(--radius-panel)] bg-[var(--surface-muted)] p-3.5", onRowClick && "cursor-pointer hover:bg-[var(--glass-hover)]")}
            >
              <div className="min-w-0 font-semibold">{primary.render(r)}</div>
              <dl className="m-0 grid grid-cols-2 gap-x-3 gap-y-2">
                {columns
                  .filter((c) => c !== primary && !c.hideOnCard)
                  .map((c) => (
                    <div key={c.key} className="grid min-w-0 gap-0.5">
                      <dt className="text-xs text-muted-foreground">{c.label}</dt>
                      <dd className="m-0 min-w-0 text-sm break-words [font-variant-numeric:tabular-nums]">{c.render(r)}</dd>
                    </div>
                  ))}
              </dl>
            </div>
          </li>
        ))}
      </ol>
    </>
  );
}

/** Rows whose visible text fields contain every word of the query. */
export function textFilter<T>(rows: T[], q: string, fields: (row: T) => (string | null | undefined)[]): T[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  return rows.filter((r) => {
    const hay = fields(r).filter(Boolean).join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** "Title · locator" for the records a figure cites (tooltip / source hint). */
export function evidenceTitle(evidence: { id: string; title: string; locator: string }[], ids: string[]): string {
  const byId = new Map(evidence.map((e) => [e.id, e]));
  return ids
    .map((id) => byId.get(id))
    .filter((e): e is NonNullable<typeof e> => Boolean(e))
    .map((e) => `${e.title} · ${e.locator}`)
    .join("\n");
}
