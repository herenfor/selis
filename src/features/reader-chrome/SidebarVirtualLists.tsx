/**
 * 侧栏书签与笔记虚拟滚动列表（P1-04）。
 *
 * - 列表项数 <= `DEFAULT_VIRTUAL_LIST_THRESHOLD`（24）时直通全量渲染，确保 SSR 与轻量书籍行为零变化；
 * - 列表项数 > 24 时按 `paneRef` 真实滚动位置 + 变高缓存前缀和仅挂载可见区间 + overscan，
 *   并在滚动期间仅当 `[start, end)` 实际变化时才触发 React 更新。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Bookmark } from "../../ui/shelf";
import type { NoteViewModel } from "../../ui/sidebarModel";
import { BookmarkIcon, CloseIcon, PencilIcon, ShareIcon, TrashIcon } from "../../ui/readerIcons";
import { UndoPill, undoDetail } from "../../ui/controls/UndoPill";
import { highlightColorProps } from "../../ui/highlightModel";
import { NOTE_UNDO_MS } from "../../ui/pendingNoteDelete";
import { currentUiLocale, useUiText } from "../../ui/localization/UiLanguageProvider";
import { formatCachedDate } from "./dateFormatCache";
import {
  DEFAULT_VIRTUAL_LIST_OVERSCAN,
  DEFAULT_VIRTUAL_LIST_THRESHOLD,
  buildVirtualOffsets,
  computeVirtualListWindow,
} from "./virtualListWindow";

export function formatSidebarDate(timestamp: number, unknownLabel: string): string {
  if (!Number.isFinite(timestamp)) return unknownLabel;
  return formatCachedDate(timestamp, currentUiLocale(), "shortDateTime");
}

function usePaneVirtualSlice(
  paneEl: HTMLDivElement | null,
  ids: readonly string[],
  estimatedHeightPx: number,
  gapPx: number,
  live: boolean,
) {
  const heightMapRef = useRef<Map<string, number>>(new Map());
  const [measureVersion, setMeasureVersion] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);
  const [scrollTop, setScrollTop] = useState(0);

  const idsKey = ids.length;
  const offsets = useMemo(
    () => buildVirtualOffsets(ids.length, (i) => heightMapRef.current.get(ids[i]) ?? estimatedHeightPx, gapPx),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ids, idsKey, estimatedHeightPx, gapPx, measureVersion],
  );

  const offsetsRef = useRef(offsets);
  offsetsRef.current = offsets;
  const rangeRef = useRef<{ start: number; end: number }>({ start: 0, end: Math.min(ids.length, DEFAULT_VIRTUAL_LIST_THRESHOLD) });

  const windowSlice = useMemo(() => {
    const next = computeVirtualListWindow({
      count: ids.length,
      scrollTop,
      viewportHeight,
      offsets,
      overscan: DEFAULT_VIRTUAL_LIST_OVERSCAN,
      threshold: DEFAULT_VIRTUAL_LIST_THRESHOLD,
    });
    rangeRef.current = { start: next.start, end: next.end };
    return next;
  }, [ids.length, scrollTop, viewportHeight, offsets]);

  useEffect(() => {
    if (!paneEl || !live || ids.length <= DEFAULT_VIRTUAL_LIST_THRESHOLD) return;
    let frame: number | null = null;
    const syncViewport = () => {
      const nextH = paneEl.clientHeight || 600;
      setViewportHeight((prev) => (Math.abs(prev - nextH) >= 2 ? nextH : prev));
      setScrollTop(paneEl.scrollTop);
    };
    syncViewport();

    const onScroll = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        const nextTop = paneEl.scrollTop;
        const nextViewH = paneEl.clientHeight || 600;
        const probe = computeVirtualListWindow({
          count: ids.length,
          scrollTop: nextTop,
          viewportHeight: nextViewH,
          offsets: offsetsRef.current,
          overscan: DEFAULT_VIRTUAL_LIST_OVERSCAN,
          threshold: DEFAULT_VIRTUAL_LIST_THRESHOLD,
        });
        if (probe.start !== rangeRef.current.start || probe.end !== rangeRef.current.end) {
          setScrollTop(nextTop);
        }
      });
    };

    paneEl.addEventListener("scroll", onScroll, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver === "function") {
      ro = new ResizeObserver(() => {
        const nextH = paneEl.clientHeight || 600;
        setViewportHeight((prev) => (Math.abs(prev - nextH) >= 2 ? nextH : prev));
      });
      ro.observe(paneEl);
    }
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      paneEl.removeEventListener("scroll", onScroll);
      ro?.disconnect();
    };
  }, [paneEl, live, ids.length]);

  const measureItem = useCallback((id: string, node: HTMLElement | null) => {
    if (!node) return;
    const h = node.offsetHeight;
    if (!(h > 0)) return;
    const prev = heightMapRef.current.get(id);
    if (prev !== undefined && Math.abs(prev - h) < 2) return;
    heightMapRef.current.set(id, h);
    setMeasureVersion((v) => v + 1);
  }, []);

  // 在 flex-column + gap 容器内，topSpacerPx (= offsets[start]) 已含第 start-1 项后的 gap，
  // 而 spacer 与首项之间还会产生一个 CSS flex gap，因此顶部占位扣除一次 gapPx 以保证总高与首项坐标精确守恒。
  const topSpacerHeightPx =
    windowSlice.virtualized && windowSlice.start > 0
      ? Math.max(0, windowSlice.topSpacerPx - gapPx)
      : 0;

  return { windowSlice, topSpacerHeightPx, measureItem };
}

export interface SidebarBookmarkListProps {
  bookmarks: ReadonlyArray<Bookmark & { chapterLabel?: string }>;
  paneEl: HTMLDivElement | null;
  live: boolean;
  onSelectBookmark: (id: string) => void;
  onDeleteBookmark?: (id: string) => void;
  onAfterSelect?: () => void;
}

/** 与 `src/ui/sidebarDrawer.css` 中 `.sidebar-bookmark-list` / `.sidebar-notes-list` 的 flex gap 严格一致。 */
export const SIDEBAR_BOOKMARK_GAP_PX = 4;
export const SIDEBAR_NOTE_GAP_PX = 8;

