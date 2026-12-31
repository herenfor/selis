/**
 * 双栏核心实现（B 树重设计）。
 * 适用 horizontal-tb / LTR 的自然多栏分页；不承担 CSS 兼容或 DOM 测量。
 * 设置/DOM 入口保证有限合法输入，纯核心不重复容错。
 */
export type ReadingPresentation = "single" | "spread" | "scroll";

/** 一个菜单选项，兼容旧存储字段；不新增第三份持久化真相。 */
export function readingPresentation(settings: {
  readingMode?: "paginated" | "scroll";
  columnsPerView?: 1 | 2;
}): ReadingPresentation {
  return settings.readingMode === "scroll" ? "scroll"
    : settings.columnsPerView === 2 ? "spread" : "single";
}

export function presentationPatch(choice: ReadingPresentation): {
  readingMode: "paginated" | "scroll";
  columnsPerView?: 1 | 2;
} {
  // 滚动忽略栏数；旧偏好可留存，但 UI 只显示“滚动”已选。
  if (choice === "scroll") return { readingMode: "scroll" };
  return { readingMode: "paginated", columnsPerView: choice === "spread" ? 2 : 1 };
}

export interface SpreadGeometry {
  readonly viewportWidth: number;
  readonly columns: 1 | 2;
  readonly gap: number;
  readonly columnWidth: number;
  readonly columnStep: number;
  readonly spreadStep: number;
  /** Optional measured single-leaf edges (native vertical flow). */
  readonly pageIntervals?: readonly { readonly start: number; readonly end: number }[];
}

/** viewportWidth 是最终列容器内容宽，已且仅已扣一次读者边距/根 padding。 */
export function createSpreadGeometry(
  viewportWidth: number,
  gap: number,
  requestedColumns: 1 | 2,
  minimumColumnWidth = 320,
): SpreadGeometry {
  const columns = requestedColumns === 2 && (viewportWidth - gap) / 2 >= minimumColumnWidth ? 2 : 1;
  const columnWidth = (viewportWidth - (columns - 1) * gap) / columns;
  const columnStep = columnWidth + gap;
  return { viewportWidth, columns, gap, columnWidth, columnStep, spreadStep: columns * columnStep };
}

export interface HorizontalColumnCalibrationInput {
  readonly geometry: SpreadGeometry;
  readonly fragments: readonly Readonly<{ left: number; right: number }>[];
  readonly scrollWidth: number;
  readonly paddingLeft: number;
  readonly paddingRight: number;
  readonly minColumns?: number;
}

/**
 * Calibrate horizontal CSS multicol columnStep against Blink/WebKit's actual
 * rendered column positions. Under fractional DPR quantization (e.g. dpr=2.75,
 * ~0.36px/col), 100+ column chapters accumulate 35–45px horizontal drift if
 * scroll offsets keep using the nominal pre-layout columnStep.
 */
