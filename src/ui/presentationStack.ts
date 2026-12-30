/**
 * A16 第二阶段：双页时普通视图与 A13 并排组之间的显示层规划（纯计算，无 DOM）。
 *
 * 连续滑动开启时，外层同时保留当前显示和前后相邻的显示层：相邻的并排组提前排好；
 * 普通分页视图保留身份；前后普通章分别准备章首/章末。两侧都是普通章时最多增加
 * 一个预备层，落定后由目标层直接接管。隐藏层不向 App 汇报任何事。
 */
import { nextLinearIndex } from "../core/book";
import type { Book } from "../core/types";
import { createStandbyNavigationCommand } from "../features/reader-navigation/navigationCommand";
import type { ReaderViewProps } from "./ReaderView";
import type { SingleLeafSpread } from "./singleLeafSpreads";
import type { FrontRunUnit } from "./frontRunPlan";
import { planOverlayPairWindow } from "./readerView/presentationWarmupPlanner";

export type LayerRole = "main" | "standby";
/** "paged"/"paged-return"，或前方常驻段落的 `paged-run:<首章>`（落定后可成为当前普通视图）。 */
export type PagedLayerKey = string;

export type PresentationLayer =
  | { key: PagedLayerKey; kind: "paged"; spineIndex: number; role: LayerRole; edge: "start" | "end";
    /** 预备层也排好这一段后面的章，直到这一章（见 ReaderViewProps.standbyPrepareThrough）。 */
    prepareThrough?: number }
  | { key: string; kind: "pair"; spread: SingleLeafSpread; spineIndex: number; role: LayerRole };

export interface PresentationPlan {
  layers: PresentationLayer[];
  mainKey: string;
  /** 向后/向前联动的目标层与它要请求的章节；null 表示那一侧没有预备层（走原换章）。 */
  nextKey: string | null;
  nextIndex: number;
  prevKey: string | null;
  prevIndex: number;
  /** One bounded visual group beyond the immediate neighbour to classify. */
  lookaheadIndex: number;
  /** First unresolved/ordinary chapter beyond the directional image run. */
  exitIndex: number;
  /** Only this exit and the immediate directional neighbour get handoff priority. */
  exitKey: string | null;
  /** Additional linear chapter indices to classify proactively for overlay pair windows. */
  extraClassifyIndices?: number[];
}

export const PAGED_LAYER = "paged";

/**
 * Keep surviving presentation layers in their existing DOM mount order so React
 * never moves a `.reader-layer` node with `insertBefore` (re-inserting any
 * ancestor of an `<iframe>` reloads the iframe and flashes the visible page).
 */
export function orderPresentationLayers(
  layers: readonly PresentationLayer[],
  previousOrder: readonly string[],
): PresentationLayer[] {
  if (previousOrder.length === 0 || layers.length <= 1) return [...layers];
  const byKey = new Map(layers.map((layer) => [layer.key, layer]));
  const ordered: PresentationLayer[] = [];
  for (const key of previousOrder) {
    const layer = byKey.get(key);
    if (layer) {
      ordered.push(layer);
      byKey.delete(key);
    }
  }
  for (const layer of byKey.values()) ordered.push(layer);
  return ordered;
}

function uniquePagedLayerKey(preferred: PagedLayerKey, layers: readonly PresentationLayer[]): PagedLayerKey {
  if (!layers.some((layer) => layer.key === preferred)) return preferred;
  if (!layers.some((layer) => layer.key === PAGED_LAYER)) return PAGED_LAYER;
  let suffix = 2;
  while (layers.some((layer) => layer.key === `${preferred}:${suffix}`)) suffix++;
  return `${preferred}:${suffix}`;
}

export function pairLayerKey(spread: SingleLeafSpread): string {
  return `pair:${spread.left}:${spread.right ?? "-"}`;
}

function findExitIndex(
  book: Book,
  start: number,
  direction: 1 | -1,
  peek: (index: number) => SingleLeafSpread | null | undefined,
): number {
  let at = start;
  for (let step = 0; at >= 0 && step < PARK_SEARCH_LIMIT; step++) {
    const spread = peek(at);
    if (!spread) return at;
    at = nextLinearIndex(book, direction === 1 ? spread.right ?? spread.left : spread.left, direction);
  }
  return -1;
}

/** 连续成段的并排组最多向后找这么多组来定普通视图的停靠章。 */
const PARK_SEARCH_LIMIT = 16;
/** 当前组之后最多常驻这么多组（前置彩页/短章段通常不超过这个数）。 */
export const RESIDENT_RUN_GROUPS = 6;
/** 其中最多这么多段普通章各占一个预备层。 */
export const RESIDENT_RUN_SEGMENTS = 2;
/** 一条联动轨道在当前屏两侧最多各带这么多屏。 */
export const SEAM_TRACK_REACH = 8;

