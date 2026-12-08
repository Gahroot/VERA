/**
 * Pew's painter interface on Canvas 2D: the web port of `skiaPainter` in
 * pew2's `Pew.tsx`.
 *
 * Skia's blurred-circle halo (BlendMode.Plus, a mask-filter blur of r×0.45 on
 * a circle of r×0.55) becomes a cached soft sprite drawn additively
 * ("lighter"), one per quantised colour, which is what keeps a thousand-dot
 * body well inside a frame. Dots, ovals, lines and polygons draw normally,
 * as Pew's fill and stroke paints do.
 */
import type { PewPainter, RGB } from "./engineBody";

const SPRITE = 64;
const sprites = new Map<number, HTMLCanvasElement | OffscreenCanvas>();

function makeCanvas(w: number, h: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  return Object.assign(document.createElement("canvas"), { width: w, height: h });
}

/** A soft round halo in one colour: Skia's blurred circle, pre-rendered. */
function haloSprite(c: RGB): HTMLCanvasElement | OffscreenCanvas {
  const r = Math.max(0, Math.min(255, c[0])) >> 3;
  const g = Math.max(0, Math.min(255, c[1])) >> 3;
  const b = Math.max(0, Math.min(255, c[2])) >> 3;
  const key = (r << 10) | (g << 5) | b;
  let s = sprites.get(key);
  if (s) return s;
  if (sprites.size > 600) sprites.clear();
  s = makeCanvas(SPRITE, SPRITE);
  const ctx = s.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (ctx) {
    const col = `${(r << 3) | 4},${(g << 3) | 4},${(b << 3) | 4}`;
    const h = SPRITE / 2;
    // A Gaussian-like falloff of one colour (alpha only; no hue change).
    const grad = ctx.createRadialGradient(h, h, 0, h, h, h);
    // In units of the halo radius r, the sprite spans 1.6r: a disc of 0.55r
    // blurred by 0.45r, as Skia's mask filter does.
    for (let i = 0; i <= 12; i++) {
      const x = i / 12;
      const d = x * 1.6;
      const v = d < 0.3 ? 0.85 : 0.85 * Math.exp(-((d - 0.3) ** 2) / (2 * 0.42 * 0.42));
      grad.addColorStop(x, `rgba(${col},${(v * (1 - x * x)).toFixed(4)})`);
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, SPRITE, SPRITE);
  }
  sprites.set(key, s);
  return s;
}

function css(c: RGB): string {
  return `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;
}
function clamp01(a: number): number {
  return a < 0 ? 0 : a > 1 ? 1 : a;
}

export interface CanvasPainter extends PewPainter {
  /** Clear and set up a frame of `size` CSS pixels at `dpr`. */
  begin(dpr: number): void;
  /** Text for chip labels (the swarm's SwarmTextPainter): monospace caps, centred vertically on y. */
  text(x: number, y: number, s: string, size: number, c: RGB, a: number, align: "left" | "center" | "right"): void;
  measure(s: string, size: number): number;
}

const FONT = 'ui-monospace, "Geist Mono", "SF Mono", Menlo, monospace';

export function createCanvasPainter(ctx: CanvasRenderingContext2D): CanvasPainter {
  const path = (pts: number[], close: boolean) => {
    ctx.beginPath();
    ctx.moveTo(pts[0]!, pts[1]!);
    for (let i = 2; i + 1 < pts.length; i += 2) ctx.lineTo(pts[i]!, pts[i + 1]!);
    if (close) ctx.closePath();
  };
  const halo = (x: number, y: number, r: number, c: RGB, a: number) => {
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = clamp01(a);
    const R = r * 1.6;
    ctx.drawImage(haloSprite(c), x - R, y - R, R * 2, R * 2);
    ctx.globalCompositeOperation = "source-over";
  };
  return {
    begin(dpr) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
    },
    dot(x, y, r, c, a) {
      if (r <= 0.05 || a <= 0.01) return;
      ctx.globalAlpha = clamp01(a);
      ctx.fillStyle = css(c);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    },
    glow(x, y, r, c, a) {
      if (r <= 0.1 || a <= 0.01) return;
      halo(x, y, r, c, a);
    },
    oval(cx, cy, rx, ry, rot, c, a, glowR, gc) {
      if (rx <= 0.05 || ry <= 0.05) return;
      if (glowR > 0) {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(rot);
        halo(0, 0, Math.max(rx, ry) + glowR, gc, a * 0.9);
        ctx.restore();
      }
      ctx.globalAlpha = clamp01(a);
      ctx.fillStyle = css(c);
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, rot, 0, Math.PI * 2);
      ctx.fill();
    },
    line(pts, width, c, a, glowR, gc) {
      if (pts.length < 4 || a <= 0.01) return;
      path(pts, false);
      if (glowR > 0) {
        // Skia's blurred wide stroke: two soft additive passes.
        ctx.globalCompositeOperation = "lighter";
        ctx.strokeStyle = css(gc);
        ctx.globalAlpha = clamp01(a * 0.16);
        ctx.lineWidth = width + glowR * 1.4;
        ctx.stroke();
        ctx.globalAlpha = clamp01(a * 0.3);
        ctx.lineWidth = width * 1.6 + glowR * 0.4;
        ctx.stroke();
        ctx.globalCompositeOperation = "source-over";
      }
      ctx.globalAlpha = clamp01(a);
      ctx.strokeStyle = css(c);
      ctx.lineWidth = width;
      ctx.stroke();
    },
    poly(pts, c, a) {
      if (pts.length < 6 || a <= 0.01) return;
      path(pts, true);
      ctx.globalAlpha = clamp01(a);
      ctx.fillStyle = css(c);
      ctx.fill();
    },
    text(x, y, str, size, c, a, align) {
      if (!str || a <= 0.01 || size < 1) return;
      ctx.globalAlpha = clamp01(a);
      ctx.fillStyle = css(c);
      ctx.font = `${size.toFixed(1)}px ${FONT}`;
      ctx.textAlign = align;
      ctx.textBaseline = "middle";
      ctx.fillText(str, x, y);
    },
    measure(str, size) {
      ctx.font = `${size.toFixed(1)}px ${FONT}`;
      return ctx.measureText(str).width;
    },
    shadow(cx, cy, w, h, a) {
      if (w <= 0.1 || a <= 0.01) return;
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.translate(cx, cy);
      ctx.scale(1, (h * 0.6) / (w * 0.85));
      const r = w * 0.85 + h * 0.8;
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
      g.addColorStop(0, `rgba(0,0,0,${a})`);
      g.addColorStop(0.6, `rgba(0,0,0,${a * 0.6})`);
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.fillRect(-r, -r, r * 2, r * 2);
      ctx.restore();
    },
  };
}
