/**
 * A16 无缝换章：章边一屏与相邻章首/末屏并排，一起跟手、一起落定。
 *
 * 只在高性能预读开启时使用：相邻章已在缓存槽里排好、显示就绪，这里只负责两个
 * iframe 的合成层平移，不加载章节、不提交进度。落定在相邻章后由宿主走既有的
 * 换章提交与缓存升格；弹回则撤掉平移，当前章不变。
 *
 * 位置沿用运动会话的“阅读偏移”：两屏 offsets = [0, W]，按阅读顺序第 0 屏是前一章的
 * 边屏（lead），第 1 屏是后一章的边屏（trail）。前进时当前章是 lead，后退时当前章是
 * trail。lead 平移 −s·p，trail 平移 s·(W−p)，s 为阅读方向（RTL 为 −1）。
 */
import { holdInteractionBusy } from "../platform/cloudSyncActivity";
import {
  buildSettleMotionKeyframes,
  desktopSettlePlan,
  PageMotionSession,
  settlePlan,
  type InterruptResult,
  type MotionSample,
  type PageMotionDriver,
  type SettlePlan,
} from "../render/pageMotion";
import { pageAxisSign, type PageProgression } from "../render/pagedDirection";
import { expediteChapterHandoff } from "../render/chapterHandoffMotion";
import { flipFrames, LIFT_DEGREES, perspective, readFlipProgress, spineLight } from "../render/bookFlipSurface";
import type { OverlayMotion } from "../render/settings";
import { surfaceBackground } from "./readerSurfaceBackground";

/** A cross-layer discrete handoff leaves time for display promotion within 200ms. */
const HANDOFF_SETTLE_MS = 150;
const MAX_SETTLE_MS = 560;
const SETTLE_GRACE_MS = 50;
/** Time for the host to acknowledge a cross-layer chapter request, not to lay it out. */
export const LAYER_COMMIT_BUDGET_MS = 200;
const COVER_SHADOW_ATTR = "data-cover-shadow";
const COVER_SHADOW_WIDTH_PX = 28;
const COVER_SHADOW_GRADIENT_NEXT =
  "linear-gradient(to right, rgba(0, 0, 0, 0.24), rgba(0, 0, 0, 0.07) 45%, transparent)";
const COVER_SHADOW_GRADIENT_PREV =
  "linear-gradient(to left, rgba(0, 0, 0, 0.24), rgba(0, 0, 0, 0.07) 45%, transparent)";

type SeamElement = HTMLElement;

function isTransparent(value: string): boolean {
  return !value || value === "transparent" || value === "rgba(0, 0, 0, 0)";
}

/** Independent chapter iframes turn as whole sheets, never cloned browsing contexts. */
export type SeamMotion = "slide" | OverlayMotion;

/**
 * 若干屏的同步平移；与章内 TransformPageMotion 同一套中断/收尾约定。屏按阅读顺序排列，
 * 第 k 屏平移 s·(k·W − p)（s 为阅读方向，RTL 为 −1），p 为阅读偏移。两屏时即原来的
 * lead（−s·p）与 trail（s·(W−p)）。
 *
 * 覆盖模式只移动当前章那一屏：相邻章停在原位从下方露出，当前章带静态渐变前缘阴影
 * 在合成层滑出（不再使用全屏动态 `filter: brightness()`，避免每帧重算整屏滤镜）；
 * 位置仍是同一阅读偏移，拖动/中断/落定不变。
 */
export class ChapterSeamDriver implements PageMotionDriver {
  private running: Animation[] = [];
  private releaseBusy: (() => void) | null = null;
  private held: number;
  private generation = 0;
  private deadline: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  private readonly sign: 1 | -1;
  private readonly cover: boolean;
  private readonly flip: boolean;
  private readonly flipRestore = new Map<string, string>();
  private readonly origin: number;
  private readonly target: number;
  private readonly physicalNext: boolean;
  private readonly coverRestore: Array<{ screen: SeamElement; background: string }> = [];
  private coverShadowEl: HTMLElement | null = null;

  /** The running seam turn; while one runs, background sync waits. */
  private get animations(): Animation[] {
    return this.running;
  }

  private set animations(next: Animation[]) {
    this.running = next;
    if (next.length > 0 && !this.releaseBusy) this.releaseBusy = holdInteractionBusy();
    else if (next.length === 0 && this.releaseBusy) {
      this.releaseBusy();
      this.releaseBusy = null;
    }
  }