export interface SeamTrackScreen {
  key: string;
  /** 普通层里的一章（由该层提供显示元素，层本身不移动）。 */
  inner?: { element: unknown };
  /** 落定在这一屏时请求的章：向后为组的第一章/普通章；向前为组的最后一章（带 atEnd）。 */
  spineIndex: number;
  atEnd: boolean;
}

export interface SeamTrack {
  /** 按阅读顺序排列，含当前显示层。 */
  screens: SeamTrackScreen[];
  current: number;
}

/**
 * 当前显示层两侧已排好的连续显示层，按阅读顺序连成一条轨道。只沿真实的线性相邻关系走：
 * 并排组一屏一组；遇到普通章停在它的章首（向后）或章末（向前）那一层；未分类、没有
 * 预备层或没就绪就停。ready(key, edge) 由宿主按层的 seamReady 回答。
 */
export function planSeamTrack(
  book: Book,
  plan: PresentationPlan,
  current: SingleLeafSpread | null,
  spineIndex: number,
  peek: (index: number) => SingleLeafSpread | null | undefined,
  ready: (key: string, edge: "start" | "end") => boolean,
  inner?: (key: string, direction: 1 | -1) => Array<{ spineIndex: number; single: boolean; element: unknown }> | null,
  reach = SEAM_TRACK_REACH,
): SeamTrack {
  const first = current?.left ?? spineIndex;
  const last = current ? current.right ?? current.left : spineIndex;
  const walk = (direction: 1 | -1): SeamTrackScreen[] => {
    const out: SeamTrackScreen[] = [];
    const edge = direction === 1 ? "start" : "end";
    let at = nextLinearIndex(book, direction === 1 ? last : first, direction);
    while (at >= 0 && out.length < reach) {
      const group = peek(at);
      if (group === undefined) break;
      if (group === null) {
        const paged = plan.layers.find((layer) => layer.kind === "paged" && layer.spineIndex === at && layer.edge === edge &&
          layer.key !== plan.mainKey);
        if (!paged) break;
        // 普通层能给出逐章的显示元素时，按章移过去；整章只有一屏的可以接着走到下一组。
        const chain = inner?.(paged.key, direction) ?? null;
        if (chain?.length && chain[0].spineIndex === at) {
          for (const link of chain) {
            if (out.length >= reach) break;
            out.push({ key: paged.key, spineIndex: link.spineIndex, atEnd: direction === -1, inner: { element: link.element } });
          }
          const tail = chain[chain.length - 1];
          if (!tail.single || out.length >= reach) break;
          at = nextLinearIndex(book, tail.spineIndex, direction);
          continue;
        }
        if (ready(paged.key, edge)) out.push({ key: paged.key, spineIndex: at, atEnd: direction === -1 });
        break;
      }
      const key = pairLayerKey(group);
      if (!plan.layers.some((layer) => layer.key === key) || !ready(key, edge)) break;
      out.push({ key, spineIndex: at, atEnd: direction === -1 });
      at = nextLinearIndex(book, direction === 1 ? group.right ?? group.left : group.left, direction);
    }
    return out;
  };
  const before = walk(-1).reverse();
  const after = walk(1);
  return {
    screens: [...before, { key: plan.mainKey, spineIndex, atEnd: false }, ...after],
    current: before.length,
  };
}

/**
 * peek(i)：i 所在的并排组；null = 确认是普通章；undefined = 尚未分类（按普通章处理）。
 * 当前章的组由调用方给出（它已按窗口几何确认能否并排）。
 */
