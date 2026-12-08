/** One property: KPIs, occupancy trend, rent roll, loan, documents. */
import { ArrowLeftIcon } from "lucide-react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { DescriptionItem, DescriptionList } from "../../components/ui/description-list";
import { Page, PageHeader, PageSection } from "../../components/ui/page";
import { Pill } from "../../components/ui/pill";
import { TrendVisual } from "../../stage/visuals/Trend";
import { AskButton, type Column, DataTable, date, ErrorPanel, Kpi, LoadingRows, money, occupancyTone, pctText, sf, Tone, useApi } from "./_ui";
import { docColumns, loanColumns } from "./columns";
import type { PropertyDetailResponse, RentRollRow } from "./types";
import "../../stage/stage.css";
import "./records.css";

export function BackLink({ to, label }: { to: string; label: string }) {
  return (
    <Link to={to} className="inline-flex w-fit items-center gap-1.5 rounded-full text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeftIcon className="size-4" aria-hidden="true" />
      {label}
    </Link>
  );
}

export default function PropertyDetail() {
  const { code = "" } = useParams();
  const navigate = useNavigate();
  const { data, error, loading, reload } = useApiDetail(code);
  if (error) return <Page width="wide" className="grid-cols-[minmax(0,1fr)]"><BackLink to="/records" label="Records" /><ErrorPanel message={error} onRetry={reload} /></Page>;
  if (loading || !data) return <Page width="wide" className="grid-cols-[minmax(0,1fr)]"><BackLink to="/records" label="Records" /><LoadingRows rows={8} /></Page>;
  const p = data.property;
  const stale = p.freshness.issues;
  const series = data.occupancySeries.filter((s) => s.pct !== null);
  const gaps = data.occupancySeries.filter((s) => s.pct === null).map((s) => s.month);
  const rrColumns: Column<RentRollRow>[] = [
    {
      key: "tenant",
      label: "Tenant",
      primary: true,
      sort: (r) => r.tenantName ?? "",
      render: (r) => (
        <span className="grid min-w-0">
          <span className="truncate font-medium">{r.tenantName ?? <span className="text-muted-foreground">Vacant</span>}</span>
          <span className="text-xs text-muted-foreground">
            {r.unit}
            {r.leaseId ? ` · ${r.leaseId}` : ""}
          </span>
        </span>
      ),
    },
    { key: "status", label: "Status", sort: (r) => r.status, render: (r) => (/occupied|leased/i.test(r.status) ? <Tone tone="good">{r.status}</Tone> : <Tone tone="watch">{r.status}</Tone>) },
    { key: "sf", label: "SF", align: "right", sort: (r) => Number(r.areaSf), render: (r) => sf(r.areaSf) },
    { key: "rent", label: "Monthly base rent", align: "right", sort: (r) => (r.monthlyBaseRent ? Number(r.monthlyBaseRent) : null), render: (r) => money(r.monthlyBaseRent) },
    { key: "psf", label: "Rent / SF", align: "right", sort: (r) => (r.annualRentPsf ? Number(r.annualRentPsf) : null), render: (r) => (r.annualRentPsf ? `$${r.annualRentPsf}` : "—"), hideOnCard: true },
    { key: "rec", label: "Recoveries / mo", align: "right", sort: (r) => (r.monthlyRecoveries ? Number(r.monthlyRecoveries) : null), render: (r) => money(r.monthlyRecoveries), hideOnCard: true },
    { key: "to", label: "Lease ends", sort: (r) => r.leaseTo, render: (r) => date(r.leaseTo) },
  ];
  return (
    <Page width="wide" className="grid-cols-[minmax(0,1fr)]">
      <BackLink to="/records" label="Records" />
      <PageHeader
        context={`Property · ${p.code}`}
        title={p.name}
        description={`${p.type} · ${p.city}, ${p.state} · ${p.ownerLlc}`}
        actions={<AskButton question={`What's going on at ${p.name} (${p.code})? Occupancy, rent, debt and anything I should worry about.`} />}
      >
        <div className="flex flex-wrap gap-2">
          <Pill>As of {date(data.asOf)}</Pill>
          {p.assetManager ? <Pill>Asset manager · {p.assetManager}</Pill> : null}
          {p.propertyManager ? <Pill>Property manager · {p.propertyManager}</Pill> : null}
          {stale.map((i) => (
            <Tone key={i.feed} tone={i.kind === "missing" ? "risk" : "watch"} title={i.text}>
              {i.feed === "rent_roll" ? `Rent roll stale · ${i.latest ?? "none"}` : `No ${data.asOf.slice(0, 7)} close`}
            </Tone>
          ))}
        </div>
      </PageHeader>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Occupancy" accent value={pctText(p.occupancy?.pct)} note={p.occupancy ? <>{sf(p.occupancy.leasedSf)} of {sf(p.rsf)} · rent roll {date(p.occupancy.month)}</> : "No rent roll"} />
        <Kpi label="Annual base rent" value={money(p.annualBaseRent?.value)} note="In place, monthly × 12" />
        <Kpi label="Receivables" value={money(data.receivables.total)} note={Number(data.receivables.d91_plus) > 0 ? <span className="text-[var(--status-error)]">{money(data.receivables.d91_plus)} over 90 days</span> : "Nothing over 90 days"} />
        <Kpi label="Loan balance" value={data.loans[0] ? money(data.loans[0].balance) : "Unlevered"} note={data.loans[0] ? `${data.loans[0].id}${data.loans[0].collateral.length > 1 ? ` · pool of ${data.loans[0].collateral.length} properties` : ""}` : "No loan in the Loan Master"} />
      </div>

      <PageSection title="Occupancy, last 12 months" titleId="occ-h" description={gaps.length ? `No rent roll for ${gaps.join(", ")}: shown as a gap, not zero.` : "Leased SF ÷ rentable SF, from each monthly rent roll."} actions={<Tone tone={occupancyTone(p.occupancy?.pct)}>{pctText(p.occupancy?.pct)} now</Tone>}>
        <div className="vr-stagecard">
          <TrendVisual
            v={{
              type: "trend",
              id: "occ",
              title: `${p.name} occupancy`,
              unit: "pct",
              series: [{ label: "Occupancy", points: series.map((s) => ({ period: s.month, value: s.pct! })) }],
              ...(gaps.length ? { annotations: [{ period: series.at(-1)!.month, text: `Latest roll ${series.at(-1)!.month}` }] } : {}),
            }}
          />
        </div>
      </PageSection>

      <PageSection title={`Rent roll${data.rentRollMonth ? ` · ${date(data.rentRollMonth)}` : ""}`} titleId="rr-h" description={`${data.rentRoll.length} units from the accounting rent roll.`}>
        <DataTable label="Rent roll" columns={rrColumns} rows={data.rentRoll} rowKey={(r) => `${r.unit}-${r.leaseId ?? ""}`} rowLabel={(r) => `Open tenant ${r.tenantName ?? ""}`} initialSort={{ key: "rent", dir: "desc" }} onRowClick={(r) => (r.tenantId ? navigate(`/records/tenants/${r.tenantId}`) : undefined)} />
      </PageSection>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <PageSection title="Loan" titleId="loan-h" description="Balance per the balance sheet; maturity per the executed agreement.">
          {data.loans.length ? (
            data.loans.map((l) => (
              <Link key={l.id} to={`/records/loans/${l.id}`} className="grid gap-3 rounded-[var(--radius-panel)] bg-[var(--surface-muted)] p-4 hover:bg-[var(--glass-hover)]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">
                    {l.id} · {l.lender}
                  </span>
                  {l.maturityConflict ? <Tone tone="risk">Maturity conflict</Tone> : l.conflictCount ? <Tone tone="watch">{l.conflictCount} to check</Tone> : <Tone tone="good">Sources agree</Tone>}
                </div>
                <DescriptionList columns={3}>
                  <DescriptionItem label="Balance" className="bg-[var(--surface)]">{money(l.balance)}</DescriptionItem>
                  <DescriptionItem label="Maturity" hint={l.maturityWhy} className="bg-[var(--surface)]">{date(l.maturity)}</DescriptionItem>
                  <DescriptionItem label="Rate" className="bg-[var(--surface)]">{l.rate ?? "—"}</DescriptionItem>
                </DescriptionList>
              </Link>
            ))
          ) : (
            <p className="m-0 text-sm text-muted-foreground">No loan in the Loan Master is secured by this property.</p>
          )}
        </PageSection>
        <PageSection title="Documents" titleId="docs-h" description={`${data.documents.length} documents in the library mention ${p.code}.`}>
          <DataTable label="Documents" columns={docColumns.filter((c) => c.key !== "rel")} rows={data.documents} rowKey={(d) => d.id} rowLabel={(d) => `Open ${d.title}`} onRowClick={(d) => navigate(`/records/documents/${encodeURIComponent(d.id)}`)} />
        </PageSection>
      </div>
      {data.loans.length > 1 ? <DataTable label="Loans" columns={loanColumns} rows={data.loans} rowKey={(l) => l.id} /> : null}
    </Page>
  );
}

function useApiDetail(code: string) {
  return useApi<PropertyDetailResponse>(`/api/records/properties/${encodeURIComponent(code)}`);
}
