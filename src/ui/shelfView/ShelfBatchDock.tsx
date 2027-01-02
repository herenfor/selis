import { useRef } from "react";
import { getRuntimeCapabilities } from "../../platform/runtimeCapabilities";
import { useBatchDockFit } from "../batchDockFit";
import { requestCloudBookUpload } from "../cloudSync/cloudBookUploadStore";
import { useUiText } from "../localization/UiLanguageProvider";
import type { ShelfEntry } from "../shelf";
import { CloseIcon, CloudUploadIcon, ExportIcon, FolderIcon, LanTransferIcon, ReadingStatusIcon, ShelfIcon, StarIcon, TagIcon, TrashIcon } from "./icons";
import type { ShowDialog } from "./ShelfOverlays";
import type { ShelfViewProps } from "./types";
import type { ShelfSelection } from "./useShelfSelection";

interface DockProps {
  shelf: Pick<ShelfViewProps, "entries" | "busy" | "touchUi" | "compact" | "importActive" | "saveFileActive" |
    "lanTransferActive" | "onOpenLanTransfer" | "cloudUpload" | "onExportBooks" | "onExportArchive" |
    "onUpdateBookTags" | "onUpdateBookReadingStatus">;
  selection: ShelfSelection;
  showDialog: ShowDialog;
  cloudTransferRunning: boolean;
  applyFavorite(entries: ShelfEntry[], value: boolean): Promise<boolean>;
  addToShelf?(hashes: string[]): void;
}

