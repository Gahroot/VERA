/** Shapes returned by the server's /api/dashboard and /api/review (apps/server/src/routes/dashboard.ts). */
import type { Claim, EvidenceRef, InvestigationResult, Issue, Tone } from "@vera/investigation";

export type DashboardTab = "overview" | "leasing" | "receivables" | "debt" | "expenses";
export interface DashboardFilters { property?: string; assetManager?: string; type?: string }
export interface DashboardSection { investigationId: string; tool: string; label: string; args: Record<string, unknown>; property?: { code: string; name: string } }
export interface DashboardKpi { label: string; value: string; unit: Claim["unit"]; tone?: Tone; claimId?: string; investigationId: string; source: string }
export interface DashboardResponse {
  tab: DashboardTab;
  filters: DashboardFilters;
  variant: string;
  asOf: string;
  company: string;
  propertyCodes: string[] | null;
  options: { properties: { code: string; name: string }[]; assetManagers: string[]; types: string[] };
  results: InvestigationResult[];
  sections: DashboardSection[];
  kpis: DashboardKpi[];
  notes: string[];
  elapsedMs: number;
}

export interface RelatedEntity { kind: "property" | "tenant" | "loan" | "lease" | "document"; id: string; label: string; href: string }
export interface ReviewItem {
  id: string;
  severity: Issue["severity"];
  kind: Issue["kind"];
  text: string;
  area: string;
  tool: string;
  investigationId: string;
  issueId: string;
  evidenceIds: string[];
  evidence: EvidenceRef[];
  claims: Claim[];
  related: RelatedEntity[];
  suggestedQuestion: string;
}
export interface ReviewResponse {
  variant: string;
  asOf: string;
  company: string;
  counts: { total: number; material: number; watch: number; info: number };
  areas: { key: string; label: string; tool: string }[];
  items: ReviewItem[];
  investigation: InvestigationResult;
}
