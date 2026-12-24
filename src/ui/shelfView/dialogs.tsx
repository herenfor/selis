import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ActionButton } from "../controls/ActionButton";
import { FolderNameField } from "../FolderNameField";
import { useDismissLayer } from "../useDismissLayer";
import { validateFolderNameDraft, folderNameDraftError } from "../folderNameDraft";
import { MENU_CLOSE_MS } from "../menuMotion";
import { useUiText } from "../localization/UiLanguageProvider";
import { getShelfStore, type ShelfEntry, type ShelfSort } from "../shelf";
import { isFavorite, type LibraryOrganization } from "../libraryOrganization";
import { folderAlreadyAt,
  folderMoveBlockReason, shelfFolderPathLabel, shelfFolderSubtreeHeight } from "../shelfFolderTree";
import type { ThumbnailProvider } from "../thumbnail";
import type { ShelfLongPress } from "../shelfPress";
import {
  CheckListIcon,
  CloseIcon,
  DotsVerticalIcon,
  EditIcon,
  ExportIcon,
  FolderIcon,
  PlusIcon,
  TrashIcon,
} from "./icons";
import { ShelfCard } from "./cards";
import { ShelfSelect } from "./chrome";
import { buttonMenuOpener, type ShelfMenuOpener, type ShelfMenuTarget } from "./menuTarget";
import { useModalFocus } from "./useModalFocus";
import { nativeErrorText } from "../localization/nativeErrorText";

export function ShelfDeleteDialog({ books, folders, privateShelf, busy, closing, onCancel, onConfirm }: {
  books: readonly Pick<ShelfEntry, "id" | "title">[];
  privateShelf?: boolean;
  folders: readonly { name: string }[];
  busy: boolean;
  closing: boolean;
  onCancel(): void;
  onConfirm(deleteSourceFiles: boolean): void;
}) {
  const { t, tn } = useUiText();
  const [deletable, setDeletable] = useState<number | null>(null);
  const checkbox = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const { titleId, dialogProps } = useModalFocus(undefined, cancel);
  useEffect(() => {
    if (!books.length || privateShelf) return;
    let current = true;
    const store = getShelfStore();
    Promise.resolve(store.deletableSources?.(books.map((book) => book.id)))
      .then((ids) => { if (current) setDeletable(ids?.length ?? 0); })
      .catch(() => { if (current) setDeletable(0); });
    return () => { current = false; };
  }, [books, privateShelf]);

  const title = books.length && folders.length
    ? t("shelfMain.delete.mixed", { books: books.length, folders: folders.length })
    : books.length > 1 ? tn("shelfMain.delete.many", books.length, { count: books.length })
    : books.length === 1 ? t("shelfMain.delete.one")
    : folders.length > 1 ? tn("shelfMain.delete.emptyFolderMany", folders.length, { count: folders.length })
    : t("shelfMain.delete.emptyFolderOne");
  const names = [...books.map((book) => book.title), ...folders.map((folder) => folder.name)];
  const canDeleteFiles = deletable !== null && deletable > 0;

  return (
    <div className={`shelf-confirm-backdrop${closing ? " is-closing" : ""}`} onClick={onCancel}>
      <div className="shelf-confirm" {...dialogProps}
        onClick={(e) => e.stopPropagation()}>
        <div id={titleId} className="shelf-confirm-title">{title}</div>
        <div className="shelf-confirm-name">
          {names.slice(0, 3).join(t("shelfMain.delete.separator"))}{names.length > 3 ? "…" : ""}
        </div>
        {books.length > 0 && <div className="shelf-confirm-hint">{t(privateShelf ? "shelfMain.private.delete.hint" : "shelfMain.delete.hint")}</div>}
        {folders.length > 0 && <div className="shelf-confirm-hint">{t("shelfMain.delete.emptyFolderHint")}</div>}
        {canDeleteFiles && (
          <label className="shelf-confirm-checkbox">
            <input ref={checkbox} type="checkbox" defaultChecked={false} disabled={busy || closing} />
            {t("shelfMain.delete.files")}
          </label>
        )}
        {deletable !== null && deletable < books.length && (
          <div className="shelf-confirm-hint">{t("shelfMain.delete.unavailableFiles")}</div>
        )}
        <div className="shelf-confirm-actions">
          <ActionButton ref={cancel} className="shelf-selection-cancel" onClick={onCancel}>
            {t("shelfMain.delete.cancel")}
          </ActionButton>
          <ActionButton
            variant="danger"
            intent="delete"
            armed
            className="shelf-selection-delete"
            disabled={busy || closing || (!privateShelf && books.length > 0 && deletable === null)}
            onClick={() => onConfirm(canDeleteFiles && checkbox.current?.checked === true)}
          >
            {t(books.length ? "shelfMain.delete.confirm" : "shelfMain.delete.dissolveConfirm")}
          </ActionButton>
        </div>
      </div>
    </div>
  );
}

