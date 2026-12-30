import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InteractionIdleGate } from "../features/reader-runtime/interactionIdleGate";
import {
  createChapterSeamFullBleedFlip,
  hasCachedFlipSpread,
  resetFlipSnapshotPool,
  resolveFlipAnchorIframe,
} from "./bookFlipFullBleed";
import { CurlGL } from "./curl/curlGL";
import type { CurlState } from "./curl/curlGeometry";
import { getCurlRenderPool, resetCurlRendererPool } from "./curl/curlRenderPool";
import { CurlPageMotion } from "./curlPageMotion";
import {
  PresentationSpreadWarmer,
  type PresentationSpreadWarmerDeps,
  type SpreadWarmTarget,
} from "./presentationSpreadWarmup";
import {
  hasCachedCurlSpread,
  warmCurlPageSource,
  type CurlPageSource,
} from "./readerViewportSnapshot";

function createFake2dCtx() {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    resetTransform: vi.fn(),
    scale: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    roundRect: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arcTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    fillRect: vi.fn(),
    clearRect: vi.fn(),
    strokeRect: vi.fn(),
    drawImage: vi.fn(),
    fillText: vi.fn(),
    strokeText: vi.fn(),
    measureText: vi.fn((text: string) => ({
      width: text.length * 8,
      fontBoundingBoxAscent: 13,
      fontBoundingBoxDescent: 3,
      actualBoundingBoxAscent: 12,
      actualBoundingBoxDescent: 3,
    })),
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    globalAlpha: 1,
    filter: "none",
    letterSpacing: "0px",
    wordSpacing: "0px",
    direction: "ltr",
  };
}

function createFakeGl() {
  return {
    activeTexture: vi.fn(),
    TEXTURE0: 0,
    TEXTURE1: 1,
    viewport: vi.fn(),
    isContextLost: () => false,
    useProgram: vi.fn(),
    createTexture: vi.fn(() => ({})),
    bindTexture: vi.fn(),
    deleteTexture: vi.fn(),
    texParameteri: vi.fn(),
    texImage2D: vi.fn(),
    getError: vi.fn(() => 0),
    NO_ERROR: 0,
    RGBA8: 0x8058,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    TEXTURE_2D: 0x0de1,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    LINEAR: 0x2601,
    CLAMP_TO_EDGE: 0x812f,
  };
}

function makeDummyTarget(key: string): SpreadWarmTarget {
  const { document } = parseHTML("<html><body><iframe id='f'></iframe><epub-viewer id='v'></epub-viewer></body></html>");
  const iframe = document.getElementById("f") as HTMLIFrameElement;
  const viewer = document.getElementById("v") as HTMLElement;
  return {
    key,
    anchorIframe: iframe,
    source: { viewer, progression: "ltr", offset: 0, sourceId: 1 },
  };
}

