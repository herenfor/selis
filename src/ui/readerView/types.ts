import type { Book } from "../../core/types";
import type {
  ChapterPaginator,
  ChapterState,
  FootnotePayload,
  ImageActivationPayload,
  MediaReadingAnchor,
  PreciseNavigationRequest,
  PreciseNavigationStatus,
  ReaderNoteForPaginator,
  ReaderPositionSnapshot,
  ReadingAnchor,
  RestoreReportTicket,
  SelectionContextPayload,
  WithinChapterNavigationOptions,
} from "../../render/paginator";
import type { ResourceServer } from "../../render/resources";
import type { ReaderSettings } from "../../render/settings";
import type { CompiledTextProjection } from "../../render/textProjection/compile";
import type { TextProjectionPreferences } from "../../render/textProjection/types";
import type { ReaderVisualPreferences } from "../../render/visual/readerVisualPreferences";
import {
  classifySettingsChange,
  sameLayoutSettings,
  samePageMargins,
  sameRenderingSettings,
} from "../../render/readerTheme";
import type { SpreadLeafSlot } from "../../render/pagedSpread";
import type { ExtendSelectionPageResult } from "../../render/crossPageSelection";
import type { ChapterSeamCurlSheet } from "../../render/curlPageMotion";
import type { CurlPageSource } from "../../render/readerViewportSnapshot";
import type { InteractionIdleGate } from "../../features/reader-runtime/interactionIdleGate";
import type { AdoptedNavigationCommand, ChapterNavigationCommand } from "../../features/reader-navigation/navigationCommand";
import type { VisibleScreenTarget } from "../../features/reader-runtime/visibleSpreadToc";
import { surfaceBackground } from "../readerSurfaceBackground";
import {
  LIVE_READER_FRAME_NAMES,
  type LiveReaderFrameName,
  type ReaderFrameName,
} from "../readerFramePresentation";
import { PagedLayoutTransactionCoordinator } from "../pagedLayoutTransaction";
import type { WheelTurnRateLimiter } from "../turnIntent";
import type { WheelHitSurface } from "../handoffTrace";
import type { ReaderTapRegionSettings } from "../readerTapRouting";
import type { ScrubToken } from "../readerProgressAxis";
import type { ChapterSeam, ExternalSeam } from "../chapterSeam";
import type { PaginatorSlot } from "../chapterFillCoordinator";
import type { SlideFrame } from "../pagedSlide";
import type { RibbonBookmark, RibbonCue, ScreenBookmarks } from "../bookmarkRibbons";

export interface ReaderHandle {
  /** Carry an ongoing host gesture across prepared-layer promotion. */
  previewSwipe?(dx: number | null, velocityPxPerMs?: number): void;
  commitSwipePreview?(dx: number, velocityPxPerMs?: number): void;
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
  /** Acquire a WebGL2 curl sheet for cross-layer chapter seams (outgoing forward or incoming backward source). */
  takeCurlSheet?(
    source?: CurlPageSource,
    options?: { readonly cacheOnly?: boolean },
  ): ChapterSeamCurlSheet | null;
  /** Expose the active paginator's viewer/progression/offset for backward cross-layer curl rasterization. */
  getCurlSource?(): CurlPageSource | null;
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
  /** Read the current chapter's visible text and screen starting offset for TTS. */
  readTtsChapterText?(options?: {
    readonly skipFootnotes?: boolean;
    readonly rubyMode?: "auto" | "base" | "ruby";
  }): {
    chapterPath: string;
    spineIndex: number;
    lang: string;
    text: string;
    replacements?: readonly { readonly startOffset: number; readonly endOffset: number; readonly spoken: string }[];
    visibleStartOffset: number;
  } | null;
  /** Highlight the spoken TTS sentence and optionally reveal its page/scroll offset. */
  setTtsHighlight?(
    chapterPath: string,
    startOffset: number,
    endOffset: number,
    options?: { reveal?: boolean },
  ): boolean;
  /** Remove only the TTS sentence highlight without moving the reader. */
  clearTtsHighlight?(): void;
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
  externalSeam?(
    direction: 1 | -1,
    options?: { readonly deferIfPreparing?: boolean },
  ): ExternalSeam | "deferred" | null;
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
  /** Outer UI overlays or transitions covering the reader viewport block snapshot capture. */
  snapshotBlocked?: boolean;
  /** True when an image wallpaper sits behind the transparent reader surface. */
  hasPhotoBackground?: boolean;
  /** Opaque revision key of the active reader background media so preset/opacity tweaks invalidate snapshots. */
  backgroundMediaKey?: string;
}