/* =========================================================================
 * 文件夹管理弹窗（新建、重命名、解散、移动选择器）
 * ========================================================================= */

interface ShelfCreateFolderDialogProps {
  existingNames: string[];
  busy: boolean;
  subtitle?: string;
  onCancel(): void;
  onCreate(name: string): Promise<void>;
}

export function ShelfCreateFolderDialog(props: ShelfCreateFolderDialogProps) {
  const { t } = useUiText();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isClosing, setIsClosing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const { titleId, dialogProps } = useModalFocus(undefined, inputRef);

  const handleCancel = () => {
    setIsClosing(true);
    window.setTimeout(props.onCancel, MENU_CLOSE_MS);
  };
  useDismissLayer(!isClosing, handleCancel);

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const draft = validateFolderNameDraft(name, props.existingNames);
    if (!draft.ok) {
      setError(folderNameDraftError(draft.code));
      return;
    }
    try {
      await props.onCreate(draft.name);
    } catch (err) {
      setError(nativeErrorText(err, t));
    }
  };

  return (
    <div className={`shelf-confirm-backdrop${isClosing ? " is-closing" : ""}`} onClick={handleCancel}>
      <div className="shelf-confirm" {...dialogProps} onClick={(e) => e.stopPropagation()}>
        <form onSubmit={handleSubmit}>
          <div id={titleId} className="shelf-confirm-title">{t("shelfFolder.create.title")}</div>
          {props.subtitle && (
            <div style={{ fontSize: "var(--fs-body)", color: "var(--muted)", margin: "4px 0 10px" }}>
              {props.subtitle}
            </div>
          )}
          <div style={{ margin: "14px 0" }}>
            <FolderNameField
              inputRef={inputRef}
              value={name}
              disabled={props.busy}
              placeholder={t("shelfFolder.name.placeholder")}
              error={error}
              onChange={(value) => {
                setName(value);
                setError(null);
              }}
            />
          </div>
          <div className="shelf-confirm-actions">
            <ActionButton className="shelf-selection-cancel" onClick={handleCancel} disabled={props.busy}>
              {t("shelfFolder.cancel")}
            </ActionButton>
            <ActionButton variant="primary" intent="confirm" className="shelf-confirm-primary" type="submit" disabled={props.busy}>
              {props.busy ? t("shelfFolder.creating") : t("shelfFolder.create")}
            </ActionButton>
          </div>
        </form>
      </div>
    </div>
  );
}

interface ShelfRenameDialogProps {
  folderId: string;
  currentName: string;
  existingNames: string[];
  busy: boolean;
  onCancel(): void;
  onRename(folderId: string, newName: string): Promise<void>;
}

