import { describe, expect, test } from "vitest";
import { advancePew, dragPew, ledFace, makePewBody, paintPew, releasePew, settlePew, type PewMood, type PewPainter } from "./engine";
import { VERA_PEW, VERA_PROPS, VERA_STATES, advanceProps, autoProp, makeVeraLife, paintProps, settleProps, veraMood, veraPulse, type VeraState } from "./veraLife";

function recorder() {
  const calls: { kind: string; args: number[] }[] = [];
  const nums = (xs: unknown[]) => xs.flatMap((x) => (typeof x === "number" ? [x] : Array.isArray(x) ? (x as number[]) : []));
  const rec = (kind: string) => (...args: unknown[]) => void calls.push({ kind, args: nums(args) });
  const painter: PewPainter = { dot: rec("dot"), glow: rec("glow"), oval: rec("oval"), line: rec("line"), poly: rec("poly"), shadow: rec("shadow") };
  return { painter, calls };
}
const finite = (calls: { args: number[] }[]) => calls.every((c) => c.args.every(Number.isFinite));

/** Run VERA in `state` for `seconds`, as Vera.tsx does each frame. */
function live(state: VeraState, seconds: number, S = 220, prop: (typeof VERA_PROPS)[number] | "none" = autoProp(state)) {
  const B = makePewBody(S);
  const L = makeVeraLife();
  let t = 0;
  let mood: PewMood = "idle";
  for (let i = 0; i < seconds * 60; i++) {
    t += 1 / 60;
    mood = veraMood(L, B, state, t, prop);
    advancePew(B, t, 1 / 60, mood);
    advanceProps(L, prop, 1 / 60);
  }
  return { B, L, t, mood };
}

describe("states", () => {
  test("map to Pew moods", () => {
    expect(live("listening", 1).mood).toBe("listening");
    expect(live("speaking", 1).mood).toBe("talking");
    expect(["thinking", "reading"]).toContain(live("thinking", 1).mood);
    expect(live("found", 0.5).mood).toBe("celebrate");
    expect(live("found", 3).mood).toBe("happy");
    expect(live("concerned", 1).mood).toBe("worried");
    expect(live("skeptical", 1).mood).toBe("skeptical");
    expect(live("offline", 1).mood).toBe("sleepy");
  });

  test("thinking looks up in thought, then reads, or types on the calculator", () => {
    const seen = new Set<PewMood>();
    const B = makePewBody(120);
    const L = makeVeraLife();
    for (let t = 0; t < 12; t += 0.1) seen.add(veraMood(L, B, "thinking", t, "magnifier"));
    expect([...seen].sort()).toEqual(["reading", "thinking"]);
    expect(veraMood(makeVeraLife(), B, "thinking", 1, "calculator")).toBe("typing");
  });

  test("idle has a life, and dozes off after a long quiet", () => {
    const B = makePewBody(120);
    const L = makeVeraLife();
    const seen = new Set<PewMood>();
    for (let t = 0; t < 60; t += 0.1) seen.add(veraMood(L, B, "idle", t, "none", 75));
    expect(seen.has("idle")).toBe(true);
    expect(seen.size).toBeGreaterThan(2);
    expect(veraMood(L, B, "idle", 80, "none", 75)).toBe("sleepy");
    // A poke wakes her.
    L.lastInteract = 80;
    expect(veraMood(L, B, "idle", 81, "none", 75)).not.toBe("sleepy");
  });

  test("every state and prop paints finite numbers, big and small", () => {
    for (const S of [40, 64, 220, 420])
      for (const st of VERA_STATES)
        for (const prop of ["none", ...VERA_PROPS] as const) {
          const { B, L, t, mood } = live(st, 0.6, S, prop);
          const { painter, calls } = recorder();
          paintPew(B, t, mood, VERA_PEW, painter, (F) => paintProps(F, L, t, VERA_PEW, painter, 0, 0));
          expect(calls.length).toBeGreaterThan(50);
          expect(finite(calls)).toBe(true);
        }
  });

  test("skeptical and worried have faces of their own", () => {
    const lit = (mood: PewMood) => {
      let sig = "";
      for (let u = -0.6; u <= 0.6; u += 0.04) for (let w = -0.5; w <= 0.6; w += 0.04) sig += ledFace(u, w, mood, 1, 0.3);
      return sig;
    };
    const idle = lit("idle");
    for (const m of ["skeptical", "worried", "dizzy"] as const) {
      expect(lit(m)).not.toBe(idle);
      expect(lit(m).split("1").length).toBeGreaterThan(6);
    }
    // Skeptical: one eye narrowed, so the face is lopsided.
    const left = (mood: PewMood, sign: number) => {
      let n = 0;
      for (let u = 0.15; u <= 0.5; u += 0.01) for (let w = 0; w <= 0.4; w += 0.01) n += ledFace(sign * u, w, mood, 1, 0.3);
      return n;
    };
    expect(left("skeptical", -1)).toBeLessThan(left("skeptical", 1) * 0.6);
  });
});