export function ShelfBatchDock({ shelf, selection, showDialog, cloudTransferRunning, applyFavorite, addToShelf }: DockProps) {
  const { t } = useUiText();
  const { selectedIds, selectedEmptyFolderIds, dockClosing, selectionSummaryText, exitSelection, batchDissolvingFolders } = selection;
  const { onExportBooks, onExportArchive, onUpdateBookTags, onUpdateBookReadingStatus, cloudUpload, lanTransferActive } = shelf;
  const send = getRuntimeCapabilities().supportsLanTransfer && shelf.onOpenLanTransfer;
  const count = selectedIds.size + selectedEmptyFolderIds.size;
  const transientBusy = Boolean(shelf.busy);
  const disabled = !selectedIds.size || batchDissolvingFolders;
  const exportDisabled = disabled || shelf.saveFileActive || lanTransferActive;
  const dock = useRef<HTMLDivElement>(null);
  const fitKey = [t("shelfMain.dock.hint"), count, selectedIds.size > 0, selectedEmptyFolderIds.size > 0,
    ...[onExportArchive, onExportBooks, send, cloudUpload, onUpdateBookTags, onUpdateBookReadingStatus, addToShelf].map(Boolean)].join("|");
  useBatchDockFit(dock, !shelf.compact && !shelf.touchUi, fitKey);

  // Resolve only on click, in library order, not on every selection change.
  const targets = () => shelf.entries.filter(e => selectedIds.has(e.id));
  const hashes = () => targets().map(e => e.contentHash ?? e.id);
  async function favorite(value: boolean) {
    if (transientBusy) return;
    if (await applyFavorite(targets(), value)) exitSelection();
  }
  return <div ref={dock} className={`shelf-floating-batch-dock${dockClosing ? " is-closing" : ""}${transientBusy ? " is-busy" : ""}`} role="toolbar" aria-label={t("shelfMain.dock")}>
    <div className="shelf-floating-batch-info">
      <span className="shelf-floating-batch-badge">{count}</span>
      <span>{count ? selectionSummaryText : t("shelfMain.dock.hint")}</span>
    </div>
    <div className="shelf-floating-batch-actions">
      <button className="shelf-batch-action-btn" type="button" disabled={disabled} onClick={() => void favorite(true)} title={t("shelfMain.dock.favorite.tip")}>
        <StarIcon filled /><span>{t("shelfMain.dock.favorite")}</span>
      </button>
      <button className="shelf-batch-action-btn" type="button" disabled={disabled} onClick={() => void favorite(false)} title={t("shelfMain.dock.unfavorite")}>
        <StarIcon /><span>{t("shelfMain.dock.unfavorite")}</span>
      </button>
      <button className="shelf-batch-action-btn" type="button" disabled={disabled} title={t("shelfMain.dock.move")}
        onClick={() => { if (!transientBusy) showDialog({ kind: "move", ids: targets().map(e => e.id) }); }}>
        <FolderIcon /><span>{t("shelfMain.dock.move")}</span>
      </button>
      {onUpdateBookTags && <button className="shelf-batch-action-btn" type="button" disabled={disabled} title={t("shelf.tags.manage")}
        onClick={() => { if (!transientBusy) showDialog({ kind: "tags", ids: [...selectedIds] }); }}>
        <TagIcon /><span>{t("shelfMenu.filter.tag")}</span>
      </button>}
      {onUpdateBookReadingStatus && <button className="shelf-batch-action-btn" type="button" disabled={disabled} title={t("shelfMain.dock.status.tip")}
        onClick={() => { if (!transientBusy) showDialog({ kind: "status", ids: [...selectedIds] }); }}>
        <ReadingStatusIcon /><span>{t("shelfMain.dock.status")}</span>
      </button>}
      {addToShelf && <button className="shelf-batch-action-btn" type="button" disabled={disabled} title={t("shelfMain.dock.shelf.tip")}
        onClick={() => { if (!transientBusy) addToShelf(hashes()); }}><ShelfIcon /><span>{t("shelfMain.dock.shelf")}</span></button>}
      {(onExportArchive || onExportBooks || cloudUpload || send) && <span className="shelf-batch-divider" aria-hidden="true" />}
      {onExportArchive && <button className="shelf-batch-action-btn" type="button" disabled={exportDisabled}
        onClick={() => { if (!transientBusy) onExportArchive(targets()); }} title={t("shelfMain.dock.export.tip")}>
        <ExportIcon /><span>{t("shelfMain.dock.export")}</span>
      </button>}
      {onExportBooks && <button className="shelf-batch-action-btn" type="button" disabled={exportDisabled}
        onClick={() => { if (!transientBusy) onExportBooks(targets()); }} title={t("bookExport.action.tip")}>
        <ExportIcon /><span>{t("bookExport.action")}</span>
      </button>}
      {send && <button className="shelf-batch-action-btn" type="button" title={t("shelfMain.dock.send.tip")}
        disabled={!lanTransferActive && (disabled || shelf.importActive || shelf.saveFileActive)} onClick={() => { if (!transientBusy) send(targets()); }}>
        <LanTransferIcon /><span>{t("shelfMain.dock.send")}</span>
      </button>}
      {cloudUpload && <button className="shelf-batch-action-btn" type="button" disabled={disabled || cloudTransferRunning}
        onClick={() => { if (!transientBusy) requestCloudBookUpload(hashes()); }} title={t("cloudSync.upload.dock.tip")}>
        <CloudUploadIcon /><span>{t("cloudSync.upload.dock")}</span>
      </button>}
      <span className="shelf-batch-divider" aria-hidden="true" />
      <button className="shelf-batch-action-btn danger" type="button" disabled={!count || batchDissolvingFolders || shelf.importActive || cloudTransferRunning}
        onClick={() => { if (!transientBusy) showDialog({ kind: "delete", ids: targets().map(e => e.id), folderIds: [...selectedEmptyFolderIds] }); }}
        title={selectedEmptyFolderIds.size ? selectedIds.size ? t("shelfMain.dock.deleteMixed.tip")
          : t("shelfMain.dock.deleteEmptyFolders.tip") : t("shelfMain.dock.delete.tip")}>
        <TrashIcon /><span>{t("shelfMain.dock.delete")}</span>
      </button>
      <button className="shelf-batch-action-btn cancel" type="button" onClick={() => { if (!transientBusy) exitSelection(); }} title={t("shelfMain.dock.exit.tip")}>
        <CloseIcon /><span>{t("shelfMain.dock.exit")}</span>
      </button>
    </div>
  </div>;
}
