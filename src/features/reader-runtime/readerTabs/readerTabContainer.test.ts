import { act, createElement, forwardRef, useEffect, useImperativeHandle } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import type { Book } from "../../../core/types";
import type { ResourceServer } from "../../../render/resources";
import { DEFAULT_SETTINGS } from "../../../render/settings";
import { createChapterCountCollection } from "../../../ui/chapterCounts";
import { emptyReaderNavigationHistory } from "../../../ui/readerNavigationHistory";
import type { ReaderHandle, ReaderViewProps } from "../../../ui/ReaderView";
import type { KeptAliveTabSession } from "./keepAlivePool";

const mountedMounts = new Map<string, number>();
const renderedProps = new Map<string, ReaderViewProps & { dockedSide: "left" | "right" | null }>();

vi.mock("../../../ui/SourceReaderView", () => ({
  SourceReaderView: forwardRef<ReaderHandle, ReaderViewProps & { dockedSide: "left" | "right" | null }>(
    function MockSourceReaderView(props, ref) {
      const id = props.book.metadata.title;
      renderedProps.set(id, props);
      useImperativeHandle(ref, () => ({
        diagnose: () => id,
      } as unknown as ReaderHandle), [id]);
      useEffect(() => {
        mountedMounts.set(id, (mountedMounts.get(id) ?? 0) + 1);
      }, [id]);
      return createElement("div", {
        "data-mock-book": id,
        "data-suspended": String(props.tabSuspended === true),
        "data-input-paused": String(props.inputPaused === true),
      });
    },
  ),
}));

import { ReaderTabContainer } from "./ReaderTabContainer";

function makeTab(id: string): KeptAliveTabSession {
  const book = { metadata: { title: id }, spine: [] } as unknown as Book;
  const server = { revokeAll: vi.fn() } as unknown as ResourceServer;
  return {
    id,
    bookKey: `key:${id}`,
    book,
    server,
    countCacheKey: `hash:${id}`,
    generation: 1,
    progressLease: { bookId: id, generation: 1 },
    spineIndex: 0,
    anchor: undefined,
    anchorNonce: 0,
    startAtEnd: { nonce: 0, atEnd: false },
    initialPage: 0,
    initialAnchor: null,
    initialAlignment: "reading-line",
    chapterCounts: createChapterCountCollection(1, []),
    baselineProgressPct: 0,
    contentAxis: null,
    readerHistory: emptyReaderNavigationHistory(),
    lastStablePosition: { spineIndex: 0, page: 0, anchor: null },
    chapterState: { status: "ready", currentPage: 0, pageCount: 1, empty: false },
    displayReady: true,
    displayedOnce: true,
    readerHandle: null,
  };
}

let cleanupDom: (() => void) | null = null;
afterEach(() => {
  cleanupDom?.();
  cleanupDom = null;
  mountedMounts.clear();
  renderedProps.clear();
});

function mountDom() {
  const { window, document } = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  (globalThis as Record<string, unknown>).window = window;
  (globalThis as Record<string, unknown>).document = document;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.getElementById("root")!;
  const root = createRoot(container);
  cleanupDom = () => {
    act(() => root.unmount());
    (globalThis as Record<string, unknown>).window = prevWindow;
    (globalThis as Record<string, unknown>).document = prevDocument;
  };
  return { container, root };
}

