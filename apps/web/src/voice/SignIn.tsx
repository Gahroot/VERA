/**
 * "Sign in with ChatGPT": shown only when no ChatGPT/Codex login is on this
 * Mac. Device code flow (like Codex's): VERA's server asks OpenAI for a code,
 * the executive enters it on OpenAI's page, and the server stores VERA's own
 * login owner-only in `.local/`. No API key needed.
 */
import { useEffect, useRef, useState } from "react";
import { voiceApi, type LoginState } from "./api";

const POLL_MS = 2_000;

export function SignIn({ reason, onSignedIn }: { reason?: string | undefined; onSignedIn: () => void }) {
  const [login, setLogin] = useState<LoginState>({ state: "idle" });
  const [error, setError] = useState<string | undefined>();
  const [copied, setCopied] = useState(false);
  const signedIn = useRef(onSignedIn);
  signedIn.current = onSignedIn;

  useEffect(() => {
    if (login.state !== "pending") return;
    let stopped = false;
    const timer = setInterval(async () => {
      try {
        const next = await voiceApi.loginPoll();
        if (stopped) return;
        if (next.signedIn) signedIn.current();
        if (next.state !== "pending") setLogin(next);
      } catch {
        // The server blinked; keep polling.
      }
    }, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [login.state]);

  const start = async () => {
    setError(undefined);
    // Opened inside the click so it isn't blocked as a popup; pointed at OpenAI once the code exists.
    const tab = window.open("about:blank", "_blank");
    try {
      const next = await voiceApi.loginStart();
      setLogin(next);
      if (next.state === "pending") {
        if (tab) tab.location.href = next.verificationUrl;
      } else tab?.close();
    } catch (e) {
      tab?.close();
      setError(e instanceof Error ? e.message : "OpenAI sign-in failed.");
    }
  };

  const cancel = async () => {
    setLogin(await voiceApi.loginCancel().catch(() => ({ state: "idle" }) as const));
  };

  const copy = async () => {
    if (login.state !== "pending") return;
    await navigator.clipboard?.writeText(login.userCode).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div style={card}>
      <span style={label}>Sign in</span>
      <h2 style={title}>Connect VERA to ChatGPT</h2>
      <p style={muted}>
        {reason ?? "VERA's voice runs on your ChatGPT subscription."} Your login stays on this Mac; no API key is needed.
      </p>
      {login.state === "pending" ? (
        <>
          <hr style={rule} />
          <span style={label}>Your code</span>
          <div style={code}>{login.userCode}</div>
          <p style={muted}>
            Enter it on{" "}
            <a href={login.verificationUrl} target="_blank" rel="noreferrer" style={link}>
              OpenAI's sign-in page
            </a>
            . The code expires at {new Date(login.expiresAt).toLocaleTimeString()}.
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" onClick={copy} style={quiet}>
              {copied ? "Copied" : "Copy code"}
            </button>
            <button type="button" onClick={cancel} style={quiet}>
              Cancel
            </button>
          </div>
          <span style={{ ...label, color: GOLD }}>
            <span style={dot} /> Waiting for you to finish
          </span>
        </>
      ) : (
        <button type="button" onClick={start} style={primary}>
          Sign in with ChatGPT
        </button>
      )}
      {login.state === "failed" && <p style={problem}>{login.reason}</p>}
      {error && <p style={problem}>{error}</p>}
    </div>
  );
}

const GOLD = "var(--action)";

const card = {
  width: "100%",
  maxWidth: 440,
  boxSizing: "border-box",
  padding: 24,
  borderRadius: "var(--radius-card)",
  background: "var(--surface)",
  color: "var(--ink)",
  display: "grid",
  gap: 12,
  textAlign: "left",
  boxShadow: "var(--card-shadow)",
} as const;
const label = { display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 560, color: "var(--ink-muted)" } as const;
const title = { margin: 0, fontSize: 21, fontWeight: 640, letterSpacing: "-0.015em" } as const;
const muted = { color: "var(--ink-muted)", margin: 0, lineHeight: 1.5, fontSize: 15 } as const;
const rule = { width: "100%", border: 0, borderTop: "1px solid var(--line)", margin: "4px 0" } as const;
const link = { color: GOLD } as const;
const problem = { color: "var(--danger)", margin: 0, fontSize: 14 } as const;
const dot = { width: 6, height: 6, borderRadius: "50%", background: GOLD } as const;
const code = {
  fontSize: 34,
  letterSpacing: "0.18em",
  fontVariantNumeric: "tabular-nums",
  fontFamily: "var(--font-mono)",
  color: "var(--ink)",
  padding: "12px 0",
} as const;
const primary = {
  marginTop: 6,
  minHeight: 44,
  padding: "0 18px",
  borderRadius: 999,
  border: "none",
  background: GOLD,
  color: "var(--action-ink)",
  font: "inherit",
  fontSize: 15,
  fontWeight: 600,
  cursor: "pointer",
} as const;
const quiet = {
  minHeight: 44,
  padding: "0 16px",
  borderRadius: 999,
  border: "none",
  background: "var(--glass-hover)",
  color: "var(--ink)",
  font: "inherit",
  fontSize: 14,
  cursor: "pointer",
} as const;
