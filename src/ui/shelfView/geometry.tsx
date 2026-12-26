import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { formatEntryCreators, formatSeriesLabel, formatShelfTime, type ShelfEntry } from "../shelf";
import { CreatorLabels } from "./CreatorLabels";
import type { FolderSelectionState } from "../shelfFolderSelection";
import type { ThumbnailProvider } from "../thumbnail";
import { shelfProgressLabel, shelfReadingStatus } from "../shelfProgressDisplay";
import { useShelfPress, shelfLongPressKind, type ShelfLongPress } from "../shelfPress";
import { isShelfCardActionTarget } from "../shelfCardEventScope";
import { useUiText } from "../localization/UiLanguageProvider";
import { ArrowRightIcon, DotsVerticalIcon, FolderIcon, StarIcon } from "./icons";
import { Cover, formatFileSize, formatRelativeTime } from "./cards";
import {
  buttonMenuOpener,
  contextMenuOpener,
  type ShelfMenuOpener,
  type ShelfMenuTarget,
} from "./menuTarget";
export {
  measureShelfGridGeometry,
  measureShelfListGeometry,
  useShelfVirtualizer,
  type ShelfGridGeometry,
  type VirtualizerResult,
} from "../../features/shelf/shelfVirtualizer";

/* =========================================================================
 * 列表模式单行组件 (ShelfTableRow)
 * ========================================================================= */

interface ShelfTableRowProps {
  entry: ShelfEntry;
  index: number;
  provider: ThumbnailProvider;
  selected: boolean;
  selectionMode: boolean;
  isFavorite: boolean;
  menuOpen?: boolean;
  onOpen(id: string): void;
  onToggleSelected(id: string): void;
  onToggleFavorite(entry: ShelfEntry): void;
  onRequestMenu?(target: ShelfMenuTarget, opener: ShelfMenuOpener): void;
  onLongPress?(entry: ShelfEntry, kind: ShelfLongPress, point: { x: number; y: number; pointerId?: number }): void;
}

/**
 * The list's horizontal scroller. The table grows with the virtual list, so
 * its own scrollbar sits under the last book; a second bar after it sticks to
 * the bottom of the shelf's viewport and shares scrollLeft with the table.
 * Trackpad and Shift+wheel still scroll the table itself. One observer on the
 * table (width and virtual height changes), no per-row listeners or polling.
 */
