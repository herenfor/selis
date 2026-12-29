/**
 * 书架虚拟滚动精准门控引擎（P1-05）。
 *
 * 与旧版每滚 1px 就跑 `getComputedStyle` + 4 次 `getBoundingClientRect` + 全组件 `setState` 不同：
 * 1. 几何测量（`measureShelfGridGeometry` / `measureShelfListGeometry`）严格与滚动事件解耦，
 *    仅在 `ResizeObserver`、`MutationObserver`（缩放变化）、`window.resize`、列表结构节点替换时执行；
 * 2. 滚动事件仅读取 `container.scrollTop` 并用缓存几何计算可见行区间 `[firstRow, endRow]`：
 *    - 未启用虚拟化的小书架（`totalCount < threshold`）滚动期间触发 **0 次** React `setState`；
 *    - 虚拟化大书架仅在 `[firstRow, endRow]` 真正跨越行边界时才触发一次 `setState`；
 * 3. 完整保留小数行高/起点精度、缩放换算与跨开书/返回书架的滚动位置记忆（`lastShelfScroll`）。
 */

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ShelfDensity } from "../../ui/ShelfView";

export interface ShelfGridGeometry {
  columns: number;
  /** 书籍行步长，已还原到书架布局 CSS px。 */
  rowStep: number;
  /** 书籍占位容器在滚动内容中的稳定起点，不含自身虚拟 topPadding。 */
  contentTop: number;
}

export interface ShelfVirtualRowRange {
  readonly firstRow: number;
  readonly endRow: number;
  readonly totalRows: number;
  readonly isVirtual: boolean;
}

export interface VirtualizerResult {
  startIndex: number;
  endIndex: number;
  topPadding: number;
  bottomPadding: number;
  isVirtual: boolean;
}

export function sameShelfGridGeometry(a: ShelfGridGeometry, b: ShelfGridGeometry): boolean {
  return (
    a.columns === b.columns &&
    Math.abs(a.rowStep - b.rowStep) < 0.01 &&
    Math.abs(a.contentTop - b.contentTop) < 0.01
  );
}

function readShelfComputedStyle(container: HTMLElement, element: Element): CSSStyleDeclaration | null {
  const view = container.ownerDocument?.defaultView;
  if (view && typeof view.getComputedStyle === "function") return view.getComputedStyle(element);
  if (typeof getComputedStyle === "function") return getComputedStyle(element);
  return null;
}

/** 只使用书架自身已有的有效 zoom；rect 屏幕差值除以它后参与布局坐标计算。 */
function readShelfLayoutZoom(container: HTMLElement): number {
  const style = readShelfComputedStyle(container, container);
  const value = style ? Number.parseFloat(style.zoom) : 1;
  return Number.isFinite(value) && value > 0 ? value : 1;
}

/** 检测元素是否正处于 FLIP / 层级切页 WAAPI 变换中，避免将动画瞬时坐标污染缓存几何。 */
function hasActiveTransform(container: HTMLElement, element: Element | null): boolean {
  if (!element) return false;
  const dataset = (element as HTMLElement).dataset;
  if (dataset?.shelfAnimating === "true" || dataset?.shelfFlipActive === "true") return true;
  const style = readShelfComputedStyle(container, element);
  const transform = style?.transform?.trim();
  return Boolean(transform && transform !== "none");
}

function isShelfLevelAnimating(container: HTMLElement, anchor: Element | null): boolean {
  const levelPage = anchor?.closest?.(".shelf-level-page") ?? container.querySelector(":scope > .shelf-level-page");
  return hasActiveTransform(container, levelPage);
}

function isSidebarAnimating(container: HTMLElement): boolean {
  return Boolean(typeof container.closest === "function" && container.closest('[data-sidebar-animating="true"]'));
}

