import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { parentPort, type Transferable, Worker } from "node:worker_threads";

/**
 * A fixed set of worker threads for CPU-bound steps (large `JSON.parse`, schema validation,
 * canonical hashing) that would otherwise hold the event loop for hundreds of milliseconds and
 * starve every other lane's lease heartbeat and claims.
 *
 * Bounded twice: at most `size` threads exist, and at most `maxQueue` tasks wait for one. A task
 * whose signal aborts is removed from the queue, or, once running, has its thread terminated and
 * replaced, because synchronous work inside a thread cannot be interrupted any other way. `close`
 * rejects every waiting and running task and resolves only after every thread has exited.
 *
 * Threads are unreferenced while idle, so an open pool never keeps a finished process alive, and
 * referenced while they run a task, so a drain is never cut short beneath them.
 */

export interface ThreadPoolOptions {
  /** Worker entry module. A `.ts` entry is loaded through tsx, as the worker itself is. */
  readonly entry: URL;
  readonly size: number;
  readonly maxQueue?: number;
  /** V8 old-generation ceiling per thread; buffers are outside it. */
  readonly maxHeapMb?: number;
}

export interface ThreadPoolRunOptions {
  readonly signal?: AbortSignal;
  /** Buffers moved to the thread instead of copied; the caller must not use them afterwards. */
  readonly transfer?: readonly Transferable[];
  /** Receives every partial result the task streams back, in order, before it resolves. */
  readonly onChunk?: (chunk: unknown) => void;
}

/** A task source the pool runs; implemented by `ThreadPool` and by inline test doubles. */
export interface TaskRunner {
  run(task: unknown, options?: ThreadPoolRunOptions): Promise<unknown>;
}

export class ThreadPoolClosedError extends Error {
  constructor() {
    super("thread pool is closed");
    this.name = "ThreadPoolClosedError";
  }
}

export class ThreadPoolTaskError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
  ) {
    super(message);
    this.name = "ThreadPoolTaskError";
  }
}

/** Messages between the pool and its threads. */
type Request = { readonly id: number; readonly task: unknown };
type Reply =
  | { readonly id: number; readonly type: "chunk"; readonly value: unknown }
  | { readonly id: number; readonly type: "done"; readonly value: unknown }
  | {
      readonly id: number;
      readonly type: "error";
      readonly message: string;
      readonly code?: string;
    };

interface PendingTask {
  readonly id: number;
  readonly task: unknown;
  readonly options: ThreadPoolRunOptions;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
  onAbort?: () => void;
}

interface Slot {
  readonly worker: Worker;
  running: PendingTask | undefined;
  readonly exited: Promise<void>;
}

const require = createRequire(import.meta.url);

function loaderExecArgv(entry: URL): string[] {
  if (!entry.pathname.endsWith(".ts")) return [];
  // Explicit rather than inherited, so the thread loads TypeScript the same way whether the host
  // was started by the tsx CLI, `node --import tsx`, or a test runner.
  return ["--import", pathToFileURL(require.resolve("tsx")).href];
}

function requireInteger(value: number, minimum: number, maximum: number, name: string): void {
  if (!Number.isInteger(value) || value < minimum || value > maximum)
    throw new RangeError(`${name} must be an integer between ${minimum} and ${maximum}`);
}

export class ThreadPool implements TaskRunner {
  private readonly slots: Slot[] = [];
  private readonly queue: PendingTask[] = [];
  private readonly maxQueue: number;
  private nextId = 1;
  private closing: Promise<void> | undefined;

  constructor(private readonly options: ThreadPoolOptions) {
    requireInteger(options.size, 1, 32, "thread pool size");
    this.maxQueue = options.maxQueue ?? 256;
    requireInteger(this.maxQueue, 0, 10_000, "thread pool queue bound");
    if (options.maxHeapMb !== undefined)
      requireInteger(options.maxHeapMb, 64, 65_536, "thread pool heap ceiling");
  }

  /** Live threads; exposed so shutdown can be verified. */
  get threadCount(): number {
    return this.slots.length;
  }

  get closed(): boolean {
    return this.closing !== undefined;
  }

  run(task: unknown, options: ThreadPoolRunOptions = {}): Promise<unknown> {
    if (this.closing !== undefined) return Promise.reject(new ThreadPoolClosedError());
    if (options.signal?.aborted === true) return Promise.reject(options.signal.reason);
    if (this.queue.length >= this.maxQueue && this.idleSlot() === undefined && this.full())
      return Promise.reject(new Error("thread pool queue is full"));
    return new Promise((resolve, reject) => {
      const pending: PendingTask = { id: this.nextId++, task, options, resolve, reject };
      if (options.signal !== undefined) {
        const onAbort = () => void this.abort(pending, options.signal?.reason);
        pending.onAbort = onAbort;
        options.signal.addEventListener("abort", onAbort, { once: true });
      }
      this.queue.push(pending);
      this.dispatch();
    });
  }

  /** Rejects waiting and running tasks, then resolves once every thread has exited. Idempotent. */
  close(): Promise<void> {
    if (this.closing !== undefined) return this.closing;
    const error = new ThreadPoolClosedError();
    for (const pending of this.queue.splice(0)) this.settle(pending, () => pending.reject(error));
    const slots = this.slots.splice(0);
    for (const slot of slots) {
      const running = slot.running;
      slot.running = undefined;
      if (running !== undefined) this.settle(running, () => running.reject(error));
    }
    this.closing = Promise.all(
      slots.map(async (slot) => {
        await slot.worker.terminate();
        await slot.exited;
      }),
    ).then(() => undefined);
    return this.closing;
  }

