import { describe, expect, it, vi } from "vitest";
import { createElement, StrictMode } from "react";
import { createReactDomHarness } from "../test/reactDomHarness";
import { InteractionIdleGate } from "../features/reader-runtime/interactionIdleGate";
import {
  panelPrepReducer,
  PANEL_PREP_BUDGET_MS,
  PANEL_PREP_IDLE_DELAY_MS,
  PANEL_PREP_STAGE_GAP_MS,
  useOpeningPanelPrep,
} from "./openingPanelPrep";
import { ReaderOpening } from "./ReaderOpening";
import { PAGE_CLOSE_MS } from "./menuMotion";
import { AaPopover, type AaPopoverProps } from "./AaPopover";
import { SidebarDrawer, type SidebarDrawerProps } from "./SidebarDrawer";
import { createSidebarNavigationMemory } from "./sidebarSwipe";
import type { TocNode } from "../core/types";

describe("opening panel preparation session", () => {
  it("transitions cleanly across waiting -> aa -> waiting-toc -> toc -> done and ignores stale or out-of-order events", () => {
    let state = panelPrepReducer(null, { type: "start", key: "old" });
    expect(state).toEqual({ key: "old", stage: "waiting" });
    expect(panelPrepReducer(state, { type: "start", key: "old" })).toBe(state);
    // A newer book replaces the session; the old book's events are ignored.
    state = panelPrepReducer(state, { type: "start", key: "new" });
    expect(state).toEqual({ key: "new", stage: "waiting" });
    expect(panelPrepReducer(state, { type: "mount", key: "old", stage: "aa" })).toBe(state);
    expect(panelPrepReducer(state, { type: "prepared", key: "old", stage: "aa" })).toBe(state);
    expect(panelPrepReducer(state, { type: "expire", key: "old" })).toBe(state);
    // Out-of-order mounts and completions are rejected.
    expect(panelPrepReducer(state, { type: "mount", key: "new", stage: "toc" })).toBe(state);
    expect(panelPrepReducer(state, { type: "prepared", key: "new", stage: "aa" })).toBe(state);

    state = panelPrepReducer(state, { type: "mount", key: "new", stage: "aa" });
    expect(state).toEqual({ key: "new", stage: "aa" });
    expect(panelPrepReducer(state, { type: "prepared", key: "new", stage: "toc" })).toBe(state);

    state = panelPrepReducer(state, { type: "prepared", key: "new", stage: "aa" });
    expect(state).toEqual({ key: "new", stage: "waiting-toc" });
    expect(panelPrepReducer(state, { type: "mount", key: "new", stage: "aa" })).toBe(state);

    state = panelPrepReducer(state, { type: "mount", key: "new", stage: "toc" });
    expect(state).toEqual({ key: "new", stage: "toc" });
    expect(panelPrepReducer(state, { type: "prepared", key: "new", stage: "aa" })).toBe(state);

    state = panelPrepReducer(state, { type: "prepared", key: "new", stage: "toc" });
    expect(state).toEqual({ key: "new", stage: "done" });
    expect(panelPrepReducer(state, { type: "expire", key: "new" })).toBe(state);

    // Expire jumps any non-done stage for the current key to done.
    const mid = panelPrepReducer({ key: "exp", stage: "waiting-toc" }, { type: "expire", key: "exp" });
    expect(mid).toEqual({ key: "exp", stage: "done" });
    expect(panelPrepReducer(state, { type: "release" })).toBeNull();
  });

  it("defers incrementally through InteractionIdleGate without blocking opening, and respects holds/inputs", async () => {
    vi.useFakeTimers();
    const dom = createReactDomHarness({ animationFrames: 16 });
    const gate = new InteractionIdleGate();
    let api!: ReturnType<typeof useOpeningPanelPrep>;
    const Probe = (props: { session: string | null }) => {
      api = useOpeningPanelPrep(props.session, gate);
      return null;
    };
    const advance = (ms: number) => dom.run(() => { vi.advanceTimersByTime(ms); });
    try {
      gate.beginHold("opening-anim");
      await dom.render(createElement(Probe, { session: "book-a" }));
      // Never mounts panels synchronously on session start.
      expect(api).toMatchObject({ aa: false, toc: false, done: false });
      await advance(PANEL_PREP_IDLE_DELAY_MS * 3);
      expect(api).toMatchObject({ aa: false, toc: false, done: false });

      // Gate release waits for PANEL_PREP_IDLE_DELAY_MS before mounting Aa.
      await dom.run(() => gate.endHold("opening-anim"));
      await advance(PANEL_PREP_IDLE_DELAY_MS - 1);
      expect(api).toMatchObject({ aa: false, toc: false, done: false });
      await advance(1);
      expect(api).toMatchObject({ aa: true, toc: false, done: false });

      // Aa finishes preparing -> frame yields -> waits PANEL_PREP_STAGE_GAP_MS before TOC.
      api.prepared("book-a", "aa");
      await advance(16);
      expect(api).toMatchObject({ aa: true, toc: false, done: false });

      // Mid-gap user input immediately postpones TOC mount by PANEL_PREP_STAGE_GAP_MS.
      await advance(PANEL_PREP_STAGE_GAP_MS - 20);
      await dom.run(() => gate.noteInput());
      await advance(PANEL_PREP_STAGE_GAP_MS - 1);
      expect(api).toMatchObject({ aa: true, toc: false, done: false });
      await advance(1);
      expect(api).toMatchObject({ aa: true, toc: true, done: false });

      api.prepared("book-a", "toc");
      await advance(16);
      expect(api).toMatchObject({ aa: true, toc: true, done: true });

      // Leaving reader releases panels cleanly.
      await dom.render(createElement(Probe, { session: null }));
      expect(api).toMatchObject({ aa: false, toc: false, done: false });

      // Unmount never disposes the shared external gate.
      await dom.dispose();
      expect(gate.isBusy()).toBe(false);
    } finally {
      gate.dispose();
      vi.useRealTimers();
    }
  });

  it("advances via per-stage fallback budget if prepared never fires and ignores stale book completions", async () => {
    vi.useFakeTimers();
    const dom = createReactDomHarness({ animationFrames: 16 });
    const gate = new InteractionIdleGate({ cooldownMs: 0 });
    let api!: ReturnType<typeof useOpeningPanelPrep>;
    const Probe = (props: { session: string | null }) => {
      api = useOpeningPanelPrep(props.session, gate);
      return null;
    };
    const advance = (ms: number) => dom.run(() => { vi.advanceTimersByTime(ms); });
    try {
      await dom.render(createElement(Probe, { session: "book-a" }));
      await advance(PANEL_PREP_IDLE_DELAY_MS);
      expect(api).toMatchObject({ aa: true, toc: false, done: false });
      // book-a reports late after moving to book-b.
      api.prepared("book-a", "aa");
      await dom.render(createElement(Probe, { session: "book-b" }));
      expect(api).toMatchObject({ aa: false, toc: false, done: false });
      await advance(PANEL_PREP_IDLE_DELAY_MS);
      expect(api).toMatchObject({ aa: true, toc: false, done: false });

      // Fallback advances aa -> waiting-toc -> toc -> done without prepared().
      await advance(PANEL_PREP_BUDGET_MS);
      expect(api).toMatchObject({ aa: true, toc: false, done: false });
      await advance(PANEL_PREP_STAGE_GAP_MS);
      expect(api).toMatchObject({ aa: true, toc: true, done: false });
      await advance(PANEL_PREP_BUDGET_MS);
      expect(api).toMatchObject({ aa: true, toc: true, done: true });
    } finally {
      gate.dispose();
      await dom.dispose();
      vi.useRealTimers();
    }
  });

  it("a late old visit cannot cancel the current visit's prepared frame, even for the same book, and stays StrictMode safe", async () => {
    vi.useFakeTimers();
    const dom = createReactDomHarness({ animationFrames: 16 });
    let api!: ReturnType<typeof useOpeningPanelPrep>;
    const Probe = (props: { session: string | null }) => {
      api = useOpeningPanelPrep(props.session);
      return null;
    };
    const advance = (ms: number) => dom.run(() => { vi.advanceTimersByTime(ms); });
    try {
      await dom.render(createElement(StrictMode, null, createElement(Probe, { session: "same-book" })));
      await advance(PANEL_PREP_IDLE_DELAY_MS);
      expect(api).toMatchObject({ aa: true, toc: false, done: false });
      const oldPrepared = api.prepared;

      await dom.render(createElement(StrictMode, null, createElement(Probe, { session: null })));
      await dom.render(createElement(StrictMode, null, createElement(Probe, { session: "same-book" })));
      await advance(PANEL_PREP_IDLE_DELAY_MS);
      expect(api).toMatchObject({ aa: true, toc: false, done: false });

      api.prepared("same-book", "aa");
      oldPrepared("same-book", "aa");
      await advance(16);
      await advance(PANEL_PREP_STAGE_GAP_MS);
      expect(api).toMatchObject({ aa: true, toc: true, done: false });

      api.prepared("same-book", "toc");
      oldPrepared("same-book", "aa");
      await advance(16);
      expect(api).toMatchObject({ aa: true, toc: true, done: true });
    } finally {
      await dom.dispose();
      vi.useRealTimers();
    }
  });
});

