/**
 * Records: the synthetic company's properties, tenants, leases, loans and
 * documents as browsable, sortable lists. Row click opens the detail page.
 */
import { useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Page, PageHeader, PageSection } from "../../components/ui/page";
import { Pill } from "../../components/ui/pill";
import { type Column, DataTable, date, docType, ErrorPanel, FilterInput, LoadingRows, money, occupancyTone, pctText, Segmented, SelectPill, sf, textFilter, Tone, useApi } from "./_ui";
import { docColumns, leaseColumns, loanColumns } from "./columns";
import type { DocSummary, LeaseRow, LoanSummary, PropertyRow, TenantRow } from "./types";

type TabKey = "properties" | "tenants" | "leases" | "loans" | "documents";
const TABS: { key: TabKey; label: string }[] = [
  { key: "properties", label: "Properties" },
  { key: "tenants", label: "Tenants" },
  { key: "leases", label: "Leases" },
  { key: "loans", label: "Loans" },
  { key: "documents", label: "Documents" },
];
const PLACEHOLDER: Record<TabKey, string> = {
  properties: "Filter by code, name, city, manager…",
  tenants: "Filter by tenant, property, status…",
  leases: "Filter by lease, tenant, suite…",
  loans: "Filter by loan, lender, collateral…",
  documents: "Filter by title, party, related record…",
};

export default function RecordsPage() {
  const [params, setParams] = useSearchParams();
  const tab = (TABS.some((t) => t.key === params.get("tab")) ? params.get("tab") : "properties") as TabKey;
  const [q, setQ] = useState("");
  const setTab = (k: TabKey) => {
    setQ("");
    setParams(k === "properties" ? {} : { tab: k }, { replace: true });
  };
  return (
    <Page width="wide" className="grid-cols-[minmax(0,1fr)]">
      <PageHeader
        context="Synthetic company"
        title="Records"
        description="Every property, tenant, lease, loan and document VERA reads, straight from the accounting system, the project tracker and the document library."
      />
      <div className="flex flex-wrap items-center gap-3">
        <Segmented items={TABS} value={tab} onChange={setTab} label="Record type" />
      </div>
      <PageSection variant="card" aria-label={TABS.find((t) => t.key === tab)!.label}>
        {tab === "properties" ? <PropertiesTab q={q} setQ={setQ} /> : null}
        {tab === "tenants" ? <TenantsTab q={q} setQ={setQ} /> : null}
        {tab === "leases" ? <LeasesTab q={q} setQ={setQ} /> : null}
        {tab === "loans" ? <LoansTab q={q} setQ={setQ} /> : null}
        {tab === "documents" ? <DocumentsTab q={q} setQ={setQ} /> : null}
      </PageSection>
    </Page>
  );
}

interface TabProps {
  q: string;
  setQ: (v: string) => void;
}

