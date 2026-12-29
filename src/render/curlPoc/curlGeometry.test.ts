import { describe, expect, it } from "vitest";
import { curlGeometry, pixelSize, releaseSpring } from "./curlGeometry";

describe("cylindrical paper", () => {
  it("keeps a flat start, and clears the far edge at the end", () => {
    for (const rtl of [true, false]) {
      const start = curlGeometry(0, .5, -1, 1.5, rtl);
      expect(start.origin.x).toBe(rtl ? 0 : 1);
      expect(start.normal.x).toBe(rtl ? -1 : 1);
      expect(start.radius).toBe(0);
      const end = curlGeometry(1, 1, -1, 1.5, rtl);
      expect(end.origin.x).toBe(rtl ? 1 : 0);
      expect(end.radius).toBe(0);
      expect(Math.abs(end.normal.y)).toBe(0);
      for (const p of [.0001, .9999]) expect(curlGeometry(p, 1, 0, 1.5, rtl).radius).toBeLessThan(.001);
    }
  });
  it("fits the unfolded distance including the cylinder arc to the pointer", () => {
    const edge = curlGeometry(0.28, 0.5, 0, 1.5, false);
    const corner = curlGeometry(0.28, 0, 0, 1.5, false);
    expect(edge.angle).toBeGreaterThan(0);
    expect(edge.angle).toBeLessThan(.1);
    expect(corner.angle).toBeLessThan(-edge.angle);
    expect(edge.radius).toBeGreaterThan(corner.radius);
    expect(2 * (1 - edge.origin.x) - Math.PI * edge.radius * edge.normal.x).toBeCloseTo(0.56);
  });
  it.each([0.01, 0.2, 0.6, 0.99])("mirrors the angled cylinder at %f", p => {
    const a = curlGeometry(p, 1, -0.45, 1.6, false);
    const b = curlGeometry(p, 1, -0.45, 1.6, true);
    const c = curlGeometry(p, 0, 0.45, 1.6, false);
    expect(a.origin.x + b.origin.x).toBeCloseTo(1);
    expect(a.origin.y).toBe(b.origin.y);
    expect(a.angle + b.angle).toBeCloseTo(Math.PI);
    expect(a.angle).toBeGreaterThan(0);
    expect(c.angle).toBeCloseTo(-a.angle);
    expect(Math.hypot(a.normal.x, a.normal.y)).toBeCloseTo(1);
  });
  it("settles both ways monotonically without overshooting, including flings and cancellation", () => {
    for (const [start, velocity, cancel, target] of [[0.16, 0, false, 0], [0.16, 3, false, 1],
      [0.41, 0, false, 1], [0.41, 5, true, 0], [0.3, -20, false, 0]] as const) {
      const spring = releaseSpring(start, velocity, cancel);
      expect(spring.target).toBe(target);
      expect(spring.at(0)).toBeCloseTo(start);
      let remaining = 1;
      for (let i = 1; i <= 120; ++i) {
        const distance = Math.abs(spring.at(i / 120) - target);
        expect(distance).toBeLessThanOrEqual(remaining);
        remaining = distance;
      }
      expect(remaining).toBe(0);
    }
  });
  it("caps both axes proportionally and preserves full DPR when uncapped", () => {
    const { width, height } = pixelSize(1080, 1920, 3);
    expect(width * height).toBeLessThanOrEqual(1_200_000);
    expect(width / height).toBeCloseTo(1080 / 1920);
    expect(pixelSize(1080, 1920, 3, Infinity)).toEqual({ width: 3240, height: 5760 });
    expect(pixelSize(240, 360, 2)).toEqual({ width: 480, height: 720 });
    expect(pixelSize(1, 3000, 2, 100)).toEqual({ width: 1, height: 100 });
    expect(pixelSize(3000, 1, 2, 100)).toEqual({ width: 100, height: 1 });
  });
});
