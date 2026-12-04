import { describe, expect, it } from "vitest";
import {
  buildMomentumDismissKeyframes,
  buildSpringKeyframes,
  computeSheetBackdropOpacity,
  resolveSidebarFlickStep,
} from "./momentumGesture";

describe("momentumGesture (P1-04)", () => {
  it("resolveSidebarFlickStep 兼容原有距离阈值并识别顺向快速轻拂", () => {
    // 短距离慢拖保持原地
    expect(resolveSidebarFlickStep(-24, -0.1, 320)).toBe(0);
    // 超过距离阈值（min(64, width * 0.2)）切页
    expect(resolveSidebarFlickStep(-70, 0, 320)).toBe(1);
    expect(resolveSidebarFlickStep(70, 0, 320)).toBe(-1);
    // 短距离但快速轻拂直接切页
    expect(resolveSidebarFlickStep(-20, -0.8, 320)).toBe(1);
    expect(resolveSidebarFlickStep(20, 0.8, 320)).toBe(-1);
    // 拖出后反向拉回（速度与位移反向）不误切
    expect(resolveSidebarFlickStep(-20, 0.9, 320)).toBe(0);
  });

  it("buildSpringKeyframes 生成高刷密度且严格单调零过冲的关键帧", () => {
    const slow = buildSpringKeyframes("y", 180, 0, 0);
    const fast = buildSpringKeyframes("y", 180, 0, -1.6);

    expect(slow.durationMs).toBeGreaterThanOrEqual(110);
    expect(slow.durationMs).toBeLessThanOrEqual(340);
    expect(fast.durationMs).toBeLessThanOrEqual(slow.durationMs);
    expect(slow.keyframes.length).toBeGreaterThanOrEqual(48);

    const parseY = (kf: Keyframe) => parseFloat(/translateY\((-?[\d.]+)px\)/.exec(String(kf.transform))![1]);
    const ys = fast.keyframes.map(parseY);
    expect(ys[0]).toBeCloseTo(180, 1);
    expect(ys[ys.length - 1]).toBeCloseTo(0, 1);
    for (let i = 1; i < ys.length; i++) {
      expect(ys[i]).toBeLessThanOrEqual(ys[i - 1] + 0.01);
      expect(ys[i]).toBeGreaterThanOrEqual(-0.01);
    }
  });

  it("buildMomentumDismissKeyframes 在高速甩出时保持连续初速度且严格单调离屏", () => {
    const slow = buildMomentumDismissKeyframes(80, 500, 0.1, 200);
    const fast = buildMomentumDismissKeyframes(80, 500, 2.2, 200);

    expect(fast.durationMs).toBeLessThan(slow.durationMs);
    expect(fast.durationMs).toBeGreaterThanOrEqual(95);
    expect(fast.keyframes.length).toBeGreaterThanOrEqual(48);

    const parseY = (kf: Keyframe) => parseFloat(/translateY\((-?[\d.]+)px\)/.exec(String(kf.transform))![1]);
    const ys = fast.keyframes.map(parseY);
    expect(ys[0]).toBeCloseTo(80, 1);
    expect(ys[ys.length - 1]).toBeCloseTo(500, 1);
    // 首段步进明显大于零（非 ease-in 急刹）
    expect(ys[1] - ys[0]).toBeGreaterThan(2);
    for (let i = 1; i < ys.length; i++) {
      expect(ys[i]).toBeGreaterThanOrEqual(ys[i - 1] - 0.01);
    }
  });

  it("computeSheetBackdropOpacity 随下拉位移线性衰减并在边界钳制到 [0, 1]", () => {
    expect(computeSheetBackdropOpacity(-20, 400)).toBe(1);
    expect(computeSheetBackdropOpacity(0, 400)).toBe(1);
    expect(computeSheetBackdropOpacity(200, 400)).toBeCloseTo(0.5, 4);
    expect(computeSheetBackdropOpacity(600, 400)).toBe(0);
  });
});
