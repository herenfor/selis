import { afterEach, describe, expect, it, vi } from "vitest";
import { ChapterSeam } from "./chapterSeam";
import type { CurlState } from "../render/curl/curlGeometry";
import { CURL_DRAG_MIN_MS, type ChapterSeamCurlSheet } from "../render/curlPageMotion";
import { FLIP_TAP_SINGLE_MS } from "../render/bookFlipSurface";
import type { ChapterSeamFlipSurface } from "../render/bookFlipFullBleed";

/** Two iframe stand-ins: inline transform plus a manually finished WAAPI animation. */
function fakeElement() {
  const styles = new Map<string, string>();
  const priorities = new Map<string, string>();
  const attrs = new Map<string, string>();
  const children: HTMLElement[] = [];
  const speed = vi.fn();
  const runs: Array<{ finish(): void; fail(error: unknown): void; cancelled: boolean; frames: Keyframe[]; options?: KeyframeAnimationOptions; startTime: number | null }> = [];
  const element = {
    style: {
      setProperty: (name: string, value: string, priority = "") => {
        styles.set(name, value);
        priorities.set(name, priority);
      },
      getPropertyValue: (name: string) => styles.get(name) ?? "",
      getPropertyPriority: (name: string) => priorities.get(name) ?? "",
      removeProperty: (name: string) => {
        styles.delete(name);
        priorities.delete(name);
      },
    },
    setAttribute: (name: string, value: string) => { attrs.set(name, value); },
    getAttribute: (name: string) => attrs.get(name) ?? null,
    removeAttribute: (name: string) => { attrs.delete(name); },
    appendChild: (child: HTMLElement) => {
      children.push(child);
      (child as unknown as { parentElement: HTMLElement | null }).parentElement = element as unknown as HTMLElement;
      return child;
    },
    removeChild: (child: HTMLElement) => {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      (child as unknown as { parentElement: HTMLElement | null }).parentElement = null;
      return child;
    },
    remove: () => {
      const parent = (element as unknown as { parentElement?: { removeChild?: (el: HTMLElement) => void } | null }).parentElement;
      parent?.removeChild?.(element as unknown as HTMLElement);
    },
    closest: () => null,
    ownerDocument: { defaultView: { getComputedStyle: () => ({ transform: "none" }) } },
    animate: (frames: Keyframe[], options?: KeyframeAnimationOptions) => {
      let resolve!: () => void;
      let reject!: (error: unknown) => void;
      const finished = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
      finished.catch(() => {});
      const run = { cancelled: false, frames, options, startTime: null as number | null, finish: () => resolve(), fail: (error: unknown) => reject(error), cancel: () => { run.cancelled = true; reject(new Error("cancelled")); } };
      runs.push(run);
      return {
        finished,
        cancel: run.cancel,
        currentTime: 20,
        playbackRate: 1,
        timeline: { currentTime: 900.5 },
        get startTime() { return run.startTime; },
        set startTime(value: number | null) { run.startTime = value; },
        effect: { getComputedTiming: () => ({ endTime: 260 }) },
        updatePlaybackRate: speed,
      };
    },
  };
  return { element: element as unknown as HTMLElement, speed, children, transform: () => styles.get("transform") ?? null,
    styleValue: (name: string) => styles.get(name) ?? null, attrValue: (name: string) => attrs.get(name) ?? null, runs };
}

