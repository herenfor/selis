import { createElement } from "react";
import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";
import type { Book } from "../core/types";
import { createReactDomHarness } from "../test/reactDomHarness";
import { useReaderShortcuts, type ReaderShortcutsDeps } from "./useReaderShortcuts";

function makeTestBook(): Book {
  return {
    version: 3,
    opfPath: "OEBPS/content.opf",
    metadata: { title: "Test", creator: "", language: "zh", identifier: "id" },
    manifest: new Map([
      ["c1", { id: "c1", href: "ch1.xhtml", mediaType: "application/xhtml+xml", properties: [] }],
      ["c2", { id: "c2", href: "ch2.xhtml", mediaType: "application/xhtml+xml", properties: [] }],
      ["c3", { id: "c3", href: "ch3.xhtml", mediaType: "application/xhtml+xml", properties: [] }],
    ]),
    spine: [
      { idref: "c1", linear: true },
      { idref: "c2", linear: true },
      { idref: "c3", linear: true },
    ],
    guide: [],
    toc: [],
    resources: new Map(),
    fixedLayout: false,
    issues: [],
    drmProtected: false,
  };
}

interface HostOptions {
  view: "shelf" | "reader";
  isFullscreen?: boolean;
  spineIndex?: number;
}

function createShortcutHarness() {
  const dom = createReactDomHarness({ frames: true });
  const book = makeTestBook();
  const reader = { nextPage: vi.fn(), prevPage: vi.fn() };
  const toggleFullscreen = vi.fn(async () => {});
  const openPanel = vi.fn();
  const closePanel = vi.fn();
  const handleTocNavigate = vi.fn(() => true);
  const handleToggleSidebar = vi.fn();
  const handleToggleBookmarks = vi.fn();
  const handleBookmarkButton = vi.fn();
  const viewRef: { current: "shelf" | "reader" } = { current: "shelf" };

  function Host({ view, isFullscreen = false, spineIndex = 1 }: HostOptions) {
    viewRef.current = view;
    useReaderShortcuts({
      runtime: { supportsVolumeKeyTurn: false } as ReaderShortcutsDeps["runtime"],
      view,
      viewRef,
      ready: true,
      book,
      pageProgression: "ltr",
      spineIndex,
      searchOpen: false,
      isFullscreen,
      fullscreenBusy: false,
      readerHistory: { back: [], forward: [] },
      readerDisplayReady: true,
      navigationPendingRef: { current: false },
      volumeKeyInputBlocked: false,
      volumeKeyTurn: false,
      volumeKeyReverse: false,
      volumeKeyGate: { request: vi.fn(async () => {}), cancel: vi.fn() },
      setShelfNotice: vi.fn(),
      showReaderNotice: vi.fn(),
      readerRef: { current: reader as unknown as NonNullable<ReaderShortcutsDeps["readerRef"]["current"]> },
      overlayHoverRef: { current: false },
      handleHistoryBack: vi.fn(),
      handleHistoryForward: vi.fn(),
      handleBookmarkButton,
      undoBookmarkRemoval: vi.fn(() => false),
      handleToggleBookmarks,
      handleToggleSidebar,
      toggleFullscreen,
      openPanel,
      closePanel,
      handleTocNavigate,
    });
    return createElement("div", { className: "shortcut-host" });
  }

  const pressKey = (target: EventTarget, key: string, init: Record<string, unknown> = {}) => {
    const event = Object.assign(
      new dom.window.Event("keydown", { bubbles: true, cancelable: true }),
      { key },
      init,
    );
    target.dispatchEvent(event);
    return event;
  };

  return {
    dom,
    Host,
    pressKey,
    reader,
    toggleFullscreen,
    openPanel,
    closePanel,
    handleTocNavigate,
    handleToggleSidebar,
    handleToggleBookmarks,
    handleBookmarkButton,
  };
}

