import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { requestCloudBookDownload } from "../cloudSync/cloudBookDownloadStore";
import { requestCloudBookUpload } from "../cloudSync/cloudBookUploadStore";
import { effectiveFolderId, isFavorite } from "../libraryOrganization";
import { uiText, useUiText } from "../localization/UiLanguageProvider";
import { menuCloseMs } from "../menuMotion";
import { formatEntryCreators, type ShelfEntry } from "../shelf";
import { ShelfActionMenu } from "../ShelfActionMenu";
import { groupShelfActions, shelfBookActions, shelfFolderActions, shelfMenuPresentation, type ShelfAction, type ShelfActionId } from "../shelfActions";
import { getShelfMenuPortalHost } from "../shelfMenuPlacement";
import type { ThumbnailProvider } from "../thumbnail";
import { Cover } from "./cards";
import { FolderIcon, shelfActionIcon } from "./icons";
import { sameShelfMenuTarget, type ShelfMenuOpener, type ShelfMenuSession, type ShelfMenuTarget } from "./menuTarget";
import type { ShowDialog } from "./ShelfOverlays";
import type { CustomShelves, ShelfViewProps } from "./types";
import type { ShelfData } from "./useShelfDataProjection";

interface MenuOptions {
  shelf: Pick<ShelfViewProps, "busy" | "importActive" | "saveFileActive" | "lanTransferActive" | "cloudUpload" |
    "onApplyOrganization" | "onExportBooks" | "onRevealSource" | "onUpdateBookTags" | "onWriteBookReview" | "onUpdateBookReadingStatus" | "shelfMove" | "readerTabs">;
  data: Pick<ShelfData, "organization" | "effectiveOrganization" | "entriesById" | "folderIndex" | "folderSubtreeBooksMap" | "canOrganize">;
  custom: Pick<CustomShelves, "activeCustomShelf" | "setCustomShelfDialog" | "removeBooksFromActiveCustomShelf">;
  shelfViewRef: RefObject<HTMLDivElement>;
  coarsePointer: boolean;
  cloudTransferRunning: boolean;
  isPrivateSpace: boolean;
  selectionMode: boolean;
  provider: ThumbnailProvider;
  showDialog: ShowDialog;
  handleOpenBook(id: string): void;
  handleOpenFolder(id: string): void;
  enterSelection(id: string): void;
  applyFavorite(entries: ShelfEntry[], value: boolean): Promise<boolean>;
  exportFolder?(id: string): void;
  bookExportDisabled: boolean;
}

