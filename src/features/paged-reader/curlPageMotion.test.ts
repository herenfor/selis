import { createElement } from "react";
import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MAX_PIXELS } from "../../render/curl/curlGeometry";
import { CurlPageMotion, PageMotionSession, desktopSettlePlan, settlePlan } from "./index";
import {
  CURL_DRAG_MIN_MS,
  releaseCurlAnchorAndDelta,
  tapCurlAnchorAndDelta,
} from "../../render/curlPageMotion";
import { getCurlSource, takeChapterSeamSheet } from "../../render/paginator/nativeSnapAndMotion";
import type { CurlState } from "../../render/curl/curlGeometry";
import { CurlGL } from "../../render/curl/curlGL";
import type { SnapshotProvider } from "../../render/readerViewportSnapshot";
import { interactionBusy } from "../../platform/cloudSyncActivity";
import { InteractionIdleGate } from "../reader-runtime/interactionIdleGate";
import { ReadingProgressStore } from "../reader-runtime/readingProgressStore";
import { AppToastHost, type AppToastHostProps } from "../reader-chrome/AppToastHost";
import { ReaderFooterAndPanelsHost, type ReaderFooterAndPanelsHostProps } from "../reader-chrome/ReaderFooterAndPanelsHost";
import { useExternalReaderSnapshotBlocked } from "../reader-chrome/ReaderStageShell";
import { getRuntimeCapabilities } from "../../platform/runtimeCapabilities";
import { DEFAULT_SETTINGS } from "../../render/settings";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { ChapterSeam, type ExternalSeam } from "../../ui/chapterSeam";
import { ChapterTurn } from "../../ui/chapterTurn";
import { createPagedChapterSeamController, notifyExternalSeamEnded } from "../../ui/readerView/usePagedChapterSeam";
import type { SeamSessionEntry } from "../../ui/readerView/types";
import type { Book } from "../../core/types";

function fixture(
  columns = 1,
  deferred = false,
  progression: "ltr" | "rtl" = "ltr",
  extra: { snapshotBlocked?: boolean; hasPhotoBackground?: boolean } = {},
) {
  vi.useFakeTimers();
  const { document, window } = parseHTML('<html><head><style data-reader="theme"></style></head><body><main class="reader"><iframe></iframe></main><epub-viewer>正文</epub-viewer></body></html>');
  const iframe = document.querySelector("iframe")!;
  const viewer = document.querySelector<HTMLElement>("epub-viewer")!;
  const create = document.createElement.bind(document);
  const animate = vi.fn((_frames: Keyframe[], timing: KeyframeAnimationOptions) => {
    const finished = new Promise<void>(resolve => setTimeout(resolve, Number(timing.duration)));
    return { finished, cancel: vi.fn() };
  });
  Object.assign(viewer, { animate });
  document.createElement = ((name: string) => Object.assign(create(name), { animate })) as typeof document.createElement;
  const rect = { width: 800, height: 1200, left: 0, top: 30 };
  iframe.getBoundingClientRect = () => rect as DOMRect;
  vi.stubGlobal("MutationObserver", window.MutationObserver);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 16));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  const selection = { isCollapsed: true };
  const style = { backgroundColor: "#fff", transform: "none" };
  Object.defineProperty(document, "defaultView", { value: {
    getComputedStyle: () => style, devicePixelRatio: 2, innerWidth: 900, innerHeight: 1300,
    getSelection: () => selection,
    addEventListener: vi.fn(),
  }});
  // Exercise the real GL texture store, including its eviction and release paths.
  const gl = {
    activeTexture: vi.fn(), TEXTURE0: 0, TEXTURE1: 1,
    viewport: vi.fn(), isContextLost: () => false, useProgram: vi.fn(),
    createTexture: vi.fn(() => ({})), bindTexture: vi.fn(), deleteTexture: vi.fn(),
    texParameteri: vi.fn(), texImage2D: vi.fn(), getError: vi.fn(() => 0), NO_ERROR: 0, OUT_OF_MEMORY: 0x0505,
  };
  const renderer = new class extends CurlGL {
    render = vi.fn((_state: CurlState) => {});
  }({ getContext: () => gl } as unknown as HTMLCanvasElement);
  vi.spyOn(renderer, "setPageTexture");
  vi.spyOn(renderer, "resize");
  vi.spyOn(renderer, "dispose");
  const createRenderer = vi.fn((_canvas: HTMLCanvasElement) => renderer);
  const bitmap = { width: 894, height: 1341, close: vi.fn() } as unknown as ImageBitmap;
  let resolve!: (image: ImageBitmap) => void;
  const pending = new Promise<ImageBitmap>(r => { resolve = r; });
  const snapshotProvider = vi.fn<SnapshotProvider>(async () => deferred ? pending : bitmap);
  let position = 800, key = "chapter:layout";
  const preview = vi.fn((offset: number) => { position = offset; });
  const writeRest = vi.fn((offset: number) => { position = offset; });
  const offsets = Array.from({ length: 15 }, (_, i) => i * 800);
  const driver = new CurlPageMotion({
    viewer, iframe, columnsPerScreen: columns, step: 800, progression, offsets,
    read: () => position, preview, writeRest, onFault: e => { throw e; },
    layoutKey: () => key, snapshotProvider, createRenderer,
    snapshotBlocked: extra.snapshotBlocked,
    hasPhotoBackground: extra.hasPhotoBackground,
  });
  const commit = vi.fn();
  const session = new PageMotionSession(driver, offsets, 1, commit, () => { throw Error("mismatch"); });
  return {
    driver, session, iframe, preview, writeRest, renderer, snapshotProvider, bitmap, createRenderer, document, commit, animate, viewer,
    gl, selection, style, rect, position: () => position,
    warm: () => vi.advanceTimersByTimeAsync(32), resolve: () => resolve(bitmap),
    canvas: () => document.querySelector("canvas"), leaf: () => document.querySelector<HTMLElement>("epub-flip-leaf"),
    cover: () => document.querySelector<HTMLElement>("epub-cover-layer"),
    event: (name: string) => new window.Event(name, { cancelable: true }),
    resize: () => { rect.width += 10; }, layout: () => { key += ":new"; },
  };
}

