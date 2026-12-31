import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ChevronRightIcon, WarningCircleIcon } from "./readerIcons";
import { isComposingKey } from "./keyboard";
import { useUiText } from "./localization/UiLanguageProvider";
import type { SidebarNavigationMemory } from "./sidebarSwipe";
import { tocOffsets, tocWindow, type TocRow } from "./sidebarToc";

const WINDOW_THRESHOLD = 80;

export interface TocLocateRequest {
  key: string;
  focusRow: boolean;
}

/**
 * Only this list updates its window. Scrolling never rebuilds the TOC or the drawer.
 * While not `live` (drawer closed or only prepared) it keeps its rows but does
 * not scroll, center, measure or write the remembered position.
 */
export function SidebarTocList({ rows, activeKey, activeKeys, nested, filtering, memory, live = true, follow, locate, onLocate, onToggle, onNavigate }: {
  rows: readonly TocRow[];
  activeKey?: string;
  activeKeys?: ReadonlySet<string>;
  nested: boolean;
  filtering: boolean;
  memory: SidebarNavigationMemory;
  live?: boolean;
  /** Generation of memory.tocFollow to center on activeKey once; kept pending while a filter hides it. */
  follow?: number;
  /** Local follow request from Locate or a changed chapter on reopen. */
  locate?: TocLocateRequest;
  onLocate(): void;
  onToggle(key: string, expand: boolean): void;
  onNavigate(href: string): void;
}) {
  const { t } = useUiText();
  const root = useRef<HTMLDivElement>(null);
  const [heights, setHeights] = useState(() => [...(memory.tocRowHeights ?? [32, 32, 32, 32])]);
  const offsets = useMemo(() => tocOffsets(rows, heights), [rows, heights]);
  const rowByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < rows.length; i += 1) {
      map.set(rows[i].entry.key, i);
    }
    return map;
  }, [rows]);
  const virtual = rows.length > WINDOW_THRESHOLD;
  const [range, setRange] = useState(() => tocWindow(offsets, memory.scrollTop.toc ?? Math.max(0, offsets[rowByKey.get(activeKey ?? "") ?? 0] - 250), 600));
  const rendered = virtual ? (range.start < rows.length ? range : tocWindow(offsets, 0, 600)) : { start: 0, end: rows.length };
  const current = useRef({ offsets, rendered, virtual, rowByKey });
  current.current = { offsets, rendered, virtual, rowByKey };
  const previousOffsets = useRef(offsets);
  const centerOnFirstOpen = useRef(memory.scrollTop.toc === undefined);
  const focusedKey = useRef<string>();
  const pendingFocus = useRef<string>();
  const heightsRef = useRef(heights);
  heightsRef.current = heights;
  const measuredLevelsRef = useRef(0);

  let presentLevelsMask = 0;
  for (let i = rendered.start; i < rendered.end; i++) {
    presentLevelsMask |= 1 << Math.min(rows[i].entry.level, 3);
    if (presentLevelsMask === 0b1111) break;
  }
  const presentLevelsMaskRef = useRef(presentLevelsMask);
  presentLevelsMaskRef.current = presentLevelsMask;
  const hasUnmeasuredLevel = live && (presentLevelsMask & ~measuredLevelsRef.current) !== 0;

  // Rows are single-line. Measure a representative for each existing CSS depth,
  // retaining fractional CSS pixels and avoiding zoom-scaled screen coordinates.
  const measureHeights = (force = false): boolean => {
    const list = root.current;
    if (!list) return false;
    const targetMask = force
      ? presentLevelsMaskRef.current
      : (presentLevelsMaskRef.current & ~measuredLevelsRef.current);
    if (targetMask === 0) return false;
    const prev = heightsRef.current;
    const next = [...prev];
    let seen = 0;
    for (const element of list.querySelectorAll<HTMLElement>("[data-toc-level]")) {
      const level = Number(element.dataset.tocLevel);
      const bit = 1 << level;
      if ((seen & bit) !== 0) continue;
      seen |= bit;
      if (!force && (measuredLevelsRef.current & bit) !== 0) continue;
      const css = getComputedStyle(element);
      next[level] = parseFloat(css.height) + (css.boxSizing === "border-box" ? 0 :
        parseFloat(css.paddingTop) + parseFloat(css.paddingBottom) + parseFloat(css.borderTopWidth) + parseFloat(css.borderBottomWidth));
      if ((seen & targetMask) === targetMask) break;
    }
    measuredLevelsRef.current = force ? seen : (measuredLevelsRef.current | seen);
    if (next.some((height, i) => Math.abs(height - prev[i]) > 0.05)) {
      memory.tocRowHeights = next;
      setHeights(next);
      return true;
    }
    return false;
  };
  const measureRef = useRef(measureHeights);
  measureRef.current = measureHeights;

  const syncWindow = (force = false) => {
    const list = root.current, pane = list?.closest<HTMLDivElement>(".sidebar-toc-pane");
    if (!list || !pane || !current.current.virtual) return;
    const top = Math.max(0, pane.scrollTop - list.offsetTop);
    const height = pane.clientHeight;
    const visible = tocWindow(current.current.offsets, top, height, 0);
    const old = current.current.rendered;
    // Keep a buffer so most native scroll frames do no React work at all.
    if (!force && (old.start === 0 || visible.start >= old.start + 3) &&
        (old.end === current.current.offsets.length - 1 || visible.end <= old.end - 3)) return;
    const next = tocWindow(current.current.offsets, top, height);
    const focused = document.activeElement?.closest<HTMLElement>("[data-toc-key]");
    const at = focused && list.contains(focused) ? current.current.rowByKey.get(focused.dataset.tocKey!) : undefined;
    if (at !== undefined && (at < next.start || at >= next.end)) list.focus({ preventScroll: true });
    if (next.start !== old.start || next.end !== old.end) setRange(next);
  };
  const syncRef = useRef(syncWindow);
  syncRef.current = syncWindow;

  useLayoutEffect(() => {
    if (!live) return;
    const list = root.current!, pane = list.closest<HTMLDivElement>(".sidebar-toc-pane")!;
    pane.scrollTop = memory.scrollTop.toc ?? 0;
    measuredLevelsRef.current = 0;
    let frame = 0;
    let lastPaneWidth = pane.clientWidth;
    let lastPaneHeight = pane.clientHeight;
    let lastListHeight = -1;
    let lastExpectedTotal = current.current.offsets[current.current.offsets.length - 1] ?? 0;
    const scroll = () => {
      memory.scrollTop.toc = pane.scrollTop;
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; syncRef.current(); });
    };
    const observer = new ResizeObserver((entries) => {
      let paneResized = false;
      let listScaleResized = false;
      const expectedTotal = current.current.offsets[current.current.offsets.length - 1] ?? 0;
      for (const entry of entries) {
        if (entry.target === pane) {
          const nextWidth = entry.contentRect?.width;
          const nextHeight = entry.contentRect?.height;
          if (
            nextWidth === undefined ||
            nextHeight === undefined ||
            Math.abs(nextWidth - lastPaneWidth) >= 0.5 ||
            Math.abs(nextHeight - lastPaneHeight) >= 0.5
          ) {
            paneResized = true;
            if (nextWidth !== undefined) lastPaneWidth = nextWidth;
            if (nextHeight !== undefined) lastPaneHeight = nextHeight;
          }
        } else if (entry.target === list) {
          const height = entry.contentRect.height;
          if (lastListHeight >= 0 && expectedTotal === lastExpectedTotal && Math.abs(height - lastListHeight) >= 1) {
            listScaleResized = true;
          }
          lastListHeight = height;
          lastExpectedTotal = expectedTotal;
        }
      }
      if (paneResized || entries.length === 0) {
        syncRef.current(true);
        measureRef.current(true);
      } else if (listScaleResized) {
        measureRef.current(true);
      }
    });
    observer.observe(pane);
    observer.observe(list);
    pane.addEventListener("scroll", scroll, { passive: true });
    return () => { cancelAnimationFrame(frame); observer.disconnect(); pane.removeEventListener("scroll", scroll); };
  }, [memory, live]);

  useLayoutEffect(() => {
    if (!live) return;
    const list = root.current!, pane = list.closest<HTMLDivElement>(".sidebar-toc-pane")!;
    const old = previousOffsets.current;
    const active = rowByKey.get(activeKey ?? "");
    // Both follow sources use the same centering path, including re-measurement.
    // If the filter hides the entry, leave the request pending.
    if (active !== undefined) {
      if (follow !== undefined && memory.tocFollow?.generation === follow) {
        memory.tocFollow = undefined;
        centerOnFirstOpen.current = true;
      }
      if (locate && locate.key === activeKey) {
        // On reopen the row may still be outside the virtual window. Use the
        // same post-mount, preventScroll focus path as keyboard navigation.
        if (locate.focusRow) pendingFocus.current = locate.key;
        onLocate();
        centerOnFirstOpen.current = true;
      }
    }
    // A newly measured height must not move the visible row under the user's finger.
    if (centerOnFirstOpen.current) {
      // The pane itself clamps the first and last entries to its scroll range.
      if (active !== undefined) {
        const rowHeight = offsets[active + 1] - offsets[active];
        pane.scrollTop = Math.max(0, list.offsetTop + offsets[active] - (pane.clientHeight - rowHeight) / 2);
      }
    } else if (old !== offsets && old.length === offsets.length && pane.scrollTop > list.offsetTop) {
      const top = pane.scrollTop - list.offsetTop;
      const first = tocWindow(old, top, 0, 0).start;
      pane.scrollTop += offsets[first] - old[first];
    }
    memory.scrollTop.toc = pane.scrollTop;
    previousOffsets.current = offsets;
    syncRef.current(true);
    const heightsChanged = measureRef.current(false);
    if (!heightsChanged) centerOnFirstOpen.current = false;
  }, [offsets, memory, live, follow, locate, onLocate, activeKey, rowByKey]);

  useLayoutEffect(() => {
    if (!live || !hasUnmeasuredLevel) return;
    measureRef.current(false);
  }, [live, hasUnmeasuredLevel]);

  useLayoutEffect(() => {
    if (!live || !pendingFocus.current) return;
    const list = root.current;
    if (!list) return;
    const target = list.querySelector<HTMLElement>(`[data-toc-key="${pendingFocus.current}"]`);
    if (target) {
      pendingFocus.current = undefined;
      target.focus({ preventScroll: true });
    }
  }, [live, rendered.start, rendered.end, offsets]);

  const focusRow = (at: number) => {
    const list = root.current!, pane = list.closest<HTMLDivElement>(".sidebar-toc-pane")!;
    const key = rows[at].entry.key;
    focusedKey.current = key;
    pendingFocus.current = key;
    const top = list.offsetTop + offsets[at], bottom = list.offsetTop + offsets[at + 1];
    if (top < pane.scrollTop) pane.scrollTop = top;
    else if (bottom > pane.scrollTop + pane.clientHeight) pane.scrollTop = bottom - pane.clientHeight;
    memory.scrollTop.toc = pane.scrollTop;
    const mounted = list.querySelector<HTMLElement>(`[data-toc-key="${key}"]`);
    if (mounted) { pendingFocus.current = undefined; mounted.focus({ preventScroll: true }); }
    else syncRef.current(true);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!live || isComposingKey(event.nativeEvent)) return;
    const at = rowByKey.get(focusedKey.current ?? activeKey ?? "") ?? 0;
    const row = rows[at];
    if (!row || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowUp" || event.key === "ArrowDown" || event.key === "Home" || event.key === "End") {
      event.preventDefault(); event.stopPropagation();
      focusRow(event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, at + (event.key === "ArrowDown" ? 1 : -1))));
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault(); event.stopPropagation();
      if (row.parent && !filtering) onToggle(row.entry.key, event.key === "ArrowRight");
    } else if (event.key === "Enter" || event.key === " ") {
      if ((event.target as HTMLElement).closest("button")) return;
      event.preventDefault(); event.stopPropagation();
      if (!row.entry.node.disabled) onNavigate(row.entry.node.href);
    } else if (event.key === "Tab" && event.target !== root.current) {
      const next = at + (event.shiftKey ? -1 : 1);
      if (next >= 0 && next < rows.length && (next < rendered.start || next >= rendered.end)) {
        event.preventDefault(); focusRow(next);
      }
    }
  };

  return <div className="sidebar-toc-branch" role="tree" ref={root} tabIndex={-1} onKeyDown={onKeyDown}
    onFocusCapture={event => { const key = (event.target as HTMLElement).closest<HTMLElement>("[data-toc-key]")?.dataset.tocKey; if (key) focusedKey.current = key; }}>
    {virtual && <div aria-hidden="true" style={{ height: offsets[rendered.start] }} />}
    {rows.slice(rendered.start, rendered.end).map(row => {
      const { entry, parent, open, position, siblings } = row, { node, key, level } = entry;
      const active = activeKeys ? activeKeys.has(key) : key === activeKey, canToggle = parent && !filtering;
      return <div key={key} data-toc-key={key} data-toc-level={Math.min(level, 3)}
        className={`sidebar-toc-item level-${Math.min(level, 3)}${active ? " active" : ""}${node.disabled ? " disabled" : ""}${nested ? " has-toggle-column" : ""}`}
        style={{ paddingLeft: (nested ? 8 : 12) + level * 16 }}
        title={node.disabled ? t("sidebar.toc.unavailable", { href: node.href || t("sidebar.toc.noLink") }) : node.label}
        role="treeitem" tabIndex={0} aria-level={level + 1} aria-posinset={position} aria-setsize={siblings}
        aria-current={active ? "location" : undefined} aria-expanded={parent ? open : undefined} aria-disabled={node.disabled || undefined}
        onClick={() => { if (!node.disabled) onNavigate(node.href); }}>
        {nested && (canToggle ? <button type="button" className={`sidebar-toc-toggle${open ? " is-open" : ""}`} tabIndex={-1}
          aria-label={open ? t("sidebar.toc.collapse") : t("sidebar.toc.expand")}
          onClick={event => { event.stopPropagation(); onToggle(key, !open); }}><ChevronRightIcon size={12} /></button> :
          <span className="sidebar-toc-toggle-spacer" aria-hidden="true" />)}
        <span className="sidebar-toc-text">{node.label || t("sidebar.toc.untitled")}</span>
        {node.disabled && <WarningCircleIcon size={13} className="sidebar-disabled-icon" />}
      </div>;
    })}
    {virtual && <div aria-hidden="true" style={{ height: offsets[offsets.length - 1] - offsets[Math.min(rendered.end, rows.length)] }} />}
  </div>;
}
