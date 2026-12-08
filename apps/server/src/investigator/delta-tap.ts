/**
 * The agent reports only the size of tool-call argument deltas; the report stream needs their
 * text. This wraps the registered model provider once so that, inside `withToolArgsTap`, every
 * provider `toolcall_delta` (id, name, JSON fragment) also reaches the tap. Outside a tap the
 * provider runs untouched.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { providerRegistry, type StreamEvent, StreamResult } from "@prestyj/ai";

export type ToolArgsTap = (event: { id: string; name: string; fragment: string } | { id: string; done: true }) => void;

const storage = new AsyncLocalStorage<ToolArgsTap>();
const wrapped = new Set<string>();

function wrap(provider: string): void {
  if (wrapped.has(provider)) return;
  const entry = providerRegistry.get(provider);
  if (!entry) return;
  wrapped.add(provider);
  providerRegistry.register(provider, {
    ...entry,
    stream: (options) => {
      const tap = storage.getStore();
      const inner = entry.stream(options);
      if (!tap) return inner;
      async function* relay(): AsyncGenerator<StreamEvent, Awaited<StreamResult["response"]>> {
        for await (const event of inner) {
          try {
            if (event.type === "toolcall_delta") tap!({ id: event.id, name: event.name, fragment: event.argsJson });
            else if (event.type === "toolcall_done") tap!({ id: event.id, done: true });
          } catch {
            // A failing tap never breaks the model stream.
          }
          yield event;
        }
        return await inner.response;
      }
      return new StreamResult(relay(), options.signal);
    },
  });
}

/** Runs `fn` with `tap` receiving the tool-call argument fragments of `provider`'s streams. */
export function withToolArgsTap<T>(provider: string, tap: ToolArgsTap, fn: () => Promise<T>): Promise<T> {
  wrap(provider);
  return storage.run(tap, fn);
}
