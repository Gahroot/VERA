import { type CanonicalHashTask, runCanonicalHashTask } from "./canonical-hasher.js";
import { serveThreadPoolTasks } from "./thread-pool.js";

/** Thread entry for `createCanonicalHashPool`: one batch of digests per task. */
serveThreadPoolTasks(async (task) => ({ value: runCanonicalHashTask(task as CanonicalHashTask) }));
