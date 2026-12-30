import { useCallback, useEffect, useMemo } from "react";
import type { BookReviewValue } from "../../core/bookReview/types";
import { BookReviewDialog } from "../../features/book-review/BookReviewDialog";
import { ReviewShareOverlay } from "../../features/book-review/ReviewShareOverlay";
import { requestCloudBookDownload } from "../cloudSync/cloudBookDownloadStore";
import { effectiveFolderId, generateFolderId, organizationForCustomShelf, type ShelfScope } from "../libraryOrganization";
import { shelfFolderIndex } from "../shelfFolderTree";
import { useUiText } from "../localization/UiLanguageProvider";
import { useMenuClose } from "../menuMotion";
import { totalReadingSecondsForBook } from "../readingLetter/readingLogStore";
import type { ShelfEntry } from "../shelf";
import { ShelfFolderAddBooksDialog } from "../ShelfFolderAddBooksDialog";
import { collectSubtreeFolderIdsBottomUp } from "../shelfFolderSelection";
import type { ThumbnailProvider } from "../thumbnail";
import { useDismissLayer } from "../useDismissLayer";
import { CustomShelfDialog } from "./CustomShelfDialog";
import { ShelfCreateFolderDialog, ShelfDeleteDialog, ShelfDissolveDialog, ShelfMoveDialog, ShelfRenameDialog } from "./dialogs";
import { ShelfBookInfoDialog } from "./ShelfBookInfoDialog";
import { ShelfReadingStatusDialog } from "./ShelfReadingStatusDialog";
import { ShelfTagsDialog } from "./ShelfTagsDialog";
import type { CustomShelves, ShelfViewProps } from "./types";
import type { ShelfData } from "./useShelfDataProjection";
import type { ShelfSelection } from "./useShelfSelection";

// Resolve ids against live data: a sync may remove a book or folder while a dialog is open.
export type ShelfDialog =
  | { kind: "create"; parentId: string | null; mergeIds?: string[]; shelfId?: string | null }
  | { kind: "rename" | "dissolve" | "moveFolder" | "addBooks"; folderId: string }
  | { kind: "info" | "missing" | "review"; id: string }
  | { kind: "reviewShare"; id: string; review: BookReviewValue }
  | { kind: "tags" | "status" | "move"; ids: string[] }
  | { kind: "delete"; ids: string[]; folderIds?: string[] };

export type ShowDialog = (dialog: ShelfDialog) => void;

function sharedFolder(books: ShelfEntry[], organization: ShelfData["organization"]): string | null | undefined {
  if (!books.length) return undefined;
  const folder = (entry: ShelfEntry) => effectiveFolderId(organization, entry.contentHash ?? entry.id);
  const first = folder(books[0]);
  return books.every(entry => folder(entry) === first) ? first : undefined;
}

interface OverlayProps {
  shelf: Pick<ShelfViewProps, "busy" | "importActive" | "compact" | "entries" | "libraryServices" | "readingLog" |
    "onRefreshBookMetadata" | "onUpdateBookTags" | "onWriteBookReview" | "onNotice" | "onUpdateBookReadingStatus" |
    "onOpen" | "onApplyOrganization" | "onDelete" | "onDeleteMany">;
  data: ShelfData;
  custom: CustomShelves;
  selection: ShelfSelection;
  dialog: ShelfDialog | null;
  setDialog(dialog: ShelfDialog | null): void;
  setScope(scope: ShelfScope): void;
  provider: ThumbnailProvider;
}

