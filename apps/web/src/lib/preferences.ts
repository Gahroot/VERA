/** Small, non-sensitive per-browser preferences (motion mode). */
import { useSyncExternalStore } from "react";
import type { MotionMode } from "@/character/kernel/types";

const MOTION_KEY = "vera.motion";
const EVENT = "vera-preferences";

export function motionMode(): MotionMode {
  try {
    const v = localStorage.getItem(MOTION_KEY);
    return v === "professional" || v === "reduced" ? v : "full";
  } catch {
    return "full";
  }
}

export function setMotionMode(mode: MotionMode): void {
  try {
    localStorage.setItem(MOTION_KEY, mode);
  } catch {
    // Storage blocked: the choice lasts for this visit.
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function useMotionMode(): MotionMode {
  return useSyncExternalStore(subscribe, motionMode);
}
