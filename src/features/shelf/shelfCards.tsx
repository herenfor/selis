/**
 * 书架封面异步加载与记忆化卡片组件（P1-05）。
 *
 * 相比旧版 `src/ui/shelfView/cards.tsx`：
 * 1. 移除每张卡片各自创建的 `IntersectionObserver`（虚拟网格已按 2 行 overscan 裁剪挂载量，且底层已有并发 4 的 `thumbnailTaskQueue`）；
 * 2. 封面 `<img>` 加上 `decoding="async"` 并移除 `blob:` URL 上适得其反的 `loading="lazy"`；
 * 3. `ShelfCard` 仅在自己是 `isDropTargetBook` 时接收 `incomingEntry`（不再向全场卡片广播 `draggedEntry` 对象），
 *    拖拽期间 `React.memo` 稳定命中，全屏仅 1–2 张受影响卡片重渲染。
 */

import { memo, useEffect, useRef, useState } from "react";
import { formatEntryCreators, formatSeriesLabel, formatShelfTime, type ShelfEntry } from "../../ui/shelf";
import { CreatorLabels } from "../../ui/shelfView/CreatorLabels";
import { shelfProgressLabel, shelfReadingStatus } from "../../ui/shelfProgressDisplay";
import { uiPlural, uiText, useUiText } from "../../ui/localization/UiLanguageProvider";
import { useShelfPress, shelfLongPressKind, type ShelfLongPress } from "../../ui/shelfPress";
import { isShelfCardActionTarget } from "../../ui/shelfCardEventScope";
import { getRuntimeCapabilities } from "../../platform/runtimeCapabilities";
import {
  descriptorForEntry,
  isAbortError,
  loadThumbnailAsset,
  thumbnailTaskQueue,
  type ThumbnailProvider,
} from "../../ui/thumbnail";
import { acquireCoverUrl, peekCoverUrl, storeCoverUrl, type HeldCoverUrl } from "../../ui/coverUrlCache";
import type { FolderSelectionState } from "../../ui/shelfFolderSelection";
import { CheckIcon, DotsVerticalIcon, FolderIcon, PlusIcon, StarIcon } from "../../ui/shelfView/icons";
import {
  buttonMenuOpener,
  contextMenuOpener,
  type ShelfMenuOpener,
  type ShelfMenuTarget,
} from "../../ui/shelfView/menuTarget";

/* =========================================================================
 * 莫兰迪算法调色板与封面组件（异步解码 + 并发门控）
 * ========================================================================= */

const MORANDI_PALETTES = [
  { bg: "#4A5568", fg: "#F7FAFC", border: "rgba(247, 250, 252, 0.25)", accent: "rgba(247, 250, 252, 0.18)" }, // 灰青
  { bg: "#2D3748", fg: "#EDF2F7", border: "rgba(237, 242, 247, 0.25)", accent: "rgba(237, 242, 247, 0.18)" }, // 墨黛
  { bg: "#5C5248", fg: "#FDF6E2", border: "rgba(253, 246, 226, 0.25)", accent: "rgba(253, 246, 226, 0.18)" }, // 枯茶
  { bg: "#3D4F53", fg: "#E6F1F2", border: "rgba(230, 241, 242, 0.25)", accent: "rgba(230, 241, 242, 0.18)" }, // 苍绿
  { bg: "#5A4E5C", fg: "#F5EDF7", border: "rgba(245, 237, 247, 0.25)", accent: "rgba(245, 237, 247, 0.18)" }, // 暮紫
  { bg: "#4B5358", fg: "#EDF3F7", border: "rgba(237, 243, 247, 0.25)", accent: "rgba(237, 243, 247, 0.18)" }, // 暮蓝
  { bg: "#5A4944", fg: "#F9ECE8", border: "rgba(249, 236, 232, 0.25)", accent: "rgba(249, 236, 232, 0.18)" }, // 焦赭
  { bg: "#48524B", fg: "#EDF5EF", border: "rgba(237, 245, 239, 0.25)", accent: "rgba(237, 245, 239, 0.18)" }, // 艾绿
];

