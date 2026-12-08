/**
 * Portfolio screens computed once per loaded store and as-of: the covenant test of every loan and
 * the property screen. Voice tools read them instead of recomputing (seconds on v2); warm.ts fills
 * them in the background right after the store is ready. A store never changes once loaded, so the
 * cache is keyed by the store object and the as-of.
 */
import type { Store } from "./index.js";
import { type MetricResult, runMetric } from "./metrics.js";

type Screen = "covenant_test" | "property_screen";
const cache = new WeakMap<Store, Map<string, MetricResult>>();

/** The executive-scope screen at `asOf` (default the store's), computed on first use. */
export function portfolioScreen(store: Store, metric: Screen, asOf = store.asOf): MetricResult {
  let m = cache.get(store);
  if (!m) cache.set(store, (m = new Map()));
  const key = `${metric}|${asOf}`;
  let r = m.get(key);
  if (!r) m.set(key, (r = runMetric(store, store.access({ asOf }), { metric })));
  return r;
}

export function screensReady(store: Store, asOf = store.asOf): boolean {
  const m = cache.get(store);
  return !!m?.has(`covenant_test|${asOf}`) && !!m.has(`property_screen|${asOf}`);
}

/** Fill both screens off the request path (one per tick, so requests interleave). */
export function precomputeScreens(store: Store): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(() => {
      try {
        portfolioScreen(store, "covenant_test");
      } catch {
        /* computed on demand instead */
      }
      setImmediate(() => {
        try {
          portfolioScreen(store, "property_screen");
        } catch {
          /* computed on demand instead */
        }
        // then the exception sweep (imported lazily: sweep.ts depends on this module)
        setImmediate(() => {
          import("./sweep.js")
            .then((m) => m.warmSweep(store))
            .catch(() => {
              /* computed on demand instead */
            })
            .finally(resolve);
        });
      });
    });
  });
}

const sweepCache = new WeakMap<Store, Map<string, unknown>>();

/** The portfolio exception register (sweep.ts) at `asOf`, computed once per store and as-of. */
export function cachedSweep<T>(store: Store, asOf: string, compute: () => T): T {
  let m = sweepCache.get(store);
  if (!m) sweepCache.set(store, (m = new Map()));
  if (!m.has(asOf)) m.set(asOf, compute());
  return m.get(asOf) as T;
}
