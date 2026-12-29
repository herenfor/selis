import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { measureShelfGridGeometry, measureShelfListGeometry } from "./shelfVirtualizer";
import {
  DEFAULT_CLOSE_CURVE,
  DEFAULT_OPEN_CURVE,
  DEFAULT_SIDEBAR_WIDTH_PX,
  MAX_VISIBLE_BOOK_RECTS,
  SIDEBAR_CLOSE_SPRING,
  SIDEBAR_ITEM_STAGGER_MS,
  SIDEBAR_OPEN_SPRING,
  SIDEBAR_WARMUP_HOLD_MS,
  SidebarMotionController,
  captureVisibleBookRects,
  sampleSpringCurve,
  springDampingRatio,
} from "./sidebarMotion";
import { animateStatusIndicator } from "./statusIndicatorMotion";

interface RecordedAnim {
  target: Element;
  frames: Keyframe[];
  options: KeyframeAnimationOptions | undefined;
  startTime: number | null;
  cancelled: boolean;
  finish(): void;
}

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  const box = {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
  };
  return { ...box, toJSON: () => box } as DOMRect;
}

function setRect(el: Element, left: number, top: number, width: number, height: number): void {
  (el as HTMLElement).getBoundingClientRect = () => makeRect(left, top, width, height);
}

function createDomEnv(options?: {
  innerWidth?: number;
  innerHeight?: number;
  computedStyle?: (el: Element) => Partial<CSSStyleDeclaration>;
}) {
  const { window } = parseHTML("<html><body><div id='app'></div></body></html>");
  const win = window as unknown as Window & typeof globalThis;
  win.innerWidth = options?.innerWidth ?? 1280;
  win.innerHeight = options?.innerHeight ?? 800;

  const getStyle = (el: Element): CSSStyleDeclaration => {
    const custom = options?.computedStyle?.(el) ?? {};
    const styleRecord = custom as Record<string, unknown>;
    return {
      transform: "none",
      opacity: "1",
      visibility: "visible",
      display: "block",
      paddingRight: "0px",
      zoom: "1",
      ...custom,
      getPropertyValue(prop: string) {
        const val = styleRecord[prop] ?? styleRecord[prop.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())];
        return typeof val === "string" ? val : "";
      },
    } as CSSStyleDeclaration;
  };

  vi.stubGlobal("window", win);
  vi.stubGlobal("document", win.document);
  vi.stubGlobal("HTMLElement", win.HTMLElement);
  vi.stubGlobal("Element", win.Element);
  vi.stubGlobal("getComputedStyle", getStyle);
  (win as unknown as { getComputedStyle: typeof getStyle }).getComputedStyle = getStyle;

  const styleProto = Object.getPrototypeOf(win.document.body.style) as {
    getPropertyPriority?: (prop: string) => string;
  };
  if (typeof styleProto.getPropertyPriority !== "function") {
    styleProto.getPropertyPriority = () => "";
  }

  return { window: win, document: win.document, app: win.document.getElementById("app") as HTMLElement };
}

function installAnimateMock(
  root: HTMLElement,
  timelineNow = 420.25,
  onAnimate?: (el: Element, frames: Keyframe[], options?: KeyframeAnimationOptions) => void,
) {
  const anims: RecordedAnim[] = [];
  const attach = (el: Element) => {
    (el as unknown as { animate: unknown }).animate = (
      frames: Keyframe[],
      options?: KeyframeAnimationOptions,
    ) => {
      onAnimate?.(el, frames, options);
      let resolve!: () => void;
      const finished = new Promise<void>((ok) => {
        resolve = ok;
      });
      const rec: RecordedAnim = {
        target: el,
        frames,
        options,
        startTime: null,
        cancelled: false,
        finish: () => resolve(),
      };
      anims.push(rec);
      return {
        finished,
        timeline: { currentTime: timelineNow },
        get startTime() {
          return rec.startTime;
        },
        set startTime(v: number | null) {
          rec.startTime = v;
        },
        cancel() {
          rec.cancelled = true;
          resolve();
        },
      };
    };
  };
  attach(root);
  for (const child of root.querySelectorAll("*")) attach(child);
  return { anims, attach };
}

