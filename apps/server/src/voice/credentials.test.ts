import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { REASON_EXPIRED, REASON_SIGN_IN, forgetOwnLogin, resolveCredential, writeVoiceAuth, type FetchLike, type VoicePaths } from "./credentials.js";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

async function paths(): Promise<VoicePaths> {
  const root = await mkdtemp(join(tmpdir(), "vera-cred-"));
  return {
    ggAuth: join(root, "gg", "auth.json"),
    codexAuth: join(root, "codex", "auth.json"),
    voiceAuth: join(root, "vera", ".local", "voice-auth.json"),
  };
}

async function put(path: string, value: unknown) {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, JSON.stringify(value));
}

const jwt = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;
const codexFile = (expMs: number) => ({
  tokens: {
    access_token: jwt({ exp: expMs / 1000 }),
    refresh_token: "codex-refresh",
    id_token: jwt({ email: "exec@example.com" }),
  },
});

const noFetch: FetchLike = () => {
  throw new Error("must not fetch");
};

describe("resolveCredential", () => {
  test("uses a live Codex token, with its account email", async () => {
    const p = await paths();
    await put(p.codexAuth, codexFile(NOW + HOUR));
    const result = await resolveCredential(p, { now: NOW, fetchImpl: noFetch });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.credential.source).toBe("codex");
    expect(result.credential.account).toBe("exec@example.com");
  });

  test("prefers GG Coder over Codex", async () => {
    const p = await paths();
    await put(p.ggAuth, { openai: { accessToken: "gg-token", expiresAt: NOW + HOUR } });
    await put(p.codexAuth, codexFile(NOW + HOUR));
    const result = await resolveCredential(p, { now: NOW, fetchImpl: noFetch });
    expect(result.ok && result.credential.source).toBe("ggcoder");
  });

  test("skips an expired Codex token and never refreshes it or rewrites its file", async () => {
    const p = await paths();
    await put(p.codexAuth, codexFile(NOW - HOUR));
    const before = await readFile(p.codexAuth, "utf8");
    const fetchSpy = vi.fn(noFetch);
    const result = await resolveCredential(p, { now: NOW, fetchImpl: fetchSpy });
    expect(result).toEqual({ ok: false, reason: REASON_EXPIRED, expired: true });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await readFile(p.codexAuth, "utf8")).toBe(before);
  });

  test("an expired GG Coder token is skipped too, never refreshed", async () => {
    const p = await paths();
    await put(p.ggAuth, { openai: { accessToken: "gg", refreshToken: "gg-refresh", expiresAt: NOW - HOUR } });
    await put(p.codexAuth, codexFile(NOW + HOUR));
    const fetchSpy = vi.fn(noFetch);
    const result = await resolveCredential(p, { now: NOW, fetchImpl: fetchSpy });
    expect(result.ok && result.credential.source).toBe("codex");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("falls back to VERA's own login when Codex is expired", async () => {
    const p = await paths();
    await put(p.codexAuth, codexFile(NOW - HOUR));
    await writeVoiceAuth(p.voiceAuth, { accessToken: "own", expiresAt: NOW + HOUR, account: "me@example.com" });
    const result = await resolveCredential(p, { now: NOW, fetchImpl: noFetch });
    expect(result.ok && result.credential).toEqual({ source: "vera", token: "own", account: "me@example.com" });
  });

  test("refreshes VERA's own expired login, only with its own refresh token, and stores it owner-only", async () => {
    const p = await paths();
    await put(p.codexAuth, codexFile(NOW - HOUR));
    await writeVoiceAuth(p.voiceAuth, { accessToken: "old", refreshToken: "own-refresh", expiresAt: NOW - HOUR });
    const fetchSpy = vi.fn<FetchLike>(async (_url, init) => {
      const body = new URLSearchParams(String(init?.body));
      expect(body.get("grant_type")).toBe("refresh_token");
      expect(body.get("refresh_token")).toBe("own-refresh");
      return new Response(
        JSON.stringify({ access_token: "fresh", refresh_token: "own-refresh-2", expires_in: 3600, id_token: jwt({ email: "me@example.com" }) }),
      );
    });
    const result = await resolveCredential(p, { now: NOW, fetchImpl: fetchSpy });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(result.ok && result.credential).toEqual({ source: "vera", token: "fresh", account: "me@example.com" });
    const stored = JSON.parse(await readFile(p.voiceAuth, "utf8")) as Record<string, unknown>;
    expect(stored.refreshToken).toBe("own-refresh-2");
    expect(stored.expiresAt).toBe(NOW + HOUR);
    expect((await stat(p.voiceAuth)).mode & 0o777).toBe(0o600);
  });

  test("logout invalidates an in-flight refresh before it can restore credentials", async () => {
    const p = await paths();
    await writeVoiceAuth(p.voiceAuth, { accessToken: "old", refreshToken: "own-refresh", expiresAt: NOW - HOUR });
    const entered = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    const pending = resolveCredential(p, { now: NOW, fetchImpl: async () => { entered.resolve(); return response.promise; } });
    await entered.promise;
    await forgetOwnLogin(p.voiceAuth);
    response.resolve(Response.json({ access_token: "new", expires_in: 3600 }));
    expect((await pending).ok).toBe(false);
    await expect(stat(p.voiceAuth)).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("a failed own refresh reports expired", async () => {
    const p = await paths();
    await writeVoiceAuth(p.voiceAuth, { accessToken: "old", refreshToken: "r", expiresAt: NOW - HOUR });
    const result = await resolveCredential(p, { now: NOW, fetchImpl: async () => new Response("no", { status: 401 }) });
    expect(result).toEqual({ ok: false, reason: REASON_EXPIRED, expired: true });
  });

  test("an API key is the last resort", async () => {
    const p = { ...(await paths()), apiKey: "sk-test" };
    const result = await resolveCredential(p, { now: NOW, fetchImpl: noFetch });
    expect(result.ok && result.credential.source).toBe("apikey");
  });

  test("nothing found asks to sign in", async () => {
    const result = await resolveCredential(await paths(), { now: NOW, fetchImpl: noFetch });
    expect(result).toEqual({ ok: false, reason: REASON_SIGN_IN, expired: false });
  });
});
