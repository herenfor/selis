import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ShelfDropTarget } from "../../features/shelf/shelfDragController";
import { SidebarIndicatorMotionController } from "../../features/shelf/sidebarIndicatorMotion";
import { safeLocalStorage } from "../../platform/safeLocalStorage";
import type { ShelfScope } from "../libraryOrganization";
import { useUiText } from "../localization/UiLanguageProvider";
import { useDismissLayer } from "../useDismissLayer";
import type { ShelfSwitchProps } from "./chrome";
import { BookLogoIcon, ChevronDownIcon, EditIcon, FolderIcon, LockIcon, PlusIcon, SettingsIcon } from "./icons";
import type { ShowDialog } from "./ShelfOverlays";
import type { CustomShelves } from "./types";
import type { ShelfData } from "./useShelfDataProjection";
import "./shelfSidebar.css";

/** 自定义书架子文件夹树的行数据结构。 */
export interface CustomShelfSubfolderItem {
  readonly id: string;
  readonly name: string;
  readonly depth: number;
  readonly count?: number;
  readonly hasChildren?: boolean;
  readonly expanded?: boolean;
}

/** 自定义书架子文件夹树的配置与回调接口。 */
export interface CustomShelfSubfoldersProps {
  readonly rowsByShelfId?: ReadonlyMap<string, readonly CustomShelfSubfolderItem[]>;
  readonly activeSubfolderId?: string | null;
  onSelectSubfolder?(shelfId: string, subfolderId: string): void;
  onToggleSubfolder?(shelfId: string, subfolderId: string, expanded: boolean): void;
  onCreateSubfolder?(shelfId: string): void;
}

export interface ShelfSidebarProps {
  open: boolean;
  drawer: boolean;
  sidebarRef: RefObject<HTMLElement>;
  scrimRef: RefObject<HTMLDivElement>;
  onCloseDrawer(): void;
  data: ShelfData;
  custom: CustomShelves;
  shelfSwitch?: ShelfSwitchProps;
  libraryCount?: number;
  isPrivateSpace: boolean;
  busy: boolean;
  dragging: boolean;
  dropTarget: ShelfDropTarget;
  setScope(scope: ShelfScope): void;
  showDialog: ShowDialog;
  openSettings(): void;
  settingsAttention?: boolean;
  /** 自定义书架下属子文件夹树（未传或空时跳过渲染）。 */
  customShelfSubfolders?: CustomShelfSubfoldersProps;
}

const PRESSABLE_ROW_SELECTOR = [
  ".shelf-sidebar-row",
  ".shelf-sidebar-tree-row",
  ".shelf-sidebar-custom-row",
  ".shelf-sidebar-space-row",
  ".shelf-sidebar-action-btn",
  ".shelf-sidebar-settings-btn",
].join(", ");

const PRESS_EXCLUDED_CONTROL_SELECTOR = [
  ".shelf-sidebar-tree-caret",
  ".shelf-sidebar-section-toggle",
  ".shelf-sidebar-edit-btn",
  ".shelf-sidebar-lock-btn",
  ".shelf-sidebar-section-add",
].join(", ");

const ROW_PRIMARY_BUTTON_SELECTOR = [
  ".shelf-sidebar-all-btn",
  ".shelf-sidebar-tree-btn",
  ".shelf-sidebar-custom-btn",
  ".shelf-sidebar-space-btn",
].join(", ");

export const SIDEBAR_GROUPS_EXPANDED_KEY = "epub_shelf_sidebar_groups_expanded";
export const SIDEBAR_CUSTOM_SHELVES_SECTION_KEY = "section:custom-shelves";
export const SIDEBAR_MAX_INDENT_DEPTH = 4;
export const SIDEBAR_INDENT_STEP_PX = 10;

const EMPTY_FOLDER_TREE_ROWS: ShelfData["folderTreeRows"] = [];

export function sidebarTreeIndentDepth(depth: number, offset = 0): number {
  const normalized = Number.isFinite(depth) ? Math.max(0, Math.floor(depth)) + offset : offset;
  return Math.min(normalized, SIDEBAR_MAX_INDENT_DEPTH);
}

