import type { ExpressionLayer } from "./types";

/** The neutral expression: nothing layered over the mood's face. */
export const NEUTRAL_EXPRESSION: Readonly<ExpressionLayer> = Object.freeze({
  browL: 0,
  browR: 0,
  squintL: 0,
  squintR: 0,
  smile: 0,
  eyeDart: Object.freeze({ x: 0, y: 0 }),
  blink: 0,
  glowBoost: 0,
  tint: "none",
});

export function neutralExpression(): ExpressionLayer {
  return { ...NEUTRAL_EXPRESSION, eyeDart: { x: 0, y: 0 } };
}

/** Is this layer close enough to neutral that the painter can skip it? */
export function isNeutral(x: ExpressionLayer, eps = 0.02): boolean {
  return (
    Math.abs(x.browL) < eps &&
    Math.abs(x.browR) < eps &&
    x.squintL < eps &&
    x.squintR < eps &&
    Math.abs(x.smile) < eps &&
    Math.abs(x.eyeDart.x) < eps &&
    Math.abs(x.eyeDart.y) < eps &&
    x.blink < eps &&
    x.glowBoost < eps &&
    x.tint === "none"
  );
}
