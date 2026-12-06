import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { DEFAULT_SETTINGS } from "./settings";

const { sanitizeMock } = vi.hoisted(() => ({ sanitizeMock: vi.fn() }));

vi.mock("./sanitize", () => ({
  VIEWER_ID: "epub-viewer",
  sanitizeChapter: sanitizeMock,
}));

import { ChapterPaginator } from "./paginator";
import {
  DEFAULT_IDLE_COOLDOWN_MS,
  InteractionIdleGate,
} from "../features/reader-runtime/interactionIdleGate";

function fakeStyle(): CSSStyleDeclaration {
  const values = new Map<string, string>();
  const priorities = new Map<string, string>();
  return {
    getPropertyValue: (name: string) => values.get(name) ?? "",
    getPropertyPriority: (name: string) => priorities.get(name) ?? "",
    setProperty: (name: string, value: string, priority = "") => {
      values.set(name, value);
      priorities.set(name, priority);
    },
    removeProperty: (name: string) => {
      values.delete(name);
      priorities.delete(name);
      return "";
    },
  } as unknown as CSSStyleDeclaration;
}

function fakeIframe(): HTMLIFrameElement {
  const listeners = new Map<string, EventListener>();
  return {
    style: fakeStyle(),
    src: "about:blank",
    clientWidth: 800,
    clientHeight: 600,
    addEventListener(name: string, listener: EventListener) {
      listeners.set(name, listener);
    },
    removeEventListener(name: string, listener: EventListener) {
      if (listeners.get(name) === listener) listeners.delete(name);
    },
    contentDocument: null,
    listeners,
  } as unknown as HTMLIFrameElement;
}

