import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useDismissLayer } from "./useDismissLayer";
import { navigateByArrow } from "./controls/arrowNavigation";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { useUiText } from "./localization/UiLanguageProvider";
import { NOTE_COLOR_NAMES, NOTE_STYLES, type NoteColor, type NoteStyle } from "./notes";
import { highlightColorProps, type HighlightTarget } from "./highlightModel";
import type { HighlightPreferences } from "./highlightPreferences";
import { HighlightColorPicker } from "./HighlightColorPicker";
import { ChevronDownIcon, CopyIcon, CopyOriginalIcon, ExtendPageIcon, GlobeIcon, HighlighterIcon, NoteIcon, ShareIcon, SparklesIcon, TrashIcon } from "./readerIcons";
import { useMenuTip } from "./useMenuTip";
import "./highlightMenu.css";

export interface ReaderSelectionPayload {
  text: string;
  /** Optional canonical original quote for the explicit "copy original" action. */
  originalText?: string;
  /** Optional caller-owned anchor information; the menu does not interpret it. */
  start?: number;
  end?: number;
  [key: string]: unknown;
}

export interface ContextMenuPoint {
  x: number;
  y: number;
}

export interface ContextMenuViewport {
  width: number;
  height: number;
}

export interface ContextMenuSize {
  width: number;
  height: number;
}

export interface ContextMenuPlacement extends ContextMenuPoint {
  horizontal: "left" | "right";
  vertical: "above" | "below";
}

export interface ContextMenuRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ContextMenuPlacementOptions {
  anchorRect?: ContextMenuRect;
  aboveGap?: number;
  belowGap?: number;
  topMargin?: number;
  bottomMargin?: number;
  preferAboveOnTightFit?: boolean;
}

const MENU_MARGIN = 8;
const DEFAULT_SIZE: ContextMenuSize = { width: 176, height: 48 };
const DEFAULT_ANCHOR_GAP = 10;

export function isUsableSelection(selection: ReaderSelectionPayload | null | undefined): selection is ReaderSelectionPayload {
  return Boolean(selection && selection.text.trim().length > 0);
}

/** Clamp a popup to the viewport and choose the least-obstructive direction. */
export function getContextMenuPlacement(
  point: ContextMenuPoint,
  viewport: ContextMenuViewport,
  size: ContextMenuSize = DEFAULT_SIZE,
  margin = MENU_MARGIN,
  options?: ContextMenuPlacementOptions,
): ContextMenuPlacement {
  const width = Math.max(1, size.width);
  const height = Math.max(1, size.height);
  const maxX = Math.max(margin, viewport.width - width - margin);
  const topMin = options?.topMargin ?? margin;
  const bottomMargin = options?.bottomMargin ?? margin;
  const bottomMax = viewport.height - bottomMargin;
  const horizontal = point.x + width + margin > viewport.width ? "left" : "right";
  const rawX = horizontal === "left" ? point.x - width : point.x;

  const anchorRect = options?.anchorRect;
  if (anchorRect) {
    const aboveGap = options.aboveGap ?? DEFAULT_ANCHOR_GAP;
    const belowGap = options.belowGap ?? DEFAULT_ANCHOR_GAP;
    const belowY = anchorRect.bottom + belowGap;
    const aboveY = anchorRect.top - aboveGap - height;
    const fitsBelow = belowY + height <= bottomMax;
    const fitsAbove = aboveY >= topMin;
    let vertical: "above" | "below";
    let y: number;
    if (fitsBelow) {
      vertical = "below";
      y = Math.max(topMin, belowY);
    } else if (fitsAbove) {
      vertical = "above";
      y = Math.max(topMin, Math.min(bottomMax - height, aboveY));
    } else if (options.preferAboveOnTightFit !== false) {
      vertical = "above";
      y = topMin;
    } else {
      vertical = "below";
      y = Math.max(topMin, bottomMax - height);
    }
    const desiredX = rawX < margin || rawX > maxX
      ? (anchorRect.left + anchorRect.right - width) / 2
      : rawX;
    const x = Math.min(Math.max(margin, desiredX), maxX);
    return { x, y, horizontal, vertical };
  }

  const maxY = Math.max(topMin, bottomMax - height);
  const vertical = point.y + height + bottomMargin > viewport.height ? "above" : "below";
  const desiredY = vertical === "above" ? point.y - height : point.y;
  const x = Math.min(Math.max(margin, rawX), maxX);
  const y = Math.min(Math.max(topMin, desiredY), maxY);
  return { x, y, horizontal, vertical };
}