function Toolbar({ q, setQ, tab, count, asOf, children }: TabProps & { tab: TabKey; count?: number | undefined; asOf?: string | undefined; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <FilterInput value={q} onChange={setQ} placeholder={PLACEHOLDER[tab]} />
      {children}
      <div className="ms-auto flex flex-wrap items-center gap-2">
        {count !== undefined ? <Pill>{count} shown</Pill> : null}
        {asOf ? <Pill>As of {date(asOf)}</Pill> : null}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ properties */

function PropertiesTab({ q, setQ }: TabProps) {
  const navigate = useNavigate();
  const { data, error, loading, reload } = useApi<{ asOf: string; properties: PropertyRow[] }>("/api/records/properties");
  const rows = useMemo(() => textFilter(data?.properties ?? [], q, (p) => [p.code, p.name, p.city, p.state, p.type, p.assetManager, ...p.loanIds]), [data, q]);
  const columns: Column<PropertyRow>[] = [
    {
      key: "name",
      label: "Property",
      primary: true,
      sort: (p) => p.name,
      render: (p) => (
        <span className="grid min-w-0">
          <span className="truncate font-medium">{p.name}</span>
          <span className="text-xs text-muted-foreground">
            {p.code} · {p.city}, {p.state}
          </span>
        </span>
      ),
    },
    { key: "type", label: "Type", sort: (p) => p.type, render: (p) => p.type },
    { key: "rsf", label: "RSF", align: "right", sort: (p) => Number(p.rsf), render: (p) => sf(p.rsf) },
    {
      key: "occ",
      label: "Occupancy",
      align: "right",
      sort: (p) => (p.occupancy ? Number(p.occupancy.pct) : null),
      render: (p) =>
        p.occupancy ? (
          <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
            <Tone tone={occupancyTone(p.occupancy.pct)} title={`Leased ${p.occupancy.leasedSf} sf of ${p.occupancy.rsf} sf, rent roll ${p.occupancy.month}`}>
              {pctText(p.occupancy.pct)}
            </Tone>
            {p.freshness.issues.some((i) => i.feed === "rent_roll") ? <Tone tone="watch">As of {date(p.occupancy.month)}</Tone> : null}
          </span>
        ) : (
          <Tone tone="risk">No rent roll</Tone>
        ),
    },
    { key: "rent", label: "Annual base rent", align: "right", sort: (p) => (p.annualBaseRent ? Number(p.annualBaseRent.value) : null), render: (p) => money(p.annualBaseRent?.value) },
    { key: "loan", label: "Loan", sort: (p) => p.loanIds.join(",") || null, render: (p) => p.loanIds.join(", ") || <span className="text-muted-foreground">Unlevered</span> },
    { key: "am", label: "Asset manager", sort: (p) => p.assetManager, render: (p) => p.assetManager ?? "—" },
    {
      key: "fresh",
      label: "Data",
      sort: (p) => p.freshness.issues.length,
      render: (p) => (p.freshness.issues.some((i) => i.feed === "gl_detail") ? <Tone tone="risk">No {data?.asOf.slice(0, 7)} close</Tone> : p.freshness.issues.length ? <Tone tone="watch">Stale</Tone> : <Tone tone="good">Current</Tone>),
    },
  ];
  return (
    <div className="grid gap-4">
      <Toolbar q={q} setQ={setQ} tab="properties" count={data ? rows.length : undefined} asOf={data?.asOf} />
      {error ? <ErrorPanel message={error} onRetry={reload} /> : loading && !data ? <LoadingRows /> : <DataTable label="Properties" columns={columns} rows={rows} rowKey={(p) => p.code} rowLabel={(p) => `Open ${p.name}`} onRowClick={(p) => navigate(`/records/properties/${p.code}`)} />}
    </div>
  );
}

/* ------------------------------------------------------------------ tenants */

function TenantsTab({ q, setQ }: TabProps) {
  const navigate = useNavigate();
  const { data, error, loading, reload } = useApi<{ asOf: string; tenants: TenantRow[] }>("/api/records/tenants");
  const rows = useMemo(() => textFilter(data?.tenants ?? [], q, (t) => [t.id, t.legalName, t.dba, t.watch?.status, ...t.properties]), [data, q]);
  const columns: Column<TenantRow>[] = [
    {
      key: "name",
      label: "Tenant",
      primary: true,
      sort: (t) => t.legalName,
      render: (t) => (
        <span className="grid min-w-0">
          <span className="truncate font-medium">{t.legalName}</span>
          <span className="text-xs text-muted-foreground">
            {t.id}
            {t.dba ? ` · ${t.dba}` : ""}
          </span>
        </span>
      ),
    },
    { key: "props", label: "Properties", sort: (t) => t.properties.join(","), render: (t) => t.properties.join(", ") || "—" },
    { key: "leases", label: "Active leases", align: "right", sort: (t) => t.activeLeases, render: (t) => t.activeLeases },
    { key: "sf", label: "Leased SF", align: "right", sort: (t) => Number(t.leasedSf), render: (t) => sf(t.leasedSf) },
    { key: "rent", label: "Annual base rent", align: "right", sort: (t) => Number(t.annualBaseRent), render: (t) => money(t.annualBaseRent) },
    { key: "ar", label: "Receivables", align: "right", sort: (t) => Number(t.arTotal), render: (t) => money(t.arTotal) },
    {
      key: "overdue",
      label: "Overdue",
      align: "right",
      sort: (t) => Number(t.arOverdue),
      render: (t) => (Number(t.ar91Plus) > 0 ? <Tone tone="risk" title="Some of it is 91+ days old">{money(t.arOverdue)}</Tone> : Number(t.arOverdue) > 0 ? <Tone tone="watch">{money(t.arOverdue)}</Tone> : <span className="text-muted-foreground">{money(t.arOverdue)}</span>),
    },
    { key: "watch", label: "Watchlist", sort: (t) => t.watch?.status ?? null, render: (t) => (t.watch ? <Tone tone="watch">{t.watch.status}</Tone> : "—") },
  ];
  return (
    <div className="grid gap-4">
      <Toolbar q={q} setQ={setQ} tab="tenants" count={data ? rows.length : undefined} asOf={data?.asOf} />
      {error ? <ErrorPanel message={error} onRetry={reload} /> : loading && !data ? <LoadingRows /> : <DataTable label="Tenants" columns={columns} rows={rows} rowKey={(t) => t.id} rowLabel={(t) => `Open ${t.legalName}`} initialSort={{ key: "rent", dir: "desc" }} onRowClick={(t) => navigate(`/records/tenants/${t.id}`)} />}
    </div>
  );
}

/* ------------------------------------------------------------------ leases */

function LeasesTab({ q, setQ }: TabProps) {
  const navigate = useNavigate();
  const [property, setProperty] = useState("");
  const [status, setStatus] = useState("");
  const props = useApi<{ properties: PropertyRow[] }>("/api/records/properties");
  const qs = new URLSearchParams({ ...(property ? { property } : {}), ...(status ? { status } : {}) }).toString();
  const { data, error, loading, reload } = useApi<{ asOf: string; leases: LeaseRow[] }>(`/api/records/leases${qs ? `?${qs}` : ""}`);
  const rows = useMemo(() => textFilter(data?.leases ?? [], q, (l) => [l.leaseId, l.tenantName, l.tenantId, l.suite, l.property, l.leaseType]), [data, q]);
  return (
    <div className="grid gap-4">
      <Toolbar q={q} setQ={setQ} tab="leases" count={data ? rows.length : undefined} asOf={data?.asOf}>
        <SelectPill label="Property" value={property} onChange={setProperty} options={[{ value: "", label: "All" }, ...(props.data?.properties ?? []).map((p) => ({ value: p.code, label: p.code }))]} />
        <SelectPill label="Status" value={status} onChange={setStatus} options={[{ value: "", label: "All" }, { value: "Active", label: "Active" }, { value: "Moved Out", label: "Moved out" }]} />
      </Toolbar>
      {error ? <ErrorPanel message={error} onRetry={reload} /> : loading && !data ? <LoadingRows /> : <DataTable label="Leases" columns={leaseColumns()} rows={rows} rowKey={(l) => l.leaseId} rowLabel={(l) => `Open tenant ${l.tenantName ?? l.tenantId}`} initialSort={{ key: "end", dir: "asc" }} onRowClick={(l) => navigate(`/records/tenants/${l.tenantId}`)} />}
    </div>
  );
}

/* ------------------------------------------------------------------ loans */

function LoansTab({ q, setQ }: TabProps) {
  const navigate = useNavigate();
  const { data, error, loading, reload } = useApi<{ asOf: string; loans: LoanSummary[] }>("/api/records/loans");
  const rows = useMemo(() => textFilter(data?.loans ?? [], q, (l) => [l.id, l.lender, l.rate, ...l.collateral]), [data, q]);
  return (
    <div className="grid gap-4">
      <Toolbar q={q} setQ={setQ} tab="loans" count={data ? rows.length : undefined} asOf={data?.asOf} />
      {error ? <ErrorPanel message={error} onRetry={reload} /> : loading && !data ? <LoadingRows /> : <DataTable label="Loans" columns={loanColumns} rows={rows} rowKey={(l) => l.id} rowLabel={(l) => `Open ${l.id}`} onRowClick={(l) => navigate(`/records/loans/${l.id}`)} />}
    </div>
  );
}

/* ------------------------------------------------------------------ documents */

function DocumentsTab({ q, setQ }: TabProps) {
  const navigate = useNavigate();
  const [type, setType] = useState("");
  const { data, error, loading, reload } = useApi<{ asOf: string; types: string[]; documents: DocSummary[] }>(`/api/records/documents${type ? `?type=${encodeURIComponent(type)}` : ""}`);
  const [types, setTypes] = useState<string[]>([]);
  if (data && !types.length && data.types.length) setTypes(data.types);
  const rows = useMemo(() => textFilter(data?.documents ?? [], q, (d) => [d.id, d.title, d.docType, ...d.parties, ...d.related]), [data, q]);
  return (
    <div className="grid gap-4">
      <Toolbar q={q} setQ={setQ} tab="documents" count={data ? rows.length : undefined}>
        <SelectPill label="Type" value={type} onChange={setType} options={[{ value: "", label: "All types" }, ...types.map((t) => ({ value: t, label: docType(t) }))]} />
      </Toolbar>
      {error ? <ErrorPanel message={error} onRetry={reload} /> : loading && !data ? <LoadingRows /> : <DataTable label="Documents" columns={docColumns} rows={rows} rowKey={(d) => d.id} rowLabel={(d) => `Open ${d.title}`} initialSort={{ key: "type", dir: "asc" }} onRowClick={(d) => navigate(`/records/documents/${encodeURIComponent(d.id)}`)} />}
    </div>
  );
}
