/**
 * Locomotion, pure: where VERA may stand beside an anchor without covering
 * content, and how she gets there (Pew-style: a glide in little hops, a
 * stretch along the way, a squash on landing). No DOM.
 */
import { springTo, type Spring } from "../kernel/spring";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export type Side = "left" | "right" | "above" | "below";

const GAP = 30;
const MARGIN = 8;

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

/**
 * The centre of a `size`×`size` spot beside `target`: the requested side first,
 * then right, left; inside the viewport (her bounds; origin 0,0 unless given) and clear of every
 * obstacle (other anchored content). Null when no side is free: she stays home.
 */
export function chooseSpot(target: Box, size: number, viewport: { x?: number; y?: number; width: number; height: number }, obstacles: Box[], prefer?: Side): { x: number; y: number; side: Side } | null {
  // Beside, in the margin: above/below only when asked for (they'd sit in the reading column).
  const vx = viewport.x ?? 0;
  const vy = viewport.y ?? 0;
  const vr = vx + viewport.width;
  const vb = vy + viewport.height;
  const order: Side[] = [...(prefer ? [prefer] : []), "right", "left"];
  // Aim at the visible part of the target.
  const top = Math.max(target.y, vy + MARGIN);
  const bottom = Math.min(target.y + target.height, vb - MARGIN);
  const cy = bottom > top ? (top + bottom) / 2 : target.y + target.height / 2;
  const cx = target.x + target.width / 2;
  const h = size / 2;
  for (const side of order) {
    let x: number;
    let y: number;
    if (side === "right" || side === "left") {
      x = side === "right" ? target.x + target.width + GAP + h : target.x - GAP - h;
      y = Math.min(Math.max(cy, vy + h + MARGIN), vb - h - MARGIN);
    } else {
      y = side === "below" ? target.y + target.height + GAP + h : target.y - GAP - h;
      x = Math.min(Math.max(cx, vx + h + MARGIN), vr - h - MARGIN);
    }
    const box = { x: x - h, y: y - h, width: size, height: size };
    if (box.x < vx + MARGIN || box.y < vy + MARGIN || box.x + size > vr - MARGIN || box.y + size > vb - MARGIN) continue;
    if (overlaps(box, target) || obstacles.some((o) => overlaps(box, o))) continue;
    return { x, y, side };
  }
  return null;
}

/** VERA's body in flight: position, scale, hop and squash. */
export class Glide {
  x: Spring;
  y: Spring;
  s: Spring;
  /** Hop height (px, up) and the squash/stretch to paint with. */
  hop = 0;
  sx = 1;
  sy = 1;
  private hopPh = 0;
  private land = 0;
  private landV = 0;
  private wasMoving = false;

  constructor(x: number, y: number, scale = 1) {
    this.x = { x, v: 0 };
    this.y = { x: y, v: 0 };
    this.s = { x: scale, v: 0 };
  }

  get speed(): number {
    return Math.hypot(this.x.v, this.y.v);
  }

  /** Snap (a resize, or reduced motion). */
  jump(x: number, y: number, scale: number): void {
    this.x = { x, v: 0 };
    this.y = { x: y, v: 0 };
    this.s = { x: scale, v: 0 };
    this.hop = 0;
    this.sx = this.sy = 1;
  }

  /** Advance toward (tx, ty, scale); `size` is her painted box (px) for the hop height. */
  step(tx: number, ty: number, scale: number, size: number, dt: number): void {
    const px = this.x.x;
    const py = this.y.x;
    springTo(this.x, tx, 4.6, dt);
    springTo(this.y, ty, 4.6, dt);
    springTo(this.s, scale, 5.5, dt);
    const moved = Math.hypot(this.x.x - px, this.y.x - py);
    const sp = this.speed;
    const moving = sp > 60;
    // Little hops along the way, one per ~110 px; none when nearly still.
    this.hopPh += moved / 110;
    this.hop = Math.abs(Math.sin(this.hopPh * Math.PI)) * Math.min(1, sp / 400) * size * 0.14;
    if (this.wasMoving && !moving) this.landV -= 5;
    this.wasMoving = moving;
    // Landing squash: a damped wobble.
    this.landV += (-this.land * 160 - this.landV * 14) * dt;
    this.land += this.landV * dt;
    const stretch = Math.min(0.2, sp / 2600);
    this.sx = 1 - stretch * 0.35 - this.land * 0.12;
    this.sy = 1 + stretch * 0.5 + this.land * 0.18;
  }

  settled(tx: number, ty: number, scale: number): boolean {
    return Math.hypot(this.x.x - tx, this.y.x - ty) < 1.5 && Math.abs(this.s.x - scale) < 0.01 && this.speed < 8;
  }
}
