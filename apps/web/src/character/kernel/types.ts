/**
 * VERA v3: the shared contract for her behaviour system. Every module
 * (kernel, accessories, transforms, swarm, orbit, personality, lab) codes
 * against these types. See docs/CHARACTER.md.
 *
 * Rule zero: operational animation is driven ONLY by real app events
 * (VeraEvent). Nothing here may invent progress, findings or success.
 */
import type { EvidenceRef, InvestigationResult, InvestigationStep, Issue, SourceSystem, TaskRef } from "@vera/investigation";
import type { PewBody, PewFrame, PewMood, PewPainter, PewPalette } from "../engine";

// ───────────────────────── Events (app → VERA) ─────────────────────────

export type VeraEvent =
  | { type: "session"; state: "idle" | "connecting" | "live" | "ended" | "error"; detail?: string }
  | { type: "mic"; on: boolean }
  | { type: "user.speaking"; on: boolean }
  | { type: "vera.speaking"; on: boolean }
  | { type: "investigation.start"; investigationId: string; question?: string; tool?: string }
  | { type: "step"; step: InvestigationStep }
  | { type: "result"; result: InvestigationResult }
  | { type: "tool.error"; investigationId?: string; message: string }
  | { type: "evidence.open"; evidence: EvidenceRef; claimId?: string }
  | { type: "evidence.close" }
  | { type: "visual.focus"; visualId: string; anchorId?: string }
  | { type: "user.typing"; on: boolean }
  | { type: "user.idle"; seconds: number }
  /** The voice model is thinking (generating a reply) without a tool running. Additive (kernel). */
  | { type: "vera.thinking"; on: boolean }
  | { type: "lab"; name: string; payload?: unknown };

export interface VeraBus {
  emit(e: VeraEvent): void;
  on(fn: (e: VeraEvent) => void): () => void;
}

// ───────────────────────── Modes ─────────────────────────

/** full: everything; professional: restrained (no easter eggs, no comedy props, fewer gestures, calmer motion); reduced: prefers-reduced-motion (still poses, crossfades only, no locomotion/particles). */
export type MotionMode = "full" | "professional" | "reduced";

// ───────────────────────── Channels & behaviours ─────────────────────────

/**
 * Independent animation channels. A behaviour claims one or more channels;
 * per channel the highest-priority active behaviour wins, lower ones are
 * suspended (resumed after) or blended where the channel allows.
 */
export type Channel =
  | "mood" // base PewMood (engine)
  | "expression" // layered micro-expressions over the mood face (brow, squint, eye-dart, smile tweak)
  | "gaze" // where the eyes/face look
  | "gesture" // nod, shake, shrug, point, tap, bow…
  | "accessory.head" | "accessory.face" | "accessory.hand" | "accessory.body" | "accessory.orbit" | "accessory.ground"
  | "locomotion" // position in overlay space
  | "form"; // geometry: squash/morph/dissolve/split

export const PRIORITY = {
  ambient: 10, // idle life, curiosity, time-of-day
  personality: 20, // micro-expressions, cursor play, easter eggs
  conversation: 40, // listening/speaking
  operation: 60, // investigating, tasks, evidence (real events)
  alert: 80, // risk, error
  user: 90, // direct manipulation (poke, drag), lab overrides
} as const;

export interface BehaviorContext {
  t: number; // seconds, monotonic
  dt: number;
  mode: MotionMode;
  /** Latest snapshot of what's real in the app (from events). */
  world: WorldState;
  /** Cursor in overlay space (px) or null. */
  cursor: { x: number; y: number } | null;
  /** VERA's own centre and radius in overlay space (px). */
  self: { x: number; y: number; r: number };
  anchors: AnchorRegistry;
  rand(): number; // seeded
}

/** What a behaviour asks for this frame (each field only if it claims that channel). */
export interface PoseRequest {
  mood?: PewMood;
  expression?: Partial<ExpressionLayer>;
  gaze?: { x: number; y: number } | { anchorId: string } | null; // x,y in -1..1 relative to self, or toward an anchor
  gesture?: GestureState;
  accessories?: Partial<Record<AccessorySlot, AccessoryUse | null>>;
  locomotion?: { to: { x: number; y: number } | { anchorId: string; side?: "left" | "right" | "above" | "below" }; speed?: number; scale?: number } | null;
  form?: FormState;
}

export interface Behavior {
  id: string;
  channels: Channel[];
  priority: number;
  /** May a higher priority interrupt it mid-way (true), or must it finish its current beat (false)? */
  interruptible: boolean;
  /** Which modes it runs in. */
  modes: MotionMode[];
  start?(ctx: BehaviorContext): void;
  /** Return the pose for this frame, or "done" to end. */
  update(ctx: BehaviorContext): PoseRequest | "done";
  cancel?(): void;
}