function fireLoad(iframe: HTMLIFrameElement, doc: unknown): void {
  (iframe as unknown as { contentDocument: unknown }).contentDocument = doc;
  (iframe as unknown as { listeners: Map<string, EventListener> }).listeners.get("load")?.(new Event("load"));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("ChapterPaginator CSS Blob URL lifecycle", () => {
  let nextUrl = 0;
  let create: { mockRestore(): void };
  let revoke: { mockRestore(): void };

  beforeEach(() => {
    vi.stubGlobal("window", { clearTimeout: (id: number) => clearTimeout(id) });
    nextUrl = 0;
    create = vi.spyOn(URL, "createObjectURL").mockImplementation(
      () => `blob:test/${++nextUrl}`
    );
    revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    sanitizeMock.mockReset();
    sanitizeMock.mockImplementation(async (_html: string, opts: { makeUrl?: (text: string, mediaType: string) => string }) => {
      opts.makeUrl?.("rewritten css", "text/css");
      return { html: "<html><body><epub-viewer id='epub-viewer'/></body></html>", issues: [], unresolvedResources: [], downgraded: false };
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    create.mockRestore();
    revoke.mockRestore();
  });

  function makePaginator(serverOverrides: Record<string, unknown> = {}) {
    const server = {
      textFor: () => "<html><body>chapter</body></html>",
      revokeAll: vi.fn(),
      ...serverOverrides,
    };
    const iframe = fakeIframe();
    const onState = vi.fn();
    const paginator = new ChapterPaginator({
      iframe: iframe,
      server: server as never,
      settings: DEFAULT_SETTINGS,
      strictXml: true,
      onState,
    });
    return { paginator, server, iframe, onState };
  }

  it("成功换章和 dispose 分别撤销当前/上一章 CSS URL，且不调用 ResourceServer revokeAll", async () => {
    const { paginator, server } = makePaginator();
    await paginator.load("chapter-a.xhtml");
    expect(revoke).not.toHaveBeenCalledWith("blob:test/1");

    await paginator.load("chapter-b.xhtml");
    expect(revoke).toHaveBeenCalledWith("blob:test/1");
    expect(revoke).toHaveBeenCalledWith("blob:test/2");
    expect(server.revokeAll).not.toHaveBeenCalled();

    paginator.dispose();
    expect(revoke).toHaveBeenCalledWith("blob:test/3");
    expect(revoke).toHaveBeenCalledWith("blob:test/4");
    expect(revoke).toHaveBeenCalledTimes(4);
    expect(server.revokeAll).not.toHaveBeenCalled();
  });

  it.each(["replace", "dispose"])("does not restore composited styles or touch scrollLeft on a dying viewer (%s)", async (action) => {
    const { paginator, iframe } = makePaginator();
    await paginator.load("old.xhtml");
    const style = fakeStyle();
    const read = vi.fn(() => 1200);
    const write = vi.fn();
    const viewer = Object.defineProperty({ style, querySelector: () => null }, "scrollLeft", { get: read, set: write });
    const internals = Object.assign(paginator, {
      viewer,
      contentDoc: { defaultView: { matchMedia: () => ({ matches: true }) }, removeEventListener: vi.fn() },
      pagedSwipe: {},
    }) as unknown as { applyCompositedPagedScroll(preserveOffset: boolean): void };
    internals.applyCompositedPagedScroll(false);
    const setStyle = vi.spyOn(style, "setProperty");
    const removeStyle = vi.spyOn(style, "removeProperty");

    if (action === "replace") {
      const loading = paginator.load("new.xhtml");
      expect(iframe.src).toBe("about:blank");
      await loading;
    } else {
      paginator.dispose();
      expect(iframe.src).toBe("about:blank");
    }

    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(setStyle).not.toHaveBeenCalled();
    expect(removeStyle).not.toHaveBeenCalled();
    if (action === "replace") paginator.dispose();
  });

  it("sanitize 抛错时撤销已创建的局部 CSS URL，不留下 HTML URL", async () => {
    sanitizeMock.mockImplementationOnce(async (_html: string, opts: { makeUrl?: (text: string, mediaType: string) => string }) => {
      opts.makeUrl?.("failed css", "text/css");
      throw new Error("sanitize failed");
    });
    const { paginator, iframe } = makePaginator();
    await paginator.load("failed.xhtml");
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith("blob:test/1");
    expect(iframe.style.getPropertyValue("visibility")).toBe("");
    paginator.dispose();
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  it("旧任务过期时不 release 新 load 的 VisibilityGate 代次", async () => {
    const first = deferred<{ html: string; issues: string[]; unresolvedResources: string[]; downgraded: boolean }>();
    sanitizeMock.mockImplementationOnce(async (_html: string, opts: { makeUrl?: (text: string, mediaType: string) => string }) => {
      opts.makeUrl?.("stale css", "text/css");
      return first.promise;
    });
    const { paginator, iframe } = makePaginator();
    const staleLoad = paginator.load("stale.xhtml");
    await Promise.resolve();
    await paginator.load("current.xhtml");
    first.resolve({ html: "<html/>", issues: [], unresolvedResources: [], downgraded: false });
    await staleLoad;
    expect(iframe.style.getPropertyValue("visibility")).toBe("hidden");
    paginator.dispose();
  });

  it("过期 acquireChapter 取得的 holder 由原 server 释放", async () => {
    const gate = deferred<number>();
    const acquireChapter = vi.fn()
      .mockImplementationOnce(() => gate.promise)
      .mockImplementation(() => Promise.resolve(2));
    const releaseHolder = vi.fn();
    const { paginator } = makePaginator({ acquireChapter, releaseHolder });

    const staleLoad = paginator.load("stale.xhtml");
    expect(acquireChapter).toHaveBeenCalledWith("stale.xhtml");
    await paginator.load("current.xhtml");
    gate.resolve(1);
    await staleLoad;
    expect(releaseHolder).toHaveBeenCalledWith(1);
    paginator.dispose();
  });

  it("about:blank 的迟到 load 不当作新章节：重新请求一次 Blob，再次迟到才报错", async () => {
    const { paginator, iframe, onState } = makePaginator();
    await paginator.load("chapter-a.xhtml");
    const blob = iframe.src;
    expect(blob).toBe("blob:test/2");
    const assigned: string[] = [];
    let current = blob;
    Object.defineProperty(iframe, "src", {
      configurable: true,
      get: () => current,
      set: (value: string) => { assigned.push(value); current = value; },
    });
    const blank = {
      URL: "about:blank", getElementById: () => null, querySelectorAll: () => [],
      addEventListener: () => {}, removeEventListener: () => {},
    };

    fireLoad(iframe, blank);
    expect(assigned).toEqual([blob]);
    expect(onState).not.toHaveBeenCalledWith(expect.objectContaining({ status: "error" }));

    fireLoad(iframe, blank);
    expect(assigned).toEqual([blob]);
    expect(onState).toHaveBeenCalledWith(expect.objectContaining({ status: "error", message: "章节缺少阅读器容器" }));
    paginator.dispose();
  });

  it("重复迟到的旧章节即使有阅读器容器，也不能提交成新章节", async () => {
    const { paginator, iframe, onState } = makePaginator();
    await paginator.load("chapter-a.xhtml");
    const oldViewerLookup = vi.fn(() => ({}));
    const oldDoc = { URL: "blob:test/old-chapter", getElementById: oldViewerLookup };

    fireLoad(iframe, oldDoc);
    fireLoad(iframe, oldDoc);

    expect(oldViewerLookup).not.toHaveBeenCalled();
    expect(onState).toHaveBeenCalledWith(expect.objectContaining({ status: "error" }));
    expect(onState).not.toHaveBeenCalledWith(expect.objectContaining({ status: "measuring" }));
    paginator.dispose();
  });

  it("loadSeq 过期时撤销旧任务的局部 CSS URL，并保留新章 URL 到 dispose", async () => {
    const first = deferred<{ html: string; issues: string[]; unresolvedResources: string[]; downgraded: boolean }>();
    sanitizeMock.mockImplementationOnce(async (_html: string, opts: { makeUrl?: (text: string, mediaType: string) => string }) => {
      opts.makeUrl?.("stale css", "text/css");
      return first.promise;
    });
    const { paginator } = makePaginator();
    const staleLoad = paginator.load("stale.xhtml");
    await Promise.resolve();
    await paginator.load("current.xhtml");
    expect(revoke).toHaveBeenCalledWith("blob:test/1");
    first.resolve({ html: "<html/>", issues: [], unresolvedResources: [], downgraded: false });
    await staleLoad;
    // current chapter created CSS URL #2 and HTML URL #3; stale completion
    // cannot revoke or replace them.
    expect(revoke).not.toHaveBeenCalledWith("blob:test/2");
    paginator.dispose();
    expect(revoke).toHaveBeenCalledWith("blob:test/2");
    expect(revoke).toHaveBeenCalledWith("blob:test/3");
  });

  it("P0-02: 后台邻章 acquireChapter 返回时若正处动画，挂起 sanitize 与 iframe.src 直到落定并冷却，且不重复加载", async () => {
    vi.useFakeTimers();
    try {
      const gate = new InteractionIdleGate();
      const acquireGate = deferred<number>();
      const acquireChapter = vi.fn(() => acquireGate.promise);
      const releaseHolder = vi.fn();
      const iframe = fakeIframe();
      const onState = vi.fn();
      const server = {
        textFor: () => "<html/>",
        urlFor: () => undefined,
        acquireChapter,
        releaseHolder,
        acquireStylesheet: () => undefined,
        resourceMediaType: () => undefined,
        readTextFor: async () => "",
      };
      const paginator = new ChapterPaginator({
        iframe,
        server: server as unknown as ConstructorParameters<typeof ChapterPaginator>[0]["server"],
        settings: DEFAULT_SETTINGS,
        strictXml: false,
        onState,
        backgroundIdleGate: gate,
      });

      const loadPromise = paginator.load("neighbor.xhtml");
      await Promise.resolve();
      await Promise.resolve();
      expect(acquireChapter).toHaveBeenCalledTimes(1);

      // 资源异步返回前，用户开始翻页动画。
      gate.beginHold("turn-anim");
      acquireGate.resolve(42);
      await Promise.resolve();
      await Promise.resolve();
      vi.advanceTimersByTime(500);
      await Promise.resolve();

      // 动画期间不得执行同步 HTML 清洗或提交隐藏 iframe.src。
      expect(sanitizeMock).not.toHaveBeenCalled();
      expect(iframe.src).toBe("about:blank");

      // 动画落定但仍在 120ms 冷却期内：仍挂起。
      gate.endHold("turn-anim");
      vi.advanceTimersByTime(DEFAULT_IDLE_COOLDOWN_MS - 1);
      await Promise.resolve();
      expect(sanitizeMock).not.toHaveBeenCalled();
      expect(iframe.src).toBe("about:blank");

      // 冷却结束后在同一槽上继续完成，不触发二次 acquireChapter。
      vi.advanceTimersByTime(1);
      await loadPromise;
      expect(acquireChapter).toHaveBeenCalledTimes(1);
      expect(sanitizeMock).toHaveBeenCalledTimes(1);
      expect(iframe.src).toBe("blob:test/2");

      // 若 iframe load 触发时动画再次启动，测量阶段同样挂起，落定冷却后进入 measuring。
      gate.beginHold("turn-anim-2");
      const doc = { URL: iframe.src, querySelectorAll: () => [], getElementById: () => null, removeEventListener: () => {} };
      fireLoad(iframe, doc);
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      expect(onState).not.toHaveBeenCalledWith(expect.objectContaining({ status: "error" }));
      expect(onState).not.toHaveBeenCalledWith(expect.objectContaining({ status: "measuring" }));

      gate.endHold("turn-anim-2");
      vi.advanceTimersByTime(DEFAULT_IDLE_COOLDOWN_MS);
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      expect(onState).toHaveBeenCalledWith(expect.objectContaining({ status: "error", message: "章节缺少阅读器容器" }));

      paginator.dispose();
      gate.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("wakes only the directional paginator under continuous wheel, and demotes it without unlocking later DOM stages", async () => {
    vi.useFakeTimers();
    const gate = new InteractionIdleGate();
    const pulse = setInterval(() => gate.noteInput(), 16);
    const iframe = fakeIframe();
    const acquire = deferred<number>();
    const server = {
      textFor: () => "<html/>", urlFor: () => undefined, acquireChapter: vi.fn(() => acquire.promise),
      releaseHolder: vi.fn(), acquireStylesheet: () => undefined, resourceMediaType: () => undefined, readTextFor: async () => "",
    };
    const paginator = new ChapterPaginator({ iframe, settings: DEFAULT_SETTINGS, strictXml: false, onState: vi.fn(),
      server: server as unknown as ConstructorParameters<typeof ChapterPaginator>[0]["server"], backgroundIdleGate: gate });
    try {
      gate.noteInput();
      const load = paginator.load("exit.xhtml");
      await vi.advanceTimersByTimeAsync(160);
      expect(server.acquireChapter).not.toHaveBeenCalled();
      gate.beginHold("pointer");
      paginator.setBackgroundHandoff(true);
      await vi.advanceTimersByTimeAsync(32);
      expect(server.acquireChapter).not.toHaveBeenCalled();
      gate.endHold("pointer");
      await vi.advanceTimersByTimeAsync(16);
      expect(server.acquireChapter).toHaveBeenCalledTimes(1);
      paginator.setBackgroundHandoff(false);
      acquire.resolve(1);
      await vi.advanceTimersByTimeAsync(160);
      expect(sanitizeMock).not.toHaveBeenCalled();
      expect(iframe.src).toBe("about:blank");
      paginator.setBackgroundHandoff(true);
      await load;
      expect(sanitizeMock).toHaveBeenCalledTimes(1);
      expect(iframe.src).not.toBe("about:blank");
    } finally {
      clearInterval(pulse);
      paginator.dispose();
      gate.dispose();
      vi.useRealTimers();
    }
  });

  it("P0-02: 隐藏预备层或已挂起邻章升格为前台（setBackgroundIdleGate(null)）时零等待立刻放行", async () => {
    vi.useFakeTimers();
    try {
      const gate = new InteractionIdleGate();
      const sanitizeGate = deferred<{ html: string; issues: string[]; unresolvedResources: string[]; downgraded: boolean }>();
      sanitizeMock.mockImplementationOnce(() => sanitizeGate.promise);
      const iframe = fakeIframe();
      const server = {
        textFor: () => "<html/>",
        urlFor: () => undefined,
        acquireChapter: vi.fn(async () => 7),
        releaseHolder: vi.fn(),
        acquireStylesheet: () => undefined,
        resourceMediaType: () => undefined,
        readTextFor: async () => "",
      };
      const paginator = new ChapterPaginator({
        iframe,
        server: server as unknown as ConstructorParameters<typeof ChapterPaginator>[0]["server"],
        settings: DEFAULT_SETTINGS,
        strictXml: false,
        onState: vi.fn(),
        backgroundIdleGate: gate,
      });

      // 场景 1：动画期挂载的 standby 层，在 load() 开始阶段即挂起，不抢先触发 acquireChapter。
      gate.beginHold("layer-seam");
      const standbyLoad = paginator.load("standby.xhtml");
      await Promise.resolve();
      await Promise.resolve();
      expect(server.acquireChapter).not.toHaveBeenCalled();

      // 放行进入 sanitize，但再次遇到动画导致 iframe.src 提交阶段挂起。
      gate.endHold("layer-seam");
      vi.advanceTimersByTime(DEFAULT_IDLE_COOLDOWN_MS);
      for (let i = 0; i < 8; i += 1) await Promise.resolve();
      expect(server.acquireChapter).toHaveBeenCalledTimes(1);
      expect(sanitizeMock).toHaveBeenCalledTimes(1);

      gate.beginHold("turn-anim");
      sanitizeGate.resolve({ html: "<html><body/></html>", issues: [], unresolvedResources: [], downgraded: false });
      await Promise.resolve();
      await Promise.resolve();
      expect(iframe.src).toBe("about:blank");

      // 用户显式切到该章：升格前台立即唤醒，不等待动画或 120ms 冷却。
      paginator.setBackgroundIdleGate(null);
      await standbyLoad;
      expect(iframe.src).toBe("blob:test/1");

      paginator.dispose();
      gate.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