export function ShelfRenameDialog(props: ShelfRenameDialogProps) {
  const { t } = useUiText();
  const [name, setName] = useState(props.currentName);
  const [error, setError] = useState<string | null>(null);
  const [isClosing, setIsClosing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const { titleId, dialogProps } = useModalFocus(undefined, inputRef);

  const handleCancel = () => {
    setIsClosing(true);
    window.setTimeout(props.onCancel, MENU_CLOSE_MS);
  };
  useDismissLayer(!isClosing, handleCancel);

  useEffect(() => {
    if (inputRef.current === document.activeElement) inputRef.current?.select();
  }, []);

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const draft = validateFolderNameDraft(name, props.existingNames, props.currentName);
    if (!draft.ok) {
      setError(folderNameDraftError(draft.code));
      return;
    }
    if (draft.unchanged) {
      handleCancel();
      return;
    }
    try {
      await props.onRename(props.folderId, draft.name);
    } catch (err) {
      setError(nativeErrorText(err, t));
    }
  };

  return (
    <div className={`shelf-confirm-backdrop${isClosing ? " is-closing" : ""}`} onClick={handleCancel}>
      <div className="shelf-confirm" {...dialogProps} onClick={(e) => e.stopPropagation()}>
        <form onSubmit={handleSubmit}>
          <div id={titleId} className="shelf-confirm-title">{t("shelfFolder.rename.title")}</div>
          <div style={{ margin: "14px 0" }}>
            <FolderNameField
              inputRef={inputRef}
              value={name}
              disabled={props.busy}
              placeholder={t("shelfFolder.name.placeholder")}
              error={error}
              onChange={(value) => {
                setName(value);
                setError(null);
              }}
            />
          </div>
          <div className="shelf-confirm-actions">
            <ActionButton className="shelf-selection-cancel" onClick={handleCancel} disabled={props.busy}>
              {t("shelfFolder.cancel")}
            </ActionButton>
            <ActionButton variant="primary" intent="confirm" className="shelf-confirm-primary" type="submit" disabled={props.busy}>
              {props.busy ? t("shelfFolder.saving") : t("shelfFolder.confirm")}
            </ActionButton>
          </div>
        </form>
      </div>
    </div>
  );
}

interface ShelfDissolveDialogProps {
  folderId: string;
  folderName: string;
  busy: boolean;
  onCancel(): void;
  onDissolve(folderId: string): Promise<void>;
}

export function ShelfDissolveDialog(props: ShelfDissolveDialogProps) {
  const { t } = useUiText();
  const [isClosing, setIsClosing] = useState(false);
  const { titleId, dialogProps } = useModalFocus();

  const handleCancel = () => {
    setIsClosing(true);
    window.setTimeout(props.onCancel, MENU_CLOSE_MS);
  };
  useDismissLayer(!isClosing, handleCancel);

  return (
    <div className={`shelf-confirm-backdrop${isClosing ? " is-closing" : ""}`} onClick={handleCancel}>
      <div className="shelf-confirm" {...dialogProps} onClick={(e) => e.stopPropagation()}>
        <div id={titleId} className="shelf-confirm-title">{t("shelfFolder.dissolve.title", { name: props.folderName })}</div>
        <div className="shelf-confirm-hint">{t("shelfFolder.dissolve.hint")}</div>
        <div className="shelf-confirm-actions">
          <ActionButton className="shelf-selection-cancel" onClick={handleCancel} disabled={props.busy}>
            {t("shelfFolder.cancel")}
          </ActionButton>
          <ActionButton
            variant="danger"
            intent="delete"
            armed
            className="shelf-selection-delete"
            disabled={props.busy}
            onClick={() => void props.onDissolve(props.folderId)}
          >
            {props.busy ? t("shelfFolder.dissolving") : t("shelfFolder.dissolve")}
          </ActionButton>
        </div>
      </div>
    </div>
  );
}

interface ShelfMoveDialogProps {
  /** Books choose a destination folder; a folder chooses its new parent. */
  kind?: "book" | "folder";
  targets?: ShelfEntry[];
  folder?: { id: string; name: string };
  currentFolderId: string | null;
  folders: Array<{ id: string; name: string; parentId: string | null; depth: number; count: number }>;
  organization: LibraryOrganization;
  busy: boolean;
  onCancel(): void;
  onMove(targetFolderId: string | null): Promise<void>;
  onCreateFolder(name: string, parentId: string | null): Promise<string>;
}