function parseTransformValues(transform: string): { tx: number; ty: number; sx: number; sy: number } {
  const t3d = transform.match(/translate3d\(([-\d.]+)px,\s*([-\d.]+)px/);
  const scale2d = transform.match(/scale\(([-\d.]+),\s*([-\d.]+)\)/);
  const scaleX = transform.match(/scaleX\(([-\d.]+)\)/);
  return {
    tx: t3d ? Number.parseFloat(t3d[1]) : 0,
    ty: t3d ? Number.parseFloat(t3d[2]) : 0,
    sx: scale2d ? Number.parseFloat(scale2d[1]) : scaleX ? Number.parseFloat(scaleX[1]) : 1,
    sy: scale2d ? Number.parseFloat(scale2d[2]) : 1,
  };
}

describe("sidebarMotion spring physics", () => {
  it("models near-critically damped silky opening spring (k=340, c=36, zeta~0.976, 320ms) with strict monotonicity and zero bounce", () => {
    const zeta = springDampingRatio(SIDEBAR_OPEN_SPRING);
    expect(zeta).toBeCloseTo(0.976, 2);
    expect(SIDEBAR_OPEN_SPRING).toEqual({ stiffness: 340, damping: 36, mass: 1, durationMs: 320 });

    const curve = sampleSpringCurve(SIDEBAR_OPEN_SPRING);
    expect(curve.length).toBeGreaterThanOrEqual(49);
    expect(curve[0]).toBe(0);
    expect(curve[curve.length - 1]).toBe(1);

    const peak = Math.max(...curve);
    expect(peak).toBeLessThanOrEqual(1.002);
    for (let i = 1; i < curve.length; i++) {
      expect(curve[i]).toBeGreaterThanOrEqual(curve[i - 1]);
    }
    expect([...DEFAULT_OPEN_CURVE]).toEqual(curve);
  });

  it("models near-critically damped silky closing spring (k=420, c=40, zeta~0.976, 260ms) with strict monotonicity and zero bounce", () => {
    const closeZeta = springDampingRatio(SIDEBAR_CLOSE_SPRING);
    expect(closeZeta).toBeCloseTo(0.976, 2);
    expect(SIDEBAR_CLOSE_SPRING).toEqual({ stiffness: 420, damping: 40, mass: 1, durationMs: 260 });
    expect(SIDEBAR_CLOSE_SPRING.durationMs).toBeLessThan(SIDEBAR_OPEN_SPRING.durationMs);

    const closeCurve = sampleSpringCurve(SIDEBAR_CLOSE_SPRING);
    const closePeak = Math.max(...closeCurve);
    expect(closeCurve[0]).toBe(0);
    expect(closeCurve[closeCurve.length - 1]).toBe(1);
    expect(closePeak).toBeLessThanOrEqual(1.002);
    for (let i = 1; i < closeCurve.length; i++) {
      expect(closeCurve[i]).toBeGreaterThanOrEqual(closeCurve[i - 1]);
    }
    expect([...DEFAULT_CLOSE_CURVE]).toEqual(closeCurve);
  });
});

describe("captureVisibleBookRects", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("captures visible + overscan [-200, +420] cards, ignores far-offscreen/sidebar items, and caps at 56", () => {
    const { document, app } = createDomEnv({ innerWidth: 1280, innerHeight: 800 });
    setRect(app, 0, 0, 1280, 800);

    // Sidebar folder item must be excluded from grid FLIP snapshot
    const sidebar = document.createElement("aside");
    sidebar.className = "shelf-sidebar";
    const sidebarFolder = document.createElement("button");
    sidebarFolder.setAttribute("data-folder-id", "sidebar-only");
    sidebarFolder.setAttribute("data-sidebar-item", "");
    setRect(sidebarFolder, 8, 40, 160, 32);
    sidebar.appendChild(sidebarFolder);
    app.appendChild(sidebar);

    // Far offscreen above (-200px overscan) and below (+420px overscan) must be ignored
    const farTop = document.createElement("div");
    farTop.setAttribute("data-book-id", "far-top");
    setRect(farTop, 20, -450, 120, 180);
    app.appendChild(farTop);

    const farBottom = document.createElement("div");
    farBottom.setAttribute("data-book-id", "far-bottom");
    setRect(farBottom, 20, 1260, 120, 180);
    app.appendChild(farBottom);

    // Overscan cards just above (-180..0) and just below (800..1220) MUST be captured
    const nearTop = document.createElement("div");
    nearTop.setAttribute("data-book-id", "near-top");
    setRect(nearTop, 20, -180, 120, 160);
    app.appendChild(nearTop);

    const nearBottom = document.createElement("div");
    nearBottom.setAttribute("data-book-id", "near-bottom");
    setRect(nearBottom, 20, 1020, 120, 180);
    app.appendChild(nearBottom);

    // 1 visible folder card + 2 overscan cards + 70 visible book cards => strictly capped at 56
    const folderCard = document.createElement("div");
    folderCard.setAttribute("data-folder-id", "fld-1");
    setRect(folderCard, 20, 20, 120, 160);
    app.appendChild(folderCard);

    for (let i = 0; i < 70; i++) {
      const book = document.createElement("div");
      book.setAttribute("data-book-id", `book-${i}`);
      setRect(book, 20 + (i % 6) * 140, 200 + Math.floor(i / 6) * 40, 120, 160);
      app.appendChild(book);
    }

    const rects = captureVisibleBookRects(app);
    expect(rects.size).toBe(MAX_VISIBLE_BOOK_RECTS);
    expect(rects.size).toBe(56);
    expect(rects.has("f:fld-1")).toBe(true);
    expect(rects.has("b:near-top")).toBe(true);
    expect(rects.has("b:near-bottom")).toBe(true);
    expect(rects.has("f:sidebar-only")).toBe(false);
    expect(rects.has("b:far-top")).toBe(false);
    expect(rects.has("b:far-bottom")).toBe(false);
    expect(captureVisibleBookRects(null).size).toBe(0);
  });
});

