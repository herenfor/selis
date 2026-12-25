import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { TransformPageMotion } from "./transformPageMotion";
import { desktopSettlePlan, settlePlan } from "./pageMotion";

/** 只解析 matrix(a,b,c,d,e,f) 的 e（m41）；测试环境没有 DOMMatrix。 */
class FakeMatrix {
  m41: number;
  constructor(value: string) {
    this.m41 = Number(/matrix\([^,]+,[^,]+,[^,]+,[^,]+,\s*([-\d.e]+)/.exec(value)?.[1] ?? 0);
  }
}

function fakeViewer(options: { scrollWidth?: () => number } = {}) {
  const events: string[] = [];
  const style = new Map<string, { value: string; priority: string }>();
  let presentedX: number | null = null;
  let scrollLeft = 0;
  const viewer = {
    events,
    style: {
      getPropertyValue: (name: string) => style.get(name)?.value ?? "",
      getPropertyPriority: (name: string) => style.get(name)?.priority ?? "",
      setProperty: (name: string, value: string, priority = "") => {
        events.push(`set ${name}=${value}`);
        style.set(name, { value, priority });
      },
      removeProperty: (name: string) => { events.push(`remove ${name}`); style.delete(name); },
    },
    get scrollLeft() { return scrollLeft; },
    set scrollLeft(value: number) { events.push(`scrollLeft=${value}`); scrollLeft = value; },
    // 浏览器 scrollWidth 至少等于 clientWidth；短章扩成 5 屏会虚增宽度。
    get scrollWidth() { return Math.max(options.scrollWidth?.() ?? 1000, viewer.clientWidth); },
    get clientWidth() { return Number.parseFloat(style.get("width")?.value ?? "100"); },
    animations: [] as Array<{ cancelled: boolean; finishCalled: boolean; resolve: () => void;
      frames: Keyframe[]; options?: KeyframeAnimationOptions; startTime: number | null;
      timeline: { currentTime: number } }>,
    animate(frames: Keyframe[], options?: KeyframeAnimationOptions) {
      let resolve!: () => void;
      let reject!: (error: unknown) => void;
      const finished = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
      const record = {
        cancelled: false,
        finishCalled: false,
        frames, options,
        startTime: null as number | null,
        timeline: { currentTime: 1234.5 },
        resolve: () => resolve(),
        finished,
        cancel() { events.push("cancel"); record.cancelled = true; reject(new Error("AbortError")); },
        finish() { record.finishCalled = true; },
      };
      viewer.animations.push(record);
      return record as unknown as Animation;
    },
    present(x: number | null) { presentedX = x; },
    ownerDocument: {
      defaultView: {
        getComputedStyle: () => ({
          transform: presentedX === null
            ? (style.get("transform")?.value.replace(/translateX\(([-\d.e]+)px\)/, "matrix(1, 0, 0, 1, $1, 0)") ?? "none")
            : `matrix(1, 0, 0, 1, ${presentedX}, 0)`,
        }),
      },
    },
  };
  style.set("width", { value: "100px", priority: "" });
  scrollLeft = 300;
  return viewer;
}

const layout = { offsets: [0, 100, 200, 300, 400, 500, 600, 700, 800, 900], step: 100, columnsPerScreen: 1 };

beforeAll(() => { (globalThis as Record<string, unknown>).DOMMatrixReadOnly = FakeMatrix; });
afterAll(() => { delete (globalThis as Record<string, unknown>).DOMMatrixReadOnly; });

describe("transform page motion driver", () => {
  it.each(["ltr", "rtl"] as const)("keeps the companion locked to every %s drag sample, including an interrupted slide", progression => {
    const viewer = fakeViewer();
    const companion = fakeViewer();
    const sign = progression === "rtl" ? -1 : 1;
    viewer.scrollLeft = 300 * sign;
    const driver = new TransformPageMotion(viewer as unknown as HTMLElement,
      { ...layout, progression, columnsPerScreen: 2 }, 300, error => { throw error; });
    driver.setCompanions([{ element: companion as unknown as HTMLElement, origin: 400 }]);
    driver.animateTo(400, desktopSettlePlan(100, 100), () => {});
    viewer.present(sign * (Math.abs(viewer.scrollLeft) + 200 - 336));
    driver.interrupt();
    for (const position of [340, 383, 355, 400, 382]) {
      driver.write(position);
      expect(companion.style.getPropertyValue("transform")).toBe(`translate3d(${sign * (400 - position)}px, 0, 0)`);
      expect(driver.read().position).toBe(position);
    }
    driver.dispose();
  });

  it("never leaves just the main slide running if the companion animation cannot start", () => {
    const viewer = fakeViewer();
    const companion = fakeViewer();
    companion.animate = () => { throw new Error("animation unavailable"); };
    const driver = new TransformPageMotion(viewer as unknown as HTMLElement, layout, 300, error => { throw error; });
    driver.setCompanions([{ element: companion as unknown as HTMLElement, origin: 400 }]);
    let done = false;
    driver.animateTo(400, desktopSettlePlan(100, 100), () => { done = true; });
    expect(done).toBe(true);
    expect(viewer.animations[0].cancelled).toBe(true);
    expect(driver.read().position).toBe(400);
    expect(companion.style.getPropertyValue("transform")).toBe("translate3d(0px, 0, 0)");
    driver.dispose();
  });

  it("moves companions with the content and holds them where the motion stops", async () => {
    const viewer = fakeViewer();
    const companion = fakeViewer();
    const faults: unknown[] = [];
    const driver = new TransformPageMotion(viewer as unknown as HTMLElement, layout, 300, error => faults.push(error));
    // The companion sits in place while this chapter rests on 300 and slides one screen per 100px.
    driver.setCompanions([{ element: companion as unknown as HTMLElement, origin: 300 }]);
    expect(companion.style.getPropertyValue("transform")).toBe("translate3d(0px, 0, 0)");
    let done = 0;
    driver.animateTo(400, desktopSettlePlan(100, 100), () => done++);
    const frames = companion.animations[0].frames;
    expect(frames[0].transform).toBe("translate3d(0px, 0, 0)");
    expect(frames[frames.length - 1].transform).toBe("translate3d(-100px, 0, 0)");
    expect(companion.animations[0].options?.duration).toBe(viewer.animations[0].options?.duration);
    viewer.animations[0].resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(done).toBe(1);
    expect(companion.style.getPropertyValue("transform")).toBe("translate3d(-100px, 0, 0)");
    expect(companion.animations[0].cancelled).toBe(true);
    // An interruption holds the companion at the same displayed position as the content.
    driver.animateTo(300, desktopSettlePlan(-100, 100), () => done++);
    viewer.present(viewer.scrollLeft + 2 * 100 - 360); // visual position = window start + 2 screens - x
    expect(driver.interrupt().sample.position).toBe(360);
    expect(companion.style.getPropertyValue("transform")).toBe("translate3d(-60px, 0, 0)");
    expect(companion.animations[1].cancelled).toBe(true);
    expect(faults).toEqual([]);
  });
  it("vertical flow keeps native columns and permits a viewport wider than a short chapter", async () => {
    const viewer = fakeViewer({ scrollWidth: () => 240 });
    viewer.style.setProperty("column-count", "auto");
    viewer.scrollLeft = 0;
    const faults: unknown[] = [];
    const driver = new TransformPageMotion(viewer as unknown as HTMLElement, {
      offsets: [0, 100, 200], step: 100, columnsPerScreen: 1,
      progression: "rtl", nativeVerticalFlow: true,
    }, 0, error => faults.push(error));
    let done = 0;
    driver.animateTo(100, desktopSettlePlan(100, 100), () => done++);
    expect(viewer.style.getPropertyValue("column-count")).toBe("auto");
    expect(viewer.clientWidth).toBe(300);
    const old = viewer.animations[0];
    viewer.present(-60); // native-window origin 100 minus 60 => visual position 40
    expect(driver.interrupt().sample.position).toBe(40);
    viewer.present(null);
    driver.animateTo(0, desktopSettlePlan(-40, 100), () => done++);
    old.resolve();
    await Promise.resolve();
    expect(done).toBe(0);
    driver.settleTo(200);
    expect(viewer.scrollLeft).toBe(-200);
    expect(viewer.style.getPropertyValue("column-count")).toBe("auto");
    expect(viewer.clientWidth).toBe(100);
    expect(faults).toEqual([]);
  });
  it("uses screen-wide vertical leaf offsets and restores the shared motion window on interruption", () => {
    const viewer = fakeViewer();
    viewer.style.setProperty("margin-left", "0px");
    viewer.style.setProperty("column-count", "auto");
    viewer.scrollLeft = 0;
    const faults: unknown[] = [];
    const driver = new TransformPageMotion(viewer as unknown as HTMLElement, {
      offsets: [0, 100, 200], step: 100, columnsPerScreen: 1,
      progression: "rtl", nativeVerticalFlow: true,
    }, 0, error => faults.push(error));
    driver.animateTo(100, desktopSettlePlan(100, 100), () => {});
    expect(viewer.style.getPropertyValue("margin-left")).toBe("-100px");
    viewer.present(-60);
    expect(driver.interrupt().sample.position).toBe(40);
    viewer.present(null);
    driver.settleTo(200);
    expect(viewer.scrollLeft).toBe(-200);
    expect(viewer.style.getPropertyValue("margin-left")).toBe("0px");
    expect(viewer.clientWidth).toBe(100);
    expect(faults).toEqual([]);
  });
  it.each([2, 4, 10])("RTL %i-screen motion interrupts at its displayed position and restores a negative scroll origin", async screens => {
    const viewer = fakeViewer({ scrollWidth: () => screens * 100 });
    viewer.scrollLeft = 0;
    const faults: unknown[] = [];
    const driver = new TransformPageMotion(viewer as unknown as HTMLElement, {
      offsets: Array.from({ length: screens }, (_, i) => i * 100), step: 100,
      columnsPerScreen: 2, progression: "rtl",
    }, 0, e => faults.push(e));
    let done = 0;
    driver.animateTo(100, desktopSettlePlan(100, 100), () => done++);
    const old = viewer.animations[0];
    const mid = Math.floor(Math.min(5, screens) / 2);
    viewer.present(-(-viewer.scrollLeft + mid * 100 - 40));
    expect(driver.interrupt().sample.position).toBe(40);
    viewer.present(null);
    driver.animateTo(0, desktopSettlePlan(-40, 100), () => done++);
    old.resolve();
    await Promise.resolve();
    expect(done).toBe(0);
    driver.settleTo(100);
    expect(viewer.scrollLeft).toBe(-100);
    expect(driver.read().position).toBe(100);
    expect(viewer.style.getPropertyValue("width")).toBe("100px");
    expect(faults).toEqual([]);
  });
  it("zero-duration settle inside the window holds the retained window without tearing down geometry", () => {
    const viewer = fakeViewer();
    const settledWrites: number[] = [];
    const driver = new TransformPageMotion(
      viewer as unknown as HTMLElement,
      layout,
      300,
      () => {},
      (pos) => { settledWrites.push(pos); viewer.scrollLeft = pos; },
    );
    driver.write(400);
    expect(driver.active).toBe(true);
    viewer.events.length = 0;

    let done = 0;
    driver.animateTo(400, { durationMs: 0, tauMs: 90 }, () => done++);
    expect(done).toBe(1);
    expect(driver.active).toBe(true);
    expect(settledWrites).toEqual([]);
    expect(viewer.events.filter((e) => /(?:width|column-count|margin-left|scrollLeft)=/.test(e))).toEqual([]);
    expect(driver.read().position).toBe(400);

    // Exiting beyond the window routes through writeRestScroll atomically.
    driver.animateTo(900, desktopSettlePlan(500, 100), () => done++);
    expect(done).toBe(2);
    expect(driver.active).toBe(false);
    expect(settledWrites).toEqual([900]);
    expect(viewer.scrollLeft).toBe(900);
  });

  it("viewer.animate throwing after fault disposal cannot overwrite the fallback position", () => {
    const viewer = fakeViewer();
    viewer.animate = () => { throw new Error("WAAPI unavailable"); };
    const settledWrites: number[] = [];
    const driver = new TransformPageMotion(
      viewer as unknown as HTMLElement,
      layout,
      300,
      () => {
        driver.dispose();
        viewer.scrollLeft = 300;
      },
      (pos) => { settledWrites.push(pos); viewer.scrollLeft = pos; },
    );
    let completed = 0;
    driver.animateTo(400, desktopSettlePlan(100, 100), () => completed++);
    expect(completed).toBe(0);
    expect(viewer.scrollLeft).toBe(300);
    expect(settledWrites).toEqual([300]);
  });

  it("a burst beyond the bounded window commits its full target without showing clipped content", () => {
    const viewer = fakeViewer();
    const driver = new TransformPageMotion(viewer as unknown as HTMLElement, layout, 300, () => {});
    driver.write(300);
    let completed = 0;
    driver.animateTo(900, desktopSettlePlan(600, 100), () => completed++);
    expect(viewer.animations).toHaveLength(0);
    expect(viewer.scrollLeft).toBe(900);
    expect(driver.active).toBe(false);
    expect(completed).toBe(1);
  });

  it("a disposed faulting driver cannot move to its old target after the fallback takes over", () => {
    const viewer = fakeViewer({ scrollWidth: () =>
      Number(viewer.style.getPropertyValue("column-count") || 1) > 1 ? 2000 : 1000 });
    const driver = new TransformPageMotion(viewer as unknown as HTMLElement, layout, 300,
      () => driver.dispose());
    let completed = 0;
    driver.animateTo(400, desktopSettlePlan(100, 100), () => completed++);
    expect(viewer.scrollLeft).toBe(300);
    expect(viewer.animations).toHaveLength(0);
    expect(completed).toBe(0);
  });
  it("single-page column gap is not counted as a trailing gap when expanding the window", () => {
    const gap = 20;
    const viewer = fakeViewer({ scrollWidth: () => {
      const columns = Number(viewer.style.getPropertyValue("column-count") || 1);
      const columnWidth = (viewer.clientWidth - (columns - 1) * gap) / columns;
      return 10 * columnWidth + 9 * gap;
    } });
    const faults: unknown[] = [];
    const driver = new TransformPageMotion(viewer as unknown as HTMLElement, {
      offsets: Array.from({ length: 10 }, (_, page) => page * 120), step: 120, columnsPerScreen: 1,
    }, 300, error => faults.push(error));
    driver.write(360);
    expect(viewer.clientWidth).toBe(580);
    expect(viewer.scrollWidth).toBe(1180);
    expect(driver.read().position).toBe(360);
    expect(faults).toEqual([]);
    driver.settleTo(360);
    expect(viewer.clientWidth).toBe(100);
    expect(viewer.scrollWidth).toBe(1180);
    expect(viewer.scrollLeft).toBe(360);
  });
  it("desktop hands two endpoints and the unchanged cubic timing to the browser", async () => {
    const viewer = fakeViewer();
    const faults: unknown[] = [];
    const driver = new TransformPageMotion(viewer as unknown as HTMLElement, layout, 300,
      error => faults.push(error));
    const done = () => driver.holdSettledAt(400);
    driver.animateTo(400, desktopSettlePlan(100, 100), done);
    const animation = viewer.animations[0];
    expect(animation.frames).toHaveLength(2);
    expect(animation.options).toMatchObject({ duration: 280,
      easing: "cubic-bezier(0.3333333333, 1, 0.6666666667, 1)" });
    animation.resolve();
    await Promise.resolve();
    expect(driver.read().position).toBe(400);
    expect(faults).toEqual([]);
  });
  it.each([1, 2, 3, 4].flatMap(screens => [1, 2].map(columns => ({ screens, columns }))))(
    "$screens 屏短章、每屏 $columns 栏：准备/动画/中断读数不虚增章宽，退出恢复原几何",
    async ({ screens, columns }) => {
      const viewer = fakeViewer({ scrollWidth: () => screens * 100 });
      viewer.scrollLeft = 0;
      viewer.style.setProperty("column-count", String(columns));
      const faults: unknown[] = [];
      const driver = new TransformPageMotion(viewer as unknown as HTMLElement, {
        offsets: Array.from({ length: screens }, (_, i) => i * 100), step: 100, columnsPerScreen: columns,
      }, 0, e => faults.push(e));
      driver.write(0);
      expect(faults).toEqual([]);
      expect(viewer.scrollWidth).toBe(screens * 100);
      expect(driver.active).toBe(true);
      const target = (screens - 1) * 100;
      if (screens > 1) {
        driver.animateTo(target, { durationMs: 300, tauMs: 90 }, () => driver.holdSettledAt(target));
        expect(viewer.animations).toHaveLength(1);
        // 从正在呈现的 matrix 反算视觉坐标，覆盖偶数窗口与双栏。
        viewer.present(Math.floor(screens / 2) * 100 - target + 25);
        expect(driver.read().position).toBe(target - 25);
        viewer.present(null);
        viewer.animations[0].resolve();
        await Promise.resolve();
        expect(driver.read().position).toBe(target);
      }
      driver.settleTo(target);
      expect(viewer.scrollLeft).toBe(target);
      expect(viewer.style.getPropertyValue("width")).toBe("100px");
      expect(viewer.style.getPropertyValue("column-count")).toBe(String(columns));
      expect(driver.active).toBe(false);
      expect(faults).toEqual([]);
    },
  );

  it("中断：先写同位置底层样式再 cancel，不 finish 到旧目标；落定恢复原几何并停在真实落点", async () => {
    const viewer = fakeViewer();
    const faults: unknown[] = [];
    const driver = new TransformPageMotion(viewer as unknown as HTMLElement, layout, 300, (e) => faults.push(e));
    let done = 0;
    driver.animateTo(400, { durationMs: 300, tauMs: 90 }, () => { done++; });
    expect(driver.active).toBe(true);
    const windowStart = viewer.scrollLeft;
    // 合成层正在呈现 340 处：translateX = start + 2×100 − 340
    viewer.present(windowStart + 200 - 340);
    viewer.events.length = 0;
    const held = driver.interrupt();
    expect(held).toEqual({ kind: "held", sample: { position: 340 } });
    expect(viewer.events).toEqual([`set transform=translateX(${windowStart + 200 - 340}px)`, "cancel"]);
    expect(viewer.animations[0].finishCalled).toBe(false);
    await Promise.resolve();
    expect(done).toBe(0); // 被取消的一轮绝不 done
    expect(faults).toEqual([]); // 取消产生的拒绝被吞掉

    viewer.present(null);
    expect(driver.read().position).toBe(340);
    driver.settleTo(300);
    expect(driver.active).toBe(false);
    expect(viewer.style.getPropertyValue("width")).toBe("100px");
    expect(viewer.style.getPropertyValue("transform")).toBe("");
    expect(viewer.style.getPropertyValue("column-count")).toBe("");
    expect(viewer.scrollLeft).toBe(300);
  });

  it("落定保留窗口：下一次翻页不重写栏几何，显式退出仍恢复实际页", async () => {
    const viewer = fakeViewer();
    const driver = new TransformPageMotion(viewer as unknown as HTMLElement, layout, 300, () => {});
    driver.animateTo(400, { durationMs: 300, tauMs: 90 }, () => driver.holdSettledAt(400));
    viewer.animations[0].resolve();
    await Promise.resolve();
    expect(driver.read().position).toBe(400);
    expect(driver.active).toBe(true);
    expect(driver.windowScroll).toBe(viewer.scrollLeft);
    viewer.events.length = 0;
    driver.animateTo(500, { durationMs: 300, tauMs: 90 }, () => driver.holdSettledAt(500));
    viewer.animations[1].resolve();
    await Promise.resolve();
    expect(viewer.events.filter(e => /(?:width|column-count|margin-left)=/.test(e))).toEqual([]);
    expect(driver.read().position).toBe(500);
    driver.settleTo(driver.read().position);
    expect(viewer.scrollLeft).toBe(500);
    expect(viewer.style.getPropertyValue("width")).toBe("100px");
    expect(driver.active).toBe(false);
    expect(driver.windowScroll).toBeNull();
  });

  it("进入窗口改变了整章宽度（栏位被动）：恢复原几何、报故障并直接落到目标", () => {
    let width = 1000;
    const viewer = fakeViewer({ scrollWidth: () => width });
    const originalSet = viewer.style.setProperty;
    viewer.style.setProperty = (name: string, value: string, priority?: string) => {
      if (name === "column-count") width = 1200;
      originalSet(name, value, priority);
    };
    const faults: unknown[] = [];
    const driver = new TransformPageMotion(viewer as unknown as HTMLElement, layout, 300, (e) => faults.push(e));
    let done = 0;
    driver.animateTo(400, { durationMs: 300, tauMs: 90 }, () => { done++; });
    expect(faults).toHaveLength(1);
    expect(done).toBe(1);
    expect(viewer.animations).toHaveLength(0);
    expect(viewer.style.getPropertyValue("width")).toBe("100px");
    expect(driver.read().position).toBe(400);
  });

  it("P1-01: samples non-desktop spring curves at high-refresh WAAPI keyframe density (>=48 segments)", () => {
    const viewer = fakeViewer();
    const driver = new TransformPageMotion(viewer as unknown as HTMLElement, layout, 300, () => {});
    driver.animateTo(400, { durationMs: 320, tauMs: 42 }, () => {});
    expect(viewer.animations).toHaveLength(1);
    expect(viewer.animations[0].frames.length).toBeGreaterThanOrEqual(49);
    expect(viewer.animations[0].frames.length).toBeLessThanOrEqual(121);
  });

  it("preserves non-zero centering margin-left when opening and settling a wide-gap spread window", () => {
    // 1707px viewport, gap=352px, columnWidth=512px -> viewerW=1376px, marginLeft=165.5px, spreadStep=1728px.
    const step = 1728;
    const viewerW = 1376;
    const baseMarginLeft = 165.5;
    const offsets = [0, step, 2 * step, 3 * step, 4 * step];
    const totalScrollWidth = viewerW + 4 * step;
    const viewer = fakeViewer({ scrollWidth: () => totalScrollWidth });
    viewer.style.setProperty("width", `${viewerW}px`);
    viewer.style.setProperty("margin-left", `${baseMarginLeft}px`);
    viewer.scrollLeft = 0;

    const faults: unknown[] = [];
    const driver = new TransformPageMotion(
      viewer as unknown as HTMLElement,
      { offsets, step, columnsPerScreen: 2, progression: "ltr" },
      0,
      (error) => faults.push(error),
    );

    const readVisualViewerLeft = () => {
      const ml = Number.parseFloat(viewer.style.getPropertyValue("margin-left") || "0");
      const tf = viewer.style.getPropertyValue("transform");
      const tx = Number(/translateX\(([-\d.e]+)px\)/.exec(tf)?.[1] ?? 0);
      return ml + tx;
    };

    driver.write(0);
    expect(faults).toEqual([]);
    expect(driver.active).toBe(true);
    // Page 0 must stay centered at +165.5px instead of slamming to x=0 while the motion window is open.
    expect(readVisualViewerLeft()).toBeCloseTo(baseMarginLeft, 6);

    driver.holdSettledAt(step);
    // Page 1 starts at +step inside viewer, so its visual left on screen must also stay at +165.5px.
    expect(readVisualViewerLeft() + step).toBeCloseTo(baseMarginLeft, 6);

    driver.settleTo(step);
    expect(driver.active).toBe(false);
    expect(viewer.style.getPropertyValue("margin-left")).toBe(`${baseMarginLeft}px`);
    expect(viewer.scrollLeft).toBe(step);
  });

  it("touch uses 3-screen window, native cubic-bezier + synced startTime, zero landing-frame scrollLeft hitch, and quiet idle recenter", async () => {
    vi.useFakeTimers();
    try {
      const viewer = fakeViewer();
      viewer.scrollLeft = 200;
      const faults: unknown[] = [];
      const driver = new TransformPageMotion(
        viewer as unknown as HTMLElement,
        { ...layout, windowScreens: 3 },
        200,
        (error) => faults.push(error),
      );
      driver.write(200);
      expect(viewer.clientWidth).toBe(300);
      expect(driver.windowScroll).toBe(100); // covers [100, 200, 300]

      // Forward drag release to page 3 (300): uses 2-keyframe native bezier + synced timeline startTime, zero scrollLeft shift.
      viewer.events.length = 0;
      const release = settlePlan(80, 1.5, 100);
      driver.write(220);
      driver.animateTo(300, release, () => driver.holdSettledAt(300));
      expect(viewer.animations).toHaveLength(1);
      expect(viewer.animations[0].frames).toHaveLength(2);
      expect(viewer.animations[0].options?.easing).toMatch(/^cubic-bezier\(/);
      expect(viewer.animations[0].startTime).toBe(1234.5);
      expect(viewer.events.filter((e) => e.startsWith("scrollLeft="))).toEqual([]);

      // On settle at window edge (300), landing frame performs ZERO scrollLeft jump (eliminates end-of-turn hitch).
      viewer.animations[0].resolve();
      await Promise.resolve();
      expect(driver.active).toBe(true);
      expect(driver.windowScroll).toBe(100);
      expect(driver.read().position).toBe(300);
      expect(viewer.events.filter((e) => e.startsWith("scrollLeft="))).toEqual([]);

      // After 140ms quiet idle, window recenters silently to [200, 300, 400] without geometry teardown.
      vi.advanceTimersByTime(150);
      expect(driver.windowScroll).toBe(200);
      expect(driver.read().position).toBe(300);
      expect(viewer.events.filter((e) => /(?:width|column-count|margin-left)=/.test(e))).toEqual([]);
      expect(faults).toEqual([]);
      driver.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("slow drag releases emit 3-keyframe C1-continuous zero-jerk native compositor segments", () => {
    const viewer = fakeViewer();
    viewer.scrollLeft = 200;
    const driver = new TransformPageMotion(
      viewer as unknown as HTMLElement,
      { ...layout, windowScreens: 3 },
      200,
      (error) => { throw error; },
    );
    driver.write(200);
    const slowRelease = settlePlan(600, 0.75, 1205);
    expect(slowRelease.stops).toHaveLength(3);
    driver.animateTo(300, slowRelease, () => {});
    expect(viewer.animations).toHaveLength(1);
    expect(viewer.animations[0].frames).toHaveLength(3);
    expect(viewer.animations[0].frames[0].easing).toMatch(/^cubic-bezier\(/);
    expect(viewer.animations[0].frames[1].easing).toBe("cubic-bezier(0.32, 1, 0.46, 1)");
    expect(viewer.animations[0].options?.easing).toBe("linear");
    driver.dispose();
  });
});
