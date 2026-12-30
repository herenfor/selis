import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { lightImpact } from "../../platform/haptics";
import { measureShelfGridGeometry, measureShelfListGeometry } from "./shelfVirtualizer";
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

vi.mock("../../platform/haptics", () => ({
  lightImpact: vi.fn(),
}));

interface RecordedAnim {
  target: Element;
  frames: Keyframe[];
  options: KeyframeAnimationOptions | undefined;
  startTime: number | null;
  cancelled: boolean;
  finish(): void;
}

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  const box = { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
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

describe("sidebarMotion spring physics invariants", () => {
  it("open and close curves are near-critically damped, strictly monotonic, zero overshoot, and close settles faster", () => {
    for (const [params, cached] of [
      [SIDEBAR_OPEN_SPRING, DEFAULT_OPEN_CURVE],
      [SIDEBAR_CLOSE_SPRING, DEFAULT_CLOSE_CURVE],
    ] as const) {
      const zeta = springDampingRatio(params);
      expect(zeta).toBeGreaterThan(0.9);
      expect(zeta).toBeLessThanOrEqual(1.05);

      const curve = sampleSpringCurve(params);
      expect(curve[0]).toBe(0);
      expect(curve[curve.length - 1]).toBe(1);
      expect(Math.max(...curve)).toBeLessThanOrEqual(1.002);
      for (let i = 1; i < curve.length; i++) {
        expect(curve[i]).toBeGreaterThanOrEqual(curve[i - 1]);
      }
      expect([...cached]).toEqual(curve);
    }
    expect(SIDEBAR_CLOSE_SPRING.durationMs).toBeLessThan(SIDEBAR_OPEN_SPRING.durationMs);
  });
});

describe("captureVisibleBookRects", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("captures visible + overscan cards, excludes sidebar/far-offscreen items, and caps at MAX_VISIBLE_BOOK_RECTS", () => {
    const { document, app } = createDomEnv({ innerWidth: 1280, innerHeight: 800 });
    setRect(app, 0, 0, 1280, 800);

    const sidebar = document.createElement("aside");
    sidebar.className = "shelf-sidebar";
    const sidebarFolder = document.createElement("button");
    sidebarFolder.setAttribute("data-folder-id", "sidebar-only");
    sidebarFolder.setAttribute("data-sidebar-item", "");
    setRect(sidebarFolder, 8, 40, 160, 32);
    sidebar.appendChild(sidebarFolder);
    app.appendChild(sidebar);

    const addBook = (id: string, left: number, top: number) => {
      const el = document.createElement("div");
      el.setAttribute("data-book-id", id);
      setRect(el, left, top, 120, 160);
      app.appendChild(el);
    };
    addBook("far-top", 20, -450);
    addBook("far-bottom", 20, 1260);
    addBook("near-top", 20, -180);
    addBook("near-bottom", 20, 1020);

    const folderCard = document.createElement("div");
    folderCard.setAttribute("data-folder-id", "fld-1");
    setRect(folderCard, 20, 20, 120, 160);
    app.appendChild(folderCard);

    for (let i = 0; i < 70; i++) {
      addBook(`book-${i}`, 20 + (i % 6) * 140, 200 + Math.floor(i / 6) * 40);
    }

    const rects = captureVisibleBookRects(app);
    expect(rects.size).toBe(MAX_VISIBLE_BOOK_RECTS);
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
    vi.clearAllMocks();
  });

  it("animates docked open/close with flush seam, right-edge compensation (incl. tab-pick), exact 1:1 FLIP, and clean style restore", async () => {
    const { document, app } = createDomEnv({
      computedStyle: (el) => {
        if (el.className.includes("shelf-view")) return { paddingRight: "20px" };
        if (el.className.includes("shelf-head-zen")) return { paddingRight: "16px" };
        if (el.className.includes("shelf-tab-pick")) return { paddingRight: "12px" };
        return {};
      },
    });
    const sidebar = document.createElement("aside");
    sidebar.className = "shelf-sidebar";
    const items = Array.from({ length: 4 }, () => {
      const item = document.createElement("div");
      item.setAttribute("data-sidebar-item", "");
      sidebar.appendChild(item);
      return item;
    });

    const main = document.createElement("div");
    main.className = "shelf-main-column";
    const headZen = document.createElement("header");
    headZen.className = "shelf-head shelf-head-zen";
    const tabPick = document.createElement("div");
    tabPick.className = "shelf-tab-pick";
    const scroller = document.createElement("div");
    scroller.className = "shelf-view";

    const cardA = document.createElement("div");
    cardA.setAttribute("data-book-id", "b1");
    const cardB = document.createElement("div");
    cardB.setAttribute("data-book-id", "b2");
    scroller.append(cardA, cardB);
    main.append(headZen, tabPick, scroller);

    const toggleBtn = document.createElement("button");
    app.append(sidebar, main, toggleBtn);

    setRect(sidebar, 0, 0, DEFAULT_SIDEBAR_WIDTH_PX, 800);
    setRect(main, DEFAULT_SIDEBAR_WIDTH_PX, 0, 1096, 800);
    setRect(scroller, DEFAULT_SIDEBAR_WIDTH_PX, 48, 1096, 752);

    // Measuring cards BEFORE main.animate() avoids double-counting mainStartTx.
    let mainAnimStarted = false;
    const afterA = { left: 204, top: 340, width: 120, height: 180 };
    const afterB = { left: 344, top: 340, width: 112, height: 168 };
    cardA.getBoundingClientRect = () =>
      makeRect(afterA.left + (mainAnimStarted ? -DEFAULT_SIDEBAR_WIDTH_PX : 0), afterA.top, afterA.width, afterA.height);
    cardB.getBoundingClientRect = () =>
      makeRect(afterB.left + (mainAnimStarted ? -DEFAULT_SIDEBAR_WIDTH_PX : 0), afterB.top, afterB.width, afterB.height);

    const prevA = makeRect(720, 100, 120, 180);
    const prevB = makeRect(980, 100, 128, 192);
    const prevRects = new Map<string, DOMRect>([["b:b1", prevA], ["b:b2", prevB]]);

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
            expect(main.dataset.sidebarAnimating).toBeUndefined();
            settledCalls.push("open");
          },
        },
        prevRects,
      );

      expect(anims.every((a) => a.startTime === 777.5)).toBe(true);
      expect(main.dataset.sidebarAnimating).toBe("true");
      expect(main.style.marginRight).toBe(`-${DEFAULT_SIDEBAR_WIDTH_PX.toFixed(2)}px`);
      expect(scroller.style.paddingRight).toBe(`${(20 + DEFAULT_SIDEBAR_WIDTH_PX).toFixed(2)}px`);
      expect(headZen.style.paddingRight).toBe(`${(16 + DEFAULT_SIDEBAR_WIDTH_PX).toFixed(2)}px`);
      expect(tabPick.style.paddingRight).toBe(`${(12 + DEFAULT_SIDEBAR_WIDTH_PX).toFixed(2)}px`);

      // Flush seam & zero overshoot / zero scaleX squish on sidebar + main
      const sidebarAnim = anims.find((a) => a.target === sidebar)!;
      const mainAnim = anims.find((a) => a.target === main)!;
      let prevSeam = -Infinity;
      for (let i = 0; i < sidebarAnim.frames.length; i++) {
        const sStr = String(sidebarAnim.frames[i].transform);
        expect(sStr).not.toContain("scaleX");
        const s = parseTransformValues(sStr);
        const m = parseTransformValues(String(mainAnim.frames[i].transform));
        expect(s.tx).toBeLessThanOrEqual(0.01);
        expect(m.tx).toBeLessThanOrEqual(0.01);
        const seam = s.tx + DEFAULT_SIDEBAR_WIDTH_PX;
        expect(Math.abs(seam - (DEFAULT_SIDEBAR_WIDTH_PX + m.tx))).toBeLessThan(0.05);
        expect(seam).toBeGreaterThanOrEqual(prevSeam - 0.01);
        prevSeam = seam;
      }

      // Staggered item entrance
      expect(items.map((el) => anims.find((a) => a.target === el)!.options?.delay)).toEqual([
        0,
        SIDEBAR_ITEM_STAGGER_MS,
        SIDEBAR_ITEM_STAGGER_MS * 2,
        SIDEBAR_ITEM_STAGGER_MS * 3,
      ]);

      // Exact 1:1 FLIP along DEFAULT_OPEN_CURVE (no double-count, monotonic)
      const cardAAnim = anims.find((a) => a.target === cardA)!;
      for (let i = 0; i < cardAAnim.frames.length; i++) {
        const p = DEFAULT_OPEN_CURVE[i];
        const m = parseTransformValues(String(mainAnim.frames[i].transform));
        const c = parseTransformValues(String(cardAAnim.frames[i].transform));
        expect(Math.abs((afterA.left + m.tx + c.tx) - (prevA.left + (afterA.left - prevA.left) * p))).toBeLessThan(0.05);
        expect(Math.abs((afterA.top + c.ty) - (prevA.top + (afterA.top - prevA.top) * p))).toBeLessThan(0.05);
      }

      const cardBAnim = anims.find((a) => a.target === cardB)!;
      expect(cardB.style.transformOrigin).toBe("top left");
      const cardBStart = parseTransformValues(String(cardBAnim.frames[0].transform));
      expect(afterB.width * cardBStart.sx).toBeCloseTo(prevB.width, 1);

      for (const a of anims) a.finish();
      await new Promise((r) => setTimeout(r, 0));
      expect(controller.isWarmed).toBe(true);
      expect(settledCalls).toEqual(["open"]);
      expect(main.style.marginRight).toBe("");
      expect(scroller.style.paddingRight).toBe("");
      expect(headZen.style.paddingRight).toBe("");
      expect(tabPick.style.paddingRight).toBe("");
      expect(cardB.style.transformOrigin).toBe("");

      // Closing in docked mode: flush monotonic seam, no right-edge compensation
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
      expect(main.style.marginRight).toBe("");
      const closeSidebarAnim = anims.find((a) => a.target === sidebar)!;
      const closeMainAnim = anims.find((a) => a.target === main)!;
      let prevCloseSeam = Infinity;
      for (let i = 0; i < closeSidebarAnim.frames.length; i++) {
        const s = parseTransformValues(String(closeSidebarAnim.frames[i].transform));
        const m = parseTransformValues(String(closeMainAnim.frames[i].transform));
        const seam = s.tx + DEFAULT_SIDEBAR_WIDTH_PX;
        expect(Math.abs(seam - m.tx)).toBeLessThan(0.05);
        expect(seam).toBeLessThanOrEqual(prevCloseSeam + 0.01);
        prevCloseSeam = seam;
      }

      for (const a of anims) a.finish();
      await new Promise((r) => setTimeout(r, 0));
      expect(settledCalls).toEqual(["open", "close"]);
      expect(sidebar.style.position).toBe("");
      expect(main.style.willChange).toBe("");
    } finally {
      controller.dispose();
    }
  });

  it("switches cross-row cards to anti-pileup local settle (clamped ±32px/±20px + opacity 0.35->1) during heavy mid-scroll reflow while keeping same-row cards 1:1", async () => {
    const { document, app } = createDomEnv({ innerWidth: 1280, innerHeight: 800 });
    const sidebar = document.createElement("aside");
    const main = document.createElement("div");
    const scroller = document.createElement("div");
    main.appendChild(scroller);
    app.append(sidebar, main);

    setRect(sidebar, 0, 0, 184, 800);
    setRect(main, 184, 0, 1096, 800);
    setRect(scroller, 184, 48, 1096, 752);

    // 10 visible cards: 4 stay on same row (horizontal shift only), 6 wrap diagonally across rows (60% > 25%)
    const prevRects = new Map<string, DOMRect>();
    const sameRowNodes: HTMLElement[] = [];
    const crossRowNodes: HTMLElement[] = [];

    for (let i = 0; i < 4; i++) {
      const card = document.createElement("div");
      card.setAttribute("data-book-id", `same-${i}`);
      scroller.appendChild(card);
      // Same row (top=100 -> top=100), shifted right by +140px
      prevRects.set(`b:same-${i}`, makeRect(200 + i * 160, 100, 140, 200));
      setRect(card, 340 + i * 160, 100, 140, 200);
      sameRowNodes.push(card);
    }

    for (let i = 0; i < 6; i++) {
      const card = document.createElement("div");
      card.setAttribute("data-book-id", `cross-${i}`);
      scroller.appendChild(card);
      // Cross-row diagonal wrap: top jumps +240px and left jumps -680px across the grid
      prevRects.set(`b:cross-${i}`, makeRect(900 - i * 40, 100 + (i % 2) * 240, 140, 200));
      setRect(card, 220 + i * 140, 340 + (i % 2) * 240, 140, 200);
      crossRowNodes.push(card);
    }

    const { anims } = installAnimateMock(app, 500);
    const controller = new SidebarMotionController();

    try {
      controller.animateToggle(true, { sidebar, main, scrollContainer: scroller, isDrawer: false }, prevRects);

      // Same-row cards animate with exact 1:1 FLIP and NO opacity fade
      for (const node of sameRowNodes) {
        const anim = anims.find((a) => a.target === node)!;
        expect(anim).toBeDefined();
        expect(anim.frames[0].opacity).toBeUndefined();
        const start = parseTransformValues(String(anim.frames[0].transform));
        // dx = prevLeft - (afterLeft + mainStartTx) = -140 - (-184) = +44px (unclamped > 32px)
        expect(start.tx).toBeCloseTo(44, 1);
        expect(start.ty).toBeCloseTo(0, 1);
        expect(node.style.willChange).toBe("transform");
      }

      // Cross-row wrapping cards use calm non-overlapping local settle: |tx|<=32, |ty|<=20, opacity 0.35 -> 1
      for (const node of crossRowNodes) {
        const anim = anims.find((a) => a.target === node)!;
        expect(anim).toBeDefined();
        const start = parseTransformValues(String(anim.frames[0].transform));
        expect(Math.abs(start.tx)).toBeLessThanOrEqual(32.01);
        expect(Math.abs(start.ty)).toBeLessThanOrEqual(20.01);
        expect(anim.frames[0].opacity).toBeCloseTo(0.35, 2);
        expect(anim.frames[anim.frames.length - 1].opacity).toBe(1);
        expect(node.style.willChange).toBe("transform, opacity");
      }

      for (const a of anims) a.finish();
      await new Promise((r) => setTimeout(r, 0));
      for (const node of crossRowNodes) {
        expect(node.style.willChange).toBe("");
      }
    } finally {
      controller.dispose();
    }
  });

  it("gates shelfVirtualizer geometry measurements while data-sidebar-animating is active", () => {
    const { document, app } = createDomEnv({
      computedStyle: (el) =>
        el.className.includes("shelf-book-grid")
          ? { gridTemplateColumns: "120px 120px", rowGap: "16px", zoom: "1" }
          : { zoom: "1", transform: "none" },
    });

    const main = document.createElement("div");
    const container = document.createElement("div");
    const prefix = document.createElement("div");
    prefix.className = "shelf-book-prefix";
    const grid = document.createElement("div");
    grid.className = "shelf-book-grid";
    const card = document.createElement("div");
    card.className = "shelf-card";
    grid.appendChild(card);
    prefix.appendChild(grid);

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

    expect(measureShelfGridGeometry(container)).not.toBeNull();
    expect(measureShelfListGeometry(container)).not.toBeNull();

    main.dataset.sidebarAnimating = "true";
    expect(measureShelfGridGeometry(container)).toBeNull();
    expect(measureShelfListGeometry(container)).toBeNull();

    delete main.dataset.sidebarAnimating;
    expect(measureShelfGridGeometry(container)).not.toBeNull();
    expect(measureShelfListGeometry(container)).not.toBeNull();
  });

  it("handles drawer mode, rapid mid-flight DOMMatrixReadOnly interruptions, and calls onSettled on reduced-motion / zero-anim early returns", async () => {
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
    const scrim = document.createElement("div");
    app.append(sidebar, main, scrim);
    setRect(sidebar, 0, 0, 184, 800);
    setRect(main, 184, 0, 1096, 800);

    const controller = new SidebarMotionController();
    const zeroAnimSettled = vi.fn();

    try {
      // Zero-anim early return still invokes onSettled and leaves no stale styles
      controller.animateToggle(true, { sidebar, main, isDrawer: false, onSettled: zeroAnimSettled });
      expect(zeroAnimSettled).toHaveBeenCalledTimes(1);
      expect(main.dataset.sidebarAnimating).toBeUndefined();

      const { anims } = installAnimateMock(app, 250);

      // Drawer mode animates sidebar + scrim without touching main
      controller.animateToggle(true, { sidebar, main, scrim, isDrawer: true });
      expect(anims.some((a) => a.target === sidebar)).toBe(true);
      expect(anims.some((a) => a.target === scrim)).toBe(true);
      expect(anims.some((a) => a.target === main)).toBe(false);
      expect(main.dataset.sidebarAnimating).toBeUndefined();

      // Rapid docked open -> mid-flight reverse close -> mid-flight reopen (zero teleport)
      anims.length = 0;
      const settled = vi.fn();
      controller.animateToggle(true, { sidebar, main, isDrawer: false, onSettled: settled });
      const openBatch = [...anims];

      mainComputedTransform = "matrix(1, 0, 0, 1, -92, 0)";
      anims.length = 0;
      controller.animateToggle(false, { sidebar, main, isDrawer: false });
      expect(openBatch.every((a) => a.cancelled)).toBe(true);
      expect(settled).toHaveBeenCalledTimes(0);
      expect(parseTransformValues(String(anims.find((a) => a.target === main)!.frames[0].transform)).tx).toBeCloseTo(92, 1);

      mainComputedTransform = "matrix(1, 0, 0, 1, 46, 0)";
      anims.length = 0;
      controller.animateToggle(true, { sidebar, main, isDrawer: false, onSettled: settled });
      expect(parseTransformValues(String(anims.find((a) => a.target === main)!.frames[0].transform)).tx).toBeCloseTo(-138, 1);

      for (const a of anims) a.finish();
      await new Promise((r) => setTimeout(r, 0));
      expect(settled).toHaveBeenCalledTimes(1);

      // Reduced motion skips WAAPI animations and still invokes onSettled
      document.documentElement.dataset.motion = "reduced";
      anims.length = 0;
      const reducedSettled = vi.fn();
      controller.warmup(sidebar, main);
      controller.animateToggle(true, { sidebar, main, isDrawer: false, onSettled: reducedSettled });
      expect(anims).toHaveLength(0);
      expect(reducedSettled).toHaveBeenCalledTimes(1);
    } finally {
      delete document.documentElement.dataset.motion;
      controller.dispose();
    }
  });

  it("prepareInterruptForLayout clears data-sidebar-animating and temp styles for immediate geometry measurement while preserving mid-flight visual continuity", async () => {
    let mainComputedTransform = "none";
    let activeCols = 6;
    const { document, app } = createDomEnv({
      computedStyle: (el) => {
        if (el.className === "shelf-main-column") return { transform: mainComputedTransform, zoom: "1" };
        if (el.className.includes("shelf-book-grid")) {
          return {
            gridTemplateColumns: Array.from({ length: activeCols }, () => "120px").join(" "),
            rowGap: "20px",
            zoom: "1",
          };
        }
        return { zoom: "1", transform: "none", paddingRight: "0px" };
      },
    });

    class FakeDOMMatrixReadOnly {
      readonly m11: number;
      readonly m22: number;
      readonly m41: number;
      readonly m42: number;
      constructor(init?: string) {
        const m = init?.match(/matrix\(([^)]+)\)/);
        const vals = m ? m[1].split(",").map((v) => Number.parseFloat(v.trim())) : [1, 0, 0, 1, 0, 0];
        this.m11 = vals[0] ?? 1;
        this.m22 = vals[3] ?? 1;
        this.m41 = vals[4] ?? 0;
        this.m42 = vals[5] ?? 0;
      }
    }
    vi.stubGlobal("DOMMatrixReadOnly", FakeDOMMatrixReadOnly);

    const sidebar = document.createElement("aside");
    sidebar.className = "shelf-sidebar";
    const main = document.createElement("div");
    main.className = "shelf-main-column";
    const scroller = document.createElement("div");
    scroller.className = "shelf-view";
    const prefix = document.createElement("div");
    prefix.className = "shelf-book-prefix";
    const grid = document.createElement("div");
    grid.className = "shelf-book-grid";
    const card = document.createElement("div");
    card.className = "shelf-card";
    card.setAttribute("data-book-id", "b1");
    grid.appendChild(card);
    prefix.appendChild(grid);
    scroller.appendChild(prefix);
    main.appendChild(scroller);
    app.append(sidebar, main);

    Object.defineProperty(scroller, "scrollTop", { value: 1300, writable: true, configurable: true });
    setRect(sidebar, 0, 0, 0, 800);
    setRect(main, 0, 0, 1280, 800);
    setRect(scroller, 0, 48, 1280, 752);
    setRect(prefix, 0, 48, 1280, 3000);
    setRect(card, 260, 140, 120, 180);

    const { anims } = installAnimateMock(app, 600);
    const controller = new SidebarMotionController();

    try {
      // 1. Docked close (open -> close) is running in-flight
      activeCols = 7;
      controller.animateToggle(false, { sidebar, main, scrollContainer: scroller, isDrawer: false });
      const closeBatch = [...anims];
      expect(main.dataset.sidebarAnimating).toBe("true");
      expect(sidebar.style.position).toBe("absolute");
      expect(measureShelfGridGeometry(scroller)).toBeNull();

      // 2. Rapid mid-flight reversal (close -> reopen) at main tx=+92px (openPx=92)
      mainComputedTransform = "matrix(1, 0, 0, 1, 92, 0)";
      const prevRects = captureVisibleBookRects(scroller);
      expect(prevRects.get("b:b1")?.left).toBe(260);

      // React commits reopened layout (sidebar width=184, 6 cols)
      activeCols = 6;
      setRect(sidebar, 0, 0, DEFAULT_SIDEBAR_WIDTH_PX, 800);
      setRect(main, DEFAULT_SIDEBAR_WIDTH_PX, 0, 1096, 800);
      setRect(scroller, DEFAULT_SIDEBAR_WIDTH_PX, 48, 1096, 752);

      // prepareInterruptForLayout samples live openPx=92, cancels close anims, clears data-sidebar-animating & exiting styles
      expect(controller.prepareInterruptForLayout(true, { sidebar, main, isDrawer: false })).toBe(true);
      expect(closeBatch.every((a) => a.cancelled)).toBe(true);
      expect(main.dataset.sidebarAnimating).toBeUndefined();
      expect(sidebar.style.position).toBe("");

      // Fresh column geometry is immediately measurable for synchronous virtualizer anchoring
      const freshGeom = measureShelfGridGeometry(scroller);
      expect(freshGeom).not.toBeNull();
      expect(freshGeom!.columns).toBe(6);

      // Idempotent second call (pass 2 after synchronous virtualizer re-render) preserves sampled interrupt state
      expect(controller.prepareInterruptForLayout(true, { sidebar, main, isDrawer: false })).toBe(false);

      // Anchored target rect for b1 before reopen FLIP starts
      setRect(card, 320, 180, 120, 180);
      anims.length = 0;
      controller.animateToggle(true, { sidebar, main, scrollContainer: scroller, isDrawer: false }, prevRects);

      expect(main.dataset.sidebarAnimating).toBe("true");
      expect(main.style.marginRight).toBe(`-${DEFAULT_SIDEBAR_WIDTH_PX.toFixed(2)}px`);
      expect(scroller.style.paddingRight).toBe(`${DEFAULT_SIDEBAR_WIDTH_PX.toFixed(2)}px`);

      const reopenMain = anims.find((a) => a.target === main)!;
      const reopenSidebar = anims.find((a) => a.target === sidebar)!;
      const reopenCard = anims.find((a) => a.target === card)!;
      // Seamless continuation from openPx=92: main & sidebar both start at tx = 92 - 184 = -92
      expect(parseTransformValues(String(reopenMain.frames[0].transform)).tx).toBeCloseTo(-92, 1);
      expect(parseTransformValues(String(reopenSidebar.frames[0].transform)).tx).toBeCloseTo(-92, 1);
      // Card visual position at frame 0 matches live interrupted prevRect (320 + (-92) + 32 === 260, 180 + (-40) === 140)
      const cardStart = parseTransformValues(String(reopenCard.frames[0].transform));
      expect(320 - 92 + cardStart.tx).toBeCloseTo(260, 1);
      expect(180 + cardStart.ty).toBeCloseTo(140, 1);

      // 3. Opposite mid-flight reversal (open -> close) clears right-edge compensation styles before measurement
      mainComputedTransform = "matrix(1, 0, 0, 1, -60, 0)";
      activeCols = 7;
      setRect(sidebar, 0, 0, 0, 800);
      setRect(main, 0, 0, 1280, 800);
      expect(controller.prepareInterruptForLayout(false, { sidebar, main, isDrawer: false })).toBe(true);
      expect(main.dataset.sidebarAnimating).toBeUndefined();
      expect(main.style.marginRight).toBe("");
      expect(scroller.style.paddingRight).toBe("");
      expect(measureShelfGridGeometry(scroller)?.columns).toBe(7);

      anims.length = 0;
      controller.animateToggle(false, { sidebar, main, scrollContainer: scroller, isDrawer: false });
      const reverseCloseMain = anims.find((a) => a.target === main)!;
      // visualOpenPx = 184 + (-60) = 124 -> close starts main smoothly at tx = +124
      expect(parseTransformValues(String(reverseCloseMain.frames[0].transform)).tx).toBeCloseTo(124, 1);

      for (const a of anims) a.finish();
      await new Promise((r) => setTimeout(r, 0));
    } finally {
      controller.dispose();
    }
  });

  it("edge swipe fires light haptic exactly once per toggle and detach clears pending handoff and drag styles immediately", () => {
    const { window, document, app } = createDomEnv({ innerWidth: 768, innerHeight: 1024 });
    const sidebar = document.createElement("aside");
    const main = document.createElement("div");
    const scrim = document.createElement("div");
    app.append(sidebar, main, scrim);
    setRect(app, 0, 0, 768, 1024);
    setRect(sidebar, 0, 0, 184, 1024);

    const { anims } = installAnimateMock(app);
    const controller = new SidebarMotionController();
    const hapticMock = vi.mocked(lightImpact);
    hapticMock.mockClear();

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
      expect(hapticMock).toHaveBeenCalledTimes(0);

      // Drag past 36% threshold -> threshold haptic fires ONCE (NOT again on pointerup!)
      dispatchPointer("pointerdown", 10, 200, 100);
      dispatchPointer("pointermove", 40, 202, 120);
      dispatchPointer("pointermove", 120, 204, 150);
      expect(hapticMock).toHaveBeenCalledTimes(1);
      dispatchPointer("pointerup", 120, 204, 160);
      expect(calls).toEqual([true]);
      expect(hapticMock).toHaveBeenCalledTimes(1);

      // Detaching before animateToggle fires immediately clears drag inline styles & pending swipeHandoff
      expect(sidebar.style.transform).not.toBe("");
      detach();
      expect(sidebar.style.transform).toBe("");
      expect(sidebar.style.willChange).toBe("");
      expect(scrim.style.opacity).toBe("");

      // Subsequent unrelated toggle starts from clean closed state (openPx=0 -> tx=-184), NOT stale swipe position
      anims.length = 0;
      controller.animateToggle(true, { sidebar, main, scrim, isDrawer: true });
      const sidebarAnim = anims.find((a) => a.target === sidebar)!;
      expect(parseTransformValues(String(sidebarAnim.frames[0].transform)).tx).toBeCloseTo(-184, 1);

      // Fast flick before crossing 36% threshold fires haptic exactly once on release
      hapticMock.mockClear();
      isOpen = false;
      const detach2 = controller.attachEdgeSwipe(app, {
        enabled: () => true,
        isOpen: () => isOpen,
        getSidebar: () => sidebar,
        getScrim: () => scrim,
        onSetOpen: (next) => {
          isOpen = next;
          calls.push(next);
        },
      });
      dispatchPointer("pointerdown", 8, 200, 500);
      dispatchPointer("pointermove", 28, 200, 510);
      dispatchPointer("pointermove", 55, 200, 520);
      expect(hapticMock).toHaveBeenCalledTimes(0);
      dispatchPointer("pointerup", 55, 200, 525);
      expect(isOpen).toBe(true);
      expect(hapticMock).toHaveBeenCalledTimes(1);
      detach2();
    } finally {
      controller.dispose();
    }
  });

  it("performs on-screen GPU warmup with clean style restore, and cancelWarmup allows retry or immediate toggle takeover", async () => {
    const { document, app } = createDomEnv({
      innerWidth: 1280,
      innerHeight: 800,
      computedStyle: (el) => {
        if (el.className.includes("is-collapsed")) return { display: "none", visibility: "visible", opacity: "1" };
        if (el.className.includes("scrim")) return { opacity: "0", display: "block" };
        return {};
      },
    });

    const sidebar = document.createElement("aside");
    sidebar.className = "shelf-sidebar is-collapsed";
    const activeBar = document.createElement("span");
    activeBar.className = "shelf-sidebar-active-bar";
    activeBar.style.transform = "translate3d(0px, 42.00px, 0px) scaleY(20.000)";
    sidebar.appendChild(activeBar);

    const sidebarItems: HTMLElement[] = Array.from({ length: 16 }, () => {
      const item = document.createElement("div");
      item.setAttribute("data-sidebar-item", "");
      sidebar.appendChild(item);
      return item;
    });

    const main = document.createElement("div");
    const scroller = document.createElement("div");
    setRect(scroller, 0, 0, 1280, 800);
    const visibleCards: HTMLElement[] = Array.from({ length: 40 }, (_, i) => {
      const card = document.createElement("div");
      card.className = "shelf-card";
      setRect(card, 20 + (i % 8) * 140, 20 + Math.floor(i / 8) * 120, 120, 160);
      scroller.appendChild(card);
      return card;
    });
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
      // Early cancel leaves isWarmed === false and cleans inline styles so retry works.
      // Warmup only promotes the bounded structural shell (sidebar, activeBar, main, scrim <= 4 layers),
      // never promoting 12 sidebar items or 32 book cards simultaneously.
      controller.warmup(sidebar, main, scrim, scroller);
      expect(controller.isWarmed).toBe(false);
      expect(sidebar.style.opacity).toBe("0.001");
      expect(anims).toHaveLength(4);
      expect(anims.some((a) => a.target === sidebar)).toBe(true);
      expect(anims.some((a) => a.target === activeBar)).toBe(true);
      expect(anims.some((a) => a.target === main)).toBe(true);
      expect(anims.some((a) => a.target === scrim)).toBe(true);
      expect(anims.filter((a) => sidebarItems.includes(a.target as HTMLElement))).toHaveLength(0);
      expect(anims.filter((a) => visibleCards.includes(a.target as HTMLElement))).toHaveLength(0);
      expect(anims.some((a) => a.target === offscreenCard)).toBe(false);
      const barWarm = anims.find((a) => a.target === activeBar)!;
      expect(String(barWarm.frames[1].transform)).toBe("translate3d(0px, 42.00px, 0px) scaleY(20.000)");

      expect(controller.cancelWarmup()).toBe(true);
      expect(sidebar.style.opacity).toBe("");
      expect(sidebar.style.position).toBe("");
      await new Promise((r) => setTimeout(r, 0));
      expect(controller.isWarmed).toBe(false);

      // Retry completes warmup, restores styles, and marks isWarmed = true
      anims.length = 0;
      controller.warmup(sidebar, main, scrim, scroller);
      for (const a of anims) a.finish();
      await new Promise((r) => setTimeout(r, 0));
      expect(controller.isWarmed).toBe(true);
      expect(sidebar.style.position).toBe("");
      expect(sidebar.style.opacity).toBe("");

      // Subsequent warmup after completion is a no-op
      anims.length = 0;
      controller.warmup(sidebar, main, scrim, scroller);
      expect(anims).toHaveLength(0);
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

  it("jumps immediately on mount/reduced-motion and glides with GPU translate3d+scaleX spring on tab switch", () => {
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

    animateStatusIndicator(tablist, indicator, btn1);
    expect(anims).toHaveLength(0);
    expect(indicator.style.transform).toBe("translate3d(18.00px, 0px, 0px) scaleX(32.000)");

    animateStatusIndicator(tablist, indicator, btn2);
    expect(anims).toHaveLength(1);
    expect(anims[0].startTime).toBe(300);
    const widths = anims[0].frames.map((f) => parseTransformValues(String(f.transform)).sx);
    expect(Math.max(...widths)).toBeGreaterThan(56);

    animateStatusIndicator(tablist, indicator, btn1);
    expect(anims[0].cancelled).toBe(true);
    anims[1].finish();

    document.documentElement.dataset.motion = "reduced";
    anims.length = 0;
    animateStatusIndicator(tablist, indicator, btn2);
    expect(anims).toHaveLength(0);
    delete document.documentElement.dataset.motion;
  });
});