describe("SidebarMotionController", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("animates docked open/close with pure translate3d flush seam, right-edge compensation, zero double-count exact-curve card FLIP, and virtualizer guard", async () => {
    const { document, app } = createDomEnv({
      computedStyle: (el) => {
        if (el.className.includes("shelf-view")) return { paddingRight: "20px" };
        if (el.className.includes("shelf-head-zen")) return { paddingRight: "16px" };
        return {};
      },
    });
    const sidebar = document.createElement("aside");
    sidebar.className = "shelf-sidebar";
    const items: HTMLElement[] = [];
    for (let i = 0; i < 4; i++) {
      const item = document.createElement("div");
      item.setAttribute("data-sidebar-item", "");
      sidebar.appendChild(item);
      items.push(item);
    }

    const main = document.createElement("div");
    main.className = "shelf-main-column";
    const headZen = document.createElement("header");
    headZen.className = "shelf-head shelf-head-zen";
    const scroller = document.createElement("div");
    scroller.className = "shelf-view";

    // Card 1: pure translation (same size), reflowed from col 5 row 1 -> col 1 row 2
    const cardA = document.createElement("div");
    cardA.setAttribute("data-book-id", "b1");
    // Card 2: position + size changed (> 1.5px), verifying transform-origin: top left + smooth scale interpolation
    const cardB = document.createElement("div");
    cardB.setAttribute("data-book-id", "b2");
    scroller.append(cardA, cardB);
    main.append(headZen, scroller);

    const toggleBtn = document.createElement("button");
    app.append(sidebar, main, toggleBtn);

    setRect(sidebar, 0, 0, DEFAULT_SIDEBAR_WIDTH_PX, 800);
    setRect(main, DEFAULT_SIDEBAR_WIDTH_PX, 0, 1096, 800);
    setRect(scroller, DEFAULT_SIDEBAR_WIDTH_PX, 48, 1096, 752);

    // Simulate real browser behavior: once main.animate() starts, card.getBoundingClientRect() would include mainStartTx!
    // Measuring cards BEFORE pushAnim(main, ...) must completely avoid this double-count bug.
    let mainAnimStarted = false;
    const afterA = { left: 204, top: 340, width: 120, height: 180 };
    const afterB = { left: 344, top: 340, width: 112, height: 168 };
    cardA.getBoundingClientRect = () =>
      makeRect(afterA.left + (mainAnimStarted ? -DEFAULT_SIDEBAR_WIDTH_PX : 0), afterA.top, afterA.width, afterA.height);
    cardB.getBoundingClientRect = () =>
      makeRect(afterB.left + (mainAnimStarted ? -DEFAULT_SIDEBAR_WIDTH_PX : 0), afterB.top, afterB.width, afterB.height);

    const prevA = makeRect(720, 100, 120, 180);
    const prevB = makeRect(980, 100, 128, 192);
    const prevRects = new Map<string, DOMRect>([
      ["b:b1", prevA],
      ["b:b2", prevB],
    ]);

    const { anims } = installAnimateMock(app, 777.5, (el) => {
      if (el === main) mainAnimStarted = true;
    });
    const controller = new SidebarMotionController();
    const settledCalls: string[] = [];

    try {
      controller.animateToggle(
        true,
        {
          sidebar,
          main,
          toggleBtn,
          scrollContainer: scroller,
          isDrawer: false,
          onSettled: () => {
            // data-sidebar-animating must already be cleaned up BEFORE onSettled fires!
            expect(main.dataset.sidebarAnimating).toBeUndefined();
            settledCalls.push("open");
          },
        },
        prevRects,
      );

      // All WAAPI tracks share the exact same timeline anchor
      expect(anims.length).toBeGreaterThanOrEqual(8);
      expect(anims.every((a) => a.startTime === 777.5)).toBe(true);

      // Virtualizer guard active during docked animation
      expect(main.dataset.sidebarAnimating).toBe("true");
      expect(scroller.closest('[data-sidebar-animating="true"]')).toBe(main);

      // Right-edge clip compensation applied during docked OPEN
      expect(main.style.marginRight).toBe(`-${DEFAULT_SIDEBAR_WIDTH_PX.toFixed(2)}px`);
      expect(scroller.style.boxSizing).toBe("border-box");
      expect(scroller.style.paddingRight).toBe(`${(20 + DEFAULT_SIDEBAR_WIDTH_PX).toFixed(2)}px`);
      expect(headZen.style.boxSizing).toBe("border-box");
      expect(headZen.style.paddingRight).toBe(`${(16 + DEFAULT_SIDEBAR_WIDTH_PX).toFixed(2)}px`);

      // Sidebar and main move with pure translate3d (zero scaleX squish, zero overshoot bounce, strict flush seam)
      const sidebarAnim = anims.find((a) => a.target === sidebar)!;
      const mainAnim = anims.find((a) => a.target === main)!;
      expect(sidebarAnim).toBeDefined();
      expect(mainAnim).toBeDefined();
      expect(sidebarAnim.options).toEqual({ duration: SIDEBAR_OPEN_SPRING.durationMs, easing: "linear" });
      expect(sidebar.style.willChange).toBe("transform");
      expect(main.style.willChange).toBe("transform");

      let prevSeam = -Infinity;
      for (let i = 0; i < sidebarAnim.frames.length; i++) {
        const sStr = String(sidebarAnim.frames[i].transform);
        expect(sStr).not.toContain("scaleX");
        const s = parseTransformValues(sStr);
        const m = parseTransformValues(String(mainAnim.frames[i].transform));
        // Left edge never detaches > 0, no overshoot > 0 on main
        expect(s.tx).toBeLessThanOrEqual(0.01);
        expect(m.tx).toBeLessThanOrEqual(0.01);
        const sidebarRight = s.tx + DEFAULT_SIDEBAR_WIDTH_PX;
        const mainLeft = DEFAULT_SIDEBAR_WIDTH_PX + m.tx;
        expect(Math.abs(sidebarRight - mainLeft)).toBeLessThan(0.05);
        // Strictly monotonic seam progression
        expect(sidebarRight).toBeGreaterThanOrEqual(prevSeam - 0.01);
        prevSeam = sidebarRight;
      }

      // Sidebar items stagger by 12ms
      const itemAnims = items.map((el) => anims.find((a) => a.target === el));
      expect(itemAnims.every(Boolean)).toBe(true);
      expect(itemAnims.map((a) => a!.options?.delay)).toEqual([
        0,
        SIDEBAR_ITEM_STAGGER_MS,
        SIDEBAR_ITEM_STAGGER_MS * 2,
        SIDEBAR_ITEM_STAGGER_MS * 3,
      ]);

      // Card A FLIP: driven along the EXACT SAME sampled curve as main, zero frame-0 jump, strictly monotonic
      const cardAAnim = anims.find((a) => a.target === cardA)!;
      expect(cardAAnim).toBeDefined();
      expect(cardAAnim.options).toEqual({ duration: SIDEBAR_OPEN_SPRING.durationMs, easing: "linear" });
      expect(cardAAnim.frames.length).toBe(mainAnim.frames.length);
      expect(cardA.style.transformOrigin).toBe("");

      let prevVisualLeftA = Infinity;
      let prevVisualTopA = -Infinity;
      for (let i = 0; i < cardAAnim.frames.length; i++) {
        const p = DEFAULT_OPEN_CURVE[i];
        const m = parseTransformValues(String(mainAnim.frames[i].transform));
        const c = parseTransformValues(String(cardAAnim.frames[i].transform));
        const visualLeft = afterA.left + m.tx + c.tx;
        const visualTop = afterA.top + c.ty;
        const expectedLeft = prevA.left + (afterA.left - prevA.left) * p;
        const expectedTop = prevA.top + (afterA.top - prevA.top) * p;
        expect(Math.abs(visualLeft - expectedLeft)).toBeLessThan(0.05);
        expect(Math.abs(visualTop - expectedTop)).toBeLessThan(0.05);
        // Strictly monotonic toward target (left decreases 720 -> 204, top increases 100 -> 340)
        expect(visualLeft).toBeLessThanOrEqual(prevVisualLeftA + 0.02);
        expect(visualTop).toBeGreaterThanOrEqual(prevVisualTopA - 0.02);
        prevVisualLeftA = visualLeft;
        prevVisualTopA = visualTop;
      }

      // Card B FLIP: also interpolates scale(sx, sy) with transform-origin: top left along the exact same curve
      const cardBAnim = anims.find((a) => a.target === cardB)!;
      expect(cardBAnim).toBeDefined();
      expect(cardB.style.transformOrigin).toBe("top left");
      const cardBStart = parseTransformValues(String(cardBAnim.frames[0].transform));
      expect(afterB.width * cardBStart.sx).toBeCloseTo(prevB.width, 1);
      expect(afterB.height * cardBStart.sy).toBeCloseTo(prevB.height, 1);
      const cardBEnd = parseTransformValues(String(cardBAnim.frames[cardBAnim.frames.length - 1].transform));
      expect(cardBEnd).toEqual({ tx: 0, ty: 0, sx: 1, sy: 1 });

      // Settling restores all temporary styles, clears data-sidebar-animating, marks warmed, and invokes onSettled
      for (const a of anims) a.finish();
      await new Promise((r) => setTimeout(r, 0));
      expect(controller.isWarmed).toBe(true);
      expect(settledCalls).toEqual(["open"]);
      expect(main.dataset.sidebarAnimating).toBeUndefined();
      expect(main.style.marginRight).toBe("");
      expect(scroller.style.paddingRight).toBe("");
      expect(scroller.style.boxSizing).toBe("");
      expect(headZen.style.paddingRight).toBe("");
      expect(headZen.style.boxSizing).toBe("");
      expect(sidebar.style.willChange).toBe("");
      expect(main.style.willChange).toBe("");
      expect(cardB.style.transformOrigin).toBe("");

      // Closing in docked mode: NO right-edge compensation, flush seam, monotonic close, virtualizer guard + onSettled
      anims.length = 0;
      setRect(sidebar, 0, 0, 0, 800);
      setRect(main, 0, 0, 1280, 800);
      controller.animateToggle(false, {
        sidebar,
        main,
        toggleBtn,
        scrollContainer: scroller,
        isDrawer: false,
        onSettled: () => settledCalls.push("close"),
      });
      expect(anims.every((a) => a.startTime === 777.5)).toBe(true);
      expect(main.dataset.sidebarAnimating).toBe("true");
      expect(main.style.marginRight).toBe("");
      expect(scroller.style.paddingRight).toBe("");
      expect(headZen.style.paddingRight).toBe("");

      const closeSidebarAnim = anims.find((a) => a.target === sidebar)!;
      const closeMainAnim = anims.find((a) => a.target === main)!;
      expect(closeSidebarAnim).toBeDefined();
      expect(closeMainAnim).toBeDefined();
      expect(sidebar.style.position).toBe("absolute");
      expect(sidebar.style.pointerEvents).toBe("none");

      let prevCloseSeam = Infinity;
      for (let i = 0; i < closeSidebarAnim.frames.length; i++) {
        const s = parseTransformValues(String(closeSidebarAnim.frames[i].transform));
        const m = parseTransformValues(String(closeMainAnim.frames[i].transform));
        const sidebarRight = s.tx + DEFAULT_SIDEBAR_WIDTH_PX;
        expect(Math.abs(sidebarRight - m.tx)).toBeLessThan(0.05);
        expect(sidebarRight).toBeLessThanOrEqual(prevCloseSeam + 0.01);
        prevCloseSeam = sidebarRight;
      }

      for (const a of anims) a.finish();
      await new Promise((r) => setTimeout(r, 0));
      expect(settledCalls).toEqual(["open", "close"]);
      expect(main.dataset.sidebarAnimating).toBeUndefined();
      expect(sidebar.style.willChange).toBe("");
      expect(sidebar.style.position).toBe("");
      expect(sidebar.style.pointerEvents).toBe("");
      expect(main.style.willChange).toBe("");
    } finally {
      controller.dispose();
    }
  });

  it("gates shelfVirtualizer geometry measurements while data-sidebar-animating is active", () => {
    const { document, app } = createDomEnv({
      computedStyle: (el) => {
        if (el.className.includes("shelf-book-grid")) {
          return { gridTemplateColumns: "120px 120px", rowGap: "16px", zoom: "1" };
        }
        return { zoom: "1", transform: "none" };
      },
    });

    const main = document.createElement("div");
    main.className = "shelf-main-column";
    const container = document.createElement("div");
    container.className = "shelf-view";

    // Grid DOM
    const prefix = document.createElement("div");
    prefix.className = "shelf-book-prefix";
    const grid = document.createElement("div");
    grid.className = "shelf-book-grid";
    const card = document.createElement("div");
    card.className = "shelf-card";
    grid.appendChild(card);
    prefix.appendChild(grid);

    // List DOM
    const table = document.createElement("table");
    const tbody = document.createElement("tbody");
    const startRow = document.createElement("tr");
    startRow.className = "shelf-table-book-start";
    const bookRow = document.createElement("tr");
    bookRow.className = "shelf-table-row";
    tbody.append(startRow, bookRow);
    table.appendChild(tbody);

    container.append(prefix, table);
    main.appendChild(container);
    app.appendChild(main);

    Object.defineProperty(container, "scrollTop", { value: 0, configurable: true });
    setRect(container, 0, 0, 1000, 800);
    setRect(prefix, 0, 40, 1000, 400);
    setRect(card, 0, 40, 120, 180);
    setRect(startRow, 0, 40, 1000, 1);
    setRect(bookRow, 0, 40, 1000, 60);

    // Normal measurement succeeds
    expect(measureShelfGridGeometry(container)).not.toBeNull();
    expect(measureShelfListGeometry(container)).not.toBeNull();

    // While sidebar is animating, both skip cleanly (returning null so virtualizer preserves geometryRef.current)
    main.dataset.sidebarAnimating = "true";
    expect(measureShelfGridGeometry(container)).toBeNull();
    expect(measureShelfListGeometry(container)).toBeNull();

    // After cleanup, measurement resumes immediately
    delete main.dataset.sidebarAnimating;
    expect(measureShelfGridGeometry(container)).not.toBeNull();
    expect(measureShelfListGeometry(container)).not.toBeNull();
  });

  it("animates narrow tablet drawer mode without touching main or setting sidebarAnimating", () => {
    const { document, app } = createDomEnv({ innerWidth: 768, innerHeight: 1024 });
    const sidebar = document.createElement("aside");
    const main = document.createElement("div");
    const scrim = document.createElement("div");
    app.append(sidebar, main, scrim);
    setRect(sidebar, 0, 0, 184, 1024);

    const { anims } = installAnimateMock(app, 100);
    const controller = new SidebarMotionController();

    try {
      controller.animateToggle(true, { sidebar, main, scrim, isDrawer: true });
      expect(anims.some((a) => a.target === sidebar)).toBe(true);
      expect(anims.some((a) => a.target === scrim)).toBe(true);
      expect(anims.some((a) => a.target === main)).toBe(false);
      expect(main.dataset.sidebarAnimating).toBeUndefined();
      expect(main.style.marginRight).toBe("");
    } finally {
      controller.dispose();
    }
  });

  it("handles rapid mid-flight interruptions using DOMMatrixReadOnly without throwing or jumping", async () => {
    let mainComputedTransform = "none";
    const { document, app } = createDomEnv({
      computedStyle: (el) => (el.className === "shelf-main-column" ? { transform: mainComputedTransform } : {}),
    });

    class FakeDOMMatrixReadOnly {
      readonly m11: number;
      readonly m41: number;
      readonly m42: number;
      constructor(init?: string) {
        const m = init?.match(/matrix\(([^)]+)\)/);
        const vals = m ? m[1].split(",").map((v) => Number.parseFloat(v.trim())) : [1, 0, 0, 1, 0, 0];
        this.m11 = vals[0] ?? 1;
        this.m41 = vals[4] ?? 0;
        this.m42 = vals[5] ?? 0;
      }
    }
    vi.stubGlobal("DOMMatrixReadOnly", FakeDOMMatrixReadOnly);

    const sidebar = document.createElement("aside");
    const main = document.createElement("div");
    main.className = "shelf-main-column";
    app.append(sidebar, main);
    setRect(sidebar, 0, 0, 184, 800);
    setRect(main, 184, 0, 1096, 800);

    const { anims } = installAnimateMock(app, 250);
    const controller = new SidebarMotionController();
    const settled = vi.fn();

    try {
      // Open starts
      controller.animateToggle(true, { sidebar, main, isDrawer: false, onSettled: settled });
      const openBatch = [...anims];
      expect(openBatch.length).toBeGreaterThan(0);

      // Mid-flight at halfway open (main at -92px relative to open layout -> visual seam at +92px)
      mainComputedTransform = "matrix(1, 0, 0, 1, -92, 0)";
      anims.length = 0;

      // Rapid reverse click -> close takes over smoothly from +92px instead of snapping to +184px
      expect(() => {
        controller.animateToggle(false, { sidebar, main, isDrawer: false });
      }).not.toThrow();

      expect(openBatch.every((a) => a.cancelled)).toBe(true);
      // Interrupted runs suppress onSettled so spam clicks don't trigger mid-flight virtualizer remeasures
      expect(settled).toHaveBeenCalledTimes(0);
      const closeMainAnim = anims.find((a) => a.target === main);
      expect(closeMainAnim).toBeDefined();
      const firstCloseMain = parseTransformValues(String(closeMainAnim!.frames[0].transform));
      expect(firstCloseMain.tx).toBeCloseTo(92, 1);

      // Rapid reverse click again -> open takes over smoothly from +46px
      mainComputedTransform = "matrix(1, 0, 0, 1, 46, 0)";
      anims.length = 0;
      expect(() => {
        controller.animateToggle(true, { sidebar, main, isDrawer: false, onSettled: settled });
      }).not.toThrow();

      const reopenMainAnim = anims.find((a) => a.target === main);
      expect(reopenMainAnim).toBeDefined();
      const firstReopenMain = parseTransformValues(String(reopenMainAnim!.frames[0].transform));
      // New open layout has main at 184px, so visual 46px => mainTx = 46 - 184 = -138px
      expect(firstReopenMain.tx).toBeCloseTo(-138, 1);

      // Final interrupting animation calls onSettled once upon natural completion
      for (const a of anims) a.finish();
      await new Promise((r) => setTimeout(r, 0));
      expect(settled).toHaveBeenCalledTimes(1);
    } finally {
      controller.dispose();
    }
  });

  it("skips animations cleanly when reduced motion is active", () => {
    const { document, app } = createDomEnv();
    document.documentElement.dataset.motion = "reduced";

    const sidebar = document.createElement("aside");
    const main = document.createElement("div");
    app.append(sidebar, main);
    setRect(sidebar, 0, 0, 184, 800);

    const { anims } = installAnimateMock(app);
    const controller = new SidebarMotionController();

    try {
      controller.warmup(sidebar);
      controller.animateToggle(true, { sidebar, main, isDrawer: false });
      controller.animateToggle(false, { sidebar, main, isDrawer: false });
      expect(anims).toHaveLength(0);
      expect(sidebar.style.willChange).toBe("");
      expect(main.style.willChange).toBe("");
      expect(main.dataset.sidebarAnimating).toBeUndefined();
    } finally {
      delete document.documentElement.dataset.motion;
      controller.dispose();
    }
  });

  it("supports left-edge swipe open/close in drawer mode", () => {
    const { window, document, app } = createDomEnv({ innerWidth: 768, innerHeight: 1024 });
    const sidebar = document.createElement("aside");
    const scrim = document.createElement("div");
    app.append(sidebar, scrim);
    setRect(app, 0, 0, 768, 1024);
    setRect(sidebar, 0, 0, 184, 1024);

    installAnimateMock(app);
    const controller = new SidebarMotionController();

    try {
      let isOpen = false;
      const calls: boolean[] = [];
      const detach = controller.attachEdgeSwipe(app, {
        enabled: () => true,
        isOpen: () => isOpen,
        getSidebar: () => sidebar,
        getScrim: () => scrim,
        onSetOpen: (next) => {
          isOpen = next;
          calls.push(next);
        },
      });

      const dispatchPointer = (type: string, clientX: number, clientY: number, timeStamp: number) => {
        const ev = Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), {
          pointerId: 1,
          pointerType: "touch",
          isPrimary: true,
          clientX,
          clientY,
          timeStamp,
        });
        app.dispatchEvent(ev);
      };

      // Swipe starting outside 24px edge zone is ignored when closed
      dispatchPointer("pointerdown", 60, 200, 10);
      dispatchPointer("pointermove", 180, 200, 30);
      dispatchPointer("pointerup", 180, 200, 40);
      expect(calls).toEqual([]);

      // Swipe from left edge (x=10 <= 24) past threshold opens drawer
      dispatchPointer("pointerdown", 10, 200, 100);
      dispatchPointer("pointermove", 40, 202, 120);
      dispatchPointer("pointermove", 120, 204, 150);
      dispatchPointer("pointerup", 120, 204, 160);
      expect(calls).toEqual([true]);

      // Swipe left while open closes drawer
      dispatchPointer("pointerdown", 160, 200, 300);
      dispatchPointer("pointermove", 130, 200, 320);
      dispatchPointer("pointermove", 40, 200, 350);
      dispatchPointer("pointerup", 40, 200, 360);
      expect(calls).toEqual([true, false]);

      detach();
    } finally {
      controller.dispose();
    }
  });

  it("performs real on-screen GPU paint prewarm (opacity 0.001, 150ms hold) for collapsed sidebar, up to 12 items, active bar, main, scrim, and up to 32 visible cards", async () => {
    const { document, app } = createDomEnv({
      innerWidth: 1280,
      innerHeight: 800,
      computedStyle: (el) => {
        if (el.className.includes("is-collapsed")) {
          return { display: "none", visibility: "visible", opacity: "1" };
        }
        if (el.className.includes("scrim")) {
          return { opacity: "0", display: "block" };
        }
        return {};
      },
    });

    const sidebar = document.createElement("aside");
    sidebar.className = "shelf-sidebar is-collapsed";
    const activeBar = document.createElement("span");
    activeBar.className = "shelf-sidebar-active-bar";
    activeBar.style.transform = "translate3d(0px, 42.00px, 0px) scaleY(20.000)";
    sidebar.appendChild(activeBar);

    const sidebarItems: HTMLElement[] = [];
    for (let i = 0; i < 16; i++) {
      const item = document.createElement("div");
      item.setAttribute("data-sidebar-item", "");
      sidebar.appendChild(item);
      sidebarItems.push(item);
    }

    const main = document.createElement("div");
    main.className = "shelf-main-column";
    const scroller = document.createElement("div");
    scroller.className = "shelf-view";
    setRect(scroller, 0, 0, 1280, 800);

    // 40 visible .shelf-card nodes + 1 offscreen .shelf-card node => must warm exactly 32 visible cards
    const visibleCards: HTMLElement[] = [];
    for (let i = 0; i < 40; i++) {
      const card = document.createElement("div");
      card.className = "shelf-card";
      setRect(card, 20 + (i % 8) * 140, 20 + Math.floor(i / 8) * 120, 120, 160);
      scroller.appendChild(card);
      visibleCards.push(card);
    }
    const offscreenCard = document.createElement("div");
    offscreenCard.className = "shelf-card";
    setRect(offscreenCard, 20, 1200, 120, 160);
    scroller.appendChild(offscreenCard);

    main.appendChild(scroller);
    const scrim = document.createElement("div");
    scrim.className = "shelf-sidebar-scrim";
    app.append(sidebar, main, scrim);

    const { anims } = installAnimateMock(app);
    const controller = new SidebarMotionController();

    try {
      // Executes promptly/synchronously without nested requestIdleCallback delay
      controller.warmup(sidebar, main, scrim, scroller);

      // Not marked warmed until warmup actually finishes
      expect(controller.isWarmed).toBe(false);

      // Collapsed sidebar is primed ON-SCREEN at opacity 0.001 so Blink/WebView2 really rasterizes it
      expect(sidebar.style.position).toBe("fixed");
      expect(sidebar.style.top).toBe("0px");
      expect(sidebar.style.bottom).toBe("0px");
      expect(sidebar.style.left).toBe("0px");
      expect(sidebar.style.width).toBe(`${DEFAULT_SIDEBAR_WIDTH_PX}px`);
      expect(sidebar.style.display).toBe("flex");
      expect(sidebar.style.visibility).toBe("visible");
      expect(sidebar.style.opacity).toBe("0.001");
      expect(sidebar.style.pointerEvents).toBe("none");
      expect(sidebar.style.zIndex).toBe("var(--z-ui-warmup, 400)");

      // Hold duration is 150ms across all warmup animations
      expect(SIDEBAR_WARMUP_HOLD_MS).toBe(150);
      expect(anims.every((a) => a.options?.duration === 150)).toBe(true);

      // Targets warmed: sidebar, up to 12 items, activeBar, main, scrim, and 32 visible cards (not offscreenCard)
      expect(anims.some((a) => a.target === sidebar)).toBe(true);
      expect(anims.filter((a) => sidebarItems.includes(a.target as HTMLElement))).toHaveLength(12);
      expect(anims.some((a) => a.target === activeBar)).toBe(true);
      expect(anims.some((a) => a.target === main)).toBe(true);
      expect(anims.some((a) => a.target === scrim)).toBe(true);
      expect(anims.filter((a) => visibleCards.includes(a.target as HTMLElement))).toHaveLength(32);
      expect(anims.some((a) => a.target === offscreenCard)).toBe(false);

      // Active bar warmup preserves its existing Y offset
      const barWarm = anims.find((a) => a.target === activeBar)!;
      expect(String(barWarm.frames[1].transform)).toBe("translate3d(0px, 42.00px, 0px) scaleY(20.000)");

      // Completing warmup restores all temporary inline styles and marks isWarmed = true
      for (const a of anims) a.finish();
      await new Promise((r) => setTimeout(r, 0));
      expect(controller.isWarmed).toBe(true);
      expect(sidebar.style.position).toBe("");
      expect(sidebar.style.top).toBe("");
      expect(sidebar.style.bottom).toBe("");
      expect(sidebar.style.left).toBe("");
      expect(sidebar.style.width).toBe("");
      expect(sidebar.style.display).toBe("");
      expect(sidebar.style.visibility).toBe("");
      expect(sidebar.style.opacity).toBe("");
      expect(sidebar.style.pointerEvents).toBe("");
      expect(sidebar.style.zIndex).toBe("");

      // Calling warmup again after completion is a no-op
      anims.length = 0;
      controller.warmup(sidebar, main, scrim, scroller);
      expect(anims).toHaveLength(0);
    } finally {
      controller.dispose();
    }
  });

  it("cancels in-flight warmup cleanly without marking warmed so retry works, and restores styles immediately on user toggle", async () => {
    const { document, app } = createDomEnv({
      computedStyle: (el) => (el.className.includes("is-collapsed") ? { display: "none" } : {}),
    });

    const sidebar = document.createElement("aside");
    sidebar.className = "shelf-sidebar is-collapsed";
    const main = document.createElement("div");
    app.append(sidebar, main);
    setRect(sidebar, 0, 0, 184, 800);
    setRect(main, 184, 0, 1096, 800);

    const { anims } = installAnimateMock(app);
    const controller = new SidebarMotionController();

    try {
      // Case 1: Early cancel (e.g. idle gate yield) leaves isWarmed === false so retry succeeds later
      controller.warmup(sidebar, main);
      const firstBatch = [...anims];
      expect(firstBatch.length).toBeGreaterThanOrEqual(2);
      expect(sidebar.style.opacity).toBe("0.001");

      expect(controller.cancelWarmup()).toBe(true);
      expect(firstBatch.every((a) => a.cancelled)).toBe(true);
      expect(sidebar.style.opacity).toBe("");
      expect(sidebar.style.position).toBe("");
      await new Promise((r) => setTimeout(r, 0));
      expect(controller.isWarmed).toBe(false);

      // Retry starts a fresh warmup batch
      anims.length = 0;
      controller.warmup(sidebar, main);
      const secondBatch = [...anims];
      expect(secondBatch.length).toBeGreaterThanOrEqual(2);
      expect(sidebar.style.opacity).toBe("0.001");

      // Case 2: User clicks toggle while warmup is in-flight -> cancels warmup and restores styles immediately
      sidebar.className = "shelf-sidebar";
      controller.animateToggle(true, { sidebar, main, isDrawer: false });

      expect(secondBatch.every((a) => a.cancelled)).toBe(true);
      expect(sidebar.style.opacity).toBe("");
      expect(sidebar.style.left).toBe("");
      expect(sidebar.style.visibility).toBe("");
      expect(sidebar.style.position).toBe("");
      expect(sidebar.style.zIndex).toBe("");
    } finally {
      controller.dispose();
    }
  });
});

