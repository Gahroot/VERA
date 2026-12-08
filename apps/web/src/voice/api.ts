/** VERA server calls for the voice path. */
export type VoiceSource = "ggcoder" | "codex" | "vera" | "apikey";

export type LoginState =
  | { state: "idle" }
  | { state: "pending"; userCode: string; verificationUrl: string; expiresAt: number }
  | { state: "done" }
  | { state: "failed"; reason: string };

export interface VoiceStatus {
  signedIn: boolean;
  source?: VoiceSource;
  account?: string;
  reason?: string;
  expired?: boolean;
  model: string;
  voice: string;
  login: LoginState;
}

export interface MintedSession {
  clientSecret: string;
  expiresAt: number;
  model: string;
  voice: string;
  source: VoiceSource;
}

export class VoiceApiError extends Error {
  constructor(
    message: string,
    readonly needsLogin = false,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new VoiceApiError("VERA's server isn't reachable. Is `pnpm --filter @vera/server dev` running?");
  }
  const body = (await response.json().catch(() => ({}))) as T & { error?: string; reason?: string; needsLogin?: boolean };
  if (!response.ok) {
    throw new VoiceApiError(body.error ?? body.reason ?? `VERA's server answered ${response.status}.`, body.needsLogin === true);
  }
  return body;
}

export const voiceApi = {
  status: () => call<VoiceStatus>("/api/voice/status"),
  session: () => call<MintedSession>("/api/voice/session", { method: "POST" }),
  loginStart: () => call<LoginState>("/api/voice/login/start", { method: "POST" }),
  loginPoll: () => call<LoginState & { signedIn: boolean; source?: VoiceSource }>("/api/voice/login/poll"),
  loginCancel: () => call<LoginState>("/api/voice/login/cancel", { method: "POST" }),
};
