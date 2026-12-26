import { useMemo, useRef, useState } from "react";
import {
  MAX_CUSTOM_SHELF_NAME,
  createCustomShelf,
  customShelfBookKey,
  filterEntriesByCustomShelf,
  normalizeSmartShelfRule,
  updateCustomShelf,
  type CustomShelf,
  type CustomShelfKind,
  type SmartShelfRule,
} from "../../features/shelf/customShelves";
import type { PlainMessageKey } from "../localization/core";
import { useUiText } from "../localization/UiLanguageProvider";
import type { LibraryOrganization } from "../libraryOrganization";
import { buildShelfFilterFacets, filterShelfEntries, type ShelfEntry, type ShelfFacetOption } from "../shelf";
import type { ShelfReadingStatus } from "../shelfProgressDisplay";
import { useDismissLayer } from "../useDismissLayer";
import { useModalFocus } from "./useModalFocus";
import "../saveFileDialogs.css";
import "./customShelfDialog.css";

/** How many values of one rule dimension are offered, most used first. */
const MAX_RULE_OPTIONS = 24;
/** How many books the manual picker renders at once; the list scrolls, the DOM stays small. */
const MAX_PICKER_ROWS = 200;

const STATUS_OPTIONS: ReadonlyArray<{ status: ShelfReadingStatus; label: PlainMessageKey }> = [
  { status: "reading", label: "shelfMain.category.reading" },
  { status: "unread", label: "shelfMain.category.unread" },
  { status: "finished", label: "shelfMain.category.finished" },
  { status: "shelved", label: "shelfMain.category.shelved" },
];

export type CustomShelfDialogMode = "create" | "edit" | "add";

export interface CustomShelfDialogProps {
  shelves: CustomShelf[];
  /** create: a new shelf. edit: the shelf named by `shelfId`. add: put `initialBooks` into manual shelves. */
  mode: CustomShelfDialogMode;
  shelfId?: string;
  /** Kind of a new shelf; a menu that only creates smart shelves opens "smart" directly. */
  initialKind?: CustomShelfKind;
  /** Books handed in by the book menu or the batch dock. */
  initialBooks?: readonly string[];
  library: ShelfEntry[];
  organization: LibraryOrganization;
  onSave(shelf: CustomShelf): void;
  onAdd?(shelfIds: readonly string[], bookHashes: readonly string[]): void;
  onDelete?(shelfId: string): void;
  onClose(): void;
}

function topOptions(options: readonly ShelfFacetOption[]): ShelfFacetOption[] {
  return [...options].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)).slice(0, MAX_RULE_OPTIONS);
}

function toggle<T>(values: readonly T[], value: T): T[] {
  return values.includes(value) ? values.filter(item => item !== value) : [...values, value];
}