describe("animateStatusIndicator", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("positions immediately on first call or reduced motion, and glides with GPU translate3d+scaleX spring on switch", () => {
    const { document, app } = createDomEnv();
    const tablist = document.createElement("div");
    const btn1 = document.createElement("button");
    const btn2 = document.createElement("button");
    const indicator = document.createElement("span");
    tablist.append(btn1, btn2, indicator);
    app.appendChild(tablist);

    setRect(tablist, 100, 0, 500, 36);
    setRect(btn1, 110, 0, 48, 36);
    setRect(btn2, 230, 0, 72, 36);
    Object.defineProperty(tablist, "scrollLeft", { value: 0, configurable: true });
    Object.defineProperty(tablist, "clientLeft", { value: 0, configurable: true });

    const { anims } = installAnimateMock(app, 300);

    // First positioning jumps immediately without animating from 0
    animateStatusIndicator(tablist, indicator, btn1);
    expect(anims).toHaveLength(0);
    expect(indicator.style.transform).toBe("translate3d(10.00px, 0px, 0px) scaleX(48.000)");
    expect(indicator.style.opacity).toBe("1");

    // Switching tabs triggers underdamped spring with mid-flight stretch
    animateStatusIndicator(tablist, indicator, btn2);
    expect(anims).toHaveLength(1);
    expect(anims[0].startTime).toBe(300);
    const widths = anims[0].frames.map((f) => parseTransformValues(String(f.transform)).sx);
    expect(Math.max(...widths)).toBeGreaterThan(72);
    expect(indicator.style.transform).toBe("translate3d(130.00px, 0px, 0px) scaleX(72.000)");
    expect(indicator.style.willChange).toBe("transform");

    // Rapid switch cancels previous animation cleanly without throwing
    animateStatusIndicator(tablist, indicator, btn1);
    expect(anims).toHaveLength(2);
    expect(anims[0].cancelled).toBe(true);
    anims[1].finish();

    // Immediate flag skips animation
    anims.length = 0;
    animateStatusIndicator(tablist, indicator, btn1, true);
    expect(anims).toHaveLength(0);
    expect(indicator.style.transform).toBe("translate3d(10.00px, 0px, 0px) scaleX(48.000)");
    expect(indicator.style.willChange).toBe("");

    // Reduced motion skips animation
    document.documentElement.dataset.motion = "reduced";
    animateStatusIndicator(tablist, indicator, btn2);
    expect(anims).toHaveLength(0);
    expect(indicator.style.transform).toBe("translate3d(130.00px, 0px, 0px) scaleX(72.000)");
    delete document.documentElement.dataset.motion;
  });
});