type MoveBlock = "already" | "self" | "inside" | "too-deep" | "same-name";

const MOVE_BLOCK_LABEL: Record<MoveBlock, "shelfFolder.move.block.already" | "shelfFolder.move.block.self"
  | "shelfFolder.move.block.inside" | "shelfFolder.move.block.tooDeep" | "shelfFolder.move.block.sameName"> = {
  already: "shelfFolder.move.block.already",
  self: "shelfFolder.move.block.self",
  inside: "shelfFolder.move.block.inside",
  "too-deep": "shelfFolder.move.block.tooDeep",
  "same-name": "shelfFolder.move.block.sameName",
};

export function ShelfMoveDialog(props: ShelfMoveDialogProps) {
  const { t, tn } = useUiText();
  const [isClosing, setIsClosing] = useState(false);
  const { titleId, dialogProps } = useModalFocus();
  const folderKind = props.kind === "folder";
  const movingFolder = folderKind ? props.folder : undefined;

  const handleCancel = () => {
    setIsClosing(true);
    window.setTimeout(props.onCancel, MENU_CLOSE_MS);
  };
  useDismissLayer(!isClosing, handleCancel);

  const { folders } = props;
  const rows = useMemo(() => {
    const byParent = new Map<string | null, typeof folders>();
    for (const folder of folders) {
      const list = byParent.get(folder.parentId) ?? [];
      list.push(folder);
      byParent.set(folder.parentId, list);
    }
    const result: Array<{ folder: (typeof folders)[number] | null; depth: number }> = [{ folder: null, depth: 0 }];
    const walk = (parentId: string | null, depth: number): void => {
      for (const folder of byParent.get(parentId) ?? []) {
        result.push({ folder, depth });
        walk(folder.id, depth + 1);
      }
    };
    walk(null, 0);
    return result;
  }, [folders]);

  const initialSelected = (): string | null => {
    if (folderKind) return null;
    return props.currentFolderId === null ? (props.folders[0]?.id ?? null) : null;
  };
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(initialSelected);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const cancelCreate = () => { setCreating(false); setNewName(""); setError(null); };
  useDismissLayer(creating, cancelCreate);

  const blockFor = (targetFolderId: string | null): MoveBlock | null => {
    if (folderKind && movingFolder) {
      // 以被移动的文件夹自己的上级为准：它不一定是当前打开的那一层。
      if (targetFolderId === movingFolder.id) return "self";
      if (folderAlreadyAt(props.organization, movingFolder.id, targetFolderId)) return "already";
      return folderMoveBlockReason(props.organization, movingFolder.id, targetFolderId);
    }
    if (props.currentFolderId === targetFolderId) return "already";
    return null;
  };

  const selectedBlock = blockFor(selectedFolderId);
  const targetLabel = shelfFolderPathLabel(props.organization, selectedFolderId);
  const rootLabel = folderKind ? t("shelfFolder.move.rootFolder") : t("shelfFolder.move.root");

  const handleCreateInline = async (): Promise<void> => {
    const existingNames = props.folders
      .filter((folder) => folder.parentId === selectedFolderId)
      .map((folder) => folder.name);
    const draft = validateFolderNameDraft(newName, existingNames);
    if (!draft.ok) {
      setError(folderNameDraftError(draft.code));
      return;
    }
    try {
      const createdId = await props.onCreateFolder(draft.name, selectedFolderId);
      setSelectedFolderId(createdId);
      setCreating(false);
      setNewName("");
      setError(null);
    } catch (err) {
      setError(nativeErrorText(err, t));
    }
  };

  const handleConfirmMove = async (): Promise<void> => {
    if (selectedBlock) return;
    try {
      await props.onMove(selectedFolderId);
    } catch (err) {
      setError(nativeErrorText(err, t));
    }
  };

  const targetTitle = folderKind && movingFolder
    ? t("shelfFolder.move.folderTitle", { name: movingFolder.name })
    : props.targets && props.targets.length === 1
      ? t("shelfFolder.move.oneBook", { title: props.targets[0].title })
      : tn("shelfFolder.move.books", props.targets?.length ?? 0, { count: props.targets?.length ?? 0 });
  const subtitle = folderKind && movingFolder
    ? t("shelfFolder.move.folderHint", { count: Math.max(0, shelfFolderSubtreeHeight(props.organization, movingFolder.id) - 1) })
    : t("shelfFolder.move.bookHint");

  return (
    <div className={`shelf-confirm-backdrop${isClosing ? " is-closing" : ""}`} onClick={handleCancel}>
      <div className="shelf-confirm shelf-move-dialog" {...dialogProps} onClick={(e) => e.stopPropagation()}>
        <div id={titleId} className="shelf-confirm-title">{targetTitle}</div>
        <div className="shelf-move-subtitle">{subtitle}</div>
        <div className="shelf-move-list" role="radiogroup" aria-label={t("shelfFolder.move.target")}>
          {rows.map(({ folder, depth }) => {
            const id = folder?.id ?? null;
            const block = blockFor(id);
            const checked = selectedFolderId === id;
            return (
              <button
                key={id ?? "__root"}
                className={`shelf-move-item${checked ? " selected" : ""}${block ? " disabled" : ""}`}
                type="button"
                role="radio"
                aria-checked={checked}
                aria-disabled={block !== null}
                style={{ paddingLeft: `${10 + depth * 20}px` }}
                onClick={() => {
                  if (block) return;
                  setSelectedFolderId(id);
                  setError(null);
                }}
              >
                <span className={`shelf-move-dot${checked ? " checked" : ""}${block ? " disabled" : ""}`} aria-hidden="true" />
                <span className="shelf-move-item-icon"><FolderIcon /></span>
                <span className="shelf-move-item-name" title={folder?.name ?? rootLabel}>
                  {folder?.name ?? rootLabel}
                </span>
                <span className="shelf-move-why" style={block ? undefined : { display: "none" }}>
                  {block ? t(MOVE_BLOCK_LABEL[block]) : ""}
                </span>
              </button>
            );
          })}
        </div>

        <div className="shelf-move-foot">
          <div className="shelf-move-target-line">{t("shelfFolder.move.to")}<b>{targetLabel}</b></div>
          {creating ? (
            <div className="shelf-move-create-box">
              <FolderNameField
                value={newName}
                disabled={props.busy}
                placeholder={t("shelfFolder.move.newPlaceholder")}
                error={error}
                onChange={(value) => {
                  setNewName(value);
                  setError(null);
                }}
              />
              <div className="shelf-move-create-actions">
                <ActionButton
                  className="shelf-selection-cancel"
                  onClick={cancelCreate}
                >
                  {t("shelfFolder.cancel")}
                </ActionButton>
                <ActionButton
                  variant="primary"
                  intent="confirm"
                  className="shelf-confirm-primary"
                  disabled={props.busy}
                  onClick={() => void handleCreateInline()}
                >
                  {t("shelfFolder.move.createAndSelect")}
                </ActionButton>
              </div>
            </div>
          ) : (
            <div className="shelf-move-actions">
              <button
                className="shelf-move-new-btn"
                type="button"
                onClick={() => setCreating(true)}
                disabled={props.busy}
              >
                <PlusIcon />
                <span>{t("shelfFolder.move.newInSelected")}</span>
              </button>
              <span style={{ flex: 1 }} />
              <ActionButton className="shelf-selection-cancel" onClick={handleCancel} disabled={props.busy}>
                {t("shelfFolder.cancel")}
              </ActionButton>
              <ActionButton
                variant="primary"
                intent="confirm"
                className="shelf-confirm-primary"
                disabled={props.busy || selectedBlock !== null}
                onClick={() => void handleConfirmMove()}
              >
                {props.busy ? t("shelfFolder.moving") : folderKind ? t("shelfFolder.move.confirmFolder") : t("shelfFolder.move.confirm")}
              </ActionButton>
            </div>
          )}
          {error && !creating && <div className="shelf-dialog-error" role="alert">{error}</div>}
        </div>
      </div>
    </div>
  );
}

