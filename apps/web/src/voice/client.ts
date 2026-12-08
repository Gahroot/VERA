/**
 * VERA's browser voice client: microphone, WebRTC peer to OpenAI Realtime,
 * the `oai-events` data channel, and the tool bridge to VERA's server.
 * Adapted from pew2's React Native transport for the browser.
 *
 * Framework-free; `useVeraVoice` subscribes to its snapshots. Audio levels
 * are read through getters, never stored in the snapshot, so animation
 * frames don't re-render React.
 */
import type { InvestigationResult, InvestigationStep, ReportDraft } from "@vera/investigation";
import { VoiceApiError, voiceApi } from "./api";
import { compactResult, readLevel } from "./compact";

const CALLS_URL = "https://api.openai.com/v1/realtime/calls";
const OFFER_TIMEOUT_MS = 20_000;
const RECONNECT_DELAYS_MS = [800, 2_000, 4_000];

export type VoiceState = "idle" | "connecting" | "listening" | "thinking" | "speaking" | "error";
export type VoiceErrorKind = "login" | "microphone" | "network" | "openai";

export interface TranscriptEntry {
  id: string;
  role: "user" | "vera";
  text: string;
  final: boolean;
  typed?: boolean;
}

export interface VoiceSnapshot {
  state: VoiceState;
  /** Set when `state` is "error". */
  error?: { kind: VoiceErrorKind; message: string } | undefined;
  /** A non-fatal problem the user should see (a tool failed, OpenAI rejected an event). */
  notice?: string | undefined;
  reconnecting: boolean;
  muted: boolean;
  /** Connected without a microphone: typed questions only. */
  textOnly: boolean;
  model?: string | undefined;
  transcripts: TranscriptEntry[];
  /** The tool running now, if any. */
  activeTool?: string | undefined;
  investigationId?: string | undefined;
  steps: InvestigationStep[];
  /** The report as it is being written (the investigator streams it); the result replaces it. */
  draft?: ReportDraft | undefined;
  lastResult?: InvestigationResult | undefined;
  /** The last tool call that failed (cleared when the next one starts). Never a fake answer. */
  toolError?: { investigationId: string; tool: string; message: string } | undefined;
}

const INITIAL: VoiceSnapshot = { state: "idle", reconnecting: false, muted: false, textOnly: false, transcripts: [], steps: [] };

type RealtimeEvent = Record<string, unknown> & { type?: string };

const str = (value: unknown) => (typeof value === "string" ? value : undefined);
const shortId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;

const MESSAGES = {
  microphone:
    "The microphone is blocked. Allow it in the browser's site settings, or connect without the microphone and type your questions.",
  noMicrophone: "No microphone was found. Connect without the microphone to type your questions.",
  dropped: "The connection to OpenAI dropped and couldn't be restored. Connect again.",
  offer: (status: number) =>
    status === 401 || status === 403
      ? "OpenAI refused the session. Sign in again."
      : status === 429
        ? "OpenAI is busy or out of quota for voice. Try again in a minute."
        : status >= 500
          ? "OpenAI's voice service is having trouble. Try again shortly."
          : `Couldn't start the session with OpenAI (${status}).`,
};

interface Call {
  generation: number;
  pc: RTCPeerConnection;
  channel: RTCDataChannel;
  mic?: MediaStream;
  audio: HTMLAudioElement;
  abort: AbortController;
}

export class VeraVoiceClient {
  private snap: VoiceSnapshot = INITIAL;
  private listeners = new Set<() => void>();
  private call: Call | undefined;
  private generation = 0;
  private wantMic = true;
  /** Context from earlier turns of a reopened conversation, given to every new session before its first response. */
  private seed: string | undefined;
  private ending = false;
  private reconnectAttempt = 0;

  // Turn-taking bookkeeping.
  private responseActive = false;
  private veraAudio = false;
  private pendingTools = 0;
  private createQueued = false;

  // Levels.
  private ctx: AudioContext | undefined;
  private micAnalyser: AnalyserNode | undefined;
  private outAnalyser: AnalyserNode | undefined;
  private micBuffer: Float32Array<ArrayBuffer> | undefined;
  private outBuffer: Float32Array<ArrayBuffer> | undefined;
  private stepSource: EventSource | undefined;