  constructor(
    private readonly screens: readonly SeamElement[],
    private readonly width: number,
    progression: PageProgression,
    initialPosition: number,
    private readonly onFault: (error: unknown) => void,
    motion: SeamMotion = "slide",
    origin = 0,
    private readonly cachedSurfaceBackground: string | null = null,
  ) {
    this.sign = pageAxisSign(progression);
    this.origin = origin;
    this.target = screens.length === 2 ? 1 - origin : -1;
    this.cover = motion !== "slide" && this.target >= 0;
    // Different chapter documents do not share a warmed viewport texture.
    this.flip = (motion === "flip" || motion === "curl") && this.cover;
    this.physicalNext = (this.target > this.origin ? 1 : -1) * this.sign === 1;
    this.held = initialPosition;
    if (this.cover) this.prepareCover();
    this.apply(initialPosition);
  }

  read(): MotionSample {
    if (this.animations.length === 0) return { position: this.held };
    const anchor = this.screens[this.origin];
    if (this.flip) {
      const p = readFlipProgress(anchor, LIFT_DEGREES, this.flipProgress(this.held));
      return { position: (this.origin + (this.target - this.origin) * p) * this.width };
    }
    const value = anchor.ownerDocument.defaultView?.getComputedStyle(anchor).transform;
    if (!value) return { position: this.held };
    const x = value === "none" ? 0 : new DOMMatrixReadOnly(value).m41;
    return { position: this.origin * this.width - x * this.sign };
  }

  interrupt(): InterruptResult {
    const sample = this.read();
    ++this.generation;
    clearTimeout(this.deadline);
    const previous = this.animations;
    this.animations = [];
    // 先写同位置的底层样式再撤动画呈现，同一任务内完成，不跳到旧目标。
    this.held = sample.position;
    this.apply(sample.position);
    for (const animation of previous) animation.cancel();
    return { kind: "held", sample };
  }

  write(position: number): void {
    if (this.disposed) return;
    this.held = position;
    this.apply(position);
  }

  animateTo(position: number, plan: SettlePlan, done: () => void): void {
    if (this.disposed) return;
    const from = this.held;
    const ticket = ++this.generation;
    if (plan.durationMs <= 0) {
      this.held = position;
      this.apply(position);
      done();
      return;
    }
    const buildFrames: typeof buildSettleMotionKeyframes = this.flip ? flipFrames : buildSettleMotionKeyframes;
    const { samples, timing } = buildFrames(from, position, plan);
    const frames: Keyframe[][] = this.screens.map(() => []);
    const shadowFrames: Keyframe[] = [];
    for (const sample of samples) {
      this.screens.forEach((_, index) => {
        const frame: Keyframe = this.cover && index === this.target
          ? { transform: this.transform(index, index * this.width) }
          : { transform: this.transform(index, sample.position) };
        if (sample.offset !== undefined) frame.offset = sample.offset;
        if (sample.easing !== undefined) frame.easing = sample.easing;
        frames[index].push(frame);
      });
      if (this.coverShadowEl) {
        const frame: Keyframe = this.flip ? { opacity: spineLight(this.flipProgress(sample.position), false) }
          : { transform: this.shadowTransform(sample.position) };
        if (sample.offset !== undefined) frame.offset = sample.offset;
        if (sample.easing !== undefined) frame.easing = sample.easing;
        shadowFrames.push(frame);
      }
    }
    const animations: Animation[] = [];
    try {
      // 同一任务内创建并绑定同一 timeline startTime：各段动画同帧起步，零 pending 重复帧。
      this.screens.forEach((screen, index) => animations.push(screen.animate(frames[index], timing)));
      if (this.coverShadowEl && typeof this.coverShadowEl.animate === "function") {
        animations.push(this.coverShadowEl.animate(shadowFrames, timing));
      }
      const timelineNow = animations[0]?.timeline?.currentTime;
      if (typeof timelineNow === "number" && Number.isFinite(timelineNow)) {
        for (const animation of animations) animation.startTime = timelineNow;
      }
    } catch (error) {
      // 只建成一部分时先收回；宿主在 onFault 里撤销整个联动（此后 done 不再有效）。
      for (const animation of animations) animation.cancel();
      for (const animation of animations) void animation.finished.catch(() => {});
      this.onFault(error);
      return;
    }
    this.animations = animations;
    const fail = (error: unknown) => {
      if (this.disposed || ticket !== this.generation) return;
      ++this.generation;
      clearTimeout(this.deadline);
      this.animations = [];
      for (const animation of animations) animation.cancel();
      this.onFault(error);
    };
    this.deadline = setTimeout(() => fail(new Error("Chapter seam settlement exceeded its budget")),
      plan.durationMs + SETTLE_GRACE_MS);
    void Promise.all(animations.map((animation) => animation.finished)).then(() => {
      if (this.disposed || ticket !== this.generation) return;
      clearTimeout(this.deadline);
      this.held = position;
      this.apply(position);
      this.animations = [];
      for (const animation of animations) animation.cancel();
      done();
    }, fail);
  }

