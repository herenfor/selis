/**
 * 书架 Tier-0 跟手拖拽排序/归类控制器（P1-05）。
 *
 * 相比旧版 `ShelfView.tsx` 内联拖拽：
 * 1. 移除重复注册的 `mousemove` / `mouseup` 监听器，统一仅监听 `pointermove` / `pointerup` / `pointercancel`，
 *    消除桌面端每次移动鼠标的双倍命中与双倍状态更新；
 * 2. 彻底移除 `dragCoord` React state，拖拽跟手浮层（`.shelf-drag-ghost`）通过 `ref` 直写
 *    `translate3d(x, y, 0) translate(-50%, -50%) rotate(4deg) scale(1.05)`，拖动全程 0 次 React 重渲染；
 * 3. `dropTarget` 去重提交（仅当 `{ type, id }` 实际变化时触发 React 状态更新，悬停同一卡片 0 重渲染）；
 * 4. 拖拽自动滚屏启动时一次性缓存视口与顶栏/落点条/底坞边界，指针未进入边缘滚屏区时零 `getBoundingClientRect` 与零 `elementFromPoint`。
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ShelfEntry } from "../../ui/shelf";
import type { OrganizationCommand } from "../../ui/libraryOrganization";

export type ShelfDropTarget = { type: "folder" | "book"; id: string } | null;

export const SHELF_DRAG_AUTOSCROLL_ZONE_PX = 72;
export const SHELF_DRAG_AUTOSCROLL_MAX_PX = 14;

/** 合成层 1:1 跟手 transform 字符串。 */
export function formatShelfDragGhostTransform(x: number, y: number): string {
  return `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -50%) rotate(4deg) scale(1.05)`;
}

export function sameShelfDropTarget(a: ShelfDropTarget, b: ShelfDropTarget): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.type === b.type && a.id === b.id;
}

export interface ShelfDragControllerOptions {
  shelfViewRef: RefObject<HTMLDivElement | null>;
  folderModalRef: RefObject<HTMLDivElement | null>;
  folderModalClosingRef: RefObject<boolean>;
  activeFolderModalRef: RefObject<{ folderId: string } | null>;
  mergeParentRef: RefObject<{ parentId: string | null; blocked: boolean }>;
  entriesRef: RefObject<ShelfEntry[]>;
  entriesByIdRef: RefObject<Map<string, ShelfEntry>>;
  touchDragPossible: boolean;
  onCloseFolderModal(): void;
  markDragEnded(): void;
  onApplyOrganization?(command: OrganizationCommand): Promise<void>;
  onRequestMergeCreate(bookIds: string[], parentId: string | null): void;
}

export interface ShelfDragControllerResult {
  draggedEntry: ShelfEntry | null;
  draggedEntryRef: RefObject<ShelfEntry | null>;
  dropTarget: ShelfDropTarget;
  ghostRef: RefObject<HTMLDivElement>;
  draggedFromFolderIdRef: RefObject<string | null>;
  handleDragStart(entry: ShelfEntry, point: { x: number; y: number }): void;
  handleFolderBookDragStart(entry: ShelfEntry, point: { x: number; y: number }): void;
}

interface CachedScrollBounds {
  top: number;
  bottom: number;
  stripBottom: number | null;
}

function measureScrollBounds(scroller: HTMLElement): CachedScrollBounds {
  const rect = scroller.getBoundingClientRect();
  const strip = document.querySelector(".shelf-drag-folder-strip")?.getBoundingClientRect();
  const head = scroller.querySelector(".shelf-head")?.getBoundingClientRect();
  const dock = document.querySelector(".shelf-floating-batch-dock")?.getBoundingClientRect();
  const top = Math.max(rect.top, head ? head.bottom : rect.top, strip ? strip.bottom : rect.top);
  const bottom = Math.min(rect.bottom, dock ? dock.top : rect.bottom);
  return { top, bottom, stripBottom: strip ? strip.bottom : null };
}

