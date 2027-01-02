import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { useDismissLayer } from "./useDismissLayer";
import type { ShelfViewMode } from "./ShelfView";
import { Segmented as SegmentedControl } from "./controls/Segmented";
import { popoverCloseMs, useExitPresence } from "./menuMotion";
import { useSheetDrag } from "./sheetDrag";
import { useUiText, type Translate } from "./localization/UiLanguageProvider";
import { localizeFacetOptions } from "./shelfFacetLabels";
import { compareShelfText, type ShelfFacetOption, type ShelfFilterFacets, type ShelfGroupBy, type ShelfSort, type ShelfTimeSegment } from "./shelf";
import { RolePills } from "./shelfView/CreatorLabels";
import { shelfGroupOptions } from "./shelfView/useShelfGrouping";
import "./shelfSettings.css";

/** Facet selection of the shelf. Titles stay in the model but are no longer offered: search covers them. */
export interface ShelfFilters {
  authors: Set<string>;
  series: Set<string>;
  tags: Set<string>;
  subjects: Set<string>;
  titles: Set<string>;
  saved: Set<ShelfTimeSegment>;
  languages: Set<string>;
  ratings: Set<string>;
}

export const EMPTY_SHELF_FILTERS: ShelfFilters = {
  authors: new Set(),
  series: new Set(),
  tags: new Set(),
  subjects: new Set(),
  titles: new Set(),
  saved: new Set(),
  languages: new Set(),
  ratings: new Set(),
};

export function shelfFilterCount(filters: ShelfFilters): number {
  return Object.values(filters).reduce((total, selected) => total + selected.size, 0);
}

const DIMENSIONS = [
  { key: "authors", facet: "authors", label: "shelfMenu.filter.author" },
  { key: "series", facet: "series", label: "shelfMenu.filter.series" },
  { key: "tags", facet: "tags", label: "shelfMenu.filter.tag" },
  { key: "subjects", facet: "subjects", label: "shelfMenu.filter.subject" },
  { key: "languages", facet: "languages", label: "shelfMenu.filter.language" },
  { key: "saved", facet: "timeSegments", label: "shelfMenu.filter.saved" },
  { key: "ratings", facet: "ratings", label: "bookReview.filter.label" },
] as const;

export type ShelfFilterDimension = (typeof DIMENSIONS)[number]["key"];
export type ShelfFacetValue = ShelfFacetOption;

/** Values whose own selection is the reason they show 0 still stay listed. Picked first, then by book count. */
export function orderFacetValues(options: readonly ShelfFacetValue[], selected: ReadonlySet<string>, query = ""): {
  picked: ShelfFacetValue[];
  others: ShelfFacetValue[];
} {
  const needle = query.trim().toLocaleLowerCase();
  const matches = needle ? options.filter((option) => option.label.toLocaleLowerCase().includes(needle)) : options;
  const byCount = (a: ShelfFacetValue, b: ShelfFacetValue) => b.count - a.count || compareShelfText(a.label, b.label);
  return {
    picked: matches.filter((option) => selected.has(option.value)).sort(byCount),
    others: matches.filter((option) => !selected.has(option.value)).sort(byCount),
  };
}

export interface ShelfFilterChip {
  dimension: ShelfFilterDimension;
  label: string;
  /** Accessible name of the chip's clear button. */
  clearLabel: string;
}

/** One chip per dimension, never per value: a hundred selected authors still make one chip. */
export function shelfFilterChips(
  filters: ShelfFilters,
  facets: ShelfFilterFacets,
  t: Translate,
  compact: boolean,
): ShelfFilterChip[] {
  const chips: ShelfFilterChip[] = [];
  for (const dimension of DIMENSIONS) {
    const selected = filters[dimension.key] as ReadonlySet<string>;
    if (selected.size === 0) continue;
    const name = t(dimension.label);
    const labels = new Map(localizeFacetOptions(dimension.facet, facets[dimension.facet].options, t)
      .map((option) => [option.value, option.label]));
    const values = [...selected].map((value) => labels.get(value) ?? value);
    const shown = values.slice(0, 2).join(t("notice.listSep"));
    const label = compact
      ? (values.length === 1 ? values[0] : t("shelfSettings.filter.chip.compact", { label: name, count: values.length }))
      : values.length <= 2
        ? t("shelfSettings.filter.chip", { label: name, values: shown })
        : t("shelfSettings.filter.chip.many", { label: name, values: shown, count: values.length });
    chips.push({ dimension: dimension.key, label, clearLabel: t("shelfSettings.filter.chip.clear", { label: name }) });
  }
  return chips;
}

