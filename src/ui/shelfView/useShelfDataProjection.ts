import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { safeLocalStorage } from "../../platform/safeLocalStorage";
import {
  effectiveFolderId,
  isFavorite,
  organizationForCustomShelf,
  type LibraryOrganization,
  type ShelfScope,
} from "../libraryOrganization";
import { useUiText } from "../localization/UiLanguageProvider";
import {
  EMPTY_SHELF_FACETS, buildShelfFilterFacets, buildShelfFilterIndex, compareShelfNumericText,
  filterShelfEntriesByFacets, sortShelfEntries, type ShelfEntry, type ShelfSort,
} from "../shelf";
import { EMPTY_SHELF_FILTERS, shelfFilterCount } from "../ShelfFilterPanel";
import { selectableBookIds, sortShelfFolders } from "../shelfFolderSelection";
import { shelfFolderIndex, shelfFolderPath, type ShelfFolderNode } from "../shelfFolderTree";
import { shelfReadingStatus } from "../shelfProgressDisplay";
import { readFolderSort, writeFolderSort } from "./preferences";
import type { ShelfSessionMemory, ShelfStatusTab, ShelfViewMode } from "./types";
import { useShelfGrouping, useShelfItems } from "./useShelfGrouping";

export const FOLDER_TREE_EXPANDED_KEY = "epub_shelf_folder_tree_expanded";
const TREE_KEY = FOLDER_TREE_EXPANDED_KEY;
const EMPTY_BOOKS: ShelfEntry[] = [];
const EMPTY_EXPANDED_FOLDERS: Record<string, boolean> = {};
const ROOT_SCOPE: ShelfScope = { type: "root" };
/** Libraries up to this size build facets eagerly; larger shelves defer to idle unless Filter is open or active. */
export const EAGER_FACET_BOOK_LIMIT = 120;

function readTreeExpansion(): Record<string, boolean> {
  try {
    const stored = JSON.parse(safeLocalStorage.getItem(TREE_KEY) ?? "{}");
    return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  } catch {
    return {};
  }
}

function bucketBooks(entries: ShelfEntry[], organization: LibraryOrganization,
  index: ReturnType<typeof shelfFolderIndex>) {
  const rawFolderBooksMap = new Map<string, ShelfEntry[]>();
  const favoriteBooks: ShelfEntry[] = [];
  const hasFolders = index.byId.size > 0;
  if (!hasFolders) {
    for (const entry of entries) {
      if (isFavorite(organization, entry.contentHash ?? entry.id)) favoriteBooks.push(entry);
    }
    return { rawFolderBooksMap, unclassifiedBooks: entries, favoriteBooks };
  }
  const unclassifiedBooks: ShelfEntry[] = [];
  for (const id of index.byId.keys()) rawFolderBooksMap.set(id, []);
  for (const entry of entries) {
    const hash = entry.contentHash ?? entry.id;
    const id = effectiveFolderId(organization, hash);
    const books = id ? rawFolderBooksMap.get(id) : undefined;
    (books ?? unclassifiedBooks).push(entry);
    if (isFavorite(organization, hash)) favoriteBooks.push(entry);
  }
  return { rawFolderBooksMap, unclassifiedBooks, favoriteBooks };
}

function sortFolderBooks(
  rawFolderBooksMap: Map<string, ShelfEntry[]>,
  index: ReturnType<typeof shelfFolderIndex>,
  sort: ShelfSort,
) {
  const folderBooksMap = new Map<string, ShelfEntry[]>();
  const folderSubtreeBooksMap = new Map<string, ShelfEntry[]>();
  if (!index.byId.size) return { folderBooksMap, folderSubtreeBooksMap };
  // The first book represents the folder. Covers, counts, selection and export include descendants.
  function collect(id: string): ShelfEntry[] {
    const own = sortShelfEntries(rawFolderBooksMap.get(id) ?? [], sort);
    folderBooksMap.set(id, own);
    const children = index.childrenByParent.get(id) ?? [];
    if (!children.length) {
      folderSubtreeBooksMap.set(id, own);
      return own;
    }
    const books = [...own];
    const seen = new Set(own.map(e => e.contentHash ?? e.id));
    for (const child of children) {
      for (const entry of collect(child.id)) {
        const hash = entry.contentHash ?? entry.id;
        if (seen.has(hash)) continue;
        seen.add(hash);
        books.push(entry);
      }
    }
    const sorted = sortShelfEntries(books, sort);
    folderSubtreeBooksMap.set(id, sorted);
    return sorted;
  }
  for (const root of index.childrenByParent.get(null) ?? []) collect(root.id);
  return { folderBooksMap, folderSubtreeBooksMap };
}

