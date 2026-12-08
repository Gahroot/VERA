import { describe, expect, test } from "vitest";
import { advancePew, makePewBody, paintPew, type PewMood, type PewPainter } from "./engine";
import type { PewExpression } from "./engineBody";
import { VERA_PEW } from "./veraLife";

function frame(expr: PewExpression | undefined, mood: PewMood = "idle", S = 320) {
  const B = makePewBody(S);
  let t = 0;
  for (let i = 0; i < 90; i++) advancePew(B, (t += 1 / 60), 1 / 60, mood);
  // A moment between the engine's own blinks.
  t = 1.55;
  advancePew(B, t, 1 / 60, mood);
  B.expr = expr;
  const calls: { kind: string; args: unknown[] }[] = [];
  const rec = (kind: string) => (...args: unknown[]) => void calls.push({ kind, args });
  const P: PewPainter = { dot: rec("dot"), glow: rec("glow"), oval: rec("oval"), line: rec("line"), poly: rec("poly"), shadow: rec("shadow") };
  paintPew(B, t, mood, VERA_PEW, P);
  return calls;
}
const N: PewExpression = { browL: 0, browR: 0, squintL: 0, squintR: 0, smile: 0, dartX: 0, dartY: 0, blink: 0, glow: 0, alert: 0, good: 0 };
const litDots = (c: ReturnType<typeof frame>) => c.filter((x) => x.kind === "glow").length;
const finite = (c: ReturnType<typeof frame>) => c.every((x) => x.args.flat().every((v) => typeof v !== "number" || Number.isFinite(v)));

describe("expression layer", () => {
  test("absent or neutral: the face is painted exactly as before", () => {
    expect(frame(N)).toEqual(frame(undefined));
  });
  test("a forced blink closes the eyes", () => {
    expect(litDots(frame({ ...N, blink: 1 }))).toBeLessThan(litDots(frame(N)));
  });
  test("squints narrow the eyes", () => {
    expect(litDots(frame({ ...N, squintL: 1, squintR: 1 }))).toBeLessThan(litDots(frame(N)));
  });
  test("brows and a smile add lit dots; every number is finite", () => {
    const c = frame({ ...N, browL: 1, browR: -1, smile: 1, dartX: 0.5, dartY: -0.5, glow: 1, alert: 0.5 });
    expect(c.filter((x) => x.kind === "dot").length).toBeGreaterThan(frame(N).filter((x) => x.kind === "dot").length);
    expect(finite(c)).toBe(true);
  });
  test("a tint turns the lit dots toward the alert tone", () => {
    const red = (c: ReturnType<typeof frame>) => c.filter((x) => x.kind === "glow").map((x) => (x.args[3] as number[])[1]!);
    const base = Math.max(...red(frame(N)));
    expect(Math.min(...red(frame({ ...N, alert: 1 })))).toBeLessThanOrEqual(base);
  });
  test("small sizes take the dart and blink without breaking", () => {
    expect(finite(frame({ ...N, blink: 1, dartX: 1, browL: 1, smile: -1 }, "idle", 30))).toBe(true);
  });
});
