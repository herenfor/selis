import { useCallback, useState, type MutableRefObject } from "react";
import { safeLocalStorage } from "../../platform/safeLocalStorage";
import type { ImportNotice } from "../importBooks";
import type { LibraryOrganization } from "../libraryOrganization";
import { nativeErrorText } from "../localization/nativeErrorText";
import { uiPlural, uiText } from "../localization/UiLanguageProvider";
import { getShelfStore, type ShelfEntry, type ShelfStore } from "../shelf";
import { planSeriesAutoFolders } from "./seriesAutoFolder";

const KEY = "epub_import_auto_series_folder";

export function useSeriesAutoFolder(
  organizationRef: MutableRefObject<LibraryOrganization>,
  setOrganization: (next: LibraryOrganization) => void,
) {
  const [autoSeriesFolder, setEnabled] = useState(() => safeLocalStorage.getItem(KEY) === "true");
  const onAutoSeriesFolderChange = useCallback((enabled: boolean) => {
    setEnabled(enabled);
    safeLocalStorage.setItem(KEY, String(enabled));
  }, []);

  const placeBySeries = useCallback(async (
    store: ShelfStore, imported: ShelfEntry[], allEntries: ShelfEntry[], notice: ImportNotice,
  ) => {
    const hashes = imported.map(entry => entry.contentHash ?? entry.id);
    const { commands } = planSeriesAutoFolders(hashes, allEntries, organizationRef.current);
    let count = 0, failure = "";
    let failedFolder: string | undefined;
    for (const command of commands) {
      if (store !== getShelfStore()) return;
      if (command.type === "moveBooks" && command.folderId === failedFolder) continue;
      try {
        const next = await store.applyOrganization(command);
        if (store !== getShelfStore()) return;
        organizationRef.current = next;
        setOrganization(next);
        if (command.type === "moveBooks") count++;
      } catch (error) {
        if (command.type === "createFolder") failedFolder = command.folderId;
        failure = nativeErrorText(error);
      }
    }
    if (count) notice.text += uiText("notice.sep") + uiPlural("shelf.import.seriesFiled", count, { count });
    if (failure) {
      notice.text += uiText("notice.sep") + uiText("notice.importTarget.failed", { error: failure });
      if (notice.kind === "ok") notice.kind = "warn";
    }
  }, [organizationRef, setOrganization]);

  return { autoSeriesFolder, onAutoSeriesFolderChange, placeBySeries: autoSeriesFolder ? placeBySeries : undefined };
}
