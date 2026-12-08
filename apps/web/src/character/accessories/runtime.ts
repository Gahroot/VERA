/**
 * The live side of an accessory: its enter spring (pop in with overshoot,
 * quicker exit without undershoot, as veraLife `advanceProps`), its age and
 * clock, and the body velocity it reacts to. The kernel keeps one
 * AccessoryAnim per worn accessory; the lab drives them with these helpers.
 *
 * bodyVel convention: the body centre's on-screen velocity in body radii per
 * second, divided by 4 and clamped to -1..1; x right, y UP.
 */
import { clamp } from "../engineBody";
import type { PewFrame } from "../enginePaint";
import type { AccessoryAnim, AccessoryDef } from "../kernel/types";

export function makeAccessoryAnim(params: Record<string, number | string> = {}): AccessoryAnim {
  return { enter: 0, age: 0, t: 0, params: { ...params, _ev: 0 }, bodyVel: { x: 0, y: 0 } };
}

/**
 * Advance one worn accessory: spring `enter` toward `on` (1 shown, 0 gone),
 * tick its clocks, run its own `update`. Returns false once it has fully exited.
 */
export function stepAccessory(def: AccessoryDef, a: AccessoryAnim, on: boolean, t: number, dt: number): boolean {
  const h = clamp(dt, 0.001, 1 / 30);
  const target = on ? 1 : 0;
  const k = on ? 260 : 380;
  const c = on ? 13 : 30;
  let v = typeof a.params._ev === "number" ? a.params._ev : 0;
  v += ((target - a.enter) * k - v * c) * h;
  a.enter += v * h;
  if (!on && a.enter < 0.01) {
    a.enter = 0;
    v = 0;
  }
  a.params._ev = v;
  a.t = t;
  a.age += dt;
  def.update?.(a, dt);
  return on || a.enter > 0;
}

/** Track the body's velocity across frames (bodyVel convention above). */
export interface BodyTracker {
  x: number;
  y: number;
  vx: number;
  vy: number;
  ready: boolean;
}
export function makeBodyTracker(): BodyTracker {
  return { x: 0, y: 0, vx: 0, vy: 0, ready: false };
}
export function trackBody(T: BodyTracker, F: PewFrame, dt: number): { x: number; y: number } {
  if (T.ready && dt > 0) {
    const k = Math.min(1, dt * 30);
    T.vx += ((F.cx - T.x) / F.R / dt / 4 - T.vx) * k;
    T.vy += (-(F.cy - T.y) / F.R / dt / 4 - T.vy) * k;
  }
  T.x = F.cx;
  T.y = F.cy;
  T.ready = true;
  return { x: clamp(T.vx, -1, 1), y: clamp(T.vy, -1, 1) };
}
