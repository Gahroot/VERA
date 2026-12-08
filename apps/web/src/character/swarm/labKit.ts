/**
 * Lab-only helpers shared by the transform and swarm lab sections: a canvas
 * painter with text (until the kernel's canvasPainter grows text/measure),
 * and a painter that scales VERA's box about her ground point (formScale).
 */
import { createCanvasPainter, type CanvasPainter } from "../canvasPainter";
import type { PewPainter, RGB } from "../engine";
import type { SwarmTextPainter } from "./index";

export type LabPainter = CanvasPainter & SwarmTextPainter;

export function createLabPainter(ctx: CanvasRenderingContext2D): LabPainter {
  const base = createCanvasPainter(ctx) as CanvasPainter & Partial<SwarmTextPainter>;
  if (typeof base.text === "function") return base as LabPainter;
  const font = (size: number) => `500 ${size.toFixed(1)}px Inter, system-ui, sans-serif`;
  const widths = new Map<string, number>();
  return Object.assign(base, {
    text(x: number, y: number, s: string, size: number, c: RGB, a: number, align: "left" | "center" | "right") {
      ctx.globalAlpha = Math.max(0, Math.min(1, a));
      ctx.fillStyle = `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;
      ctx.font = font(size);
      ctx.textAlign = align;
      ctx.textBaseline = "middle";
      ctx.fillText(s, x, y);
    },
    measure(s: string, size: number) {
      const key = `${size.toFixed(1)}|${s}`;
      let w = widths.get(key);
      if (w === undefined) {
        if (widths.size > 2000) widths.clear();
        ctx.font = font(size);
        w = ctx.measureText(s).width;
        widths.set(key, w);
      }
      return w;
    },
  });
}

/** Draw a paintPew box scaled by `k` about (ax, ay) and moved to (ox, oy). Reused instance. */
export class BoxPainter implements PewPainter {
  P: PewPainter;
  ax = 0;
  ay = 0;
  ox = 0;
  oy = 0;
  k = 1;
  private pts: number[] = [];
  constructor(P: PewPainter) {
    this.P = P;
  }
  private X(x: number) {
    return this.ox + (x - this.ax) * this.k;
  }
  private Y(y: number) {
    return this.oy + (y - this.ay) * this.k;
  }
  private map(p: number[]) {
    const o = this.pts;
    o.length = p.length;
    for (let i = 0; i + 1 < p.length; i += 2) {
      o[i] = this.X(p[i]!);
      o[i + 1] = this.Y(p[i + 1]!);
    }
    return o;
  }
  dot(x: number, y: number, r: number, c: RGB, a: number) {
    this.P.dot(this.X(x), this.Y(y), r * this.k, c, a);
  }
  glow(x: number, y: number, r: number, c: RGB, a: number) {
    this.P.glow(this.X(x), this.Y(y), r * this.k, c, a);
  }
  oval(cx: number, cy: number, rx: number, ry: number, rot: number, c: RGB, a: number, g: number, gc: RGB) {
    this.P.oval(this.X(cx), this.Y(cy), rx * this.k, ry * this.k, rot, c, a, g * this.k, gc);
  }
  line(p: number[], w: number, c: RGB, a: number, g: number, gc: RGB) {
    this.P.line(this.map(p), w * this.k, c, a, g * this.k, gc);
  }
  poly(p: number[], c: RGB, a: number) {
    this.P.poly(this.map(p), c, a);
  }
  shadow(cx: number, cy: number, w: number, h: number, a: number) {
    this.P.shadow(this.X(cx), this.Y(cy), w * this.k, h * this.k, a);
  }
}
