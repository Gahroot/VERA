/**
 * MOCK, for stage development only. Fictional company "Halvorsen Pike Realty
 * Partners"; every name and figure here is invented and hand-checked to add up.
 */
import type { InvestigationResult } from "@vera/investigation";

const AR = "accounting/ar_aging_2026-11.csv";

export const receivables: InvestigationResult = {
  investigationId: "mock-inv-ar-002",
  tool: "receivables_aging",
  interpreted: {
    question: "Who owes us money, and what is more than 90 days overdue?",
    entities: [{ id: "PORT", label: "All 9 properties", kind: "portfolio" }],
    period: "Aging at Nov 30, 2026",
    asOf: "2026-11-30",
  },
  headline: "Tenants owe $2.18M. $611K is more than 90 days late, and over a third of that is one tenant.",
  spoken: "Tenants owe us 2.18 million dollars. 611 thousand is more than 90 days overdue, and Ostrander Health alone is 215 thousand of it.",
  claims: [
    { id: "c-open", kind: "computed", text: "Total open tenant receivables across the portfolio.", value: "2184330.17", unit: "USD", evidenceIds: ["ev-aging"], calcId: "k-open" },
    { id: "c-91", kind: "computed", text: "Receivables more than 90 days past due.", value: "611402.88", unit: "USD", evidenceIds: ["ev-aging"], calcId: "k-91" },
    { id: "c-91pct", kind: "computed", text: "Share of open receivables more than 90 days past due.", value: "28.0", unit: "pct", evidenceIds: ["ev-aging"], calcId: "k-91pct" },
    { id: "c-tenants", kind: "computed", text: "Tenants with a balance more than 90 days past due.", value: "6", unit: "count", evidenceIds: ["ev-aging"] },
    { id: "c-b0", kind: "fact", text: "Current to 30 days.", value: "1012640.21", unit: "USD", evidenceIds: ["ev-aging"] },
    { id: "c-b31", kind: "fact", text: "31 to 60 days.", value: "341905.44", unit: "USD", evidenceIds: ["ev-aging"] },
    { id: "c-b61", kind: "fact", text: "61 to 90 days.", value: "218381.64", unit: "USD", evidenceIds: ["ev-aging"] },
    { id: "c-ost", kind: "fact", text: "Ostrander Health balance more than 90 days past due.", value: "214880.00", unit: "USD", evidenceIds: ["ev-ost"] },
    { id: "c-calder", kind: "fact", text: "Calder Fitness balance more than 90 days past due.", value: "141226.50", unit: "USD", evidenceIds: ["ev-calder"] },
    { id: "c-writeoff", kind: "estimate", text: "Expected write-off if 60% of the 90+ day balance is recovered.", value: "244561.15", unit: "USD", evidenceIds: ["ev-aging"] },
  ],
  calcs: [
    {
      id: "k-open",
      label: "Total open receivables",
      formula: "sum(open balance) over all aging buckets",
      definition: "Billed and unpaid tenant charges, net of unapplied cash.",
      period: "Aging at Nov 30, 2026",
      inputs: [
        { label: "Current to 30 days", value: "1012640.21", unit: "USD", evidenceIds: ["ev-aging"] },
        { label: "31 to 60 days", value: "341905.44", unit: "USD", evidenceIds: ["ev-aging"] },
        { label: "61 to 90 days", value: "218381.64", unit: "USD", evidenceIds: ["ev-aging"] },
        { label: "More than 90 days", value: "611402.88", unit: "USD", evidenceIds: ["ev-aging"] },
      ],
      result: "2184330.17",
      unit: "USD",
      excluded: [
        { label: "Unapplied tenant prepayments", value: "38210.00", reason: "Already netted inside each tenant's balance by the accounting system." },
        { label: "Disputed CAM reconciliation, Bramwell Legal", value: "22400.00", reason: "Not yet billed, so not a receivable." },
      ],
    },
    {
      id: "k-91",
      label: "More than 90 days past due",
      formula: "sum(open AR buckets ≥ 91 days)",
      definition: "Open balance whose invoice due date is 91 or more days before the aging date.",
      period: "Aging at Nov 30, 2026",
      inputs: [
        { label: "Ostrander Health", value: "214880.00", unit: "USD", evidenceIds: ["ev-ost"] },
        { label: "Calder Fitness", value: "141226.50", unit: "USD", evidenceIds: ["ev-calder"] },
        { label: "Meriden Dental", value: "96410.12", unit: "USD", evidenceIds: ["ev-aging"] },
        { label: "Quillon Logistics", value: "78915.26", unit: "USD", evidenceIds: ["ev-aging"] },
        { label: "Tamsin Café Group", value: "47330.00", unit: "USD", evidenceIds: ["ev-aging"] },
        { label: "Vellum Print Co.", value: "32641.00", unit: "USD", evidenceIds: ["ev-aging"] },
      ],
      result: "611402.88",
      unit: "USD",
      excluded: [{ label: "Security deposits held", value: "118000.00", reason: "Could offset these balances but have not been applied. Shown separately, not netted." }],
    },
    {
      id: "k-91pct",
      label: "Share more than 90 days",
      formula: "AR_91_plus / AR_total",
      definition: "Percentage of open receivables in the 91+ day bucket.",
      period: "Aging at Nov 30, 2026",
      inputs: [
        { label: "More than 90 days", value: "611402.88", unit: "USD", evidenceIds: ["ev-aging"] },
        { label: "Total open", value: "2184330.17", unit: "USD", evidenceIds: ["ev-aging"] },
      ],
      result: "28.0",
      unit: "pct",
      excluded: [],
    },
  ],
  evidence: [
    { id: "ev-aging", system: "accounting", recordType: "ar_aging", file: AR, locator: "portfolio summary rows 1–9", excerpt: "PORTFOLIO | 0-30 1,012,640.21 | 31-60 341,905.44 | 61-90 218,381.64 | 91+ 611,402.88 | total 2,184,330.17", asOf: "2026-11-30", title: "AR aging: portfolio summary" },
    { id: "ev-ost", system: "accounting", recordType: "ar_aging", file: AR, locator: "row 31 (tenant T-0217 Ostrander Health)", excerpt: "T-0217 | Ostrander Health PLLC | P-DAL01 | 91+ 214,880.00 | last payment 2026-07-03", asOf: "2026-11-30", title: "AR aging: Ostrander Health" },
    { id: "ev-calder", system: "accounting", recordType: "ar_aging", file: AR, locator: "row 44 (tenant T-0388 Calder Fitness)", excerpt: "T-0388 | Calder Fitness Inc. | P-AUS02 | 91+ 141,226.50 | payment plan: none", asOf: "2026-11-30", title: "AR aging: Calder Fitness" },
    { id: "ev-calder-trk", system: "tracker", recordType: "collections_board", file: "tracker/collections_board.json", locator: "item 2291", excerpt: "2291 Calder Fitness · status: Payment plan agreed (6 mo.) · owner: J. Marlow · updated 2026-11-12", asOf: "2026-11-12", title: "Project tracker: collections, Calder Fitness" },
  ],
  issues: [
    { id: "i-calder", kind: "conflict", severity: "watch", text: "The tracker says Calder Fitness agreed a 6-month payment plan; Accounting shows no plan on the account.", evidenceIds: ["ev-calder", "ev-calder-trk"], claimIds: ["c-calder"] },
  ],
  visuals: [
    {
      type: "kpis",
      id: "v-kpi",
      title: "Receivables",
      tiles: [
        { label: "Total owed to us", value: "2184330.17", unit: "USD", claimId: "c-open" },
        { label: "More than 90 days", value: "611402.88", unit: "USD", tone: "risk", claimId: "c-91" },
        { label: "Share over 90 days", value: "28.0", unit: "pct", tone: "watch", claimId: "c-91pct" },
        { label: "Tenants over 90 days", value: "6", unit: "count", claimId: "c-tenants" },
      ],
    },
    {
      type: "bars",
      id: "v-aging",
      title: "How late the money is",
      unit: "USD",
      bars: [
        { label: "Current to 30 days", value: "1012640.21", tone: "good", claimId: "c-b0" },
        { label: "31 to 60 days", value: "341905.44", tone: "neutral", claimId: "c-b31" },
        { label: "61 to 90 days", value: "218381.64", tone: "watch", claimId: "c-b61" },
        { label: "More than 90 days", value: "611402.88", tone: "risk", claimId: "c-91" },
      ],
    },
    {
      type: "trend",
      id: "v-trend",
      title: "The 90+ day balance has doubled since June",
      unit: "USD",
      series: [
        {
          label: "More than 90 days",
          points: [
            { period: "2026-06", value: "298120.40" },
            { period: "2026-07", value: "331905.12" },
            { period: "2026-08", value: "402766.80" },
            { period: "2026-09", value: "455012.33" },
            { period: "2026-10", value: "548230.71" },
            { period: "2026-11", value: "611402.88", claimId: "c-91" },
          ],
        },
      ],
      annotations: [{ period: "2026-08", text: "Ostrander stops paying" }],
    },
    {
      type: "heatmap",
      id: "v-heat",
      title: "Where the late money sits",
      unit: "USD",
      rows: ["Commerce Row Tower, Dallas", "Lamar Commons, Austin", "Bayou Yard, Houston", "Market Hall, San Antonio", "5 other properties"],
      columns: ["0–30 days", "31–60", "61–90", "90+"],
      cells: [
        ["268410.20", "81950.35", "22000.00", "214880.00"],
        ["188220.40", "94310.09", "71120.30", "237636.62"],
        ["212905.66", "61003.20", "58940.00", "111556.26"],
        ["96340.00", "38122.80", "29711.34", "47330.00"],
        ["246763.95", "66519.00", "36610.00", null],
      ],
      tones: [
        ["good", "neutral", "watch", "risk"],
        ["good", "neutral", "watch", "risk"],
        ["good", "neutral", "watch", "risk"],
        ["good", "neutral", "watch", "risk"],
        ["good", "neutral", "watch", null],
      ],
    },
    {
      type: "explainer",
      id: "v-exp",
      title: "How 28% of receivables came to be over 90 days",
      steps: [
        { label: "All open receivables", value: "2184330.17", unit: "USD", op: "start", claimId: "c-open" },
        { label: "Less: due within 90 days", value: "1572927.29", unit: "USD", op: "subtract", note: "0–30, 31–60 and 61–90 day buckets", evidenceIds: ["ev-aging"] },
        { label: "More than 90 days", value: "611402.88", unit: "USD", op: "result", claimId: "c-91" },
        { label: "Out of all open receivables", value: "2184330.17", unit: "USD", op: "divide", claimId: "c-open" },
        { label: "Share over 90 days", value: "28.0", unit: "pct", op: "result", claimId: "c-91pct" },
        { label: "Security deposits held", value: "118000.00", unit: "USD", op: "note", note: "Not applied to balances yet, so not netted." },
      ],
    },
    {
      type: "table",
      id: "v-table",
      title: "The six tenants more than 90 days late",
      columns: [
        { key: "tenant", label: "Tenant" },
        { key: "property", label: "Property" },
        { key: "over90", label: "Over 90 days", unit: "USD" },
        { key: "lastPaid", label: "Last payment", unit: "date" },
      ],
      rows: [
        { tenant: "Ostrander Health", property: "Commerce Row Tower, Dallas", over90: "214880.00", lastPaid: "2026-07-03" },
        { tenant: "Calder Fitness", property: "Lamar Commons, Austin", over90: "141226.50", lastPaid: "2026-06-18" },
        { tenant: "Meriden Dental", property: "Lamar Commons, Austin", over90: "96410.12", lastPaid: "2026-08-01" },
        { tenant: "Quillon Logistics", property: "Bayou Yard, Houston", over90: "78915.26", lastPaid: "2026-08-12" },
        { tenant: "Tamsin Café Group", property: "Market Hall, San Antonio", over90: "47330.00", lastPaid: null },
        { tenant: "Vellum Print Co.", property: "Bayou Yard, Houston", over90: "32641.00", lastPaid: "2026-08-20" },
      ],
    },
    {
      type: "scenario",
      id: "v-scn",
      title: "What if we only recover part of it?",
      scenarioTool: "receivables_recovery_scenario",
      baseArgs: { asOf: "2026-11-30", bucket: "91+" },
      assumptions: [
        { key: "recoveryPct", label: "Share of 90+ day balance recovered", value: "60", unit: "pct", min: "0", max: "100", step: "5" },
        { key: "applyDeposits", label: "Security deposits applied", value: "0", unit: "USD", min: "0", max: "118000", step: "1000" },
      ],
      outputs: [
        { label: "Expected write-off", value: "244561.15", unit: "USD", tone: "risk", claimId: "c-writeoff" },
        { label: "Expected recovery", value: "366841.73", unit: "USD", tone: "good" },
      ],
    },
  ],
  followUps: ["Why did Ostrander stop paying?", "Does Calder really have a payment plan?", "What's our exposure on the Dallas property?"],
  coverage: { state: "complete", note: "All nine properties' aging reports were present for Nov 30, 2026." },
  elapsedMs: 2410,
};