function fakeCurlCanvas() {
  const el = fakeElement();
  const styleProxy = new Proxy(el.element.style as unknown as Record<string, unknown>, {
    set(target, prop, value) {
      if (typeof prop === "string") {
        const cssProp = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
        (target as unknown as CSSStyleDeclaration).setProperty(cssProp, String(value));
      }
      return true;
    },
    get(target, prop) {
      if (prop in target) return target[prop as string];
      if (typeof prop === "string") {
        const cssProp = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
        return (target as unknown as CSSStyleDeclaration).getPropertyValue(cssProp);
      }
      return undefined;
    },
  });
  Object.defineProperty(el.element, "style", { configurable: true, value: styleProxy });
  return el;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function seam(direction: 1 | -1, progression: "ltr" | "rtl" = "ltr", motion: "slide" | "cover" | "flip" | "curl" = "slide") {
  const current = fakeElement();
  const neighbor = fakeElement();
  const host = fakeElement();
  for (const screen of [current, neighbor]) Object.assign(screen.element, { parentElement: host.element });
  const onSettled = vi.fn();
  const instance = new ChapterSeam({
    direction, current: current.element, neighbor: neighbor.element, width: 800, progression,
    touch: true, motion, onSettled, onFault: vi.fn(),
  });
  const finishAll = async () => {
    for (const run of [...current.runs, ...neighbor.runs]) if (!run.cancelled) run.finish();
    await flush();
  };
  return { instance, current, neighbor, host, onSettled, finishAll };
}

describe("ChapterSeam", () => {
  it("places the next chapter one screen beside the chapter edge and follows the finger 1:1", () => {
    const { instance, current, neighbor } = seam(1);
    expect(current.transform()).toBe("translate3d(0px, 0, 0)");
    expect(neighbor.transform()).toBe("translate3d(800px, 0, 0)");
    const ticket = instance.beginDrag(1)!;
    instance.drag(ticket, -300);
    expect(current.transform()).toBe("translate3d(-300px, 0, 0)");
    expect(neighbor.transform()).toBe("translate3d(500px, 0, 0)");
    // One gesture crosses at most the one seam.
    instance.drag(ticket, -1200);
    expect(neighbor.transform()).toBe("translate3d(0px, 0, 0)");
  });

  it("mirrors the neighbour to the left for right-to-left books", () => {
    const { current, neighbor } = seam(1, "rtl");
    expect(current.transform()).toBe("translate3d(0px, 0, 0)");
    expect(neighbor.transform()).toBe("translate3d(-800px, 0, 0)");
  });

  it("lands on the neighbour after a forward release and keeps both leaves in their final place", async () => {
    const { instance, current, neighbor, onSettled, finishAll } = seam(1);
    const ticket = instance.beginDrag(1)!;
    instance.drag(ticket, -500);
    expect(instance.release(ticket, 1, 1.2)).toBe(true);
    expect(current.runs).toHaveLength(1);
    expect(neighbor.runs).toHaveLength(1);
    expect(current.runs[0].frames).toHaveLength(2);
    expect(current.runs[0].options?.easing).toMatch(/^cubic-bezier\(/);
    expect(current.runs[0].startTime).toBe(900.5);
    expect(neighbor.runs[0].startTime).toBe(900.5);
    await finishAll();
    expect(onSettled).toHaveBeenCalledWith(true);
    // Held until the host promotes the cached chapter; only then disposed.
    expect(neighbor.transform()).toBe("translate3d(0px, 0, 0)");
    expect(current.transform()).toBe("translate3d(-800px, 0, 0)");
    instance.dispose();
    expect(current.transform()).toBeNull();
    expect(neighbor.transform()).toBeNull();
  });

  it("springs back to the current chapter when the drag is not taken", async () => {
    const { instance, onSettled, finishAll } = seam(1);
    const ticket = instance.beginDrag(1)!;
    instance.drag(ticket, -200);
    expect(instance.release(ticket, 0, null)).toBe(true);
    await finishAll();
    expect(onSettled).toHaveBeenCalledWith(false);
  });

  it("turns by command, reverses on an opposite command and reports a second same-way turn as beyond", async () => {
    const { instance, current, neighbor, onSettled, finishAll } = seam(1);
    expect(instance.turn(1, 1)).toBe("moving");
    expect(current.speed).not.toHaveBeenCalled();
    expect(instance.turn(2, 1)).toBe("beyond");
    expect(current.speed).toHaveBeenCalledWith(15);
    expect(neighbor.speed).toHaveBeenCalledWith(15);
    expect(onSettled).not.toHaveBeenCalled();
    expect(instance.turn(2, 1)).toBe("duplicate");
    expect(instance.turn(3, -1)).toBe("moving");
    await finishAll();
    expect(onSettled).toHaveBeenLastCalledWith(false);
  });

  it("cancels a half-built pair of animations and reports the fault instead of settling", () => {
    const current = fakeElement();
    const neighbor = fakeElement();
    (neighbor.element as unknown as { animate: () => never }).animate = () => { throw new Error("no animations"); };
    const onSettled = vi.fn();
    let instance: ChapterSeam | null = null;
    // The host releases ownership on a fault, as ReaderView's cancel path does.
    const onFault = vi.fn(() => instance?.dispose());
    instance = new ChapterSeam({ direction: 1, current: current.element, neighbor: neighbor.element, width: 800,
      progression: "ltr", touch: true, onSettled, onFault });
    expect(instance.turn(1, 1)).toBe("moving");
    expect(current.runs).toHaveLength(1);
    expect(current.runs[0].cancelled).toBe(true);
    expect(onFault).toHaveBeenCalledTimes(1);
    expect(onSettled).not.toHaveBeenCalled();
    expect(current.transform()).toBeNull();
  });

  it.each(["cover", "slide"] as const)("does not abort a healthy %s handoff on slow frames, and reports a WAAPI fault once ignoring late callbacks", async (motion) => {
    vi.useFakeTimers();
    try {
      const current = fakeElement();
      const neighbor = fakeElement();
      const onFault = vi.fn();
      const onSettled = vi.fn();
      const instance = new ChapterSeam({ direction: 1, current: current.element, neighbor: neighbor.element,
        width: 800, progression: "ltr", motion, handoff: true, touch: false, onSettled, onFault });
      expect(instance.turn(1, 1)).toBe("moving");
      // Even a 600ms GPU raster hitch must NOT trip any hair-trigger deadline timer.
      await vi.advanceTimersByTimeAsync(600);
      expect(onFault).not.toHaveBeenCalled();
      expect(instance.done).toBe(false);
      // Real WAAPI animation rejection faults once and ignores subsequent completions.
      current.runs[0].fail(new Error("animation aborted"));
      await Promise.resolve();
      await Promise.resolve();
      expect(onFault).toHaveBeenCalledExactlyOnceWith(expect.any(Error), 1);
      expect(instance.done).toBe(true);
      expect(current.transform()).toBeNull();
      expect(neighbor.transform()).toBeNull();
      for (const run of [...current.runs, ...neighbor.runs]) run.finish();
      await Promise.resolve();
      expect(onSettled).not.toHaveBeenCalled();
      expect(onFault).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it("brings the previous chapter in from its last screen when turning back", async () => {
    const { instance, current, neighbor, onSettled, finishAll } = seam(-1);
    expect(current.transform()).toBe("translate3d(0px, 0, 0)");
    expect(neighbor.transform()).toBe("translate3d(-800px, 0, 0)");
    expect(instance.turn(1, -1)).toBe("moving");
    await finishAll();
    expect(onSettled).toHaveBeenCalledWith(true);
    expect(neighbor.transform()).toBe("translate3d(0px, 0, 0)");
    expect(current.transform()).toBe("translate3d(800px, 0, 0)");
  });

  it("moves a prepared track like pages in one chapter: later commands retarget, one landing at the end", async () => {
    const screens = [fakeElement(), fakeElement(), fakeElement(), fakeElement()];
    const onSettled = vi.fn();
    // Reading order: previous group, current, next, the one after.
    const instance = new ChapterSeam({ direction: 1, current: screens[1].element, neighbor: screens[2].element,
      track: screens.map((screen) => screen.element), width: 800, progression: "rtl", touch: true, onSettled, onFault: vi.fn() });
    expect(screens.map((screen) => screen.transform())).toEqual([
      "translate3d(800px, 0, 0)", "translate3d(0px, 0, 0)", "translate3d(-800px, 0, 0)", "translate3d(-1600px, 0, 0)"]);
    expect(instance.turn(1, 1)).toBe("moving");
    expect(instance.turn(2, 1)).toBe("moving");
    expect(instance.turn(3, 1)).toBe("beyond");
    for (const screen of screens) for (const run of screen.runs) if (!run.cancelled) run.finish();
    await flush();
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledWith(true);
    expect(instance.settledScreen).toBe(3);
    expect(screens[3].transform()).toBe("translate3d(0px, 0, 0)");
  });

  it("reports no landed screen when a track returns to where it started", async () => {
    const screens = [fakeElement(), fakeElement(), fakeElement()];
    const onSettled = vi.fn();
    const instance = new ChapterSeam({ direction: -1, current: screens[1].element, neighbor: screens[0].element,
      track: screens.map((screen) => screen.element), width: 800, progression: "ltr", touch: true, onSettled, onFault: vi.fn() });
    instance.turn(1, -1);
    instance.turn(2, 1);
    for (const screen of screens) for (const run of screen.runs) if (!run.cancelled) run.finish();
    await flush();
    expect(onSettled).toHaveBeenCalledWith(false);
    expect(instance.settledScreen).toBeNull();
  });

  it.each(["flip", "curl"] as const)("%s flips a whole RTL iframe without moving the neighbor and restores its geometry", async (motion) => {
    const { instance, current, neighbor, onSettled, finishAll } = seam(1, "rtl", motion);
    const ticket = instance.beginDrag(1)!;
    instance.drag(ticket, -400);
    expect(current.transform()).toBe("rotateY(48deg)");
    expect(current.styleValue("transform-origin")).toBe("right center");
    expect(neighbor.transform()).toBe("translate3d(0px, 0, 0)");
    instance.release(ticket, 1, 1);
    await finishAll();
    expect(onSettled).toHaveBeenCalledWith(true);
    instance.dispose();
    expect(current.styleValue("transform-origin")).toBeNull();
  });

  it.each([["flip", "ltr", -1], ["curl", "ltr", -1], ["flip", "rtl", 1], ["curl", "rtl", 1]] as const)(
    "%s brings the previous chapter down from the %s spine over the stationary origin", async (motion, progression, sign) => {
      const { instance, current, neighbor, host, onSettled, finishAll } = seam(-1, progression, motion);
      expect(host.styleValue("perspective")).toBe("6800px");
      expect(host.styleValue("perspective-origin")).toBe("center center");
      expect(neighbor.styleValue("z-index")).toBe("2");
      expect(neighbor.styleValue("transform-origin")).toBe(sign < 0 ? "left center" : "right center");
      expect(neighbor.transform()).toBe(`rotateY(${sign * 96}deg)`);
      const ticket = instance.beginDrag(-1)!;
      instance.drag(ticket, 200);
      expect(neighbor.transform()).toBe(`rotateY(${sign * 72}deg)`);
      instance.release(ticket, -1, -1);
      expect(current.runs).toHaveLength(0);
      expect(neighbor.runs[0].frames.at(-1)!.transform).toBe("rotateY(0deg)");
      await finishAll();
      expect(onSettled).toHaveBeenCalledWith(true);
      instance.dispose();
      expect(neighbor.styleValue("transform-origin")).toBeNull();
      expect(host.styleValue("perspective")).toBeNull();
    });

  it("cover keeps the next chapter underneath and slides only the current page out without mutating filter", () => {
    const { instance, current, neighbor } = seam(1, "ltr", "cover");
    expect(current.transform()).toBe("translate3d(0px, 0, 0)");
    expect(neighbor.transform()).toBe("translate3d(0px, 0, 0)");
    expect(current.styleValue("z-index")).toBe("2");
    expect(neighbor.styleValue("z-index")).toBe("1");
    expect(current.styleValue("background-color")).toBe("#fff");
    expect(current.attrValue("data-cover-shadow")).toBe("next");
    expect(current.styleValue("box-shadow")).toBeNull();
    expect(neighbor.styleValue("filter")).toBeNull();
    const ticket = instance.beginDrag(1)!;
    instance.drag(ticket, -400);
    expect(current.transform()).toBe("translate3d(-400px, 0, 0)");
    expect(neighbor.transform()).toBe("translate3d(0px, 0, 0)");
    expect(neighbor.styleValue("filter")).toBeNull();
  });

  it("cover turns back by sliding the current chapter right over the previous one", () => {
    const { instance, current, neighbor } = seam(-1, "ltr", "cover");
    expect(current.transform()).toBe("translate3d(0px, 0, 0)");
    expect(neighbor.transform()).toBe("translate3d(0px, 0, 0)");
    expect(current.attrValue("data-cover-shadow")).toBe("prev");
    const ticket = instance.beginDrag(-1)!;
    instance.drag(ticket, 400);
    expect(current.transform()).toBe("translate3d(400px, 0, 0)");
    expect(neighbor.transform()).toBe("translate3d(0px, 0, 0)");
    expect(neighbor.styleValue("filter")).toBeNull();
  });

  it("cover mirrors the shadow and movement for right-to-left books", () => {
    const { instance, current, neighbor } = seam(1, "rtl", "cover");
    expect(current.attrValue("data-cover-shadow")).toBe("prev");
    const ticket = instance.beginDrag(1)!;
    instance.drag(ticket, -400);
    expect(current.transform()).toBe("translate3d(400px, 0, 0)");
    expect(neighbor.transform()).toBe("translate3d(0px, 0, 0)");
  });

  it("cover lands on the neighbour and clears its presentation on dispose", async () => {
    const { instance, current, neighbor, onSettled, finishAll } = seam(1, "ltr", "cover");
    const ticket = instance.beginDrag(1)!;
    instance.drag(ticket, -500);
    expect(instance.release(ticket, 1, 1.2)).toBe(true);
    expect(current.runs).toHaveLength(1);
    expect(neighbor.runs).toHaveLength(0);
    expect(current.runs[0].frames).toHaveLength(2);
    expect(current.runs[0].options?.easing).toMatch(/^cubic-bezier\(/);
    expect(current.runs[0].startTime).toBe(900.5);
    await finishAll();
    expect(onSettled).toHaveBeenCalledWith(true);
    expect(current.transform()).toBe("translate3d(-800px, 0, 0)");
    expect(neighbor.transform()).toBe("translate3d(0px, 0, 0)");
    expect(neighbor.styleValue("filter")).toBeNull();
    instance.dispose();
    expect(current.transform()).toBeNull();
    expect(neighbor.transform()).toBeNull();
    expect(current.styleValue("z-index")).toBeNull();
    expect(current.attrValue("data-cover-shadow")).toBeNull();
    expect(neighbor.styleValue("filter")).toBeNull();
  });

  it("cover preserves the reader's visual filter completely untouched without brightness()", () => {
    const current = fakeElement();
    const neighbor = fakeElement();
    neighbor.element.style.setProperty("filter", 'url("#sepia")');
    const instance = new ChapterSeam({ direction: 1, current: current.element, neighbor: neighbor.element,
      width: 800, progression: "ltr", touch: true, motion: "cover", onSettled: vi.fn(), onFault: vi.fn() });
    expect(neighbor.styleValue("filter")).toBe('url("#sepia")');
    const ticket = instance.beginDrag(1)!;
    instance.drag(ticket, -400);
    expect(neighbor.styleValue("filter")).toBe('url("#sepia")');
    instance.dispose();
    expect(neighbor.styleValue("filter")).toBe('url("#sepia")');
  });

  it("cover ignores a longer prepared track so no third chapter shows through", () => {
    const screens = [fakeElement(), fakeElement(), fakeElement()];
    const instance = new ChapterSeam({ direction: 1, current: screens[0].element, neighbor: screens[1].element,
      track: screens.map((screen) => screen.element), width: 800, progression: "ltr", touch: true,
      motion: "cover", onSettled: vi.fn(), onFault: vi.fn() });
    expect(screens[2].transform()).toBeNull();
    expect(screens[0].transform()).toBe("translate3d(0px, 0, 0)");
    expect(screens[1].transform()).toBe("translate3d(0px, 0, 0)");
    instance.dispose();
  });

  it("expedites handoff even when WAAPI animation currentTime is null on the first frame", () => {
    const current = fakeElement();
    const neighbor = fakeElement();
    const makeNullTimeAnimate = (speed: ReturnType<typeof vi.fn>) => () => {
      const finished = new Promise<void>(() => {});
      return {
        finished,
        cancel: vi.fn(),
        currentTime: null,
        playbackRate: 1,
        effect: { getComputedTiming: () => ({ endTime: 280 }) },
        updatePlaybackRate: speed,
      };
    };
    (current.element as unknown as { animate: unknown }).animate = makeNullTimeAnimate(current.speed);
    (neighbor.element as unknown as { animate: unknown }).animate = makeNullTimeAnimate(neighbor.speed);
    const instance = new ChapterSeam({
      direction: 1, current: current.element, neighbor: neighbor.element, width: 800,
      progression: "ltr", touch: false, onSettled: vi.fn(), onFault: vi.fn(),
    });
    expect(instance.turn(1, 1)).toBe("moving");
    expect(instance.turn(2, 1)).toBe("beyond");
    expect(current.speed).toHaveBeenCalledWith(17.5);
    expect(neighbor.speed).toHaveBeenCalledWith(17.5);
    instance.dispose();
  });

  it("uses cached surfaceBackground in cover mode without reading getComputedStyle on frame 0", () => {
    const current = fakeElement();
    const neighbor = fakeElement();
    const getComputedStyle = vi.fn(() => ({ backgroundColor: "rgb(1, 2, 3)", transform: "none" }));
    (current.element as unknown as { ownerDocument: unknown }).ownerDocument = { defaultView: { getComputedStyle } };
    const instance = new ChapterSeam({
      direction: 1, current: current.element, neighbor: neighbor.element, width: 800,
      progression: "ltr", touch: false, motion: "cover", surfaceBackground: "rgb(250, 245, 235)",
      onSettled: vi.fn(), onFault: vi.fn(),
    });
    expect(getComputedStyle).not.toHaveBeenCalled();
    expect(current.styleValue("background-color")).toBe("rgb(250, 245, 235)");
    instance.dispose();
  });

  it("reads in-flight slide position from the origin screen rather than screens[0]", () => {
    const prev = fakeElement();
    const current = fakeElement();
    const next = fakeElement();
    const OriginalMatrix = globalThis.DOMMatrixReadOnly;
    // Minimal 2D matrix parser so this runs cleanly under Node without a browser DOMMatrixReadOnly.
    globalThis.DOMMatrixReadOnly = class {
      m41: number;
      constructor(init?: string) {
        const match = /matrix\([^,]+,[^,]+,[^,]+,[^,]+,\s*([^,]+),/.exec(init ?? "");
        this.m41 = match ? Number(match[1]) : 0;
      }
    } as unknown as typeof DOMMatrixReadOnly;
    try {
      // Simulate screens[0] returning "" (e.g. hidden/detached standby), while current (origin=1)
      // has already moved to x = -780px (position = 800 - (-780) = 1580, right beside screen 2).
      (prev.element as unknown as { ownerDocument: unknown }).ownerDocument = {
        defaultView: { getComputedStyle: () => ({ transform: "" }) },
      };
      (current.element as unknown as { ownerDocument: unknown }).ownerDocument = {
        defaultView: { getComputedStyle: () => ({ transform: "matrix(1, 0, 0, 1, -780, 0)" }) },
      };
      const instance = new ChapterSeam({
        direction: 1,
        current: current.element,
        neighbor: next.element,
        track: [prev.element, current.element, next.element],
        width: 800,
        progression: "ltr",
        touch: true,
        onSettled: vi.fn(),
        onFault: vi.fn(),
      });
      expect(instance.turn(1, 1)).toBe("moving");
      const ticket = instance.beginDrag(1)!;
      expect(ticket).not.toBeNull();
      // Interrupted near screen 2 (position 1580): current stays at -780px, never snapping back to 0px.
      expect(current.transform()).toBe("translate3d(-780px, 0, 0)");
      expect(next.transform()).toBe("translate3d(20px, 0, 0)");
      instance.dispose();
    } finally {
      globalThis.DOMMatrixReadOnly = OriginalMatrix;
    }
  });

  it.each([
    { direction: 1 as const, progression: "ltr" as const, expectedAxis: 1 },
    { direction: -1 as const, progression: "ltr" as const, expectedAxis: 1 },
    { direction: 1 as const, progression: "rtl" as const, expectedAxis: -1 },
    { direction: -1 as const, progression: "rtl" as const, expectedAxis: -1 },
  ])("WebGL curl hides screens[0] (Earlier), shows screens[1] (Later), uses bookRtl and opposite drag dy sign (dir=$direction $progression)", ({ direction, progression, expectedAxis }) => {
    const current = fakeElement();
    const neighbor = fakeElement();
    const host = fakeElement();
    for (const screen of [current, neighbor]) Object.assign(screen.element, { parentElement: host.element });
    const canvas = fakeCurlCanvas();
    const render = vi.fn((_state: CurlState) => {});
    const release = vi.fn();
    const curlSheet: ChapterSeamCurlSheet = {
      sheet: {
        canvas: canvas.element as unknown as HTMLCanvasElement,
        renderer: {
          resize: vi.fn(),
          setPageTexture: vi.fn(),
          usePageTexture: vi.fn(() => true),
          clearPageTextures: vi.fn(),
          render,
          dispose: vi.fn(),
        },
        aspect: 1.5,
        backColor: [0.95, 0.95, 0.95],
      },
      release,
    };

    const instance = new ChapterSeam({
      direction,
      current: current.element,
      neighbor: neighbor.element,
      width: 800,
      progression,
      touch: true,
      motion: "curl",
      curlSheet,
      onSettled: vi.fn(),
      onFault: vi.fn(),
    });

    expect(instance.usesWebGLCurl).toBe(true);
    const earlier = direction === 1 ? current : neighbor;
    const later = direction === 1 ? neighbor : current;
    expect(earlier.styleValue("visibility")).toBe("hidden");
    expect(later.styleValue("visibility")).toBe("visible");
    expect(later.styleValue("z-index")).toBe("1");
    expect(host.children).toContain(canvas.element);
    expect(render.mock.calls[0][0].progress).toBeCloseTo(direction === 1 ? 0 : 1);

    // Drag with downward pointer motion (current > anchor) at mid-height:
    // Forward (origin=0) has dy > 0 -> negative normal.y; Backward (origin=1) flips dy < 0 -> positive normal.y.
    instance.setPointerHint(0.5, 0.7);
    const ticket = instance.beginDrag(direction)!;
    instance.drag(ticket, direction === 1 ? -400 : 400);
    const mid = render.mock.calls.at(-1)![0];
    expect(mid.progress).toBeCloseTo(0.5);
    expect(Math.sign(mid.normal.x)).toBe(expectedAxis);
    if (direction === 1) expect(mid.normal.y).toBeLessThan(0);
    else expect(mid.normal.y).toBeGreaterThan(0);

    instance.dispose();
    expect(host.children).not.toContain(canvas.element);
    expect(earlier.styleValue("visibility")).toBeNull();
    expect(later.styleValue("visibility")).toBeNull();
    expect(later.styleValue("z-index")).toBeNull();
    expect(release).toHaveBeenCalledOnce();
  });

  it("WebGL curl mounts full-bleed onto sheet.fullBleed.host at z-index 30 and paces touch drag-release with C1 corner bloom", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 16));
    vi.stubGlobal("cancelAnimationFrame", clearTimeout);

    const current = fakeElement();
    const neighbor = fakeElement();
    const host = fakeElement();
    const app = fakeElement();
    for (const screen of [current, neighbor]) Object.assign(screen.element, { parentElement: host.element });
    const canvas = fakeCurlCanvas();
    const render = vi.fn((_state: CurlState) => {});
    const release = vi.fn();
    const onSettled = vi.fn();
    const curlSheet: ChapterSeamCurlSheet = {
      sheet: {
        canvas: canvas.element as unknown as HTMLCanvasElement,
        renderer: {
          resize: vi.fn(),
          setPageTexture: vi.fn(),
          usePageTexture: vi.fn(() => true),
          clearPageTextures: vi.fn(),
          render,
          dispose: vi.fn(),
        },
        aspect: 832 / 384,
        backColor: [0.95, 0.95, 0.95],
        fullBleed: { host: app.element, width: 384, height: 832 },
      },
      release,
    };

    const instance = new ChapterSeam({
      direction: 1,
      current: current.element,
      neighbor: neighbor.element,
      width: 384,
      progression: "ltr",
      touch: true,
      motion: "curl",
      curlSheet,
      onSettled,
      onFault: vi.fn(),
    });

    expect(app.children).toContain(canvas.element);
    expect(host.children).not.toContain(canvas.element);
    expect(canvas.styleValue("position")).toBe("fixed");
    expect(canvas.styleValue("z-index")).toBe("30");
    expect(canvas.styleValue("width")).toBe("384px");
    expect(canvas.styleValue("height")).toBe("832px");

    // Short horizontal drag (p = 0.18, leafFraction = 0.82) followed by touch drag-release.
    instance.setPointerHint(0.5, 0.5);
    const ticket = instance.beginDrag(1)!;
    instance.drag(ticket, -384 * 0.18);
    const dragFrame = render.mock.calls.at(-1)![0];
    render.mockClear();

    expect(instance.release(ticket, 1, 1.5)).toBe(true);
    const releaseFrame0 = render.mock.calls[0][0];
    expect(releaseFrame0.progress).toBeCloseTo(dragFrame.progress, 4);
    expect(releaseFrame0.normal.y).toBeCloseTo(dragFrame.normal.y, 4);

    // At 160ms (~u = 0.48), still animating (duration >= round(CURL_DRAG_MIN_MS * 0.82) = 328ms) and bloomed into corner peel.
    await vi.advanceTimersByTimeAsync(160);
    expect(onSettled).not.toHaveBeenCalled();
    const mid = render.mock.calls.at(-1)![0];
    expect(Math.abs(mid.normal.y)).toBeGreaterThan(Math.abs(releaseFrame0.normal.y) + 0.15);

    await vi.advanceTimersByTimeAsync(Math.round(CURL_DRAG_MIN_MS * 0.82) + 80);
    expect(onSettled).toHaveBeenCalledWith(true);
    instance.dispose();
    expect(app.children).not.toContain(canvas.element);
    expect(release).toHaveBeenCalledOnce();
  });

  it("hardcover flip seam uses full-bleed surface when provided and paces tap turns with unhurried FLIP_TAP_SINGLE_MS duration", async () => {
    const current = fakeElement();
    const neighbor = fakeElement();
    const host = fakeElement();
    for (const screen of [current, neighbor]) Object.assign(screen.element, { parentElement: host.element });
    const leafNode = fakeElement();
    const shadowNode = fakeElement();
    const remove = vi.fn();
    const flipSurface: ChapterSeamFlipSurface = {
      spread: false,
      degrees: 96,
      tracks: [
        { node: leafNode.element, property: "transform", value: (p) => `rotateY(${-96 * p}deg)` },
        { node: shadowNode.element, property: "opacity", value: (p) => String(Math.sin(Math.PI * p)) },
      ],
      paint: vi.fn(),
      read: (held) => held,
      remove,
    };
    const onSettled = vi.fn();
    const instance = new ChapterSeam({
      direction: 1,
      current: current.element,
      neighbor: neighbor.element,
      width: 384,
      progression: "ltr",
      touch: true,
      motion: "flip",
      flipSurface,
      onSettled,
      onFault: vi.fn(),
    });

    expect(instance.usesFullBleedFlip).toBe(true);
    expect(current.styleValue("visibility")).toBe("hidden");
    expect(neighbor.styleValue("visibility")).toBe("visible");
    expect(instance.turn(1, 1)).toBe("moving");
    expect(leafNode.runs).toHaveLength(1);
    expect(Number(leafNode.runs[0].options?.duration)).toBeGreaterThanOrEqual(FLIP_TAP_SINGLE_MS);
    leafNode.runs[0].finish();
    shadowNode.runs[0].finish();
    await flush();
    expect(onSettled).toHaveBeenCalledWith(true);
    instance.dispose();
    expect(remove).toHaveBeenCalledOnce();
    expect(current.styleValue("visibility")).toBeNull();
    expect(neighbor.styleValue("visibility")).toBeNull();
  });

  it("expediteIfSettlingToward expedites only same-direction settling, never idle/dragging/spring-back/opposite/disposed", async () => {
    const forward = seam(1);
    expect(forward.instance.expediteIfSettlingToward(1)).toBe(false);
    expect(forward.instance.expediteIfSettlingToward(-1)).toBe(false);
    expect(forward.current.speed).not.toHaveBeenCalled();

    const ticket = forward.instance.beginDrag(1)!;
    forward.instance.drag(ticket, -200);
    expect(forward.instance.expediteIfSettlingToward(1)).toBe(false);
    expect(forward.instance.expediteIfSettlingToward(-1)).toBe(false);
    expect(forward.current.speed).not.toHaveBeenCalled();

    // Springing back to currentPage (targetPage === currentPage) must not expedite.
    expect(forward.instance.release(ticket, 0, null)).toBe(true);
    expect(forward.instance.expediteIfSettlingToward(1)).toBe(false);
    expect(forward.instance.expediteIfSettlingToward(-1)).toBe(false);
    expect(forward.current.speed).not.toHaveBeenCalled();
    await forward.finishAll();

    // Settling forward: opposite direction returns false, same direction expedites.
    expect(forward.instance.turn(1, 1)).toBe("moving");
    expect(forward.instance.expediteIfSettlingToward(-1)).toBe(false);
    expect(forward.current.speed).not.toHaveBeenCalled();
    expect(forward.instance.expediteIfSettlingToward(1)).toBe(true);
    expect(forward.current.speed).toHaveBeenCalledWith(15);
    expect(forward.neighbor.speed).toHaveBeenCalledWith(15);

    forward.instance.dispose();
    expect(forward.instance.expediteIfSettlingToward(1)).toBe(false);

    // Settling backward: matches -1 only.
    const backward = seam(-1);
    expect(backward.instance.turn(1, -1)).toBe("moving");
    expect(backward.instance.expediteIfSettlingToward(1)).toBe(false);
    expect(backward.current.speed).not.toHaveBeenCalled();
    expect(backward.instance.expediteIfSettlingToward(-1)).toBe(true);
    expect(backward.current.speed).toHaveBeenCalledWith(15);
    expect(backward.neighbor.speed).toHaveBeenCalledWith(15);
    backward.instance.dispose();
  });
});