  /** A further turn already needs the next track. Finish this hand-off without jumping the visible strip. */
  expediteLanding(): void {
    expediteChapterHandoff(this.animations);
  }

  /** 撤掉各屏的平移（交还给正常的单层显示）。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    ++this.generation;
    clearTimeout(this.deadline);
    for (const animation of this.animations) animation.cancel();
    this.animations = [];
    if (this.coverShadowEl) {
      try {
        if (typeof this.coverShadowEl.remove === "function") this.coverShadowEl.remove();
        else this.coverShadowEl.parentNode?.removeChild(this.coverShadowEl);
      } catch {
        // Ignore already-detached nodes.
      }
      this.coverShadowEl = null;
    }
    for (const screen of this.screens) {
      screen.style.removeProperty("transform");
      if (!this.cover) continue;
      screen.style.removeProperty("z-index");
      screen.removeAttribute?.(COVER_SHADOW_ATTR);
    }
    // 页面底色可能来自阅读器的视觉滤镜；只撤掉本次叠加的部分（不触碰 filter）。
    for (const entry of this.coverRestore) {
      if (entry.background) entry.screen.style.setProperty("background-color", entry.background);
      else entry.screen.style.removeProperty("background-color");
    }
    this.coverRestore.length = 0;
    const moving = this.screens[this.origin];
    for (const [name, value] of this.flipRestore) {
      if (value) moving.style.setProperty(name, value);
      else moving.style.removeProperty(name);
    }
  }

  private flipProgress(position: number): number {
    return (position / this.width - this.origin) / (this.target - this.origin);
  }

  private transform(index: number, position: number): string {
    if (this.flip && index === this.origin) {
      const angle = (this.physicalNext ? -1 : 1) * LIFT_DEGREES * this.flipProgress(position);
      return `perspective(${perspective}) rotateY(${angle}deg)`;
    }
    return `translate3d(${this.sign * (index * this.width - position)}px, 0, 0)`;
  }

  private shadowTransform(position: number): string {
    const movingX = this.sign * (this.origin * this.width - position);
    const edgeOffset = this.physicalNext ? this.width : -COVER_SHADOW_WIDTH_PX;
    return `translate3d(${movingX + edgeOffset}px, 0, 0)`;
  }

  /** 覆盖模式：当前章与静态渐变前缘阴影同步滑出，相邻章停在原位且不改 filter。 */
  private apply(position: number): void {
    if (this.cover) {
      this.screens[this.origin].style.setProperty("transform", this.transform(this.origin, position));
      this.screens[this.target].style.setProperty("transform", this.transform(this.target, this.target * this.width));
      if (this.coverShadowEl) {
        if (this.flip) this.coverShadowEl.style.setProperty("opacity", String(spineLight(this.flipProgress(position), false)));
        else this.coverShadowEl.style.setProperty("transform", this.shadowTransform(position));
      }
      return;
    }
    this.screens.forEach((screen, index) => screen.style.setProperty("transform", this.transform(index, position)));
  }