export function CustomShelfDialog(props: CustomShelfDialogProps) {
  const { t, tn } = useUiText();
  const editing = props.mode === "edit" ? props.shelves.find(shelf => shelf.id === props.shelfId) : undefined;
  const handedIn = props.initialBooks ?? [];
  // An edit target that is already gone falls back to creating a shelf.
  const [mode, setMode] = useState<CustomShelfDialogMode>(props.mode === "edit" && !editing ? "create" : props.mode);
  const [name, setName] = useState(editing?.name ?? "");
  const [kind, setKind] = useState<CustomShelfKind>(editing?.kind ?? props.initialKind ?? "manual");
  const [rule, setRule] = useState<SmartShelfRule>(() => editing?.rule ?? {});
  const [manualHashes, setManualHashes] = useState<string[]>(() => editing?.bookHashes ?? [...new Set(handedIn)]);
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickedShelves, setPickedShelves] = useState<string[]>([]);
  const [deleteArmed, setDeleteArmed] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const { titleId, dialogProps } = useModalFocus(undefined, nameInput);
  useDismissLayer(true, props.onClose);

  const manualShelves = useMemo(() => props.shelves.filter(shelf => shelf.kind === "manual"), [props.shelves]);
  const facets = useMemo(() => buildShelfFilterFacets(props.library), [props.library]);
  const tagOptions = useMemo(() => topOptions(facets.tags.options), [facets]);
  const authorOptions = useMemo(() => topOptions(facets.authors.options), [facets]);
  const languageOptions = useMemo(() => topOptions(facets.languages.options), [facets]);
  const normalizedRule = useMemo(() => normalizeSmartShelfRule(rule), [rule]);
  const ruleEmpty = !normalizedRule.statuses && !normalizedRule.favoritesOnly && !normalizedRule.tags
    && !normalizedRule.authors && !normalizedRule.languages && !normalizedRule.query;

  // The preview runs the saved-rule matcher itself, so what the dialog promises is what the shelf shows.
  const matchCount = useMemo(() => kind !== "smart" ? 0 : filterEntriesByCustomShelf(
    props.library,
    { id: "preview", name: "", kind: "smart", rule: normalizedRule, createdAtMs: 0 },
    props.organization,
  ).length, [kind, normalizedRule, props.library, props.organization]);

  const pickerRows = useMemo(() => filterShelfEntries(props.library, pickerQuery).slice(0, MAX_PICKER_ROWS), [props.library, pickerQuery]);
  const shelfCount = (shelf: CustomShelf) => filterEntriesByCustomShelf(props.library, shelf, props.organization).length;
  const trimmedName = name.trim();
  const canSave = Boolean(trimmedName);
  const handedHashes = useMemo(() => [...new Set(props.initialBooks ?? [])], [props.initialBooks]);

  const save = () => {
    if (!canSave) return;
    const draft = kind === "smart"
      ? { name: trimmedName, kind, rule: normalizedRule }
      : { name: trimmedName, kind, bookHashes: manualHashes };
    const next = editing ? updateCustomShelf([editing], editing.id, draft)[0] : createCustomShelf(draft);
    props.onSave(next);
    // Creating a shelf from the book menu also puts the handed-in books into it.
    if (!editing && props.mode === "add" && handedHashes.length) props.onAdd?.([next.id], handedHashes);
    props.onClose();
  };

  const confirmAdd = () => {
    if (!pickedShelves.length || !handedHashes.length) return;
    props.onAdd?.(pickedShelves, handedHashes);
    props.onClose();
  };

  const removeShelf = () => {
    if (!editing || !props.onDelete) return;
    if (!deleteArmed) { setDeleteArmed(true); return; }
    props.onDelete(editing.id);
    props.onClose();
  };

  const kindButton = (value: CustomShelfKind, label: PlainMessageKey) =>
    <button key={value} type="button" className="custom-shelf-dialog-option" aria-pressed={kind === value}
      onClick={() => setKind(value)}>{t(label)}</button>;

  const ruleGroup = (
    caption: PlainMessageKey,
    options: readonly ShelfFacetOption[],
    selected: readonly string[] | undefined,
    onToggle: (value: string) => void,
  ) => {
    if (!options.length) return null;
    return <div className="custom-shelf-dialog-group">
      <div className="custom-shelf-dialog-caption">{t(caption)}</div>
      <div className="custom-shelf-dialog-chips" role="group" aria-label={t(caption)}>
        {options.map((option) => {
          const picked = (selected ?? []).includes(option.value);
          return <button key={option.value} type="button" className="custom-shelf-dialog-chip" aria-pressed={picked}
            onClick={() => onToggle(option.value)}>{option.label} <small>{option.count}</small></button>;
        })}
      </div>
    </div>;
  };

  const title: PlainMessageKey = mode === "add"
    ? "shelfMain.customShelf.addTo"
    : editing ? "shelfMain.customShelf.edit" : "shelfMain.customShelf.new";
  const deleteButton = editing && props.onDelete
    ? <button type="button" className="custom-shelf-dialog-danger" onClick={removeShelf}>
      {t(deleteArmed ? "shelfMain.customShelf.delete.confirm" : "shelfMain.customShelf.delete")}
    </button>
    : null;

  return <div className="save-file-backdrop" onClick={props.onClose}>
    <div className="save-file-dialog custom-shelf-dialog" {...dialogProps} onClick={event => event.stopPropagation()}>
      <header className="save-file-dialog-head">
        <h2 id={titleId}>{t(title)}</h2>
        <p>{mode === "add"
          ? tn("shelfMain.selection.count", handedHashes.length, { count: handedHashes.length })
          : t(kind === "smart" ? "shelfMain.customShelf.kind.smartHint" : "shelfMain.customShelf.kind.manualHint")}</p>
      </header>
      <div className="save-file-dialog-body">
        {mode === "add" ? <>
          <div className="save-file-muted">{t("shelfMain.customShelf.add.hint")}</div>
          {manualShelves.length === 0
            ? <div className="save-file-muted">{t("shelfMain.customShelf.add.empty")}</div>
            : <div className="custom-shelf-dialog-list" role="group" aria-label={t("shelfMain.customShelf.addTo")}>
              {manualShelves.map((shelf) => {
                const picked = pickedShelves.includes(shelf.id);
                return <button key={shelf.id} type="button" className="custom-shelf-dialog-pick" aria-pressed={picked}
                  onClick={() => setPickedShelves(prev => toggle(prev, shelf.id))}>
                  <span className="custom-shelf-dialog-pick-name">{shelf.name}</span>
                  <small>{shelfCount(shelf)}</small>
                </button>;
              })}
            </div>}
        </> : <>
          <label className="custom-shelf-dialog-field">
            <span className="custom-shelf-dialog-field-head">
              <span className="custom-shelf-dialog-caption">{t("shelfMain.customShelf.name")}</span>
              <span className="custom-shelf-dialog-counter" aria-hidden="true">
                {Array.from(name).length}/{MAX_CUSTOM_SHELF_NAME}
              </span>
            </span>
            <input ref={nameInput} type="text" value={name} maxLength={MAX_CUSTOM_SHELF_NAME} placeholder={t("shelfMain.customShelf.name.placeholder")}
              aria-label={t("shelfMain.customShelf.name")} onChange={event => setName(Array.from(event.target.value).slice(0, MAX_CUSTOM_SHELF_NAME).join(""))} />
          </label>
          {!canSave && <div className="save-file-muted">{t("shelfMain.customShelf.name.required")}</div>}

          <div className="custom-shelf-dialog-group">
            <div className="custom-shelf-dialog-caption">{t("shelfMain.customShelf.kind")}</div>
            <div className="custom-shelf-dialog-chips" role="group" aria-label={t("shelfMain.customShelf.kind")}>
              {kindButton("manual", "shelfMain.customShelf.kind.manual")}
              {kindButton("smart", "shelfMain.customShelf.kind.smart")}
            </div>
          </div>

          {kind === "smart" ? <>
            <div className="save-file-muted" role="status">{tn("shelfMain.customShelf.match", matchCount, { count: matchCount })}</div>
            <div className="custom-shelf-dialog-group">
              <div className="custom-shelf-dialog-caption">{t("shelfMain.customShelf.rule.status")}</div>
              <div className="custom-shelf-dialog-chips" role="group" aria-label={t("shelfMain.customShelf.rule.status")}>
                {STATUS_OPTIONS.map(({ status, label }) => {
                  const picked = (normalizedRule.statuses ?? []).includes(status);
                  return <button key={status} type="button" className="custom-shelf-dialog-chip" aria-pressed={picked}
                    onClick={() => setRule(prev => ({ ...prev, statuses: toggle(normalizeSmartShelfRule(prev).statuses ?? [], status) }))}>
                    {t(label)}
                  </button>;
                })}
                <button type="button" className="custom-shelf-dialog-chip" aria-pressed={Boolean(normalizedRule.favoritesOnly)}
                  onClick={() => setRule(prev => ({ ...prev, favoritesOnly: !prev.favoritesOnly }))}>
                  {t("shelfMain.customShelf.rule.favorites")}
                </button>
              </div>
            </div>
            {ruleGroup("shelfMain.customShelf.rule.tags", tagOptions, normalizedRule.tags,
              value => setRule(prev => ({ ...prev, tags: toggle(normalizeSmartShelfRule(prev).tags ?? [], value) })))}
            {ruleGroup("shelfMain.customShelf.rule.authors", authorOptions, normalizedRule.authors,
              value => setRule(prev => ({ ...prev, authors: toggle(normalizeSmartShelfRule(prev).authors ?? [], value) })))}
            {ruleGroup("shelfMain.customShelf.rule.languages", languageOptions, normalizedRule.languages,
              value => setRule(prev => ({ ...prev, languages: toggle(normalizeSmartShelfRule(prev).languages ?? [], value) })))}
            <label className="custom-shelf-dialog-field">
              <span className="custom-shelf-dialog-caption">{t("shelfMain.customShelf.rule.query")}</span>
              <input type="text" value={rule.query ?? ""} maxLength={80} placeholder={t("shelfMain.customShelf.rule.query.placeholder")}
                aria-label={t("shelfMain.customShelf.rule.query")} onChange={event => {
                  const query = event.target.value;
                  setRule(prev => ({ ...prev, query }));
                }} />
            </label>
            {ruleEmpty && <div className="save-file-muted">{t("shelfMain.customShelf.rule.empty")}</div>}
          </> : <>
            <div className="save-file-muted" role="status">{tn("shelfMain.selection.count", manualHashes.length, { count: manualHashes.length })}</div>
            <label className="shelf-filter-search">
              <input type="text" value={pickerQuery} placeholder={t("shelfMain.customShelf.manual.search")}
                aria-label={t("shelfMain.customShelf.manual.search")} onChange={event => setPickerQuery(event.target.value)} />
            </label>
            {pickerRows.length === 0
              ? <div className="save-file-muted">{t("shelfMain.customShelf.manual.empty")}</div>
              : <div className="custom-shelf-dialog-list" role="group" aria-label={t("shelfMain.customShelf.manual.search")}>
                {pickerRows.map((entry) => {
                  const key = customShelfBookKey(entry);
                  const picked = manualHashes.includes(key);
                  return <button key={entry.id} type="button" className="custom-shelf-dialog-pick" aria-pressed={picked}
                    onClick={() => setManualHashes(prev => toggle(prev, key))}>
                    <span className="custom-shelf-dialog-pick-name">{entry.title}</span>
                    {entry.creator && <small>{entry.creator}</small>}
                  </button>;
                })}
              </div>}
            <div className="save-file-muted">{t("shelfMain.customShelf.manual.hint")}</div>
          </>}
        </>}
      </div>
      <footer className="save-file-dialog-actions">
        {deleteButton}
        {mode === "add"
          ? <>
            <button type="button" onClick={() => {
              setMode("create");
              setKind("manual");
              setManualHashes(handedHashes);
            }}>{t("shelfMain.customShelf.new")}</button>
            <button type="button" onClick={props.onClose}>{t("common.cancel")}</button>
            <button type="button" className="primary" disabled={!pickedShelves.length || !handedHashes.length}
              onClick={confirmAdd}>{t("shelfMain.customShelf.add.confirm")}</button>
          </>
          : <>
            <button type="button" onClick={props.onClose}>{t("common.cancel")}</button>
            <button type="button" className="primary" disabled={!canSave} onClick={save}>{t("common.save")}</button>
          </>}
      </footer>
    </div>
  </div>;
}