export function calibrateHorizontalColumnGeometry(
  input: HorizontalColumnCalibrationInput,
): SpreadGeometry {
  const { geometry, fragments, scrollWidth, paddingLeft, paddingRight } = input;
  if (geometry.pageIntervals?.length) return geometry;
  const nominalStep = geometry.columnStep;
  if (!Number.isFinite(nominalStep) || nominalStep <= 0 || fragments.length < 2) {
    return geometry;
  }
  const minColumns = Math.max(4, input.minColumns ?? 8);
  const maxDriftPerCol = Math.max(2.0, nominalStep * 0.02);

  const valid: Array<{ left: number; right: number }> = [];
  let maxRight = -Infinity;
  for (let i = 0; i < fragments.length; i++) {
    const f = fragments[i];
    if (
      Number.isFinite(f.left) &&
      Number.isFinite(f.right) &&
      f.right > f.left
    ) {
      valid.push({ left: f.left, right: f.right });
      if (f.right > maxRight) maxRight = f.right;
    }
  }
  if (valid.length < 2) return geometry;
  if (
    maxRight < (minColumns - 1) * nominalStep - nominalStep * 0.25 &&
    (!Number.isFinite(scrollWidth) || scrollWidth < minColumns * nominalStep - nominalStep * 0.5)
  ) {
    return geometry;
  }

  // Establish the flush-left column baseline from early columns (0..3), skipping
  // centered titles on column 0 when a subsequent early column is flush-left.
  const earlyTol = Math.min(8, Math.max(1, geometry.gap * 0.4));
  const earlyMinLeft = new Map<number, number>();
  for (const f of valid) {
    if (f.left < -earlyTol || f.left >= 4 * nominalStep) continue;
    const col = Math.max(0, Math.floor((f.left + earlyTol) / nominalStep));
    if (col > 3) continue;
    const prev = earlyMinLeft.get(col);
    if (prev === undefined || f.left < prev) earlyMinLeft.set(col, f.left);
  }
  if (earlyMinLeft.size === 0) return geometry;

  let minEarlyDelta = Infinity;
  for (const [col, left] of earlyMinLeft) {
    const delta = left - col * nominalStep;
    if (delta < minEarlyDelta) minEarlyDelta = delta;
  }
  let headCol = -1;
  let headX = 0;
  for (let col = 0; col <= 3; col++) {
    const left = earlyMinLeft.get(col);
    if (left === undefined) continue;
    if (left - col * nominalStep <= minEarlyDelta + 4) {
      headCol = col;
      headX = left;
      break;
    }
  }
  if (headCol < 0) return geometry;

  const candidates: Array<{ step: number; source: "scrollWidth" | "fragment" }> = [];
  const addCandidate = (step: number, source: "scrollWidth" | "fragment"): void => {
    if (!Number.isFinite(step) || step <= 0) return;
    const diff = Math.abs(step - nominalStep);
    if (diff <= 0.005 || diff >= maxDriftPerCol) return;
    if (candidates.some((c) => c.source === source && Math.abs(c.step - step) < 1e-4)) return;
    candidates.push({ step, source });
  };

  if (Number.isFinite(scrollWidth) && scrollWidth > nominalStep * (minColumns - 0.5)) {
    const netWidths = [scrollWidth - paddingLeft - paddingRight + geometry.gap];
    if (paddingRight > 0.5) {
      netWidths.push(scrollWidth - paddingLeft + geometry.gap);
    }
    for (const net of netWidths) {
      if (net <= nominalStep * (minColumns - 0.5)) continue;
      const baseN = Math.round(net / nominalStep);
      for (const n of [baseN, baseN - 1, baseN + 1]) {
        if (n >= minColumns) addCandidate(net / n, "scrollWidth");
      }
    }
  }

  // Progressive geometric bootstrap from sampled fragments for direct stride estimation
  // (also handles chapters where scrollWidth is inflated by an overflowing wide element).
  const sorted = valid.slice().sort((a, b) => a.left - b.left);
  let fragStep = nominalStep;
  for (const frac of [0.25, 0.5, 0.75, 1]) {
    const targetLeft = headX + (maxRight - headX) * frac;
    let bestLocalLeft = Infinity;
    let bestLocalCol = -1;
    const windowLow = targetLeft - fragStep * 1.2;
    const windowHigh = targetLeft + fragStep * 0.6;
    for (const f of sorted) {
      if (f.left < windowLow || f.left > windowHigh) continue;
      const c = Math.max(0, Math.floor((f.left + earlyTol) / fragStep));
      if (c < headCol + 4) continue;
      const expected = headX + (c - headCol) * fragStep;
      if (Math.abs(f.left - expected) <= Math.min(fragStep * 0.35, Math.max(12, (c - headCol) * maxDriftPerCol))) {
        if (f.left < bestLocalLeft) {
          bestLocalLeft = f.left;
          bestLocalCol = c;
        }
      }
    }
    if (bestLocalCol >= headCol + 4 && Number.isFinite(bestLocalLeft)) {
      const nextStep = (bestLocalLeft - headX) / (bestLocalCol - headCol);
      if (Math.abs(nextStep - nominalStep) < maxDriftPerCol) {
        fragStep = nextStep;
      }
    }
  }
  addCandidate(fragStep, "fragment");

  if (candidates.length === 0) return geometry;

  let chosen: { step: number; source: "scrollWidth" | "fragment"; score: number } | null = null;
  for (const candidate of candidates) {
    const step = candidate.step;
    const colMinLeft = new Map<number, number>();
    for (const f of valid) {
      const col = Math.max(0, Math.floor((f.left + earlyTol) / step));
      const prev = colMinLeft.get(col);
      if (prev === undefined || f.left < prev) colMinLeft.set(col, f.left);
    }

    const cols = Array.from(colMinLeft.keys()).sort((a, b) => a - b);
    const highCols = cols.filter((c) => c >= headCol + minColumns - 1);
    if (highCols.length === 0) continue;

    // Inspect the last 4 populated high columns so an indented/centered final page
    // (e.g. "The End") does not mask normal flush-left columns right before it.
    const tailSlice = highCols.slice(-4);
    let bestTailCol = -1;
    let bestTailErr = Infinity;
    let bestTailNominalErr = 0;
    for (const col of tailSlice) {
      const minLeft = colMinLeft.get(col)!;
      const err = Math.abs(minLeft - (headX + (col - headCol) * step));
      if (err < bestTailErr) {
        bestTailErr = err;
        bestTailCol = col;
        bestTailNominalErr = Math.abs(minLeft - (headX + (col - headCol) * nominalStep));
      }
    }
    if (bestTailCol < 0) continue;
    if (bestTailErr > 4.0 || bestTailNominalErr < 0.5 || bestTailErr >= bestTailNominalErr * 0.35) {
      continue;
    }

    // Reject candidates that leave any sampled column shifted significantly left of grid
    // (indentation/centering can shift right, never into the preceding column gutter).
    let negativeViolation = false;
    for (const col of cols) {
      if (col < headCol) continue;
      const signedErr = colMinLeft.get(col)! - (headX + (col - headCol) * step);
      if (signedErr < -6.0) {
        negativeViolation = true;
        break;
      }
    }
    if (negativeViolation) continue;

    // Midpoint linearity check: prevents trailing indented blocks (e.g. blockquote)
    // from masquerading as linear per-column drift.
    const midCols = cols.filter((c) => c >= headCol + 2 && c <= bestTailCol - 2);
    let midPenalty = 0;
    if (midCols.length > 0) {
      let bestMidErr = Infinity;
      let bestMidNominalErr = Infinity;
      for (const col of midCols) {
        const minLeft = colMinLeft.get(col)!;
        const err = Math.abs(minLeft - (headX + (col - headCol) * step));
        if (err < bestMidErr) {
          bestMidErr = err;
          bestMidNominalErr = Math.abs(minLeft - (headX + (col - headCol) * nominalStep));
        }
      }
      const midLimit = candidate.source === "fragment" ? 2.0 : 4.0;
      if (bestMidErr > midLimit || bestMidErr > bestMidNominalErr + 1.0) continue;
      midPenalty = bestMidErr;
    } else if (candidate.source === "fragment" && highCols.length < 2) {
      continue;
    }

    const score = bestTailErr + midPenalty + (candidate.source === "scrollWidth" && bestTailErr <= 1.0 ? -0.5 : 0);
    if (!chosen || score < chosen.score) {
      chosen = { step, source: candidate.source, score };
    }
  }

  if (!chosen) return geometry;
  return {
    ...geometry,
    columnStep: chosen.step,
    spreadStep: geometry.columns * chosen.step,
  };
}