  /** 覆盖模式只在开始时摆一次：层级、页面底色与静态渐变前缘阴影层（零动态 brightness()）。 */
  private prepareCover(): void {
    const moving = this.screens[this.origin];
    const revealed = this.screens[this.target];
    const page = this.cachedSurfaceBackground || surfaceBackground(moving, ".reader") || "#fff";
    const side = this.physicalNext ? "next" : "prev";
    for (const screen of [moving, revealed]) {
      this.coverRestore.push({
        screen,
        background: screen.style.getPropertyValue("background-color"),
      });
    }
    moving.style.setProperty("z-index", "2");
    revealed.style.setProperty("z-index", "1");
    if (isTransparent(moving.style.getPropertyValue("background-color"))) moving.style.setProperty("background-color", page);
    if (isTransparent(revealed.style.getPropertyValue("background-color"))) revealed.style.setProperty("background-color", page);
    moving.setAttribute?.(COVER_SHADOW_ATTR, side);
    if (this.flip) {
      for (const key of ["transform-origin", "backface-visibility"]) {
        this.flipRestore.set(key, moving.style.getPropertyValue(key));
      }
      moving.style.setProperty("transform-origin", this.physicalNext ? "left center" : "right center");
      moving.style.setProperty("backface-visibility", "hidden");
    }

    const doc = moving.ownerDocument;
    const host = moving.parentElement;
    if (doc && host && typeof doc.createElement === "function" && typeof host.appendChild === "function") {
      const shadow = doc.createElement("div");
      shadow.className = "reader-cover-seam-shadow";
      shadow.setAttribute(COVER_SHADOW_ATTR, side);
      shadow.setAttribute("aria-hidden", "true");
      shadow.style.setProperty("position", "absolute");
      shadow.style.setProperty("top", "0");
      shadow.style.setProperty("bottom", "0");
      shadow.style.setProperty(this.flip && !this.physicalNext ? "right" : "left", "0");
      shadow.style.setProperty("width", this.flip ? "22%" : `${COVER_SHADOW_WIDTH_PX}px`);
      shadow.style.setProperty("z-index", this.flip ? "1" : "2");
      shadow.style.setProperty("pointer-events", "none");
      shadow.style.setProperty("will-change", this.flip ? "opacity" : "transform");
      shadow.style.setProperty(
        "background",
        this.physicalNext ? COVER_SHADOW_GRADIENT_NEXT : COVER_SHADOW_GRADIENT_PREV,
      );
      host.appendChild(shadow);
      this.coverShadowEl = shadow;
    }
  }
}

export interface ChapterSeamOptions {
  /** 1 = 去下一章（当前章是 lead），-1 = 去上一章（当前章是 trail）。 */
  direction: 1 | -1;
  current: SeamElement;
  neighbor: SeamElement;
  /** 多屏轨道（外层显示层）：按阅读顺序排列的各屏，含 current；neighbor 是 direction 一侧
   * 的第一屏。不给时只有 current 与 neighbor 两屏。覆盖模式只用当前章与相邻章两屏。 */
  track?: readonly SeamElement[];
  /** 一屏宽（单页或双页都是整个视口宽）。 */
  width: number;
  progression: PageProgression;
  /** 触屏用松手曲线，桌面用与章内相同的缓出。 */
  touch: boolean;
  handoff?: boolean;
  /** 章边联动的呈现；默认沿用滑动。 */
  motion?: SeamMotion;
  /** 宿主已缓存的纸面底色（覆盖模式跳过首帧 getComputedStyle）。 */
  surfaceBackground?: string | null;
  /** 落定：landed=true 停在别的屏（见 settledScreen），false 回到当前章。 */
  onSettled(landed: boolean): void;
  onFault(error: unknown, targetScreen: number | null): void;
}

export type SeamTurnResult = "moving" | "beyond" | "duplicate";

/**
 * 一次章边联动。拖动、点按、反向与打断全部沿用 PageMotionSession 的票据语义。
 * 两屏时一次最多跨一个章节边界；多屏轨道上，运动中的新命令直接改去更远的已备好屏，
 * 与章内连续翻页相同，只在最后停下时落定一次。
 */
export class ChapterSeam {
  readonly direction: 1 | -1;
  private readonly session: PageMotionSession;
  private readonly driver: ChapterSeamDriver;
  private readonly currentPage: number;
  private readonly screenCount: number;
  private dragBase = 0;
  private finished = false;
  private landedOn: number | null = null;

  constructor(private readonly options: ChapterSeamOptions) {
    this.direction = options.direction;
    const width = options.width;
    const motion = options.motion ?? "slide";
    // 覆盖模式只有“当前章滑出、相邻章露出”两层；多屏轨道不参与，避免第三层从下方透出。
    const screens = motion !== "slide"
      ? (options.direction === 1 ? [options.current, options.neighbor] : [options.neighbor, options.current])
      : options.track ?? (options.direction === 1
        ? [options.current, options.neighbor] : [options.neighbor, options.current]);
    this.currentPage = screens.indexOf(options.current);
    if (this.currentPage < 0 || !screens.includes(options.neighbor)) throw new Error("seam track lacks its own screens");
    this.screenCount = screens.length;
    const start = this.currentPage * width;
    this.driver = new ChapterSeamDriver(screens, width, options.progression, start, (error) => this.fault(error),
      motion, this.currentPage, options.surfaceBackground ?? null);
    this.session = new PageMotionSession(
      this.driver,
      screens.map((_, index) => index * width),
      this.currentPage,
      (page) => this.settled(page),
      (sample) => this.settled(Math.max(0, Math.min(this.screenCount - 1, Math.round(sample.position / width)))),
      (distance, velocity) => {
        const plan = options.touch ? settlePlan(distance, velocity, width) : desktopSettlePlan(distance, width);
        // An over-budget settle falls back to the existing cubic; shortening
        // a sampled curve itself would leave its final keyframe short of the target.
        if (plan.durationMs > MAX_SETTLE_MS || (options.handoff && !options.touch && plan.durationMs > HANDOFF_SETTLE_MS)) {
          return { ...desktopSettlePlan(distance, width), durationMs: options.handoff && !options.touch ? HANDOFF_SETTLE_MS : MAX_SETTLE_MS };
        }
        return plan;
      },
    );
  }