interface ProjectionOptions {
  entries: ShelfEntry[];
  organization: LibraryOrganization;
  scope: ShelfScope;
  activeCustomShelfId?: string | null;
  customShelfBooks: ShelfEntry[] | null;
  isPrivateSpace?: boolean;
  spaceKey?: string;
  viewMode: ShelfViewMode;
  spatial: boolean;
  canOrganize: boolean;
  filterOpen: boolean;
  sessionMemory?: ShelfSessionMemory;
  statusTab: ShelfStatusTab;
  setStatusTab(tab: ShelfStatusTab): void;
}

export type ShelfData = ReturnType<typeof useShelfDataProjection>;

export function useShelfDataProjection({ entries, organization, scope, activeCustomShelfId = null, customShelfBooks,
  isPrivateSpace = false, spaceKey, viewMode, spatial, canOrganize, filterOpen, sessionMemory, statusTab, setStatusTab }: ProjectionOptions) {
  const resolvedSpaceKey = spaceKey ?? (isPrivateSpace ? "private" : "library");
  const { t } = useUiText();
  const [query, setQuery] = useState(() => sessionMemory?.query ?? "");
  const [shelfSort, setShelfSort] = useState<ShelfSort>(() => sessionMemory?.sort ?? "recent");
  const [folderSort, setFolderSort] = useState(readFolderSort);
  const [filters, setFilters] = useState(EMPTY_SHELF_FILTERS);
  useEffect(() => {
    if (!sessionMemory) return;
    sessionMemory.query = query;
    sessionMemory.sort = shelfSort;
    sessionMemory.statusTab = statusTab;
  }, [sessionMemory, query, shelfSort, statusTab]);

  const entriesById = useMemo(() => new Map(entries.map(e => [e.id, e])), [entries]);
  const effectiveOrganization = useMemo(
    () => (activeCustomShelfId ? organizationForCustomShelf(organization, activeCustomShelfId) : organization),
    [organization, activeCustomShelfId],
  );
  const libraryFolderIndex = useMemo(() => shelfFolderIndex(organization), [organization]);
  const folderIndex = useMemo(
    () => (activeCustomShelfId ? shelfFolderIndex(effectiveOrganization) : libraryFolderIndex),
    [activeCustomShelfId, effectiveOrganization, libraryFolderIndex],
  );
  const activeFolders = useMemo(() => [...folderIndex.byId.values()]
    .sort((a, b) => compareShelfNumericText(a.name, b.name)), [folderIndex]);
  const currentFolder = scope.type === "folder" ? folderIndex.byId.get(scope.folderId) : undefined;
  const effectiveScope: ShelfScope = scope.type === "folder" && !currentFolder ? ROOT_SCOPE : scope;
  const currentFolderPath = useMemo(() => currentFolder ? shelfFolderPath(effectiveOrganization, currentFolder.id) : [],
    [effectiveOrganization, currentFolder]);
  const currentFolderLevelFive = (currentFolder?.depth ?? 0) >= 5;
  const scopedEntries = customShelfBooks ?? entries;
  // Separate bucketing from folder sorting so changing shelfSort doesn't invalidate filter indexes on 10k+ books.
  const { rawFolderBooksMap, unclassifiedBooks, favoriteBooks } = useMemo(
    () => bucketBooks(scopedEntries, effectiveOrganization, folderIndex),
    [scopedEntries, effectiveOrganization, folderIndex]);
  const { folderBooksMap, folderSubtreeBooksMap } = useMemo(
    () => sortFolderBooks(rawFolderBooksMap, folderIndex, shelfSort), [rawFolderBooksMap, folderIndex, shelfSort]);
  const libraryRawFolderBooksMap = useMemo(
    () => (activeCustomShelfId ? bucketBooks(entries, organization, libraryFolderIndex).rawFolderBooksMap : rawFolderBooksMap),
    [activeCustomShelfId, entries, organization, libraryFolderIndex, rawFolderBooksMap]);
  const libraryFolderSubtreeBooksMap = useMemo(
    () => (activeCustomShelfId ? sortFolderBooks(libraryRawFolderBooksMap, libraryFolderIndex, shelfSort).folderSubtreeBooksMap : folderSubtreeBooksMap),
    [activeCustomShelfId, libraryRawFolderBooksMap, libraryFolderIndex, shelfSort, folderSubtreeBooksMap]);
  const scopedBooks = spatial ? folderSubtreeBooksMap : folderBooksMap;
  const source = effectiveScope.type === "folder" ? scopedBooks.get(effectiveScope.folderId) ?? EMPTY_BOOKS
    : effectiveScope.type === "favorites" ? favoriteBooks : scopedEntries;
  const grouping = useShelfGrouping(effectiveScope, source, spatial, {
    customShelfId: isPrivateSpace ? null : activeCustomShelfId,
    spaceKey: resolvedSpaceKey,
  });
  const { groupBy, active, books } = grouping;
  const inFolder = effectiveScope.type === "folder";
  const inSeries = active?.groupBy === "series";
  const sort = inSeries ? grouping.seriesSort : inFolder ? folderSort ?? shelfSort : shelfSort;
  const setSort = (next: ShelfSort) => {
    if (inSeries) grouping.setSeriesSort(next);
    else if (inFolder) {
      setFolderSort(next);
      writeFolderSort(next);
    } else setShelfSort(next);
  };

  const categoryLabels: Record<ShelfStatusTab, string> = {
    all: t("shelfMain.category.all"), reading: t("shelfMain.category.reading"), unread: t("shelfMain.category.unread"),
    finished: t("shelfMain.category.finished"), shelved: t("shelfMain.category.shelved"), favorites: t("shelfMain.category.favorites"),
  };
  const categoryCounts = useMemo(() => {
    const counts = { all: books.length, reading: 0, unread: 0, finished: 0, shelved: 0, favorites: 0 };
    for (const entry of books) {
      counts[shelfReadingStatus(entry)]++;
      if (isFavorite(organization, entry.contentHash ?? entry.id)) counts.favorites++;
    }
    return counts;
  }, [books, organization]);

  // Only the unfiltered root hides filed books. Search and virtual groups span folders.
  const deferredQuery = useDeferredValue(query);
  const rootOnly = effectiveScope.type === "root" && groupBy === "folder" && !deferredQuery.trim() && !spatial;
  const shelfFilterIndex = useMemo(() => {
    if (statusTab === "all") return buildShelfFilterIndex(rootOnly ? unclassifiedBooks : books);
    if (statusTab === "favorites") return buildShelfFilterIndex(books === scopedEntries ? favoriteBooks
      : books.filter(e => isFavorite(organization, e.contentHash ?? e.id)));
    return buildShelfFilterIndex(books.filter(e => shelfReadingStatus(e) === statusTab));
  }, [statusTab, rootOnly, unclassifiedBooks, books, scopedEntries, favoriteBooks, organization]);
  const filterSelection = useMemo(() => ({
    authors: [...filters.authors], series: [...filters.series], tags: [...filters.tags], subjects: [...filters.subjects],
    titles: [...filters.titles], timeSegments: [...filters.saved], languages: [...filters.languages],
    ratings: [...filters.ratings], query: deferredQuery,
  }), [filters, deferredQuery]);
  const filterCount = shelfFilterCount(filters);
  const filteredEntries = useMemo(() => {
    const matches = filterShelfEntriesByFacets(shelfFilterIndex, filterSelection);
    if (!spatial || !inFolder) return matches;
    // Prefer direct matches, falling back to descendants in a grouping folder.
    const direct = matches.filter(e => effectiveFolderId(effectiveOrganization, e.contentHash ?? e.id) === effectiveScope.folderId);
    return direct.length ? direct : matches;
  }, [shelfFilterIndex, filterSelection, spatial, inFolder, effectiveScope, effectiveOrganization]);
  const eagerFacets = shelfFilterIndex.entries.length <= EAGER_FACET_BOOK_LIMIT || filterOpen || filterCount > 0;
  const [deferredFacetsState, setDeferredFacetsState] = useState<{
    spaceKey: string;
    index: typeof shelfFilterIndex | null;
    selection: typeof filterSelection | null;
    facets: typeof EMPTY_SHELF_FACETS;
  }>({ spaceKey: resolvedSpaceKey, index: null, selection: null, facets: EMPTY_SHELF_FACETS });
  const deferredFacetsFresh =
    deferredFacetsState.spaceKey === resolvedSpaceKey &&
    deferredFacetsState.index === shelfFilterIndex &&
    deferredFacetsState.selection === filterSelection;
  const syncFilterFacets = useMemo(
    () => (eagerFacets && !deferredFacetsFresh
      ? buildShelfFilterFacets(shelfFilterIndex, filterSelection, shelfFilterIndex.nowMs, { includeTitles: false })
      : null),
    [eagerFacets, deferredFacetsFresh, shelfFilterIndex, filterSelection],
  );
  const lastFacetsRef = useRef(EMPTY_SHELF_FACETS);
  const lastFacetsSpaceRef = useRef(resolvedSpaceKey);
  if (lastFacetsSpaceRef.current !== resolvedSpaceKey) {
    // 切换书架空间（尤其离开隐私空间）时立即清空跨帧缓存，杜绝隐私筛选维度滞留至空闲回调窗口。
    lastFacetsSpaceRef.current = resolvedSpaceKey;
    lastFacetsRef.current = EMPTY_SHELF_FACETS;
  }
  if (syncFilterFacets !== null) lastFacetsRef.current = syncFilterFacets;
  useLayoutEffect(() => {
    setDeferredFacetsState((prev) =>
      prev.spaceKey === resolvedSpaceKey
        ? prev
        : { spaceKey: resolvedSpaceKey, index: null, selection: null, facets: EMPTY_SHELF_FACETS },
    );
  }, [resolvedSpaceKey]);
  useEffect(() => {
    if (syncFilterFacets !== null || deferredFacetsFresh) return;
    let cancelled = false;
    const compute = () => {
      if (cancelled) return;
      const computed = buildShelfFilterFacets(shelfFilterIndex, filterSelection, shelfFilterIndex.nowMs, { includeTitles: false });
      lastFacetsSpaceRef.current = resolvedSpaceKey;
      lastFacetsRef.current = computed;
      setDeferredFacetsState((prev) =>
        prev.spaceKey === resolvedSpaceKey &&
        prev.index === shelfFilterIndex &&
        prev.selection === filterSelection &&
        prev.facets === computed
          ? prev
          : { spaceKey: resolvedSpaceKey, index: shelfFilterIndex, selection: filterSelection, facets: computed },
      );
    };
    const win = typeof window !== "undefined" ? (window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    }) : null;
    if (win && typeof win.requestIdleCallback === "function") {
      const id = win.requestIdleCallback(compute, { timeout: 600 });
      return () => { cancelled = true; win.cancelIdleCallback?.(id); };
    }
    const timer = setTimeout(compute, 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [resolvedSpaceKey, syncFilterFacets, deferredFacetsFresh, shelfFilterIndex, filterSelection]);
  const filterFacets = syncFilterFacets
    ?? (deferredFacetsFresh ? deferredFacetsState.facets : lastFacetsRef.current);
  const { visible, items } = useShelfItems(filteredEntries, grouping.mode, sort);
  const folderNameByBookId = useMemo(() => {
    const names = new Map<string, string>();
    if (!spatial) return names;
    for (const entry of visible) {
      const id = effectiveFolderId(effectiveOrganization, entry.contentHash ?? entry.id);
      const folder = id && folderIndex.byId.get(id);
      if (folder) names.set(entry.id, folder.name);
    }
    return names;
  }, [spatial, visible, effectiveOrganization, folderIndex]);
  const narrowedByFilters = statusTab !== "all" || filterCount > 0;
  function clearShelfFilters() {
    setStatusTab("all");
    setFilters(EMPTY_SHELF_FILTERS);
  }

  const visibleFolders = useMemo(() => {
    if (groupBy !== "folder" || active || statusTab !== "all") return [];
    if (effectiveScope.type !== "root" && effectiveScope.type !== "folder") return [];
    const parentId = effectiveScope.type === "folder" ? effectiveScope.folderId : null;
    const q = deferredQuery.trim().normalize("NFKC").toLocaleLowerCase();
    const siblings = folderIndex.childrenByParent.get(parentId) ?? [];
    const matched = q ? siblings.filter(f => f.name.normalize("NFKC").toLocaleLowerCase().includes(q)) : siblings;
    return sortShelfFolders(matched, folderSubtreeBooksMap, sort);
  }, [effectiveScope, statusTab, folderIndex, deferredQuery, folderSubtreeBooksMap, sort, groupBy, active]);
  const gridFolderCount = !spatial && viewMode !== "list" ? visibleFolders.length : 0;
  // 隐私空间文件夹展开态仅驻留内存并在离开隐私空间后清空，严禁读写 localStorage 泄露私密文件夹 UUID。
  const [libraryExpandedFolders, setLibraryExpandedFolders] = useState<Record<string, boolean> | null>(() =>
    isPrivateSpace ? null : readTreeExpansion(),
  );
  const [privateExpandedFolders, setPrivateExpandedFolders] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (isPrivateSpace) return;
    setPrivateExpandedFolders((prev) => (Object.keys(prev).length > 0 ? {} : prev));
    setLibraryExpandedFolders((prev) => (prev === null ? readTreeExpansion() : prev));
  }, [isPrivateSpace]);
  const expandedFolders = isPrivateSpace
    ? privateExpandedFolders
    : (libraryExpandedFolders ?? EMPTY_EXPANDED_FOLDERS);
  const setFolderTreeOpen = useCallback((id: string, open: boolean) => {
    if (isPrivateSpace) {
      setPrivateExpandedFolders((prev) => (prev[id] === open ? prev : { ...prev, [id]: open }));
      return;
    }
    setLibraryExpandedFolders((prev) => {
      const base = prev ?? readTreeExpansion();
      if (base[id] === open) return base;
      const next = { ...base, [id]: open };
      safeLocalStorage.setItem(TREE_KEY, JSON.stringify(next));
      return next;
    });
  }, [isPrivateSpace]);
  const folderTreeRows = useMemo(() => {
    const path = new Set(currentFolderPath.map(node => node.id));
    const rows: { node: ShelfFolderNode; depth: number; hasChildren: boolean; expanded: boolean }[] = [];
    function walk(parentId: string | null, depth: number) {
      for (const node of folderIndex.childrenByParent.get(parentId) ?? []) {
        const hasChildren = Boolean(folderIndex.childrenByParent.get(node.id)?.length);
        const expanded = expandedFolders[node.id] ?? path.has(node.id);
        rows.push({ node, depth, hasChildren, expanded });
        if (hasChildren && expanded) walk(node.id, depth + 1);
      }
    }
    walk(null, 0);
    return rows;
  }, [currentFolderPath, folderIndex, expandedFolders]);
  const libraryFolderTreeRows = useMemo(() => {
    if (!activeCustomShelfId) return folderTreeRows;
    const rows: { node: ShelfFolderNode; depth: number; hasChildren: boolean; expanded: boolean }[] = [];
    function walk(parentId: string | null, depth: number) {
      for (const node of libraryFolderIndex.childrenByParent.get(parentId) ?? []) {
        const hasChildren = Boolean(libraryFolderIndex.childrenByParent.get(node.id)?.length);
        const expanded = expandedFolders[node.id] ?? false;
        rows.push({ node, depth, hasChildren, expanded });
        if (hasChildren && expanded) walk(node.id, depth + 1);
      }
    }
    walk(null, 0);
    return rows;
  }, [activeCustomShelfId, folderTreeRows, libraryFolderIndex, expandedFolders]);

  // Selecting a folder includes all descendants regardless of the current book filters.
  const selectableIds = useMemo(() => selectableBookIds(visible, visibleFolders.map(f => folderSubtreeBooksMap.get(f.id) ?? [])),
    [visible, visibleFolders, folderSubtreeBooksMap]);
  const selectableEmptyFolderIds = useMemo(() => new Set(canOrganize
    ? visibleFolders.filter(f => !folderSubtreeBooksMap.get(f.id)?.length).map(f => f.id) : []),
  [canOrganize, visibleFolders, folderSubtreeBooksMap]);

  return {
    entriesById, organization, effectiveOrganization, activeShelfId: activeCustomShelfId,
    scope: effectiveScope, canOrganize, viewMode, spatial, folderIndex, activeFolders,
    currentFolder, currentFolderPath, currentFolderLevelFive, folderBooksMap, folderSubtreeBooksMap, favoriteBooks,
    libraryFolderTreeRows, libraryFolderSubtreeBooksMap,
    source, grouping, sort, setSort, setFolderSort, categoryLabels, categoryCounts, statusTab, setStatusTab,
    query, setQuery, deferredQuery, filters, setFilters, filterCount, filteredEntries, filterFacets,
    visible, items, folderNameByBookId, narrowedByFilters, clearShelfFilters, visibleFolders, gridFolderCount,
    folderTreeRows, expandedFolders, setFolderTreeOpen, selectableIds, selectableEmptyFolderIds,
  };
}
