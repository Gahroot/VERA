import { describe, expect, it } from "vitest";
import { chooseSpot, Glide } from "./locomotion";

const VP = { width: 1920, height: 1080 };

describe("chooseSpot", () => {
  it("stands beside the target on a free side, inside the viewport", () => {
    const s = chooseSpot({ x: 500, y: 300, width: 900, height: 300 }, 180, VP, []);
    expect(s).toMatchObject({ side: "right" });
    expect(s!.x - 90).toBeGreaterThanOrEqual(500 + 900);
    expect(s!.x + 90).toBeLessThanOrEqual(1920);
  });
  it("never covers other content; picks another side, or none", () => {
    const target = { x: 500, y: 300, width: 900, height: 300 };
    const right = { x: 1420, y: 0, width: 500, height: 1080 };
    expect(chooseSpot(target, 180, VP, [right])?.side).toBe("left");
    const everywhere = [{ x: 0, y: 0, width: 1920, height: 290 }, { x: 0, y: 610, width: 1920, height: 470 }, { x: 0, y: 0, width: 495, height: 1080 }, right];
    expect(chooseSpot(target, 180, VP, everywhere)).toBeNull();
  });
  it("honours a preferred side when it is free", () => {
    expect(chooseSpot({ x: 500, y: 300, width: 900, height: 300 }, 180, VP, [], "below")?.side).toBe("below");
  });
});

describe("Glide", () => {
  it("arrives, hops on the way and squashes on landing", () => {
    const g = new Glide(0, 0, 1);
    let maxHop = 0;
    let minSy = 1;
    let landed = false;
    for (let i = 0; i < 240; i++) {
      g.step(800, 200, 0.4, 180, 1 / 60);
      maxHop = Math.max(maxHop, g.hop);
      if (i > 60) minSy = Math.min(minSy, g.sy);
      if (g.settled(800, 200, 0.4)) landed = true;
    }
    expect(landed).toBe(true);
    expect(maxHop).toBeGreaterThan(5);
    expect(minSy).toBeLessThan(1);
    expect(Number.isFinite(g.sx)).toBe(true);
  });
});