/* =========================================================================
 * 手机拟物居中文件夹弹窗组件（Folder Modal）
 * ========================================================================= */

interface ShelfFolderModalProps {
  folder: { id: string; name: string };
  /** Already in the folder sort order. */
  books: ShelfEntry[];
  sort: ShelfSort;
  sortDisabled?: boolean;
  onSortChange(sort: ShelfSort): void;
  provider: ThumbnailProvider;
  originRect?: DOMRect;
  closing: boolean;
  draggedEntry: ShelfEntry | null;
  organization: LibraryOrganization;
  /** Book whose action menu is open, for the trigger's expanded state. */
  menuBookId: string | null;
  /** The folder's own action menu (phone header) is open. */
  folderMenuOpen: boolean;
  onClose(): void;
  onOpenBook(id: string): void;
  onRename(folderId: string, currentName: string): void;
  onDissolve(folderId: string, folderName: string): void;
  onExportBooks?(): void;
  exportDisabled: boolean;
  /** Import new EPUBs into this folder; absent hides it. */
  onImportBooks?(): void;
  /** Pick books already in the library; absent hides it. */
  onAddBooks?(): void;
  addDisabled: boolean;
  onToggleFavorite(entry: ShelfEntry): void;
  onRequestMenu(target: ShelfMenuTarget, opener: ShelfMenuOpener): void;
  onLongPress(entry: ShelfEntry, kind: ShelfLongPress, point: { x: number; y: number; pointerId?: number }): void;
  compact?: boolean;
  modalRef: React.RefObject<HTMLDivElement>;
}

