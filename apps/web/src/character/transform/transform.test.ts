import { describe, expect, test } from "vitest";
import { makePewBody, paintPew, settlePew, PEW_BODY_CY, type PewPainter } from "../engine";
import type { FormState } from "../kernel/types";
import { VERA_PEW } from "../veraLife";
import { FORM_MOTE_POOL, formPainter, formScale, formStats } from "./index";

const S = 300;
const frame = { cx: S / 2, cy: S * PEW_BODY_CY, R: S * 0.29 };

function recorder() {
  const calls: unknown[][] = [];
  const P: PewPainter = {
    dot: (...a) => void calls.push(["dot", ...a.map(round)]),
    glow: (...a) => void calls.push(["glow", ...a.map(round)]),
    oval: (...a) => void calls.push(["oval", ...a.map(round)]),
    line: (pts, ...a) => void calls.push(["line", pts.map(round), ...a.map(round)]),
    poly: (pts, ...a) => void calls.push(["poly", pts.map(round), ...a.map(round)]),
    shadow: (...a) => void calls.push(["shadow", ...a.map(round)]),
  };
  return { P, calls };
}
function round(v: unknown): unknown {
  return typeof v === "number" ? Math.round(v * 1000) / 1000 : Array.isArray(v) ? v.map(round) : v;
}

const B = makePewBody(S, 3);
settlePew(B, 2, "idle");
function frameCalls(form: FormState | null, t = 2) {
  const { P, calls } = recorder();
  paintPew(B, t, "idle", VERA_PEW, form ? formPainter(P, form, t, frame) : P);
  return calls;
}
const baseline = frameCalls(null);
const visible = (calls: unknown[][]) => calls.filter((c) => (c[0] === "dot" || c[0] === "glow") && (c.at(-1) as number) > 0.004);

describe("formPainter", () => {
  test("plain body and progress endpoints are the base painter's calls exactly", () => {
    const { P } = recorder();
    expect(formPainter(P, { kind: "body" }, 0, frame)).toBe(P);
    expect(formPainter(P, { kind: "dissolve", progress: 0, seed: 4 }, 0, frame)).toBe(P);
    expect(formPainter(P, { kind: "reconstruct", progress: 1, seed: 4 }, 0, frame)).toBe(P);
    expect(formPainter(P, { kind: "morph", shape: "card", progress: 0 }, 0, frame)).toBe(P);
    expect(formPainter(P, { kind: "split", count: 3, progress: 1 }, 0, frame)).toBe(P);
    expect(frameCalls({ kind: "dissolve", progress: 0 })).toEqual(baseline);
    expect(frameCalls({ kind: "reconstruct", progress: 1 })).toEqual(baseline);
  });

  test("dissolve 1 draws nothing of the body; reconstruct 0 draws nothing either", () => {
    expect(visible(frameCalls({ kind: "dissolve", progress: 1, seed: 7 }))).toEqual([]);
    expect(visible(frameCalls({ kind: "reconstruct", progress: 0, seed: 7 }))).toEqual([]);
    expect(formStats.motes).toBe(0);
  });

  test("mid dissolve moves dots off the body and stays within the mote pool", () => {
    const mid = frameCalls({ kind: "dissolve", progress: 0.5, seed: 7 });
    expect(mid).not.toEqual(baseline);
    expect(formStats.motes).toBeGreaterThan(0);
    expect(formStats.motes).toBeLessThanOrEqual(FORM_MOTE_POOL);
    for (let p = 0; p <= 1; p += 0.05) {
      frameCalls({ kind: "reconstruct", progress: p, seed: 2 });
      expect(formStats.motes).toBeLessThanOrEqual(FORM_MOTE_POOL);
    }
  });

  test("deterministic per seed, different across seeds", () => {
    const a = frameCalls({ kind: "dissolve", progress: 0.6, seed: 11 });
    const b = frameCalls({ kind: "dissolve", progress: 0.6, seed: 11 });
    const c = frameCalls({ kind: "dissolve", progress: 0.6, seed: 12 });
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
  });

  test("morph 1 puts every dot on its shape", () => {
    for (const shape of ["card", "ring", "beacon", "sphere"] as const) {
      const calls = frameCalls({ kind: "morph", shape, progress: 1 });
      const dots = calls.filter((c) => c[0] === "dot") as [string, number, number][];
      for (const [, x, y] of dots) {
        const u = (x - frame.cx) / frame.R;
        const v = (y - frame.cy) / frame.R;
        if (shape === "card") expect(Math.abs(u) <= 0.79 && Math.abs(v) <= 1.05).toBe(true);
        if (shape === "ring") expect(Math.hypot(u, v)).toBeGreaterThan(0.69);
        if (shape === "beacon") expect(Math.abs(u) <= 0.27 && v >= -1.83 && v <= 1.05).toBe(true);
        if (shape === "sphere") expect(Math.hypot(u, v)).toBeLessThanOrEqual(0.961);
      }
    }
  });

  test("formScale shrinks with split and returns with merge", () => {
    expect(formScale({ kind: "body" })).toBe(1);
    expect(formScale({ kind: "split", count: 5, progress: 0 })).toBe(1);
    expect(formScale({ kind: "split", count: 5, progress: 1 })).toBeLessThan(0.85);
    expect(formScale({ kind: "merge", count: 5, progress: 1 })).toBe(1);
  });
});
