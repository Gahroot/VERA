/** Worker: builds the store for `workerData.root` off the main thread, which writes the persisted cache. */
import { parentPort, workerData } from "node:worker_threads";
import { Store } from "./index.js";

const t0 = performance.now();
const s = new Store(String(workerData.root));
parentPort?.postMessage({ ok: true, ms: Math.round(performance.now() - t0), timings: s.timings });
