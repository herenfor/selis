import { describe, expect, it, vi } from "vitest";
import {
  ImageViewerMotionController,
  applyRubberBandPan,
  rubberBandOffset,
  type ImageBounds,
} from "./imageViewerMotionController";

function fakeImg() {
  const animations: Array<{ frames: Keyframe[]; options: KeyframeAnimationOptions; cancelled: boolean }> = [];
  const style = { transform: "" };
  const img = {
    style,
    animations,
    animate(frames: Keyframe[], options: KeyframeAnimationOptions) {
      const rec = {
        frames,
        options,
        cancelled: false,
        finished: Promise.resolve(),
        cancel() { rec.cancelled = true; },
      };
      animations.push(rec);
      return rec as unknown as Animation;
    },
  };
  return img as unknown as HTMLImageElement & { animations: typeof animations };
}

const BOUNDS: ImageBounds = {
  boundsWidth: 400,
  boundsHeight: 200,
  viewportWidth: 400,
  viewportHeight: 300,
};

describe("ImageViewerMotionController (P1-03 Tier 0)", () => {
  it("applies asymptotic rubber-band damping past pan boundaries and springs back on release", () => {
    expect(rubberBandOffset(0, 400)).toBe(0);
    const stretched = applyRubberBandPan({ scale: 2, x: 5000, y: 0 }, BOUNDS);
    // Clamped edge is x=200; rubber-band dampens 4800px overscroll smoothly to ~200 + <360px.
    expect(stretched.x).toBeGreaterThan(200);
    expect(stretched.x).toBeLessThan(600);

    const img = fakeImg();
    const onSettled = vi.fn();
    const ctrl = new ImageViewerMotionController({ onSettled });
    ctrl.attach(img, null);
    ctrl.setGestureTransform(stretched);
    expect(img.style.transform).toContain(`translate(${stretched.x}px, 0px)`);

    ctrl.releasePan(BOUNDS, false);
    expect(img.style.transform).toBe("translate(200px, 0px) rotate(0deg) scale(2)");
    expect(img.animations).toHaveLength(1);
    expect(img.animations[0].options.duration).toBeGreaterThanOrEqual(200);
    expect(img.animations[0].options.duration).toBeLessThanOrEqual(240);
    expect(onSettled).toHaveBeenLastCalledWith({ scale: 2, x: 200, y: 0 });
  });

  it("plays 200–240ms WAAPI critically damped spring transitions for zoom, rotation, and image switches", () => {
    const img = fakeImg();
    const onSettled = vi.fn();
    const ctrl = new ImageViewerMotionController({ onSettled });
    ctrl.attach(img, null);

    ctrl.animateTo({ scale: 2, x: 0, y: 0 }, BOUNDS, true);
    expect(img.style.transform).toBe("translate(0px, 0px) rotate(0deg) scale(2)");
    expect(img.animations).toHaveLength(1);
    expect(img.animations[0].frames.length).toBeGreaterThanOrEqual(49);

    ctrl.animateRotation(1, 1);
    expect(img.style.transform).toBe("translate(0px, 0px) rotate(90deg) scale(1)");
    expect(img.animations).toHaveLength(2);
    expect(img.animations[1].frames[0].transform).toContain("rotate(0deg)");
    expect(img.animations[1].frames.at(-1)?.transform).toContain("rotate(90deg)");

    ctrl.animateImageSwitch(1);
    expect(img.style.transform).toBe("translate(0px, 0px) rotate(0deg) scale(1)");
    expect(img.animations).toHaveLength(3);
    expect(img.animations[2].frames[0].transform).toContain("translate(48px, 0px)");
  });

  it("glides with 120Hz exponential inertia after a brisk pan flick and settles cleanly", () => {
    const img = fakeImg();
    const onSettled = vi.fn();
    const ctrl = new ImageViewerMotionController({ onSettled });
    ctrl.attach(img, null);
    ctrl.syncState({ scale: 2, x: 0, y: 0 }, 0);

    const queue: Array<(t: number) => void> = [];
    const origRaf = globalThis.requestAnimationFrame;
    const origCancel = globalThis.cancelAnimationFrame;
    const origNow = performance.now.bind(performance);
    let clock = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      queue.push(cb);
      return queue.length;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;

    try {
      ctrl.beginInteraction();
      ctrl.recordPanSample(0, 0, 1000);
      ctrl.recordPanSample(16, 0, 1008);
      ctrl.recordPanSample(32, 0, 1016);
      ctrl.setGestureTransform({ scale: 2, x: 32, y: 0 });
      clock = 1020;

      ctrl.releasePan(BOUNDS, false);
      expect(onSettled).not.toHaveBeenCalled();
      expect(queue.length).toBeGreaterThan(0);

      for (let i = 0; i < 200 && queue.length > 0; i++) {
        clock += 8.33;
        const cb = queue.shift()!;
        cb(clock);
      }
      expect(onSettled).toHaveBeenCalledTimes(1);
      const finalTransform = onSettled.mock.calls[0][0];
      expect(finalTransform.x).toBeGreaterThan(32);
      expect(finalTransform.x).toBeLessThanOrEqual(200);
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancel;
      vi.spyOn(performance, "now").mockImplementation(origNow);
    }
  });

  it("samples live mid-flight spring position on captureLiveTransform instead of jumping to final target", () => {
    const img = fakeImg();
    const origAnimate = img.animate;
    img.animate = (frames: Keyframe[], options: KeyframeAnimationOptions) => {
      const anim = origAnimate(frames, options);
      Object.assign(anim, { currentTime: 40, playState: "running" });
      return anim;
    };
    const ctrl = new ImageViewerMotionController({ onSettled: vi.fn() });
    ctrl.attach(img, null);
    ctrl.syncState({ scale: 1, x: 0, y: 0 }, 0);
    ctrl.animateTo({ scale: 3, x: 100, y: 0 }, BOUNDS, true);
    const live = ctrl.captureLiveTransform();
    expect(live.scale).toBeGreaterThan(1.1);
    expect(live.scale).toBeLessThan(2.9);
    expect(live.x).toBeGreaterThan(5);
    expect(live.x).toBeLessThan(95);
  });
});