  /** 落定在哪一屏（轨道下标）；未落定或回到当前屏时为 null。 */
  get settledScreen(): number | null {
    return this.landedOn;
  }

  /** 拖动或动画进行中（idle 只在构造后、被接手前短暂出现）。 */
  get moving(): boolean {
    const kind = this.session.state.kind;
    return kind === "dragging" || kind === "settling";
  }

  get done(): boolean {
    return this.finished;
  }

  /** 横向意图成立（含打断进行中的联动）；返回拖动票据。 */
  beginDrag(direction: 1 | -1): number | null {
    if (this.finished) return null;
    const result = this.session.beginDrag(direction);
    if (result.kind !== "dragging") return null;
    this.dragBase = result.sample.position;
    return result.ticket;
  }

  /** dx 为逻辑横向位移（负 = 前进），与章内拖动同一约定。 */
  drag(ticket: number, dx: number): void {
    this.session.drag(ticket, this.dragBase - dx);
  }

  /** 松手：direction 0 回起点屏，±1 去相邻屏；返回是否接住了该拖动。 */
  release(ticket: number, direction: -1 | 0 | 1, velocity: number | null): boolean {
    const state = this.session.state;
    if (state.kind !== "dragging" || state.ticket !== ticket) return false;
    return this.session.releaseDrag(ticket, state.originPage + direction, velocity) !== null;
  }

  /** A fresh gesture may request the screen beyond the prepared track. */
  releaseWouldOverflow(ticket: number, direction: 1 | -1): boolean {
    const state = this.session.state;
    return state.kind === "dragging" && state.ticket === ticket &&
      (state.originPage + direction < 0 || state.originPage + direction > this.screenCount - 1);
  }

  /** 独立翻页命令；"beyond" 表示越过了已备好的屏（宿主可预约到新章里再翻一次）。 */
  turn(inputId: number, direction: 1 | -1): SeamTurnResult {
    if (this.finished) return "beyond";
    const result = this.session.turn(inputId, direction);
    if (result.kind === "moving") return "moving";
    if (result.kind === "duplicate") return "duplicate";
    if (result.kind === "boundary" && this.session.state.kind === "settling") this.driver.expediteLanding();
    return "beyond";
  }

  /** 撤掉平移并结束（落定后升格完成、或被导航/重排/故障打断）。 */
  dispose(): void {
    this.finished = true;
    this.session.dispose();
  }

  private settled(page: number): void {
    if (this.finished) return;
    this.landedOn = page === this.currentPage ? null : page;
    this.options.onSettled(this.landedOn !== null);
  }

  private fault(error: unknown): void {
    const state = this.session.state;
    const target = state.kind === "settling" && state.targetPage !== this.currentPage ? state.targetPage : null;
    this.dispose();
    this.options.onFault(error, target);
  }
}

/**
 * 外层显示层之间的联动（A16 第二阶段：普通视图与 A13 并排组之间）。由外层创建、显示
 * 相邻层并在落定后提交换章；当前显示只用 seam 驱动拖动与命令。
 */
export interface ExternalSeam {
  seam: ChapterSeam;
  /** One input owner across both leaves and the moving presentation surface. */
  input: SeamInputPort;
  targetIndex: number;
  /** 本次调用新建的联动；false 表示接到了已在进行的同一次联动（不能替别人取消）。 */
  fresh: boolean;
  /** 被显式定位、暂停或退出打断：没落定就撤平移、收回相邻层；已落定的交给外层接管。 */
  cancel(): void;
}

export interface SeamInputPort {
  preview(dx: number | null, velocityPxPerMs?: number): void;
  turn(direction: 1 | -1): SeamTurnResult;
}