function withoutDimension(filters: ShelfFilters, dimension: ShelfFilterDimension): ShelfFilters {
  return { ...filters, [dimension]: new Set() };
}

function CloseSmallIcon() {
  return <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>;
}

function CheckMark() {
  return <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10" /></svg>;
}

/** Active filters on the shelf: one removable chip per dimension and "clear all". */
export function ShelfFilterSummary(props: {
  filters: ShelfFilters;
  facets: ShelfFilterFacets;
  compact: boolean;
  onFiltersChange(filters: ShelfFilters): void;
}) {
  const { t } = useUiText();
  const chips = shelfFilterChips(props.filters, props.facets, t, props.compact);
  if (chips.length === 0) return null;
  return <div className="shelf-filter-summary" role="group" aria-label={t("shelfSettings.filter.applied")}>
    {!props.compact && <span className="shelf-filter-summary-label">{t("shelfSettings.filter.applied")}</span>}
    {chips.map((chip) => <span key={chip.dimension} className="shelf-filter-chip">
      <span className="shelf-filter-chip-text" title={chip.label}>{chip.label}</span>
      <button type="button" className="shelf-filter-chip-clear" aria-label={chip.clearLabel}
        onClick={() => props.onFiltersChange(withoutDimension(props.filters, chip.dimension))}>
        <CloseSmallIcon />
      </button>
    </span>)}
    <button type="button" className="shelf-filter-summary-clear" onClick={() => props.onFiltersChange(EMPTY_SHELF_FILTERS)}>
      {t("shelfSettings.filter.clearAll")}
    </button>
  </div>;
}

const PICKED_PREVIEW = 3;
const LIST_LIMIT = 80;

function ValueRow(props: { option: ShelfFacetValue; checked: boolean; onToggle(): void }) {
  return <label className={`shelf-filter-value${props.option.count === 0 && !props.checked ? " is-empty" : ""}`}>
    <input type="checkbox" checked={props.checked} onChange={props.onToggle} />
    <span className="shelf-filter-check" aria-hidden="true">{props.checked && <CheckMark />}</span>
    <span className="shelf-filter-value-label" title={props.option.label}>
      {props.option.label}<RolePills roles={props.option.badges} />
    </span>
    <span className="shelf-filter-value-count">{props.option.count}</span>
  </label>;
}