const noopToggle = (): void => {};

export const ShelfFolderModal = memo(function ShelfFolderModal(props: ShelfFolderModalProps) {
  const { t, tn } = useUiText();
  const { folder, books, closing, modalRef } = props;
  const { titleId, dialogProps } = useModalFocus(modalRef);
  const morePressedWith = useRef("");
  useDismissLayer(!closing, props.onClose, "panel");

  return (
    <div
      className={`shelf-folder-modal-backdrop${closing ? " closing" : ""}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          props.onClose();
        }
      }}
    >
      <div
        className="shelf-folder-modal"
        {...dialogProps}
      >
        <div className="shelf-folder-modal-head">
          <div className="shelf-folder-modal-title-box">
            <FolderIcon />
            <span id={titleId} className="shelf-folder-modal-title" title={folder.name}>{folder.name}</span>
            <span className="shelf-folder-modal-count">{tn("shelfFolder.modal.count", books.length, { count: books.length })}</span>
          </div>
          <div className="shelf-folder-modal-sort">
            <ShelfSelect
              value={props.sort}
              busy={props.sortDisabled}
              title={t("shelfFolder.modal.sort")}
              options={[
                { value: "recent", label: t("shelfMain.sort.recent") },
                { value: "added", label: t("shelfMain.sort.added") },
                { value: "title", label: t("shelfMain.sort.title") },
                { value: "series", label: t("shelfMain.sort.series") },
                { value: "progress", label: t("shelfMain.sort.progress") },
              ]}
              onChange={(val) => props.onSortChange(val as ShelfSort)}
            />
          </div>
          <div className="shelf-folder-modal-actions">
            {/* 手机标题与动作同一行：导出/重命名/解散收进与文件夹卡片相同的操作面板。 */}
            {props.compact && (
              <button
                className="shelf-folder-modal-action-btn"
                type="button"
                title={t("shelfFolder.options.tip")}
                aria-label={t("shelfFolder.options", { name: folder.name })}
                aria-haspopup="menu"
                aria-expanded={props.folderMenuOpen}
                onPointerDown={(e) => { morePressedWith.current = e.pointerType; }}
                onClick={(e) => props.onRequestMenu(
                  { kind: "folder", id: folder.id, surface: "folderModal" },
                  buttonMenuOpener(e, morePressedWith.current),
                )}
              >
                <DotsVerticalIcon />
              </button>
            )}
            {!props.compact && props.onExportBooks && (
              <button
                className="shelf-folder-modal-action-btn"
                type="button"
                title={t("bookExport.action")}
                aria-label={t("bookExport.action")}
                disabled={props.exportDisabled || books.length === 0}
                onClick={props.onExportBooks}
              >
                <ExportIcon />
              </button>
            )}
            {!props.compact && (
              <>
                <button
                  className="shelf-folder-modal-action-btn"
                  type="button"
                  title={t("shelfFolder.modal.rename")}
                  aria-label={t("shelfFolder.modal.rename")}
                  onClick={() => props.onRename(folder.id, folder.name)}
                >
                  <EditIcon />
                </button>
                <button
                  className="shelf-folder-modal-action-btn danger"
                  type="button"
                  title={t("shelfFolder.dissolve")}
                  aria-label={t("shelfFolder.dissolve")}
                  onClick={() => props.onDissolve(folder.id, folder.name)}
                >
                  <TrashIcon />
                </button>
              </>
            )}
            <button
              className="shelf-folder-modal-action-btn"
              type="button"
              title={t("shelfFolder.modal.close.tip")}
              aria-label={t("shelfFolder.modal.close")}
              onClick={props.onClose}
            >
              <CloseIcon />
            </button>
          </div>
        </div>
        <div className="shelf-folder-modal-body">
          {books.length === 0 ? (
            <div className="shelf-folder-modal-empty">
              {props.compact
                ? t("shelfFolder.modal.empty.touch")
                : t("shelfFolder.modal.empty.pointer")}
            </div>
          ) : (
            // 与书架共用 .shelf-grid：列数随排布密度，触屏卡片按钮也走同一套样式。
            <div className="shelf-grid shelf-folder-modal-grid">
              {books.map((entry) => (
                <ShelfCard
                  key={entry.id}
                  entry={entry}
                  surface="folderModalBook"
                  selected={false}
                  selectionMode={false}
                  provider={props.provider}
                  isFavorite={isFavorite(props.organization, entry.contentHash ?? entry.id)}
                  isDragging={props.draggedEntry?.id === entry.id}
                  isDropTargetBook={false}
                  incomingEntry={null}
                  menuOpen={props.menuBookId === entry.id}
                  canDrag
                  onOpen={props.onOpenBook}
                  onToggleSelected={noopToggle}
                  onToggleFavorite={props.onToggleFavorite}
                  onRequestMenu={props.onRequestMenu}
                  onLongPress={props.onLongPress}
                />
              ))}
            </div>
          )}
        </div>
        {(props.onImportBooks || props.onAddBooks) && (
          <div className="shelf-folder-modal-foot">
            {props.onImportBooks && (
              <button
                className="shelf-folder-modal-foot-btn"
                type="button"
                disabled={props.addDisabled}
                title={t("shelfFolder.importHere.tip")}
                onClick={props.onImportBooks}
              >
                <PlusIcon />
                <span>{t("shelfFolder.importHere")}</span>
              </button>
            )}
            {props.onAddBooks && (
              <button
                className="shelf-folder-modal-foot-btn"
                type="button"
                disabled={props.addDisabled}
                title={t("shelfFolder.addBooks.open.tip")}
                onClick={props.onAddBooks}
              >
                <CheckListIcon />
                <span>{t("shelfFolder.addBooks.open")}</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
});
