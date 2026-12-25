import { observePagedReaderResize } from "./pagedReaderResize";
import { SeamGestureInput } from "./seamGestureInput";
import { pageAxisSign } from "../render/pagedDirection";
import { surfaceBackground } from "./readerSurfaceBackground";
import {
  LIVE_READER_FRAME_NAMES,
  type LiveReaderFrameName,
  type ReaderFrameName,
} from "./readerFramePresentation";
import { ReaderFrameStage } from "./readerFrameStage";
import { createRef, forwardRef, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Book } from "../core/types";
import { nextLinearIndex, spineItemPath } from "../core/book";
import {
  ChapterPaginator,
  type ChapterState,
  type FootnotePayload,
  type ImageActivationPayload,
  type MediaReadingAnchor,
  type ReaderNoteForPaginator,
  type SelectionContextPayload,
  type WithinChapterNavigationOptions,
  type PreciseNavigationRequest,
  type PreciseNavigationStatus,
  type ReadingAnchor,
  type ReaderPositionSnapshot,
  type RestoreReportTicket,
} from "../render/paginator";
import type { ResourceServer } from "../render/resources";
import { chapterPaginatorDefaults, iframeRectToHost, mapSelectionPayloadToHost } from "./chapterPaginatorConfig";
import { arrowKeyDirection, effectivePageProgression, normalizeTurnAnimation, type ReaderSettings, type TurnAnimation } from "../render/settings";
import { textProjectionVersion, type CompiledTextProjection } from "../render/textProjection/compile";
import {
  DEFAULT_TEXT_PROJECTION_PREFERENCES,
  type TextProjectionPreferences,
} from "../render/textProjection/types";
import {
  DEFAULT_VISUAL_PREFERENCES,
  type ReaderVisualPreferences,
} from "../render/visual/readerVisualPreferences";
import { attachReaderPaint, type ReaderPaintHandle } from "../render/visual/readerVisualPaint";
import {
  classifySettingsChange,
  sameLayoutSettings,
  sameRenderingSettings,
  samePageMargins,
} from "../render/readerTheme";
import {
  buildLayoutIdentityKey,
  classifySettingsUpdate,
} from "../features/reader-chrome/settingsUpdatePolicy";
import { PagedLayoutTransactionCoordinator } from "./pagedLayoutTransaction";
import { createLatestReloadRunner, createSettingsReloadDebouncer } from "./settingsReload";
import { normalizeWheelDeltaY, TurnIntentBuffer, WheelTurnAccumulator, WheelTurnRateLimiter } from "./turnIntent";
import { traceHandoff, type WheelHitSurface } from "./handoffTrace";
import { allowPagedWheelTurn, useWheelTurnRateLimiter } from "./wheelTurnRouting";
import { ReadingWarmupPlan, backgroundPreparation, type WarmupTicket } from "./readerWarmup";
import { ContinuousReaderView } from "./ContinuousReaderView";
import { SingleLeafSpreads, type SingleLeafSpread } from "./singleLeafSpreads";
import { createLeafChapterClassifier } from "./leafChapterCandidates";
import { ImageSpreadReaderView } from "./ImageSpreadReaderView";
import { EdgeTurnZone } from "./EdgeTurnZone";
import { EdgeTurnFeedbackContext, useEdgeTurnFeedbackOwner } from "./edgeTurnFeedback";
import { installPlainTap, type PlainTapInfo, type PlainTapPoint } from "../render/plainTap";
import {
  createReaderTapGeometry,
  edgeFeedbackKeyOf,
  edgeTurnZoneSpecs,
  ReaderTapRoutingContext,
  ReaderTurnOwnerContext,
  routeHostBlankTurn,
  routeReaderTap,
  useReaderTapRouting,
  type ReaderTapRegionSettings,
  type ReaderTapRouting,
} from "./readerTapRouting";
import { DEFAULT_PAGE_GAP_PX, resolveLegacyPagedGeometry } from "../render/pageLayout";
import type { SpreadLeafSlot } from "../render/pagedSpread";
import type { ScrubToken } from "./readerProgressAxis";
import type { ExtendSelectionPageResult } from "../render/crossPageSelection";
import { installPagedSwipe, PAGED_SWIPE_THRESHOLD_PX } from "../render/pagedSwipe";
import { ChapterSeam, LAYER_COMMIT_BUDGET_MS, type ExternalSeam, type SeamMotion } from "./chapterSeam";
import { ChapterFillIndex, chapterFillEntries } from "../render/chapterFill";
import { ChapterPreloadSchedule, NEAR_EDGE_IDLE_DELAY_MS } from "./chapterPreloadSchedule";
import {
  InteractionIdleGate,
  type PreparationContext,
} from "../features/reader-runtime/interactionIdleGate";
import { interactionBusy, onInteractionBusyChange } from "../platform/cloudSyncActivity";
import { useSeamPreparation } from "./useSeamPreparation";
import { planFrontRun } from "./frontRunPlan";
import { canJoinChapters, chapterFillLayoutKey, joinLaneClip, type JoinLeaves } from "./chapterJoin";
import { presentationSeamTrack } from "./presentationSeamTrack";
import { orderPresentationLayers, PAGED_LAYER, planPresentationLayers, standbyReaderProps, type PagedLayerKey, type PresentationLayer, type PresentationPlan } from "./presentationStack";
import {
  adoptNavigationCommand,
  beginNavigationCommand,
  createNavigationCommandTracker,
  isBackwardBoundaryNavigation,
  isBoundaryNavigation,
  navigationFallbackPage,
  navigationFragment,
  navigationPreciseTarget,
  navigationReadingAnchor,
  type AdoptedNavigationCommand,
  type ChapterNavigationCommand,
} from "../features/reader-navigation/navigationCommand";
import {
  animateValue,
  dragScrollLeft,
  prefersReducedMotion,
  slideDurationMs,
  releaseSlidePlan,
  releaseVelocity,
  type SlideFrame,
  type ValueAnimation,
} from "./pagedSlide";
import { uiText, useUiText } from "./localization/UiLanguageProvider";
import { BookmarkRibbonLayer } from "./BookmarkRibbonLayer";
import { pageRibbonLeft, type RibbonBookmark, type RibbonCue, type RibbonMark, type ScreenBookmarks } from "./bookmarkRibbons";
import type { VisibleScreenTarget } from "../features/reader-runtime/visibleSpreadToc";

export interface ReaderHandle {
  /** Carry an ongoing host gesture across prepared-layer promotion. */
  previewSwipe?(dx: number | null): void;
  commitSwipePreview?(dx: number): void;
  nextPage(): void;
  prevPage(): void;
  setPage(i: number): void;
  /** 按比例 (0..1) 滚动或跳转 */
  scrollToRatio?(ratio: number): void;
  /**
   * 统一内容轴章内比例跳转与会话票据。分页视图同步落位，返回是否已落位；
   * 稍后才落位的视图不返回值，改由 onContentFractionSettled 回报。
   */
  seekContentFraction?(
    target: { key: string; spineIndex: number; fraction: number },
    token: ScrubToken,
  ): boolean | void;
  /** 渲染诊断文本（浏览器内调试） */
  diagnose(): string;
  /** 当前阅读锚点（进度持久化与内容进度） */
  getReadingAnchor(): {
    path: string;
    index: number;
    ratio: number;
    charsRead: number;
    totalChars: number;
    mediaUnits: number;
    textOffset: number | null;
    textSnippet: string | null;
    /** B-155：纯图片页跨模式复用图内身份/比例；旧调用方可忽略。 */
    mediaAnchor?: MediaReadingAnchor | null;
  } | null;
  /** 解析书签在当前章布局下的屏号（0基屏号）；无法解析时返回 null */
  resolveBookmarkPage?(bookmark: {
    id?: string;
    anchorTextOffset?: number | null;
    anchorTextSnippet?: string | null;
    mediaAnchor?: MediaReadingAnchor | null;
    page?: number;
  }): number | null;
  /** ER-0145：章内目录锚点的规范文本偏移（与 getReadingAnchor().textOffset 同一口径）；该章未排好为 null。 */
  fragmentTextOffsets?(path: string, fragments: readonly string[]): Array<number | null> | null;
  /** ER-0145：该章 fragment 是否在当前屏（分页）或视口内（滚动）。 */
  fragmentOnCurrentPage?(path: string, fragment: string): boolean;
  getVisibleTargets?(): readonly VisibleScreenTarget[] | null;
  /** A15：当前屏上各页和挂在上面的书签（滚动模式为屏上能看到丝带的书签）。 */
  screenBookmarks?(bookmarks: readonly RibbonBookmark[]): ScreenBookmarks | null;
  /** A15：在当前屏第 lane 页取书签位置（双页补右页用）；该页没有正文时为 null。 */
  captureBookmarkAnchor?(lane: 0 | 1): {
    spineIndex: number;
    page: number;
    anchor: ReadingAnchor;
    text: string | null;
  } | null;
  /**
   * A13：本章已提交的双页几何（一页章并排时第二章按自己的栏步长挪到另一格）。
   * pending = 当前视口还没排完（窗口刚变，等 onLayoutSettled）；null = 已排完但不是双页。
   */
  spreadLeafLayout?(): { columnStep: number } | "pending" | null;
  /** Q5：没有进行中的翻页运动（拖动、松手漂移、按键动画）；后台准备工作据此让路。 */
  pageMotionIdle?(): boolean;
  /** Route a normalized host wheel impulse when no reader surface owns the event. */
  wheelTurn?(direction: 1 | -1): void;
  /** A16 第二阶段：本视图已排好、静止在 edge 那一屏，可以作为章边联动的相邻一侧。 */
  seamReady?(edge: "start" | "end"): boolean;
  /**
   * A16-3：从当前显示的这一章起，沿 direction 已排好、可以一屏接一屏移过去的章（第一项是当前章）。
   * single：该章整章只有一屏（后面还能接下一章）。当前章不在 direction 一侧的入口屏时返回 null。
   */
  trackChain?(direction: 1 | -1): Array<{ spineIndex: number; single: boolean; element: HTMLElement }> | null;
  /** 联动期间显示/收回轨道上借用的缓存章（null 收回）。 */
  revealTrack?(spineIndices: number[] | null): void;
  /** 外层轨道停在本层的某一章：立即把它接为当前章（不重排、不移动）。 */
  landTrack?(spineIndex: number): boolean;
  /** 当前锚点元素的一行文本（书签列表展示用） */
  getAnchorText(): string | null;
  /**
   * 页号与锚点的同一次读数（原生滑动途中取视觉屏）。进度/书签/历史用它，不再
   * 分别取 chapterState 与 getReadingAnchor。null：宿主回退到已发布状态 + 锚点。
   */
  readPositionSnapshot(options?: { withText?: boolean }): ReaderPositionSnapshot | null;
  /** 跳到页内锚点（注释返回链接等） */
  jumpToAnchor(anchor: string): void;
  /** 在已完成布局的当前章节内同步导航；失败不改变位置。 */
  navigateWithinCurrentChapter(options: WithinChapterNavigationOptions): boolean;
  /** 同章精确搜索命中；B-155 可选携带 canonical chapterPath 防止串章。 */
  navigateToSearchTarget(
    request: PreciseNavigationRequest & { chapterPath?: string },
  ): PreciseNavigationStatus;
  /** Exit text search without moving the reader (not needed for non-text hosts). */
  clearSearchHighlight?(): void;
  /** 脚注标记当前矩形（阅读区坐标系），弹层随重排重定位用。 */
  getFootnoteMarkerRect(): {
    left: number;
    top: number;
    right: number;
    bottom: number;
  } | null;
  /** UI 层关闭固定脚注后同步分页器状态 */
  dismissFootnote(): void;
  /** 宿主点按弹注卡片：固定当前预览弹注。 */
  pinFootnote(): void;
  /** 宿主脚注卡片 hover 进入/离开时同步 iframe 内 hover gate。 */
  setFootnoteOverlayHover(over: boolean): void;
  /** 清除正文 iframe 内的原生文本选区。 */
  clearTextSelection(): void;
  /** 分页模式下同章跨页扩选（#33）。 */
  extendSelectionPage?(direction: 1 | -1): ExtendSelectionPageResult;
  /** 拖拽跨页选区水滴手柄更新活动端点（宿主视口坐标，返回映射后的宿主视觉坐标）。 */
  moveCrossPageSelectionHandle?(hostX: number, hostY: number, commit?: boolean): SelectionContextPayload | null;
  /** 滚动模式：正文滚动到本章顶部。 */
  scrollToStart(): void;
  /** 滚动模式：正文滚动到本章末尾。 */
  scrollToEnd(): void;
  /** 滚动模式：章内真实边界判断（虚拟屏号不参与）。 */
  atScrollBoundary(direction: 1 | -1): boolean;
  /** 滚动模式：上下移动约 0.9 屏；返回是否真实移动。 */
  scrollByViewport(direction: 1 | -1): boolean;
  /** 滚动模式：按像素位移滚动正文。 */
  scrollByDelta(deltaY: number): void;
  /**
   * 同步原位提交主题：返回前所有在用正文宿主（分页槽位、连续章节、图组两页、
   * 辅助章）已换色。主题过渡在 ViewTransition 更新回调内调用；同主题不重做。
   */
  applyTheme(theme: ReaderSettings["theme"]): void;
}

/** Boundary feedback belongs to the displayed screen, which may contain two documents. */
export interface BoundarySwipePreview {
  offset: number;
  opacity: number;
  direction: "next" | "prev";
  ready: boolean;
  text: string;
}

export interface ReaderViewProps {
  book: Book;
  server: ResourceServer;
  spineIndex: number;
  /** 跨章／章内定位单一真源（互斥命令对象）。 */
  navigation: ChapterNavigationCommand;
  settings: ReaderSettings;
  /** T-1 text projection snapshot for this chapter window. */
  textProjectionPreferences?: TextProjectionPreferences;
  textProjection?: CompiledTextProjection | null;
  /** FX-1/FX-2 paint preferences; never enters ReaderSettings. */
  visualPreferences?: ReaderVisualPreferences;
  compareOriginal?: boolean;
  /** 用户上传字体的会话内资源（family + blob URL） */
  userFonts: Array<{ family: string; url: string }>;
  /** A13：一页章并排时，另一章（非当前章）的笔记；返回值需稳定。 */
  notesForChapter?(spineIndex: number): ReaderNoteForPaginator[];
  /** 当前章节笔记；更新仅重建 CSS Highlight，不触发章节重载。 */
  notes: ReaderNoteForPaginator[];
  onPageState(s: ChapterState): void;
  /** A preloaded companion can appear or disappear without a page turn. */
  onVisibleTargetsChange?(): void;
  /** Paginator display gate released after final anchor/page positioning. */
  onDisplayReady(ticket: RestoreReportTicket | null): void;
  /** A13 并排叶：本章首次显示之后，每次分页重排（窗口/字号变化）提交完成时回调；不重复 display-ready。 */
  onLayoutSettled?(): void;
  /** 请求切换到相邻章节（next/prev 或空章自动前进） */
  onRequestChapter(index: number, opts?: { atEnd?: boolean }): void;
  /** Turn target for a page-turn input; an image-spread leaf answers for its
   * whole pair so a boundary leaf never starts a chapter exit with no target. */
  chapterNeighbor?(index: number, dir: 1 | -1): number;
  /** A paired host moves both clipped leaves and owns the single boundary hint. */
  onBoundarySwipePreview?(preview: BoundarySwipePreview | null): void;
  /** unresolvedResources: book paths with no usable URL in this chapter, for session-level aggregation. */
  onIssues(issues: string[], unresolvedResources?: readonly string[]): void;
  /** 书内链接跳转（已解析为书内路径，含可选 #anchor） */
  onInternalLink(href: string): void;
  /** 普通书内链接改变位置前通知 UI 记录一次撤销快照。 */
  onBeforeInternalNavigate(href: string): void;
  /** 同章 fragment 已同步完成定位，可再次捕获下一次跳转。 */
  onInternalNavigationSettled(): void;
  /** 连续模式语义锚点失败时结束 loading，但不冒充定位成功。 */
  onNavigationUnresolved?(reported: boolean): void;
  /** 连续宿主发生真实用户位移；程序化定位/重排不触发。 */
  onUserReadingPositionChange?(ticket: RestoreReportTicket | null): void;
  /**
   * 首次恢复结果（活动槽、本次加载一次）：located=false 表示保存的正文目标
   * 未能解析，页面可能停在章首，宿主不能把它当作新位置保存。
   */
  onRestoreResult?(result: {
    chapterPath: string;
    located: boolean;
    ticket: RestoreReportTicket | null;
  }): void;
  /** Immutable identity of this opening restore; forwarded into the paginator load. */
  restoreTicket?: RestoreReportTicket | null;
  /** 外部链接（http/https/mailto/tel）交给系统默认浏览器/应用打开 */
  onExternalLink(url: string): void;
  /** 脚注弹层（文本/HTML/固定状态 + 标记在阅读区坐标系的矩形） */
  onFootnote(payload: FootnotePayload): void;
  /** 桌面端 hover 移出脚注标记时关闭弹层 */
  onFootnoteClose(): void;
  /** iframe 正文有效选区的自定义右键菜单数据（rect 已换算为宿主 viewport）。 */
  onSelectionContextMenu?(payload: SelectionContextPayload | null): void;
  /** 正文图片激活（仅活动章节转发）；由 App 打开独立浮层。 */
  onImageActivation?(image: ImageActivationPayload): void;
  /** 图片浮层打开时暂停正文按键/滚轮/触摸翻页输入。 */
  inputPaused?: boolean;
  /** P1-02：后台 LRU 保活标签挂起态——释放 5× 运动窗口与预热 iframe，屏蔽输入与状态发布。 */
  tabSuspended?: boolean;
  /** A hidden presentation prepares its own edge, not another five-chapter window. */
  presentationStandby?: boolean;
  /**
   * A typography slider is held: each layout change reloads the current
   * chapter at once (one at a time, latest value), neighbors and warm-up wait
   * until the drag ends, and hidden standby layers catch up afterwards.
   */
  livePreview?: boolean;
  /**
   * A16-3：预备层也排好自己这一段后面的章（只向后，最多到这一章、最多两章），供联动轨道
   * 直接移过去；不做全书预热。只对 presentationStandby 生效。
   */
  standbyPrepareThrough?: number;
  /** Presentation host's bounded foreground-adjacent preparation lane. */
  presentationHandoff?: boolean;
  presentationInput?: { direction(direction: 1 | -1): void; defer(direction: 1 | -1): void };
  presentationLayout?: string;
  /** An image spread, not an individual leaf, owns wheel input. */
  imageSpreadWheel?: (direction: 1 | -1, surface: WheelHitSurface) => void;
  /** Shared cadence for all paginated wheel surfaces in one reader. */
  wheelTurnLimiter?: WheelTurnRateLimiter;
  /** A16-3：本视图排好某一普通章后报告它的精确叶数（供外层开书预备计划判断短章段在哪里结束）。 */
  onChapterLeaves?(spineIndex: number, contentLeafCount: number): void;
  /** 手机触摸普通轻点：用于显隐阅读工具；由 App 根协调者决定动作。分页模式下只收到中间区域的轻点。 */
  onPlainTap?: () => void;
  /** 分页模式点击翻页区域：当前设备类别与本机偏好；未提供时保持原默认边缘区。 */
  tapRegions?: ReaderTapRegionSettings;
  /** paginator 对跨章精确目标的最终定位状态。 */
  onPreciseNavigationStatus?(status: {
    requestId: number;
    status: PreciseNavigationStatus;
    exact: boolean;
  }): void;
  /** 连续滚动模式：视口上方约 20% 阅读线观察到的可见章节变化 */
  onVisibleChapterChange?(index: number, anchor: ReadingAnchor | null): void;
  onContentFractionSettled?(
    token: ScrubToken,
    location: { key: string; spineIndex: number; fraction: number; atEnd: boolean },
  ): void;
  onContentFractionCancelled?(token: ScrubToken): void;
  onContentFractionFailed?(token: ScrubToken): void;
  onUserProgressSample?(location: {
    key: string;
    spineIndex: number;
    fraction: number;
    atEnd: boolean;
  }): void;
  /** A15：本书书签；视图自己筛出本章、按已有解析挂丝带。 */
  bookmarks?: readonly RibbonBookmark[];
  /** A15：放入 / 收回 / 跳转提示动画。 */
  bookmarkCue?: (RibbonCue & { at: number }) | null;
  /**
   * A13 一页章并排的叶子：这一章只露出第一页，显示在 side 那一格，整体挪动了 shift 像素；
   * 丝带挂在那一格的外缘。
   */
  leafSlot?: SpreadLeafSlot;
  /** 触摸顶部角落（物理左右）；返回 false 表示这里不是书签区，按普通点击处理。 */
  onBookmarkCornerTap?(side: "left" | "right"): boolean;
  /** 本章排好后的实际翻页方向（竖排按书写方向）；外层的点击翻页区据此映射左右。 */
  onFlowProgression?(progression: "ltr" | "rtl"): void;
  /** A16：相邻章能否用章边联动进入（会显示为 A13 并排组的章节不能，由外层判断）。 */
  seamTargetEligible?(spineIndex: number): boolean;
  /**
   * A16 第二阶段：外层已在本视图排好并显示着这一章时发来的换章请求。值与当前
   * spineIndex 与 navigation.id 一致时只接管显示，不重新导航。
   */
  adoptedNavigation?: AdoptedNavigationCommand | null;
  /** A16 第二阶段：与相邻显示层（A13 并排组/常驻普通视图）之间的章边联动，由外层创建与收尾。 */
  externalSeam?(direction: 1 | -1): ExternalSeam | null;
  /**
   * A13-2：这一章在双页里按普通正文显示（可参与章边拼接），还是独立显示（A13 并排组）；
   * undefined = 尚未分类。resolve 版本供后台测量前补分类（只读 XHTML）。
   */
  chapterFillKind?(spineIndex: number): "ordinary" | "isolated" | undefined;
  resolveChapterFillKind?(spineIndex: number, signal: AbortSignal): Promise<"ordinary" | "isolated">;
  /** P0-02：可选的共享交互／动画空闲门控（用于与外层面板预热等后台任务协同让路）。 */
  idleGate?: InteractionIdleGate;
  /** 拖动锐化滑块时保持锐化实时预览。 */
  visualSharpenAdjusting?: boolean;
}

type ReaderFrame = ReaderFrameName;
type LiveReaderFrame = LiveReaderFrameName;

const LIVE_READER_FRAMES = LIVE_READER_FRAME_NAMES;

/** 按阅读顺序列出 linear spine 下标；高性能预备队列只调度正文章。 */
function linearSpineIndices(book: Book): number[] {
  const indices: number[] = [];
  for (let i = 0; i < book.spine.length; i += 1) {
    if (book.spine[i].linear) indices.push(i);
  }
  return indices;
}

interface JoinAttachment {
  slot: PaginatorSlot;
  side: 1 | -1;
  joinPage: number;
  neighborPage: number;
}

interface PaginatorSlot {
  frame: ReaderFrame;
  iframe: HTMLIFrameElement;
  paginator: ChapterPaginator | null;
  path: string | null;
  spineIndex: number | null;
  state: ChapterState;
  ready: boolean;
  generation: number;
  renderSettings: ReaderSettings;
  /** One-shot restore identity for this load; null for normal navigation/preload. */
  restoreTicket: RestoreReportTicket | null;
  /** A13-2：这次加载要求的读者空栏（未带选项时为 undefined）。 */
  fillAsked?: 0 | 1;
}

/** 触屏用松手漂移曲线，鼠标/触控板用桌面缓出（与章内运动同一判断）。 */
function prefersCoarsePointer(): boolean {
  try {
    return window.matchMedia?.("(pointer: coarse)").matches === true;
  } catch {
    return false;
  }
}

function parseViewport(vp: string | undefined): { w: number; h: number } | null {
  if (!vp) return null;
  const m = /^(\d+)\s*[xX,]\s*(\d+)$/.exec(vp.trim());
  if (!m) return null;
  return { w: Number(m[1]), h: Number(m[2]) };
}

/** Paper color behind a transparent body iframe, applied only while filters are active. */
export function readerSurfaceBackground(surface: HTMLElement): string | null {
  return surfaceBackground(surface, ".reader");
}

/** 固定版式页面保持原始版式；强制横排只作用于可重排正文。 */
export function effectiveReaderSettings(settings: ReaderSettings, fixedLayout: boolean): ReaderSettings {
  if (!fixedLayout && settings.gapPx !== 0) return settings;
  return {
    ...settings,
    gapPx: 0,
    forceHorizontal: fixedLayout ? false : settings.forceHorizontal === true,
  };
}

/** 预加载开关只影响调度，不属于活动 paginator 的布局身份。 */
export {
  sameRenderingSettings,
  sameLayoutSettings,
  samePageMargins,
  classifySettingsChange,
  PagedLayoutTransactionCoordinator,
};

let nextPagedGateScope = 0;

