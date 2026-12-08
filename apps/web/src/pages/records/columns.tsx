/** Column sets shared by the Records lists and the detail pages. */
import { type Column, date, docType, money, sf, Tone } from "./_ui";
import type { DocSummary, LeaseRow, LoanSummary } from "./types";

export function leaseColumns(): Column<LeaseRow>[] {
  return [
    {
      key: "lease",
      label: "Lease",
      primary: true,
      sort: (l) => l.leaseId,
      render: (l) => (
        <span className="grid min-w-0">
          <span className="truncate font-medium">{l.tenantName ?? l.tenantId}</span>
          <span className="text-xs text-muted-foreground">
            {l.leaseId} · {l.suite}
          </span>
        </span>
      ),
    },
    { key: "property", label: "Property", sort: (l) => l.property, render: (l) => l.property },
    { key: "type", label: "Type", sort: (l) => l.leaseType, render: (l) => l.leaseType, hideOnCard: true },
    { key: "sf", label: "SF", align: "right", sort: (l) => Number(l.areaSf), render: (l) => sf(l.areaSf) },
    { key: "rent", label: "Monthly base rent", align: "right", sort: (l) => (l.monthlyBaseRent ? Number(l.monthlyBaseRent) : null), render: (l) => (l.monthlyBaseRent ? money(l.monthlyBaseRent) : <span className="text-muted-foreground">Not on rent roll</span>) },
    { key: "start", label: "Start", sort: (l) => l.start, render: (l) => date(l.start), hideOnCard: true },
    { key: "end", label: "Expires", sort: (l) => l.end, render: (l) => date(l.end) },
    {
      key: "days",
      label: "Status",
      sort: (l) => l.daysToExpiry,
      render: (l) =>
        l.daysToExpiry === null ? (
          <Tone tone="neutral">{l.status}{l.moveOut ? ` · out ${date(l.moveOut)}` : ""}</Tone>
        ) : l.daysToExpiry < 0 ? (
          <Tone tone="risk">Expired</Tone>
        ) : l.daysToExpiry <= 180 ? (
          <Tone tone="risk">{l.daysToExpiry} days left</Tone>
        ) : l.daysToExpiry <= 365 ? (
          <Tone tone="watch">{l.daysToExpiry} days left</Tone>
        ) : (
          <Tone tone="good">{l.status}</Tone>
        ),
    },
  ];
}

export const loanColumns: Column<LoanSummary>[] = [
  {
    key: "id",
    label: "Loan",
    primary: true,
    sort: (l) => l.id,
    render: (l) => (
      <span className="grid min-w-0">
        <span className="font-medium">{l.id}</span>
        <span className="truncate text-xs text-muted-foreground">{l.lender}</span>
      </span>
    ),
  },
  { key: "coll", label: "Collateral", sort: (l) => l.collateral.join(","), render: (l) => l.collateral.join(", ") },
  { key: "bal", label: "Balance", align: "right", sort: (l) => (l.balance ? Number(l.balance) : null), render: (l) => money(l.balance) },
  { key: "rate", label: "Rate", sort: (l) => l.rate, render: (l) => l.rate ?? "—" },
  {
    key: "mat",
    label: "Maturity",
    sort: (l) => l.maturity,
    render: (l) => (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        {date(l.maturity)}
        {l.daysToMaturity !== null && l.daysToMaturity <= 365 ? <Tone tone="risk">{l.daysToMaturity} days</Tone> : null}
      </span>
    ),
  },
  { key: "dscr", label: "Min DSCR", align: "right", sort: (l) => (l.minDscr ? Number(l.minDscr) : null), render: (l) => (l.minDscr ? `${l.minDscr}×` : "—"), hideOnCard: true },
  {
    key: "flags",
    label: "Sources",
    sort: (l) => l.conflictCount,
    render: (l) => (l.maturityConflict ? <Tone tone="risk">Maturity conflict</Tone> : l.conflictCount ? <Tone tone="watch">{l.conflictCount} to check</Tone> : <Tone tone="good">Agree</Tone>),
  },
];

export const docColumns: Column<DocSummary>[] = [
  {
    key: "title",
    label: "Document",
    primary: true,
    sort: (d) => d.title,
    render: (d) => (
      <span className="grid min-w-[16rem] max-w-[34rem] whitespace-normal">
        <span className="font-medium text-pretty">{d.title}</span>
        <span className="text-xs text-muted-foreground">
          {d.id} · {d.sectionCount} clauses
        </span>
      </span>
    ),
  },
  { key: "type", label: "Type", sort: (d) => d.docType, render: (d) => docType(d.docType) },
  { key: "status", label: "Status", sort: (d) => d.status, render: (d) => (d.executed ? <Tone tone="good">Executed</Tone> : <Tone tone="risk">Draft · unsigned</Tone>) },
  { key: "date", label: "Signed / modified", sort: (d) => d.signedDate ?? d.modified, render: (d) => (d.signedDate ? `Signed ${date(d.signedDate)}` : `Modified ${date(d.modified)}`) },
  { key: "rel", label: "Related", sort: (d) => d.related.join(","), render: (d) => <span className="inline-block max-w-[14rem] whitespace-normal">{d.related.join(", ") || "—"}</span>, hideOnCard: true },
];

