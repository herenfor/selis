/**
 * 书架拖拽遮罩、触屏顶部文件夹落点条与 Tier-0 跟手浮层（P1-05）。
 *
 * - `.shelf-drop-backdrop` 在拖拽期间常驻，仅通过 `.is-active` 切换纯合成 `opacity`（移除 `backdrop-filter: blur(3px)`）；
 * - `.shelf-drag-ghost` 通过 `ghostRef` 由 `useShelfDragController` 直写 `translate3d`，悬停落点时通过 `.is-over-target` 淡隐，不反复销毁 DOM。
 */

import { memo, type RefObject } from "react";
import type { ShelfEntry } from "../../ui/shelf";
import type { ThumbnailProvider } from "../../ui/thumbnail";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import { FolderIcon } from "../../ui/shelfView/icons";
import { Cover } from "./shelfCards";
import type { ShelfDropTarget } from "./shelfDragController";

export interface ShelfDragOverlayProps {
  draggedEntry: ShelfEntry | null;
  dropTarget: ShelfDropTarget;
  ghostRef: RefObject<HTMLDivElement>;
  coarsePointer: boolean;
  showFolderStrip: boolean;
  activeFolders: ReadonlyArray<{ id: string; name: string }>;
  thumbnailProvider: ThumbnailProvider;
}

export const ShelfDragOverlay = memo(function ShelfDragOverlay({
  draggedEntry,
  dropTarget,
  ghostRef,
  coarsePointer,
  showFolderStrip,
  activeFolders,
  thumbnailProvider,
}: ShelfDragOverlayProps) {
  const { t } = useUiText();
  if (!draggedEntry) return null;

  return (
    <>
      {/* 拖拽悬停到任一落点时的轻量纯合成压暗层（无 backdrop-filter，拖拽期间常驻切 opacity） */}
      <div
        className={`shelf-drop-backdrop${dropTarget ? " is-active" : ""}`}
        aria-hidden="true"
      />

      {/* 触摸拖书时顶部浮出文件夹落点条 */}
      {coarsePointer && showFolderStrip && activeFolders.length > 0 && (
        <div className="shelf-drag-folder-strip" role="list" aria-label={t("shelfMain.drag.strip")}>
          <span className="shelf-drag-folder-strip-label">{t("shelfMain.drag.stripLabel")}</span>
          <div className="shelf-drag-folder-strip-items">
            {activeFolders.map((folder) => (
              <div
                key={folder.id}
                role="listitem"
                className={`shelf-drag-folder-chip${dropTarget?.type === "folder" && dropTarget.id === folder.id ? " is-over" : ""}`}
                data-shelf-target="folder"
                data-folder-id={folder.id}
              >
                <FolderIcon />
                <span>{folder.name}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tier-0 跟手微缩封面浮层：位置完全由 ref + translate3d() 驱动 */}
      <div
        ref={ghostRef}
        className={`shelf-drag-ghost${dropTarget ? " is-over-target" : ""}`}
        aria-hidden="true"
      >
        <div className="shelf-drag-ghost-cover">
          <Cover entry={draggedEntry} provider={thumbnailProvider} />
        </div>
        <div className="shelf-drag-ghost-badge">
          {draggedEntry.title}
        </div>
      </div>
    </>
  );
});