function enableMock2dCanvas(document: Document) {
  const ctx2d = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textBaseline: "alphabetic",
    textAlign: "left",
    globalAlpha: 1,
    filter: "none",
    letterSpacing: "0px",
    wordSpacing: "0px",
    direction: "ltr",
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    setTransform: vi.fn(),
    resetTransform: vi.fn(),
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
    fillText: vi.fn(),
    strokeText: vi.fn(),
    drawImage: vi.fn(),
    measureText: vi.fn((text: string) => ({
      width: text.length * 8,
      fontBoundingBoxAscent: 13,
      fontBoundingBoxDescent: 3,
      actualBoundingBoxAscent: 12,
      actualBoundingBoxDescent: 3,
    })),
  };
  const origCreate = document.createElement.bind(document);
  document.createElement = ((name: string) => {
    const el = origCreate(name);
    if (name.toLowerCase() === "canvas") {
      Object.defineProperty(el, "getContext", {
        configurable: true,
        value: (kind: string) => (kind === "2d" ? ctx2d : null),
      });
    }
    return el;
  }) as typeof document.createElement;
  return ctx2d;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("CurlPageMotion", () => {
  it("warms after two idle frames, closes the bitmap, previews under one temporary canvas and commits once", async () => {
    const f = fixture();
    f.driver.setMotionContact(true);
    await f.warm();
    f.driver.setMotionContact(false);
    await vi.advanceTimersByTimeAsync(31);
    expect(f.snapshotProvider).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.renderer.resize).toHaveBeenCalledWith(800, 1200, 2, DEFAULT_MAX_PIXELS);
    expect(f.renderer.setPageTexture).toHaveBeenCalledWith(f.bitmap, expect.any(String));
    expect(f.bitmap.close).toHaveBeenCalledOnce();
    expect(f.canvas()).toBeNull();
    expect(interactionBusy()).toBe(false);
    expect(f.session.turn(1, 1).kind).toBe("moving");
    expect(interactionBusy()).toBe(true);
    expect(f.preview).toHaveBeenCalledWith(1600);
    expect(f.canvas()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(32);
    expect(f.renderer.render.mock.calls.at(-1)![0].normal.y).toBeGreaterThan(0);
    const rendersBeforeExpedite = f.renderer.render.mock.calls.length;
    f.driver.expediteLanding();
    // Expedite accelerates smoothly rather than snapping on the very next frame.
    await vi.advanceTimersByTimeAsync(16);
    expect(f.canvas()).not.toBeNull();
    expect(f.commit).not.toHaveBeenCalled();
    expect(f.renderer.render.mock.calls.length).toBeGreaterThan(rendersBeforeExpedite);
    await vi.advanceTimersByTimeAsync(64);
    expect(interactionBusy()).toBe(false);
    expect(f.canvas()).toBeNull();
    expect(f.commit).toHaveBeenCalledExactlyOnceWith(2, { position: 1600 });
    await f.warm();
    expect(f.createRenderer).toHaveBeenCalledOnce();
    f.session.dispose();
    expect(f.renderer.dispose).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a completing capture through touchstart and ordinary collapsed caret events before a tap", async () => {
    const f = fixture(1, true);
    await f.warm();
    f.driver.setMotionContact(true);
    expect(f.snapshotProvider.mock.calls[0][1].aborted).toBe(false);
    f.resolve();
    await vi.advanceTimersByTimeAsync(0);
    f.driver.setMotionContact(false);
    f.document.dispatchEvent(f.event("selectionchange"));
    f.document.dispatchEvent(f.event("selectionchange"));
    f.session.turn(1, 1);
    expect(f.canvas()).not.toBeNull();
    expect(f.gl.deleteTexture).not.toHaveBeenCalled();
    f.session.dispose();
  });

  it("does not upload a selection, rewarms on collapse and ignores later caret changes", async () => {
    const f = fixture();
    await f.warm();
    f.selection.isCollapsed = false;
    f.document.dispatchEvent(f.event("selectionchange"));
    await f.warm();
    expect(f.snapshotProvider).toHaveBeenCalledOnce();
    f.selection.isCollapsed = true;
    f.document.dispatchEvent(f.event("selectionchange"));
    await f.warm();
    f.document.dispatchEvent(f.event("selectionchange"));
    await f.warm();
    expect(f.snapshotProvider).toHaveBeenCalledTimes(2);
    expect(f.gl.deleteTexture).toHaveBeenCalledOnce();
    f.driver.dispose();
  });

  it.each(["busy", "capture unavailable", "timeout"])("retries %s after 90 and 240 ms, then stops", async reason => {
    const f = fixture();
    f.snapshotProvider.mockRejectedValue(reason);
    await f.warm();
    await vi.advanceTimersByTimeAsync(89);
    expect(f.snapshotProvider).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(240);
    expect(f.snapshotProvider).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.snapshotProvider).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.snapshotProvider).toHaveBeenCalledTimes(3);
    f.driver.dispose();
  });

  it("recovers a transient capture failure without another turn", async () => {
    const f = fixture();
    f.snapshotProvider.mockRejectedValueOnce(Error("busy"));
    await f.warm();
    await vi.advanceTimersByTimeAsync(90);
    f.driver.write(900);
    expect(f.canvas()).not.toBeNull();
    f.driver.dispose();
  });

  it("pauses snapshot warmup with zero polling timers while host blocks snapshots and captures once unblocked", async () => {
    const f = fixture(1, false, "ltr", { snapshotBlocked: true });
    f.rect.left = 1.25;
    f.rect.top = 30.5;
    await f.warm();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.snapshotProvider).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    f.driver.setSnapshotBlocked(false);
    await f.warm();
    expect(f.snapshotProvider).toHaveBeenCalledOnce();
    expect(f.snapshotProvider.mock.calls[0][0].rect).toEqual({ ...f.rect, viewportWidth: 900, viewportHeight: 1300 });
    f.driver.dispose();
  });

  it("aborts an in-flight capture immediately when the host blocks snapshots", async () => {
    const f = fixture(1, true);
    await f.warm();
    expect(f.snapshotProvider).toHaveBeenCalledOnce();
    f.driver.setSnapshotBlocked(true);
    expect(f.snapshotProvider.mock.calls[0][1].aborted).toBe(true);
    f.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.bitmap.close).toHaveBeenCalledOnce();
    expect(f.renderer.setPageTexture).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    f.driver.dispose();
  });

  it("aligns the curl canvas to the letterboxed iframe box for fixed-layout books", async () => {
    const f = fixture();
    Object.defineProperties(f.iframe, {
      offsetLeft: { configurable: true, value: 120 },
      offsetTop: { configurable: true, value: 24 },
      offsetWidth: { configurable: true, value: 600 },
      offsetHeight: { configurable: true, value: 900 },
    });
    await f.warm();
    f.driver.write(1000);
    const canvas = f.canvas()!;
    expect(canvas).not.toBeNull();
    expect(canvas.style.left).toBe("120px");
    expect(canvas.style.top).toBe("24px");
    expect(canvas.style.width).toBe("600px");
    expect(canvas.style.height).toBe("900px");
    f.driver.dispose();
  });

  it("settles synchronously when remaining curl segment duration is zero without deferring an extra rAF", async () => {
    const f = fixture();
    await f.warm();
    f.driver.write(1600);
    const done = vi.fn();
    f.driver.animateTo(1600, desktopSettlePlan(800, 800), done);
    expect(done).toHaveBeenCalledOnce();
    expect(f.canvas()).toBeNull();
    expect(interactionBusy()).toBe(false);
    f.driver.dispose();
  });

  it.each(["ltr", "rtl"] as const)("uncurls cached A onto live B in %s without changing the spine or recapturing", async progression => {
    const f = fixture(1, false, progression);
    await f.warm();
    f.driver.write(1000);
    const sheet = f.gl.bindTexture.mock.calls.at(-1)![1];
    const axis = progression === "rtl" ? -1 : 1;
    expect(Math.sign(f.renderer.render.mock.calls[0][0].normal.x)).toBe(axis);
    f.driver.settleTo(1600);
    f.viewer.dispatchEvent(f.event("scroll"));
    await f.warm();
    expect(f.gl.bindTexture.mock.calls.at(-1)![1]).not.toBe(sheet);
    f.driver.animateTo(800, desktopSettlePlan(-800, 800), vi.fn());
    expect(f.gl.bindTexture.mock.calls.at(-1)![1]).toBe(sheet);
    f.driver.write(1400);
    f.driver.write(800);
    const states = f.renderer.render.mock.calls.map(([state]) => state);
    expect(states.map(s => s.progress)).toEqual([.25, 1, .75, 0]);
    expect(states.every(s => Math.sign(s.normal.x) === axis)).toBe(true);
    expect(f.position()).toBe(1600);
    expect(f.preview).toHaveBeenCalledExactlyOnceWith(1600);
    f.driver.settleTo(800);
    await f.warm();
    expect(f.position()).toBe(800);
    expect(f.snapshotProvider).toHaveBeenCalledTimes(2);
    expect(f.gl.texImage2D).toHaveBeenCalledTimes(2);
    f.driver.dispose();
  });

  it("evicts only the least recently used texture on page thirteen and frees all twelve on invalidation", async () => {
    const f = fixture();
    for (const page of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 13]) {
      f.driver.settleTo(page * 800);
      await f.warm();
    }
    expect(f.gl.createTexture).toHaveBeenCalledTimes(13);
    expect(f.gl.deleteTexture).toHaveBeenCalledOnce();
    expect(f.gl.deleteTexture.mock.calls[0][0]).toBe(f.gl.createTexture.mock.results[1].value);
    f.driver.invalidateSnapshot();
    expect(f.gl.deleteTexture).toHaveBeenCalledTimes(13);
    await f.warm();
    f.driver.dispose();
    expect(f.gl.deleteTexture).toHaveBeenCalledTimes(14);
  });

  it.each(["#fff", "#f4ecd8", "rgb(45, 45, 48)", "#1e1e1e"])("tints the shader paper back from %s", async color => {
    const f = fixture();
    f.style.backgroundColor = color;
    await f.warm();
    f.driver.write(1200);
    const [r, g, b] = f.renderer.render.mock.calls[0][0].backColor;
    if (color === "#fff") {
      expect(r).toBe(g);
      expect(g).toBe(b);
      expect(b).toBeLessThan(1);
    } else if (color === "#f4ecd8") {
      expect(r).toBeGreaterThan(g);
      expect(g).toBeGreaterThan(b);
      expect(r).toBeLessThan(244 / 255);
    } else {
      expect(r).toBeGreaterThan((color.startsWith("rgb") ? 45 : 30) / 255);
      expect(b).toBeLessThan(.25);
    }
    f.driver.dispose();
  });

  it.each(["ltr", "rtl"] as const)("uncurls cold backward target via transient 2D rasterizer in %s with strict bookRtl and keeps live origin underneath", async progression => {
    const f = fixture(1, false, progression);
    const ctx2d = enableMock2dCanvas(f.document);
    await f.warm();
    f.driver.write(600);
    expect(f.canvas()).not.toBeNull();
    expect(f.leaf()).toBeNull();
    // Strict physical backward un-curl keeps live origin (800) underneath and never previews target (0).
    expect(f.preview).not.toHaveBeenCalled();
    expect(f.position()).toBe(800);
    expect(ctx2d.fillRect).toHaveBeenCalled();
    const state = f.renderer.render.mock.calls.at(-1)![0];
    expect(state.progress).toBeCloseTo(0.75);
    // Pure bookRtl normal — never flipped to !bookRtl.
    expect(Math.sign(state.normal.x)).toBe(progression === "rtl" ? -1 : 1);
    expect(state.normal.y).toBeGreaterThan(0);

    // Context loss mid-cold-backward hands off cleanly to fallback leaf with live origin intact.
    f.canvas()!.dispatchEvent(f.event("webglcontextlost"));
    expect(f.canvas()).toBeNull();
    expect(f.leaf()).not.toBeNull();
    expect(f.position()).toBe(800);
    expect(f.driver.read().position).toBe(600);
    f.driver.dispose();
  });

  it("falls back to an incoming hardcover leaf on a cold backward miss when neither target nor origin is warm", async () => {
    const f = fixture(1, true);
    await f.warm();
    f.driver.write(600);
    expect(f.canvas()).toBeNull();
    expect(f.cover()).toBeNull();
    expect(f.leaf()?.style.transformOrigin).toBe("left center");
    expect(f.leaf()?.style.transform).toBe("rotateY(-72deg)");
    expect(f.preview).not.toHaveBeenCalled();
    expect(f.position()).toBe(800);
    f.driver.dispose();
  });

  it("handles 20 rapid interrupted forward/back turns using just one cached leaf", async () => {
    const f = fixture();
    await f.warm();
    const stale = vi.fn(), done = vi.fn();
    for (let i = 0; i < 20; i++) {
      const target = i % 2 ? 800 : 1600;
      const plan = desktopSettlePlan(target - f.position(), 800);
      f.driver.animateTo(target, plan, stale);
      await vi.advanceTimersByTimeAsync(16);
      const held = f.driver.interrupt().sample.position;
      expect(held).toBeGreaterThan(800);
      expect(held).toBeLessThan(1600);
      f.driver.animateTo(target, plan, done);
      expect(f.driver.read().position).toBeCloseTo(held);
      f.driver.expediteLanding();
      await vi.advanceTimersByTimeAsync(80);
      expect(f.position()).toBe(target);
      expect(f.canvas()).toBeNull();
    }
    expect(stale).not.toHaveBeenCalled();
    expect(done).toHaveBeenCalledTimes(20);
    expect(f.animate).not.toHaveBeenCalled();
    expect(f.snapshotProvider).toHaveBeenCalledOnce();
    f.driver.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("starts flip synchronously rather than waiting for a pending capture or upgrading an ongoing fallback", async () => {
    const f = fixture(1, true);
    await f.warm();
    f.driver.write(1000);
    expect(f.leaf()?.style.transform).toBe("rotateY(-24deg)");
    expect(f.cover()).toBeNull();
    expect(f.preview).toHaveBeenCalledWith(1600);
    f.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.bitmap.close).toHaveBeenCalledOnce();
    expect(f.renderer.setPageTexture).not.toHaveBeenCalled();
    expect(f.canvas()).toBeNull();
    await f.warm();
    expect(f.snapshotProvider).toHaveBeenCalledOnce();
    f.driver.dispose();
    expect(f.leaf()).toBeNull();
  });

  it("keeps the native earlier spread bound while uploading the real later spread, even on a cold turn", async () => {
    const warmSpread = fixture(2);
    enableMock2dCanvas(warmSpread.document);
    await warmSpread.warm();
    expect(warmSpread.snapshotProvider).toHaveBeenCalledOnce();
    warmSpread.driver.write(1200);
    expect(warmSpread.canvas()).not.toBeNull();
    expect(warmSpread.leaf()).toBeNull();
    expect(warmSpread.renderer.render.mock.calls.at(-1)![0].progress).toBeCloseTo(0.5);
    expect(warmSpread.gl.activeTexture.mock.calls).toEqual([[1], [0]]);
    expect(warmSpread.gl.createTexture).toHaveBeenCalledTimes(2);
    warmSpread.driver.dispose();

    const coldSpread = fixture(2, true);
    enableMock2dCanvas(coldSpread.document);
    await coldSpread.warm();
    coldSpread.driver.write(1200);
    expect(coldSpread.canvas()).not.toBeNull();
    expect(coldSpread.gl.createTexture).toHaveBeenCalledTimes(2);
    expect(coldSpread.leaf()).toBeNull();
    expect(coldSpread.renderer.render.mock.calls.at(-1)![0].spread?.live).toBe("later");
    coldSpread.driver.dispose();
    expect(coldSpread.gl.deleteTexture).toHaveBeenCalledTimes(2);
  });

  it.each(["theme", "layout", "resize", "outer-scroll", "selectionchange", "highlight", "body", "annotation"])("rejects stale sheets on %s", async cause => {
    const f = fixture();
    await f.warm();
    if (cause === "theme") f.document.querySelector("style")!.textContent = "body { color: red }";
    else if (cause === "layout") f.layout();
    else if (cause === "resize") f.resize();
    else if (cause === "outer-scroll") f.document.dispatchEvent(f.event("scroll"));
    else if (cause === "highlight") f.driver.invalidateSnapshot();
    else if (cause === "body") f.document.body.setAttribute("class", "night");
    else if (cause === "annotation") f.viewer.textContent = "更新";
    else {
      f.selection.isCollapsed = false;
      f.document.dispatchEvent(f.event(cause));
    }
    await vi.advanceTimersByTimeAsync(0);
    f.driver.write(1100);
    expect(f.canvas()).toBeNull();
    expect(f.leaf()).not.toBeNull();
    expect(f.gl.deleteTexture).toHaveBeenCalledOnce();
    f.driver.dispose();
  });

  it("recovers a lost context and keeps the held offset on the fallback", async () => {
    const f = fixture();
    await f.warm();
    f.driver.write(1050);
    const canvas = f.canvas()!;
    canvas.dispatchEvent(f.event("webglcontextlost"));
    expect(f.canvas()).toBeNull();
    expect(f.leaf()).not.toBeNull();
    expect(f.gl.deleteTexture).toHaveBeenCalledOnce();
    expect(f.driver.read().position).toBe(1050);
    f.driver.settleTo(800);
    canvas.dispatchEvent(f.event("webglcontextrestored"));
    await f.warm();
    f.driver.write(1000);
    expect(f.canvas()).toBe(canvas);
    expect(f.createRenderer).toHaveBeenCalledTimes(2);
    f.driver.dispose();
  });

  it("checks pending mutation records synchronously before consuming a sheet", async () => {
    const f = fixture();
    await f.warm();
    f.document.documentElement.setAttribute("data-reader-paper-bg", "#111");
    f.driver.write(1200);
    expect(f.canvas()).toBeNull();
    expect(f.leaf()).not.toBeNull();
    f.driver.dispose();
  });

  it("does not capture a photo wallpaper and falls back to 3D book flip instead of flat 2D cover", async () => {
    const f = fixture(1, false, "ltr", { hasPhotoBackground: true });
    await f.warm();
    f.session.turn(1, 1);
    expect(f.leaf()).not.toBeNull();
    expect(f.cover()).toBeNull();
    expect(f.animate).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.commit).toHaveBeenCalledExactlyOnceWith(2, { position: 1600 });
    expect(f.createRenderer).not.toHaveBeenCalled();
    expect(f.snapshotProvider).not.toHaveBeenCalled();
    f.driver.setHasPhotoBackground(false);
    await f.warm();
    expect(f.snapshotProvider).toHaveBeenCalledOnce();
    f.driver.dispose();
  });

  it("defers paint invalidation while an RTL drag owns the texture, then discards the stale frame", async () => {
    const f = fixture(1, false, "rtl");
    await f.warm();
    f.driver.write(1100);
    f.viewer.dispatchEvent(f.event("scroll"));
    expect(f.renderer.render.mock.calls.at(-1)![0].normal.x).toBeLessThan(0);
    expect(f.canvas()).not.toBeNull();
    f.driver.invalidateSnapshot();
    expect(f.leaf()).toBeNull();
    expect(f.gl.deleteTexture).not.toHaveBeenCalled();
    expect(f.driver.read().position).toBe(1100);
    await f.warm();
    expect(f.snapshotProvider).toHaveBeenCalledOnce();
    f.driver.settleTo(1600);
    expect(f.gl.deleteTexture).toHaveBeenCalledOnce();
    f.driver.dispose();
  });

  it.each(["context loss", "draw error"])("finishes once on flip after %s during a settlement", async cause => {
    const f = fixture();
    await f.warm();
    f.session.turn(1, 1);
    await vi.advanceTimersByTimeAsync(64);
    if (cause === "context loss") f.canvas()!.dispatchEvent(f.event("webglcontextlost"));
    else {
      f.renderer.render.mockImplementationOnce(() => { throw Error("draw failed"); });
      await vi.advanceTimersByTimeAsync(16);
    }
    expect(f.canvas()).toBeNull();
    expect(f.leaf()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.commit).toHaveBeenCalledExactlyOnceWith(2, { position: 1600 });
    expect(f.leaf()).toBeNull();
    f.driver.dispose();
  });

  it("does not capture the second page during a rapid two-step turn", async () => {
    const f = fixture();
    await f.warm();
    f.session.turn(1, 1);
    await vi.advanceTimersByTimeAsync(32);
    f.session.turn(2, 1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.animate.mock.calls[0][0].at(-1)!.transform).toBe("rotateY(-96deg)");
    expect(f.commit).toHaveBeenCalledExactlyOnceWith(3, { position: 2400 });
    expect(f.snapshotProvider).toHaveBeenCalledTimes(2);
    f.driver.dispose();
  });

  it.each(["oversized", "upload", "rejected", "WebGL unavailable"])("rejects a bad warmup (%s) and never waits on input", async failure => {
    const f = fixture();
    if (failure === "oversized") Object.assign(f.bitmap, { width: 2500, height: 2000 });
    if (failure === "upload") f.gl.texImage2D.mockImplementationOnce(() => { throw new Error("upload failed"); });
    if (failure === "rejected") f.snapshotProvider.mockRejectedValueOnce(Error());
    if (failure === "WebGL unavailable") f.createRenderer.mockImplementation(() => { throw Error(); });
    await f.warm();
    f.driver.write(1000);
    expect(f.canvas()).toBeNull();
    expect(f.leaf()).not.toBeNull();
    if (failure === "oversized" || failure === "upload") expect(f.bitmap.close).toHaveBeenCalledOnce();
    f.driver.dispose();
  });

  it("holds a mid-settle frame, tracks both corners, reverses over the origin and cancels old callbacks", async () => {
    const f = fixture();
    f.driver.settleTo(0);
    await f.warm();
    f.driver.settleTo(800);
    await f.warm();
    const stale = vi.fn();
    f.driver.animateTo(1600, desktopSettlePlan(800, 800), stale);
    await vi.advanceTimersByTimeAsync(48);
    const held = f.driver.interrupt().sample.position;
    expect(held).toBeGreaterThan(800);
    await vi.advanceTimersByTimeAsync(500);
    expect(f.driver.read().position).toBe(held);
    f.driver.setPointerHint(.05, .15);
    f.driver.write(1000);
    expect(f.renderer.render.mock.calls.at(-1)![0].normal.y).toBeLessThan(0);
    f.driver.setPointerHint(.95, .8);
    f.driver.write(600);
    expect(f.renderer.render.mock.calls.at(-1)![0].normal.y).toBeGreaterThan(0);
    expect(f.preview).toHaveBeenLastCalledWith(800);
    expect(f.gl.bindTexture.mock.calls.at(-1)![1]).toBe(f.gl.createTexture.mock.results[0].value);
    f.driver.write(1000);
    expect(f.preview).toHaveBeenLastCalledWith(1600);
    expect(f.gl.bindTexture.mock.calls.at(-1)![1]).toBe(f.gl.createTexture.mock.results[1].value);
    f.driver.dispose();
    expect(f.writeRest).toHaveBeenLastCalledWith(800);
    expect(f.canvas()).toBeNull();
    expect(stale).not.toHaveBeenCalled();
  });

  it("rearms after a scroll outlives the previous page's in-flight capture", async () => {
    const f = fixture(1, true);
    await f.warm();
    f.writeRest(1600);
    f.viewer.dispatchEvent(f.event("scroll"));
    await f.warm();
    f.resolve();
    await f.warm();
    expect(f.snapshotProvider).toHaveBeenCalledTimes(2);
    expect(f.gl.texImage2D).toHaveBeenCalledOnce();
    f.driver.write(1800);
    expect(f.canvas()).not.toBeNull();
    f.driver.dispose();
  });

  it("discards a late bitmap after disposal", async () => {
    const f = fixture(1, true);
    await f.warm();
    f.driver.dispose();
    f.resolve();
    await f.warm();
    expect(f.bitmap.close).toHaveBeenCalledOnce();
    expect(f.renderer.setPageTexture).not.toHaveBeenCalled();
    expect(f.snapshotProvider).toHaveBeenCalledOnce();
  });

  it("smoothly compresses remaining curl frames on expediteLanding without snapping or skipping leaves", async () => {
    const f = fixture();
    await f.warm();
    f.session.turn(1, 1);
    await vi.advanceTimersByTimeAsync(32);
    const beforeCalls = f.renderer.render.mock.calls.length;
    const beforeProgress = f.renderer.render.mock.calls.at(-1)![0].progress;
    f.driver.expediteLanding();
    // Repeated expedite calls must never slow down an already accelerated curl.
    f.driver.expediteLanding();

    const intermediate: number[] = [];
    for (let step = 0; step < 4; step++) {
      await vi.advanceTimersByTimeAsync(16);
      expect(f.canvas()).not.toBeNull();
      expect(f.commit).not.toHaveBeenCalled();
      const progress = f.renderer.render.mock.calls.at(-1)![0].progress;
      expect(progress).toBeGreaterThan(beforeProgress);
      expect(progress).toBeLessThan(1);
      intermediate.push(progress);
    }
    expect(f.renderer.render.mock.calls.length - beforeCalls).toBe(4);
    expect(intermediate[3]).toBeGreaterThan(intermediate[0]);

    await vi.advanceTimersByTimeAsync(16);
    expect(f.canvas()).toBeNull();
    expect(f.commit).toHaveBeenCalledExactlyOnceWith(2, { position: 1600 });

    // Multi-leaf rapid turn + expedite: finishes leaf 1 through seam, then continues to leaf 2.
    f.driver.settleTo(800);
    f.session.turn(2, 1);
    await vi.advanceTimersByTimeAsync(16);
    f.session.turn(3, 1);
    f.driver.expediteLanding();
    await vi.advanceTimersByTimeAsync(16);
    expect(f.commit).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(f.commit).toHaveBeenCalledTimes(2);
    expect(f.commit).toHaveBeenLastCalledWith(3, { position: 2400 });
    f.driver.dispose();
  });

  it("discards a contaminated in-flight capture if setSnapshotBlocked(true) arrives before completion even when quickly unblocked", async () => {
    const f = fixture();
    let resolveFirst!: (image: ImageBitmap) => void;
    const firstBitmap = { width: 894, height: 1341, close: vi.fn() } as unknown as ImageBitmap;
    const cleanBitmap = { width: 894, height: 1341, close: vi.fn() } as unknown as ImageBitmap;
    // Provider ignores AbortSignal to prove captureGeneration still discards stale results.
    f.snapshotProvider
      .mockImplementationOnce(() => new Promise<ImageBitmap>((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(async () => cleanBitmap);

    await f.warm();
    expect(f.snapshotProvider).toHaveBeenCalledTimes(1);

    // Overlay opens and closes while native capture is still in flight.
    f.driver.setSnapshotBlocked(true);
    expect(f.snapshotProvider.mock.calls[0][1].aborted).toBe(true);
    f.driver.setSnapshotBlocked(false);

    // Stale in-flight capture resolves: must be closed and NEVER committed to WebGL.
    resolveFirst(firstBitmap);
    await vi.advanceTimersByTimeAsync(0);
    expect(firstBitmap.close).toHaveBeenCalledOnce();
    expect(f.renderer.setPageTexture).not.toHaveBeenCalled();

    // Unblocked warmup then schedules a single clean capture and uploads it.
    await f.warm();
    expect(f.snapshotProvider).toHaveBeenCalledTimes(2);
    expect(f.renderer.setPageTexture).toHaveBeenCalledExactlyOnceWith(cleanBitmap, expect.any(String));
    expect(cleanBitmap.close).toHaveBeenCalledOnce();
    f.driver.dispose();
  });

  it("does not poison the WebGL texture cache when gl.texImage2D sets OUT_OF_MEMORY and keeps render() free of gl.getError", async () => {
    const f = fixture();
    f.gl.getError.mockReturnValueOnce(f.gl.OUT_OF_MEMORY);
    await f.warm();

    expect(f.renderer.setPageTexture).toHaveBeenCalledOnce();
    expect(f.renderer.setPageTexture).toHaveReturnedWith(false);
    expect(f.gl.deleteTexture).toHaveBeenCalledOnce();
    expect(f.bitmap.close).toHaveBeenCalledOnce();

    // Turning must cleanly fall back to 3D book flip because the broken texture was never cached.
    f.driver.write(1000);
    expect(f.canvas()).toBeNull();
    expect(f.leaf()).not.toBeNull();
    expect(f.cover()).toBeNull();

    // Subsequent clean upload caches and renders without calling gl.getError inside render().
    f.driver.settleTo(800);
    await f.warm();
    const errorChecksBeforeRender = f.gl.getError.mock.calls.length;
    f.driver.write(1000);
    expect(f.canvas()).not.toBeNull();
    expect(f.gl.getError.mock.calls.length).toBe(errorChecksBeforeRender);
    f.driver.dispose();
  });

  it("unblocks snapshots immediately when an external chapter seam reverses, cancels, or is non-fresh rejected", () => {
    const { document } = parseHTML("<html><body><div class='host'><iframe id='a'></iframe><iframe id='b'></iframe></div></body></html>");
    const a = document.getElementById("a") as unknown as HTMLElement;
    const b = document.getElementById("b") as unknown as HTMLElement;
    for (const el of [a, b]) {
      Object.assign(el, {
        animate: () => ({ finished: new Promise<void>(() => {}), cancel: vi.fn() }),
      });
    }
    const seamRef: { current: SeamSessionEntry | null } = { current: null };
    let blocked = false;
    const syncSnapshotBlocked = vi.fn(() => {
      blocked = Boolean(seamRef.current && !seamRef.current.seam.done);
    });
    let nextExternal: ExternalSeam | null = null;
    const idleGate = new InteractionIdleGate();
    const activeSlot = {
      frame: "primary",
      iframe: a as unknown as HTMLIFrameElement,
      paginator: {
        currentPage: 1,
        pageCount: 2,
        pageMotionIdle: true,
        pageMotionAvailable: true,
        pageProgression: "ltr",
      },
      path: "0.xhtml",
      spineIndex: 0,
      state: { status: "ready", empty: false, pageCount: 2, currentPage: 1 },
      ready: true,
      generation: 1,
      renderSettings: {},
      restoreTicket: null,
    };
    const controller = createPagedChapterSeamController({
      idleGate,
      prewarmTaskKey: "prewarm",
      seamHoldKey: "seam",
      preloadSchedule: { direction: 1 } as never,
      chapterTrack: {
        beside: () => null,
        unpark: vi.fn(),
        park: vi.fn(),
        prepare: vi.fn(),
        reveal: vi.fn(),
        release: vi.fn(),
        chain: () => [],
      } as never,
      joinsRef: { current: null },
      seamRef,
      trackRevealRef: { current: [] },
      seamReplayRef: { current: null },
      activeSlotRef: { current: activeSlot as never },
      spareSlotsRef: { current: [] },
      paginatorRef: { current: activeSlot.paginator as never },
      spineIndexRef: { current: 0 },
      inputPausedRef: { current: false },
      preloadAllowedRef: { current: true },
      presentationStandbyRef: { current: false },
      latestRenderSettingsRef: { current: { seamlessChapterTurn: true } as never },
      cachedSurfaceBgRef: { current: "#fff" },
      motionInputIdRef: { current: 0 },
      onPageStateRef: { current: vi.fn() },
      onRequestChapterRef: { current: vi.fn() },
      refreshRibbonsRef: { current: vi.fn() },
      markRibbonMotion: vi.fn(),
      syncVisualPaintDegraded: vi.fn(),
      syncSnapshotBlocked,
      isActiveSlot: () => true,
      resolvedTurnAnimation: () => "curl",
      backgroundHeld: () => false,
      approachingChapterEdge: () => true,
      getLeafSlot: () => undefined,
      getExternalSeam: () => () => nextExternal,
    });

    // 1. Reversed / cleaned-up external seam notifies and unblocks snapshots immediately.
    const seam1 = new ChapterSeam({
      direction: 1, current: a, neighbor: b, width: 800, progression: "ltr", touch: false,
      motion: "curl", onSettled: vi.fn(), onFault: vi.fn(),
    });
    nextExternal = {
      seam: seam1,
      input: { preview: vi.fn(), turn: () => "moving" },
      targetIndex: 1,
      fresh: true,
      cancel: vi.fn(),
    };
    expect(controller.startSeamTurn(1)).toBe(true);
    expect(blocked).toBe(true);
    seam1.dispose();
    notifyExternalSeamEnded(seam1);
    expect(seamRef.current).toBeNull();
    expect(blocked).toBe(false);

    // 2. Non-fresh external seam rejected by input.turn() unblocks snapshots immediately.
    const seam2 = new ChapterSeam({
      direction: 1, current: a, neighbor: b, width: 800, progression: "ltr", touch: false,
      motion: "curl", onSettled: vi.fn(), onFault: vi.fn(),
    });
    nextExternal = {
      seam: seam2,
      input: { preview: vi.fn(), turn: () => "beyond" },
      targetIndex: 1,
      fresh: false,
      cancel: vi.fn(),
    };
    expect(controller.startSeamTurn(1)).toBe(false);
    expect(seamRef.current).toBeNull();
    expect(blocked).toBe(false);
    seam2.dispose();
    idleGate.cancel();
  });

  it.each(["curl", "flip", "cover"] as const)("ChapterTurn retains outgoing surface on cold %s boundary and plays faithful overlay reveal", async (mode) => {
    const { document } = parseHTML('<html><body><div class="reader"><iframe id="f0"></iframe><iframe id="f1"></iframe></div></body></html>');
    const reader = document.querySelector<HTMLElement>(".reader")!;
    const f0 = document.getElementById("f0") as unknown as HTMLIFrameElement;
    const f1 = document.getElementById("f1") as unknown as HTMLIFrameElement;
    const runs: Array<{ frames: Keyframe[]; finish: () => void }> = [];
    for (const el of [f0, f1]) {
      Object.defineProperties(el, {
        clientWidth: { configurable: true, value: 800 },
        animate: {
          configurable: true,
          value: (frames: Keyframe[]) => {
            let finish!: () => void;
            const finished = new Promise<void>((resolve) => { finish = resolve; });
            runs.push({ frames, finish });
            return { finished, cancel: vi.fn() };
          },
        },
      });
    }
    const phaseCalls: unknown[] = [];
    let stageActiveFrame: "primary" | "secondary" = "primary";
    let activeFrame: "primary" | "secondary" = "primary";
    let activeIframe: HTMLIFrameElement = f0;
    const ribbons = vi.fn();
    const idleGate = new InteractionIdleGate();
    const book = { spine: [] } as unknown as Book;
    const turn = new ChapterTurn({
      container: reader,
      stage: {
        get activeFrame() { return stageActiveFrame; },
        currentPhase: { kind: "idle" },
        setTurnPhase: (phase: unknown) => { phaseCalls.push(phase); },
      } as never,
      axis: 1,
      progression: "ltr",
      touch: false,
      get activeFrame() { return activeFrame; },
      get activeIframe() { return activeIframe; },
      surfaceBackground: "#fff",
      isRetainedOutgoing: (iframe, index) => iframe === f0 && index === 0,
      gate: idleGate,
      holdKey: "turn",
      ribbons,
    });

    turn.begin({ direction: 1, spineIndex: 1, book, explicitEpoch: 0, overlay: mode, outgoingIframe: f0, outgoingSpineIndex: 0 }, null, false);
    expect(turn.retainingOutgoing).toBe(true);
    expect(phaseCalls).toEqual([]);
    expect(reader.dataset.turnExit).toBeUndefined();

    turn.bind(book, 1, 0, 1);
    activeFrame = "secondary";
    activeIframe = f1;
    // Simulate promotePreparedChapter calling reveal() right before setActiveFrameVisual().
    turn.reveal(1, 1);
    expect(phaseCalls).toEqual([]);
    expect(runs).toHaveLength(0);
    stageActiveFrame = "secondary";
    f0.style.setProperty("visibility", "hidden", "important");
    turn.afterFrameReveal();

    expect(turn.overlayActive).toBe(true);
    expect(reader.dataset.chapterSeam).toBe("next");
    expect(f0.style.visibility).toBe("visible");
    expect(runs).toHaveLength(1);
    const endTransform = String(runs[0].frames.at(-1)?.transform ?? "");
    if (mode === "cover") expect(endTransform).toContain("translate3d(");
    else expect(endTransform).toContain("rotateY(");

    runs[0].finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(turn.overlayActive).toBe(false);
    expect(reader.dataset.chapterSeam).toBeUndefined();
    expect(f0.style.visibility).toBe("hidden");
    expect(ribbons).toHaveBeenLastCalledWith(false);
    idleGate.cancel();
  });

  it("Astra #8: stays alive and warms cleanly when webglcontextrestored arrives before a stale aborted capture rejects", async () => {
    const f = fixture();
    let rejectStale!: (reason?: unknown) => void;
    const cleanBitmap = { width: 894, height: 1341, close: vi.fn() } as unknown as ImageBitmap;
    f.snapshotProvider
      .mockImplementationOnce(() => new Promise<ImageBitmap>((_resolve, reject) => { rejectStale = reject; }))
      .mockImplementationOnce(async () => cleanBitmap);

    // 1. Start capture #1 so canvas + renderer are created and capture is in flight.
    await f.warm();
    expect(f.snapshotProvider).toHaveBeenCalledTimes(1);
    expect(f.createRenderer).toHaveBeenCalledTimes(1);
    const canvas = f.createRenderer.mock.calls[0][0];

    // 2. Context loss aborts capture #1 and clears renderer.
    canvas.dispatchEvent(f.event("webglcontextlost"));
    expect(f.snapshotProvider.mock.calls[0][1].aborted).toBe(true);
    expect(f.renderer.dispose).toHaveBeenCalledTimes(1);

    // 3. Context restores BEFORE stale aborted capture #1 rejects.
    canvas.dispatchEvent(f.event("webglcontextrestored"));

    // 4. Stale capture #1 rejects: catch must NOT call dispose() and kill warmup.
    rejectStale(new Error("aborted"));
    await vi.advanceTimersByTimeAsync(0);

    // 5. Warmup runs capture #2 on the restored context and renders the live curl canvas.
    await f.warm();
    expect(f.createRenderer).toHaveBeenCalledTimes(2);
    expect(f.snapshotProvider).toHaveBeenCalledTimes(2);
    expect(f.renderer.setPageTexture).toHaveBeenCalledExactlyOnceWith(cleanBitmap, expect.any(String));
    expect(cleanBitmap.close).toHaveBeenCalledOnce();
    f.driver.write(1000);
    expect(f.canvas()).toBe(canvas);
    f.driver.dispose();
  });

  it("Astra #7: AppToastHost and ReaderFooterAndPanelsHost mobile tools exit hold snapshotBlocked until cleared", async () => {
    vi.useFakeTimers();
    const dom = createReactDomHarness();
    let blocked = false;
    function SnapshotBlockerObserver() {
      blocked = useExternalReaderSnapshotBlocked();
      return null;
    }

    const noop = () => {};
    const baseToastProps: AppToastHostProps = {
      shelfNotice: null,
      shelfNoticeFading: false,
      readerNotice: null,
      readerNoticeFading: false,
      exitBackHint: false,
      annotations: {
        showNoteUndo: false,
        floatingDelete: null,
        floatingDeletedNote: null,
        undoNoteDelete: noop,
        bookmarkUndoToast: null,
        undoBookmarkRemoval: () => false,
        bookmarkToast: null,
      },
    };

    try {
      // Gap A: AppToastHost registers snapshot blocker for every visible/exiting toast, notice, or undo pill.
      const renderToasts = (patch: Partial<AppToastHostProps> = {}) =>
        dom.render(
          createElement(
            "div",
            null,
            createElement(SnapshotBlockerObserver),
            createElement(AppToastHost, { ...baseToastProps, ...patch }),
          ),
        );

      await renderToasts();
      expect(blocked).toBe(false);

      await renderToasts({ readerNotice: { kind: "ok", text: "Saved" }, readerNoticeFading: false });
      expect(blocked).toBe(true);
      await renderToasts({ readerNotice: { kind: "ok", text: "Saved" }, readerNoticeFading: true });
      expect(blocked).toBe(true);
      await renderToasts({ readerNotice: null, readerNoticeFading: false });
      expect(blocked).toBe(false);

      await renderToasts({
        annotations: {
          ...baseToastProps.annotations,
          bookmarkToast: { id: 1, action: "add", text: "Bookmarked", undo: false, closing: true, atMs: Date.now() },
        },
      });
      expect(blocked).toBe(true);

      await renderToasts({
        annotations: {
          ...baseToastProps.annotations,
          bookmarkUndoToast: { id: 2, action: "remove", text: "Bookmark removed", undo: true, closing: false, atMs: Date.now() },
        },
      });
      expect(blocked).toBe(true);

      await renderToasts({
        annotations: {
          ...baseToastProps.annotations,
          showNoteUndo: true,
          floatingDelete: { shelfId: "s1", noteId: "n1", origin: "reader", atMs: Date.now() },
          floatingDeletedNote: { id: "n1", content: "Note", selectedText: "text" } as never,
        },
      });
      expect(blocked).toBe(true);

      await renderToasts({ exitBackHint: true });
      expect(blocked).toBe(true);

      await renderToasts();
      expect(blocked).toBe(false);

      // Gap B: Mobile tools exit holds snapshotBlocked through the --motion-fast (140ms) transition.
      const progressStore = new ReadingProgressStore();
      const baseFooterProps: ReaderFooterAndPanelsHostProps = {
        runtime: getRuntimeCapabilities(),
        view: "reader",
        ready: true,
        phase: { phase: "idle" },
        setPhase: noop,
        setView: noop,
        setShelfError: noop,
        hasExternalOpenFailure: false,
        onDismissExternalOpenFailure: noop,
        book: null,
        currentShelfId: null,
        spineIndex: 0,
        spineLinear: [true],
        chapterBaseLabel: "Ch 1",
        baselineProgressPct: 0,
        contentAxis: null,
        chapterTicks: [],
        progressStore,
        settings: DEFAULT_SETTINGS,
        settingsActions: {} as never,
        readerRef: { current: null },
        onTocNavigate: () => false,
        onSearchNavigate: () => ({ status: "failed" }) as never,
        onCommitSeek: noop,
        onScrubPreviewChange: noop,
        mobileChrome: true,
        phoneChrome: true,
        readerToolsVisible: true,
        readerZenMode: false,
        onReaderZenModeChange: noop,
        isFullscreen: false,
        isSidebarOpen: false,
        onToggleSidebar: noop,
        dockedSidebarSide: null,
        dockedSidebarWidth: 0,
        searchOpen: false,
        menuOpen: false,
        mobileMoreOpen: false,
        setMobileMoreOpen: noop,
        footerControls: {
          returnControlVisible: false,
          historyBackPlace: null,
          historyForwardPlace: null,
          searchNavVisible: false,
          pageProgression: "ltr",
          readerTapRegions: {} as never,
          goHistoryBack: noop,
          goHistoryForward: noop,
          dismissReturnPrompt: noop,
          setReturnControlInteracting: noop,
          toggleSearchPanel: noop,
          toggleAppearancePanel: noop,
          handleOpenMobileMore: noop,
        } as never,
        platformPrefs: {
          batteryIndicatorEnabled: false,
          keepScreenOnWhileReading: false,
          volumeKeyTurn: false,
          volumeKeyReverse: false,
          hideReaderSystemStatusBar: false,
          returnPromptAutoHide: true,
          changeKeepScreenOnWhileReading: noop,
          changeHideReaderSystemStatusBar: noop,
          changeTapRegionPreferences: noop,
          changeVolumeKeyTurn: noop,
          changeVolumeKeyReverse: noop,
          changeBatteryIndicatorEnabled: noop,
          changeReturnPromptAutoHide: noop,
        } as never,
        readingSettingsOpen: false,
        bookContentPermissions: {} as never,
        setTxtEncodingRevision: noop,
        onShelfOpen: vi.fn() as never,
        showReaderNotice: noop,
        openPanel: noop,
        closePanel: noop,
        logOpen: false,
        logItems: [],
        diagText: null,
        setDiagText: noop,
        onRefreshLogDiagnostics: noop,
        warming: () => false,
        activeBookmarkPagesScreen: null,
        onRemoveBookmarks: noop,
        onAddBookmark: () => false,
        onHintBookmarks: noop,
        onCloseBookmarkPages: noop,
        readerOpeningVisible: false,
        readerOpeningTitle: "",
        readerOpeningCreator: undefined,
        readerLoadFeedback: null,
      };

      const renderFooter = (readerToolsVisible: boolean) =>
        dom.render(
          createElement(
            "div",
            null,
            createElement(SnapshotBlockerObserver),
            createElement(ReaderFooterAndPanelsHost, { ...baseFooterProps, readerToolsVisible }),
          ),
        );

      await renderFooter(true);
      expect(blocked).toBe(true);

      // Hide mobile tools: blocker stays active through the 140ms CSS exit transition.
      await renderFooter(false);
      expect(blocked).toBe(true);
      await dom.run(() => { vi.advanceTimersByTime(139); });
      expect(blocked).toBe(true);
      await dom.run(() => { vi.advanceTimersByTime(1); });
      expect(blocked).toBe(false);

      // Re-opening mid-exit cancels the exit timer and stays blocked.
      await renderFooter(true);
      expect(blocked).toBe(true);
      await renderFooter(false);
      await dom.run(() => { vi.advanceTimersByTime(80); });
      expect(blocked).toBe(true);
      await renderFooter(true);
      await dom.run(() => { vi.advanceTimersByTime(200); });
      expect(blocked).toBe(true);

      // Unmounting mid-exit releases the blocker cleanly.
      await renderFooter(false);
      await dom.run(() => { vi.advanceTimersByTime(50); });
      expect(blocked).toBe(true);
      await dom.render(createElement(SnapshotBlockerObserver));
      expect(blocked).toBe(false);
    } finally {
      await dom.dispose();
    }
  });

  it("captures and renders WebGL2 curl on fractional-DPR displays where getBoundingClientRect exceeds integer innerHeight/innerWidth", async () => {
    // Reproduces Samsung Galaxy Tab S9 (1600x2560 @ dpr=2.125): 2560/2.125 = 1204.7059 CSS px
    // while Chromium WebView truncates window.innerHeight to 1204.
    const f = fixture();
    const view = f.document.defaultView as { devicePixelRatio: number; innerWidth: number; innerHeight: number };
    view.devicePixelRatio = 2.125;
    view.innerWidth = 752;
    view.innerHeight = 1204;
    f.rect.left = 0;
    f.rect.top = 0;
    f.rect.width = 752.9412;
    f.rect.height = 1204.7059;
    f.document.documentElement.getBoundingClientRect = () => ({
      left: 0, top: 0, width: 752.9412, height: 1204.7059,
    } as DOMRect);

    await f.warm();
    expect(f.snapshotProvider).toHaveBeenCalledTimes(1);
    const [req] = f.snapshotProvider.mock.calls[0];
    expect(req.rect.viewportWidth).toBeCloseTo(752.9412, 3);
    expect(req.rect.viewportHeight).toBeCloseTo(1204.7059, 3);
    expect(req.rect.height).toBeCloseTo(1204.7059, 3);

    expect(f.session.turn(1, 1).kind).toBe("moving");
    await vi.advanceTimersByTimeAsync(16);
    expect(f.canvas()).not.toBeNull();
    expect(f.leaf()).toBeNull();
    f.session.dispose();
  });

  it("paces tap turns with the 460ms paper-curl S-curve and lush diagonal corner arc without breaking drag-release timing", async () => {
    const f = fixture();
    await f.warm();
    // 1. Touch tap via session.turn (default settlePlan): S-curve keeps corner peel calm at ~64ms (not >0.8).
    expect(f.session.turn(1, 1).kind).toBe("moving");

    await vi.advanceTimersByTimeAsync(64);
    const early = f.renderer.render.mock.calls.at(-1)![0];
    expect(early.progress).toBeGreaterThan(0.03);
    expect(early.progress).toBeLessThan(0.25);
    expect(early.normal.y).toBeGreaterThan(0);

    // Mid-turn (~208ms): unmistakable diagonal corner peel (>20deg tilt), plump roll radius (>0.11), active cone taper.
    await vi.advanceTimersByTimeAsync(144);
    const mid = f.renderer.render.mock.calls.at(-1)![0];
    expect(mid.progress).toBeGreaterThan(0.32);
    expect(mid.progress).toBeLessThan(0.75);
    expect(Math.atan2(mid.normal.y, Math.abs(mid.normal.x))).toBeGreaterThan(0.35);
    expect(mid.radius).toBeGreaterThan(0.11);
    expect(Math.abs(mid.cone)).toBeGreaterThan(0.15);

    await vi.advanceTimersByTimeAsync(320);
    expect(f.commit).toHaveBeenCalledExactlyOnceWith(2, { position: 1600 });
    expect(f.canvas()).toBeNull();

    // 2. Desktop tap (desktopSettlePlan = 280ms) is lifted to >= 500ms with the same paper-curl S-curve.
    await f.warm();
    const desktopDone = vi.fn();
    f.driver.animateTo(2400, desktopSettlePlan(800, 800), desktopDone);
    await vi.advanceTimersByTimeAsync(288);
    expect(desktopDone).not.toHaveBeenCalled();
    expect(f.canvas()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(240);
    expect(desktopDone).toHaveBeenCalledOnce();
    expect(f.canvas()).toBeNull();

    // 3. Drag-release from mid-page (|start - origin| > 0.5) honors the caller's momentum plan (e.g. 200ms).
    await f.warm();
    f.driver.write(2800);
    const dragDone = vi.fn();
    f.driver.animateTo(3200, { ...desktopSettlePlan(400, 800), durationMs: 200 }, dragDone);
    await vi.advanceTimersByTimeAsync(208);
    expect(dragDone).toHaveBeenCalledOnce();
    f.session.dispose();
  });

  it("ignores temporary flip/cover overlay DOM mutations in hasRelevantMutation and re-arms in 1 rAF on settled()", async () => {
    const f = fixture();
    await f.warm();
    expect(f.snapshotProvider).toHaveBeenCalledTimes(1);

    // Inject temporary fallback flip/cover overlay nodes inside the observed viewer subtree.
    const flipLayer = f.document.createElement("epub-flip-layer");
    flipLayer.setAttribute("data-reader-flip-layer", "1");
    const flipLeaf = f.document.createElement("epub-flip-leaf");
    flipLayer.appendChild(flipLeaf);
    f.viewer.appendChild(flipLayer);
    flipLeaf.style.setProperty("transform", "rotateY(-24deg)");
    flipLayer.remove();

    const coverLayer = f.document.createElement("epub-cover-layer");
    coverLayer.setAttribute("data-reader-cover-layer", "1");
    f.viewer.appendChild(coverLayer);
    coverLayer.remove();

    await vi.advanceTimersByTimeAsync(0);
    expect(f.gl.deleteTexture).not.toHaveBeenCalled();
    f.driver.write(1000);
    expect(f.canvas()).not.toBeNull();

    // settled() re-arms warmup in a single rAF (16ms) instead of waiting 2 rAFs (32ms).
    f.driver.settleTo(1600);
    await vi.advanceTimersByTimeAsync(16);
    expect(f.snapshotProvider).toHaveBeenCalledTimes(2);
    f.driver.dispose();
  });

  it.each([
    { direction: 1 as const, progression: "ltr" as const, expectedNormalX: 1 },
    { direction: -1 as const, progression: "ltr" as const, expectedNormalX: 1 },
    { direction: 1 as const, progression: "rtl" as const, expectedNormalX: -1 },
    { direction: -1 as const, progression: "rtl" as const, expectedNormalX: -1 },
  ])("drives ChapterSeam WebGL2 3D curl on direction=$direction progression=$progression with strict bookRtl un-curl, tap pacing, expedite, and clean release", async ({ direction, progression, expectedNormalX }) => {
    const f = fixture(1, false, progression);
    await f.warm();
    const sheet = f.driver.takeChapterSeamSheet();
    expect(sheet).not.toBeNull();

    const host = f.iframe.parentElement!;
    const neighbor = f.document.createElement("iframe");
    host.appendChild(neighbor);
    const onSettled = vi.fn();
    const seam = new ChapterSeam({
      direction,
      current: f.iframe,
      neighbor,
      width: 800,
      progression,
      touch: false,
      motion: "curl",
      curlSheet: sheet,
      onSettled,
      onFault: vi.fn(),
    });

    expect(seam.usesWebGLCurl).toBe(true);
    expect(f.canvas()).not.toBeNull();
    const earlier = direction === 1 ? f.iframe : neighbor;
    const later = direction === 1 ? neighbor : f.iframe;
    expect(earlier.style.visibility).toBe("hidden");
    expect(later.style.visibility).toBe("visible");
    expect(later.style.zIndex).toBe("1");

    // Drag tracks curlP = position / width (0 -> 0.4 forward, 1 -> 0.6 backward).
    const ticket = seam.beginDrag(direction)!;
    seam.drag(ticket, direction === 1 ? -320 : 320);
    const dragState = f.renderer.render.mock.calls.at(-1)![0];
    expect(dragState.progress).toBeCloseTo(direction === 1 ? 0.4 : 0.6);
    expect(Math.sign(dragState.normal.x)).toBe(expectedNormalX);

    // Return back to origin, then run a tap turn from rest and verify S-curve pacing + expedite.
    seam.drag(ticket, 0);
    seam.release(ticket, 0, null);
    expect(onSettled).toHaveBeenCalledWith(false);
    onSettled.mockClear();

    f.renderer.render.mockClear();
    expect(seam.turn(1, direction)).toBe("moving");
    await vi.advanceTimersByTimeAsync(64);
    const earlyTap = f.renderer.render.mock.calls.at(-1)![0];
    if (direction === 1) {
      expect(earlyTap.progress).toBeGreaterThan(0.03);
      expect(earlyTap.progress).toBeLessThan(0.25);
    } else {
      expect(earlyTap.progress).toBeGreaterThan(0.75);
      expect(earlyTap.progress).toBeLessThan(0.97);
    }
    expect(Math.sign(earlyTap.normal.x)).toBe(expectedNormalX);
    expect(earlyTap.normal.y).toBeGreaterThan(0);

    // A second turn in the same direction expedites landing cleanly in ~80ms.
    expect(seam.turn(2, direction)).toBe("beyond");
    await vi.advanceTimersByTimeAsync(16);
    expect(onSettled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(80);
    expect(onSettled).toHaveBeenCalledExactlyOnceWith(true);

    // Disposing restores both screens' visibility, removes canvas, and returns snapshot to CurlPageMotion.
    seam.dispose();
    expect(f.canvas()).toBeNull();
    expect(earlier.style.visibility).toBe("");
    expect(later.style.visibility).toBe("");
    // Returning to normal intra-chapter curl works again because driver was not disposed.
    f.driver.write(1000);
    expect(f.canvas()).not.toBeNull();
    f.driver.dispose();
  });

  it("handoffs a warm WebGL2 curl sheet through cold ChapterTurn even when outgoing CurlPageMotion disposes during chapter load", async () => {
    const f = fixture();
    await f.warm();
    const curlSheet = f.driver.takeChapterSeamSheet();
    expect(curlSheet).not.toBeNull();

    const reader = f.iframe.parentElement!;
    const f0 = f.iframe;
    const f1 = f.document.createElement("iframe");
    reader.appendChild(f1);
    for (const el of [f0, f1]) {
      Object.defineProperty(el, "clientWidth", { configurable: true, value: 800 });
    }

    let stageActiveFrame: "primary" | "secondary" = "primary";
    let activeFrame: "primary" | "secondary" = "primary";
    let activeIframe: HTMLIFrameElement = f0;
    const idleGate = new InteractionIdleGate();
    const book = { spine: [] } as unknown as Book;
    const turn = new ChapterTurn({
      container: reader,
      stage: {
        get activeFrame() { return stageActiveFrame; },
        currentPhase: { kind: "idle" },
        setTurnPhase: vi.fn(),
      } as never,
      axis: 1,
      progression: "ltr",
      touch: false,
      get activeFrame() { return activeFrame; },
      get activeIframe() { return activeIframe; },
      surfaceBackground: "#fff",
      isRetainedOutgoing: (iframe, index) => iframe === f0 && index === 0,
      gate: idleGate,
      holdKey: "turn",
      ribbons: vi.fn(),
    });

    turn.begin(
      { direction: 1, spineIndex: 1, book, explicitEpoch: 0, overlay: "curl", outgoingIframe: f0, outgoingSpineIndex: 0, curlSheet },
      null,
      false,
    );
    // Simulate setActiveFrameVisual disposing the departing paginator's CurlPageMotion while incoming chapter loads.
    f.driver.dispose();
    expect(f.renderer.dispose).not.toHaveBeenCalled();

    turn.bind(book, 1, 0, 1);
    activeFrame = "secondary";
    activeIframe = f1;
    turn.reveal(1, 1);
    stageActiveFrame = "secondary";
    turn.afterFrameReveal();

    expect(turn.overlayActive).toBe(true);
    expect(f.canvas()).not.toBeNull();
    expect(f0.style.visibility).toBe("hidden");
    expect(f.animate).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(208);
    const mid = f.renderer.render.mock.calls.at(-1)![0];
    expect(mid.progress).toBeGreaterThan(0.3);
    expect(mid.progress).toBeLessThan(0.8);
    expect(mid.normal.x).toBeGreaterThan(0);

    // Finish the 500ms curl reveal; deferred WebGL2 snapshot is now disposed cleanly.
    await vi.advanceTimersByTimeAsync(320);
    expect(turn.overlayActive).toBe(false);
    expect(f.canvas()).toBeNull();
    expect(f.renderer.dispose).toHaveBeenCalledOnce();
    idleGate.cancel();
  });

  it("mounts full-bleed onto .app[data-mobile-reader='true'] at z-index 30 covering the top safe-area band, while non-mobile and fixed-layout letterbox stay on iframe.parentElement", async () => {
    const f = fixture();
    const ctx2d = enableMock2dCanvas(f.document);
    const app = f.document.createElement("div");
    app.className = "app";
    app.setAttribute("data-mobile-reader", "true");
    const main = f.document.querySelector("main.reader")!;
    main.parentElement!.insertBefore(app, main);
    app.appendChild(main);

    const view = f.document.defaultView as { innerWidth: number; innerHeight: number; devicePixelRatio: number };
    view.innerWidth = 384;
    view.innerHeight = 832;
    f.rect.left = 0;
    f.rect.top = 34;
    f.rect.width = 384;
    f.rect.height = 798;

    await f.warm();
    expect(f.snapshotProvider).toHaveBeenCalledTimes(1);
    expect(f.snapshotProvider.mock.calls[0][0].rect).toEqual({
      left: 0,
      top: 0,
      width: 384,
      height: 832,
      viewportWidth: 384,
      viewportHeight: 832,
    });

    f.driver.write(1000);
    const canvas = f.canvas()!;
    expect(canvas).not.toBeNull();
    expect(canvas.parentElement).toBe(app);
    expect(canvas.style.position).toBe("fixed");
    expect(canvas.style.left).toBe("0px");
    expect(canvas.style.top).toBe("0px");
    expect(canvas.style.width).toBe("384px");
    expect(canvas.style.height).toBe("832px");
    expect(canvas.style.zIndex).toBe("30");

    // 2D fallback under full-bleed also clips at contentOffsetY = iframe.top (34px) on the 384x832 surface.
    f.driver.settleTo(800);
    ctx2d.rect.mockClear();
    f.driver.write(600);
    expect(f.canvas()?.parentElement).toBe(app);
    expect(ctx2d.rect).toHaveBeenCalledWith(0, 34, 384, 798);
    f.driver.settleTo(800);

    // Non-mobile (without data-mobile-reader="true") stays on iframe.parentElement at z-index 5.
    app.removeAttribute("data-mobile-reader");
    f.driver.invalidateSnapshot();
    await f.warm();
    f.driver.write(1000);
    expect(f.canvas()?.parentElement).toBe(main);
    expect(f.canvas()?.style.position).toBe("absolute");
    expect(f.canvas()?.style.zIndex).toBe("5");
    f.driver.settleTo(800);

    // Fixed-layout letterbox (narrower than viewport) stays on iframe.parentElement even when mobileReader is true.
    app.setAttribute("data-mobile-reader", "true");
    view.innerWidth = 900;
    view.innerHeight = 1300;
    f.rect.left = 150;
    f.rect.top = 24;
    f.rect.width = 600;
    f.rect.height = 900;
    f.driver.invalidateSnapshot();
    await f.warm();
    f.driver.write(1000);
    expect(f.canvas()?.parentElement).toBe(main);
    expect(f.canvas()?.style.position).toBe("absolute");
    expect(f.canvas()?.style.zIndex).toBe("5");
    f.driver.dispose();
  });

  it("zero-degrade 2D rasterizer curls rapid mid-settle Page N+1 and snapshotBlocked turns without falling back to hardcover flip", async () => {
    // 1. Rapid mid-settle interruption crossing into un-warmed Page 2 -> Page 3.
    const f = fixture();
    const ctx2d = enableMock2dCanvas(f.document);
    await f.warm();
    expect(f.session.turn(1, 1).kind).toBe("moving");
    // Advance deep into off-screen feather tail, interrupt, and push past Page 2 (1600) into Page 3 (2400).
    await vi.advanceTimersByTimeAsync(240);
    const held = f.driver.interrupt().sample.position;
    expect(held).toBeGreaterThan(800);
    expect(held).toBeLessThan(1600);
    ctx2d.fillRect.mockClear();
    f.driver.write(1760);
    expect(f.leaf()).toBeNull();
    expect(f.canvas()).not.toBeNull();
    expect(ctx2d.fillRect).toHaveBeenCalled();
    expect(f.preview).toHaveBeenLastCalledWith(2400);
    expect(f.renderer.render.mock.calls.at(-1)![0].progress).toBeCloseTo(0.2);
    f.driver.dispose();

    // 2. snapshotBlocked: true blocks native PixelCopy, yet turning still 3D-curls via DOM->Canvas 2D.
    const blocked = fixture(1, false, "ltr", { snapshotBlocked: true });
    const blockedCtx = enableMock2dCanvas(blocked.document);
    await blocked.warm();
    expect(blocked.snapshotProvider).not.toHaveBeenCalled();
    expect(blocked.session.turn(1, 1).kind).toBe("moving");
    expect(blocked.snapshotProvider).not.toHaveBeenCalled();
    expect(blockedCtx.fillRect).toHaveBeenCalled();
    expect(blocked.canvas()).not.toBeNull();
    expect(blocked.leaf()).toBeNull();
    await vi.advanceTimersByTimeAsync(520);
    expect(blocked.commit).toHaveBeenCalledExactlyOnceWith(2, { position: 1600 });
    blocked.session.dispose();
  });

  it("prevents left-side thumb micro-roll at Page 0 from latching fallback and paces short left-side drag-release with C1 corner bloom", async () => {
    const f = fixture();
    f.driver.settleTo(0);
    await f.warm();

    // 1. Thumb micro-roll backward at Page 0 (position < 0) must NOT latch fallback.active.
    f.driver.write(-0.5);
    f.driver.write(-4);
    expect(f.leaf()).toBeNull();
    expect(f.cover()).toBeNull();

    // Subsequent forward pull curls immediately via WebGL2 with zero hardcover fallback.
    f.driver.setPointerHint(0.5, 0.5);
    f.driver.write(144); // p_start = 0.18, leafFraction = 0.82
    expect(f.leaf()).toBeNull();
    expect(f.canvas()).not.toBeNull();
    const dragFrame = f.renderer.render.mock.calls.at(-1)![0];
    expect(dragFrame.progress).toBeCloseTo(0.18);

    // 2. Touch drag-release (curve: "bezier") lifts a fast flick (durationMs=301 < 328, raw y1=1,y2=1 dump)
    // to CURL_DRAG_MIN_MS * leafFraction (328ms) with CURL_DRAG_BEZIER and C1 pointer-to-arc blend.
    const touchPlan = settlePlan(800 - 144, 9.0, 800);
    expect(touchPlan.curve).toBe("bezier");
    expect(touchPlan.durationMs).toBeGreaterThanOrEqual(160);
    expect(touchPlan.durationMs).toBeLessThan(Math.round(CURL_DRAG_MIN_MS * 0.82));
    const done = vi.fn();
    f.renderer.render.mockClear();
    f.driver.animateTo(800, touchPlan, done);

    // Frame 0 (u = 0): exact continuity with horizontal mid-height drag pose.
    const releaseFrame0 = f.renderer.render.mock.calls[0][0];
    expect(releaseFrame0.progress).toBeCloseTo(dragFrame.progress, 4);
    expect(releaseFrame0.normal.y).toBeCloseTo(dragFrame.normal.y, 4);

    // Early/mid-release (~64ms, ~96ms, ~160ms): NOT dumped off-screen (>0.82) in 55ms, and blooms into diagonal corner peel.
    await vi.advanceTimersByTimeAsync(64);
    expect(done).not.toHaveBeenCalled();
    const earlyRelease = f.renderer.render.mock.calls.at(-1)![0];
    expect(earlyRelease.progress).toBeLessThan(0.75);

    await vi.advanceTimersByTimeAsync(32);
    expect(done).not.toHaveBeenCalled();
    expect(f.canvas()).not.toBeNull();
    const bloomPeak = f.renderer.render.mock.calls.at(-1)![0];
    expect(Math.abs(bloomPeak.normal.y)).toBeGreaterThan(Math.abs(releaseFrame0.normal.y) + 0.15);
    expect(Math.abs(bloomPeak.cone)).toBeGreaterThan(Math.abs(releaseFrame0.cone) + 0.05);

    await vi.advanceTimersByTimeAsync(64);
    expect(done).not.toHaveBeenCalled();
    expect(f.canvas()).not.toBeNull();
    const midRelease = f.renderer.render.mock.calls.at(-1)![0];
    expect(midRelease.progress).toBeGreaterThan(bloomPeak.progress);
    expect(midRelease.progress).toBeLessThan(0.98);
    expect(Math.abs(midRelease.normal.y)).toBeGreaterThan(Math.abs(releaseFrame0.normal.y) * 2);

    // Still animating past the raw 2D settlePlan duration (301ms) because duration is lifted to round(CURL_DRAG_MIN_MS * 0.82) = 328ms.
    await vi.advanceTimersByTimeAsync(152);
    expect(done).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(48);
    expect(done).toHaveBeenCalledOnce();
    expect(f.canvas()).toBeNull();

    // 3. Direct mathematical verification of releaseCurlAnchorAndDelta continuity and upper/lower targets.
    const aspect = 1.5;
    const atZeroFwd = releaseCurlAnchorAndDelta(0.2, aspect, { anchor: 0.5, current: 0.6 }, true, 0, 0.8);
    expect(atZeroFwd.anchor).toBeCloseTo(0.5);
    expect(atZeroFwd.dy).toBeCloseTo(0.1 * aspect);

    const atZeroBack = releaseCurlAnchorAndDelta(0.8, aspect, { anchor: 0.5, current: 0.6 }, false, 0, 0.8);
    expect(atZeroBack.anchor).toBeCloseTo(0.5);
    expect(atZeroBack.dy).toBeCloseTo(-0.1 * aspect);

    const lowerBloom = releaseCurlAnchorAndDelta(0.5, aspect, { anchor: 0.5, current: 0.5 }, true, 0.45, 1);
    const tapAtMid = tapCurlAnchorAndDelta(0.5, aspect);
    expect(lowerBloom.anchor).toBeCloseTo(0.86);
    expect(lowerBloom.dy).toBeCloseTo(tapAtMid.dy);

    const upperBloom = releaseCurlAnchorAndDelta(0.5, aspect, { anchor: 0.25, current: 0.25 }, true, 0.45, 1);
    expect(upperBloom.anchor).toBeCloseTo(0.14);
    expect(upperBloom.dy).toBeCloseTo(-tapAtMid.dy);
    f.driver.dispose();
  });

  it.each(["ltr", "rtl"] as const)("backward ChapterTurn resolves incoming curl sheet in startOverlayReveal and un-curls incoming over visible outgoing (%s)", async (progression) => {
    const f = fixture(1, false, progression);
    await f.warm();
    const incomingSheet = f.driver.takeChapterSeamSheet();
    expect(incomingSheet).not.toBeNull();

    const reader = f.iframe.parentElement!;
    const outgoing = f.document.createElement("iframe");
    const incoming = f.iframe;
    reader.appendChild(outgoing);
    for (const el of [outgoing, incoming]) {
      Object.defineProperty(el, "clientWidth", { configurable: true, value: 800 });
    }
    // Remove WAAPI animate on incoming to verify takeActiveCurlSheet resolves BEFORE the leaf.animate guard.
    (incoming as unknown as { animate?: unknown }).animate = undefined;

    let stageActiveFrame: "primary" | "secondary" = "primary";
    let activeFrame: "primary" | "secondary" = "primary";
    let activeIframe: HTMLIFrameElement = outgoing;
    const takeActiveCurlSheet = vi.fn(() => incomingSheet);
    const idleGate = new InteractionIdleGate();
    const book = { spine: [] } as unknown as Book;
    const turn = new ChapterTurn({
      container: reader,
      stage: {
        get activeFrame() { return stageActiveFrame; },
        currentPhase: { kind: "idle" },
        setTurnPhase: vi.fn(),
      } as never,
      axis: progression === "rtl" ? -1 : 1,
      progression,
      touch: false,
      get activeFrame() { return activeFrame; },
      get activeIframe() { return activeIframe; },
      surfaceBackground: "#fff",
      takeActiveCurlSheet,
      isRetainedOutgoing: (iframe, index) => iframe === outgoing && index === 1,
      gate: idleGate,
      holdKey: "turn",
      ribbons: vi.fn(),
    });

    // Backward cold begin passes curlSheet: null so outgoing stays intact while incoming loads atEnd.
    turn.begin(
      { direction: -1, spineIndex: 0, book, explicitEpoch: 0, overlay: "curl", outgoingIframe: outgoing, outgoingSpineIndex: 1, curlSheet: null },
      null,
      false,
    );
    expect(takeActiveCurlSheet).not.toHaveBeenCalled();

    turn.bind(book, 0, 0, 1);
    activeFrame = "secondary";
    activeIframe = incoming;
    turn.reveal(1, 0);
    stageActiveFrame = "secondary";
    outgoing.style.setProperty("visibility", "hidden", "important");
    outgoing.style.zIndex = "0";
    incoming.style.removeProperty("visibility");
    incoming.style.zIndex = "1";
    turn.afterFrameReveal();

    expect(takeActiveCurlSheet).toHaveBeenCalledOnce();
    expect(turn.overlayActive).toBe(true);
    expect(f.canvas()).not.toBeNull();
    // screens = [incoming (Earlier), outgoing (Later)]: incoming is hidden, outgoing stays visible underneath.
    expect(incoming.style.visibility).toBe("hidden");
    expect(outgoing.style.visibility).toBe("visible");
    expect(outgoing.style.zIndex).toBe("1");

    // Un-curls from 1 -> 0 with strict bookRtl normal.
    await vi.advanceTimersByTimeAsync(208);
    const mid = f.renderer.render.mock.calls.at(-1)![0];
    expect(mid.progress).toBeGreaterThan(0.2);
    expect(mid.progress).toBeLessThan(0.75);
    expect(Math.sign(mid.normal.x)).toBe(progression === "rtl" ? -1 : 1);

    await vi.advanceTimersByTimeAsync(320);
    expect(turn.overlayActive).toBe(false);
    expect(f.canvas()).toBeNull();
    expect(incoming.style.visibility).toBe("");
    expect(incoming.style.zIndex).toBe("1");
    expect(outgoing.style.visibility).toBe("hidden");
    expect(outgoing.style.zIndex).toBe("0");
    f.driver.dispose();
    idleGate.cancel();
  });

  it("lazily initializes pageMotion in takeChapterSeamSheet and wires neighbor getCurlSource into backward paged chapter seams", async () => {
    const f = fixture(1, false, "ltr");
    const ctx2d = enableMock2dCanvas(f.document);
    await f.warm();

    // 1. getCurlSource returns viewer/progression/offset when viewer is present, else null.
    expect(getCurlSource({ viewer: null, flowProgression: "ltr", readPagedScroll: () => 0 })).toBeNull();
    const neighborViewer = f.document.createElement("epub-viewer");
    f.document.body.appendChild(neighborViewer);
    const source = getCurlSource({ viewer: neighborViewer, flowProgression: "rtl", readPagedScroll: () => 1600 });
    expect(source).toEqual({ viewer: neighborViewer, progression: "rtl", offset: 1600 });

    // 2. takeChapterSeamSheet calls ensurePageMotion() even when host.pageMotion was not yet initialized.
    const ensurePageMotion = vi.fn(() => ({ driver: f.driver }) as never);
    const lazySheet = takeChapterSeamSheet({ pageMotion: null, ensurePageMotion }, source!);
    expect(ensurePageMotion).toHaveBeenCalledOnce();
    expect(lazySheet).not.toBeNull();
    expect(ctx2d.fillRect).toHaveBeenCalled();
    lazySheet!.release();

    // 3. Backward createPagedChapterSeamController passes neighborPaginator.getCurlSource() and reveals track before ChapterSeam.
    const reader = f.iframe.parentElement!;
    const neighborIframe = f.document.createElement("iframe");
    neighborIframe.style.setProperty("visibility", "hidden", "important");
    neighborIframe.style.zIndex = "0";
    reader.appendChild(neighborIframe);
    Object.defineProperty(f.iframe, "clientWidth", { configurable: true, value: 800 });

    const takeSpy = vi.fn((src?: unknown) => f.driver.takeChapterSeamSheet(src as never));
    const revealCalls: string[] = [];
    const seamRef: { current: SeamSessionEntry | null } = { current: null };
    const idleGate = new InteractionIdleGate();
    const activeSlot = {
      frame: "primary",
      iframe: f.iframe,
      paginator: {
        currentPage: 0,
        pageCount: 2,
        pageMotionIdle: true,
        pageMotionAvailable: true,
        pageProgression: "ltr" as const,
        takeChapterSeamSheet: takeSpy,
      },
      path: "1.xhtml",
      spineIndex: 1,
      state: { status: "ready", empty: false, pageCount: 2, currentPage: 0 },
      ready: true,
      generation: 1,
      renderSettings: {},
      restoreTicket: null,
    };
    const neighborSlot = {
      frame: "secondary",
      iframe: neighborIframe,
      paginator: {
        currentPage: 1,
        pageCount: 2,
        getCurlSource: () => source,
      },
      path: "0.xhtml",
      spineIndex: 0,
      state: { status: "ready", empty: false, pageCount: 2, currentPage: 1 },
      ready: true,
      generation: 1,
      renderSettings: {},
      restoreTicket: null,
    };
    const controller = createPagedChapterSeamController({
      idleGate,
      prewarmTaskKey: "prewarm",
      seamHoldKey: "seam",
      preloadSchedule: { direction: -1 } as never,
      chapterTrack: {
        beside: () => neighborSlot,
        unpark: vi.fn(),
        park: vi.fn(),
        prepare: () => ({ slots: [neighborSlot, activeSlot], origin: 1 }),
        reveal: (slots: Array<{ iframe: HTMLIFrameElement }>, current: { iframe: HTMLIFrameElement }) => {
          revealCalls.push("reveal");
          for (const s of slots) {
            if (s === current) continue;
            s.iframe.style.removeProperty("visibility");
            s.iframe.style.zIndex = "1";
          }
        },
        release: vi.fn(),
        chain: () => [],
      } as never,
      joinsRef: { current: null },
      seamRef,
      trackRevealRef: { current: [] },
      seamReplayRef: { current: null },
      activeSlotRef: { current: activeSlot as never },
      spareSlotsRef: { current: [neighborSlot as never] },
      paginatorRef: { current: activeSlot.paginator as never },
      spineIndexRef: { current: 1 },
      inputPausedRef: { current: false },
      preloadAllowedRef: { current: true },
      presentationStandbyRef: { current: false },
      latestRenderSettingsRef: { current: { seamlessChapterTurn: true } as never },
      cachedSurfaceBgRef: { current: "#fff" },
      motionInputIdRef: { current: 0 },
      onPageStateRef: { current: vi.fn() },
      onRequestChapterRef: { current: vi.fn() },
      refreshRibbonsRef: { current: vi.fn() },
      markRibbonMotion: vi.fn(),
      syncVisualPaintDegraded: vi.fn(),
      syncSnapshotBlocked: vi.fn(),
      isActiveSlot: () => true,
      resolvedTurnAnimation: () => "curl",
      backgroundHeld: () => false,
      approachingChapterEdge: () => true,
      getLeafSlot: () => undefined,
      getExternalSeam: () => undefined,
    });

    const seam = controller.startSeam(-1);
    expect(seam).not.toBeNull();
    expect(seam!.usesWebGLCurl).toBe(true);
    expect(takeSpy).toHaveBeenCalledExactlyOnceWith(source);
    expect(revealCalls).toEqual(["reveal"]);
    // Because reveal ran BEFORE new ChapterSeam, Earlier (neighbor) stays hidden and Later (active) stays visible!
    expect(neighborIframe.style.visibility).toBe("hidden");
    expect(f.iframe.style.visibility).toBe("visible");
    // On dispose (e.g. after promotion to neighbor), neighbor restores to visible ("") instead of pre-reveal "hidden"!
    controller.abortSeam();
    expect(neighborIframe.style.visibility).toBe("");
    f.driver.dispose();
    idleGate.cancel();
  });

  it("compensates for live .reader-turn-surface CSS translate return transition and drops a tainted scratchCanvas", () => {
    const f = fixture(1, true);
    enableMock2dCanvas(f.document);
    // Wrap iframe inside .reader > .reader-turn-surface whose --reader-swipe-offset was already
    // cleared by resetSwipeStyles(), while the 120ms CSS translate return transition is still at -6px.
    const reader = f.document.querySelector(".reader")!;
    const surface = f.document.createElement("div");
    surface.className = "reader-turn-surface";
    reader.append(surface);
    surface.append(f.iframe);
    const origGetCS = f.document.defaultView!.getComputedStyle;
    f.document.defaultView!.getComputedStyle = ((el: Element) => {
      const base = origGetCS(el);
      return el === surface ? ({ ...base, translate: "-6px 0px" } as CSSStyleDeclaration) : base;
    }) as typeof origGetCS;
    f.iframe.getBoundingClientRect = () => ({ left: -6, top: 30, width: 800, height: 1200, right: 794, bottom: 1230, x: -6, y: 30, toJSON: () => ({}) } as DOMRect);

    // 1. Even with box.left === -6 and --reader-swipe-offset === "", takeChapterSeamSheet succeeds!
    const leased = f.driver.takeChapterSeamSheet();
    expect(leased).not.toBeNull();
    leased?.release();

    // 2. If texImage2D fails once (e.g. SecurityError), scratchCanvas is discarded so a subsequent clean capture succeeds.
    f.gl.texImage2D.mockImplementationOnce(() => { throw new Error("SecurityError: tainted canvas"); });
    const failed = f.driver.takeChapterSeamSheet();
    expect(failed).toBeNull();
    const recovered = f.driver.takeChapterSeamSheet();
    expect(recovered).not.toBeNull();
    recovered?.release();
    f.driver.dispose();
  });
});
