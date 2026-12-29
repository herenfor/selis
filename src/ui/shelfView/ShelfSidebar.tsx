import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ShelfDropTarget } from "../../features/shelf/shelfDragController";
import { SidebarIndicatorMotionController } from "../../features/shelf/sidebarIndicatorMotion";
import type { ShelfScope } from "../libraryOrganization";
import { useUiText } from "../localization/UiLanguageProvider";
import { uiMotionReduced } from "../motionPreference";
import { useDismissLayer } from "../useDismissLayer";
import type { ShelfSwitchProps } from "./chrome";
import { BookLogoIcon, ChevronDownIcon, EditIcon, FolderIcon, LockIcon, PlusIcon, SettingsIcon } from "./icons";
import type { ShowDialog } from "./ShelfOverlays";
import type { CustomShelves } from "./types";
import type { ShelfData } from "./useShelfDataProjection";
import "./shelfSidebar.css";

/** 预留给后续自定义书架子文件夹树的行数据结构。 */
export interface CustomShelfSubfolderItem {
  readonly id: string;
  readonly name: string;
  readonly depth: number;
  readonly count?: number;
  readonly hasChildren?: boolean;
  readonly expanded?: boolean;
}

/** 预留给后续自定义书架子文件夹树的可选扩展接口（完全向后兼容）。 */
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
  libraryCount: number;
  isPrivateSpace: boolean;
  busy: boolean;
  dragging: boolean;
  dropTarget: ShelfDropTarget;
  setScope(scope: ShelfScope): void;
  showDialog: ShowDialog;
  openSettings(): void;
  settingsAttention?: boolean;
  /** 预留给自定义书架下属子文件夹树的可选接口，未传时不渲染。 */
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
  ".shelf-sidebar-edit-btn",
  ".shelf-sidebar-lock-btn",
  ".shelf-sidebar-section-add",
].join(", ");

