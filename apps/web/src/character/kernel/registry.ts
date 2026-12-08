/**
 * The registry: what the other modules export, tolerating stubs. Each folder
 * (accessories, transform, swarm, orbit, personality) exports from its own
 * index.ts; until a module lands its exports are simply missing, and VERA
 * runs without it. Nothing here may throw on a missing export.
 */
import * as accessories from "../accessories";
import * as orbit from "../orbit";
import * as personality from "../personality";
import * as swarm from "../swarm";
import * as transform from "../transform";
import type { AccessoryAnim, AccessoryDef, BehaviorTrigger, FormState, KnowledgeObject, MotionMode, PewPainter, TaskView, WorldState } from "./types";

/** The shape Swarm and Orbit share: sync to the world, advance, paint around VERA, hit-test. */
export interface Satellite<H> {
  sync(world: WorldState, t: number): void;
  advance(t: number, dt: number, mode: MotionMode): void;
  paint(P: PewPainter, origin: { x: number; y: number; r: number }, t: number): void;
  hit(x: number, y: number): H | null;
}

type FormPainter = (base: PewPainter, form: FormState, t: number, frame: { cx: number; cy: number; R: number }) => PewPainter;

function pick<T>(mod: object, name: string, ok: (v: unknown) => boolean): T | undefined {
  const v = (mod as Record<string, unknown>)[name];
  return ok(v) ? (v as T) : undefined;
}
const isArr = (v: unknown) => Array.isArray(v);
const isFn = (v: unknown) => typeof v === "function";

/** The accessory library plus personality's own effects (coffee, desk lamp, hum dots, music notes, snow). */
export const ACCESSORIES: AccessoryDef[] = [...(pick<AccessoryDef[]>(accessories, "ACCESSORIES", isArr) ?? []), ...(pick<AccessoryDef[]>(personality, "PERSONALITY_FX", isArr) ?? [])];
const ACC_BY_ID = new Map(ACCESSORIES.map((a) => [a.id, a]));
export function accessoryDef(id: string): AccessoryDef | undefined {
  return ACC_BY_ID.get(id);
}
type StepAccessory = (def: AccessoryDef, a: AccessoryAnim, on: boolean, t: number, dt: number) => boolean;
/** The accessories module's enter spring, or a plain fallback (same contract). */
export const stepAccessory: StepAccessory =
  pick<StepAccessory>(accessories, "stepAccessory", isFn) ??
  ((def, a, on, t, dt) => {
    a.enter += ((on ? 1 : 0) - a.enter) * Math.min(1, dt * 10);
    a.t = t;
    a.age += dt;
    def.update?.(a, dt);
    return on || a.enter > 0.01;
  });

export function isPlayfulAccessory(id: string): boolean {
  return ACC_BY_ID.get(id)?.playful ?? false;
}

/** Every module's triggers (missing ones are skipped). */
export function moduleTriggers(): BehaviorTrigger[] {
  const out: BehaviorTrigger[] = [];
  for (const [mod, name] of [
    [accessories, "accessoryTriggers"],
    [swarm, "swarmTriggers"],
    [orbit, "orbitTriggers"],
    [personality, "personalityTriggers"],
  ] as const) {
    const ts = pick<BehaviorTrigger[]>(mod, name, isArr);
    if (ts) out.push(...ts.filter((t) => t && typeof t.react === "function"));
  }
  return out;
}

export const formPainter: FormPainter | undefined = pick<FormPainter>(transform, "formPainter", isFn);
export const formScale: ((form: FormState) => number) | undefined = pick(transform, "formScale", isFn);

function make<H>(mod: object, name: string): Satellite<H> | null {
  const C = pick<new () => Satellite<H>>(mod, name, isFn);
  if (!C) return null;
  try {
    const s = new C();
    return typeof s.sync === "function" && typeof s.paint === "function" ? s : null;
  } catch (err) {
    console.error(`VERA ${name} failed to start`, err);
    return null;
  }
}

/** Personality's real-input hooks (pokes, keys, transcript, new content); no-ops while the module is a stub. */
export interface PersonalityInput {
  poke(t: number): void;
  key(k: string): void;
  transcript(text: string): void;
  content(anchorId: string): void;
}
const NOOP_INPUT: PersonalityInput = { poke() {}, key() {}, transcript() {}, content() {} };
export const personalityInput: PersonalityInput = pick<PersonalityInput>(personality, "personalityInput", (v) => !!v && typeof (v as PersonalityInput).poke === "function") ?? NOOP_INPUT;

export function makeSwarm(): Satellite<TaskView> | null {
  return make<TaskView>(swarm, "Swarm");
}
export function makeOrbit(): Satellite<KnowledgeObject> | null {
  return make<KnowledgeObject>(orbit, "Orbit");
}
