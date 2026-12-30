import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ActionButton } from "../controls/ActionButton";
import { FolderNameField } from "../FolderNameField";
import { useDismissLayer } from "../useDismissLayer";
import { validateFolderNameDraft, folderNameDraftError } from "../folderNameDraft";
import { useMenuClose } from "../menuMotion";
import { useUiText } from "../localization/UiLanguageProvider";
import { getShelfStore, type ShelfEntry } from "../shelf";
import { MAX_FOLDER_DEPTH, type LibraryOrganization } from "../libraryOrganization";
import { folderAlreadyAt,
  folderMoveBlockReason, shelfFolderSubtreeHeight } from "../shelfFolderTree";
import { HelpCircleIcon } from "../readerIcons";
import { CloseIcon, FolderAddIcon, FolderIcon, PlusIcon } from "./icons";
import { useModalFocus } from "./useModalFocus";
import { nativeErrorText } from "../localization/nativeErrorText";
import "./shelfMoveDialog.css";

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
  const { isClosing, requestClose: handleCancel } = useMenuClose(props.onCancel);
  const inputRef = useRef<HTMLInputElement>(null);
  const { titleId, dialogProps } = useModalFocus(undefined, inputRef);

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
  const { isClosing, requestClose: handleCancel } = useMenuClose(props.onCancel);
  const inputRef = useRef<HTMLInputElement>(null);
  const { titleId, dialogProps } = useModalFocus(undefined, inputRef);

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
  const { isClosing, requestClose: handleCancel } = useMenuClose(props.onCancel);
  const { titleId, dialogProps } = useModalFocus();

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
  /** `undefined` means a mixed-folder selection where no destination (including root) is blocked as already-here. */
  currentFolderId?: string | null;
  /** Optional custom root label when moving inside a custom shelf. */
  rootLabel?: string;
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
  const { isClosing, requestClose: handleCancel } = useMenuClose(props.onCancel);
  const [noteOpen, setNoteOpen] = useState(false);
  const noteId = useId();
  const createInputRef = useRef<HTMLInputElement>(null);
  const { titleId, dialogProps } = useModalFocus();
  const folderKind = props.kind === "folder";
  const movingFolder = folderKind ? props.folder : undefined;

  useDismissLayer(!isClosing, handleCancel);

  const { folders } = props;
  const { rows, rowById } = useMemo(() => {
    const byParent = new Map<string | null, typeof folders>();
    for (const folder of folders) {
      const list = byParent.get(folder.parentId) ?? [];
      list.push(folder);
      byParent.set(folder.parentId, list);
    }
    const result: Array<{ folder: (typeof folders)[number] | null; depth: number; treeDepth: number }> = [
      { folder: null, depth: 0, treeDepth: 0 },
    ];
    const map = new Map<string, { folder: (typeof folders)[number]; depth: number; treeDepth: number }>();
    const seen = new Set<string>();
    const walk = (parentId: string | null, depth: number): void => {
      for (const folder of byParent.get(parentId) ?? []) {
        if (seen.has(folder.id)) continue;
        seen.add(folder.id);
        const row = { folder, depth, treeDepth: depth + 1 };
        result.push(row);
        map.set(folder.id, row);
        walk(folder.id, depth + 1);
      }
    };
    walk(null, 0);
    return { rows: result, rowById: map };
  }, [folders]);

  const initialSelected = (): string | null => {
    if (folderKind) return null;
    return props.currentFolderId === null ? (props.folders[0]?.id ?? null) : null;
  };
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(initialSelected);
  const [creating, setCreating] = useState(false);
  const [createParentId, setCreateParentId] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const cancelCreate = () => {
    setCreating(false);
    setCreateParentId(null);
    setNewName("");
    setError(null);
  };
  const openCreateFor = (parentId: string | null) => {
    setCreateParentId(parentId);
    setCreating(true);
    setNewName("");
    setError(null);
    createInputRef.current?.focus();
  };
  useDismissLayer(creating, cancelCreate);

  useEffect(() => {
    if (creating) createInputRef.current?.focus();
  }, [creating, createParentId]);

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

  const canCreateChildIn = (folderId: string | null): boolean => {
    if (folderId === null) return true;
    const row = rowById.get(folderId);
    if (!row || row.treeDepth >= MAX_FOLDER_DEPTH) return false;
    if (folderKind) {
      const block = blockFor(folderId);
      if (block === "self" || block === "inside") return false;
    }
    return true;
  };

  const selectedBlock = blockFor(selectedFolderId);
  const rootLabel = props.rootLabel ?? (folderKind ? t("shelfFolder.move.rootFolder") : t("shelfFolder.move.root"));
  const effectiveCreateParentId = createParentId !== null && canCreateChildIn(createParentId) ? createParentId : null;
  const createParentName = effectiveCreateParentId !== null
    ? (rowById.get(effectiveCreateParentId)?.folder.name ?? rootLabel)
    : rootLabel;

  const handleCreateInline = async (): Promise<void> => {
    const existingNames = props.folders
      .filter((folder) => folder.parentId === effectiveCreateParentId)
      .map((folder) => folder.name);
    const draft = validateFolderNameDraft(newName, existingNames);
    if (!draft.ok) {
      setError(folderNameDraftError(draft.code));
      return;
    }
    try {
      const createdId = await props.onCreateFolder(draft.name, effectiveCreateParentId);
      setSelectedFolderId(createdId);
      setCreating(false);
      setCreateParentId(null);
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

  const bookCount = props.targets?.length ?? 0;
  const singleBook = !folderKind && bookCount === 1 ? props.targets![0] : undefined;
  const headingMain = folderKind ? t("shelfFolder.move.folderHeading") : t("shelfFolder.move.heading");
  const headingSubject = folderKind && movingFolder
    ? movingFolder.name
    : singleBook
      ? singleBook.title
      : null;
  const headingBadge = !folderKind && !singleBook && bookCount > 0
    ? tn("shelfFolder.move.count", bookCount, { count: bookCount })
    : null;
  const subfolderLevels = folderKind && movingFolder
    ? Math.max(0, shelfFolderSubtreeHeight(props.organization, movingFolder.id) - 1)
    : 0;
  const noteText = folderKind && movingFolder
    ? subfolderLevels > 0
      ? t("shelfFolder.move.folderHint", { count: subfolderLevels })
      : t("shelfFolder.move.folderHintLeaf")
    : t("shelfFolder.move.bookHint");

  return (
    <div className={`shelf-confirm-backdrop${isClosing ? " is-closing" : ""}`} onClick={handleCancel}>
      <div className="shelf-confirm shelf-move-dialog" {...dialogProps} onClick={(e) => e.stopPropagation()}>
        <div className="shelf-move-head">
          <div id={titleId} className="shelf-confirm-title shelf-move-title">
            <span className="shelf-move-title-main">{headingMain}</span>
            {headingBadge ? (
              <span className="shelf-move-title-badge">{headingBadge}</span>
            ) : headingSubject ? (
              <>
                <span className="shelf-move-title-sep" aria-hidden="true">·</span>
                <span className="shelf-move-title-subject" title={headingSubject}>{headingSubject}</span>
              </>
            ) : null}
          </div>
          <div className="shelf-move-head-actions">
            <button
              type="button"
              className={`shelf-move-icon-btn${noteOpen ? " is-active" : ""}`}
              aria-label={t("shelfFolder.move.noteToggle")}
              aria-expanded={noteOpen}
              aria-controls={noteId}
              title={t("shelfFolder.move.noteToggle")}
              onClick={() => setNoteOpen((open) => !open)}
            >
              <HelpCircleIcon size={16} />
            </button>
            <button
              type="button"
              className="shelf-move-icon-btn"
              aria-label={t("shelfFolder.modal.close.tip")}
              title={t("shelfFolder.modal.close.tip")}
              onClick={handleCancel}
            >
              <CloseIcon />
            </button>
          </div>
        </div>
        {noteOpen && (
          <div id={noteId} className="shelf-move-note" role="note">
            {noteText}
          </div>
        )}
        <div className="shelf-move-list" role="radiogroup" aria-label={t("shelfFolder.move.target")}>
          {rows.map(({ folder, depth }) => {
            const id = folder?.id ?? null;
            const block = blockFor(id);
            const checked = selectedFolderId === id;
            const showAddChild = folder !== null && canCreateChildIn(folder.id);
            const addChildLabel = folder ? t("shelfFolder.move.newChildIn", { name: folder.name }) : "";
            const addChildActive = creating && effectiveCreateParentId === id;
            return (
              <div key={id ?? "__root"} className="shelf-move-row">
                <button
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
                  {block && (
                    <span className="shelf-move-why">{t(MOVE_BLOCK_LABEL[block])}</span>
                  )}
                </button>
                {showAddChild && folder && (
                  <button
                    type="button"
                    className={`shelf-move-row-add${addChildActive ? " is-active" : ""}`}
                    aria-label={addChildLabel}
                    title={addChildLabel}
                    disabled={props.busy}
                    onClick={() => openCreateFor(folder.id)}
                  >
                    <FolderAddIcon />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <div className="shelf-move-foot">
          {creating ? (
            <form
              className="shelf-move-create-box"
              onSubmit={(e) => {
                e.preventDefault();
                void handleCreateInline();
              }}
            >
              <div className="shelf-move-create-parent" title={createParentName}>
                <span className="shelf-move-create-parent-label">{t("shelfFolder.move.createParent")}</span>
                <span className="shelf-move-create-parent-icon" aria-hidden="true"><FolderIcon /></span>
                <span className="shelf-move-create-parent-name">{createParentName}</span>
              </div>
              <FolderNameField
                inputRef={createInputRef}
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
                  shape="rounded"
                  icon={null}
                  className="shelf-selection-cancel"
                  onClick={cancelCreate}
                  disabled={props.busy}
                >
                  {t("shelfFolder.cancel")}
                </ActionButton>
                <ActionButton
                  variant="primary"
                  shape="rounded"
                  icon={null}
                  className="shelf-confirm-primary"
                  type="submit"
                  disabled={props.busy}
                >
                  {t("shelfFolder.create")}
                </ActionButton>
              </div>
            </form>
          ) : (
            <div className="shelf-move-actions">
              <button
                className="shelf-move-new-btn"
                type="button"
                title={t("shelfFolder.move.newInSelectedTip")}
                onClick={() => openCreateFor(selectedFolderId !== null && canCreateChildIn(selectedFolderId) ? selectedFolderId : null)}
                disabled={props.busy}
              >
                <PlusIcon />
                <span>{t("shelfFolder.move.newInSelected")}</span>
              </button>
              <span className="shelf-move-actions-spacer" aria-hidden="true" />
              <ActionButton
                shape="rounded"
                icon={null}
                className="shelf-selection-cancel"
                onClick={handleCancel}
                disabled={props.busy}
              >
                {t("shelfFolder.cancel")}
              </ActionButton>
              <ActionButton
                variant="primary"
                shape="rounded"
                icon={null}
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
