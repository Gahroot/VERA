/**
 * Where VERA's voice gets an OpenAI token from (ported from pew2's voice
 * credentials).
 *
 * Found, not configured: a ChatGPT/Codex login an agent on this Mac already
 * holds is used first; VERA's own device-code sign-in exists only for when
 * there is none. An API key is the last resort and never required.
 *
 * The rule that matters: **never refresh a token owned by GG Coder or Codex.**
 * Their refresh tokens rotate, so a refresh by VERA would sign the agent out.
 * An expired agent token is skipped, not repaired. Only VERA's own
 * `.local/voice-auth.json` is ever refreshed here.
 *
 * Nothing in this module logs a token, and no error message carries one.
 */
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const OPENAI_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
export const OPENAI_TOKEN_URL = "https://auth.openai.com/oauth/token";

/** Treat a token this close to expiry as already gone: a call outlives a mint. */
const EXPIRY_SKEW_MS = 60_000;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type VoiceSource = "ggcoder" | "codex" | "vera" | "apikey";

/** Every path the chain reads, injectable so tests run against temp dirs. */
export interface VoicePaths {
  /** `~/.gg/auth.json` */
  ggAuth: string;
  /** `$CODEX_HOME/auth.json` or `~/.codex/auth.json` */
  codexAuth: string;
  /** VERA's own login: `<repo>/.local/voice-auth.json` (gitignored). */
  voiceAuth: string;
  apiKey?: string;
}

/** The VERA repo root (apps/server/src/voice → four levels up). */
export const VERA_ROOT = resolve(import.meta.dirname, "../../../..");

export function voicePaths(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): VoicePaths {
  return {
    ggAuth: join(env.GG_AGENT_DIR || join(home, ".gg"), "auth.json"),
    codexAuth: join(env.CODEX_HOME || join(home, ".codex"), "auth.json"),
    voiceAuth: join(env.VERA_LOCAL_DIR || join(VERA_ROOT, ".local"), "voice-auth.json"),
    ...(env.OPENAI_API_KEY ? { apiKey: env.OPENAI_API_KEY } : {}),
  };
}

export interface VoiceCredential {
  source: VoiceSource;
  token: string;
  /** Account email, when the login says. Never anything else from the token. */
  account?: string;
}

export type CredentialResult =
  | { ok: true; credential: VoiceCredential }
  | { ok: false; reason: string; expired: boolean };

/** VERA's own stored login. */
export interface StoredVoiceAuth {
  accessToken?: string;
  refreshToken?: string;
  idToken?: string;
  /** Epoch ms. */
  expiresAt?: number;
  account?: string;
}

