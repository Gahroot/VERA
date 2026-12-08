import type { SourceSystem } from "@vera/investigation";

export const MOCK_SOURCE_NAME: Record<SourceSystem, string> = {
  documents: "SharePoint-style document",
  tracker: "Monday.com-style board item",
  accounting: "Yardi-style accounting record",
};

export function sourcePreviewUrl(investigationId: string, evidenceId: string): string {
  return `/demo-source?${new URLSearchParams({ run: investigationId, evidence: evidenceId })}`;
}