export type ReaderFrame = ReaderFrameName;
export type LiveReaderFrame = LiveReaderFrameName;
export const LIVE_READER_FRAMES = LIVE_READER_FRAME_NAMES;

export interface SlideDragState {
  dir: 1 | -1;
  frame: SlideFrame & { page: number };
  scrollLeft: number;
  samples: Array<{ t: number; x: number }>;
}

export interface MotionDragState {
  ticket: number;
  samples: Array<{ t: number; x: number }>;
}

export interface SeamSessionEntry {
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
  drag: MotionDragState | null;
  pending: 1 | -1 | null;
}

export interface ColdSwipeState {
  direction: 1 | -1;
  offset: number;
  samples: Array<{ t: number; x: number }>;
}

export interface PendingColdCommit {
  offsetPx: number;
  velocityPxPerMs: number;
  consumed: boolean;
}

export interface PagedGateKeys {
  readonly preloadTaskKey: string;
  readonly warmupTaskKey: string;
  readonly prewarmTaskKey: string;
  readonly curlWarmTaskKey: string;
  readonly motionProbeKey: string;
  readonly activityHoldKey: string;
  readonly hiddenHoldKey: string;
  readonly livePreviewHoldKey: string;
  readonly inputPausedHoldKey: string;
  readonly transientHoldKey: string;
  readonly hostGestureHoldKey: string;
  readonly swipePreviewHoldKey: string;
  readonly slideHoldKey: string;
  readonly seamHoldKey: string;
  readonly joinHoldKey: string;
  readonly chapterTurnHoldKey: string;
  readonly turnAnimHoldKey: string;
}

export function createPagedGateKeys(gateScope: string): PagedGateKeys {
  return {
    preloadTaskKey: `${gateScope}:preload`,
    warmupTaskKey: `${gateScope}:warmup`,
    prewarmTaskKey: `${gateScope}:seam-prewarm`,
    curlWarmTaskKey: `${gateScope}:curl-warm`,
    motionProbeKey: `${gateScope}:paginator-motion`,
    activityHoldKey: `${gateScope}:interaction-activity`,
    hiddenHoldKey: `${gateScope}:hidden`,
    livePreviewHoldKey: `${gateScope}:live-preview`,
    inputPausedHoldKey: `${gateScope}:input-paused`,
    transientHoldKey: `${gateScope}:transient`,
    hostGestureHoldKey: `${gateScope}:host-gesture`,
    swipePreviewHoldKey: `${gateScope}:swipe-preview`,
    slideHoldKey: `${gateScope}:slide`,
    seamHoldKey: `${gateScope}:seam`,
    joinHoldKey: `${gateScope}:join`,
    chapterTurnHoldKey: `${gateScope}:chapter-turn`,
    turnAnimHoldKey: `${gateScope}:turn-anim`,
  };
}

/** 按阅读顺序列出 linear spine 下标；高性能预备队列只调度正文章。 */
export function linearSpineIndices(book: Book): number[] {
  const indices: number[] = [];
  for (let i = 0; i < book.spine.length; i += 1) {
    if (book.spine[i].linear) indices.push(i);
  }
  return indices;
}

/** 触屏用松手漂移曲线，鼠标/触控板用桌面缓出（与章内运动同一判断）。 */
export function prefersCoarsePointer(): boolean {
  try {
    return window.matchMedia?.("(pointer: coarse)").matches === true;
  } catch {
    return false;
  }
}

export function parseViewport(vp: string | undefined): { w: number; h: number } | null {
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

export type ActivePaginatorChecker = (slot: PaginatorSlot) => boolean;

/** 预加载开关只影响调度，不属于活动 paginator 的布局身份。 */
export {
  sameRenderingSettings,
  sameLayoutSettings,
  samePageMargins,
  classifySettingsChange,
  PagedLayoutTransactionCoordinator,
};

export type { ChapterPaginator };