  get snapshot(): VoiceSnapshot {
    return this.snap;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(patch: Partial<VoiceSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** Microphone loudness, 0..1. Cheap; call every animation frame. */
  inputLevel = (): number => (this.snap.muted ? 0 : readLevel(this.micAnalyser, this.micBuffer));
  /** VERA's voice loudness, 0..1. */
  outputLevel = (): number => readLevel(this.outAnalyser, this.outBuffer);

  // ── Connecting ──────────────────────────────────────────────────

  async connect(options: { microphone?: boolean; seed?: string } = {}): Promise<void> {
    if (this.call || this.snap.state === "connecting") return;
    this.wantMic = options.microphone ?? true;
    this.seed = options.seed;
    this.ending = false;
    this.reconnectAttempt = 0;
    this.set({ state: "connecting", error: undefined, notice: undefined, reconnecting: false, textOnly: !this.wantMic });
    // Created inside the click, so the browser lets it run.
    this.ctx ??= new AudioContext();
    void this.ctx.resume().catch(() => {});
    await this.open();
  }

  private async open(): Promise<void> {
    const generation = ++this.generation;
    const stale = () => generation !== this.generation || this.ending;

    let mic: MediaStream | undefined;
    if (this.wantMic) {
      try {
        mic = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      } catch (error) {
        const name = error instanceof DOMException ? error.name : "";
        return this.fail("microphone", name === "NotFoundError" ? MESSAGES.noMicrophone : MESSAGES.microphone);
      }
      if (stale()) return stopTracks(mic);
    }

    let session;
    try {
      session = await voiceApi.session();
    } catch (error) {
      stopTracks(mic);
      if (stale()) return;
      const message = error instanceof Error ? error.message : "Couldn't start a voice session.";
      if (error instanceof VoiceApiError && error.needsLogin) return this.fail("login", message);
      return this.retryOrFail(message);
    }
    if (stale()) return stopTracks(mic);

    const pc = new RTCPeerConnection();
    const audio = new Audio();
    audio.autoplay = true;
    const channel = pc.createDataChannel("oai-events");
    const call: Call = { generation, pc, channel, audio, abort: new AbortController(), ...(mic ? { mic } : {}) };
    this.call = call;
    this.responseActive = false;
    this.veraAudio = false;
    this.pendingTools = 0;
    this.createQueued = false;
    this.set({ model: session.model, muted: false });

    pc.ontrack = (event) => {
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      audio.srcObject = stream;
      void audio.play().catch(() => {});
      this.outAnalyser = this.analyse(stream);
      this.outBuffer = this.outAnalyser ? new Float32Array(this.outAnalyser.fftSize) : undefined;
    };
    if (mic) {
      for (const track of mic.getAudioTracks()) pc.addTrack(track, mic);
      this.micAnalyser = this.analyse(mic);
      this.micBuffer = this.micAnalyser ? new Float32Array(this.micAnalyser.fftSize) : undefined;
    } else {
      pc.addTransceiver("audio", { direction: "recvonly" });
    }

    channel.onopen = () => {
      if (this.call !== call) return;
      this.reconnectAttempt = 0;
      if (this.seed) {
        this.send({ type: "conversation.item.create", item: { type: "message", role: "system", content: [{ type: "input_text", text: this.seed }] } });
      }
      this.set({ state: "listening", reconnecting: false });
    };
    channel.onmessage = (event: MessageEvent) => {
      if (this.call !== call || typeof event.data !== "string") return;
      try {
        this.onEvent(JSON.parse(event.data) as RealtimeEvent);
      } catch {
        // Not JSON: nothing to act on.
      }
    };
    channel.onclose = () => this.dropped(call);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") this.dropped(call);
    };

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const timer = setTimeout(() => call.abort.abort(), OFFER_TIMEOUT_MS);
      const response = await fetch(CALLS_URL, {
        method: "POST",
        body: offer.sdp ?? "",
        headers: { Authorization: `Bearer ${session.clientSecret}`, "Content-Type": "application/sdp" },
        signal: call.abort.signal,
      }).finally(() => clearTimeout(timer));
      if (this.call !== call) return;
      if (!response.ok) {
        this.teardown();
        if (response.status === 401 || response.status === 403) return this.fail("login", MESSAGES.offer(response.status));
        return this.fail("openai", MESSAGES.offer(response.status));
      }
      const sdp = await response.text();
      if (this.call !== call) return;
      await pc.setRemoteDescription({ type: "answer", sdp });
    } catch {
      if (this.call !== call) return;
      this.teardown();
      this.retryOrFail("Couldn't reach OpenAI's voice service.");
    }
  }

