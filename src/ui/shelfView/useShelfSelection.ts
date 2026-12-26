import { useCallback, useEffect, useState } from "react";
import { useUiText } from "../localization/UiLanguageProvider";
import { useMenuClose } from "../menuMotion";
import { toggleFolderSelection } from "../shelfFolderSelection";
import type { ShelfData } from "./useShelfDataProjection";

function toggle(ids: Set<string>, id: string) {
  const next = new Set(ids);
  if (!next.delete(id)) next.add(id);
  return next;
}

function retain(ids: Set<string>, selectable: ReadonlySet<string>) {
  if (!ids.size) return ids;
  const kept = [...ids].filter(id => selectable.has(id));
  return kept.length === ids.size ? ids : new Set(kept);
}

export type ShelfSelection = ReturnType<typeof useShelfSelection>;

export function useShelfSelection({ selectableIds, selectableEmptyFolderIds, folderSubtreeBooksMap }: ShelfData,
  selectionMode: boolean, setSelectionMode: (active: boolean) => void) {
  const { t, tn } = useUiText();
  const [selectedIds, setSelectedIds] = useState(new Set<string>());
  const [selectedEmptyFolderIds, setSelectedEmptyFolderIds] = useState(new Set<string>());
  const [batchDissolvingFolders, setBatchDissolvingFolders] = useState(false);
  useEffect(() => setSelectedIds(ids => retain(ids, selectableIds)), [selectableIds]);
  useEffect(() => setSelectedEmptyFolderIds(ids => retain(ids, selectableEmptyFolderIds)), [selectableEmptyFolderIds]);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setSelectedEmptyFolderIds(new Set());
  }, []);
  const { isClosing: dockClosing, requestClose: exitSelection, cancelClose } = useMenuClose(() => {
    setSelectionMode(false);
    clearSelection();
  }, selectionMode);
  const enterSelection = useCallback((id?: string) => {
    cancelClose();
    setSelectedIds(new Set(id ? [id] : []));
    setSelectedEmptyFolderIds(new Set());
    setSelectionMode(true);
  }, [cancelClose, setSelectionMode]);
  const toggleSelected = useCallback((id: string) => setSelectedIds(ids => toggle(ids, id)), []);
  const toggleFolderSelected = useCallback((id: string) => {
    const books = folderSubtreeBooksMap.get(id);
    if (books?.length) setSelectedIds(ids => toggleFolderSelection(books, ids));
    else if (selectableEmptyFolderIds.has(id)) setSelectedEmptyFolderIds(ids => toggle(ids, id));
  }, [folderSubtreeBooksMap, selectableEmptyFolderIds]);

  const books = selectedIds.size;
  const folders = selectedEmptyFolderIds.size;
  const totalSelectableCount = selectableIds.size + selectableEmptyFolderIds.size;
  const allSelected = totalSelectableCount > 0 && books === selectableIds.size && folders === selectableEmptyFolderIds.size;
  const selectionSummaryText = books && folders ? t("shelfMain.selection.mixed", { books, folders })
    : folders ? tn("shelfMain.selection.emptyFolders", folders, { count: folders })
      : tn("shelfMain.selection.count", books, { count: books });
  function toggleAll() {
    if (allSelected) return clearSelection();
    setSelectedIds(new Set(selectableIds));
    setSelectedEmptyFolderIds(new Set(selectableEmptyFolderIds));
  }
  return {
    selectionMode, selectedIds, setSelectedIds, selectedEmptyFolderIds, clearSelection, dockClosing,
    enterSelection, exitSelection, toggleSelected, toggleFolderSelected, toggleAll, allSelected,
    totalSelectableCount, selectionSummaryText, batchDissolvingFolders, setBatchDissolvingFolders,
  };
}
