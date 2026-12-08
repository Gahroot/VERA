/**
 * VERA's voice in React: state, transcripts, the running investigation and
 * the last result as React state; audio levels as getters (no re-renders).
 */
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { VeraVoiceClient, type VoiceSnapshot } from "./client";

export type { TranscriptEntry, VoiceErrorKind, VoiceSnapshot, VoiceState } from "./client";

export interface VeraVoice extends VoiceSnapshot {
  connect(options?: { microphone?: boolean; seed?: string }): Promise<void>;
  end(): void;
  /** New chat: hang up and clear transcripts, steps and the last result. */
  clearConversation(): void;
  reset(): void;
  sendText(text: string): boolean;
  interrupt(): void;
  setMuted(muted: boolean): void;
  /** Microphone loudness 0..1; read it in an animation frame. */
  inputLevel(): number;
  /** VERA's voice loudness 0..1; read it in an animation frame. */
  outputLevel(): number;
}

export function useVeraVoice(): VeraVoice {
  const client = useMemo(() => new VeraVoiceClient(), []);
  const snapshot = useSyncExternalStore(client.subscribe, () => client.snapshot);
  useEffect(() => () => client.end(), [client]);
  return useMemo(
    () => ({
      ...snapshot,
      connect: (options?: { microphone?: boolean; seed?: string }) => client.connect(options),
      end: () => client.end(),
      clearConversation: () => client.clearConversation(),
      reset: () => client.reset(),
      sendText: (text: string) => client.sendText(text),
      interrupt: () => client.interrupt(),
      setMuted: (muted: boolean) => client.setMuted(muted),
      inputLevel: client.inputLevel,
      outputLevel: client.outputLevel,
    }),
    [client, snapshot],
  );
}