/** 必须明确控制 count，禁止从 computed column-count:auto 反猜实际栏数。 */
export function spreadColumnStyles(geometry: SpreadGeometry): Readonly<Record<string, string>> {
  return {
    "column-count": String(geometry.columns),
    "column-width": "auto",
    "column-gap": `${geometry.gap}px`,
    "column-fill": "auto",
  };
}

/**
 * rect.left 是 iframe 视口坐标；originClientX 是 viewer 内容起点的视口坐标。
 * originClientX = viewerRect.left + borderLeft + paddingLeft。
 * 不加入宿主窗口坐标，也不把 clientWidth/整屏宽误作单列步长。
 */
export function clientXToColumnX(clientX: number, originClientX: number, scrollLeft: number): number {
  return clientX - originClientX + scrollLeft;
}

// Reconcile CSSOM edges within one CSS layout subpixel. Keep this in logical
// coordinates: neither device scale nor a rounded column step changes layout.
const COLUMN_EDGE_EPSILON_PX = 1 / 64;

export function columnForContentPoint(x: number, geometry: SpreadGeometry): number {
  const pages = geometry.pageIntervals;
  if (pages?.length) {
    let lo = 0, hi = pages.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (pages[mid].end <= x) lo = mid + 1;
      else hi = mid;
    }
    return Math.min(lo, pages.length - 1);
  }
  return Math.max(0, Math.floor((x + COLUMN_EDGE_EPSILON_PX) / geometry.columnStep));
}

