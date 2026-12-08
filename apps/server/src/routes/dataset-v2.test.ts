import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { dataRoot, V1_ROOT, V2_ROOT } from "../data-root.js";
import { switchDataset } from "../engine/dataset.js";

const hasV2 = existsSync(join(V2_ROOT, "manifest.json"));

describe.skipIf(!hasV2)("/api/dataset on v1 and v2", () => {
  afterAll(() => void switchDataset("base"));
  const post = (app: ReturnType<typeof createApp>, variant: string) => app.request("/api/dataset", { method: "POST", body: JSON.stringify({ variant }), headers: { "content-type": "application/json" } });

  it("lists v1 and v2 sets and switches the shared data root at runtime", async () => {
    const app = createApp();
    const list = (await (await app.request("/api/dataset")).json()) as { variants: string[] };
    expect(list.variants).toContain("base");
    expect(list.variants).toContain("v2");
    expect(list.variants.some((v) => v.startsWith("v2:"))).toBe(true);

    const res = await post(app, "v2");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { variant: string; store: { root: string } };
    expect(body.variant).toBe("v2");
    expect(dataRoot()).toBe(V2_ROOT);
    expect(body.store.root).toBe(V2_ROOT);

    expect((await post(app, "base")).status).toBe(200);
    expect(dataRoot()).toBe(V1_ROOT);
  }, 60_000);
});