export const SidebarBookmarkList: React.FC<SidebarBookmarkListProps> = React.memo(({
  bookmarks,
  paneEl,
  live,
  onSelectBookmark,
  onDeleteBookmark,
  onAfterSelect,
}) => {
  const { t } = useUiText();
  const unknownTime = t("sidebar.unknownTime");
  const ids = useMemo(() => bookmarks.map((b) => b.id), [bookmarks]);
  const { windowSlice, topSpacerHeightPx, measureItem } = usePaneVirtualSlice(paneEl, ids, 68, SIDEBAR_BOOKMARK_GAP_PX, live);
  const visibleItems = windowSlice.virtualized
    ? bookmarks.slice(windowSlice.start, windowSlice.end)
    : bookmarks;

  return (
    <div className="sidebar-bookmark-list">
      {topSpacerHeightPx > 0 && (
        <div className="sidebar-virtual-spacer" style={{ height: topSpacerHeightPx }} aria-hidden="true" />
      )}
      {visibleItems.map((b) => (
        <div
          key={b.id}
          ref={windowSlice.virtualized ? (node) => measureItem(b.id, node) : undefined}
          className="sidebar-bookmark-row"
        >
          <button
            type="button"
            className="sidebar-bookmark-card"
            onClick={() => {
              onSelectBookmark(b.id);
              onAfterSelect?.();
            }}
            title={b.text}
          >
            <span className="sidebar-bookmark-icon">
              <BookmarkIcon size={14} active={true} />
            </span>
            <span className="sidebar-bookmark-meta">
              <span className="sidebar-bookmark-text">{b.text || t("sidebar.bookmark.noText")}</span>
              <span className="sidebar-bookmark-chapter">
                {b.chapterLabel ? `${b.chapterLabel} · ` : ""}
                {t("sidebar.bookmark.addedAt", { time: formatSidebarDate(b.createdAtMs, unknownTime) })}
              </span>
            </span>
          </button>
          {onDeleteBookmark && (
            <button
              type="button"
              className="sidebar-bookmark-del-btn"
              data-haptic="light"
              onClick={(e) => {
                e.stopPropagation();
                onDeleteBookmark(b.id);
              }}
              title={t("sidebar.bookmark.delete.tip")}
              aria-label={t("sidebar.bookmark.delete")}
            >
              <CloseIcon size={12} />
            </button>
          )}
        </div>
      ))}
      {windowSlice.virtualized && windowSlice.bottomSpacerPx > 0 && (
        <div className="sidebar-virtual-spacer" style={{ height: windowSlice.bottomSpacerPx }} aria-hidden="true" />
      )}
    </div>
  );
});