  private full(): boolean {
    return this.slots.length >= this.options.size;
  }

  private idleSlot(): Slot | undefined {
    return this.slots.find((slot) => slot.running === undefined);
  }

  private dispatch(): void {
    while (this.queue.length > 0 && this.closing === undefined) {
      const slot = this.idleSlot() ?? (this.full() ? undefined : this.spawn());
      if (slot === undefined) return;
      const pending = this.queue.shift();
      if (pending === undefined) return;
      slot.running = pending;
      slot.worker.ref();
      const request: Request = { id: pending.id, task: pending.task };
      try {
        slot.worker.postMessage(request, [...(pending.options.transfer ?? [])]);
      } catch (error) {
        slot.running = undefined;
        slot.worker.unref();
        this.settle(pending, () => pending.reject(error));
      }
    }
  }

  private spawn(): Slot {
    const worker = new Worker(this.options.entry, {
      execArgv: loaderExecArgv(this.options.entry),
      ...(this.options.maxHeapMb === undefined
        ? {}
        : { resourceLimits: { maxOldGenerationSizeMb: this.options.maxHeapMb } }),
    });
    worker.unref();
    const exited = new Promise<void>((resolve) => worker.once("exit", () => resolve()));
    const slot: Slot = { worker, running: undefined, exited };
    worker.on("message", (reply: Reply) => this.receive(slot, reply));
    // An `error` is followed by `exit`; the task fails once, on whichever arrives first.
    worker.on("error", (error: unknown) => this.lose(slot, error));
    worker.once("exit", (code: number) =>
      this.lose(slot, new ThreadPoolTaskError(`thread exited with code ${code}`, "THREAD_EXIT")),
    );
    this.slots.push(slot);
    return slot;
  }

  private receive(slot: Slot, reply: Reply): void {
    const pending = slot.running;
    if (pending === undefined || pending.id !== reply.id) return;
    if (reply.type === "chunk") {
      try {
        pending.options.onChunk?.(reply.value);
      } catch (error) {
        void this.abort(pending, error);
      }
      return;
    }
    slot.running = undefined;
    slot.worker.unref();
    if (reply.type === "done") this.settle(pending, () => pending.resolve(reply.value));
    else
      this.settle(pending, () =>
        pending.reject(new ThreadPoolTaskError(reply.message, reply.code)),
      );
    this.dispatch();
  }

  /** A thread that errored or exited is gone; its task fails and a fresh thread replaces it. */
  private lose(slot: Slot, error: unknown): void {
    const index = this.slots.indexOf(slot);
    if (index >= 0) this.slots.splice(index, 1);
    const pending = slot.running;
    slot.running = undefined;
    if (pending !== undefined) this.settle(pending, () => pending.reject(error));
    this.dispatch();
  }

  private async abort(pending: PendingTask, reason: unknown): Promise<void> {
    const queued = this.queue.indexOf(pending);
    if (queued >= 0) {
      this.queue.splice(queued, 1);
      this.settle(pending, () => pending.reject(reason));
      return;
    }
    const slot = this.slots.find((candidate) => candidate.running === pending);
    if (slot === undefined) return;
    // Synchronous work in the thread cannot observe the signal, so the thread itself is stopped.
    slot.running = undefined;
    this.slots.splice(this.slots.indexOf(slot), 1);
    this.settle(pending, () => pending.reject(reason));
    await slot.worker.terminate();
    this.dispatch();
  }

  private settle(pending: PendingTask, action: () => void): void {
    if (pending.onAbort !== undefined)
      pending.options.signal?.removeEventListener("abort", pending.onAbort);
    action();
  }
}

export interface ThreadTaskContext {
  /** Streams a partial result to the caller's `onChunk`, in order, before the final value. */
  chunk(value: unknown, transfer?: readonly Transferable[]): void;
}

export interface ThreadTaskResult {
  readonly value: unknown;
  readonly transfer?: readonly Transferable[];
}

/**
 * Thread side of `ThreadPool`: runs one task at a time and replies exactly once per task. Errors
 * travel as message and code only, so no task input is echoed back through an error.
 */
export function serveThreadPoolTasks(
  handle: (task: unknown, context: ThreadTaskContext) => Promise<ThreadTaskResult>,
): void {
  const port = parentPort;
  if (port === null) throw new Error("thread pool entry must run in a worker thread");
  port.on("message", async ({ id, task }: Request) => {
    const context: ThreadTaskContext = {
      chunk: (value, transfer = []) =>
        port.postMessage({ id, type: "chunk", value } satisfies Reply, [...transfer]),
    };
    try {
      const result = await handle(task, context);
      port.postMessage({ id, type: "done", value: result.value } satisfies Reply, [
        ...(result.transfer ?? []),
      ]);
    } catch (error) {
      const message = error instanceof Error ? error.message : "thread task failed";
      const code =
        error instanceof Error && "code" in error && typeof error.code === "string"
          ? error.code
          : undefined;
      port.postMessage({
        id,
        type: "error",
        message,
        ...(code === undefined ? {} : { code }),
      } satisfies Reply);
    }
  });
}