function getMorandiPalette(title: string, id: string) {
  let hash = 0;
  const str = id + title;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  const idx = Math.abs(hash) % MORANDI_PALETTES.length;
  const initial = title.trim().charAt(0) || uiText("shelf.cover.initialFallback");
  return { ...MORANDI_PALETTES[idx], initial };
}

export function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return "--";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function coverCacheKey(entry: ShelfEntry): string {
  return `${entry.id}|${entry.contentHash}|${entry.thumbnailMime ?? ""}|${entry.coverMime ?? ""}`;
}

/** The cover thumbnail already loaded for a shelf entry, if the shelf has shown it (share cards). */
export function shareCoverUrl(entry: ShelfEntry | undefined): string | null {
  return entry ? peekCoverUrl(coverCacheKey(entry)) : null;
}

export const Cover = memo(function Cover({
  entry,
  provider,
}: {
  entry: ShelfEntry;
  provider: ThumbnailProvider;
}) {
  const { t } = useUiText();
  const cacheKey = coverCacheKey(entry);
  // A cover seen before shows on the first frame, so coming back from a book
  // does not flash the fallback.
  const [url, setUrl] = useState<string | null>(() => peekCoverUrl(cacheKey));
  // A cached URL is an already decoded bitmap: decode it synchronously on
  // mount so the reader-to-shelf snapshot never captures an empty cover box.
  const [fromCache, setFromCache] = useState(() => url !== null);
  const loadedFor = useRef<string>(url ? entry.id : "");

  useEffect(() => {
    if (entry.available === false) return;
    const cached = acquireCoverUrl(cacheKey);
    if (cached) {
      loadedFor.current = entry.id;
      setUrl(cached.url);
      setFromCache(true);
      return cached.release;
    }
    let held: HeldCoverUrl | null = null;
    const controller = new AbortController();
    loadedFor.current = entry.id;
    setUrl(null);
    setFromCache(false);
    void thumbnailTaskQueue
      .enqueue(
        (signal) => loadThumbnailAsset(provider, descriptorForEntry(entry), signal),
        controller.signal,
      )
      .then((asset) => {
        if (controller.signal.aborted || !asset || asset.bytes.byteLength === 0) return;
        const nextUrl = URL.createObjectURL(
          new Blob([asset.bytes.slice().buffer as ArrayBuffer], {
            type: asset.mime || entry.coverMime || "image/jpeg",
          }),
        );
        if (controller.signal.aborted) {
          URL.revokeObjectURL(nextUrl);
          return;
        }
        held = storeCoverUrl(cacheKey, nextUrl, asset.bytes.byteLength);
        setUrl(held.url);
      })
      .catch((error: unknown) => {
        if (!isAbortError(error)) {
          /* 封面读取失败按无封面处理 */
        }
      });
    return () => {
      controller.abort();
      held?.release();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cacheKey covers the cover fields
  }, [cacheKey, entry.id, entry.available, provider]);

  if (!url || loadedFor.current !== entry.id) {
    const palette = getMorandiPalette(entry.title, entry.id);
    const creators = formatEntryCreators(entry, t);
    return (
      <div
        className="shelf-cover fallback morandi-cover"
        style={{ backgroundColor: palette.bg, color: palette.fg }}
        aria-hidden="true"
        data-ui-scale="fixed"
      >
        <div className="morandi-spine-shadow" />
        <div className="morandi-inner-frame" style={{ borderColor: palette.border }}>
          <span className="morandi-watermark fallback-mark" style={{ color: palette.accent }}>
            {palette.initial}
          </span>
          <span className="morandi-title fallback-title">{entry.title}</span>
          {creators && <span className="morandi-creator">{creators}</span>}
        </div>
      </div>
    );
  }
  return (
    <img
      className="shelf-cover"
      src={url}
      alt={entry.title}
      decoding={fromCache ? "sync" : "async"}
      draggable={false}
    />
  );
});

export function formatRelativeTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const diff = Date.now() - ms;
  if (diff < 60 * 1000) return uiText("shelf.time.justNow");
  if (diff < 60 * 60 * 1000) {
    const minutes = Math.floor(diff / (60 * 1000));
    return uiPlural("shelf.time.minutesAgo", minutes, { count: minutes });
  }
  if (diff < 24 * 60 * 60 * 1000) {
    const hours = Math.floor(diff / (60 * 60 * 1000));
    return uiPlural("shelf.time.hoursAgo", hours, { count: hours });
  }
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const target = new Date(ms);
  if (
    target.getDate() === yesterday.getDate() &&
    target.getMonth() === yesterday.getMonth() &&
    target.getFullYear() === yesterday.getFullYear()
  ) {
    return uiText("shelf.time.yesterday");
  }
  return formatShelfTime(ms);
}

