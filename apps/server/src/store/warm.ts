/**
 * Warm the canonical store at server startup without blocking requests.
 * A worker thread does the cold load (~6 s on v2), which writes the persisted
 * cache; the main thread then opens the cache image (~0.15 s). If workers or the
 * cache are unavailable, it falls back to one in-process load on the next tick.
 */
import { Worker } from "node:worker_threads";
import { cacheEnabled } from "./cache.js";
import { defaultStoreRoot, getStore, loadedStore } from "./index.js";
import { precomputeScreens } from "./precompute.js";

export type WarmState = "cold" | "loading" | "ready" | "failed";

export interface StoreStatus {
  state: WarmState;
  root: string;
  startedAt: string | null;
  /** Milliseconds from warm start to ready. */
  readyMs: number | null;
  /** "worker+cache" | "in-process" | "already-loaded" | "on-demand" */
  via: string | null;
  error: string | null;
}

const status = new Map<string, StoreStatus>();
const pending = new Map<string, Promise<StoreStatus>>();

export function storeStatus(root = defaultStoreRoot()): StoreStatus {
  if (loadedStore(root)) {
    const s = status.get(root);
    if (!s || s.state !== "ready") return { state: "ready", root, startedAt: s?.startedAt ?? null, readyMs: s?.readyMs ?? null, via: s?.via ?? "on-demand", error: null };
    return s;
  }
  return status.get(root) ?? { state: "cold", root, startedAt: null, readyMs: null, via: null, error: null };
}

/** Start warming (idempotent). Resolves when the store is loaded in this process. */
export function warmStore(root = defaultStoreRoot(), opts: { worker?: boolean } = {}): Promise<StoreStatus> {
  const existing = pending.get(root);
  if (existing) return existing;
  const t0 = performance.now();
  const startedAt = new Date().toISOString();
  const set = (patch: Partial<StoreStatus>) => {
    const s = { ...storeStatus(root), ...status.get(root), root, startedAt, ...patch };
    status.set(root, s);
    return s;
  };
  if (loadedStore(root)) return Promise.resolve(set({ state: "ready", readyMs: 0, via: "already-loaded" }));
  set({ state: "loading" });
  const inProcess = (via: string) =>
    new Promise<StoreStatus>((resolve) =>
      setImmediate(() => {
        try {
          const store = getStore(root);
          resolve(set({ state: "ready", readyMs: Math.round(performance.now() - t0), via, error: null }));
          // portfolio screens (covenant test, property screen) for the voice tools, in the background
          void precomputeScreens(store);
        } catch (e) {
          resolve(set({ state: "failed", error: (e as Error).message }));
        }
      }),
    );
  const useWorker = (opts.worker ?? true) && cacheEnabled();
  const p = !useWorker
    ? inProcess("in-process")
    : new Promise<StoreStatus>((resolve) => {
        let worker: Worker;
        try {
          const ext = import.meta.url.endsWith(".ts") ? ".ts" : ".js";
          worker = new Worker(new URL(`./warm-worker${ext}`, import.meta.url), { workerData: { root } });
        } catch {
          resolve(inProcess("in-process"));
          return;
        }
        let done = false;
        const finish = (ok: boolean) => {
          if (done) return;
          done = true;
          // the worker wrote the cache: opening it here is fast; if it failed, load in-process once
          resolve(inProcess(ok ? "worker+cache" : "in-process"));
        };
        worker.once("message", (m: { ok?: boolean }) => finish(!!m?.ok));
        worker.once("error", () => finish(false));
        worker.once("exit", (code) => finish(code === 0));
        worker.unref();
      });
  pending.set(root, p);
  return p;
}
