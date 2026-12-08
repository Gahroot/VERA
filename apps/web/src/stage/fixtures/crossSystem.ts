/**
 * MOCK, for stage development only. Fictional company "Halvorsen Pike Realty
 * Partners"; every name and figure here is invented and hand-checked to add up.
 */
import type { InvestigationResult } from "@vera/investigation";

export const crossSystem: InvestigationResult = {
  investigationId: "mock-inv-xsys-003",
  tool: "cross_system_check",
  interpreted: {
    question: "What does accounting say about the Ostrander expansion versus the tracker and the signed documents?",
    entities: [
      { id: "T-0217", label: "Ostrander Health", kind: "tenant" },
      { id: "P-DAL01", label: "Commerce Row Tower, Dallas", kind: "property" },
    ],
    period: "Records at Nov 30, 2026",
    asOf: "2026-11-30",
  },
  headline: "The three systems disagree on Ostrander's expansion, and the amendment they rely on was never signed.",
  spoken:
    "The systems disagree on 5 of 6 terms for Ostrander's expansion. The tracker marks the amendment executed, but the only copy in the document library is an unsigned draft, so the higher rent isn't contractually secured.",
  claims: [
    { id: "c-dis", kind: "computed", text: "Lease terms where Accounting, the tracker and the documents disagree.", value: "5", unit: "count", evidenceIds: ["ev-rr", "ev-trk", "ev-amend"] },
    { id: "c-gap", kind: "computed", text: "Annual base rent difference between the draft amendment and what Accounting bills.", value: "40500.00", unit: "USD", evidenceIds: ["ev-rr", "ev-amend"], calcId: "k-gap" },
    { id: "c-ti", kind: "fact", text: "TI allowance in the draft amendment, not recorded in Accounting.", value: "740000.00", unit: "USD", evidenceIds: ["ev-amend", "ev-trk"] },
    { id: "c-unsigned", kind: "fact", text: "The amendment in the document library has blank tenant and landlord signature blocks.", evidenceIds: ["ev-sig"] },
    { id: "c-rec", kind: "recommendation", text: "Confirm with leasing whether a signed amendment exists before funding TI or billing the new rent.", evidenceIds: ["ev-trk", "ev-sig"] },
  ],
  calcs: [
    {
      id: "k-gap",
      label: "Annual rent gap",
      formula: "(draft_monthly_rent - billed_monthly_rent) × 12",
      definition: "Difference in monthly base rent for suite 1400, annualised.",
      period: "Rent in effect Nov 2026",
      inputs: [
        { label: "Monthly rent in draft amendment", value: "52125.00", unit: "USD", evidenceIds: ["ev-amend"] },
        { label: "Monthly rent billed by Accounting", value: "48750.00", unit: "USD", evidenceIds: ["ev-rr"] },
      ],
      result: "40500.00",
      unit: "USD",
      excluded: [{ label: "Expense recoveries", reason: "Same in all three sources, so not part of the gap." }],
    },
  ],
  evidence: [
    { id: "ev-rr", system: "accounting", recordType: "rent_roll", file: "accounting/rent_roll_2026-11.csv", locator: "row 9 (lease L-DAL01-009)", excerpt: "L-DAL01-009 | Ostrander Health PLLC | ste 1400 | 12,400 sf | monthly base 48,750.00 | start 2026-09-01 | expires 2031-09-30", asOf: "2026-11-30", title: "Rent roll: Ostrander Health, suite 1400" },
    { id: "ev-trk", system: "tracker", recordType: "leasing_board", file: "tracker/leasing_board.json", locator: "item 1877", excerpt: "1877 Ostrander expansion ste 1400 · 14,800 sf · rent 52,125/mo · TI 740,000 · start 2026-10-01 · status: Amendment executed ✓ · updated 2026-10-23", asOf: "2026-10-23", title: "Project tracker: Ostrander expansion" },
    { id: "ev-amend", system: "documents", recordType: "lease_amendment", file: "documents/leases/L-DAL01-009/first_amendment_DRAFT_v4.docx", locator: "§3.1", excerpt: "3.1 Expansion Premises. Effective October 1, 2026, the Premises shall be expanded to 14,800 rentable square feet and Monthly Base Rent shall increase to Fifty-Two Thousand One Hundred Twenty-Five Dollars ($52,125.00). Landlord shall provide a Tenant Improvement Allowance not to exceed $740,000.00.", asOf: "2026-09-18", title: "First Amendment to Lease, Ostrander Health (draft v4)" },
    { id: "ev-sig", system: "documents", recordType: "lease_amendment", file: "documents/leases/L-DAL01-009/first_amendment_DRAFT_v4.docx", locator: "signature page", excerpt: "TENANT: Ostrander Health PLLC   By: ____________  Date: ________\nLANDLORD: HP Commerce Row LLC   By: ____________  Date: ________", asOf: "2026-09-18", title: "Signature page (blank)" },
  ],
  issues: [
    { id: "i-unsigned", kind: "unverified", severity: "material", text: "The amendment is an unsigned draft. The tracker's 'executed' status has no signed document behind it.", evidenceIds: ["ev-sig", "ev-trk"], claimIds: ["c-unsigned"] },
    { id: "i-rent", kind: "conflict", severity: "material", text: "Accounting bills $48,750/month; the tracker and the draft say $52,125/month.", evidenceIds: ["ev-rr", "ev-trk", "ev-amend"], claimIds: ["c-gap"] },
    { id: "i-stale", kind: "stale", severity: "watch", text: "The tracker item was last updated Oct 23, 2026, 38 days ago.", evidenceIds: ["ev-trk"] },
  ],
  visuals: [
    {
      type: "kpis",
      id: "v-kpi",
      title: "Ostrander expansion",
      tiles: [
        { label: "Terms in conflict", value: "4", unit: "count", tone: "risk", claimId: "c-dis" },
        { label: "Rent gap per year", value: "40500.00", unit: "USD", tone: "watch", claimId: "c-gap" },
        { label: "TI not in Accounting", value: "740000.00", unit: "USD", tone: "watch", claimId: "c-ti" },
      ],
    },
    {
      type: "compare",
      id: "v-cmp",
      title: "Same lease, three versions of the truth",
      columns: ["accounting", "tracker", "documents"],
      rows: [
        { label: "Suite size", cells: ["12,400 sf", "14,800 sf", "14,800 sf"], agree: false, evidenceIds: ["ev-rr", "ev-trk", "ev-amend"] },
        { label: "Monthly base rent", cells: ["$48,750", "$52,125", "$52,125"], agree: false, evidenceIds: ["ev-rr", "ev-trk", "ev-amend"], claimId: "c-gap" },
        { label: "Expansion starts", cells: ["Sep 1, 2026", "Oct 1, 2026", "Oct 1, 2026"], agree: false, evidenceIds: ["ev-rr", "ev-trk", "ev-amend"] },
        { label: "TI allowance", cells: [null, "$740,000", "$740,000"], agree: false, evidenceIds: ["ev-trk", "ev-amend"], claimId: "c-ti" },
        { label: "Signed?", cells: [null, "Executed", "Unsigned draft"], agree: false, evidenceIds: ["ev-trk", "ev-sig"], claimId: "c-unsigned" },
        { label: "Lease expires", cells: ["Sep 30, 2031", "Sep 30, 2031", "Sep 30, 2031"], agree: true, evidenceIds: ["ev-rr", "ev-trk"] },
      ],
    },
    { type: "document", id: "v-doc", title: "The clause everyone is relying on, from an unsigned draft", evidenceId: "ev-amend", highlight: "Monthly Base Rent shall increase to Fifty-Two Thousand One Hundred Twenty-Five Dollars ($52,125.00)" },
    {
      type: "diagram",
      id: "v-diagram",
      title: "Where each system got its version",
      caption: "The tracker copied its terms from an unsigned draft; Accounting never picked up the expansion; no signed copy exists.",
      mermaid: [
        "flowchart LR",
        '  A["Draft amendment v4 · unsigned"]',
        '  T["Project tracker · marked Executed"]',
        '  R["Accounting · bills $48,750 / mo"]',
        '  O["Original lease · 12,400 sf"]',
        '  S["Signed amendment · not found"]',
        "  A -->|terms copied| T",
        "  O -->|still billing| R",
        "  A -. never signed .-> S",
        "  class A,S risk",
        "  class T watch",
        "  class R,O good",
      ].join("\n"),
    },
    {
      type: "timeline",
      id: "v-tl",
      title: "How the records drifted apart",
      events: [
        { date: "2026-09-01", label: "Accounting starts billing suite 1400 at $48,750", evidenceIds: ["ev-rr"] },
        { date: "2026-09-18", label: "Draft v4 of the amendment saved, unsigned", tone: "risk", evidenceIds: ["ev-amend", "ev-sig"] },
        { date: "2026-10-01", label: "Expansion date in the draft", tone: "watch", evidenceIds: ["ev-amend"] },
        { date: "2026-10-23", label: "Tracker marked 'Amendment executed'", tone: "risk", evidenceIds: ["ev-trk"] },
      ],
    },
  ],
  followUps: ["Who marked it executed?", "Are other amendments unsigned?", "What's our exposure on the Dallas property?"],
  coverage: { state: "partial", note: "No signed copy of the amendment was found in the document library. VERA searched the lease folder and the e-signature archive." },
  elapsedMs: 4120,
};