export interface OccupiedColumns {
  /** 真实内容占据的首/末物理列（含中间作者强制空列）。 */
  readonly first: number;
  readonly last: number;
}

/**
 * 适配层传入真实文本 Range/媒体碎片的内容坐标区间；不传父盒 union、装饰、尾垫。
 * 本函数只算列边界，不识别 author overflow 或隐藏内容。
 */
export function occupiedColumns(
  fragments: Iterable<Readonly<{ left: number; right: number }>>,
  geometry: SpreadGeometry,
): OccupiedColumns | null {
  let first = Infinity;
  let last = -Infinity;
  for (const fragment of fragments) {
    if (fragment.right <= fragment.left) continue;
    // Keep the interval's exclusive end outside the point lookup's edge
    // tolerance too, so an exact right edge never invents another column.
    const insideRight = fragment.right - Math.min(COLUMN_EDGE_EPSILON_PX * 2, (fragment.right - fragment.left) / 2);
    first = Math.min(first, columnForContentPoint(fragment.left, geometry));
    last = Math.max(last, columnForContentPoint(insideRight, geometry));
  }
  return first === Infinity ? null : { first, last };
}

export interface SpreadLayout {
  readonly geometry: SpreadGeometry;
  readonly firstColumn: number;
  readonly lastColumn: number;
  readonly pageCount: number;
  readonly empty: boolean;
  /** Reader-owned blank before the first content leaf; never part of leaf numbering. */
  readonly leadingBlankColumns?: 0 | 1;
  /** 含末屏留白的最小可滚动宽度；不是正文测量输入。 */
  readonly requiredScrollWidth: number;
}

export function createSpreadLayout(
  geometry: SpreadGeometry,
  occupied: OccupiedColumns | null,
  leadingBlankColumns: 0 | 1 = 0,
): SpreadLayout {
  const blank = occupied && geometry.columns === 2 && occupied.first >= 1 ? leadingBlankColumns : 0;
  const firstColumn = (occupied?.first ?? 0) - blank;
  const lastColumn = occupied?.last ?? -1;
  const pageCount = occupied ? Math.ceil((lastColumn - firstColumn + 1) / geometry.columns) : 1;
  const lastIndex = firstColumn + (pageCount - 1) * geometry.columns;
  const lastStart = occupied ? geometry.pageIntervals?.[lastIndex]?.start ?? lastIndex * geometry.columnStep : 0;
  return {
    geometry, firstColumn, lastColumn, pageCount, empty: occupied === null,
    ...(blank ? { leadingBlankColumns: blank } : {}),
    requiredScrollWidth: lastStart + geometry.viewportWidth,
  };
}

export function spreadForColumn(layout: SpreadLayout, physicalColumn: number): number {
  return Math.max(0, Math.min(layout.pageCount - 1,
    Math.floor((physicalColumn - layout.firstColumn) / layout.geometry.columns)));
}