  private analyse(stream: MediaStream): AnalyserNode | undefined {
    if (!this.ctx) return undefined;
    try {
      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = 1024;
      this.ctx.createMediaStreamSource(stream).connect(analyser);
      return analyser;
    } catch {
      return undefined;
    }
  }

  /** The live connection went away without us ending it: reconnect with a fresh session. */
  private dropped(call: Call) {
    if (this.call !== call || this.ending) return;
    this.teardown();
    this.retryOrFail(MESSAGES.dropped);
  }

  private retryOrFail(message: string) {
    if (this.ending) return;
    const delay = RECONNECT_DELAYS_MS[this.reconnectAttempt];
    if (delay === undefined) return this.fail("network", message);
    this.reconnectAttempt += 1;
    this.set({ state: "connecting", reconnecting: true, activeTool: undefined });
    const generation = this.generation;
    setTimeout(() => {
      if (generation === this.generation && !this.ending && !this.call) void this.open();
    }, delay);
  }

  private fail(kind: VoiceErrorKind, message: string) {
    this.teardown();
    this.set({ state: "error", error: { kind, message }, reconnecting: false, activeTool: undefined });
  }

  private teardown() {
    const call = this.call;
    this.call = undefined;
    this.micAnalyser = undefined;
    this.outAnalyser = undefined;
    if (!call) return;
    call.abort.abort();
    try {
      call.channel.close();
    } catch {
      // Best-effort.
    }
    try {
      call.pc.close();
    } catch {
      // Best-effort.
    }
    stopTracks(call.mic);
    call.audio.pause();
    call.audio.srcObject = null;
  }

  /** Hang up. Transcripts and the last result stay on screen. */
  end(): void {
    this.ending = true;
    this.generation += 1;
    this.teardown();
    this.stepSource?.close();
    this.stepSource = undefined;
    this.set({ state: "idle", reconnecting: false, activeTool: undefined, error: undefined });
  }

  /** A new chat: hang up and forget this conversation's transcripts, steps and result. */
  clearConversation(): void {
    this.end();
    this.seed = undefined;
    this.set({ transcripts: [], steps: [], lastResult: undefined, investigationId: undefined, toolError: undefined, notice: undefined, error: undefined, state: "idle" });
  }

  /** Clear an error so the UI can offer Connect again. */
  reset(): void {
    if (this.snap.state === "error") this.set({ state: "idle", error: undefined });
  }

  setMuted(muted: boolean): void {
    for (const track of this.call?.mic?.getAudioTracks() ?? []) track.enabled = !muted;
    this.set({ muted });
  }

  // ── Talking ─────────────────────────────────────────────────────

  private send(event: RealtimeEvent): boolean {
    const channel = this.call?.channel;
    if (!channel || channel.readyState !== "open") return false;
    channel.send(JSON.stringify(event));
    return true;
  }

  /** Ask for a reply now, or once the current one (and any tools) finish. */
  private requestResponse() {
    if (this.responseActive || this.pendingTools > 0) {
      this.createQueued = true;
      return;
    }
    this.createQueued = false;
    if (this.send({ type: "response.create" })) this.responseActive = true;
  }

  /** Cut VERA off mid-sentence (barge-in) and listen. */
  interrupt(): void {
    if (!this.call) return;
    if (this.responseActive) this.send({ type: "response.cancel" });
    this.send({ type: "output_audio_buffer.clear" });
    this.createQueued = false;
    this.veraAudio = false;
    if (this.snap.state === "speaking" || this.snap.state === "thinking") {
      this.set({ state: this.pendingTools > 0 ? "thinking" : "listening" });
    }
  }

