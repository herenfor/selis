import { useCallback, useEffect, useRef, type RefObject } from "react";
import { ShelfGroupPath } from "../../features/shelf/ShelfVirtualGroupCard";
import type { ShelfDropTarget } from "../../features/shelf/shelfDragController";
import { DropdownBackdrop, useDropdownMorph, useDropdownPresence } from "../controls/dropdownMotion";
import type { ShelfScope } from "../libraryOrganization";
import { useUiText } from "../localization/UiLanguageProvider";
import type { ShelfSort } from "../shelf";
import { useDismissLayer } from "../useDismissLayer";
import { ShelfSelect } from "./chrome";
import { ArrowLeftIcon, BookLogoIcon, CheckListIcon, ChevronDownIcon, DotsVerticalIcon, EditIcon, ExportIcon,
  FolderIcon, PlusIcon, StarIcon, TrashIcon } from "./icons";
import type { ShowDialog } from "./ShelfOverlays";
import type { CustomShelves, ShelfDensity, ShelfStatusTab } from "./types";
import type { ShelfData } from "./useShelfDataProjection";

const NEXT_DENSITY: Record<ShelfDensity, ShelfDensity> = { comfortable: "standard", standard: "compact", compact: "comfortable" };
const TABS: ShelfStatusTab[] = ["all", "reading", "unread", "finished", "shelved", "favorites"];
const MODES = [
  ["folder", "byFolder"], ["flat", "flat"], ["series", "bySeries"], ["author", "byAuthor"], ["tag", "byTag"],
] as const;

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

export type RailMenu = "category" | "folder" | "more" | null;
interface RailProps {
  data: ShelfData;
  custom: Pick<CustomShelves, "activeCustomShelf" | "leaveCustomShelf" | "setCustomShelfDialog">;
  busy: boolean;
  compact: boolean;
  entryCount: number;
  importActive?: boolean;
  density: ShelfDensity;
  setDensity(next: ShelfDensity): void;
  setScope(scope: ShelfScope): void;
  menu: RailMenu;
  setMenu(menu: RailMenu): void;
  showDialog: ShowDialog;
  importHere(): void;
  exportFolder?(id: string): void;
  bookExportDisabled: boolean;
  dragging: boolean;
  dropTarget: ShelfDropTarget;
  setSpatialToolsHost(node: HTMLDivElement | null): void;
}

