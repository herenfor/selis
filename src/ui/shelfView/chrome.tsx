import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { formatListKey } from "../bookFormatText";
import { compareShelfText } from "../shelf";
import { MENU_CLOSE_MS, useExitPresence } from "../menuMotion";
import { useUiText } from "../localization/UiLanguageProvider";
import { shortTabTitle } from "../readerTabs";
import type { ShelfSpaceKind } from "../shelfSpaces";
import {
  BookAddIcon,
  BookLogoIcon,
  CheckIcon,
  ChevronDownIcon,
  DeviceTransferIcon,
  EditIcon,
  FolderAddIcon,
  LockIcon,
  NewTabIcon,
  PlusIcon,
  ShelfIcon,
} from "./icons";
import { useDismissLayer } from "../useDismissLayer";

interface ShelfImportButtonProps {
  compact: boolean;
  disabled: boolean;
  /** Drag-and-drop works only with a mouse; hide the hint on touch. */
  showDropHint: boolean;
  /** Open folder the main action imports into; absent = shelf root. */
  targetName?: string;
  onImport(): void;
  onImportFolder?(): void;
  /** 设备互传, also reachable from 设置 → 数据与备份. */
  onOpenLanTransfer?(): void;
  lanTransferDisabled?: boolean;
  /** A34 (Windows): the remembered "copy into the library" choice; absent hides it. */
  copyToLibrary?: boolean;
  onCopyToLibraryChange?(copy: boolean): void;
  autoSeriesFolder?: boolean;
  onAutoSeriesFolderChange?(enabled: boolean): void;
}

/**
 * Shelf import entry. With directory import or device transfer available it is
 * a split button (main action = 导入图书, caret = menu); on phones the whole 导入
 * button opens the menu. The menu animates in/out with the shared popover motion.
 */