function FacetValues(props: {
  open: boolean;
  spaceKey?: string;
  dimension: (typeof DIMENSIONS)[number];
  facets: ShelfFilterFacets;
  filters: ShelfFilters;
  sheet: boolean;
  scrollContainerRef: RefObject<HTMLDivElement>;
  onFiltersChange(filters: ShelfFilters): void;
}) {
  const { t } = useUiText();
  const dimensionKey = props.dimension.key;
  const facetScopeKey = `${props.spaceKey ?? ""}|${dimensionKey}`;
  const valuesRef = useRef<HTMLDivElement>(null);
  const prevResetRef = useRef({ scope: facetScopeKey, open: props.open });
  const [queryState, setQueryState] = useState<{ scope: string; value: string }>({
    scope: facetScopeKey,
    value: "",
  });
  const [pickedOpenState, setPickedOpenState] = useState<{ scope: string; open: boolean }>({
    scope: facetScopeKey,
    open: false,
  });
  const query = props.open && queryState.scope === facetScopeKey ? queryState.value : "";
  const pickedOpen = props.open && pickedOpenState.scope === facetScopeKey ? pickedOpenState.open : false;
  useLayoutEffect(() => {
    const prev = prevResetRef.current;
    if (prev.scope === facetScopeKey && prev.open === props.open) return;
    prevResetRef.current = { scope: facetScopeKey, open: props.open };
    if (prev.scope !== facetScopeKey || !props.open) {
      setQueryState({ scope: facetScopeKey, value: "" });
      setPickedOpenState({ scope: facetScopeKey, open: false });
      if (valuesRef.current) valuesRef.current.scrollTop = 0;
      if (!props.sheet && props.scrollContainerRef.current) props.scrollContainerRef.current.scrollTop = 0;
    }
  }, [facetScopeKey, props.open, props.sheet, props.scrollContainerRef]);
  const name = t(props.dimension.label);
  const options = useMemo(() => localizeFacetOptions(props.dimension.facet, props.facets[props.dimension.facet].options, t),
    [props.dimension.facet, props.facets, t]);
  const selected = props.filters[props.dimension.key] as ReadonlySet<string>;
  const { picked, others } = useMemo(
    () => orderFacetValues(options, selected, query),
    [options, selected, query],
  );
  const toggle = (value: string) => {
    const next = new Set(selected);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    props.onFiltersChange({ ...props.filters, [props.dimension.key]: next });
  };
  const shownPicked = pickedOpen || query ? picked : picked.slice(0, PICKED_PREVIEW);
  const shownOthers = others.slice(0, LIST_LIMIT);
  return <div ref={valuesRef} className="shelf-filter-values">
    {options.length > 8 && <label className="shelf-filter-search">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16.5 16.5 4 4" /></svg>
      <input type="search" value={query} onChange={(event) => setQueryState({ scope: facetScopeKey, value: event.target.value })}
        placeholder={t("shelfSettings.filter.search", { count: options.length })}
        aria-label={t("shelfSettings.filter.search", { count: options.length })} />
    </label>}
    {selected.size > 0 && <>
      <div className="shelf-filter-values-head">
        <span>{t("shelfSettings.filter.picked", { count: selected.size })}</span>
        <button type="button" onClick={() => props.onFiltersChange(withoutDimension(props.filters, props.dimension.key))}>
          {t("shelfSettings.filter.clearDimension", { label: name })}
        </button>
      </div>
      <div className="shelf-filter-value-list is-picked">
        {shownPicked.map((option) => <ValueRow key={option.value} option={option} checked onToggle={() => toggle(option.value)} />)}
        {!query && picked.length > PICKED_PREVIEW && <button type="button" className="shelf-filter-more"
          aria-expanded={pickedOpen} onClick={() => setPickedOpenState((prev) => ({
            scope: facetScopeKey,
            open: prev.scope === facetScopeKey ? !prev.open : true,
          }))}>
          {pickedOpen ? t("shelfSettings.filter.collapsePicked") : t("shelfSettings.filter.morePicked", { count: picked.length - PICKED_PREVIEW })}
        </button>}
      </div>
    </>}
    {others.length > 0 && <div className="shelf-filter-values-head is-plain">{t("shelfSettings.filter.allByCount", { label: name })}</div>}
    <div className="shelf-filter-value-list">
      {shownOthers.map((option) => <ValueRow key={option.value} option={option} checked={false} onToggle={() => toggle(option.value)} />)}
    </div>
    {picked.length + others.length === 0 && <div className="shelf-filter-empty">{t("shelfFolder.filter.none")}</div>}
    {others.length > shownOthers.length && <div className="shelf-filter-empty">{t("shelfFolder.filter.limited", { count: shownOthers.length })}</div>}
  </div>;
}

function Segmented<T extends string>(props: { label: string; value: T; options: Array<{ value: T; label: string }>; onChange(value: T): void }) {
  return <div className="shelf-filter-control">
    <span className="shelf-filter-control-label">{props.label}</span>
    <SegmentedControl label={props.label} value={props.value} options={props.options} onChange={props.onChange} />
  </div>;
}

export interface ShelfFilterPanelProps {
  open: boolean;
  /** "sheet": phone bottom sheet that also carries sort/view/density; "popover": anchored under the button. */
  presentation: "popover" | "sheet";
  anchor?: HTMLElement | null;
  filters: ShelfFilters;
  facets: ShelfFilterFacets;
  matchingCount: number;
  onFiltersChange(filters: ShelfFilters): void;
  onClose(): void;
  sort?: ShelfSort;
  onSortChange?(sort: ShelfSort): void;
  groupBy?: ShelfGroupBy;
  onGroupByChange?(mode: ShelfGroupBy): void;
  viewMode?: ShelfViewMode;
  onViewModeChange?(mode: ShelfViewMode): void;
  density?: "comfortable" | "standard" | "compact";
  onDensityChange?(density: "comfortable" | "standard" | "compact"): void;
  /** True while hosted inside PanelPaintWarmup: skip dismiss-layer registration. */
  warm?: boolean;
  /** Retain the real first-level filter DOM warm & inert while closed for zero-hitch first open. */
  prepared?: boolean;
  /** Active shelf space key so prepared-hidden facet DOM & search drafts scrub immediately on space switch. */
  spaceKey?: string;
}

