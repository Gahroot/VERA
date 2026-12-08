/**
 * One voice for the whole workspace, so a session survives moving between pages and the
 * header can show its state. `?demo=mock` (remembered for this tab; `?demo=live` clears it)
 * swaps in the mock voice: recorded results, simulated levels, no server or microphone.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useMockVoice } from "@/app/useMockVoice";
import { voiceApi, type VoiceStatus } from "./api";
import { useVeraVoice, type VeraVoice } from "./useVeraVoice";

const DEMO_KEY = "vera.demo";

function readMock(): boolean {
  const demo = new URLSearchParams(location.search).get("demo");
  try {
    if (demo === "mock") sessionStorage.setItem(DEMO_KEY, "mock");
    if (demo === "live") sessionStorage.removeItem(DEMO_KEY);
    return sessionStorage.getItem(DEMO_KEY) === "mock";
  } catch {
    return demo === "mock";
  }
}

/** Mock mode is fixed for the page load. */
export const MOCK_MODE = readMock();

export interface VoiceContextValue {
  voice: VeraVoice;
  mock: boolean;
  /** Sign-in status from the server; undefined while loading (always "signed in" in mock mode). */
  status: VoiceStatus | undefined;
  statusError: string | undefined;
  refreshStatus: () => void;
}

const VoiceContext = createContext<VoiceContextValue | null>(null);

export function useVoice(): VoiceContextValue {
  const v = useContext(VoiceContext);
  if (!v) throw new Error("useVoice must be used inside VoiceProvider");
  return v;
}

function useStatus(enabled: boolean) {
  const [status, setStatus] = useState<VoiceStatus | undefined>();
  const [statusError, setStatusError] = useState<string | undefined>();
  const refreshStatus = useCallback(() => {
    if (!enabled) return;
    voiceApi
      .status()
      .then((next) => {
        setStatus(next);
        setStatusError(undefined);
      })
      .catch((error: unknown) => setStatusError(error instanceof Error ? error.message : String(error)));
  }, [enabled]);
  useEffect(refreshStatus, [refreshStatus]);
  return { status, statusError, refreshStatus };
}

const MOCK_STATUS: VoiceStatus = { signedIn: true, model: "mock", voice: "mock", login: { state: "idle" } };

function LiveVoiceProvider({ children }: { children: ReactNode }) {
  const voice = useVeraVoice();
  const { status, statusError, refreshStatus } = useStatus(true);
  // An expired or refused login mid-session: check sign-in again.
  useEffect(() => {
    if (voice.error?.kind === "login") refreshStatus();
  }, [voice.error?.kind, refreshStatus]);
  const value = useMemo(() => ({ voice, mock: false, status, statusError, refreshStatus }), [voice, status, statusError, refreshStatus]);
  return <VoiceContext.Provider value={value}>{children}</VoiceContext.Provider>;
}

function MockVoiceProvider({ children }: { children: ReactNode }) {
  const voice = useMockVoice();
  const value = useMemo(() => ({ voice, mock: true, status: MOCK_STATUS, statusError: undefined, refreshStatus: () => undefined }), [voice]);
  return <VoiceContext.Provider value={value}>{children}</VoiceContext.Provider>;
}

export function VoiceProvider({ children }: { children: ReactNode }) {
  return MOCK_MODE ? <MockVoiceProvider>{children}</MockVoiceProvider> : <LiveVoiceProvider>{children}</LiveVoiceProvider>;
}