describe("ReaderOpening veil timing", () => {
  it("lifts on visible=false without resetting exit timers when title or stage changes, and schedules nothing when initially hidden", async () => {
    vi.useFakeTimers();
    const dom = createReactDomHarness({
      computedStyle: () => ({ "--page-out": `${PAGE_CLOSE_MS}ms` } as unknown as Partial<CSSStyleDeclaration>),
    });
    const advance = (ms: number) => dom.run(() => { vi.advanceTimersByTime(ms); });
    try {
      // Initially hidden: mounts nothing and schedules no leave/unmount timers.
      await dom.render(createElement(ReaderOpening, { visible: false, title: "", stage: "" }));
      expect(dom.container.querySelector(".reader-opening")).toBeNull();
      expect(vi.getTimerCount()).toBe(0);

      // Opening visible: renders title and stage.
      await dom.render(createElement(ReaderOpening, { visible: true, title: "Book One", creator: "Author", stage: "Opening" }));
      const veil = () => dom.container.querySelector(".reader-opening");
      expect(veil()).not.toBeNull();
      expect(veil()?.className).not.toContain("is-leaving");

      // First page ready -> visible=false starts 16ms debounce + 240ms leave transition.
      await dom.render(createElement(ReaderOpening, { visible: false, title: "Book One", creator: "Author", stage: "Ready" }));
      await advance(15);
      expect(veil()?.className).not.toContain("is-leaving");
      await advance(1);
      expect(veil()?.className).toContain("is-leaving");
      // Leaving keeps frozen title & stage text from while visible.
      expect(dom.container.querySelector(".reader-opening-title")?.textContent).toBe("Book One");
      expect(dom.container.querySelector(".reader-opening-stage")?.textContent).toBe("Opening");

      // Mutating title/stage/creator while visible=false must NOT cancel/restart the unmount timer.
      await advance(100);
      await dom.render(createElement(ReaderOpening, { visible: false, title: "", creator: undefined, stage: "Mutated" }));
      await advance(PAGE_CLOSE_MS - 101);
      expect(veil()).not.toBeNull();
      await advance(1);
      expect(veil()).toBeNull();
    } finally {
      await dom.dispose();
      vi.useRealTimers();
    }
  });

  it("unmounts immediately when --page-out / pageCloseMs() is 0ms (prefers-reduced-motion)", async () => {
    vi.useFakeTimers();
    const dom = createReactDomHarness({
      computedStyle: () => ({ "--page-out": "0ms" } as unknown as Partial<CSSStyleDeclaration>),
    });
    try {
      await dom.render(createElement(ReaderOpening, { visible: true, title: "Reduced Motion Book", stage: "Opening" }));
      expect(dom.container.querySelector(".reader-opening")).not.toBeNull();

      await dom.render(createElement(ReaderOpening, { visible: false, title: "Reduced Motion Book", stage: "Ready" }));
      expect(dom.container.querySelector(".reader-opening")).toBeNull();
    } finally {
      await dom.dispose();
      vi.useRealTimers();
    }
  });
});