export interface SidebarNoteListProps {
  notes: readonly NoteViewModel[];
  paneEl: HTMLDivElement | null;
  live: boolean;
  pendingDeleteNotes: ReadonlyMap<string, number>;
  onNavigateNote: (note: NoteViewModel) => void;
  onAfterNavigate?: () => void;
  onEditNote?: (note: NoteViewModel) => void;
  onShareNote?: (note: NoteViewModel) => void;
  onDeleteNote?: (note: NoteViewModel) => void;
  onUndoDeleteNote?: (noteId: string) => void;
}

export const SidebarNoteList: React.FC<SidebarNoteListProps> = React.memo(({
  notes,
  paneEl,
  live,
  pendingDeleteNotes,
  onNavigateNote,
  onAfterNavigate,
  onEditNote,
  onShareNote,
  onDeleteNote,
  onUndoDeleteNote,
}) => {
  const { t } = useUiText();
  const unknownTime = t("sidebar.unknownTime");
  const ids = useMemo(() => notes.map((n) => n.id), [notes]);
  const { windowSlice, topSpacerHeightPx, measureItem } = usePaneVirtualSlice(paneEl, ids, 128, SIDEBAR_NOTE_GAP_PX, live);
  const visibleNotes = windowSlice.virtualized
    ? notes.slice(windowSlice.start, windowSlice.end)
    : notes;

  return (
    <div className="sidebar-notes-list">
      {topSpacerHeightPx > 0 && (
        <div className="sidebar-virtual-spacer" style={{ height: topSpacerHeightPx }} aria-hidden="true" />
      )}
      {visibleNotes.map((note) =>
        pendingDeleteNotes.has(note.id) ? (
          <UndoPill
            key={note.id}
            ref={windowSlice.virtualized ? (node) => measureItem(note.id, node) : undefined}
            className="sidebar-note-undo"
            message={note.content ? t("sidebar.note.deleted") : t("sidebar.highlight.deleted")}
            detail={undoDetail(note.content || note.selectedText)}
            undoLabel={t("sidebar.note.undo")}
            onUndo={() => onUndoDeleteNote?.(note.id)}
            durationMs={NOTE_UNDO_MS}
            startedAtMs={pendingDeleteNotes.get(note.id)}
            autoFocus
          />
        ) : (() => {
          const tone = highlightColorProps(note.color);
          return (
            <article
              ref={windowSlice.virtualized ? (node) => measureItem(note.id, node) : undefined}
              className={`sidebar-note-card ${tone.className}`}
              style={tone.style}
              key={note.id}
            >
              <span className="sidebar-note-bar" aria-hidden="true" />
              <button
                type="button"
                className="sidebar-note-main"
                onClick={() => {
                  onNavigateNote(note);
                  onAfterNavigate?.();
                }}
              >
                {note.content ? (
                  <span className="sidebar-note-content">{note.content}</span>
                ) : (
                  <span className="sidebar-note-content is-quote" title={note.selectedText}>
                    {t("sidebar.note.quote", { text: note.selectedText })}
                  </span>
                )}
                <span className="sidebar-note-meta">
                  {note.chapterTitle} · {formatSidebarDate(note.createdAtMs, unknownTime)}
                </span>
                {note.content && (
                  <span className="sidebar-note-selection" title={note.selectedText}>
                    {t("sidebar.note.quote", { text: note.selectedText })}
                  </span>
                )}
              </button>
              <div className="sidebar-note-actions">
                {onEditNote && (
                  <button
                    type="button"
                    className="sidebar-note-act"
                    onClick={() => onEditNote(note)}
                  >
                    <PencilIcon size={14} />
                    {note.content ? t("sidebar.note.edit") : t("sidebar.note.add")}
                  </button>
                )}
                {onShareNote && (
                  <button
                    type="button"
                    className="sidebar-note-act"
                    onClick={() => onShareNote(note)}
                  >
                    <ShareIcon size={14} />
                    {t("share.menu")}
                  </button>
                )}
                {onDeleteNote && (
                  <button
                    type="button"
                    className="sidebar-note-act danger"
                    data-haptic="light"
                    onClick={() => onDeleteNote(note)}
                  >
                    <TrashIcon size={14} />
                    {t("sidebar.note.delete")}
                  </button>
                )}
              </div>
            </article>
          );
        })(),
      )}
      {windowSlice.virtualized && windowSlice.bottomSpacerPx > 0 && (
        <div className="sidebar-virtual-spacer" style={{ height: windowSlice.bottomSpacerPx }} aria-hidden="true" />
      )}
    </div>
  );
});