/** A trigger turns events/world into behaviours. Personality, accessories-in-context, etc. register triggers. */
export interface BehaviorTrigger {
  id: string;
  /** Called on every event and once per ~250ms tick; return behaviours to start (the director dedupes by id). */
  react(e: VeraEvent | { type: "tick" }, ctx: BehaviorContext): Behavior[] | void;
}

// ───────────────────────── Expressions & gestures ─────────────────────────

export interface ExpressionLayer {
  browL: number; // -1 frown .. +1 raised
  browR: number;
  squintL: number; // 0..1
  squintR: number;
  smile: number; // -1..1 added to the mood's mouth
  eyeDart: { x: number; y: number }; // quick saccade offset
  blink: number; // 0 open .. 1 closed (forced blink)
  glowBoost: number; // 0..1 brighter LEDs (delight)
  tint: "none" | "alert" | "good";
}

export type GestureState =
  | { kind: "nod"; amount: number }
  | { kind: "shake"; amount: number }
  | { kind: "shrug"; amount: number }
  | { kind: "tilt"; angle: number }
  | { kind: "point"; toward: { x: number; y: number } | { anchorId: string }; amount: number }
  | { kind: "bounce"; amount: number }
  | { kind: "lean"; x: number; y: number };

// ───────────────────────── Accessories ─────────────────────────

export type AccessorySlot = "head" | "face" | "hand" | "body" | "orbit" | "ground";

export interface AccessoryUse {
  id: string; // AccessoryDef.id
  /** Accessory-specific animation param, e.g. digits for the calculator, open 0..1 for the umbrella. */
  params?: Record<string, number | string>;
}

/** Live animation state the kernel keeps per worn accessory. */
export interface AccessoryAnim {
  enter: number; // 0..1 (spring, may overshoot >1 for pop)
  age: number; // seconds since it appeared
  t: number;
  params: Record<string, number | string>;
  /** -1..1 body motion to react to (e.g. hat lags a hop). */
  bodyVel: { x: number; y: number };
}

export interface AccessoryDef {
  id: string;
  label: string;
  slot: AccessorySlot;
  /** Hidden in professional mode? */
  playful: boolean;
  /** When it's contextually appropriate (for docs + lab + context triggers). */
  contexts: string[];
  /** Paint in VERA's LED-dot language, anchored to the face/body via F; scale with F.R. */
  paint(F: PewFrame, a: AccessoryAnim, pal: PewPalette, P: PewPainter): void;
  /** Optional per-frame state update (independent animation). */
  update?(a: AccessoryAnim, dt: number): void;
}

// ───────────────────────── Form (geometry, particles, split) ─────────────────────────

export type FormState =
  | { kind: "body" } // normal
  | { kind: "squash"; sx: number; sy: number }
  | { kind: "dissolve"; progress: number; seed?: number } // 0 body .. 1 particles gone
  | { kind: "reconstruct"; progress: number; seed?: number } // 0 particles .. 1 body
  | { kind: "split"; count: number; progress: number } // 0 one VERA .. 1 `count` minis around her
  | { kind: "merge"; count: number; progress: number }
  | { kind: "morph"; shape: "sphere" | "card" | "ring" | "beacon"; progress: number };

// ───────────────────────── Space (overlay, anchors) ─────────────────────────

export interface AnchorRegistry {
  /** DOM elements marked data-vera-anchor="id" (overlay px rects). */
  get(id: string): DOMRectReadOnly | null;
  list(): string[];
}

// ───────────────────────── Real-world snapshot ─────────────────────────

export interface TaskView {
  id: string;
  label: string;
  tool?: string;
  phase: TaskRef["phase"];
  stepsDone: number;
  currentStep?: string;
  system?: SourceSystem;
  startedAt: number;
  endedAt?: number;
}

export interface KnowledgeObject {
  id: string; // stable: evidence id, or `${system}:${recordType}` while reading
  kind: "document" | "ledger" | "board" | "table" | "chart";
  system: SourceSystem;
  label: string;
  evidenceId?: string;
  /** reading: a step is reading this source now; read: done; cited: a claim in the result cites it. */
  state: "reading" | "read" | "cited";
  since: number;
}

export interface WorldState {
  session: "idle" | "connecting" | "live" | "ended" | "error";
  micOn: boolean;
  userSpeaking: boolean;
  veraSpeaking: boolean;
  investigation: null | { id: string; question?: string; tool?: string; startedAt: number };
  steps: InvestigationStep[];
  tasks: TaskView[];
  knowledge: KnowledgeObject[];
  result: InvestigationResult | null;
  materialIssues: Issue[];
  conflict: boolean;
  evidenceOpen: EvidenceRef | null;
  lastEventAt: number;
  /** Additive (kernel): the voice model is thinking without a tool running. */
  veraThinking?: boolean;
  /** Additive (kernel): the last tool error (real), cleared by the next investigation. */
  toolError?: { investigationId?: string; message: string; at: number } | null;
}

export type { EvidenceRef, InvestigationResult, InvestigationStep, PewBody, PewFrame, PewMood, PewPainter, PewPalette };