/** 读取书籍 grid 的真实列数/行步长，以及书籍占位容器的稳定内容起点。 */
export function measureShelfGridGeometry(container: HTMLElement): ShelfGridGeometry | null {
  if (isSidebarAnimating(container)) return null;
  const anchor = container.querySelector<HTMLElement>(".shelf-book-prefix");
  if (!anchor) return null;
  if (isShelfLevelAnimating(container, anchor)) return null;
  const grid = anchor.querySelector<HTMLElement>(".shelf-book-grid");
  if (!grid) return null;
  const cards = grid.querySelectorAll<HTMLElement>(".shelf-card");
  const first = cards[0];
  if (!first) return null;
  const zoom = readShelfLayoutZoom(container);
  const firstRect = first.getBoundingClientRect();
  const firstHeight = firstRect.height / zoom;
  if (!Number.isFinite(firstHeight) || firstHeight <= 0) return null;
  const computed = readShelfComputedStyle(container, grid);
  const tracks = (computed?.gridTemplateColumns ?? "").split(/\s+/).filter(Boolean);
  const columns = Math.max(1, tracks.length || 1);
  const nextRow = cards[columns];
  const cardsFlipping = hasActiveTransform(container, first) || (nextRow ? hasActiveTransform(container, nextRow) : false);
  const fallbackRowStep = firstHeight + (Number.parseFloat(computed?.rowGap || computed?.gap || "") || 0);
  const rowStep = nextRow && !cardsFlipping
    ? (nextRow.getBoundingClientRect().top - firstRect.top) / zoom
    : fallbackRowStep;
  const containerRect = container.getBoundingClientRect();
  const anchorRect = anchor.getBoundingClientRect();
  const contentTop = container.scrollTop + (anchorRect.top - containerRect.top) / zoom;
  return {
    columns,
    rowStep: Math.max(1, rowStep),
    contentTop: Math.max(0, contentTop),
  };
}

/**
 * 列表视图的同一份几何（单列）：书行步长取实际相邻两行（含封面、内边距、密度和
 * 缩放），起点取书籍区起点行的顶边——它在文件夹行与表头之后，且不含自身的
 * 虚拟 topPadding 高度，所以虚拟化后重测不会累计偏移。
 */
export function measureShelfListGeometry(container: HTMLElement): ShelfGridGeometry | null {
  if (isSidebarAnimating(container)) return null;
  const start = container.querySelector<HTMLElement>(".shelf-table-book-start");
  if (!start) return null;
  if (isShelfLevelAnimating(container, start)) return null;
  const rows = container.querySelectorAll<HTMLElement>('tr.shelf-table-row:not(.folder-row)');
  const first = rows[0];
  if (!first) return null;
  const zoom = readShelfLayoutZoom(container);
  const firstRect = first.getBoundingClientRect();
  const rowStep = rows[1]
    ? (rows[1].getBoundingClientRect().top - firstRect.top) / zoom
    : firstRect.height / zoom;
  if (!Number.isFinite(rowStep) || rowStep <= 0) return null;
  const containerRect = container.getBoundingClientRect();
  const contentTop = container.scrollTop + (start.getBoundingClientRect().top - containerRect.top) / zoom;
  return {
    columns: 1,
    // Rows are often fractional (60.5px); rounding would drift by half a pixel a row.
    rowStep: Math.max(1, rowStep),
    contentTop: Math.max(0, contentTop),
  };
}

/** 纯函数：基于缓存几何与当前 scrollTop 计算可见行区间 `[firstRow, endRow)`。 */
export function computeShelfVirtualRowRange(
  totalCount: number,
  threshold: number,
  geometry: ShelfGridGeometry | null,
  scrollTop: number,
  viewportHeight: number,
): ShelfVirtualRowRange {
  if (totalCount < threshold) {
    return { firstRow: 0, endRow: totalCount, totalRows: totalCount, isVirtual: false };
  }
  if (!geometry) {
    const initialEnd = Math.min(totalCount, Math.max(threshold, 1));
    return { firstRow: 0, endRow: initialEnd, totalRows: totalCount, isVirtual: true };
  }
  const totalRows = Math.ceil(totalCount / geometry.columns);
  const relativeTop = Math.min(
    Math.max(0, scrollTop - geometry.contentTop),
    Math.max(0, totalRows * geometry.rowStep - viewportHeight),
  );
  // 列表一行一本，多留几行；网格按行留两行。
  const overscan = geometry.columns === 1 ? 5 : 2;
  const firstRow = Math.max(0, Math.floor(relativeTop / geometry.rowStep) - overscan);
  const endRow = Math.min(totalRows, Math.ceil((relativeTop + viewportHeight) / geometry.rowStep) + overscan);
  return { firstRow, endRow, totalRows, isVirtual: true };
}

export interface ShelfColumnAnchor {
  readonly itemIndex: number;
  readonly rowFrac: number;
}

