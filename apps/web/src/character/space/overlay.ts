/**
 * The overlay canvas VERA travels and points in, and where her minis and
 * orbiters are drawn. It covers only her world: the element marked
 * `data-vera-bounds` (the Ask stage), or the viewport when there is none,
 * following it live (resize, scroll, panels opening, the sidebar collapsing),
 * and clips out anything marked `data-vera-exclude` inside it (the floating
 * header capsule). Drawing stays in client px: the context is translated by
 * the bounds' origin, so callers never think about where the canvas sits.
 * Decorative (aria-hidden); pointer-events none except while the pointer is
 * over a hit target (a mini or an orbiter).
 */
import { createCanvasPainter, type CanvasPainter } from "../canvasPainter";

/** A rectangle in client px. */
export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The element VERA's world is confined to, if any. */
export function boundsElement(): Element | null {
  return typeof document === "undefined" ? null : document.querySelector("[data-vera-bounds]");
}

/** The bounds rect (client px): the marked element's visible part, else the viewport. */
export function measureBounds(): Bounds {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const el = boundsElement();
  if (!el) return { x: 0, y: 0, w: vw, h: vh };
  const r = el.getBoundingClientRect();
  const x = Math.max(0, r.left);
  const y = Math.max(0, r.top);
  return { x, y, w: Math.max(0, Math.min(vw, r.right) - x), h: Math.max(0, Math.min(vh, r.bottom) - y) };
}

export class Overlay {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly painter: CanvasPainter;
  /** The bounds (client px); the canvas covers exactly this. */
  x = 0;
  y = 0;
  w = 0;
  h = 0;
  dpr = 1;
  /** Did the last frame draw anything (so an empty frame clears once, then idles)? */
  private drawn = false;
  /** Rects to clip out (client px), re-read with the bounds. */
  private holes: Bounds[] = [];
  /** A clip is pushed (restored before the next clear: clearRect obeys the clip). */
  private clipped = false;

  constructor() {
    const c = document.createElement("canvas");
    c.setAttribute("aria-hidden", "true");
    c.className = "vera-overlay";
    Object.assign(c.style, { position: "fixed", left: "0", top: "0", width: "0", height: "0", pointerEvents: "none", zIndex: "40" });
    document.body.appendChild(c);
    this.canvas = c;
    this.ctx = c.getContext("2d")!;
    this.painter = createCanvasPainter(this.ctx);
    this.resize();
  }

  /** Follow the bounds element (cheap: one rect read; touches the canvas only when it changed). */
  resize(): void {
    const b = measureBounds();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const holes: Bounds[] = [];
    document.querySelectorAll("[data-vera-exclude]").forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.right > b.x && r.left < b.x + b.w && r.bottom > b.y && r.top < b.y + b.h) holes.push({ x: r.left, y: r.top, w: r.width, h: r.height });
    });
    const holesChanged = holes.length !== this.holes.length || holes.some((h, i) => h.x !== this.holes[i]!.x || h.y !== this.holes[i]!.y || h.w !== this.holes[i]!.w || h.h !== this.holes[i]!.h);
    this.holes = holes;
    if (b.x === this.x && b.y === this.y && b.w === this.w && b.h === this.h && dpr === this.dpr) {
      if (holesChanged) this.drawn = true; // force a clear on the next empty frame
      return;
    }
    this.x = b.x;
    this.y = b.y;
    this.w = b.w;
    this.h = b.h;
    this.dpr = dpr;
    const s = this.canvas.style;
    s.left = `${b.x}px`;
    s.top = `${b.y}px`;
    s.width = `${b.w}px`;
    s.height = `${b.h}px`;
    this.canvas.width = Math.max(1, Math.round(b.w * dpr));
    this.canvas.height = Math.max(1, Math.round(b.h * dpr));
    this.clipped = false; // resizing resets the context
    this.drawn = false;
  }

  /** Start a frame; returns false when there's nothing to draw and the canvas is already clear. */
  begin(needed: boolean): boolean {
    this.resize();
    if (this.clipped) {
      this.ctx.restore();
      this.clipped = false;
    }
    if (!needed || this.w <= 0 || this.h <= 0) {
      if (this.drawn) {
        this.painter.begin(this.dpr);
        this.drawn = false;
      }
      return false;
    }
    this.painter.begin(this.dpr);
    const c = this.ctx;
    c.save();
    this.clipped = true;
    // Client px in, canvas px out; nothing outside the bounds or inside a hole paints.
    c.translate(-this.x, -this.y);
    c.beginPath();
    c.rect(this.x, this.y, this.w, this.h);
    for (const h of this.holes) c.rect(h.x, h.y, h.w, h.h);
    c.clip("evenodd");
    this.drawn = true;
    return true;
  }

  /** Is the client point inside the drawable area (so a hit test may claim it)? */
  contains(x: number, y: number): boolean {
    if (x < this.x || y < this.y || x > this.x + this.w || y > this.y + this.h) return false;
    return !this.holes.some((h) => x >= h.x && y >= h.y && x <= h.x + h.w && y <= h.y + h.h);
  }

  interactive(on: boolean): void {
    const pe = on ? "auto" : "none";
    if (this.canvas.style.pointerEvents !== pe) {
      this.canvas.style.pointerEvents = pe;
      this.canvas.style.cursor = on ? "pointer" : "";
    }
  }

  destroy(): void {
    this.canvas.remove();
  }
}
