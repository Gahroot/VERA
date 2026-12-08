/**
 * Minting one realtime session (ported from pew2's voice session): VERA's
 * instructions and tools are bound to a short-lived client secret here, so
 * the browser never sees the user's ChatGPT/Codex token.
 */
import type { FetchLike } from "./credentials.js";

/** Best-sounding realtime model this login accepts; override with VERA_REALTIME_MODEL. */
export const DEFAULT_REALTIME_MODEL = "gpt-realtime-2.1";
export const DEFAULT_REALTIME_VOICE = "marin";
export const CLIENT_SECRETS_URL = "https://api.openai.com/v1/realtime/client_secrets";

export const realtimeModel = (env: NodeJS.ProcessEnv = process.env) => env.VERA_REALTIME_MODEL || DEFAULT_REALTIME_MODEL;
export const realtimeVoice = (env: NodeJS.ProcessEnv = process.env) => env.VERA_REALTIME_VOICE || DEFAULT_REALTIME_VOICE;

export interface RealtimeTool {
  type: "function";
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export function buildSessionConfig(
  instructions: string,
  tools: readonly RealtimeTool[],
  options: { model?: string; voice?: string } = {},
) {
  return {
    type: "realtime" as const,
    model: options.model ?? realtimeModel(),
    instructions,
    output_modalities: ["audio"],
    audio: {
      input: {
        transcription: { model: "gpt-4o-transcribe" },
        turn_detection: {
          type: "server_vad",
          // 0.6, not 0.5: room noise after VERA stops was taken for speech in pew2.
          threshold: 0.6,
          prefix_padding_ms: 300,
          silence_duration_ms: 500,
          create_response: true,
          // Speaking over VERA cuts her off (barge-in).
          interrupt_response: true,
        },
        noise_reduction: { type: "near_field" },
      },
      output: { voice: options.voice ?? realtimeVoice() },
    },
    tools: [...tools],
    tool_choice: "auto",
    truncation: { type: "retention_ratio", retention_ratio: 0.8 },
  };
}

export type SessionConfig = ReturnType<typeof buildSessionConfig>;

export type MintResult =
  | { ok: true; secret: string; expiresAt: number; model: string }
  | { ok: false; status?: number; error: string };

/** POST the session config; the bearer is the user's token, never returned or logged. */
export async function mintClientSecret(token: string, session: SessionConfig, fetchImpl: FetchLike = fetch): Promise<MintResult> {
  let response: Response;
  try {
    response = await fetchImpl(CLIENT_SECRETS_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ session }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return { ok: false, error: "Couldn't reach OpenAI from this computer." };
  }
  const text = await response.text();
  if (!response.ok) {
    const detail = (() => {
      try {
        const message = (JSON.parse(text) as { error?: { message?: unknown } }).error?.message;
        return typeof message === "string" ? message : undefined;
      } catch {
        return undefined;
      }
    })();
    const error =
      response.status === 401 || response.status === 403
        ? "OpenAI refused this Mac's ChatGPT login. Sign in again to use voice."
        : `OpenAI couldn't start the session (${response.status})${detail ? `: ${detail.slice(0, 160)}` : "."}`;
    return { ok: false, status: response.status, error };
  }
  try {
    const body = JSON.parse(text) as { value?: unknown; expires_at?: unknown; session?: { model?: unknown } };
    if (typeof body.value !== "string") return { ok: false, error: "OpenAI returned no session secret." };
    const expiresAt = typeof body.expires_at === "number" ? body.expires_at * 1000 : Date.now() + 600_000;
    const model = typeof body.session?.model === "string" ? body.session.model : session.model;
    return { ok: true, secret: body.value, expiresAt: Math.round(expiresAt), model };
  } catch {
    return { ok: false, error: "OpenAI returned an unreadable answer." };
  }
}
