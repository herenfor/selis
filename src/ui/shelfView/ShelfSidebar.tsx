import { useEffect, type RefObject } from "react";
import type { ShelfDropTarget } from "../../features/shelf/shelfDragController";
import type { ShelfScope } from "../libraryOrganization";
import { useUiText } from "../localization/UiLanguageProvider";
import { useDismissLayer } from "../useDismissLayer";
import type { ShelfSwitchProps } from "./chrome";
import { BookLogoIcon, ChevronDownIcon, EditIcon, LockIcon, PlusIcon, SettingsIcon } from "./icons";
import type { ShowDialog } from "./ShelfOverlays";
import type { CustomShelves } from "./types";
import type { ShelfData } from "./useShelfDataProjection";
import "./shelfSidebar.css";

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
}: ShelfSidebarProps) {
  const { t } = useUiText();
  const { scope, currentFolder, folderTreeRows, setFolderTreeOpen, folderSubtreeBooksMap, canOrganize, grouping } = data;
  const { customShelves, activeCustomShelfId, customShelfCounts, enterCustomShelf, leaveCustomShelf, setCustomShelfDialog } = custom;

  useDismissLayer(drawer && open, onCloseDrawer, "panel");

  useEffect(() => {
    const el = sidebarRef.current as (HTMLElement & { inert?: boolean }) | null;
    if (el && "inert" in el) el.inert = !open;
  }, [open, sidebarRef]);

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

  const activeFolderId = !activeCustomShelfId && scope.type === "folder"
    ? (currentFolder?.id ?? scope.folderId)
    : null;
  const allBooksActive = !isPrivateSpace && !activeCustomShelfId && activeFolderId === null;
  const showNewFolder = !isPrivateSpace && canOrganize;
  const showSpaces = Boolean(shelfSwitch && shelfSwitch.spaces.length > 0);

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
    showDialog({ kind: "create", parentId: null });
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
        <nav className="shelf-sidebar-scroll" aria-label={t("shelfMain.sidebar.myLibrary")}>
          {/* 分区 1：我的藏书（全部藏书 + 真实文件夹树） */}
          <section className="shelf-sidebar-section" aria-label={t("shelfMain.sidebar.myLibrary")}>
            <div className="shelf-sidebar-section-head" data-sidebar-item="">
              <span className="shelf-sidebar-section-title">{t("shelfMain.sidebar.myLibrary")}</span>
            </div>

            <button
              type="button"
              {...sidebarDropProps(allBooksClass, null)}
              data-sidebar-item=""
              data-sidebar-entry="all-books"
              aria-current={allBooksActive ? "page" : undefined}
              disabled={busy}
              onClick={handleSelectAllBooks}
            >
              <span className="shelf-sidebar-item-label">{t("shelfMain.sidebar.allBooks")}</span>
              <span className="shelf-sidebar-item-count">{libraryCount}</span>
            </button>

            {folderTreeRows.length > 0 && (
              <div className="shelf-sidebar-tree" role="group" aria-label={t("shelfMain.folders.open")}>
                {folderTreeRows.map(({ node, depth, hasChildren, expanded }) => {
                  const selected = activeFolderId === node.id;
                  const count = folderSubtreeBooksMap.get(node.id)?.length ?? 0;
                  const rowClass = `shelf-sidebar-tree-row${selected ? " is-active" : ""}`;
                  return (
                    <div
                      key={node.id}
                      {...sidebarDropProps(rowClass, node.id)}
                      data-sidebar-item=""
                      data-sidebar-folder-id={node.id}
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
                const selected = activeCustomShelfId === shelf.id;
                const count = customShelfCounts?.get(shelf.id);
                return (
                  <div
                    key={shelf.id}
                    className={`shelf-sidebar-custom-row${selected ? " is-active" : ""}`}
                    data-sidebar-item=""
                    data-sidebar-custom-shelf={shelf.id}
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