describe("props", () => {
  test("pop in past full size, then settle", () => {
    const L = makeVeraLife();
    let peak = 0;
    for (let i = 0; i < 120; i++) {
      advanceProps(L, "glasses", 1 / 60);
      peak = Math.max(peak, L.props[0]!);
    }
    expect(peak).toBeGreaterThan(1.03);
    expect(L.props[0]).toBeCloseTo(1, 2);
    expect(L.propV[0]).toBeCloseTo(0, 1);
  });

  test("go away completely, and swap one for another", () => {
    const L = makeVeraLife();
    for (let i = 0; i < 60; i++) advanceProps(L, "magnifier", 1 / 60);
    for (let i = 0; i < 60; i++) advanceProps(L, "headset", 1 / 60);
    expect(L.props[1]).toBe(0);
    expect(L.props[3]).toBeCloseTo(1, 1);
    for (let i = 0; i < 60; i++) advanceProps(L, "none", 1 / 60);
    expect([...L.props].every((p) => p === 0)).toBe(true);
  });

  test("auto picks the magnifier while investigating, nothing otherwise", () => {
    expect(autoProp("thinking")).toBe("magnifier");
    for (const st of VERA_STATES.filter((s) => s !== "thinking")) expect(autoProp(st)).toBe("none");
  });

  test("a still pose shows the prop at once", () => {
    const L = makeVeraLife();
    settleProps(L, "calculator");
    expect(L.props[2]).toBe(1);
    expect(L.props[0]).toBe(0);
  });
});

describe("reactions", () => {
  test("risk startles her (oops), then she looks worried, then recovers", () => {
    const { B, L } = live("idle", 1);
    let t = B.last;
    veraPulse(B, L, "risk");
    const shown: PewMood[] = [];
    for (let i = 0; i < 7 * 60; i++) {
      t += 1 / 60;
      advancePew(B, t, 1 / 60, veraMood(L, B, "idle", t, "none"));
      if (i % 30 === 0) shown.push(B.mood as PewMood);
    }
    expect(shown[0]).toBe("oops");
    expect(shown).toContain("worried");
    expect(shown.at(-1)).not.toBe("worried");
    expect(shown.at(-1)).not.toBe("oops");
  });

  test("evidence nods and sparkles; a step taps", () => {
    const { B, L } = live("thinking", 1);
    const speed = () => B.v.reduce((s, v) => s + Math.abs(v), 0);
    paintPew(B, B.last, "thinking", VERA_PEW, recorder().painter);
    const before = speed();
    veraPulse(B, L, "evidence");
    expect(B.nodAt).toBe(B.last);
    expect(B.sparkAt).toBe(B.last);
    expect(speed()).toBeGreaterThan(before);
    veraPulse(B, L, "step");
    expect(B.tapAt).toBe(B.last);
    // The sparkle paints stars over her head.
    const t = B.last + 0.3;
    advancePew(B, t, 1 / 60, "thinking");
    const { painter, calls } = recorder();
    paintPew(B, t, "thinking", VERA_PEW, painter);
    expect(calls.filter((c) => c.kind === "poly").length).toBeGreaterThanOrEqual(3);
  });

  test("a fast spin makes her dizzy, and it wears off", () => {
    const B = makePewBody(220);
    let t = 0;
    for (let i = 0; i < 30; i++) advancePew(B, (t += 1 / 60), 1 / 60, "idle");
    for (let i = 0; i < 20; i++) dragPew(B, 40, 0, 1 / 60);
    releasePew(B);
    for (let i = 0; i < 60; i++) advancePew(B, (t += 1 / 60), 1 / 60, "idle");
    expect(B.dizzy).toBeGreaterThan(0.35);
    expect(B.mood).toBe("dizzy");
    for (let i = 0; i < 12 * 60; i++) advancePew(B, (t += 1 / 60), 1 / 60, "idle");
    expect(B.dizzy).toBeLessThan(0.15);
    expect(B.mood).toBe("idle");
  });

  test("settling clears reactions", () => {
    const { B, L } = live("idle", 1);
    veraPulse(B, L, "risk");
    B.dizzy = 1;
    settlePew(B, B.last + 0.1, "idle");
    expect(B.dizzy).toBe(0);
    expect(B.mood).toBe("idle");
  });
});
