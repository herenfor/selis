import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getFlipSnapshotPool, resetFlipSnapshotPool } from "../../render/bookFlipFullBleed";
import { createChapterSeamFullBleedCover } from "../../render/coverFullBleed";
import { CoverPageMotion } from "../../render/coverPageMotion";
import { buildCurlTextureKey, resolveSurfaceLayoutForIframe } from "../../render/readerViewportSnapshot";
import { desktopSettlePlan, settlePlan } from "../../render/pageMotion";
import { interactionBusy } from "../../platform/cloudSyncActivity";
import { ChapterSeam } from "../../ui/chapterSeam";

interface FakeAnimationRun {
  frames: Keyframe[];
  options: KeyframeAnimationOptions;
  cancelled: boolean;
  finish(): void;
  fail(error: unknown): void;
  updatePlaybackRate: ReturnType<typeof vi.fn>;
}

function createFixture(options: { progression?: "ltr" | "rtl"; width?: number; pages?: number; initial?: number } = {}) {
  const { document } = parseHTML('<html><head></head><body><epub-viewer id="epub-viewer"><p>Hello world</p></epub-viewer></body></html>');
  const viewer = document.getElementById("epub-viewer") as HTMLElement;
  const width = options.width ?? 800;
  const pages = options.pages ?? 4;
  const offsets = Array.from({ length: pages }, (_, i) => i * width);
  const runs: FakeAnimationRun[] = [];
  let computedTransform = "none";

  // Mock DOMMatrixReadOnly in Node test env if needed.
  const origDOMMatrix = globalThis.DOMMatrixReadOnly;
  (globalThis as unknown as { DOMMatrixReadOnly: unknown }).DOMMatrixReadOnly = class {
    m41 = 0;
    constructor(value: string) {
      const m = /translate(?:3d|X)\(\s*(-?[\d.]+)px/.exec(value);
      this.m41 = m ? Number(m[1]) : 0;
    }
  };

  Object.defineProperty(document, "defaultView", {
    configurable: true,
    value: {
      getComputedStyle: (el: Element) => ({
        backgroundColor: el === document.body ? "rgb(250, 248, 240)" : "transparent",
        transform: computedTransform,
      }),
    },
  });

  const attachAnimate = (el: HTMLElement) => {
    (el as unknown as { animate: unknown }).animate = (
      frames: Keyframe[],
      animOptions: KeyframeAnimationOptions,
    ) => {
      let resolve!: () => void;
      let reject!: (error: unknown) => void;
      const finished = new Promise<void>((ok, fail) => {
        resolve = ok;
        reject = fail;
      });
      finished.catch(() => {});
      const run: FakeAnimationRun = {
        frames,
        options: animOptions,
        cancelled: false,
        finish: () => resolve(),
        fail: (err) => reject(err),
        updatePlaybackRate: vi.fn(),
      };
      runs.push(run);
      return {
        finished,
        cancel: () => {
          run.cancelled = true;
          reject(new Error("cancelled"));
        },
        currentTime: 20,
        playbackRate: 1,
        effect: { getComputedTiming: () => ({ endTime: Number(animOptions.duration ?? 240) }) },
        updatePlaybackRate: run.updatePlaybackRate,
      };
    };
  };

  attachAnimate(viewer);
  const origCreateElement = document.createElement.bind(document);
  document.createElement = ((tag: string) => {
    const el = origCreateElement(tag);
    attachAnimate(el as unknown as HTMLElement);
    return el;
  }) as typeof document.createElement;

  let currentScroll = options.initial ?? 0;
  const preview = vi.fn((pos: number) => {
    currentScroll = pos;
  });
  const writeRest = vi.fn((pos: number) => {
    currentScroll = pos;
  });
  const onFault = vi.fn();

  const driver = new CoverPageMotion({
    viewer,
    offsets,
    step: width,
    progression: options.progression ?? "ltr",
    preview,
    writeRest,
    read: () => currentScroll,
    onFault,
  });

  return {
    document,
    viewer,
    driver,
    runs,
    preview,
    writeRest,
    onFault,
    getScroll: () => currentScroll,
    setScroll: (pos: number) => {
      currentScroll = pos;
    },
    setComputedTransform: (t: string) => {
      computedTransform = t;
    },
    cleanup: () => {
      (globalThis as unknown as { DOMMatrixReadOnly: unknown }).DOMMatrixReadOnly = origDOMMatrix;
    },
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("CoverPageMotion (pure compositor driver)", () => {
  let cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const fn of cleanups) fn();
    cleanups = [];
  });

  it("slides current page left over stationary next page in LTR with static right-edge gradient shadow, zero startViewTransition or brightness()", async () => {
    const f = createFixture({ progression: "ltr", width: 800 });
    cleanups.push(f.cleanup);

    expect(CoverPageMotion.supported(f.viewer)).toBe(true);
    expect(f.document.querySelector("[data-reader-cover-layer]")).toBeNull();
    // Zero ::view-transition stylesheets injected into chapter doc.
    expect(f.document.getElementById("reader-page-turn-transition")).toBeNull();

    // Drag halfway to page 1.
    f.driver.write(300);
    expect(f.driver.active).toBe(true);
    expect(f.preview).toHaveBeenCalledWith(800);

    const layer = f.document.querySelector("[data-reader-cover-layer]") as HTMLElement;
    const shadow = f.document.querySelector("[data-reader-cover-shadow]") as HTMLElement;
    expect(layer).not.toBeNull();
    expect(layer.querySelectorAll("[id]")).toHaveLength(0);
    expect(layer.querySelector("[data-reader-viewer-clone]")).not.toBeNull();
    expect(layer.style.getPropertyValue("transform")).toBe("translate3d(-300px, 0, 0)");
    expect(layer.style.getPropertyValue("background-color")).toBe("rgb(250, 248, 240)");
    expect(shadow.getAttribute("data-reader-cover-shadow")).toBe("next");
    expect(shadow.style.getPropertyValue("left")).toBe("100%");
    expect(shadow.style.getPropertyValue("background")).toContain("linear-gradient(to right");
    // No brightness() filter anywhere on viewer or cover layer.
    expect(f.viewer.style.getPropertyValue("filter")).toBe("");
    expect(layer.style.getPropertyValue("filter")).toBe("");

    // Release -> pure WAAPI compositor animation finishes cleanly and detaches cover layer.
    const done = vi.fn();
    expect(interactionBusy()).toBe(false);
    f.driver.animateTo(800, settlePlan(500, 1.0), done);
    expect(interactionBusy()).toBe(true);
    expect(f.runs).toHaveLength(1);
    expect(f.runs[0].frames[0].transform).toBe("translate3d(-300px, 0, 0)");
    expect(f.runs[0].frames.at(-1)?.transform).toBe("translate3d(-800px, 0, 0)");

    f.runs[0].finish();
    await flush();
    expect(interactionBusy()).toBe(false);
    expect(done).toHaveBeenCalledTimes(1);
    expect(f.driver.active).toBe(false);
    expect(f.writeRest).toHaveBeenLastCalledWith(800);
    expect(f.document.querySelector("[data-reader-cover-layer]")).toBeNull();
  });

  it("mirrors slide direction and static shadow side for LTR prev and RTL next/prev", () => {
    // LTR prev: page 1 -> page 0 slides RIGHT with LEFT-edge shadow.
    const ltrPrev = createFixture({ progression: "ltr", width: 800 });
    cleanups.push(ltrPrev.cleanup);
    ltrPrev.setScroll(800);
    ltrPrev.driver.write(500);
    const ltrLayer = ltrPrev.document.querySelector("[data-reader-cover-layer]") as HTMLElement;
    const ltrShadow = ltrPrev.document.querySelector("[data-reader-cover-shadow]") as HTMLElement;
    expect(ltrLayer.style.getPropertyValue("transform")).toBe("translate3d(300px, 0, 0)");
    expect(ltrShadow.getAttribute("data-reader-cover-shadow")).toBe("prev");
    expect(ltrShadow.style.getPropertyValue("right")).toBe("100%");
    expect(ltrShadow.style.getPropertyValue("background")).toContain("linear-gradient(to left");

    // RTL next: page 0 -> page 1 slides RIGHT with LEFT-edge shadow.
    const rtlNext = createFixture({ progression: "rtl", width: 800 });
    cleanups.push(rtlNext.cleanup);
    rtlNext.driver.write(300);
    const rtlLayer = rtlNext.document.querySelector("[data-reader-cover-layer]") as HTMLElement;
    const rtlShadow = rtlNext.document.querySelector("[data-reader-cover-shadow]") as HTMLElement;
    expect(rtlLayer.style.getPropertyValue("transform")).toBe("translate3d(300px, 0, 0)");
    expect(rtlShadow.getAttribute("data-reader-cover-shadow")).toBe("prev");
    expect(rtlShadow.style.getPropertyValue("right")).toBe("100%");

    // RTL prev: page 1 -> page 0 slides LEFT with RIGHT-edge shadow.
    const rtlPrev = createFixture({ progression: "rtl", width: 800 });
    cleanups.push(rtlPrev.cleanup);
    rtlPrev.setScroll(800);
    rtlPrev.driver.write(500);
    const rtlPrevLayer = rtlPrev.document.querySelector("[data-reader-cover-layer]") as HTMLElement;
    const rtlPrevShadow = rtlPrev.document.querySelector("[data-reader-cover-shadow]") as HTMLElement;
    expect(rtlPrevLayer.style.getPropertyValue("transform")).toBe("translate3d(-300px, 0, 0)");
    expect(rtlPrevShadow.getAttribute("data-reader-cover-shadow")).toBe("next");
    expect(rtlPrevShadow.style.getPropertyValue("left")).toBe("100%");
  });

  it("supports mid-flight interrupt reading live compositor matrix and smooth reversal back to origin", async () => {
    const f = createFixture({ progression: "ltr", width: 800 });
    cleanups.push(f.cleanup);

    const firstDone = vi.fn();
    f.driver.animateTo(800, desktopSettlePlan(800, 800), firstDone);
    expect(f.runs).toHaveLength(1);

    // Simulate compositor mid-flight at -420px and interrupt cleanly.
    f.setComputedTransform("translate3d(-420px, 0, 0)");
    const interrupted = f.driver.interrupt();
    expect(interrupted).toEqual({ kind: "held", sample: { position: 420 } });
    expect(f.runs[0].cancelled).toBe(true);
    const layer = f.document.querySelector("[data-reader-cover-layer]") as HTMLElement;
    expect(layer.style.getPropertyValue("transform")).toBe("translate3d(-420px, 0, 0)");

    // Reverse smoothly back to origin (page 0).
    const reverseDone = vi.fn();
    f.driver.animateTo(0, desktopSettlePlan(-420, 800), reverseDone);
    expect(f.runs).toHaveLength(2);
    expect(f.runs[1].frames[0].transform).toBe("translate3d(-420px, 0, 0)");
    expect(f.runs[1].frames.at(-1)?.transform).toBe("translate3d(0px, 0, 0)");

    f.runs[1].finish();
    await flush();
    expect(reverseDone).toHaveBeenCalledTimes(1);
    expect(firstDone).not.toHaveBeenCalled();
    expect(f.writeRest).toHaveBeenLastCalledWith(0);
    expect(f.document.querySelector("[data-reader-cover-layer]")).toBeNull();
  });

  it("reuses the cover clone across rapid consecutive forward turns without re-cloning DOM or mid-flight visual jumps", async () => {
    const f = createFixture({ progression: "ltr", width: 800, pages: 4 });
    cleanups.push(f.cleanup);

    f.driver.animateTo(800, desktopSettlePlan(800, 800), vi.fn());
    const initialLayer = f.document.querySelector("[data-reader-cover-layer]");
    expect(initialLayer).not.toBeNull();
    expect(initialLayer!.tagName.toLowerCase()).toBe("epub-cover-layer");

    // Simulate mid-flight at -300px, then issue rapid forward command to page 2 (1600).
    f.setComputedTransform("translate3d(-300px, 0, 0)");
    const secondDone = vi.fn();
    f.driver.animateTo(1600, desktopSettlePlan(1300, 800), secondDone);
    expect(f.document.querySelector("[data-reader-cover-layer]")).toBe(initialLayer);
    expect(f.runs).toHaveLength(2);
    expect(f.runs[0].cancelled).toBe(true);
    // Phase 1 finishes sliding page 0 smoothly from -300px to the -800px offscreen seam (no snap!).
    expect(f.runs[1].frames[0].transform).toBe("translate3d(-300px, 0, 0)");
    expect(f.runs[1].frames.at(-1)?.transform).toBe("translate3d(-800px, 0, 0)");

    f.runs[1].finish();
    await flush();
    // At the invisible offscreen seam, retargets to page 1 -> 2 and starts Phase 2.
    expect(f.preview).toHaveBeenLastCalledWith(1600);
    expect(f.runs).toHaveLength(3);
    expect(f.runs[2].frames[0].transform).toBe("translate3d(0px, 0, 0)");
    expect(f.runs[2].frames.at(-1)?.transform).toBe("translate3d(-800px, 0, 0)");

    f.runs[2].finish();
    await flush();
    expect(secondDone).toHaveBeenCalledTimes(1);
    expect(f.writeRest).toHaveBeenLastCalledWith(1600);
    expect(f.document.querySelector("[data-reader-cover-layer]")).toBeNull();
  });

  it("handles mid-flight double reversal (next -> prev -> prev) crossing past old origin to page 0", async () => {
    const f = createFixture({ progression: "ltr", width: 400, pages: 4, initial: 400 });
    cleanups.push(f.cleanup);

    // Page 1 (400) -> Page 2 (800)
    f.driver.animateTo(800, desktopSettlePlan(400, 400), vi.fn());
    expect(f.runs).toHaveLength(1);
    f.setComputedTransform("translate3d(-150px, 0, 0)"); // live pos = 550

    // Reverse once -> Page 1 (400), then reverse again -> Page 0 (0) across old origin (400)
    const finalDone = vi.fn();
    f.driver.animateTo(0, desktopSettlePlan(-550, 400), finalDone);
    // Phase 1 closes page 1 back to 0px (400), Phase 2 slides page 1 offscreen right to reveal page 0 (0)
    expect(f.runs).toHaveLength(2);
    expect(f.runs[1].frames.at(-1)?.transform).toBe("translate3d(0px, 0, 0)");

    f.runs[1].finish();
    await flush();
    expect(f.preview).toHaveBeenLastCalledWith(0);
    expect(f.runs).toHaveLength(3);

    f.runs[2].finish();
    await flush();
    expect(finalDone).toHaveBeenCalledTimes(1);
    expect(f.writeRest).toHaveBeenLastCalledWith(0);
    expect(f.document.querySelector("[data-reader-cover-layer]")).toBeNull();
  });

  it("steps cleanly through every consecutive seam on rapid multi-page inputs without skipping intermediate leaves", async () => {
    const f = createFixture({ progression: "ltr", width: 800, pages: 5 });
    cleanups.push(f.cleanup);

    // Start page 0 -> page 1, then rapidly request page 3 (2400) while mid-flight at -300px.
    f.driver.animateTo(800, desktopSettlePlan(800, 800), vi.fn());
    const initialLayer = f.document.querySelector("[data-reader-cover-layer]");
    f.setComputedTransform("translate3d(-300px, 0, 0)");

    const forwardDone = vi.fn();
    f.driver.animateTo(2400, desktopSettlePlan(2100, 800), forwardDone);
    expect(f.document.querySelector("[data-reader-cover-layer]")).toBe(initialLayer);
    expect(f.runs).toHaveLength(2);
    // Segment 1: finish page 0 -> page 1 seam (-300px -> -800px).
    expect(f.runs[1].frames[0].transform).toBe("translate3d(-300px, 0, 0)");
    expect(f.runs[1].frames.at(-1)?.transform).toBe("translate3d(-800px, 0, 0)");

    // Segment 2: MUST retarget to page 1 -> page 2 (preview 1600), NOT skip straight to page 2 -> 3!
    f.runs[1].finish();
    await flush();
    expect(f.preview).toHaveBeenLastCalledWith(1600);
    expect(f.runs).toHaveLength(3);
    expect(f.runs[2].frames[0].transform).toBe("translate3d(0px, 0, 0)");
    expect(f.runs[2].frames.at(-1)?.transform).toBe("translate3d(-800px, 0, 0)");
    expect(forwardDone).not.toHaveBeenCalled();

    // Segment 3: retarget to page 2 -> page 3 (preview 2400) and finish cleanly.
    f.runs[2].finish();
    await flush();
    expect(f.preview).toHaveBeenLastCalledWith(2400);
    expect(f.runs).toHaveLength(4);
    expect(f.runs[3].frames[0].transform).toBe("translate3d(0px, 0, 0)");
    expect(f.runs[3].frames.at(-1)?.transform).toBe("translate3d(-800px, 0, 0)");

    f.runs[3].finish();
    await flush();
    expect(forwardDone).toHaveBeenCalledTimes(1);
    expect(f.writeRest).toHaveBeenLastCalledWith(2400);
    expect(f.document.querySelector("[data-reader-cover-layer]")).toBeNull();

    // Backward multi-leaf reversal: page 3 -> page 4 mid-flight, rapidly reversed to page 0.
    f.driver.animateTo(3200, desktopSettlePlan(800, 800), vi.fn());
    f.setComputedTransform("translate3d(-200px, 0, 0)");
    const backwardDone = vi.fn();
    f.driver.animateTo(0, desktopSettlePlan(-2600, 800), backwardDone);
    expect(f.runs.at(-1)?.frames.at(-1)?.transform).toBe("translate3d(0px, 0, 0)");

    for (const expectedPreview of [1600, 800, 0]) {
      f.runs.at(-1)!.finish();
      await flush();
      expect(f.preview).toHaveBeenLastCalledWith(expectedPreview);
      expect(f.runs.at(-1)?.frames[0].transform).toBe("translate3d(0px, 0, 0)");
      expect(f.runs.at(-1)?.frames.at(-1)?.transform).toBe("translate3d(800px, 0, 0)");
    }

    f.runs.at(-1)!.finish();
    await flush();
    expect(backwardDone).toHaveBeenCalledTimes(1);
    expect(f.writeRest).toHaveBeenLastCalledWith(0);
    expect(f.document.querySelector("[data-reader-cover-layer]")).toBeNull();
  });
});