export function ShelfNavAndPathRail({ data, custom, busy, compact, entryCount, importActive, density, setDensity, setScope,
  menu, setMenu, showDialog, importHere, exportFolder, bookExportDisabled, dragging, dropTarget, setSpatialToolsHost }: RailProps) {
  const { t, tn } = useUiText();
  const { scope, grouping, spatial, categoryCounts, categoryLabels, statusTab, setStatusTab, sort, setSort,
    currentFolder: folder, currentFolderLevelFive: atLimit, currentFolderPath, folderIndex, folderBooksMap,
    folderSubtreeBooksMap, folderTreeRows, setFolderTreeOpen, canOrganize } = data;
  const { activeCustomShelf: saved, leaveCustomShelf, setCustomShelfDialog } = custom;
  const { groupBy, active } = grouping;
  const folderButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const crumbs = useRef<HTMLElement>(null);
  const dismiss = useCallback(() => setMenu(null), [setMenu]);
  const category = useRailDropdown(menu === "category", dismiss);
  const folders = useRailDropdown(menu === "folder", dismiss);
  const more = useRailDropdown(menu === "more", dismiss, moreButton);
  const closeMore = () => {
    moreButton.current?.focus({ preventScroll: true });
    dismiss();
  };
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
      : scope.type === "all" ? t("shelfMain.folders.flat") : t("shelfMain.folders.byFolder");
  const tabs = TABS.map(tab => {
    const selected = statusTab === tab;
    if (!compact && tab === "shelved" && !selected && !categoryCounts.shelved) return null;
    return <button key={tab} type="button" role={compact ? "menuitem" : "tab"} aria-selected={compact ? undefined : selected}
      className={compact ? `shelf-category-menu-item${selected ? " selected" : ""}` : `shelf-capsule-tab${selected ? " active" : ""}`}
      onClick={() => { setStatusTab(tab); dismiss(); }}>
      {tab === "favorites" && <StarIcon filled={selected} />}
      <span>{categoryLabels[tab]}</span><span className="shelf-capsule-count">{categoryCounts[tab]}</span>
    </button>;
  });
  const next = NEXT_DENSITY[density];
  const barClass = `shelf-folder-path-bar${compact ? " is-compact" : ""}`;
  const newChild = atLimit ? t("shelfMain.folder.levelFive.short") : t("shelfMain.folder.newChild");
  const create = () => showDialog({ kind: "create", parentId: folder?.id ?? null });

  return <>
    <nav className="shelf-nav-rail" aria-label={t("shelfMain.nav")}>
      <div className="shelf-nav-rail-left">
        {compact ? (
          <div className="shelf-category-select-wrap" ref={category.wrap}>
            <button className="shelf-category-dropdown-btn" type="button" onClick={() => setMenu(menu === "category" ? null : "category")}
              aria-expanded={menu === "category"} title={t("shelfMain.category.choose")}>
              <span>{t("shelfMain.category.withCount", { label: categoryLabels[statusTab], count: categoryCounts[statusTab] })}</span>
              <ChevronDownIcon />
            </button>
            {category.present && <div ref={category.popover} role="menu"
              className={`shelf-category-popover-menu ui-dropdown-surface${category.closing ? " is-closing" : ""}`}>
              <DropdownBackdrop />
              <div className="ui-dropdown-content">{tabs}</div>
            </div>}
          </div>
        ) : <div className="shelf-capsule-tabs" role="tablist" aria-label={t("shelfMain.category.tabs")}>{tabs}</div>}
        <div className="shelf-folder-dropdown-wrap" ref={folders.wrap}>
          <button ref={folderButton} className={`shelf-folder-dropdown-btn${scope.type === "folder" || (!spatial && groupBy !== "folder") ? " active" : ""}`}
            type="button" onClick={() => setMenu(menu === "folder" ? null : "folder")} aria-expanded={menu === "folder"}
            title={t("shelfMain.folders.choose")}>
            <FolderIcon /><span className="shelf-folder-dropdown-label" title={folder?.name}>{label}</span><ChevronDownIcon />
          </button>
          {folders.present && <div ref={folders.popover}
            className={`shelf-folder-popover-menu ui-dropdown-surface${folders.closing ? " is-closing" : ""}`}>
            <DropdownBackdrop />
            <div className="ui-dropdown-content">
              {MODES.map(([mode, key]) => {
                const byFolder = mode === "folder" || mode === "flat";
                if (spatial && !byFolder) return null;
                const target = mode === "flat" ? "all" : "root";
                const selected = byFolder ? groupBy === "folder" && scope.type === target : groupBy === mode;
                return <button key={mode} type="button" data-group-mode={mode === "flat" ? undefined : mode}
                  className={`shelf-folder-menu-item shelf-folder-menu-mode${selected ? " selected" : ""}`}
                  onClick={() => {
                    if (byFolder || scope.type !== "root") setScope({ type: target });
                    grouping.change(mode === "flat" ? "folder" : mode);
                    dismiss();
                  }}>
                  <span className="shelf-folder-menu-mode-text">
                    <span>{t(`shelfMain.folders.${key}`)}</span><small>{t(`shelfMain.folders.${key}.detail`)}</small>
                  </span>
                  {mode === "flat" && <span className="shelf-capsule-count">{entryCount}</span>}
                </button>;
              })}
              <div className="shelf-folder-menu-divider" />
              {folderTreeRows.length > 0 && <div className="shelf-folder-menu-caption">{t("shelfMain.folders.open")}</div>}
              {folderTreeRows.map(({ node, depth, hasChildren, expanded }) => (
                <div key={node.id} className={`shelf-folder-tree-row${groupBy === "folder" && folder?.id === node.id ? " selected" : ""}`}
                  style={{ paddingLeft: `${depth * 16}px` }}>
                  {hasChildren ? <button className={`shelf-folder-tree-caret${expanded ? " expanded" : ""}`} type="button"
                    aria-label={t(expanded ? "shelfMain.folders.collapse.one" : "shelfMain.folders.expand.one", { name: node.name })}
                    aria-expanded={expanded} onClick={() => setFolderTreeOpen(node.id, !expanded)}><ChevronDownIcon /></button>
                    : <span className="shelf-folder-tree-gap" aria-hidden="true" />}
                  <button className="shelf-folder-menu-item" type="button" onClick={() => {
                    grouping.change("folder");
                    leaveCustomShelf();
                    setScope({ type: "folder", folderId: node.id });
                    dismiss();
                  }}>
                    <span>{node.name}</span><span className="shelf-capsule-count">{folderSubtreeBooksMap.get(node.id)?.length ?? 0}</span>
                  </button>
                </div>
              ))}
              <div className="shelf-folder-menu-divider" />
              <button className="shelf-folder-menu-new-btn" type="button" disabled={atLimit} onClick={() => {
                folderButton.current?.focus({ preventScroll: true });
                dismiss();
                create();
              }}>
                <PlusIcon /><span>{folder ? t("shelfMain.folders.newIn", { name: folder.name }) : t("shelfMain.folders.new")}</span>
              </button>
            </div>
          </div>}
        </div>
      </div>
      {!compact && <div className="shelf-nav-rail-right">
        <div className="shelf-sort-select-container">
          <ShelfSelect value={sort} busy={busy} title={scope.type === "folder" ? t("shelfFolder.modal.sort") : t("shelfMain.sort")}
            options={(["recent", "added", "title", "series", "progress", "rating"] as const).map(value => ({
              value,
              label: value === "rating" ? t("bookReview.sort.myRating") : t(`shelfMain.sort.${value}`),
            }))}
            onChange={val => setSort(val as ShelfSort)} />
        </div>
        {!spatial && <button className="shelf-icon-btn-zen shelf-density-btn" type="button" onClick={() => setDensity(next)}
          title={t("shelfMain.density.tip", { current: t(`shelfMain.density.${density}`), next: t(`shelfMain.density.${next}`) })}>
          {t(`shelfMain.density.${density}`)}
        </button>}
      </div>}
      {compact && spatial && <div className="shelf-nav-rail-spatial-slot" ref={setSpatialToolsHost} />}
    </nav>
    {saved && <div className={barClass} data-custom-shelf-bar={saved.id}>
      <nav className="shelf-folder-path-crumbs" aria-label={t("shelfMain.customShelf.current", { name: saved.name })}>
        <span className="shelf-folder-path-here" aria-current="page" title={saved.name}>{saved.name}</span>
      </nav>
      {!compact && <span className="shelf-folder-path-count">{tn("shelfMain.customShelf.match", data.source.length, { count: data.source.length })}</span>}
      <span className="shelf-folder-path-spacer" />
      <button className="shelf-folder-path-action" type="button" disabled={busy} onClick={() => setCustomShelfDialog({ mode: "edit", shelfId: saved.id })}>
        <EditIcon /><span>{t("shelfMain.customShelf.editAction")}</span>
      </button>
      <button className="shelf-folder-path-action" type="button" disabled={busy} onClick={leaveCustomShelf}>
        <BookLogoIcon /><span>{t("shelfMain.customShelf.backToAll")}</span>
      </button>
    </div>}
    {active ? <ShelfGroupPath group={active} onBack={grouping.back} /> : !saved && folder && <>
      <div className={barClass}>
        <button {...pathDropProps("shelf-folder-path-back", parentId)} type="button"
          onClick={() => setScope(parentId === null ? { type: "root" } : { type: "folder", folderId: parentId })}
          title={t("shelfMain.folder.up")} aria-label={t("shelfMain.folder.up")}><ArrowLeftIcon /></button>
        <nav ref={crumbs} className="shelf-folder-path-crumbs" aria-label={t("shelfMain.folder.path")}>
          <button {...pathDropProps("shelf-folder-path-crumb", null)} type="button" onClick={() => setScope({ type: "root" })}>
            {t("shelfMain.folder.root")}
          </button>
          {currentFolderPath.map(node => <span key={node.id} className="shelf-folder-path-segment">
            <span className="shelf-folder-path-sep" aria-hidden="true">›</span>
            {node.id === folder.id ? <span className="shelf-folder-path-here" aria-current="page" title={node.name}>{node.name}</span>
              : <button {...pathDropProps("shelf-folder-path-crumb", node.id)} type="button"
                onClick={() => setScope({ type: "folder", folderId: node.id })}>{node.name}</button>}
          </span>)}
        </nav>
        {!compact && <span className="shelf-folder-path-count">{folderCount}</span>}
        <span className="shelf-folder-path-spacer" />
        {groupBy === "folder" && !spatial && <button className="shelf-folder-series-toggle" type="button"
          aria-pressed={grouping.folderSeries} onClick={grouping.toggleFolderSeries}>{t("shelfMenu.group.folderSeries")}</button>}
        {!compact && <>
          <button className="shelf-folder-path-action" type="button" onClick={importHere} disabled={busy || importActive}>
            <PlusIcon /><span>{t("shelfFolder.importHere")}</span>
          </button>
          <button className="shelf-folder-path-action" type="button" disabled={busy || atLimit} title={newChild} onClick={create}>
            <PlusIcon /><span>{t("shelfMain.folder.newChild")}</span>
          </button>
        </>}
        <div className="shelf-folder-active-more-wrap" ref={more.wrap}>
          <button ref={moreButton} className="shelf-folder-path-more" type="button" onClick={() => setMenu(menu === "more" ? null : "more")}
            aria-expanded={menu === "more"} aria-haspopup="menu" title={t("shelfMain.folder.actions")} aria-label={t("shelfMain.folder.actions")}>
            <DotsVerticalIcon />
          </button>
          {more.present && <div ref={more.popover} className={`shelf-folder-active-menu ui-dropdown-surface${more.closing ? " is-closing" : ""}`} role="menu">
            <DropdownBackdrop />
            <div className="ui-dropdown-content">
              <button className="shelf-folder-menu-item shelf-folder-menu-compact-only" type="button" disabled={busy || importActive}
                onClick={() => { closeMore(); importHere(); }}><PlusIcon /><span>{t("shelfFolder.importHere")}</span></button>
              <button className="shelf-folder-menu-item shelf-folder-menu-compact-only" type="button" disabled={busy || atLimit}
                onClick={() => { closeMore(); create(); }}><PlusIcon /><span>{newChild}</span></button>
              {canOrganize && <button className="shelf-folder-menu-item" type="button" disabled={busy}
                onClick={() => { closeMore(); showDialog({ kind: "addBooks", folderId: folder.id }); }}>
                <CheckListIcon /><span>{t("shelfFolder.addBooks.open")}</span>
              </button>}
              {exportFolder && <button className="shelf-folder-menu-item" type="button" disabled={bookExportDisabled || !total}
                onClick={() => { closeMore(); exportFolder(folder.id); }}><ExportIcon /><span>{t("bookExport.action")}</span></button>}
              <button className="shelf-folder-menu-item" type="button" onClick={() => { closeMore(); showDialog({ kind: "rename", folderId: folder.id }); }}>
                <EditIcon /><span>{t("shelfMain.folder.rename")}</span>
              </button>
              {canOrganize && <button className="shelf-folder-menu-item" type="button" disabled={busy}
                onClick={() => { closeMore(); showDialog({ kind: "moveFolder", folderId: folder.id }); }}>
                <FolderIcon /><span>{t("shelfMain.folder.move")}</span>
              </button>}
              <button className="shelf-folder-menu-item danger" type="button" onClick={() => { closeMore(); showDialog({ kind: "dissolve", folderId: folder.id }); }}>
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