export function ShelfImportButton(props: ShelfImportButtonProps) {
  const { t } = useUiText();
  const importTip = props.targetName === undefined
    ? t(formatListKey("shelf.import.tip"))
    : t(formatListKey("shelf.import.toFolder.tip"), { name: props.targetName });
  const [open, setOpen] = useState(false);
  const { present, closing } = useExitPresence(open);
  const wrapRef = useRef<HTMLDivElement>(null);

  useDismissLayer(open, () => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  useEffect(() => {
    if (props.disabled) setOpen(false);
  }, [props.disabled]);

  const { autoSeriesFolder, onAutoSeriesFolderChange } = props;
  const showSeries = autoSeriesFolder !== undefined && !!onAutoSeriesFolderChange;
  if (!props.onImportFolder && !props.onOpenLanTransfer && !showSeries) {
    return (
      <button
        className={`shelf-btn-primary${props.compact ? " shelf-mobile-import-btn" : ""}`}
        type="button"
        onClick={() => props.onImport()}
        disabled={props.disabled}
        title={importTip}
      >
        <PlusIcon />
        <span>{props.compact ? t("shelf.import.short") : t("shelf.import.books")}</span>
      </button>
    );
  }

  const choose = (action: () => void) => {
    setOpen(false);
    action();
  };

  return (
    <div className="shelf-import-split" ref={wrapRef}>
      {props.compact ? (
        <button
          className="shelf-btn-primary shelf-mobile-import-btn"
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          disabled={props.disabled}
          title={t("shelf.import.menu.tip")}
        >
          <PlusIcon />
          <span>{t("shelf.import.short")}</span>
        </button>
      ) : (
        <>
          <button
            className="shelf-btn-primary shelf-import-main"
            type="button"
            onClick={() => props.onImport()}
            disabled={props.disabled}
            title={importTip}
          >
            <PlusIcon />
            <span>{t("shelf.import.books")}</span>
          </button>
          <button
            className="shelf-btn-primary shelf-import-caret"
            type="button"
            aria-label={t("shelf.import.more")}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            disabled={props.disabled}
          >
            <ChevronDownIcon />
          </button>
        </>
      )}
      {present && (
        <div className={`shelf-import-menu${closing ? " is-closing" : ""}`} role="menu" aria-label={t("shelf.import.menu")}>
          <button className="shelf-import-menu-item" type="button" role="menuitem" onClick={() => choose(props.onImport)}>
            <span className="shelf-import-menu-icon"><BookAddIcon /></span>
            <span className="shelf-import-menu-text">
              <strong>{t("shelf.import.books")}</strong>
              <small>{t(formatListKey("shelf.import.books.detail"))}</small>
            </span>
          </button>
          {props.onImportFolder && (
            <button className="shelf-import-menu-item" type="button" role="menuitem" onClick={() => choose(props.onImportFolder!)}>
              <span className="shelf-import-menu-icon"><FolderAddIcon /></span>
              <span className="shelf-import-menu-text">
                <strong>{t("shelf.import.folder")}</strong>
                <small>{t("shelf.import.folder.detail")}</small>
              </span>
            </button>
          )}
          {props.onOpenLanTransfer && (
            <button
              className="shelf-import-menu-item"
              type="button"
              role="menuitem"
              disabled={props.lanTransferDisabled}
              onClick={() => choose(props.onOpenLanTransfer!)}
            >
              <span className="shelf-import-menu-icon"><DeviceTransferIcon /></span>
              <span className="shelf-import-menu-text">
                <strong>{t("shelfMenu.lan")}</strong>
                <small>{t("shelf.import.lan.detail")}</small>
              </span>
            </button>
          )}
          {props.copyToLibrary !== undefined && props.onCopyToLibraryChange && (
            <label className="shelf-import-menu-check">
              <input
                type="checkbox"
                checked={props.copyToLibrary}
                onChange={(event) => props.onCopyToLibraryChange!(event.target.checked)}
              />
              <span className="shelf-import-menu-text">
                <strong>{t("shelf.import.copy")}</strong>
                <small>{t("shelf.import.copy.detail")}</small>
              </span>
            </label>
          )}
          {showSeries && (
            <label className="shelf-import-menu-check">
              <input type="checkbox" checked={autoSeriesFolder} onChange={event => onAutoSeriesFolderChange(event.target.checked)} />
              <span className="shelf-import-menu-text"><strong>{t("shelf.import.autoSeriesFolder")}</strong></span>
            </label>
          )}
          {props.showDropHint && <p className="shelf-import-menu-hint">{t(formatListKey(props.onImportFolder ? "shelf.import.dropHint" : "shelf.import.dropHint.booksOnly"))}</p>}
        </div>
      )}
    </div>
  );
}

export interface ShelfSwitchProps {
  active: ShelfSpaceKind;
  /** Shelves offered besides the library, in menu order. */
  spaces: readonly ShelfSpaceKind[];
  /** A configured password: the private row reads “needs password” instead of “set a password”. */
  privateConfigured: boolean;
  onSelect(kind: ShelfSpaceKind): void;
  /** Leaves a locked shelf for the library. */
  onLock(): void;
}

export interface ShelfBrandCustomShelfItem {
  id: string;
  name: string;
  kind: "manual" | "smart";
  count?: number;
}

export interface ShelfBrandCustomShelvesProps {
  shelves: readonly ShelfBrandCustomShelfItem[];
  activeId: string | null;
  libraryCount?: number;
  onSelectLibrary(): void;
  onSelectShelf(shelfId: string): void;
  onCreate?(): void;
  onEdit?(shelfId: string): void;
}

export interface ShelfBrandTitleFitInput {
  /** Available horizontal budget for the shelf brand zone (px). */
  readonly availableZoneWidth: number;
  /** Optional CSS max-width applied to the switch button (Infinity when unconstrained). */
  readonly switchMaxWidth?: number;
  /** Width reserved for the private-shelf lock button and its gap (px). */
  readonly lockReserveWidth?: number;
  /** Width of non-title chrome when the title is visible (badge, padding, chevron, gaps; px). */
  readonly fixedChromeWidth: number;
  /** Width of one full-width CJK character (`1em` = computed font-size of `.shelf-brand-title`, px). */
  readonly fullWidthCharPx: number;
}

/**
 * Hide the shelf name when remaining space cannot fit one complete full-width
 * CJK character, preventing half-clipped glyphs on narrow tablet/split layouts (#60).
 */
export function shouldHideShelfBrandTitle(input: ShelfBrandTitleFitInput): boolean {
  if (!(input.availableZoneWidth > 0) || !(input.fullWidthCharPx > 0)) return false;
  const zoneBudget = Math.max(0, input.availableZoneWidth - (input.lockReserveWidth ?? 0));
  const effectiveBudget = input.switchMaxWidth !== undefined && Number.isFinite(input.switchMaxWidth)
    ? Math.min(zoneBudget, input.switchMaxWidth)
    : zoneBudget;
  const availableTitleWidth = effectiveBudget - input.fixedChromeWidth;
  return availableTitleWidth < Math.ceil(input.fullWidthCharPx);
}

/**
 * The shelf title. With other spaces or custom shelves available it is a
 * switcher: the menu lists the library, user-created custom/smart shelves, and
 * any private space; a locked shelf adds a 锁定 button beside the title.
 */
export function ShelfBrand(props: {
  switcher?: ShelfSwitchProps;
  customShelves?: ShelfBrandCustomShelvesProps;
  disabled: boolean;
}) {
  const { t } = useUiText();
  const switcher = props.switcher;
  const customShelves = props.customShelves;
  const [open, setOpen] = useState(false);
  const [titleHidden, setTitleHidden] = useState(false);
  const { present, closing } = useExitPresence(open);
  const wrapRef = useRef<HTMLDivElement>(null);
  const switchRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLSpanElement>(null);
  const shownChromeRef = useRef<{ padX: number; gap: number; chevronW: number } | null>(null);
  useDismissLayer(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("pointerdown", onDown);
    };
  }, [open]);
  useEffect(() => {
    if (props.disabled) setOpen(false);
  }, [props.disabled]);

  const isPrivate = switcher?.active === "private";
  const activeCustom = !isPrivate && customShelves?.activeId
    ? customShelves.shelves.find((shelf) => shelf.id === customShelves.activeId) ?? null
    : null;
  const title = isPrivate
    ? t("shelfMain.space.private")
    : activeCustom
      ? activeCustom.name
      : t("shelfMain.brand");
  const hasSpaces = Boolean(switcher && switcher.spaces.length > 0);
  const isSwitcher = hasSpaces || Boolean(customShelves);

  useLayoutEffect(() => {
    const zone = wrapRef.current;
    const titleEl = titleRef.current;
    const view = zone?.ownerDocument?.defaultView;
    if (!zone || !titleEl || !view || typeof view.getComputedStyle !== "function") return;

    const readStyle = (el: Element): CSSStyleDeclaration => view.getComputedStyle(el);
    const isElement = (node: Element): node is HTMLElement =>
      typeof (node as HTMLElement).getBoundingClientRect === "function";

    const measure = () => {
      const parent = zone.parentElement;
      const zoneRect = zone.getBoundingClientRect();
      let availableZoneWidth = zoneRect.width;
      if (parent) {
        const parentRect = parent.getBoundingClientRect();
        const parentCs = readStyle(parent);
        const padL = parseFloat(parentCs.paddingLeft) || 0;
        const padR = parseFloat(parentCs.paddingRight) || 0;
        const parentInner = Math.max(0, parentRect.width - padL - padR);
        const colGap = parseFloat(parentCs.columnGap) || parseFloat(parentCs.gap) || 0;
        const isGrid = String(parentCs.display ?? "").includes("grid");
        const sameRowSiblings: HTMLElement[] = [];
        for (const child of Array.from(parent.children)) {
          if (child === zone || !isElement(child)) continue;
          const r = child.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          if (r.bottom > zoneRect.top + 1 && r.top < zoneRect.bottom - 1) {
            sameRowSiblings.push(child);
          }
        }
        if (sameRowSiblings.length === 0) {
          availableZoneWidth = parentInner;
        } else if (isGrid && sameRowSiblings.length >= 2) {
          // Wide 3-column desktop bar (`brand | search | actions`): brand is unconstrained (`auto`).
          availableZoneWidth = Math.max(zoneRect.width, parentInner);
        } else {
          let siblingsWidth = 0;
          for (const sibling of sameRowSiblings) siblingsWidth += sibling.getBoundingClientRect().width;
          availableZoneWidth = Math.max(0, parentInner - siblingsWidth - colGap * sameRowSiblings.length);
        }
      }

      const fullWidthCharPx = parseFloat(readStyle(titleEl).fontSize) || 16;
      const badgeEl = zone.querySelector<HTMLElement>(".shelf-logo-badge");
      const badgeW = badgeEl?.getBoundingClientRect().width || 32;
      const lockEl = zone.querySelector<HTMLElement>(".shelf-space-lock");
      const zoneCs = readStyle(zone);
      const zoneGap = parseFloat(zoneCs.columnGap) || parseFloat(zoneCs.gap) || 6;
      const lockReserveWidth = lockEl ? (lockEl.getBoundingClientRect().width + zoneGap) : 0;

      let switchMaxWidth = Number.POSITIVE_INFINITY;
      let fixedChromeWidth: number;
      const switchEl = switchRef.current;
      if (isSwitcher && switchEl) {
        const switchCs = readStyle(switchEl);
        const parsedMax = parseFloat(switchCs.maxWidth);
        if (Number.isFinite(parsedMax) && parsedMax > 0) switchMaxWidth = parsedMax;

        // Capture shown-state chrome geometry so hiding/showing never creates oscillation.
        if (zone.getAttribute("data-title-hidden") !== "true") {
          const padX = (parseFloat(switchCs.paddingLeft) || 0) + (parseFloat(switchCs.paddingRight) || 0);
          const gap = parseFloat(switchCs.columnGap) || parseFloat(switchCs.gap) || 10;
          const chevronEl = Array.from(switchEl.children).find(
            (child): child is HTMLElement => isElement(child) && child.classList.contains("shelf-svg-icon"),
          );
          const chevronW = chevronEl && readStyle(chevronEl).display !== "none"
            ? (chevronEl.getBoundingClientRect().width || 14)
            : 0;
          shownChromeRef.current = { padX, gap, chevronW };
        }
        const chrome = shownChromeRef.current ?? { padX: 12, gap: 10, chevronW: isPrivate ? 0 : 14 };
        fixedChromeWidth = chrome.padX + badgeW + chrome.gap + (chrome.chevronW > 0 ? chrome.chevronW + chrome.gap : 0);
      } else {
        fixedChromeWidth = badgeW + zoneGap;
      }

      const hide = shouldHideShelfBrandTitle({
        availableZoneWidth,
        switchMaxWidth,
        lockReserveWidth,
        fixedChromeWidth,
        fullWidthCharPx,
      });
      setTitleHidden((prev) => (prev === hide ? prev : hide));
    };

    measure();
    if (typeof ResizeObserver === "undefined") {
      view.addEventListener("resize", measure);
      return () => view.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(zone);
    if (zone.parentElement) {
      observer.observe(zone.parentElement);
      for (const child of Array.from(zone.parentElement.children)) {
        if (child !== zone && isElement(child)) observer.observe(child);
      }
    }
    view.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      view.removeEventListener("resize", measure);
    };
  }, [isSwitcher, isPrivate, title]);

  const badge = (
    <div className="shelf-logo-badge" aria-hidden="true">
      {isPrivate ? <LockIcon logo /> : activeCustom ? <ShelfIcon /> : <BookLogoIcon />}
    </div>
  );
  if (!hasSpaces && !customShelves) {
    return (
      <div className="shelf-brand-zone-zen" ref={wrapRef} data-title-hidden={titleHidden ? "true" : undefined}>
        {badge}
        <span className="shelf-brand-title" ref={titleRef} title={title}>{title}</span>
      </div>
    );
  }
  const chooseSpace = (kind: ShelfSpaceKind) => {
    setOpen(false);
    if (kind === "library") {
      customShelves?.onSelectLibrary();
    }
    if (switcher && kind !== switcher.active) switcher.onSelect(kind);
  };
  const chooseCustomShelf = (shelfId: string) => {
    setOpen(false);
    if (isPrivate && switcher) switcher.onSelect("library");
    customShelves?.onSelectShelf(shelfId);
  };
  const isLibraryActive = !isPrivate && !activeCustom;
  const privateRow = (kind: ShelfSpaceKind) => {
    const active = switcher?.active === kind;
    const detail = active ? null
      : switcher?.privateConfigured ? t("shelfMain.space.private.locked") : t("shelfMain.space.private.setup");
    return (
      <button key={kind} className="shelf-import-menu-item" type="button" role="menuitemradio"
        aria-checked={active} disabled={props.disabled} onClick={() => chooseSpace(kind)}>
        <span className="shelf-import-menu-icon"><LockIcon /></span>
        <span className="shelf-import-menu-text">
          <strong>{t("shelfMain.space.private")}</strong>
          {detail && <small>{detail}</small>}
        </span>
        {active && <span className="shelf-space-check"><CheckIcon /></span>}
      </button>
    );
  };
  return (
    <div className="shelf-brand-zone-zen shelf-space-zone" ref={wrapRef} data-title-hidden={titleHidden ? "true" : undefined}>
      <button ref={switchRef} className="shelf-space-switch" type="button" aria-haspopup="menu" aria-expanded={open}
        aria-label={t("shelfMain.space.switch")} title={title}
        disabled={props.disabled} onClick={() => setOpen((value) => !value)}>
        {badge}
        <span className="shelf-brand-title" ref={titleRef}>{title}</span>
        <ChevronDownIcon />
      </button>
      {isPrivate && switcher && (
        <button className="shelf-space-lock" type="button" onClick={switcher.onLock}
          title={t("shelfMain.space.lock.tip")} disabled={props.disabled}>
          <LockIcon />
          <span>{t("shelfMain.space.lock")}</span>
        </button>
      )}
      {present && (
        <div className={`shelf-import-menu shelf-space-menu${closing ? " is-closing" : ""}`} role="menu" aria-label={t("shelfMain.space.switch")}>
          <button className="shelf-import-menu-item" type="button" role="menuitemradio"
            aria-checked={isLibraryActive} disabled={props.disabled} onClick={() => chooseSpace("library")}>
            <span className="shelf-import-menu-icon"><BookLogoIcon /></span>
            <span className="shelf-import-menu-text">
              <strong>{t("shelfMain.brand")}</strong>
              {customShelves?.libraryCount !== undefined && <small>{customShelves.libraryCount}</small>}
            </span>
            {isLibraryActive && <span className="shelf-space-check"><CheckIcon /></span>}
          </button>
          {customShelves && (
            <>
              <div className="shelf-space-divider" aria-hidden="true" />
              <div className="shelf-space-section-label">{t("shelfMenu.customShelf.section")}</div>
              {customShelves.shelves.map((shelf) => {
                const active = !isPrivate && customShelves.activeId === shelf.id;
                const kindLabel = t(shelf.kind === "smart" ? "shelfMenu.customShelf.kind.smart" : "shelfMenu.customShelf.kind.manual");
                const sub = shelf.count !== undefined ? `${kindLabel} · ${shelf.count}` : kindLabel;
                return (
                  <div key={shelf.id} className="shelf-space-custom-row">
                    <button
                      className="shelf-import-menu-item shelf-space-custom-main"
                      type="button"
                      role="menuitemradio"
                      aria-checked={active}
                      data-custom-shelf={shelf.id}
                      disabled={props.disabled}
                      onClick={() => chooseCustomShelf(shelf.id)}
                    >
                      <span className="shelf-import-menu-icon"><ShelfIcon /></span>
                      <span className="shelf-import-menu-text">
                        <strong title={shelf.name}>{shelf.name}</strong>
                        <small>{sub}</small>
                      </span>
                      {active && <span className="shelf-space-check"><CheckIcon /></span>}
                    </button>
                    {!isPrivate && customShelves.onEdit && (
                      <button
                        className="shelf-space-edit-btn"
                        type="button"
                        disabled={props.disabled}
                        aria-label={t("shelfMain.customShelf.edit")}
                        title={t("shelfMain.customShelf.edit")}
                        onClick={(event) => {
                          event.stopPropagation();
                          setOpen(false);
                          customShelves.onEdit?.(shelf.id);
                        }}
                      >
                        <EditIcon />
                      </button>
                    )}
                  </div>
                );
              })}
              {!isPrivate && customShelves.onCreate && (
                <button
                  className="shelf-import-menu-item shelf-space-create-item"
                  type="button"
                  role="menuitem"
                  disabled={props.disabled}
                  onClick={() => {
                    setOpen(false);
                    customShelves.onCreate?.();
                  }}
                >
                  <span className="shelf-import-menu-icon"><PlusIcon /></span>
                  <span className="shelf-import-menu-text">
                    <strong>{t("shelfMenu.customShelf.create")}</strong>
                  </span>
                </button>
              )}
            </>
          )}
          {hasSpaces && switcher && (
            <>
              <div className="shelf-space-divider" aria-hidden="true" />
              {switcher.spaces.map(privateRow)}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A11: “choose a book for a new tab”, started from the reader's + panel. Esc or
 * Cancel goes back to the book the reader came from; open books carry a badge.
 */
export function ShelfTabPickBar(props: {
  pick: { count: number; returnTitle: string | null; onCancel(): void };
  max: number;
  openIds: ReadonlySet<string>;
}) {
  const { t } = useUiText();
  const { onCancel } = props.pick;
  useDismissLayer(true, onCancel, "workspace");
  const escape = (id: string) => (typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id.replace(/["\\]/g, "\\$&"));
  const badge = [...props.openIds].map((id) => `.shelf-view.is-tab-pick [data-book-id="${escape(id)}"]`).join(",");
  return <>
    {badge && <style>{`${badge} { --shelf-tab-open-badge: ${JSON.stringify(t("shelf.tabPick.open"))}; }`}</style>}
    <div className="shelf-tab-pick" role="status">
      <NewTabIcon />
      <span className="shelf-tab-pick-title">{t("shelf.tabPick.title")}</span>
      <span className="shelf-tab-pick-count">{t("shelf.tabPick.count", { count: props.pick.count, max: props.max })}</span>
      <button type="button" className="ui-btn shelf-tab-pick-cancel" onClick={onCancel}>
        {props.pick.returnTitle ? t("shelf.tabPick.cancel", { title: shortTabTitle(props.pick.returnTitle, 12) }) : t("shelf.tabPick.cancelPlain")}
      </button>
    </div>
  </>;
}

/** The one presentation for an empty shelf, an empty scope and a list with no match. */
export function ShelfEmptyState(props: { icon: ReactNode; title: string; hint: string; children?: ReactNode }) {
  return (
    <div className="shelf-empty">
      <div className="shelf-empty-icon" aria-hidden="true">
        {props.icon}
      </div>
      <div className="shelf-empty-title">{props.title}</div>
      <div className="shelf-empty-hint">{props.hint}</div>
      {props.children}
    </div>
  );
}

/* =========================================================================
 * 极简下拉选择组件
 * ========================================================================= */

export interface ShelfSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export function ShelfSelect(props: {
  value: string;
  options: ShelfSelectOption[];
  onChange(value: string): void;
  title?: string;
  ariaLabel?: string;
  placeholder?: string;
  className?: string;
  busy?: boolean;
  portal?: boolean;
  align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [portalStyle, setPortalStyle] = useState<{ style: CSSProperties; openUp: boolean } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);

  const closeDropdown = useCallback(() => {
    if (!open || closing) return;
    setClosing(true);
    timerRef.current = window.setTimeout(() => {
      setOpen(false);
      setClosing(false);
      timerRef.current = null;
    }, MENU_CLOSE_MS);
  }, [open, closing]);

  useDismissLayer(open, closeDropdown);

  const updatePortalPosition = useCallback(() => {
    if (!props.portal || !ref.current || typeof window === "undefined") {
      setPortalStyle(null);
      return;
    }
    const rect = ref.current.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setPortalStyle(null);
      return;
    }
    const margin = 12;
    const minWidth = Math.max(140, Math.round(rect.width));
    const maxWidth = Math.min(360, Math.max(180, window.innerWidth - margin * 2));
    const spaceBelow = Math.max(0, window.innerHeight - rect.bottom - margin);
    const spaceAbove = Math.max(0, rect.top - margin);
    const estHeight = Math.min(280, Math.max(48, props.options.length * 34 + 10));
    const openUp = spaceBelow < estHeight && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(280, openUp ? spaceAbove : spaceBelow));
    const preferRight = props.align === "right" || rect.left + minWidth > window.innerWidth - margin;
    const style: CSSProperties = {
      minWidth: `${minWidth}px`,
      maxWidth: `${maxWidth}px`,
      maxHeight: `${Math.round(maxHeight)}px`,
      ...(preferRight
        ? { right: `${Math.max(margin, Math.round(window.innerWidth - rect.right))}px`, left: "auto" }
        : { left: `${Math.max(margin, Math.round(rect.left))}px`, right: "auto" }),
      ...(openUp
        ? { bottom: `${Math.max(margin, Math.round(window.innerHeight - rect.top + 5))}px`, top: "auto", transformOrigin: "bottom center" }
        : { top: `${Math.round(rect.bottom + 5)}px`, bottom: "auto", transformOrigin: "top center" }),
    };
    setPortalStyle({ style, openUp });
  }, [props.portal, props.align, props.options.length]);

  const toggleDropdown = useCallback(() => {
    if (closing) return;
    if (open) {
      closeDropdown();
    } else {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setClosing(false);
      setOpen(true);
    }
  }, [open, closing, closeDropdown]);

  useLayoutEffect(() => {
    if (!props.portal || (!open && !closing)) return;
    updatePortalPosition();
  }, [props.portal, open, closing, updatePortalPosition]);

  useEffect(() => {
    if (!open || closing) return;
    const onDown = (e: PointerEvent): void => {
      const target = e.target as Node | null;
      if (!target) return;
      if (!ref.current?.contains(target) && !popRef.current?.contains(target)) closeDropdown();
    };
    const onScroll = (e: Event): void => {
      if (!props.portal) return;
      const target = e.target as Node | null;
      if (target && popRef.current?.contains(target)) return;
      updatePortalPosition();
    };
    window.addEventListener("pointerdown", onDown);
    if (props.portal) {
      window.addEventListener("scroll", onScroll, true);
      window.addEventListener("resize", updatePortalPosition);
    }
    return () => {
      window.removeEventListener("pointerdown", onDown);
      if (props.portal) {
        window.removeEventListener("scroll", onScroll, true);
        window.removeEventListener("resize", updatePortalPosition);
      }
    };
  }, [open, closing, closeDropdown, props.portal, updatePortalPosition]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const matched = props.options.find((o) => o.value === props.value);
  const label = matched?.label ?? props.placeholder ?? props.options[0]?.label ?? "";
  const isPlaceholder = !matched && props.placeholder !== undefined;
  const wrapClass = `shelf-select-wrap${props.className ? ` ${props.className}` : ""}`;

  const popNode = (open || closing) ? (
    <div
      ref={popRef}
      className={`shelf-select-pop${props.portal && portalStyle ? " is-portal" : ""}${portalStyle?.openUp ? " is-up" : ""}${closing ? " closing" : ""}`}
      role="listbox"
      style={props.portal ? portalStyle?.style : undefined}
    >
      {props.options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={`shelf-select-option${o.value === props.value ? " selected" : ""}`}
          role="option"
          aria-selected={o.value === props.value}
          disabled={o.disabled}
          onClick={() => {
            props.onChange(o.value);
            closeDropdown();
          }}
        >
          <span>{o.label}</span>
          {o.value === props.value ? (
            <span className="shelf-select-check">
              <CheckIcon />
            </span>
          ) : null}
        </button>
      ))}
    </div>
  ) : null;

  const portalHost = props.portal && typeof document !== "undefined"
    ? ((ref.current?.closest(".app") as HTMLElement | null) ?? document.body)
    : null;

  return (
    <div className={wrapClass} ref={ref}>
      <button
        type="button"
        className={`shelf-select-btn${open && !closing ? " open" : ""}${isPlaceholder ? " is-placeholder" : ""}`}
        title={props.title}
        aria-label={props.ariaLabel}
        disabled={props.busy}
        aria-expanded={open && !closing}
        onClick={toggleDropdown}
      >
        <span>{label}</span>
        <span className="shelf-select-arrow" aria-hidden="true" />
      </button>
      {popNode && (portalHost ? createPortal(popNode, portalHost) : popNode)}
    </div>
  );
}

/* =========================================================================
 * 首字母快速索引轨与拼音边界算法 (A-Z Fast Index Rail)
 * ========================================================================= */

const AZ_LETTERS = [
  "A", "B", "C", "D", "E", "F", "G", "H", "I", "J",
  "K", "L", "M", "N", "O", "P", "Q", "R", "S", "T",
  "U", "V", "W", "X", "Y", "Z", "#"
];

const PINYIN_BOUNDS = [
  { letter: "A", char: "阿" },
  { letter: "B", char: "八" },
  { letter: "C", char: "嚓" },
  { letter: "D", char: "哒" },
  { letter: "E", char: "妸" },
  { letter: "F", char: "发" },
  { letter: "G", char: "旮" },
  { letter: "H", char: "哈" },
  { letter: "J", char: "击" },
  { letter: "K", char: "咔" },
  { letter: "L", char: "垃" },
  { letter: "M", char: "妈" },
  { letter: "N", char: "拿" },
  { letter: "O", char: "噢" },
  { letter: "P", char: "妑" },
  { letter: "Q", char: "七" },
  { letter: "R", char: "呥" },
  { letter: "S", char: "仨" },
  { letter: "T", char: "他" },
  { letter: "W", char: "穵" },
  { letter: "X", char: "夕" },
  { letter: "Y", char: "丫" },
  { letter: "Z", char: "帀" },
];

export function getInitialLetter(str: string): string {
  if (!str) return "#";
  const ch = str.trim().charAt(0);
  if (/[a-zA-Z]/.test(ch)) return ch.toUpperCase();
  if (/[\u4e00-\u9fa5]/.test(ch)) {
    for (let i = PINYIN_BOUNDS.length - 1; i >= 0; i--) {
      if (compareShelfText(ch, PINYIN_BOUNDS[i].char) >= 0) {
        return PINYIN_BOUNDS[i].letter;
      }
    }
  }
  return "#";
}

interface ShelfAZRailProps {
  letterIndexMap: Map<string, number>;
  onSelectLetter(letter: string, targetIndex: number): void;
}

export const ShelfAZRail = memo(function ShelfAZRail({ letterIndexMap, onSelectLetter }: ShelfAZRailProps) {
  const { t } = useUiText();
  return (
    <div className="shelf-az-rail" aria-label={t("shelfMenu.azRail")}>
      {AZ_LETTERS.map((letter) => {
        const hasBooks = letterIndexMap.has(letter);
        return (
          <button
            key={letter}
            className={`shelf-az-letter${!hasBooks ? " disabled" : ""}`}
            type="button"
            disabled={!hasBooks}
            onClick={() => {
              const idx = letterIndexMap.get(letter);
              if (idx !== undefined) {
                onSelectLetter(letter, idx);
              }
            }}
            title={hasBooks ? t("shelfMenu.azRail.jump", { letter }) : undefined}
          >
            {letter}
          </button>
        );
      })}
    </div>
  );
});
