import { describe, expect, it } from "vitest";
import {
  VelocityTracker,
  computeReleaseVelocity,
  createCompositorSettlePlan,
  createSpringSettlePlan,
  evaluateCompositorStops,
  evaluateCubicBezier,
  evaluateSpringProgress,
  highRefreshKeyframeCount,
  TOUCH_TAP_CSS_EASING,
} from "../../render/gesturePhysics";

describe("gesturePhysics: VelocityTracker & computeReleaseVelocity", () => {
  it("computes exact velocity from a 25–40ms sliding window and ignores stale early samples", () => {
    const tracker = new VelocityTracker({ windowMs: 36, idleMs: 60 });
    // Early slow drag followed by a brisk 120Hz flick in the final 32ms
    tracker.addSample(0, 0);
    tracker.addSample(2, 20);
    tracker.addSample(4, 40);
    // Flick starts at t=60 at ~2.0 px/ms
    tracker.addSample(20, 60);
    tracker.addSample(36, 68);
    tracker.addSample(52, 76);
    tracker.addSample(68, 84);
    tracker.addSample(84, 92);

    const v = tracker.velocity(96);
    expect(v).toBeCloseTo(2.0, 2);
  });

  it("filters 120Hz digitizer jitter via OLS regression inside the sliding window", () => {
    // True velocity = -1.5 px/ms with ±1.5px jitter
    const samples = [
      { t: 0, x: 100.5 },
      { t: 8, x: 87.0 },
      { t: 16, x: 77.2 },
      { t: 24, x: 63.0 },
      { t: 32, x: 52.3 },
    ];
    const v = computeReleaseVelocity(samples, 34);
    expect(v).toBeLessThan(-1.4);
    expect(v).toBeGreaterThan(-1.6);
  });

  it("returns 0 when the finger paused beyond idleMs or span is sub-4ms (synthetic spike guard)", () => {
    expect(computeReleaseVelocity([{ t: 0, x: 0 }, { t: 16, x: 32 }], 20)).toBeCloseTo(2, 5);
    expect(computeReleaseVelocity([{ t: 0, x: 0 }, { t: 16, x: 32 }], 100)).toBe(0);
    // Coalesced sub-4ms synthetic events cannot produce a fake 200px/ms flick
    expect(computeReleaseVelocity([{ t: 10, x: 0 }, { t: 11, x: -20 }], 11)).toBe(0);
    expect(computeReleaseVelocity([{ t: 0, x: 0 }], 5)).toBe(0);
  });
});

describe("gesturePhysics: critically damped spring solver", () => {
  it("eliminates the 602–686ms tail and settles immediately when remaining <= 0.5px", () => {
    const tapMobile = createSpringSettlePlan(390, null);
    expect(tapMobile.durationMs).toBeGreaterThanOrEqual(110);
    expect(tapMobile.durationMs).toBeLessThanOrEqual(420);

    const settled = createSpringSettlePlan(0.4, 2.0);
    expect(settled.durationMs).toBe(0);
    expect(evaluateSpringProgress(settled, 0)).toBe(1);
    expect(evaluateSpringProgress(settled, 1)).toBe(1);
  });

  it("matches finger release velocity on frame 1, stays strictly monotonic with zero overshoot, and lands softly", () => {
    const eps = 1e-5;
    for (const [distance, velocity] of [
      [300, 0.6],
      [300, 1.5],
      [300, 3.0],
      [-390, -2.2],
      [600, 12.0],
      [950, 1.2],
    ] as const) {
      const plan = createSpringSettlePlan(distance, velocity);
      expect(plan.durationMs).toBeGreaterThanOrEqual(110);
      expect(plan.durationMs).toBeLessThanOrEqual(420);
      expect(evaluateSpringProgress(plan, 0)).toBe(0);
      expect(evaluateSpringProgress(plan, 1)).toBe(1);

      // Frame-0 velocity matches finger release velocity accurately
      const initSpeed = (Math.abs(distance) * evaluateSpringProgress(plan, eps)) / (eps * plan.durationMs);
      expect(initSpeed).toBeCloseTo(Math.abs(velocity), 1);

      // Terminal velocity is nearly zero (velvet landing)
      const endSpeed = (Math.abs(distance) * (1 - evaluateSpringProgress(plan, 1 - eps))) / (eps * plan.durationMs);
      expect(endSpeed).toBeLessThan(0.03);

      // Strictly monotonic, never overshoots 1.0
      let prev = 0;
      for (let i = 1; i <= 120; i++) {
        const p = evaluateSpringProgress(plan, i / 120);
        expect(p).toBeGreaterThanOrEqual(prev);
        expect(p).toBeLessThanOrEqual(1);
        prev = p;
      }
    }
  });

  it("ignores opposite-direction velocity (never pulls backward) and shortens fast flicks", () => {
    const zero = createSpringSettlePlan(300, 0);
    const reverse = createSpringSettlePlan(300, -4.0);
    expect(reverse.durationMs).toBe(zero.durationMs);
    expect(reverse.initialVelocityNorm).toBe(0);

    const fast = createSpringSettlePlan(300, 8.0);
    expect(fast.durationMs).toBeLessThan(zero.durationMs);
  });

  it("scales WAAPI keyframe count to high-refresh density (48–120 segments)", () => {
    expect(highRefreshKeyframeCount(0)).toBe(1);
    expect(highRefreshKeyframeCount(120)).toBe(48);
    expect(highRefreshKeyframeCount(320)).toBe(80);
    expect(highRefreshKeyframeCount(600)).toBe(120);
  });
});

