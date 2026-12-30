import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChapterPaginator } from "./paginator";
import { MotionWindowIdleLease } from "./motionWindowIdleLease";
import { PageMotionSession } from "./pageMotion";
import { TransformPageMotion } from "./transformPageMotion";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function leaseFixture(idleMs: number | null = 900) {
  let idle = true;
  const exit = vi.fn();
  const callbacks: Array<() => void> = [];
  const lease = new MotionWindowIdleLease({
    after: (ms, callback) => { callbacks.push(callback); return setTimeout(callback, ms); },
    cancel: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
  }, { canExitIdleWindow: () => idle, exitIdleWindow: exit }, idleMs);
  return { lease, exit, callbacks, moving: () => { idle = false; }, idle: () => { idle = true; } };
}

describe("motion window idle lease", () => {
  it("前台有限窗口没有阅读超时或轮询，接触与连续落定均由 owner 回收", () => {
    const f = leaseFixture(null);
    f.lease.settled(); f.lease.beginContact(); f.lease.endContact();
    f.lease.moving(); f.lease.settled();
    vi.advanceTimersByTime(60000);
    expect(f.exit).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(f.callbacks).toHaveLength(0);
    f.lease.dispose();
  });
  it("连续落定延后退出；旧定时回调不能拆掉新窗口", () => {
    const f = leaseFixture();
    f.lease.settled();
    vi.advanceTimersByTime(600);
    f.lease.moving(); f.moving();
    f.callbacks[0]();
    expect(f.exit).not.toHaveBeenCalled();
    f.idle(); f.lease.settled();
    vi.advanceTimersByTime(899);
    expect(f.exit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(f.exit).toHaveBeenCalledTimes(1);
  });
  it("手指停留超过租期也不退出；取消/抬手后正常回收", () => {
    const f = leaseFixture();
    f.lease.settled(); f.lease.beginContact();
    vi.advanceTimersByTime(2000);
    expect(f.exit).not.toHaveBeenCalled();
    f.lease.endContact();
    vi.advanceTimersByTime(900);
    expect(f.exit).toHaveBeenCalledTimes(1);
  });
  it("运动中或销毁后不退出；没有周期轮询", () => {
    const f = leaseFixture();
    f.moving(); f.lease.settled();
    expect(vi.getTimerCount()).toBe(0);
    f.idle(); f.lease.settled(); f.lease.dispose();
    f.callbacks[0](); vi.advanceTimersByTime(3000);
    expect(f.exit).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

// Invoke the real paginator wiring without building an unrelated resource server.
type Pager = Record<string, any>;
function pagerFixture() {
  const p = Object.create(ChapterPaginator.prototype) as Pager;
  const el = { textContent: "current page text", getBoundingClientRect: () => ({ left: 0, width: 100 }) };
  const text = { nodeType: 3, parentElement: el };
  const caret = vi.fn(() => ({ offsetNode: text, offset: 0 }));
  const viewer = {
    clientWidth: 500, clientHeight: 100, clientLeft: 0, scrollLeft: 200,
    getBoundingClientRect: () => ({ left: -200, top: 0 }),
    ownerDocument: { defaultView: { getComputedStyle: () => ({ paddingLeft: "0" }) } },
  };
  const driver = { active: true, read: () => ({ position: 400 }), holdSettledAt: vi.fn(), settleTo: vi.fn() };
  const lease = leaseFixture().lease;
  Object.assign(p, {
    viewer, contentDoc: { documentElement: { clientWidth: 100 }, caretPositionFromPoint: caret },
    textIndex: { offsetForNode: () => 400, elementIndex: () => 4, snippetAt: () => "current page text", totalChars: 900, mediaUnits: 0 },
    pageMotion: { driver, session: { state: { kind: "idle" }, offsetOf: (page: number) => page * 100 }, lease },
    settings: { readingMode: "paginated" }, disposed: false, metrics: { currentPage: 4 },
    lastState: { status: "ready", currentPage: 4, pageCount: 10, empty: false },
    effectiveColumns: 1, leadingColumns: 0, pageWidth: 100, step: 100, geometry: { columns: 1, columnWidth: 100 },
    _currentPath: "Text/ch.xhtml", pageMotionPendingChapter: null,
    readVisualPosition: () => ({ page: 4, left: 400, snapLeft: 400, aligned: true }),
    readyState: (empty: boolean, page = p.metrics.currentPage) => ({ status: "ready", currentPage: page, pageCount: 10, empty }),
    emit: vi.fn(), scheduleAnchorSample: vi.fn(), cancelPendingAnchorSample: vi.fn(),
  });
  return { p, driver, caret };
}

describe("paginator retained motion window", () => {
  it.each(["ltr", "rtl"])("JS fallback moves the %s joined half with every preview, not just setPage", flowProgression => {
    const { p } = pagerFixture();
    const style = { setProperty: vi.fn() };
    Object.assign(p, {
      pageMotion: null, flowProgression, nativeSnapOffsets: () => [0, 500],
      footnoteOpen: () => false, disarmNativeSnap: vi.fn(), writePagedScroll: vi.fn(),
    });
    p.setMotionCompanions([{ page: 1, element: { style } }]);
    for (const position of [120, 480, 340, 500]) {
      p.previewPagedScroll(position);
      expect(p.writePagedScroll).toHaveBeenLastCalledWith(position);
      const dx = (500 - position) * (flowProgression === "rtl" ? -1 : 1);
      expect(style.setProperty).toHaveBeenLastCalledWith("transform", `translate3d(${dx}px, 0, 0)`);
    }
  });

  it("书签回翻：页边坐标不包含 iframe 滑入滑出时的屏幕位移", () => {
    const p = Object.create(ChapterPaginator.prototype) as Pager;
    let shift = -62;
    const frameRect = vi.fn(() => ({ left: 80 + shift, top: 40 }));
    Object.assign(p, {
      contentDoc: { documentElement: { clientWidth: 390 }, defaultView: { frameElement: { getBoundingClientRect: frameRect } } },
      viewer: { clientWidth: 390 }, fixedLayout: false,
      lastState: { status: "ready" }, settings: { fontSizePx: 18 },
      visualSpreadOrigin: () => ({
        contentLeft: 20, rtl: false, present: [true, false],
        geometry: { columns: 1, columnWidth: 350, columnStep: 390 },
      }),
    });
    for (shift of [-62, 62, 0]) {
      expect(p.bookmarkPageFrames()).toEqual({ top: 0, columns: 1, frames: [{ lane: 0, side: "right", outerX: 390 }] });
    }
    expect(frameRect).not.toHaveBeenCalled();
  });

  it("shortens the last moving page only for a reserved seamless chapter handoff", () => {
    const { p } = pagerFixture();
    const expediteLanding = vi.fn();
    p.ensurePageMotion = () => p.pageMotion;
    p.pageMotion.driver.expediteLanding = expediteLanding;
    p.pageMotion.session.turn = () => ({ kind: "boundary", settled: false });
    p.settings.preloadNextChapter = true;
    expect(p.motionTurn(1, 1, true)).toBe("reserved");
    expect(expediteLanding).not.toHaveBeenCalled();
    p.settings.seamlessChapterTurn = true;
    expect(p.motionTurn(1, 2, false)).toBe("book-edge");
    expect(expediteLanding).not.toHaveBeenCalled();
    expect(p.motionTurn(1, 3, true)).toBe("reserved");
    expect(expediteLanding).toHaveBeenCalledOnce();
    expect(p.pageMotionPendingChapter).toBe(1);
  });

  it("a synchronous driver fault hands the same turn back to the fallback without a stale live page", () => {
    const p = Object.create(ChapterPaginator.prototype) as Pager;
    p.pageMotionStarted = vi.fn();
    const motion = { session: { turn: () => {
      p.pageMotion = null;
      return { kind: "moving", targetPage: 6 };
    } } };
    p.pageMotion = motion;
    p.ensurePageMotion = () => motion;
    expect(p.motionTurn(1, 1, false)).toBe("unavailable");
    expect(p.pageMotionStarted).not.toHaveBeenCalled();
  });
  it("desktop uses the shared driver; unsupported animation, scroll and disabled slide keep the fallback", () => {
    const p = Object.create(ChapterPaginator.prototype) as Pager;
    Object.assign(p, {
      viewer: { animate: vi.fn() }, slideMotionWanted: true, disposed: false,
      motionWindowForeground: true,
      settings: { readingMode: "paginated" }, pageMotionUnsupportedKey: null, snapOffsetsCache: { key: "layout" },
      prefersTouchPaging: () => false,
    });
    expect(p.pageMotionAvailable).toBe(true);
    p.motionWindowForeground = false;
    expect(p.pageMotionAvailable).toBe(false);
    p.motionWindowForeground = true;
    p.slideMotionWanted = false;
    expect(p.pageMotionAvailable).toBe(false);
    p.slideMotionWanted = true;
    p.settings.readingMode = "scroll";
    expect(p.pageMotionAvailable).toBe(false);
    p.settings.readingMode = "paginated";
    p.pageMotionUnsupportedKey = "layout";
    expect(p.pageMotionAvailable).toBe(false);
    p.pageMotionUnsupportedKey = null;
    p.viewer.animate = undefined;
    expect(p.pageMotionAvailable).toBe(false);
  });
  it("centered manual-gap spreads keep the JS slide fallback instead of exposing the next column", () => {
    const p = Object.create(ChapterPaginator.prototype) as Pager;
    const geometry = (columns: 1 | 2, spreadStep: number) => ({
      viewportWidth: 972, columns, gap: 28, columnWidth: columns === 2 ? 472 : 972,
      columnStep: columns === 2 ? 500 : 1000, spreadStep,
    });
    Object.assign(p, {
      viewer: { animate: vi.fn() }, slideMotionWanted: true, overlayMotion: null, disposed: false,
      motionWindowForeground: true,
      settings: { readingMode: "paginated" }, pageMotionUnsupportedKey: null, snapOffsetsCache: { key: "layout" },
      prefersTouchPaging: () => false,
      iframe: { clientWidth: 1080 },
      spreadGeometry: geometry(2, 1000),
    });
    // 居中版心：屏步长 1000 < 视口 1080，合成层窗口会露出下一屏一列 → 回退 JS 滑动。
    expect(p.pageMotionAvailable).toBe(false);
    // 非对称外边距大于中缝时，即使屏步长 >= 视口宽，扩窗也会在外边距露出相邻页 → 回退 JS 滑动。
    p.spreadGeometry = { viewportWidth: 940, columns: 2, gap: 120, columnWidth: 410, columnStep: 530, spreadStep: 1080 };
    p.spreadArea = { viewerBorderBoxWidth: 940, marginLeftPx: 140, marginRightPx: 0 };
    expect(p.pageMotionAvailable).toBe(false);
    // 对称宽中缝居中版心：外边距 <= 中缝且屏步长 >= 视口宽 → 可安全使用合成层窗口。
    p.iframe = { clientWidth: 1707 };
    p.spreadGeometry = { viewportWidth: 1376, columns: 2, gap: 352, columnWidth: 512, columnStep: 864, spreadStep: 1728 };
    p.spreadArea = { viewerBorderBoxWidth: 1376, marginLeftPx: 165.5, marginRightPx: 165.5 };
    expect(p.pageMotionAvailable).toBe(true);
    p.iframe = { clientWidth: 1080 };
    p.spreadArea = null;
    // 折叠版心（自动中缝）：屏步长等于视口宽 → 仍用合成层窗口。
    p.spreadGeometry = geometry(2, 1080);
    expect(p.pageMotionAvailable).toBe(true);
    // 单页不受这条限制。
    p.spreadGeometry = geometry(1, 1000);
    expect(p.pageMotionAvailable).toBe(true);
    // 覆盖模式使用纯合成器双页层，viewer 不扩窗且不依赖 startViewTransition，全平台保持可用。
    p.spreadGeometry = geometry(2, 1000);
    p.slideMotionWanted = false;
    p.overlayMotion = "cover";
    p.contentDoc = {};
    expect(p.pageMotionAvailable).toBe(true);
    p.overlayMotion = "flip";
    expect(p.pageMotionAvailable).toBe(true);
  });
  it("背景/缓存章立即释放；恢复前台只对已完成定位的当前章准备", () => {
    const p = Object.create(ChapterPaginator.prototype) as Pager;
    Object.assign(p, {
      loadSeq: 1, displayReadySeq: 0, displayReadyResult: false,
      disposePageMotion: vi.fn(), prepareMotion: vi.fn(),
    });
    p.setMotionWindowForeground(true);
    expect(p.prepareMotion).not.toHaveBeenCalled();
    p.displayReadySeq = 1; p.displayReadyResult = true;
    p.setMotionWindowForeground(false);
    expect(p.disposePageMotion).toHaveBeenCalledOnce();
    p.setMotionWindowForeground(true);
    expect(p.prepareMotion).toHaveBeenCalledOnce();
  });
  it("首次窗口准备在精确定位和章末定位之后，取消代次不准备", async () => {
    const p = Object.create(ChapterPaginator.prototype) as Pager;
    const order: string[] = [];
    let preciseReturn: string | null = "located";
    Object.assign(p, {
      loadSeq: 1, disposed: false, settings: { readingMode: "paginated" }, metrics: { pageCount: 10 },
      prepareTextProjection: async () => true, measure: async () => true,
      rebuildTextIndexForCurrentDoc: () => {}, recompute: async () => true,
      applyPendingPreciseNavigation: () => { order.push("precise"); return preciseReturn; },
      setPage: (page: number) => order.push(`page:${page}`),
      prepareMotion: () => order.push("window"),
    });
    // 精确目标存在时，窗口准备在精确定位之后且不被 atEnd 覆盖。
    expect(await p.prepareChapterForDisplay(1, true)).toBe(true);
    expect(order).toEqual(["precise", "window"]);
    order.length = 0;
    // 无精确目标且反向进章尾时，窗口准备在章末定位之后。
    preciseReturn = null;
    expect(await p.prepareChapterForDisplay(1, true)).toBe(true);
    expect(order).toEqual(["precise", "page:9", "window"]);
    order.length = 0;
    expect(await p.prepareChapterForDisplay(0, false)).toBe(false);
    expect(order).toEqual([]);
  });
  it("显式跳页后先提交实际目标再预热，不额外提交用户进度", () => {
    const { p } = pagerFixture();
    Object.assign(p, {
      loadSeq: 1, displayReadySeq: 1, displayReadyResult: true,
      metrics: { currentPage: 4, pageCount: 10 },
      haltPageMotion: vi.fn(() => { p.viewer.scrollLeft = 400; }),
      closeFootnoteForNavigation: vi.fn(), clearSearchHighlightForDocument: vi.fn(),
      notifyUserCommit: vi.fn(),
      prepareMotion: vi.fn(() => {
        expect(p.viewer.scrollLeft).toBe(600);
        expect(p.metrics.currentPage).toBe(6);
      }),
    });
    p.setPage(6);
    expect(p.prepareMotion).toHaveBeenCalledOnce();
    expect(p.scheduleAnchorSample).toHaveBeenCalledOnce();
    expect(p.notifyUserCommit).not.toHaveBeenCalled();
  });
  it("进度采样使用视觉正文坐标，不撤窗口；正式快照不被误标 transient", () => {
    const { p, driver, caret } = pagerFixture();
    p.captureAnchor();
    expect(caret).toHaveBeenCalledWith(50, 50);
    expect(p.anchor.textOffset).toBe(400);
    expect(p.anchorPath).toBe("Text/ch.xhtml");
    const snapshot = p.readPositionSnapshot();
    p.readPositionSnapshot();
    expect(caret).toHaveBeenCalledTimes(1);
    expect(snapshot?.state).toMatchObject({ currentPage: 4 });
    expect(snapshot?.state).not.toHaveProperty("transient");
    expect(snapshot?.readingAnchor?.textOffset).toBe(400);
    expect(driver.settleTo).not.toHaveBeenCalled();
  });
  it("显式运动快照仍采样当前视觉位置并标 transient，不能返回缓存的旧锚点", () => {
    const { p, caret } = pagerFixture();
    p.anchor = { textOffset: 100 };
    p.pageMotion.session.state = { kind: "settling" };
    const snapshot = p.readPositionSnapshot();
    expect(snapshot?.state.transient).toBe(true);
    expect(snapshot?.readingAnchor.textOffset).toBe(400);
    expect(caret).toHaveBeenCalledOnce();
  });

  it("真实落定立即认账，窗口延迟退出与进度提交分离", () => {
    const { p, driver } = pagerFixture();
    p.commitPageMotion(5);
    expect(driver.holdSettledAt).toHaveBeenCalledWith(500);
    expect(driver.settleTo).not.toHaveBeenCalled();
    expect(p.metrics.currentPage).toBe(5);
    expect(p.emit).toHaveBeenCalledWith({ status: "ready", currentPage: 5, pageCount: 10, empty: false });
    expect(p.scheduleAnchorSample).toHaveBeenCalledOnce();
  });
  it("同步落定后处理命令返回值，不取消刚安排的空闲回收", () => {
    const { p } = pagerFixture();
    p.closeFootnoteForNavigation = vi.fn();
    p.clearSearchHighlightForDocument = vi.fn();
    p.reportPageMotionLivePage = vi.fn();
    p.commitPageMotion(4);
    p.pageMotionStarted(4);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(900);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("显式导航仍立即恢复正常几何；旧租约不再触发退出", () => {
    const { p, driver } = pagerFixture();
    p.pageMotion.lease.settled();
    p.haltPageMotion();
    expect(driver.settleTo).toHaveBeenCalledWith(400);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("分页态 scroll / selectionchange 会将意外滚动的 body 与 viewer 归位，但不干扰原生吸附手势", () => {
    const { p } = pagerFixture();
    p.loadSeq = 1;
    p.displayReadySeq = 1;
    p.displayReadyResult = true;
    p.flowProgression = "ltr";
    p.settings = { readingMode: "paginated" };
    p.contentDoc.body = { scrollLeft: 324.5, scrollTop: 0 };
    p.contentDoc.documentElement.scrollLeft = 18;
    p.contentDoc.documentElement.scrollTop = 0;

    // 1) 运动窗口打开时以 driver.windowScroll 为准复位漂移
    p.pageMotion.driver.windowScroll = 200;
    p.viewer.scrollLeft = 560;
    p.handleSelectionChange();
    expect(p.contentDoc.body.scrollLeft).toBe(0);
    expect(p.contentDoc.documentElement.scrollLeft).toBe(0);
    expect(p.viewer.scrollLeft).toBe(200);

    // 2) 退出窗口到普通几何后，scroll 事件仍按写入基线守卫
    p.pageMotion.driver.active = false;
    p.pageMotion.driver.windowScroll = null;
    p.writePagedScroll(400);
    p.viewer.scrollLeft = 720;
    p.contentDoc.body.scrollLeft = 90;
    p.handleScroll();
    expect(p.contentDoc.body.scrollLeft).toBe(0);
    expect(p.viewer.scrollLeft).toBe(400);

    // 3) 原生吸附手势进行中不强行覆盖 viewer.scrollLeft
    p.nativeSnapArmed = true;
    p.viewer.scrollLeft = 450;
    p.handleScroll();
    expect(p.viewer.scrollLeft).toBe(450);
  });

  it("快翻超 4 屏退窗后异步 scroll 事件不回滚到章首，且新页仍受选区漂移守卫", () => {
    let widthPx = 100;
    let marginLeftPx = 0;
    let scrollLeft = 0;
    const styleMap = new Map<string, { value: string; priority: string }>([["width", { value: "100px", priority: "" }]]);
    const viewer = {
      clientWidth: 100,
      clientLeft: 0,
      get scrollWidth() { return Math.max(1000, widthPx); },
      get scrollLeft() { return scrollLeft; },
      set scrollLeft(v: number) { scrollLeft = v; },
      style: {
        getPropertyValue: (n: string) => styleMap.get(n)?.value ?? "",
        getPropertyPriority: (n: string) => styleMap.get(n)?.priority ?? "",
        setProperty: (n: string, v: string, p = "") => {
          styleMap.set(n, { value: v, priority: p });
          if (n === "width") widthPx = Number.parseFloat(v) || 100;
          if (n === "margin-left") marginLeftPx = Number.parseFloat(v) || 0;
        },
        removeProperty: (n: string) => {
          styleMap.delete(n);
          if (n === "margin-left") marginLeftPx = 0;
        },
      },
      animate: () => {
        const finished = new Promise<void>(() => {});
        return { finished, cancel() {}, finish() {} } as unknown as Animation;
      },
      getBoundingClientRect: () => ({ left: marginLeftPx, top: 0 }),
      ownerDocument: {
        defaultView: {
          getComputedStyle: () => {
            const raw = styleMap.get("transform")?.value ?? "";
            const matrix = raw.replace(/translateX\(([-\d.e]+)px\)/, "matrix(1, 0, 0, 1, $1, 0)") || "none";
            return { columnCount: "1", paddingLeft: "0", transform: matrix };
          },
        },
      },
    };
    const contentDoc = {
      documentElement: { scrollLeft: 0, scrollTop: 0, clientWidth: 100 },
      body: { scrollLeft: 0, scrollTop: 0 },
      defaultView: viewer.ownerDocument.defaultView,
    };

    const p = Object.create(ChapterPaginator.prototype) as Pager;
    Object.assign(p, {
      viewer, contentDoc,
      loadSeq: 1, displayReadySeq: 1, displayReadyResult: true,
      disposed: false, verticalMode: null,
      flowProgression: "ltr", nativeSnapArmed: false,
      settings: { readingMode: "paginated" },
      metrics: { currentPage: 0, pageCount: 10 },
      motionWindowForeground: true, slideMotionWanted: true,
      pageMotionUnsupportedKey: "", motionCompanions: [],
      snapOffsetsCache: { key: "10p", offsets: Array.from({ length: 10 }, (_, i) => i * 100) },
      nativeSnapOffsets: () => p.snapOffsetsCache.offsets,
      pageMotionCapable: () => true,
      prefersTouchPaging: () => false,
      closeFootnoteForNavigation: vi.fn(), clearSearchHighlightForDocument: vi.fn(),
      cancelPendingAnchorSample: vi.fn(), scheduleAnchorSample: vi.fn(),
      notifyUserCommit: vi.fn(), emit: vi.fn(),
      readyState: (_e: boolean, page = p.metrics.currentPage) => ({ status: "ready", pageCount: 10, currentPage: page, empty: false }),
    });

    const globalObj = globalThis as Record<string, unknown>;
    const savedMatrix = globalObj.DOMMatrixReadOnly;
    globalObj.DOMMatrixReadOnly = class {
      m41: number;
      constructor(value: string) {
        this.m41 = Number(/matrix\([^,]+,[^,]+,[^,]+,[^,]+,\s*([-\d.e]+)/.exec(value)?.[1] ?? 0);
      }
    };
    try {
      // 1) 在第 0 页进入显示并预热窗口：预期基准应保持首页 0
      p.writePagedScroll(0);
      p.prepareMotion();
      expect(p.pageMotion.driver).toBeInstanceOf(TransformPageMotion);
      expect(p.pageMotion.driver.active).toBe(true);

      // 2) 连按翻页把目标推过 4 屏窗口跨度：触发 animateTo -> !ensureWindow -> settleTo(500)
      expect(p.motionTurn(1, 1, false)).toBe("moving");
      expect(p.motionTurn(1, 2, false)).toBe("moving");
      expect(p.motionTurn(1, 3, false)).toBe("moving");
      expect(p.motionTurn(1, 4, false)).toBe("moving");
      expect(p.motionTurn(1, 5, false)).toBe("moving");
      expect(p.pageMotion.driver.active).toBe(false);
      expect(viewer.scrollLeft).toBe(500);
      expect(p.metrics.currentPage).toBe(5);

      // 3) 几毫秒后浏览器触发异步 scroll 事件：不能把 scrollLeft 拉回首页 0
      p.handleScroll();
      expect(viewer.scrollLeft).toBe(500);

      // 4) 在新停靠的第 5 页若发生选区漂移，仍然精确拉回第 5 页（500），兼顾 ER-0194
      viewer.scrollLeft = 640;
      p.handleSelectionChange();
      expect(viewer.scrollLeft).toBe(500);
    } finally {
      if (savedMatrix === undefined) delete globalObj.DOMMatrixReadOnly;
      else globalObj.DOMMatrixReadOnly = savedMatrix;
    }
  });

  it("触屏拖过整屏松手（durationMs=0）留在窗口内提交，不退窗也不触发回滚", () => {
    const styleMap = new Map<string, { value: string; priority: string }>([["width", { value: "390px", priority: "" }]]);
    let scrollLeft = 0;
    const viewer = {
      clientWidth: 390,
      clientLeft: 0,
      get scrollWidth() { return 3900; },
      get scrollLeft() { return scrollLeft; },
      set scrollLeft(v: number) { scrollLeft = v; },
      style: {
        getPropertyValue: (n: string) => styleMap.get(n)?.value ?? "",
        getPropertyPriority: (n: string) => styleMap.get(n)?.priority ?? "",
        setProperty: (n: string, v: string, p = "") => { styleMap.set(n, { value: v, priority: p }); },
        removeProperty: (n: string) => { styleMap.delete(n); },
      },
      animate: () => ({ finished: new Promise<void>(() => {}), cancel() {}, finish() {} }) as unknown as Animation,
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      ownerDocument: { defaultView: { getComputedStyle: () => ({ columnCount: "1", paddingLeft: "0", transform: "none" }) } },
    };
    const p = Object.create(ChapterPaginator.prototype) as Pager;
    Object.assign(p, {
      viewer,
      contentDoc: { documentElement: { scrollLeft: 0, scrollTop: 0, clientWidth: 390 }, body: { scrollLeft: 0, scrollTop: 0 }, defaultView: viewer.ownerDocument.defaultView },
      loadSeq: 1, displayReadySeq: 1, displayReadyResult: true,
      disposed: false, verticalMode: null,
      flowProgression: "ltr", nativeSnapArmed: false,
      settings: { readingMode: "paginated" },
      metrics: { currentPage: 0, pageCount: 10 },
      motionWindowForeground: true, slideMotionWanted: true,
      pageMotionUnsupportedKey: "", motionCompanions: [],
      snapOffsetsCache: { key: "touch", offsets: Array.from({ length: 10 }, (_, i) => i * 390) },
      nativeSnapOffsets: () => p.snapOffsetsCache.offsets,
      pageMotionCapable: () => true,
      prefersTouchPaging: () => true,
      closeFootnoteForNavigation: vi.fn(), clearSearchHighlightForDocument: vi.fn(),
      cancelPendingAnchorSample: vi.fn(), scheduleAnchorSample: vi.fn(),
      notifyUserCommit: vi.fn(), emit: vi.fn(),
      readyState: (_e: boolean, page = p.metrics.currentPage) => ({ status: "ready", pageCount: 10, currentPage: page, empty: false }),
    });

    p.writePagedScroll(0);
    p.prepareMotion(true);
    const windowScroll = p.pageMotion.driver.windowScroll;

    const ticket = p.motionBeginDrag(1);
    expect(typeof ticket).toBe("number");
    // 手指拖过整屏宽度（-410px）夹紧在 390px 落点，松手剩余距离 0 -> durationMs = 0
    p.motionDrag(ticket, -410);
    expect(p.motionRelease(ticket, 1, null)).toBe(true);
    expect(p.pageMotion.driver.active).toBe(true);
    expect(p.pageMotion.driver.windowScroll).toBe(windowScroll);
    expect(p.metrics.currentPage).toBe(1);

    p.handleScroll();
    expect(viewer.scrollLeft).toBe(windowScroll);
    expect(p.pageMotion.driver.read().position).toBe(390);
  });

  it("setPage() 在 5x 窗口激活时原位跳页（窗内与跨窗 >5 页均不触发 5x->1x->5x 重排）", () => {
    const events: string[] = [];
    const styleMap = new Map<string, { value: string; priority: string }>([
      ["width", { value: "100px", priority: "" }],
    ]);
    let widthPx = 100;
    let scrollLeft = 200;
    const animations: Array<{ cancelled: boolean; reject: (err: unknown) => void }> = [];
    const viewer = {
      clientWidth: 100,
      clientLeft: 0,
      get scrollWidth() { return Math.max(1000, widthPx); },
      get scrollLeft() { return scrollLeft; },
      set scrollLeft(v: number) {
        events.push(`scrollLeft=${v}`);
        scrollLeft = v;
      },
      style: {
        getPropertyValue: (n: string) => styleMap.get(n)?.value ?? "",
        getPropertyPriority: (n: string) => styleMap.get(n)?.priority ?? "",
        setProperty: (n: string, v: string, p = "") => {
          events.push(`set:${n}=${v}`);
          styleMap.set(n, { value: v, priority: p });
          if (n === "width") widthPx = Number.parseFloat(v) || 100;
        },
        removeProperty: (n: string) => {
          events.push(`remove:${n}`);
          styleMap.delete(n);
        },
      },
      animate: () => {
        let reject!: (err: unknown) => void;
        const finished = new Promise<void>((_ok, fail) => { reject = fail; });
        const anim = {
          cancelled: false,
          reject,
          finished,
          cancel() { anim.cancelled = true; reject(new Error("AbortError")); },
          finish() {},
        };
        animations.push(anim);
        return anim as unknown as Animation;
      },
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      ownerDocument: {
        defaultView: {
          getComputedStyle: () => {
            const raw = styleMap.get("transform")?.value ?? "";
            const matrix = raw.replace(/translateX\(([-\d.e]+)px\)/, "matrix(1, 0, 0, 1, $1, 0)") || "none";
            return { columnCount: "1", paddingLeft: "0", transform: matrix };
          },
        },
      },
    };
    const p = Object.create(ChapterPaginator.prototype) as Pager;
    Object.assign(p, {
      viewer,
      contentDoc: { documentElement: { scrollLeft: 0, scrollTop: 0, clientWidth: 100 }, body: { scrollLeft: 0, scrollTop: 0 }, defaultView: viewer.ownerDocument.defaultView },
      loadSeq: 1, displayReadySeq: 1, displayReadyResult: true,
      disposed: false, verticalMode: null,
      flowProgression: "ltr", nativeSnapArmed: false,
      settings: { readingMode: "paginated" },
      metrics: { currentPage: 2, pageCount: 10 },
      effectiveColumns: 1, step: 100, pageWidth: 100,
      motionWindowForeground: true, slideMotionWanted: true,
      pageMotionUnsupportedKey: "", motionCompanions: [],
      snapOffsetsCache: { key: "10p-jump", offsets: Array.from({ length: 10 }, (_, i) => i * 100) },
      nativeSnapOffsets: () => p.snapOffsetsCache.offsets,
      pageMotionCapable: () => true,
      prefersTouchPaging: () => false,
      closeFootnoteForNavigation: vi.fn(), clearSearchHighlightForDocument: vi.fn(),
      cancelPendingAnchorSample: vi.fn(), scheduleAnchorSample: vi.fn(),
      notifyUserCommit: vi.fn(), emit: vi.fn(), syncPageBackgroundSafe: vi.fn(),
      readyState: (_e: boolean, page = p.metrics.currentPage) => ({ status: "ready", pageCount: 10, currentPage: page, empty: false }),
    });

    const globalObj = globalThis as Record<string, unknown>;
    const savedMatrix = globalObj.DOMMatrixReadOnly;
    globalObj.DOMMatrixReadOnly = class {
      m41: number;
      constructor(value: string) {
        this.m41 = Number(/matrix\([^,]+,[^,]+,[^,]+,[^,]+,\s*([-\d.e]+)/.exec(value)?.[1] ?? 0);
      }
    };

    try {
      p.writePagedScroll(200);
      p.prepareMotion();
      expect(p.pageMotion.driver).toBeInstanceOf(TransformPageMotion);
      expect(p.pageMotion.driver.active).toBe(true);

      const settleSpy = vi.spyOn(p.pageMotion.driver, "settleTo");
      const prepareSpy = vi.spyOn(p, "prepareMotion");
      events.length = 0;

      // 1) Within the open 5x window [0..400]: zero geometry/scrollLeft writes!
      p.setPage(4, { userInitiated: true });
      expect(settleSpy).not.toHaveBeenCalled();
      expect(prepareSpy).not.toHaveBeenCalled();
      expect(events.filter((e) => /(?:width|margin-left|column-count|scrollLeft)/.test(e))).toEqual([]);
      expect(p.pageMotion.driver.active).toBe(true);
      expect(p.pageMotion.driver.read().position).toBe(400);
      expect(p.pageMotion.session.state).toEqual({ kind: "idle", page: 4 });
      expect(p.metrics.currentPage).toBe(4);
      expect(p.emit).toHaveBeenLastCalledWith({ status: "ready", pageCount: 10, currentPage: 4, empty: false });
      expect(p.scheduleAnchorSample).toHaveBeenCalledTimes(1);
      expect(p.notifyUserCommit).toHaveBeenCalledTimes(1);
      expect(p.closeFootnoteForNavigation).toHaveBeenCalledTimes(1);
      expect(p.clearSearchHighlightForDocument).toHaveBeenCalledTimes(1);

      // 2) Jump >5 pages away (4 -> 9): shifts scrollLeft + transform inside 5x window, NEVER tears down geometry.
      events.length = 0;
      p.setPage(9, { userInitiated: true });
      expect(settleSpy).not.toHaveBeenCalled();
      expect(prepareSpy).not.toHaveBeenCalled();
      expect(events.filter((e) => /(?:width|margin-left|column-count)/.test(e))).toEqual([]);
      expect(p.pageMotion.driver.active).toBe(true);
      expect(p.pageMotion.driver.read().position).toBe(900);
      expect(p.pageMotion.session.state).toEqual({ kind: "idle", page: 9 });
      expect(p.metrics.currentPage).toBe(9);

      // 3) Jump back to page 0 and verify in-flight animation interruption also avoids settleTo.
      expect(p.motionTurn(-1, 1, false)).toBe("moving");
      expect(p.pageMotion.session.state.kind).toBe("settling");
      events.length = 0;
      p.setPage(0, { userInitiated: true });
      expect(settleSpy).not.toHaveBeenCalled();
      expect(prepareSpy).not.toHaveBeenCalled();
      expect(events.filter((e) => /(?:width|margin-left|column-count)/.test(e))).toEqual([]);
      expect(animations[0].cancelled).toBe(true);
      expect(p.pageMotion.driver.active).toBe(true);
      expect(p.pageMotion.driver.read().position).toBe(0);
      expect(p.pageMotion.session.state).toEqual({ kind: "idle", page: 0 });
      expect(p.metrics.currentPage).toBe(0);
      expect(p.pageMotionLivePage).toBeNull();

      // 4) 前台阅读停顿期保留合成层窗口（无 1500ms 拆建卡顿）；仅切后台或显式释放时收回并可无感恢复。
      p.pageMotion.lease.settled();
      vi.advanceTimersByTime(60_000);
      expect(p.pageMotion.driver.active).toBe(true);
      p.setMotionWindowForeground(false);
      expect(p.pageMotion).toBeNull();
      expect(viewer.style.getPropertyValue("width")).toBe("100px");
      p.setMotionWindowForeground(true);
      expect(p.pageMotion.driver.active).toBe(true);
      expect(p.pageMotion.driver.read().position).toBe(0);
    } finally {
      if (savedMatrix === undefined) delete globalObj.DOMMatrixReadOnly;
      else globalObj.DOMMatrixReadOnly = savedMatrix;
    }
  });

  it("触控使用 3× 常驻合成窗口且拖动期不向底栏推送 transient 状态", () => {
    const styleMap = new Map<string, { value: string; priority: string }>([["width", { value: "384px", priority: "" }]]);
    let widthPx = 384;
    let scrollLeft = 768;
    const viewer = {
      get clientWidth() { return widthPx; },
      clientLeft: 0,
      get scrollWidth() { return Math.max(3840, widthPx); },
      get scrollLeft() { return scrollLeft; },
      set scrollLeft(v: number) { scrollLeft = v; },
      style: {
        getPropertyValue: (n: string) => styleMap.get(n)?.value ?? "",
        getPropertyPriority: (n: string) => styleMap.get(n)?.priority ?? "",
        setProperty: (n: string, v: string, p = "") => {
          styleMap.set(n, { value: v, priority: p });
          if (n === "width") widthPx = Number.parseFloat(v) || 384;
        },
        removeProperty: (n: string) => { styleMap.delete(n); },
      },
      animate: () => ({ finished: new Promise<void>(() => {}), cancel() {}, finish() {} }) as unknown as Animation,
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      ownerDocument: { defaultView: { getComputedStyle: () => ({ columnCount: "1", paddingLeft: "0", transform: "none" }) } },
    };
    const p = Object.create(ChapterPaginator.prototype) as Pager;
    Object.assign(p, {
      viewer,
      contentDoc: { documentElement: { scrollLeft: 0, scrollTop: 0, clientWidth: 384 }, body: { scrollLeft: 0, scrollTop: 0 }, defaultView: viewer.ownerDocument.defaultView },
      loadSeq: 1, displayReadySeq: 1, displayReadyResult: true,
      disposed: false, verticalMode: null,
      flowProgression: "ltr", nativeSnapArmed: false,
      settings: { readingMode: "paginated" },
      metrics: { currentPage: 2, pageCount: 10 },
      motionWindowForeground: true, slideMotionWanted: true,
      pageMotionUnsupportedKey: "", motionCompanions: [],
      snapOffsetsCache: { key: "touch-3x", offsets: Array.from({ length: 10 }, (_, i) => i * 384) },
      nativeSnapOffsets: () => p.snapOffsetsCache.offsets,
      pageMotionCapable: () => true,
      prefersTouchPaging: () => true,
      closeFootnoteForNavigation: vi.fn(), clearSearchHighlightForDocument: vi.fn(),
      cancelPendingAnchorSample: vi.fn(), scheduleAnchorSample: vi.fn(),
      notifyUserCommit: vi.fn(), emit: vi.fn(), syncPageBackgroundSafe: vi.fn(),
      readyState: (_e: boolean, page = p.metrics.currentPage) => ({ status: "ready", pageCount: 10, currentPage: page, empty: false }),
    });

    p.writePagedScroll(768);
    p.prepareMotion();
    // 3× window (3 * 384 = 1152px), NOT 5× (1920px).
    expect(viewer.clientWidth).toBe(1152);
    expect(p.pageMotion.driver.windowScroll).toBe(384);

    p.emit.mockClear();
    const ticket = p.motionBeginDrag(1);
    expect(typeof ticket).toBe("number");
    // Drag across halfway point into page 3: zero transient footer emits during active drag.
    p.motionDrag(ticket, -260);
    expect(p.emit).not.toHaveBeenCalled();

    // Releasing reports the target page cleanly once.
    expect(p.motionRelease(ticket, 1, 1.5)).toBe(true);
    expect(p.emit).toHaveBeenCalledTimes(1);
    expect(p.emit).toHaveBeenLastCalledWith(expect.objectContaining({ currentPage: 3, transient: true }));
  });

  it("includes column count in snapOffsetsCache.key across 1 col <-> 2 col switches on both spread and non-spread paths", () => {
    const p = Object.create(ChapterPaginator.prototype) as Pager;
    Object.assign(p, {
      flowProgression: "ltr",
      verticalLayoutGeneration: 0,
      metrics: { pageCount: 1, currentPage: 0 },
      step: 800,
      effectiveColumns: 1,
      spreadLayout: {
        geometry: { columns: 1, columnWidth: 800, columnStep: 800, spreadStep: 800, gap: 0, viewportWidth: 800 },
        requiredScrollWidth: 800,
        leadingColumns: 0,
      },
      snapOffsetsCache: null,
    });
    p.nativeSnapOffsets();
    const keySpread1 = p.snapOffsetsCache.key;
    p.spreadLayout = {
      ...p.spreadLayout,
      geometry: { ...p.spreadLayout.geometry, columns: 2 },
    };
    p.nativeSnapOffsets();
    const keySpread2 = p.snapOffsetsCache.key;
    expect(keySpread2).not.toBe(keySpread1);

    p.spreadLayout = null;
    p.effectiveColumns = 1;
    p.nativeSnapOffsets();
    const keyNonSpread1 = p.snapOffsetsCache.key;
    p.effectiveColumns = 2;
    p.nativeSnapOffsets();
    const keyNonSpread2 = p.snapOffsetsCache.key;
    expect(keyNonSpread2).not.toBe(keyNonSpread1);
  });

  it("setTurnMotion switches cleanly once without double dispose/prepare churn and updateTheme invalidates only on real change", () => {
    const p = Object.create(ChapterPaginator.prototype) as Pager;
    const disposePageMotion = vi.fn();
    const prepareMotion = vi.fn();
    const invalidateSnapshot = vi.fn();
    const themeUpdate = vi.fn();
    Object.assign(p, {
      slideMotionWanted: false,
      overlayMotion: null,
      nativeSnapEnabled: false,
      loadSeq: 1,
      displayReadySeq: 1,
      displayReadyResult: true,
      viewer: null,
      disposed: false,
      settings: { theme: "light", readingMode: "paginated" },
      themeController: { update: themeUpdate },
      noteHighlightGroups: [],
      disposePageMotion,
      prepareMotion,
      invalidateSnapshot,
      disarmNativeSnap: vi.fn(),
    });
    p.setTurnMotion("curl");
    expect(disposePageMotion).toHaveBeenCalledTimes(1);
    expect(prepareMotion).toHaveBeenCalledTimes(1);
    p.setTurnMotion("curl");
    expect(disposePageMotion).toHaveBeenCalledTimes(1);
    expect(prepareMotion).toHaveBeenCalledTimes(1);
    p.setTurnMotion("slide");
    expect(disposePageMotion).toHaveBeenCalledTimes(2);
    expect(prepareMotion).toHaveBeenCalledTimes(2);

    // Same-theme updateTheme is a no-op for snapshot invalidation.
    p.updateTheme("light");
    expect(invalidateSnapshot).not.toHaveBeenCalled();
    p.updateTheme("dark");
    expect(invalidateSnapshot).toHaveBeenCalledOnce();
  });

  it("Astra #4: motionBeginDrag + motionDrag during interrupted 0→2 settle continues smoothly from 300px without clamping jump", () => {
    let visualPosition = 0;
    const offsets = [0, 800, 1600, 2400];
    const driver = {
      active: true,
      windowScroll: 0,
      read: () => ({ position: visualPosition }),
      interrupt: () => ({ kind: "held" as const, sample: { position: visualPosition } }),
      write: (position: number) => { visualPosition = position; },
      animateTo: vi.fn(),
      holdSettledAt: vi.fn(),
      settleTo: vi.fn(),
      expediteLanding: vi.fn(),
      setCompanions: vi.fn(),
      dispose: vi.fn(),
    };
    const p = Object.create(ChapterPaginator.prototype) as Pager;
    const lease = leaseFixture().lease;
    Object.assign(p, {
      viewer: { clientWidth: 800 },
      disposed: false,
      settings: { readingMode: "paginated" },
      metrics: { currentPage: 0, pageCount: 4 },
      pageMotionPendingChapter: null,
      snapOffsetsCache: { key: "800x4", offsets },
      nativeSnapOffsets: () => offsets,
      closeFootnoteForNavigation: vi.fn(),
      clearSearchHighlightForDocument: vi.fn(),
      reportPageMotionLivePage: vi.fn(),
      ensurePageMotion: () => p.pageMotion,
    });
    const session = new PageMotionSession(
      driver,
      offsets,
      0,
      () => {},
      () => {},
    );
    p.pageMotion = { session, driver, lease, key: "800x4", viewer: p.viewer };

    expect(p.motionTurn(1, 1, false)).toBe("moving");
    expect(p.motionTurn(1, 2, false)).toBe("moving");
    expect(session.state).toMatchObject({ kind: "settling", targetPage: 2 });

    visualPosition = 300;
    const ticket = p.motionBeginDrag(1);
    expect(typeof ticket).toBe("number");
    p.motionDrag(ticket, -10);
    expect(visualPosition).toBe(310);
    p.motionDrag(ticket, -40);
    expect(visualPosition).toBe(340);
  });
});
