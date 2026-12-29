import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CurlPageMotion, PageMotionSession, desktopSettlePlan } from "./index";
import type { CurlState } from "../../render/curlPoc/curlGeometry";

function fixture(columns = 1, deferred = false, progression: "ltr" | "rtl" = "ltr") {
  vi.useFakeTimers();
  const { document, window } = parseHTML('<html><head><style data-reader="theme"></style></head><body><main class="reader"><iframe></iframe></main><epub-viewer>正文</epub-viewer></body></html>');
  const iframe = document.querySelector("iframe")!;
  const viewer = document.querySelector<HTMLElement>("epub-viewer")!;
  const create = document.createElement.bind(document);
  const animate = vi.fn((_frames: Keyframe[], timing: KeyframeAnimationOptions) => {
    const finished = new Promise<void>(resolve => setTimeout(resolve, Number(timing.duration)));
    return { finished, cancel: vi.fn() };
  });
  document.createElement = ((name: string) => Object.assign(create(name), { animate })) as typeof document.createElement;
  const rect = { width: 800, height: 1200, left: 0, top: 30 };
  iframe.getBoundingClientRect = () => rect as DOMRect;
  vi.stubGlobal("MutationObserver", window.MutationObserver);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 16));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  Object.defineProperty(document, "defaultView", { value: {
    getComputedStyle: () => ({ backgroundColor: "#fff", transform: "none" }), devicePixelRatio: 2,
    addEventListener: vi.fn(),
  }});
  const renderer = {
    render: vi.fn((_state: CurlState) => {}), resize: vi.fn(), setPageTexture: vi.fn(),
    dispose: vi.fn(), getStats: vi.fn(),
  };
  const createRenderer = vi.fn((_canvas: HTMLCanvasElement) => renderer);
  const bitmap = { width: 894, height: 1341, close: vi.fn() } as unknown as ImageBitmap;
  let resolve!: (image: ImageBitmap) => void;
  const pending = new Promise<ImageBitmap>(r => { resolve = r; });
  const snapshotProvider = vi.fn(async () => deferred ? pending : bitmap);
  let position = 800, key = "chapter:layout";
  const preview = vi.fn((offset: number) => { position = offset; });
  const writeRest = vi.fn((offset: number) => { position = offset; });
  const offsets = [0, 800, 1600, 2400];
  const driver = new CurlPageMotion({
    viewer, iframe, columnsPerScreen: columns, step: 800, progression, offsets,
    read: () => position, preview, writeRest, onFault: e => { throw e; },
    layoutKey: () => key, snapshotProvider, createRenderer,
  });
  const commit = vi.fn();
  const session = new PageMotionSession(driver, offsets, 1, commit, () => { throw Error("mismatch"); });
  return {
    driver, session, preview, writeRest, renderer, snapshotProvider, bitmap, createRenderer, document, commit, animate, viewer,
    warm: () => vi.advanceTimersByTimeAsync(180), resolve: () => resolve(bitmap),
    canvas: () => document.querySelector("canvas"), leaf: () => document.querySelector<HTMLElement>("epub-flip-leaf"),
    cover: () => document.querySelector<HTMLElement>("epub-cover-layer"),
    event: (name: string) => new window.Event(name, { cancelable: true }),
    resize: () => { rect.width += 10; }, layout: () => { key += ":new"; },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("CurlPageMotion", () => {
  it("warms only after 180 idle ms, closes the bitmap, previews under one temporary canvas and commits once", async () => {
    const f = fixture();
    f.driver.setMotionContact(true);
    await f.warm();
    f.driver.setMotionContact(false);
    await vi.advanceTimersByTimeAsync(179);
    expect(f.snapshotProvider).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.renderer.resize).toHaveBeenCalledWith(800, 1200, 2, 1_200_000);
    expect(f.renderer.setPageTexture).toHaveBeenCalledWith(f.bitmap);
    expect(f.bitmap.close).toHaveBeenCalledOnce();
    expect(f.canvas()).toBeNull();
    expect(f.session.turn(1, 1).kind).toBe("moving");
    expect(f.preview).toHaveBeenCalledWith(1600);
    expect(f.canvas()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(32);
    expect(f.renderer.render.mock.calls.at(-1)![0].angle).toBeGreaterThan(0);
    f.driver.expediteLanding();
    await vi.advanceTimersByTimeAsync(16);
    expect(f.canvas()).toBeNull();
    expect(f.commit).toHaveBeenCalledExactlyOnceWith(2, { position: 1600 });
    await f.warm();
    expect(f.createRenderer).toHaveBeenCalledOnce();
    f.session.dispose();
    expect(f.renderer.dispose).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("starts Cover synchronously rather than waiting for a pending capture or upgrading an ongoing fallback", async () => {
    const f = fixture(1, true);
    await f.warm();
    f.driver.write(1000);
    expect(f.cover()?.style.transform).toBe("translate3d(-200px, 0, 0)");
    expect(f.leaf()).toBeNull();
    expect(f.preview).toHaveBeenCalledWith(1600);
    f.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.bitmap.close).toHaveBeenCalledOnce();
    expect(f.renderer.setPageTexture).not.toHaveBeenCalled();
    expect(f.canvas()).toBeNull();
    await f.warm();
    expect(f.snapshotProvider).toHaveBeenCalledOnce();
    f.driver.dispose();
    expect(f.cover()).toBeNull();
  });

  it("delegates spreads to the 180 degree spine flip without a capture", async () => {
    const f = fixture(2);
    await f.warm();
    f.driver.write(1200);
    expect(f.leaf()?.style.transform).toBe("rotateY(-90deg)");
    expect(f.document.querySelector("epub-flip-back")).not.toBeNull();
    expect(f.snapshotProvider).not.toHaveBeenCalled();
    f.driver.dispose();
  });

  it.each(["theme", "layout", "resize", "scroll", "outer-scroll", "selectionchange", "highlight", "photo", "paint", "body", "annotation"])("rejects stale sheets on %s", async cause => {
    const f = fixture();
    await f.warm();
    if (cause === "theme") f.document.querySelector("style")!.textContent = "body { color: red }";
    else if (cause === "layout") f.layout();
    else if (cause === "resize") f.resize();
    else if (cause === "scroll") f.viewer.dispatchEvent(f.event(cause));
    else if (cause === "outer-scroll") f.document.dispatchEvent(f.event("scroll"));
    else if (cause === "highlight") f.driver.invalidateSnapshot();
    else if (cause === "paint") f.document.querySelector("iframe")!.style.filter = "invert(1)";
    else if (cause === "body") f.document.body.setAttribute("class", "night");
    else if (cause === "annotation") f.viewer.textContent = "更新";
    else if (cause === "photo") f.document.body.insertAdjacentHTML("afterbegin", '<div class="theme-bg-layer is-reader" data-bg-kind="image"></div>');
    else f.document.dispatchEvent(f.event(cause));
    await vi.advanceTimersByTimeAsync(0);
    f.driver.write(1100);
    expect(f.canvas()).toBeNull();
    expect(f.cover()).not.toBeNull();
    f.driver.dispose();
  });

  it("recovers a lost context and keeps the held offset on the fallback", async () => {
    const f = fixture();
    await f.warm();
    f.driver.write(1050);
    const canvas = f.canvas()!;
    canvas.dispatchEvent(f.event("webglcontextlost"));
    expect(f.canvas()).toBeNull();
    expect(f.cover()).not.toBeNull();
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
    expect(f.cover()).not.toBeNull();
    f.driver.dispose();
  });

  it("does not capture a photo wallpaper and starts the ordinary Cover animation at 0 ms", async () => {
    const f = fixture();
    f.document.body.insertAdjacentHTML("afterbegin", '<div class="theme-bg-layer is-reader" data-bg-kind="image"></div>');
    await f.warm();
    f.session.turn(1, 1);
    expect(f.cover()).not.toBeNull();
    expect(f.animate).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.commit).toHaveBeenCalledExactlyOnceWith(2, { position: 1600 });
    expect(f.createRenderer).not.toHaveBeenCalled();
    expect(f.snapshotProvider).not.toHaveBeenCalled();
    f.driver.dispose();
  });

  it("keeps the live preview scroll but transfers on an actual paint change during an RTL drag", async () => {
    const f = fixture(1, false, "rtl");
    await f.warm();
    f.driver.write(1100);
    f.viewer.dispatchEvent(f.event("scroll"));
    expect(f.renderer.render.mock.calls.at(-1)![0].normal.x).toBeLessThan(0);
    expect(f.canvas()).not.toBeNull();
    f.driver.invalidateSnapshot();
    expect(f.cover()?.style.transform).toBe("translate3d(300px, 0, 0)");
    expect(f.driver.read().position).toBe(1100);
    await f.warm();
    expect(f.snapshotProvider).toHaveBeenCalledOnce();
    f.driver.dispose();
  });

  it.each(["context loss", "draw error"])("finishes once on Cover after %s during a settlement", async cause => {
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
    expect(f.cover()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.commit).toHaveBeenCalledExactlyOnceWith(2, { position: 1600 });
    expect(f.cover()).toBeNull();
    f.driver.dispose();
  });

  it("does not capture the second page during a rapid two-step turn", async () => {
    const f = fixture();
    await f.warm();
    f.session.turn(1, 1);
    await vi.advanceTimersByTimeAsync(32);
    f.session.turn(2, 1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.animate).toHaveBeenCalledOnce();
    expect(f.commit).toHaveBeenCalledExactlyOnceWith(3, { position: 2400 });
    expect(f.snapshotProvider).toHaveBeenCalledTimes(2);
    f.driver.dispose();
  });

  it.each(["oversized", "upload", "rejected", "WebGL unavailable"])("rejects a bad warmup (%s) and never waits on input", async failure => {
    const f = fixture();
    if (failure === "oversized") Object.assign(f.bitmap, { width: 1200, height: 1200 });
    if (failure === "upload") f.renderer.setPageTexture.mockImplementation(() => { throw Error(); });
    if (failure === "rejected") f.snapshotProvider.mockRejectedValueOnce(Error());
    if (failure === "WebGL unavailable") f.createRenderer.mockImplementation(() => { throw Error(); });
    await f.warm();
    f.driver.write(1000);
    expect(f.canvas()).toBeNull();
    expect(f.cover()).not.toBeNull();
    if (failure === "oversized" || failure === "upload") expect(f.bitmap.close).toHaveBeenCalledOnce();
    f.driver.dispose();
  });

  it("holds a mid-settle frame, tracks both corners, reverses over the origin and cancels old callbacks", async () => {
    const f = fixture();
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
    expect(f.preview).toHaveBeenLastCalledWith(0);
    f.driver.dispose();
    expect(f.writeRest).toHaveBeenLastCalledWith(800);
    expect(f.canvas()).toBeNull();
    expect(stale).not.toHaveBeenCalled();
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
});
