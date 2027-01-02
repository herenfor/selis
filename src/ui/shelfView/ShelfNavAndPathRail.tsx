import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ShelfGroupPath } from "../../features/shelf/ShelfVirtualGroupCard";
import type { ShelfDropTarget } from "../../features/shelf/shelfDragController";
import type { ShelfLevelNavigationIntent } from "../../features/shelf/shelfFlipController";
import { createStatusIndicatorController } from "../../features/shelf/statusIndicatorMotion";
import { DropdownBackdrop, useDropdownMorph, useDropdownPresence } from "../controls/dropdownMotion";
import type { ShelfScope } from "../libraryOrganization";
import { useUiText } from "../localization/UiLanguageProvider";
import type { ShelfSort } from "../shelf";
import { useDismissLayer } from "../useDismissLayer";
import { ShelfSelect } from "./chrome";
import { ArrowLeftIcon, BookLogoIcon, CheckIcon, CheckListIcon, ChevronDownIcon, DotsVerticalIcon, EditIcon, ExportIcon,
  FolderIcon, GridIcon, PlusIcon, StarIcon, TrashIcon } from "./icons";
import type { ShowDialog } from "./ShelfOverlays";
import { VIEW_MODES, type CustomShelves, type ShelfDensity, type ShelfStatusTab, type ShelfViewMode } from "./types";
import type { ShelfData } from "./useShelfDataProjection";

const NEXT_DENSITY: Record<ShelfDensity, ShelfDensity> = { comfortable: "standard", standard: "compact", compact: "comfortable" };
const TABS: ShelfStatusTab[] = ["all", "reading", "unread", "finished", "shelved", "favorites"];
const MODES = [
  ["folder", "byFolder"], ["flat", "flat"], ["series", "bySeries"], ["author", "byAuthor"], ["tag", "byTag"],
] as const;
const SORT_VALUES: readonly ShelfSort[] = ["recent", "added", "title", "series", "progress", "rating"];

function FilterLinesIcon() {
  return (
    <svg
      className="shelf-svg-icon"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4 6h16M7 12h10M10 18h4" />
    </svg>
  );
}

function useOutsidePointerDismiss(open: boolean, ref: RefObject<HTMLElement>, onDismiss: () => void) {
  useEffect(() => {
    if (!open) return;
    function onDown(event: PointerEvent) {
      if (!ref.current?.contains(event.target as Node)) onDismiss();
    }
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open, ref, onDismiss]);
}

function useRailDropdown(open: boolean, dismiss: () => void, button?: RefObject<HTMLButtonElement>) {
  const wrap = useRef<HTMLDivElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const { present, closing } = useDropdownPresence(open);
  useDropdownMorph(popover, { open: present, closing, openUp: false });
  useOutsidePointerDismiss(open, wrap, dismiss);
  useDismissLayer(open, () => {
    button?.current?.focus({ preventScroll: true });
    dismiss();
  });
  return { wrap, popover, present, closing };
}

export type RailMenu = "category" | "folder" | "sort" | "more" | null;

interface RailProps {
  data: ShelfData;
  custom: Pick<CustomShelves, "activeCustomShelf" | "leaveCustomShelf" | "setCustomShelfDialog">;
  busy: boolean;
  compact: boolean;
  entryCount: number;
  importActive?: boolean;
  viewMode: ShelfViewMode;
  onViewModeChange(mode: ShelfViewMode): void;
  density: ShelfDensity;
  setDensity(next: ShelfDensity): void;
  setScope(scope: ShelfScope): void;
  onNavIntent?(intent: ShelfLevelNavigationIntent): void;
  menu: RailMenu;
  setMenu(menu: RailMenu): void;
  showDialog: ShowDialog;
  importHere(): void;
  exportFolder?(id: string): void;
  bookExportDisabled: boolean;
  dragging: boolean;
  dropTarget: ShelfDropTarget;
  filterButtonRef: RefObject<HTMLButtonElement>;
  filterOpen: boolean;
  toggleFilter(): void;
  setSpatialToolsHost(node: HTMLDivElement | null): void;
}