/** A15：物理列在所在屏中的阅读顺序位置（0 = 第一页，1 = 第二页）；与 spreadForColumn 同一夹取。 */
export function laneForColumn(layout: SpreadLayout, physicalColumn: number): 0 | 1 {
  if (layout.geometry.columns !== 2) return 0;
  const spread = spreadForColumn(layout, physicalColumn);
  const lane = physicalColumn - layout.firstColumn - spread * layout.geometry.columns;
  return lane >= 1 ? 1 : 0;
}

export function spreadStart(layout: SpreadLayout, page: number): number {
  const clamped = Math.max(0, Math.min(layout.pageCount - 1, Math.floor(page)));
  const index = layout.firstColumn + clamped * layout.geometry.columns;
  return layout.empty ? 0 : layout.geometry.pageIntervals?.[index]?.start ?? index * layout.geometry.columnStep;
}

/** 第一/第二可见列的采样坐标；第二列不存在正文时返回 null。 */
export function visibleColumnInterval(layout: SpreadLayout, page: number, lane: 0 | 1) {
  if (layout.empty || lane >= layout.geometry.columns) return null;
  const clamped = Math.max(0, Math.min(layout.pageCount - 1, Math.floor(page)));
  const physicalColumn = layout.firstColumn + clamped * layout.geometry.columns + lane;
  if (physicalColumn < layout.firstColumn + (layout.leadingBlankColumns ?? 0) || physicalColumn > layout.lastColumn) return null;
  return {
    physicalColumn,
    screenLeft: lane * layout.geometry.columnStep,
    screenRight: lane * layout.geometry.columnStep + (layout.geometry.pageIntervals?.[physicalColumn]
      ? Math.min(layout.geometry.columnWidth, layout.geometry.pageIntervals[physicalColumn].end - layout.geometry.pageIntervals[physicalColumn].start)
      : layout.geometry.columnWidth),
  };
}

/** UI 叶页编号从 1 开始，现有 currentPage/pageCount 仍表示“屏”，不改历史 DTO。 */
export function visibleLeafRange(layout: SpreadLayout, page: number):
  { first: number; last: number; total: number } | null {
  if (layout.empty) return null;
  const clamped = Math.max(0, Math.min(layout.pageCount - 1, Math.floor(page)));
  const blank = layout.leadingBlankColumns ?? 0;
  const total = layout.lastColumn - layout.firstColumn + 1 - blank;
  const first = Math.max(1, clamped * layout.geometry.columns + 1 - blank);
  const last = Math.min(total, (clamped + 1) * layout.geometry.columns - blank);
  return { first, last, total };
}

/** 一次输入移动一整屏，不从 [1,2] 滑成 [2,3]，也不暗自跨章配对。 */
export function planSpreadTurn(layout: SpreadLayout, page: number, direction: 1 | -1):
  | { kind: "page"; page: number }
  | { kind: "chapter-boundary"; direction: 1 | -1 } {
  const next = page + direction;
  return next < 0 || next >= layout.pageCount
    ? { kind: "chapter-boundary", direction }
    : { kind: "page", page: next };
}

export interface PagedViewportPort {
  /** 同步调整非正文尾垫；不得把该节点写入文本、媒体或正文范围索引。 */
  ensureScrollWidth(width: number): void;
  readScrollWidth(): number;
  readClientWidth(): number;
  readScrollLeft(): number;
  writeScrollLeft(value: number): void;
}

