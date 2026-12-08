import type { VeraTool } from "../registry.js";
import { crossSystemCheck } from "./crossSystemCheck.js";
import { debtMaturities } from "./debtMaturities.js";
import { propertyExposure } from "./propertyExposure.js";
import { scenarioAnalysis } from "./scenarioAnalysis.js";
import { tenantExposure } from "./tenantExposure.js";

/** Debt & exposure investigations (property exposure, tenant contagion, maturities, cross-system, scenarios). */
export const debtTools: VeraTool[] = [propertyExposure, tenantExposure, debtMaturities, crossSystemCheck, scenarioAnalysis];
