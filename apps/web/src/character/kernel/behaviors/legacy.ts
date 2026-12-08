/**
 * The old props (`state`, `prop`, `lookAt`) as user-priority requests, so a
 * host that still drives VERA by props sees exactly what it asked for.
 */
import { PRIORITY, type AccessorySlot, type Behavior, type PoseRequest } from "../types";

export interface LegacyAsk {
  mood: PoseRequest["mood"] | null;
  prop: { slot: AccessorySlot; id: string } | null;
  look: { x: number; y: number } | null;
}

export const LEGACY_SLOT: Record<string, AccessorySlot> = { glasses: "face", magnifier: "hand", calculator: "hand", headset: "head" };

export function legacyProps(read: () => LegacyAsk): Behavior {
  return {
    id: "user.props",
    channels: ["mood", "gaze", "accessory.head", "accessory.face", "accessory.hand"],
    priority: PRIORITY.user,
    interruptible: true,
    modes: ["full", "professional", "reduced"],
    update() {
      const a = read();
      const pose: PoseRequest = {};
      if (a.mood) pose.mood = a.mood;
      if (a.look) pose.gaze = a.look;
      if (a.prop) pose.accessories = { [a.prop.slot]: { id: a.prop.id } };
      return pose;
    },
  };
}