export function planPresentationLayers(
  book: Book,
  spineIndex: number,
  current: SingleLeafSpread | null,
  peek: (index: number) => SingleLeafSpread | null | undefined,
  resident?: {
    key: PagedLayerKey; spineIndex: number; warmDirection?: -1 | 0 | 1;
    /** Cover does not keep additional image screens or ordinary runs resident. */
    immediateOnly?: boolean;
    /** Flip/curl keep a bounded bidirectional pair window resident without enabling frontRun. */
    overlayPairWindow?: boolean;
    previous?: readonly PresentationLayer[];
    /**
     * A16-3：开书预备计划（frontRunPlan）的正向各屏，第一项是当前屏；waitingFor 是计划还在等
     * 叶数的普通章，也排进它那一段，排好后才能知道段在哪里结束。
     */
    run?: { units: readonly FrontRunUnit[]; waitingFor: number | null };
  },
): PresentationPlan {
  const pagedKey = resident?.key ?? PAGED_LAYER;
  const first = current?.left ?? spineIndex;
  const last = current ? current.right ?? current.left : spineIndex;
  const nextIndex = nextLinearIndex(book, last, 1);
  const prevIndex = nextLinearIndex(book, first, -1);
  const nextPair = nextIndex >= 0 ? peek(nextIndex) ?? null : null;
  const prevPair = prevIndex >= 0 ? peek(prevIndex) ?? null : null;
  const warm = resident?.warmDirection ?? 0;
  const adjacent = warm === 1 ? nextPair : warm === -1 ? prevPair : null;
  const exitIndex = warm && (current || adjacent)
    ? findExitIndex(book, warm === 1 ? nextIndex : prevIndex, warm, peek)
    : -1;

  // 显示并排组时，普通视图停在这一段并排组之后的第一个普通章（向后读完前置章节时直接接上）。
  let parked = spineIndex;
  if (current) {
    let index = nextIndex;
    for (let step = 0; resident?.warmDirection === undefined && !resident?.immediateOnly && index >= 0 && step < PARK_SEARCH_LIMIT; step++) {
      const spread = peek(index);
      if (!spread) break;
      index = nextLinearIndex(book, spread.right ?? spread.left, 1);
    }
    // Unknown candidates are classified by the host. Loading a full paged iframe here
    // would decode each upcoming plate twice as the classifier advances through a run.
    parked = index >= 0 && peek(index) === null ? index : -1;
  }

  const layers: PresentationLayer[] = parked < 0 ? [] : [
    { key: pagedKey, kind: "paged", spineIndex: current ? parked : spineIndex,
      role: current ? "standby" : "main", edge: "start" },
  ];
  let nextPagedKey: PagedLayerKey = pagedKey;
  let prevPagedKey: PagedLayerKey | null = null;
  if (current && prevIndex >= 0 && peek(prevIndex) === null) {
    // Only immediate neighbors need ready screens. Reuse the resident paged
    // view for the previous edge unless the next edge also needs it.
    const nextNeedsPaged = nextIndex >= 0 && parked === nextIndex;
    const otherKey = pagedKey === PAGED_LAYER ? "paged-return" : PAGED_LAYER;
    prevPagedKey = nextNeedsPaged && resident?.spineIndex !== prevIndex ? otherKey : pagedKey;
    nextPagedKey = nextNeedsPaged && prevPagedKey === pagedKey ? otherKey : pagedKey;
    const previous: PresentationLayer = {
      key: prevPagedKey, kind: "paged", spineIndex: prevIndex, role: "standby", edge: "end",
    };
    if (nextNeedsPaged) {
      layers[0] = { key: nextPagedKey, kind: "paged", spineIndex: nextIndex, role: "standby", edge: "start" };
      layers.push(previous);
    } else layers[0] = previous;
  }
  // 往回进入并排组请求的是它的最后一章（与原换章相同，带 atEnd）。
  if (prevPair) layers.push({ key: pairLayerKey(prevPair), kind: "pair", spread: prevPair, spineIndex: prevIndex, role: "standby" });
  if (current) layers.push({ key: pairLayerKey(current), kind: "pair", spread: current, spineIndex, role: "main" });
  if (nextPair) layers.push({ key: pairLayerKey(nextPair), kind: "pair", spread: nextPair, spineIndex: nextIndex, role: "standby" });

  const exitEdge = warm === -1 ? "end" : "start";
  const exit = exitIndex >= 0 && peek(exitIndex) === null;
  let exitLayer = exit ? layers.find((layer) => layer.kind === "paged" && layer.role === "standby" &&
    layer.spineIndex === exitIndex && layer.edge === exitEdge) : undefined;
  if (exit) {
    const previous = resident?.previous?.find((layer) => layer.kind === "paged" &&
      layer.spineIndex === exitIndex && layer.edge === exitEdge && layer.role === "standby");
    const preferred = previous?.key ?? (current && resident?.spineIndex === exitIndex ? pagedKey :
      `paged-run:${exitIndex}${exitEdge === "end" ? ":end" : ""}`);
    if (exitLayer && previous) {
      if (!layers.some((layer) => layer !== exitLayer && layer.key === preferred)) {
        if (nextPagedKey === exitLayer.key) nextPagedKey = preferred;
        if (prevPagedKey === exitLayer.key) prevPagedKey = preferred;
        exitLayer.key = preferred;
      }
    } else if (!exitLayer) {
      exitLayer = { key: uniquePagedLayerKey(preferred, layers), kind: "paged", spineIndex: exitIndex, role: "standby", edge: exitEdge };
      layers.unshift(exitLayer);
    }
  }

  // In flip/curl (`overlayPairWindow`), retain already-resident standby paged exit
  // layers on the opposite side of adjacent pair runs so toggling `warmDirection`
  // (+1 <-> -1) on an ordinary or paired chapter never unmounts & remounts standby
  // chapters (bounded to at most 1 standby exit per direction; collapses when
  // `overlayPairWindow` is false or once outside the pair neighborhood).
  if (resident?.overlayPairWindow && resident.previous?.length) {
    for (const dir of [1, -1] as const) {
      if (dir === warm) continue;
      if (!current && !(dir === 1 ? nextPair : prevPair)) continue;
      const targetIndex = findExitIndex(book, dir === 1 ? nextIndex : prevIndex, dir, peek);
      if (targetIndex < 0 || targetIndex === spineIndex || peek(targetIndex) !== null) continue;
      const edge: "start" | "end" = dir === -1 ? "end" : "start";
      const previousExit = resident.previous.find(
        (layer) =>
          layer.kind === "paged" &&
          layer.role === "standby" &&
          layer.spineIndex === targetIndex &&
          layer.edge === edge,
      );
      if (!previousExit) continue;
      const existing = layers.find(
        (layer) =>
          layer.kind === "paged" &&
          layer.role === "standby" &&
          layer.spineIndex === targetIndex &&
          layer.edge === edge,
      );
      if (existing) {
        if (existing.key !== previousExit.key && !layers.some((layer) => layer !== existing && layer.key === previousExit.key)) {
          if (nextPagedKey === existing.key) nextPagedKey = previousExit.key;
          if (prevPagedKey === existing.key) prevPagedKey = previousExit.key;
          existing.key = previousExit.key;
        }
        continue;
      }
      layers.unshift({
        key: uniquePagedLayerKey(previousExit.key, layers),
        kind: "paged",
        spineIndex: targetIndex,
        role: "standby",
        edge,
      });
    }
  }

  // Short front-matter chapters can be consumed faster than a cold iframe
  // prepares. Keep just one extra pair ahead of the recent reading direction,
  // so it is already resident when the immediate neighbour is promoted.
  const direction = resident?.immediateOnly ? 0 : resident?.warmDirection ?? 0;
  const adjacentPair = direction === 1 ? nextPair : direction === -1 ? prevPair : null;
  const lookaheadIndex = adjacentPair ? nextLinearIndex(book,
    direction === 1 ? adjacentPair.right ?? adjacentPair.left : adjacentPair.left, direction as 1 | -1) : -1;
  const ahead = lookaheadIndex >= 0 ? peek(lookaheadIndex) : null;
  if (ahead && !layers.some((layer) => layer.key === pairLayerKey(ahead))) {
    layers.push({ key: pairLayerKey(ahead), kind: "pair", spread: ahead, spineIndex: lookaheadIndex, role: "standby" });
  }
  // A16-3: the planned forward front-matter run stays resident, so a fast run of
  // turns moves along prepared screens instead of preparing new documents while
  // the reader is turning. Groups get their own layers; each run of ordinary
  // chapters between groups gets one paged layer that also prepares its next
  // chapters (at most two). Kept layers never reload on landing.
  const run = direction === 1 ? resident?.run : undefined;
  if (run) {
    const ahead = run.units.slice(1).filter((unit) => unit.edge === "start");
    const waiting = run.waitingFor;
    const steps: Array<{ kind: "pair"; spread: SingleLeafSpread; at: number } | { kind: "paged"; at: number }> = ahead.map((unit) =>
      unit.kind === "pair" ? { kind: "pair", spread: peek(unit.spineIndex) as SingleLeafSpread, at: unit.spineIndex }
        : { kind: "paged", at: unit.spineIndex });
    if (waiting !== null && waiting >= 0 && peek(waiting) === null) {
      const lastStep = steps[steps.length - 1];
      const lastChapter = lastStep ? (lastStep.kind === "pair" ? lastStep.spread.right ?? lastStep.spread.left : lastStep.at) : last;
      if (nextLinearIndex(book, lastChapter, 1) === waiting) steps.push({ kind: "paged", at: waiting });
    }
    let segments = 0;
    // When the current main layer is already a paged reader, any immediately
    // consecutive ordinary chapters before the first pair are already owned by
    // that main PagedReaderView's 5-slot cache. Never mount a duplicate standby
    // `paged-run:*` PagedReaderView for them (which would double-load 6 extra
    // iframes on every ordinary chapter turn).
    let seenPairInRun = current !== null;
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (step.kind === "pair") {
        if (!step.spread) break;
        seenPairInRun = true;
        if (!layers.some((layer) => layer.key === pairLayerKey(step.spread))) {
          layers.push({ key: pairLayerKey(step.spread), kind: "pair", spread: step.spread, spineIndex: step.at, role: "standby" });
        }
        continue;
      }
      if (!seenPairInRun) continue;
      let through = step.at;
      while (i + 1 < steps.length && steps[i + 1].kind === "paged" && steps[i + 1].at === nextLinearIndex(book, through, 1) &&
        through !== nextLinearIndex(book, nextLinearIndex(book, step.at, 1), 1)) {
        through = steps[++i].at;
      }
      const existing = layers.find((layer) => layer.kind === "paged" && layer.spineIndex === step.at && layer.edge === "start" &&
        layer.role === "standby");
      if (existing?.kind === "paged") existing.prepareThrough = through;
      else if (segments < RESIDENT_RUN_SEGMENTS) {
        const previous = resident?.previous?.find((layer) => layer.kind === "paged" &&
          layer.spineIndex === step.at && layer.edge === "start" && layer.role === "standby");
        const key = uniquePagedLayerKey(previous?.key ?? `paged-run:${step.at}`, layers);
        layers.push({ key, kind: "paged", spineIndex: step.at, role: "standby", edge: "start", prepareThrough: through });
      } else break;
      segments++;
    }
  }

  let extraClassifyIndices: number[] | undefined;
  if (resident?.overlayPairWindow) {
    const existingPairKeys = new Set(
      layers
        .filter((layer): layer is Extract<PresentationLayer, { kind: "pair" }> => layer.kind === "pair")
        .map((layer) => layer.key),
    );
    const overlayWindow = planOverlayPairWindow({
      book,
      spineIndex,
      current,
      prevPair,
      nextPair,
      prevIndex,
      nextIndex,
      warmDirection: warm,
      peek,
      existingPairKeys,
      previous: resident.previous,
    });
    for (const entry of overlayWindow.extraPairs) {
      const key = pairLayerKey(entry.spread);
      if (!layers.some((layer) => layer.key === key)) {
        layers.push({ key, kind: "pair", spread: entry.spread, spineIndex: entry.spineIndex, role: "standby" });
      }
    }
    if (overlayWindow.extraClassifyIndices.length > 0) {
      extraClassifyIndices = overlayWindow.extraClassifyIndices;
    }
  }

  const mainKey = current ? pairLayerKey(current) : pagedKey;
  return {
    layers,
    mainKey,
    nextKey: nextPair ? pairLayerKey(nextPair) : current && nextIndex >= 0 && parked === nextIndex ? nextPagedKey : null,
    nextIndex,
    prevKey: prevPair ? pairLayerKey(prevPair) : prevPagedKey,
    prevIndex,
    lookaheadIndex,
    exitIndex,
    exitKey: exitLayer?.key ?? null,
    ...(extraClassifyIndices ? { extraClassifyIndices } : {}),
  };
}