describe("gesturePhysics: native compositor zero-jerk slow-landing cubic-bezier solver", () => {
  it("uses silky zero-jerk ~440ms slow-landing bezier for touch taps and scales gently on tablets", () => {
    const tap = createCompositorSettlePlan(384, null, 384);
    expect(tap.durationMs).toBe(440);
    expect(tap.cssEasing).toBe(TOUCH_TAP_CSS_EASING);
    expect(tap.bezier.y1).toBe(1);
    expect(tap.bezier.y2).toBe(1);
    expect(tap.delayMs).toBe(0);
    // Final 10% glides in gently (>240ms) with virtually zero final-frame delta
    const p50 = evaluateCubicBezier(tap.bezier, 0.5);
    expect(p50).toBeGreaterThan(0.92);
    const lastFramePx = 384 * (1 - evaluateCubicBezier(tap.bezier, (tap.durationMs - 8.333) / tap.durationMs));
    expect(lastFramePx).toBeLessThan(0.05);

    // Wide tablet spreads gently extend duration (~493ms at 1205px) so pixel landing speed stays feathery
    const tabletTap = createCompositorSettlePlan(1205, null, 1205);
    expect(tabletTap.durationMs).toBeGreaterThan(470);
    expect(tabletTap.durationMs).toBeLessThanOrEqual(520);

    expect(createCompositorSettlePlan(0.3, 2).durationMs).toBe(0);
    expect(createCompositorSettlePlan(80, 0, 384).durationMs).toBeLessThan(270);
  });

  it("matches release velocity accurately, stays monotonic with zero overshoot, and guarantees zero landing jerk across slow & fast drags", () => {
    const eps = 1e-4;
    const evalPlan = (plan: ReturnType<typeof createCompositorSettlePlan>, u: number) =>
      plan.stops ? evaluateCompositorStops(plan.stops, u) : evaluateCubicBezier(plan.bezier, u);

    for (const [distance, velocity, span] of [
      [208, 0.5, 384],
      [230, 0.8, 384],
      [220, 1.3, 384],
      [240, 2.0, 384],
      [264, 3.0, 384],
      [-300, -5.0, 384],
      [80, 1.5, 384],
      [600, 0.75, 1205],
      [600, 2.0, 1205],
    ] as const) {
      const plan = createCompositorSettlePlan(distance, velocity, span);
      expect(plan.durationMs).toBeGreaterThanOrEqual(230);
      expect(plan.durationMs).toBeLessThanOrEqual(550);
      expect(plan.delayMs).toBe(0);
      expect(plan.cssEasing).toMatch(/^cubic-bezier\(/);
      // Tail segment ALWAYS has y1 = 1 and y2 = 1 => zero velocity AND zero braking deceleration at t = 1
      expect(plan.bezier.y1).toBe(1);
      expect(plan.bezier.y2).toBe(1);

      const initSpeed = (Math.abs(distance) * evalPlan(plan, eps)) / (eps * plan.durationMs);
      expect(initSpeed).toBeCloseTo(Math.abs(velocity), 1);

      const endSpeed = (Math.abs(distance) * (1 - evalPlan(plan, 1 - eps))) / (eps * plan.durationMs);
      expect(endSpeed).toBeLessThan(0.002);

      // Finite-difference landing deceleration must be near zero (no hard brake hitch)
      const p1 = evalPlan(plan, 1);
      const p2 = evalPlan(plan, 1 - eps);
      const p3 = evalPlan(plan, 1 - 2 * eps);
      const endAccelPxPerMs2 = Math.abs(distance) * Math.abs(p1 - 2 * p2 + p3) / ((eps * plan.durationMs) ** 2);
      expect(endAccelPxPerMs2).toBeLessThan(1e-4);

      let prev = 0;
      for (let i = 1; i <= 100; i++) {
        const p = evalPlan(plan, i / 100);
        expect(p).toBeGreaterThanOrEqual(prev);
        expect(p).toBeLessThanOrEqual(1);
        prev = p;
      }
    }
  });
});
