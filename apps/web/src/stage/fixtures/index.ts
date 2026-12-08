/** MOCK fixtures for stage development only. Not product data. */
import { crossSystem } from "./crossSystem";
import { dallasExposure } from "./dallasExposure";
import { receivables } from "./receivables";

export { mockStepEvents, MOCK_SCRIPTS } from "./steps";
export const MOCK_RESULTS = [dallasExposure, receivables, crossSystem];