const PagedReaderView = forwardRef<ReaderHandle, ReaderViewProps>(function PagedReaderView(
  props,
  ref
) {
  const { book, server, spineIndex, settings } = props;
  const [gateScope] = useState(() => `paged-${++nextPagedGateScope}`);
  const [localIdleGate] = useState<InteractionIdleGate | null>(() => (props.idleGate ? null : new InteractionIdleGate()));
  const idleGate = props.idleGate ?? localIdleGate!;
  const wheelTurnLimiter = useWheelTurnRateLimiter(props);
  const preloadTaskKey = `${gateScope}:preload`;
  const warmupTaskKey = `${gateScope}:warmup`;
  const prewarmTaskKey = `${gateScope}:seam-prewarm`;
  const motionProbeKey = `${gateScope}:paginator-motion`;
  const activityHoldKey = `${gateScope}:interaction-activity`;
  const hiddenHoldKey = `${gateScope}:hidden`;
  const livePreviewHoldKey = `${gateScope}:live-preview`;
  const inputPausedHoldKey = `${gateScope}:input-paused`;
  const transientHoldKey = `${gateScope}:transient`;
  const hostGestureHoldKey = `${gateScope}:host-gesture`;
  const swipePreviewHoldKey = `${gateScope}:swipe-preview`;
  const slideHoldKey = `${gateScope}:slide`;
  const seamHoldKey = `${gateScope}:seam`;
  const joinHoldKey = `${gateScope}:join`;
  const chapterTurnHoldKey = `${gateScope}:chapter-turn`;
  const turnAnimHoldKey = `${gateScope}:turn-anim`;
  const chapterNeighborRef = useRef(props.chapterNeighbor);
  chapterNeighborRef.current = props.chapterNeighbor;
  const neighbor = (index: number, dir: 1 | -1): number =>
    chapterNeighborRef.current?.(index, dir) ?? nextLinearIndex(book, index, dir);
  const primaryIframeRef = useRef<HTMLIFrameElement>(null);
  const secondaryIframeRef = useRef<HTMLIFrameElement>(null);
  const tertiaryIframeRef = useRef<HTMLIFrameElement>(null);
  const quaternaryIframeRef = useRef<HTMLIFrameElement>(null);
  const quinaryIframeRef = useRef<HTMLIFrameElement>(null);
  const warmupIframeRef = useRef<HTMLIFrameElement>(null);
  const readerContainerRef = useRef<HTMLDivElement>(null);
  const swipeHintRef = useRef<HTMLDivElement>(null);
  const swipePreviewRef = useRef<{ frame: number; dx: number | null }>({ frame: 0, dx: null });
  const updateSwipePreviewRef = useRef<(dx: number | null) => void>(() => {});
  const commitSwipePreviewRef = useRef<(dx: number) => void>(() => {});
  const coldSwipeRef = useRef<{ direction: 1 | -1; offset: number; samples: { t: number; x: number }[] } | null>(null);
  const pendingColdCommitRef = useRef<{ offsetPx: number; velocityPxPerMs: number; consumed: boolean } | null>(null);
  const activeIframeRef = useRef<HTMLIFrameElement | null>(null);
  const visualOverlayRef = useRef<HTMLDivElement | null>(null);
  const paintHandlesRef = useRef(new Map<HTMLIFrameElement, ReaderPaintHandle>());
  const cachedSurfaceBgRef = useRef<string | null>(null);
  const visualSharpenAdjustingRef = useRef(props.visualSharpenAdjusting === true);
  visualSharpenAdjustingRef.current = props.visualSharpenAdjusting === true;
  const visualPaintActive = (): boolean => visualPreferencesRef.current.enabled && !compareOriginalRef.current;
  const refreshSurfaceBackgroundCache = (surface: HTMLIFrameElement | null): string | null => {
    const bg = surface ? readerSurfaceBackground(surface) : null;
    if (bg) cachedSurfaceBgRef.current = bg;
    return bg;
  };
  const refreshVisualPaintBackgrounds = useCallback((): void => {
    const activeIframe = activeIframeRef.current;
    const bg = activeIframe ? readerSurfaceBackground(activeIframe) : null;
    if (bg) cachedSurfaceBgRef.current = bg;
    if (!visualPreferencesRef.current.enabled || compareOriginalRef.current) return;
    for (const [iframe, handle] of paintHandlesRef.current.entries()) {
      handle.setSurfaceBackground(iframe === activeIframe ? bg : readerSurfaceBackground(iframe));
    }
  }, []);
  const syncVisualPaintDegraded = useCallback((busy = idleGate.isBusy()): void => {
    const degraded = busy && !visualSharpenAdjustingRef.current;
    for (const handle of paintHandlesRef.current.values()) {
      handle.setInteractiveDegraded(degraded);
    }
  }, [idleGate]);
  const paginatorRef = useRef<ChapterPaginator | null>(null);
  const activeSlotRef = useRef<PaginatorSlot | null>(null);
  const layoutCoordinatorRef = useRef(new PagedLayoutTransactionCoordinator());
  // 高性能模式下活动章加最多四个邻章组成当前章 ±2 五章活缓存。
  // Spare slots are never allowed to emit UI callbacks; their state is only
  // used by the cache scheduler.
  const spareSlotsRef = useRef<PaginatorSlot[]>([]);
  const { t } = useUiText();
  const endText = useMemo(() => ({ title: t("readerMisc.bookEnd"), hint: t("readerMisc.bookEnd.hint") }), [t]);
  const endTextRef = useRef(endText);
  endTextRef.current = endText;
  const sparesStaleFromPreviewRef = useRef(false);
  const [activeFrame, setActiveFrame] = useState<ReaderFrame>("primary");
  const activeFrameRef = useRef<ReaderFrame>("primary");
  /** 换章显示的唯一写入者：帧可见性、aria-hidden、动画阶段同帧落地。 */
  const frameStageRef = useRef<ReaderFrameStage | null>(null);
  const readerFrameElements = (): Map<ReaderFrameName, HTMLIFrameElement | null> => new Map<ReaderFrameName, HTMLIFrameElement | null>([
    ["primary", primaryIframeRef.current],
    ["secondary", secondaryIframeRef.current],
    ["tertiary", tertiaryIframeRef.current],
    ["quaternary", quaternaryIframeRef.current],
    ["quinary", quinaryIframeRef.current],
    ["warmup", warmupIframeRef.current],
  ]);

  // ---- 翻页过渡：滑动（同章跟手 scrollLeft）、淡入（落位轻推）、跨章滑入 ----
  // ---- A15 书签丝带：只读已提交布局，落定后按当前屏重挂 ----
  const [ribbonMarks, setRibbonMarks] = useState<RibbonMark[]>([]);
  const ribbonLayerRef = useRef<HTMLDivElement>(null);
  const ribbonMotionRef = useRef(false);
  const ribbonSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setRibbonMotionDom = (active: boolean): void => {
    ribbonMotionRef.current = active;
    const layer = ribbonLayerRef.current;
    if (!layer) return;
    if (active) layer.setAttribute("data-motion", "true");
    else layer.removeAttribute("data-motion");
  };
  const bookmarksRef = useRef(props.bookmarks);
  bookmarksRef.current = props.bookmarks;
  const leafSlotRef = useRef(props.leafSlot);
  leafSlotRef.current = props.leafSlot;
  useLayoutEffect(() => {
    // The host shift is committed after both leaves have measured, and can
    // change without any further pagination callback from this iframe.
    paginatorRef.current?.setLeafSlot?.(leafSlotRef.current);
  }, [props.leafSlot?.side, props.leafSlot?.shift]);
  const readScreenBookmarks = (bookmarks: readonly RibbonBookmark[]) => {
    const p = paginatorRef.current;
    const slot = activeSlotRef.current;
    if (!p || !slot || slot.state.status !== "ready" || slot.spineIndex === null) return null;
    const placed = p.bookmarkPageFrames?.(leafSlotRef.current);
    if (!placed) return null;
    const page = p.currentPage;
    const spineIndex = slot.spineIndex;
    const own = bookmarks.filter((bookmark) => bookmark.spineIndex === spineIndex);
    const pages = placed.frames.map((frame) => ({
      lane: frame.lane,
      side: frame.side,
      outerX: frame.outerX + slot.iframe.offsetLeft,
      spineIndex,
      ids: own.filter((bookmark) => {
        const placement = p.resolveBookmarkPlacement?.(bookmark);
        return placement?.page === page && placement.lane === frame.lane;
      }).map((bookmark) => bookmark.id),
    }));
    // A13-2：拼接屏上另一半页属于另一章：按它自己的章、屏与书签计算。
    for (const join of joinAttachRef.current) {
      const other = join.slot.paginator;
      const otherIndex = join.slot.spineIndex;
      const lane = join.side === 1 ? 1 : 0;
      if (!other || otherIndex === null || !isJoinHalf(join.slot) || pages.some((item) => item.lane === lane)) continue;
      const frame = other.bookmarkPageFrames?.(leafSlotRef.current)?.frames.find((item) => item.lane === lane);
      if (!frame) continue;
      const otherPage = other.currentPage;
      pages.push({
        lane,
        side: frame.side,
        outerX: frame.outerX + join.slot.iframe.offsetLeft,
        spineIndex: otherIndex,
        ids: bookmarks.filter((bookmark) => {
          if (bookmark.spineIndex !== otherIndex) return false;
          const placement = other.resolveBookmarkPlacement?.(bookmark);
          return placement?.page === otherPage && placement.lane === lane;
        }).map((bookmark) => bookmark.id),
      });
    }
    pages.sort((a, b) => a.lane - b.lane);
    return { page, top: placed.top + slot.iframe.offsetTop, columns: placed.columns, pages };
  };
  const refreshRibbonsRef = useRef<() => void>(() => {});
  refreshRibbonsRef.current = () => {
    if (ribbonSettleTimerRef.current) clearTimeout(ribbonSettleTimerRef.current);
    ribbonSettleTimerRef.current = null;
    // 运动在途时画出来的是半路位置（会在新页某处闪一下）；保持隐藏，等落定的 ready 再画。
    const host = readerContainerRef.current;
    if (paginatorRef.current?.pageMotionIdle === false || liveSeam() || joinMotionRef.current ||
      host?.dataset.turnExit || host?.dataset.turnEnter) {
      markRibbonMotion();
      return;
    }
    if (ribbonMotionRef.current) setRibbonMotionDom(false);
    const bookmarks = bookmarksRef.current;
    if (!host || !bookmarks?.length) {
      setRibbonMarks((marks) => marks.length === 0 ? marks : []);
      return;
    }
    const screen = readScreenBookmarks(bookmarks);
    if (!screen) {
      setRibbonMarks((marks) => marks.length === 0 ? marks : []);
      return;
    }
    const nextMarks: RibbonMark[] = screen.pages.filter((page) => page.ids.length > 0).map((page) => ({
      // 带页号：换页后是新的节点，不沿用上一页丝带的动画状态。
      key: `${page.spineIndex}:${screen.page}:${page.lane}`,
      ids: page.ids,
      x: pageRibbonLeft(page.side, page.outerX),
      y: screen.top,
      kind: "page",
      side: page.side,
    }));
    setRibbonMarks((marks) => {
      if (marks.length === 0 && nextMarks.length === 0) return marks;
      if (
        marks.length === nextMarks.length &&
        marks.every((m, idx) => {
          const n = nextMarks[idx];
          return m.key === n.key && m.x === n.x && m.y === n.y && m.side === n.side &&
            m.ids.length === n.ids.length && m.ids.every((id, j) => id === n.ids[j]);
        })
      ) {
        return marks;
      }
      return nextMarks;
    });
  };
  /** 翻页途中丝带先淡出；没有落到新页（回弹）时稍后按原页恢复。直接写 data-motion，避免首帧触发 React 重渲染。 */
  const markRibbonMotion = (settleMs = 0): void => {
    if (!ribbonMotionRef.current) {
      setRibbonMotionDom(true);
    }
    if (ribbonSettleTimerRef.current) clearTimeout(ribbonSettleTimerRef.current);
    ribbonSettleTimerRef.current = settleMs > 0 ? setTimeout(() => refreshRibbonsRef.current(), settleMs) : null;
  };
  useEffect(() => {
    refreshRibbonsRef.current();
  }, [props.bookmarks, props.leafSlot?.side, props.leafSlot?.shift]);
  useEffect(() => () => {
    if (ribbonSettleTimerRef.current) clearTimeout(ribbonSettleTimerRef.current);
  }, []);
  const turnAnimTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 同章连续翻页先 finish；新章节导航取消旧动画，不能提交到复用后的文档。 */
  const slideAnimRef = useRef<ValueAnimation | null>(null);
  /** 同章拖动中的视觉位置；松手后由翻页接续或下一微任务回弹。frame.page 是拖动目标屏。 */
  const slideDragRef = useRef<{ dir: 1 | -1; frame: SlideFrame & { page: number }; scrollLeft: number; samples: Array<{ t: number; x: number }> } | null>(null);
  /** A new committed navigation invalidates waits, including reentry into the same chapter. */
  const chapterNavigationRef = useRef(0);
  /** Entry belongs to one target and one navigation, not to whichever chapter becomes ready first. */
  const chapterEnterRef = useRef<{
    direction: 1 | -1; spineIndex: number; book: Book; explicitEpoch: number; navigation: number | null;
  } | null>(null);
  const chapterTurnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chapterTurnPhaseRef = useRef(0);

  useEffect(() => {
    return () => {
      if (turnAnimTimerRef.current) clearTimeout(turnAnimTimerRef.current);
      if (chapterTurnTimerRef.current) clearTimeout(chapterTurnTimerRef.current);
      slideAnimRef.current?.cancel();
      slideAnimRef.current = null;
      idleGate.endHold(turnAnimHoldKey, { cooldown: false });
      idleGate.endHold(chapterTurnHoldKey, { cooldown: false });
      idleGate.endHold(slideHoldKey, { cooldown: false });
    };
  }, [idleGate, turnAnimHoldKey, chapterTurnHoldKey, slideHoldKey]);

  // 首帧前建立显示状态：活动帧可见、其余帧隐藏且不进无障碍树；之后由 stage 独占。
  useLayoutEffect(() => {
    const stage = new ReaderFrameStage({
      container: () => readerContainerRef.current,
      frames: readerFrameElements,
    });
    frameStageRef.current = stage;
    stage.sync();
    return () => {
      stage.dispose();
      if (frameStageRef.current === stage) frameStageRef.current = null;
    };
    // 帧引用是稳定的 ref 对象；stage 只在挂载时创建一次。
  }, []);

  const resolvedTurnAnimation = (): TurnAnimation => {
    const value = normalizeTurnAnimation(settings.turnAnimation);
    return value !== "none" && prefersReducedMotion() ? "none" : value;
  };
  /** 同章运动会话负责的档位：滑动与覆盖。 */
  const isMotionTurn = (): boolean => {
    const mode = resolvedTurnAnimation();
    return mode === "slide" || mode === "cover";
  };
  /**
   * “滑动”翻页时同章触摸翻页交给分页器：可中断的合成层运动（不支持时退回原生
   * 滚动 + 吸附），见 ChapterPaginator.setNativeSnapPaging。
   */
  const nativeSnapWantedRef = useRef(false);
  const coverMotionWantedRef = useRef(false);
  /** 运动层接手的本次拖动；松手由翻页接续或下一微任务回到起点屏。 */
  const motionDragRef = useRef<{ ticket: number; samples: Array<{ t: number; x: number }> } | null>(null);
  /** 每个独立翻页操作一个单调 ID（同一操作派生的回调共用）。 */
  const motionInputIdRef = useRef(0);
  /**
   * A16 章边联动（仅高性能预读）：借用的相邻缓存槽、本次拖动，以及落定后到升格前
   * 收到的一次同向翻页（升格后在新章里执行）。landed 后等 spineIndex effect 升格接管。
   */
  const seamRef = useRef<{
    seam: ChapterSeam;
    /** 借用的缓存槽（落定后为落定的那一章）；外层显示层之间的联动为 null（external 负责显示与收尾）。 */
    slot: PaginatorSlot | null;
    /** 轨道上按阅读顺序的各章（含当前章）；外层联动为空。 */
    track: PaginatorSlot[];
    /** 当前章在 track 里的位置。 */
    origin: number;
    external: ExternalSeam | null;
    targetIndex: number;
    landed: boolean;
    landedWatchdog: ReturnType<typeof setTimeout> | null;
    drag: { ticket: number; samples: Array<{ t: number; x: number }> } | null;
    pending: 1 | -1 | null;
  } | null>(null);
  /** 临边空闲时提前栅格化在视口外侧的单个紧邻缓存槽（避免章边首帧 visibility 翻转引发 GPU 卡顿）。 */
  const seamPrewarmSlotRef = useRef<PaginatorSlot | null>(null);
  /** A16-3：外层轨道借用、需要收回的缓存章。 */
  const trackRevealRef = useRef<PaginatorSlot[]>([]);
  /** 升格后补执行的那一次同向翻页；只属于升格时的槽与导航，定位/退出即作废。 */
  const seamReplayRef = useRef<{ timer: ReturnType<typeof setTimeout>; slot: PaginatorSlot; navigation: number } | null>(null);
  // ---- A13-2 章边拼接屏 ----
  const onChapterLeavesRef = useRef(props.onChapterLeaves);
  onChapterLeavesRef.current = props.onChapterLeaves;
  const chapterFillKindRef = useRef(props.chapterFillKind);
  chapterFillKindRef.current = props.chapterFillKind;
  const resolveChapterFillKindRef = useRef(props.resolveChapterFillKind);
  resolveChapterFillKindRef.current = props.resolveChapterFillKind;
  /** 本书本版式的精确叶数索引；版式身份一变就换新（见 chapterFillLayoutKey）。 */
  const fillRef = useRef<{ book: Book; index: ChapterFillIndex } | null>(null);
  /** 缓存 fillIndex 布局键，避免章边热路径重复执行 JSON.stringify(settings)。 */
  const fillKeyCacheRef = useRef<{
    width: number;
    height: number;
    settings: ReaderSettings;
    projection: string | null;
    key: string;
  } | null>(null);
  /** 本版式下测不出叶数的章（字体/图片未定型、加载失败），同一版式里不反复重测。 */
  const fillTriedRef = useRef(new Set<number>());
  /** 挂在拼接屏两侧的另一章；当前章停在 joinPage 时它恰好在原位（停在 neighborPage）。 */
  const joinAttachRef = useRef<JoinAttachment[]>([]);
  /** 穿过拼接屏的那一次滑动：另一章接过运动，当前章作为它的伴随元素一起移动。 */
  const joinMotionRef = useRef<{
    owner: PaginatorSlot;
    follower: PaginatorSlot;
    direction: 1 | -1;
    homePage: number;
    targetIndex: number;
    drag: { ticket: number; samples: Array<{ t: number; x: number }> } | null;
    landed: boolean;
    landedWatchdog: ReturnType<typeof setTimeout> | null;
    pending: 1 | -1 | null;
  } | null>(null);
  /** 穿越落定在另一章：升格时保留它当前这一屏（不回到章首/章末）。 */
  const joinLandingRef = useRef<PaginatorSlot | null>(null);
  /** 最近一次打开脚注/选字菜单的槽（拼接屏另一半页也可以）；脚注卡片的固定/关闭交回给它。 */
  const uiOwnerRef = useRef<PaginatorSlot | null>(null);
  /** 这一次触摸手势从哪个槽开始：手势途中拼接屏变成运动，也由同一个槽把它收尾。 */
  const swipeSlotRef = useRef<PaginatorSlot | null>(null);
  const notesForChapterRef = useRef(props.notesForChapter);
  notesForChapterRef.current = props.notesForChapter;
  nativeSnapWantedRef.current = resolvedTurnAnimation() === "slide";
  coverMotionWantedRef.current = resolvedTurnAnimation() === "cover";

  /** 淡入模式的落位动画；滑动模式由 startSlideTurn / 跨章滑入自行绘制。 */
  const triggerTurnAnimation = (dir: 1 | -1) => {
    const mode = resolvedTurnAnimation();
    // 覆盖模式在驱动不可用/章边时退化为淡入，不静默变成瞬翻。
    if (mode !== "fade" && mode !== "cover") {
      if (turnAnimTimerRef.current) {
        clearTimeout(turnAnimTimerRef.current);
        turnAnimTimerRef.current = null;
      }
      idleGate.endHold(turnAnimHoldKey, { cooldown: false });
      frameStageRef.current?.setTurnAnim(null);
      return;
    }
    if (turnAnimTimerRef.current) clearTimeout(turnAnimTimerRef.current);
    idleGate.beginHold(turnAnimHoldKey);
    frameStageRef.current?.setTurnAnim((dir * pageAxisSign(progressionNow())) as 1 | -1);
    turnAnimTimerRef.current = setTimeout(() => {
      turnAnimTimerRef.current = null;
      frameStageRef.current?.setTurnAnim(null);
      idleGate.endHold(turnAnimHoldKey);
    }, 180);
  };

  /**
   * 跨章滑出/滑入用 dataset 同步切换（不经 React 渲染），避免清除滑出态与
   * 加上滑入态之间漏出一帧已就位的新章。
   */
  const setChapterTurnPhase = (phase: "exit" | "enter" | null, dir: 1 | -1 = 1, durationMs = 0): void => {
    const phaseTicket = ++chapterTurnPhaseRef.current;
    if (chapterTurnTimerRef.current) clearTimeout(chapterTurnTimerRef.current);
    chapterTurnTimerRef.current = null;
    if (!readerContainerRef.current) {
      if (phase === null) idleGate.endHold(chapterTurnHoldKey, { cooldown: false });
      return;
    }
    const direction = (dir * pageAxisSign(progressionNow()) === 1 ? 1 : -1) as 1 | -1;
    if (phase !== "exit") {
      readerContainerRef.current.style.removeProperty("--reader-turn-exit-from");
      readerContainerRef.current.style.removeProperty("--reader-turn-exit-to");
      readerContainerRef.current.style.removeProperty("--reader-turn-exit-duration");
      delete readerContainerRef.current.dataset.turnExitFromSwipe;
    }
    frameStageRef.current?.setTurnPhase(phase === null ? { kind: "idle" } : { kind: phase, direction });
    if (phase === null) {
      idleGate.endHold(chapterTurnHoldKey);
      refreshRibbonsRef.current();
      return;
    }
    idleGate.beginHold(chapterTurnHoldKey);
    markRibbonMotion();
    chapterTurnTimerRef.current = setTimeout(() => {
      if (phaseTicket !== chapterTurnPhaseRef.current) return;
      // 滑出兜底：新章失败/取消时不能让正文停在滑出态。
      if (phase === "exit") chapterEnterRef.current = null;
      setChapterTurnPhase(null);
    }, durationMs);
  };

  /** 跨章翻页：滑动/覆盖及冷跨章手势衔接让旧章平滑滑出并登记滑入方向；其他模式保持原落位动画。 */
  const beginChapterTurn = (dir: 1 | -1, targetIndex: number): void => {
    const pendingCold = pendingColdCommitRef.current;
    pendingColdCommitRef.current = null;
    if (pendingCold) pendingCold.consumed = true;
    // 图片双页容器通过 onBoundarySwipePreview 整体托管跨组位移，不在单个叶视图叠加独立滑出。
    if (props.onBoundarySwipePreview) return;
    const anim = resolvedTurnAnimation();
    const useExitTransition = anim === "slide" || anim === "cover" || (pendingCold !== null && anim !== "none");
    if (!useExitTransition) {
      if (pendingCold) applySwipePreview(null);
      triggerTurnAnimation(dir);
      return;
    }
    const main = readerContainerRef.current;
    if (main) {
      if (pendingCold) {
        const direction = (dir * pageAxisSign(progressionNow()) === 1 ? 1 : -1) as 1 | -1;
        const screenSign = direction === 1 ? -1 : 1;
        const startPx = pendingCold.offsetPx * screenSign > 0 ? pendingCold.offsetPx : 0;
        const viewportW = main.clientWidth || 390;
        const baseExitDist = Math.max(Math.round(viewportW * 0.16), 96);
        const targetDist = Math.max(baseExitDist, Math.abs(startPx) + 64);
        const exitToPx = screenSign * targetDist;
        const remainingPx = Math.abs(exitToPx - startPx);
        const forwardSpeed = Math.max(0, pendingCold.velocityPxPerMs * screenSign);
        const durationMs = forwardSpeed > 0.05
          ? Math.max(90, Math.min(180, Math.round(remainingPx / (forwardSpeed * 0.65))))
          : 150;
        main.style.setProperty("--reader-turn-exit-from", `${startPx}px`);
        main.style.setProperty("--reader-turn-exit-to", `${exitToPx}px`);
        main.style.setProperty("--reader-turn-exit-duration", `${durationMs}ms`);
        main.dataset.turnExitFromSwipe = "true";
        // 同帧原子移交：清除跟手样式并立即切入 data-turn-exit（translate 已由 CSS 锁 0 且禁 transition），
        // 彻底避免 applySwipePreview(null) 触发 120ms 向右归零回弹与向左滑出叠加抽搐。
        main.classList.remove("reader-swipe-dragging");
        main.style.removeProperty("--reader-swipe-offset");
        main.style.removeProperty("--reader-swipe-opacity");
        delete main.dataset.swipeDirection;
        delete main.dataset.swipeReady;
        delete main.dataset.swipeFollow;
      } else {
        main.style.removeProperty("--reader-turn-exit-from");
        main.style.removeProperty("--reader-turn-exit-to");
        main.style.removeProperty("--reader-turn-exit-duration");
        delete main.dataset.turnExitFromSwipe;
      }
    }
    chapterEnterRef.current = { direction: dir, spineIndex: targetIndex, book, explicitEpoch: props.navigation.explicitEpoch, navigation: null };
    setChapterTurnPhase("exit", dir, 1500);
  };

  useLayoutEffect(() => {
    const navigation = ++chapterNavigationRef.current;
    turnIntentRef.current.bind(navigation);
    resetAllWheelAccumulators();
    // Stop the old fallback before a reused iframe can show the new document.
    slideAnimRef.current?.cancel();
    slideAnimRef.current = null;
    idleGate.endHold(slideHoldKey, { cooldown: false });
    slideDragRef.current = null;
    motionDragRef.current = null;
    coldSwipeRef.current = null;
    pendingColdCommitRef.current = null;
    updateSwipePreviewRef.current(null);
    const enter = chapterEnterRef.current;
    if (enter && enter.navigation === null && enter.book === book &&
        enter.spineIndex === spineIndex && enter.explicitEpoch === props.navigation.explicitEpoch) {
      enter.navigation = navigation;
    } else {
      chapterEnterRef.current = null;
      setChapterTurnPhase(null);
    }
    return () => { ++chapterNavigationRef.current; };
    // Only a new navigation changes ownership, not rerenders or theme updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, server, spineIndex, props.navigation.id]);

  const redirectEmptyChapterEntry = (targetIndex: number): void => {
    const enter = chapterEnterRef.current;
    if (enter?.navigation === chapterNavigationRef.current) {
      chapterEnterRef.current = { ...enter, spineIndex: targetIndex, navigation: null };
    }
  };

  const bindSlideAnim = (anim: ValueAnimation): void => {
    // animateValue 在 from === to 或 durationMs <= 0 时会同步完成并先回调 done；
    // 只有仍在活跃中的句柄才写回 ref，防止已结束句柄滞留导致 pageMotionIdle 长期为 false。
    slideAnimRef.current = anim.active ? anim : null;
  };

  /**
   * 同章滑动翻页：按计划从真实视觉位置（拖动中则接续手指位置）动画到目标屏，
   * 结束时 setPage(计划目标) 提交。非滑动模式返回 false，调用方直接 setPage。
   */
  const startSlideTurn = (
    p: ChapterPaginator,
    plan: { page: number; from: number; to: number },
    drag: { frame: SlideFrame; scrollLeft: number; samples: Array<{ t: number; x: number }> } | null = null,
  ): boolean => {
    if (resolvedTurnAnimation() !== "slide") return false;
    markRibbonMotion(1200);
    idleGate.beginHold(slideHoldKey);
    const continuing = drag !== null;
    const frame = continuing ? drag.frame : { from: plan.from, to: plan.to };
    const start = continuing ? drag.scrollLeft : plan.from;
    const target = plan.page;
    const done = (): void => {
      slideAnimRef.current = null;
      idleGate.endHold(slideHoldKey);
      if (paginatorRef.current === p) p.setPage(target, { userInitiated: true });
    };
    if (continuing) {
      // 松手续接：起始速度取手指离手速度，避免第一帧跳出一大截。
      const release = releaseSlidePlan(frame.to - start, Math.abs(frame.to - frame.from),
        releaseVelocity(drag.samples, performance.now()));
      bindSlideAnim(animateValue(start, frame.to, release.durationMs,
        (value) => p.previewPagedScroll(value), done, undefined, release.ease));
      return true;
    }
    // 原生滑动途中接手时 from 是半途位置：时长仍按一整屏的比例计算。
    const span = Math.max(Math.abs(frame.to - frame.from), activeSlotRef.current?.iframe.clientWidth ?? 0);
    bindSlideAnim(animateValue(
      start,
      frame.to,
      slideDurationMs(frame.to - start, span),
      (value) => p.previewPagedScroll(value),
      done,
    ));
    return true;
  };

  /** 拖动未达到翻页条件：从手指位置回弹到当前页。 */
  const settleSlideDrag = (drag: { frame: SlideFrame; scrollLeft: number; samples: Array<{ t: number; x: number }> }): void => {
    const p = paginatorRef.current;
    if (!p) return;
    idleGate.beginHold(slideHoldKey);
    const plan = releaseSlidePlan(drag.frame.from - drag.scrollLeft, Math.abs(drag.frame.to - drag.frame.from),
      releaseVelocity(drag.samples, performance.now()));
    bindSlideAnim(animateValue(
      drag.scrollLeft,
      drag.frame.from,
      plan.durationMs,
      (value) => p.previewPagedScroll(value),
      () => {
        slideAnimRef.current = null;
        idleGate.endHold(slideHoldKey);
      },
      undefined,
      plan.ease,
    ));
  };
  const preloadGenerationRef = useRef(0);
  // Keep the scheduler independent from the closure used when the active
  // paginator was created.  Toggling the experimental mode must neither
  // reload the active chapter nor let an old display-ready callback restart
  // a cancelled preload.
  const preloadAllowedRef = useRef(false);
  /** 后台时暂停非必要的全文/邻章预备；前台恢复仍沿用现有 scheduler。 */
  const backgroundPausedRef = useRef(typeof document !== "undefined" && document.visibilityState === "hidden");
  const livePreviewRef = useRef(props.livePreview === true);
  livePreviewRef.current = props.livePreview === true;
  /** Hidden page, or a typography drag: no neighbor preload or warm-up starts. */
  const backgroundHeld = (): boolean =>
    backgroundPausedRef.current ||
    tabSuspendedRef.current ||
    livePreviewRef.current ||
    idleGate.isHeld(hiddenHoldKey) ||
    idleGate.isHeld(livePreviewHoldKey);
  /** 单一命令消费追踪器，支持 StrictMode 双挂载回滚。 */
  const navigationTrackerRef = useRef(createNavigationCommandTracker(props.navigation));
  const spineIndexRef = useRef(spineIndex);
  const autoAdvanceRef = useRef(false);
  const outerScrollWheelRef = useRef(new WheelTurnAccumulator(160));
  const scrollReverseDirRef = useRef<1 | -1 | 0>(0);
  const scrollReverseLockUntilRef = useRef(0);
  const sameDirThrottleUntilRef = useRef(0);
  const chapterTransitionLockedRef = useRef(false);
  const chapterTransitionCooldownUntilRef = useRef(0);
  const [preloadSchedule] = useState(() => new ChapterPreloadSchedule(idleGate, preloadTaskKey));
  /** Pending dispatch queued on DomPreparationLane before an iframe load begins. */
  const preloadDispatchRef = useRef<AbortController | null>(null);
  /** The one in-flight neighbour survives ordinary page turns and is released when the document is hidden. */
  const preloadInFlightSlotRef = useRef<PaginatorSlot | null>(null);
  /** 当前 book/布局代次下近邻完整排版失败的章，避免失败后立即重试同一章。 */
  const failedPreloadsRef = useRef(new Set<string>());
  /** B-153 串行全书预备：一个临时测量槽 + 纯调度 plan。 */
  const warmupPlanRef = useRef<ReadingWarmupPlan | null>(null);
  const warmupGenerationRef = useRef(0);
  const warmupAbortRef = useRef<AbortController | null>(null);
  const warmupRunningRef = useRef(false);
  const warmupTicketRef = useRef<WarmupTicket | null>(null);
  const warmupSlotRef = useRef<PaginatorSlot | null>(null);

  const cancelPreloadDispatch = (): void => {
    const dispatch = preloadDispatchRef.current;
    preloadDispatchRef.current = null;
    dispatch?.abort();
  };
  const clearPreloadTimer = (): void => {
    preloadSchedule.cancel();
    cancelPreloadDispatch();
  };
  const approachingChapterEdge = (): boolean => latestRenderSettingsRef.current.seamlessChapterTurn === true &&
    preloadSchedule.nearBoundary(activeSlotRef.current?.state);

  const resetAllWheelAccumulators = (): void => {
    outerWheelRef.current.reset();
    outerScrollWheelRef.current.reset();
    paginatorRef.current?.resetWheelAccumulator?.();
    for (const join of joinAttachRef.current) {
      join.slot.paginator?.resetWheelAccumulator?.();
    }
  };

  /**
   * 换章滚轮手势保护：
   * 换章中丢弃残余滚轮脉冲；新章节显示就绪后给予 120ms 微冷却以避免惯性连跳，
   * 到期立即放行，不再采用无限后推的滑动静默窗口。
   */
  const isWheelGestureSuppressed = (): boolean => {
    if (!chapterTransitionLockedRef.current) return false;
    const now = Date.now();
    if (now < chapterTransitionCooldownUntilRef.current) {
      resetAllWheelAccumulators();
      return true;
    }
    // 换章冷却已过，解除锁定并允许滚轮交互
    chapterTransitionLockedRef.current = false;
    resetAllWheelAccumulators();
    return false;
  };

  const triggerChapterTransitionWheelLock = (): void => {
    const now = Date.now();
    chapterTransitionLockedRef.current = true;
    // 在新章节真正 display-ready 前锁定持续有效（兜底时间戳）
    chapterTransitionCooldownUntilRef.current = now + 300;
    resetAllWheelAccumulators();
  };

  const armChapterTransitionDisplaySettled = (): void => {
    const now = Date.now();
    // 新章节已完成排版并正式呈现给用户，固定给予 120ms 的微冷却，杜绝无限滑动延期
    chapterTransitionCooldownUntilRef.current = now + 120;
    resetAllWheelAccumulators();
  };
  const lastStateRef = useRef<string>("loading");
  const lastReadyEmptyRef = useRef(false);
  const turnIntentRef = useRef(new TurnIntentBuffer());
  const outerWheelRef = useRef(new WheelTurnAccumulator());
  // ChapterPaginator 的生命周期只随 book/server 创建；这些 ref 保证它
  // 调用到每次 render 的最新回调，不捕获首次 loading 阶段的旧闭包。
  const onInternalLinkRef = useRef(props.onInternalLink);
  const onBeforeInternalNavigateRef = useRef(props.onBeforeInternalNavigate);
  const onInternalNavigationSettledRef = useRef(props.onInternalNavigationSettled);
  const onDisplayReadyRef = useRef(props.onDisplayReady);
  const onLayoutSettledRef = useRef(props.onLayoutSettled);
  const onSelectionContextMenuRef = useRef(props.onSelectionContextMenu);
  const onPageStateRef = useRef(props.onPageState);
  const onVisibleTargetsChangeRef = useRef(props.onVisibleTargetsChange);
  const onIssuesRef = useRef(props.onIssues);
  const onRequestChapterRef = useRef(props.onRequestChapter);
  const onFootnoteRef = useRef(props.onFootnote);
  const onFootnoteCloseRef = useRef(props.onFootnoteClose);
  const onExternalLinkRef = useRef(props.onExternalLink);
  const onPreciseNavigationStatusRef = useRef(props.onPreciseNavigationStatus);
  const onImageActivationRef = useRef(props.onImageActivation);
  const onRestoreResultRef = useRef(props.onRestoreResult);
  const onUserReadingPositionChangeRef = useRef(props.onUserReadingPositionChange);
  // 用户提交只由 ChapterPaginator 的真实落定命令回调驱动；这里不再用
  // touchstart + 时间窗推断，按下、预览、恢复或重排都不会解除失败保护。
  // 图片浮层打开时，分页器对按键/滚轮的回调被短路，触摸翻页也由下面的
  // overlay-active 样式屏蔽；关闭后不需要重新接线。
  const inputPausedRef = useRef(props.inputPaused === true || props.tabSuspended === true);
  const tabSuspendedRef = useRef(props.tabSuspended === true);
  const presentationStandbyRef = useRef(props.presentationStandby === true);
  const presentationHandoffRef = useRef(false);
  const presentationInputRef = useRef(props.presentationInput);
  const imageSpreadWheelRef = useRef(props.imageSpreadWheel);
  const standbyThroughRef = useRef<number | null>(null);

  spineIndexRef.current = spineIndex;
  onInternalLinkRef.current = props.onInternalLink;
  onBeforeInternalNavigateRef.current = props.onBeforeInternalNavigate;
  onInternalNavigationSettledRef.current = props.onInternalNavigationSettled;
  onDisplayReadyRef.current = props.onDisplayReady;
  onLayoutSettledRef.current = props.onLayoutSettled;
  onSelectionContextMenuRef.current = props.onSelectionContextMenu;
  onPageStateRef.current = props.onPageState;
  onVisibleTargetsChangeRef.current = props.onVisibleTargetsChange;
  onIssuesRef.current = props.onIssues;
  onRequestChapterRef.current = props.onRequestChapter;
  onFootnoteRef.current = props.onFootnote;
  onFootnoteCloseRef.current = props.onFootnoteClose;
  onExternalLinkRef.current = props.onExternalLink;
  onPreciseNavigationStatusRef.current = props.onPreciseNavigationStatus;
  onImageActivationRef.current = props.onImageActivation;
  // 书的元数据方向只作排好之前的兜底；竖排正文按书写方向翻页（vertical-rl 从右往左），
  // 元数据没写或写错时两边会相反，拖动就会逆着手指走。手势、按键、动画一律取分页器实际方向。
  const progressionRef = useRef<"ltr" | "rtl">("ltr");
  progressionRef.current = effectivePageProgression(props.book.pageProgression, props.settings, props.book.fixedLayout);
  const progressionNow = (): "ltr" | "rtl" => paginatorRef.current?.pageProgression ?? progressionRef.current;
  onRestoreResultRef.current = props.onRestoreResult;
  onUserReadingPositionChangeRef.current = props.onUserReadingPositionChange;
  tabSuspendedRef.current = props.tabSuspended === true;
  inputPausedRef.current = props.inputPaused === true || props.tabSuspended === true;
  presentationStandbyRef.current = props.presentationStandby === true;
  presentationHandoffRef.current = presentationStandbyRef.current && props.presentationHandoff === true;
  presentationInputRef.current = props.presentationInput;
  imageSpreadWheelRef.current = props.imageSpreadWheel;
  standbyThroughRef.current = props.presentationStandby === true && props.standbyPrepareThrough !== undefined
    ? props.standbyPrepareThrough : null;
  preloadAllowedRef.current =
    settings.preloadNextChapter === true &&
    !book.fixedLayout &&
    settings.readingMode !== "scroll";

  const routeWheelTurn = (direction: 1 | -1, surface: WheelHitSurface = "host"): void => {
    // A leaf can be input-paused while its spread is preparing. The spread
    // distinguishes that state (coalesce a turn) from a real input pause.
    const spreadWheel = imageSpreadWheelRef.current;
    if (spreadWheel) spreadWheel(direction, surface);
    else turnPageRef.current(direction, "wheel", surface);
  };

  const reportInternalNavigationSettled = (): void => {
    wheelTurnLimiter.reset();
    onInternalNavigationSettledRef.current();
  };

  const isActiveSlot = (slot: PaginatorSlot): boolean =>
    activeSlotRef.current === slot && paginatorRef.current === slot.paginator && slot.paginator !== null;
  /**
   * A13-2：静止的拼接屏上露出半页的另一章。它接收自己那半页上的点按、链接、选字、
   * 脚注（按它自己的章身份），但不发布状态、进度或恢复结果。
   */
  const isJoinHalf = (slot: PaginatorSlot): boolean => {
    const p = paginatorRef.current;
    return slot.paginator !== null && !joinMotionRef.current && p?.pageMotionIdle !== false &&
      joinAttachRef.current.some((join) => join.slot === slot && p?.currentPage === join.joinPage);
  };
  /** 接收用户输入的槽：当前章，或静止拼接屏上的另一半页。 */
  const isInputSlot = (slot: PaginatorSlot): boolean => isActiveSlot(slot) || isJoinHalf(slot);
  /** 脚注卡片/选字菜单属于哪个槽：拼接屏另一半页打开的交回给它，否则是当前章。 */
  const uiSlot = (): PaginatorSlot | null => {
    const owner = uiOwnerRef.current;
    return owner && !isActiveSlot(owner) && isJoinHalf(owner) ? owner : null;
  };

  const setActiveFrameVisual = (frame: LiveReaderFrame): void => {
    activeFrameRef.current = frame;
    clearSeamPrewarm({ keepSlotVisible: activeSlotRef.current });
    // Demote cached chapters before revealing/preparing the new active owner.
    for (const slot of spareSlotsRef.current) slot.paginator?.setMotionWindowForeground?.(false);
    activeSlotRef.current?.paginator?.setMotionWindowForeground?.(
      !presentationStandbyRef.current && !tabSuspendedRef.current && document.visibilityState !== "hidden",
    );
    // 可见性、aria-hidden、data-frame-active 与入场阶段一次同步落地：
    // 不能先让新章可见、等 React 下一次提交再翻 aria-hidden（Issue #28）。
    frameStageRef.current?.reveal(frame);
    setActiveFrame(frame);
  };

  const publishActiveDisplayReady = (options?: { seamless?: boolean }): void => {
    const slot = activeSlotRef.current;
    const paginator = paginatorRef.current;
    if (!slot || !paginator || !isActiveSlot(slot) || slot.spineIndex !== spineIndexRef.current) return;
    const state = paginator.getStateSnapshot();
    lastStateRef.current = state.status;
    if (state.status !== "ready") return;
    if (visualPaintActive()) {
      const bg = refreshSurfaceBackgroundCache(slot.iframe);
      paintHandlesRef.current.get(slot.iframe)?.setSurfaceBackground(bg);
    } else if (!cachedSurfaceBgRef.current) {
      refreshSurfaceBackgroundCache(slot.iframe);
    }
    // A16-3：当前章的精确叶数也立即报告（预备层停靠的那一章同样需要）。
    const fill = fillIndex();
    if (fill && harvestFill(fill) && preloadAllowedRef.current && spareSlotsRef.current.some(fillStale)) {
      queueAdjacentPreloads(0);
    }
    syncJoin();
    // B-151：空章是成功加载的一种终态。只有明确还有下一章且已经发起自动
    // 跳转时，旧空章不发布 active ready；末章空章必须解除 loading/turn intent。
    const hasNext = slot.spineIndex !== null && nextLinearIndex(book, slot.spineIndex, 1) >= 0;
    if (state.empty && (hasNext || autoAdvanceRef.current)) return;
    lastReadyEmptyRef.current = state.empty;
    if (options?.seamless || presentationInputRef.current) {
      // 无缝连续换章：新章已在屏幕上同步接管，不再施加 120ms 滚轮黑洞或清空连续滚轮累积。
      chapterTransitionLockedRef.current = false;
      scrollReverseDirRef.current = 0;
      scrollReverseLockUntilRef.current = 0;
    } else {
      armChapterTransitionDisplaySettled();
    }
    const enter = chapterEnterRef.current;
    if (enter !== null && enter.navigation === chapterNavigationRef.current && enter.spineIndex === slot.spineIndex) {
      chapterEnterRef.current = null;
      setChapterTurnPhase("enter", enter.direction, 280);
    }
    onDisplayReadyRef.current(slot.restoreTicket ?? null);
    const navigation = chapterNavigationRef.current;
    const queuedTurn = turnIntentRef.current.markReady(navigation);
    if (!options?.seamless) {
      resetAllWheelAccumulators();
    }
    // 让出当前显示任务；离章边近时，下一章的准备不必等输入停止。
    queueAdjacentPreloads(500);
    scheduleSeamPrewarm();
    // P1-01：消费加载期间排队的最后一次翻页意图，避免快速连续翻章时输入被吞。
    if (queuedTurn !== null && !inputPausedRef.current) {
      queueMicrotask(() => {
        if (chapterNavigationRef.current === navigation && activeSlotRef.current === slot &&
          !inputPausedRef.current && turnIntentRef.current.isReady) {
          turnPageRef.current(queuedTurn, "ui");
        }
      });
    }
  };

  const buildPaginator = (slot: PaginatorSlot, background = false): ChapterPaginator => {
    // Display-ready callbacks can outlive the render that created them.
    slot.renderSettings = latestRenderSettingsRef.current;
    const paginator = new ChapterPaginator({
      ...chapterPaginatorDefaults(book, slot.iframe, server, slot.renderSettings),
      backgroundIdleGate: background ? idleGate : null,
      onState: (state) => {
        slot.state = state;
        if (state.status !== "ready") slot.ready = false;
        // A13-2：接过穿越运动的那一章落定（它不是当前章，状态不对外发布）。
        if (joinMotionRef.current?.owner === slot && state.status === "ready" && !state.transient) {
          settleJoin(state.currentPage);
        }
        if (!isActiveSlot(slot) || slot.spineIndex !== spineIndexRef.current) return;
        lastStateRef.current = state.status;
        if (state.status === "loading" || state.status === "measuring") {
          turnIntentRef.current.markLoading();
          lastReadyEmptyRef.current = false;
        } else if (state.status === "error") {
          turnIntentRef.current.reset();
          lastReadyEmptyRef.current = false;
        } else {
          lastReadyEmptyRef.current = state.empty;
        }
        // 用户位置提交由 paginator 的 setUserCommitHandler 在真实落定后发出；
        // 这里只转发普通状态，绝不再按页号变化+时间窗推断用户输入。
        // transient 是运动途中的页码预览，不是落定：丝带继续隐藏。
        if (state.status === "ready" && !state.transient) {
          idleGate.endHold(transientHoldKey);
          idleGate.syncExternalBusy();
          if (slot.ready && preloadAllowedRef.current && approachingChapterEdge()) {
            queueAdjacentPreloads();
            scheduleSeamPrewarm();
          } else {
            clearSeamPrewarm();
          }
          syncJoin();
          refreshRibbonsRef.current();
        } else {
          if (state.status === "ready" && state.transient) idleGate.beginHold(transientHoldKey);
          else idleGate.endHold(transientHoldKey, { cooldown: false });
          markRibbonMotion();
          // 开始移动：拼接屏另一半页不再接输入。
          for (const join of joinAttachRef.current) setJoinLive(join.slot, false);
        }
        onPageStateRef.current(state);
        if (state.status === "ready") props.onFlowProgression?.(paginator.pageProgression);
        if (state.status !== "ready" || !state.empty || autoAdvanceRef.current) return;
        const next = nextLinearIndex(book, spineIndexRef.current, 1);
        if (next >= 0) {
          autoAdvanceRef.current = true;
          turnIntentRef.current.markLoading();
          redirectEmptyChapterEntry(next);
          onRequestChapterRef.current(next);
        }
      },
      onIssues: (issues, unresolvedResources) => {
        if (isActiveSlot(slot)) onIssuesRef.current(issues, unresolvedResources);
      },
      onNavigate: (href) => {
        if (isInputSlot(slot)) onInternalLinkRef.current(href);
      },
      onBeforeInternalNavigate: (href) => {
        if (isInputSlot(slot)) onBeforeInternalNavigateRef.current(href);
      },
      onInternalNavigationSettled: () => {
        if (isActiveSlot(slot)) reportInternalNavigationSettled();
        else if (isJoinHalf(slot)) wheelTurnLimiter.reset();
      },
      onWheelNavigate: (dir) => {
        if (!isInputSlot(slot)) return;
        traceHandoff?.({ event: "wheel", chapter: spineIndexRef.current, surface: "iframe", direction: dir });
        routeWheelTurn(dir, "iframe");
      },
      onKeyNavigate: (dir, key) => {
        if (!isInputSlot(slot) || inputPausedRef.current) return;
        turnPageRef.current(arrowKeyDirection(dir, key, progressionNow()), "key");
      },
      onFootnote: (payload) => {
        if (!isInputSlot(slot)) return;
        uiOwnerRef.current = slot;
        const main = slot.iframe.parentElement;
        onFootnoteRef.current(main
          ? { ...payload, rect: iframeRectToHost(payload.rect, slot.iframe, main) }
          : payload);
      },
      onFootnoteClose: () => {
        if (isInputSlot(slot)) onFootnoteCloseRef.current();
      },
      onExternalLink: (url) => {
        if (isInputSlot(slot)) onExternalLinkRef.current(url);
      },
      onDisplayReady: () => {
        if (slot.paginator !== paginator) return;
        slot.ready = true;
        slot.state = paginator.getStateSnapshot();
        if (isActiveSlot(slot)) publishActiveDisplayReady();
      },
        onSelectionContextMenu: (payload) => {
          if (!isInputSlot(slot)) return;
          if (payload) uiOwnerRef.current = slot;
          if (!payload) {
            onSelectionContextMenuRef.current?.(null);
            return;
          }
          onSelectionContextMenuRef.current?.(mapSelectionPayloadToHost(payload, slot.iframe));
        },
      onPreciseNavigationStatus: (status) => {
        if (isActiveSlot(slot)) onPreciseNavigationStatusRef.current?.(status);
      },
      onImageActivation: (image) => {
        // 非活动槽（预加载）不得打开浮层；同时避免借用已撤销的 blob URL。拼接屏露出的半页可以。
        if (isInputSlot(slot)) onImageActivationRef.current?.(image);
      },
      externalScroll: undefined,
      pagedSwipe: {
        onNext: () => turnPageRef.current(pageAxisSign(progressionNow()), "ui"),
        onPrev: () => turnPageRef.current((-pageAxisSign(progressionNow())) as 1 | -1, "ui"),
        shouldIgnore: () =>
          !(isInputSlot(slot) || swipeSlotRef.current === slot) ||
          inputPausedRef.current ||
          latestRenderSettingsRef.current.readingMode === "scroll" ||
          slot.state.status !== "ready",
        onPreview: (dx) => {
          if (isInputSlot(slot) || swipeSlotRef.current === slot) updateSwipePreviewRef.current(dx);
        },
        onCommitPreview: (dx) => {
          if (isInputSlot(slot) || swipeSlotRef.current === slot) commitSwipePreviewRef.current(dx);
        },
        // 原生滚动接手前先落定进行中的 JS 翻页动画，吸附点按已提交页计算。
        // 运动层模式下按下不改任何东西：横向意图成立才接手，轻点不撤回旧命令。
        onGestureStart: () => {
          swipeSlotRef.current = isInputSlot(slot) ? slot : null;
          if (!swipeSlotRef.current) return;
          idleGate.noteInput();
          if (!slot.paginator?.pageMotionAvailable) slideAnimRef.current?.finish();
        },
      },
      onPlainTap: (tap) => {
        if (isInputSlot(slot) && !inputPausedRef.current && slot.state.status === "ready") {
          const rect = slot.iframe.getBoundingClientRect();
          plainTapRef.current({ ...tap, clientX: tap.clientX + rect.left, clientY: tap.clientY + rect.top });
        }
      },
      shouldIgnorePlainTap: () => !isInputSlot(slot) || inputPausedRef.current || slot.state.status !== "ready"
    });
    paginator.setEndText(endTextRef.current);
    slot.paginator = paginator;
    if (background && presentationHandoffRef.current) paginator.setBackgroundHandoff?.(true);
    paginator.setLeafSlot?.(leafSlotRef.current);
    paginator.setPlainTapRepeatClaim?.((point) => {
      const rect = slot.iframe.getBoundingClientRect();
      return claimsRepeatTapRef.current({ clientX: point.clientX + rect.left, clientY: point.clientY + rect.top });
    });
    paginator.setMotionWindowForeground?.(false);
    paginator.setTextProjectionPreferences?.(
      props.textProjectionPreferences ?? DEFAULT_TEXT_PROJECTION_PREFERENCES,
      props.textProjection ?? null,
    );
    paginator.setNativeSnapPaging?.(nativeSnapWantedRef.current);
    paginator.setCoverPaging?.(coverMotionWantedRef.current);
    paginator.setLayoutSettledHandler?.(() => {
      // 预载/过期槽的重排不属于当前配对；首次显示仍只走 display-ready。
      if (slot.ready && isActiveSlot(slot) && slot.spineIndex === spineIndexRef.current) onLayoutSettledRef.current?.();
    });
    paginator.setPageMotionChapterHandler?.((direction) => {
      if (isActiveSlot(slot)) turnPageRef.current(direction, "ui");
    });
    paginator.setRestoreResultHandler?.((result) => {
      // 预加载槽不得向活动会话提交恢复结果。
      if (isActiveSlot(slot) && slot.path) {
        onRestoreResultRef.current?.({
          chapterPath: slot.path,
          located: result.located,
          ticket: result.ticket,
        });
      }
    });
    paginator.setUserCommitHandler?.(() => {
      // 只由真实翻页/滑动落定路径回调，恢复/重排/按下不会走到这里。
      if (isActiveSlot(slot)) onUserReadingPositionChangeRef.current?.(slot.restoreTicket ?? null);
    });
    return paginator;
  };

  const disposeSpareSlot = (slot: PaginatorSlot): void => {
    const index = spareSlotsRef.current.indexOf(slot);
    if (index < 0) return;
    if (seamPrewarmSlotRef.current === slot) clearSeamPrewarm();
    if (seamRef.current?.slot === slot) abortSeam();
    if (preloadInFlightSlotRef.current === slot) preloadInFlightSlotRef.current = null;
    spareSlotsRef.current.splice(index, 1);
    const joinMotion = joinMotionRef.current;
    if (joinMotion && (joinMotion.owner === slot || joinMotion.follower === slot)) endJoinMotion();
    dropJoinSlot(slot);
    preloadGenerationRef.current++;
    slot.generation++;
    slot.paginator?.clearSearchHighlight();
    slot.paginator?.dispose();
    slot.paginator = null;
    slot.path = null;
    slot.spineIndex = null;
    slot.ready = false;
  };

  const disposeSpareSlots = (): void => {
    clearSeamPrewarm();
    sparesStaleFromPreviewRef.current = false;
    clearPreloadTimer();
    for (const slot of [...spareSlotsRef.current]) disposeSpareSlot(slot);
  };

  const iframeForFrame = (frame: ReaderFrame): HTMLIFrameElement | null => {
    if (frame === "primary") return primaryIframeRef.current;
    if (frame === "secondary") return secondaryIframeRef.current;
    if (frame === "tertiary") return tertiaryIframeRef.current;
    if (frame === "quaternary") return quaternaryIframeRef.current;
    if (frame === "quinary") return quinaryIframeRef.current;
    return warmupIframeRef.current;
  };

  const liveWindowIndices = (activeIndex: number): number[] => {
    if (server.mediaCacheBudgetExceeded) return [activeIndex];
    return preloadSchedule.indices(book, activeIndex, approachingChapterEdge(), props.seamTargetEligible);
  };

  const scheduleAdjacentPreloads = (): void => {
    const standbyThrough = presentationStandbyRef.current ? standbyThroughRef.current : null;
    if (presentationStandbyRef.current && standbyThrough === null) return;
    if (backgroundHeld()) return;
    // 滚动模式继续使用 ContinuousReaderView，不套五章固定缓存。
    if (latestRenderSettingsRef.current.readingMode === "scroll") {
      disposeSpareSlots();
      resetFullBookWarmup();
      return;
    }
    if (
      !preloadAllowedRef.current ||
      !secondaryIframeRef.current ||
      !tertiaryIframeRef.current ||
      !quaternaryIframeRef.current ||
      !quinaryIframeRef.current
    ) {
      disposeSpareSlots();
      resetFullBookWarmup();
      return;
    }
    if (idleGate.isBusy()) {
      queueAdjacentPreloads(150);
      return;
    }
    const active = activeSlotRef.current;
    if (
      !active?.paginator ||
      active.spineIndex === null ||
      active.spineIndex !== spineIndexRef.current ||
      !active.ready ||
      active.state.status !== "ready" ||
      !sameRenderingSettings(active.renderSettings, latestRenderSettingsRef.current)
    ) {
      return;
    }

    // 由并排组层显示的章不在普通视图里预读（它们有自己的层）。
    const ownWindow = (indices: number[]): number[] => indices.filter((index) =>
      index === active.spineIndex || !props.seamTargetEligible || props.seamTargetEligible(index));
    const wantedIndices = standbyThrough === null ? ownWindow(liveWindowIndices(active.spineIndex)) : (() => {
      // 预备层只排自己这一段后面的章（向后最多两章、不超过 standbyThrough）。
      const out = [active.spineIndex];
      if (server.mediaCacheBudgetExceeded) return out;
      for (let at = nextLinearIndex(book, active.spineIndex, 1); at >= 0 && at <= standbyThrough && out.length < 3;
        at = nextLinearIndex(book, at, 1)) out.push(at);
      return out;
    })();
    const wantedPaths = new Map<number, string>();
    for (const index of wantedIndices) {
      const path = spineItemPath(book, index);
      if (path) wantedPaths.set(index, path);
    }

    // Evict out-of-window, stale and duplicate slots before filling missing neighbors.
    const kept = new Set<number>([active.spineIndex]);
    for (const slot of [...spareSlotsRef.current]) {
      // A moving track owns its visible frames through landing, even if input has reversed.
      if (seamRef.current?.track.includes(slot) || trackRevealRef.current.includes(slot)) {
        if (slot.spineIndex !== null) kept.add(slot.spineIndex);
        continue;
      }
      const duplicate = slot.spineIndex !== null && kept.has(slot.spineIndex);
      if (slot.spineIndex !== null && !duplicate) kept.add(slot.spineIndex);
      if (
        duplicate ||
        slot.spineIndex === null ||
        !wantedPaths.has(slot.spineIndex) ||
        slot.path !== wantedPaths.get(slot.spineIndex) ||
        !sameRenderingSettings(slot.renderSettings, latestRenderSettingsRef.current) ||
        fillStale(slot)
      ) {
        disposeSpareSlot(slot);
      }
    }

    // Direction or frame changes can wake us while a different neighbour is still measuring.
    if (preloadInFlightSlotRef.current || preloadDispatchRef.current) return;
    const usedFrames = new Set<LiveReaderFrame>([
      active.frame as LiveReaderFrame,
      ...spareSlotsRef.current.map((slot) => slot.frame as LiveReaderFrame),
    ]);
    // 一次只启动一个后台完整排版任务；优先补齐近邻。
    for (const index of wantedIndices) {
      if (index === active.spineIndex) continue;
      const path = wantedPaths.get(index);
      if (!path) continue;
      if (failedPreloadsRef.current.has(`${index}:${path}`)) continue;
      const existing = spareSlotsRef.current.find((slot) => slot.spineIndex === index && slot.path === path);
      if (existing?.paginator) {
        // display-ready 才是可提升边界；同一签名下不因回调再次触发而重启。
        if (existing.ready && existing.paginator.isDisplayReady) continue;
        if (existing.state.status === "loading" || existing.state.status === "measuring") return;
        disposeSpareSlot(existing);
        usedFrames.delete(existing.frame as LiveReaderFrame);
      }

      if (spareSlotsRef.current.length >= LIVE_READER_FRAMES.length - 1) break;
      const frame = LIVE_READER_FRAMES.find((candidate) => !usedFrames.has(candidate));
      if (!frame) break;
      const iframe = iframeForFrame(frame);
      if (!iframe) break;
      const controller = new AbortController();
      preloadDispatchRef.current = controller;
      const dispatchGeneration = preloadGenerationRef.current;
      const context: PreparationContext = {
        signal: controller.signal,
        priority: () => (approachingChapterEdge() ? 1 : 2),
      };
      void idleGate.preparationLane.run(context, () => {
        if (preloadDispatchRef.current === controller) preloadDispatchRef.current = null;
        if (
          controller.signal.aborted ||
          dispatchGeneration !== preloadGenerationRef.current ||
          backgroundHeld() ||
          !preloadAllowedRef.current ||
          latestRenderSettingsRef.current.readingMode === "scroll" ||
          preloadInFlightSlotRef.current
        ) {
          return;
        }
        if (idleGate.isBusy()) {
          queueAdjacentPreloads(150);
          return;
        }
        const currentActive = activeSlotRef.current;
        if (
          !currentActive?.paginator ||
          currentActive.spineIndex === null ||
          currentActive.spineIndex !== spineIndexRef.current ||
          !currentActive.ready ||
          currentActive.state.status !== "ready" ||
          !sameRenderingSettings(currentActive.renderSettings, latestRenderSettingsRef.current)
        ) {
          return;
        }
        if (failedPreloadsRef.current.has(`${index}:${path}`)) return;
        const already = spareSlotsRef.current.find((slot) => slot.spineIndex === index && slot.path === path);
        if (already?.paginator) return;
        const liveUsedFrames = new Set<LiveReaderFrame>([
          currentActive.frame as LiveReaderFrame,
          ...spareSlotsRef.current.map((slot) => slot.frame as LiveReaderFrame),
        ]);
        if (liveUsedFrames.has(frame)) return;
        const targetIframe = iframeForFrame(frame);
        if (!targetIframe) return;
        const slot: PaginatorSlot = {
          frame,
          iframe: targetIframe,
          paginator: null,
          path,
          spineIndex: index,
          state: { status: "loading" },
          ready: false,
          generation: ++preloadGenerationRef.current,
          renderSettings: latestRenderSettingsRef.current,
          restoreTicket: null,
        };
        spareSlotsRef.current.push(slot);
        preloadInFlightSlotRef.current = slot;
        const paginator = buildPaginator(slot, true);
        const generation = slot.generation;
        const chapterFill = fillOptionFor(index);
        slot.fillAsked = chapterFill?.leadingBlankColumns;
        // 前向邻章预定位在章首、后向邻章直接预定位在章末，消除向后章边首帧的同步 setPage() 重排。
        const preloadAtEnd = index < currentActive.spineIndex;
        void paginator
          .loadAndWaitForDisplay(path, { resetPage: true, startAtEnd: preloadAtEnd, chapterFill })
          .then((ready) => {
            if (preloadInFlightSlotRef.current === slot) preloadInFlightSlotRef.current = null;
            if (
              !spareSlotsRef.current.includes(slot) ||
              slot.generation !== generation ||
              slot.paginator !== paginator
            ) {
              return;
            }
            slot.state = paginator.getStateSnapshot();
            slot.ready = ready && paginator.isDisplayReady;
            if (!slot.ready) {
              failedPreloadsRef.current.add(`${index}:${path}`);
              disposeSpareSlot(slot);
            } else {
              const latest = latestRenderSettingsRef.current;
              if (slot.renderSettings.theme !== latest.theme && sameLayoutSettings(slot.renderSettings, latest)) {
                if (paginator.updateTheme(latest.theme)) {
                  slot.renderSettings = { ...slot.renderSettings, theme: latest.theme };
                }
              }
              if (visualPaintActive()) {
                paintHandlesRef.current.get(slot.iframe)?.setSurfaceBackground(readerSurfaceBackground(slot.iframe));
              }
              syncJoin();
              if (isJoinHalf(slot)) onVisibleTargetsChangeRef.current?.();
              // 排好就记下精确叶数（预备层也报告，开书预备计划据此判断短章段在哪里结束）。
              const fill = fillIndex();
              if (fill) recordFill(fill, slot);
              scheduleSeamPrewarm();
            }
            queueAdjacentPreloads(150);
          })
          .catch(() => {
            if (preloadInFlightSlotRef.current === slot) preloadInFlightSlotRef.current = null;
            if (!spareSlotsRef.current.includes(slot)) return;
            failedPreloadsRef.current.add(`${index}:${path}`);
            disposeSpareSlot(slot);
            queueAdjacentPreloads(150);
          });
      }).catch(() => {
        if (preloadDispatchRef.current === controller) preloadDispatchRef.current = null;
      });
      return;
    }

    // 五章活缓存已齐；其余章节按空闲串行预备（预备层不做）。
    if (standbyThrough !== null) return;
    scheduleFullBookWarmupDebounced(500);
  };

  function queueAdjacentPreloads(delayMs = 500): void {
    if (backgroundHeld()) { clearPreloadTimer(); return; }
    if (!preloadAllowedRef.current || latestRenderSettingsRef.current.readingMode === "scroll") {
      disposeSpareSlots();
      return;
    }
    preloadSchedule.request(scheduleAdjacentPreloads, delayMs, approachingChapterEdge());
  }

  const disposeWarmupSlot = (): void => {
    const slot = warmupSlotRef.current;
    warmupSlotRef.current = null;
    if (!slot) return;
    slot.paginator?.dispose();
    slot.paginator = null;
    slot.path = null;
    slot.spineIndex = null;
    slot.ready = false;
  };

  const abortWarmupWork = (): void => {
    warmupGenerationRef.current += 1;
    idleGate.cancel(warmupTaskKey);
    const controller = warmupAbortRef.current;
    warmupAbortRef.current = null;
    controller?.abort();
    warmupPlanRef.current?.interrupt();
    warmupTicketRef.current = null;
    warmupRunningRef.current = false;
    disposeWarmupSlot();
  };

  const resetFullBookWarmup = (): void => {
    failedPreloadsRef.current.clear();
    abortWarmupWork();
    if (preloadAllowedRef.current && latestRenderSettingsRef.current.readingMode !== "scroll") {
      const plan = new ReadingWarmupPlan();
      plan.reset(linearSpineIndices(book));
      warmupPlanRef.current = plan;
    } else {
      warmupPlanRef.current = null;
    }
  };

  const ensureWarmupPlan = (): ReadingWarmupPlan => {
    if (!warmupPlanRef.current) {
      const plan = new ReadingWarmupPlan();
      plan.reset(linearSpineIndices(book));
      warmupPlanRef.current = plan;
    }
    return warmupPlanRef.current;
  };

  const isForegroundPending = (): boolean => {
    const active = activeSlotRef.current;
    return (
      lastStateRef.current !== "ready" ||
      !active?.ready ||
      active.state.status !== "ready"
    );
  };

  const missingLiveWarmup = (): boolean => {
    const active = activeSlotRef.current;
    if (!active?.paginator || active.spineIndex === null) return false;
    for (const index of liveWindowIndices(active.spineIndex)) {
      if (index === active.spineIndex) continue;
      const path = spineItemPath(book, index);
      if (!path) continue;

      const slot = spareSlotsRef.current.find(
        (candidate) => candidate.spineIndex === index && candidate.path === path,
      );
      if (
        !slot?.ready ||
        !slot.paginator?.isDisplayReady ||
        slot.state.status !== "ready"
      ) {
        // 同一 layout 代次内已失败的章不再反复重试；由全书记录/跳过。
        return !failedPreloadsRef.current.has(`${index}:${path}`);
      }
    }
    return false;
  };

  const residentChapters = (): Set<number> => {
    const resident = new Set<number>();
    const add = (slot: PaginatorSlot | null): void => {
      if (
        slot &&
        slot.spineIndex !== null &&
        slot.ready &&
        slot.paginator?.isDisplayReady &&
        slot.state.status === "ready" &&
        sameRenderingSettings(slot.renderSettings, latestRenderSettingsRef.current)
      ) {
        resident.add(slot.spineIndex);
      }
    };
    add(activeSlotRef.current);
    for (const slot of spareSlotsRef.current) add(slot);
    return resident;
  };

  const resourceOnlyAdjacentChapters = (activeSpineIndex: number): Set<number> => {
    const set = new Set<number>();
    for (const index of liveWindowIndices(activeSpineIndex)) {
      if (index === activeSpineIndex) continue;
      const path = spineItemPath(book, index);
      if (!path) continue;
      if (backgroundPreparation(server.textFor(path)) === "resource-only") {
        set.add(index);
      }
    }
    return set;
  };

  const scheduleFullBookWarmupDebounced = (delayMs = 500): void => {
    idleGate.cancel(warmupTaskKey);
    if (backgroundHeld()) return;
    if (!preloadAllowedRef.current || latestRenderSettingsRef.current.readingMode === "scroll") {
      resetFullBookWarmup();
      return;
    }
    idleGate.scheduleWhenIdle(warmupTaskKey, runNextFullBookWarmup, {
      delayMs,
      preferIdleCallback: true,
    });
  };

  const runNextFullBookWarmup = (): void => {
    if (backgroundHeld()) return;
    if (!preloadAllowedRef.current || latestRenderSettingsRef.current.readingMode === "scroll") {
      resetFullBookWarmup();
      return;
    }
    if (warmupRunningRef.current) return;
    const active = activeSlotRef.current;
    if (
      !active?.paginator ||
      active.spineIndex === null ||
      !active.ready ||
      active.state.status !== "ready" ||
      !sameRenderingSettings(active.renderSettings, latestRenderSettingsRef.current)
    ) {
      return;
    }
    const userBusy = idleGate.isBusy();
    const foregroundPending = isForegroundPending();
    if (userBusy || foregroundPending) {
      // 输入、动画或前台未稳定时让出空档；稳定后经门控继续，不永久饿死。
      scheduleFullBookWarmupDebounced(500);
      return;
    }
    // 五章近邻活缓存优先；没有齐之前不把临时测量 DOM 当远章准备。
    if (missingLiveWarmup()) {
      scheduleAdjacentPreloads();
      return;
    }
    if (runFillMeasurement()) return;
    const plan = ensureWarmupPlan();
    const resourceOnly = resourceOnlyAdjacentChapters(active.spineIndex);
    const ticket = plan.take(
      active.spineIndex,
      residentChapters(),
      userBusy,
      foregroundPending,
      resourceOnly,
    );
    if (!ticket) {
      // 没有可派发任务（近邻都是活缓存或剩余章已处理/失败）时释放临时测量槽。
      disposeWarmupSlot();
      return;
    }
    const path = spineItemPath(book, ticket.chapter);
    if (!path) {
      plan.finish(ticket, false);
      scheduleFullBookWarmupDebounced(150);
      return;
    }
    if (failedPreloadsRef.current.has(`${ticket.chapter}:${path}`)) {
      // 近邻完整排版已失败：同一 epoch 不把同一章再送进临时槽。
      plan.finish(ticket, false);
      scheduleFullBookWarmupDebounced(150);
      return;
    }
    // 远章没有页数摘要消费者，不再为了写 Map 启动完整排版；只复用既有
    // ResourceServer 文本缓存做轻量资源准备。用户真正打开时仍走真实
    // display gate 和完整测量，摘要 Map/iframe 数量不再作为 ready 证据。
    const prepared = server.textFor(path) !== undefined;
    plan.finish(ticket, prepared);
    if (preloadAllowedRef.current) {
      scheduleFullBookWarmupDebounced(prepared ? 150 : 500);
    } else {
      resetFullBookWarmup();
    }
  };

  /** 输入/显式导航优先：通知空闲门控顺延与让路，并中止未发布的临时测量与在途切片；普通输入不销毁已启动的近邻预载槽。 */
  const pauseBackgroundWarmupForInput = (): void => {
    idleGate.noteInput();
    cancelPreloadDispatch();
    abortWarmupWork();
    if (preloadAllowedRef.current && latestRenderSettingsRef.current.readingMode !== "scroll") {
      queueAdjacentPreloads(500);
    }
  };

  const isStandbyLayer = props.presentationStandby === true;
  const isTabSuspended = props.tabSuspended === true;
  const isOverlayInputPaused = !isStandbyLayer && !isTabSuspended && props.inputPaused === true;
  useEffect(() => {
    idleGate.setHold(inputPausedHoldKey, isOverlayInputPaused);
  }, [idleGate, inputPausedHoldKey, isOverlayInputPaused]);

  useEffect(() => {
    if (!isStandbyLayer && !isTabSuspended) return;
    for (const key of [
      transientHoldKey,
      hostGestureHoldKey,
      swipePreviewHoldKey,
      slideHoldKey,
      seamHoldKey,
      joinHoldKey,
      chapterTurnHoldKey,
      turnAnimHoldKey,
    ]) {
      idleGate.endHold(key, { cooldown: false });
    }
  }, [
    idleGate, isStandbyLayer, isTabSuspended, transientHoldKey, hostGestureHoldKey, swipePreviewHoldKey,
    slideHoldKey, seamHoldKey, joinHoldKey, chapterTurnHoldKey, turnAnimHoldKey,
  ]);

  useEffect(() => {
    idleGate.setBusyProbe(
      motionProbeKey,
      () => !presentationStandbyRef.current && !tabSuspendedRef.current && paginatorRef.current?.pageMotionIdle === false,
    );
    let unsubscribeActivity: (() => void) | null = null;
    if (localIdleGate) {
      idleGate.setHold(activityHoldKey, interactionBusy(), { cooldown: false });
      unsubscribeActivity = onInteractionBusyChange((busy) => {
        idleGate.setHold(activityHoldKey, busy);
      });
    }
    return () => {
      cancelPreloadDispatch();
      idleGate.cancel(preloadTaskKey);
      idleGate.cancel(warmupTaskKey);
      idleGate.cancel(prewarmTaskKey);
      idleGate.setBusyProbe(motionProbeKey, null);
      unsubscribeActivity?.();
      for (const key of [
        activityHoldKey,
        hiddenHoldKey,
        livePreviewHoldKey,
        inputPausedHoldKey,
        transientHoldKey,
        hostGestureHoldKey,
        swipePreviewHoldKey,
        slideHoldKey,
        seamHoldKey,
        joinHoldKey,
        chapterTurnHoldKey,
        turnAnimHoldKey,
      ]) {
        idleGate.endHold(key, { cooldown: false });
      }
    };
  }, [
    idleGate, localIdleGate, preloadTaskKey, warmupTaskKey, prewarmTaskKey, motionProbeKey, activityHoldKey,
    hiddenHoldKey, livePreviewHoldKey, inputPausedHoldKey, transientHoldKey, hostGestureHoldKey,
    swipePreviewHoldKey, slideHoldKey, seamHoldKey, joinHoldKey, chapterTurnHoldKey, turnAnimHoldKey,
  ]);

  useEffect(() => {
    const syncBackgroundPreparation = (): void => {
      if (document.visibilityState === "hidden") {
        clearSeamPrewarm();
        activeSlotRef.current?.paginator?.setMotionWindowForeground?.(false);
        backgroundPausedRef.current = true;
        idleGate.beginHold(hiddenHoldKey);
        clearPreloadTimer();
        const pendingPreload = preloadInFlightSlotRef.current;
        if (pendingPreload) disposeSpareSlot(pendingPreload);
        abortWarmupWork();
        return;
      }
      idleGate.endHold(hiddenHoldKey, { cooldown: false });
      if (!backgroundPausedRef.current) return;
      backgroundPausedRef.current = false;
      if (tabSuspendedRef.current) return;
      activeSlotRef.current?.paginator?.setMotionWindowForeground?.(!presentationStandbyRef.current);
      if (preloadAllowedRef.current) queueAdjacentPreloads(250);
    };
    document.addEventListener("visibilitychange", syncBackgroundPreparation);
    syncBackgroundPreparation();
    return () => document.removeEventListener("visibilitychange", syncBackgroundPreparation);
    // scheduler 是稳定函数声明；preloadAllowedRef 在每次 render 同步。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // P1-02：后台 LRU 保活标签挂起时立即释放 5× 运动窗口纹理与预热 iframe；切回前台后无感恢复。
  useEffect(() => {
    if (isTabSuspended) {
      clearSeamPrewarm();
      activeSlotRef.current?.paginator?.setMotionWindowForeground?.(false);
      updateSwipePreviewRef.current(null);
      cancelSeam();
      clearPreloadTimer();
      abortWarmupWork();
      disposeSpareSlots();
      return;
    }
    if (document.visibilityState === "hidden") return;
    activeSlotRef.current?.paginator?.setMotionWindowForeground?.(!presentationStandbyRef.current);
    if (preloadAllowedRef.current && !presentationStandbyRef.current) {
      queueAdjacentPreloads(250);
    }
    // 仅在标签前后台挂起态切换时触发资源释放与恢复。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTabSuspended]);

  // ---- A16 章边联动：只在高性能预读下、相邻章已在缓存槽排好时使用 ----
  /** 当前章静止在 direction 一侧的章边，且相邻章的缓存槽可以直接拼上来。 */
  /** 当前章静止在 direction 一侧的章边、可以开始联动（来源另行判断）。 */
  const seamEdgeSlot = (direction: 1 | -1): PaginatorSlot | null => {
    const mode = resolvedTurnAnimation();
    if ((mode !== "slide" && mode !== "cover") || inputPausedRef.current) return null;
    const current = activeSlotRef.current;
    const p = current?.paginator;
    if (!current || !p || !isActiveSlot(current) || current.spineIndex === null || !current.ready ||
      current.state.status !== "ready") return null;
    // 竖排步长与方向另算，第二阶段再接。
    if (p.flowsVertically || !p.pageMotionIdle) return null;
    if (direction === 1 ? p.currentPage < p.pageCount - 1 : p.currentPage > 0) return null;
    // 覆盖与章内共用 View Transition 驱动；驱动不可用时章内已退化为淡入，章边不单独做覆盖。
    if (mode === "cover" && !p.pageMotionAvailable) return null;
    return current;
  };

  const seamNeighborSlot = (direction: 1 | -1): PaginatorSlot | null => {
    if (!preloadAllowedRef.current || latestRenderSettingsRef.current.seamlessChapterTurn !== true || props.leafSlot) {
      return null;
    }
    const current = seamEdgeSlot(direction);
    return current ? seamSlotBeside(current, direction) : null;
  };

  /** reference 一侧紧邻的缓存章：已排好、同一版式与方向、可以直接接任。 */
  const seamSlotBeside = (reference: PaginatorSlot, direction: 1 | -1): PaginatorSlot | null => {
    const p = reference.paginator;
    if (!p || reference.spineIndex === null) return null;
    const target = nextLinearIndex(book, reference.spineIndex, direction);
    if (target < 0 || neighbor(reference.spineIndex, direction) !== target) return null;
    if (props.seamTargetEligible && !props.seamTargetEligible(target)) return null;
    const path = spineItemPath(book, target);
    const slot = spareSlotsRef.current.find((candidate) => candidate.spineIndex === target && candidate.path === path);
    const neighborPaginator = slot?.paginator;
    if (!slot || !neighborPaginator || !slot.ready || !neighborPaginator.isDisplayReady ||
      slot.state.status !== "ready" || slot.state.empty || neighborPaginator.flowsVertically) return null;
    const latest = latestRenderSettingsRef.current;
    if (!sameRenderingSettings(slot.renderSettings, latest) || !sameRenderingSettings(reference.renderSettings, latest)) {
      return null;
    }
    // 空栏与现在进入它应有的不一致时不能直接接任（升格会失败），走原换章。
    if (!fillMatches(slot)) return null;
    const width = reference.iframe.clientWidth;
    if (!(width > 0) || slot.iframe.clientWidth !== width || slot.iframe.clientHeight !== reference.iframe.clientHeight) {
      return null;
    }
    return neighborPaginator.pageProgression === p.pageProgression ? slot : null;
  };

  /**
   * A16-3：联动轨道。从相邻章起，只要上一屏是整章唯一的一屏、两章之间是普通章边（后一章没有
   * 读者空栏，不会是拼接屏），就把再下一章也排上；当前章本身只有一屏时，另一侧的邻章也排上，
   * 反向可以直接接住。只用活缓存里已排好的章，不为此加载任何东西。
   */
  const extendSeamChain = (current: PaginatorSlot, from: PaginatorSlot, dir: 1 | -1, limit: number): PaginatorSlot[] => {
    const out: PaginatorSlot[] = [];
    let reference = from;
    while (out.length < limit && reference.paginator?.pageCount === 1) {
      const next = seamSlotBeside(reference, dir);
      // 普通章边：后一章没有读者空栏（有空栏的是拼接屏，走 A13-2 穿越）。
      const later = dir === 1 ? next : reference;
      if (!next || next === current || out.includes(next) || (later?.paginator?.readerLeadingColumns ?? 0) !== 0) break;
      out.push(next);
      reference = next;
    }
    return out;
  };

  const seamTrackSlots = (current: PaginatorSlot, first: PaginatorSlot, direction: 1 | -1): { slots: PaginatorSlot[]; origin: number } => {
    const extend = (from: PaginatorSlot, dir: 1 | -1, limit: number) => extendSeamChain(current, from, dir, limit);
    const ahead = [first, ...extend(first, direction, LIVE_READER_FRAMES.length - 2)];
    const behind = extend(current, (-direction) as 1 | -1, 1).filter((slot) => !ahead.includes(slot));
    const before = direction === 1 ? [...behind].reverse() : [...ahead].reverse();
    const after = direction === 1 ? ahead : behind;
    return { slots: [...before, current, ...after], origin: before.length };
  };

  /** 进行中的联动；外层显示层之间的联动由外层结束，这里只认领还没结束的那一个。 */
  const liveSeam = () => {
    const entry = seamRef.current;
    if (entry?.seam.done) {
      seamRef.current = null;
      idleGate.endHold(seamHoldKey);
    }
    return seamRef.current;
  };

  /** 收回临边预热槽的视口外合成层；交给 startSeam 或升格接管时保留可见，避免 GPU 纹理反复销毁重建。 */
  const clearSeamPrewarm = (opts?: { keepSlotVisible?: PaginatorSlot | null }): void => {
    idleGate.cancel(prewarmTaskKey);
    const prev = seamPrewarmSlotRef.current;
    seamPrewarmSlotRef.current = null;
    const main = readerContainerRef.current;
    if (main) delete main.dataset.seamPrewarm;
    if (!prev) return;
    const iframe = prev.iframe;
    delete iframe.dataset.seamPrewarm;
    iframe.removeAttribute("tabindex");
    if (opts?.keepSlotVisible === prev) return;
    iframe.style.removeProperty("pointer-events");
    iframe.style.removeProperty("transform");
    const keptByActiveOrJoin = prev === activeSlotRef.current ||
      joinAttachRef.current.some((join) => join.slot === prev) ||
      seamRef.current?.track.includes(prev) === true ||
      seamRef.current?.slot === prev;
    if (!keptByActiveOrJoin) {
      iframe.style.setProperty("visibility", "hidden", "important");
      iframe.style.zIndex = "0";
    }
  };

  /**
   * 临边空闲时提前把阅读方向的 1 个已就绪紧邻章停在视口外 1 屏并保持 GPU 栅格化，
   * 彻底消除跨章首帧 `visibility: hidden -> visible` 的 40–150ms 首次绘制与上传卡顿。
   */
  const applySeamPrewarmNow = (): void => {
    const mode = resolvedTurnAnimation();
    if (
      !preloadAllowedRef.current ||
      latestRenderSettingsRef.current.seamlessChapterTurn !== true ||
      props.leafSlot ||
      backgroundHeld() ||
      presentationStandbyRef.current ||
      (mode !== "slide" && mode !== "cover") ||
      liveSeam() ||
      joinMotionRef.current ||
      idleGate.isBusy() ||
      !approachingChapterEdge()
    ) {
      clearSeamPrewarm();
      return;
    }
    const current = activeSlotRef.current;
    const p = current?.paginator;
    if (!current || !p || !isActiveSlot(current) || !current.ready || current.state.status !== "ready" ||
      p.flowsVertically || !p.pageMotionIdle) {
      clearSeamPrewarm();
      return;
    }
    const width = current.iframe.clientWidth;
    if (!(width > 0)) {
      clearSeamPrewarm();
      return;
    }
    const direction = preloadSchedule.direction;
    const candidate = seamSlotBeside(current, direction);
    if (!candidate || !candidate.paginator || joinAttachRef.current.some((join) => join.slot === candidate)) {
      clearSeamPrewarm();
      return;
    }
    const edge = direction === 1 ? 0 : Math.max(0, candidate.paginator.pageCount - 1);
    if (candidate.paginator.currentPage !== edge) {
      candidate.paginator.setPage(edge);
    }
    if (seamPrewarmSlotRef.current && seamPrewarmSlotRef.current !== candidate) {
      clearSeamPrewarm();
    }
    const sign = pageAxisSign(p.pageProgression);
    const offsetPx = sign * direction * width;
    const iframe = candidate.iframe;
    iframe.dataset.seamPrewarm = "true";
    iframe.tabIndex = -1;
    iframe.style.setProperty("transform", `translate3d(${offsetPx}px, 0, 0)`);
    iframe.style.setProperty("visibility", "visible", "important");
    iframe.style.zIndex = "0";
    iframe.style.pointerEvents = "none";
    const main = readerContainerRef.current;
    if (main) main.dataset.seamPrewarm = "true";
    seamPrewarmSlotRef.current = candidate;
  };

  function scheduleSeamPrewarm(): void {
    idleGate.cancel(prewarmTaskKey);
    const mode = resolvedTurnAnimation();
    if (
      !preloadAllowedRef.current ||
      latestRenderSettingsRef.current.seamlessChapterTurn !== true ||
      props.leafSlot ||
      backgroundHeld() ||
      presentationStandbyRef.current ||
      (mode !== "slide" && mode !== "cover") ||
      !approachingChapterEdge()
    ) {
      clearSeamPrewarm();
      return;
    }
    idleGate.scheduleWhenIdle(prewarmTaskKey, applySeamPrewarmNow, { delayMs: NEAR_EDGE_IDLE_DELAY_MS });
  }

  /** 撤掉两侧平移与联动标记；借用的槽若没有升格，退回隐藏。迟到的落定回调随会话一起作废。 */
  const abortSeam = (): void => {
    const entry = seamRef.current;
    if (!entry) return;
    seamRef.current = null;
    if (entry.landedWatchdog) clearTimeout(entry.landedWatchdog);
    if (entry.external || !entry.slot) {
      entry.external?.cancel();
      idleGate.endHold(seamHoldKey);
      syncVisualPaintDegraded();
      return;
    }
    entry.seam.dispose();
    const main = readerContainerRef.current;
    if (main) delete main.dataset.chapterSeam;
    const slots = entry.track.length ? entry.track : [entry.slot];
    for (const slot of slots) {
      delete slot.iframe.dataset.seamMember;
      slot.iframe.style.removeProperty("pointer-events");
      if (slot === activeSlotRef.current) continue;
      slot.iframe.style.setProperty("visibility", "hidden", "important");
      slot.iframe.style.zIndex = "0";
    }
    if (activeSlotRef.current) delete activeSlotRef.current.iframe.dataset.seamMember;
    idleGate.endHold(seamHoldKey);
    syncVisualPaintDegraded();
  };

  /** 外部意图（显式定位、暂停输入、退出）取消联动与待补的那一次翻页。 */
  const cancelSeam = (): void => {
    const replay = seamReplayRef.current;
    seamReplayRef.current = null;
    if (replay) clearTimeout(replay.timer);
    clearSeamPrewarm();
    abortSeam();
    endJoinMotion();
  };

  /**
   * 联动落定。回到当前章：撤掉即可，什么都不提交。停在相邻章：与普通跨章同样的
   * 记账与提交，但没有滑出/滑入（相邻章已在屏上）；spineIndex effect 升格接管。
   */
  const settleSeam = (seam: ChapterSeam, landed: boolean): void => {
    const entry = seamRef.current;
    if (!entry || entry.seam !== seam) return;
    if (!landed) {
      abortSeam();
      // 弹回也是一次落定：重新发布当前状态，后台让路的安静期从真实结束算起；丝带画回来。
      syncJoin();
      const state = paginatorRef.current?.getStateSnapshot();
      if (state?.status === "ready") onPageStateRef.current(state);
      refreshRibbonsRef.current();
      scheduleSeamPrewarm();
      return;
    }
    // 轨道上停在哪一章就请求哪一章；中途经过的章不提交。
    const landedAt = seam.settledScreen;
    const landedSlot = entry.track.length && landedAt !== null ? entry.track[landedAt] : entry.slot;
    const forward = entry.track.length && landedAt !== null ? landedAt > entry.origin : seam.direction === 1;
    if (landedSlot) {
      entry.slot = landedSlot;
      if (landedSlot.spineIndex !== null) entry.targetIndex = landedSlot.spineIndex;
    }
    // 目标与当前章一致时不会触发 spineIndex 切换：立刻恢复，杜绝 landed=true 永久死锁。
    if (entry.targetIndex === spineIndexRef.current) {
      abortSeam();
      syncJoin();
      const state = paginatorRef.current?.getStateSnapshot();
      if (state?.status === "ready") onPageStateRef.current(state);
      refreshRibbonsRef.current();
      return;
    }
    entry.landed = true;
    // 无缝落定不再施加 300ms 滚轮锁、250ms 反向锁或重置 turnIntent：允许滚轮像章内翻页一样连续无感穿越；
    // 同时加 1200ms 兜底看门狗，若宿主未提交切章则自动解绑，彻底根除滚轮/输入永久卡死。
    if (entry.landedWatchdog) clearTimeout(entry.landedWatchdog);
    entry.landedWatchdog = setTimeout(() => {
      if (seamRef.current !== entry || !entry.landed) return;
      abortSeam();
      syncJoin();
      const state = paginatorRef.current?.getStateSnapshot();
      if (state?.status === "ready") onPageStateRef.current(state);
      refreshRibbonsRef.current();
    }, 1200);
    if (forward) onRequestChapterRef.current(entry.targetIndex);
    else onRequestChapterRef.current(entry.targetIndex, { atEnd: true });
  };

  /** 在章边开始一次联动：相邻章先摆到旁边一屏，再在同一任务内显示出来。 */
  const startSeam = (direction: 1 | -1): ChapterSeam | null => {
    if (liveSeam()) return null;
    const slot = seamNeighborSlot(direction);
    if (!slot) {
      // 相邻是另一种显示（A13 并排组）或常驻普通视图：由外层把两层一起移动。
      if (!props.externalSeam || !seamEdgeSlot(direction)) return null;
      clearSeamPrewarm();
      const external = props.externalSeam(direction);
      if (!external) return null;
      seamRef.current = { seam: external.seam, slot: null, track: [], origin: 0, external, targetIndex: external.targetIndex,
        landed: false, landedWatchdog: null, drag: null, pending: null };
      markRibbonMotion(1200);
      return external.seam;
    }
    const current = activeSlotRef.current;
    const p = current?.paginator;
    const neighborPaginator = slot?.paginator;
    if (!slot || !current || !p || !neighborPaginator || slot.spineIndex === null) return null;
    const motion: SeamMotion = resolvedTurnAnimation() === "cover" ? "cover" : "slide";
    // 拼接屏的另一章不跟普通联动走：先撤下（都在视口外），落定后按新位置重挂。
    detachJoin();
    // 保留已预热的相邻槽可见状态直接接力给 ChapterSeam，避免先藏再显把 GPU 纹理打掉。
    clearSeamPrewarm({ keepSlotVisible: slot });
    // 后面的章从第一屏、前面的章从最后一屏拼上来；缓存章停在哪里都先归位（隐藏中，不可见）。
    // 覆盖只有当前章与相邻章两层，不把更远的缓存章排进轨道。
    const track = motion === "cover"
      ? { slots: direction === 1 ? [current, slot] : [slot, current], origin: direction === 1 ? 0 : 1 }
      : seamTrackSlots(current, slot, direction);
    track.slots.forEach((member, index) => {
      if (member === current || !member.paginator) return;
      const edge = index > track.origin ? 0 : Math.max(0, member.paginator.pageCount - 1);
      if (member.paginator.currentPage !== edge) member.paginator.setPage(edge);
    });
    // Begin hold BEFORE creating ChapterSeam so prepareCover() reads the synchronously
    // degraded CSS filter rather than an SVG url("#...") that is about to be emptied.
    idleGate.beginHold(seamHoldKey);
    let seam: ChapterSeam | null = null;
    try {
      seam = new ChapterSeam({
        direction,
        current: current.iframe,
        neighbor: slot.iframe,
        track: track.slots.map((member) => member.iframe),
        width: current.iframe.clientWidth,
        progression: p.pageProgression,
        touch: prefersCoarsePointer(),
        motion,
        surfaceBackground: cachedSurfaceBgRef.current,
        onSettled: (landed) => { if (seam) settleSeam(seam, landed); },
        onFault: (error, targetScreen) => {
          if (seamRef.current?.seam !== seam) return;
          const target = targetScreen === null ? null : track.slots[targetScreen]?.spineIndex;
          traceHandoff?.({ event: "seam-fallback", chapter: spineIndexRef.current, target: target ?? undefined, direction,
            reason: error instanceof Error ? error.message : "animation-fault" });
          cancelSeam();
          if (target != null) onRequestChapterRef.current(target, target < spineIndexRef.current ? { atEnd: true } : undefined);
        },
      });
    } catch (error) {
      idleGate.endHold(seamHoldKey, { cooldown: false });
      return null;
    }
    current.iframe.dataset.seamMember = "true";
    for (const member of track.slots) {
      if (member === current) continue;
      member.iframe.dataset.seamMember = "true";
      member.iframe.style.removeProperty("visibility");
      member.iframe.style.zIndex = "1";
      member.iframe.style.pointerEvents = "none";
    }
    const main = readerContainerRef.current;
    if (main) main.dataset.chapterSeam = direction === 1 ? "next" : "prev";
    seamRef.current = { seam, slot, track: track.slots, origin: track.origin, external: null, targetIndex: slot.spineIndex,
      landed: false, landedWatchdog: null, drag: null, pending: null };
    markRibbonMotion(1200);
    return seam;
  };

  /** 按键/点按/滚轮在章边：联动到相邻章；不满足条件时返回 false，走原换章过渡。 */
  const startSeamTurn = (direction: 1 | -1): boolean => {
    const seam = startSeam(direction);
    if (!seam) return false;
    const external = seamRef.current?.external;
    if ((external ? external.input.turn(direction) : seam.turn(++motionInputIdRef.current, direction)) === "moving") return true;
    // 接到的是别处正在进行的同一次联动：不替它取消，只放手。
    if (seamRef.current?.external && !seamRef.current.external.fresh) {
      seamRef.current = null;
      idleGate.endHold(seamHoldKey, { cooldown: false });
    } else abortSeam();
    return false;
  };

  const cacheDepartingChapter = (slot: PaginatorSlot): void => {
    slot.paginator?.closeForNavigation();
    slot.paginator?.clearSearchHighlight();
    slot.paginator?.setMotionCompanions?.([]);
    slot.paginator?.setBackgroundIdleGate?.(idleGate);
    slot.restoreTicket = null;
    spareSlotsRef.current.push(slot);
  };

  const promotePreparedChapter = (path: string, targetIndex: number, atEnd: boolean, options?: {
    fromTrack?: boolean;
    explicit?: boolean;
  }): boolean => {
    const current = activeSlotRef.current;
    const next = spareSlotsRef.current.find((slot) => slot.path === path && slot.spineIndex === targetIndex);
    // A13-2：穿过拼接屏落定在这一章，它已停在要显示的那一屏。
    const joinLanded = next !== undefined && joinLandingRef.current === next;
    // A16-3：联动轨道落定在这一章（可能隔着一章），它已在屏上的最终位置。
    const trackLanded = next !== undefined && (options?.fromTrack || (seamRef.current?.landed === true && seamRef.current.slot === next));
    if (next && next.paginator && sameLayoutSettings(next.renderSettings, latestRenderSettingsRef.current)) {
      if (next.renderSettings.theme !== latestRenderSettingsRef.current.theme) {
        if (next.paginator.updateTheme(latestRenderSettingsRef.current.theme)) {
          next.renderSettings = { ...next.renderSettings, theme: latestRenderSettingsRef.current.theme };
        }
      }
    }
    if (
      !current ||
      !sameRenderingSettings(current.renderSettings, latestRenderSettingsRef.current) ||
      current.spineIndex === null ||
      current.spineIndex === targetIndex ||
      !next ||
      !sameRenderingSettings(next.renderSettings, latestRenderSettingsRef.current) ||
      !next.paginator ||
      next.paginator.getCurrentPath() !== path ||
      !next.ready ||
      !next.paginator.isDisplayReady ||
      next.state.status !== "ready" ||
      // 空栏与现在进入它应有的不一致：按普通加载重排（穿越或联动轨道落定的那一章已在屏上，绝不回闪冷加载）。
      (!joinLanded && !trackLanded && !fillMatches(next))
    ) {
      return false;
    }
    const state = next.paginator.getStateSnapshot();
    if (state.status !== "ready") return false;
    const seamlessHandoff = joinLanded || trackLanded;
    // Position an explicit jump while the cache is still hidden. A failed
    // modern semantic target starts at page zero, not at a stale saved page.
    if (options?.explicit && !state.empty) {
      const p = next.paginator;
      const cmdAnchor = navigationReadingAnchor(props.navigation);
      const cmdFallback = navigationFallbackPage(props.navigation);
      const cmdFragment = navigationFragment(props.navigation);
      const initialPage = cmdFallback ?? 0;
      const fallbackPage = Number.isSafeInteger(initialPage) && initialPage >= 0 ? initialPage : null;
      const located = (cmdAnchor || fallbackPage !== null) && p.navigateWithinCurrentChapter({
        readingAnchor: cmdAnchor,
        fallbackPage,
      });
      if (!located) p.navigateWithinCurrentChapter({ toStart: true });
      if (cmdFragment) p.jumpToAnchor(cmdFragment);
    }
    next.paginator.setBackgroundIdleGate?.(presentationStandbyRef.current ? idleGate : null);
    joinLandingRef.current = null;
    spareSlotsRef.current = spareSlotsRef.current.filter((slot) => slot !== next);
    cacheDepartingChapter(current);
    activeSlotRef.current = next;
    paginatorRef.current = next.paginator;
    activeIframeRef.current = next.iframe;
    next.paginator.setNotes(props.notes);
    autoAdvanceRef.current = false;
    if (!seamlessHandoff) {
      triggerChapterTransitionWheelLock();
      if (latestRenderSettingsRef.current.readingMode === "scroll") {
        scrollReverseDirRef.current = atEnd ? 1 : -1;
        scrollReverseLockUntilRef.current = Date.now() + 250;
      }
      turnIntentRef.current.reset();
    } else {
      chapterTransitionLockedRef.current = false;
      scrollReverseDirRef.current = 0;
      scrollReverseLockUntilRef.current = 0;
    }
    if (seamlessHandoff || options?.explicit) {
      // Already at the final position, either via a landed track or a cached jump.
    } else if (atEnd) {
      if (latestRenderSettingsRef.current.readingMode === "scroll") {
        next.paginator.scrollToEnd();
      } else {
        next.paginator.setPage(Math.max(0, next.paginator.pageCount - 1));
      }
    } else {
      if (latestRenderSettingsRef.current.readingMode === "scroll") {
        next.paginator.scrollToStart();
      } else {
        next.paginator.setPage(0);
      }
    }
    // 预读章升格：入场阶段先登记，再和帧可见性在同一次同步调用里落地。
    // 否则新章会先以“已可见、动画选择器未匹配”的状态画一帧（Issue #28）。
    const enter = chapterEnterRef.current;
    if (enter !== null && enter.navigation === chapterNavigationRef.current &&
        enter.spineIndex === next.spineIndex && next.state.empty !== true) {
      chapterEnterRef.current = null;
      setChapterTurnPhase("enter", enter.direction, 280);
    }
    setActiveFrameVisual(next.frame as LiveReaderFrame);
    // A16：联动停在这一章时，它已在屏上的最终位置；同一任务内撤掉平移，不闪旧章。
    const seam = seamRef.current;
    const seamPending = seam?.slot === next ? seam.pending : null;
    if (seam?.slot === next) abortSeam();
    // A13-2：穿越收尾（上一章留作伴随元素）或按新的当前章重挂拼接屏；同一任务内，不闪。
    const joinPending = joinMotionRef.current?.owner === next ? joinMotionRef.current.pending : null;
    if (joinMotionRef.current) endJoinMotion();
    else syncJoin();
    if (visualPaintActive()) {
      paintHandlesRef.current.get(next.iframe)?.setSurfaceBackground(refreshSurfaceBackgroundCache(next.iframe));
    }
    const replayDirection = seamPending ?? joinPending;
    if (replayDirection !== null) {
      const navigation = chapterNavigationRef.current;
      const timer = setTimeout(() => {
        const replay = seamReplayRef.current;
        if (replay?.timer !== timer) return;
        seamReplayRef.current = null;
        if (activeSlotRef.current === next && chapterNavigationRef.current === navigation) {
          turnPageRef.current(replayDirection, "ui");
        }
      }, 0);
      seamReplayRef.current = { timer, slot: next, navigation };
    }
    const promotedState = next.paginator.getStateSnapshot();
    if (promotedState.status !== "ready") return false;
    next.state = promotedState;
    lastStateRef.current = promotedState.status;
    lastReadyEmptyRef.current = promotedState.empty;
    onPageStateRef.current(promotedState);
    if (options?.explicit) props.onFlowProgression?.(next.paginator.pageProgression);
    refreshRibbonsRef.current();
    // B-151：空章缓存被提升时也要走同一自动前进规则；末章空章才发布 ready。
    if (promotedState.empty && next.spineIndex !== null) {
      const nextIndex = nextLinearIndex(book, next.spineIndex, 1);
      if (nextIndex >= 0) {
        autoAdvanceRef.current = true;
        turnIntentRef.current.markLoading();
        redirectEmptyChapterEntry(nextIndex);
        onRequestChapterRef.current(nextIndex);
        return true;
      }
    }
    publishActiveDisplayReady({ seamless: seamlessHandoff });
    return true;
  };


  // ---- A13-2 章边拼接屏：精确叶数索引、冻结的读者空栏、拼接显示与穿越 ----
  /** 只在高性能预读 + 连续滑动 + 滑动动画 + 双页分页时启用；其他情况完全按旧显示。 */
  const fillEnabled = (): boolean => {
    const current = latestRenderSettingsRef.current;
    return preloadAllowedRef.current && current.seamlessChapterTurn === true && current.readingMode !== "scroll" &&
      current.columnsPerView === 2 && !book.fixedLayout && !leafSlotRef.current && resolvedTurnAnimation() === "slide";
  };

  const fillIndex = (): ChapterFillIndex | null => {
    if (!fillEnabled()) return null;
    const iframe = activeSlotRef.current?.iframe;
    if (!iframe) return null;
    const width = iframe.clientWidth;
    const height = iframe.clientHeight;
    if (!(width > 0) || !(height > 0)) return null;
    const latest = latestRenderSettingsRef.current;
    const projection = textProjectionVersionRef.current;
    const cachedKey = fillKeyCacheRef.current;
    let key: string;
    if (
      cachedKey &&
      cachedKey.width === width &&
      cachedKey.height === height &&
      cachedKey.settings === latest &&
      cachedKey.projection === projection
    ) {
      key = cachedKey.key;
    } else {
      const { theme: _theme, ...layout } = latest;
      key = chapterFillLayoutKey(width, height, layout, projection);
      fillKeyCacheRef.current = { width, height, settings: latest, projection, key };
    }
    const current = fillRef.current;
    if (current?.book === book && current.index.layoutKey === key) return current.index;
    fillTriedRef.current.clear();
    const index = new ChapterFillIndex(key, chapterFillEntries(book));
    fillRef.current = { book, index };
    return index;
  };

  /** 已排好的槽把精确叶数记进索引；分类未知、未定型或不是带空栏选项加载的都不记。 */
  const recordFill = (index: ChapterFillIndex, slot: PaginatorSlot | null): boolean => {
    const p = slot?.paginator;
    if (!slot || !p || slot.spineIndex === null || !slot.ready || !p.isDisplayReady || !p.chapterFillRequested) return false;
    if (index.has(slot.spineIndex)) return false;
    // 槽已改记新章、分页器仍是旧章内容（导航开始到加载之间）时不能记。
    if (!slot.path || p.getCurrentPath() !== slot.path) return false;
    if (!sameRenderingSettings(slot.renderSettings, latestRenderSettingsRef.current)) return false;
    const kindOf = chapterFillKindRef.current;
    const kind = kindOf ? kindOf(slot.spineIndex) : "ordinary";
    const leaves = kind === undefined ? null : p.contentLeafLayout;
    if (!leaves) return false;
    onChapterLeavesRef.current?.(slot.spineIndex, leaves.contentLeafCount);
    return index.record(index.layoutKey, slot.spineIndex, {
      contentLeafCount: leaves.contentLeafCount,
      joinable: leaves.joinable && kind === "ordinary",
    });
  };

  const harvestFill = (index: ChapterFillIndex): boolean => {
    let measured = recordFill(index, activeSlotRef.current);
    for (const slot of spareSlotsRef.current) {
      if (recordFill(index, slot)) measured = true;
    }
    const kindOf = chapterFillKindRef.current;
    if (kindOf) {
      for (let i = 0; i < book.spine.length; i++) {
        if (book.spine[i].linear && !index.has(i) && kindOf(i) === "isolated") {
          if (index.record(index.layoutKey, i, { contentLeafCount: 0, joinable: false })) measured = true;
        }
      }
    }
    return measured;
  };

  /** 进入这一章时冻结的读者空栏：索引已确定就按它，否则按旧配对（不估算）。不启用时不带选项。 */
  const fillOptionFor = (spineIndex: number): { leadingBlankColumns: 0 | 1 } | undefined => {
    const index = fillIndex();
    if (!index) return undefined;
    harvestFill(index);
    const placement = index.placement(spineIndex);
    return { leadingBlankColumns: placement.known ? placement.leadingBlankColumns : 0 };
  };

  const retainsFill = (p: ChapterPaginator, wanted: 0 | 1): boolean =>
    (p.readerLeadingColumns ?? 0) === wanted && (wanted === 0 || p.chapterFillRequested === true);

  /** 缓存槽的空栏与现在进入它应有的一致（否则不能直接接任，见 fillStale）。 */
  const fillMatches = (slot: PaginatorSlot): boolean => {
    const p = slot.paginator;
    if (!p || slot.spineIndex === null) return false;
    return retainsFill(p, fillOptionFor(slot.spineIndex)?.leadingBlankColumns ?? 0);
  };

  /** 缓存槽需要在隐藏中重排：空栏不对，或启用后还不是带空栏选项排的（测不了叶数）。 */
  const fillStale = (slot: PaginatorSlot): boolean => {
    const p = slot.paginator;
    if (!p || !slot.ready || slot.spineIndex === null) return false;
    const motion = joinMotionRef.current;
    if (motion && (motion.owner === slot || motion.follower === slot)) return false;
    const option = fillOptionFor(slot.spineIndex);
    const wanted = option?.leadingBlankColumns ?? 0;
    // 空栏不符的槽本就不能升格，短章也必须在空闲时补排。已要求过但版式保留不了的空栏不重试。
    if (!retainsFill(p, wanted)) return slot.fillAsked !== wanted;
    if (!option || p.chapterFillRequested) return false;

    // 仅为补测叶数而重排时，保留临边阅读方向上仍可直接升格的紧邻缓存。
    const activeIndex = activeSlotRef.current?.spineIndex;
    return activeIndex == null || !approachingChapterEdge() ||
      slot.spineIndex !== nextLinearIndex(book, activeIndex, preloadSchedule.direction);
  };

  /**
   * 按阅读顺序补测还没有精确叶数的章：一次一章，用临时测量槽，测完即释放。与原后台
   * 准备同一空闲队列，输入/前台未稳定时让路，换版式即作废。返回是否接手了这一轮。
   */
  const runFillMeasurement = (): boolean => {
    const index = fillIndex();
    const iframe = warmupIframeRef.current;
    const activeSpine = activeSlotRef.current?.spineIndex;
    if (!index || !iframe || activeSpine == null || idleGate.isBusy() || isForegroundPending() || server.mediaCacheBudgetExceeded) {
      return false;
    }
    // 图片、字体可能到这一轮才定型。即使已无待测章，也要让新确定的空栏先落到邻章缓存。
    if (harvestFill(index) && spareSlotsRef.current.some(fillStale)) {
      queueAdjacentPreloads(150);
      return true;
    }
    // 已排好的缓存章只差分类时，补分类后直接记它，不再另排一次。
    const kindOf = chapterFillKindRef.current;
    const residentSlot = (chapter: number): PaginatorSlot | null =>
      [activeSlotRef.current, ...spareSlotsRef.current].find((slot) => slot?.spineIndex === chapter) ?? null;
    const resident = residentChapters();
    const tried = fillTriedRef.current;
    const skipUnneeded = (candidate: number): boolean =>
      tried.has(candidate) || (resident.has(candidate) && (!kindOf || kindOf(candidate) !== undefined));
    // 目录深跳到中后部（前缀缺测超过 8 章）时不从第 0 章把整本书用隐藏 iframe 全排一遍，避免持续卡顿。
    if (index.unmeasuredBeforeCount(activeSpine, skipUnneeded) > 8) return false;
    // 只测量前缀及当前位置前方有限窗口（<= active + 4），不无限向后爬整本书。
    const chapter = index.nextUnmeasured((candidate) => candidate > activeSpine + 4 || skipUnneeded(candidate));
    if (chapter === null) return false;
    const path = spineItemPath(book, chapter);
    if (!path) {
      tried.add(chapter);
      return false;
    }
    const generation = warmupGenerationRef.current;
    const controller = new AbortController();
    warmupAbortRef.current?.abort();
    warmupAbortRef.current = controller;
    const unsubscribeYield = idleGate.subscribeYield(() => {
      if (generation !== warmupGenerationRef.current) return;
      warmupGenerationRef.current += 1;
      warmupRunningRef.current = false;
      controller.abort();
      disposeWarmupSlot();
      // 浮层（inputPaused）或动画等非翻页信号打断时重新入队，待 hold 释放后自动重试，不永久饿死。
      if (preloadAllowedRef.current && latestRenderSettingsRef.current.readingMode !== "scroll" && !backgroundHeld()) {
        scheduleFullBookWarmupDebounced(500);
      }
    });
    const superseded = (): boolean =>
      generation !== warmupGenerationRef.current || controller.signal.aborted || idleGate.isBusy();
    warmupRunningRef.current = true;
    void (async () => {
      let measured = false;
      try {
        const kindOf = chapterFillKindRef.current;
        let kind = kindOf ? kindOf(chapter) : "ordinary";
        if (kind === undefined && resolveChapterFillKindRef.current) {
          kind = await resolveChapterFillKindRef.current(chapter, controller.signal);
        }
        if (superseded()) return;
        if (kind === "isolated") {
          measured = index.record(index.layoutKey, chapter, { contentLeafCount: 0, joinable: false });
          return;
        }
        if (kind !== "ordinary") return;
        const cached = residentSlot(chapter);
        if (cached && recordFill(index, cached)) {
          measured = true;
          return;
        }
        // 与原后台准备同一准入：正文源超过预算（或读不到）的大章只备资源、不在后台排版，
        // 本版式里先不测；用户真正打开它时由当前槽收录精确结果。
        let source = server.textFor(path);
        if (source === undefined) source = await server.readTextFor(path, controller.signal).catch(() => undefined);
        if (superseded() || backgroundPreparation(source) !== "live-layout") return;
        let slot: PaginatorSlot | null = null;
        let paginator: ChapterPaginator | null = null;
        let loadPromise: Promise<boolean> | null = null;
        const prepContext: PreparationContext = {
          signal: controller.signal,
          priority: () => 2,
        };
        await idleGate.preparationLane.run(prepContext, () => {
          if (superseded()) return;
          disposeWarmupSlot();
          slot = {
            frame: "warmup",
            iframe,
            paginator: null,
            path,
            spineIndex: chapter,
            state: { status: "loading" },
            ready: false,
            generation: 0,
            renderSettings: latestRenderSettingsRef.current,
            restoreTicket: null,
          };
          warmupSlotRef.current = slot;
          paginator = buildPaginator(slot, true);
          loadPromise = paginator.loadAndWaitForDisplay(path, { resetPage: true, chapterFill: { leadingBlankColumns: 0 } });
        });
        if (!loadPromise || !slot || !paginator || superseded() || warmupSlotRef.current !== slot) return;
        const ready = await loadPromise;
        if (superseded() || warmupSlotRef.current !== slot) return;
        const activePaginator = paginator as ChapterPaginator;
        let leaves = ready && activePaginator.isDisplayReady ? activePaginator.contentLeafLayout : null;
        if (ready && !leaves) {
          // 字体/图片还在定型：稍等一次再读；仍不行就留给之后自然打开时补。
          await new Promise((resolve) => setTimeout(resolve, 600));
          if (superseded() || warmupSlotRef.current !== slot) return;
          leaves = activePaginator.contentLeafLayout;
        }
        if (leaves) {
          measured = index.record(index.layoutKey, chapter, {
            contentLeafCount: leaves.contentLeafCount,
            joinable: leaves.joinable,
          });
        }
      } catch {
        // 分类或加载失败：当作没测到。
      } finally {
        unsubscribeYield();
        if (warmupAbortRef.current === controller) warmupAbortRef.current = null;
        controller.abort();
        if (generation === warmupGenerationRef.current) {
          if (!measured) tried.add(chapter);
          disposeWarmupSlot();
          warmupRunningRef.current = false;
          // 仅当常驻缓存槽确实因新叶数需要重排或缺失时才重跑邻章调度；否则使用温和退避继续空闲测算。
          const needsSlotRefresh = missingLiveWarmup() || spareSlotsRef.current.some((s) => fillStale(s));
          if (needsSlotRefresh) queueAdjacentPreloads(150);
          else scheduleFullBookWarmupDebounced(1000);
        }
      }
    })();
    return true;
  };

  const joinLeaves = (slot: PaginatorSlot): JoinLeaves | null => {
    const p = slot.paginator;
    if (!p || !slot.ready || !p.isDisplayReady || slot.state.status !== "ready" || slot.state.empty ||
      !p.chapterFillRequested || p.flowsVertically) return null;
    const leaves = p.contentLeafLayout;
    return leaves && {
      leading: leaves.leadingBlankColumns,
      contentLeafCount: leaves.contentLeafCount,
      joinable: leaves.joinable,
      pageCount: p.pageCount,
    };
  };

  /** 当前章与 direction 一侧的缓存章能否在章边拼成一屏（按两章实际排出的结果，不按索引推测）。 */
  const joinNeighbor = (direction: 1 | -1): JoinAttachment | null => {
    if (!fillEnabled()) return null;
    const current = activeSlotRef.current;
    const p = current?.paginator;
    if (!current || !p || !isActiveSlot(current) || current.spineIndex === null) return null;
    const target = nextLinearIndex(book, current.spineIndex, direction);
    if (target < 0 || neighbor(current.spineIndex, direction) !== target) return null;
    const kindOf = chapterFillKindRef.current;
    if (kindOf && (kindOf(target) !== "ordinary" || kindOf(current.spineIndex) !== "ordinary")) return null;
    const path = spineItemPath(book, target);
    const slot = spareSlotsRef.current.find((candidate) => candidate.spineIndex === target && candidate.path === path);
    const neighborPaginator = slot?.paginator;
    if (!slot || !neighborPaginator) return null;
    const latest = latestRenderSettingsRef.current;
    if (!sameRenderingSettings(slot.renderSettings, latest) || !sameRenderingSettings(current.renderSettings, latest)) return null;
    if (slot.iframe.clientWidth !== current.iframe.clientWidth || slot.iframe.clientHeight !== current.iframe.clientHeight) return null;
    if (neighborPaginator.pageProgression !== p.pageProgression) return null;
    const mine = joinLeaves(current);
    const theirs = joinLeaves(slot);
    if (!mine || !theirs) return null;
    if (!canJoinChapters(direction === 1 ? mine : theirs, direction === 1 ? theirs : mine)) return null;
    return {
      slot,
      side: direction,
      joinPage: direction === 1 ? mine.pageCount - 1 : 0,
      neighborPage: direction === 1 ? 0 : theirs.pageCount - 1,
    };
  };

  /** 只露出 lane 那一页的半边，叠在上面（下一章露第二页，上一章露第一页）。 */
  const styleJoinHalf = (slot: PaginatorSlot, lane: 0 | 1): void => {
    const iframe = slot.iframe;
    const width = iframe.clientWidth;
    const split = slot.paginator?.spreadLaneSplitX() ?? width / 2;
    iframe.dataset.joinCompanion = "true";
    iframe.style.removeProperty("visibility");
    iframe.style.setProperty("clip-path", joinLaneClip(lane, split, width, slot.paginator?.pageProgression ?? "ltr"));
  };

  /**
   * 静止拼接屏上露出的半页接指针（裁剪外的部分仍落到当前章）；离开拼接屏或开始运动时收回，
   * 并收起它打开的脚注、选字菜单。
   */
  const setJoinLive = (slot: PaginatorSlot, live: boolean): void => {
    const iframe = slot.iframe;
    if (live) {
      iframe.dataset.joinLive = "true";
      return;
    }
    if (!iframe.dataset.joinLive) return;
    delete iframe.dataset.joinLive;
    if (uiOwnerRef.current === slot) {
      uiOwnerRef.current = null;
      onFootnoteCloseRef.current();
      onSelectionContextMenuRef.current?.(null);
    }
    slot.paginator?.closeForNavigation();
    slot.paginator?.clearTextSelection();
  };

  const releaseJoinFrame = (slot: PaginatorSlot): void => {
    const iframe = slot.iframe;
    setJoinLive(slot, false);
    slot.paginator?.setRouteLinksToHost?.(false);
    delete iframe.dataset.joinCompanion;
    delete iframe.dataset.joinOwner;
    iframe.style.removeProperty("clip-path");
    iframe.style.removeProperty("transform");
    if (activeSlotRef.current !== slot) {
      iframe.style.setProperty("visibility", "hidden", "important");
      iframe.style.zIndex = "0";
    }
  };

  const setJoinMarker = (on: boolean): void => {
    const main = readerContainerRef.current;
    if (!main) return;
    if (on) main.dataset.chapterJoin = "true";
    else delete main.dataset.chapterJoin;
  };

  const attachJoinFrame = (join: JoinAttachment, live: boolean, wasAttached: boolean): void => {
    const neighborPaginator = join.slot.paginator;
    if (neighborPaginator && neighborPaginator.currentPage !== join.neighborPage) {
      neighborPaginator.setPage(join.neighborPage);
    }
    if (neighborPaginator && !wasAttached && join.slot.spineIndex !== null) {
      // 新挂上的另一章：它的笔记高亮按它自己的章；书内链接交给宿主按它的章导航。
      neighborPaginator.setNotes(notesForChapterRef.current?.(join.slot.spineIndex) ?? []);
      neighborPaginator.setRouteLinksToHost?.(true);
    }
    styleJoinHalf(join.slot, join.side === 1 ? 1 : 0);
    setJoinLive(join.slot, live);
  };

  /**
   * 按当前章停的位置挂上/撤下拼接屏两侧的另一章（离拼接屏三屏以内才挂，视口外的
   * 跟着本章内容移动）。运动途中不撤下，落定后会再调用。
   */
  const syncJoin = (): void => {
    if (joinMotionRef.current) return;
    const p = paginatorRef.current;
    if (p && !p.pageMotionIdle) return;
    const wanted: JoinAttachment[] = [];
    if (p && !liveSeam()) {
      for (const direction of [1, -1] as const) {
        const join = joinNeighbor(direction);
        if (join && Math.abs(p.currentPage - join.joinPage) <= 3) wanted.push(join);
      }
    }
    const previous = joinAttachRef.current;
    if (!previous.length && !wanted.length) return;
    for (const old of previous) {
      if (!wanted.some((join) => join.slot === old.slot)) releaseJoinFrame(old.slot);
    }
    joinAttachRef.current = wanted;
    for (const join of wanted) {
      attachJoinFrame(join, p?.currentPage === join.joinPage, previous.some((old) => old.slot === join.slot));
    }
    setJoinMarker(wanted.length > 0);
    p?.setMotionCompanions?.(wanted.map((join) => ({ element: join.slot.iframe, page: join.joinPage })));
    refreshRibbonsRef.current();
  };

  /**
   * 快速连续翻页冲向拼接章边时，在 motionTurn 启动动画前补挂对应侧的就绪伴随章，
   * 避免因之前离章边较远已撤下伴随章、连续运动期间 !pageMotionIdle 导致落到拼接页时半屏留白。
   */
  const ensureJoinForTurn = (direction: 1 | -1): void => {
    if (joinMotionRef.current || liveSeam()) return;
    const active = activeSlotRef.current;
    const p = paginatorRef.current;
    if (!active || !p) return;
    if (joinAttachRef.current.some((item) => item.side === direction)) return;
    const join = joinNeighbor(direction);
    if (!join) return;
    const livePage = active.state.status === "ready" ? active.state.currentPage : p.currentPage;
    const nextTarget = Math.max(0, Math.min(p.pageCount - 1, livePage + direction));
    if (Math.abs(nextTarget - join.joinPage) > 4 && Math.abs(p.currentPage - join.joinPage) > 4) return;
    attachJoinFrame(join, false, false);
    joinAttachRef.current = [...joinAttachRef.current, join];
    setJoinMarker(true);
    p.setMotionCompanions?.(joinAttachRef.current.map((item) => ({ element: item.slot.iframe, page: item.joinPage })));
  };

  const dropJoinSlot = (slot: PaginatorSlot): void => {
    if (!joinAttachRef.current.some((join) => join.slot === slot)) return;
    const visible = isJoinHalf(slot);
    releaseJoinFrame(slot);
    joinAttachRef.current = joinAttachRef.current.filter((join) => join.slot !== slot);
    paginatorRef.current?.setMotionCompanions?.(joinAttachRef.current.map((join) => ({ element: join.slot.iframe, page: join.joinPage })));
    setJoinMarker(joinAttachRef.current.length > 0);
    if (visible) onVisibleTargetsChangeRef.current?.();
  };

  /** 撤下全部拼接（导航、普通联动、重排前）。 */
  const detachJoin = (): void => {
    endJoinMotion();
    for (const join of joinAttachRef.current) releaseJoinFrame(join.slot);
    const hadAttachments = joinAttachRef.current.length > 0;
    joinAttachRef.current = [];
    if (hadAttachments) paginatorRef.current?.setMotionCompanions?.([]);
    setJoinMarker(false);
  };

  /** 停在拼接屏、向另一章翻：另一章接过运动，当前章只露出自己那半边，作为伴随元素一起移动。 */
  const startJoinMotion = (direction: 1 | -1): NonNullable<typeof joinMotionRef.current> | null => {
    const live = joinMotionRef.current;
    if (live) return live.landed ? null : live;
    if (liveSeam()) return null;
    const active = activeSlotRef.current;
    const p = active?.paginator;
    const join = joinAttachRef.current.find((item) => item.side === direction);
    const owner = join?.slot.paginator;
    if (!active || !p || !join || !owner || join.slot.spineIndex === null || !p.pageMotionIdle ||
      p.currentPage !== join.joinPage || owner.currentPage !== join.neighborPage) return null;
    clearSeamPrewarm({ keepSlotVisible: join.slot });
    owner.setMotionWindowForeground(true);
    if (!owner.pageMotionAvailable) {
      owner.setMotionWindowForeground(false);
      return null;
    }
    p.setMotionCompanions?.([]);
    setJoinLive(join.slot, false);
    const ownerFrame = join.slot.iframe;
    delete ownerFrame.dataset.joinCompanion;
    ownerFrame.dataset.joinOwner = "true";
    ownerFrame.style.removeProperty("clip-path");
    ownerFrame.style.removeProperty("transform");
    styleJoinHalf(active, direction === 1 ? 0 : 1);
    owner.setMotionCompanions([{ element: active.iframe, page: join.neighborPage }]);
    joinMotionRef.current = {
      owner: join.slot,
      follower: active,
      direction,
      homePage: join.neighborPage,
      targetIndex: join.slot.spineIndex,
      drag: null,
      landed: false,
      landedWatchdog: null,
      pending: null,
    };
    idleGate.beginHold(joinHoldKey);
    markRibbonMotion(1200);
    return joinMotionRef.current;
  };

  const startJoinTurn = (direction: 1 | -1): boolean => {
    const motion = startJoinMotion(direction);
    const owner = motion?.owner.paginator;
    if (!motion || !owner) return false;
    if (owner.motionTurn(direction, ++motionInputIdRef.current, true) === "moving") return true;
    endJoinMotion();
    return false;
  };

  /** 穿越落定。回到拼接屏：当前章不变；停在另一章：提交换章，升格时保留它的这一屏。 */
  const settleJoin = (page: number): void => {
    const motion = joinMotionRef.current;
    if (!motion || motion.landed) return;
    if (page === motion.homePage || motion.targetIndex === spineIndexRef.current) {
      endJoinMotion();
      const state = paginatorRef.current?.getStateSnapshot();
      if (state?.status === "ready") onPageStateRef.current(state);
      refreshRibbonsRef.current();
      return;
    }
    motion.landed = true;
    joinLandingRef.current = motion.owner;
    if (motion.landedWatchdog) clearTimeout(motion.landedWatchdog);
    motion.landedWatchdog = setTimeout(() => {
      if (joinMotionRef.current !== motion || !motion.landed) return;
      endJoinMotion();
      const state = paginatorRef.current?.getStateSnapshot();
      if (state?.status === "ready") onPageStateRef.current(state);
      refreshRibbonsRef.current();
    }, 1200);
    if (motion.direction === 1) onRequestChapterRef.current(motion.targetIndex);
    else onRequestChapterRef.current(motion.targetIndex, { atEnd: true });
  };

  /**
   * 结束穿越：落定升格后上一章留作伴随元素；没落定或被打断时另一章退回原位。
   * 都在同一任务内按当前位置重挂，不闪。
   */
  const endJoinMotion = (): void => {
    const motion = joinMotionRef.current;
    if (!motion) return;
    joinMotionRef.current = null;
    if (motion.landedWatchdog) clearTimeout(motion.landedWatchdog);
    idleGate.endHold(joinHoldKey);
    if (joinLandingRef.current === motion.owner) joinLandingRef.current = null;
    const owner = motion.owner.paginator;
    owner?.setMotionCompanions([]);
    if (activeSlotRef.current !== motion.owner && owner) {
      owner.setMotionWindowForeground(false);
      if (owner.currentPage !== motion.homePage) owner.setPage(motion.homePage);
    }
    releaseJoinFrame(motion.owner);
    releaseJoinFrame(motion.follower);
    // 其余挂着的（另一侧的伴随章）交给 syncJoin 按新位置决定留下还是撤下。
    syncJoin();
  };


  // 固定版式：分栏间距为 0（每章整页显示）
  const effSettings = effectiveReaderSettings(settings, book.fixedLayout);
  // 渲染层设置：把用户上传字体的 blob URL 注入分页器/sanitize
  const renderSettings: ReaderSettings = { ...effSettings, customFonts: props.userFonts };
  const settingsReloadDebouncerRef = useRef<ReturnType<typeof createSettingsReloadDebouncer> | null>(null);
  if (!settingsReloadDebouncerRef.current) {
    settingsReloadDebouncerRef.current = createSettingsReloadDebouncer(150);
  }
  const settingsReloadRunnerRef = useRef<ReturnType<typeof createLatestReloadRunner> | null>(null);
  if (!settingsReloadRunnerRef.current) {
    settingsReloadRunnerRef.current = createLatestReloadRunner();
  }
  /** A standby layer's reload held back during a drag; it runs once the drag ends. */
  const previewDeferredReloadRef = useRef<(() => Promise<void>) | null>(null);
  const previewReflowRafRef = useRef<number>(0);
  const previewPendingReloadRef = useRef<(() => Promise<void>) | null>(null);
  const cancelPreviewReflowRaf = (): void => {
    if (previewReflowRafRef.current !== 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(previewReflowRafRef.current);
    }
    previewReflowRafRef.current = 0;
  };
  const cancelSettingsReloads = (): void => {
    settingsReloadDebouncerRef.current?.cancel();
    settingsReloadRunnerRef.current?.cancel();
    cancelPreviewReflowRaf();
    previewPendingReloadRef.current = null;
    previewDeferredReloadRef.current = null;
  };
  const latestRenderSettingsRef = useRef(renderSettings);
  latestRenderSettingsRef.current = renderSettings;
  const settingsIdentityRef = useRef<{
    settings: ReaderSettings;
    userFonts: ReaderViewProps["userFonts"];
  } | null>(null);

  // 创建分页器（book/server 就绪后；App 端用 key 保证 book 变化时整体重建）
  useEffect(() => {
    // 同一 ReaderView 实例复用到新 book/server 时，旧 plan 必须换成新书 spine。
    resetFullBookWarmup();
    const iframe = primaryIframeRef.current;
    if (!iframe) return;
    const slot: PaginatorSlot = {
      frame: "primary",
      iframe,
      paginator: null,
      path: null,
      spineIndex: null,
      state: { status: "loading" },
      ready: false,
      generation: 0,
      renderSettings: latestRenderSettingsRef.current,
      restoreTicket: null,
    };
    const p = buildPaginator(slot, presentationStandbyRef.current);
    activeSlotRef.current = slot;
    activeIframeRef.current = iframe;
    paginatorRef.current = p;
    setActiveFrameVisual("primary");
    return () => {
      cancelSeam();
      idleGate.endHold(transientHoldKey, { cooldown: false });
      layoutCoordinatorRef.current.invalidate();
      resetFullBookWarmup();
      clearPreloadTimer();
      cancelSettingsReloads();
      turnIntentRef.current.reset();
      outerWheelRef.current.reset();
      const owned = new Set<ChapterPaginator>();
      if (slot.paginator) owned.add(slot.paginator);
      if (activeSlotRef.current?.paginator) owned.add(activeSlotRef.current.paginator);
      for (const spare of spareSlotsRef.current) {
        if (spare.paginator) owned.add(spare.paginator);
      }
      for (const paginator of owned) paginator.dispose();
      spareSlotsRef.current = [];
      slot.paginator = null;
      paginatorRef.current = null;
      activeSlotRef.current = null;
      activeIframeRef.current = null;
      // ResourceServer 与 Book 的生命周期由 App 会话管理；ReaderView 仅负责分页器 dispose
      // 不在组件内部 cleanup 中销毁共享 server/book，避免 StrictMode 双重挂载或重绘时资源被提前释放。
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Slot lifetime follows book/server; navigation and settings have separate effects below.
  }, [book, server]);

  // 笔记投影变化（新增/删除/编辑）：当前章，以及拼接屏上挂着的另一章（按它自己的章）同屏更新。
  const notesForChapter = props.notesForChapter;
  useEffect(() => {
    paginatorRef.current?.setNotes(props.notes);
    for (const { slot } of joinAttachRef.current) {
      if (slot.spineIndex !== null) slot.paginator?.setNotes(notesForChapter?.(slot.spineIndex) ?? []);
    }
  }, [props.notes, notesForChapter]);

  // 章节切换 → 加载
  useEffect(() => {
    // A chapter/anchor transition owns the next load.  A settings timer from
    // the previous chapter must not start a second load after this effect.
    pauseBackgroundWarmupForInput();
    idleGate.endHold(transientHoldKey, { cooldown: false });
    clearPreloadTimer();
    cancelSettingsReloads();
    settingsIdentityRef.current = { settings, userFonts: props.userFonts };
    if (!paginatorRef.current) return;
    autoAdvanceRef.current = false;
    const path = spineItemPath(book, spineIndex);
    if (!path) {
      turnIntentRef.current.reset();
      props.onPageState({ status: "error", message: uiText("readerMisc.chapter.missing") });
      return;
    }
    // A16 第二阶段：外层把已排好、正显示这一章的本视图接为当前显示（落定在这一层）。
    // 这一次换章请求已经由画面满足：只认领导航编号并对外发布状态，不重新加载或移动。
    const adopted = props.adoptedNavigation;
    const shown = activeSlotRef.current;
    const cmdPreciseTarget = navigationPreciseTarget(props.navigation);
    if (adopted && adopted.spineIndex === spineIndex && adopted.commandId === props.navigation.id &&
      shown?.paginator && shown.spineIndex === spineIndex &&
      shown.path === path && shown.state.status !== "error" && !cmdPreciseTarget) {
      adoptNavigationCommand(navigationTrackerRef.current, props.navigation.id);
      if (!presentationStandbyRef.current) shown.paginator.setBackgroundIdleGate?.(null);
      // The same document/edge is already loading. Its real display-ready
      // callback owns publication, even after the layer becomes foreground.
      if (!shown.ready) return;
      const state = shown.paginator.getStateSnapshot();
      if (state.status === "ready") {
        shown.state = state;
        lastStateRef.current = state.status;
        onPageStateRef.current(state);
        props.onFlowProgression?.(shown.paginator.pageProgression);
      }
      refreshRibbonsRef.current();
      publishActiveDisplayReady({ seamless: true });
      return;
    }
    const navigation = chapterNavigationRef.current;
    let abandoned = false;
    const cmd = props.navigation;
    const nonces = beginNavigationCommand(navigationTrackerRef.current, cmd);
    const isCurrentNavigation = (): boolean => !abandoned && navigation === chapterNavigationRef.current;
    void (async () => {
      const { startAtEnd, explicitNavigation } = nonces;
      const origin = activeSlotRef.current?.spineIndex;
      if (origin == null || explicitNavigation) preloadSchedule.direction = startAtEnd ? -1 : 1;
      else if (origin !== spineIndex) preloadSchedule.direction = spineIndex > origin ? 1 : -1;
      if (explicitNavigation) {
        scrollReverseDirRef.current = 0;
        scrollReverseLockUntilRef.current = 0;
      }
      layoutCoordinatorRef.current.invalidate();
      const preciseTarget = cmdPreciseTarget && cmdPreciseTarget.chapterPath === path
        ? cmdPreciseTarget
        : null;
      // Promotion intentionally happens in this effect, after React has
      // committed the new spineIndex.  This keeps App's synchronous refs and
      // progress writer on the promoted chapter before ready is published.
      // Exact targets and ticketed restores use the normal display gate and
      // its one-shot resolution/reporting, never a background load's result.
      const seam = seamRef.current;
      const seamLanding = Boolean(seam && seam.landed && seam.targetIndex === spineIndex && !preciseTarget && !explicitNavigation);
      if (seam && !seamLanding) abortSeam();
      const joinMotion = joinMotionRef.current;
      const joinLanding = Boolean(joinMotion && joinMotion.landed && joinMotion.targetIndex === spineIndex && !preciseTarget && !explicitNavigation);
      if (joinMotion && !joinLanding) endJoinMotion();
      const seamlessLanding = seamLanding || joinLanding;
      if (!seamlessLanding) {
        triggerChapterTransitionWheelLock();
        outerWheelRef.current.reset();
        turnIntentRef.current.reset();
      }
      if (!preciseTarget && !props.restoreTicket && origin !== spineIndex) {
        const promotion = { explicit: explicitNavigation };
        if (promotePreparedChapter(path, spineIndex, startAtEnd, promotion)) {
          nonces.commit();
          return;
        }
        const inFlight = spareSlotsRef.current.find(
          (slot) => slot.path === path && slot.spineIndex === spineIndex && slot.paginator
        );
        if (
          inFlight &&
          inFlight.paginator &&
          !inFlight.paginator.isDisplayReady &&
          (inFlight.state.status === "loading" || inFlight.state.status === "measuring" || inFlight.state.status === "ready") &&
          sameLayoutSettings(inFlight.renderSettings, latestRenderSettingsRef.current)
        ) {
          if (inFlight.renderSettings.theme !== latestRenderSettingsRef.current.theme) {
            if (inFlight.paginator.updateTheme(latestRenderSettingsRef.current.theme)) {
              inFlight.renderSettings = { ...inFlight.renderSettings, theme: latestRenderSettingsRef.current.theme };
            }
          }
          // 显式切到该在途邻章：立即解除后台门控，零等待完成升格。
          const preparing = inFlight.paginator;
          if (!presentationStandbyRef.current) preparing.setBackgroundIdleGate?.(null);
          const ready = await preparing.waitForDisplayReady();
          if (!isCurrentNavigation()) {
            if (spareSlotsRef.current.includes(inFlight)) preparing.setBackgroundIdleGate?.(idleGate);
            return;
          }
          if (ready && activeSlotRef.current?.spineIndex !== spineIndex) {
            if (promotePreparedChapter(path, spineIndex, startAtEnd, promotion)) {
              nonces.commit();
              return;
            }
          }
          if (spareSlotsRef.current.includes(inFlight)) preparing.setBackgroundIdleGate?.(idleGate);
        }
      }
      if (!isCurrentNavigation()) return;
      // 没能升格（缓存失效等）：撤掉联动并补回冷加载滚轮保护，不把旧章留在平移位置。
      clearSeamPrewarm();
      abortSeam();
      detachJoin();
      if (seamlessLanding) {
        triggerChapterTransitionWheelLock();
        outerWheelRef.current.reset();
        turnIntentRef.current.reset();
      }
      const departed = activeSlotRef.current;
      if (!departed?.paginator) return;
      const oldIndex = departed.spineIndex;
      const settingsChanged = !sameRenderingSettings(departed.renderSettings, latestRenderSettingsRef.current);
      // 先按索引冻结这一章的空栏（索引收录当前各槽时，当前槽仍是旧章）。
      const chapterFill = fillOptionFor(spineIndex);
      const nextLiveWindow = oldIndex !== spineIndex ? liveWindowIndices(spineIndex) : [];
      // Retain valid cached slots in the new live window; only evict distant or stale slots.
      if (settingsChanged) {
        disposeSpareSlots();
      } else if (oldIndex !== spineIndex) {
        for (const slot of [...spareSlotsRef.current]) {
          if (
            slot.spineIndex === null ||
            slot.spineIndex === spineIndex ||
            !nextLiveWindow.includes(slot.spineIndex) ||
            !sameRenderingSettings(slot.renderSettings, latestRenderSettingsRef.current)
          ) {
            disposeSpareSlot(slot);
          }
        }
      }
      let activeSlot = departed;
      // 跨章回退加载（含相邻缓存未就绪或空栏过期）同样保留已就绪的上一章到缓存槽，
      // 避免新章带 leadingBlankColumns=1 落定后因刚离开的伴随章被原地覆写销毁而出现半屏留白。
      if (preloadAllowedRef.current && !presentationStandbyRef.current && !settingsChanged &&
        oldIndex !== null && oldIndex !== spineIndex && nextLiveWindow.includes(oldIndex) &&
        (!props.seamTargetEligible || props.seamTargetEligible(oldIndex)) &&
        departed.ready && departed.state.status === "ready" && departed.paginator.isDisplayReady &&
        departed.path === departed.paginator.getCurrentPath() && !fillStale(departed)) {
        const frame = LIVE_READER_FRAMES.find((candidate) => candidate !== departed.frame &&
          !spareSlotsRef.current.some((slot) => slot.frame === candidate));
        const iframe = frame && iframeForFrame(frame);
        if (frame && iframe) {
          activeSlot = {
            frame, iframe, paginator: null, path, spineIndex, state: { status: "loading" }, ready: false,
            generation: 0, renderSettings: latestRenderSettingsRef.current, restoreTicket: props.restoreTicket ?? null,
          };
          const paginator = buildPaginator(activeSlot);
          cacheDepartingChapter(departed);
          activeSlotRef.current = activeSlot;
          paginatorRef.current = paginator;
          activeIframeRef.current = iframe;
          paginator.setNotes(props.notes);
          setActiveFrameVisual(frame);
        }
      }
      const p = activeSlot.paginator;
      if (!p) return;
      activeSlot.fillAsked = chapterFill?.leadingBlankColumns;
      activeSlot.path = path;
      activeSlot.spineIndex = spineIndex;
      activeSlot.renderSettings = latestRenderSettingsRef.current;
      activeSlot.restoreTicket = props.restoreTicket ?? null;
      turnIntentRef.current.reset();
      p.resetWheelAccumulator?.();
      // Text/media targets are modern semantic identities: a failed resolve
      // must show the chapter start without consuming the legacy page fallback.
      // Legacy index-only anchors and explicit chapter starts keep old behavior.
      const cmdAnchor = navigationReadingAnchor(cmd);
      const cmdFragment = navigationFragment(cmd);
      const cmdFallbackPage = navigationFallbackPage(cmd);
      const hasModernSemanticInitial = Boolean(
        cmdAnchor &&
          (cmdAnchor.anchorTextOffset !== null ||
            cmdAnchor.anchorTextSnippet !== null ||
            cmdAnchor.mediaAnchor),
      );
      await p.load(path, {
        settings: latestRenderSettingsRef.current,
        chapterFill,
        hasNextChapter: neighbor(spineIndex, 1) >= 0,
        hasPrevChapter: neighbor(spineIndex, -1) >= 0,
        anchor: cmdFragment,
        resetPage: true,
        startAtEnd,
        readingAnchor: cmdAnchor,
        fallbackPage: preciseTarget || hasModernSemanticInitial ? null : cmdFallbackPage,
        reportRestore: !book.fixedLayout && !preciseTarget,
        restoreTicket: props.restoreTicket ?? null,
        preciseNavigation: preciseTarget
          ? {
              requestId: preciseTarget.requestId,
              kind: preciseTarget.kind,
              textHits: preciseTarget.textHits,
              occurrence: preciseTarget.occurrence,
              displayTarget: preciseTarget.displayTarget,
            }
          : null,
      });
      if (isCurrentNavigation()) {
        nonces.commit();
        if (activeSlotRef.current === activeSlot && paginatorRef.current === p) {
          const latest = latestRenderSettingsRef.current;
          if (activeSlotRef.current.renderSettings.theme !== latest.theme && sameLayoutSettings(activeSlotRef.current.renderSettings, latest)) {
            if (p.updateTheme(latest.theme)) {
              activeSlotRef.current.renderSettings = { ...activeSlotRef.current.renderSettings, theme: latest.theme };
              const surface = activeIframeRef.current;
              if (surface) paintHandlesRef.current.get(surface)?.setSurfaceBackground(readerSurfaceBackground(surface));
            }
          }
        }
      }
    })();
    return () => {
      abandoned = true;
      nonces.rollbackIfUncommitted();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- A navigation owns this load; settings updates are handled by the reload transaction.
   }, [book, server, spineIndex, props.navigation.id]);

  useEffect(() => {
    for (const slot of [activeSlotRef.current, ...spareSlotsRef.current, preloadInFlightSlotRef.current, warmupSlotRef.current]) {
      slot?.paginator?.setEndText(endText);
    }
  }, [endText]);

  // 纯主题原位提交：活跃槽位与所有备用槽位换色并同步滤镜背景。effect 与
  // ReaderHandle.applyTheme（主题过渡回调内同步提交）共用；updateTheme 同主题不重做。
  const applyThemeInPlaceRef = useRef<(theme: ReaderSettings["theme"]) => void>(() => {});
  applyThemeInPlaceRef.current = (theme) => {
    for (const slot of [activeSlotRef.current, ...spareSlotsRef.current]) {
      if (slot?.paginator?.updateTheme(theme)) {
        slot.renderSettings = { ...slot.renderSettings, theme };
      }
    }
    refreshVisualPaintBackgrounds();
  };

  // 设置变更 → 分层处理：
  // 1. 纯主题变更：原位更新当前活跃槽位与所有备用槽位样式，同步滤镜背景；不重排、不销毁槽位、不丢弃运动窗口
  // 2. 几何排版变更：取消旧近邻缓存并进入防抖重载事务（阅读位置由内容锚点保留）
  useEffect(() => {
    const previous = settingsIdentityRef.current;
    if (!previous) {
      settingsIdentityRef.current = { settings, userFonts: props.userFonts };
      return;
    }
    const prevEff = effectiveReaderSettings(previous.settings, book.fixedLayout);
    const plan = classifySettingsUpdate(
      prevEff,
      effSettings,
      previous.userFonts,
      props.userFonts,
    );

    if (plan.action === "none") {
      if (preloadAllowedRef.current) {
        if (!preloadSchedule.hasPending()) queueAdjacentPreloads(150);
        scheduleSeamPrewarm();
      } else {
        clearSeamPrewarm();
        resetFullBookWarmup();
        disposeSpareSlots();
      }
      settingsIdentityRef.current = { settings, userFonts: props.userFonts };
      return;
    }

    if (plan.action === "theme-only") {
      settingsIdentityRef.current = { settings, userFonts: props.userFonts };
      applyThemeInPlaceRef.current(effSettings.theme);
      return;
    }

    // 布局代次变化：取消旧 epoch 的临时测量队列和近邻缓存。
    if (plan.action === "document-reload" || !livePreviewRef.current) {
      sparesStaleFromPreviewRef.current = false;
      resetFullBookWarmup();
      disposeSpareSlots();
    } else {
      if (!sparesStaleFromPreviewRef.current) {
        sparesStaleFromPreviewRef.current = true;
        resetFullBookWarmup();
      }
      pauseBackgroundWarmupForInput();
    }
    settingsIdentityRef.current = { settings, userFonts: props.userFonts };
    const p = paginatorRef.current;
    const active = activeSlotRef.current;
    if (!p || !active || active.paginator !== p) return;

    const epoch = layoutCoordinatorRef.current.requestLayoutReload();
    const targetPath = active.path;
    const targetSpineIndex = active.spineIndex;
    const targetGeneration = active.generation;
    const reloadMode = plan.action === "document-reload" ? "document-reload" : "style-reflow";

    const reload = async (): Promise<void> => {
      await layoutCoordinatorRef.current.runTransaction({
        epoch,
        slot: active,
        mode: reloadMode,
        isCurrent: () => {
          const curActive = activeSlotRef.current;
          const curP = paginatorRef.current;
          return Boolean(
            curActive &&
              curP &&
              curActive === active &&
              curP === p &&
              curActive.paginator === p &&
              curActive.path === targetPath &&
              curActive.spineIndex === targetSpineIndex &&
              curActive.generation === targetGeneration
          );
        },
        getDesiredSettings: () => latestRenderSettingsRef.current,
        onSyncTheme: () => {
          refreshVisualPaintBackgrounds();
        },
      });
    };
    // The debounce only decides when; every reload runs through the one runner.
    const runReload = (): void => settingsReloadRunnerRef.current?.run(reload);
    if (!livePreviewRef.current) {
      cancelPreviewReflowRaf();
      previewPendingReloadRef.current = null;
      settingsReloadDebouncerRef.current?.schedule(runReload);
      return;
    }
    // Drag preview: the visible chapter reloads now, coalesced onto one rAF
    // per frame with the latest value; a hidden standby layer waits for the drag to end.
    settingsReloadDebouncerRef.current?.cancel();
    if (presentationStandbyRef.current) {
      cancelPreviewReflowRaf();
      previewPendingReloadRef.current = null;
      previewDeferredReloadRef.current = reload;
    } else {
      cancelPreviewReflowRaf();
      previewPendingReloadRef.current = reload;
      if (typeof requestAnimationFrame === "function") {
        previewReflowRafRef.current = requestAnimationFrame(() => {
          previewReflowRafRef.current = 0;
          const pending = previewPendingReloadRef.current;
          previewPendingReloadRef.current = null;
          if (pending) settingsReloadRunnerRef.current?.run(pending);
        });
      } else {
        previewPendingReloadRef.current = null;
        settingsReloadRunnerRef.current?.run(reload);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Reload only for settings/fonts; current paginator and desired settings are read through refs.
  }, [settings, props.userFonts]);

  // Drag preview ends: a held standby reload runs, then neighbors and warm-up
  // resume once (500ms quiet), instead of after every intermediate value.
  const livePreview = props.livePreview === true;
  const livePreviewSeenRef = useRef(false);
  useEffect(() => {
    idleGate.setHold(livePreviewHoldKey, !presentationStandbyRef.current && livePreview);
    if (livePreview) {
      livePreviewSeenRef.current = true;
      pauseBackgroundWarmupForInput();
      return;
    }
    if (!livePreviewSeenRef.current) return;
    livePreviewSeenRef.current = false;
    if (sparesStaleFromPreviewRef.current) {
      sparesStaleFromPreviewRef.current = false;
      disposeSpareSlots();
    }
    if (previewReflowRafRef.current !== 0) {
      cancelPreviewReflowRaf();
      const pending = previewPendingReloadRef.current;
      previewPendingReloadRef.current = null;
      if (pending && !presentationStandbyRef.current) {
        settingsReloadRunnerRef.current?.run(pending);
      }
    }
    const deferred = previewDeferredReloadRef.current;
    previewDeferredReloadRef.current = null;
    if (deferred) settingsReloadDebouncerRef.current?.schedule(() => settingsReloadRunnerRef.current?.run(deferred));
    if (preloadAllowedRef.current) queueAdjacentPreloads(500);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Schedulers read refs; only the drag flag drives this.
  }, [livePreview]);

  // T-1 configuration change: dispose neighboring display snapshots and
  // reload the active chapter through the same sampled-anchor transaction.
  const textProjectionVersionRef = useRef<string | null>(null);
  useEffect(() => {
    const preferences = props.textProjectionPreferences ?? DEFAULT_TEXT_PROJECTION_PREFERENCES;
    const version = textProjectionVersion(preferences);
    if (textProjectionVersionRef.current === null) {
      textProjectionVersionRef.current = version;
      const p = paginatorRef.current;
      p?.setTextProjectionPreferences?.(preferences, props.textProjection ?? null);
      return;
    }
    if (textProjectionVersionRef.current === version) return;
    textProjectionVersionRef.current = version;
    resetFullBookWarmup();
    disposeSpareSlots();
    const p = paginatorRef.current;
    if (!p) return;
    p.setTextProjectionPreferences?.(preferences, props.textProjection ?? null);
    void p.reloadWithTextProjection?.(preferences, undefined, props.textProjection ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Projection changes invalidate current/spare paginator state; unrelated renders must not reload it.
  }, [props.textProjectionPreferences, props.textProjection]);

  const visualPreferences = props.visualPreferences ?? DEFAULT_VISUAL_PREFERENCES;
  const visualPreferencesRef = useRef(visualPreferences);
  visualPreferencesRef.current = visualPreferences;
  const compareOriginalRef = useRef(props.compareOriginal === true);
  compareOriginalRef.current = props.compareOriginal === true;

  useEffect(() => {
    const handles = paintHandlesRef.current;
    return () => {
      for (const handle of handles.values()) handle.dispose();
      handles.clear();
    };
  }, [book, settings.readingMode]);

  useEffect(() => {
    const host = visualOverlayRef.current;
    if (!host) return;
    const mounted = new Set<HTMLIFrameElement>();
    for (const frame of LIVE_READER_FRAMES) {
      const iframe = iframeForFrame(frame);
      if (iframe) mounted.add(iframe);
    }
    for (const [iframe, handle] of paintHandlesRef.current.entries()) {
      if (mounted.has(iframe)) continue;
      handle.dispose();
      paintHandlesRef.current.delete(iframe);
    }
    const degraded = idleGate.isBusy() && !visualSharpenAdjustingRef.current;
    for (const iframe of mounted) {
      if (paintHandlesRef.current.has(iframe)) continue;
      const handle = attachReaderPaint(
        iframe,
        host,
        visualPreferencesRef.current,
        readerSurfaceBackground(iframe),
        {
          compareOriginal: compareOriginalRef.current,
          interactiveDegraded: degraded,
        },
      );
      handle.update(visualPreferencesRef.current, compareOriginalRef.current);
      paintHandlesRef.current.set(iframe, handle);
    }
    // Keep handles mounted across activeFrame switches so seams/joins/promotions never flash.
  }, [book, settings.readingMode, settings.preloadNextChapter, activeFrame, idleGate]);

  useEffect(() => {
    for (const handle of paintHandlesRef.current.values()) {
      handle.update(visualPreferences, props.compareOriginal === true);
    }
    refreshVisualPaintBackgrounds();
  }, [visualPreferences, props.compareOriginal, settings.theme, refreshVisualPaintBackgrounds]);

  useEffect(() => {
    const unsubscribe = idleGate.subscribeBusy((busy) => {
      syncVisualPaintDegraded(busy);
    });
    syncVisualPaintDegraded(idleGate.isBusy());
    return unsubscribe;
  }, [idleGate, syncVisualPaintDegraded]);

  useEffect(() => {
    syncVisualPaintDegraded(idleGate.isBusy());
  }, [props.visualSharpenAdjusting, idleGate, syncVisualPaintDegraded]);

  // The setting is deliberately a scheduler toggle: it must not reload the
  // active chapter, but enabling it after a ready chapter should start one
  // lazy secondary paginator once the second iframe is committed.
  useEffect(() => {
    activeSlotRef.current?.paginator?.setMotionWindowForeground?.(
      !presentationStandbyRef.current && !tabSuspendedRef.current && document.visibilityState !== "hidden",
    );
    activeSlotRef.current?.paginator?.setBackgroundIdleGate?.(presentationStandbyRef.current ? idleGate : null);
    if (presentationStandbyRef.current || tabSuspendedRef.current) {
      clearPreloadTimer();
      resetFullBookWarmup();
      if (presentationStandbyRef.current && !tabSuspendedRef.current && standbyThroughRef.current !== null && preloadAllowedRef.current) {
        queueAdjacentPreloads(0);
      }
      return;
    }
    if (preloadAllowedRef.current) {
      if (!preloadSchedule.hasPending()) queueAdjacentPreloads(150);
    } else {
      resetFullBookWarmup();
      disposeSpareSlots();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Scheduler helpers use ref-owned slots; only preload eligibility or frame changes restart preparation.
  }, [settings.preloadNextChapter, book.fixedLayout, settings.readingMode, activeFrame, props.presentationStandby,
    props.standbyPrepareThrough]);

  useLayoutEffect(() => {
    activeSlotRef.current?.paginator?.setBackgroundHandoff?.(presentationHandoffRef.current);
  }, [props.presentationStandby, props.presentationHandoff, activeFrame]);

  // 相邻章分类是异步的：恢复在章末时预读计时器（16ms）往往先跑完，邻章被当成
  // 未分类而跳过。分类完成后用新的 seamTargetEligible 身份重排一次，第一次章边
  // 翻页才来得及用上覆盖联动。
  useEffect(() => {
    if (!preloadAllowedRef.current) return;
    const fill = fillIndex();
    const newlyHarvested = fill ? harvestFill(fill) : false;
    if (missingLiveWarmup() || (newlyHarvested && spareSlotsRef.current.some(fillStale))) {
      queueAdjacentPreloads(0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the classification identity should re-run it.
  }, [props.seamTargetEligible]);

  // Keep the stable reader container (not a promoted chapter iframe) as the
  // resize target. The paginator restores its last stable reading anchor.
  useEffect(() => {
    const host = readerContainerRef.current;
    if (!host || typeof ResizeObserver === "undefined") return;
    return observePagedReaderResize(host, () => {
      if (!props.wheelTurnLimiter) wheelTurnLimiter.reset();
      clearSeamPrewarm();
      resetFullBookWarmup();
      disposeSpareSlots();
    }, () => {
      paginatorRef.current?.reflow();
      if (preloadAllowedRef.current) queueAdjacentPreloads(250);
    });
  }, [book.fixedLayout, settings.preloadNextChapter, props.wheelTurnLimiter, wheelTurnLimiter]);

  // 翻页逻辑（滚轮与按钮/键盘共用）
  const turnPageRef = useRef<(dir: 1 | -1, source?: "wheel" | "key" | "ui", surface?: WheelHitSurface) => void>(() => {});
  const tapRouting = useReaderTapRouting();
  const tapRoutingRef = useRef(tapRouting);
  tapRoutingRef.current = tapRouting;
  const turnOwner = useContext(ReaderTurnOwnerContext);
  const routeTap = (clientX: number, clientY?: number) => {
    const hostLeft = tapRouting?.hostLeft();
    const hostTop = tapRouting?.hostTop?.();
    return tapRouting && hostLeft !== null && hostLeft !== undefined
      ? routeReaderTap(tapRouting, hostLeft, clientX,
        clientY !== undefined && hostTop !== null && hostTop !== undefined ? { hostTop, clientY } : undefined)
      : { kind: "center" } as const;
  };
  // 一次正文点击只走这一处：左右区翻页（反馈归物理侧），中间交给宿主（手机呼出菜单，PC 不动作）。
  const plainTapRef = useRef<(tap: PlainTapInfo) => void>(() => {});
  plainTapRef.current = (tap) => {
    const route = routeTap(tap.clientX, tap.clientY);
    if (route.kind === "bookmark") {
      if (!props.onBookmarkCornerTap?.(route.side)) props.onPlainTap?.();
    } else if (route.kind === "turn" && tapRouting) {
      tapRouting.feedback.hold(edgeFeedbackKeyOf(route.side));
      if (turnOwner) turnOwner(route.direction);
      else turnPageRef.current(route.direction);
    } else if (route.kind === "center") {
      props.onPlainTap?.();
    }
  };
  const claimsRepeatTapRef = useRef<(point: PlainTapPoint) => boolean>(() => false);
  claimsRepeatTapRef.current = (point) => routeTap(point.clientX, point.clientY).kind === "turn";
  turnPageRef.current = (dir, source, surface = "host") => {
    const p = paginatorRef.current;
    if (!p || inputPausedRef.current) {
      if (source === "wheel") traceHandoff?.({ event: "intent", chapter: spineIndexRef.current, direction: dir, reason: "paused-or-no-owner" });
      return;
    }
    const buffer = turnIntentRef.current;
    const navigation = chapterNavigationRef.current;
    const paginated = latestRenderSettingsRef.current.readingMode !== "scroll";
    const boundary = paginated &&
      (dir === 1 ? p.currentPage >= p.pageCount - 1 : p.currentPage === 0);
    if (source === "wheel" && !props.presentationInput && buffer.isReady && !liveSeam() &&
      ((!boundary && isWheelGestureSuppressed()) ||
        (!paginated && dir === scrollReverseDirRef.current && Date.now() < scrollReverseLockUntilRef.current))) {
      traceHandoff?.({ event: "intent", chapter: spineIndexRef.current, direction: dir, reason: "wheel-lock" });
      return;
    }
    if (source === "wheel" && paginated && !allowPagedWheelTurn(wheelTurnLimiter, dir, spineIndexRef.current, surface)) return;
    props.presentationInput?.direction(dir);
    if (!buffer.isReady && props.presentationInput) {
      props.presentationInput.defer(dir);
      return;
    }
    const immediate = buffer.request(dir, navigation);
    if (immediate === null) {
      if (source === "wheel") traceHandoff?.({ event: "intent", chapter: spineIndexRef.current, direction: dir,
        reason: buffer.pendingDirection === dir ? "coalesced-until-ready" : "not-retained" });
      return;
    }
    pauseBackgroundWarmupForInput();
    preloadSchedule.direction = immediate;
    if (approachingChapterEdge() && preloadAllowedRef.current) queueAdjacentPreloads();
    if (latestRenderSettingsRef.current.readingMode === "scroll") {
      // 滚动模式：命令含义是移动视口约 0.9 屏；只有真实边界才换章。
      // 不用虚拟 currentPage 判断章尾，也不把惯性滚动变成连续切章。
      if (p.scrollByViewport(immediate)) return;
      if (lastStateRef.current === "loading" || lastStateRef.current === "measuring") return;
      // 反向回弹保护（单向锁 250ms）
      if (immediate === scrollReverseDirRef.current && Date.now() < scrollReverseLockUntilRef.current) return;
      // 同向连续换章微防抖（150ms）
      if (Date.now() < sameDirThrottleUntilRef.current) return;
      if (immediate === 1) {
        const next = neighbor(spineIndexRef.current, 1);
        if (next >= 0) {
          triggerChapterTransitionWheelLock();
          scrollReverseDirRef.current = -1;
          scrollReverseLockUntilRef.current = Date.now() + 250;
          sameDirThrottleUntilRef.current = Date.now() + 150;
          turnIntentRef.current.markLoading();
          props.onRequestChapter(next);
        }
      } else {
        const prev = neighbor(spineIndexRef.current, -1);
        if (prev >= 0) {
          triggerChapterTransitionWheelLock();
          scrollReverseDirRef.current = 1;
          scrollReverseLockUntilRef.current = Date.now() + 250;
          sameDirThrottleUntilRef.current = Date.now() + 150;
          turnIntentRef.current.markLoading();
          props.onRequestChapter(prev, { atEnd: true });
        }
      }
      return;
    }
    const joinEntry = joinMotionRef.current;
    if (joinEntry) {
      // 穿过拼接屏途中：拖动松手续接同一手势；同向越界命令允许预约一次（与 ChapterSeam 一致），
      // 反向先撤预约，落定升格后自动接续，避免短章拼接屏上吞滚轮。
      const joinDrag = joinEntry.drag;
      joinEntry.drag = null;
      const owner = joinEntry.owner.paginator;
      if (!owner) return;
      if (joinEntry.pending === -immediate) {
        joinEntry.pending = null;
        return;
      }
      if (joinEntry.landed) {
        if (immediate === joinEntry.direction) joinEntry.pending = immediate;
        return;
      }
      if (joinDrag && owner.motionRelease(joinDrag.ticket, immediate,
        releaseVelocity(joinDrag.samples, performance.now()))) return;
      const joinAdjacent = neighbor(joinEntry.targetIndex, immediate) >= 0;
      const joinOutcome = owner.motionTurn(immediate, ++motionInputIdRef.current, joinAdjacent);
      if ((joinOutcome === "reserved" || joinOutcome === "chapter") && immediate === joinEntry.direction) {
        joinEntry.pending = immediate;
      }
      return;
    }
    const seamEntry = liveSeam();
    if (seamEntry) {
      if (seamEntry.external) { seamEntry.external.input.turn(immediate); return; }
      // 联动进行中：拖动松手续接同一手势；其他命令改变目标或反向，越界的同向命令
      // 预约一次，到新章后执行（不连跨两章）。
      const seamDrag = seamEntry.drag;
      seamEntry.drag = null;
      if (seamDrag && seamEntry.seam.release(seamDrag.ticket, immediate,
        releaseVelocity(seamDrag.samples, performance.now()))) return;
      // A→B→C 再反向回 B：C 只是预约时，反向只撤销预约，不把运动拉回。
      if (seamEntry.pending === -immediate) {
        seamEntry.pending = null;
        return;
      }
      if (!seamEntry.landed && seamEntry.seam.turn(++motionInputIdRef.current, immediate) !== "beyond") return;
      if (immediate === seamEntry.seam.direction) seamEntry.pending = immediate;
      return;
    }
    const requestChapterTurn = (adjacent: number): void => {
      beginChapterTurn(immediate, adjacent);
      triggerChapterTransitionWheelLock();
      turnIntentRef.current.reset();
      if (immediate === 1) props.onRequestChapter(adjacent);
      else props.onRequestChapter(adjacent, { atEnd: true });
    };
    const crossBoundary = (adjacent: number): void => {
      traceHandoff?.({ event: "intent", chapter: spineIndexRef.current, target: adjacent, direction: immediate, reason: "chapter-boundary" });
      if (!startJoinTurn(immediate) && !startSeamTurn(immediate)) requestChapterTurn(adjacent);
    };
    if (p.pageMotionAvailable && isMotionTurn()) {
      // 运动层：拖动松手属于同一手势，接续拖动；其他都是新的独立输入。
      const motionDrag = motionDragRef.current;
      motionDragRef.current = null;
      if (motionDrag && p.motionRelease(motionDrag.ticket, immediate,
        releaseVelocity(motionDrag.samples, performance.now()))) {
        idleGate.syncExternalBusy();
        return;
      }
      const adjacent = neighbor(spineIndexRef.current, immediate);
      ensureJoinForTurn(immediate);
      const outcome = p.motionTurn(immediate, ++motionInputIdRef.current, adjacent >= 0);
      if (outcome === "chapter") crossBoundary(adjacent);
      idleGate.syncExternalBusy();
      if (outcome !== "unavailable") return;
    }
    // 先落定进行中的 JS 动画；拖动松手续接同一手势已固定的 frame/目标屏。
    slideAnimRef.current?.finish();
    const drag = slideDragRef.current;
    slideDragRef.current = null;
    if (drag && drag.dir === immediate && resolvedTurnAnimation() === "slide") {
      startSlideTurn(p, { page: drag.frame.page, from: drag.scrollLeft, to: drag.frame.to }, drag);
      return;
    }
    if (drag) p.previewPagedScroll(drag.frame.from);
    // 计划按真实视觉位置生成（原生吸附途中正式页号可能落后）。
    const adjacent = neighbor(spineIndexRef.current, immediate);
    const plan = p.planPagedTurn(immediate, adjacent >= 0);
    if (!plan) return;
    if (plan.kind === "page") {
      if (plan.page === p.currentPage && Math.abs(plan.to - plan.from) <= 0.5) {
        p.setPage(plan.page, { userInitiated: true });
        return;
      }
      if (!startSlideTurn(p, plan)) {
        triggerTurnAnimation(immediate);
        p.setPage(plan.page, { userInitiated: true });
      }
      return;
    }
    // 章边/书边：先正式提交该物理边界屏（接管后未发正式状态时补发）。
    p.setPage(plan.kind === "chapter" ? plan.fromPage : plan.page, { userInitiated: true });
    if (plan.kind === "chapter") crossBoundary(adjacent);
  };

  const applySwipePreview = (dx: number | null): void => {
    const main = readerContainerRef.current;
    if (!main) return;
    if (dx === null) {
      coldSwipeRef.current = null;
      props.onBoundarySwipePreview?.(null);
      main.classList.remove("reader-swipe-dragging");
      main.style.removeProperty("--reader-swipe-offset");
      main.style.removeProperty("--reader-swipe-opacity");
      delete main.dataset.swipeDirection;
      delete main.dataset.swipeReady;
      delete main.dataset.swipeFollow;
      const seamEntry = seamRef.current;
      if (seamEntry && !seamEntry.seam.done) seamEntry.external?.input.preview(null);
      const seamDrag = seamEntry?.drag ?? null;
      if (seamEntry && seamDrag) {
        // 联动拖动同理：没有被翻页接手就回到起点屏（当前章）。
        queueMicrotask(() => {
          if (seamRef.current !== seamEntry || seamEntry.drag !== seamDrag) return;
          seamEntry.drag = null;
          seamEntry.seam.release(seamDrag.ticket, 0, releaseVelocity(seamDrag.samples, performance.now()));
        });
      }
      const joinEntry = joinMotionRef.current;
      const joinDrag = joinEntry?.drag ?? null;
      if (joinEntry && joinDrag) {
        // 穿越拖动同理：没有被翻页接手就回到拼接屏。
        queueMicrotask(() => {
          if (joinMotionRef.current !== joinEntry || joinEntry.drag !== joinDrag) return;
          joinEntry.drag = null;
          joinEntry.owner.paginator?.motionRelease(joinDrag.ticket, 0, releaseVelocity(joinDrag.samples, performance.now()));
        });
      }
      const motionDrag = motionDragRef.current;
      if (motionDrag) {
        // 与下方 drag 同理：没有被翻页接手（距离不足/反悔/被拦截）就回到起点屏。
        queueMicrotask(() => {
          if (motionDragRef.current !== motionDrag) return;
          motionDragRef.current = null;
          paginatorRef.current?.motionRelease(motionDrag.ticket, 0,
            releaseVelocity(motionDrag.samples, performance.now()));
        });
      }
      const drag = slideDragRef.current;
      if (drag) {
        // touchend 先清预览再同步调用 onNext/onPrev；翻页会接手 drag，
        // 否则（距离不足、反悔、被拦截）下一微任务回弹到当前页。
        queueMicrotask(() => {
          if (slideDragRef.current !== drag) return;
          slideDragRef.current = null;
          settleSlideDrag(drag);
        });
      }
      return;
    }
    const logicalDx = dx * pageAxisSign(progressionNow());
    const direction = logicalDx < 0 ? 1 : -1;
    const p = paginatorRef.current;
    const followSeam = (): boolean => {
      const entry = liveSeam();
      if (!entry) return false;
      if (entry.external) { entry.external.input.preview(dx); return true; }
      // 落定后到升格前的零星位移不再驱动任何东西。
      if (entry.landed) return true;
      if (!entry.drag) {
        const ticket = entry.seam.beginDrag(direction);
        entry.drag = ticket === null ? null : { ticket, samples: [] };
      }
      if (!entry.drag) return false;
      entry.seam.drag(entry.drag.ticket, logicalDx);
      entry.drag.samples.push({ t: performance.now(), x: -logicalDx });
      if (entry.drag.samples.length > 8) entry.drag.samples.shift();
      main.classList.add("reader-swipe-dragging");
      main.dataset.swipeFollow = "true";
      main.style.removeProperty("--reader-swipe-offset");
      return true;
    };
    const followJoin = (): boolean => {
      const entry = joinMotionRef.current;
      if (!entry) return false;
      if (entry.landed) return true;
      const owner = entry.owner.paginator;
      if (!owner) return false;
      if (!entry.drag) {
        const ticket = owner.motionBeginDrag(direction);
        entry.drag = ticket === null ? null : { ticket, samples: [] };
      }
      if (!entry.drag) return false;
      owner.motionDrag(entry.drag.ticket, logicalDx);
      entry.drag.samples.push({ t: performance.now(), x: -logicalDx });
      if (entry.drag.samples.length > 8) entry.drag.samples.shift();
      main.classList.add("reader-swipe-dragging");
      main.dataset.swipeFollow = "true";
      main.style.removeProperty("--reader-swipe-offset");
      return true;
    };
    // 穿过拼接屏途中（含被新手势打断）：这次拖动交给接过运动的那一章。
    if (followJoin()) { coldSwipeRef.current = null; props.onBoundarySwipePreview?.(null); return; }
    // 联动进行中（含被新手势打断）：这次拖动属于联动。
    if (followSeam()) { coldSwipeRef.current = null; props.onBoundarySwipePreview?.(null); return; }
    if (p && isMotionTurn() && p.pageMotionAvailable) {
      let motionDrag = motionDragRef.current;
      if (!motionDrag) {
        const ticket = p.motionBeginDrag(direction);
        motionDrag = ticket === null ? null : { ticket, samples: [] };
        motionDragRef.current = motionDrag;
        if (motionDrag) {
          main.classList.add("reader-swipe-dragging");
          main.dataset.swipeFollow = "true";
          main.style.removeProperty("--reader-swipe-offset");
        }
      }
      if (motionDrag) {
        coldSwipeRef.current = null;
        // 运动层 1:1 跟手（只写合成层 transform）；静止于章边向外拖则走下方跨章预览。
        p.motionDrag(motionDrag.ticket, logicalDx);
        motionDrag.samples.push({ t: performance.now(), x: -logicalDx });
        if (motionDrag.samples.length > 8) motionDrag.samples.shift();
        return;
      }
      delete main.dataset.swipeFollow;
    }
    // 会话可能在本次创建时拒绝几何；同章仍须接续备用跟手路径，不能冒充章边。
    if (p && resolvedTurnAnimation() === "slide") {
      let drag = slideDragRef.current;
      if (!drag || drag.dir !== direction) {
        slideAnimRef.current?.finish();
        if (drag) p.previewPagedScroll(drag.frame.from);
        const frame = p.pagedSlideFrame(direction);
        drag = frame ? { dir: direction, frame, scrollLeft: frame.from, samples: [] } : null;
        slideDragRef.current = drag;
      }
      if (drag) {
        coldSwipeRef.current = null;
        // 同章相邻页已在同一多栏文档内：内容 1:1 跟手，不再平移 iframe 或显示文字提示。
        drag.scrollLeft = dragScrollLeft(drag.frame, logicalDx);
        p.previewPagedScroll(drag.scrollLeft);
        drag.samples.push({ t: performance.now(), x: drag.scrollLeft });
        if (drag.samples.length > 8) drag.samples.shift();
        main.classList.add("reader-swipe-dragging");
        main.dataset.swipeFollow = "true";
        main.style.removeProperty("--reader-swipe-offset");
        return;
      }
      delete main.dataset.swipeFollow;
    }
    // 停在拼接屏向另一章拖：另一章接过运动，当前章露出的半边跟着移出。
    if (resolvedTurnAnimation() === "slide" && startJoinMotion(direction) && followJoin()) {
      coldSwipeRef.current = null;
      props.onBoundarySwipePreview?.(null);
      return;
    }
    if (joinMotionRef.current && !joinMotionRef.current.drag) endJoinMotion();
    // 静止在章边向外拖：相邻章已排好时两章一起跟手，否则走下方的跨章预览。
    if (isMotionTurn() && startSeam(direction) && followSeam()) {
      coldSwipeRef.current = null;
      props.onBoundarySwipePreview?.(null);
      return;
    }
    if (liveSeam() && !seamRef.current?.drag) abortSeam();
    const canTurn = Boolean(p && (direction === 1
      ? p.currentPage < p.pageCount - 1 || neighbor(spineIndexRef.current, 1) >= 0
      : p.currentPage > 0 || neighbor(spineIndexRef.current, -1) >= 0));
    const ready = canTurn && Math.abs(dx) >= PAGED_SWIPE_THRESHOLD_PX;
    const chapterEdge = Boolean(p && (direction === 1 ? p.currentPage >= p.pageCount - 1 : p.currentPage <= 0));
    const offset = resolvedTurnAnimation() === "none" ? 0
      : Math.max(-72, Math.min(72, dx * (canTurn ? 0.4 : 0.12)));
    const text = !canTurn
      ? uiText(direction === 1 ? "readerMisc.swipe.end" : "readerMisc.swipe.start")
      : uiText(chapterEdge ? (direction === 1 ? "readerMisc.swipe.nextChapter" : "readerMisc.swipe.prevChapter") : (direction === 1 ? "readerMisc.swipe.nextPage" : "readerMisc.swipe.prevPage")) + (ready ? uiText("readerMisc.swipe.release") : "");
    const prevCold = coldSwipeRef.current;
    const coldSamples = prevCold && prevCold.direction === direction ? prevCold.samples : [];
    coldSamples.push({ t: performance.now(), x: offset });
    if (coldSamples.length > 8) coldSamples.shift();
    coldSwipeRef.current = { direction, offset, samples: coldSamples };
    if (props.onBoundarySwipePreview) {
      props.onBoundarySwipePreview({ offset, opacity: Math.min(1, Math.abs(dx) / PAGED_SWIPE_THRESHOLD_PX),
        direction: dx < 0 ? "next" : "prev", ready, text });
      return;
    }
    main.classList.add("reader-swipe-dragging");
    main.dataset.swipeDirection = direction === 1 ? "next" : "prev";
    main.dataset.swipeReady = String(ready);
    main.style.setProperty("--reader-swipe-offset", `${offset}px`);
    main.style.setProperty("--reader-swipe-opacity", String(Math.min(1, Math.abs(dx) / PAGED_SWIPE_THRESHOLD_PX)));
    if (swipeHintRef.current) {
      swipeHintRef.current.textContent = text;
    }
  };
  updateSwipePreviewRef.current = (dx) => {
    const preview = swipePreviewRef.current;
    if (dx !== null) {
      idleGate.beginHold(swipePreviewHoldKey);
      if (Math.abs(dx) > 2) markRibbonMotion();
    } else {
      idleGate.endHold(swipePreviewHoldKey);
      if (ribbonMotionRef.current) markRibbonMotion(450);
    }
    const pendingDx = preview.frame !== 0 ? preview.dx : null;
    preview.dx = dx;
    if (dx === null) {
      if (preview.frame) {
        window.cancelAnimationFrame(preview.frame);
        preview.frame = 0;
        // 松手回弹前先落定未执行的末帧触点样本，确保离手速度与最终位置一致（P1-01）。
        if (pendingDx !== null && (motionDragRef.current || slideDragRef.current || liveSeam()?.drag || joinMotionRef.current?.drag)) {
          applySwipePreview(pendingDx);
        }
      }
      applySwipePreview(null);
    } else if (!preview.frame) {
      preview.frame = window.requestAnimationFrame(() => {
        preview.frame = 0;
        applySwipePreview(preview.dx);
      });
    }
  };
  commitSwipePreviewRef.current = (dx) => {
    const preview = swipePreviewRef.current;
    const hadPendingFrame = preview.frame !== 0;
    if (preview.frame) {
      window.cancelAnimationFrame(preview.frame);
      preview.frame = 0;
    }
    if (hadPendingFrame || preview.dx !== dx) {
      applySwipePreview(dx);
    }
    preview.dx = null;
    idleGate.endHold(swipePreviewHoldKey);
    if (ribbonMotionRef.current) markRibbonMotion(450);

    const cold = coldSwipeRef.current;
    coldSwipeRef.current = null;
    if (cold && Math.abs(cold.offset) > 0.5) {
      // 冷跨章/书边确认松手：禁止归零回弹（不调 applySwipePreview(null)），
      // 保留位移供同步紧随的 beginChapterTurn 或整组 ImageSpreadReaderView 原地接管；
      // 若同步翻页未触发跨章（如书边），由微任务兜底回弹归零。
      if (props.onBoundarySwipePreview) {
        props.onBoundarySwipePreview({
          offset: cold.offset,
          opacity: 0,
          direction: cold.direction === 1 ? "next" : "prev",
          ready: false,
          text: "",
        });
      } else {
        const main = readerContainerRef.current;
        if (main) {
          main.style.removeProperty("--reader-swipe-opacity");
          delete main.dataset.swipeDirection;
          delete main.dataset.swipeReady;
        }
      }
      const pending = {
        offsetPx: cold.offset,
        velocityPxPerMs: releaseVelocity(cold.samples, performance.now()),
        consumed: false,
      };
      pendingColdCommitRef.current = pending;
      queueMicrotask(() => {
        if (pendingColdCommitRef.current === pending) {
          pendingColdCommitRef.current = null;
          if (!pending.consumed) applySwipePreview(null);
        }
      });
      return;
    }
    applySwipePreview(null);
  };

  // The host margins own their own presses, not compatibility clicks retargeted
  // here after touchend moved or hid the chapter iframe (ER-0276).
  useEffect(() => {
    const main = readerContainerRef.current;
    if (!main) return;
    const paged = settings.readingMode !== "scroll";
    if (paged) main.dataset.swipeInput = "true";
    const removeSwipe = paged ? installPagedSwipe(main, {
      onNext: () => turnPageRef.current(pageAxisSign(progressionNow()), "ui"),
      onPrev: () => turnPageRef.current((-pageAxisSign(progressionNow())) as 1 | -1, "ui"),
      onPreview: (dx) => updateSwipePreviewRef.current(dx),
      onCommitPreview: (dx) => commitSwipePreviewRef.current(dx),
      onGestureStart: () => {
        idleGate.beginHold(hostGestureHoldKey);
        paginatorRef.current?.prepareMotion(true);
      },
      onGestureEnd: () => {
        paginatorRef.current?.endMotionContact();
        idleGate.endHold(hostGestureHoldKey);
      },
      shouldIgnore: () => inputPausedRef.current || activeSlotRef.current?.state.status !== "ready" ||
        Boolean(activeIframeRef.current?.contentWindow?.getSelection()?.toString()),
    }) : undefined;
    // Install after swipe so it can mark the touch event as consumed first.
    const removeTap = installPlainTap(main, {
      selfOnly: true,
      shouldIgnore: () => inputPausedRef.current,
      onPress: (point) => {
        if (!routeHostBlankTurn(tapRoutingRef.current, point.clientX, point.clientY)) return;
        idleGate.noteInput();
        paginatorRef.current?.prepareMotion?.();
      },
      onTap: (tap) => {
        const routing = tapRoutingRef.current;
        const route = routeHostBlankTurn(routing, tap.clientX, tap.clientY);
        if (!route || !routing) return;
        routing.feedback.hold(edgeFeedbackKeyOf(route.side));
        if (turnOwner) turnOwner(route.direction);
        else turnPageRef.current(route.direction);
      },
    });
    return () => {
      removeTap();
      if (!removeSwipe) return;
      removeSwipe();
      idleGate.endHold(hostGestureHoldKey, { cooldown: false });
      updateSwipePreviewRef.current(null);
      delete main.dataset.swipeInput;
    };
  }, [book, settings.readingMode, idleGate, hostGestureHoldKey, turnOwner]);

  useEffect(() => {
    if (!props.inputPaused) return;
    updateSwipePreviewRef.current(null);
    // 打开阻断输入的面板/图片查看：进行中的章边联动作废，不再请求相邻章。
    cancelSeam();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cancelSeam only touches refs.
  }, [props.inputPaused]);

  useEffect(() => {
    const slide = nativeSnapWantedRef.current;
    const cover = coverMotionWantedRef.current;
    activeSlotRef.current?.paginator?.setNativeSnapPaging?.(slide);
    activeSlotRef.current?.paginator?.setCoverPaging?.(cover);
    for (const slot of spareSlotsRef.current) {
      slot.paginator?.setNativeSnapPaging?.(slide);
      slot.paginator?.setCoverPaging?.(cover);
    }
  }, [settings.turnAnimation]);

  useImperativeHandle(
    ref,
    () => ({
      applyTheme(theme) {
        applyThemeInPlaceRef.current(theme);
      },
      previewSwipe(dx) { updateSwipePreviewRef.current(dx); },
      commitSwipePreview(dx) { commitSwipePreviewRef.current(dx); },
      nextPage() {
        turnPageRef.current(1);
      },
       prevPage() {
         turnPageRef.current(-1);
       },
       wheelTurn: routeWheelTurn,
      setPage(i: number) {
        pauseBackgroundWarmupForInput();
        cancelSeam();
        slideAnimRef.current?.finish();
        const p = paginatorRef.current;
        if (p && i !== p.currentPage) {
          triggerTurnAnimation(i > p.currentPage ? 1 : -1);
        }
        paginatorRef.current?.setPage(i);
      },
      scrollToRatio(ratio: number) {
        pauseBackgroundWarmupForInput();
        const p = paginatorRef.current;
        if (!p || p.pageCount <= 1) return;
        const targetPage = Math.min(p.pageCount - 1, Math.max(0, Math.round(ratio * (p.pageCount - 1))));
        this.setPage(targetPage);
      },
      seekContentFraction(target, _token) {
        pauseBackgroundWarmupForInput();
        const p = paginatorRef.current;
        if (!p) return false;
        const lastPage = Math.max(0, p.pageCount - 1);
        const targetPage = Math.min(lastPage, Math.max(0, Math.round(target.fraction * lastPage)));
        this.setPage(targetPage);
        return p.currentPage === targetPage;
      },
      diagnose() {
        return paginatorRef.current?.diagnose() ?? uiText("log.diagnostics.unavailable");
      },
      getReadingAnchor() {
        return paginatorRef.current?.getReadingAnchor() ?? null;
      },
      fragmentTextOffsets(path, fragments) {
        return paginatorRef.current?.fragmentTextOffsets(path, fragments) ?? null;
      },
      fragmentOnCurrentPage(path, fragment) {
        return paginatorRef.current?.fragmentOnCurrentPage(path, fragment) ?? false;
      },
      getVisibleTargets() {
        const active = activeSlotRef.current;
        const p = paginatorRef.current;
        if (!active || !p || active.spineIndex === null || !active.path || !active.ready || active.state.status !== "ready") return null;
        const { path, spineIndex, state } = active;
        const primary: VisibleScreenTarget = {
          spineIndex, path, page: state.mode === "scroll" ? null : p.currentPage,
          effectiveColumns: state.effectiveColumns,
          containsFragment: f => p.fragmentOnCurrentPage(path, f),
          fragmentLane: f => p.fragmentLaneOnCurrentPage(path, f),
          fragmentTextOffsets: fs => p.fragmentTextOffsets(path, fs),
          get readingTextOffset() { return p.getReadingAnchor()?.textOffset ?? null; },
        };
        const join = joinAttachRef.current.find(({ slot }) => isJoinHalf(slot));
        if (!join) return [primary];
        const other = join.slot.paginator!;
        const otherPath = join.slot.path!;
        const companion: VisibleScreenTarget = {
          spineIndex: join.slot.spineIndex!, path: otherPath, page: join.neighborPage,
          containsFragment: f => other.fragmentOnCurrentPage(otherPath, f),
          fragmentTextOffsets: fs => other.fragmentTextOffsets(otherPath, fs),
          get readingTextOffset() { return other.getReadingAnchor()?.textOffset ?? null; },
        };
        return join.side === -1 ? [companion, primary] : [primary, companion];
      },
      resolveBookmarkPage(bookmark) {
        return paginatorRef.current?.resolveBookmarkPage?.(bookmark) ?? bookmark.page ?? null;
      },
      screenBookmarks(bookmarks) {
        const screen = readScreenBookmarks(bookmarks);
        return screen
          ? { kind: "paged", columns: screen.columns, pages: screen.pages.map(({ lane, side, spineIndex, ids }) => ({ lane, side, spineIndex, ids })) }
          : null;
      },
      pageMotionIdle() {
        // A16 联动在外层移动两个 iframe，章内会话此时是 idle；联动到升格交接完成前、以及回退滑动/拖动/跨章过渡都算在途。
        return (
          (paginatorRef.current?.pageMotionIdle ?? true) &&
          liveSeam() === null &&
          joinMotionRef.current === null &&
          !(slideAnimRef.current?.active) &&
          slideDragRef.current === null &&
          motionDragRef.current === null &&
          !chapterTurnTimerRef.current &&
          !turnAnimTimerRef.current
        );
      },
      seamReady(edge) {
        const slot = activeSlotRef.current;
        const p = slot?.paginator;
        if (!slot || !p || !slot.ready || slot.state.status !== "ready" || slot.state.empty || !p.pageMotionIdle) {
          return false;
        }
        return edge === "start" ? p.currentPage === 0 : p.currentPage === p.pageCount - 1;
      },
      trackChain(direction) {
        const active = activeSlotRef.current;
        const p = active?.paginator;
        if (!preloadAllowedRef.current || latestRenderSettingsRef.current.seamlessChapterTurn !== true || props.leafSlot ||
          !active || !p || active.spineIndex === null || !active.ready || active.state.status !== "ready" ||
          active.state.empty || !p.pageMotionIdle || p.flowsVertically || liveSeam() || joinMotionRef.current ||
          p.currentPage !== (direction === 1 ? 0 : p.pageCount - 1)) return null;
        const chain = [active, ...extendSeamChain(active, active, direction, LIVE_READER_FRAMES.length - 1)];
        for (const slot of chain) {
          if (slot === active || !slot.paginator) continue;
          const edge = direction === 1 ? 0 : Math.max(0, slot.paginator.pageCount - 1);
          if (slot.paginator.currentPage !== edge) slot.paginator.setPage(edge);
        }
        return chain.map((slot) => ({ spineIndex: slot.spineIndex!, single: slot.paginator?.pageCount === 1, element: slot.iframe }));
      },
      revealTrack(spineIndices) {
        // 预备层整层是 visibility:hidden；轨道上的章各自显式可见（层不揭开，层里其他东西不露出）。
        for (const slot of trackRevealRef.current) {
          slot.iframe.style.removeProperty("pointer-events");
          if (slot === activeSlotRef.current) {
            slot.iframe.style.removeProperty("visibility");
            continue;
          }
          slot.iframe.style.setProperty("visibility", "hidden", "important");
          slot.iframe.style.zIndex = "0";
        }
        trackRevealRef.current = [];
        if (!spineIndices) return;
        for (const slot of [activeSlotRef.current, ...spareSlotsRef.current]) {
          if (!slot || slot.spineIndex === null || !spineIndices.includes(slot.spineIndex)) continue;
          slot.iframe.style.setProperty("visibility", "visible", "important");
          slot.iframe.style.zIndex = "1";
          slot.iframe.style.pointerEvents = "none";
          trackRevealRef.current.push(slot);
        }
      },
      landTrack(spineIndex) {
        const active = activeSlotRef.current;
        if (active?.spineIndex === spineIndex) return true;
        const slot = spareSlotsRef.current.find((candidate) => candidate.spineIndex === spineIndex);
        if (!slot?.path) return false;
         const promoted = promotePreparedChapter(slot.path, spineIndex, false, { fromTrack: true });
        // 本层成为当前显示（同一次提交里 revealTrack(null)）之前，接任的章保持显式可见。
        if (promoted) slot.iframe.style.setProperty("visibility", "visible", "important");
        return promoted;
      },
      spreadLeafLayout() {
        const p = paginatorRef.current;
        if (!p || p.isMeasuredForViewport?.() === false) return "pending";
        const geometry = p.spreadLayoutSnapshot?.geometry;
        return geometry && geometry.columns === 2 ? { columnStep: geometry.columnStep } : null;
      },
      captureBookmarkAnchor(lane) {
        // A13-2：拼接屏上这一页属于另一章时，按那一章取位置。
        const join = joinAttachRef.current.find((item) => (item.side === 1 ? 1 : 0) === lane && isJoinHalf(item.slot));
        if (join) {
          const other = join.slot.paginator;
          const captured = other?.captureLaneAnchor?.(lane);
          return other && captured && join.slot.spineIndex !== null
            ? { spineIndex: join.slot.spineIndex, page: other.currentPage, ...captured }
            : null;
        }
        const p = paginatorRef.current;
        const slot = activeSlotRef.current;
        if (!p || !slot || slot.spineIndex === null || slot.state.status !== "ready") return null;
        const captured = p.captureLaneAnchor?.(lane);
        return captured ? { spineIndex: slot.spineIndex, page: p.currentPage, ...captured } : null;
      },
      getAnchorText() {
        return paginatorRef.current?.getAnchorText() ?? null;
      },
      readPositionSnapshot(options) {
        return paginatorRef.current?.readPositionSnapshot(options) ?? null;
      },
      jumpToAnchor(anchor) {
        pauseBackgroundWarmupForInput();
        cancelSeam();
        const paginator = paginatorRef.current;
        if (!paginator) return;
        wheelTurnLimiter.reset();
        paginator.jumpToAnchor(anchor);
      },
      navigateWithinCurrentChapter(options) {
        pauseBackgroundWarmupForInput();
        cancelSeam();
        const paginator = paginatorRef.current;
        if (!paginator) return false;
        const navigated = paginator.navigateWithinCurrentChapter(options);
        if (navigated) reportInternalNavigationSettled();
        return navigated;
      },
      navigateToSearchTarget(request) {
        pauseBackgroundWarmupForInput();
        cancelSeam();
        const chapterPath = request.chapterPath;
        const activePath = activeSlotRef.current?.path;
        if (chapterPath && activePath && chapterPath !== activePath) return "unresolved";
        const status = paginatorRef.current?.navigateToSearchTarget(request) ?? "unresolved";
        if (status === "located" || status === "located-reference" || status === "unsupported-highlight") {
          wheelTurnLimiter.reset();
        }
        return status;
      },
      clearSearchHighlight() {
        paginatorRef.current?.clearSearchHighlight();
      },
      getFootnoteMarkerRect() {
        const owner = uiSlot();
        const p = owner?.paginator ?? paginatorRef.current;
        const iframe = owner?.iframe ?? activeIframeRef.current;
        const main = iframe?.parentElement;
        const r = p?.getFootnoteMarkerRect();
        return iframe && main && r ? iframeRectToHost(r, iframe, main) : null;
      },
      dismissFootnote() {
        (uiSlot()?.paginator ?? paginatorRef.current)?.dismissFootnote();
      },
      pinFootnote() {
        (uiSlot()?.paginator ?? paginatorRef.current)?.pinFootnote();
      },
      setFootnoteOverlayHover(over: boolean) {
        (uiSlot()?.paginator ?? paginatorRef.current)?.setFootnoteOverlayHover(over);
      },
      clearTextSelection() {
        paginatorRef.current?.clearTextSelection();
        for (const join of joinAttachRef.current) join.slot.paginator?.clearTextSelection();
      },
      extendSelectionPage(direction) {
        pauseBackgroundWarmupForInput();
        cancelSeam();
        const owner = uiSlot();
        const target = owner?.paginator ?? paginatorRef.current;
        return target?.extendSelectionPage?.(direction) ?? "no-selection";
      },
      moveCrossPageSelectionHandle(hostX, hostY, commit = false) {
        const owner = uiSlot() ?? activeSlotRef.current;
        const paginator = owner?.paginator ?? paginatorRef.current;
        const iframe = owner?.iframe ?? activeIframeRef.current;
        if (!paginator || !iframe) return null;
        const frame = iframe.getBoundingClientRect();
        const updated = paginator.moveCrossPageSelectionHandle(hostX - frame.left, hostY - frame.top, commit);
        return updated ? mapSelectionPayloadToHost(updated, iframe) : null;
      },
      scrollToStart() {
        cancelSeam();
        paginatorRef.current?.scrollToStart();
      },
      scrollToEnd() {
        cancelSeam();
        paginatorRef.current?.scrollToEnd();
      },
      atScrollBoundary(direction) {
        return paginatorRef.current?.atScrollBoundary(direction) ?? true;
      },
      scrollByViewport(direction) {
        return paginatorRef.current?.scrollByViewport(direction) ?? false;
      },
      scrollByDelta(deltaY) {
        paginatorRef.current?.scrollByDelta(deltaY);
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Keep the public handle stable within a book; methods access the live paginator through refs.
    [book]
  );

  // 固定版式：按 viewport 设置宽高比
  const vp = parseViewport(book.viewport);
  const overlayInputActive = props.inputPaused === true;

  return (
    <>
      {overlayInputActive && (
        <style data-reader="overlay-input-gate">
          {`.reader[data-overlay-input="true"] iframe { pointer-events: none !important; }`}
        </style>
      )}
      <div
        ref={readerContainerRef}
        className="reader"
        data-overlay-input={overlayInputActive ? "true" : undefined}
         onWheel={(event) => {
           if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.deltaY === 0) return;
           traceHandoff?.({ event: "wheel", chapter: spineIndexRef.current, surface: "reader",
             reason: overlayInputActive && !props.imageSpreadWheel ? "paused" : undefined });
           if (overlayInputActive && !props.imageSpreadWheel) return;
          if (latestRenderSettingsRef.current.readingMode === "scroll") {
            const p = paginatorRef.current;
            if (!p) return;
            if (lastStateRef.current === "loading" || lastStateRef.current === "measuring") return;
            const deltaY = event.deltaMode === 1
              ? event.deltaY * 28
              : event.deltaMode === 2
                ? event.deltaY * (readerContainerRef.current?.clientHeight ?? 600)
                : event.deltaY;
            const dir = deltaY > 0 ? 1 : -1;
             if (!p.atScrollBoundary(dir)) {
               outerScrollWheelRef.current.reset();
               pauseBackgroundWarmupForInput();
              p.scrollByDelta(deltaY);
              return;
            }
             // Scroll boundary only: protect against reverse bounce for 250ms.
             if (dir === scrollReverseDirRef.current && Date.now() < scrollReverseLockUntilRef.current) {
              outerScrollWheelRef.current.reset();
              return;
            }
            // 同向连续换章微防抖（150ms）
            if (Date.now() < sameDirThrottleUntilRef.current) {
              outerScrollWheelRef.current.reset();
              return;
            }
            const direction = outerScrollWheelRef.current.push(deltaY);
            if (direction === null) return;
             scrollReverseDirRef.current = -direction as 1 | -1;
             scrollReverseLockUntilRef.current = Date.now() + 250;
            sameDirThrottleUntilRef.current = Date.now() + 150;
            event.preventDefault();
             routeWheelTurn(direction, "reader");
            return;
          }
          // visibility:hidden 或章边联动 pointer-events:none 时滚轮会命中外层；
          // 统一按 deltaMode 折算像素，避免行模式鼠标滚轮卡滞或被双累加器拆分。
          const deltaY = normalizeWheelDeltaY(
            event.deltaY,
            event.deltaMode,
            readerContainerRef.current?.clientHeight ?? 600,
          );
          const direction = outerWheelRef.current.push(deltaY);
          if (direction === null) return;
          event.preventDefault();
           routeWheelTurn(direction, "reader");
        }}
      style={
        book.fixedLayout && vp
          ? {
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 12,
            }
          : undefined
      }
    >
      {(book.fixedLayout || settings.preloadNextChapter === true || activeFrame === "primary") && (
        <iframe
          sandbox="allow-same-origin"
          ref={primaryIframeRef}
          title={activeFrame === "primary" ? "chapter" : "preloaded chapter"}
          style={
            book.fixedLayout && vp
              ? {
                  position: "relative",
                  inset: "auto",
                  width: "auto",
                  height: "auto",
                  aspectRatio: `${vp.w} / ${vp.h}`,
                  maxWidth: "100%",
                  maxHeight: "100%",
                }
              : activeFrame === "primary"
                ? undefined
                : { visibility: "hidden", zIndex: 0 }
          }
        />
      )}
      {!book.fixedLayout && (settings.preloadNextChapter === true || activeFrame === "secondary") && (
        <iframe
          sandbox="allow-same-origin"
          ref={secondaryIframeRef}
          title={activeFrame === "secondary" ? "chapter" : "preloaded chapter"}
          // It remains layoutable at the exact reader dimensions, but can
          // never become visible or interactive until its prepared slot is
          // promoted after the React spineIndex effect.
          style={activeFrame === "secondary" ? undefined : { visibility: "hidden", zIndex: 0 }}
        />
      )}
      {!book.fixedLayout && (settings.preloadNextChapter === true || activeFrame === "tertiary") && (
        <iframe
          sandbox="allow-same-origin"
          ref={tertiaryIframeRef}
          title={activeFrame === "tertiary" ? "chapter" : "preloaded chapter"}
          style={activeFrame === "tertiary" ? undefined : { visibility: "hidden", zIndex: 0 }}
        />
      )}
      {!book.fixedLayout && (settings.preloadNextChapter === true || activeFrame === "quaternary") && (
        <iframe
          sandbox="allow-same-origin"
          ref={quaternaryIframeRef}
          title={activeFrame === "quaternary" ? "chapter" : "preloaded chapter"}
          style={activeFrame === "quaternary" ? undefined : { visibility: "hidden", zIndex: 0 }}
        />
      )}
      {!book.fixedLayout && (settings.preloadNextChapter === true || activeFrame === "quinary") && (
        <iframe
          sandbox="allow-same-origin"
          ref={quinaryIframeRef}
          title={activeFrame === "quinary" ? "chapter" : "preloaded chapter"}
          style={activeFrame === "quinary" ? undefined : { visibility: "hidden", zIndex: 0 }}
        />
      )}
      {!book.fixedLayout && settings.preloadNextChapter === true && (
        <iframe
          sandbox="allow-same-origin"
          ref={warmupIframeRef}
          title="preloaded chapter"
          style={{ visibility: "hidden", zIndex: 0 }}
        />
      )}
      <div
        ref={visualOverlayRef}
        className="reader-visual-overlay-host"
        aria-hidden="true"
      />
      {!book.fixedLayout && <BookmarkRibbonLayer marks={ribbonMarks} cue={props.bookmarkCue ?? null} layerRef={ribbonLayerRef} />}
      {!props.onBoundarySwipePreview && <div ref={swipeHintRef} className="reader-swipe-hint" aria-hidden="true" />}
      {edgeTurnZoneSpecs(tapRouting).map((zone) => <EdgeTurnZone key={zone.side}
        direction={zone.direction}
        side={zone.sideProp}
        region={zone.region}
        hint={zone.hint}
      />)}
      </div>
    </>
  );
});

/** A16-3：开书预备的上限（屏数为主；图片尺寸接上前字节上限不起作用）。 */
const FRONT_RUN_BUDGET = { maxScreens: 10, maxBytes: 160 * 1024 * 1024 };

export const ReaderView = forwardRef<ReaderHandle, ReaderViewProps>(function ReaderView(props, ref) {
  const [localIdleGate] = useState<InteractionIdleGate | null>(() => (props.idleGate ? null : new InteractionIdleGate()));
  const idleGate = props.idleGate ?? localIdleGate!;
  const [wheelTurnLimiter] = useState(() => new WheelTurnRateLimiter());
  const edgeFeedback = useEdgeTurnFeedbackOwner();
  const host = useRef<HTMLDivElement>(null);
  const motionSurface = useRef<HTMLDivElement>(null);
  const motionGesture = useRef(false);
  const warmDirection = useRef<1 | -1>(1);
  const movingDirection = useRef<1 | -1 | null>(null);
  const hostIntent = useRef(new TurnIntentBuffer());
  const presentationInput = useMemo<NonNullable<ReaderViewProps["presentationInput"]>>(() => ({
    direction(direction) {
      // Never replan a moving track out from under the driver. The seam hold
      // already prevents standby preparation until the new direction wins.
      if (layerSeam.current) {
        movingDirection.current = direction;
        return;
      }
      if (warmDirection.current === direction) return;
      warmDirection.current = direction;
      setClassifiedTick((tick) => tick + 1);
    },
    defer(direction) {
      const buffer = hostIntent.current;
      const epoch = currentEpoch.current;
      if (epoch && buffer.hasDisplayedOnce) buffer.defer(direction, epoch);
      traceHandoff?.({ event: "intent", chapter: latestProps.current.spineIndex, direction,
        reason: buffer.pendingDirection === direction ? "coalesced-until-ready" : "not-retained" });
    },
  }), []);
  useEffect(() => {
    idleGate.setHold("interaction-activity", interactionBusy(), { cooldown: false });
    const unsubscribeActivity = onInteractionBusyChange((busy) => {
      idleGate.setHold("interaction-activity", busy);
    });
    return () => {
      unsubscribeActivity();
      idleGate.endHold("interaction-activity", { cooldown: false });
      idleGate.endHold("layer-seam", { cooldown: false });
      idleGate.endHold("layer-gesture", { cooldown: false });
      if (localIdleGate) idleGate.cancel();
    };
  }, [idleGate, localIdleGate]);
  const [width, setWidth] = useState(0);
  // A13：整图章和短文字章（只读 XHTML 判断）连续成段，两两并排；能否并排由显示确认。
  const imageSpreads = useMemo(() => new SingleLeafSpreads(props.book,
    createLeafChapterClassifier(props.book, (path, signal) => props.server.readTextFor(path, signal))),
  [props.book, props.server]);
  const [imagePlan, setImagePlan] = useState<{
    resolver: SingleLeafSpreads; index: number; spread: SingleLeafSpread | null;
  } | null>(null);
  const requestedSpread = props.settings.readingMode !== "scroll" &&
    props.settings.columnsPerView === 2 && !props.book.fixedLayout;
  // 版式身份变了（窗口高宽、字号、行距、页边距、字体……）：退回过单章的组下次进入时重新确认。
  // 只换主题颜色不影响排版，不算。
  const [height, setHeight] = useState(0);
  const layoutIdentity = buildLayoutIdentityKey(width, height, props.settings, props.userFonts);
  const { book, server, spineIndex, navigation } = props;
  const { id: commandId, explicitEpoch } = navigation;
  const preciseTarget = navigationPreciseTarget(navigation);
  const preparationScope = useMemo(() => ({ book, server, explicitEpoch, layoutIdentity }), [book, server, explicitEpoch, layoutIdentity]);
  const requestId = preciseTarget?.requestId;
  useLayoutEffect(() => { wheelTurnLimiter.reset(); }, [wheelTurnLimiter, preparationScope, requestId]);
  const priorScope = useRef(preparationScope);
  if (priorScope.current !== preparationScope) {
    priorScope.current = preparationScope;
    warmDirection.current = isBackwardBoundaryNavigation(navigation) ? -1 : 1;
  }
  const navigationEpoch = useMemo(() => ({ preparationScope, spineIndex, commandId, preciseTarget }),
    [preparationScope, spineIndex, commandId, preciseTarget]);
  const currentEpoch = useRef<typeof navigationEpoch | null>(navigationEpoch);
  currentEpoch.current = navigationEpoch;
  // 层间联动：当前显示与相邻预备层一起移动；落定后提交换章，由预备层接管（见 adoptedFor）。
  // 记下联动当时的计划与轨道元素：运动期间绝不重规划而卸载轨道上的任意层。
  const layerSeam = useRef<{
    epoch: typeof navigationEpoch;
    plan: PresentationPlan;
    pair: SingleLeafSpread | null;
    warmDirection: 1 | -1;
    seam: ChapterSeam; external: ExternalSeam; revealed: HTMLElement[]; tracked: ReaderHandle[]; host: HTMLElement;
    landed: boolean; landedIndex: number; intent: TurnIntentBuffer;
    landedWatchdog: ReturnType<typeof setTimeout> | null;
  } | null>(null);
  const deferredReplan = useRef(false);
  const currentBook = useRef(imageSpreads);
  if (currentBook.current !== imageSpreads) {
    currentBook.current = imageSpreads;
    hostIntent.current = new TurnIntentBuffer();
  }
  useLayoutEffect(() => {
    currentEpoch.current = navigationEpoch;
    hostIntent.current.bind(navigationEpoch);
    return () => { if (currentEpoch.current === navigationEpoch) currentEpoch.current = null; };
  }, [navigationEpoch]);
  useLayoutEffect(() => {
    if (props.inputPaused || props.tabSuspended) hostIntent.current.clear();
  }, [props.inputPaused, props.tabSuspended]);
  const previousImageLayout = useRef(layoutIdentity);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    setWidth(element.clientWidth);
    setHeight(element.clientHeight);
    const observer = new ResizeObserver(() => {
      setWidth(element.clientWidth);
      setHeight(element.clientHeight);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!requestedSpread) return;
    if (previousImageLayout.current !== layoutIdentity) {
      imageSpreads.retryRejected();
      previousImageLayout.current = layoutIdentity;
      setImagePlan(null);
    }
    const controller = new AbortController();
    void imageSpreads.resolve(props.spineIndex, controller.signal).then((spread) => {
      if (!controller.signal.aborted) setImagePlan({ resolver: imageSpreads, index: props.spineIndex, spread });
    }, () => {
      // Ordinary chapter loading owns resource/parse errors. Never turn a
      // failed classification into a permanently cached "not an image".
      if (!controller.signal.aborted) setImagePlan({ resolver: imageSpreads, index: props.spineIndex, spread: null });
    });
    return () => controller.abort();
  }, [imageSpreads, props.spineIndex, explicitEpoch, requestedSpread, layoutIdentity]);
  const effectiveImageGapPx =
    props.settings.spreadGapMode === "auto" ? DEFAULT_PAGE_GAP_PX : props.settings.gapPx;
  const imageGeometry = resolveLegacyPagedGeometry(Math.max(0, width -
    (props.settings.pageMarginsPx?.left ?? 0) - (props.settings.pageMarginsPx?.right ?? 0)), effectiveImageGapPx, 2);
  const cachedPair = imageSpreads.peek(props.spineIndex);
  const planned = cachedPair !== undefined ? cachedPair : imagePlan?.resolver === imageSpreads &&
    imagePlan.index === props.spineIndex ? imagePlan.spread : null;
  const pair = requestedSpread && imageGeometry.columns === 2 ? planned : null;
  // A16：会显示为 A13 并排组的相邻章换的是另一种视图，章边联动不进入；分类未知时也不进入。
  const spreadsShown = requestedSpread && imageGeometry.columns === 2;
  // 只在章边联动可能发生时（高性能预读 + 滑动/覆盖动画）才多分类前后章，普通模式不增加读取。
  // 覆盖模式同样要提前分类：seamTargetEligible 会把未分类的邻章当成不可联动，既不预读也不接联动，
  // 第一次到章边就只能退回普通换章（表现为滑动/落位动画），落定后再来回才恢复覆盖。
  const seamTurnAnimation = normalizeTurnAnimation(props.settings.turnAnimation);
  const seamTurnPossible = props.settings.preloadNextChapter === true && props.settings.seamlessChapterTurn === true &&
    (seamTurnAnimation === "slide" || seamTurnAnimation === "cover") && !prefersReducedMotion();
  const [classifiedTick, setClassifiedTick] = useState(0);
  const bumpClassified = useCallback(() => {
    if (layerSeam.current) {
      deferredReplan.current = true;
      return;
    }
    setClassifiedTick((tick) => tick + 1);
  }, []);
  // A13-2：章边拼接只在普通正文之间；A13 并排组是独立边界（配对从它之后重新开始）。
  const chapterFillKind = useCallback((index: number): "ordinary" | "isolated" | undefined => {
    if (!spreadsShown) return "ordinary";
    const spread = imageSpreads.peek(index);
    return spread === undefined ? undefined : spread === null ? "ordinary" : "isolated";
  }, [spreadsShown, imageSpreads]);
  const resolveChapterFillKind = useCallback(async (index: number, signal: AbortSignal): Promise<"ordinary" | "isolated"> => {
    if (!spreadsShown) return "ordinary";
    return await imageSpreads.resolve(index, signal) === null ? "ordinary" : "isolated";
  }, [spreadsShown, imageSpreads]);
  // Keep the paged reader mounted while the initial spread width is measured.
  const stackOn = seamTurnPossible && requestedSpread && (spreadsShown || width === 0);
  // Keep whichever ordinary layer just landed as the resident reader. A
  // reverse seam must not discard that prepared document and reload another.
  const pagedLayerKey = useRef<PagedLayerKey>(PAGED_LAYER);
  const committed = useRef<{ scope: object; plan: PresentationPlan | null; layers: Map<string, number> }>({
    scope: preparationScope, plan: null, layers: new Map(),
  });
  // Keep surviving `.reader-layer` elements in mount order so React never calls
  // `insertBefore` on a mounted layer (which reloads its iframes and flashes).
  const renderedLayerOrder = useRef<string[]>([]);
  // A16-3：开书预备计划。普通层报告的精确叶数只属于这一本书与这一份版式。
  const leafCounts = useRef<{ book: Book | null; layout: string; counts: Map<number, number> }>({ book: null, layout: "", counts: new Map() });
  if (leafCounts.current.book !== props.book || leafCounts.current.layout !== layoutIdentity) {
    leafCounts.current = { book: props.book, layout: layoutIdentity, counts: new Map() };
  }
  const frontRunWaitingRef = useRef(-1);
  const onChapterLeaves = useCallback((index: number, leaves: number) => {
    const store = leafCounts.current;
    if (store.counts.get(index) === leaves) return;
    store.counts.set(index, leaves);
    // 只有开书前置短章计划正在等待该章精确叶数时才触发外层重规划，避免普通正文每切章无谓重渲染整棵视图树。
    if (frontRunWaitingRef.current === index) bumpClassified();
  }, [bumpClassified]);
  const immediateOnly = seamTurnAnimation === "cover" || props.server.mediaCacheBudgetExceeded;
  const runDirection = immediateOnly || !spreadsShown ? 0 : warmDirection.current;
  const nextLinearAfterCurrent = nextLinearIndex(props.book, pair?.right ?? pair?.left ?? props.spineIndex, 1);
  const frontRunNeeded = pair !== null || (nextLinearAfterCurrent >= 0 && imageSpreads.peek(nextLinearAfterCurrent) !== null);
  const frontRun = stackOn && runDirection === 1 && frontRunNeeded ? planFrontRun({
    book: props.book,
    current: pair?.left ?? props.spineIndex,
    direction: 1,
    peek: (index) => index === props.spineIndex && pair ? pair : imageSpreads.peek(index),
    isLeafCandidate: (index) => imageSpreads.peekCandidate(index),
    knownLeaves: (index) => leafCounts.current.counts.get(index),
    // Image dimensions are not wired yet: the screen count bounds the run.
    imageBytes: () => 0,
    budget: FRONT_RUN_BUDGET,
  }) : null;
  const previousPlan = committed.current.scope === preparationScope ? committed.current.plan : null;
  const boundaryEdge = isBoundaryNavigation(navigation) && navigation.target.kind === "boundary"
    ? navigation.target.edge
    : null;
  const incoming = !pair && boundaryEdge !== null
    ? previousPlan?.layers.find((layer) => layer.kind === "paged" && layer.role === "standby" &&
        layer.spineIndex === props.spineIndex && layer.edge === boundaryEdge)
    : undefined;
  const liveSeamEntry = layerSeam.current;
  const frozenSeamPlan = stackOn && liveSeamEntry && liveSeamEntry.epoch === navigationEpoch && liveSeamEntry.pair === pair
    ? liveSeamEntry.plan
    : null;
  if (frozenSeamPlan && liveSeamEntry && warmDirection.current !== liveSeamEntry.warmDirection) {
    deferredReplan.current = true;
  }
  const plan: PresentationPlan | null = frozenSeamPlan ?? (stackOn
    ? planPresentationLayers(props.book, props.spineIndex, pair, (index) => imageSpreads.peek(index), {
      key: incoming ? incoming.key : pagedLayerKey.current,
      warmDirection: props.server.mediaCacheBudgetExceeded ? 0 : warmDirection.current,
      immediateOnly,
      previous: previousPlan?.layers,
      run: frontRun ? { units: frontRun.units, waitingFor: frontRun.waitingFor } : undefined,
      spineIndex: previousPlan ? committed.current.layers.get(pagedLayerKey.current) ?? -1 : -1,
    })
    : null);
  const lookaheadIndex = plan?.lookaheadIndex ?? -1;
  const frontRunWaiting = frontRun?.waitingFor ?? -1;
  frontRunWaitingRef.current = frontRunWaiting;
  const seamTargetEligible = useSeamPreparation({
    book: props.book,
    spineIndex: props.spineIndex,
    spreadsShown,
    seamTurnPossible,
    imageSpreads,
    pair,
    exitIndex: plan?.exitIndex ?? -1,
    lookaheadIndex,
    navigation: navigationEpoch,
    frontRunWaiting,
    revision: classifiedTick,
    onClassified: bumpClassified,
  });
  const tapGeometry = useMemo(() => createReaderTapGeometry(width, props.tapRegions), [width, props.tapRegions]);
  const bookProgression = effectivePageProgression(props.book.pageProgression, props.settings, props.book.fixedLayout);
  // 点击翻页区按本章实际方向映射（竖排书元数据没写方向时与元数据不同）。
  const [flow, setFlow] = useState<{ book: Book; progression: "ltr" | "rtl" } | null>(null);
  const progression = flow?.book === props.book ? flow.progression : bookProgression;
  const onFlowProgression = useCallback((value: "ltr" | "rtl") => {
    setFlow((current) => current?.book === props.book && current.progression === value ? current : { book: props.book, progression: value });
  }, [props.book]);
  const tapRouting = useMemo<ReaderTapRouting | null>(() => props.tapRegions ? {
    device: props.tapRegions.device,
    preferences: props.tapRegions.preferences,
    progression,
    geometry: tapGeometry,
    hostLeft: () => host.current?.getBoundingClientRect().left ?? null,
    hostTop: () => host.current?.getBoundingClientRect().top ?? null,
    feedback: edgeFeedback,
  } : null, [props.tapRegions, progression, tapGeometry, edgeFeedback]);
  // ---- 显示层（仅 stackOn）：每层自己的 handle 与元素；App 的 ref 只转到当前显示 ----
  const layerHandles = useRef(new Map<string, RefObject<ReaderHandle>>());
  const layerElements = useRef(new Map<string, HTMLDivElement>());
  const handleRefFor = (key: string): RefObject<ReaderHandle> => {
    let handleRef = layerHandles.current.get(key);
    if (!handleRef) {
      handleRef = createRef<ReaderHandle>();
      layerHandles.current.set(key, handleRef);
    }
    return handleRef;
  };
  const planRef = useRef(plan);
  planRef.current = plan;
  const trackSource = useRef({ book: props.book, pair, imageSpreads });
  trackSource.current = { book: props.book, pair, imageSpreads };
  const latestProps = useRef(props);
  latestProps.current = props;
  const progressionRef = useRef(progression);
  progressionRef.current = progression;
  const tapRoutingRef = useRef(tapRouting);
  tapRoutingRef.current = tapRouting;
  useImperativeHandle(stackOn ? ref : null, () => new Proxy({} as ReaderHandle, {
    get: (_target, property) => {
      if (layerSeam.current && (property === "nextPage" || property === "prevPage")) {
        return () => {
          idleGate.noteInput();
          seamInput.turn(property === "nextPage" ? 1 : -1);
        };
      }
      if (property === "pageMotionIdle") {
        return () => {
          if (layerSeam.current || idleGate.isHeld("layer-gesture")) return false;
          const handle = layerHandles.current.get(planRef.current?.mainKey ?? PAGED_LAYER)?.current;
          return handle?.pageMotionIdle?.() ?? true;
        };
      }
      const handle = layerHandles.current.get(planRef.current?.mainKey ?? PAGED_LAYER)?.current as
        unknown as Record<PropertyKey, unknown> | null | undefined;
      const value = handle?.[property];
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(handle) : value;
    },
  }), [idleGate]);

  const renderedLayers = plan ? orderPresentationLayers(plan.layers, renderedLayerOrder.current) : null;

  // 上一次提交时各预备层停在哪一章：App 换到其中一层正显示的章时由那一层直接接管。
  useLayoutEffect(() => {
    if (plan && !pair) pagedLayerKey.current = plan.mainKey;
    renderedLayerOrder.current = renderedLayers?.map((layer) => layer.key) ?? [];
    committed.current = {
      scope: preparationScope,
      plan,
      layers: new Map(plan?.layers.map((layer) => [layer.key, layer.spineIndex]) ?? []),
    };
    for (const key of layerHandles.current.keys()) {
      if (!committed.current.layers.has(key)) layerHandles.current.delete(key);
    }
  });
  const adoptedFor = (layer: PresentationLayer, layerProps: ReaderViewProps): AdoptedNavigationCommand | null => {
    const previous = committed.current;
    const cmd = layerProps.navigation;
    if (!stackOn || previous.scope !== preparationScope ||
      navigationPreciseTarget(cmd)) return null;
    const lastIndex = previous.layers.get(layer.key);
    // Retiring a visible pair can select its other leaf as the return edge. Both leaves already exist.
    const parkedPair = layer.kind === "pair" && layer.role === "standby" && lastIndex !== undefined &&
      layerHandles.current.get(layer.key)?.current?.seamReady?.("end");
    if (lastIndex !== layer.spineIndex && !parkedPair) return null;
    // Claim both main->standby and standby->main at the already displayed
    // edge. In particular a ready chapter end must not flash its first page.
    if (layer.kind === "paged") {
      if (cmd.target.kind !== "boundary" || cmd.settled) return null;
      const edge = cmd.target.edge;
      const parked = previous.plan?.layers.find((candidate) => candidate.key === layer.key);
      const preparedEdge = parked?.kind === "paged" && parked.role === "standby" && parked.edge === edge;
      if (!preparedEdge && !layerHandles.current.get(layer.key)?.current?.seamReady?.(edge)) return null;
    }
    return { spineIndex: layer.spineIndex, commandId: cmd.id };
  };

  const layerSeamWheel = useRef(new WheelTurnAccumulator());
  const [seamInput] = useState(() => new SeamGestureInput({
    live: () => layerSeam.current,
    progression: () => progressionRef.current,
    previewCurrent: (dx) => layerHandles.current.get(planRef.current?.mainKey ?? PAGED_LAYER)?.current?.previewSwipe?.(dx),
    turnCurrent: (direction) => {
      const current = layerHandles.current.get(planRef.current?.mainKey ?? PAGED_LAYER)?.current;
      if (direction === 1) current?.nextPage();
      else current?.prevPage();
    },
    pending: (direction) => {
      const moving = layerSeam.current;
      const intent = moving?.intent ?? hostIntent.current;
      if (moving && intent.pendingDirection !== direction) {
        traceHandoff?.({ event: "intent", chapter: moving.epoch.spineIndex, direction: direction ?? undefined,
          reason: direction === null ? "seam-reservation-cancelled" : "seam-reservation" });
      }
      if (direction === null) intent.clear();
      else intent.defer(direction);
    },
  }));
  const clearLayerSeam = useCallback((allowReturnReplay = false): void => {
    const entry = layerSeam.current;
    const latestDirection = movingDirection.current;
    const needsReplan = deferredReplan.current;
    movingDirection.current = null;
    deferredReplan.current = false;
    layerSeamWheel.current.reset();
    if (!entry) {
      motionGesture.current = false;
      idleGate.endHold("layer-gesture", { cooldown: false });
      idleGate.endHold("layer-seam", { cooldown: false });
      seamInput.cancel();
      return;
    }
    layerSeam.current = null;
    if (entry.landedWatchdog) clearTimeout(entry.landedWatchdog);
    const p = latestProps.current;
    const epoch = currentEpoch.current;
    const handoff = entry.landed && entry.epoch.preparationScope === epoch?.preparationScope &&
      !epoch.preciseTarget && entry.landedIndex === p.spineIndex && !p.inputPaused && !p.tabSuspended;
    const keepInput = handoff || (allowReturnReplay && epoch === entry.epoch);
    if (keepInput && latestDirection !== null) presentationInput.direction(latestDirection);
    if (needsReplan && !handoff && epoch === entry.epoch) setClassifiedTick((tick) => tick + 1);
    const pending = entry.intent.pendingDirection;
    if (pending !== null && keepInput && epoch) {
      // The single overflow reservation is transferred only by this seam's
      // validated landing. Subsequent blocked wheel input uses the same slot.
      hostIntent.current.bind(epoch);
      hostIntent.current.defer(pending, epoch);
    }
    if (!handoff) {
      motionGesture.current = false;
      idleGate.endHold("layer-gesture");
      seamInput.cancel();
    }
    entry.seam.dispose();
    for (const element of entry.revealed) delete element.dataset.seamReveal;
    for (const handle of entry.tracked) handle.revealTrack?.(null);
    delete entry.host.dataset.chapterSeam;
    idleGate.endHold("layer-seam");
  }, [idleGate, presentationInput, seamInput]);
  // A valid handoff keeps a finger already down on the stationary surface.
  // Replay only after the new reader acknowledges actual display-ready.
  const promoteInput = useCallback((): void => {
    const epoch = currentEpoch.current;
    if (!epoch || layerSeam.current || latestProps.current.inputPaused || latestProps.current.tabSuspended) return;
    seamInput.promoted();
    const pending = hostIntent.current.markReady(epoch);
    if (pending !== null) seamInput.turn(pending);
  }, [seamInput]);
  const externalSeam = useCallback((direction: 1 | -1): ExternalSeam | null => {
    const live = layerSeam.current;
    if (live && !live.seam.done) return { ...live.external, fresh: false };
    const current = planRef.current;
    const epoch = currentEpoch.current;
    if (!current || !epoch) return null;
    const targetKey = direction === 1 ? current.nextKey : current.prevKey;
    const targetIndex = direction === 1 ? current.nextIndex : current.prevIndex;
    if (targetIndex < 0) {
      presentationInput.direction(direction);
      return null;
    }
    const target = targetKey && targetKey !== current.mainKey ? layerHandles.current.get(targetKey)?.current : null;
    if (!targetKey || !target?.seamReady?.(direction === 1 ? "start" : "end")) {
      presentationInput.direction(direction);
      traceHandoff?.({ event: "seam-fallback", chapter: latestProps.current.spineIndex, target: targetIndex, direction,
        reason: targetKey ? "target-not-ready" : "no-standby" });
      return null;
    }
    const mainElement = layerElements.current.get(current.mainKey);
    const targetElement = layerElements.current.get(targetKey);
    const hostElement = host.current;
    const width = hostElement?.clientWidth ?? 0;
    if (!mainElement || !targetElement || !hostElement || !(width > 0)) {
      presentationInput.direction(direction);
      return null;
    }
    const origin = latestProps.current.spineIndex;
    const source = trackSource.current;
    const motion = normalizeTurnAnimation(latestProps.current.settings.turnAnimation) === "cover" ? "cover" : "slide";
    const { screens, at, elements: trackElements } = presentationSeamTrack({
      motion, direction, plan: current, book: source.book, pair: source.pair, spineIndex: latestProps.current.spineIndex,
      targetKey, targetIndex, peek: index => source.imageSpreads.peek(index),
      ready: (key, edge) => layerHandles.current.get(key)?.current?.seamReady?.(edge) === true,
      inner: (key, dir) => layerHandles.current.get(key)?.current?.trackChain?.(dir) ?? null,
      layerElement: key => layerElements.current.get(key),
    });
    idleGate.beginHold("layer-seam");
    let seam: ChapterSeam | null = null;
    try {
      seam = new ChapterSeam({
        direction,
        current: trackElements[at],
        neighbor: trackElements[at + direction],
        track: trackElements,
        motion,
        width,
        progression: progressionRef.current,
        touch: prefersCoarsePointer(),
        handoff: true,
        onSettled: (landed) => {
          const entry = layerSeam.current;
          if (!entry || entry.seam !== seam || currentEpoch.current !== epoch) return;
          const screen = landed && seam.settledScreen !== null ? screens[seam.settledScreen] : null;
          traceHandoff?.({ event: "seam-settle", chapter: origin, target: screen?.spineIndex, direction,
            reason: screen ? undefined : "returned" });
          if (!screen) {
            clearLayerSeam(true);
            queueMicrotask(() => { if (currentEpoch.current === epoch) promoteInput(); });
            return;
          }
          entry.landed = true;
          entry.landedIndex = screen.spineIndex;
          if (movingDirection.current !== null) warmDirection.current = movingDirection.current;
          const landedLayer = current.layers.find((layer) => layer.key === screen.key);
          if (landedLayer?.kind === "paged") pagedLayerKey.current = landedLayer.key;
          // 停在普通层里隔着的一章：先由该层就地接任，再记作它已显示这一章，App 换章时直接接管。
          if (screen.inner && landedLayer && layerHandles.current.get(landedLayer.key)?.current?.landTrack?.(screen.spineIndex)) {
            committed.current.layers.set(landedLayer.key, screen.spineIndex);
          }
          if (entry.landedWatchdog) clearTimeout(entry.landedWatchdog);
          entry.landedWatchdog = setTimeout(() => {
            if (layerSeam.current !== entry) return;
            traceHandoff?.({ event: "seam-fallback", chapter: origin, target: screen.spineIndex, direction,
              reason: "commit-not-acknowledged" });
            clearLayerSeam();
          }, LAYER_COMMIT_BUDGET_MS);
          latestProps.current.onRequestChapter(screen.spineIndex, screen.atEnd ? { atEnd: true } : undefined);
        },
        onFault: (error, targetScreen) => {
          const entry = layerSeam.current;
          if (!entry || entry.seam !== seam || currentEpoch.current !== epoch) return;
          const fallback = targetScreen === null ? null : screens[targetScreen];
          traceHandoff?.({ event: "seam-fallback", chapter: origin, target: fallback?.spineIndex, direction,
            reason: error instanceof Error ? error.message : "animation-fault" });
          clearLayerSeam();
          if (fallback) latestProps.current.onRequestChapter(fallback.spineIndex, fallback.atEnd ? { atEnd: true } : undefined);
        },
      });
    } catch (error) {
      idleGate.endHold("layer-seam", { cooldown: false });
      presentationInput.direction(direction);
      traceHandoff?.({ event: "seam-fallback", chapter: origin, target: targetIndex, direction, reason: "construction" });
      return null;
    }
    // 组层整层揭开；普通层只让轨道上的章各自可见（层本身不揭开、不移动）。
    const revealed = screens.filter((screen) => !screen.inner && screen.key !== current.mainKey)
      .map((screen) => layerElements.current.get(screen.key)!);
    for (const element of revealed) element.dataset.seamReveal = "true";
    const tracked: ReaderHandle[] = [];
    for (const key of new Set(screens.filter((screen) => screen.inner).map((screen) => screen.key))) {
      const handle = layerHandles.current.get(key)?.current;
      if (!handle?.revealTrack) continue;
      handle.revealTrack(screens.filter((screen) => screen.inner && screen.key === key).map((screen) => screen.spineIndex));
      tracked.push(handle);
    }
    hostElement.dataset.chapterSeam = direction === 1 ? "next" : "prev";
    const external: ExternalSeam = {
      seam,
      input: seamInput,
      targetIndex,
      fresh: true,
      cancel: () => {
        const entry = layerSeam.current;
        if (entry?.seam === seam && !entry.landed) clearLayerSeam();
      },
    };
    layerSeam.current = {
      epoch, plan: current, pair: source.pair, warmDirection: warmDirection.current,
      seam, external, revealed, tracked, host: hostElement, landed: false, landedIndex: targetIndex,
      intent: new TurnIntentBuffer(), landedWatchdog: null,
    };
    presentationInput.direction(direction);
    traceHandoff?.({ event: "seam-start", chapter: origin, target: targetIndex, direction });
    return external;
    // Reads only refs; stable for the life of the wrapper.
  }, [idleGate, presentationInput, seamInput, clearLayerSeam, promoteInput]);
  // 层间联动只由这里持有：当前显示换层（落定接管）时同一次提交里撤掉平移，新层已在原位，不闪；
  // 换书/资源、版式几何变化、App 发起的任何导航、暂停输入、卸载（退出本书）都在落定前作废它，
  // 迟到的完成回调因 layerSeam 已清空而无权再请求章节。
  const mainKey = plan?.mainKey ?? null;
  useLayoutEffect(() => clearLayerSeam, [clearLayerSeam, mainKey, navigationEpoch, props.inputPaused, props.tabSuspended]);
  const turnLayerSeamWheel = useCallback((direction: 1 | -1, surface: "motion" | "host") => {
    const { settings, spineIndex } = latestProps.current;
    if (settings.readingMode !== "scroll" && !allowPagedWheelTurn(wheelTurnLimiter, direction, spineIndex, surface)) return;
    presentationInput.direction(direction);
    seamInput.turn(direction);
  }, [wheelTurnLimiter, presentationInput, seamInput]);

  useEffect(() => {
    const surface = motionSurface.current;
    if (!surface) return;
    const removeSwipe = installPagedSwipe(surface, {
      onGestureStart: () => {
        motionGesture.current = Boolean(layerSeam.current) && !latestProps.current.inputPaused;
        if (motionGesture.current) idleGate.beginHold("layer-gesture");
      },
      onGestureEnd: () => {
        // installPagedSwipe 在 touchend 时先触发 onGestureEnd，随后才执行
        // onPreview(null)、shouldIgnore() 与 onNext/onPrev；这里只释放门控，
        // 不得提前清空 motionGesture.current，否则松手预览复位与翻页会丢失。
        idleGate.endHold("layer-gesture");
      },
      shouldIgnore: () => !motionGesture.current || latestProps.current.inputPaused === true,
      onPreview: (dx) => { if (motionGesture.current) seamInput.preview(dx); },
      onNext: () => { idleGate.noteInput(); seamInput.turn(pageAxisSign(progressionRef.current)); },
      onPrev: () => { idleGate.noteInput(); seamInput.turn((-pageAxisSign(progressionRef.current)) as 1 | -1); },
    });
    // The surface becomes hit-testable while a touch that started in a leaf is
    // still ending; that touch's compatibility click lands here. Only an input
    // that went down on this surface is consumed here (see installPlainTap).
    const removeTap = installPlainTap(surface, {
      shouldIgnore: () => latestProps.current.inputPaused === true,
      onTap: (tap) => {
        if (latestProps.current.inputPaused || (!layerSeam.current && !motionGesture.current)) return;
        const routing = tapRoutingRef.current;
        const route = routeHostBlankTurn(routing, tap.clientX, tap.clientY);
        if (route && routing) {
          idleGate.noteInput();
          routing.feedback.hold(edgeFeedbackKeyOf(route.side));
          seamInput.turn(route.direction);
        } else latestProps.current.onPlainTap?.();
      },
    });
    const wheelAcc = layerSeamWheel.current;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || event.deltaY === 0) return;
      traceHandoff?.({ event: "wheel", chapter: latestProps.current.spineIndex, surface: "motion",
        reason: latestProps.current.inputPaused || !layerSeam.current ? "inactive" : undefined });
      if (latestProps.current.inputPaused || latestProps.current.tabSuspended || !layerSeam.current) {
        wheelAcc.reset();
        return;
      }
      const delta = normalizeWheelDeltaY(event.deltaY, event.deltaMode, surface.clientHeight || 600);
      const direction = wheelAcc.push(delta);
      event.preventDefault();
      if (direction === null) return;
      turnLayerSeamWheel(direction, "motion");
    };
    surface.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      surface.removeEventListener("wheel", onWheel);
      wheelAcc.reset();
      removeTap();
      removeSwipe();
      idleGate.endHold("layer-gesture", { cooldown: false });
    };
  }, [idleGate, seamInput, turnLayerSeamWheel]);

  let content;
  if (props.settings.readingMode === "scroll" && !props.book.fixedLayout) {
    content = <ContinuousReaderView {...props} ref={ref} idleGate={idleGate} />;
  } else if (plan && renderedLayers) {
    content = renderedLayers.map((layer) => {
      const main = layer.role === "main";
      const directionalNeighbor = warmDirection.current === 1 ? plan.nextKey : plan.prevKey;
      const layerProps = main ? props : standbyReaderProps(props, layer.spineIndex, layer.kind === "paged" ? layer.edge : "start",
        layer.kind === "paged" ? layer.prepareThrough : undefined);
      const routedProps: ReaderViewProps = {
        ...layerProps,
        wheelTurnLimiter,
        presentationInput: main ? presentationInput : undefined,
        presentationLayout: layoutIdentity,
        presentationHandoff: !main && !props.inputPaused && !props.tabSuspended &&
          (layer.key === directionalNeighbor || layer.key === plan.exitKey),
        onDisplayReady(ticket) {
          if (currentEpoch.current !== navigationEpoch || planRef.current?.mainKey !== plan.mainKey ||
            !planRef.current.layers.some((entry) => entry.key === layer.key && entry.spineIndex === layer.spineIndex)) return;
          if (!main) {
            traceHandoff?.({ event: "target-ready", chapter: props.spineIndex, target: layer.spineIndex });
            return;
          }
          traceHandoff?.({ event: "chapter-commit", chapter: props.spineIndex });
          props.onDisplayReady(ticket);
          queueMicrotask(() => { if (currentEpoch.current === navigationEpoch) promoteInput(); });
        },
      };
      const node = layer.kind === "paged"
        ? <PagedReaderView {...routedProps} ref={handleRefFor(layer.key)}
          idleGate={idleGate}
          onChapterLeaves={seamTurnAnimation === "slide" ? onChapterLeaves : undefined}
          onFlowProgression={main ? onFlowProgression : undefined}
          seamTargetEligible={seamTargetEligible}
          chapterFillKind={chapterFillKind}
          resolveChapterFillKind={resolveChapterFillKind}
          externalSeam={main ? externalSeam : undefined}
          adoptedNavigation={adoptedFor(layer, layerProps)} />
        : <ImageSpreadReaderView {...routedProps} ref={handleRefFor(layer.key)} idleGate={idleGate}
          spread={layer.spread} Page={PagedReaderView}
          externalSeam={main ? externalSeam : undefined}
          adoptedNavigation={adoptedFor(layer, layerProps)}
          onUnsupported={() => {
            imageSpreads.reject(layer.spread);
            if (main) setImagePlan({ resolver: imageSpreads, index: props.spineIndex, spread: null });
            else bumpClassified();
          }} />;
      return <div key={layer.key} className="reader-layer" data-role={layer.role}
        ref={(element) => {
          if (element) layerElements.current.set(layer.key, element);
          else layerElements.current.delete(layer.key);
        }}>{node}</div>;
    });
  } else if (pair) {
    content = <ImageSpreadReaderView key={`${pair.left}:${pair.right}`} {...props} ref={ref}
      spread={pair} Page={PagedReaderView} idleGate={idleGate} presentationLayout={layoutIdentity} wheelTurnLimiter={wheelTurnLimiter}
      onUnsupported={() => {
        imageSpreads.reject(pair);
        setImagePlan({ resolver: imageSpreads, index: props.spineIndex, spread: null });
      }} />;
  } else {
    content = <PagedReaderView {...props} ref={ref} idleGate={idleGate} onFlowProgression={onFlowProgression} wheelTurnLimiter={wheelTurnLimiter}
      seamTargetEligible={seamTargetEligible} chapterFillKind={chapterFillKind}
      resolveChapterFillKind={resolveChapterFillKind} />;
  }
  return <EdgeTurnFeedbackContext.Provider value={edgeFeedback}>
    <ReaderTapRoutingContext.Provider value={tapRouting}>
      <div ref={host} className="reader-presentation-host" onWheel={(event) => {
        if (!plan || event.defaultPrevented || event.ctrlKey || event.metaKey || !event.deltaY ||
          !(event.target instanceof Element) || event.target.closest(".reader, .reader-image-spread, .reader-seam-input")) return;
        traceHandoff?.({ event: "wheel", chapter: props.spineIndex, surface: "host",
          reason: props.inputPaused || props.tabSuspended ? "paused" : undefined });
        if (props.inputPaused || props.tabSuspended) return;
        const delta = normalizeWheelDeltaY(event.deltaY, event.deltaMode, event.currentTarget.clientHeight || 600);
        const direction = layerSeamWheel.current.push(delta);
        if (direction === null) return;
        event.preventDefault();
        if (layerSeam.current) turnLayerSeamWheel(direction, "host");
        else layerHandles.current.get(plan.mainKey)?.current?.wheelTurn?.(direction);
      }}>{content}
        <div ref={motionSurface} className="reader-seam-input" aria-hidden="true" />
      </div>
    </ReaderTapRoutingContext.Provider>
  </EdgeTurnFeedbackContext.Provider>;
});