const ROW_PRIMARY_BUTTON_SELECTOR = [
  ".shelf-sidebar-tree-btn",
  ".shelf-sidebar-custom-btn",
  ".shelf-sidebar-space-btn",
].join(", ");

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
  const mainFolderTreeRows = libraryFolderTreeRows ?? folderTreeRows;
  const mainFolderSubtreeBooksMap = libraryFolderSubtreeBooksMap ?? folderSubtreeBooksMap;
  const { customShelves, activeCustomShelfId, customShelfCounts, enterCustomShelf, leaveCustomShelf, setCustomShelfDialog } = custom;

  const scrollRef = useRef<HTMLElement>(null);
  const activeBarRef = useRef<HTMLSpanElement>(null);
  const [indicatorMotion] = useState(() => new SidebarIndicatorMotionController());

  useDismissLayer(drawer && open, onCloseDrawer, "panel");

  useEffect(() => {
    const el = sidebarRef.current as (HTMLElement & { inert?: boolean }) | null;
    if (el && "inert" in el) el.inert = !open;
  }, [open, sidebarRef]);

  useEffect(() => {
    indicatorMotion.revive();
    return () => indicatorMotion.dispose();
  }, [indicatorMotion]);

  useEffect(() => {
    if (!open || uiMotionReduced()) return;
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") return;
    const rafId = window.requestAnimationFrame(() => {
      if (uiMotionReduced()) return;
      indicatorMotion.warmup(activeBarRef.current);
    });
    return () => {
      if (typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [open, indicatorMotion]);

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

  const activeCustomSubfolderId = activeCustomShelfId
    ? (customShelfSubfolders?.activeSubfolderId ?? null)
    : null;
  const activeFolderId = !activeCustomShelfId && scope.type === "folder"
    ? (currentFolder?.id ?? scope.folderId)
    : null;
  const allBooksActive = !isPrivateSpace && !activeCustomShelfId && activeFolderId === null;
  const showNewFolder = !isPrivateSpace && canOrganize;
  const showSpaces = Boolean(shelfSwitch && shelfSwitch.spaces.length > 0);

  const activeIndicatorKey = activeCustomShelfId
    ? (activeCustomSubfolderId
      ? `custom-sub:${activeCustomShelfId}:${activeCustomSubfolderId}`
      : `custom:${activeCustomShelfId}`)
    : activeFolderId
      ? `folder:${activeFolderId}`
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
    customShelves,
    customShelfSubfolders,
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

  const allBooksClass = `shelf-sidebar-row shelf-sidebar-all-btn${allBooksActive ? " is-active" : ""}`;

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

            <button
              type="button"
              {...(activeCustomShelfId ? { className: allBooksClass } : sidebarDropProps(allBooksClass, null))}
              data-sidebar-item=""
              data-sidebar-entry="all-books"
              data-sidebar-active={activeIndicatorKey === "all-books" ? "true" : undefined}
              aria-current={allBooksActive ? "page" : undefined}
              disabled={busy}
              onClick={handleSelectAllBooks}
            >
              <span className="shelf-sidebar-item-label">{t("shelfMain.sidebar.allBooks")}</span>
              <span className="shelf-sidebar-item-count">{libraryCount}</span>
            </button>

            {mainFolderTreeRows.length > 0 && (
              <div className="shelf-sidebar-tree" role="group" aria-label={t("shelfMain.folders.open")}>
                {mainFolderTreeRows.map(({ node, depth, hasChildren, expanded }) => {
                  const selected = activeFolderId === node.id;
                  const count = mainFolderSubtreeBooksMap.get(node.id)?.length ?? 0;
                  const rowClass = `shelf-sidebar-tree-row${selected ? " is-active" : ""}`;
                  return (
                    <div
                      key={node.id}
                      {...(activeCustomShelfId ? { className: rowClass } : sidebarDropProps(rowClass, node.id))}
                      data-sidebar-item=""
                      data-sidebar-folder-id={node.id}
                      data-sidebar-active={activeIndicatorKey === `folder:${node.id}` ? "true" : undefined}
                      style={{ paddingLeft: `${depth * 12}px` }}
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
                })}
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
              <div className="shelf-sidebar-section-head" data-sidebar-item="">
                <span className="shelf-sidebar-section-title">{t("shelfMain.sidebar.customShelves")}</span>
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

              {customShelves.map((shelf) => {
                const selected = activeCustomShelfId === shelf.id && !activeCustomSubfolderId;
                const count = customShelfCounts?.get(shelf.id);
                const subfolders = customShelfSubfolders?.rowsByShelfId?.get(shelf.id);
                return (
                  <div key={shelf.id} className="shelf-sidebar-custom-group">
                    <div
                      {...(activeCustomShelfId === shelf.id ? sidebarDropProps(`shelf-sidebar-custom-row${selected ? " is-active" : ""}`, null) : { className: `shelf-sidebar-custom-row${selected ? " is-active" : ""}` })}
                      data-sidebar-item=""
                      data-sidebar-custom-shelf={shelf.id}
                      data-sidebar-active={activeIndicatorKey === `custom:${shelf.id}` ? "true" : undefined}
                    >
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
                    {subfolders && subfolders.length > 0 && (
                      <div className="shelf-sidebar-tree shelf-sidebar-custom-subfolders" role="group" aria-label={shelf.name}>
                        {subfolders.map((sub) => {
                          const subSelected = activeCustomShelfId === shelf.id && activeCustomSubfolderId === sub.id;
                          const subRowClass = `shelf-sidebar-tree-row${subSelected ? " is-active" : ""}`;
                          return (
                            <div
                              key={sub.id}
                              {...(activeCustomShelfId === shelf.id ? sidebarDropProps(subRowClass, sub.id) : { className: subRowClass })}
                              data-sidebar-item=""
                              data-sidebar-custom-subfolder={sub.id}
                              data-sidebar-active={activeIndicatorKey === `custom-sub:${shelf.id}:${sub.id}` ? "true" : undefined}
                              style={{ paddingLeft: `${(sub.depth + 1) * 12}px` }}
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
                    {activeCustomShelfId === shelf.id && showNewFolder && customShelfSubfolders?.onCreateSubfolder && (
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
                const active = shelfSwitch.active === kind || (isPrivate && isPrivateSpace);
                const label = isPrivate ? t("shelfMain.space.private") : t("shelfMain.brand");
                const tip = active
                  ? label
                  : isPrivate
                    ? (shelfSwitch.privateConfigured ? t("shelfMain.space.private.locked") : t("shelfMain.space.private.setup"))
                    : label;
                return (
                  <div
                    key={kind}
                    className={`shelf-sidebar-space-row${active ? " is-active" : ""}`}
                    data-sidebar-item=""
                    data-sidebar-space={kind}
                    data-sidebar-active={activeIndicatorKey === `space:${kind}` ? "true" : undefined}
                  >
                    <button
                      type="button"
                      className="shelf-sidebar-space-btn"
                      aria-current={active ? "page" : undefined}
                      disabled={busy}
                      title={tip}
                      onClick={() => {
                        if (shelfSwitch.active !== kind) shelfSwitch.onSelect(kind);
                        closeIfDrawer();
                      }}
                    >
                      <span className="shelf-sidebar-item-icon" aria-hidden="true">
                        {isPrivate ? <LockIcon /> : <BookLogoIcon />}
                      </span>
                      <span className="shelf-sidebar-item-label">{label}</span>
                    </button>
                    {isPrivate && active && (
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