export function useShelfDragController(options: ShelfDragControllerOptions): ShelfDragControllerResult {
  const {
    shelfViewRef,
    folderModalRef,
    folderModalClosingRef,
    activeFolderModalRef,
    mergeParentRef,
    entriesRef,
    entriesByIdRef,
    touchDragPossible,
    onCloseFolderModal,
    markDragEnded,
    onApplyOrganization,
    onRequestMergeCreate,
  } = options;

  const [draggedEntry, setDraggedEntry] = useState<ShelfEntry | null>(null);
  const [dropTarget, setDropTarget] = useState<ShelfDropTarget>(null);

  const ghostRef = useRef<HTMLDivElement>(null);
  const draggedEntryRef = useRef<ShelfEntry | null>(null);
  const dropTargetRef = useRef<ShelfDropTarget>(null);
  const dragPointRef = useRef<{ x: number; y: number } | null>(null);
  const isDraggingFromFolderModalRef = useRef(false);
  const draggedFromFolderIdRef = useRef<string | null>(null);
  const onApplyOrganizationRef = useRef(onApplyOrganization);
  onApplyOrganizationRef.current = onApplyOrganization;
  const onRequestMergeCreateRef = useRef(onRequestMergeCreate);
  onRequestMergeCreateRef.current = onRequestMergeCreate;

  const syncGhostTransform = useCallback((x: number, y: number) => {
    const el = ghostRef.current;
    if (!el) return;
    el.style.transform = formatShelfDragGhostTransform(x, y);
  }, []);

  const updateDropTarget = useCallback((next: ShelfDropTarget) => {
    if (sameShelfDropTarget(dropTargetRef.current, next)) return;
    dropTargetRef.current = next;
    setDropTarget(next);
  }, []);

  // 触屏拖动期间锁定原生滚动，避免滑动翻屏与拖书冲突。
  useEffect(() => {
    if (!touchDragPossible) return;
    const blockScrollWhileDragging = (e: TouchEvent): void => {
      if (draggedEntryRef.current && e.cancelable) e.preventDefault();
    };
    window.addEventListener("touchmove", blockScrollWhileDragging, { passive: false });
    return () => window.removeEventListener("touchmove", blockScrollWhileDragging);
  }, [touchDragPossible]);

  const handleDragStart = useCallback((entry: ShelfEntry, point: { x: number; y: number }): void => {
    // 先同步 ref：长按触发后的第一帧 touchmove 可能早于重渲染。
    draggedEntryRef.current = entry;
    dragPointRef.current = point;
    dropTargetRef.current = null;
    setDraggedEntry(entry);
    setDropTarget(null);
  }, []);

  const handleFolderBookDragStart = useCallback(
    (entry: ShelfEntry, pt: { x: number; y: number }) => {
      if (!activeFolderModalRef.current) return;
      isDraggingFromFolderModalRef.current = true;
      draggedFromFolderIdRef.current = activeFolderModalRef.current.folderId;
      handleDragStart(entry, pt);
    },
    [activeFolderModalRef, handleDragStart],
  );

  // 浮层挂载首帧立即同步初始坐标，不闪烁到 (0, 0)。
  useLayoutEffect(() => {
    if (!draggedEntry || !dragPointRef.current) return;
    syncGhostTransform(dragPointRef.current.x, dragPointRef.current.y);
  }, [draggedEntry, syncGhostTransform]);

  useEffect(() => {
    if (!draggedEntry) return;

    let cachedBounds: CachedScrollBounds | null = null;
    const refreshBounds = () => {
      const scroller = shelfViewRef.current;
      cachedBounds = scroller ? measureScrollBounds(scroller) : null;
    };
    refreshBounds();

    const resolveDropTargetAt = (x: number, y: number): void => {
      const elem = document.elementFromPoint(x, y);
      const targetCard = elem?.closest<HTMLElement>("[data-shelf-target]");
      if (!targetCard) {
        updateDropTarget(null);
        return;
      }

      const targetType = targetCard.dataset.shelfTarget;
      if (targetType === "folder") {
        const folderId = targetCard.dataset.folderId;
        if (folderId) {
          updateDropTarget({ type: "folder", id: folderId });
          return;
        }
      } else if (targetType === "book") {
        const bookId = targetCard.dataset.bookId;
        const mergeBlocked = isDraggingFromFolderModalRef.current || Boolean(mergeParentRef.current?.blocked);
        if (bookId && bookId !== draggedEntryRef.current?.id && !mergeBlocked) {
          updateDropTarget({ type: "book", id: bookId });
          return;
        }
      }
      updateDropTarget(null);
    };

    const handleWindowPointerMove = (e: PointerEvent): void => {
      const x = e.clientX;
      const y = e.clientY;
      dragPointRef.current = { x, y };
      syncGhostTransform(x, y);

      // 1. 从文件夹弹窗长按拖出的书籍移出弹窗时自动收起弹窗
      if (
        isDraggingFromFolderModalRef.current &&
        folderModalRef.current &&
        !folderModalClosingRef.current
      ) {
        const modalRect = folderModalRef.current.getBoundingClientRect();
        const padding = 8;
        const isOutside =
          x < modalRect.left - padding ||
          x > modalRect.right + padding ||
          y < modalRect.top - padding ||
          y > modalRect.bottom + padding;

        if (isOutside) {
          isDraggingFromFolderModalRef.current = false;
          onCloseFolderModal();
        }
      }

      resolveDropTargetAt(x, y);
    };

    // 自动滚屏循环：仅在指针落入边缘滚屏区时才操作 scrollTop 与复查落点，非边缘区零布局读。
    let autoScrollFrame = 0;
    const canAutoScroll = typeof window.requestAnimationFrame === "function";
    const autoScrollStep = (): void => {
      autoScrollFrame = window.requestAnimationFrame(autoScrollStep);
      const scroller = shelfViewRef.current;
      const point = dragPointRef.current;
      const bounds = cachedBounds;
      if (!scroller || !point || !bounds) return;

      const zone = SHELF_DRAG_AUTOSCROLL_ZONE_PX;
      let delta = 0;
      if (point.y < bounds.top + zone) {
        // 指针停在顶部文件夹落点条内时不自动上滚，避免带走下方书架。
        if (bounds.stripBottom !== null && point.y <= bounds.stripBottom) return;
        delta = -((bounds.top + zone - point.y) / zone);
      } else if (point.y > bounds.bottom - zone) {
        delta = (point.y - (bounds.bottom - zone)) / zone;
      }
      if (delta === 0) return;

      const before = scroller.scrollTop;
      const speed = Math.max(2, Math.min(1, Math.abs(delta)) * SHELF_DRAG_AUTOSCROLL_MAX_PX);
      scroller.scrollTop = before + Math.sign(delta) * speed;
      if (scroller.scrollTop !== before) resolveDropTargetAt(point.x, point.y);
    };
    if (canAutoScroll) autoScrollFrame = window.requestAnimationFrame(autoScrollStep);

    const handleWindowPointerUp = async (): Promise<void> => {
      const dragged = draggedEntryRef.current;
      draggedEntryRef.current = null;
      dragPointRef.current = null;
      const currentTarget = dropTargetRef.current;
      dropTargetRef.current = null;
      const fromFolderId = draggedFromFolderIdRef.current;
      const wasInsideModal = isDraggingFromFolderModalRef.current;

      isDraggingFromFolderModalRef.current = false;
      draggedFromFolderIdRef.current = null;

      if (dragged) markDragEnded();

      setDraggedEntry(null);
      setDropTarget(null);

      // 以松手时书架里的真实条目为准；拖动中被删除/替换的书不再执行整理。
      const currentDragged = dragged ? entriesByIdRef.current?.get(dragged.id) : undefined;
      if (!currentDragged) return;

      if (currentTarget) {
        if (currentTarget.type === "folder") {
          if (currentTarget.id !== fromFolderId) {
            const hash = currentDragged.contentHash ?? currentDragged.id;
            await onApplyOrganizationRef.current?.({
              type: "moveBooks",
              folderId: currentTarget.id,
              contentHashes: [hash],
            }).catch(() => { /* App 已用书架提示报告失败 */ });
          }
        } else if (currentTarget.type === "book") {
          const otherBook = entriesRef.current?.find((b) => b.id === currentTarget.id);
          if (otherBook && otherBook.id !== currentDragged.id) {
            onRequestMergeCreateRef.current(
              [currentDragged.id, otherBook.id],
              mergeParentRef.current?.parentId ?? null,
            );
          }
        }
      } else if (fromFolderId && !wasInsideModal) {
        const hash = currentDragged.contentHash ?? currentDragged.id;
        await onApplyOrganizationRef.current?.({
          type: "moveBooks",
          folderId: null,
          contentHashes: [hash],
        }).catch(() => { /* App 已用书架提示报告失败 */ });
      }
    };

    const handleWindowPointerCancel = (): void => {
      if (draggedEntryRef.current) markDragEnded();
      draggedEntryRef.current = null;
      dragPointRef.current = null;
      dropTargetRef.current = null;
      isDraggingFromFolderModalRef.current = false;
      draggedFromFolderIdRef.current = null;
      setDraggedEntry(null);
      setDropTarget(null);
    };

    const handleHidden = (): void => {
      if (document.visibilityState === "hidden") handleWindowPointerCancel();
    };

    // P1-05: 仅注册一套 Pointer Events，彻底消除 pointermove+mousemove / pointerup+mouseup 双倍触发。
    window.addEventListener("pointermove", handleWindowPointerMove, { passive: true });
    window.addEventListener("pointerup", handleWindowPointerUp);
    window.addEventListener("pointercancel", handleWindowPointerCancel);
    window.addEventListener("resize", refreshBounds, { passive: true });
    window.addEventListener("blur", handleWindowPointerCancel);
    document.addEventListener("visibilitychange", handleHidden);

    return () => {
      window.removeEventListener("pointermove", handleWindowPointerMove);
      window.removeEventListener("pointerup", handleWindowPointerUp);
      window.removeEventListener("pointercancel", handleWindowPointerCancel);
      window.removeEventListener("resize", refreshBounds);
      window.removeEventListener("blur", handleWindowPointerCancel);
      document.removeEventListener("visibilitychange", handleHidden);
      if (canAutoScroll) window.cancelAnimationFrame(autoScrollFrame);
    };
  }, [
    draggedEntry,
    entriesByIdRef,
    entriesRef,
    folderModalClosingRef,
    folderModalRef,
    markDragEnded,
    mergeParentRef,
    onCloseFolderModal,
    shelfViewRef,
    syncGhostTransform,
    updateDropTarget,
  ]);

  // 拖动的书在拖动中离开书架（同步/删除）：直接撤销拖动。
  const entriesList = entriesRef.current;
  useEffect(() => {
    if (!draggedEntry) return;
    if (entriesByIdRef.current?.has(draggedEntry.id)) return;
    draggedEntryRef.current = null;
    dragPointRef.current = null;
    dropTargetRef.current = null;
    isDraggingFromFolderModalRef.current = false;
    draggedFromFolderIdRef.current = null;
    markDragEnded();
    setDraggedEntry(null);
    setDropTarget(null);
  }, [draggedEntry, entriesList, entriesByIdRef, markDragEnded]);

  return {
    draggedEntry,
    draggedEntryRef,
    dropTarget,
    ghostRef,
    draggedFromFolderIdRef,
    handleDragStart,
    handleFolderBookDragStart,
  };
}