const NOOP = () => {};
/** 隐藏层仍需要的查询（不向 App 汇报，只读）。 */
const KEPT_FUNCTIONS = new Set([
  "notesForChapter", "chapterNeighbor", "seamTargetEligible", "chapterFillKind", "resolveChapterFillKind",
  "onChapterLeaves",
]);

/**
 * 预备层的属性：停在 spineIndex，不接输入，不定位锚点，所有回调静默（进度、恢复、
 * 状态、日志、脚注……都只属于当前显示）。成为当前显示时换回 App 的真实属性。
 */
export function standbyReaderProps(props: ReaderViewProps, spineIndex: number, edge: "start" | "end" = "start",
  prepareThrough?: number): ReaderViewProps {
  const out: Record<string, unknown> = { ...props };
  for (const [key, value] of Object.entries(props)) {
    if (typeof value === "function" && !KEPT_FUNCTIONS.has(key)) out[key] = NOOP;
  }
  Object.assign(out, {
    spineIndex,
    navigation: createStandbyNavigationCommand(spineIndex, edge),
    restoreTicket: null,
    inputPaused: true,
    presentationStandby: true,
    standbyPrepareThrough: prepareThrough,
    notes: props.notesForChapter?.(spineIndex) ?? [],
    bookmarkCue: null,
  });
  return out as unknown as ReaderViewProps;
}
