/**
 * Review inbox: every issue VERA's standing checks flagged (GET /api/review),
 * filterable, with receipts, related records and "Ask VERA about this".
 * Review status and notes are local demo state (this browser only).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import type { Issue } from "@vera/investigation";
import { ArrowLeftIcon, ExternalLinkIcon, MessageSquareIcon, ReceiptTextIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Page, PageHeader } from "@/components/ui/page";
import { Pill } from "@/components/ui/pill";
import { segmentedItemClass, segmentedTrackClass } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { StatePanel } from "@/components/ui/state-panel";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { Surface } from "@/components/ui/surface";
import { cn } from "@/lib/utils";
import { Figure } from "../../stage/receipts";
import { formatDate, ISSUE_META, SYSTEM_NAME } from "../../stage/format";
import { SystemIcon } from "../../stage/icons";
import { askHref, DataPills, getJson, ResultReceipts, useReceiptsHost, type OpenFor } from "../dashboards/shared";
import type { RelatedEntity, ReviewItem, ReviewResponse } from "../dashboards/types";

type Status = "open" | "acknowledged" | "resolved";
interface LocalState { status: Status; note: string; updatedAt: string }
const STORE_KEY = "vera.review.v1";
const STATUSES: Status[] = ["open", "acknowledged", "resolved"];
const STATUS_LABEL: Record<Status, string> = { open: "Open", acknowledged: "Acknowledged", resolved: "Resolved" };
const SEVERITIES: Issue["severity"][] = ["material", "watch", "info"];
const SEV_LABEL: Record<Issue["severity"], string> = { material: "Material", watch: "Watch", info: "Info" };
const SEV_TONE: Record<Issue["severity"], StatusTone> = { material: "error", watch: "warning", info: "info" };
const ENTITY_LABEL: Record<RelatedEntity["kind"], string> = { property: "Property", tenant: "Tenant", loan: "Loan", lease: "Lease", document: "Document" };

function loadStore(): Record<string, LocalState> {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as Record<string, LocalState>;
  } catch {
    return {};
  }
}

export default function ReviewPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<ReviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [store, setStore] = useState<Record<string, LocalState>>(loadStore);
  useEffect(() => {
    const ac = new AbortController();
    setError(null);
    getJson<ReviewResponse>("/api/review", ac.signal)
      .then(setData)
      .catch((e: unknown) => !ac.signal.aborted && setError(e instanceof Error ? e.message : "The review failed to load."));
    return () => ac.abort();
  }, [reload]);
  useEffect(() => localStorage.setItem(STORE_KEY, JSON.stringify(store)), [store]);

  const sev = params.get("severity") ?? "";
  const kind = params.get("kind") ?? "";
  const area = params.get("area") ?? "";
  const statusF = params.get("status") ?? "";
  const selectedId = params.get("item");
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: key !== "item" });
  };
  const statusOf = useCallback((id: string): Status => store[id]?.status ?? "open", [store]);

  const items = data?.items ?? [];
  const filtered = useMemo(
    () => items.filter((i) => (!sev || i.severity === sev) && (!kind || i.kind === kind) && (!area || i.area === area) && (!statusF || statusOf(i.id) === statusF)),
    [items, sev, kind, area, statusF, statusOf],
  );
  const kinds = useMemo(() => [...new Set(items.map((i) => i.kind))], [items]);
  const areas = useMemo(() => [...new Set(items.map((i) => i.area))], [items]);
  const selected = items.find((i) => i.id === selectedId) ?? null;
  const { openFor, drawer } = useReceiptsHost();
  const openCount = items.filter((i) => statusOf(i.id) === "open").length;
  const update = (id: string, patch: Partial<LocalState>) =>
    setStore((s) => ({ ...s, [id]: { status: s[id]?.status ?? "open", note: s[id]?.note ?? "", ...patch, updatedAt: new Date().toISOString() } }));

  return (
    <Page width="wide">
      <PageHeader
        context="Standing checks"
        title="Review"
        description="Everything VERA's checks flagged: sources that disagree, risks, anomalies, and stale or missing data. Nothing here changes source data."
        actions={<DataPills asOf={data?.asOf} variant={data?.variant} company={data?.company} />}
      />

      <Surface className="grid grid-cols-[minmax(0,1fr)] gap-3" aria-label="Review filters">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className={cn(segmentedTrackClass, "flex-nowrap overflow-x-auto [scrollbar-width:none]")} role="radiogroup" aria-label="Severity">
            <button type="button" role="radio" aria-checked={!sev} aria-pressed={!sev} className={cn(segmentedItemClass, "min-h-9 px-3")} onClick={() => set("severity", "")}>
              All <span className="tabular-nums text-muted-foreground">{data?.counts.total ?? "–"}</span>
            </button>
            {SEVERITIES.map((s) => (
              <button key={s} type="button" role="radio" aria-checked={sev === s} aria-pressed={sev === s} className={cn(segmentedItemClass, "min-h-9 px-3")} onClick={() => set("severity", sev === s ? "" : s)}>
                {SEV_LABEL[s]} <span className="tabular-nums text-muted-foreground">{data?.counts[s] ?? "–"}</span>
              </button>
            ))}
          </div>
          <span className="text-sm text-muted-foreground">
            {data ? `${filtered.length} of ${items.length} issues · ${openCount} open` : "Loading issues"}
          </span>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <SelectField label="Kind" value={kind} onChange={(v) => set("kind", v)} all="All kinds" options={kinds.map((k) => ({ value: k, label: `${ISSUE_META[k]} (${items.filter((i) => i.kind === k).length})` }))} />
          <SelectField label="Area" value={area} onChange={(v) => set("area", v)} all="All areas" options={areas.map((a) => ({ value: a, label: `${a} (${items.filter((i) => i.area === a).length})` }))} />
          <SelectField label="Your status" value={statusF} onChange={(v) => set("status", v)} all="Any status" options={STATUSES.map((s) => ({ value: s, label: `${STATUS_LABEL[s]} (${items.filter((i) => statusOf(i.id) === s).length})` }))} />
        </div>
      </Surface>

      {error ? (
        <StatePanel kind="unexpected-error" title="The review inbox couldn't load" description={error}>
          <Button type="button" variant="outline" size="sm" onClick={() => setReload((n) => n + 1)}>
            Try again
          </Button>
        </StatePanel>
      ) : !data ? (
        <div className="grid gap-4 lg:grid-cols-[minmax(20rem,0.82fr)_minmax(0,1.18fr)]" aria-busy="true">
          <Surface className="grid gap-2" padding="sm">
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="grid gap-2 rounded-[var(--radius-panel)] p-3">
                <Skeleton className="h-3 w-1/3" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-2/3" />
              </div>
            ))}
          </Surface>
          <Surface className="hidden lg:grid">
            <Skeleton className="h-48 w-full" />
          </Surface>
        </div>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(20rem,0.82fr)_minmax(0,1.18fr)]">
          <Surface padding="sm" className={cn("grid gap-2 lg:sticky lg:top-2", selected && "max-lg:hidden")} aria-labelledby="review-list-heading">
            <header className="px-3 pt-2">
              <p className="m-0 text-sm text-muted-foreground">Current queue</p>
              <h2 id="review-list-heading" className="m-0 text-base font-semibold">
                {filtered.length} issues
              </h2>
            </header>
            {filtered.length ? (
              <ul className="m-0 grid max-h-[calc(100dvh-14rem)] list-none gap-1 overflow-y-auto p-0 max-lg:max-h-none">
                {filtered.map((i) => {
                  const st = statusOf(i.id);
                  return (
                    <li key={i.id}>
                      <button
                        type="button"
                        aria-current={i.id === selectedId}
                        onClick={() => set("item", i.id)}
                        className={cn(
                          "grid w-full gap-1.5 rounded-[var(--radius-panel)] px-3 py-2.5 text-left transition-colors hover:bg-[var(--surface-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          i.id === selectedId && "bg-[var(--surface-muted)] shadow-[inset_3px_0_0_var(--primary)]",
                          st !== "open" && "opacity-60",
                        )}
                      >
                        <span className="flex flex-wrap items-center gap-1.5">
                          <StatusBadge tone={SEV_TONE[i.severity]}>{SEV_LABEL[i.severity]}</StatusBadge>
                          <Pill>{ISSUE_META[i.kind]}</Pill>
                          {st !== "open" ? <Pill className="ms-auto">{STATUS_LABEL[st]}</Pill> : null}
                        </span>
                        <span className="line-clamp-3 text-sm leading-snug">{i.text}</span>
                        <span className="text-xs text-muted-foreground">{i.area}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <StatePanel kind="empty" density="compact" title="No issues match" description="Change or reset the filters above." />
            )}
          </Surface>
          <div className={cn("min-w-0", !selected && "max-lg:hidden")}>
            {selected ? (
              <Detail
                key={selected.id}
                item={selected}
                data={data}
                local={store[selected.id]}
                onStatus={(s) => update(selected.id, { status: s })}
                onNote={(note) => update(selected.id, { note })}
                onBack={() => set("item", "")}
                openFor={openFor}
                ask={(q) => navigate(askHref(q))}
              />
            ) : (
              <StatePanel kind="empty" title="No issue selected" description="Choose an issue to see its evidence, the records it touches and what to ask next." />
            )}
          </div>
        </div>
      )}
      {drawer}
    </Page>
  );
}

function SelectField({ label, value, onChange, all, options }: { label: string; value: string; onChange: (v: string) => void; all: string; options: { value: string; label: string }[] }) {
  return (
    <label className="grid gap-1 text-sm font-medium">
      {label}
      <NativeSelect size="sm" value={value} onChange={(e) => onChange(e.target.value)}>
        <NativeSelectOption value="">{all}</NativeSelectOption>
        {options.map((o) => (
          <NativeSelectOption key={o.value} value={o.value}>
            {o.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </label>
  );
}

function Detail({ item, data, local, onStatus, onNote, onBack, openFor, ask }: {
  item: ReviewItem;
  data: ReviewResponse;
  local: LocalState | undefined;
  onStatus: (s: Status) => void;
  onNote: (n: string) => void;
  onBack: () => void;
  openFor: OpenFor;
  ask: (q: string) => void;
}) {
  const [note, setNote] = useState(local?.note ?? "");
  const status = local?.status ?? "open";
  const result = data.investigation;
  return (
    <Surface asChild padding="lg">
      <article className="grid grid-cols-[minmax(0,1fr)] gap-5 [&>*]:min-w-0" aria-label="Issue detail">
        <Button type="button" variant="ghost" size="sm" className="justify-self-start lg:hidden" onClick={onBack}>
          <ArrowLeftIcon aria-hidden="true" /> All issues
        </Button>
        <div className="grid gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge tone={SEV_TONE[item.severity]}>{SEV_LABEL[item.severity]}</StatusBadge>
            <Pill>{ISSUE_META[item.kind]}</Pill>
            <Pill>{item.area}</Pill>
          </div>
          <h2 className="m-0 text-lg leading-snug font-semibold tracking-[-0.01em] text-pretty">{item.text}</h2>
          <p className="m-0 text-sm text-muted-foreground">
            Found by the <code className="text-foreground">{item.tool}</code> check · as of {formatDate(data.asOf)}
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Button type="button" onClick={() => ask(item.suggestedQuestion)}>
              <MessageSquareIcon aria-hidden="true" /> Ask VERA about this
            </Button>
            <span className="min-w-0 text-sm text-muted-foreground">“{item.suggestedQuestion}”</span>
          </div>
        </div>

        {item.claims.length ? (
          <section className="grid gap-2" aria-labelledby="rv-figures">
            <h3 id="rv-figures" className="m-0 text-sm font-semibold">Figures</h3>
            <ResultReceipts result={result} openFor={openFor}>
              <ul className="m-0 grid list-none gap-1.5 p-0">
                {item.claims.map((c) => (
                  <li key={c.id} className="flex items-baseline justify-between gap-3 rounded-[var(--radius-panel)] bg-[var(--surface-muted)] px-3 py-2 text-sm">
                    <span className="text-muted-foreground">{c.text}</span>
                    {c.value ? (
                      <span className="vd-fig shrink-0 font-semibold tabular-nums">
                        <Figure value={c.value} unit={c.unit} claimId={c.id} />
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </ResultReceipts>
          </section>
        ) : null}

        <section className="grid gap-2" aria-labelledby="rv-evidence">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id="rv-evidence" className="m-0 text-sm font-semibold">Evidence ({item.evidence.length})</h3>
            {item.evidence.length > 1 ? (
              <Button type="button" variant="outline" size="xs" onClick={() => openFor(result, { evidenceIds: item.evidenceIds, title: item.text })}>
                <ReceiptTextIcon aria-hidden="true" /> Open all receipts
              </Button>
            ) : null}
          </div>
          {item.evidence.length ? (
            <ul className="m-0 grid list-none gap-1.5 p-0">
              {item.evidence.map((e) => (
                <li key={e.id}>
                  <button type="button" className="flex w-full items-center gap-3 rounded-[var(--radius-panel)] bg-[var(--surface-muted)] px-3 py-2.5 text-left transition-colors hover:bg-[var(--glass-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => openFor(result, { evidenceIds: [e.id], title: item.text })}>
                    <span className="shrink-0 text-primary"><SystemIcon system={e.system} size={18} /></span>
                    <span className="grid min-w-0 flex-1">
                      <span className="text-sm font-medium">{e.title}</span>
                      <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                        {SYSTEM_NAME[e.system]} · {e.locator} · as of {formatDate(e.asOf)}
                      </span>
                    </span>
                    <ReceiptTextIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-sm text-muted-foreground">No source record is attached; the check reports this from what is absent or computed.</p>
          )}
        </section>

        {item.related.length ? (
          <section className="grid gap-2" aria-labelledby="rv-related">
            <h3 id="rv-related" className="m-0 text-sm font-semibold">Related records</h3>
            <ul className="m-0 flex min-w-0 list-none flex-wrap gap-2 p-0">
              {item.related.map((r) => (
                <li key={`${r.kind}:${r.id}`} className="min-w-0 max-w-full">
                  <Link to={r.href} className="inline-flex min-h-9 max-w-full items-center gap-2 rounded-full border border-border/60 bg-[var(--glass-control)] px-3 text-sm text-foreground no-underline hover:bg-[var(--glass-hover)]">
                    <span className="text-muted-foreground">{ENTITY_LABEL[r.kind]}</span>
                    <span className="min-w-0 max-w-[16rem] truncate">{r.label}</span>
                    <ExternalLinkIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <Surface variant="inset" padding="md" className="grid gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="m-0 text-sm font-semibold">Your review</h3>
            <Pill title="Saved only in this browser's local storage; nothing is sent to the server.">Local demo state · this browser only</Pill>
          </div>
          <div className={segmentedTrackClass} role="radiogroup" aria-label="Review status">
            {STATUSES.map((s) => (
              <button key={s} type="button" role="radio" aria-checked={status === s} aria-pressed={status === s} className={cn(segmentedItemClass, "min-h-9 px-3")} onClick={() => onStatus(s)}>
                {STATUS_LABEL[s]}
              </button>
            ))}
          </div>
          <label className="grid gap-1 text-sm font-medium">
            Note
            <textarea
              className="min-h-16 rounded-[var(--radius-control)] border border-input bg-card p-2 text-sm font-normal text-foreground"
              placeholder="Who is following up, what you decided…"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onBlur={() => note !== (local?.note ?? "") && onNote(note)}
              rows={3}
            />
          </label>
          {local?.updatedAt ? <p className="m-0 text-xs text-muted-foreground">Last updated {new Date(local.updatedAt).toLocaleString()}</p> : null}
        </Surface>
      </article>
    </Surface>
  );
}