/* =========================================================================
 * 书籍卡片组件（稳定 memo 边界：仅受影响的 1–2 张卡片收到拖拽态）
 * ========================================================================= */

export interface ShelfCardProps {
  entry: ShelfEntry;
  /** Folder-dialog books have no selection mode; their long press drags them out. */
  surface: "book" | "folderModalBook";
  selected: boolean;
  selectionMode: boolean;
  provider: ThumbnailProvider;
  isFavorite?: boolean;
  isDragging?: boolean;
  isDropTargetBook?: boolean;
  /** 仅当 `isDropTargetBook === true` 时由父级传入待合并书籍，绝不广播给全场卡片。 */
  incomingEntry?: ShelfEntry | null;
  /** 向后兼容别名（等价于 `incomingEntry`）。 */
  draggedEntry?: ShelfEntry | null;
  menuOpen?: boolean;
  canSelect?: boolean;
  canDrag?: boolean;
  onOpen(id: string): void;
  onToggleSelected(id: string): void;
  onToggleFavorite?(entry: ShelfEntry): void;
  onRequestMenu?(target: ShelfMenuTarget, opener: ShelfMenuOpener): void;
  onLongPress?(entry: ShelfEntry, kind: ShelfLongPress, point: { x: number; y: number; pointerId?: number }): void;
}

