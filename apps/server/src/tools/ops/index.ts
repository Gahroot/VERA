import type { VeraTool } from "../registry.js";
import { receivablesAging } from "./receivablesAging.js";
import { reconcileRentRollToGl } from "./reconcileRentRoll.js";
import { leasingOccupancy } from "./leasingOccupancy.js";
import { costAnomalies } from "./costAnomalies.js";
import { findRecords } from "./findRecords.js";

/** Operations investigations (receivables, leasing/occupancy, reconciliation, cost anomalies, search). */
export const opsTools: VeraTool[] = [receivablesAging, reconcileRentRollToGl, leasingOccupancy, costAnomalies, findRecords];