export interface AnchoredScrollResult {
  readonly scrollTop: number;
  readonly anchor: ShelfColumnAnchor;
}

/**
 * 纯函数：当深滚状态（`firstRow > 0 && scrollTop > 0`）或已持有连续列变锚点时，
 * 网格列数变化下计算保持首可见书卡索引与行内偏移锚定不漂移的新 `scrollTop`。
 * 行步长不变时等价于 `scrollTop + (newVisibleRow - prevVisibleRow) * rowStep`。
 */
export function computeAnchoredScroll(
  prevGeom: ShelfGridGeometry,
  nextGeom: ShelfGridGeometry,
  totalCount: number,
  threshold: number,
  scrollTop: number,
  viewportHeight: number,
  retainedAnchor?: ShelfColumnAnchor | null,
): AnchoredScrollResult | null {
  if (
    totalCount < threshold ||
    prevGeom.columns === nextGeom.columns ||
    prevGeom.columns <= 1 ||
    nextGeom.columns <= 1
  ) {
    return null;
  }

  let anchor: ShelfColumnAnchor;
  if (retainedAnchor) {
    anchor = {
      itemIndex: Math.max(0, Math.min(totalCount - 1, retainedAnchor.itemIndex)),
      rowFrac: Math.max(0, Math.min(1, retainedAnchor.rowFrac)),
    };
  } else {
    if (scrollTop <= 0) return null;
    const prevRange = computeShelfVirtualRowRange(totalCount, threshold, prevGeom, scrollTop, viewportHeight);
    if (!prevRange.isVirtual || prevRange.firstRow <= 0) return null;

    const prevTotalRows = Math.ceil(totalCount / prevGeom.columns);
    const prevRelativeTop = Math.min(
      Math.max(0, scrollTop - prevGeom.contentTop),
      Math.max(0, prevTotalRows * prevGeom.rowStep - viewportHeight),
    );
    const prevVisibleRow = Math.floor(prevRelativeTop / prevGeom.rowStep);
    const prevRowFrac = (prevRelativeTop - prevVisibleRow * prevGeom.rowStep) / prevGeom.rowStep;
    anchor = {
      itemIndex: Math.min(totalCount - 1, prevVisibleRow * prevGeom.columns),
      rowFrac: prevRowFrac,
    };
  }

  const nextVisibleRow = Math.floor(anchor.itemIndex / nextGeom.columns);
  const nextTotalRows = Math.ceil(totalCount / nextGeom.columns);
  const maxNextRelativeTop = Math.max(0, nextTotalRows * nextGeom.rowStep - viewportHeight);
  const nextRelativeTop = Math.max(
    0,
    Math.min(maxNextRelativeTop, (nextVisibleRow + anchor.rowFrac) * nextGeom.rowStep),
  );
  return {
    scrollTop: Math.max(0, nextGeom.contentTop + nextRelativeTop),
    anchor,
  };
}

export function computeAnchoredScrollTop(
  prevGeom: ShelfGridGeometry,
  nextGeom: ShelfGridGeometry,
  totalCount: number,
  threshold: number,
  scrollTop: number,
  viewportHeight: number,
  retainedAnchor?: ShelfColumnAnchor | null,
): number | null {
  return (
    computeAnchoredScroll(
      prevGeom,
      nextGeom,
      totalCount,
      threshold,
      scrollTop,
      viewportHeight,
      retainedAnchor,
    )?.scrollTop ?? null
  );
}

/**
 * The shelf unmounts while a book is open. Its last position, with the
 * geometry it was measured against, lets it come back where it was: the
 * first render already has the full height, so the scroll lands before the
 * page transition takes its snapshot. Only an identical shelf restores.
 */
let lastShelfScroll: {
  key: string;
  scrollTop: number;
  viewportHeight: number;
  geometry: ShelfGridGeometry | null;
} | null = null;

export function resetShelfScrollMemoryForTest(): void {
  lastShelfScroll = null;
}