  /** A typed question over the same data channel. False when not connected. */
  sendText(text: string): boolean {
    const trimmed = text.trim();
    if (!trimmed || !this.call || this.call.channel.readyState !== "open") return false;
    if (this.veraAudio || this.responseActive) this.interrupt();
    const id = shortId("txt");
    const sent = this.send({
      type: "conversation.item.create",
      item: { id, type: "message", role: "user", content: [{ type: "input_text", text: trimmed }] },
    });
    if (!sent) return false;
    this.upsertTranscript(id, "user", trimmed, true, true);
    this.requestResponse();
    this.set({ state: "thinking" });
    return true;
  }

  private upsertTranscript(id: string, role: TranscriptEntry["role"], text: string, final: boolean, typed = false, append = false) {
    const list = this.snap.transcripts;
    const index = list.findIndex((entry) => entry.id === id);
    if (index < 0) {
      this.set({ transcripts: [...list, { id, role, text, final, ...(typed ? { typed } : {}) }] });
      return;
    }
    const current = list[index]!;
    const next = [...list];
    next[index] = { ...current, text: append ? current.text + text : text, final };
    this.set({ transcripts: next });
  }

  private settle() {
    if (this.veraAudio) return this.set({ state: "speaking" });
    this.set({ state: this.pendingTools > 0 || this.responseActive ? "thinking" : "listening" });
  }

  private onEvent(event: RealtimeEvent) {
    switch (event.type) {
      case "input_audio_buffer.speech_started": {
        const itemId = str(event.item_id);
        if (itemId) this.upsertTranscript(itemId, "user", "", false);
        this.veraAudio = false;
        this.set({ state: "listening" });
        break;
      }
      case "input_audio_buffer.speech_stopped":
        this.set({ state: "thinking" });
        break;
      case "conversation.item.input_audio_transcription.delta": {
        const itemId = str(event.item_id);
        if (itemId) this.upsertTranscript(itemId, "user", str(event.delta) ?? "", false, false, true);
        break;
      }
      case "conversation.item.input_audio_transcription.completed": {
        const itemId = str(event.item_id);
        if (itemId) this.upsertTranscript(itemId, "user", (str(event.transcript) ?? "").trim(), true);
        break;
      }
      case "conversation.item.input_audio_transcription.failed": {
        const itemId = str(event.item_id);
        if (itemId) this.upsertTranscript(itemId, "user", "(couldn't transcribe)", true);
        break;
      }
      case "response.created":
        this.responseActive = true;
        this.settle();
        break;
      case "response.output_audio_transcript.delta":
      case "response.output_text.delta": {
        const itemId = str(event.item_id);
        if (itemId) this.upsertTranscript(itemId, "vera", str(event.delta) ?? "", false, false, true);
        break;
      }
      case "response.output_audio_transcript.done":
      case "response.output_text.done": {
        const itemId = str(event.item_id);
        const text = str(event.transcript) ?? str(event.text);
        if (itemId && text !== undefined) this.upsertTranscript(itemId, "vera", text, true);
        break;
      }
      case "output_audio_buffer.started":
        this.veraAudio = true;
        this.set({ state: "speaking" });
        break;
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        this.veraAudio = false;
        this.settle();
        break;
      case "response.function_call_arguments.done": {
        const callId = str(event.call_id);
        const name = str(event.name);
        if (callId && name) void this.runTool(callId, name, str(event.arguments) ?? "{}");
        break;
      }
      case "response.done": {
        this.responseActive = false;
        const response = event.response as { status?: string; status_details?: { error?: { message?: string } } } | undefined;
        if (response?.status === "failed") {
          this.set({ notice: response.status_details?.error?.message ?? "OpenAI couldn't finish that reply." });
        }
        if (this.createQueued && this.pendingTools === 0) this.requestResponse();
        this.settle();
        break;
      }
      case "error": {
        const error = (event.error ?? {}) as { code?: string; message?: string };
        if (error.code === "conversation_already_has_active_response") {
          this.responseActive = true;
          this.createQueued = true;
          break;
        }
        // Cancelling when nothing is playing is harmless.
        if (error.code === "response_cancel_not_active") break;
        this.set({ notice: error.message ?? "OpenAI reported an error." });
        break;
      }
      default:
        break;
    }
  }

  // ── Tools ───────────────────────────────────────────────────────

