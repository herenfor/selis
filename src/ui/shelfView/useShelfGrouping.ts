import { useEffect, useMemo, useState } from "react";
import { safeLocalStorage } from "../../platform/safeLocalStorage";
import type { ShelfScope } from "../libraryOrganization";
import type { Translate } from "../localization/UiLanguageProvider";
import {
  buildShelfVirtualGroups, entryAuthorRoles, normalizeSeriesName, sortShelfEntries,
  type ShelfGroupBy, type ShelfSort, type ShelfVirtualGroup, type ShelfVirtualItem,
} from "../shelf/bookMetaDisplay";
import type { ShelfEntry } from "../shelf/types";

const GROUP_KEY = "epub_shelf_group_by";
const FOLDER_SERIES_KEY = "epub_shelf_folder_series_group";
const MODES: ShelfGroupBy[] = ["folder", "series", "author", "tag"];
export type ActiveVirtualGroup = Pick<ShelfVirtualGroup, "groupBy" | "key" | "name">;

export function shelfGroupOptions(t: Translate) {
  return MODES.map(value => ({ value, label: t(`shelfMenu.group.${value}`) }));
}

export interface ShelfLevelContext {
  readonly customShelfId?: string | null;
  readonly spaceKey?: string | null;
}

export function buildShelfLevelKey(
  scopeKey: string,
  groupBy: ShelfGroupBy,
  activeGroupKey: string,
  context?: ShelfLevelContext,
): string {
  const customShelfId = context?.customShelfId ?? "";
  const spaceKey = context?.spaceKey ?? "";
  if (!customShelfId && !spaceKey) return `${scopeKey}|${groupBy}|${activeGroupKey}`;
  return `${spaceKey}|${customShelfId}|${scopeKey}|${groupBy}|${activeGroupKey}`;
}

export function useShelfGrouping(
  scope: ShelfScope,
  source: ShelfEntry[],
  spatial: boolean,
  context?: ShelfLevelContext,
) {
  const [groupBy, setGroupBy] = useState<ShelfGroupBy>(() => {
    const stored = safeLocalStorage.getItem(GROUP_KEY);
    return MODES.find(mode => mode === stored) ?? "folder";
  });
  const [folderSeries, setFolderSeries] = useState(() => safeLocalStorage.getItem(FOLDER_SERIES_KEY) === "true");
  const [active, setActive] = useState<ActiveVirtualGroup | null>(null);
  const [seriesSort, setSeriesSort] = useState<ShelfSort>("series");
  const scopeKey = scope.type === "folder" ? scope.folderId : scope.type;

  const change = (mode: ShelfGroupBy) => {
    setActive(null);
    setGroupBy(mode);
    safeLocalStorage.setItem(GROUP_KEY, mode);
  };
  const toggleFolderSeries = () => {
    setFolderSeries(!folderSeries);
    safeLocalStorage.setItem(FOLDER_SERIES_KEY, String(!folderSeries));
  };
  const open = ({ groupBy, key, name }: ShelfVirtualGroup) => {
    setActive({ groupBy, key, name });
    setSeriesSort("series");
  };
  // Scope before filtering: narrowing a series to just one match must not lose the breadcrumb.
  const books = useMemo(() => {
    if (!active) return source;
    const { groupBy, key } = active;
    if (groupBy === "author") return source.filter(e => entryAuthorRoles(e).has(key));
    if (groupBy === "tag") return source.filter(e => e.tags?.includes(key));
    return source.filter(e => normalizeSeriesName(e.richMeta?.series?.name ?? "") === key);
  }, [source, active]);
  useEffect(() => setActive(null), [scopeKey]);
  // The last member can disappear after removing a tag or deleting a book.
  useEffect(() => { if (!books.length) setActive(null); }, [books.length]);
  const aggregate = groupBy === "folder" && scope.type === "folder" && folderSeries;
  const mode = spatial || active ? "folder" : aggregate ? "series" : groupBy;
  const levelKey = buildShelfLevelKey(scopeKey, groupBy, active?.key ?? "", context);
  return { groupBy, change, folderSeries, toggleFolderSeries, active, open, back: () => setActive(null),
    books, mode, levelKey, seriesSort, setSeriesSort };
}

export function useShelfItems(entries: ShelfEntry[], mode: ShelfGroupBy, sort: ShelfSort) {
  return useMemo(() => {
    if (mode === "folder") {
      const visible = sortShelfEntries(entries, sort);
      return { visible, items: visible.map((entry): ShelfVirtualItem => ({ kind: "book", entry })) };
    }
    const visible = mode === "tag" ? entries.filter(e => e.tags?.length) : entries;
    return { visible, items: buildShelfVirtualGroups(visible, mode, sort) };
  }, [entries, mode, sort]);
}
