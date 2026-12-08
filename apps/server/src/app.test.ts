import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InvestigationResult, InvestigationStep } from "@vera/investigation";
import { describe, expect, test } from "vitest";
import { dataRoot } from "./data-root.js";
import { createApp } from "./app.js";
import { StepBus } from "./investigations/steps.js";
import { ToolRegistry, defaultRegistry, type VeraTool } from "./tools/registry.js";
import type { FetchLike, VoicePaths } from "./voice/credentials.js";

async function emptyPaths(): Promise<VoicePaths> {
  const root = await mkdtemp(join(tmpdir(), "vera-app-"));
  return { ggAuth: join(root, "gg.json"), codexAuth: join(root, "codex.json"), voiceAuth: join(root, "own.json") };
}

const noFetch: FetchLike = () => {
  throw new Error("must not fetch");
};

const json = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

function parseSse(text: string) {
  return text
    .split("\n\n")
    .filter((block) => block.trim())
    .map((block) => {
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      return { event, data };
    });
}

describe("tool route", () => {
  test("runs describe_capabilities and returns a valid InvestigationResult", async () => {
    const app = createApp({ paths: await emptyPaths(), fetchImpl: noFetch });
    const res = await app.request("/api/tools/describe_capabilities", json({ investigationId: "inv_test1", args: { question: "what can you do?" } }));
    expect(res.status).toBe(200);
    const result = (await res.json()) as InvestigationResult;
    expect(result.investigationId).toBe("inv_test1");
    expect(result.tool).toBe("describe_capabilities");
    expect(result.interpreted.question).toBe("what can you do?");
    expect(result.spoken.length).toBeGreaterThan(0);
    expect(result.coverage.state).toBe("complete");
    expect(result.claims.every((claim) => claim.unit !== "USD")).toBe(true);
  });

  test("streams the steps, replayed to a late subscriber, then ends", async () => {
    const app = createApp({ paths: await emptyPaths(), fetchImpl: noFetch });
    await app.request("/api/tools/describe_capabilities", json({ investigationId: "inv_test2" }));
    const res = await app.request("/api/investigations/inv_test2/steps");
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const events = parseSse(await res.text());
    const steps = events.filter((e) => e.event === "step").map((e) => JSON.parse(e.data ?? "{}") as InvestigationStep);
    expect(steps.at(-1)).toMatchObject({ investigationId: "inv_test2", seq: 1, state: "done" });
    expect(events.at(-1)?.event).toBe("end");
  });

  test("marks the running step failed when a tool throws", async () => {
    const bus = new StepBus();
    const boom: VeraTool = {
      name: "boom",
      description: "fails",
      parameters: { type: "object", properties: {} },
      async run(_args, ctx) {
        ctx.emitStep("Reading the ledger", "accounting");
        throw new Error("ledger unreadable");
      },
    };
    const app = createApp({ paths: await emptyPaths(), fetchImpl: noFetch, bus, registry: new ToolRegistry([boom]) });
    const res = await app.request("/api/tools/boom", json({ investigationId: "inv_boom" }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "ledger unreadable", investigationId: "inv_boom" });
    expect(bus.steps("inv_boom")).toEqual([
      { investigationId: "inv_boom", seq: 1, label: "Reading the ledger", system: "accounting", state: "failed" },
    ]);
  });

  test("rejects unknown tools and bad input", async () => {
    const app = createApp({ paths: await emptyPaths(), fetchImpl: noFetch });
    expect((await app.request("/api/tools/nope", json({}))).status).toBe(404);
    expect((await app.request("/api/tools/describe_capabilities", json({ args: [] }))).status).toBe(400);
    expect((await app.request("/api/tools/describe_capabilities", json({ investigationId: "../x" }))).status).toBe(400);
  });
});

describe("voice routes", () => {
  test("no login: status says so and session asks to sign in", async () => {
    const app = createApp({ paths: await emptyPaths(), fetchImpl: noFetch });
    const status = (await (await app.request("/api/voice/status")).json()) as Record<string, unknown>;
    expect(status.signedIn).toBe(false);
    const res = await app.request("/api/voice/session", { method: "POST" });
    expect(res.status).toBe(401);
    expect(((await res.json()) as Record<string, unknown>).needsLogin).toBe(true);
  });

  test("mints a session with VERA's tools, never returning the login token", async () => {
    const paths = await emptyPaths();
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const token = `x.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.y`;
    await mkdir(join(paths.codexAuth, ".."), { recursive: true });
    await writeFile(paths.codexAuth, JSON.stringify({ tokens: { access_token: token } }));
    let sent: { session: { model: string; tools: { name: string }[]; instructions: string } } | undefined;
    const fetchImpl: FetchLike = async (url, init) => {
      expect(url).toBe("https://api.openai.com/v1/realtime/client_secrets");
      expect((init?.headers as Record<string, string>).authorization).toBe(`Bearer ${token}`);
      sent = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ value: "ek_test", expires_at: exp, session: { model: "gpt-realtime-2.1" } }));
    };
    const app = createApp({ paths, fetchImpl, registry: defaultRegistry(), model: "gpt-realtime-2.1" });
    const res = await app.request("/api/voice/session", { method: "POST" });
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ clientSecret: "ek_test", model: "gpt-realtime-2.1", source: "codex" });
    expect(JSON.stringify(body)).not.toContain(token);
    expect(sent?.session.tools.map((t) => t.name)).toEqual(defaultRegistry().list().map((t) => t.name));
    expect(sent?.session.tools.map((t) => t.name)).toContain("property_exposure");
    expect(sent?.session.instructions).toContain("VERA");
  });
});

describe("dataset switch", () => {
  test("rejects a dataset switch while an investigation is reading", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const slow: VeraTool = { name: "slow", description: "test", parameters: {}, async run() {
      entered.resolve();
      await release.promise;
      throw new Error("done");
    } };
    const app = createApp({ registry: new ToolRegistry([slow]) });
    const pending = app.request("/api/tools/slow", json({}));
    await entered.promise;
    try {
      expect((await app.request("/api/dataset", json({ variant: "base" }))).status).toBe(409);
    } finally {
      release.resolve();
      await pending;
    }
  }, 3000);

  test("lists variants and switches evidence sets", async () => {
    const app = createApp({ registry: defaultRegistry(), bus: new StepBus() } as never);
    const list = (await (await app.request("/api/dataset")).json()) as { variants: string[] };
    expect(list.variants).toContain("base");
    expect(list.variants).toContain("extension-signed");
    const bad = await app.request("/api/dataset", { method: "POST", body: JSON.stringify({ variant: "../etc" }), headers: { "content-type": "application/json" } });
    expect(bad.status).toBe(400);
    const ok = await app.request("/api/dataset", { method: "POST", body: JSON.stringify({ variant: "extension-signed" }), headers: { "content-type": "application/json" } });
    expect(((await ok.json()) as { variant: string }).variant).toBe("extension-signed");
    expect(dataRoot()).toMatch(/variants\/extension-signed\/raw$/);
    await app.request("/api/dataset", { method: "POST", body: JSON.stringify({ variant: "base" }), headers: { "content-type": "application/json" } });
  });
});
