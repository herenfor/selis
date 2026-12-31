import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SIDEBAR_TABS, createSidebarNavigationMemory, installSidebarSwipe, type SidebarNavigationMemory, type SidebarSwipeMotion } from "./sidebarSwipe";
import { useMenuClose } from "./menuMotion";
import { isComposingKey } from "./keyboard";
import { navigateByArrow } from "./controls/arrowNavigation";
import type { TocNode } from "../core/types";
import { sortNotesNewestFirst, TOC_EXPAND_ALL_LIMIT, type NoteViewModel } from "./sidebarModel";
import { activeTocEntries, activeTocEntry, indexToc, tocOffsets, visibleTocRows, type IndexedTocNode, type TocRow } from "./sidebarToc";
import { SidebarTocList, type TocLocateRequest } from "./SidebarTocList";
import { SidebarTocScrollbar, findTocRowIndexAtOffset } from "./SidebarTocScrollbar";
import type { Bookmark } from "./shelf";
import { ArrowLeftIcon, CloseIcon, LocateIcon, PinIcon, TrashIcon } from "./readerIcons";
import "./sidebarDrawer.css";
import { highlightColorProps } from "./highlightModel";
import "./highlightMenu.css";
import { useUiText } from "./localization/UiLanguageProvider";
import {
  SidebarBookmarkList,
  SidebarNoteList,
  formatSidebarDate,
} from "../features/reader-chrome/SidebarVirtualLists";
import {
  DOCK_DEFAULT_WIDTH,
  DOCK_MAX_WIDTH,
  DOCK_MIN_WIDTH,
  clampDockWidth,
  dockCollapseArmed,
  dockDragMax,
  rubberbandDockWidth,
} from "./sidebarDock";
import {
  ReadingProgressStore,
  useReadingProgressSelector,
  type ReadingProgressSnapshot,
} from "../features/reader-runtime/readingProgressStore";

export type SidebarTab = "toc" | "bookmarks" | "notes";
export type SidebarMode = "overlay" | "docked";
export type SidebarSide = "left" | "right";

export interface SidebarDrawerProps {
  open: boolean;
  navigationMemory?: SidebarNavigationMemory;
  side?: SidebarSide;
  activeTab: SidebarTab;
  onTabChange: (tab: SidebarTab) => void;
  mode: SidebarMode;
  onModeChange: (mode: SidebarMode) => void;
  onClose: () => void;
  /** 手机窄窗强制浮层，隐藏 pin/dock 入口，避免抽走正文真实宽度。 */
  compact?: boolean;
  canDock?: boolean;
  /**
   * Keep the closed overlay drawer mounted (prepared when a book opens):
   * laid out hidden and inert; the TOC window waits for a real opening to
   * center or restore its scroll.
   */
  warm?: boolean;
  /** Called once after the first closed (prepared) layout. */
  onPrepared?: () => void;
  /** While warm: draw once, practically invisible (panelPaintWarmup). */
  paintWarm?: boolean;
  /** A narrow window temporarily hid the docked drawer; it stays mounted off-screen. */
  autoCollapsed?: boolean;
  /** Show the inner-edge resize handle (wide desktop, docked and visible). */
  resizable?: boolean;
  dockWidth?: number;
  onResizeStart?: () => void;
  onResizePreview?: (width: number) => void;
  onResizeEnd?: (width: number, collapse: boolean) => void;
  onResizeCancel?: () => void;
  onResetWidth?: () => void;

  // 目录数据
  toc: TocNode[];
  activeHref?: string;
  onNavigateToc: (href: string) => void;
  /** Tier 1 外部阅读进度 Store（仅订阅当前目录项） */
  progressStore?: ReadingProgressStore;

  // 书签数据
  bookmarks: Array<Bookmark & { chapterLabel?: string }>;
  onSelectBookmark: (id: string) => void;
  onDeleteBookmark?: (id: string) => void;

  // 笔记数据
  notes: readonly NoteViewModel[];
  onNavigateNote: (note: NoteViewModel) => void;
  onEditNote?: (note: NoteViewModel) => void;
  onDeleteNote?: (note: NoteViewModel) => void;
  /** Opens the share card for this note (ER-0119). */
  onShareNote?: (note: NoteViewModel) => void;
  /** Notes deleted a moment ago (id → when): each card shows its own undo pill in place. */
  pendingDeleteNotes?: ReadonlyMap<string, number>;
  onUndoDeleteNote?: (noteId: string) => void;
  /** Recently deleted notes of this book, newest first (ER-0180). */
  deletedNotes?: readonly NoteViewModel[];
  onRestoreDeletedNote?: (noteId: string) => void;
}