function createDeferred<T = boolean>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function setupPresentationFixture(options: { mobile?: boolean; safeTop?: number } = {}) {
  const mobile = options.mobile ?? true;
  const safeTop = options.safeTop ?? 32;
  const appAttrs = mobile ? 'data-mobile-reader="true"' : 'data-shell="desktop"';
  const { document: outerDoc } = parseHTML(
    `<html><body><div class="app" ${appAttrs}><div class="reader-presentation-host">` +
      `<div class="reader-layer" data-role="main"><div class="reader-image-leaf"><iframe id="f-pair-left"></iframe></div><div class="reader-image-leaf"><iframe id="f-pair-right"></iframe></div></div>` +
      `<div class="reader-layer" data-role="standby"><iframe id="f-paged"></iframe></div>` +
    `</div></div></body></html>`,
  );
  const { document: docPairLeft } = parseHTML('<html><body><epub-viewer id="v-pl"><p>Left Plate</p></epub-viewer></body></html>');
  const { document: docPairRight } = parseHTML('<html><body><epub-viewer id="v-pr"><p>Right Plate</p></epub-viewer></body></html>');
  const { document: docPaged } = parseHTML('<html><body><epub-viewer id="v-pg"><p>Chapter 1</p></epub-viewer></body></html>');

  const iframePairLeft = outerDoc.getElementById("f-pair-left") as HTMLIFrameElement;
  const iframePairRight = outerDoc.getElementById("f-pair-right") as HTMLIFrameElement;
  const iframePaged = outerDoc.getElementById("f-paged") as HTMLIFrameElement;
  const mainLayer = outerDoc.querySelector<HTMLElement>('.reader-layer[data-role="main"]')!;
  const vPairLeft = docPairLeft.getElementById("v-pl")!;
  const vPairRight = docPairRight.getElementById("v-pr")!;
  const vPaged = docPaged.getElementById("v-pg")!;

  const width = 1200;
  const height = 800;
  const contentHeight = height - safeTop;
  Object.defineProperty(outerDoc, "defaultView", {
    value: {
      innerWidth: width,
      innerHeight: height,
      devicePixelRatio: 1,
      getComputedStyle: () => ({ translate: "none", backgroundColor: "#fff" }),
    },
  });

  const styleStub = () => ({
    transform: "none",
    backgroundColor: "#fdfbf7",
    display: "block",
    visibility: "visible",
    opacity: "1",
    fontSize: "16px",
    fontFamily: "serif",
    color: "#111",
    writingMode: "horizontal-tb",
  });
  Object.defineProperty(docPairLeft, "defaultView", { value: { innerWidth: width, frameElement: iframePairLeft, getComputedStyle: styleStub } });
  Object.defineProperty(docPairRight, "defaultView", { value: { innerWidth: width, frameElement: iframePairRight, getComputedStyle: styleStub } });
  Object.defineProperty(docPaged, "defaultView", { value: { innerWidth: width, frameElement: iframePaged, getComputedStyle: styleStub } });

  for (const f of [iframePairLeft, iframePairRight, iframePaged]) {
    (f as unknown as { getBoundingClientRect: unknown }).getBoundingClientRect = () => ({
      left: 0,
      top: safeTop,
      width,
      height: contentHeight,
      right: width,
      bottom: safeTop + contentHeight,
    });
  }

  const ctx2d = createFake2dCtx();
  const gl = createFakeGl();
  const origCreate = outerDoc.createElement.bind(outerDoc);
  outerDoc.createElement = ((tag: string) => {
    const el = origCreate(tag);
    if (tag.toLowerCase() === "canvas") {
      Object.defineProperty(el, "getContext", {
        configurable: true,
        value: (kind: string) => (kind === "2d" ? ctx2d : kind === "webgl2" ? gl : null),
      });
    }
    return el;
  }) as typeof outerDoc.createElement;

  const pairSource: CurlPageSource = {
    viewer: vPairLeft,
    progression: "ltr",
    offset: 0,
    sourceId: 10,
    paintRevision: 1,
    layoutKey: "spread:1200x800",
    companion: {
      viewer: vPairRight,
      progression: "ltr",
      offset: 0,
      sourceId: 11,
      paintRevision: 1,
      layoutKey: "spread:1200x800",
      lane: 1,
      shift: 600,
    },
  };
  const pagedSource: CurlPageSource = {
    viewer: vPaged,
    progression: "ltr",
    offset: 0,
    sourceId: 12,
    paintRevision: 1,
    layoutKey: "spread:1200x800",
  };

  return {
    outerDoc,
    mainLayer,
    iframePairLeft,
    iframePairRight,
    iframePaged,
    pairSource,
    pagedSource,
    ctx2d,
    gl,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("PresentationSpreadWarmer", () => {
  it("serializes warming 1 spread at a time in priority order, skips already-cached targets, and fires onWarmed(key)", async () => {
    vi.useFakeTimers();
    const idleGate = new InteractionIdleGate({ cooldownMs: 120 });
    const cached = new Set<string>(["cached-neighbor"]);
    const started: string[] = [];
    const warmed: string[] = [];
    let inflight = 0;
    let maxInflight = 0;
    const deferredByKey = new Map<string, ReturnType<typeof createDeferred<boolean>>>();

    const targets = [
      makeDummyTarget("current"),
      makeDummyTarget("cached-neighbor"),
      makeDummyTarget("dir-neighbor"),
      makeDummyTarget("dir-plus-2"),
      makeDummyTarget("opposite"),
    ];
    const keyBySource = new WeakMap<CurlPageSource, string>();
    for (const t of targets) keyBySource.set(t.source, t.key);

    const hasCachedCurl = vi.fn(() => false);
    const warmCurl = vi.fn(async () => true);
    const hasCachedFlip = vi.fn((_iframe: HTMLIFrameElement, source: CurlPageSource) => cached.has(keyBySource.get(source)!));
    const warmFlip = vi.fn(async (_iframe: HTMLIFrameElement, source: CurlPageSource, options?: { spreadSeam?: boolean }) => {
      expect(options?.spreadSeam).toBe(true);
      const key = keyBySource.get(source)!;
      started.push(key);
      inflight++;
      maxInflight = Math.max(maxInflight, inflight);
      const d = createDeferred<boolean>();
      deferredByKey.set(key, d);
      const ok = await d.promise;
      inflight--;
      if (ok) cached.add(key);
      return ok;
    });

    const warmer = new PresentationSpreadWarmer({
      hasCachedFlip: hasCachedFlip as PresentationSpreadWarmerDeps["hasCachedFlip"],
      warmFlip: warmFlip as PresentationSpreadWarmerDeps["warmFlip"],
      hasCachedCurl: hasCachedCurl as PresentationSpreadWarmerDeps["hasCachedCurl"],
      warmCurl: warmCurl as PresentationSpreadWarmerDeps["warmCurl"],
    });

    warmer.schedule(targets, {
      mode: "flip",
      idleGate,
      taskKey: "spread-warmup",
      onWarmed: (key) => warmed.push(key),
    });

    await vi.advanceTimersByTimeAsync(1);
    expect(started).toEqual(["current"]);
    expect(maxInflight).toBe(1);

    // Resolving current starts dir-neighbor next (skipping cached-neighbor!).
    deferredByKey.get("current")!.resolve(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(warmed).toEqual(["current"]);
    expect(started).toEqual(["current", "dir-neighbor"]);

    deferredByKey.get("dir-neighbor")!.resolve(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(warmed).toEqual(["current", "dir-neighbor"]);
    expect(started).toEqual(["current", "dir-neighbor", "dir-plus-2"]);

    deferredByKey.get("dir-plus-2")!.resolve(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(started).toEqual(["current", "dir-neighbor", "dir-plus-2", "opposite"]);

    deferredByKey.get("opposite")!.resolve(true);
    await vi.advanceTimersByTimeAsync(1);

    expect(warmed).toEqual(["current", "dir-neighbor", "dir-plus-2", "opposite"]);
    expect(maxInflight).toBe(1);
    // Strict mode isolation: curl functions were never called while in flip mode.
    expect(hasCachedCurl).not.toHaveBeenCalled();
    expect(warmCurl).not.toHaveBeenCalled();
    idleGate.dispose();
  });

  it("aborts in-flight warming cleanly on cancel() without firing onWarmed or advancing the queue", async () => {
    vi.useFakeTimers();
    const idleGate = new InteractionIdleGate({ cooldownMs: 0 });
    const warmed: string[] = [];
    const started: string[] = [];
    const signals: AbortSignal[] = [];
    const first = createDeferred<boolean>();

    const targets = [makeDummyTarget("t1"), makeDummyTarget("t2")];
    const keyBySource = new WeakMap<CurlPageSource, string>(targets.map((t) => [t.source, t.key]));

    const warmer = new PresentationSpreadWarmer({
      hasCachedCurl: () => false,
      warmCurl: (async (_iframe, source, opts) => {
        started.push(keyBySource.get(source)!);
        if (opts?.signal) signals.push(opts.signal);
        return await first.promise;
      }) as PresentationSpreadWarmerDeps["warmCurl"],
      hasCachedFlip: vi.fn(() => false) as PresentationSpreadWarmerDeps["hasCachedFlip"],
      warmFlip: vi.fn(async () => true) as PresentationSpreadWarmerDeps["warmFlip"],
    });

    warmer.schedule(targets, {
      mode: "curl",
      idleGate,
      taskKey: "spread-warmup",
      onWarmed: (key) => warmed.push(key),
    });

    await vi.advanceTimersByTimeAsync(1);
    expect(started).toEqual(["t1"]);
    expect(signals[0]?.aborted).toBe(false);

    warmer.cancel();
    expect(signals[0]?.aborted).toBe(true);
    expect(idleGate.hasScheduled("spread-warmup")).toBe(false);

    // Late resolution after cancel must not fire onWarmed or start t2.
    first.resolve(true);
    await vi.advanceTimersByTimeAsync(50);
    expect(warmed).toEqual([]);
    expect(started).toEqual(["t1"]);
    idleGate.dispose();
  });

  it("yields mid-warm when InteractionIdleGate starts a gesture hold and resumes after cooldown", async () => {
    vi.useFakeTimers();
    const idleGate = new InteractionIdleGate({ cooldownMs: 120 });
    const warmed: string[] = [];
    let attempts = 0;

    const target = makeDummyTarget("t1");
    const warmer = new PresentationSpreadWarmer({
      hasCachedFlip: () => false,
      warmFlip: (async (_iframe, _source, opts) => {
        attempts++;
        if (attempts === 1) {
          return await new Promise<boolean>((resolve) => {
            opts?.signal?.addEventListener("abort", () => resolve(false), { once: true });
          });
        }
        return true;
      }) as PresentationSpreadWarmerDeps["warmFlip"],
    });

    warmer.schedule([target], {
      mode: "flip",
      idleGate,
      taskKey: "spread-warmup",
      onWarmed: (key) => warmed.push(key),
    });

    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toBe(1);

    // Gesture starts -> immediately aborts the in-flight background step.
    idleGate.beginHold("layer-gesture");
    await vi.advanceTimersByTimeAsync(50);
    expect(warmed).toEqual([]);
    expect(attempts).toBe(1);

    // Release hold -> must still wait for 120ms idle cooldown before retrying.
    idleGate.endHold("layer-gesture");
    await vi.advanceTimersByTimeAsync(100);
    expect(attempts).toBe(1);

    await vi.advanceTimersByTimeAsync(30);
    expect(attempts).toBe(2);
    expect(warmed).toEqual(["t1"]);
    idleGate.dispose();
  });

  it("warmUrgent waits for active gesture/seam holds via waitForHandoff() and runs immediately on release without the 120ms cooldown", async () => {
    vi.useFakeTimers();
    const idleGate = new InteractionIdleGate({ cooldownMs: 120 });
    const warmed: string[] = [];
    const started: string[] = [];

    const target = makeDummyTarget("urgent-pair");
    const warmer = new PresentationSpreadWarmer({
      hasCachedFlip: () => false,
      warmFlip: (async () => {
        started.push("urgent-pair");
        return true;
      }) as PresentationSpreadWarmerDeps["warmFlip"],
    });

    // Active seam hold blocks urgent warmup.
    idleGate.beginHold("layer-seam");
    warmer.warmUrgent(target, {
      mode: "flip",
      idleGate,
      onWarmed: (key) => warmed.push(key),
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(started).toEqual([]);
    expect(warmed).toEqual([]);

    // Releasing hold starts the 120ms idle cooldown, yet waitForHandoff() unblocks immediately (0ms!).
    idleGate.endHold("layer-seam");
    expect(idleGate.remainingCooldownMs()).toBe(120);
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual(["urgent-pair"]);
    expect(warmed).toEqual(["urgent-pair"]);
    idleGate.dispose();
  });

  it("warmUrgent with allowDuringGesture runs immediately while host-gesture/swipe-preview are held, yielding only to layer-seam", async () => {
    vi.useFakeTimers();
    const idleGate = new InteractionIdleGate({ cooldownMs: 120 });
    const warmed: string[] = [];
    const started: string[] = [];
    let inflightDeferred: ReturnType<typeof createDeferred<boolean>> | null = null;

    const target = makeDummyTarget("cold-drag-pair");
    const warmer = new PresentationSpreadWarmer({
      hasCachedFlip: () => false,
      warmFlip: (async (_iframe, _source, opts) => {
        started.push("attempt");
        if (started.length === 2) {
          inflightDeferred = createDeferred<boolean>();
          opts?.signal?.addEventListener("abort", () => inflightDeferred?.resolve(false), { once: true });
          return await inflightDeferred.promise;
        }
        return true;
      }) as PresentationSpreadWarmerDeps["warmFlip"],
    });

    // 1) Default (allowDuringGesture: false) stays blocked while "host-gesture" is held;
    //    upgrading the same target with allowDuringGesture: true unblocks immediately mid-drag!
    idleGate.beginHold("host-gesture");
    idleGate.beginHold("swipe-preview");
    warmer.warmUrgent(target, {
      mode: "flip",
      idleGate,
      onWarmed: (key) => warmed.push(key),
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(started).toEqual([]);

    warmer.warmUrgent(target, {
      mode: "flip",
      idleGate,
      allowDuringGesture: true,
      onWarmed: (key) => warmed.push(key),
    });
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual(["attempt"]);
    expect(warmed).toEqual(["cold-drag-pair"]);

    // 2) Active "layer-seam" hold alongside "host-gesture" blocks until "layer-seam" ends,
    //    then resumes even while "host-gesture" stays held, and ignores new "swipe-preview" holds mid-warm.
    warmed.length = 0;
    const target2 = makeDummyTarget("seam-held-pair");
    idleGate.beginHold("layer-seam");
    warmer.warmUrgent(target2, {
      mode: "flip",
      idleGate,
      allowDuringGesture: true,
      onWarmed: (key) => warmed.push(key),
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(started).toHaveLength(1);

    idleGate.endHold("layer-seam");
    await vi.advanceTimersByTimeAsync(20);
    expect(started).toHaveLength(2);
    expect(warmed).toEqual([]);

    // Adding a gesture hold mid-warm does NOT abort the in-flight warm.
    idleGate.endHold("swipe-preview", { cooldown: false });
    idleGate.beginHold("swipe-preview");
    await Promise.resolve();
    expect(started).toHaveLength(2);

    // Starting "layer-seam" mid-warm DOES abort/yield, and releasing "layer-seam" retries cleanly.
    idleGate.beginHold("layer-seam");
    await vi.advanceTimersByTimeAsync(20);
    expect(warmed).toEqual([]);

    idleGate.endHold("layer-seam");
    await vi.advanceTimersByTimeAsync(20);
    expect(started).toHaveLength(3);
    expect(warmed).toEqual(["seam-held-pair"]);
    idleGate.dispose();
  });

  it("end-to-end Flip: warms pair <-> paged using shared resolveFlipAnchorIframe so createChapterSeamFullBleedFlip(cacheOnly: true) hits with zero sync raster", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn(async (src: { width: number; height: number }) => ({
      width: src.width || 1200,
      height: src.height || 800,
      close: vi.fn(),
    })));
    const fx = setupPresentationFixture({ mobile: true, safeTop: 32 });
    const idleGate = new InteractionIdleGate({ cooldownMs: 0 });

    try {
      const anchor = resolveFlipAnchorIframe(fx.pairSource, fx.pagedSource, 1)!;
      // Non-leaf paged iframe is chosen so both faces share one mobile full-bleed cache key.
      expect(anchor).toBe(fx.iframePaged);

      // Cold miss: cacheOnly returns null with zero DOM mount and zero 2D fills.
      expect(hasCachedFlipSpread(anchor, fx.pairSource, { spreadSeam: true })).toBe(false);
      expect(hasCachedFlipSpread(anchor, fx.pagedSource, { spreadSeam: true })).toBe(false);
      const coldSurface = createChapterSeamFullBleedFlip({
        iframe: anchor,
        mountAnchor: fx.mainLayer,
        earlier: fx.pairSource,
        later: fx.pagedSource,
        progression: "ltr",
        spread: true,
        direction: 1,
        cacheOnly: true,
      });
      expect(coldSurface).toBeNull();
      expect(fx.outerDoc.querySelector(".reader-flip-bleed-layer")).toBeNull();
      expect(fx.ctx2d.fillRect).not.toHaveBeenCalled();

      const warmed: string[] = [];
      const warmer = new PresentationSpreadWarmer();
      warmer.schedule(
        [
          { key: "pair:0:1", source: fx.pairSource, anchorIframe: anchor },
          { key: "paged:2", source: fx.pagedSource, anchorIframe: anchor },
        ],
        {
          mode: "flip",
          idleGate,
          taskKey: "e2e-flip",
          onWarmed: (k) => warmed.push(k),
        },
      );

      await vi.waitFor(() => {
        expect(warmed).toEqual(["pair:0:1", "paged:2"]);
      });
      expect(hasCachedFlipSpread(anchor, fx.pairSource, { spreadSeam: true })).toBe(true);
      expect(hasCachedFlipSpread(anchor, fx.pagedSource, { spreadSeam: true })).toBe(true);

      // Reset 2D spy counters so we prove cacheOnly uses ONLY cached ImageBitmaps (zero sync raster!).
      fx.ctx2d.fillRect.mockClear();
      fx.ctx2d.fillText.mockClear();
      fx.ctx2d.drawImage.mockClear();

      const warmSurface = createChapterSeamFullBleedFlip({
        iframe: anchor,
        mountAnchor: fx.mainLayer,
        earlier: fx.pairSource,
        later: fx.pagedSource,
        progression: "ltr",
        spread: true,
        direction: 1,
        cacheOnly: true,
      });
      expect(warmSurface).not.toBeNull();
      expect(warmSurface!.spread).toBe(true);
      expect(fx.ctx2d.fillRect).not.toHaveBeenCalled();
      expect(fx.ctx2d.fillText).not.toHaveBeenCalled();
      expect(fx.ctx2d.drawImage).toHaveBeenCalled();
      warmSurface!.remove();
    } finally {
      idleGate.dispose();
      resetFlipSnapshotPool(fx.outerDoc, { dispose: true });
    }
  });

  it("end-to-end Curl: warmCurlPageSource + hasCachedCurlSpread work for both fullBleed and non-fullBleed (pair/desktop), and takeChapterSeamSheet(cacheOnly) skips sync raster on cold miss", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn(async (src: { width: number; height: number }) => ({
      width: src.width || 1200,
      height: src.height || 800,
      close: vi.fn(),
    })));
    const fx = setupPresentationFixture({ mobile: false, safeTop: 0 });
    const idleGate = new InteractionIdleGate({ cooldownMs: 0 });

    // Stub CurlRenderPool's ensureRenderer to use real CurlGL texture LRU over our fake GL context.
    const pool = getCurlRenderPool(fx.outerDoc);
    const glCanvas = fx.outerDoc.createElement("canvas");
    const renderer = new class extends CurlGL {
      render = vi.fn((_state: CurlState) => {});
    }(glCanvas);
    vi.spyOn(pool, "ensureRenderer").mockReturnValue({
      canvas: glCanvas,
      renderer,
      contextEpoch: 1,
    });
    vi.spyOn(pool, "currentRenderer", "get").mockReturnValue(renderer);
    vi.spyOn(pool, "currentCanvas", "get").mockReturnValue(glCanvas);

    const driver = new CurlPageMotion({
      iframe: fx.iframePairLeft,
      viewer: fx.pairSource.viewer,
      offsets: [0, 1200],
      step: 1200,
      columnsPerScreen: 2,
      progression: "ltr",
      preview: vi.fn(),
      writeRest: vi.fn(),
      read: () => 0,
      onFault: vi.fn(),
      layoutKey: () => "spread:1200x800",
      sourceId: () => 10,
      paintRevision: () => 1,
    });

    try {
      // Non-fullBleed pair inside .reader-image-leaf on desktop: cold cacheOnly returns null with zero sync raster.
      expect(hasCachedCurlSpread(fx.iframePairLeft, fx.pairSource)).toBe(false);
      expect(driver.takeChapterSeamSheet(fx.pairSource, { cacheOnly: true })).toBeNull();
      expect(fx.ctx2d.fillRect).not.toHaveBeenCalled();

      // Warm ONLY earlier (pairSource) via PresentationSpreadWarmer in curl mode.
      const warmed: string[] = [];
      const warmer = new PresentationSpreadWarmer();
      warmer.schedule(
        [{ key: "pair:0:1", source: fx.pairSource, anchorIframe: fx.iframePairLeft }],
        { mode: "curl", idleGate, taskKey: "curl-warm", onWarmed: (k) => warmed.push(k) },
      );
      await vi.waitFor(() => {
        expect(warmed).toEqual(["pair:0:1"]);
      });
      expect(hasCachedCurlSpread(fx.iframePairLeft, fx.pairSource)).toBe(true);
      expect(hasCachedCurlSpread(fx.iframePairLeft, fx.pagedSource)).toBe(false);

      // takeChapterSeamSheet(cacheOnly: true) hits cached earlier face with ZERO sync raster,
      // while setLaterSource(cold later) returns false with ZERO sync raster!
      fx.ctx2d.fillRect.mockClear();
      const partialSheet = driver.takeChapterSeamSheet(fx.pairSource, { cacheOnly: true });
      expect(partialSheet).not.toBeNull();
      expect(partialSheet!.setLaterSource?.(fx.pagedSource)).toBe(false);
      expect(fx.ctx2d.fillRect).not.toHaveBeenCalled();
      partialSheet!.release();

      // Now warm the later face (pagedSource) under the same anchor iframe, then verify both faces hit!
      expect(await warmCurlPageSource(fx.iframePairLeft, fx.pagedSource)).toBe(true);
      expect(hasCachedCurlSpread(fx.iframePairLeft, fx.pagedSource)).toBe(true);
      fx.ctx2d.fillRect.mockClear();

      const fullSheet = driver.takeChapterSeamSheet(fx.pairSource, { cacheOnly: true });
      expect(fullSheet).not.toBeNull();
      expect(fullSheet!.setLaterSource?.(fx.pagedSource)).toBe(true);
      expect(fullSheet!.sheet.spread).toBe(true);
      expect(fx.ctx2d.fillRect).not.toHaveBeenCalled();
      fullSheet!.release();

      // Also verify fullBleed mobile layout warms cleanly via warmCurlPageSource + hasCachedCurlSpread.
      const mobileFx = setupPresentationFixture({ mobile: true, safeTop: 32 });
      const mobilePool = getCurlRenderPool(mobileFx.outerDoc);
      const mobileCanvas = mobileFx.outerDoc.createElement("canvas");
      const mobileRenderer = new class extends CurlGL {
        render = vi.fn((_state: CurlState) => {});
      }(mobileCanvas);
      vi.spyOn(mobilePool, "ensureRenderer").mockReturnValue({
        canvas: mobileCanvas,
        renderer: mobileRenderer,
        contextEpoch: 1,
      });
      vi.spyOn(mobilePool, "currentRenderer", "get").mockReturnValue(mobileRenderer);
      expect(await warmCurlPageSource(mobileFx.iframePaged, mobileFx.pagedSource)).toBe(true);
      expect(hasCachedCurlSpread(mobileFx.iframePaged, mobileFx.pagedSource)).toBe(true);
      resetCurlRendererPool(mobileFx.outerDoc, { dispose: true });
    } finally {
      driver.dispose();
      idleGate.dispose();
      resetCurlRendererPool(fx.outerDoc, { dispose: true });
    }
  });
});