/** 唯一分页位置提交入口；调用方在成功后才更新 metrics/anchor/ready。 */
export function commitSpreadPosition(port: PagedViewportPort, layout: SpreadLayout, requestedPage: number):
  | { ok: true; page: number; scrollLeft: number }
  | { ok: false; reason: "unreachable" } {
  const page = Math.max(0, Math.min(layout.pageCount - 1, Math.floor(requestedPage)));
  const target = spreadStart(layout, page);
  port.ensureScrollWidth(layout.requiredScrollWidth);
  // CSSOM 宽度取整允许最多 1 CSS px 的差，不拿误差改写列步长。
  if (port.readScrollWidth() - port.readClientWidth() + 1 < target) return { ok: false, reason: "unreachable" };
  const previous = port.readScrollLeft();
  port.writeScrollLeft(target);
  const accepted = port.readScrollLeft();
  if (Math.abs(accepted - target) > 1) {
    port.writeScrollLeft(previous);
    return { ok: false, reason: "unreachable" };
  }
  return { ok: true, page, scrollLeft: accepted };
}

/** A15 书签丝带挂点：页外缘离正文最多这么远（单页跟着版心，不贴窗口边）。 */
export const BOOKMARK_PAGE_MARGIN_MAX_PX = 56;

export interface BookmarkPageFrame {
  /** 阅读顺序：0 = 这一屏的第一页。 */
  readonly lane: 0 | 1;
  /** 物理位置；丝带挂在这一侧的外缘。单页按外侧（右）。 */
  readonly side: "left" | "right";
  /** 页外缘的横坐标（与输入同一坐标系）。 */
  readonly outerX: number;
}

/** A single-leaf chapter clipped to one physical half after a host-side translation. */
export interface SpreadLeafSlot {
  readonly side: "left" | "right";
  readonly shift: number;
}

/**
 * 只读已提交的几何：这一屏第一栏的左缘、栏宽和正文限宽（单页正文在栏内居中，
 * 不超过限宽）。页外缘 = 版心外侧再留最多 56px，不超出可见视口。
 * 双页中线两侧各一页；单页挂右侧（图片双页左叶传 left）。RTL 只交换左右对应的阅读顺序。
 */
export function bookmarkPageFrames(input: {
  readonly contentLeft: number;
  readonly geometry: Pick<SpreadGeometry, "columns" | "columnWidth" | "columnStep">;
  /** 正文限宽（px）；栏比它宽时正文居中。 */
  readonly measure: number;
  readonly viewportLeft: number;
  readonly viewportRight: number;
  readonly rtl: boolean;
  /** 阅读顺序上第一、第二页是否有正文（末屏右页可能空）。 */
  readonly present: readonly [boolean, boolean];
  /**
   * 一页章并排（A13 裁剪显示）：这一章只露出第一页，被挪到 side 那一格，挪动了 shift 像素。
   * 丝带挂在那一格的外缘；结果仍在本章自己的坐标里（显示时整体再挪 shift）。
   * 单栏时只用 side。默认：单页挂外侧（右）。
   */
  readonly slot?: SpreadLeafSlot;
}): BookmarkPageFrame[] {
  const { contentLeft, geometry, rtl, present } = input;
  const text = Math.min(geometry.columnWidth, Math.max(0, input.measure) || geometry.columnWidth);
  const inset = (geometry.columnWidth - text) / 2;
  const textLeft = contentLeft + inset;
  const textRight = contentLeft + (geometry.columns - 1) * geometry.columnStep + inset + text;
  const leftEdge = textLeft - Math.max(0, Math.min(textLeft - input.viewportLeft, BOOKMARK_PAGE_MARGIN_MAX_PX));
  const rightEdge = textRight + Math.max(0, Math.min(input.viewportRight - textRight, BOOKMARK_PAGE_MARGIN_MAX_PX));
  if (geometry.columns !== 2 || input.slot) {
    const side = input.slot?.side ?? "right";
    const shift = geometry.columns === 2 ? input.slot?.shift ?? 0 : 0;
    return present[0] ? [{ lane: 0, side, outerX: (side === "left" ? leftEdge : rightEdge) - shift }] : [];
  }
  const frames: BookmarkPageFrame[] = [];
  for (const lane of [0, 1] as const) {
    if (!present[lane]) continue;
    const side = (lane === 0) !== rtl ? "left" : "right";
    frames.push({ lane, side, outerX: side === "left" ? leftEdge : rightEdge });
  }
  return frames;
}