function areShelfFilterPanelPropsEqual(
  prev: ShelfFilterPanelProps,
  next: ShelfFilterPanelProps,
): boolean {
  if (prev.open || next.open) return false;
  return (
    prev.prepared === next.prepared &&
    prev.presentation === next.presentation &&
    prev.warm === next.warm &&
    prev.spaceKey === next.spaceKey
  );
}

export const ShelfFilterPanel = memo(function ShelfFilterPanel(props: ShelfFilterPanelProps) {
  useDismissLayer(props.open && !props.warm, props.onClose);
  const { t, tn } = useUiText();
  const { present, closing } = useExitPresence(
    props.open,
    props.presentation === "sheet" ? undefined : popoverCloseMs,
  );
  const retainPrepared = Boolean(props.prepared && !props.warm);
  const [preparedWarmed, setPreparedWarmed] = useState(false);
  useEffect(() => {
    if (!retainPrepared || preparedWarmed) return;
    if (present) {
      setPreparedWarmed(true);
      return;
    }
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
      setPreparedWarmed(true);
      return;
    }
    let second = 0;
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(() => setPreparedWarmed(true));
    });
    return () => {
      window.cancelAnimationFrame(first);
      window.cancelAnimationFrame(second);
    };
  }, [retainPrepared, preparedWarmed, present]);
  const preparedHidden = !present && retainPrepared;
  const available = DIMENSIONS.filter((dimension) => props.facets[dimension.facet].options.length > 0);
  const [active, setActive] = useState<ShelfFilterDimension>("authors");
  const prevSpaceKeyRef = useRef(props.spaceKey);
  useLayoutEffect(() => {
    if (prevSpaceKeyRef.current === props.spaceKey) return;
    prevSpaceKeyRef.current = props.spaceKey;
    setActive("authors");
  }, [props.spaceKey]);
  const current = available.find((dimension) => dimension.key === active) ?? available[0];
  const [position, setPosition] = useState<CSSProperties>({});
  const bodyRef = useRef<HTMLDivElement>(null);
  const count = shelfFilterCount(props.filters);
  const sheet = props.presentation === "sheet";

  useLayoutEffect(() => {
    if (!props.open || sheet || !props.anchor) return;
    const place = () => {
      const rect = props.anchor!.getBoundingClientRect();
      const top = Math.max(8, Math.min(rect.bottom + 8, Math.max(8, window.innerHeight - 232)));
      const availableHeight = Math.max(220, Math.floor(window.innerHeight - top - 12));
      setPosition({
        top,
        right: Math.max(8, window.innerWidth - rect.right),
        "--filter-available-h": `${availableHeight}px`,
      } as CSSProperties);
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [props.open, props.anchor, sheet]);

  if (!present && !preparedHidden) return null;
  let controls: ReactNode = null;
  if (sheet) {
    controls = <div className="shelf-filter-controls">
      {props.viewMode !== "spatial" && props.groupBy && props.onGroupByChange && <Segmented label={t("shelfMenu.group")} value={props.groupBy}
        onChange={props.onGroupByChange} options={shelfGroupOptions(t)} />}
      {props.sort && props.onSortChange && <Segmented label={t("shelfMenu.sort")} value={props.sort} onChange={props.onSortChange}
        options={[
          { value: "recent", label: t("shelfMenu.sort.recent") },
          { value: "added", label: t("shelfMenu.sort.added") },
          { value: "title", label: t("shelfMenu.sort.title") },
          { value: "series", label: t("shelfMenu.sort.series") },
          { value: "rating", label: t("bookReview.sort.myRating") },
        ]} />}
      {props.viewMode && props.onViewModeChange && <Segmented label={t("shelfMenu.viewMode")} value={props.viewMode} onChange={props.onViewModeChange}
        options={(["grid", "list", "spatial"] as const).map(value => ({ value, label: t(`shelfMenu.viewMode.${value}`) }))} />}
      {props.viewMode !== "spatial" && props.density && props.onDensityChange && <Segmented label={t("shelfMenu.density")} value={props.density} onChange={props.onDensityChange}
        options={[
          { value: "comfortable", label: t("shelfMenu.density.comfortable") },
          { value: "standard", label: t("shelfMenu.density.standard") },
          { value: "compact", label: t("shelfMenu.density.compact") },
        ]} />}
    </div>;
  }
  const preparedClass = preparedHidden ? (preparedWarmed ? " is-prepared" : " is-prepared is-warming") : "";
  return <div
    className={`shelf-filter-layer is-${props.presentation}${closing ? " is-closing" : ""}${preparedClass}`}
    aria-hidden={preparedHidden || undefined}
    {...(preparedHidden ? { inert: "" } : {})}
  >
    <div className="shelf-filter-backdrop" aria-hidden="true" onClick={preparedHidden ? undefined : props.onClose} />
    <ShelfFilterSection sheet={sheet} closing={closing} preparedHidden={preparedHidden} bodyRef={bodyRef} style={sheet ? undefined : position} onClose={props.onClose}
      label={sheet ? t("shelfSettings.filter.title.sheet") : t("shelfSettings.filter.title")}
      head={<>
        <span className="shelf-filter-title">{sheet ? t("shelfSettings.filter.title.sheet") : t("shelfSettings.filter.title")}</span>
        {count > 0 && !sheet && <span className="shelf-filter-head-note">{t("shelfSettings.filter.conditions", { count })}</span>}
        {sheet && <button type="button" className="shelf-filter-done" onPointerDown={(event) => event.stopPropagation()} onClick={props.onClose}>{t("shelfSettings.filter.done")}</button>}
      </>}
      foot={<footer className="shelf-filter-foot">
        <button type="button" className="shelf-filter-clear-all" disabled={count === 0}
          onClick={() => props.onFiltersChange(EMPTY_SHELF_FILTERS)}>{t("shelfSettings.filter.clearAll")}</button>
        <button type="button" className="shelf-filter-show" onClick={props.onClose}>
          {tn("shelfSettings.filter.show", props.matchingCount, { count: props.matchingCount })}
        </button>
      </footer>}>
      {controls}
      {current && <div className="shelf-filter-facets">
        {sheet && <span className="shelf-filter-control-label">{t("shelfSettings.filter.title")}</span>}
        <div className="shelf-filter-tabs" role="tablist" aria-label={t("shelfSettings.filter.dimensions")}>
          {available.map((dimension) => {
            const selected = props.filters[dimension.key].size;
            const label = t(dimension.label);
            return <button key={dimension.key} type="button" role="tab" aria-selected={dimension.key === current.key}
              className={dimension.key === current.key ? "active" : ""} onClick={() => setActive(dimension.key)}>
              {selected > 0 ? t("shelfSettings.filter.tab.count", { label, count: selected }) : label}
            </button>;
          })}
        </div>
        <FacetValues open={props.open} spaceKey={props.spaceKey} dimension={current} facets={props.facets} filters={props.filters} sheet={sheet} scrollContainerRef={bodyRef} onFiltersChange={props.onFiltersChange} />
      </div>}
    </ShelfFilterSection>
  </div>;
}, areShelfFilterPanelPropsEqual);

