/**
 * 书架拖拽遮罩、顶部文件夹落点条与 Tier-0 跟手浮层（P1-05）。
 *
 * - `.shelf-drop-backdrop` 在拖拽期间常驻，仅通过 `.is-active` 切换纯合成 `opacity`（移除 `backdrop-filter: blur(3px)`）；
 * - `.shelf-drag-ghost` 通过 `ghostRef` 由 `useShelfDragController` 直写 `translate3d`，悬停落点时通过 `.is-over-target` 淡隐，不反复销毁 DOM。
 */

import { memo, type RefObject } from "react";
import type { ShelfEntry } from "../../ui/shelf";
import type { ThumbnailProvider } from "../../ui/thumbnail";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import { BookLogoIcon, FolderIcon } from "../../ui/shelfView/icons";
import { Cover } from "./shelfCards";
import type { ShelfDropTarget } from "./shelfDragController";

type DragFolder = { id: string; name: string };

export interface ShelfDragOverlayProps {
  draggedEntry: ShelfEntry | null;
  dropTarget: ShelfDropTarget;
  ghostRef: RefObject<HTMLDivElement>;
  currentFolderId: string | null;
  parentFolder: DragFolder | null;
  thumbnailProvider: ThumbnailProvider;
}

export const ShelfDragOverlay = memo(function ShelfDragOverlay({
  draggedEntry,
  dropTarget,
  ghostRef,
  currentFolderId,
  parentFolder,
  thumbnailProvider,
}: ShelfDragOverlayProps) {
  const { t } = useUiText();
  if (!draggedEntry) return null;

  const inFolder = currentFolderId !== null;

  return (
    <>
      {/* 拖拽悬停到任一落点时的轻量纯合成压暗层（无 backdrop-filter，拖拽期间常驻切 opacity） */}
      <div
        className={`shelf-drop-backdrop${dropTarget ? " is-active" : ""}`}
        aria-hidden="true"
      />

      {/* 仅在文件夹内拖书时显示顶部移出落点条（固定 1–2 项：书架根目录 + 可选直接上级文件夹）。 */}
      {inFolder && (
        <div
          className="shelf-drag-folder-strip is-drag-out"
          role="list"
          aria-label={t("shelfMain.drag.outStrip")}
        >
          <span className="shelf-drag-folder-strip-label">{t("shelfMain.drag.outLabel")}</span>
          <div className="shelf-drag-folder-strip-items">
            <div
              role="listitem"
              className={`shelf-drag-folder-chip${dropTarget?.type === "root" ? " is-over" : ""}`}
              data-shelf-target="root"
            >
              <BookLogoIcon />
              <span>{t("shelfMain.drag.root")}</span>
            </div>
            {parentFolder && (
              <div
                role="listitem"
                className={`shelf-drag-folder-chip${dropTarget?.type === "folder" && dropTarget.id === parentFolder.id ? " is-over" : ""}`}
                data-shelf-target="folder"
                data-folder-id={parentFolder.id}
              >
                <FolderIcon />
                <span>{parentFolder.name}</span>
              </div>
            )}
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