const NO_PENDING_DELETES: ReadonlyMap<string, number> = new Map();
const NO_DELETED_NOTES: readonly NoteViewModel[] = [];
const NO_HREFS: readonly string[] = [];
const DEFAULT_TOC_ROW_HEIGHTS: readonly number[] = [32, 32, 32, 32];
const selectSidebarActiveHref = (s: ReadingProgressSnapshot): string | undefined => s.activeHref;
const selectSidebarActiveHrefs = (s: ReadingProgressSnapshot): readonly string[] => s.activeHrefs;

function expandTocAncestors(expanded: ReadonlySet<string>, entries: readonly IndexedTocNode[]): ReadonlySet<string> {
  let next: Set<string> | undefined;
  for (const entry of entries) {
    for (let parent = entry.parent; parent; parent = parent.parent) {
      if (!expanded.has(parent.key)) (next ??= new Set(expanded)).add(parent.key);
    }
  }
  return next ?? expanded;
}

export const SidebarDrawer: React.FC<SidebarDrawerProps> = ({
  open,
  navigationMemory,
  side = "left",
  activeTab,
  onTabChange,
  mode,
  onModeChange,
  onClose,
  compact = false,
  canDock = !compact,
  warm = false,
  onPrepared,
  paintWarm = false,
  autoCollapsed = false,
  resizable = false,
  dockWidth = DOCK_DEFAULT_WIDTH,
  onResizeStart,
  onResizePreview,
  onResizeEnd,
  onResizeCancel,
  onResetWidth,
  toc,
  activeHref,
  onNavigateToc,
  progressStore,
  bookmarks,
  onSelectBookmark,
  onDeleteBookmark,
  notes,
  onNavigateNote,
  onEditNote,
  onDeleteNote,
  onShareNote,
  pendingDeleteNotes = NO_PENDING_DELETES,
  deletedNotes = NO_DELETED_NOTES,
  onRestoreDeletedNote,
  onUndoDeleteNote,
}) => {
  const { t } = useUiText();
  const resolvedActiveHref = useReadingProgressSelector(progressStore, selectSidebarActiveHref, activeHref) ?? activeHref;
  const activeHrefs = useReadingProgressSelector(progressStore, selectSidebarActiveHrefs, NO_HREFS);
  const tocIndex = useMemo(() => indexToc(toc), [toc]);
  const activeEntry = useMemo(() => activeTocEntry(tocIndex, resolvedActiveHref), [tocIndex, resolvedActiveHref]);
  const activeEntries = useMemo(() => activeHrefs.length ? activeTocEntries(tocIndex, activeHrefs) : activeEntry ? [activeEntry] : [],
    [tocIndex, activeHrefs, activeEntry]);
  const activeKeys = useMemo(() => new Set(activeEntries.map(entry => entry.key)), [activeEntries]);
  const activeKey = activeEntry?.key;
  const [tocFilter, setTocFilter] = useState(navigationMemory?.tocFilter ?? "");
  const { isClosing, requestClose, cancelClose } = useMenuClose(onClose, open);
  const tocLive = open && !isClosing && activeTab === "toc";
  // 浮层模式打开时焦点进入抽屉；停靠模式是阅读的一部分，不抢焦点。
  const drawerRef = useRef<HTMLElement>(null);
  const resizeHandleRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    startWidth: number;
    startPointer: number;
    lastRaw: number;
  } | null>(null);
  const keyboardResizeRef = useRef<{
    startWidth: number;
    targetWidth: number;
    timer: number | undefined;
  } | null>(null);

  /** Width-space pointer coordinate: left dock grows to the right, right dock to the left. */
  const dockPointer = (clientX: number): number =>
    side === "left" ? clientX : window.innerWidth - clientX;

  const paintResizeValue = (rawWidth: number): void => {
    const handle = resizeHandleRef.current;
    if (!handle) return;
    const legal = Math.round(clampDockWidth(rawWidth));
    handle.setAttribute("aria-valuenow", String(legal));
    handle.setAttribute("aria-valuetext", t("sidebar.dock.width", { width: legal }));
    handle.dataset.armed = String(dockCollapseArmed(rawWidth));
  };

  const commitKeyboardResize = (): void => {
    const session = keyboardResizeRef.current;
    if (!session) return;
    keyboardResizeRef.current = null;
    if (session.timer !== undefined) window.clearTimeout(session.timer);
    paintResizeValue(session.targetWidth);
    onResizeEnd?.(session.targetWidth, false);
  };

  useEffect(() => () => {
    const timer = keyboardResizeRef.current?.timer;
    if (timer !== undefined) window.clearTimeout(timer);
  }, []);

  // The handle disappears when the window falls below the wide layout or the
  // drawer changes mode mid-gesture. Drop the frozen state rather than leaving
  // the page held under a pointer that no longer has an edge to drag.
  useEffect(() => {
    if (resizable && mode === "docked") return;
    if (!dragRef.current && !keyboardResizeRef.current) return;
    dragRef.current = null;
    const timer = keyboardResizeRef.current?.timer;
    if (timer !== undefined) window.clearTimeout(timer);
    keyboardResizeRef.current = null;
    onResizeCancel?.();
  }, [resizable, mode, onResizeCancel]);

  const beginResize = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!resizable || mode !== "docked" || event.button !== 0 || dragRef.current) return;
    const drawer = drawerRef.current;
    if (!drawer) return;
    // A pointer grab takes ownership from any pending keyboard nudge.
    if (keyboardResizeRef.current) {
      if (keyboardResizeRef.current.timer !== undefined) window.clearTimeout(keyboardResizeRef.current.timer);
      keyboardResizeRef.current = null;
    }
    event.preventDefault();
    const startWidth = drawer.getBoundingClientRect().width;
    dragRef.current = {
      pointerId: event.pointerId,
      startWidth,
      startPointer: dockPointer(event.clientX),
      lastRaw: startWidth,
    };
    event.currentTarget.dataset.dragging = "true";
    event.currentTarget.dataset.armed = "false";
    event.currentTarget.setPointerCapture(event.pointerId);
    onResizeStart?.();
  };

  const moveResize = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const raw = drag.startWidth + dockPointer(event.clientX) - drag.startPointer;
    drag.lastRaw = raw;
    const max = dockDragMax(window.innerWidth);
    onResizePreview?.(rubberbandDockWidth(raw, max));
    paintResizeValue(raw);
  };

  const endResize = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    event.currentTarget.dataset.dragging = "false";
    event.currentTarget.dataset.armed = "false";
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (dockCollapseArmed(drag.lastRaw)) {
      onResizeEnd?.(dockWidth, true);
    } else {
      const finalWidth = clampDockWidth(drag.lastRaw);
      paintResizeValue(finalWidth);
      onResizeEnd?.(finalWidth, false);
    }
  };

  const cancelResize = (event?: React.PointerEvent<HTMLDivElement>): void => {
    dragRef.current = null;
    if (event) {
      event.currentTarget.dataset.dragging = "false";
      event.currentTarget.dataset.armed = "false";
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    }
    paintResizeValue(dockWidth);
    onResizeCancel?.();
  };

  const handleResizeKey = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (isComposingKey(event.nativeEvent) || !resizable || mode !== "docked") return;
    const key = event.key;
    if (!["ArrowLeft", "ArrowRight", "Home", "End", "Escape"].includes(key)) return;
    event.preventDefault();
    if (key === "Escape") {
      const session = keyboardResizeRef.current;
      if (session) {
        keyboardResizeRef.current = null;
        if (session.timer !== undefined) window.clearTimeout(session.timer);
        paintResizeValue(dockWidth);
        onResizeCancel?.();
      }
      return;
    }
    const current = keyboardResizeRef.current?.targetWidth
      ?? drawerRef.current?.getBoundingClientRect().width
      ?? dockWidth;
    if (!keyboardResizeRef.current) {
      onResizeStart?.();
      keyboardResizeRef.current = { startWidth: current, targetWidth: current, timer: undefined };
    }
    const session = keyboardResizeRef.current;
    if (!session) return;
    const max = dockDragMax(window.innerWidth);
    const step = event.shiftKey ? 48 : 16;
    let next = current;
    if (key === "Home") next = DOCK_MIN_WIDTH;
    else if (key === "End") next = max;
    else if (key === "ArrowRight") next = current + (side === "left" ? step : -step);
    else if (key === "ArrowLeft") next = current - (side === "left" ? step : -step);
    session.targetWidth = clampDockWidth(next);
    onResizePreview?.(session.targetWidth);
    paintResizeValue(session.targetWidth);
    if (session.timer !== undefined) window.clearTimeout(session.timer);
    session.timer = window.setTimeout(commitKeyboardResize, 600);
  };

  const resetResize = (): void => {
    if (keyboardResizeRef.current) {
      if (keyboardResizeRef.current.timer !== undefined) window.clearTimeout(keyboardResizeRef.current.timer);
      keyboardResizeRef.current = null;
    }
    paintResizeValue(DOCK_DEFAULT_WIDTH);
    onResizeCancel?.();
    onResetWidth?.();
  };

  useEffect(() => {
    const drawer = drawerRef.current;
    if (open && mode === "overlay" && drawer && !drawer.contains(document.activeElement)) {
      drawer.focus({ preventScroll: true });
    }
  }, [open, mode]);
  const localMemory = useRef(createSidebarNavigationMemory());
  const memory = navigationMemory ?? localMemory.current;
  const viewportRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const paneRefs = useRef<Partial<Record<SidebarTab, HTMLDivElement>>>({});
  const tocPaneRef = useRef<HTMLDivElement | null>(null);
  const [bookmarksPaneEl, setBookmarksPaneEl] = useState<HTMLDivElement | null>(null);
  const [notesPaneEl, setNotesPaneEl] = useState<HTMLDivElement | null>(null);
  const motionRef = useRef<SidebarSwipeMotion>();
  const onTabChangeRef = useRef(onTabChange);
  onTabChangeRef.current = onTabChange;
  const visible = open || isClosing;

  // Keep the three tab panels and their scrollers in the track; mount their contents lazily.
  const [mountedTabs, setMountedTabs] = useState<ReadonlySet<SidebarTab>>(() => new Set([activeTab]));
  if (!mountedTabs.has(activeTab)) {
    const next = new Set(mountedTabs);
    next.add(activeTab);
    setMountedTabs(next);
  }
  const revealTab = useCallback((tab: SidebarTab) => {
    setMountedTabs((prev) => {
      if (prev.has(tab)) return prev;
      const next = new Set(prev);
      next.add(tab);
      return next;
    });
  }, []);
  const revealTabRef = useRef(revealTab);
  revealTabRef.current = revealTab;
  const [tocExpanded, setTocExpanded] = useState<ReadonlySet<string>>(
    () => memory.tocExpanded ?? new Set(tocIndex.entries.length <= TOC_EXPAND_ALL_LIMIT
      ? tocIndex.entries.filter(entry => entry.children.length > 0).map(entry => entry.key) : []),
  );
  // Reveal the active branch on entry and on chapter changes, independently
  // of whether the list should center or restore its remembered position.
  const revealTarget = tocLive ? activeEntries : undefined;
  const [revealedTarget, setRevealedTarget] = useState<IndexedTocNode[]>();
  if (revealTarget !== revealedTarget) {
    setRevealedTarget(revealTarget);
    if (revealTarget) setTocExpanded(expandTocAncestors(tocExpanded, revealTarget));
  }
  useLayoutEffect(() => {
    if (tocLive) memory.tocExpanded = tocExpanded;
  }, [memory, tocLive, tocExpanded]);

  const toggleTocBranch = (key: string, expand: boolean): void => {
    if (!tocLive) return;
    setTocExpanded((previous) => {
      if (previous.has(key) === expand) return previous;
      const next = new Set(previous);
      if (expand) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const updateTocFilter = (value: string) => {
    if (!tocLive) return;
    memory.tocFilter = value;
    setTocFilter(value);
  };

  // Each request has its own identity, even for two consecutive clicks on the
  // same chapter. Keep it separate from the reader's pending scrub landing.
  const [tocLocate, setTocLocate] = useState<TocLocateRequest>();
  const didLocateToc = useCallback(() => setTocLocate(undefined), []);
  const wasTocLive = useRef(false);
  useLayoutEffect(() => {
    const entering = tocLive && !wasTocLive.current;
    wasTocLive.current = tocLive;
    if (!tocLive) return;
    const lastKey = memory.tocLastActiveKey;
    if (entering && activeKey !== undefined && lastKey !== undefined && activeKey !== lastKey) {
      setTocLocate({ key: activeKey, focusRow: true });
    } else {
      setTocLocate(previous => previous?.key === activeKey ? previous : undefined);
    }
    memory.tocLastActiveKey = activeKey ?? null;
  }, [memory, tocLive, activeKey]);

  const locateCurrentToc = () => {
    if (!tocLive || !activeEntry) return;
    updateTocFilter("");
    setTocExpanded(previous => expandTocAncestors(previous, activeEntries));
    setTocLocate({ key: activeEntry.key, focusRow: false });
  };

  const restoredTabsRef = useRef<Set<SidebarTab>>(new Set());
  const tabPillRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    restoredTabsRef.current.clear();
    if (!visible) return;
    const binding = installSidebarSwipe(
      viewportRef.current!,
      trackRef.current!,
      SIDEBAR_TABS.indexOf(activeTab),
      index => onTabChangeRef.current(SIDEBAR_TABS[index]),
      SIDEBAR_TABS.length,
      adjacentIndex => {
        const adjacentTab = SIDEBAR_TABS[adjacentIndex];
        if (adjacentTab) revealTabRef.current(adjacentTab);
      },
      progress => {
        const pill = tabPillRef.current;
        if (!pill) return;
        if (progress === null) {
          pill.style.removeProperty("transition");
          pill.style.removeProperty("transform");
          return;
        }
        pill.style.transition = "none";
        pill.style.transform = `translate3d(${progress * 100}%, 0, 0)`;
      },
    );
    motionRef.current = binding.motion;
    return () => { binding.dispose(); motionRef.current = undefined; };
  }, [visible, memory]);

  // 仅在对应非目录页签首次挂载且抽屉可见时恢复一次 scrollTop，避免尚未挂载的空 pane 把已保存进度夹到 0 写回 memory。
  useLayoutEffect(() => {
    if (!visible) return;
    for (const tab of SIDEBAR_TABS) {
      if (tab === "toc" || !mountedTabs.has(tab) || restoredTabsRef.current.has(tab)) continue;
      const pane = paneRefs.current[tab];
      if (!pane) continue;
      if (memory.scrollTop[tab] !== undefined) pane.scrollTop = memory.scrollTop[tab]!;
      memory.scrollTop[tab] = pane.scrollTop;
      restoredTabsRef.current.add(tab);
    }
  }, [visible, memory, mountedTabs]);

  useLayoutEffect(() => {
    motionRef.current?.select(SIDEBAR_TABS.indexOf(activeTab), false, false);
  }, [activeTab]);

  const selectTab = (tab: SidebarTab) => {
    cancelClose();
    revealTab(tab);
    if (motionRef.current) motionRef.current.select(SIDEBAR_TABS.indexOf(tab), true);
    else onTabChange(tab);
  };

  const handleCloseAction = useCallback(() => {
    // 停靠模式下直接触发纯合成同频滑出，不经 useMenuClose 200ms 延迟以免留出 320px 白坑。
    if (mode === "docked") {
      cancelClose();
      onClose();
      return;
    }
    requestClose();
  }, [mode, cancelClose, onClose, requestClose]);

  const closeIfOverlay = useCallback(() => {
    if (mode === "overlay") requestClose();
  }, [mode, requestClose]);

  const tabPanelProps = (tab: SidebarTab) => ({
    role: "tabpanel",
    "aria-label": tab === "toc" ? t("sidebar.tab.toc") : tab === "bookmarks" ? t("sidebar.tab.bookmarks") : t("sidebar.tab.notes"),
    "aria-hidden": activeTab !== tab,
    // React 18 does not type inert; the native attribute also removes hidden controls from tab order.
    ...(activeTab !== tab ? { inert: "" } : {}),
  });

  const paneProps = (tab: SidebarTab) => ({
    ref: (pane: HTMLDivElement | null) => {
      if (pane) paneRefs.current[tab] = pane;
      if (tab === "toc") tocPaneRef.current = pane;
      if (tab === "bookmarks") setBookmarksPaneEl((prev) => (prev === pane ? prev : pane));
      if (tab === "notes") setNotesPaneEl((prev) => (prev === pane ? prev : pane));
    },
    onScroll: (event: React.UIEvent<HTMLDivElement>) => {
      if (!mountedTabs.has(tab) || (tab === "toc" && !tocLive)) return;
      memory.scrollTop[tab] = event.currentTarget.scrollTop;
    },
  });

  const onPreparedRef = useRef(onPrepared);
  onPreparedRef.current = onPrepared;
  const prepared = useRef(false);
  useLayoutEffect(() => {
    if (visible || !warm || prepared.current) return;
    prepared.current = true;
    // Style and layout only: a visibility:hidden drawer is not painted.
    drawerRef.current?.getBoundingClientRect();
    onPreparedRef.current?.();
  }, [visible, warm]);

  // Follow once on the TOC tab; a jump that stayed inside one entry keeps the user's scroll.
  // Without a matching entry nothing is guessed from the ratio, and once the reader has moved
  // off the landed entry (a page turn, bookmark or TOC tap) the old jump is not followed.
  let tocFollow: number | undefined;
  if (memory.tocFollow && tocLive) {
    const { generation, fromHref, toHref } = memory.tocFollow;
    if (!activeEntry || activeTocEntry(tocIndex, fromHref)?.key === activeEntry.key
      || (toHref !== undefined && activeTocEntry(tocIndex, toHref)?.key !== activeEntry.key)) memory.tocFollow = undefined;
    else tocFollow = generation;
  }

  const tocRows = useMemo(() => visibleTocRows(tocIndex, tocExpanded, tocFilter), [tocIndex, tocExpanded, tocFilter]);
  const tocOffsetsCacheRef = useRef<{
    rows: readonly TocRow[];
    heights: readonly number[];
    offsets: number[];
  } | null>(null);
  const resolveTocScrubLabel = useCallback((scrollTop: number) => {
    const count = tocRows.length;
    if (count === 0) return null;
    const heights = memory.tocRowHeights ?? DEFAULT_TOC_ROW_HEIGHTS;
    let cache = tocOffsetsCacheRef.current;
    if (!cache || cache.rows !== tocRows || cache.heights !== heights) {
      cache = { rows: tocRows, heights, offsets: tocOffsets(tocRows, heights) };
      tocOffsetsCacheRef.current = cache;
    }
    const offsets = cache.offsets;
    const totalHeight = offsets[count] ?? 0;
    const pane = tocPaneRef.current;
    let sampleY: number;
    if (pane && pane.scrollHeight > pane.clientHeight) {
      const maxScroll = pane.scrollHeight - pane.clientHeight;
      const ratio = Math.min(1, Math.max(0, scrollTop / maxScroll));
      sampleY = ratio * Math.max(0, totalHeight - 1);
    } else {
      sampleY = Math.min(Math.max(0, totalHeight - 1), Math.max(0, scrollTop));
    }
    const index = findTocRowIndexAtOffset(offsets, sampleY);
    if (index < 0 || index >= count) return null;
    const title = tocRows[index].entry.node.label || t("sidebar.toc.untitled");
    return {
      title,
      indexText: `${index + 1} / ${count}`,
    };
  }, [memory, tocRows, t]);
  const sortedNotes = useMemo(() => sortNotesNewestFirst(notes), [notes]);
  const shownNoteCount = notes.reduce((count, note) => count + (pendingDeleteNotes.has(note.id) ? 0 : 1), 0);
  // 最近删除列表：离开笔记页签或列表清空后回到笔记。
  const [binOpen, setBinOpen] = useState(false);
  const showBin = binOpen && activeTab === "notes" && deletedNotes.length > 0;

  if (!open && mode === "overlay" && !isClosing && !warm) {
    return null;
  }

  const tocCount = tocIndex.entries.length;
  const locateLabel = t("sidebar.toc.locate");
  const activeTabIndex = Math.max(0, SIDEBAR_TABS.indexOf(activeTab));

  return (
    <>
      {/* 浮动微浮岛遮罩模式下渲染背景半透明蒙层 */}
      {open && (
        <div
          className={`sidebar-backdrop${canDock ? " can-dock" : ""}${mode === "docked" ? " is-docked" : ""}${isClosing ? " is-closing" : ""}`}
          onClick={mode === "overlay" ? requestClose : undefined}
          aria-hidden="true"
        />
      )}

      <aside
        ref={drawerRef}
        tabIndex={-1}
        className={`sidebar-drawer ${mode === "docked" ? "is-docked" : "is-overlay"} side-${side}${compact ? " is-compact" : ""}${open ? " is-open" : " is-closed"}${isClosing ? " is-closing" : ""}${visible ? "" : " is-warm"}${!visible && paintWarm ? " is-paint-warm" : ""}${autoCollapsed ? " is-auto-collapsed" : ""}`}
        role="region"
        aria-label={t("sidebar.drawer")}
        aria-hidden={visible ? undefined : true}
        {...(visible ? {} : { inert: "" })}
      >
        {/* 抽屉顶栏：Segmented Tabs + Pin + 关闭 */}
        <div className="sidebar-header">
          <div
            className="sidebar-tabs"
            role="tablist"
            aria-label={t("sidebar.drawer")}
            style={{ "--sidebar-tab-index": activeTabIndex } as React.CSSProperties}
            onKeyDown={(event) => navigateByArrow(event, '[role="tab"]')?.click()}
          >
            <span ref={tabPillRef} className="sidebar-tab-pill" aria-hidden="true" />
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "toc"}
              tabIndex={activeTab === "toc" ? 0 : -1}
              className={`sidebar-tab${activeTab === "toc" ? " active" : ""}`}
              onClick={() => selectTab("toc")}
            >
              {t("sidebar.tab.toc")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "bookmarks"}
              tabIndex={activeTab === "bookmarks" ? 0 : -1}
              className={`sidebar-tab${activeTab === "bookmarks" ? " active" : ""}`}
              onClick={() => selectTab("bookmarks")}
            >
              {bookmarks.length > 0 ? t("sidebar.tab.count", { label: t("sidebar.tab.bookmarks"), count: bookmarks.length }) : t("sidebar.tab.bookmarks")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "notes"}
              tabIndex={activeTab === "notes" ? 0 : -1}
              className={`sidebar-tab${activeTab === "notes" ? " active" : ""}`}
              onClick={() => selectTab("notes")}
            >
              {shownNoteCount > 0 ? t("sidebar.tab.count", { label: t("sidebar.tab.notes"), count: shownNoteCount }) : t("sidebar.tab.notes")}
            </button>
          </div>

          <div className="sidebar-header-actions">
            {canDock && (
            <button
              type="button"
              className={`sidebar-icon-btn sidebar-pin-btn${mode === "docked" ? " active" : ""}`}
              onClick={() => {
                cancelClose();
                onModeChange(mode === "docked" ? "overlay" : "docked");
              }}
              aria-pressed={mode === "docked"}
              title={mode === "docked" ? t("sidebar.unpin.tip") : t("sidebar.pin")}
              aria-label={mode === "docked" ? t("sidebar.unpin") : t("sidebar.pin")}
            >
              <PinIcon size={14} pinned={mode === "docked"} />
            </button>
            )}
            <button
              type="button"
              className="sidebar-icon-btn sidebar-close-btn"
              onClick={handleCloseAction}
              title={t("sidebar.close.tip")}
              aria-label={t("sidebar.close")}
            >
              <CloseIcon size={14} />
            </button>
          </div>
        </div>

        {/* 抽屉内容区 */}
        <div className="sidebar-body" ref={viewportRef}>
          <div className="sidebar-track" ref={trackRef}>
          {/* TAB 1: 目录 */}
            <div className="sidebar-toc-tab" {...tabPanelProps("toc")}>
              {mountedTabs.has("toc") && tocCount > 0 && (
                <div className="sidebar-toc-toolbar" data-sheet-drag="off">
                  {tocCount > 8 && (
                    <div className="sidebar-toc-filter-wrap">
                      <input
                        type="search"
                        className="sidebar-toc-filter-input"
                        placeholder={t("sidebar.toc.filter")}
                        value={tocFilter}
                        onChange={event => updateTocFilter(event.target.value)}
                        aria-label={t("sidebar.toc.filter.label")}
                      />
                      {tocFilter && (
                        <button
                          type="button"
                          className="sidebar-toc-filter-clear"
                          onClick={() => updateTocFilter("")}
                          title={t("sidebar.toc.filter.clear")}
                          aria-label={t("sidebar.toc.filter.clear")}
                        >
                          <CloseIcon size={11} />
                        </button>
                      )}
                    </div>
                  )}
                  <button
                    type="button"
                    className="sidebar-icon-btn sidebar-toc-locate"
                    onClick={locateCurrentToc}
                    disabled={activeKey === undefined}
                    aria-label={locateLabel}
                    title={locateLabel}
                  >
                    <LocateIcon size={17} />
                  </button>
                </div>
              )}
              <div className="sidebar-pane sidebar-toc-pane" {...paneProps("toc")}>
                {mountedTabs.has("toc") && (
                  tocCount === 0 ? (
                    <div className="sidebar-empty">{t("sidebar.toc.empty")}</div>
                  ) : tocRows.length === 0 ? (
                    <div className="sidebar-empty">{t("sidebar.toc.noMatch")}</div>
                  ) : (
                    <SidebarTocList
                      rows={tocRows}
                      activeKey={activeKey}
                      activeKeys={activeKeys}
                      nested={tocIndex.nested}
                      filtering={Boolean(tocFilter.trim())}
                      memory={memory}
                      live={tocLive}
                      follow={tocFollow}
                      locate={tocLocate}
                      onLocate={didLocateToc}
                      onToggle={toggleTocBranch}
                      onNavigate={(href) => {
                        onNavigateToc(href);
                        closeIfOverlay();
                      }}
                    />
                  )
                )}
              </div>
              {mountedTabs.has("toc") && tocRows.length > 0 && (
                <SidebarTocScrollbar
                  containerRef={tocPaneRef}
                  live={tocLive}
                  dockInset={mode === "docked" && side === "left" && resizable}
                  layoutKey={`${tocRows.length}|${tocFilter}|${mode}|${side}|${resizable ? "1" : "0"}`}
                  resolveLabel={resolveTocScrubLabel}
                />
              )}
            </div>


          {/* TAB 2: 书签 */}
            <div className="sidebar-pane sidebar-bookmarks-pane" {...tabPanelProps("bookmarks")} {...paneProps("bookmarks")}>
              {mountedTabs.has("bookmarks") && (
                bookmarks.length === 0 ? (
                  <div className="sidebar-empty">
                    <span>{t("sidebar.bookmarks.empty")}</span>
                    <span className="sidebar-empty-tip">{t("sidebar.bookmarks.emptyTip")}</span>
                  </div>
                ) : (
                  <SidebarBookmarkList
                    bookmarks={bookmarks}
                    paneEl={bookmarksPaneEl}
                    live={visible && activeTab === "bookmarks"}
                    onSelectBookmark={onSelectBookmark}
                    onDeleteBookmark={onDeleteBookmark}
                    onAfterSelect={closeIfOverlay}
                  />
                )
              )}
            </div>


          {/* TAB 3: 笔记 */}
            <div className="sidebar-pane sidebar-notes-pane" {...tabPanelProps("notes")} {...paneProps("notes")}>
              {mountedTabs.has("notes") && (
                <>
                  {showBin ? (
                    <div className="sidebar-notes-bin">
                      <div className="sidebar-notes-bin-head">
                        <button type="button" className="sidebar-notes-bin-back" onClick={() => setBinOpen(false)}
                          aria-label={t("sidebar.notes.bin.back")} title={t("sidebar.notes.bin.back")}>
                          <ArrowLeftIcon size={16} />
                        </button>
                        <span>{t("sidebar.notes.bin")}</span>
                      </div>
                      <p className="sidebar-notes-bin-hint">{t("sidebar.notes.bin.hint")}</p>
                      <div className="sidebar-notes-list">
                        {deletedNotes.map((note) => {
                          const tone = highlightColorProps(note.color);
                          return (
                            <article className={`sidebar-note-card ${tone.className}`} style={tone.style} key={note.id}>
                              <span className="sidebar-note-bar" aria-hidden="true" />
                              <div className="sidebar-note-main is-static">
                                {note.content ? (
                                  <span className="sidebar-note-content">{note.content}</span>
                                ) : (
                                  <span className="sidebar-note-content is-quote" title={note.selectedText}>
                                    {t("sidebar.note.quote", { text: note.selectedText })}
                                  </span>
                                )}
                                <span className="sidebar-note-meta">
                                  {note.chapterTitle} · {formatSidebarDate(note.createdAtMs, t("sidebar.unknownTime"))}
                                </span>
                                {note.content && (
                                  <span className="sidebar-note-selection" title={note.selectedText}>
                                    {t("sidebar.note.quote", { text: note.selectedText })}
                                  </span>
                                )}
                              </div>
                              <div className="sidebar-note-actions">
                                <button type="button" className="sidebar-note-act" onClick={() => onRestoreDeletedNote?.(note.id)}>
                                  {t("sidebar.notes.bin.restore")}
                                </button>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </div>
                  ) : sortedNotes.length === 0 ? (
                    <div className="sidebar-empty">
                      <span>{t("sidebar.notes.empty")}</span>
                      <span className="sidebar-empty-tip">{t("sidebar.notes.emptyTip")}</span>
                    </div>
                  ) : (
                    <SidebarNoteList
                      notes={sortedNotes}
                      paneEl={notesPaneEl}
                      live={visible && activeTab === "notes"}
                      pendingDeleteNotes={pendingDeleteNotes}
                      onNavigateNote={onNavigateNote}
                      onAfterNavigate={closeIfOverlay}
                      onEditNote={onEditNote}
                      onShareNote={onShareNote}
                      onDeleteNote={onDeleteNote}
                      onUndoDeleteNote={onUndoDeleteNote}
                    />
                  )}
                  {!showBin && deletedNotes.length > 0 && (
                    <button type="button" className="sidebar-notes-bin-entry" onClick={() => setBinOpen(true)}>
                      <TrashIcon size={14} />
                      <span>{t("sidebar.notes.bin")}</span>
                      <span className="sidebar-notes-bin-count">{deletedNotes.length}</span>
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
        {resizable && mode === "docked" && (
          <div
            ref={resizeHandleRef}
            className="sidebar-dock-resize"
            role="separator"
            tabIndex={0}
            aria-label={t("sidebar.dock.resize")}
            aria-orientation="vertical"
            aria-valuemin={DOCK_MIN_WIDTH}
            aria-valuemax={DOCK_MAX_WIDTH}
            aria-valuenow={Math.round(clampDockWidth(dockWidth))}
            aria-valuetext={t("sidebar.dock.width", { width: Math.round(clampDockWidth(dockWidth)) })}
            title={t("sidebar.dock.resize")}
            data-armed="false"
            data-dragging="false"
            onPointerDown={beginResize}
            onPointerMove={moveResize}
            onPointerUp={endResize}
            onPointerCancel={cancelResize}
            onLostPointerCapture={(event) => {
              if (dragRef.current?.pointerId === event.pointerId) cancelResize();
            }}
            onKeyDown={handleResizeKey}
            onBlur={commitKeyboardResize}
            onDoubleClick={resetResize}
          >
            <span className="sidebar-dock-resize-grip" aria-hidden="true" />
            <span className="sidebar-dock-resize-hint" aria-hidden="true">{t("sidebar.dock.resize.release")}</span>
          </div>
        )}
      </aside>
    </>
  );
};