export const REASON_SIGN_IN = "No ChatGPT or Codex login was found on this Mac. Sign in with ChatGPT to talk to VERA.";
export const REASON_EXPIRED =
  "The ChatGPT/Codex login on this Mac has expired. Open Codex once to renew it, or sign in with ChatGPT here.";

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** The JWT payload, unverified: only read for `exp` and an email label. */
export function jwtClaims(token: string | undefined): Record<string, unknown> | undefined {
  const part = token?.split(".")[1];
  if (!part) return undefined;
  try {
    const json = Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    const claims = JSON.parse(json) as unknown;
    return claims && typeof claims === "object" ? (claims as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function jwtExpiryMs(token: string): number | undefined {
  const exp = jwtClaims(token)?.exp;
  return typeof exp === "number" ? exp * 1000 : undefined;
}

export function jwtEmail(token: string | undefined): string | undefined {
  const claims = jwtClaims(token);
  const email = claims?.email ?? (claims?.["https://api.openai.com/profile"] as { email?: unknown } | undefined)?.email;
  return typeof email === "string" ? email : undefined;
}

const live = (expiresAt: number | undefined, now: number) =>
  expiresAt === undefined || expiresAt - EXPIRY_SKEW_MS > now;

const str = (value: unknown) => (typeof value === "string" && value.length > 0 ? value : undefined);

export async function readVoiceAuth(path: string): Promise<StoredVoiceAuth | undefined> {
  const raw = (await readJson(path)) as Record<string, unknown> | undefined;
  if (!raw || typeof raw !== "object") return undefined;
  const out: StoredVoiceAuth = {};
  const accessToken = str(raw.accessToken);
  const refreshToken = str(raw.refreshToken);
  const idToken = str(raw.idToken);
  const account = str(raw.account);
  if (accessToken) out.accessToken = accessToken;
  if (refreshToken) out.refreshToken = refreshToken;
  if (idToken) out.idToken = idToken;
  if (account) out.account = account;
  if (typeof raw.expiresAt === "number") out.expiresAt = raw.expiresAt;
  return out;
}

const authWrites = new Map<string, Promise<unknown>>();
const authGenerations = new Map<string, number>();
function serializeAuthWrite<T>(path: string, write: () => Promise<T>): Promise<T> {
  const pending = (authWrites.get(path) ?? Promise.resolve()).catch(() => {}).then(write);
  authWrites.set(path, pending);
  return pending.finally(() => { if (authWrites.get(path) === pending) authWrites.delete(path); });
}
const authGeneration = (path: string) => authGenerations.get(path) ?? 0;

/** Owner-only (0600 file in a 0700 folder), written atomically. */
export function writeVoiceAuth(path: string, auth: StoredVoiceAuth, isCurrent = () => true): Promise<void> {
  return serializeAuthWrite(path, async () => { if (isCurrent()) await persistVoiceAuth(path, auth); });
}
async function persistVoiceAuth(path: string, auth: StoredVoiceAuth): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(auth, null, 2)}\n`, { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, path);
}

/** Refresh VERA's OWN token. Never call this with an agent's refresh token. */
async function refreshOwn(
  path: string,
  auth: StoredVoiceAuth,
  now: number,
  fetchImpl: FetchLike,
  generation: number,
): Promise<StoredVoiceAuth | undefined> {
  if (!auth.refreshToken) return undefined;
  try {
    const response = await fetchImpl(OPENAI_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: auth.refreshToken,
        client_id: OPENAI_CLIENT_ID,
      }).toString(),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return undefined;
    const body = (await response.json()) as Record<string, unknown>;
    const accessToken = str(body.access_token);
    if (!accessToken) return undefined;
    const next: StoredVoiceAuth = {
      ...auth,
      accessToken,
      refreshToken: str(body.refresh_token) ?? auth.refreshToken,
    };
    const idToken = str(body.id_token) ?? auth.idToken;
    if (idToken) next.idToken = idToken;
    const expiresAt = typeof body.expires_in === "number" ? now + body.expires_in * 1000 : jwtExpiryMs(accessToken);
    if (expiresAt === undefined) delete next.expiresAt;
    else next.expiresAt = expiresAt;
    const account = jwtEmail(next.idToken) ?? auth.account;
    if (account) next.account = account;
    await writeVoiceAuth(path, next, () => generation === authGeneration(path));
    return generation === authGeneration(path) ? next : undefined;
  } catch {
    return undefined;
  }
}

/** The first usable token: GG Coder, Codex, VERA's own login, then an API key. */
export async function resolveCredential(
  paths: VoicePaths,
  options: { now?: number; fetchImpl?: FetchLike } = {},
): Promise<CredentialResult> {
  const now = options.now ?? Date.now();
  const fetchImpl = options.fetchImpl ?? fetch;
  let sawExpired = false;

  // 1. GG Coder (read only).
  const gg = ((await readJson(paths.ggAuth)) as { openai?: Record<string, unknown> } | undefined)?.openai;
  const ggToken = str(gg?.accessToken);
  if (ggToken) {
    const expiresAt = typeof gg?.expiresAt === "number" ? gg.expiresAt : jwtExpiryMs(ggToken);
    if (live(expiresAt, now)) {
      const account = jwtEmail(ggToken);
      return { ok: true, credential: { source: "ggcoder", token: ggToken, ...(account ? { account } : {}) } };
    }
    sawExpired = true;
  }

  // 2. Codex (read only).
  const codex = ((await readJson(paths.codexAuth)) as { tokens?: Record<string, unknown> } | undefined)?.tokens;
  const codexToken = str(codex?.access_token);
  if (codexToken) {
    if (live(jwtExpiryMs(codexToken), now)) {
      const account = jwtEmail(str(codex?.id_token)) ?? jwtEmail(codexToken);
      return { ok: true, credential: { source: "codex", token: codexToken, ...(account ? { account } : {}) } };
    }
    sawExpired = true;
  }

  // 3. VERA's own login, the only one this server may refresh.
  const generation = authGeneration(paths.voiceAuth);
  const own = await readVoiceAuth(paths.voiceAuth);
  if (own?.accessToken && generation === authGeneration(paths.voiceAuth)) {
    const current = live(own.expiresAt, now) ? own : await refreshOwn(paths.voiceAuth, own, now, fetchImpl, generation);
    if (current?.accessToken) {
      return {
        ok: true,
        credential: { source: "vera", token: current.accessToken, ...(current.account ? { account: current.account } : {}) },
      };
    }
    sawExpired = true;
  }

  // 4. Last resort: an API key from the environment.
  if (paths.apiKey) return { ok: true, credential: { source: "apikey", token: paths.apiKey } };

  return { ok: false, reason: sawExpired ? REASON_EXPIRED : REASON_SIGN_IN, expired: sawExpired };
}

/** Forget VERA's own login. Agents' files are never touched. */
export async function forgetOwnLogin(path: string): Promise<void> {
  authGenerations.set(path, authGeneration(path) + 1);
  await serializeAuthWrite(path, () => rm(path, { force: true }));
}