// The panels only need observers and frames to exist.
function createPanelHarness() {
  const dom = createReactDomHarness({
    resizeObserver: true,
    animationFrames: 0,
    computedStyle: () => ({ height: "32px", boxSizing: "border-box", paddingTop: "0", paddingBottom: "0",
      borderTopWidth: "0", borderBottomWidth: "0", transform: "none" }),
    // Reduced motion: tab switches land at once (linkedom has no Web Animations).
    matchMedia: () => true,
  });
  dom.define(dom.window, "DOMMatrixReadOnly", { writable: true, value: class { m41 = 0; } });
  // A 600px-tall pane at the top of its drawer, so the TOC can center.
  dom.metrics(dom.window.HTMLElement.prototype, { clientHeight: 600, offsetTop: 0 });
  return dom;
}

describe("prepared panels are reused by the first real opening", () => {
  const aaProps = (over: Partial<AaPopoverProps>): AaPopoverProps => ({
    fontSize: 18, onFontSizeChange: vi.fn(), onFontDec: vi.fn(), onFontInc: vi.fn(),
    theme: "light", onThemeChange: vi.fn(), onOpenFontSettings: vi.fn(),
    lineHeight: 1.7, onLineHeightChange: vi.fn(), pageMargins: {}, onPageMarginsChange: vi.fn(),
    readingMode: "paginated", onReadingModeChange: vi.fn(), onTurnAnimationChange: vi.fn(),
    onCustomCssChange: vi.fn(), onResetDefaults: vi.fn(), onToggleLog: vi.fn(), onClose: vi.fn(),
    ...over,
  });

  it("Aa: the detailed warm-up draws Advanced open and every opening starts as the reader left it", async () => {
    const dom = createPanelHarness();
    const props = aaProps({ open: false });
    const expanded = () => dom.container.querySelector(".aa-group-toggle")?.getAttribute("aria-expanded");
    try {
      await dom.render(createElement(AaPopover, { ...props, paintWarm: "detailed" }));
      const dialog = dom.container.querySelector(".aa-popover") as HTMLElement;
      const body = dom.container.querySelector(".aa-main-body") as HTMLElement;
      expect(dialog.className).toContain("is-paint-warm");
      expect(dialog.hasAttribute("inert")).toBe(true);
      expect(expanded()).toBe("true");
      for (const [name, value] of Object.entries(props)) {
        if (typeof value === "function") expect(value, name).not.toHaveBeenCalled();
      }
      // The stage ends while closed: Advanced folds back, the page is at its top.
      await dom.render(createElement(AaPopover, props));
      expect(dialog.className).not.toContain("is-paint-warm");
      expect(expanded()).toBe("false");
      expect(body.scrollTop).toBe(0);
      // Opened in the middle of the stage: opens as itself, not as a warm-up.
      await dom.render(createElement(AaPopover, { ...props, paintWarm: "detailed" }));
      expect(expanded()).toBe("true");
      await dom.render(createElement(AaPopover, { ...props, open: true, paintWarm: "detailed" }));
      expect(dialog.className).not.toContain("is-paint-warm");
      expect(expanded()).toBe("false");
    } finally {
      await dom.dispose();
    }
  });

  it("Aa: a sub-page suspends it in place; returning keeps its scroll and skips the entrance, a real close resets", async () => {
    const dom = createPanelHarness();
    const props = aaProps({ open: true });
    try {
      await dom.render(createElement(AaPopover, props));
      const body = dom.container.querySelector(".aa-main-body") as HTMLElement;
      body.scrollTop = 90;
      // Into a sub-page and back: same scroll, no entrance.
      await dom.render(createElement(AaPopover, { ...props, open: false, suspended: true }));
      await dom.render(createElement(AaPopover, { ...props, open: true }));
      const dialog = dom.container.querySelector(".aa-popover") as HTMLElement;
      expect(dialog.className).toContain("is-resumed");
      expect(body.scrollTop).toBe(90);
      // A sub-page closed for good (menu closed from it) resets like any close.
      await dom.render(createElement(AaPopover, { ...props, open: false, suspended: true }));
      await dom.render(createElement(AaPopover, { ...props, open: false, suspended: false }));
      await dom.render(createElement(AaPopover, { ...props, open: true }));
      expect(dialog.className).not.toContain("is-resumed");
      expect(body.scrollTop).toBe(0);
    } finally {
      await dom.dispose();
    }
  });

  it("Aa: prepared hidden without user callbacks or focus, then opened in place on the main page", async () => {
    const dom = createPanelHarness();
    const onPrepared = vi.fn();
    const props = aaProps({ open: false, onPrepared });
    try {
      await dom.render(createElement(AaPopover, props));
      const dialog = dom.container.querySelector(".aa-popover") as HTMLElement;
      const focus = vi.fn();
      dialog.focus = focus;
      expect(onPrepared).toHaveBeenCalledTimes(1);
      expect(dialog.className).toContain("is-warm");
      expect(dialog.getAttribute("aria-hidden")).toBe("true");
      expect(dialog.hasAttribute("inert")).toBe(true);
      expect(dom.container.querySelector(".aa-popover-backdrop")).toBeNull();
      for (const [name, value] of Object.entries(props)) {
        if (name !== "onPrepared" && typeof value === "function") expect(value, name).not.toHaveBeenCalled();
      }

      await dom.render(createElement(AaPopover, { ...props, open: true }));
      expect(dom.container.querySelector(".aa-popover")).toBe(dialog);
      expect(dialog.className).not.toContain("is-warm");
      expect(dialog.hasAttribute("inert")).toBe(false);
      expect(dom.container.querySelector(".aa-popover-backdrop")).not.toBeNull();
      expect(focus).toHaveBeenCalledTimes(1);

      // Scroll, close: the next opening starts at the main page top.
      const main = dom.container.querySelector(".aa-main-body") as HTMLElement;
      main.scrollTop = 120;
      await dom.render(createElement(AaPopover, { ...props, open: false }));
      await dom.render(createElement(AaPopover, { ...props, open: true }));
      expect(dom.container.querySelector(".aa-popover")).toBe(dialog);
      expect(main.scrollTop).toBe(0);
      expect(onPrepared).toHaveBeenCalledTimes(1);
    } finally {
      await dom.dispose();
    }
  });

  it("TOC: prepared without centering or remembering a position; the real opening does", async () => {
    const dom = createPanelHarness();
    const toc: TocNode[] = Array.from({ length: 200 }, (_, i) => ({ label: `Chapter ${i + 1}`, href: `c${i}.xhtml`, children: [] }));
    const memory = createSidebarNavigationMemory();
    const onPrepared = vi.fn();
    const props: SidebarDrawerProps = {
      open: false, warm: true, onPrepared, navigationMemory: memory, activeTab: "toc", onTabChange: vi.fn(),
      mode: "overlay", onModeChange: vi.fn(), onClose: vi.fn(), toc, activeHref: "c150.xhtml", onNavigateToc: vi.fn(),
      bookmarks: [], onSelectBookmark: vi.fn(), notes: [], onNavigateNote: vi.fn(),
    };
    try {
      await dom.render(createElement(SidebarDrawer, props));
      const drawer = dom.container.querySelector(".sidebar-drawer") as HTMLElement;
      expect(onPrepared).toHaveBeenCalledTimes(1);
      expect(drawer.className).toContain("is-warm");
      expect(drawer.hasAttribute("inert")).toBe(true);
      expect(dom.container.querySelector(".sidebar-backdrop")).toBeNull();
      // A window of rows, not the whole TOC; nothing remembered or navigated yet.
      expect(drawer.querySelectorAll("[data-toc-key]").length).toBeLessThan(80);
      expect(memory.scrollTop.toc).toBeUndefined();
      expect(props.onTabChange).not.toHaveBeenCalled();
      expect(props.onNavigateToc).not.toHaveBeenCalled();

      await dom.render(createElement(SidebarDrawer, { ...props, open: true }));
      expect(dom.container.querySelector(".sidebar-drawer")).toBe(drawer);
      expect(drawer.className).not.toContain("is-warm");
      expect(memory.scrollTop.toc).toBeDefined();
      expect(drawer.querySelector('[aria-current="location"]')?.textContent).toContain("Chapter 151");
    } finally {
      await dom.dispose();
    }
  });

  it("TOC: a landed progress jump centers its entry once; a jump inside one entry keeps the user's scroll", async () => {
    const dom = createPanelHarness();
    const toc: TocNode[] = Array.from({ length: 200 }, (_, i) => ({ label: `Chapter ${i + 1}`, href: `c${i}.xhtml`, children: [] }));
    const memory = createSidebarNavigationMemory();
    const props: SidebarDrawerProps = {
      open: true, warm: true, navigationMemory: memory, activeTab: "toc", onTabChange: vi.fn(),
      mode: "overlay", onModeChange: vi.fn(), onClose: vi.fn(), toc, activeHref: "c150.xhtml", onNavigateToc: vi.fn(),
      bookmarks: [], onSelectBookmark: vi.fn(), notes: [], onNavigateNote: vi.fn(),
    };
    const userScrollsToTop = () => {
      const pane = dom.container.querySelector(".sidebar-toc-pane") as HTMLElement;
      pane.scrollTop = 0;
      memory.scrollTop.toc = 0;
      return pane;
    };
    try {
      await dom.render(createElement(SidebarDrawer, props));
      userScrollsToTop();
      await dom.render(createElement(SidebarDrawer, { ...props, open: false }));
      // Landed while closed: kept until the TOC opens again.
      memory.tocFollow = { generation: 1, fromHref: "c150.xhtml" };
      await dom.render(createElement(SidebarDrawer, { ...props, open: false, activeHref: "c120.xhtml" }));
      expect(memory.tocFollow).toBeDefined();
      await dom.render(createElement(SidebarDrawer, { ...props, activeHref: "c120.xhtml" }));
      const pane = dom.container.querySelector(".sidebar-toc-pane") as HTMLElement;
      expect(memory.tocFollow).toBeUndefined();
      expect(pane.scrollTop).toBeGreaterThan(100 * 32);
      expect(memory.scrollTop.toc).toBe(pane.scrollTop);
      expect(dom.container.querySelector('[aria-current="location"]')?.textContent).toContain("Chapter 121");

      // Open drawer, jump that stays inside Chapter 121: no scroll back.
      userScrollsToTop();
      memory.tocFollow = { generation: 2, fromHref: "c120.xhtml" };
      await dom.render(createElement(SidebarDrawer, { ...props, activeHref: "c120.xhtml" }));
      expect(memory.tocFollow).toBeUndefined();
      expect(pane.scrollTop).toBe(0);
    } finally {
      await dom.dispose();
    }
  });

  it("TOC: a landed jump the reader has since left is not followed when the TOC opens", async () => {
    const dom = createPanelHarness();
    const toc: TocNode[] = Array.from({ length: 200 }, (_, i) => ({ label: `Chapter ${i + 1}`, href: `c${i}.xhtml`, children: [] }));
    const memory = createSidebarNavigationMemory();
    const props: SidebarDrawerProps = {
      open: false, warm: true, navigationMemory: memory, activeTab: "toc", onTabChange: vi.fn(),
      mode: "overlay", onModeChange: vi.fn(), onClose: vi.fn(), toc, activeHref: "c10.xhtml", onNavigateToc: vi.fn(),
      bookmarks: [], onSelectBookmark: vi.fn(), notes: [], onNavigateNote: vi.fn(),
    };
    try {
      // The first real opening centers by itself; the user then scrolls to the top and closes.
      await dom.render(createElement(SidebarDrawer, { ...props, open: true }));
      const pane = dom.container.querySelector(".sidebar-toc-pane") as HTMLElement;
      pane.scrollTop = 0;
      memory.scrollTop.toc = 0;
      await dom.render(createElement(SidebarDrawer, props));
      // A (Chapter 11) jumped to B (Chapter 151) while closed; then a normal navigation went on to C (Chapter 41).
      memory.tocFollow = { generation: 1, fromHref: "c10.xhtml", toHref: "c150.xhtml" };
      await dom.render(createElement(SidebarDrawer, { ...props, activeHref: "c150.xhtml" }));
      await dom.render(createElement(SidebarDrawer, { ...props, activeHref: "c40.xhtml" }));
      await dom.render(createElement(SidebarDrawer, { ...props, open: true, activeHref: "c40.xhtml" }));
      expect(memory.tocFollow).toBeUndefined();
      // Reopen follows the current entry C, not the stale progress landing B.
      const currentTop = 40 * 32 - (600 - 32) / 2;
      expect(pane.scrollTop).toBe(currentTop);
      expect(pane.querySelector('[aria-current="location"]')?.textContent).toContain("Chapter 41");

      // Still on the landed entry: the same pending jump is followed.
      await dom.render(createElement(SidebarDrawer, { ...props, activeHref: "c150.xhtml" }));
      expect(pane.scrollTop).toBe(currentTop);
      memory.tocFollow = { generation: 2, fromHref: "c10.xhtml", toHref: "c150.xhtml" };
      await dom.render(createElement(SidebarDrawer, { ...props, open: true, activeHref: "c150.xhtml" }));
      expect(memory.tocFollow).toBeUndefined();
      expect(pane.scrollTop).toBeGreaterThan(100 * 32);
    } finally {
      await dom.dispose();
    }
  });
});