function parsePx(raw: string | null | undefined): number {
  if (!raw) return 0;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function readSafeAreaInsets(el: HTMLElement | null): { top: number; bottom: number } {
  if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return { top: 0, bottom: 0 };
  }
  try {
    const elStyle = el ? window.getComputedStyle(el) : null;
    const rootStyle = typeof document !== "undefined" && document.documentElement
      ? window.getComputedStyle(document.documentElement)
      : null;
    return {
      top: Math.max(parsePx(elStyle?.scrollMarginTop), parsePx(rootStyle?.getPropertyValue("--safe-top"))),
      bottom: Math.max(parsePx(elStyle?.scrollMarginBottom), parsePx(rootStyle?.getPropertyValue("--safe-bottom"))),
    };
  } catch {
    return { top: 0, bottom: 0 };
  }
}

function measureMenuSize(el: HTMLElement | null): ContextMenuSize {
  if (!el) return DEFAULT_SIZE;
  const { offsetWidth, offsetHeight } = el;
  if (offsetWidth > 0 && offsetHeight > 0) {
    return { width: offsetWidth, height: offsetHeight };
  }
  const rect = el.getBoundingClientRect?.();
  if (rect && rect.width > 0 && rect.height > 0) {
    return { width: rect.width, height: rect.height };
  }
  return DEFAULT_SIZE;
}

/** Highlight actions of the menu (ER-0106); without it the menu offers copy and add note only. */
export interface ReaderHighlightMenu {
  /** The highlight the selection lies entirely inside, or null for plain text. */
  target: HighlightTarget | null;
  preferences: HighlightPreferences;
  /** Plain text: highlight now with this style and color. */
  onHighlight(style: NoteStyle, color: NoteColor): void;
  /** On a highlight: change its color and/or style at once; the menu stays. */
  onRestyle(target: HighlightTarget, patch: { style?: NoteStyle; color?: NoteColor }): void;
  onSetCustomColor(hex: string): void;
  onEditNote(target: HighlightTarget): void;
  onDelete(target: HighlightTarget): void;
}

export interface ReaderContextMenuProps {
  selection: ReaderSelectionPayload | null;
  position: ContextMenuPoint;
  /** Optional full visible selection bounds used to avoid overlapping selected text and handles. */
  anchorRect?: ContextMenuRect;
  /** Gap above `anchorRect.top` when flipping the menu above the selection. */
  aboveGap?: number;
  /** Gap below `anchorRect.bottom` when placing the menu below the selection. */
  belowGap?: number;
  /** When neither below nor above fits, pin to the top edge (true) or bottom edge (false). */
  preferAboveOnTightFit?: boolean;
  /** Coordinates are viewport-relative; the component itself is position: fixed. */
  onCopy?(text: string): void;
  onCopyOriginal?(text: string): void;
  onAddNote(selection: ReaderSelectionPayload): void;
  /** Opens the share card for the selection; on a highlight, with its note and colour (ER-0119). */
  onShare?(selection: ReaderSelectionPayload, target: HighlightTarget | null): void;
  /** Looks the selected text up in the system browser (ER-0181). */
  onWebSearch?(text: string): void;
  /** Opens the BYOK AI selection explain popover; supplied only when BYOK AI is fully configured. */
  onExplainSelection?(selection: ReaderSelectionPayload): void;
  /** Contextual cross-page selection strip shown when reaching page end or already spanning pages (#33). */
  crossPageBar?: {
    readonly active: boolean;
    readonly canPrev: boolean;
    readonly canNext: boolean;
    readonly onStep: (direction: 1 | -1) => void;
  };
  /** Temporarily hides the menu while the user drags the cross-page teardrop handle. */
  hidden?: boolean;
  onClose(): void;
  highlight?: ReaderHighlightMenu;
  /** P1-04: 退场淡出缩放动效状态 */
  closing?: boolean;
}

