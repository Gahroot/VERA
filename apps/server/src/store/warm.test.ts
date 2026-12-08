import { describe, expect, it } from "vitest";
import { writeFixture } from "./fixture.js";
import { loadedStore } from "./index.js";
import { storeStatus, warmStore } from "./warm.js";

describe("store warm-up", () => {
  it("reports cold → loading → ready without blocking the caller", async () => {
    const root = writeFixture();
    expect(storeStatus(root).state).toBe("cold");
    const p = warmStore(root, { worker: false });
    expect(storeStatus(root).state).toBe("loading");
    expect(loadedStore(root)).toBeNull();
    expect(warmStore(root, { worker: false })).toBe(p);
    const s = await p;
    expect(s.state).toBe("ready");
    expect(loadedStore(root)).not.toBeNull();
    expect(storeStatus(root)).toMatchObject({ state: "ready", via: "in-process" });
  });
  it("worker path reaches ready (falls back in-process if the worker can't start)", async () => {
    const root = writeFixture();
    const s = await warmStore(root);
    expect(s.state).toBe("ready");
    expect(["worker+cache", "in-process"]).toContain(s.via);
    expect(loadedStore(root)!.raw.files.length).toBeGreaterThan(3);
  }, 20000);
});
