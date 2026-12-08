/**
 * VERA's HTTP surface. Built from injectable parts so tests run against temp
 * dirs and fake fetches; `main.ts` wires the real ones.
 */
import { saveDatasetChoice } from "./engine/saved-dataset.js";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { activeDatasetInfo, availableVariants, selectDataset } from "./engine/dataset.js";
import { StepBus } from "./investigations/steps.js";
import { recordsRoutes } from "./routes/records.js";
import { dashboardRoutes } from "./routes/dashboard.js";
import { storeRoutes } from "./tools/store/index.js";
import { storeStatus, warmStore } from "./store/warm.js";
import { defaultRegistry, type ToolRegistry, type VeraTool } from "./tools/registry.js";
import { resolveCredential, voicePaths, type FetchLike, type VoicePaths } from "./voice/credentials.js";
import { DeviceLogin } from "./voice/login.js";
import { VERA_INSTRUCTIONS } from "./voice/persona.js";
import { buildSessionConfig, mintClientSecret, realtimeModel, realtimeVoice } from "./voice/session.js";

export interface AppDeps {
  paths?: VoicePaths;
  fetchImpl?: FetchLike;
  registry?: ToolRegistry;
  bus?: StepBus;
  login?: DeviceLogin;
  instructions?: string;
  model?: string;
  voice?: string;
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
let activeToolRuns = 0; // Dataset selection is process-wide, including in-process app instances.
const newInvestigationId = () => `inv_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;

export function createApp(deps: AppDeps = {}) {
  const paths = deps.paths ?? voicePaths();
  const fetchImpl = deps.fetchImpl ?? fetch;
  const registry = deps.registry ?? defaultRegistry();
  const bus = deps.bus ?? new StepBus();
  const login = deps.login ?? new DeviceLogin({ voiceAuthPath: paths.voiceAuth, fetchImpl });
  const model = deps.model ?? realtimeModel();
  const voice = deps.voice ?? realtimeVoice();
  const instructions = deps.instructions ?? VERA_INSTRUCTIONS;

  const app = new Hono();
  app.use("/api/*", async (c, next) => {
    await next();
    c.header("cache-control", "no-store");
  });

  app.get("/api/health", (c) => c.json({ ok: true }));

  // Operator control for robustness demos: switch which synthetic evidence set is loaded
  // (base, corvane-paid, extension-signed, dallas-refi). Changes evidence, never answers.
  app.get("/api/dataset", (c) => {
    const ds = activeDatasetInfo();
    return c.json({ variant: ds.variant, asOf: ds.asOf, company: ds.company, variants: availableVariants(), store: storeStatus() });
  });
  app.post("/api/dataset", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { variant?: unknown };
    const variant = typeof body.variant === "string" ? body.variant : "";
    if (!availableVariants().includes(variant)) return c.json({ error: `Unknown variant. Use one of: ${availableVariants().join(", ")}` }, 400);
    if (activeToolRuns) return c.json({ error: "Wait for active investigations to finish before switching datasets." }, 409);
    const ds = selectDataset(variant);
    saveDatasetChoice(variant);
    // the canonical store for the new root loads in the background; routes report readiness meanwhile
    void warmStore();
    return c.json({ variant: ds.variant, asOf: ds.asOf, company: ds.company, loadMs: ds.loadMs, store: storeStatus() });
  });

  // ── Voice: who is signed in, sign-in, session minting ──────────────
  app.get("/api/voice/status", async (c) => {
    const result = await resolveCredential(paths, { fetchImpl });
    const loginState = login.state;
    if (result.ok) {
      const { source, account } = result.credential;
      return c.json({ signedIn: true, source, ...(account ? { account } : {}), model, voice, login: loginState });
    }
    return c.json({ signedIn: false, reason: result.reason, expired: result.expired, model, voice, login: loginState });
  });

  app.post("/api/voice/login/start", async (c) => {
    try {
      const pending = await login.start();
      return c.json({ state: "pending", ...pending });
    } catch (error) {
      return c.json({ state: "failed", reason: error instanceof Error ? error.message : "OpenAI sign-in failed." }, 502);
    }
  });

  app.get("/api/voice/login/poll", async (c) => {
    const state = login.state;
    const credential = await resolveCredential(paths, { fetchImpl });
    return c.json({ ...state, signedIn: credential.ok, ...(credential.ok ? { source: credential.credential.source } : {}) });
  });

  app.post("/api/voice/login/cancel", (c) => {
    login.cancel();
    return c.json(login.state);
  });

  /** Forget VERA's own sign-in only; Codex and GG Coder logins are never touched. */
  app.post("/api/voice/logout", async (c) => {
    await login.logout();
    return c.json({ ok: true });
  });

  app.post("/api/voice/session", async (c) => {
    const result = await resolveCredential(paths, { fetchImpl });
    if (!result.ok) return c.json({ error: result.reason, needsLogin: true, expired: result.expired }, 401);
    const session = buildSessionConfig(instructions, registry.realtimeTools(), { model, voice });
    const minted = await mintClientSecret(result.credential.token, session, fetchImpl);
    if (!minted.ok) {
      const needsLogin = minted.status === 401 || minted.status === 403;
      return c.json({ error: minted.error, needsLogin, source: result.credential.source }, needsLogin ? 401 : 502);
    }
    return c.json({
      clientSecret: minted.secret,
      expiresAt: minted.expiresAt,
      model: minted.model,
      voice,
      source: result.credential.source,
    });
  });

  // ── Tools ──────────────────────────────────────────────────────────
  app.get("/api/tools", (c) =>
    c.json(registry.list().map(({ name, description, parameters }) => ({ name, description, parameters }))),
  );

  app.post("/api/tools/:name", async (c) => {
    const tool = registry.get(c.req.param("name"));
    if (!tool) return c.json({ error: `Unknown tool: ${c.req.param("name")}` }, 404);
    let body: unknown = {};
    try {
      const text = await c.req.text();
      body = text ? JSON.parse(text) : {};
    } catch {
      return c.json({ error: "Body must be JSON." }, 400);
    }
    const { investigationId: rawId, args: rawArgs } = (body ?? {}) as { investigationId?: unknown; args?: unknown };
    if (rawId !== undefined && (typeof rawId !== "string" || !ID_PATTERN.test(rawId))) {
      return c.json({ error: "investigationId must be 1-64 letters, digits, - or _." }, 400);
    }
    if (rawArgs !== undefined && (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs))) {
      return c.json({ error: "args must be an object." }, 400);
    }
    const investigationId = rawId ?? newInvestigationId();
    const args = (rawArgs ?? {}) as Record<string, unknown>;
    const outcome = await runTool(tool, investigationId, args);
    return outcome.ok ? c.json(outcome.result) : c.json({ error: outcome.error, investigationId }, 500);
  });

  /** Runs one tool with its steps on the bus; the stream ends when the tool does. */
  async function runTool(tool: VeraTool, investigationId: string, args: Record<string, unknown>) {
    activeToolRuns++;
    try {
      const result = await tool.run(args, {
        investigationId,
        emitStep: (label, system) => void bus.emit(investigationId, label, system),
        emitDraft: (draft) => bus.draft(investigationId, draft),
        startTask: (taskId, label, toolName) => {
          const ref = { id: taskId, label, ...(toolName ? { tool: toolName } : {}) };
          bus.emit(investigationId, label, undefined, { ...ref, phase: "started" });
          return {
            ctx: {
              investigationId,
              emitStep: (stepLabel, system) => void bus.emit(investigationId, stepLabel, system, { ...ref, phase: "step" }),
            },
            done: (ok, summary) => void bus.emit(investigationId, summary ?? label, undefined, { ...ref, phase: ok ? "done" : "failed" }),
          };
        },
      });
      bus.end(investigationId, true);
      return { ok: true as const, result };
    } catch (error) {
      bus.end(investigationId, false);
      return { ok: false as const, error: error instanceof Error ? error.message : "The tool failed." };
    } finally {
      activeToolRuns--;
    }
  }

  // ── Investigator: start now, stream steps over SSE, fetch the result when done ──
  const runs = new Map<string, { promise: Promise<unknown>; outcome?: Awaited<ReturnType<typeof runTool>>; at: number }>();
  app.post("/api/investigate", async (c) => {
    const tool = registry.get("investigate");
    if (!tool) return c.json({ error: "The investigator isn't available." }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { question?: unknown; history?: unknown; conversation?: unknown; asOf?: unknown; role?: unknown; investigationId?: unknown };
    if (typeof body.question !== "string" || !body.question.trim()) return c.json({ error: "question is required." }, 400);
    if (body.investigationId !== undefined && (typeof body.investigationId !== "string" || !ID_PATTERN.test(body.investigationId))) {
      return c.json({ error: "investigationId must be 1-64 letters, digits, - or _." }, 400);
    }
    const investigationId = (body.investigationId as string | undefined) ?? newInvestigationId();
    const args: Record<string, unknown> = { question: body.question };
    const history = body.history ?? body.conversation;
    if (Array.isArray(history)) args.history = history;
    if (typeof body.asOf === "string") args.asOf = body.asOf;
    if (typeof body.role === "string") args.role = body.role;
    const cutoff = Date.now() - 30 * 60_000;
    for (const [id, run] of runs) if (run.outcome && run.at < cutoff) runs.delete(id);
    const entry: { promise: Promise<unknown>; outcome?: Awaited<ReturnType<typeof runTool>>; at: number } = { promise: Promise.resolve(), at: Date.now() };
    entry.promise = runTool(tool, investigationId, args).then((outcome) => {
      entry.outcome = outcome;
    });
    runs.set(investigationId, entry);
    return c.json({ investigationId }, 202);
  });

  /** The investigation's InvestigationResult (same body /api/tools returns); 202 while running. `?wait=1` waits for it. */
  app.get("/api/investigations/:id/result", async (c) => {
    const id = c.req.param("id");
    const run = runs.get(id);
    if (!run) return c.json({ error: "Unknown investigation." }, 404);
    if (!run.outcome && c.req.query("wait")) await Promise.race([run.promise, new Promise((r) => setTimeout(r, 600_000))]);
    if (!run.outcome) return c.json({ investigationId: id, state: "running", steps: bus.steps(id).length }, 202);
    return run.outcome.ok ? c.json(run.outcome.result) : c.json({ error: run.outcome.error, investigationId: id }, 500);
  });

  app.get("/api/investigations/:id/steps", (c) => {
    const id = c.req.param("id");
    if (!ID_PATTERN.test(id)) return c.json({ error: "Bad investigation id." }, 400);
    return streamSSE(c, async (stream) => {
      await new Promise<void>((resolve) => {
        let unsubscribe = () => {};
        const ping = setInterval(() => void stream.writeSSE({ event: "ping", data: "" }), 15_000);
        const done = () => {
          clearInterval(ping);
          unsubscribe();
          resolve();
        };
        stream.onAbort(done);
        unsubscribe = bus.subscribe(id, (event) => {
          if (event.kind === "step") void stream.writeSSE({ event: "step", data: JSON.stringify(event.step) });
          else if (event.kind === "draft") void stream.writeSSE({ event: "draft", data: JSON.stringify(event.draft) });
          else void stream.writeSSE({ event: "end", data: "{}" }).then(done);
        });
      });
    });
  });

  dashboardRoutes(app, registry);
  recordsRoutes(app);
  storeRoutes(app);

  return app;
}
