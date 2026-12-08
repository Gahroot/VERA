/**
 * VERA's accessory library: everything she wears or holds, in her LED-dot
 * language, plus the triggers that pick one from real app events.
 * See docs/CHARACTER.md and kernel/types.ts (AccessoryDef).
 */
import type { AccessoryDef, AccessorySlot } from "../kernel/types";
import { ACCESSORY_BY_ID } from "./registry";

export { ACCESSORIES, ACCESSORY_BY_ID } from "./registry";
export { accessoryTriggers, makeAccessoryTriggers, type AccessoryTriggerOptions } from "./triggers";
export { makeAccessoryAnim, stepAccessory, makeBodyTracker, trackBody } from "./runtime";

export const ACCESSORY_SLOTS: AccessorySlot[] = ["head", "face", "hand", "body", "orbit", "ground"];

export function accessoryById(id: string): AccessoryDef | undefined {
  return ACCESSORY_BY_ID.get(id);
}