function readSidebarGroupsExpanded(): Record<string, boolean> {
  try {
    const raw = safeLocalStorage.getItem(SIDEBAR_GROUPS_EXPANDED_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "boolean") out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

export function ShelfSidebar({
  open,
  drawer,
  sidebarRef,
  scrimRef,
  onCloseDrawer,
  data,
  custom,
  shelfSwitch,
  libraryCount,
  isPrivateSpace,
  busy,
  dragging,
  dropTarget,
  setScope,
  showDialog,
  openSettings,
  settingsAttention,
  customShelfSubfolders,
}: ShelfSidebarProps) {
  const { t } = useUiText();
  const { scope, currentFolder, folderTreeRows, libraryFolderTreeRows, setFolderTreeOpen, folderSubtreeBooksMap, libraryFolderSubtreeBooksMap, canOrganize, grouping } = data;
  const mainFolderTreeRows = isPrivateSpace ? EMPTY_FOLDER_TREE_ROWS : (libraryFolderTreeRows ?? folderTreeRows);
  const mainFolderSubtreeBooksMap = libraryFolderSubtreeBooksMap ?? folderSubtreeBooksMap;
  const privateFolderTreeRows = isPrivateSpace ? folderTreeRows : EMPTY_FOLDER_TREE_ROWS;
  const { customShelves, activeCustomShelfId, customShelfCounts, enterCustomShelf, leaveCustomShelf, setCustomShelfDialog } = custom;

  const scrollRef = useRef<HTMLElement>(null);
  const activeBarRef = useRef<HTMLSpanElement>(null);
  const [indicatorMotion] = useState(() => new SidebarIndicatorMotionController());
  const [groupsExpanded, setGroupsExpanded] = useState<Record<string, boolean>>(readSidebarGroupsExpanded);
  // 隐私书架文件夹树折叠态仅留存内存组件态，严禁写入 localStorage。
  const [privateExpanded, setPrivateExpanded] = useState(true);

  useEffect(() => {
    if (!isPrivateSpace) setPrivateExpanded(true);
  }, [isPrivateSpace]);

  const isGroupExpanded = (groupKey: string) => groupsExpanded[groupKey] !== false;
  const toggleGroupExpanded = (groupKey: string) => {
    setGroupsExpanded((prev) => {
      const nextExpanded = prev[groupKey] === false;
      const next = { ...prev, [groupKey]: nextExpanded };
      safeLocalStorage.setItem(SIDEBAR_GROUPS_EXPANDED_KEY, JSON.stringify(next));
      return next;
    });
  };

  useDismissLayer(drawer && open, onCloseDrawer, "panel");

  useEffect(() => {
    const el = sidebarRef.current as (HTMLElement & { inert?: boolean }) | null;
    if (el && "inert" in el) el.inert = !open;
  }, [open, sidebarRef]);

  useEffect(() => {
    indicatorMotion.revive();
    return () => indicatorMotion.dispose();
  }, [indicatorMotion]);

  // 触屏与桌面统一按压瞬时底色反馈（仅按压期出现，松手/移出/取消立即退去，零额外 React 重渲染）。
  useEffect(() => {
    const aside = sidebarRef.current;
    if (!aside) return;

    let pressedRow: HTMLElement | null = null;
    const clearPressed = () => {
      if (!pressedRow) return;
      const prev = pressedRow;
      pressedRow = null;
      prev.removeEventListener("pointerleave", clearPressed);
      delete prev.dataset.pressed;
    };

    if (busy || !open) {
      clearPressed();
      return;
    }

    const onPointerDown = (event: PointerEvent) => {
      if (event.isPrimary === false) return;
      if (event.pointerType === "mouse" && typeof event.button === "number" && event.button !== 0) return;
      const rawTarget = event.target;
      if (!rawTarget || typeof (rawTarget as Element).closest !== "function") return;
      const target = rawTarget as Element;
      if (target.closest(PRESS_EXCLUDED_CONTROL_SELECTOR)) return;

      const row = target.closest<HTMLElement>(PRESSABLE_ROW_SELECTOR);
      if (!row || !aside.contains(row)) return;

      const primaryBtn = row.tagName === "BUTTON"
        ? (row as HTMLButtonElement)
        : row.querySelector<HTMLButtonElement>(ROW_PRIMARY_BUTTON_SELECTOR);
      if (primaryBtn?.disabled) return;

      clearPressed();
      pressedRow = row;
      row.dataset.pressed = "true";
      row.addEventListener("pointerleave", clearPressed);
    };

    aside.addEventListener("pointerdown", onPointerDown);
    aside.addEventListener("pointerup", clearPressed);
    aside.addEventListener("pointercancel", clearPressed);
    window.addEventListener("pointerup", clearPressed);
    window.addEventListener("pointercancel", clearPressed);
    window.addEventListener("blur", clearPressed);

    return () => {
      clearPressed();
      aside.removeEventListener("pointerdown", onPointerDown);
      aside.removeEventListener("pointerup", clearPressed);
      aside.removeEventListener("pointercancel", clearPressed);
      window.removeEventListener("pointerup", clearPressed);
      window.removeEventListener("pointercancel", clearPressed);
      window.removeEventListener("blur", clearPressed);
    };
  }, [sidebarRef, busy, open]);

  function sidebarDropProps(className: string, folderId: string | null) {
    if (!dragging) return { className };
    const matched = folderId === null
      ? dropTarget?.type === "root"
      : dropTarget?.type === "folder" && dropTarget.id === folderId;
    return {
      className: matched ? `${className} is-drop-target` : className,
      "data-shelf-target": folderId === null ? "root" : "folder",
      "data-folder-id": folderId ?? undefined,
    };
  }

  const effectiveActiveCustomShelfId = isPrivateSpace ? null : activeCustomShelfId;
  const customSubfolderRows = customShelfSubfolders?.rowsByShelfId;
  const activeCustomSubfolderId = effectiveActiveCustomShelfId
    ? (customShelfSubfolders?.activeSubfolderId ?? null)
    : null;
  const activeFolderId = !effectiveActiveCustomShelfId && scope.type === "folder"
    ? (currentFolder?.id ?? scope.folderId)
    : null;
  const allBooksActive = !isPrivateSpace && !effectiveActiveCustomShelfId && activeFolderId === null;
  const hasMainFolders = mainFolderTreeRows.length > 0;
  const allBooksExpanded = isGroupExpanded("all-books");
  const allBooksHasActiveChild = !isPrivateSpace && hasMainFolders && !allBooksExpanded && activeFolderId !== null;
  const hasCustomShelves = customShelves.length > 0;
  const customShelvesExpanded = isGroupExpanded(SIDEBAR_CUSTOM_SHELVES_SECTION_KEY);
  const customShelvesSectionHasActiveChild = Boolean(
    !isPrivateSpace && hasCustomShelves && !customShelvesExpanded && effectiveActiveCustomShelfId !== null,
  );
  const activeCustomShelfHasSubfolders = Boolean(
    effectiveActiveCustomShelfId && (customSubfolderRows?.get(effectiveActiveCustomShelfId)?.length ?? 0) > 0,
  );
  const activeCustomShelfHasActiveChild = Boolean(
    effectiveActiveCustomShelfId &&
      activeCustomSubfolderId !== null &&
      activeCustomShelfHasSubfolders &&
      !isGroupExpanded(`custom:${effectiveActiveCustomShelfId}`),
  );
  const hasPrivateFolders = isPrivateSpace && privateFolderTreeRows.length > 0;
  const privateHasActiveChild = hasPrivateFolders && !privateExpanded && activeFolderId !== null;
  const showNewFolder = !isPrivateSpace && canOrganize;
  const showSpaces = Boolean(shelfSwitch && shelfSwitch.spaces.length > 0);

  const activeIndicatorKey = effectiveActiveCustomShelfId
    ? (customShelvesSectionHasActiveChild
      ? SIDEBAR_CUSTOM_SHELVES_SECTION_KEY
      : activeCustomSubfolderId && !activeCustomShelfHasActiveChild
        ? `custom-sub:${effectiveActiveCustomShelfId}:${activeCustomSubfolderId}`
        : `custom:${effectiveActiveCustomShelfId}`)
    : activeFolderId
      ? (isPrivateSpace
        ? (privateHasActiveChild ? "space:private" : `folder:${activeFolderId}`)
        : (allBooksHasActiveChild ? "all-books" : `folder:${activeFolderId}`))
      : allBooksActive
        ? "all-books"
        : isPrivateSpace
          ? "space:private"
          : shelfSwitch?.active
            ? `space:${shelfSwitch.active}`
            : null;

  const prevIndicatorSyncRef = useRef<{ activeKey: string | null; open: boolean; drawer: boolean }>({
    activeKey: null,
    open: false,
    drawer,
  });

  useLayoutEffect(() => {
    const prev = prevIndicatorSyncRef.current;
    prevIndicatorSyncRef.current = { activeKey: activeIndicatorKey, open, drawer };

    const scrollEl = scrollRef.current;
    const barEl = activeBarRef.current;
    if (!scrollEl || !barEl || !open) return;

    const target = scrollEl.querySelector<HTMLElement>('[data-sidebar-active="true"]');
    const switchedActive = prev.activeKey !== null && prev.activeKey !== activeIndicatorKey;
    const immediate = !prev.open || prev.drawer !== drawer || !switchedActive;
    indicatorMotion.animateTo(scrollEl, barEl, target, immediate);
  }, [
    activeIndicatorKey,
    open,
    drawer,
    folderTreeRows,
    mainFolderTreeRows,
    privateFolderTreeRows,
    privateExpanded,
    customShelves,
    customSubfolderRows,
    groupsExpanded,
    showSpaces,
    isPrivateSpace,
    indicatorMotion,
  ]);

  useEffect(() => {
    if (!open) return;
    const scrollEl = scrollRef.current;
    if (!scrollEl) return;

    const syncImmediate = () => {
      const curScroll = scrollRef.current;
      const curBar = activeBarRef.current;
      if (!curScroll || !curBar) return;
      const target = curScroll.querySelector<HTMLElement>('[data-sidebar-active="true"]');
      indicatorMotion.animateTo(curScroll, curBar, target, true);
    };

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver === "function") {
      ro = new ResizeObserver(syncImmediate);
      ro.observe(scrollEl);
    }
    window.addEventListener("resize", syncImmediate, { passive: true });
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", syncImmediate);
    };
  }, [open, indicatorMotion]);

  function closeIfDrawer() {
    if (drawer) onCloseDrawer();
  }

  function handleSelectAllBooks() {
    if (isPrivateSpace && shelfSwitch && shelfSwitch.active !== "library") {
      shelfSwitch.onSelect("library");
    }
    leaveCustomShelf();
    if (grouping.active) grouping.back();
    setScope({ type: "root" });
    closeIfDrawer();
  }

  function handleSelectFolder(folderId: string) {
    leaveCustomShelf();
    if (grouping.active) grouping.back();
    setScope({ type: "folder", folderId });
    closeIfDrawer();
  }

  function handleCreateFolder() {
    showDialog({ kind: "create", parentId: null, shelfId: null });
    closeIfDrawer();
  }

  function handleSelectCustomShelf(shelfId: string) {
    if (isPrivateSpace && shelfSwitch && shelfSwitch.active !== "library") {
      shelfSwitch.onSelect("library");
    }
    enterCustomShelf(shelfId);
    closeIfDrawer();
  }

  function handleCreateCustomShelf() {
    setCustomShelfDialog({ mode: "create" });
    closeIfDrawer();
  }

  function handleOpenSettings() {
    openSettings();
    closeIfDrawer();
  }

  const sidebarClass = [
    "shelf-sidebar",
    drawer ? "is-drawer" : "is-docked",
    !open ? "is-collapsed" : "",
    dragging ? "is-dragging" : "",
  ].filter(Boolean).join(" ");

  const allBooksRowClass = [
    "shelf-sidebar-row",
    allBooksActive ? "is-active" : "",
    allBooksHasActiveChild ? "has-active-child" : "",
    hasMainFolders ? "has-caret" : "",
  ].filter(Boolean).join(" ");

  function renderFolderTreeRows(
    rows: ShelfData["folderTreeRows"],
    booksMap: ShelfData["folderSubtreeBooksMap"],
    allowDrop: boolean,
  ) {
    return rows.map(({ node, depth, hasChildren, expanded }) => {
      const selected = activeFolderId === node.id;
      const count = booksMap.get(node.id)?.length ?? 0;
      const rowClass = `shelf-sidebar-tree-row${selected ? " is-active" : ""}`;
      const indentDepth = sidebarTreeIndentDepth(depth);
      return (
        <div
          key={node.id}
          {...(allowDrop ? sidebarDropProps(rowClass, node.id) : { className: rowClass })}
          data-sidebar-item=""
          data-sidebar-folder-id={node.id}
          data-sidebar-active={activeIndicatorKey === `folder:${node.id}` ? "true" : undefined}
          data-depth={indentDepth}
          style={{ paddingLeft: `${indentDepth * SIDEBAR_INDENT_STEP_PX}px` }}
        >
          {hasChildren ? (
            <button
              type="button"
              className={`shelf-sidebar-tree-caret${expanded ? " is-expanded" : ""}`}
              aria-label={t(
                expanded ? "shelfMain.folders.collapse.one" : "shelfMain.folders.expand.one",
                { name: node.name },
              )}
              aria-expanded={expanded}
              onClick={(event) => {
                event.stopPropagation();
                setFolderTreeOpen(node.id, !expanded);
              }}
            >
              <ChevronDownIcon />
            </button>
          ) : (
            <span className="shelf-sidebar-tree-gap" aria-hidden="true" />
          )}
          <button
            type="button"
            className="shelf-sidebar-tree-btn"
            aria-current={selected ? "page" : undefined}
            disabled={busy}
            title={node.name}
            onClick={() => handleSelectFolder(node.id)}
          >
            <span className="shelf-sidebar-folder-icon" aria-hidden="true">
              <FolderIcon />
            </span>
            <span className="shelf-sidebar-item-label">{node.name}</span>
            <span className="shelf-sidebar-item-count">{count}</span>
          </button>
        </div>
      );
    });
  }

  return (
    <>
      {drawer && (
        <div
          ref={scrimRef}
          className={`shelf-sidebar-scrim${open ? " is-open" : ""}`}
          aria-hidden="true"
          onClick={onCloseDrawer}
        />
      )}
      <aside
        ref={sidebarRef}
        className={sidebarClass}
        aria-label={t("shelfMain.sidebar.myLibrary")}
        aria-hidden={!open || undefined}
      >
        <nav ref={scrollRef} className="shelf-sidebar-scroll" aria-label={t("shelfMain.sidebar.myLibrary")}>
          <span ref={activeBarRef} className="shelf-sidebar-active-bar" aria-hidden="true" />

          {/* 分区 1：我的藏书（全部藏书 + 真实文件夹树） */}
          <section className="shelf-sidebar-section" aria-label={t("shelfMain.sidebar.myLibrary")}>
            <div className="shelf-sidebar-section-head" data-sidebar-item="">
              <span className="shelf-sidebar-section-title">{t("shelfMain.sidebar.myLibrary")}</span>
            </div>

            <div
              {...(isPrivateSpace || effectiveActiveCustomShelfId ? { className: allBooksRowClass } : sidebarDropProps(allBooksRowClass, null))}
              data-sidebar-item=""
              data-sidebar-entry="all-books"
              data-sidebar-active={activeIndicatorKey === "all-books" ? "true" : undefined}
            >
              {hasMainFolders && (
                <button
                  type="button"
                  className={`shelf-sidebar-tree-caret${allBooksExpanded ? " is-expanded" : ""}`}
                  aria-label={t(
                    allBooksExpanded ? "shelfMain.folders.collapse.one" : "shelfMain.folders.expand.one",
                    { name: t("shelfMain.sidebar.allBooks") },
                  )}
                  aria-expanded={allBooksExpanded}
                  onClick={(event) => {
                    event.stopPropagation();
                    toggleGroupExpanded("all-books");
                  }}
                >
                  <ChevronDownIcon />
                </button>
              )}
              <button
                type="button"
                className="shelf-sidebar-all-btn"
                aria-current={allBooksActive ? "page" : undefined}
                disabled={busy}
                title={t("shelfMain.sidebar.allBooks")}
                onClick={handleSelectAllBooks}
              >
                <span className="shelf-sidebar-item-label">{t("shelfMain.sidebar.allBooks")}</span>
                {!isPrivateSpace && libraryCount !== undefined && (
                  <span className="shelf-sidebar-item-count">{libraryCount}</span>
                )}
              </button>
            </div>

            {hasMainFolders && allBooksExpanded && (
              <div className="shelf-sidebar-tree" role="group" aria-label={t("shelfMain.folders.open")}>
                {renderFolderTreeRows(mainFolderTreeRows, mainFolderSubtreeBooksMap, !effectiveActiveCustomShelfId)}
              </div>
            )}

            {showNewFolder && (
              <button
                type="button"
                className="shelf-sidebar-action-btn"
                data-sidebar-item=""
                data-sidebar-action="new-folder"
                disabled={busy}
                onClick={handleCreateFolder}
              >
                <span className="shelf-sidebar-action-icon" aria-hidden="true"><PlusIcon /></span>
                <span className="shelf-sidebar-item-label">{t("shelfMain.sidebar.newFolder")}</span>
              </button>
            )}
          </section>

          {/* 分区 2：自定义书架（非隐私空间时显示） */}
          {!isPrivateSpace && (
            <section className="shelf-sidebar-section" aria-label={t("shelfMain.sidebar.customShelves")}>
              <div
                className={[
                  "shelf-sidebar-section-head",
                  hasCustomShelves ? "is-collapsible" : "",
                  customShelvesSectionHasActiveChild ? "has-active-child" : "",
                ].filter(Boolean).join(" ")}
                data-sidebar-item=""
                data-sidebar-section="custom-shelves"
                data-sidebar-active={activeIndicatorKey === SIDEBAR_CUSTOM_SHELVES_SECTION_KEY ? "true" : undefined}
              >
                {hasCustomShelves ? (
                  <button
                    type="button"
                    className={`shelf-sidebar-section-toggle${customShelvesExpanded ? " is-expanded" : ""}`}
                    aria-expanded={customShelvesExpanded}
                    aria-label={t(
                      customShelvesExpanded ? "shelfMain.folders.collapse.one" : "shelfMain.folders.expand.one",
                      { name: t("shelfMain.sidebar.customShelves") },
                    )}
                    title={t("shelfMain.sidebar.customShelves")}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleGroupExpanded(SIDEBAR_CUSTOM_SHELVES_SECTION_KEY);
                    }}
                  >
                    <ChevronDownIcon />
                    <span className="shelf-sidebar-section-title">{t("shelfMain.sidebar.customShelves")}</span>
                    {!customShelvesExpanded && (
                      <span className="shelf-sidebar-section-count">{customShelves.length}</span>
                    )}
                  </button>
                ) : (
                  <span className="shelf-sidebar-section-title">{t("shelfMain.sidebar.customShelves")}</span>
                )}
                <button
                  type="button"
                  className="shelf-sidebar-section-add"
                  data-sidebar-action="new-shelf"
                  disabled={busy}
                  aria-label={t("shelfMain.sidebar.newShelf")}
                  title={t("shelfMain.sidebar.newShelf")}
                  onClick={handleCreateCustomShelf}
                >
                  <PlusIcon />
                </button>
              </div>

              {customShelvesExpanded && customShelves.map((shelf) => {
                const selected = effectiveActiveCustomShelfId === shelf.id && !activeCustomSubfolderId;
                const count = customShelfCounts?.get(shelf.id);
                const subfolders = customSubfolderRows?.get(shelf.id);
                const hasSubfolders = Boolean(subfolders && subfolders.length > 0);
                const shelfGroupKey = `custom:${shelf.id}`;
                const shelfExpanded = isGroupExpanded(shelfGroupKey);
                const shelfHasActiveChild = Boolean(
                  hasSubfolders && !shelfExpanded && effectiveActiveCustomShelfId === shelf.id && activeCustomSubfolderId !== null,
                );
                const customRowClass = [
                  "shelf-sidebar-custom-row",
                  selected ? "is-active" : "",
                  shelfHasActiveChild ? "has-active-child" : "",
                  hasSubfolders ? "has-caret" : "",
                ].filter(Boolean).join(" ");
                return (
                  <div key={shelf.id} className="shelf-sidebar-custom-group">
                    <div
                      {...(effectiveActiveCustomShelfId === shelf.id ? sidebarDropProps(customRowClass, null) : { className: customRowClass })}
                      data-sidebar-item=""
                      data-sidebar-custom-shelf={shelf.id}
                      data-sidebar-active={activeIndicatorKey === `custom:${shelf.id}` ? "true" : undefined}
                    >
                      {hasSubfolders && (
                        <button
                          type="button"
                          className={`shelf-sidebar-tree-caret${shelfExpanded ? " is-expanded" : ""}`}
                          aria-label={t(
                            shelfExpanded ? "shelfMain.folders.collapse.one" : "shelfMain.folders.expand.one",
                            { name: shelf.name },
                          )}
                          aria-expanded={shelfExpanded}
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleGroupExpanded(shelfGroupKey);
                          }}
                        >
                          <ChevronDownIcon />
                        </button>
                      )}
                      <button
                        type="button"
                        className="shelf-sidebar-custom-btn"
                        aria-current={selected ? "page" : undefined}
                        disabled={busy}
                        title={shelf.name}
                        onClick={() => handleSelectCustomShelf(shelf.id)}
                      >
                        <span className="shelf-sidebar-item-label">{shelf.name}</span>
                        {count !== undefined && <span className="shelf-sidebar-item-count">{count}</span>}
                      </button>
                      <button
                        type="button"
                        className="shelf-sidebar-edit-btn"
                        disabled={busy}
                        aria-label={t("shelfMain.customShelf.edit")}
                        title={t("shelfMain.customShelf.edit")}
                        onClick={(event) => {
                          event.stopPropagation();
                          setCustomShelfDialog({ mode: "edit", shelfId: shelf.id });
                          closeIfDrawer();
                        }}
                      >
                        <EditIcon />
                      </button>
                    </div>
                    {hasSubfolders && shelfExpanded && subfolders && (
                      <div className="shelf-sidebar-tree shelf-sidebar-custom-subfolders" role="group" aria-label={shelf.name}>
                        {subfolders.map((sub) => {
                          const subSelected = effectiveActiveCustomShelfId === shelf.id && activeCustomSubfolderId === sub.id;
                          const subRowClass = `shelf-sidebar-tree-row${subSelected ? " is-active" : ""}`;
                          const subIndentDepth = sidebarTreeIndentDepth(sub.depth, 1);
                          return (
                            <div
                              key={sub.id}
                              {...(effectiveActiveCustomShelfId === shelf.id ? sidebarDropProps(subRowClass, sub.id) : { className: subRowClass })}
                              data-sidebar-item=""
                              data-sidebar-custom-subfolder={sub.id}
                              data-sidebar-active={activeIndicatorKey === `custom-sub:${shelf.id}:${sub.id}` ? "true" : undefined}
                              data-depth={subIndentDepth}
                              style={{ paddingLeft: `${subIndentDepth * SIDEBAR_INDENT_STEP_PX}px` }}
                            >
                              {sub.hasChildren ? (
                                <button
                                  type="button"
                                  className={`shelf-sidebar-tree-caret${sub.expanded ? " is-expanded" : ""}`}
                                  aria-label={t(
                                    sub.expanded ? "shelfMain.folders.collapse.one" : "shelfMain.folders.expand.one",
                                    { name: sub.name },
                                  )}
                                  aria-expanded={Boolean(sub.expanded)}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    customShelfSubfolders?.onToggleSubfolder?.(shelf.id, sub.id, !sub.expanded);
                                  }}
                                >
                                  <ChevronDownIcon />
                                </button>
                              ) : (
                                <span className="shelf-sidebar-tree-gap" aria-hidden="true" />
                              )}
                              <button
                                type="button"
                                className="shelf-sidebar-tree-btn"
                                aria-current={subSelected ? "page" : undefined}
                                disabled={busy}
                                title={sub.name}
                                onClick={() => {
                                  customShelfSubfolders?.onSelectSubfolder?.(shelf.id, sub.id);
                                  closeIfDrawer();
                                }}
                              >
                                <span className="shelf-sidebar-folder-icon" aria-hidden="true">
                                  <FolderIcon />
                                </span>
                                <span className="shelf-sidebar-item-label">{sub.name}</span>
                                {sub.count !== undefined && <span className="shelf-sidebar-item-count">{sub.count}</span>}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {effectiveActiveCustomShelfId === shelf.id && showNewFolder && customShelfSubfolders?.onCreateSubfolder && (
                      <button
                        type="button"
                        className="shelf-sidebar-action-btn shelf-sidebar-custom-new-folder"
                        data-sidebar-item=""
                        data-sidebar-action={`new-custom-folder:${shelf.id}`}
                        disabled={busy}
                        style={{ paddingLeft: "22px" }}
                        onClick={() => {
                          customShelfSubfolders.onCreateSubfolder?.(shelf.id);
                          closeIfDrawer();
                        }}
                      >
                        <span className="shelf-sidebar-action-icon" aria-hidden="true"><PlusIcon /></span>
                        <span className="shelf-sidebar-item-label">{t("shelfMain.sidebar.newFolder")}</span>
                      </button>
                    )}
                  </div>
                );
              })}

              {customShelves.length === 0 && (
                <button
                  type="button"
                  className="shelf-sidebar-action-btn"
                  data-sidebar-item=""
                  data-sidebar-action="new-shelf-empty"
                  disabled={busy}
                  onClick={handleCreateCustomShelf}
                >
                  <span className="shelf-sidebar-action-icon" aria-hidden="true"><PlusIcon /></span>
                  <span className="shelf-sidebar-item-label">{t("shelfMain.sidebar.newShelf")}</span>
                </button>
              )}
            </section>
          )}

          {/* 分区 3：空间（隐私书架等） */}
          {showSpaces && shelfSwitch && (
            <section className="shelf-sidebar-section" aria-label={t("shelfMain.sidebar.spaces")}>
              <div className="shelf-sidebar-section-head" data-sidebar-item="">
                <span className="shelf-sidebar-section-title">{t("shelfMain.sidebar.spaces")}</span>
              </div>
              {shelfSwitch.spaces.map((kind) => {
                const isPrivate = kind === "private";
                const isCurrentSpace = shelfSwitch.active === kind || (isPrivate && isPrivateSpace);
                const showPrivateTree = isPrivate && isPrivateSpace;
                const spaceHasFolders = showPrivateTree && hasPrivateFolders;
                const spaceHasActiveChild = spaceHasFolders && !privateExpanded && activeFolderId !== null;
                const active = isCurrentSpace && activeFolderId === null && !effectiveActiveCustomShelfId;
                const label = isPrivate ? t("shelfMain.space.private") : t("shelfMain.brand");
                const tip = isCurrentSpace
                  ? label
                  : isPrivate
                    ? (shelfSwitch.privateConfigured ? t("shelfMain.space.private.locked") : t("shelfMain.space.private.setup"))
                    : label;
                const spaceRowClass = [
                  "shelf-sidebar-space-row",
                  active ? "is-active" : "",
                  spaceHasActiveChild ? "has-active-child" : "",
                  spaceHasFolders ? "has-caret" : "",
                ].filter(Boolean).join(" ");
                return (
                  <div key={kind} className="shelf-sidebar-space-group">
                    <div
                      {...(showPrivateTree ? sidebarDropProps(spaceRowClass, null) : { className: spaceRowClass })}
                      data-sidebar-item=""
                      data-sidebar-space={kind}
                      data-sidebar-active={activeIndicatorKey === `space:${kind}` ? "true" : undefined}
                    >
                      {spaceHasFolders && (
                        <button
                          type="button"
                          className={`shelf-sidebar-tree-caret${privateExpanded ? " is-expanded" : ""}`}
                          aria-label={t(
                            privateExpanded ? "shelfMain.folders.collapse.one" : "shelfMain.folders.expand.one",
                            { name: t("shelfMain.space.private") },
                          )}
                          aria-expanded={privateExpanded}
                          onClick={(event) => {
                            event.stopPropagation();
                            setPrivateExpanded((prev) => !prev);
                          }}
                        >
                          <ChevronDownIcon />
                        </button>
                      )}
                      <button
                        type="button"
                        className="shelf-sidebar-space-btn"
                        aria-current={active ? "page" : undefined}
                        disabled={busy}
                        title={tip}
                        onClick={() => {
                          if (shelfSwitch.active !== kind) {
                            shelfSwitch.onSelect(kind);
                          } else {
                            if (grouping.active) grouping.back();
                            if (scope.type !== "root") setScope({ type: "root" });
                          }
                          closeIfDrawer();
                        }}
                      >
                        <span className="shelf-sidebar-item-icon" aria-hidden="true">
                          {isPrivate ? <LockIcon /> : <BookLogoIcon />}
                        </span>
                        <span className="shelf-sidebar-item-label">{label}</span>
                      </button>
                      {isPrivate && isCurrentSpace && (
                        <button
                          type="button"
                          className="shelf-sidebar-lock-btn"
                          disabled={busy}
                          title={t("shelfMain.space.lock.tip")}
                          aria-label={t("shelfMain.space.lock")}
                          onClick={(event) => {
                            event.stopPropagation();
                            shelfSwitch.onLock();
                            closeIfDrawer();
                          }}
                        >
                          {t("shelfMain.space.lock")}
                        </button>
                      )}
                    </div>
                    {spaceHasFolders && privateExpanded && (
                      <div
                        className="shelf-sidebar-tree shelf-sidebar-private-folders"
                        role="group"
                        aria-label={t("shelfMain.space.private")}
                      >
                        {renderFolderTreeRows(privateFolderTreeRows, folderSubtreeBooksMap, true)}
                      </div>
                    )}
                    {showPrivateTree && canOrganize && (
                      <button
                        type="button"
                        className="shelf-sidebar-action-btn"
                        data-sidebar-item=""
                        data-sidebar-action="new-private-folder"
                        disabled={busy}
                        onClick={handleCreateFolder}
                      >
                        <span className="shelf-sidebar-action-icon" aria-hidden="true"><PlusIcon /></span>
                        <span className="shelf-sidebar-item-label">{t("shelfMain.sidebar.newFolder")}</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </section>
          )}
        </nav>

        {/* 底部固定区：应用设置 */}
        <div className="shelf-sidebar-footer" data-sidebar-item="">
          <button
            type="button"
            className="shelf-sidebar-settings-btn"
            data-sidebar-action="settings"
            aria-label={t("shelfSettings.title")}
            aria-haspopup="dialog"
            disabled={busy}
            title={t("shelfMain.sidebar.settings")}
            onClick={handleOpenSettings}
          >
            <span className="shelf-sidebar-item-icon" aria-hidden="true"><SettingsIcon /></span>
            <span className="shelf-sidebar-item-label">{t("shelfMain.sidebar.settings")}</span>
            {settingsAttention && <span className="shelf-sidebar-attention-dot" aria-hidden="true" />}
          </button>
        </div>
      </aside>
    </>
  );
}
