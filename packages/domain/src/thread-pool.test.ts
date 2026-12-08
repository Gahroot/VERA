import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { ThreadPool, ThreadPoolClosedError, ThreadPoolTaskError } from "./thread-pool.js";

function moduleUrl(source: string): URL {
  return new URL(`data:text/javascript,${encodeURIComponent(source)}`);
}

/**
 * Speaks the pool's protocol directly. `echo` replies, `chunks` streams then replies, `fail`
 * reports an error, `exit` kills its thread, and `spin` bumps a shared counter until terminated.
 */
const TEST_WORKER = moduleUrl(`
  import { parentPort } from "node:worker_threads";
  parentPort.on("message", ({ id, task }) => {
    if (task.op === "echo") parentPort.postMessage({ id, type: "done", value: task.value });
    else if (task.op === "chunks") {
      for (const value of task.values) parentPort.postMessage({ id, type: "chunk", value });
      parentPort.postMessage({ id, type: "done", value: task.values.length });
    } else if (task.op === "fail")
      parentPort.postMessage({ id, type: "error", message: "refused", code: "REFUSED" });
    else if (task.op === "exit") process.exit(3);
    else if (task.op === "spin") {
      const counter = new Int32Array(task.counter);
      for (;;) Atomics.add(counter, 0, 1);
    }
  });
`);

const pools: ThreadPool[] = [];
function pool(size = 1, maxQueue?: number): ThreadPool {
  const created = new ThreadPool({
    entry: TEST_WORKER,
    size,
    ...(maxQueue === undefined ? {} : { maxQueue }),
  });
  pools.push(created);
  return created;
}

async function stillRunning(counter: Int32Array): Promise<boolean> {
  const before = Atomics.load(counter, 0);
  await sleep(100);
  return Atomics.load(counter, 0) !== before;
}

async function startedSpinning(counter: Int32Array): Promise<void> {
  while (Atomics.load(counter, 0) === 0) await sleep(5);
}

afterEach(async () => {
  await Promise.all(pools.splice(0).map((created) => created.close()));
});

describe("ThreadPool", () => {
  it("runs tasks and streams partial results in order before the reply", async () => {
    const threads = pool(2);
    const chunks: unknown[] = [];
    await expect(threads.run({ op: "echo", value: { a: 1 } })).resolves.toEqual({ a: 1 });
    await expect(
      threads.run({ op: "chunks", values: [1, 2, 3] }, { onChunk: (chunk) => chunks.push(chunk) }),
    ).resolves.toBe(3);
    expect(chunks).toEqual([1, 2, 3]);
  });

  it("never runs more threads than its size and queues the rest", async () => {
    const threads = pool(2);
    const counters = Array.from({ length: 3 }, () => new Int32Array(new SharedArrayBuffer(4)));
    const controllers = counters.map(() => new AbortController());
    const runs = counters.map((counter, index) =>
      threads
        .run(
          { op: "spin", counter: counter.buffer },
          { signal: controllers[index]?.signal as AbortSignal },
        )
        .catch((error: unknown) => error),
    );
    await startedSpinning(counters[0] as Int32Array);
    await startedSpinning(counters[1] as Int32Array);
    expect(threads.threadCount).toBe(2);
    expect(Atomics.load(counters[2] as Int32Array, 0)).toBe(0);
    for (const controller of controllers) controller.abort(new Error("stop"));
    await Promise.all(runs);
  });

  it("terminates the thread of an aborted task, so its work actually stops", async () => {
    const threads = pool(1);
    const counter = new Int32Array(new SharedArrayBuffer(4));
    const controller = new AbortController();
    const run = threads.run({ op: "spin", counter: counter.buffer }, { signal: controller.signal });
    await startedSpinning(counter);
    const reason = new Error("lease lost");
    controller.abort(reason);
    await expect(run).rejects.toBe(reason);
    await sleep(50);
    expect(await stillRunning(counter)).toBe(false);
    // A fresh thread replaces it.
    await expect(threads.run({ op: "echo", value: 7 })).resolves.toBe(7);
  });

  it("drops an aborted task that is still queued without running it", async () => {
    const threads = pool(1);
    const spinning = new Int32Array(new SharedArrayBuffer(4));
    const queued = new Int32Array(new SharedArrayBuffer(4));
    const first = new AbortController();
    const second = new AbortController();
    const running = threads
      .run({ op: "spin", counter: spinning.buffer }, { signal: first.signal })
      .catch(() => undefined);
    const waiting = threads.run({ op: "spin", counter: queued.buffer }, { signal: second.signal });
    await startedSpinning(spinning);
    second.abort(new Error("not needed"));
    await expect(waiting).rejects.toThrow("not needed");
    first.abort();
    await running;
    expect(Atomics.load(queued, 0)).toBe(0);
  });

  it("rejects a task whose thread dies and keeps serving", async () => {
    const threads = pool(1);
    await expect(threads.run({ op: "exit" })).rejects.toMatchObject({ code: "THREAD_EXIT" });
    await expect(threads.run({ op: "fail" })).rejects.toEqual(
      new ThreadPoolTaskError("refused", "REFUSED"),
    );
    await expect(threads.run({ op: "echo", value: "ok" })).resolves.toBe("ok");
  });

  it("refuses work beyond its queue bound", async () => {
    const threads = pool(1, 1);
    const counter = new Int32Array(new SharedArrayBuffer(4));
    const controller = new AbortController();
    const running = threads
      .run({ op: "spin", counter: counter.buffer }, { signal: controller.signal })
      .catch(() => undefined);
    const queued = threads.run({ op: "echo", value: 1 });
    await expect(threads.run({ op: "echo", value: 2 })).rejects.toThrow("queue is full");
    controller.abort();
    await running;
    await expect(queued).resolves.toBe(1);
  });

  it("closes by rejecting running and queued work and terminating every thread", async () => {
    const threads = pool(1);
    const counter = new Int32Array(new SharedArrayBuffer(4));
    const running = threads.run({ op: "spin", counter: counter.buffer }).catch((error) => error);
    const queued = threads.run({ op: "echo", value: 1 }).catch((error) => error);
    await startedSpinning(counter);

    await threads.close();

    expect(await running).toBeInstanceOf(ThreadPoolClosedError);
    expect(await queued).toBeInstanceOf(ThreadPoolClosedError);
    expect(threads.threadCount).toBe(0);
    expect(await stillRunning(counter)).toBe(false);
    await expect(threads.run({ op: "echo", value: 1 })).rejects.toBeInstanceOf(
      ThreadPoolClosedError,
    );
    await expect(threads.close()).resolves.toBeUndefined();
  });
});
