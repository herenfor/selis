import { createElement, useState } from "react";
import { expect, it } from "vitest";
import { createReactDomHarness } from "../test/reactDomHarness";
import { ReaderTabStrip } from "./ReaderTabStrip";
import { SidebarDrawer, type SidebarTab } from "./SidebarDrawer";

const noop = () => {};

it("switches mounted reader tabs with Left/Right and Home/End", async () => {
  const dom = createReactDomHarness({ trackFocus: true });
  function Strip() {
    const [activeId, onSelect] = useState("a");
    return createElement(ReaderTabStrip, {
      tabs: ["a", "b", "c"].map((id) => ({ id, title: id })), activeId, onSelect,
      max: 5, recent: [], onClose: noop, onOpenNew: noop, onPickFromShelf: noop,
    });
  }
  try {
    await dom.render(createElement(Strip));
    const [a, b, c] = dom.container.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    a.focus();
    await dom.key(a, "ArrowRight");
    expect(document.activeElement).toBe(b);
    expect(b.getAttribute("aria-selected")).toBe("true");
    expect(a.getAttribute("tabindex")).toBe("-1");
    await dom.key(b, "End");
    expect(document.activeElement).toBe(c);
    await dom.key(c, "Home");
    expect(document.activeElement).toBe(a);
  } finally { await dom.dispose(); }
});

it("navigates the sidebar tabs without moving focus to the drawer actions", async () => {
  const dom = createReactDomHarness({ trackFocus: true, animationFrames: true, resizeObserver: true, matchMedia: () => true });
  function Drawer() {
    const [activeTab, onTabChange] = useState<SidebarTab>("toc");
    return createElement(SidebarDrawer, {
      open: true, mode: "docked", activeTab, onTabChange, onClose: noop, onModeChange: noop,
      toc: [], bookmarks: [], notes: [], onNavigateToc: noop, onSelectBookmark: noop, onNavigateNote: noop,
    });
  }
  try {
    await dom.render(createElement(Drawer));
    const [toc, , notes] = dom.container.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    toc.focus();
    expect(await dom.key(toc, "ArrowLeft")).toBe(true);
    expect(document.activeElement).toBe(notes);
    expect(notes.getAttribute("aria-selected")).toBe("true");
    await dom.key(notes, "Home");
    expect(document.activeElement).toBe(toc);
    expect(toc.getAttribute("tabindex")).toBe("0");
  } finally { await dom.dispose(); }
});
