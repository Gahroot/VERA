/** One tenant: leases across properties, receivables by bucket, evidenced family links, watchlist, documents. */
import { Link, useNavigate, useParams } from "react-router-dom";
import { Page, PageHeader, PageSection } from "../../components/ui/page";
import { Pill } from "../../components/ui/pill";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/ui/table";
import { AskButton, DataTable, date, ErrorPanel, evidenceTitle, Kpi, LoadingRows, money, sf, systemName, Tone, useApi } from "./_ui";
import { docColumns, leaseColumns } from "./columns";
import { BackLink } from "./PropertyDetail";
import type { TenantDetailResponse } from "./types";

export default function TenantDetail() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { data, error, loading, reload } = useApi<TenantDetailResponse>(`/api/records/tenants/${encodeURIComponent(id)}`);
  if (error) return <Page width="wide" className="grid-cols-[minmax(0,1fr)]"><BackLink to="/records?tab=tenants" label="Tenants" /><ErrorPanel message={error} onRetry={reload} /></Page>;
  if (loading || !data) return <Page width="wide" className="grid-cols-[minmax(0,1fr)]"><BackLink to="/records?tab=tenants" label="Tenants" /><LoadingRows rows={8} /></Page>;
  const t = data.tenant;
  const ar = data.receivables;
  const others = data.family.members.filter((m) => m.id !== t.id);
  return (
    <Page width="wide" className="grid-cols-[minmax(0,1fr)]">
      <BackLink to="/records?tab=tenants" label="Tenants" />
      <PageHeader
        context={`Tenant · ${t.id}`}
        title={t.legalName}
        description={[t.dba ? `Trading as ${t.dba}` : null, t.properties.length ? `Leases at ${t.properties.join(", ")}` : "No leases"].filter(Boolean).join(" · ")}
        actions={<AskButton question={`What's our total exposure to ${t.legalName}${data.family.parent ? ` and the ${data.family.parent} family` : ""}, and how are they paying?`} />}
      >
        <div className="flex flex-wrap gap-2">
          <Pill>As of {date(data.asOf)}</Pill>
          {t.watch ? <Tone tone="watch">Watchlist · {t.watch.status}</Tone> : null}
          {Number(t.ar91Plus) > 0 ? <Tone tone="risk">{money(t.ar91Plus)} over 90 days</Tone> : null}
        </div>
      </PageHeader>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Annual base rent" accent value={money(t.annualBaseRent)} note="In place, from the latest rent rolls" />
        <Kpi label="Leased SF" value={sf(t.leasedSf)} note={`${t.activeLeases} active lease${t.activeLeases === 1 ? "" : "s"}`} />
        <Kpi label="Receivables" value={money(ar.total)} note={ar.asOf ? `Aging at ${date(ar.asOf)}` : "No aging report"} />
        <Kpi label="Overdue (31+ days)" value={money(ar.overdue)} note={Number(ar.d91_plus) > 0 ? <span className="text-[var(--status-error)]">{money(ar.d91_plus)} over 90 days</span> : "Nothing over 90 days"} />
      </div>

      <PageSection title="Receivables by age" titleId="ar-h" description="From the accounting receivables aging, per property.">
        {ar.rows.length ? (
          <Table scrollLabel="Receivables by age">
            <TableHeader>
              <TableRow>
                <TableHead>Property</TableHead>
                <TableHead className="text-right">0–30</TableHead>
                <TableHead className="text-right">31–60</TableHead>
                <TableHead className="text-right">61–90</TableHead>
                <TableHead className="text-right">91+</TableHead>
                <TableHead className="text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {ar.rows.map((r) => (
                <TableRow key={r.property} title={evidenceTitle(data.evidence, [r.evidenceId])}>
                  <TableCell className="font-medium">{r.property}</TableCell>
                  <TableCell className="text-right">{money(r.current)}</TableCell>
                  <TableCell className="text-right">{money(r.d31_60)}</TableCell>
                  <TableCell className="text-right">{money(r.d61_90)}</TableCell>
                  <TableCell className="text-right">{Number(r.d91_plus) > 0 ? <Tone tone="risk">{money(r.d91_plus)}</Tone> : money(r.d91_plus)}</TableCell>
                  <TableCell className="text-right font-semibold">{money(r.total)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="m-0 text-sm text-muted-foreground">No open receivables on the aging report.</p>
        )}
      </PageSection>

      <PageSection title="Leases" titleId="leases-h" description="From the lease register; rent from the latest rent roll.">
        <DataTable label="Leases" columns={leaseColumns()} rows={data.leases} rowKey={(l) => l.leaseId} rowLabel={(l) => `Open ${l.property}`} onRowClick={(l) => navigate(`/records/properties/${l.property}`)} />
      </PageSection>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <PageSection
          title="Related entities"
          titleId="fam-h"
          description="Family links come only from the tracker watchlist or executed documents, never from similar names."
        >
          {data.family.links.length ? (
            <div className="grid gap-3">
              {data.family.parent ? (
                <p className="m-0 text-sm">
                  Parent: <span className="font-semibold">{data.family.parent}</span>
                </p>
              ) : null}
              {others.length ? (
                <div className="flex flex-wrap gap-2">
                  {others.map((m) => (
                    <Link key={m.id} to={`/records/tenants/${m.id}`} className="rounded-full">
                      <Pill className="hover:bg-[var(--glass-hover)]">
                        {m.name} · {m.id}
                      </Pill>
                    </Link>
                  ))}
                </div>
              ) : null}
              <ul className="m-0 grid list-none gap-2 p-0">
                {data.family.links.map((l) => (
                  <li key={l.evidenceId} className="grid gap-1.5 rounded-[var(--radius-panel)] bg-[var(--surface-muted)] p-3.5" title={evidenceTitle(data.evidence, [l.evidenceId])}>
                    <span className="flex flex-wrap items-center gap-2">
                      <Pill className="bg-[var(--surface)]">{systemName(l.system)}</Pill>
                      <span className="text-sm font-medium">{l.tenantId}</span>
                    </span>
                    <span className="text-sm text-pretty text-muted-foreground">{l.how}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="m-0 text-sm text-muted-foreground">No evidenced parent or sister entities.</p>
          )}
        </PageSection>
        <PageSection title="Watchlist" titleId="wl-h" description="Project tracker tenant watchlist.">
          {data.watchlist.length ? (
            <ul className="m-0 grid list-none gap-2 p-0">
              {data.watchlist.map((w) => (
                <li key={w.evidenceId} className="grid gap-1.5 rounded-[var(--radius-panel)] bg-[var(--surface-muted)] p-3.5">
                  <span className="flex flex-wrap items-center gap-2">
                    <Tone tone="watch">{w.status}</Tone>
                    <span className="text-xs text-muted-foreground">
                      {w.owner} · updated {date(w.updatedAt.slice(0, 10))}
                    </span>
                  </span>
                  <span className="text-sm">{w.note}</span>
                  {w.nextStep ? <span className="text-xs text-muted-foreground">Next step: {w.nextStep}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-sm text-muted-foreground">Not on the watchlist.</p>
          )}
        </PageSection>
      </div>

      <PageSection title="Documents" titleId="docs-h">
        <DataTable label="Tenant documents" columns={docColumns} rows={data.documents} rowKey={(d) => d.id} rowLabel={(d) => `Open ${d.title}`} onRowClick={(d) => navigate(`/records/documents/${encodeURIComponent(d.id)}`)} />
      </PageSection>
    </Page>
  );
}