export const ShelfCard = memo(function ShelfCard(props: ShelfCardProps) {
  const { t } = useUiText();
  const { entry } = props;
  const creators = formatEntryCreators(entry, t);
  const series = entry.richMeta?.series;
  const tooltip = [entry.title, creators, series && formatSeriesLabel(series), entry.tags?.join(t("notice.listSep"))].filter(Boolean).join(" · ");
  const moreRef = useRef<HTMLButtonElement>(null);
  const morePressedWith = useRef("");

  const last = entry.lastReadAtMs > 0 ? entry.lastReadAtMs : entry.addedAtMs;
  const recent = Date.now() - last < 1000 * 60 * 60 * 24 * 7;
  const status = shelfReadingStatus(entry);
  const mergePreviewEntry = props.incomingEntry ?? props.draggedEntry ?? null;

  const press = useShelfPress({
    longPressKind: (pointerType) => shelfLongPressKind(props.surface, pointerType, props.selectionMode, {
      select: props.canSelect, drag: props.canDrag,
    }),
    onLongPress: (kind, point) => props.onLongPress?.(entry, kind, point),
  });

  const activate = (): void => {
    if (props.selectionMode) props.onToggleSelected(entry.id);
    else props.onOpen(entry.id);
  };

  const requestMenu = (opener: ShelfMenuOpener): void => {
    if (props.selectionMode) return;
    props.onRequestMenu?.({ kind: "book", id: entry.id, surface: props.surface === "folderModalBook" ? "folderModal" : "grid" }, opener);
  };

  return (
    <div
      className={`shelf-card${props.selected ? " selected" : ""}${entry.available === false ? " unavailable" : ""}${status === "shelved" ? " is-shelved" : ""}${props.isDragging ? " is-dragging" : ""}${props.isDropTargetBook ? " drag-over-book is-drop-target" : ""}${props.menuOpen ? " menu-open" : ""}`}
      data-shelf-target="book"
      data-book-id={entry.id}
      {...press.handlers}
      onClick={(e) => {
        if (isShelfCardActionTarget(e.target, e.currentTarget)) return;
        if (press.swallowClick(e)) return;
        activate();
      }}
      onDragStart={(e) => e.preventDefault()}
      onContextMenu={(e) => {
        if (press.swallowTouchContextMenu(e)) return;
        e.preventDefault();
        requestMenu(contextMenuOpener(e, moreRef.current ?? e.currentTarget));
      }}
      title={tooltip}
    >
      <button type="button" className="shelf-card-primary" aria-label={entry.title}
        aria-pressed={props.selectionMode ? props.selected : undefined} />
      <div className="shelf-cover-box">
        <Cover entry={entry} provider={props.provider} />

        {/* 落点提示：与文件夹同一套胶囊，另附合并后的两层封面预览 */}
        {props.isDropTargetBook && (
          <div className="shelf-drop-overlay" aria-hidden="true">
            <div className="shelf-drop-pill">
              <FolderIcon />
              <span>{t("shelf.card.dropToCreateFolder")}</span>
            </div>
            <div className="shelf-drop-mosaic">
              <div className="shelf-drop-thumb primary">
                <Cover entry={entry} provider={props.provider} />
              </div>
              {mergePreviewEntry && (
                <div className="shelf-drop-thumb incoming">
                  <Cover entry={mergePreviewEntry} provider={props.provider} />
                </div>
              )}
            </div>
          </div>
        )}

        {/* 单卡片星标按钮 */}
        {!props.selectionMode && props.onToggleFavorite && (
          <button
            className={`shelf-card-star-btn${props.isFavorite ? " active" : ""}`}
            type="button"
            title={props.isFavorite ? t("shelf.card.unfavorite") : t("shelf.card.favorite")}
            aria-label={props.isFavorite ? t("shelf.card.unfavoriteBook", { title: entry.title }) : t("shelf.card.favoriteBook", { title: entry.title })}
            aria-pressed={props.isFavorite}
            onClick={(e) => {
              e.stopPropagation();
              props.onToggleFavorite?.(entry);
            }}
          >
            <StarIcon filled={props.isFavorite} />
          </button>
        )}

        {/* 多选模式勾选框 */}
        {props.selectionMode && (
          <div className={`shelf-card-checkbox${props.selected ? " checked" : ""}`} aria-hidden="true">
            {props.selected && <CheckIcon />}
          </div>
        )}

        {/* 状态徽标（极简胶囊，不破坏封面比例） */}
        <div className="shelf-card-badges" aria-hidden="true">
          {entry.available === false ? (
            <span className="shelf-badge missing">{getRuntimeCapabilities().platform === "android" ? t("shelf.card.reimport") : t("shelf.card.sourceMissing")}</span>
          ) : !props.selectionMode ? (
            <>
              {status === "shelved" ? (
                <span className="shelf-badge shelved">{t("shelf.card.shelved")}</span>
              ) : status === "finished" ? (
                <span className="shelf-badge finished">{t("shelf.card.finished")}</span>
              ) : (
                <>
                  {entry.isNew && <span className="shelf-badge new">{t("shelf.card.new")}</span>}
                  {recent && status === "reading" && !entry.isNew && (
                    <span className="shelf-badge reading">{t("shelf.card.reading")}</span>
                  )}
                </>
              )}
            </>
          ) : null}
        </div>

        {/* 贴合封面底边的纤细微光进度条 */}
        {entry.progressPct > 0 && (
          <div className="shelf-card-progress-bar" title={t("shelf.card.progress", { percent: entry.progressPct })}>
            <div
              className="shelf-card-progress-fill"
              style={{ transform: `scaleX(${Math.min(1, Math.max(0, entry.progressPct / 100))})` }}
            />
          </div>
        )}

        {/* 三点按钮只请求书架唯一的操作菜单；按钮自身的按压不进入卡片手势。 */}
        {!props.selectionMode && props.onRequestMenu && (
          <div className="shelf-card-actions-wrap">
            <button
              ref={moreRef}
              className={`shelf-card-more-btn${props.menuOpen ? " active" : ""}`}
              type="button"
              title={t("shelf.card.more.tip")}
              aria-label={t("shelf.card.more", { title: entry.title })}
              aria-haspopup="menu"
              aria-expanded={props.menuOpen === true}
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

      {/* 底部标题与元数据 */}
      <div className="shelf-card-info">
        <div className="shelf-card-title">{entry.title}</div>
        <div className="shelf-card-meta">
          <span className="shelf-card-creator" title={creators || t("shelf.unknownAuthor")}>
            <CreatorLabels entry={entry} text={creators || t("shelf.unknownAuthor")} />
          </span>
          <span className="shelf-card-subline">
            {status === "shelved" ? (
              <span className="shelf-read-stat shelved">
                {entry.progressPct > 0
                  ? t("shelf.card.shelvedProgress", { progress: shelfProgressLabel(entry) })
                  : t("shelf.card.shelvedStatus")}
              </span>
            ) : status === "finished" && entry.progressPct < 100 ? (
              <span className="shelf-read-stat finished">{t("shelf.card.finished")}</span>
            ) : status !== "unread" ? (
              <span className="shelf-read-stat">{shelfProgressLabel(entry, t("shelf.card.readSuffix"))}</span>
            ) : (
              <span className="shelf-read-stat unread">{t("shelf.card.unread")}</span>
            )}
            {typeof entry.review?.rating === "number" && (
              <>
                <span className="shelf-dot" aria-hidden="true">·</span>
                <span className="shelf-rating-badge" aria-label={t("bookReview.score.outOf", { score: entry.review.rating })}>
                  {t("bookReview.score.badge", { score: entry.review.rating })}
                </span>
              </>
            )}
            <span className="shelf-dot" aria-hidden="true">·</span>
            <span className="shelf-time">{formatShelfTime(last) || t("shelf.time.justNow")}</span>
          </span>
        </div>
      </div>
    </div>
  );
});

/* =========================================================================
 * 文件夹卡片组件（叠层外形 + 固定四格封面、弹层菜单、触控安全区）
 * ========================================================================= */

export interface ShelfFolderCardProps {
  id: string;
  name: string;
  books: ShelfEntry[];
  /** Effective direct child folders; 0 keeps the flat "N books" line. */
  childCount?: number;
  provider: ThumbnailProvider;
  selectionMode: boolean;
  /** Batch selection: derived from the selected books (see shelfFolderSelection). */
  selectionState?: FolderSelectionState;
  onToggleSelected?(id: string): void;
  isDropTarget?: boolean;
  menuOpen?: boolean;
  onOpen(id: string, element?: HTMLElement | null): void;
  onRequestMenu?(target: ShelfMenuTarget, opener: ShelfMenuOpener): void;
}

export function ShelfCoverMosaic({ books, provider, children }: Pick<ShelfFolderCardProps, "books" | "provider"> & { children?: React.ReactNode }) {
  return <>
    <span className="shelf-folder-sheet shelf-folder-sheet-back" aria-hidden="true" />
    <span className="shelf-folder-sheet" aria-hidden="true" />
    <div className="shelf-folder-face">
      <div className="shelf-folder-mosaic">
        {[0, 1, 2, 3].map(slot => {
          const book = books[slot];
          return <div key={book?.id ?? `empty-${slot}`} className={`shelf-folder-mosaic-cell${book ? "" : " is-empty"}`}>
            {book && <Cover entry={book} provider={provider} />}
          </div>;
        })}
      </div>
      {children}
    </div>
  </>;
}

export const ShelfFolderCard = memo(function ShelfFolderCard(props: ShelfFolderCardProps) {
  const { t, tn } = useUiText();
  const cardRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const morePressedWith = useRef("");

  const requestMenu = (opener: ShelfMenuOpener): void => {
    if (props.selectionMode) return;
    props.onRequestMenu?.({ kind: "folder", id: props.id }, opener);
  };

  const press = useShelfPress({
    longPressKind: (pointerType) => shelfLongPressKind("folder", pointerType, props.selectionMode, { menu: Boolean(props.onRequestMenu) }),
    onLongPress: (kind) => {
      if (kind === "menu") requestMenu({ trigger: moreRef.current ?? cardRef.current, pointerType: "touch", keyboard: false, toggle: false });
    },
  });

  const selectable = props.selectionState !== undefined && props.selectionState !== "empty";
  const selectLabel = props.books.length === 0
    ? t("shelfFolder.selectEmpty", { name: props.name })
    : t("shelfFolder.select", { name: props.name });
  const handleCardClick = (): void => {
    if (!props.selectionMode) props.onOpen(props.id, cardRef.current);
    else if (selectable) props.onToggleSelected?.(props.id);
  };

  const checked = props.selectionState === "all";
  const mixed = props.selectionState === "mixed";

  return (
    <div
      ref={cardRef}
      className={`shelf-card shelf-folder-card${props.isDropTarget ? " is-drop-target" : ""}${props.menuOpen ? " menu-open" : ""}${props.selectionMode && checked ? " selected" : ""}`}
      data-shelf-target="folder"
      data-folder-id={props.id}
      {...press.handlers}
      onClick={(e) => {
        if (isShelfCardActionTarget(e.target, e.currentTarget)) return;
        if (press.swallowClick(e)) return;
        if (!props.selectionMode) e.currentTarget.querySelector<HTMLButtonElement>(".shelf-card-primary")?.focus({ preventScroll: true });
        handleCardClick();
      }}
      onDragStart={(e) => e.preventDefault()}
      onContextMenu={(e) => {
        if (press.swallowTouchContextMenu(e)) return;
        e.preventDefault();
        requestMenu(contextMenuOpener(e, moreRef.current ?? e.currentTarget));
      }}
      title={props.selectionMode
        ? (selectable ? selectLabel : t("shelfFolder.select.empty"))
        : tn("shelfFolder.card.tip", props.books.length, { name: props.name, count: props.books.length })}
    >
      <button type="button" className="shelf-card-primary"
        role={props.selectionMode ? "checkbox" : undefined}
        aria-checked={props.selectionMode ? (mixed ? "mixed" : checked) : undefined}
        aria-disabled={props.selectionMode && !selectable ? true : undefined}
        aria-label={props.selectionMode ? selectLabel : props.name} />
      <div className="shelf-cover-box shelf-folder-cover-box">
        {props.selectionMode && (
          <div className={`shelf-card-checkbox${checked ? " checked" : ""}${mixed ? " mixed" : ""}${selectable ? "" : " disabled"}`} aria-hidden="true">
            {checked && <CheckIcon />}
            {mixed && <span className="shelf-card-checkbox-dash" />}
          </div>
        )}
        <ShelfCoverMosaic books={props.books} provider={props.provider}>
          {props.isDropTarget && (
            <div className="shelf-drop-overlay" aria-hidden="true">
              <div className="shelf-drop-pill">
                <PlusIcon />
                <span>{t("shelfFolder.card.drop")}</span>
              </div>
            </div>
          )}
        </ShelfCoverMosaic>

        {!props.selectionMode && props.onRequestMenu && (
          <div className="shelf-card-actions-wrap">
            <button
              ref={moreRef}
              className={`shelf-card-more-btn${props.menuOpen ? " active" : ""}`}
              type="button"
              title={t("shelfFolder.options.tip")}
              aria-label={t("shelfFolder.options", { name: props.name })}
              aria-haspopup="menu"
              aria-expanded={props.menuOpen === true}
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

      <div className="shelf-card-info">
        <div className="shelf-card-title">
          <FolderIcon />
          <span className="shelf-folder-card-title-text">{props.name}</span>
        </div>
        <div className="shelf-card-meta">
          <span className="shelf-card-creator">
            {tn("shelfFolder.bookCount", props.books.length, { count: props.books.length })}
          </span>
          <span className="shelf-card-subline">
            {(props.childCount ?? 0) > 0
              ? tn("shelfFolder.card.subfolders", props.childCount ?? 0, { count: props.childCount ?? 0 })
              : "\u00a0"}
          </span>
        </div>
      </div>
    </div>
  );
});
