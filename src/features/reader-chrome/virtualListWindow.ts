/**
 * 变高列表虚拟化窗口算法（P1-04）。
 *
 * 供 `SidebarDrawer` 书签与笔记列表共用：
 * - 小列表（`count <= threshold`）直接直通渲染，确保 SSR 与测试单测零行为变化；
 * - 大列表使用前缀和 + 二分查找，仅挂载可见区间 + 上下 overscan 项，并用真实测量高度更新缓存。
 */

export interface VirtualListRange {
  readonly start: number;
  readonly end: number;
  readonly topSpacerPx: number;
  readonly bottomSpacerPx: number;
  readonly totalHeightPx: number;
  readonly virtualized: boolean;
}

export interface VirtualListWindowInput {
  readonly count: number;
  readonly scrollTop: number;
  readonly viewportHeight: number;
  readonly offsets: ReadonlyArray<number>;
  readonly overscan?: number;
  readonly threshold?: number;
}

export const DEFAULT_VIRTUAL_LIST_THRESHOLD = 24;
export const DEFAULT_VIRTUAL_LIST_OVERSCAN = 6;

/** 根据每项估算/已测高度构建长度 `count + 1` 的前缀和数组（包含项间距 gapPx）。 */
export function buildVirtualOffsets(
  count: number,
  getItemHeight: (index: number) => number,
  gapPx = 0,
): number[] {
  const offsets = new Array<number>(count + 1);
  offsets[0] = 0;
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const h = Math.max(1, getItemHeight(i));
    sum += h + (i < count - 1 ? gapPx : 0);
    offsets[i + 1] = sum;
  }
  return offsets;
}

/** 二分查找第一个底边大于 `y` 的元素下标。 */
export function findIndexAtOffset(offsets: ReadonlyArray<number>, y: number): number {
  const count = Math.max(0, offsets.length - 1);
  if (count === 0 || y <= 0) return 0;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid + 1] <= y) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 计算虚拟滚动可见切片 `[start, end)` 与上下占位高度。 */
export function computeVirtualListWindow(input: VirtualListWindowInput): VirtualListRange {
  const {
    count,
    scrollTop,
    viewportHeight,
    offsets,
    overscan = DEFAULT_VIRTUAL_LIST_OVERSCAN,
    threshold = DEFAULT_VIRTUAL_LIST_THRESHOLD,
  } = input;

  if (count <= 0) {
    return { start: 0, end: 0, topSpacerPx: 0, bottomSpacerPx: 0, totalHeightPx: 0, virtualized: false };
  }

  const totalHeightPx = offsets[count] ?? 0;
  if (count <= threshold) {
    return {
      start: 0,
      end: count,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx,
      virtualized: false,
    };
  }

  const top = Math.max(0, scrollTop);
  const viewH = Math.max(120, viewportHeight);
  const visibleStart = findIndexAtOffset(offsets, top);
  const visibleEnd = Math.min(count, findIndexAtOffset(offsets, top + viewH) + 1);
  const start = Math.max(0, visibleStart - overscan);
  const end = Math.min(count, visibleEnd + overscan);

  const topSpacerPx = offsets[start] ?? 0;
  const bottomSpacerPx = Math.max(0, totalHeightPx - (offsets[end] ?? totalHeightPx));

  return {
    start,
    end,
    topSpacerPx,
    bottomSpacerPx,
    totalHeightPx,
    virtualized: true,
  };
}