describe("CoverPageMotion full-bleed mobile/tablet surface (ER-0377)", () => {
  let cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const fn of cleanups) fn();
    cleanups = [];
  });

  function createFullBleedFixture(options: {
    progression?: "ltr" | "rtl";
    viewportW?: number;
    viewportH?: number;
    safeTop?: number;
    safeBottom?: number;
    pages?: number;
    initial?: number;
    hasPhotoBackground?: boolean;
  } = {}) {
    const viewportW = options.viewportW ?? 390;
    const viewportH = options.viewportH ?? 844;
    const safeTop = options.safeTop ?? 44;
    const safeBottom = options.safeBottom ?? 28;
    const iframeH = viewportH - safeTop - safeBottom;
    const pages = options.pages ?? 4;
    const offsets = Array.from({ length: pages }, (_, i) => i * viewportW);

    const outer = parseHTML(
      '<html><body><div class="app" data-mobile-reader="true"><div class="reader"><div class="reader-turn-surface"><iframe id="f"></iframe></div></div></div></body></html>',
    );
    const outerDoc = outer.document;
    const appEl = outerDoc.querySelector(".app") as HTMLElement;
    const iframe = outerDoc.getElementById("f") as unknown as HTMLIFrameElement;

    const inner = parseHTML(
      '<html><head></head><body><epub-viewer id="epub-viewer"><p>Hello mobile cover</p></epub-viewer></body></html>',
    );
    const innerDoc = inner.document;
    const viewer = innerDoc.getElementById("epub-viewer") as HTMLElement;

    const runs: FakeAnimationRun[] = [];
    let outerTransform = "none";
    const drawCalls: Array<{ source: unknown; w: number; h: number }> = [];

    const origDOMMatrix = globalThis.DOMMatrixReadOnly;
    (globalThis as unknown as { DOMMatrixReadOnly: unknown }).DOMMatrixReadOnly = class {
      m41 = 0;
      constructor(value: string) {
        const m = /translate(?:3d|X)\(\s*(-?[\d.]+)px/.exec(value);
        this.m41 = m ? Number(m[1]) : 0;
      }
    };

    const attachAnimate = (el: HTMLElement) => {
      (el as unknown as { animate: unknown }).animate = (
        frames: Keyframe[],
        animOptions: KeyframeAnimationOptions,
      ) => {
        let resolve!: () => void;
        let reject!: (error: unknown) => void;
        const finished = new Promise<void>((ok, fail) => {
          resolve = ok;
          reject = fail;
        });
        finished.catch(() => {});
        const run: FakeAnimationRun = {
          frames,
          options: animOptions,
          cancelled: false,
          finish: () => resolve(),
          fail: (err) => reject(err),
          updatePlaybackRate: vi.fn(),
        };
        runs.push(run);
        return {
          finished,
          cancel: () => {
            run.cancelled = true;
            reject(new Error("cancelled"));
          },
          currentTime: 20,
          playbackRate: 1,
          effect: { getComputedTiming: () => ({ endTime: Number(animOptions.duration ?? 240) }) },
          updatePlaybackRate: run.updatePlaybackRate,
        };
      };
    };

    Object.defineProperty(outerDoc, "defaultView", {
      configurable: true,
      value: {
        innerWidth: viewportW,
        innerHeight: viewportH,
        devicePixelRatio: 2,
        getComputedStyle: () => ({
          backgroundColor: "rgb(250, 248, 240)",
          transform: outerTransform,
          translate: "none",
        }),
      },
    });
    Object.defineProperty(outerDoc.documentElement, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: viewportW, height: viewportH }),
    });
    Object.defineProperty(iframe, "isConnected", { configurable: true, value: true });
    Object.defineProperty(iframe, "contentDocument", { configurable: true, value: innerDoc });
    Object.defineProperty(iframe, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, top: safeTop, width: viewportW, height: iframeH }),
    });
    Object.defineProperty(innerDoc, "defaultView", {
      configurable: true,
      value: {
        frameElement: iframe,
        getComputedStyle: (el: Element) => ({
          backgroundColor: el === innerDoc.body ? "rgb(250, 248, 240)" : "transparent",
          transform: "none",
        }),
      },
    });
    Object.defineProperty(viewer, "isConnected", { configurable: true, value: true });

    const origOuterCreate = outerDoc.createElement.bind(outerDoc);
    outerDoc.createElement = ((tag: string) => {
      const el = origOuterCreate(tag);
      attachAnimate(el as unknown as HTMLElement);
      if (tag.toLowerCase() === "canvas") {
        (el as unknown as { getContext: unknown }).getContext = () => ({
          drawImage: (source: unknown, _x: number, _y: number, w: number, h: number) => {
            drawCalls.push({ source, w, h });
          },
        });
      }
      return el;
    }) as typeof outerDoc.createElement;

    const origInnerCreate = innerDoc.createElement.bind(innerDoc);
    innerDoc.createElement = ((tag: string) => {
      const el = origInnerCreate(tag);
      attachAnimate(el as unknown as HTMLElement);
      return el;
    }) as typeof innerDoc.createElement;
    attachAnimate(viewer);

    const cloneSpy = vi.spyOn(viewer, "cloneNode");

    // Pre-warm FlipSnapshotPool with fake ImageBitmaps for every page (simulates PixelCopy / idle warmup).
    const pool = getFlipSnapshotPool(outerDoc);
    const layout = resolveSurfaceLayoutForIframe(iframe, viewer, {
      allowBlocked: true,
      blocked: false,
      photoBackground: false,
      checkOwnViewer: false,
    })!;
    const progression = options.progression ?? "ltr";
    for (const offset of offsets) {
      const key = buildCurlTextureKey(
        pool.sessionEpoch,
        { viewer, progression, offset, sourceId: 1, paintRevision: 0, layoutKey: "ch0" },
        layout,
      );
      pool.put(
        key,
        { width: viewportW * 2, height: viewportH * 2, close: vi.fn() } as unknown as ImageBitmap,
        "native",
      );
    }

    let currentScroll = options.initial ?? 0;
    const events: string[] = [];
    const preview = vi.fn((pos: number) => {
      // Assert anti-flash invariant: full-bleed cover layer MUST already be mounted in `.app`
      // and painted BEFORE live `#epub-viewer` scrolls to `target`!
      const mounted = outerDoc.querySelector("[data-reader-cover-layer]");
      events.push(`preview:${pos}:mounted=${Boolean(mounted)}:draws=${drawCalls.length}`);
      currentScroll = pos;
    });
    const writeRest = vi.fn((pos: number) => {
      currentScroll = pos;
    });
    const onFault = vi.fn();

    const driver = new CoverPageMotion({
      iframe,
      layoutKey: () => "ch0",
      sourceId: () => 1,
      paintRevision: () => 0,
      hasPhotoBackground: options.hasPhotoBackground,
      viewer,
      offsets,
      step: viewportW,
      columnsPerScreen: 1,
      progression,
      preview,
      writeRest,
      read: () => currentScroll,
      onFault,
    });

    return {
      outerDoc,
      innerDoc,
      appEl,
      iframe,
      viewer,
      driver,
      runs,
      drawCalls,
      cloneSpy,
      events,
      preview,
      writeRest,
      onFault,
      setOuterTransform: (t: string) => { outerTransform = t; },
      cleanup: () => {
        driver.dispose();
        resetFlipSnapshotPool(outerDoc, { dispose: true });
        (globalThis as unknown as { DOMMatrixReadOnly: unknown }).DOMMatrixReadOnly = origDOMMatrix;
      },
    };
  }

  it("mounts 0..100vh full-bleed cover sheet on .app covering top safe area, skips DOM cloning, and mounts before preview(target) to prevent flash", async () => {
    const f = createFullBleedFixture({ viewportW: 390, viewportH: 844, safeTop: 44, safeBottom: 28 });
    cleanups.push(f.cleanup);

    f.driver.write(120);
    // Zero synchronous full-chapter DOM clone!
    expect(f.cloneSpy).not.toHaveBeenCalled();
    // Anti-flash ordering: canvas was drawn and mounted on .app BEFORE preview(390) moved the live viewer.
    expect(f.events).toEqual(["preview:390:mounted=true:draws=1"]);

    // Mounted on .app spanning full 0..100vh (including 44px top safe-area protection zone) at z-index 30.
    const layer = f.outerDoc.querySelector("[data-reader-cover-layer]") as HTMLElement;
    expect(layer).not.toBeNull();
    expect(layer.parentElement).toBe(f.appEl);
    expect(layer.style.position).toBe("fixed");
    expect(layer.style.top).toBe("0px");
    expect(layer.style.width).toBe("390px");
    expect(layer.style.height).toBe("844px");
    expect(layer.style.zIndex).toBe("30");
    // No legacy in-iframe clone layer mounted.
    expect(f.innerDoc.querySelector("[data-reader-cover-layer]")).toBeNull();

    const sheet = layer.querySelector(".reader-cover-bleed-sheet") as HTMLElement;
    const shadow = layer.querySelector("[data-reader-cover-shadow]") as HTMLElement;
    expect(sheet.style.getPropertyValue("transform")).toBe("translate3d(-120px, 0, 0)");
    expect(shadow.getAttribute("data-reader-cover-shadow")).toBe("next");
    expect(shadow.style.getPropertyValue("top")).toBe("0");
    expect(shadow.style.getPropertyValue("bottom")).toBe("0");
    expect(shadow.style.getPropertyValue("left")).toBe("100%");

    // Mid-flight WAAPI animation & interrupt reads compositor matrix from outer `.app` document cleanly.
    const done = vi.fn();
    f.driver.animateTo(390, settlePlan(270, 0.8), done);
    expect(f.runs).toHaveLength(1);
    f.setOuterTransform("translate3d(-250px, 0, 0)");
    expect(f.driver.interrupt()).toEqual({ kind: "held", sample: { position: 250 } });

    // Reversing back across origin to page 0 reuses the same full-bleed layer with zero DOM clone.
    f.driver.animateTo(0, settlePlan(-250, -0.5), done);
    f.runs[1].finish();
    await flush();
    expect(done).toHaveBeenCalledTimes(1);
    expect(f.writeRest).toHaveBeenLastCalledWith(0);
    expect(f.outerDoc.querySelector("[data-reader-cover-layer]")).toBeNull();
    expect(f.cloneSpy).not.toHaveBeenCalled();
  });

  it("also uses warm full-bleed bitmap on zero-safe-area mobile/tablet screens to eliminate DOM clone lag and flash", () => {
    const f = createFullBleedFixture({ viewportW: 800, viewportH: 1200, safeTop: 0, safeBottom: 0 });
    cleanups.push(f.cleanup);

    f.driver.write(200);
    expect(f.cloneSpy).not.toHaveBeenCalled();
    expect(f.events).toEqual(["preview:800:mounted=true:draws=1"]);
    const layer = f.outerDoc.querySelector("[data-reader-cover-layer]") as HTMLElement;
    expect(layer).not.toBeNull();
    expect(layer.style.height).toBe("1200px");
  });

  it("falls back cleanly to in-iframe DOM cover layer when photo background is active", () => {
    const f = createFullBleedFixture({ hasPhotoBackground: true });
    cleanups.push(f.cleanup);

    f.driver.write(120);
    expect(f.outerDoc.querySelector("[data-reader-cover-layer]")).toBeNull();
    expect(f.innerDoc.querySelector("[data-reader-cover-layer]")).not.toBeNull();
    expect(f.cloneSpy).toHaveBeenCalledTimes(1);
  });

  it("drives full-bleed .app cover sheet at chapter seams in both LTR and RTL without top safe-area clipping", async () => {
    const f = createFullBleedFixture({ progression: "ltr", viewportW: 390, viewportH: 844, safeTop: 44, safeBottom: 28 });
    cleanups.push(f.cleanup);

    const outgoing = f.iframe;
    const incoming = f.outerDoc.createElement("iframe") as unknown as HTMLIFrameElement;
    f.outerDoc.querySelector(".reader-turn-surface")!.appendChild(incoming as unknown as Node);

    const coverSurface = createChapterSeamFullBleedCover({
      iframe: outgoing,
      outgoing: { viewer: f.viewer, progression: "ltr", offset: 0, sourceId: 1, paintRevision: 0, layoutKey: "ch0" },
      progression: "ltr",
      direction: 1,
      hasPhotoBackground: false,
    });
    expect(coverSurface).not.toBeNull();

    const settled = vi.fn();
    const seam = new ChapterSeam({
      direction: 1,
      current: outgoing as unknown as HTMLElement,
      neighbor: incoming as unknown as HTMLElement,
      width: 390,
      progression: "ltr",
      touch: true,
      motion: "cover",
      coverSurface,
      onSettled: settled,
      onFault: vi.fn(),
    });
    expect(seam.usesFullBleedCover).toBe(true);
    expect(outgoing.style.getPropertyValue("visibility")).toBe("hidden");
    expect(incoming.style.getPropertyValue("visibility")).toBe("visible");

    const ticket = seam.beginDrag(1)!;
    seam.drag(ticket, -140);
    expect(coverSurface!.sheet.style.getPropertyValue("transform")).toBe("translate3d(-140px, 0, 0)");

    seam.release(ticket, 1, 0.9);
    expect(f.runs).toHaveLength(1);
    expect(f.runs[0].frames[0].transform).toBe("translate3d(-140px, 0, 0)");
    expect(f.runs[0].frames.at(-1)?.transform).toBe("translate3d(-390px, 0, 0)");

    f.runs[0].finish();
    await flush();
    expect(settled).toHaveBeenCalledWith(true);

    seam.dispose();
    expect(f.outerDoc.querySelector("[data-reader-cover-layer]")).toBeNull();

    // RTL forward: outgoing slides RIGHT with LEFT-edge shadow.
    const rtl = createFullBleedFixture({ progression: "rtl", viewportW: 390, viewportH: 844, safeTop: 44, safeBottom: 28 });
    cleanups.push(rtl.cleanup);
    const rtlIncoming = rtl.outerDoc.createElement("iframe") as unknown as HTMLIFrameElement;
    rtl.outerDoc.querySelector(".reader-turn-surface")!.appendChild(rtlIncoming as unknown as Node);
    const rtlCover = createChapterSeamFullBleedCover({
      iframe: rtl.iframe,
      outgoing: { viewer: rtl.viewer, progression: "rtl", offset: 0, sourceId: 1, paintRevision: 0, layoutKey: "ch0" },
      progression: "rtl",
      direction: 1,
      hasPhotoBackground: false,
    });
    expect(rtlCover).not.toBeNull();
    const rtlSeam = new ChapterSeam({
      direction: 1,
      current: rtl.iframe as unknown as HTMLElement,
      neighbor: rtlIncoming as unknown as HTMLElement,
      width: 390,
      progression: "rtl",
      touch: true,
      motion: "cover",
      coverSurface: rtlCover,
      onSettled: vi.fn(),
      onFault: vi.fn(),
    });
    expect(rtlSeam.usesFullBleedCover).toBe(true);
    const rtlTicket = rtlSeam.beginDrag(1)!;
    rtlSeam.drag(rtlTicket, -140);
    expect(rtlCover!.sheet.style.getPropertyValue("transform")).toBe("translate3d(140px, 0, 0)");
    const rtlShadow = rtl.outerDoc.querySelector("[data-reader-cover-shadow]") as HTMLElement;
    expect(rtlShadow.getAttribute("data-reader-cover-shadow")).toBe("prev");
    rtlSeam.dispose();
    expect(rtl.outerDoc.querySelector("[data-reader-cover-layer]")).toBeNull();
  });
});