interface ShelfFilterSectionProps {
  sheet: boolean;
  closing: boolean;
  preparedHidden?: boolean;
  bodyRef: RefObject<HTMLDivElement>;
  style?: CSSProperties;
  label: string;
  onClose(): void;
  head: ReactNode;
  foot: ReactNode;
  children: ReactNode;
}

/**
 * The panel itself. When `prepared` is active on Shelf, it stays warm & inert
 * while closed and activates sheet-drag listeners only once visibly open.
 */
function ShelfFilterSection(props: ShelfFilterSectionProps) {
  const panelRef = useRef<HTMLElement>(null);
  const { dragging, grip } = useSheetDrag({
    sheetRef: panelRef,
    contentRef: props.bodyRef,
    disabled: !props.sheet || props.closing || Boolean(props.preparedHidden),
    onDismiss: props.onClose,
  });
  return <section ref={panelRef} className={`shelf-filter-panel${dragging ? " is-dragging" : ""}`}
    role={props.preparedHidden ? undefined : "dialog"}
    aria-modal={props.preparedHidden ? undefined : props.sheet}
    style={props.style}
    aria-label={props.label}>
    {props.sheet && <div className="shelf-filter-grip" aria-hidden="true" {...grip}><span className="shelf-filter-grip-handle" /></div>}
    <header className="shelf-filter-head" {...(props.sheet ? grip : {})}>{props.head}</header>
    <div ref={props.bodyRef} className="shelf-filter-body">{props.children}</div>
    {props.foot}
  </section>;
}
