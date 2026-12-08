/**
 * Portfolio dashboard. Every panel is a visual from a real investigation the
 * server ran (GET /api/dashboard); the page only lays them out and formats.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import type { InvestigationResult, Visual } from "@vera/investigation";
import { DownloadIcon, MessageSquareIcon, ReceiptTextIcon, RotateCcwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Page, PageHeader, PageSection } from "@/components/ui/page";
import { segmentedItemClass, segmentedTrackClass } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { StatePanel } from "@/components/ui/state-panel";
import { StatusBadge } from "@/components/ui/status-badge";
import { Surface } from "@/components/ui/surface";
import { cn } from "@/lib/utils";
import { Figure } from "../../stage/receipts";
import { formatValue } from "../../stage/format";
import { VisualPanel } from "../../stage/visuals";
import { liveScenario } from "../../app/scenario";
import { askHref, DataPills, getJson, ResultReceipts, StageHost, useReceiptsHost, type OpenFor } from "./shared";
import type { DashboardKpi, DashboardResponse, DashboardSection, DashboardTab } from "./types";

const TABS: { id: DashboardTab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "leasing", label: "Occupancy & leasing" },
  { id: "receivables", label: "Receivables" },
  { id: "debt", label: "Debt" },
  { id: "expenses", label: "Expenses" },
];
const WIDE = new Set<Visual["type"]>(["table", "heatmap", "network", "compare", "diagram", "timeline"]);
const FILTER_KEYS = ["property", "assetManager", "type"] as const;

function csvCell(v: string | null | undefined): string {
  const s = v ?? "";
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The tab's tables as one CSV: every row exactly as the engine returned it. */
function tabCsv(data: DashboardResponse): string {
  const lines: string[] = [];
  data.results.forEach((r, i) => {
    const s = data.sections[i];
    for (const v of r.visuals) {
      if (v.type !== "table") continue;
      lines.push(csvCell(`${s?.label ?? r.tool} · ${v.title}`));
      lines.push(v.columns.map((c) => csvCell(c.unit ? `${c.label} (${c.unit})` : c.label)).join(","));
      for (const row of v.rows) lines.push(v.columns.map((c) => csvCell(row[c.key])).join(","));
      lines.push("");
    }
  });
  return lines.join("\n");
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function panelQuestion(v: Visual, s: DashboardSection | undefined): string {
  const where = s?.property ? ` at ${s.property.name}` : "";
  return `Walk me through “${v.title}”${where}: what's behind it and what should I do?`;
}

const TONE_DOT: Record<string, string> = { risk: "bg-[var(--status-error)]", watch: "bg-[var(--status-warning)]", good: "bg-[var(--status-success)]", neutral: "bg-muted-foreground/40" };

export default function DashboardsPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const tab = (TABS.find((t) => t.id === params.get("tab"))?.id ?? "overview") as DashboardTab;
  const fProperty = params.get("property") ?? "";
  const fManager = params.get("assetManager") ?? "";
  const fType = params.get("type") ?? "";
  const query = useMemo(() => {
    const q = new URLSearchParams({ tab });
    if (fProperty) q.set("property", fProperty);
    if (fManager) q.set("assetManager", fManager);
    if (fType) q.set("type", fType);
    return q.toString();
  }, [tab, fProperty, fManager, fType]);

  const [data, setData] = useState<DashboardResponse | null>(null);
  const [options, setOptions] = useState<DashboardResponse["options"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    setError(null);
    getJson<DashboardResponse>(`/api/dashboard?${query}`, ac.signal)
      .then((d) => {
        setData(d);
        setOptions(d.options);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (ac.signal.aborted) return;
        setError(e instanceof Error ? e.message : "The dashboard failed to load.");
        setLoading(false);
      });
    return () => ac.abort();
  }, [query, reload]);

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: key !== "tab" });
  };
  const clearFilters = () => {
    const next = new URLSearchParams(params);
    for (const k of FILTER_KEYS) next.delete(k);
    setParams(next, { replace: true });
  };
  const ask = useCallback((q: string) => navigate(askHref(q)), [navigate]);
  const { openFor, drawer } = useReceiptsHost();
  const anyFilter = !!(fProperty || fManager || fType);
  const ready = !loading && !error && data && data.tab === tab ? data : null;
  const resultById = useMemo(() => new Map((data?.results ?? []).map((r) => [r.investigationId, r])), [data]);
  const hasTables = !!ready?.results.some((r) => r.visuals.some((v) => v.type === "table"));
  const total = options?.properties.length ?? null;
  const included = data?.propertyCodes ? data.propertyCodes.length : total;

  return (
    <Page width="wide">
      <PageHeader
        context="Portfolio"
        title="Dashboards"
        description="Each panel is a live investigation by VERA's engine. Select any underlined figure to see its receipt."
        actions={
          <>
            <DataPills asOf={data?.asOf} variant={data?.variant} company={data?.company} />
            <Button type="button" variant="outline" size="sm" disabled={!ready || !hasTables} onClick={() => ready && download(`vera-${tab}-${ready.asOf}.csv`, tabCsv(ready))} title="Every table on this tab, exactly as the engine returned it">
              <DownloadIcon aria-hidden="true" /> Export CSV
            </Button>
          </>
        }
      >
        <div className={cn(segmentedTrackClass, "flex-nowrap overflow-x-auto [scrollbar-width:none]")} role="tablist" aria-label="Dashboard">
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={t.id === tab} className={cn(segmentedItemClass, "min-h-9 px-3.5")} onClick={() => setParam("tab", t.id === "overview" ? "" : t.id)}>
              {t.label}
            </button>
          ))}
        </div>
      </PageHeader>

      <section aria-label="Dashboard filters" className="sticky top-0 z-30 grid gap-2 rounded-2xl border border-border/60 bg-[var(--glass)] px-3 py-2 shadow-[var(--glass-rim)] [backdrop-filter:var(--glass-blur)]">
        <div className="flex flex-wrap items-center gap-2">
          <FilterSelect label="Property" value={fProperty} onChange={(v) => setParam("property", v)} all="All properties" options={options?.properties.map((p) => ({ value: p.code, label: `${p.name} (${p.code})` }))} />
          <FilterSelect label="Asset manager" value={fManager} onChange={(v) => setParam("assetManager", v)} all="All asset managers" options={options?.assetManagers.map((m) => ({ value: m, label: m }))} />
          <FilterSelect label="Type" value={fType} onChange={(v) => setParam("type", v)} all="All types" options={options?.types.map((m) => ({ value: m, label: m }))} />
          <output aria-live="polite" className="px-1 text-sm">
            Included: <strong className="tabular-nums">{included ?? "–"}</strong>
            {total !== null ? <span className="text-muted-foreground"> of {total}</span> : null}
          </output>
          {anyFilter ? (
            <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
              <RotateCcwIcon aria-hidden="true" /> Reset
            </Button>
          ) : null}
        </div>
      </section>

      {error ? (
        <StatePanel kind="unexpected-error" title="The dashboard couldn't load" description={error}>
          <Button type="button" variant="outline" size="sm" onClick={() => setReload((n) => n + 1)}>
            Try again
          </Button>
        </StatePanel>
      ) : null}
      {!error && !ready ? <DashboardSkeleton /> : null}

      {ready ? (
        <>
          {ready.kpis.length ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(13rem,1fr))]" aria-label="Key figures">
              {ready.kpis.map((k, i) => (
                <KpiTile key={`${k.investigationId}-${i}`} k={k} result={resultById.get(k.investigationId)} openFor={openFor} />
              ))}
            </div>
          ) : null}
          {ready.notes.length ? (
            <Surface variant="inset" padding="sm" className="text-sm text-muted-foreground">
              <ul className="m-0 grid gap-1 ps-4">
                {ready.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            </Surface>
          ) : null}
          {ready.results.map((r, i) => (
            <ResultSection key={r.investigationId} result={r} section={ready.sections[i]} stripTiles={ready.kpis.some((k) => k.investigationId === r.investigationId)} openFor={openFor} ask={ask} />
          ))}
          {ready.results.length === 0 ? <StatePanel kind="empty" title="Nothing to show" description="No property matches these filters." /> : null}
        </>
      ) : null}
      {drawer}
    </Page>
  );
}

