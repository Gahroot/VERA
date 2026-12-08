/**
 * VERA's tool registry: every tool the voice model may call, with its JSON
 * schema for the realtime session and the code that runs it. Tools return an
 * `InvestigationResult`; software computes every figure in it.
 */
import type { InvestigationResult, ReportDraft, SourceSystem } from "@vera/investigation";
import type { RealtimeTool } from "../voice/session.js";
import { portfolioBriefing } from "./briefing/portfolioBriefing.js";
import { portfolioRisks } from "./briefing/portfolioRisks.js";
import { debtTools } from "./debt/index.js";
import { describeCapabilities } from "./describeCapabilities.js";
import { opsTools } from "./ops/index.js";
import { storeTools } from "./store/index.js";
import { V2_RUNS, withV2 } from "./v2/index.js";
import { dataRoot, legacyLayout } from "../data-root.js";
import { storeAssetManagers, storeEntityIndex, storeSystemContext, storeViewColumns } from "../investigator/store-context.js";
import { investigateTool } from "../investigator/runtime.js";

export interface ToolContext {
  investigationId: string;
  /** Show a step on the stage ("Reading the rent roll: 14 leases"). The previous step is marked done. */
  emitStep(label: string, system?: SourceSystem): void;
  /**
   * Open a sub-task that genuinely runs in parallel with others. Its steps
   * stream in their own lane; call done(ok) when it really finishes.
   * Absent in contexts that can't stream tasks (tests): run inline then.
   */
  startTask?(id: string, label: string, tool?: string): SubTask;
  /** Push the report as it is being written (the investigator); absent where nothing streams. */
  emitDraft?(draft: ReportDraft): void;
}

export interface SubTask {
  ctx: ToolContext;
  done(ok: boolean, summary?: string): void;
}

export interface VeraTool {
  name: string;
  description: string;
  /** JSON schema (type "object") for the arguments. */
  parameters: Record<string, unknown>;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<InvestigationResult>;
}

export class ToolRegistry {
  private tools = new Map<string, VeraTool>();

  constructor(tools: readonly VeraTool[] = []) {
    for (const tool of tools) this.register(tool);
  }

  register(tool: VeraTool): void {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(tool.name)) throw new Error(`Invalid tool name: ${tool.name}`);
    if (this.tools.has(tool.name)) throw new Error(`Tool already registered: ${tool.name}`);
    this.tools.set(tool.name, tool);
  }

  get(name: string): VeraTool | undefined {
    return this.tools.get(name);
  }

  list(): VeraTool[] {
    return [...this.tools.values()];
  }

  /** The tool definitions bound to a realtime session. */
  realtimeTools(): RealtimeTool[] {
    return this.list().map((tool) => ({
      type: "function",
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }));
  }
}

/** Tools on the legacy engine (engine/dataset.ts): written for the flat v1 export layout. */
export const LEGACY_ENGINE_TOOLS: ReadonlySet<string> = new Set([portfolioBriefing, portfolioRisks, ...debtTools, ...opsTools].map((t) => t.name));

/**
 * What the investigator's agent may call on a data root: every registered tool except itself.
 * On a root outside the v1 layout, legacy engine tools stay only when they have a store (v2)
 * implementation (withV2 runs it there); the rest would read nothing and are hidden.
 */
export function investigatorTools(all: readonly VeraTool[], root = dataRoot()): VeraTool[] {
  const legacy = legacyLayout(root);
  return all.filter((t) => t.name !== "investigate" && (legacy || !LEGACY_ENGINE_TOOLS.has(t.name) || t.name in V2_RUNS));
}

/** The registry the server runs with. Investigation tools are added here. */
export function defaultRegistry(): ToolRegistry {
  const registry = new ToolRegistry([describeCapabilities, portfolioBriefing, portfolioRisks, ...[...debtTools, ...opsTools].map(withV2), ...storeTools]);
  // The investigator's agent gets the other tools that work on the current data root, whenever it runs.
  registry.register(investigateTool({ tools: () => investigatorTools(registry.list()), systemContext: storeSystemContext, entityIndex: storeEntityIndex, sqlViews: storeViewColumns, assetManagers: storeAssetManagers }));
  return registry;
}