  private watchSteps(investigationId: string) {
    this.stepSource?.close();
    const source = new EventSource(`/api/investigations/${encodeURIComponent(investigationId)}/steps`);
    this.stepSource = source;
    source.addEventListener("step", (message) => {
      if (this.snap.investigationId !== investigationId) return;
      try {
        const step = JSON.parse((message as MessageEvent<string>).data) as InvestigationStep;
        const steps = this.snap.steps.filter((existing) => existing.seq !== step.seq);
        steps.push(step);
        steps.sort((a, b) => a.seq - b.seq);
        this.set({ steps });
      } catch {
        // A malformed step is skipped.
      }
    });
    source.addEventListener("draft", (message) => {
      if (this.snap.investigationId !== investigationId) return;
      try {
        const draft = JSON.parse((message as MessageEvent<string>).data) as ReportDraft;
        if (draft.investigationId !== investigationId || (this.snap.draft?.investigationId === investigationId && this.snap.draft.version >= draft.version)) return;
        const firstSummary = !!draft.executiveSummary && !(this.snap.draft?.investigationId === investigationId && this.snap.draft.executiveSummary);
        this.set({ draft });
        if (firstSummary) this.previewHeadline(draft);
      } catch {
        // A malformed draft is skipped.
      }
    });
    source.addEventListener("end", () => {
      source.close();
      if (this.stepSource === source) this.stepSource = undefined;
    });
    source.onerror = () => {
      // The server closes the stream after "end"; don't let EventSource retry forever.
      if (source.readyState === EventSource.CLOSED || this.snap.investigationId !== investigationId) source.close();
    };
  }

  /**
   * As soon as the report's summary is written, VERA says its headline in one sentence (an
   * out-of-band reply that leaves the conversation untouched); the full answer follows.
   */
  private previewHeadline(draft: ReportDraft) {
    if (!this.call || this.responseActive || this.veraAudio || this.snap.textOnly) return;
    const line = (draft.headline || draft.executiveSummary || "").replace(/\s+/g, " ").trim().slice(0, 300);
    if (!line) return;
    const sent = this.send({
      type: "response.create",
      response: {
        conversation: "none",
        instructions: `Say exactly one short sentence to the executive, as a preview while the full answer is checked: "${line.replace(/"/g, "'")}". Use the figures exactly as written. Don't add anything else.`,
        metadata: { kind: "report-preview" },
      },
    });
    if (sent) this.responseActive = true;
  }

  private async runTool(callId: string, name: string, rawArgs: string) {
    const call = this.call;
    const investigationId = shortId("inv");
    this.pendingTools += 1;
    this.set({ state: "thinking", activeTool: name, investigationId, steps: [], draft: undefined, toolError: undefined });
    this.watchSteps(investigationId);

    let output: unknown;
    try {
      let args: unknown = {};
      try {
        args = rawArgs ? JSON.parse(rawArgs) : {};
      } catch {
        throw new Error("The tool arguments weren't valid JSON.");
      }
      const response = await fetch(`/api/tools/${encodeURIComponent(name)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ investigationId, args }),
      });
      const body = (await response.json().catch(() => ({}))) as InvestigationResult & { error?: string };
      if (!response.ok) throw new Error(body.error ?? `The ${name} tool failed (${response.status}).`);
      if (this.snap.investigationId === investigationId) this.set({ lastResult: body });
      output = compactResult(body);
    } catch (error) {
      const message = error instanceof Error ? error.message : "The tool failed.";
      if (this.snap.investigationId === investigationId) this.set({ toolError: { investigationId, tool: name, message } });
      output = { error: message, instruction: "Tell the executive this data couldn't be retrieved. Do not guess any figures." };
    }

    // The call this tool belonged to may have dropped meanwhile.
    if (this.call !== call || !call) return;
    this.pendingTools = Math.max(0, this.pendingTools - 1);
    this.send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: callId, output: JSON.stringify(output) } });
    if (this.pendingTools === 0) {
      this.set({ activeTool: undefined });
      this.createQueued = true;
      if (!this.responseActive) this.requestResponse();
    }
    this.settle();
  }
}

function stopTracks(stream: MediaStream | undefined) {
  for (const track of stream?.getTracks() ?? []) track.stop();
}