export function ShelfOverlays({ shelf, data, custom, selection, dialog, setDialog, setScope, provider }: OverlayProps) {
  const { t } = useUiText();
  const { entriesById, folderIndex, folderSubtreeBooksMap, activeFolders, organization, effectiveOrganization, currentFolder } = data;
  const { busy, onApplyOrganization, onRefreshBookMetadata } = shelf;
  const { customShelfDialog, setCustomShelfDialog, activeCustomShelf, activeCustomShelfId } = custom;
  const { selectionMode, exitSelection, batchDissolvingFolders, setBatchDissolvingFolders } = selection;
  const targetShelfId = dialog?.kind === "create" && dialog.shelfId !== undefined
    ? dialog.shelfId
    : activeCustomShelfId ?? null;
  const createFolderIndex = useMemo(() => {
    if (targetShelfId === (activeCustomShelfId ?? null)) return folderIndex;
    const org = targetShelfId ? organizationForCustomShelf(organization, targetShelfId) : organization;
    return shelfFolderIndex(org);
  }, [targetShelfId, activeCustomShelfId, folderIndex, organization]);
  const close = useCallback(() => setDialog(null), [setDialog]);
  const folder = dialog && "folderId" in dialog ? folderIndex.byId.get(dialog.folderId) : undefined;
  const entry = dialog && "id" in dialog ? entriesById.get(dialog.id) : undefined;
  const books = useMemo(() => {
    if (!dialog) return [];
    const ids = "ids" in dialog ? dialog.ids : dialog.kind === "create" ? dialog.mergeIds : undefined;
    return ids?.flatMap(id => entriesById.get(id) ?? []) ?? [];
  }, [dialog, entriesById]);
  const emptyFolders = useMemo(() => dialog?.kind === "delete" ? dialog.folderIds?.flatMap(id => {
    const node = folderIndex.byId.get(id);
    return node && !folderSubtreeBooksMap.get(id)?.length ? [node] : [];
  }) ?? [] : [], [dialog, folderIndex, folderSubtreeBooksMap]);
  const gone = dialog && ("folderId" in dialog ? !folder : "id" in dialog ? !entry
    : dialog.kind === "create" ? Boolean(dialog.mergeIds && books.length < dialog.mergeIds.length)
      : !books.length && !emptyFolders.length);
  useEffect(() => { if (gone) close(); }, [gone, close]);
  const deleting = dialog?.kind === "delete" && !gone;
  const { isClosing, requestClose } = useMenuClose(close, deleting);
  useDismissLayer(deleting, requestClose);
  useDismissLayer(dialog?.kind === "missing", close);

  async function createFolder(name: string, parentId: string | null, shelfIdOverride?: string | null) {
    const folderId = generateFolderId();
    const resolvedShelfId = shelfIdOverride !== undefined ? shelfIdOverride : activeCustomShelfId;
    await onApplyOrganization?.({
      type: "createFolder",
      ...(resolvedShelfId ? { shelfId: resolvedShelfId } : {}),
      folderId,
      name,
      parentId,
    });
    return folderId;
  }
  const moving = dialog?.kind === "move" || dialog?.kind === "moveFolder";
  const destinations = useMemo(() => moving ? activeFolders.map(f => ({
    ...f, count: folderSubtreeBooksMap.get(f.id)?.length ?? 0,
  })) : [], [moving, activeFolders, folderSubtreeBooksMap]);
  const siblingNames = (parentId: string | null, index = folderIndex) => (index.childrenByParent.get(parentId) ?? []).map(f => f.name);
  const shelfIdPatch = activeCustomShelfId ? { shelfId: activeCustomShelfId } : {};
  const addBooksEntries = custom.customShelfBooks ?? shelf.entries;

  async function confirmDelete(deleteSourceFiles: boolean) {
    const ids = books.map(b => b.id);
    const folderIds = collectSubtreeFolderIdsBottomUp(emptyFolders.map(f => f.id), folderIndex.childrenByParent);
    close();
    if (ids.length > 1) await shelf.onDeleteMany(ids, deleteSourceFiles);
    else if (ids.length === 1) await shelf.onDelete(ids[0], deleteSourceFiles);
    if (folderIds.length && onApplyOrganization) {
      setBatchDissolvingFolders(true);
      try {
        for (const folderId of folderIds) await onApplyOrganization({ type: "deleteFolder", ...shelfIdPatch, folderId });
      } catch {
        return; // App reports the failure. Leave the selection available for retry.
      } finally {
        setBatchDissolvingFolders(false);
      }
    }
    if (selectionMode) exitSelection();
  }

  return <>
    {dialog?.kind === "create" && !gone && <ShelfCreateFolderDialog
      existingNames={siblingNames(dialog.parentId, createFolderIndex)} busy={busy}
      subtitle={books.length >= 2 ? t("shelfMain.merge", { first: books[0].title, second: books[1].title }) : undefined}
      onCancel={close}
      onCreate={async name => {
        const folderId = await createFolder(name, dialog.parentId, targetShelfId);
        if (books.length) {
          await onApplyOrganization?.({
            type: "moveBooks",
            ...(targetShelfId ? { shelfId: targetShelfId } : {}),
            folderId,
            contentHashes: books.map(b => b.contentHash ?? b.id),
          });
        }
        close();
      }}
    />}
    {dialog?.kind === "rename" && folder && <ShelfRenameDialog
      folderId={folder.id} currentName={folder.name} existingNames={siblingNames(folder.parentId)} busy={busy}
      onCancel={close} onRename={async (folderId, name) => {
        await onApplyOrganization?.({ type: "renameFolder", ...shelfIdPatch, folderId, name });
        close();
      }}
    />}
    {dialog?.kind === "dissolve" && folder && <ShelfDissolveDialog
      folderId={folder.id} folderName={folder.name} busy={busy} onCancel={close}
      onDissolve={async folderId => {
        await onApplyOrganization?.({ type: "deleteFolder", ...shelfIdPatch, folderId });
        close();
        if (currentFolder?.id === folderId) setScope({ type: "root" });
      }}
    />}
    {dialog?.kind === "info" && entry && <ShelfBookInfoDialog entry={entry} provider={provider} onClose={close}
      readingSeconds={shelf.libraryServices !== false && shelf.readingLog ? totalReadingSecondsForBook(shelf.readingLog, entry) : undefined}
      hideLocation={shelf.libraryServices === false}
      onRefreshMetadata={onRefreshBookMetadata && (hash => onRefreshBookMetadata([hash]))}
      onManageTags={shelf.onUpdateBookTags && (() => setDialog({ kind: "tags", ids: [entry.id] }))}
      onEditReview={shelf.onWriteBookReview && (() => setDialog({ kind: "review", id: entry.id }))}
      onShareReviewCard={entry.review ? () => setDialog({ kind: "reviewShare", id: entry.id, review: entry.review! }) : undefined} />}
    {dialog?.kind === "review" && entry && shelf.onWriteBookReview && <BookReviewDialog
      open
      entry={entry}
      onSave={nextReview => shelf.onWriteBookReview!(entry.id, nextReview)}
      onShareCard={draft => setDialog({ kind: "reviewShare", id: entry.id, review: draft })}
      onClose={close}
    />}
    {dialog?.kind === "reviewShare" && entry && <ReviewShareOverlay
      entry={entry}
      review={dialog.review}
      provider={provider}
      readingSeconds={shelf.libraryServices !== false && shelf.readingLog ? totalReadingSecondsForBook(shelf.readingLog, entry) : undefined}
      onNotice={(text, kind) => shelf.onNotice?.(text, kind)}
      onClose={close}
    />}
    {dialog?.kind === "tags" && !gone && shelf.onUpdateBookTags && <ShelfTagsDialog entries={books} library={shelf.entries}
      onUpdate={shelf.onUpdateBookTags} onClose={close} />}
    {dialog?.kind === "status" && !gone && shelf.onUpdateBookReadingStatus && <ShelfReadingStatusDialog entries={books}
      presentation={shelf.compact ? "sheet" : "dialog"} onUpdate={shelf.onUpdateBookReadingStatus} onClose={close} />}
    {customShelfDialog && <CustomShelfDialog
      shelves={custom.customShelves} mode={customShelfDialog.mode}
      shelfId={customShelfDialog.mode === "edit" ? customShelfDialog.shelfId : undefined}
      initialKind={customShelfDialog.mode === "create" ? customShelfDialog.initialKind : undefined}
      initialBooks={customShelfDialog.mode === "add" ? customShelfDialog.bookHashes : undefined}
      library={shelf.entries} organization={organization} onSave={custom.saveCustomShelf}
      onAdd={custom.addBooksToCustomShelves} onDelete={custom.removeCustomShelf} onClose={() => setCustomShelfDialog(null)}
    />}
    {moving && !gone && <ShelfMoveDialog
      kind={folder ? "folder" : "book"} folder={folder} targets={folder ? undefined : books}
      organization={effectiveOrganization}
      rootLabel={activeCustomShelf?.name}
      currentFolderId={folder ? folder.parentId : sharedFolder(books, effectiveOrganization)}
      folders={destinations} busy={busy} onCancel={close} onCreateFolder={(name, parentId) => createFolder(name, parentId, activeCustomShelfId)}
      onMove={async id => {
        if (folder) await onApplyOrganization?.({ type: "moveFolder", ...shelfIdPatch, folderId: folder.id, parentId: id });
        else await onApplyOrganization?.({ type: "moveBooks", ...shelfIdPatch, folderId: id, contentHashes: books.map(e => e.contentHash ?? e.id) });
        close();
        if (!folder && selectionMode) exitSelection();
      }}
    />}
    {dialog?.kind === "addBooks" && folder && <ShelfFolderAddBooksDialog
      folder={folder} entries={addBooksEntries} organization={effectiveOrganization} busy={busy} onCancel={close}
      onAdd={async contentHashes => {
        await onApplyOrganization?.({ type: "moveBooks", ...shelfIdPatch, contentHashes, folderId: folder.id });
        close();
      }}
    />}
    {dialog?.kind === "missing" && entry && (
      <div className="shelf-confirm-backdrop" role="presentation" onClick={e => { if (e.target === e.currentTarget) close(); }}>
        <div className="shelf-confirm" role="dialog" aria-modal="true" aria-label={t("cloudSync.download.missingDialog.title")}>
          <h3 className="shelf-confirm-title">{t("cloudSync.download.missingDialog.title")}</h3>
          <p className="shelf-confirm-body">{t("cloudSync.download.missingDialog.body", { title: entry.title || entry.fileName })}</p>
          <div className="shelf-confirm-choices">
            <button type="button" className="ui-btn is-primary" onClick={() => {
              close();
              requestCloudBookDownload([entry.contentHash ?? entry.id]);
            }}>{t("cloudSync.download.restoreAction")}</button>
            <button type="button" className="ui-btn" onClick={() => {
              close();
              shelf.onOpen(entry.id);
            }}>{t("cloudSync.download.missingDialog.relocate")}</button>
          </div>
          <button type="button" className="ui-btn shelf-confirm-dismiss" onClick={close}>{t("cloudSync.upload.cancel")}</button>
        </div>
      </div>
    )}
    {deleting && <ShelfDeleteDialog key={books.map(b => b.id).join(",")} books={books} folders={emptyFolders}
      privateShelf={shelf.libraryServices === false} busy={Boolean(busy || shelf.importActive || batchDissolvingFolders)}
      closing={isClosing} onCancel={requestClose} onConfirm={confirmDelete} />}
  </>;
}
