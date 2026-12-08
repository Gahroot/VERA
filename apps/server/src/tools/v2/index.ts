/**
 * The v2 dispatcher: voice tools whose v1 implementation reads the flat v1 export layout run on the
 * canonical store when the data root is v2 (data-root.ts), with the same InvestigationResult shapes.
 */
import type { InvestigationResult } from "@vera/investigation";
import { dataRoot, isV2Root, legacyLayout } from "../../data-root.js";
import type { ToolContext, VeraTool } from "../registry.js";
import { runDebtMaturitiesV2 } from "./debtMaturities.js";
import { runReceivablesAgingV2 } from "./receivablesAging.js";
import { runLeasingOccupancyV2 } from "./leasingOccupancy.js";
import { runFindRecordsV2 } from "./findRecords.js";
import { runScenarioAnalysisV2 } from "./scenarioAnalysis.js";
import { runPropertyExposureV2 } from "./propertyExposure.js";
import { runTenantExposureV2 } from "./tenantExposure.js";
import { runCrossSystemCheckV2 } from "./crossSystemCheck.js";
import { runCostAnomaliesV2 } from "./costAnomalies.js";
import { runReconcileRentRollV2 } from "./reconcileRentRoll.js";

type V2Run = (args: Record<string, unknown>, ctx: ToolContext) => Promise<InvestigationResult>;

export const V2_RUNS: Record<string, V2Run> = {
  debt_maturities: (args, ctx) => runDebtMaturitiesV2(Number(args.months ?? 12), ctx),
  receivables_aging: runReceivablesAgingV2,
  leasing_occupancy: runLeasingOccupancyV2,
  find_records: runFindRecordsV2,
  scenario_analysis: runScenarioAnalysisV2,
  property_exposure: runPropertyExposureV2,
  tenant_exposure: runTenantExposureV2,
  cross_system_check: runCrossSystemCheckV2,
  cost_anomalies: runCostAnomaliesV2,
  reconcile_rent_roll_to_gl: runReconcileRentRollV2,
};

/** Whether the store implementation should answer (the root is v2, or any root without the v1 flat layout). */
export const useV2 = (root = dataRoot()) => isV2Root(root) || !legacyLayout(root);

/** Wrap a v1 tool so it runs its v2 store implementation when the root is v2. */
export function withV2(tool: VeraTool): VeraTool {
  const v2 = V2_RUNS[tool.name];
  if (!v2) return tool;
  return { ...tool, run: (args, ctx) => (useV2() ? v2(args, ctx) : tool.run(args, ctx)) };
}
