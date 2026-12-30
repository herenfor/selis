import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import type { ShelfEntry } from "../../ui/shelf";
import type { ThumbnailProvider } from "../../ui/thumbnail";
import { InteractionIdleGate } from "../reader-runtime/interactionIdleGate";
import { resetResumeStageWarmupForTest, ShelfResumeStage } from "./shelfResumeStage";

function makeEntry(id: string, title: string): ShelfEntry {
  return {
    id,
    title,
    creator: "枢木缘",
    fileName: `${id}.epub`,
    fileSize: 1024,
    coverMime: "",
    progressPct: 35,
    spineIndex: 2,
    page: 4,
    anchorIndex: 0,
    anchorRatio: 0,
    lastReadAtMs: Date.now() - 120_000,
    addedAtMs: Date.now() - 600_000,
    isNew: false,
  };
}

const dummyProvider: ThumbnailProvider = {
  get: () => null,
  request: () => {},
  subscribe: () => () => {},
} as unknown as ThumbnailProvider;

interface RecordedAnim {
  target: Element;
  frames: Keyframe[];
  options: KeyframeAnimationOptions | undefined;
  startTime: number | null;
  cancelled: boolean;
  finish(): void;
}

function installAnimateMock(root: HTMLElement) {
  const anims: RecordedAnim[] = [];
  const attach = (el: Element) => {
    (el as unknown as { animate: unknown }).animate = (
      frames: Keyframe[],
      options?: KeyframeAnimationOptions,
    ) => {
      let resolve!: () => void;
      const finished = new Promise<void>((ok) => { resolve = ok; });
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
        timeline: { currentTime: 500.5 },
        get startTime() { return rec.startTime; },
        set startTime(v: number | null) { rec.startTime = v; },
        cancel() { rec.cancelled = true; resolve(); },
      };
    };
  };
  attach(root);
  for (const el of root.querySelectorAll("*")) attach(el);
  return { anims, attach };
}

function setRect(el: Element | null, rect: { left: number; top: number; width: number; height: number }) {
  if (!el) return;
  (el as HTMLElement).getBoundingClientRect = () => ({
    ...rect,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    x: rect.left,
    y: rect.top,
    toJSON() { return this; },
  }) as DOMRect;
}