describe("useReaderShortcuts lifecycle and iframe keyboard forwarding", () => {
  it("registers zero polling timers, MutationObservers, or document load listeners while on the bookshelf", async () => {
    const t = createShortcutHarness();
    const intervalSpy = vi.spyOn(globalThis, "setInterval");
    const observeSpy = vi.spyOn(t.dom.window.MutationObserver.prototype, "observe");
    const addDocListenerSpy = vi.spyOn(document, "addEventListener");
    try {
      await t.dom.render(createElement(t.Host, { view: "shelf", isFullscreen: true }));

      expect(intervalSpy).not.toHaveBeenCalled();
      expect(observeSpy).not.toHaveBeenCalled();
      expect(addDocListenerSpy.mock.calls.filter(([type]) => type === "load")).toHaveLength(0);

      // Mutating bookshelf DOM nodes never triggers document-wide iframe scans.
      const querySpy = vi.spyOn(document, "querySelectorAll");
      const card = document.createElement("button");
      card.textContent = "Book Card";
      document.body.appendChild(card);
      await Promise.resolve();
      expect(querySpy).not.toHaveBeenCalled();

      // Even an iframe present while on shelf is ignored until entering reader view.
      const shelfFrame = document.body.appendChild(document.createElement("iframe"));
      const shelfDoc = parseHTML("<html><body><p>Preview</p></body></html>").document;
      t.dom.define(shelfFrame, "contentDocument", { value: shelfDoc });
      shelfFrame.dispatchEvent(new t.dom.window.Event("load"));
      t.pressKey(shelfDoc.querySelector("p")!, "F11");
      expect(t.toggleFullscreen).not.toHaveBeenCalled();

      // Host window fullscreen shortcuts remain active on the bookshelf.
      expect(t.pressKey(t.dom.window, "Escape").defaultPrevented).toBe(true);
      expect(t.toggleFullscreen).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
      await t.dom.dispose();
    }
  });

  it("attaches to existing, dynamically inserted, and reloaded iframes in reader view without polling, and tears down cleanly on shelf return", async () => {
    const t = createShortcutHarness();
    const intervalSpy = vi.spyOn(globalThis, "setInterval");
    const disconnectSpy = vi.spyOn(t.dom.window.MutationObserver.prototype, "disconnect");
    try {
      // 1. Existing iframe already mounted before switching to reader view.
      const existingFrame = document.body.appendChild(document.createElement("iframe"));
      const existingDoc = parseHTML(
        "<html><body><input type='text' /><button>Audio</button><p>Chapter 2</p></body></html>",
      ).document;
      t.dom.define(existingFrame, "contentDocument", { value: existingDoc });

      await t.dom.render(createElement(t.Host, { view: "reader", isFullscreen: true, spineIndex: 1 }));
      expect(intervalSpy).not.toHaveBeenCalled();

      const bodyText = existingDoc.querySelector("p")!;
      const button = existingDoc.querySelector("button")!;
      const input = existingDoc.querySelector("input")!;

      // Forwards Escape, F11, [, ], and modifier shortcuts from iframe to host window.
      expect(t.pressKey(bodyText, "Escape").defaultPrevented).toBe(true);
      expect(t.toggleFullscreen).toHaveBeenCalledTimes(1);
      expect(t.pressKey(bodyText, "F11").defaultPrevented).toBe(true);
      expect(t.toggleFullscreen).toHaveBeenCalledTimes(2);

      expect(t.pressKey(bodyText, "[").defaultPrevented).toBe(true);
      expect(t.handleTocNavigate).toHaveBeenLastCalledWith("OEBPS/ch1.xhtml");
      expect(t.pressKey(bodyText, "]").defaultPrevented).toBe(true);
      expect(t.handleTocNavigate).toHaveBeenLastCalledWith("OEBPS/ch3.xhtml");

      expect(t.pressKey(bodyText, "f", { ctrlKey: true }).defaultPrevented).toBe(true);
      expect(t.openPanel).toHaveBeenCalledWith("search");
      expect(t.pressKey(bodyText, "t", { ctrlKey: true }).defaultPrevented).toBe(true);
      expect(t.handleToggleSidebar).toHaveBeenCalledTimes(1);
      expect(t.pressKey(bodyText, "b", { ctrlKey: true }).defaultPrevented).toBe(true);
      expect(t.handleBookmarkButton).toHaveBeenCalledTimes(1);
      expect(t.pressKey(bodyText, "B", { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true);
      expect(t.handleToggleBookmarks).toHaveBeenCalledTimes(1);

      // IME composition and page-key-owning controls stop propagation before chapter paginator.
      const paginatorListener = vi.fn();
      existingDoc.addEventListener("keydown", paginatorListener);
      t.pressKey(button, " ");
      t.pressKey(input, "ArrowRight");
      t.pressKey(bodyText, "ArrowLeft", { keyCode: 229 });
      t.pressKey(bodyText, "a", { ctrlKey: true, isComposing: true });
      expect(paginatorListener).not.toHaveBeenCalled();
      t.pressKey(bodyText, "]", { keyCode: 229 });
      expect(t.handleTocNavigate).toHaveBeenCalledTimes(2);
      // Escape inside a focused control inside the iframe still forwards to host.
      expect(t.pressKey(input, "Escape").defaultPrevented).toBe(true);
      expect(t.toggleFullscreen).toHaveBeenCalledTimes(3);

      // 2. Ordinary non-iframe DOM mutations do NOT trigger document.querySelectorAll("iframe").
      const docQuerySpy = vi.spyOn(document, "querySelectorAll");
      const footerSpan = document.createElement("span");
      footerSpan.textContent = "42%";
      document.body.appendChild(footerSpan);
      await Promise.resolve();
      expect(docQuerySpy).not.toHaveBeenCalled();
      docQuerySpy.mockRestore();

      // 3. Dynamically inserted wrapper containing an iframe + subsequent srcdoc reload.
      const wrapper = document.createElement("div");
      const dynamicFrame = wrapper.appendChild(document.createElement("iframe"));
      const initialBlankDoc = parseHTML("<html><body><p>Blank</p></body></html>").document;
      t.dom.define(dynamicFrame, "contentDocument", { value: initialBlankDoc });
      document.body.appendChild(wrapper);
      await Promise.resolve();

      expect(t.pressKey(initialBlankDoc.querySelector("p")!, "t", { ctrlKey: true }).defaultPrevented).toBe(true);
      expect(t.handleToggleSidebar).toHaveBeenCalledTimes(2);

      // Replace contentDocument and dispatch a non-bubbling load event (real browser iframe load).
      const reloadedDoc = parseHTML("<html><body><p>Reloaded Chapter</p></body></html>").document;
      t.dom.define(dynamicFrame, "contentDocument", { value: reloadedDoc });
      dynamicFrame.dispatchEvent(new t.dom.window.Event("load"));

      expect(t.pressKey(reloadedDoc.querySelector("p")!, "]").defaultPrevented).toBe(true);
      expect(t.handleTocNavigate).toHaveBeenCalledTimes(3);

      // 4. Switching back to shelf tears down observers, load listeners, and kept-alive iframe forwarders.
      const removeDocListenerSpy = vi.spyOn(document, "removeEventListener");
      await t.dom.render(createElement(t.Host, { view: "shelf", isFullscreen: true, spineIndex: 1 }));

      expect(disconnectSpy).toHaveBeenCalledTimes(1);
      expect(removeDocListenerSpy.mock.calls.filter(([type]) => type === "load")).toHaveLength(1);

      expect(t.pressKey(bodyText, "t", { ctrlKey: true }).defaultPrevented).toBe(false);
      expect(t.pressKey(reloadedDoc.querySelector("p")!, "F11").defaultPrevented).toBe(false);
      expect(t.handleToggleSidebar).toHaveBeenCalledTimes(2);
      expect(t.toggleFullscreen).toHaveBeenCalledTimes(3);

      // 5. Re-entering reader view re-attaches kept-alive iframes once without duplicate forwarding.
      await t.dom.render(createElement(t.Host, { view: "reader", isFullscreen: true, spineIndex: 1 }));
      expect(t.pressKey(reloadedDoc.querySelector("p")!, "t", { ctrlKey: true }).defaultPrevented).toBe(true);
      expect(t.handleToggleSidebar).toHaveBeenCalledTimes(3);
    } finally {
      vi.restoreAllMocks();
      await t.dom.dispose();
    }
  });
});
