import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CLOSE_CURVE,
  DEFAULT_OPEN_CURVE,
  DEFAULT_SIDEBAR_WIDTH_PX,
  MAX_VISIBLE_BOOK_RECTS,
  SIDEBAR_CLOSE_SPRING,
  SIDEBAR_ITEM_STAGGER_MS,
  SIDEBAR_OPEN_SPRING,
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

function installAnimateMock(root: HTMLElement, timelineNow = 420.25) {
  const anims: RecordedAnim[] = [];
  const attach = (el: Element) => {
    (el as unknown as { animate: unknown }).animate = (
      frames: Keyframe[],
      options?: KeyframeAnimationOptions,
    ) => {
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

function parseTransformValues(transform: string): { tx: number; sx: number } {
  const txMatch = transform.match(/translate3d\(([-\d.]+)px/);
  const sxMatch = transform.match(/scaleX\(([-\d.]+)\)/);
  return {
    tx: txMatch ? Number.parseFloat(txMatch[1]) : 0,
    sx: sxMatch ? Number.parseFloat(sxMatch[1]) : 1,
  };
}

describe("sidebarMotion spring physics", () => {
  it("models underdamped Q-bounce opening spring (stiffness=320, damping=24, zeta~0.67, ~380ms)", () => {
    const zeta = springDampingRatio(SIDEBAR_OPEN_SPRING);
    expect(zeta).toBeGreaterThan(0.64);
    expect(zeta).toBeLessThan(0.71);
    expect(SIDEBAR_OPEN_SPRING.durationMs).toBe(380);

    const curve = sampleSpringCurve(SIDEBAR_OPEN_SPRING);
    expect(curve.length).toBeGreaterThanOrEqual(49);
    expect(curve[0]).toBe(0);
    expect(curve[curve.length - 1]).toBe(1);

    const peak = Math.max(...curve);
    const peakIndex = curve.indexOf(peak);
    // Clear underdamped overshoot past 1.0 in mid-to-late flight, settling back to 1.0
    expect(peak).toBeGreaterThan(1.03);
    expect(peak).toBeLessThan(1.08);
    expect(peakIndex).toBeGreaterThan(Math.floor(curve.length * 0.45));
    expect(peakIndex).toBeLessThan(curve.length - 1);
  });

  it("models high-damping crisp closing spring (stiffness=420, damping=34, ~260ms) with minimal overshoot", () => {
    const openZeta = springDampingRatio(SIDEBAR_OPEN_SPRING);
    const closeZeta = springDampingRatio(SIDEBAR_CLOSE_SPRING);
    expect(closeZeta).toBeGreaterThan(openZeta);
    expect(closeZeta).toBeGreaterThan(0.8);
    expect(SIDEBAR_CLOSE_SPRING.durationMs).toBe(260);
    expect(SIDEBAR_CLOSE_SPRING.durationMs).toBeLessThan(SIDEBAR_OPEN_SPRING.durationMs);

    const openPeak = Math.max(...sampleSpringCurve(SIDEBAR_OPEN_SPRING));
    const closeCurve = sampleSpringCurve(SIDEBAR_CLOSE_SPRING);
    const closePeak = Math.max(...closeCurve);

    expect(closeCurve[0]).toBe(0);
    expect(closeCurve[closeCurve.length - 1]).toBe(1);
    // Closing stays crisp with < 1% overshoot and far tighter than opening
    expect(closePeak).toBeLessThan(1.01);
    expect(closePeak - 1).toBeLessThan((openPeak - 1) * 0.25);

    // Precomputed zero-velocity curves match sampleSpringCurve exactly
    expect([...DEFAULT_OPEN_CURVE]).toEqual(sampleSpringCurve(SIDEBAR_OPEN_SPRING));
    expect([...DEFAULT_CLOSE_CURVE]).toEqual(sampleSpringCurve(SIDEBAR_CLOSE_SPRING));
  });
});

describe("captureVisibleBookRects", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("captures visible [data-book-id] and [data-folder-id] cards, ignores offscreen/sidebar items, and caps at 40", () => {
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

    // Offscreen card above viewport
    const offscreen = document.createElement("div");
    offscreen.setAttribute("data-book-id", "offscreen-top");
    setRect(offscreen, 20, -300, 120, 180);
    app.appendChild(offscreen);

    // 1 visible folder card + 65 visible book cards => must cap strictly at 40
    const folderCard = document.createElement("div");
    folderCard.setAttribute("data-folder-id", "fld-1");
    setRect(folderCard, 20, 20, 120, 160);
    app.appendChild(folderCard);

    for (let i = 0; i < 65; i++) {
      const book = document.createElement("div");
      book.setAttribute("data-book-id", `book-${i}`);
      setRect(book, 20 + (i % 6) * 140, 200 + Math.floor(i / 6) * 40, 120, 160);
      app.appendChild(book);
    }

    const rects = captureVisibleBookRects(app);
    expect(rects.size).toBe(MAX_VISIBLE_BOOK_RECTS);
    expect(rects.size).toBe(40);
    expect(rects.has("f:fld-1")).toBe(true);
    expect(rects.has("f:sidebar-only")).toBe(false);
    expect(rects.has("b:offscreen-top")).toBe(false);
    expect(captureVisibleBookRects(null).size).toBe(0);
  });
});

describe("SidebarMotionController", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("animates docked open/close with synchronized startTime, flush sidebar/main seam, 12ms item stagger, FLIP cards, and cleans will-change", async () => {
    const { document, app } = createDomEnv();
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
    const card = document.createElement("div");
    card.setAttribute("data-book-id", "b1");
    main.appendChild(card);

    const toggleBtn = document.createElement("button");
    app.append(sidebar, main, toggleBtn);

    setRect(sidebar, 0, 0, DEFAULT_SIDEBAR_WIDTH_PX, 800);
    setRect(main, DEFAULT_SIDEBAR_WIDTH_PX, 0, 1096, 800);
    // Card reflowed from col 5 row 1 to col 1 row 2
    setRect(card, 204, 340, 120, 180);

    const prevRects = new Map<string, DOMRect>([["b:b1", makeRect(720, 100, 120, 180)]]);
    const { anims } = installAnimateMock(app, 777.5);
    const controller = new SidebarMotionController();

    try {
      controller.animateToggle(
        true,
        { sidebar, main, toggleBtn, scrollContainer: main, isDrawer: false },
        prevRects,
      );

      // All WAAPI tracks share the exact same timeline anchor
      expect(anims.length).toBeGreaterThanOrEqual(7);
      expect(anims.every((a) => a.startTime === 777.5)).toBe(true);

      // Sidebar has left-anchored elastic scaleX(0.94 -> >1.01 -> 1) and never detaches left edge (>0)
      const sidebarAnim = anims.find((a) => a.target === sidebar);
      const mainAnim = anims.find((a) => a.target === main);
      expect(sidebarAnim).toBeDefined();
      expect(mainAnim).toBeDefined();
      expect(sidebar.style.transformOrigin).toBe("left center");
      expect(sidebar.style.willChange).toBe("transform");
      expect(main.style.willChange).toBe("transform");

      const firstSidebar = parseTransformValues(String(sidebarAnim!.frames[0].transform));
      expect(firstSidebar.sx).toBeCloseTo(0.94, 2);

      let maxSx = 0;
      let maxMainTx = -Infinity;
      for (let i = 0; i < sidebarAnim!.frames.length; i++) {
        const s = parseTransformValues(String(sidebarAnim!.frames[i].transform));
        const m = parseTransformValues(String(mainAnim!.frames[i].transform));
        maxSx = Math.max(maxSx, s.sx);
        maxMainTx = Math.max(maxMainTx, m.tx);
        // Left edge never exposes a bezel gap
        expect(s.tx).toBeLessThanOrEqual(0.01);
        // Right edge of sidebar meets left edge of main flush at every single frame
        const sidebarRight = s.tx + DEFAULT_SIDEBAR_WIDTH_PX * s.sx;
        const mainLeft = DEFAULT_SIDEBAR_WIDTH_PX + m.tx;
        expect(Math.abs(sidebarRight - mainLeft)).toBeLessThan(0.15);
      }
      expect(maxSx).toBeGreaterThan(1.01);
      expect(maxMainTx).toBeGreaterThan(1);

      // Sidebar items stagger by 12ms
      const itemAnims = items.map((el) => anims.find((a) => a.target === el));
      expect(itemAnims.every(Boolean)).toBe(true);
      expect(itemAnims.map((a) => a!.options?.delay)).toEqual([
        0,
        SIDEBAR_ITEM_STAGGER_MS,
        SIDEBAR_ITEM_STAGGER_MS * 2,
        SIDEBAR_ITEM_STAGGER_MS * 3,
      ]);

      // Card FLIP compensates for main's inherited -184px start transform so visual start matches prevRect
      const cardAnim = anims.find((a) => a.target === card);
      expect(cardAnim).toBeDefined();
      const cardStart = String(cardAnim!.frames[0].transform);
      expect(cardStart).toContain("700.00px");
      expect(cardStart).toContain("-240.00px");

      // Settling clears will-change and temporary transform-origin cleanly
      for (const a of anims) a.finish();
      await new Promise((r) => setTimeout(r, 0));
      expect(sidebar.style.willChange).toBe("");
      expect(main.style.willChange).toBe("");
      expect(sidebar.style.transformOrigin).toBe("");

      // Closing in docked mode keeps flush seam and cleans temporary exit styles on settle
      anims.length = 0;
      setRect(sidebar, 0, 0, 0, 800);
      setRect(main, 0, 0, 1280, 800);
      controller.animateToggle(false, { sidebar, main, toggleBtn, isDrawer: false });
      expect(anims.every((a) => a.startTime === 777.5)).toBe(true);
      const closeSidebarAnim = anims.find((a) => a.target === sidebar);
      const closeMainAnim = anims.find((a) => a.target === main);
      expect(closeSidebarAnim).toBeDefined();
      expect(closeMainAnim).toBeDefined();
      expect(sidebar.style.position).toBe("absolute");
      expect(sidebar.style.pointerEvents).toBe("none");
      for (let i = 0; i < closeSidebarAnim!.frames.length; i++) {
        const s = parseTransformValues(String(closeSidebarAnim!.frames[i].transform));
        const m = parseTransformValues(String(closeMainAnim!.frames[i].transform));
        const sidebarRight = s.tx + DEFAULT_SIDEBAR_WIDTH_PX;
        expect(Math.abs(sidebarRight - m.tx)).toBeLessThan(0.15);
      }

      for (const a of anims) a.finish();
      await new Promise((r) => setTimeout(r, 0));
      expect(sidebar.style.willChange).toBe("");
      expect(sidebar.style.position).toBe("");
      expect(sidebar.style.pointerEvents).toBe("");
      expect(main.style.willChange).toBe("");
    } finally {
      controller.dispose();
    }
  });

  it("animates narrow tablet drawer mode without touching main", async () => {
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
    } finally {
      controller.dispose();
    }
  });

  it("handles rapid mid-flight interruptions using DOMMatrixReadOnly without throwing or jumping", () => {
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

    try {
      // Open starts
      controller.animateToggle(true, { sidebar, main, isDrawer: false });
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
      const closeMainAnim = anims.find((a) => a.target === main);
      expect(closeMainAnim).toBeDefined();
      const firstCloseMain = parseTransformValues(String(closeMainAnim!.frames[0].transform));
      expect(firstCloseMain.tx).toBeCloseTo(92, 1);

      // Rapid reverse click again -> open takes over smoothly from +46px
      mainComputedTransform = "matrix(1, 0, 0, 1, 46, 0)";
      anims.length = 0;
      expect(() => {
        controller.animateToggle(true, { sidebar, main, isDrawer: false });
      }).not.toThrow();

      const reopenMainAnim = anims.find((a) => a.target === main);
      expect(reopenMainAnim).toBeDefined();
      const firstReopenMain = parseTransformValues(String(reopenMainAnim!.frames[0].transform));
      // New open layout has main at 184px, so visual 46px => mainTx = 46 - 184 = -138px
      expect(firstReopenMain.tx).toBeCloseTo(-138, 1);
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
    } finally {
      delete document.documentElement.dataset.motion;
      controller.dispose();
    }
  });

  it("runs idle GPU warmup once and supports left-edge swipe open/close", async () => {
    vi.useFakeTimers();
    const { window, document, app } = createDomEnv({ innerWidth: 768, innerHeight: 1024 });
    const sidebar = document.createElement("aside");
    const item = document.createElement("div");
    item.setAttribute("data-sidebar-item", "");
    sidebar.appendChild(item);
    const scrim = document.createElement("div");
    app.append(sidebar, scrim);
    setRect(app, 0, 0, 768, 1024);
    setRect(sidebar, 0, 0, 184, 1024);

    const { anims } = installAnimateMock(app);
    const controller = new SidebarMotionController();

    try {
      controller.warmup(sidebar);
      await vi.advanceTimersByTimeAsync(120);
      expect(anims.some((a) => a.target === sidebar)).toBe(true);
      expect(anims.some((a) => a.target === item)).toBe(true);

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
      vi.useRealTimers();
    }
  });

  it("warms display:none sidebar offscreen along with main, scrim, and active bar, then restores inline styles cleanly", async () => {
    vi.useFakeTimers();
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
    const item = document.createElement("div");
    item.setAttribute("data-sidebar-item", "");
    sidebar.append(activeBar, item);

    const main = document.createElement("div");
    main.className = "shelf-main-column";
    const scrim = document.createElement("div");
    scrim.className = "shelf-sidebar-scrim";
    app.append(sidebar, main, scrim);

    const { anims } = installAnimateMock(app);
    const controller = new SidebarMotionController();

    try {
      controller.warmup(sidebar, main, scrim);
      await vi.advanceTimersByTimeAsync(120);

      // While 16ms warmup is running on a display:none sidebar, temporary offscreen styles are applied
      expect(sidebar.style.visibility).toBe("hidden");
      expect(sidebar.style.position).toBe("fixed");
      expect(sidebar.style.left).toBe("-9999px");
      expect(sidebar.style.display).toBe("flex");
      expect(sidebar.style.pointerEvents).toBe("none");

      // Sidebar, items, active bar, main, and scrim are all warmed
      expect(anims.some((a) => a.target === sidebar)).toBe(true);
      expect(anims.some((a) => a.target === item)).toBe(true);
      expect(anims.some((a) => a.target === activeBar)).toBe(true);
      expect(anims.some((a) => a.target === main)).toBe(true);
      expect(anims.some((a) => a.target === scrim)).toBe(true);

      // Active bar warmup preserves its existing Y offset (no jump to 0)
      const barWarm = anims.find((a) => a.target === activeBar)!;
      expect(String(barWarm.frames[1].transform)).toBe("translate3d(0px, 42.00px, 0px) scaleY(20.000)");

      // Settling warmup restores all temporary inline styles immediately
      for (const a of anims) a.finish();
      await vi.advanceTimersByTimeAsync(0);
      expect(sidebar.style.visibility).toBe("");
      expect(sidebar.style.position).toBe("");
      expect(sidebar.style.left).toBe("");
      expect(sidebar.style.display).toBe("");
      expect(sidebar.style.pointerEvents).toBe("");
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });

  it("cancels in-flight offscreen warmup and restores inline styles immediately if user toggles mid-warmup", async () => {
    vi.useFakeTimers();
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
      controller.warmup(sidebar, main);
      await vi.advanceTimersByTimeAsync(120);
      const warmBatch = [...anims];
      expect(warmBatch.length).toBeGreaterThanOrEqual(2);
      expect(sidebar.style.left).toBe("-9999px");

      // User clicks toggle while warmup is still active
      sidebar.className = "shelf-sidebar";
      controller.animateToggle(true, { sidebar, main, isDrawer: false });

      expect(warmBatch.every((a) => a.cancelled)).toBe(true);
      expect(sidebar.style.left).toBe("");
      expect(sidebar.style.visibility).toBe("");
      expect(sidebar.style.position).toBe("");
    } finally {
      controller.dispose();
      vi.useRealTimers();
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