export function ShelfNavAndPathRail({ data, custom, busy, compact, entryCount, importActive, viewMode, onViewModeChange,
  density, setDensity, setScope, onNavIntent, menu, setMenu, showDialog, importHere, exportFolder, bookExportDisabled, dragging,
  dropTarget, filterButtonRef, filterOpen, toggleFilter, setSpatialToolsHost }: RailProps) {
  const { t, tn } = useUiText();
  const { scope, grouping, spatial, categoryCounts, categoryLabels, statusTab, setStatusTab, sort, setSort, filterCount,
    currentFolder: folder, currentFolderLevelFive: atLimit, currentFolderPath, folderIndex, folderBooksMap,
    folderSubtreeBooksMap, folderTreeRows, setFolderTreeOpen, canOrganize } = data;
  const { activeCustomShelf: saved, leaveCustomShelf, setCustomShelfDialog } = custom;
  const { groupBy, active } = grouping;
  const folderButton = useRef<HTMLButtonElement>(null);
  const sortButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const crumbs = useRef<HTMLElement>(null);
  const tablistRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLSpanElement>(null);
  const tabBtnRefs = useRef<Partial<Record<ShelfStatusTab, HTMLButtonElement | null>>>({});
  const statusTabRef = useRef(statusTab);
  statusTabRef.current = statusTab;
  const indicatorMountedRef = useRef(false);
  const [statusIndicator] = useState(createStatusIndicatorController);

  useEffect(() => {
    statusIndicator.revive();
    return () => statusIndicator.dispose();
  }, [statusIndicator]);

  const dismiss = useCallback(() => setMenu(null), [setMenu]);
  const category = useRailDropdown(menu === "category", dismiss);
  const folders = useRailDropdown(menu === "folder", dismiss, folderButton);
  const mobileSort = useRailDropdown(menu === "sort", dismiss, sortButton);
  const more = useRailDropdown(menu === "more", dismiss, moreButton);
  const closeMore = () => {
    moreButton.current?.focus({ preventScroll: true });
    dismiss();
  };

  useLayoutEffect(() => {
    if (compact) {
      indicatorMountedRef.current = false;
      return;
    }
    const immediate = !indicatorMountedRef.current;
    indicatorMountedRef.current = true;
    statusIndicator.animateTo(tablistRef.current, indicatorRef.current, tabBtnRefs.current[statusTab] ?? null, immediate);
  }, [compact, statusTab, statusIndicator, categoryLabels.all, categoryLabels.reading, categoryLabels.unread, categoryLabels.finished, categoryLabels.shelved, categoryLabels.favorites]);

  useEffect(() => {
    if (compact) return;
    const list = tablistRef.current;
    if (!list) return;
    statusIndicator.warmup(indicatorRef.current);
    let lastOuterWidth = Math.round(list.getBoundingClientRect().width);
    const resync = () => {
      lastOuterWidth = Math.round(list.getBoundingClientRect().width);
      statusIndicator.animateTo(list, indicatorRef.current, tabBtnRefs.current[statusTabRef.current] ?? null, true);
    };
    // Re-sync after spatial <-> 2D layout mode switches change capsule padding/border
    // (including when lazy SpatialShelfView mounts .spatial-viewport), without cancelling
    // tab-click glide animations on sub-pixel font-weight shifts.
    const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame(resync) : 0;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      const nextWidth = Math.round(list.getBoundingClientRect().width);
      if (Math.abs(nextWidth - lastOuterWidth) < 2) return;
      resync();
    });
    if (observer) {
      try { observer.observe(list, { box: "border-box" }); } catch { observer.observe(list); }
    }
    window.addEventListener("resize", resync, { passive: true });
    return () => {
      if (raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
      observer?.disconnect();
      window.removeEventListener("resize", resync);
    };
  }, [compact, spatial, statusIndicator]);

  useEffect(() => {
    // Narrow bars scroll horizontally. Reveal the current folder after navigation and resize.
    const node = crumbs.current;
    if (!node) return;
    const reveal = () => { node.scrollLeft = node.scrollWidth; };
    reveal();
    window.addEventListener("resize", reveal);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reveal);
    observer?.observe(node);
    return () => { window.removeEventListener("resize", reveal); observer?.disconnect(); };
  }, [scope, active, saved]);

  function pathDropProps(className: string, id: string | null) {
    if (!dragging) return { className };
    const target = id === null ? dropTarget?.type === "root" : dropTarget?.type === "folder" && dropTarget.id === id;
    return { className: target ? `${className} is-drop-target` : className,
      "data-shelf-target": id === null ? "root" : "folder", "data-folder-id": id ?? undefined };
  }

  const parentId = folder?.parentId ?? null;
  const total = folder ? folderSubtreeBooksMap.get(folder.id)?.length ?? 0 : 0;
  const folderCount = folder && folderIndex.childrenByParent.get(folder.id)?.length
    ? t("shelfMain.folder.directTotal", { direct: folderBooksMap.get(folder.id)?.length ?? 0, total })
    : tn("shelfMain.folder.bookCount", total, { count: total });
  const modeLabel = MODES.find(([mode]) => mode === groupBy)?.[1];
  const label = !spatial && groupBy !== "folder" && modeLabel ? t(`shelfMain.folders.${modeLabel}`)
    : scope.type === "folder" ? folder?.name ?? t("shelfMain.folders.fallback")
      : spatial ? t("shelfMain.folders.flat")
        : scope.type === "all" ? t("shelfMain.folders.flat") : t("shelfMain.folders.byFolder");

  const shortSortLabel = (value: ShelfSort): string => {
    switch (value) {
      case "recent": return t("shelfMenu.sort.recent");
      case "added": return t("shelfMenu.sort.added");
      case "title": return t("shelfMenu.sort.title");
      case "series": return t("shelfMenu.sort.series");
      case "progress": return t("shelfMain.table.progress");
      case "rating": return t("bookReview.sort.myRating");
    }
  };

  const desktopTabs = TABS.map(tab => {
    const selected = statusTab === tab;
    return (
      <button
        key={tab}
        ref={el => { tabBtnRefs.current[tab] = el; }}
        type="button"
        role="tab"
        aria-selected={selected}
        data-status-tab={tab}
        className={`shelf-capsule-tab shelf-status-tab${selected ? " active" : ""}`}
        title={t("shelfMain.category.withCount", { label: categoryLabels[tab], count: categoryCounts[tab] })}
        onClick={() => { if (busy) return; setStatusTab(tab); dismiss(); }}
      >
        <span>{categoryLabels[tab]}</span>
        <span className="shelf-capsule-count">{categoryCounts[tab]}</span>
      </button>
    );
  });

  const mobileCategoryItems = TABS.map(tab => {
    const selected = statusTab === tab;
    const isFavorites = tab === "favorites";
    return (
      <div key={tab} className="shelf-category-menu-entry">
        {isFavorites && <div className="shelf-category-menu-divider" role="separator" />}
        <button
          type="button"
          role="menuitemradio"
          aria-checked={selected}
          className={`shelf-category-menu-item${selected ? " selected" : ""}${isFavorites ? " is-favorites" : ""}`}
          onClick={() => { if (busy) return; setStatusTab(tab); dismiss(); }}
        >
          <span className="shelf-category-menu-lead">
            {isFavorites ? (
              <span className="shelf-category-menu-glyph" aria-hidden="true">
                <StarIcon filled={selected} />
              </span>
            ) : selected ? (
              <span className="shelf-category-menu-glyph is-check" aria-hidden="true">
                <CheckIcon />
              </span>
            ) : (
              <span className="shelf-category-menu-glyph" aria-hidden="true" />
            )}
            <span className="shelf-category-menu-label">{categoryLabels[tab]}</span>
          </span>
          <span className="shelf-capsule-count shelf-category-menu-count">{categoryCounts[tab]}</span>
        </button>
      </div>
    );
  });

  const filterButton = (
    <button
      ref={filterButtonRef}
      className={`shelf-filter-btn${compact ? " is-icon" : ""}${filterCount > 0 ? " is-active" : ""}`}
      type="button"
      aria-haspopup="dialog"
      aria-expanded={filterOpen}
      aria-label={filterCount > 0 ? t("shelfSettings.filter.button.count", { count: filterCount }) : t("shelfSettings.filter.button")}
      title={t("shelfSettings.filter.button")}
      onClick={() => { if (!busy) toggleFilter(); }}
    >
      <FilterLinesIcon />
      {!compact && <span>{t("shelfSettings.filter.button")}</span>}
      {filterCount > 0 && <span className="shelf-filter-badge" aria-hidden="true">{filterCount}</span>}
    </button>
  );

  const folderDropdown = (
    <div className="shelf-folder-dropdown-wrap" ref={folders.wrap}>
      <button
        ref={folderButton}
        className={`shelf-folder-dropdown-btn${scope.type === "folder" || (!spatial && groupBy !== "folder") ? " active" : ""}`}
        type="button"
        onClick={() => { if (!busy) setMenu(menu === "folder" ? null : "folder"); }}
        aria-expanded={menu === "folder"}
        title={t("shelfMain.folders.choose")}
      >
        {compact && spatial && <FolderIcon />}
        <span className="shelf-folder-dropdown-label" title={folder?.name}>{label}</span>
        <ChevronDownIcon />
      </button>
      {folders.present && (
        <div
          ref={folders.popover}
          className={`shelf-folder-popover-menu ui-dropdown-surface${folders.closing ? " is-closing" : ""}`}
        >
          <DropdownBackdrop />
          <div className="ui-dropdown-content">
            {spatial ? (
              <button
                type="button"
                className={`shelf-folder-menu-item shelf-folder-menu-mode${scope.type !== "folder" ? " selected" : ""}`}
                onClick={() => {
                  if (busy) return;
                  onNavIntent?.("lateral");
                  setScope({ type: "root" });
                  grouping.change("folder");
                  dismiss();
                }}
              >
                <span className="shelf-folder-menu-mode-text">
                  <span>{t("shelfMain.folders.flat")}</span>
                  <small>{t("shelfMain.folders.flat.detail")}</small>
                </span>
                <span className="shelf-capsule-count">{saved ? data.source.length : entryCount}</span>
              </button>
            ) : MODES.map(([mode, key]) => {
              const byFolder = mode === "folder" || mode === "flat";
              const target = mode === "flat" ? "all" : "root";
              const selected = byFolder ? groupBy === "folder" && scope.type === target : groupBy === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  data-group-mode={mode === "flat" ? undefined : mode}
                  className={`shelf-folder-menu-item shelf-folder-menu-mode${selected ? " selected" : ""}`}
                  onClick={() => {
                    if (busy) return;
                    onNavIntent?.("lateral");
                    if (byFolder || scope.type !== "root") setScope({ type: target });
                    grouping.change(mode === "flat" ? "folder" : mode);
                    dismiss();
                  }}
                >
                  <span className="shelf-folder-menu-mode-text">
                    <span>{t(`shelfMain.folders.${key}`)}</span>
                    <small>{t(`shelfMain.folders.${key}.detail`)}</small>
                  </span>
                  {mode === "flat" && <span className="shelf-capsule-count">{saved ? data.source.length : entryCount}</span>}
                </button>
              );
            })}
            <div className="shelf-folder-menu-divider" />
            {folderTreeRows.length > 0 && <div className="shelf-folder-menu-caption">{t("shelfMain.folders.open")}</div>}
            {folderTreeRows.map(({ node, depth, hasChildren, expanded }) => (
              <div
                key={node.id}
                className={`shelf-folder-tree-row${groupBy === "folder" && folder?.id === node.id ? " selected" : ""}`}
                style={{ paddingLeft: `${depth * 16}px` }}
              >
                {hasChildren ? (
                  <button
                    className={`shelf-folder-tree-caret${expanded ? " expanded" : ""}`}
                    type="button"
                    aria-label={t(expanded ? "shelfMain.folders.collapse.one" : "shelfMain.folders.expand.one", { name: node.name })}
                    aria-expanded={expanded}
                    onClick={() => { if (!busy) setFolderTreeOpen(node.id, !expanded); }}
                  >
                    <ChevronDownIcon />
                  </button>
                ) : (
                  <span className="shelf-folder-tree-gap" aria-hidden="true" />
                )}
                <button
                  className="shelf-folder-menu-item"
                  type="button"
                  onClick={() => {
                    if (busy) return;
                    onNavIntent?.("lateral");
                    grouping.change("folder");
                    setScope({ type: "folder", folderId: node.id });
                    dismiss();
                  }}
                >
                  <span>{node.name}</span>
                  <span className="shelf-capsule-count">{folderSubtreeBooksMap.get(node.id)?.length ?? 0}</span>
                </button>
              </div>
            ))}
            <div className="shelf-folder-menu-divider" />
            <button
              className="shelf-folder-menu-new-btn"
              type="button"
              disabled={atLimit}
              onClick={() => {
                if (busy) return;
                folderButton.current?.focus({ preventScroll: true });
                dismiss();
                showDialog({ kind: "create", parentId: folder?.id ?? null });
              }}
            >
              <PlusIcon />
              <span>{folder ? t("shelfMain.folders.newIn", { name: folder.name }) : t("shelfMain.folders.new")}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );

  const next = NEXT_DENSITY[density];
  const barClass = `shelf-folder-path-bar${compact ? " is-compact" : ""}`;
  const newChild = atLimit ? t("shelfMain.folder.levelFive.short") : t("shelfMain.folder.newChild");
  const create = () => showDialog({ kind: "create", parentId: folder?.id ?? null });

  return <>
    <nav className={`shelf-nav-rail${compact ? " is-compact" : ""}`} aria-label={t("shelfMain.nav")}>
      {compact ? (
        <>
          <div className="shelf-nav-rail-left">
            <div className="shelf-category-select-wrap" ref={category.wrap}>
              <button
                className="shelf-category-dropdown-btn"
                type="button"
                onClick={() => { if (!busy) setMenu(menu === "category" ? null : "category"); }}
                aria-expanded={menu === "category"}
                aria-haspopup="menu"
                title={t("shelfMain.category.choose")}
              >
                <span className="shelf-category-trigger-label">{categoryLabels[statusTab]}</span>
                <span className="shelf-category-trigger-count">{categoryCounts[statusTab]}</span>
                <ChevronDownIcon />
              </button>
              {category.present && (
                <div
                  ref={category.popover}
                  role="menu"
                  className={`shelf-category-popover-menu ui-dropdown-surface${category.closing ? " is-closing" : ""}`}
                >
                  <DropdownBackdrop />
                  <div className="ui-dropdown-content">{mobileCategoryItems}</div>
                </div>
              )}
            </div>
            {spatial && folderDropdown}
          </div>
          {spatial ? (
            <div className="shelf-nav-rail-spatial-actions">
              <div className="shelf-nav-rail-spatial-slot" ref={setSpatialToolsHost} />
              <button
                type="button"
                className="shelf-spatial-exit-btn"
                onClick={() => { if (!busy) onViewModeChange("grid"); }}
                aria-label={t("shelfMain.view.grid")}
                title={t("shelfMain.view.grid")}
              >
                <GridIcon />
              </button>
              {filterButton}
            </div>
          ) : (
            <div className="shelf-nav-rail-mobile-tools">
              {folderDropdown}
              <div className="shelf-mobile-sort-wrap" ref={mobileSort.wrap}>
                <button
                  ref={sortButton}
                  type="button"
                  className="shelf-mobile-sort-btn"
                  aria-expanded={menu === "sort"}
                  aria-haspopup="menu"
                  title={scope.type === "folder" ? t("shelfFolder.modal.sort") : t("shelfMain.sort")}
                  onClick={() => { if (!busy) setMenu(menu === "sort" ? null : "sort"); }}
                >
                  <span className="shelf-mobile-sort-label">{shortSortLabel(sort)}</span>
                  <ChevronDownIcon />
                </button>
                {mobileSort.present && (
                  <div
                    ref={mobileSort.popover}
                    role="menu"
                    className={`shelf-mobile-sort-popover ui-dropdown-surface${mobileSort.closing ? " is-closing" : ""}`}
                  >
                    <DropdownBackdrop />
                    <div className="ui-dropdown-content">
                      {SORT_VALUES.map(value => {
                        const selected = sort === value;
                        return (
                          <button
                            key={value}
                            type="button"
                            role="menuitemradio"
                            aria-checked={selected}
                            className={`shelf-category-menu-item${selected ? " selected" : ""}`}
                            onClick={() => {
                              if (busy) return;
                              setSort(value);
                              dismiss();
                            }}
                          >
                            <span className="shelf-category-menu-lead">
                              {selected ? (
                                <span className="shelf-category-menu-glyph is-check" aria-hidden="true">
                                  <CheckIcon />
                                </span>
                              ) : (
                                <span className="shelf-category-menu-glyph" aria-hidden="true" />
                              )}
                              <span className="shelf-category-menu-label">{shortSortLabel(value)}</span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
              {filterButton}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="shelf-nav-rail-left">
            <div
              ref={tablistRef}
              className="shelf-capsule-tabs shelf-status-tabs"
              role="tablist"
              aria-label={t("shelfMain.category.tabs")}
            >
              {desktopTabs}
              <span ref={indicatorRef} className="shelf-status-indicator" aria-hidden="true" />
            </div>
          </div>
          <div className="shelf-nav-rail-right">
            {folderDropdown}
            <div className="shelf-sort-select-container">
              <ShelfSelect
                value={sort}
                align="right"
                title={scope.type === "folder" ? t("shelfFolder.modal.sort") : t("shelfMain.sort")}
                options={SORT_VALUES.map(value => ({
                  value,
                  label: value === "rating" ? t("bookReview.sort.myRating") : t(`shelfMain.sort.${value}`),
                }))}
                onChange={val => { if (!busy) setSort(val as ShelfSort); }}
              />
            </div>
            {filterButton}
            <div className="shelf-view-toggle-group" role="group" aria-label={t("shelfMain.viewToggle")}>
              {VIEW_MODES.map(([value, Icon]) => {
                const effectiveMode = viewMode === "spatial" && !spatial ? "grid" : viewMode;
                return (
                <button
                  key={value}
                  type="button"
                  className={`shelf-view-toggle-btn${effectiveMode === value ? " active" : ""}`}
                  onClick={() => { if (!busy) onViewModeChange(value); }}
                  title={t(`shelfMain.view.${value}`)}
                  aria-label={t(`shelfMain.view.${value}`)}
                  aria-pressed={effectiveMode === value}
                >
                  <Icon />
                </button>
                );
              })}
            </div>
            {!spatial && (
              <button
                className="shelf-icon-btn-zen shelf-density-btn"
                type="button"
                onClick={() => { if (!busy) setDensity(next); }}
                title={t("shelfMain.density.tip", { current: t(`shelfMain.density.${density}`), next: t(`shelfMain.density.${next}`) })}
              >
                {t(`shelfMain.density.${density}`)}
              </button>
            )}
          </div>
        </>
      )}
    </nav>
    {saved && !folder && !active && !compact && <div className={barClass} data-custom-shelf-bar={saved.id}>
      <nav className="shelf-folder-path-crumbs" aria-label={t("shelfMain.customShelf.current", { name: saved.name })}>
        <span className="shelf-folder-path-here" aria-current="page" title={saved.name}>{saved.name}</span>
      </nav>
      {!compact && <span className="shelf-folder-path-count">{tn("shelfMain.customShelf.match", data.source.length, { count: data.source.length })}</span>}
      <span className="shelf-folder-path-spacer" />
      {canOrganize && <button className="shelf-folder-path-action" type="button" onClick={() => { if (!busy) showDialog({ kind: "create", parentId: null, shelfId: saved.id }); }}>
        <PlusIcon /><span>{t("shelfMain.sidebar.newFolder")}</span>
      </button>}
      <button className="shelf-folder-path-action" type="button" onClick={() => { if (!busy) setCustomShelfDialog({ mode: "edit", shelfId: saved.id }); }}>
        <EditIcon /><span>{t("shelfMain.customShelf.editAction")}</span>
      </button>
      <button className="shelf-folder-path-action" type="button" onClick={() => {
        if (busy) return;
        onNavIntent?.("lateral");
        leaveCustomShelf();
      }}>
        <BookLogoIcon /><span>{t("shelfMain.customShelf.backToAll")}</span>
      </button>
    </div>}
    {active ? <ShelfGroupPath group={active} onBack={() => {
      if (busy) return;
      onNavIntent?.("drill");
      grouping.back();
    }} /> : folder && <>
      <div className={barClass}>
        <button {...pathDropProps("shelf-folder-path-back", parentId)} type="button"
          onClick={() => {
            if (busy) return;
            onNavIntent?.("drill");
            setScope(parentId === null ? { type: "root" } : { type: "folder", folderId: parentId });
          }}
          title={t("shelfMain.folder.up")} aria-label={t("shelfMain.folder.up")}><ArrowLeftIcon /></button>
        <nav ref={crumbs} className="shelf-folder-path-crumbs" aria-label={t("shelfMain.folder.path")}>
          <button {...pathDropProps("shelf-folder-path-crumb", null)} type="button" onClick={() => {
            if (busy) return;
            onNavIntent?.("drill");
            setScope({ type: "root" });
          }}>
            {saved ? saved.name : t("shelfMain.folder.root")}
          </button>
          {currentFolderPath.map(node => <span key={node.id} className="shelf-folder-path-segment">
            <span className="shelf-folder-path-sep" aria-hidden="true">›</span>
            {node.id === folder.id ? <span className="shelf-folder-path-here" aria-current="page" title={node.name}>{node.name}</span>
              : <button {...pathDropProps("shelf-folder-path-crumb", node.id)} type="button"
                onClick={() => {
                  if (busy) return;
                  onNavIntent?.("drill");
                  setScope({ type: "folder", folderId: node.id });
                }}>{node.name}</button>}
          </span>)}
        </nav>
        {!compact && <span className="shelf-folder-path-count">{folderCount}</span>}
        <span className="shelf-folder-path-spacer" />
        {groupBy === "folder" && !spatial && <button className="shelf-folder-series-toggle" type="button"
          aria-pressed={grouping.folderSeries} onClick={() => { if (!busy) grouping.toggleFolderSeries(); }}>{t("shelfMenu.group.folderSeries")}</button>}
        {!compact && <>
          {!saved && <button className="shelf-folder-path-action" type="button" onClick={() => { if (!busy) importHere(); }} disabled={Boolean(importActive)}>
            <PlusIcon /><span>{t("shelfFolder.importHere")}</span>
          </button>}
          <button className="shelf-folder-path-action" type="button" disabled={atLimit} title={newChild} onClick={() => { if (!busy) create(); }}>
            <PlusIcon /><span>{t("shelfMain.folder.newChild")}</span>
          </button>
        </>}
        <div className="shelf-folder-active-more-wrap" ref={more.wrap}>
          <button ref={moreButton} className="shelf-folder-path-more" type="button" onClick={() => { if (!busy) setMenu(menu === "more" ? null : "more"); }}
            aria-expanded={menu === "more"} aria-haspopup="menu" title={t("shelfMain.folder.actions")} aria-label={t("shelfMain.folder.actions")}>
            <DotsVerticalIcon />
          </button>
          {more.present && <div ref={more.popover} className={`shelf-folder-active-menu ui-dropdown-surface${more.closing ? " is-closing" : ""}`} role="menu">
            <DropdownBackdrop />
            <div className="ui-dropdown-content">
              {!saved && <button className="shelf-folder-menu-item shelf-folder-menu-compact-only" type="button" disabled={Boolean(importActive)}
                onClick={() => { if (busy) return; closeMore(); importHere(); }}><PlusIcon /><span>{t("shelfFolder.importHere")}</span></button>}
              <button className="shelf-folder-menu-item shelf-folder-menu-compact-only" type="button" disabled={atLimit}
                onClick={() => { if (busy) return; closeMore(); create(); }}><PlusIcon /><span>{newChild}</span></button>
              {canOrganize && <button className="shelf-folder-menu-item" type="button"
                onClick={() => { if (busy) return; closeMore(); showDialog({ kind: "addBooks", folderId: folder.id }); }}>
                <CheckListIcon /><span>{t("shelfFolder.addBooks.open")}</span>
              </button>}
              {exportFolder && <button className="shelf-folder-menu-item" type="button" disabled={bookExportDisabled || !total}
                onClick={() => { if (busy) return; closeMore(); exportFolder(folder.id); }}><ExportIcon /><span>{t("bookExport.action")}</span></button>}
              <button className="shelf-folder-menu-item" type="button" onClick={() => { if (busy) return; closeMore(); showDialog({ kind: "rename", folderId: folder.id }); }}>
                <EditIcon /><span>{t("shelfMain.folder.rename")}</span>
              </button>
              {canOrganize && <button className="shelf-folder-menu-item" type="button"
                onClick={() => { if (busy) return; closeMore(); showDialog({ kind: "moveFolder", folderId: folder.id }); }}>
                <FolderIcon /><span>{t("shelfMain.folder.move")}</span>
              </button>}
              <button className="shelf-folder-menu-item danger" type="button" onClick={() => { if (busy) return; closeMore(); showDialog({ kind: "dissolve", folderId: folder.id }); }}>
                <TrashIcon /><span>{t("shelfMain.folder.dissolve")}</span>
              </button>
            </div>
          </div>}
        </div>
      </div>
      <div className="shelf-folder-path-meta">{folderCount}</div>
      {atLimit && <div className="shelf-folder-level-hint" role="note">{t("shelfMain.folder.levelFive.hint")}</div>}
    </>}
  </>;
}
