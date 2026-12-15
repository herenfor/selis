import { loadSpatialPrefs, saveSpatialPrefs, type SpatialPrefs } from "../../features/shelf/spatial/spatialTypes";
import { safeLocalStorage } from "../../platform/safeLocalStorage";
import type { ShelfSort } from "../shelf";
import type { ShelfDensity } from "../ShelfView";

const DENSITY_KEY = "epub_shelf_density";
const FOLDER_SORT_KEY = "epub_shelf_folder_sort";
const SORTS: readonly ShelfSort[] = ["recent", "added", "title", "series", "progress"];

export interface ShelfPreferences {
  shelfDensity: ShelfDensity;
  folderSort: ShelfSort | null;
  spatialShelf: SpatialPrefs;
}

export function normalizeShelfDensity(value: unknown): ShelfDensity {
  return value === "comfortable" || value === "compact" ? value : "standard";
}

export function normalizeFolderSort(value: unknown): ShelfSort | null {
  return SORTS.find(sort => sort === value) ?? null;
}

export const readShelfDensity = () => normalizeShelfDensity(safeLocalStorage.getItem(DENSITY_KEY));
export const readFolderSort = () => normalizeFolderSort(safeLocalStorage.getItem(FOLDER_SORT_KEY));
export const writeShelfDensity = (density: ShelfDensity) => safeLocalStorage.setItem(DENSITY_KEY, density);
export function writeFolderSort(sort: ShelfSort | null): void {
  if (sort === null) safeLocalStorage.removeItem(FOLDER_SORT_KEY);
  else safeLocalStorage.setItem(FOLDER_SORT_KEY, sort);
}

export function readShelfPreferences(): ShelfPreferences {
  return { shelfDensity: readShelfDensity(), folderSort: readFolderSort(), spatialShelf: loadSpatialPrefs() };
}

// Same-window writes don't fire a storage event. Refresh only the mounted shelf views.
const listeners = new Set<(preferences: ShelfPreferences) => void>();

export function onShelfPreferencesRestored(listener: (preferences: ShelfPreferences) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function restoreShelfPreferences(preferences: ShelfPreferences): void {
  writeShelfDensity(preferences.shelfDensity);
  writeFolderSort(preferences.folderSort);
  saveSpatialPrefs(preferences.spatialShelf);
  for (const listener of listeners) listener(preferences);
}