/** Long press on the custom slot opens its panel, like right click on desktop. */
const CUSTOM_LONG_PRESS_MS = 500;

export function ReaderContextMenu(props: ReaderContextMenuProps) {
  const { t } = useUiText();
  const menuRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [picking, setPicking] = useState(false);
  const longPressRef = useRef<{ timer: ReturnType<typeof setTimeout> | undefined; fired: boolean }>({ timer: undefined, fired: false });
  useEffect(() => () => clearTimeout(longPressRef.current.timer), []);
  const tips = useMenuTip(menuRef);
  const hideTip = tips.hide;
  const hasTarget = Boolean(props.highlight?.target);
  // The button a description points at may be gone once the menu changes shape.
  useEffect(() => hideTip(), [hideTip, expanded, picking, hasTarget]);
  const [placement, setPlacement] = useState<ContextMenuPlacement>(() => {
    const safe = readSafeAreaInsets(null);
    return getContextMenuPlacement(
      props.position,
      {
        width: typeof window === "undefined" ? 1024 : window.innerWidth,
        height: typeof window === "undefined" ? 768 : window.innerHeight,
      },
      DEFAULT_SIZE,
      MENU_MARGIN,
      {
        anchorRect: props.anchorRect,
        aboveGap: props.aboveGap,
        belowGap: props.belowGap,
        topMargin: MENU_MARGIN + safe.top,
        bottomMargin: MENU_MARGIN + safe.bottom,
        preferAboveOnTightFit: props.preferAboveOnTightFit,
      },
    );
  });

  const anchorLeft = props.anchorRect?.left;
  const anchorTop = props.anchorRect?.top;
  const anchorRight = props.anchorRect?.right;
  const anchorBottom = props.anchorRect?.bottom;
  const hasCrossPageBar = Boolean(props.crossPageBar);
  const crossPageActive = props.crossPageBar?.active;
  const crossPageCanPrev = props.crossPageBar?.canPrev;
  const crossPageCanNext = props.crossPageBar?.canNext;

  useLayoutEffect(() => {
    if (!isUsableSelection(props.selection)) return;
    const update = () => {
      const el = menuRef.current;
      const safe = readSafeAreaInsets(el);
      setPlacement(getContextMenuPlacement(
        props.position,
        { width: window.innerWidth, height: window.innerHeight },
        measureMenuSize(el),
        MENU_MARGIN,
        {
          anchorRect: props.anchorRect,
          aboveGap: props.aboveGap,
          belowGap: props.belowGap,
          topMargin: MENU_MARGIN + safe.top,
          bottomMargin: MENU_MARGIN + safe.bottom,
          preferAboveOnTightFit: props.preferAboveOnTightFit,
        },
      ));
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [
    props.position.x,
    props.position.y,
    anchorLeft,
    anchorTop,
    anchorRight,
    anchorBottom,
    props.aboveGap,
    props.belowGap,
    props.preferAboveOnTightFit,
    hasCrossPageBar,
    crossPageActive,
    crossPageCanPrev,
    crossPageCanNext,
    props.hidden,
    props.selection,
    expanded,
    picking,
    props.highlight?.target,
  ]);

  useDismissLayer(isUsableSelection(props.selection) && !props.closing, () => {
    if (picking) setPicking(false);
    else if (expanded) setExpanded(false);
    else props.onClose();
  });
  useEffect(() => {
    if (!isUsableSelection(props.selection) || props.closing) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.("[data-cross-page-handle]")) return;
      if (!menuRef.current?.contains(event.target as Node)) props.onClose();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [props.onClose, props.selection, props.closing]);

  if (!isUsableSelection(props.selection)) return null;
  const selection = props.selection;
  const handlePointerDown = (event: ReactPointerEvent) => event.stopPropagation();
  const handleMenuKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!picking && !props.closing) navigateByArrow(event, '[role="menuitem"], [role="menuitemradio"]', true);
  };
  const copy = () => {
    if (props.onCopy) props.onCopy(selection.text);
    else void navigator.clipboard?.writeText(selection.text);
    props.onClose();
  };

  /** An icon-only action: the label is its accessible name and its description bubble (ER-0166). */
  const action = (label: string, icon: ReactNode, run: () => void, className = "") => (
    <button type="button" role="menuitem" className={`sm-btn ${className}`.trim()} aria-label={label}
      {...tips.bind(label)} onClick={() => { if (!tips.consumePress()) run(); }}>
      {icon}
    </button>
  );
  const bubble = tips.tip ? <span ref={tips.tipRef} className="sm-tip" aria-hidden="true">{tips.tip.label}</span> : null;

  // Only when the shown text differs from the book (e.g. after character conversion).
  const copyOriginal = props.onCopyOriginal && selection.originalText && selection.originalText !== selection.text
    ? action(t("readerMisc.copyOriginal"), <CopyOriginalIcon />, () => {
        if (selection.originalText) props.onCopyOriginal?.(selection.originalText);
        props.onClose();
      })
    : null;
  const copyButton = action(t("readerMisc.copy"), <CopyIcon />, copy);
  const addNote = action(t("readerMisc.addNote"), <NoteIcon />, () => { props.onClose(); props.onAddNote(selection); });
  const shareButton = (target: HighlightTarget | null) => props.onShare
    ? action(t("share.menu"), <ShareIcon size={20} />, () => { props.onClose(); props.onShare?.(selection, target); })
    : null;

  const webSearch = props.onWebSearch
    ? action(t("readerMisc.webSearch"), <GlobeIcon size={20} />, () => { props.onClose(); props.onWebSearch?.(selection.text); })
    : null;
  const aiExplain = props.onExplainSelection
    ? action(t("byokAi.selection.explain"), <SparklesIcon size={20} />, () => { props.onClose(); props.onExplainSelection?.(selection); })
    : null;
  const crossPageBar = props.crossPageBar && (props.crossPageBar.canNext || (props.crossPageBar.active && props.crossPageBar.canPrev))
    ? (() => {
      const bar = props.crossPageBar!;
      return (
        <>
          <div className="hl-menu-rule" />
          <div className="sm-cross-page-strip">
            <div className="sm-cross-page-actions">
              {bar.active && bar.canPrev && (
                <button
                  type="button"
                  role="menuitem"
                  className="sm-cross-page-btn is-secondary"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    event.currentTarget.blur();
                    bar.onStep(-1);
                  }}
                >
                  <span>← {t("readerMisc.selection.stepPrev")}</span>
                </button>
              )}
              {bar.canNext && (
                <button
                  type="button"
                  role="menuitem"
                  className="sm-cross-page-btn is-primary"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    event.currentTarget.blur();
                    bar.onStep(1);
                  }}
                >
                  <ExtendPageIcon size={16} />
                  <span>{bar.active ? t("readerMisc.selection.continueNext") : t("readerMisc.selection.extendNext")}</span>
                </button>
              )}
            </div>
            {bar.active && (
              <div className="sm-cross-page-hint">{t("readerMisc.selection.dragHandleHint")}</div>
            )}
          </div>
        </>
      );
    })()
    : null;
  const menuStyle = props.hidden
    ? { left: placement.x, top: placement.y, visibility: "hidden" as const, pointerEvents: "none" as const }
    : { left: placement.x, top: placement.y };

  const highlight = props.highlight;
  if (!highlight) {
    return (
      <div
        ref={menuRef}
        className={`reader-context-menu${crossPageBar ? " has-highlight" : ""} is-${placement.horizontal} is-${placement.vertical}${props.closing ? " is-closing" : ""}`}
        role="menu"
        aria-label={t("readerMisc.selection")}
        style={menuStyle}
        onPointerDown={handlePointerDown}
        onKeyDown={handleMenuKey}
      >
        <div className="hl-menu-row">
          {copyButton}
          {copyOriginal}
          {addNote}
          {webSearch}
          {aiExplain}
          {shareButton(null)}
        </div>
        {crossPageBar}
        {bubble}
      </div>
    );
  }

  const { target, preferences } = highlight;
  const currentColor = target ? target.color : preferences.color;
  const currentStyle = target ? target.style : preferences.style;
  const chooseColor = (color: NoteColor) => {
    if (target) highlight.onRestyle(target, { color, style: target.style ?? "highlight" });
    else highlight.onHighlight(preferences.style, color);
  };
  const chooseStyle = (style: NoteStyle) => {
    if (target) highlight.onRestyle(target, { style });
    else highlight.onHighlight(style, preferences.color);
  };
  const useCustom = (hex: string) => {
    setPicking(false);
    highlight.onSetCustomColor(hex);
    chooseColor(hex as NoteColor);
  };
  const endLongPress = () => clearTimeout(longPressRef.current.timer);
  const customProps = highlightColorProps(preferences.custom ? preferences.custom as NoteColor : undefined);
  const customLabel = preferences.custom ? t("readerMisc.highlight.customUse") : t("readerMisc.highlight.customSet");
  // The custom slot keeps its own long press (reset the color), so a held finger gets no description here.
  const customTip = tips.bind(customLabel, { press: false });
  const colorName = (color: NoteColor) => t(`readerMisc.highlight.color.${color}` as "readerMisc.highlight.color.red");
  const styleName = (style: NoteStyle) => t(`readerMisc.highlight.style.${style}` as "readerMisc.highlight.style.highlight");
  const sampleColor = highlightColorProps(currentColor ?? (target ? undefined : preferences.color));

  const swatches = (
    <div className="hl-menu-row" role="group" aria-label={t("readerMisc.highlight.colors")}>
      {NOTE_COLOR_NAMES.map((color) => (
        <button key={color} type="button" role="menuitemradio" aria-checked={currentColor === color}
          className={`hl-swatch${currentColor === color ? " is-current" : ""}`}
          aria-label={colorName(color)} {...tips.bind(colorName(color))}
          onClick={() => { if (!tips.consumePress()) chooseColor(color); }}>
          <span className={`hl-dot ${highlightColorProps(color).className}`} />
        </button>
      ))}
      <button type="button" role="menuitemradio"
        aria-checked={Boolean(preferences.custom && currentColor === preferences.custom)}
        className={`hl-swatch${preferences.custom && currentColor === preferences.custom ? " is-current" : ""}`}
        aria-label={customLabel}
        onPointerEnter={customTip.onPointerEnter}
        onFocus={customTip.onFocus}
        onBlur={customTip.onBlur}
        onPointerDown={(event) => {
          customTip.onPointerDown(event);
          longPressRef.current.fired = false;
          clearTimeout(longPressRef.current.timer);
          longPressRef.current.timer = setTimeout(() => {
            longPressRef.current.fired = true;
            setPicking(true);
          }, CUSTOM_LONG_PRESS_MS);
        }}
        onPointerUp={endLongPress}
        onPointerLeave={(event) => { endLongPress(); customTip.onPointerLeave(event); }}
        onPointerCancel={endLongPress}
        onContextMenu={(event) => { event.preventDefault(); endLongPress(); setPicking(true); }}
        onClick={() => {
          if (longPressRef.current.fired) { longPressRef.current.fired = false; return; }
          if (preferences.custom) chooseColor(preferences.custom as NoteColor);
          else setPicking(true);
        }}>
        {preferences.custom
          ? <span className={`hl-dot ${customProps.className}`} style={customProps.style} />
          : <span className="hl-dot hl-dot-empty" aria-hidden="true">+</span>}
      </button>
    </div>
  );
  // A letter wearing the style, in the current color: the same in every language.
  const styles = (
    <div className="hl-menu-row" role="group" aria-label={t("readerMisc.highlight.styles")}>
      {NOTE_STYLES.map((style) => (
        <button key={style} type="button" role="menuitemradio" aria-checked={currentStyle === style}
          className={`sm-btn${currentStyle === style ? " is-on" : ""}`} aria-label={styleName(style)}
          {...tips.bind(styleName(style))} onClick={() => { if (!tips.consumePress()) chooseStyle(style); }}>
          <span className={`hl-style-sample hl-s-${style} ${sampleColor.className}`} style={sampleColor.style} aria-hidden="true">A</span>
        </button>
      ))}
    </div>
  );

  let body: ReactNode;
  if (picking) {
    body = <HighlightColorPicker initial={preferences.custom} onUse={useCustom} onCancel={() => setPicking(false)} />;
  } else if (target) {
    body = (
      <>
        {swatches}
        <div className="hl-menu-rule" />
        <div className="sm-tools">
          {styles}
          <span className="sm-divider" />
          <div className="hl-menu-row sm-actions">
            {action(target.content ? t("readerMisc.highlight.editNote") : t("readerMisc.addNote"), <NoteIcon />,
              () => { props.onClose(); highlight.onEditNote(target); })}
            {copyButton}
            {copyOriginal}
            {webSearch}
          {aiExplain}
            {shareButton(target)}
            <span className="hl-menu-sep" />
            {action(t("readerMisc.highlight.delete"), <TrashIcon size={20} />,
              () => { props.onClose(); highlight.onDelete(target); }, "is-danger")}
          </div>
        </div>
      </>
    );
  } else if (expanded) {
    body = (
      <>
        {swatches}
        <div className="hl-menu-rule" />
        <div className="sm-tools">
          {styles}
          <span className="sm-divider" />
          <div className="hl-menu-row sm-actions">
            {addNote}
            {copyButton}
            {copyOriginal}
            {webSearch}
          {aiExplain}
            {shareButton(null)}
          </div>
        </div>
      </>
    );
  } else {
    const prefColor = highlightColorProps(preferences.color);
    body = (
      <div className="hl-menu-row">
        <button type="button" role="menuitem" className={`sm-btn ${prefColor.className}`} style={prefColor.style}
          aria-label={t("readerMisc.highlight.apply")} {...tips.bind(t("readerMisc.highlight.apply"))}
          onClick={() => { if (!tips.consumePress()) highlight.onHighlight(preferences.style, preferences.color); }}>
          <HighlighterIcon />
        </button>
        <button type="button" role="menuitem" className="sm-btn hl-menu-chevron" aria-expanded={false}
          aria-label={t("readerMisc.highlight.expand")} {...tips.bind(t("readerMisc.highlight.expand"))}
          onClick={() => { if (!tips.consumePress()) setExpanded(true); }}>
          <ChevronDownIcon size={16} />
        </button>
        <span className="hl-menu-sep" />
        {addNote}
        {copyButton}
        {copyOriginal}
        {webSearch}
          {aiExplain}
        {shareButton(null)}
      </div>
    );
  }

  return (
    <div
      ref={menuRef}
      className={`reader-context-menu has-highlight is-${placement.horizontal} is-${placement.vertical}${props.closing ? " is-closing" : ""}`}
      role="menu"
      aria-label={t("readerMisc.selection")}
      style={menuStyle}
      onPointerDown={handlePointerDown}
      onKeyDown={handleMenuKey}
    >
      {body}
      {picking || target ? null : crossPageBar}
      {picking ? null : bubble}
    </div>
  );
}
