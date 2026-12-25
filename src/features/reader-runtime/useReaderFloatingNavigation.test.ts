import { createElement, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { ReaderReturnControl } from "../../ui/ReaderReturnControl";
import { emptyReaderNavigationHistory, recordReaderNavigation } from "../../ui/readerNavigationHistory";
import { DOCK_DEFAULT_WIDTH } from "../../ui/sidebarDock";
import { useReaderFloatingNavigation } from "./useReaderFloatingNavigation";

function setup() {
  const dom = createReactDomHarness();
  vi.useFakeTimers();
  const history = recordReaderNavigation(emptyReaderNavigationHistory(), { spineIndex: 1, page: 2, anchor: null });
  let props = {
    history, autoHide: true, toolsRevealed: false, blocked: false, search: { count: 0, scanning: false },
    sidebarOpen: false, sidebarDocked: false, placement: "phone" as "phone" | "desktop", dockedWidth: DOCK_DEFAULT_WIDTH,
  };
  let promptShown = false, searchVisible = false;
  function Host() {
    const [shown, setShown] = useState(false);
    const ui = useReaderFloatingNavigation({
      history: props.history, autoHide: props.autoHide, toolsRevealed: props.toolsRevealed, blocked: props.blocked,
      search: props.search, sidebarOpen: props.sidebarOpen, sidebarDocked: props.sidebarDocked, shown, setShown,
    });
    promptShown = shown;
    searchVisible = ui.searchNavVisible;
    return ui.returnControlVisible && createElement(ReaderReturnControl, {
      back: "", forward: null, onBack: vi.fn(), onForward: vi.fn(), onDismiss: ui.dismiss,
      placement: props.placement, raised: props.placement === "phone" && props.toolsRevealed,
      aboveSearchNav: ui.searchNavVisible, dockedSide: props.sidebarDocked ? "left" : null,
      dockedWidth: props.dockedWidth, onInteractionChange: ui.setInteracting,
    });
  }
  return {
    dom, history, shown: () => promptShown, search: () => searchVisible,
    button: () => dom.container.querySelector<HTMLButtonElement>(".is-back"),
    root: () => dom.container.querySelector<HTMLElement>(".reader-return"),
    dismiss: () => dom.click(dom.container.querySelector(".is-dismiss")!),
    render: async (next: Partial<typeof props> = {}) => { props = { ...props, ...next }; await dom.render(createElement(Host)); },
    tick: (ms: number) => dom.run(() => { vi.advanceTimersByTime(ms); }),
    dispose: async () => { await dom.dispose(); vi.useRealTimers(); },
  };
}

describe("floating reader navigation", () => {
  it("times out the prompt, not history; each jump and re-enabling the setting get a full five seconds", async () => {
    const t = setup();
    try {
      await t.render();
      await t.tick(4999);
      expect(t.shown()).toBe(true);
      const history = recordReaderNavigation(t.history, { spineIndex: 3, page: 1, anchor: null });
      await t.render({ history });
      await t.tick(4999);
      expect(t.shown()).toBe(true);
      await t.tick(1);
      expect(t.shown()).toBe(false);
      expect(t.button()).toBeNull();
      expect(history.back.map(p => p.spineIndex)).toEqual([1, 3]);
      await t.render({ toolsRevealed: true });
      expect(t.button()).not.toBeNull();
      await t.render({ toolsRevealed: false, history: t.history, autoHide: false });
      await t.tick(10000);
      expect(t.shown()).toBe(true);
      await t.render({ autoHide: true });
      await t.tick(4999);
      expect(t.shown()).toBe(true);
      await t.tick(1);
      expect(t.shown()).toBe(false);
    } finally { await t.dispose(); }
  });

  it("gives tools their own reveal/dismiss lifetime, including jumps while tools stay open", async () => {
    const t = setup();
    try {
      await t.render();
      await t.dismiss();
      expect(t.button()).toBeNull();
      await t.render({ toolsRevealed: true });
      expect(t.button()).not.toBeNull();
      await t.dismiss();
      expect(t.button()).toBeNull();
      await t.render({ toolsRevealed: false });
      expect(t.button()).toBeNull();
      await t.render({ toolsRevealed: true });
      expect(t.button()).not.toBeNull();
      await t.dismiss();
      await t.render({ history: recordReaderNavigation(t.history, { spineIndex: 2, page: 1, anchor: null }) });
      expect(t.button()).not.toBeNull();
      await t.tick(6000);
      expect(t.shown()).toBe(true);
      await t.render({ toolsRevealed: false });
      expect(t.button()).toBeNull(); // the prompt expired during this reveal
    } finally { await t.dispose(); }
  });

  it("holds while hovered, dragging or keyboard focused and resets when interaction ends", async () => {
    const t = setup();
    try {
      await t.render();
      const button = t.button()!;
      // linkedom has no input-modality detection; emulate a keyboard focus ring.
      t.dom.define(button, "matches", { value: (sel: string) => sel === ":focus-visible" || Element.prototype.matches.call(button, sel) });
      const event = (type: string, pointerType = "mouse") => t.dom.dispatch(button,
        Object.assign(new t.dom.window.Event(type, { bubbles: true }), { pointerType, button: 0, pointerId: 1, clientX: 0, clientY: 0 }));
      for (const [begin, end] of [["pointerover", "pointerout"], ["pointerdown", "pointercancel"], ["focusin", "focusout"]]) {
        await t.tick(4900);
        await event(begin);
        await t.tick(9000);
        expect(t.shown(), begin).toBe(true);
        await event(end);
      }
      await t.tick(5000);
      expect(t.shown()).toBe(false);
    } finally { await t.dispose(); }
  });

  it("gives hits and scanning precedence while immersive, stacks on reveal, and hides both under blocking surfaces", async () => {
    const t = setup();
    try {
      for (const search of [{ count: 2, scanning: false }, { count: 0, scanning: true }]) {
        await t.render({ search, toolsRevealed: false });
        expect(t.search()).toBe(true);
        expect(t.button()).toBeNull();
        await t.render({ toolsRevealed: true });
        expect(t.button()?.closest(".is-raised.is-above-search-nav")).not.toBeNull();
        await t.render({ blocked: true });
        expect(t.search()).toBe(false);
        expect(t.button()).toBeNull();
        await t.render({ blocked: false });
      }
      await t.render({ search: { count: 0, scanning: false }, toolsRevealed: false });
      expect(t.search()).toBe(false);
      expect(t.button()).not.toBeNull();
    } finally { await t.dispose(); }
  });

  it("keeps the prompt beside a pinned sidebar but hides it under an overlay one", async () => {
    const t = setup();
    try {
      await t.render();
      expect(t.button()).not.toBeNull();
      await t.render({ sidebarOpen: true });
      expect(t.button()).toBeNull();
      await t.render({ sidebarOpen: true, sidebarDocked: true });
      expect(t.button()).not.toBeNull();
      await t.render({ sidebarOpen: false, sidebarDocked: true });
      expect(t.button()).not.toBeNull();
    } finally { await t.dispose(); }
  });

  it("moves the desktop prompt beside a docked sidebar as it resizes and releases it on close", async () => {
    const t = setup();
    try {
      await t.render({
        placement: "desktop", sidebarOpen: true, sidebarDocked: true, dockedWidth: DOCK_DEFAULT_WIDTH,
      });
      const dockLeft = () => t.root()!.style.getPropertyValue("--reader-return-dock-left");
      expect(t.root()!.className).toContain("is-desktop");
      expect(dockLeft()).toBe("var(--sidebar-dock-width, 320px)");

      await t.render({ dockedWidth: 420 });
      expect(dockLeft()).toBe("var(--sidebar-dock-width, 420px)");

      // Unpinned/closed: the prompt returns to its normal left inset.
      await t.render({ sidebarOpen: false, sidebarDocked: false });
      expect(dockLeft()).toBe("0px");
      expect(t.root()!.style.getPropertyValue("--reader-return-dock-right")).toBe("0px");
    } finally { await t.dispose(); }
  });

  it("#67: suppresses the standalone return popup when history is recorded from the Dynamic Island", async () => {
    const t = setup();
    try {
      const silentHistory = recordReaderNavigation(
        emptyReaderNavigationHistory(),
        { spineIndex: 2, page: 0, anchor: null },
        { suppressPrompt: true },
      );
      await t.render({ placement: "desktop", history: silentHistory });
      expect(t.shown()).toBe(false);
      expect(t.button()).toBeNull();
      expect(silentHistory.back).toHaveLength(1);

      // A normal TOC/search jump afterwards restores the floating prompt cleanly.
      const normalHistory = recordReaderNavigation(silentHistory, { spineIndex: 4, page: 1, anchor: null });
      await t.render({ placement: "desktop", history: normalHistory });
      expect(t.shown()).toBe(true);
      expect(t.button()).not.toBeNull();
    } finally { await t.dispose(); }
  });
});