export function useShelfActionMenu({ shelf, data, custom, shelfViewRef, coarsePointer, cloudTransferRunning,
  isPrivateSpace, selectionMode, provider, showDialog, handleOpenBook, handleOpenFolder, enterSelection,
  applyFavorite, exportFolder, bookExportDisabled }: MenuOptions) {
  const { t, tn } = useUiText();
  const { organization, effectiveOrganization, entriesById, folderIndex, folderSubtreeBooksMap, canOrganize } = data;
  const { activeCustomShelf, setCustomShelfDialog, removeBooksFromActiveCustomShelf } = custom;
  const { readerTabs, onExportBooks, onRevealSource, onApplyOrganization } = shelf;
  const [menu, setMenu] = useState<ShelfMenuSession | null>(null);
  const [menuClosing, setMenuClosing] = useState(false);
  const [menuPending, setMenuPending] = useState(false);
  const [menuError, setMenuError] = useState<string | null>(null);
  const menuRef = useRef(menu);
  const menuTokenRef = useRef(0);
  const closeTimer = useRef<number>();
  const pendingToken = useRef<number>();

  const clearCloseTimer = useCallback(() => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = undefined;
  }, []);
  useEffect(() => () => {
    clearCloseTimer();
    menuRef.current = null;
  }, [clearCloseTimer]);

  const closeMenu = useCallback((options?: { restoreFocus?: boolean; immediate?: boolean }) => {
    const current = menuRef.current;
    if (!current) return;
    if (options?.restoreFocus !== false && current.trigger?.isConnected) current.trigger.focus({ preventScroll: true });
    function finish() {
      if (menuRef.current !== current) return;
      closeTimer.current = undefined;
      menuRef.current = null;
      setMenu(null);
      setMenuClosing(false);
    }
    if (options?.immediate) {
      clearCloseTimer();
      finish();
    } else if (closeTimer.current === undefined) {
      setMenuClosing(true);
      closeTimer.current = window.setTimeout(finish, menuCloseMs());
    }
  }, [clearCloseTimer]);
  const dismissMenu = useCallback(() => closeMenu(), [closeMenu]);
  const requestMenu = useCallback((target: ShelfMenuTarget, opener: ShelfMenuOpener) => {
    const current = menuRef.current;
    if (opener.toggle && current && closeTimer.current === undefined && sameShelfMenuTarget(current.target, target)) {
      closeMenu();
      return;
    }
    clearCloseTimer();
    const rect = opener.point
      ? { left: opener.point.x, right: opener.point.x, top: opener.point.y, bottom: opener.point.y }
      : opener.trigger?.getBoundingClientRect() ?? { left: 0, right: 0, top: 0, bottom: 0 };
    const session: ShelfMenuSession = {
      token: ++menuTokenRef.current, target,
      presentation: shelfMenuPresentation(opener.pointerType, coarsePointer),
      anchor: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
      trigger: opener.trigger, focusFirstItem: opener.keyboard,
    };
    menuRef.current = session;
    setMenu(session);
    setMenuClosing(false);
    setMenuPending(false);
    setMenuError(null);
  }, [clearCloseTimer, closeMenu, coarsePointer]);

  const folder = menu?.target.kind === "folder" ? folderIndex.byId.get(menu.target.id) : undefined;
  const entry = menu?.target.kind === "book" ? entriesById.get(menu.target.id) : undefined;
  const menuTargetGone = menu !== null && !folder && !entry;
  useEffect(() => {
    if (menuTargetGone) closeMenu({ immediate: true, restoreFocus: false });
  }, [closeMenu, menuTargetGone]);
  const sheetLocked = menu?.presentation === "sheet" && !menuClosing;
  useEffect(() => {
    const scroller = shelfViewRef.current;
    if (!sheetLocked || !scroller) return;
    const previous = scroller.style.overflow;
    scroller.style.overflow = "hidden";
    return () => { scroller.style.overflow = previous; };
  }, [sheetLocked, shelfViewRef]);

  async function removeFromFolder(token: number, hash: string) {
    if (pendingToken.current === token || !onApplyOrganization || shelf.busy) return;
    pendingToken.current = token;
    setMenuPending(true);
    setMenuError(null);
    try {
      await onApplyOrganization({
        type: "moveBooks",
        ...(activeCustomShelf ? { shelfId: activeCustomShelf.id } : {}),
        contentHashes: [hash],
        folderId: null,
      });
      if (menuRef.current?.token === token) closeMenu();
    } catch (error) {
      // A later menu must never display this request's error.
      if (menuRef.current?.token === token) setMenuError(uiText("shelf.card.removeFailed", { error: String(error) }));
    } finally {
      if (pendingToken.current === token) pendingToken.current = undefined;
      if (menuRef.current?.token === token) setMenuPending(false);
    }
  }

  function runMenuAction(action: ShelfActionId) {
    if (!menu || menuRef.current !== menu || closeTimer.current !== undefined) return;
    if (folder) {
      const folderId = folder.id;
      closeMenu({ restoreFocus: action !== "openFolder" });
      if (action === "openFolder") handleOpenFolder(folderId);
      else if (action === "createSubfolder") showDialog({ kind: "create", parentId: folderId, shelfId: activeCustomShelf?.id ?? null });
      else if (action === "renameFolder") showDialog({ kind: "rename", folderId });
      else if (action === "moveFolder") showDialog({ kind: "moveFolder", folderId });
      else if (action === "dissolveFolder") showDialog({ kind: "dissolve", folderId });
      else if (action === "exportBook") exportFolder?.(folderId);
      return;
    }
    if (!entry) return;
    const id = entry.id;
    const hash = entry.contentHash ?? id;
    switch (action) {
      case "removeFromFolder": return void removeFromFolder(menu.token, hash);
      case "favorite":
      case "unfavorite":
        closeMenu();
        return void applyFavorite([entry], action === "favorite");
      case "move":
      case "delete":
        closeMenu();
        return showDialog({ kind: action, ids: [id] });
      case "bookInfo":
        closeMenu({ immediate: true });
        return showDialog({ kind: "info", id });
      case "rateReview":
        closeMenu({ immediate: true });
        return showDialog({ kind: "review", id });
      case "manageTags":
      case "readingStatus":
        closeMenu({ immediate: true });
        return showDialog({ kind: action === "manageTags" ? "tags" : "status", ids: [id] });
      case "revealSource":
        closeMenu();
        return onRevealSource?.(entry);
    }
    closeMenu({ restoreFocus: false });
    switch (action) {
      case "open": return handleOpenBook(id);
      case "openInNewTab": return readerTabs?.onOpenInNewTab(id);
      case "select": return enterSelection(id);
      case "exportBook": return onExportBooks?.([entry]);
      case "uploadToCloud": return requestCloudBookUpload([hash]);
      case "downloadFromCloud": return requestCloudBookDownload([hash]);
      case "moveToPrivate":
      case "moveToLibrary": return shelf.shelfMove?.onMove(entry);
      case "addToCustomShelf": return setCustomShelfDialog({ mode: "add", bookHashes: [hash] });
      case "removeFromCustomShelf":
        if (activeCustomShelf?.kind === "manual") removeBooksFromActiveCustomShelf(activeCustomShelf.id, [hash]);
    }
  }

  function toItems(actions: ShelfAction[]) {
    return groupShelfActions(actions).map(({ group, actions: list }) => ({
      group,
      items: list.map(action => {
        const pending = menuPending && action.id === "removeFromFolder";
        return { id: action.id, label: t(pending && action.pendingLabel ? action.pendingLabel : action.label),
          icon: shelfActionIcon(action.id), disabled: action.disabled, pending };
      }),
    }));
  }
  function view() {
    if (!menu) return null;
    if (folder) {
      const count = folderSubtreeBooksMap.get(folder.id)?.length ?? 0;
      return {
        label: t("shelfFolder.options", { name: folder.name }),
        header: menu.presentation === "sheet" ? <div className="shelf-action-head">
          <span className="shelf-action-head-icon" aria-hidden="true"><FolderIcon /></span>
          <span className="shelf-action-head-text">
            <span className="shelf-action-head-title">{folder.name}</span>
            <span className="shelf-action-head-sub">{tn("shelfFolder.bookCount", count, { count })}</span>
          </span>
        </div> : folder.name,
        groups: toItems(shelfFolderActions({
          canOpen: true,
          canCreateSubfolder: canOrganize && folder.depth < 5,
          createSubfolderDisabled: shelf.busy,
          canExport: Boolean(exportFolder),
          exportDisabled: bookExportDisabled || !count,
          canMove: canOrganize,
        })),
      };
    }
    if (!entry) return null;
    const hash = entry.contentHash ?? entry.id;
    const missing = entry.available === false;
    const deleteDisabled = Boolean(shelf.importActive || cloudTransferRunning);
    const actions = shelfBookActions({
      favorite: isFavorite(organization, hash), openDisabled: menu.target.surface === "spatial" && missing,
      inFolder: effectiveFolderId(effectiveOrganization, hash) !== null, busy: shelf.busy, deleteDisabled,
      canSelect: !selectionMode, canFavorite: canOrganize, canMove: canOrganize, canShowBookInfo: true,
      canReview: Boolean(shelf.onWriteBookReview), hasReview: Boolean(entry.review),
      canManageTags: Boolean(shelf.onUpdateBookTags), canChangeReadingStatus: Boolean(shelf.onUpdateBookReadingStatus),
      canAddToCustomShelf: canOrganize && !isPrivateSpace, canRemoveFromCustomShelf: activeCustomShelf?.kind === "manual",
      canRemoveFromFolder: canOrganize, canExport: Boolean(onExportBooks),
      exportDisabled: Boolean(shelf.saveFileActive || shelf.lanTransferActive),
      cloudUpload: shelf.cloudUpload && !missing ? { disabled: cloudTransferRunning } : undefined,
      cloudDownload: shelf.cloudUpload && missing ? { disabled: cloudTransferRunning } : undefined,
      canReveal: Boolean(onRevealSource), revealDisabled: missing,
      shelfMove: shelf.shelfMove ? { direction: shelf.shelfMove.direction, disabled: missing || deleteDisabled } : undefined,
      tabs: readerTabs ? { open: readerTabs.openIds.has(entry.id), full: readerTabs.full } : undefined,
    });
    return {
      label: t("shelf.card.more", { title: entry.title }),
      header: menu.presentation === "sheet" ? <div className="shelf-action-head">
        <span className="shelf-action-head-cover" aria-hidden="true"><Cover entry={entry} provider={provider} /></span>
        <span className="shelf-action-head-text">
          <span className="shelf-action-head-title">{entry.title}</span>
          <span className="shelf-action-head-sub">{formatEntryCreators(entry, t) || t("shelf.unknownAuthor")}</span>
        </span>
      </div> : entry.title,
      groups: toItems(actions),
    };
  }
  const menuView = view();
  const openMenuKey = menu && !menuClosing
    ? `${menu.target.kind === "book" ? menu.target.surface : "folder"}:${menu.target.id}` : null;
  const portal = menu && menuView && createPortal(
    <ShelfActionMenu key={menu.token} presentation={menu.presentation} closing={menuClosing} {...menuView}
      error={menuError} anchor={menu.anchor} focusFirstItem={menu.focusFirstItem}
      onAction={runMenuAction} onDismiss={dismissMenu} />,
    getShelfMenuPortalHost(shelfViewRef.current),
  );
  return { open: menu !== null, openMenuKey, requestMenu, closeMenu, portal };
}
