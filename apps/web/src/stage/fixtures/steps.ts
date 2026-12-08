/** MOCK step sequences, for stage development only. Mirrors what the server streams. */
import type { InvestigationStep, SourceSystem } from "@vera/investigation";

type Script = { label: string; system?: SourceSystem; fail?: boolean }[];

export const MOCK_SCRIPTS: Record<string, Script> = {
  "mock-inv-dallas-001": [
    { label: "Understanding the question: Commerce Row Tower, Dallas" },
    { label: "Reading the Dallas rent roll: 14 leases", system: "accounting" },
    { label: "Reading the loan file for LN-DAL01", system: "accounting" },
    { label: "Checking open TI and leasing commitments", system: "tracker" },
    { label: "Reading the loan guaranty and tenant guaranties", system: "documents" },
    { label: "Tracing who else Larkfield is tied to", system: "documents" },
    { label: "Adding it up without double counting" },
  ],
  "mock-inv-ar-002": [
    { label: "Understanding the question: all properties, Nov 30 aging" },
    { label: "Reading receivables aging for 9 properties", system: "accounting" },
    { label: "Reading six months of aging history", system: "accounting" },
    { label: "Checking collections notes", system: "tracker" },
    { label: "Totalling buckets and ranking tenants" },
  ],
  "mock-inv-xsys-003": [
    { label: "Understanding the question: Ostrander Health, suite 1400" },
    { label: "Reading Ostrander's lease in the rent roll", system: "accounting" },
    { label: "Reading the leasing board item", system: "tracker" },
    { label: "Opening the lease folder", system: "documents" },
    { label: "Looking for a signed amendment in e-signature archive", system: "documents", fail: true },
    { label: "Comparing all three sources field by field" },
  ],
};

/** Every state change the stream would deliver, in order: each step goes running, then done/failed. */
export function mockStepEvents(investigationId: string): InvestigationStep[] {
  const script = MOCK_SCRIPTS[investigationId] ?? [];
  return script.flatMap((s, i) => {
    const base = { investigationId, seq: i + 1, label: s.label, ...(s.system ? { system: s.system } : {}) };
    return [
      { ...base, state: "running" as const },
      { ...base, state: s.fail ? ("failed" as const) : ("done" as const) },
    ];
  });
}
