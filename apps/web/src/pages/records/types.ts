/** Shapes of the records & sources API (apps/server/src/routes/records.ts). Money is a decimal string. */
import type { EvidenceRef, Issue, SourceSystem, Tone } from "@vera/investigation";

export type { EvidenceRef, Issue, SourceSystem, Tone };

export interface Freshness {
  rentRollMonth: string | null;
  glMonth: string | null;
  issues: { kind: "stale" | "missing"; severity: Issue["severity"]; feed: string; latest: string | null; text: string }[];
}

export interface PropertyRow {
  code: string;
  name: string;
  city: string;
  state: string;
  type: string;
  rsf: string;
  ownerLlc: string;
  occupancy: { pct: string; leasedSf: string; rsf: string; month: string; evidenceIds: string[] } | null;
  annualBaseRent: { value: string; month: string; evidenceIds: string[] } | null;
  loanIds: string[];
  assetManager: string | null;
  propertyManager: string | null;
  freshness: Freshness;
  evidenceIds: string[];
}

export interface DocSummary {
  id: string;
  title: string;
  docType: string;
  executed: boolean;
  status: "executed" | "draft";
  signedDate: string | null;
  modified: string;
  parties: string[];
  related: string[];
  file: string;
  sharepointPath: string;
  sectionCount: number;
}

export interface LoanSummary {
  id: string;
  lender: string;
  collateral: string[];
  balance: string | null;
  balanceAsOf: string | null;
  classification: string | null;
  rate: string | null;
  rateSource: "documents" | "tracker";
  maturity: string | null;
  maturitySource: SourceSystem | null;
  maturityWhy: string;
  trackerMaturity: string | null;
  accountingMaturity: string | null;
  maturityConflict: boolean;
  daysToMaturity: number | null;
  minDscr: string | null;
  executedAgreement: boolean;
  extensionStatus: string | null;
  conflictCount: number;
  issues: Issue[];
  evidenceIds: string[];
}

export interface RentRollRow {
  unit: string;
  leaseId: string | null;
  tenantId: string | null;
  tenantName: string | null;
  status: string;
  areaSf: string;
  monthlyBaseRent: string | null;
  annualRentPsf: string | null;
  monthlyRecoveries: string | null;
  leaseFrom: string | null;
  leaseTo: string | null;
  evidenceId: string;
}

export interface PropertyDetailResponse {
  asOf: string;
  variant: string;
  property: PropertyRow;
  rentRollMonth: string | null;
  rentRoll: RentRollRow[];
  occupancySeries: { month: string; pct: string | null; leasedSf: string | null; evidenceIds: string[] }[];
  loans: LoanSummary[];
  documents: DocSummary[];
  receivables: { total: string; d91_plus: string; evidenceIds: string[] };
  evidence: EvidenceRef[];
}

export interface TenantRow {
  id: string;
  legalName: string;
  dba: string | null;
  properties: string[];
  activeLeases: number;
  leaseCount: number;
  leasedSf: string;
  annualBaseRent: string;
  arTotal: string;
  arOverdue: string;
  ar91Plus: string;
  watch: { status: string; group: string; evidenceId: string } | null;
  evidenceIds: string[];
}

export interface LeaseRow {
  leaseId: string;
  property: string;
  tenantId: string;
  tenantName: string | null;
  suite: string;
  areaSf: string;
  start: string;
  end: string;
  leaseType: string;
  status: string;
  moveOut: string | null;
  monthlyBaseRent: string | null;
  annualBaseRent: string | null;
  rentRollMonth: string | null;
  daysToExpiry: number | null;
  evidenceIds: string[];
}

export interface TenantDetailResponse {
  asOf: string;
  variant: string;
  tenant: TenantRow;
  leases: LeaseRow[];
  receivables: {
    asOf: string | null;
    rows: { property: string; current: string; d31_60: string; d61_90: string; d91_plus: string; total: string; evidenceId: string }[];
    current: string;
    d31_60: string;
    d61_90: string;
    d91_plus: string;
    overdue: string;
    total: string;
  };
  family: { parent: string | null; members: { id: string; name: string }[]; links: { tenantId: string; parent: string; system: "tracker" | "documents"; how: string; evidenceId: string }[] };
  watchlist: { status: string; owner: string; note: string; nextStep: string; updatedAt: string; evidenceId: string }[];
  documents: DocSummary[];
  evidence: EvidenceRef[];
}

export interface LoanTerm {
  field: string;
  value: string | null;
  system: SourceSystem | null;
  basis: string;
  evidenceIds: string[];
  conflict: boolean;
}

export interface LoanDetailResponse {
  asOf: string;
  variant: string;
  loan: LoanSummary;
  terms: LoanTerm[];
  compare: { columns: SourceSystem[]; rows: { label: string; cells: (string | null)[]; agree: boolean; evidenceIds: string[] }[] };
  dscr: { value: string | null; min: string | null; period: string; breach: boolean; missing: { property: string; months: string[] }[] };
  timeline: { date: string; label: string; kind: string; tone: Tone; evidenceIds: string[] }[];
  documents: DocSummary[];
  issues: Issue[];
  evidence: EvidenceRef[];
}

export interface DocumentDetailResponse {
  asOf: string;
  variant: string;
  document: DocSummary & {
    frontMatter: Record<string, unknown>;
    body: string;
    sections: { ref: string; text: string; line: number; evidenceId: string }[];
  };
  evidence: EvidenceRef[];
}

export interface SourceFile {
  file: string;
  recordType: string;
  title?: string;
  period: string | null;
  rows: number;
  manifestRows?: number | null;
  exportedAt?: string;
  updatedAt?: string;
  executed?: boolean;
  docId?: string;
}

export interface SourceGap {
  kind: "stale" | "missing" | "unverified";
  severity: Issue["severity"];
  subject: string;
  text: string;
  /** The items a grouped gap covers (e.g. the loan ids), shown under the text. */
  detail?: string;
}

export interface SourceSystemHealth {
  system: SourceSystem;
  label: string;
  files: SourceFile[];
  fileCount: number;
  rows: number;
  asOf: string | null;
  exportedAt: string | null;
  latest?: { rentRoll: string | null; gl: string | null };
  coverage?: { property: string; name: string; rentRollMonth: string | null; glMonth: string | null; current: boolean }[];
  executed?: number;
  drafts?: number;
  gaps: SourceGap[];
  health: "good" | "watch" | "risk";
}

export interface SourcesResponse {
  variant: string;
  asOf: string;
  company: string;
  synthetic: boolean;
  generatedBy: string | null;
  loadedAt: string;
  systems: SourceSystemHealth[];
}
