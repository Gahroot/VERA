/**
 * Placeholder tool: what VERA can look at. No business figures, so it is safe
 * before the investigation tools exist.
 */
import { SOURCE_LABEL, type InvestigationResult, type SourceSystem } from "@vera/investigation";
import type { VeraTool } from "./registry.js";

const SYSTEMS: SourceSystem[] = ["accounting", "tracker", "documents"];

export const describeCapabilities: VeraTool = {
  name: "describe_capabilities",
  description:
    "Describe what VERA can do and which source systems she reads. Call when asked what you can do, who you are, or what data you can see.",
  parameters: {
    type: "object",
    properties: {
      question: { type: "string", description: "The executive's question, in their words." },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const started = Date.now();
    const question = typeof args.question === "string" && args.question ? args.question : "What can you do?";
    ctx.emitStep("Checking which source systems are connected");
    const asOf = new Date().toISOString().slice(0, 10);
    const result: InvestigationResult = {
      investigationId: ctx.investigationId,
      tool: "describe_capabilities",
      interpreted: { question, entities: [], period: "n/a", asOf },
      headline: "VERA reads the company's accounting, project tracker and document library",
      spoken:
        "I read the company's accounting, project tracker and document library, and show the receipts for every figure. The investigation tools aren't connected yet, so I can't answer business questions in this build.",
      claims: [
        {
          id: "c1",
          kind: "fact",
          text: "VERA reads three source systems: accounting, project tracker and document library.",
          value: String(SYSTEMS.length),
          unit: "count",
          evidenceIds: [],
        },
        {
          id: "c2",
          kind: "fact",
          text: "Software computes every figure; VERA only narrates results with their evidence.",
          evidenceIds: [],
        },
      ],
      calcs: [],
      evidence: [],
      issues: [
        {
          id: "i1",
          kind: "missing",
          severity: "info",
          text: "Investigation tools are not connected in this build.",
          evidenceIds: [],
        },
      ],
      visuals: [
        {
          type: "table",
          id: "v1",
          title: "Source systems",
          columns: [
            { key: "system", label: "System" },
            { key: "detail", label: "Detail" },
          ],
          rows: SYSTEMS.map((system) => ({ system, detail: SOURCE_LABEL[system] })),
        },
      ],
      followUps: ["What does the company's portfolio look like?", "Which leases expire next year?"],
      coverage: { state: "complete", note: "Capabilities only; no business data was read." },
      elapsedMs: 0,
    };
    result.elapsedMs = Date.now() - started;
    return result;
  },
};
