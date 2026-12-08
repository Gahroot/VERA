/**
 * Which model the investigator runs on.
 *
 * The pinned @prestyj/core catalogue does not list every model the ChatGPT (Codex) subscription
 * serves; the missing ones are registered here so the agent can address them. Registering is not
 * choosing: the investigator picks the subscription's own top-listed model (what the Codex models
 * endpoint reports first), unless VERA_INVESTIGATOR_MODEL names one.
 */
import { getAllModels, getModel, type ModelInfo, registerRuntimeModels } from "@prestyj/core";
import type { FetchLike } from "../voice/credentials.js";

/** Used when the subscription's list can't be read. */
export const FALLBACK_INVESTIGATOR_MODEL = "gpt-6.2-sol";
export const CODEX_MODELS_URL = "https://chatgpt.com/backend-api/codex/models";
export const CODEX_CLIENT_VERSION = "0.166.0";

const openaiModel = (id: string, name: string, costTier: ModelInfo["costTier"]): ModelInfo => ({
  id,
  name,
  provider: "openai",
  contextWindow: 1_050_000,
  codexContextWindow: 272_000,
  maxOutputTokens: 128_000,
  supportsThinking: true,
  defaultThinkingLevel: "low",
  maxThinkingLevel: "ultra",
  supportsImages: true,
  supportsVideo: false,
  costTier,
});

/** Models the subscription reports that the pinned catalogue does not carry yet. */
const PENDING_UPSTREAM_MODELS: readonly ModelInfo[] = Object.freeze([
  openaiModel("gpt-6.2-sol", "GPT-6.2 Sol", "medium"),
  openaiModel("gpt-6.2-astra", "GPT-6.2 Astra", "high"),
  openaiModel("gpt-6-sol", "GPT-6 Sol", "medium"),
]);

let registered = false;

/** Every model the runtime knows: the upstream catalogue plus pending entries, each exactly once. */
export function runtimeModelCatalog(): readonly ModelInfo[] {
  if (!registered) {
    const known = new Set(getAllModels().map((model) => model.id));
    registerRuntimeModels(PENDING_UPSTREAM_MODELS.filter((model) => !known.has(model.id)));
    registered = true;
  }
  return getAllModels();
}

/** Registers an openai model id the catalogue lacks, so a subscription-reported model is addressable. */
export function ensureModelRegistered(id: string): void {
  runtimeModelCatalog();
  if (getModel(id) === undefined) registerRuntimeModels([openaiModel(id, id, "medium")]);
}

interface ReportedModel {
  slug: string;
  priority: number;
  listed: boolean;
}

let cached: { at: number; models: ReportedModel[] } | undefined;
const CACHE_MS = 30 * 60_000;

/** The models the subscription reports, best first. Never logs or returns the token. */
export async function subscriptionModels(token: string, accountId: string, fetchImpl: FetchLike = fetch): Promise<ReportedModel[]> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.models;
  const response = await fetchImpl(`${CODEX_MODELS_URL}?client_version=${CODEX_CLIENT_VERSION}`, {
    headers: { authorization: `Bearer ${token}`, "chatgpt-account-id": accountId, accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`model list unavailable (${response.status})`);
  const body = (await response.json()) as { models?: unknown };
  const models: ReportedModel[] = [];
  for (const raw of Array.isArray(body.models) ? body.models : []) {
    const item = raw as { slug?: unknown; priority?: unknown; visibility?: unknown };
    if (typeof item.slug !== "string" || !/^gpt-[a-z0-9.-]+$/.test(item.slug)) continue;
    models.push({ slug: item.slug, priority: typeof item.priority === "number" ? item.priority : 999, listed: item.visibility !== "hide" });
  }
  models.sort((a, b) => a.priority - b.priority);
  cached = { at: Date.now(), models };
  return models;
}

/**
 * The model for this run: VERA_INVESTIGATOR_MODEL when set, else the subscription's top listed
 * model, else the fallback.
 */
export async function chooseInvestigatorModel(
  auth: { token: string; accountId?: string | undefined },
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: FetchLike = fetch,
): Promise<string> {
  const configured = env.VERA_INVESTIGATOR_MODEL?.trim();
  let model = configured || FALLBACK_INVESTIGATOR_MODEL;
  if (!configured && auth.accountId) {
    try {
      const best = (await subscriptionModels(auth.token, auth.accountId, fetchImpl)).find((m) => m.listed);
      if (best) model = best.slug;
    } catch {
      // The fallback stands.
    }
  }
  ensureModelRegistered(model);
  return model;
}