describe("ReaderTabContainer (P1-02)", () => {
  it("switches active tab in-place without remounting DOM containers and isolates inactive callbacks/inputs", () => {
    const { container, root } = mountDom();
    const tabA = makeTab("book-a");
    const tabB = makeTab("book-b");
    const activeReaderRef: { current: ReaderHandle | null } = { current: null };
    const onPageState = vi.fn();
    const onUserReadingPositionChange = vi.fn();
    const onBindTabHandle = vi.fn();

    const makeProps = (activeTab: KeptAliveTabSession) => ({
      tabs: [tabA, tabB],
      activeTabId: activeTab.id,
      activeBookKey: activeTab.bookKey,
      activeReaderRef,
      onBindTabHandle,
      activeViewProps: {
        dockedSide: null as "left" | "right" | null,
        book: activeTab.book,
        server: activeTab.server,
        spineIndex: activeTab.spineIndex,
        anchorNonce: 0,
        settings: DEFAULT_SETTINGS,
        notes: [],
        userFonts: [],
        onPageState,
        onDisplayReady: vi.fn(),
        onRequestChapter: vi.fn(),
        onIssues: vi.fn(),
        onInternalLink: vi.fn(),
        onBeforeInternalNavigate: vi.fn(),
        onInternalNavigationSettled: vi.fn(),
        onExternalLink: vi.fn(),
        onFootnote: vi.fn(),
        onFootnoteClose: vi.fn(),
        onUserReadingPositionChange,
        inputPaused: false,
        startAtEnd: { nonce: 0, atEnd: false },
      },
    });

    act(() => {
      root.render(createElement(ReaderTabContainer, makeProps(tabA)));
    });

    const paneA = container.querySelector('[data-tab-id="book-a"]') as HTMLElement;
    const paneB = container.querySelector('[data-tab-id="book-b"]') as HTMLElement;
    expect(paneA.dataset.tabActive).toBe("true");
    expect(paneB.dataset.tabActive).toBe("false");
    expect(paneB.getAttribute("aria-hidden")).toBe("true");
    expect(renderedProps.get("book-a")?.tabSuspended).toBe(false);
    expect(renderedProps.get("book-a")?.inputPaused).toBe(false);
    expect(renderedProps.get("book-b")?.tabSuspended).toBe(true);
    expect(renderedProps.get("book-b")?.inputPaused).toBe(true);
    expect(activeReaderRef.current?.diagnose()).toBe("book-a");

    // Inactive tab callbacks are isolated no-ops — cannot overwrite active progress or state!
    renderedProps.get("book-b")?.onPageState({ status: "ready", currentPage: 9, pageCount: 10, empty: false });
    renderedProps.get("book-b")?.onUserReadingPositionChange?.(null);
    expect(onPageState).not.toHaveBeenCalled();
    expect(onUserReadingPositionChange).not.toHaveBeenCalled();

    // Switch to tab B — same DOM pane instances survive (ZERO remounts!).
    act(() => {
      root.render(createElement(ReaderTabContainer, makeProps(tabB)));
    });

    expect(container.querySelector('[data-tab-id="book-a"]')).toBe(paneA);
    expect(container.querySelector('[data-tab-id="book-b"]')).toBe(paneB);
    expect(paneA.dataset.tabActive).toBe("false");
    expect(paneB.dataset.tabActive).toBe("true");
    expect(renderedProps.get("book-a")?.tabSuspended).toBe(true);
    expect(renderedProps.get("book-a")?.inputPaused).toBe(true);
    expect(renderedProps.get("book-b")?.tabSuspended).toBe(false);
    expect(renderedProps.get("book-b")?.inputPaused).toBe(false);
    expect(activeReaderRef.current?.diagnose()).toBe("book-b");

    // Now tab A cannot pollute state, while tab B forwards live updates!
    renderedProps.get("book-a")?.onPageState({ status: "ready", currentPage: 2, pageCount: 5, empty: false });
    expect(onPageState).not.toHaveBeenCalled();
    renderedProps.get("book-b")?.onPageState({ status: "ready", currentPage: 3, pageCount: 10, empty: false });
    expect(onPageState).toHaveBeenCalledTimes(1);
  });

  it("never remounts the active SourceReaderView when entering or draining the keep-alive pool", () => {
    const { container, root } = mountDom();
    const tabA = makeTab("book-a");
    const activeReaderRef: { current: ReaderHandle | null } = { current: null };
    const onBindTabHandle = vi.fn();
    const activeViewProps = {
      dockedSide: null as "left" | "right" | null,
      book: tabA.book,
      server: tabA.server,
      spineIndex: 0,
      anchorNonce: 0,
      settings: DEFAULT_SETTINGS,
      notes: [],
      userFonts: [],
      onPageState: vi.fn(),
      onDisplayReady: vi.fn(),
      onRequestChapter: vi.fn(),
      onIssues: vi.fn(),
      onInternalLink: vi.fn(),
      onBeforeInternalNavigate: vi.fn(),
      onInternalNavigationSettled: vi.fn(),
      onExternalLink: vi.fn(),
      onFootnote: vi.fn(),
      onFootnoteClose: vi.fn(),
      inputPaused: false,
      startAtEnd: { nonce: 0, atEnd: false },
    };

    // 1) Initial open before registerOpenedTab populates `tabs`:
    act(() => {
      root.render(createElement(ReaderTabContainer, {
        keepAliveEnabled: true,
        tabs: [],
        activeTabId: tabA.id,
        activeBookKey: tabA.bookKey,
        activeGeneration: tabA.generation,
        activeReaderRef,
        onBindTabHandle,
        activeViewProps,
      }));
    });
    const paneBeforePool = container.querySelector('[data-tab-id="book-a"]') as HTMLElement;
    const readerNodeBeforePool = paneBeforePool.firstElementChild;
    expect(mountedMounts.get("book-a")).toBe(1);

    // 2) registerOpenedTab adds tabA into `tabs`:
    act(() => {
      root.render(createElement(ReaderTabContainer, {
        keepAliveEnabled: true,
        tabs: [tabA],
        activeTabId: tabA.id,
        activeBookKey: tabA.bookKey,
        activeGeneration: tabA.generation,
        activeReaderRef,
        onBindTabHandle,
        activeViewProps,
      }));
    });
    expect(container.querySelector('[data-tab-id="book-a"]')).toBe(paneBeforePool);
    expect(paneBeforePool.firstElementChild).toBe(readerNodeBeforePool);
    expect(mountedMounts.get("book-a")).toBe(1);

    // 3) leaveReader drains `tabs` back to [] before view switches to shelf:
    act(() => {
      root.render(createElement(ReaderTabContainer, {
        keepAliveEnabled: true,
        tabs: [],
        activeTabId: tabA.id,
        activeBookKey: tabA.bookKey,
        activeGeneration: tabA.generation,
        activeReaderRef,
        onBindTabHandle,
        activeViewProps,
      }));
    });
    expect(container.querySelector('[data-tab-id="book-a"]')).toBe(paneBeforePool);
    expect(paneBeforePool.firstElementChild).toBe(readerNodeBeforePool);
    expect(mountedMounts.get("book-a")).toBe(1);
  });
});