describe("ShelfResumeStage 120Hz shared-element morph", () => {
  afterEach(() => {
    resetResumeStageWarmupForTest();
    vi.restoreAllMocks();
  });

  it("morphs card clip, cover, title, meta, CTA, toggle chevron, and ALL following siblings on expand and collapse", async () => {
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => (k === "epub_shelf_resume_collapsed" ? "true" : null),
      setItem: vi.fn(),
    });
    const dom = createReactDomHarness();
    try {
      await dom.render(
        createElement(
          "div",
          { className: "shelf-view" },
          createElement(ShelfResumeStage, {
            entries: [makeEntry("b1", "横沟碧的无伦理游戏破坏方法 01")],
            provider: dummyProvider,
            compact: true,
            onOpen: vi.fn(),
          }),
          createElement("nav", { className: "shelf-nav-rail" }, "nav"),
          createElement("div", { className: "shelf-book-grid" }, "grid"),
        ),
      );

      const stage = dom.container.querySelector(".shelf-resume-stage") as HTMLElement;
      const backdrop = dom.container.querySelector(".shelf-resume-backdrop") as HTMLElement;
      const capMid = dom.container.querySelector(".shelf-resume-cap-mid") as HTMLElement;
      const capBot = dom.container.querySelector(".shelf-resume-cap-bot") as HTMLElement;
      const nav = dom.container.querySelector(".shelf-nav-rail") as HTMLElement;
      const grid = dom.container.querySelector(".shelf-book-grid") as HTMLElement;
      const { anims } = installAnimateMock(dom.container);

      // Assign realistic compact & expanded rects before toggling.
      const applyCollapsedRects = () => {
        setRect(stage, { left: 12, top: 160, width: 360, height: 68 });
        setRect(stage.querySelector(".shelf-resume-mini-cover"), { left: 22, top: 169, width: 36, height: 50 });
        setRect(stage.querySelector(".shelf-resume-compact-title"), { left: 68, top: 168, width: 170, height: 36 });
        setRect(stage.querySelector(".shelf-resume-compact-meta"), { left: 68, top: 206, width: 170, height: 16 });
        setRect(stage.querySelector(".shelf-resume-continue"), { left: 248, top: 176, width: 70, height: 36 });
        setRect(stage.querySelector(".shelf-resume-pane-compact .shelf-resume-toggle-btn"), { left: 324, top: 176, width: 36, height: 36 });
        setRect(nav, { left: 12, top: 238, width: 360, height: 40 });
        setRect(grid, { left: 12, top: 286, width: 360, height: 400 });
      };
      const applyExpandedRects = () => {
        setRect(stage, { left: 12, top: 160, width: 360, height: 162 });
        setRect(stage.querySelector(".shelf-resume-cover-box"), { left: 24, top: 172, width: 56, height: 78 });
        setRect(stage.querySelector(".shelf-resume-title"), { left: 92, top: 194, width: 268, height: 24 });
        setRect(stage.querySelector(".shelf-resume-anchor-row"), { left: 92, top: 238, width: 268, height: 18 });
        setRect(stage.querySelector(".shelf-btn-resume"), { left: 24, top: 270, width: 336, height: 40 });
        setRect(stage.querySelector(".shelf-resume-pane-full .shelf-resume-toggle-btn"), { left: 326, top: 166, width: 36, height: 36 });
        setRect(nav, { left: 12, top: 332, width: 360, height: 40 });
        setRect(grid, { left: 12, top: 380, width: 360, height: 400 });
      };

      applyCollapsedRects();
      const expandBtn = stage.querySelector(".shelf-resume-pane-compact .shelf-resume-toggle-btn")!;
      // Intercept layout read after state flip by updating rects right after click starts commit:
      // Actually toggleCollapse reads collapsed rects synchronously inside click, then React commits before useLayoutEffect.
      const origRect = stage.getBoundingClientRect.bind(stage);
      let stageReads = 0;
      stage.getBoundingClientRect = () => {
        stageReads++;
        if (stageReads === 1) return origRect();
        applyExpandedRects();
        return stage.getBoundingClientRect();
      };

      await dom.click(expandBtn);

      expect(stage.classList.contains("is-expanded")).toBe(true);
      expect(stage.dataset.morphing).toBe("expanding");
      // All animations enter pending state together (never backdated to stale idle timeline.currentTime)
      expect(anims.length).toBeGreaterThanOrEqual(8);
      expect(anims.every((a) => a.startTime === null)).toBe(true);
      // Both following siblings (nav AND book grid!) translate smoothly together
      expect(anims.some((a) => a.target === nav && String(a.frames[0].transform).includes("-94.00px"))).toBe(true);
      expect(anims.some((a) => a.target === grid && String(a.frames[0].transform).includes("-94.00px"))).toBe(true);
      // Cover scales + translates smoothly
      const coverAnim = anims.find((a) => a.target === stage.querySelector(".shelf-resume-cover-box"));
      expect(coverAnim).toBeDefined();
      expect(String(coverAnim!.frames[0].transform)).toContain("scale(");
      // Title translates smoothly with uniform scale
      const titleAnim = anims.find((a) => a.target === stage.querySelector(".shelf-resume-title"));
      expect(titleAnim).toBeDefined();
      // CTA glides smoothly with pure GPU transform (zero clip-path PaintWorklet bugs)
      const ctaAnim = anims.find((a) => a.target === stage.querySelector(".shelf-btn-resume"));
      expect(ctaAnim).toBeDefined();
      expect(String(ctaAnim!.frames[0].transform)).toContain("translate3d(");
      expect(ctaAnim!.frames[0].clipPath).toBeUndefined();
      // 3-slice GPU backdrop expands smoothly without clip-path
      expect(anims.some((a) => a.target === capMid && String(a.frames[0].transform).includes("scaleY("))).toBe(true);
      expect(anims.some((a) => a.target === capBot && String(a.frames[0].transform).includes("-94.00px"))).toBe(true);
      expect(anims.every((a) => a.frames.every((f) => f.clipPath === undefined))).toBe(true);

      // Finish expand animations -> clean teardown
      for (const a of anims) a.finish();
      await new Promise((r) => setTimeout(r, 0));
      expect(stage.dataset.morphing).toBeUndefined();
      expect(capMid.style.height).toBe("");

      // Now collapse back and verify 3-slice backdrop + all siblings translate up
      anims.length = 0;
      applyExpandedRects();
      let collapseReads = 0;
      const expandedStageRect = stage.getBoundingClientRect.bind(stage);
      stage.getBoundingClientRect = () => {
        collapseReads++;
        if (collapseReads === 1) return expandedStageRect();
        applyCollapsedRects();
        return stage.getBoundingClientRect();
      };

      const collapseBtn = stage.querySelector(".shelf-resume-pane-full .shelf-resume-toggle-btn")!;
      await dom.click(collapseBtn);

      expect(stage.classList.contains("is-collapsed")).toBe(true);
      expect(stage.dataset.morphing).toBe("collapsing");
      expect(backdrop.style.getPropertyValue("--resume-cap-r")).toBe("12px");
      expect(anims.some((a) => a.target === capMid && String(a.frames[0].transform).includes("scaleY("))).toBe(true);
      expect(anims.some((a) => a.target === capBot && String(a.frames[0].transform).includes("94.00px"))).toBe(true);
      expect(anims.some((a) => a.target === nav && String(a.frames[0].transform).includes("94.00px"))).toBe(true);
      expect(anims.some((a) => a.target === grid && String(a.frames[0].transform).includes("94.00px"))).toBe(true);
      expect(anims.every((a) => a.frames.every((f) => f.clipPath === undefined))).toBe(true);

      for (const a of anims) a.finish();
      await new Promise((r) => setTimeout(r, 0));
      expect(stage.dataset.morphing).toBeUndefined();
      expect(backdrop.style.getPropertyValue("--resume-cap-r")).toBe("");
      expect(capMid.style.height).toBe("");
    } finally {
      await dom.dispose();
    }
  });

  it("skips morph animations cleanly when reduced motion is active", async () => {
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => (k === "epub_shelf_resume_collapsed" ? "true" : null),
      setItem: vi.fn(),
    });
    const dom = createReactDomHarness();
    try {
      document.documentElement.setAttribute("data-motion", "reduced");
      await dom.render(
        createElement(
          "div",
          { className: "shelf-view" },
          createElement(ShelfResumeStage, {
            entries: [makeEntry("b1", "测试书")],
            provider: dummyProvider,
            compact: true,
            onOpen: vi.fn(),
          }),
        ),
      );
      const stage = dom.container.querySelector(".shelf-resume-stage") as HTMLElement;
      const { anims } = installAnimateMock(dom.container);
      setRect(stage, { left: 12, top: 160, width: 360, height: 68 });
      await dom.click(stage.querySelector(".shelf-resume-pane-compact .shelf-resume-toggle-btn")!);
      expect(stage.classList.contains("is-expanded")).toBe(true);
      expect(anims).toHaveLength(0);
    } finally {
      document.documentElement.removeAttribute("data-motion");
      await dom.dispose();
    }
  });

  it("prewarms only the backdrop shell and stage container after a calm 240ms idle beat without an eager 18-layer burst", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => (k === "epub_shelf_resume_collapsed" ? "true" : null),
      setItem: vi.fn(),
    });
    const gate = new InteractionIdleGate({ cooldownMs: 0, externalBusyPollMs: 100 });
    const dom = createReactDomHarness();
    try {
      await dom.render(
        createElement(
          "div",
          { className: "shelf-view" },
          createElement(ShelfResumeStage, {
            entries: [makeEntry("b1", "冷启动预热测试书")],
            provider: dummyProvider,
            compact: true,
            warmReady: true,
            idleGate: gate,
            onOpen: vi.fn(),
          }),
          createElement("nav", { className: "shelf-nav-rail" }, "nav"),
          createElement("div", { className: "shelf-book-grid" }, "grid"),
        ),
      );
      const stage = dom.container.querySelector(".shelf-resume-stage") as HTMLElement;
      const capMid = stage.querySelector(".shelf-resume-cap-mid") as HTMLElement;
      const capBot = stage.querySelector(".shelf-resume-cap-bot") as HTMLElement;
      const nav = dom.container.querySelector(".shelf-nav-rail") as HTMLElement;
      const grid = dom.container.querySelector(".shelf-book-grid") as HTMLElement;
      setRect(stage, { left: 12, top: 160, width: 360, height: 68 });
      setRect(nav, { left: 0, top: 100, width: 360, height: 40 });
      setRect(grid, { left: 0, top: 150, width: 360, height: 400 });
      const { anims } = installAnimateMock(dom.container);

      // Must NOT fire eagerly at cold mount (t=100ms < 240ms idle beat).
      await vi.advanceTimersByTimeAsync(100);
      expect(stage.dataset.warming).toBeUndefined();
      expect(anims).toHaveLength(0);

      // After the 240ms calm idle beat + idle callback tick, warms only stage + capMid + capBot (3 layers).
      await vi.advanceTimersByTimeAsync(160);
      expect(stage.dataset.warming).toBe("true");
      expect(capMid.style.height).toBe("44.00px");
      expect(anims).toHaveLength(3);
      expect(anims.some((a) => a.target === stage)).toBe(true);
      expect(anims.some((a) => a.target === capMid)).toBe(true);
      expect(anims.some((a) => a.target === capBot)).toBe(true);
      expect(anims.some((a) => a.target === stage.querySelector(".shelf-resume-cover-box"))).toBe(false);
      expect(anims.some((a) => a.target === stage.querySelector(".shelf-resume-mini-cover"))).toBe(false);
      expect(anims.some((a) => a.target === nav)).toBe(false);
      expect(anims.some((a) => a.target === grid)).toBe(false);

      // Advance through 2 rAFs + hold -> warmup completes and clears inline height cleanly.
      await vi.advanceTimersByTimeAsync(200);
      expect(stage.dataset.warming).toBeUndefined();
      expect(capMid.style.height).toBe("");
    } finally {
      gate.dispose();
      vi.useRealTimers();
      await dom.dispose();
    }
  });

  it("renders wide-screen dual-zone recent reading rail for multi-book shelves and bounds single-book shelves", async () => {
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => (k === "epub_shelf_resume_collapsed" ? "true" : null),
      setItem: vi.fn(),
    });
    const opened: string[] = [];
    const books = Array.from({ length: 7 }, (_, i) => ({
      ...makeEntry(`b${i + 1}`, `在读之书 ${i + 1}`),
      lastReadAtMs: Date.now() - i * 60_000,
    }));
    const dom = createReactDomHarness();
    try {
      // Single reading book -> bounded width class, no recent rail
      await dom.render(
        createElement(ShelfResumeStage, {
          entries: [books[0]],
          provider: dummyProvider,
          compact: false,
          onOpen: (id) => opened.push(id),
        }),
      );
      const singleStage = dom.container.querySelector(".shelf-resume-stage") as HTMLElement;
      expect(singleStage.classList.contains("is-single-book")).toBe(true);
      expect(dom.container.querySelector(".shelf-resume-recent-strip")).toBeNull();

      // Multi reading books -> collapsed recent covers switch active book; overflow expands; expanded card opens directly
      await dom.render(
        createElement(ShelfResumeStage, {
          entries: books,
          provider: dummyProvider,
          compact: false,
          onOpen: (id) => opened.push(id),
        }),
      );
      const multiStage = dom.container.querySelector(".shelf-resume-stage") as HTMLElement;
      expect(multiStage.classList.contains("is-wide-multi")).toBe(true);
      const thumbs = dom.container.querySelectorAll(".shelf-resume-recent-thumb");
      expect(thumbs).toHaveLength(5);
      const overflow = dom.container.querySelector(".shelf-resume-recent-overflow");
      expect(overflow?.textContent).toBe("+1");

      // Click first recent thumbnail (b2) -> switches active resume book without opening
      await dom.click(thumbs[0]);
      expect(dom.container.querySelector(".shelf-resume-compact-title")?.textContent).toBe("在读之书 2");
      expect(opened).toEqual([]);

      // Click overflow "+1" -> expands to full dual-zone stage
      await dom.click(overflow!);
      expect(multiStage.classList.contains("is-expanded")).toBe(true);
      const recentCards = dom.container.querySelectorAll(".shelf-resume-recent-card");
      expect(recentCards).toHaveLength(3);

      // Click first recent card (b1, now first in otherReadingBooks) -> opens directly
      await dom.click(recentCards[0]);
      expect(opened).toEqual(["b1"]);
    } finally {
      await dom.dispose();
    }
  });
});