function FilterSelect({ label, value, onChange, all, options }: { label: string; value: string; onChange: (v: string) => void; all: string; options: { value: string; label: string }[] | undefined }) {
  return (
    <label className="flex min-w-0 flex-[1_1_12rem] items-center gap-2 sm:max-w-[18rem]">
      <span className="shrink-0 text-sm text-muted-foreground">{label}</span>
      <NativeSelect size="sm" value={value} onChange={(e) => onChange(e.target.value)} disabled={!options} className={cn("[&_select]:rounded-full", value && "[&_select]:border-primary/50")}>
        <NativeSelectOption value="">{all}</NativeSelectOption>
        {options?.map((o) => (
          <NativeSelectOption key={o.value} value={o.value}>
            {o.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </label>
  );
}

function KpiTile({ k, result, openFor }: { k: DashboardKpi; result: InvestigationResult | undefined; openFor: OpenFor }) {
  return (
    <Surface variant="panel" padding="sm" className="grid content-start gap-1.5 p-4">
      <span className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
        <span className="min-w-0">{k.label}</span>
        <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", TONE_DOT[k.tone ?? "neutral"])} />
      </span>
      <span className="vd-fig text-2xl font-semibold tracking-[-0.02em] tabular-nums [overflow-wrap:anywhere]">
        {result ? (
          <ResultReceipts result={result} openFor={openFor}>
            <Figure value={k.value} unit={k.unit} claimId={k.claimId} />
          </ResultReceipts>
        ) : (
          formatValue(k.value, k.unit)
        )}
      </span>
      <span className="truncate text-xs text-muted-foreground">{k.source}</span>
    </Surface>
  );
}

function ResultSection({ result, section, stripTiles, openFor, ask }: { result: InvestigationResult; section: DashboardSection | undefined; stripTiles: boolean; openFor: OpenFor; ask: (q: string) => void }) {
  const firstKpis = result.visuals.find((v) => v.type === "kpis");
  const visuals = result.visuals.filter((v) => !(stripTiles && v === firstKpis && v.type === "kpis" && v.tiles.length <= 3));
  const material = result.issues.filter((i) => i.severity === "material").length;
  const titleId = `sec-${result.investigationId}`;
  return (
    <PageSection
      variant="plain"
      title={result.headline}
      titleId={titleId}
      description={section?.label ?? result.tool}
      actions={
        <>
          {material ? <StatusBadge tone="error">{material} material</StatusBadge> : null}
          {result.coverage.state !== "complete" ? (
            <StatusBadge tone="warning" title={result.coverage.note}>
              {result.coverage.state === "partial" ? "Partial coverage" : "Unavailable"}
            </StatusBadge>
          ) : null}
          {result.issues.length ? (
            <Button type="button" variant="outline" size="xs" onClick={() => openFor(result, { evidenceIds: result.issues.flatMap((x) => x.evidenceIds), title: `${result.issues.length} issues flagged by this check` })}>
              <ReceiptTextIcon aria-hidden="true" /> {result.issues.length} issues
            </Button>
          ) : null}
        </>
      }
    >
      <ResultReceipts result={result} openFor={openFor}>
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
          {visuals.map((v, i) => (
            <div key={v.id} className={cn("grid min-w-0 gap-1.5", WIDE.has(v.type) && "lg:col-span-2")}>
              <StageHost>
                <VisualPanel v={v} investigationId={result.investigationId} onScenarioChange={liveScenario} index={i} />
              </StageHost>
              <Button type="button" variant="ghost" size="xs" className="justify-self-end text-muted-foreground" onClick={() => ask(panelQuestion(v, section))}>
                <MessageSquareIcon aria-hidden="true" /> Ask VERA about this
              </Button>
            </div>
          ))}
        </div>
      </ResultReceipts>
    </PageSection>
  );
}

function DashboardSkeleton() {
  return (
    <div className="grid gap-6" aria-busy="true" aria-label="Loading dashboard">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <Surface key={i} variant="panel" padding="sm" className="grid gap-2 p-4">
            <Skeleton className="h-3 w-1/2" />
            <Skeleton className="h-7 w-3/4" />
          </Surface>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {Array.from({ length: 4 }, (_, i) => (
          <Surface key={i} className={cn("grid gap-3", i === 2 && "lg:col-span-2")}>
            <Skeleton className="h-3 w-1/3" />
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-36 w-full" />
          </Surface>
        ))}
      </div>
    </div>
  );
}