export function ShelfTableScroller({ children }: { children: ReactNode }) {
  const viewRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [scrollWidth, setScrollWidth] = useState<number | null>(null);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const measure = () => {
      // Null while everything fits: no second bar.
      const next = view.scrollWidth > view.clientWidth + 1 ? view.scrollWidth : null;
      setScrollWidth((previous) => (previous === next ? previous : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(view);
    if (view.firstElementChild) observer.observe(view.firstElementChild);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (barRef.current && viewRef.current) barRef.current.scrollLeft = viewRef.current.scrollLeft;
  }, [scrollWidth]);

  // Setting an equal scrollLeft fires no scroll event, so the two never ping-pong.
  const follow = (from: HTMLDivElement | null, to: HTMLDivElement | null) => {
    if (from && to && to.scrollLeft !== from.scrollLeft) to.scrollLeft = from.scrollLeft;
  };

  return (
    <>
      <div
        ref={viewRef}
        className={`shelf-table-view${scrollWidth !== null ? " has-hscroll" : ""}`}
        onScroll={() => follow(viewRef.current, barRef.current)}
      >
        {children}
      </div>
      {scrollWidth !== null && (
        <div ref={barRef} className="shelf-table-hscroll" aria-hidden="true" onScroll={() => follow(barRef.current, viewRef.current)}>
          <div style={{ width: scrollWidth, height: 1 }} />
        </div>
      )}
    </>
  );
}

export const ShelfTableRow = memo(function ShelfTableRow({
  entry,
  index,
  provider,
  selected,
  selectionMode,
  isFavorite,
  menuOpen,
  onOpen,
  onToggleSelected,
  onToggleFavorite,
  onRequestMenu,
  onLongPress,
}: ShelfTableRowProps) {
  const { t } = useUiText();
  const creators = formatEntryCreators(entry, t) || t("shelf.unknownAuthor");
  const series = entry.richMeta?.series;
  const tags = entry.tags ?? [];
  const status = shelfReadingStatus(entry);
  const moreRef = useRef<HTMLButtonElement>(null);
  const morePressedWith = useRef("");

  const press = useShelfPress({
    longPressKind: (pointerType) => shelfLongPressKind("row", pointerType, selectionMode, { select: Boolean(onLongPress) }),
    onLongPress: (kind, point) => onLongPress?.(entry, kind, point),
  });

  // 列表的三点在多选状态下仍可用（保持原行为）；右键只在普通状态打开。
  const requestMenu = (opener: ShelfMenuOpener): void => {
    onRequestMenu?.({ kind: "book", id: entry.id, surface: "list" }, opener);
  };

  return (
    <tr
      className={`shelf-table-row${selected ? " selected" : ""}${status === "shelved" ? " is-shelved" : ""}${menuOpen ? " menu-open" : ""}`}
      data-shelf-target="book"
      data-book-id={entry.id}
      {...press.handlers}
      onClick={(e) => {
        if (isShelfCardActionTarget(e.target, e.currentTarget)) return;
        if (press.swallowClick(e)) return;
        if (selectionMode) onToggleSelected(entry.id);
        else onOpen(entry.id);
      }}
      onContextMenu={(e) => {
        if (press.swallowTouchContextMenu(e)) return;
        if (selectionMode || !onRequestMenu) return;
        e.preventDefault();
        requestMenu(contextMenuOpener(e, moreRef.current ?? e.currentTarget));
      }}
    >
      <td style={{ textAlign: "center", width: 44 }}>
        {selectionMode ? (
          <input
            type="checkbox"
            checked={selected}
            onChange={() => onToggleSelected(entry.id)}
            aria-label={t("shelf.table.select", { title: entry.title })}
          />
        ) : (
          <span style={{ fontSize: "calc(11px * var(--ui-scale))", color: "var(--muted)" }}>{index + 1}</span>
        )}
      </td>
      <td className="shelf-table-cover-col">
        <div className="shelf-table-thumb-box">
          <Cover entry={entry} provider={provider} />
        </div>
      </td>
      <td>
        <div className="shelf-table-title-cell">
          {/* 手机竖屏没有作者列，作者作为第二行跟在书名下。 */}
          <div className="shelf-table-title-text">
            <span className="shelf-table-title" title={entry.title}>{entry.title}</span>
            <div className="shelf-table-subline">
              <span className="shelf-table-title-author">{creators}</span>
              {(series || tags.length > 0) && <div className="shelf-table-book-meta">
                {series && <span>{formatSeriesLabel(series)}</span>}
                {tags.slice(0, 2).map(tag => <span key={tag} className="shelf-tag-pill" title={tag}>{tag}</span>)}
                {tags.length > 2 && <small title={tags.slice(2).join(t("notice.listSep"))}>+{tags.length - 2}</small>}
              </div>}
            </div>
          </div>
          {typeof entry.review?.rating === "number" && (
            <span
              className="shelf-rating-badge"
              style={{ marginLeft: 6 }}
              aria-label={t("bookReview.score.outOf", { score: entry.review.rating })}
            >
              {t("bookReview.score.badge", { score: entry.review.rating })}
            </span>
          )}
          {!selectionMode && (
            status === "shelved" ? (
              <span className="shelf-badge shelved" style={{ position: "static", marginLeft: 6 }}>
                {t("shelf.card.shelved")}
              </span>
            ) : status === "finished" ? (
              <span className="shelf-badge finished" style={{ position: "static", marginLeft: 6 }}>
                {t("shelf.card.finished")}
              </span>
            ) : entry.isNew ? (
              <span className="shelf-badge new" style={{ position: "static", marginLeft: 6 }}>
                {t("shelf.card.new")}
              </span>
            ) : null
          )}
        </div>
      </td>
      <td title={creators} style={{ color: "var(--muted)", maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        <CreatorLabels entry={entry} text={creators} />
      </td>
      <td>
        <div className="shelf-table-progress-wrap">
          <div className="shelf-table-progress-track">
            <div
              className="shelf-table-progress-bar"
              style={{ transform: `scaleX(${Math.min(1, Math.max(0, (entry.progressPct ?? 0) / 100))})` }}
            />
          </div>
          <span className="shelf-table-progress-text">
            {status === "shelved" && (entry.progressPct ?? 0) <= 0
              ? t("shelf.card.shelvedStatus")
              : status === "finished" && (entry.progressPct ?? 0) < 100
                ? t("shelf.card.finished")
                : shelfProgressLabel(entry)}
          </span>
        </div>
      </td>
      <td style={{ color: "var(--muted)", fontSize: "var(--fs-caption)", whiteSpace: "nowrap" }}>
        {formatFileSize(entry.fileSize)}
      </td>
      <td style={{ color: "var(--muted)", fontSize: "var(--fs-caption)", whiteSpace: "nowrap" }}>
        {formatRelativeTime(entry.lastReadAtMs) || formatShelfTime(entry.addedAtMs) || t("shelf.time.justNow")}
      </td>
      <td className="shelf-table-action-cell" style={{ whiteSpace: "nowrap" }}>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <button
            className={`shelf-card-star-btn${isFavorite ? " active" : ""}`}
            style={{ position: "static", opacity: 1, display: "inline-flex" }}
            type="button"
            title={isFavorite ? t("shelf.card.unfavorite") : t("shelf.card.favorite")}
            aria-label={isFavorite ? t("shelf.card.unfavoriteBook", { title: entry.title }) : t("shelf.card.favoriteBook", { title: entry.title })}
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(entry);
            }}
          >
            <StarIcon filled={isFavorite} />
          </button>
          {onRequestMenu && (
            <div className="shelf-card-actions-wrap" style={{ position: "relative", opacity: 1 }}>
              <button
                ref={moreRef}
                className={`shelf-card-more-btn${menuOpen ? " active" : ""}`}
                style={{ position: "static", opacity: 1 }}
                type="button"
                title={t("shelf.card.more.tip")}
                aria-label={t("shelf.table.more", { title: entry.title })}
                aria-haspopup="menu"
                aria-expanded={menuOpen === true}
                onPointerDown={(e) => { morePressedWith.current = e.pointerType; }}
                onClick={(e) => {
                  e.stopPropagation();
                  requestMenu(buttonMenuOpener(e, morePressedWith.current));
                }}
              >
                <DotsVerticalIcon />
              </button>
            </div>
          )}
        </div>
      </td>
    </tr>
  );
});

/**
 * 列表模式文件夹行：文件夹名与总书数之外，作者/进度/大小/时间显示当前排序下的
 * 首本书，并明确标注“首本”，不当作整个文件夹的统计。批选时整行切换选择。
 */
export const ShelfFolderTableRow = memo(function ShelfFolderTableRow(props: {
  id: string;
  name: string;
  books: ShelfEntry[];
  /** Effective direct child folders; 0 keeps the flat count line. */
  childCount?: number;
  provider: ThumbnailProvider;
  selectionMode: boolean;
  selectionState: FolderSelectionState;
  isDropTarget?: boolean;
  onOpen(id: string): void;
  onToggleSelected(id: string): void;
}) {
  const { t, tn } = useUiText();
  const checkboxRef = useRef<HTMLInputElement>(null);
  const first = props.books[0] as ShelfEntry | undefined;
  const selectable = props.selectionState !== undefined && props.selectionState !== "empty";
  const selectLabel = props.books.length === 0
    ? t("shelfFolder.selectEmpty", { name: props.name })
    : t("shelfFolder.select", { name: props.name });
  useEffect(() => {
    if (checkboxRef.current) checkboxRef.current.indeterminate = props.selectionState === "mixed";
  }, [props.selectionState, props.selectionMode]);
  const activate = (): void => {
    if (!props.selectionMode) props.onOpen(props.id);
    else if (selectable) props.onToggleSelected(props.id);
  };
  return (
    <tr
      className={`shelf-table-row folder-row${props.selectionMode && props.selectionState === "all" ? " selected" : ""}${props.isDropTarget ? " is-drop-target" : ""}`}
      data-shelf-target="folder"
      data-folder-id={props.id}
      title={props.selectionMode ? (selectable ? selectLabel : t("shelfFolder.select.empty")) : undefined}
      onClick={activate}
    >
      <td style={{ textAlign: "center" }}>
        {props.selectionMode ? (
          <input
            ref={checkboxRef}
            type="checkbox"
            checked={props.selectionState === "all"}
            disabled={!selectable}
            onClick={(e) => e.stopPropagation()}
            onChange={() => props.onToggleSelected(props.id)}
            aria-label={selectLabel}
          />
        ) : (
          <FolderIcon />
        )}
      </td>
      <td className="shelf-table-cover-col">
        {first ? (
          <div className="shelf-table-thumb-box shelf-table-folder-thumb">
            <Cover entry={first} provider={props.provider} />
            <span className="shelf-table-folder-badge" aria-hidden="true"><FolderIcon /></span>
          </div>
        ) : (
          <div className="shelf-table-thumb-box shelf-table-folder-thumb is-empty">
            <FolderIcon />
          </div>
        )}
      </td>
      <td>
        <div className="shelf-table-title-cell">
          {/* 名称和首本同在一列，卷数相对两行整体垂直居中。 */}
          <div className="shelf-table-folder-text">
            <span className="shelf-table-title" style={{ fontWeight: 700 }} title={props.name}>
              {props.name}
            </span>
            {first && (
              <div className="shelf-table-folder-first" title={first.title}>
                {t("shelfMain.table.folderFirst", { title: first.title })}
              </div>
            )}
          </div>
          <span className="shelf-capsule-count">
            {(props.childCount ?? 0) > 0
              ? t("shelfFolder.card.meta", { books: props.books.length, folders: props.childCount ?? 0 })
              : tn("shelfMain.table.folderCount", props.books.length, { count: props.books.length })}
          </span>
        </div>
      </td>
      {first ? (
        <>
          <td style={{ color: "var(--muted)", maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {formatEntryCreators(first, t) || t("shelf.unknownAuthor")}
          </td>
          <td>
            <div className="shelf-table-progress-wrap">
              <div className="shelf-table-progress-track">
                <div className="shelf-table-progress-bar" style={{ transform: `scaleX(${Math.min(1, Math.max(0, (first.progressPct ?? 0) / 100))})` }} />
              </div>
              <span className="shelf-table-progress-text">{shelfProgressLabel(first)}</span>
            </div>
          </td>
          <td style={{ color: "var(--muted)", fontSize: "var(--fs-caption)", whiteSpace: "nowrap" }}>
            {formatFileSize(first.fileSize)}
          </td>
          <td style={{ color: "var(--muted)", fontSize: "var(--fs-caption)", whiteSpace: "nowrap" }}>
            {formatRelativeTime(first.lastReadAtMs) || formatShelfTime(first.addedAtMs) || t("shelf.time.justNow")}
          </td>
        </>
      ) : (
        <>
          <td style={{ color: "var(--muted)" }}>{t("shelfMain.table.folder")}</td>
          <td style={{ color: "var(--muted)" }}>--</td>
          <td style={{ color: "var(--muted)" }}>--</td>
          <td style={{ color: "var(--muted)" }}>--</td>
        </>
      )}
      <td className="shelf-table-action-cell">
        {!props.selectionMode && (
          <button
            className="shelf-card-more-btn"
            style={{ position: "static", opacity: 1 }}
            type="button"
            title={t("shelfMain.table.openFolder")}
            onClick={(e) => {
              e.stopPropagation();
              props.onOpen(props.id);
            }}
          >
            <ArrowRightIcon />
          </button>
        )}
      </td>
    </tr>
  );
});