export function useShelfVirtualizer(
  containerRef: React.RefObject<HTMLDivElement | null>,
  totalCount: number,
  viewMode: "grid" | "list",
  density: ShelfDensity,
  folderCount = 0,
  threshold = 40,
  scopeKey = "",
): VirtualizerResult & { gridGeometry: ShelfGridGeometry | null; remeasure: () => void; syncForColumnChange: () => boolean } {
  const restoreKey = `${scopeKey}|${viewMode}|${density}|${folderCount}|${totalCount}`;
  const [restored] = useState(() => (lastShelfScroll?.key === restoreKey ? lastShelfScroll : null));
  const [scrollState, setScrollState] = useState(() =>
    restored
      ? { scrollTop: restored.scrollTop, viewportHeight: restored.viewportHeight }
      : { scrollTop: 0, viewportHeight: 800 },
  );
  const [gridGeometry, setGridGeometry] = useState<ShelfGridGeometry | null>(restored?.geometry ?? null);

  // Refs mirror latest committed values so scroll events gate React updates with 0 DOM layout reads.
  const geometryRef = useRef<ShelfGridGeometry | null>(gridGeometry);
  geometryRef.current = gridGeometry;
  const viewportHeightRef = useRef<number>(scrollState.viewportHeight);
  const committedRangeRef = useRef<ShelfVirtualRowRange>(
    computeShelfVirtualRowRange(totalCount, threshold, gridGeometry, scrollState.scrollTop, scrollState.viewportHeight),
  );
  const observedAnchorRef = useRef<Element | null>(null);
  const scheduleLayoutMeasureRef = useRef<(() => void) | null>(null);
  const syncForColumnChangeRef = useRef<() => boolean>(() => false);
  const pendingAnchoredScrollTopRef = useRef<number | null>(null);
  const columnAnchorRef = useRef<{ anchor: ShelfColumnAnchor; expectedScrollTop: number } | null>(null);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (restored && container) container.scrollTop = restored.scrollTop;
    // Mount only: later key changes are a different shelf, which starts where it is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || !totalCount) return;
    const measureGeometry = viewMode === "grid" ? measureShelfGridGeometry : measureShelfListGeometry;
    const anchorSelector = viewMode === "grid" ? ".shelf-book-prefix" : ".shelf-table-book-start";

    let layoutFrame: number | null = null;
    let scrollFrame: number | null = null;
    let observed = new Set<Element>();

    const requestFrame = typeof window.requestAnimationFrame === "function"
      ? window.requestAnimationFrame.bind(window)
      : (callback: FrameRequestCallback) => window.setTimeout(() => callback(Date.now()), 0);
    const cancelFrame = typeof window.cancelAnimationFrame === "function"
      ? window.cancelAnimationFrame.bind(window)
      : window.clearTimeout.bind(window);

    const observer = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => scheduleLayoutMeasure())
      : null;

    const commitScrollWindowIfNeeded = (
      nextScrollTop: number,
      nextViewportHeight: number,
      geometry: ShelfGridGeometry | null,
      forceViewportSync = false,
    ) => {
      viewportHeightRef.current = nextViewportHeight;
      lastShelfScroll = {
        key: restoreKey,
        scrollTop: nextScrollTop,
        viewportHeight: nextViewportHeight,
        geometry,
      };
      // P1-05 核心门控：未启用虚拟化的小书架滚动期间绝不触发 React setState（0 次重渲染）。
      if (totalCount < threshold) return;

      const nextRange = computeShelfVirtualRowRange(
        totalCount,
        threshold,
        geometry,
        nextScrollTop,
        nextViewportHeight,
      );
      const prev = committedRangeRef.current;
      const rangeChanged =
        prev.firstRow !== nextRange.firstRow ||
        prev.endRow !== nextRange.endRow ||
        prev.totalRows !== nextRange.totalRows ||
        prev.isVirtual !== nextRange.isVirtual;

      if (!rangeChanged && !forceViewportSync) return;
      committedRangeRef.current = nextRange;
      setScrollState((previous) =>
        previous.scrollTop === nextScrollTop && previous.viewportHeight === nextViewportHeight
          ? previous
          : { scrollTop: nextScrollTop, viewportHeight: nextViewportHeight },
      );
    };

    const anchorForColumnChange = (
      prevGeom: ShelfGridGeometry,
      nextGeom: ShelfGridGeometry,
      scrollTop: number,
      viewportHeight: number,
    ): number | null => {
      const current = columnAnchorRef.current;
      const retained =
        current && Math.abs(scrollTop - current.expectedScrollTop) <= 1
          ? current.anchor
          : null;
      if (!retained) columnAnchorRef.current = null;
      const result = computeAnchoredScroll(
        prevGeom,
        nextGeom,
        totalCount,
        threshold,
        scrollTop,
        viewportHeight,
        retained,
      );
      if (!result) {
        columnAnchorRef.current = null;
        return null;
      }
      columnAnchorRef.current = {
        anchor: result.anchor,
        expectedScrollTop: result.scrollTop,
      };
      pendingAnchoredScrollTopRef.current = result.scrollTop;
      container.scrollTop = result.scrollTop;
      return result.scrollTop;
    };

    // 仅在容器/子项尺寸变化、缩放变化或节点替换时重测几何；绝不在普通滚动帧内触发。
    const scheduleLayoutMeasure = () => {
      if (layoutFrame !== null) return;
      layoutFrame = requestFrame(() => {
        layoutFrame = null;
        const levelPage = container.querySelector(":scope > .shelf-level-page");
        const targets = new Set<Element>([container, ...container.children, ...(levelPage?.children ?? [])]);
        const item = container.querySelector(
          viewMode === "grid"
            ? ".shelf-book-grid .shelf-card"
            : 'tr.shelf-table-row:not(.folder-row)',
        );
        if (item) targets.add(item);
        for (const old of observed) if (!targets.has(old)) observer?.unobserve(old);
        for (const target of targets) if (!observed.has(target)) observer?.observe(target);
        observed = targets;
        observedAnchorRef.current = container.querySelector(anchorSelector);

        const prevGeom = geometryRef.current;
        const next = measureGeometry(container);
        // 若当前因层级切换或侧边栏折叠动效正在变换而跳过测量，保留既有有效几何直至动画结束触发 remeasure()。
        const skipActive = isSidebarAnimating(container) || isShelfLevelAnimating(container, observedAnchorRef.current);
        const effective = next ?? (skipActive ? prevGeom : null);

        const viewportHeight = container.clientHeight || 800;
        let scrollTop = container.scrollTop;
        let anchored = false;
        if (prevGeom && effective && prevGeom.columns !== effective.columns) {
          const anchoredTop = anchorForColumnChange(prevGeom, effective, scrollTop, viewportHeight);
          if (anchoredTop !== null) {
            scrollTop = anchoredTop;
            anchored = true;
          }
        }

        geometryRef.current = effective;
        setGridGeometry((previous) => (effective && previous && sameShelfGridGeometry(previous, effective) ? previous : effective));

        const viewportChanged = viewportHeight !== viewportHeightRef.current;
        commitScrollWindowIfNeeded(scrollTop, viewportHeight, effective, viewportChanged || anchored);
      });
    };

    // 滚动快路径：零 getComputedStyle、零 getBoundingClientRect、零 querySelector；
    // 仅在可见行区间 [firstRow, endRow] 变化时才向 React 提交状态。
    const clearColumnAnchorIfUserScrolled = (scrollTop: number) => {
      const current = columnAnchorRef.current;
      if (
        current &&
        pendingAnchoredScrollTopRef.current === null &&
        Math.abs(scrollTop - current.expectedScrollTop) > 1
      ) {
        columnAnchorRef.current = null;
      }
    };
    const handleScroll = () => {
      clearColumnAnchorIfUserScrolled(container.scrollTop);
      if (scrollFrame !== null) return;
      scrollFrame = requestFrame(() => {
        scrollFrame = null;
        const scrollTop = container.scrollTop;
        clearColumnAnchorIfUserScrolled(scrollTop);
        const viewportHeight = viewportHeightRef.current || container.clientHeight || 800;
        commitScrollWindowIfNeeded(scrollTop, viewportHeight, geometryRef.current, false);
      });
    };

    scheduleLayoutMeasureRef.current = scheduleLayoutMeasure;
    syncForColumnChangeRef.current = () => {
      if (totalCount < threshold) return false;
      const prevGeom = geometryRef.current;
      if (!prevGeom || prevGeom.columns <= 1) return false;
      const scrollTop = container.scrollTop;
      const viewportHeight = container.clientHeight || viewportHeightRef.current || 800;
      const next = measureGeometry(container);
      if (!next || next.columns === prevGeom.columns) return false;
      const anchoredTop = anchorForColumnChange(prevGeom, next, scrollTop, viewportHeight);
      if (anchoredTop === null) return false;
      geometryRef.current = next;
      setGridGeometry(next);
      commitScrollWindowIfNeeded(anchoredTop, viewportHeight, next, true);
      return true;
    };
    scheduleLayoutMeasure();

    const scaleOwner = container.closest(".app");
    const styleObserver = typeof MutationObserver !== "undefined" && scaleOwner
      ? new MutationObserver(scheduleLayoutMeasure)
      : null;
    if (scaleOwner) styleObserver?.observe(scaleOwner, { attributes: true, attributeFilter: ["style"] });
    container.addEventListener("scroll", handleScroll, { passive: true });
    window.addEventListener("resize", scheduleLayoutMeasure, { passive: true });

    return () => {
      scheduleLayoutMeasureRef.current = null;
      syncForColumnChangeRef.current = () => false;
      columnAnchorRef.current = null;
      pendingAnchoredScrollTopRef.current = null;
      if (layoutFrame !== null) cancelFrame(layoutFrame);
      if (scrollFrame !== null) cancelFrame(scrollFrame);
      observer?.disconnect();
      styleObserver?.disconnect();
      container.removeEventListener("scroll", handleScroll);
      window.removeEventListener("resize", scheduleLayoutMeasure);
    };
  }, [containerRef, density, folderCount, viewMode, totalCount, threshold, restoreKey]);

  // 仅当 React 替换了书籍锚点节点（例如 loading -> ready 重建 DOM，条目数却未变）时重新绑定观察与测量，
  // 普通重渲染时锚点未变，直接 O(1) 短路，不再每渲染必约一帧测量；同时补齐列数锚定后的 scrollTop 落位。
  useLayoutEffect(() => {
    const container = containerRef.current;
    const pendingTop = pendingAnchoredScrollTopRef.current;
    if (container && pendingTop !== null) {
      pendingAnchoredScrollTopRef.current = null;
      if (Math.abs(container.scrollTop - pendingTop) > 0.5) {
        container.scrollTop = pendingTop;
      }
      if (columnAnchorRef.current) {
        columnAnchorRef.current = {
          ...columnAnchorRef.current,
          expectedScrollTop: container.scrollTop,
        };
      }
    }
    if (!container || !totalCount) return;
    const anchor = container.querySelector(viewMode === "grid" ? ".shelf-book-prefix" : ".shelf-table-book-start");
    if (anchor !== observedAnchorRef.current) {
      observedAnchorRef.current = anchor;
      scheduleLayoutMeasureRef.current?.();
    }
  });

  const remeasure = useCallback(() => {
    scheduleLayoutMeasureRef.current?.();
  }, []);

  const syncForColumnChange = useCallback(() => syncForColumnChangeRef.current(), []);

  return useMemo(() => {
    const geometry = gridGeometry;
    if (totalCount < threshold) {
      const range: ShelfVirtualRowRange = { firstRow: 0, endRow: totalCount, totalRows: totalCount, isVirtual: false };
      committedRangeRef.current = range;
      return {
        startIndex: 0,
        endIndex: totalCount,
        topPadding: 0,
        bottomPadding: 0,
        isVirtual: false,
        gridGeometry: geometry,
        remeasure,
        syncForColumnChange,
      };
    }

    // 几何未测量前保留一个测量窗口；不退回旧密度/列宽估算。
    if (!geometry) {
      const endIndex = Math.min(totalCount, Math.max(threshold, 1));
      committedRangeRef.current = { firstRow: 0, endRow: endIndex, totalRows: totalCount, isVirtual: true };
      return {
        startIndex: 0,
        endIndex,
        topPadding: 0,
        bottomPadding: 0,
        isVirtual: true,
        gridGeometry: null,
        remeasure,
        syncForColumnChange,
      };
    }

    const range = computeShelfVirtualRowRange(
      totalCount,
      threshold,
      geometry,
      scrollState.scrollTop,
      scrollState.viewportHeight,
    );
    committedRangeRef.current = range;
    const startIndex = range.firstRow * geometry.columns;
    const endIndex = Math.min(totalCount, range.endRow * geometry.columns);

    return {
      startIndex,
      endIndex,
      topPadding: range.firstRow * geometry.rowStep,
      bottomPadding: Math.max(0, (range.totalRows - range.endRow) * geometry.rowStep),
      isVirtual: true,
      gridGeometry: geometry,
      remeasure,
      syncForColumnChange,
    };
  }, [totalCount, threshold, scrollState, gridGeometry, remeasure, syncForColumnChange]);
}
