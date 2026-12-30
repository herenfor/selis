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
  settleProgress,
  type InterruptResult,
  type MotionSample,
  type PageMotionDriver,
  type SettlePlan,
} from "../render/pageMotion";
import { unit } from "../render/curl/curlGeometry";
import {
  CURL_DRAG_BEZIER,
  CURL_DRAG_MIN_MS,
  CURL_EXPEDITE_TAIL_MS,
  CURL_TAP_BEZIER,
  CURL_TAP_MIN_MS,
  paintCurlFrame,
  type CurlReleaseContext,
  type ChapterSeamCurlSheet,
} from "../render/curlPageMotion";
import { mountCurlCanvas, type CurlPageSource } from "../render/readerViewportSnapshot";
import { evaluateCubicBezier } from "../render/gesturePhysics";
import { pageAxisSign, type PageProgression } from "../render/pagedDirection";
import { expediteChapterHandoff } from "../render/chapterHandoffMotion";
import {
  flipDragVisualProgress,
  flipFrames,
  flipPerspective,
  invertFlipDragProgress,
  readFlipProgress,
  resolveFlipPlan,
  SINGLE_LIFT_DEGREES,
  spineLight,
} from "../render/bookFlipSurface";
import type { ChapterSeamFlipSurface } from "../render/bookFlipFullBleed";
import type { ChapterSeamCoverSurface } from "../render/coverFullBleed";
import {
  COVER_SHADOW_GRADIENT_NEXT,
  COVER_SHADOW_GRADIENT_PREV,
  COVER_SHADOW_WIDTH_PX,
} from "../render/pageOverlay";
import type { OverlayMotion } from "../render/settings";
import { surfaceBackground } from "./readerSurfaceBackground";

/** A cross-layer discrete handoff leaves time for display promotion within 200ms. */
const HANDOFF_SETTLE_MS = 150;
const MAX_SETTLE_MS = 560;
/** Time for the host to acknowledge a cross-layer chapter request, not to lay it out. */
export const LAYER_COMMIT_BUDGET_MS = 200;
const COVER_SHADOW_ATTR = "data-cover-shadow";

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
interface SeamCurlRun {
  frame: number;
  from: number;
  to: number;
  plan: SettlePlan;
  curve: "tap" | "drag" | "plan";
  duration: number;
  elapsed: number;
  lastNow: number;
  rate: number;
  releasePointer: { readonly anchor: number; readonly current: number } | undefined;
  leafFraction: number;
  done: () => void;
}

export class ChapterSeamDriver implements PageMotionDriver {
  private running: Animation[] = [];
  private curlRun: SeamCurlRun | undefined;
  private releaseBusy: (() => void) | null = null;
  private held: number;
  private generation = 0;
  private disposed = false;
  private readonly sign: 1 | -1;
  private readonly cover: boolean;
  private flip: boolean;
  private readonly flipRestore: Array<() => void> = [];
  private readonly curlRestore: Array<() => void> = [];
  private readonly origin: number;
  private leaf: number;
  private physicalNext: boolean;
  private readonly coverRestore: Array<{ screen: SeamElement; background: string }> = [];
  private coverShadowEl: HTMLElement | null = null;
  private curlSheet: ChapterSeamCurlSheet | null = null;
  private flipSurface: ChapterSeamFlipSurface | null = null;
  private coverSurface: ChapterSeamCoverSurface | null = null;
  private dragged = false;
  private pointer?: { anchor: number; current: number };

  private syncBusy(): void {
    const busy = this.running.length > 0 || this.curlRun !== undefined;
    if (busy && !this.releaseBusy) this.releaseBusy = holdInteractionBusy();
    else if (!busy && this.releaseBusy) {
      this.releaseBusy();
      this.releaseBusy = null;
    }
  }

  /** The running seam turn; while one runs, background sync waits. */
  private get animations(): Animation[] {
    return this.running;
  }

  private set animations(next: Animation[]) {
    this.running = next;
    this.syncBusy();
  }

  private setCurlRun(next: SeamCurlRun | undefined): void {
    this.curlRun = next;
    this.syncBusy();
  }

  get usesWebGLCurl(): boolean {
    return this.curlSheet !== null;
  }

  get usesFullBleedFlip(): boolean {
    return this.flipSurface !== null;
  }

  get usesFullBleedCover(): boolean {
    return this.coverSurface !== null;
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
    curlSheet: ChapterSeamCurlSheet | null = null,
    flipSurface: ChapterSeamFlipSurface | null = null,
    coverSurface: ChapterSeamCoverSurface | null = null,
  ) {
    this.sign = pageAxisSign(progression);
    this.origin = origin;
    this.cover = motion !== "slide" && screens.length === 2;
    this.held = initialPosition;
    if (motion === "curl" && this.cover && curlSheet) {
      flipSurface?.remove();
      coverSurface?.remove();
      this.curlSheet = curlSheet;
      this.flip = false;
      this.leaf = origin;
      this.physicalNext = (this.leaf === 0 ? 1 : -1) * this.sign === 1;
      if (this.prepareCurl(initialPosition)) return;
      // Warm WebGL sheet could not mount/render; fall back seamlessly to flip.
      this.curlSheet = null;
    } else if (curlSheet) {
      curlSheet.release();
    }
    if (motion === "flip" && this.cover && flipSurface) {
      coverSurface?.remove();
      this.flipSurface = flipSurface;
      this.flip = true;
      this.leaf = 0;
      this.physicalNext = this.sign === 1;
      if (this.prepareFullBleedFlip(initialPosition)) return;
      this.flipSurface = null;
    } else if (flipSurface) {
      flipSurface.remove();
    }
    if (motion === "cover" && this.cover && coverSurface) {
      this.coverSurface = coverSurface;
      this.flip = false;
      this.leaf = origin;
      this.physicalNext = (this.leaf === 0 ? 1 : -1) * this.sign === 1;
      if (this.prepareFullBleedCover(initialPosition)) return;
      this.coverSurface = null;
    } else if (coverSurface) {
      coverSurface.remove();
    }
    // Different chapter documents do not share a warmed viewport texture unless provided.
    this.flip = (motion === "flip" || motion === "curl") && this.cover;
    // Screens are in reading order. The earlier chapter is always on top:
    // position 0 is flat, position W is lifted, whichever way we arrive.
    this.leaf = this.flip ? 0 : origin;
    this.physicalNext = (this.leaf === 0 ? 1 : -1) * this.sign === 1;
    if (this.cover) this.prepareCover();
    this.apply(initialPosition);
  }

  setPointerHint(anchor: number, current: number): void {
    if (Number.isFinite(anchor) && Number.isFinite(current)) {
      this.pointer = { anchor: unit(anchor), current: unit(current) };
    }
  }

  private prepareCurl(initialPosition: number): boolean {
    const curl = this.curlSheet;
    if (!curl) return false;
    const earlier = this.screens[0];
    const later = this.screens[1];
    const anchorEl = this.screens[this.origin];
    if (!earlier || !later || !anchorEl) {
      curl.release();
      return false;
    }
    const save = (node: HTMLElement, prop: string) => {
      const prev = node.style.getPropertyValue(prop);
      const prio = node.style.getPropertyPriority(prop);
      this.curlRestore.push(() => {
        if (prev) node.style.setProperty(prop, prev, prio);
        else node.style.removeProperty(prop);
      });
    };
    const backwardSpread = curl.sheet.spread && this.origin === 1;
    const live = backwardSpread ? earlier : later;
    const covered = backwardSpread ? later : earlier;
    save(covered, "visibility");
    save(covered, "opacity");
    save(live, "visibility");
    save(live, "z-index");
    if (curl.pointer) this.pointer = { ...curl.pointer };
    curl.setPointerListener?.((anchor, current) => this.setPointerHint(anchor, current));
    if (!mountCurlCanvas(curl.sheet, anchorEl)) {
      curl.setPointerListener?.(null);
      for (const restore of this.curlRestore) restore();
      this.curlRestore.length = 0;
      curl.release();
      return false;
    }
    live.style.setProperty("visibility", "visible", "important");
    live.style.setProperty("z-index", "1");
    covered.style.setProperty("visibility", "hidden", "important");
    covered.style.setProperty("opacity", "0", "important");
    try {
      this.renderCurlFrame(initialPosition);
      return true;
    } catch {
      curl.setPointerListener?.(null);
      curl.sheet.canvas.remove();
      for (const restore of this.curlRestore) restore();
      this.curlRestore.length = 0;
      curl.release();
      return false;
    }
  }

  private renderCurlFrame(position: number, releaseCtx?: CurlReleaseContext): void {
    const curl = this.curlSheet;
    if (!curl) return;
    const curlP = unit(position / Math.max(1, this.width));
    paintCurlFrame(curl.sheet, curlP, this.sign < 0, this.origin === 0, this.pointer, releaseCtx);
  }

  private paintCurl(position: number, releaseCtx?: CurlReleaseContext): boolean {
    try {
      this.renderCurlFrame(position, releaseCtx);
      return true;
    } catch (error) {
      if (this.curlRun) {
        cancelAnimationFrame(this.curlRun.frame);
        this.setCurlRun(undefined);
      }
      this.onFault(error);
      return false;
    }
  }

  private prepareFullBleedFlip(initialPosition: number): boolean {
    const surface = this.flipSurface;
    if (!surface) return false;
    const earlier = this.screens[0];
    const later = this.screens[1];
    if (!earlier || !later) {
      surface.remove();
      return false;
    }
    const save = (node: HTMLElement, prop: string) => {
      const prev = node.style.getPropertyValue(prop);
      const prio = typeof node.style.getPropertyPriority === "function" ? node.style.getPropertyPriority(prop) : "";
      this.flipRestore.push(() => {
        if (prev) node.style.setProperty(prop, prev, prio);
        else node.style.removeProperty(prop);
      });
    };
    const backwardSpread = surface.spread && this.origin === 1;
    const live = backwardSpread ? earlier : later;
    const covered = backwardSpread ? later : earlier;
    save(covered, "visibility");
    save(covered, "opacity");
    save(live, "visibility");
    save(live, "z-index");
    live.style.setProperty("visibility", "visible", "important");
    live.style.setProperty("z-index", "1");
    covered.style.setProperty("visibility", "hidden", "important");
    covered.style.setProperty("opacity", "0", "important");
    surface.paint(unit(initialPosition / Math.max(1, this.width)));
    return true;
  }

  private prepareFullBleedCover(initialPosition: number): boolean {
    const surface = this.coverSurface;
    if (!surface) return false;
    const outgoing = this.screens[this.origin];
    const incoming = this.screens[1 - this.origin];
    if (!outgoing || !incoming) {
      surface.remove();
      return false;
    }
    const save = (node: HTMLElement, prop: string) => {
      const prev = node.style.getPropertyValue(prop);
      const prio = typeof node.style.getPropertyPriority === "function" ? node.style.getPropertyPriority(prop) : "";
      this.flipRestore.push(() => {
        if (prev) node.style.setProperty(prop, prev, prio);
        else node.style.removeProperty(prop);
      });
    };
    save(outgoing, "visibility");
    save(outgoing, "opacity");
    save(incoming, "visibility");
    save(incoming, "z-index");
    incoming.style.setProperty("visibility", "visible", "important");
    incoming.style.setProperty("z-index", "1");
    outgoing.style.setProperty("visibility", "hidden", "important");
    outgoing.style.setProperty("opacity", "0", "important");
    surface.paint(this.sign * (this.origin * this.width - initialPosition));
    return true;
  }

  read(): MotionSample {
    if (this.curlSheet) return { position: this.held };
    if (this.flipSurface?.spread) {
      const span = Math.max(1, this.width);
      const visualP = this.animations.length === 0
        ? unit(this.held / span)
        : this.flipSurface.read(unit(this.held / span));
      return { position: invertFlipDragProgress(visualP, true) * span };
    }
    if (this.animations.length === 0) return { position: this.held };
    if (this.flipSurface) {
      const p = this.flipSurface.read(unit(this.held / Math.max(1, this.width)));
      return { position: p * this.width };
    }
    if (this.coverSurface) {
      const x = this.coverSurface.read();
      if (x === null) return { position: this.held };
      return { position: this.origin * this.width - x * this.sign };
    }
    const anchor = this.screens[this.leaf];
    if (this.flip) {
      const lift = readFlipProgress(anchor, SINGLE_LIFT_DEGREES, this.held / this.width);
      return { position: lift * this.width };
    }
    const value = anchor.ownerDocument.defaultView?.getComputedStyle(anchor).transform;
    if (!value) return { position: this.held };
    const x = value === "none" ? 0 : new DOMMatrixReadOnly(value).m41;
    return { position: this.origin * this.width - x * this.sign };
  }

  interrupt(): InterruptResult {
    if (this.curlSheet) {
      ++this.generation;
      if (this.curlRun) cancelAnimationFrame(this.curlRun.frame);
      this.setCurlRun(undefined);
      return { kind: "held", sample: { position: this.held } };
    }
    const span = Math.max(1, this.width);
    const visualPos = this.flipSurface?.spread
      ? (this.animations.length === 0
          ? this.held
          : this.flipSurface.read(unit(this.held / span)) * span)
      : null;
    const sample = visualPos !== null
      ? { position: invertFlipDragProgress(unit(visualPos / span), true) * span }
      : this.read();
    ++this.generation;
    const previous = this.animations;
    this.animations = [];
    // 先写同位置的底层样式再撤动画呈现，同一任务内完成，不跳到旧目标。
    this.held = visualPos !== null ? visualPos : sample.position;
    this.apply(this.held);
    for (const animation of previous) animation.cancel();
    return { kind: "held", sample };
  }

  write(position: number): void {
    if (this.disposed) return;
    if (this.curlSheet) {
      if (this.curlRun) this.interrupt();
      this.held = position;
      this.paintCurl(position);
      return;
    }
    if (Math.abs(position - this.origin * this.width) > 0.5) this.dragged = true;
    const span = Math.max(1, this.width);
    this.held = this.flipSurface?.spread
      ? flipDragVisualProgress(unit(position / span), true) * span
      : position;
    this.apply(this.held);
  }

  animateTo(position: number, plan: SettlePlan, done: () => void): void {
    if (this.disposed) return;
    if (this.curlSheet) {
      if (this.curlRun) {
        cancelAnimationFrame(this.curlRun.frame);
        this.setCurlRun(undefined);
      }
      const from = this.held;
      const ticket = ++this.generation;
      if (plan.durationMs <= 0 || Math.abs(position - from) < 0.5) {
        this.held = position;
        if (this.paintCurl(position) && !this.disposed && this.generation === ticket) done();
        return;
      }
      const outgoingPos = this.origin * this.width;
      const releasePointer = this.pointer ? { ...this.pointer } : undefined;
      const tapFromRest = !releasePointer && Math.abs(from - outgoingPos) <= 0.5 && plan.durationMs >= 160;
      const dragRelease = !tapFromRest && plan.curve === "bezier" && plan.durationMs >= 160;
      const leafFraction = Math.abs(position - from) / Math.max(1, this.width);
      const duration = tapFromRest
        ? Math.max(plan.durationMs, Math.round(CURL_TAP_MIN_MS * leafFraction))
        : dragRelease
          ? Math.max(plan.durationMs, Math.round(CURL_DRAG_MIN_MS * leafFraction))
          : plan.durationMs;
      const now0 = performance.now();
      const run: SeamCurlRun = {
        frame: 0,
        from,
        to: position,
        plan,
        curve: tapFromRest ? "tap" : dragRelease ? "drag" : "plan",
        duration,
        elapsed: -(plan.delayMs ?? 0),
        lastNow: now0,
        rate: 1,
        releasePointer,
        leafFraction,
        done,
      };
      this.setCurlRun(run);
      if (!this.paintCurl(from, { pointer: releasePointer, u: 0, leafFraction })) return;
      if (this.disposed || this.generation !== ticket || this.curlRun !== run) return;
      const tick = (now: number) => {
        if (this.disposed || this.generation !== ticket || this.curlRun !== run) return;
        const dt = Math.max(0, now - run.lastNow);
        if (now > run.lastNow) run.lastNow = now;
        run.elapsed += dt * run.rate;
        if (run.elapsed + 1e-3 >= run.duration) {
          this.setCurlRun(undefined);
          this.held = run.to;
          if (
            this.paintCurl(run.to, { pointer: run.releasePointer, u: 1, leafFraction: run.leafFraction }) &&
            !this.disposed &&
            this.generation === ticket
          ) {
            run.done();
          }
          return;
        }
        const u = unit(run.elapsed / run.duration);
        const eased =
          run.curve === "tap"
            ? evaluateCubicBezier(CURL_TAP_BEZIER, u)
            : run.curve === "drag"
              ? evaluateCubicBezier(CURL_DRAG_BEZIER, u)
              : settleProgress(run.plan, u);
        this.held = run.from + (run.to - run.from) * eased;
        if (
          this.paintCurl(this.held, { pointer: run.releasePointer, u, leafFraction: run.leafFraction }) &&
          !this.disposed &&
          this.generation === ticket &&
          this.curlRun === run
        ) {
          run.frame = requestAnimationFrame(tick);
        }
      };
      run.frame = requestAnimationFrame(tick);
      return;
    }
    const from = this.held;
    const ticket = ++this.generation;
    if (plan.durationMs <= 0) {
      this.held = position;
      this.apply(position);
      done();
      return;
    }
    const leafFraction = Math.abs(position - from) / Math.max(1, this.width);
    const tapFromRest = !this.dragged && Math.abs(from - this.origin * this.width) <= 0.5 && plan.durationMs >= 160;
    const effectivePlan = this.flip
      ? resolveFlipPlan(plan, { tapFromRest, spread: Boolean(this.flipSurface?.spread), leafFraction })
      : plan;
    const buildFrames: typeof buildSettleMotionKeyframes = this.flip ? flipFrames : buildSettleMotionKeyframes;
    const { samples, timing } = buildFrames(from, position, effectivePlan);
    const animations: Animation[] = [];
    if (this.flipSurface) {
      const surface = this.flipSurface;
      try {
        for (const track of surface.tracks) {
          const trackFrames = samples.map(({ position: pos, offset }) => ({
            offset,
            [track.property]: track.value(unit(pos / Math.max(1, this.width))),
          }));
          animations.push(track.node.animate(trackFrames, timing));
        }
        const timelineNow = animations[0]?.timeline?.currentTime;
        if (typeof timelineNow === "number" && Number.isFinite(timelineNow)) {
          for (const animation of animations) animation.startTime = timelineNow;
        }
      } catch (error) {
        for (const animation of animations) animation.cancel();
        for (const animation of animations) void animation.finished.catch(() => {});
        this.onFault(error);
        return;
      }
    } else if (this.coverSurface) {
      const surface = this.coverSurface;
      const sheetFrames: Keyframe[] = samples.map((sample) => {
        const frame: Keyframe = {
          transform: `translate3d(${this.sign * (this.origin * this.width - sample.position)}px, 0, 0)`,
        };
        if (sample.offset !== undefined) frame.offset = sample.offset;
        if (sample.easing !== undefined) frame.easing = sample.easing;
        return frame;
      });
      try {
        const animation = surface.sheet.animate(sheetFrames, timing);
        animations.push(animation);
        const timelineNow = animation.timeline?.currentTime;
        if (typeof timelineNow === "number" && Number.isFinite(timelineNow)) {
          animation.startTime = timelineNow;
        }
      } catch (error) {
        for (const animation of animations) animation.cancel();
        for (const animation of animations) void animation.finished.catch(() => {});
        this.onFault(error);
        return;
      }
    } else {
      const animatedIndices = this.cover ? [this.leaf] : this.screens.map((_, index) => index);
      const frames: Keyframe[][] = animatedIndices.map(() => []);
      const shadowFrames: Keyframe[] = [];
      for (const sample of samples) {
        animatedIndices.forEach((screenIndex, frameIndex) => {
          const frame: Keyframe = { transform: this.transform(screenIndex, sample.position) };
          if (sample.offset !== undefined) frame.offset = sample.offset;
          if (sample.easing !== undefined) frame.easing = sample.easing;
          frames[frameIndex].push(frame);
        });
        if (this.coverShadowEl) {
          const frame: Keyframe = this.flip ? { opacity: spineLight(sample.position / this.width, false) }
            : { transform: this.shadowTransform(sample.position) };
          if (sample.offset !== undefined) frame.offset = sample.offset;
          if (sample.easing !== undefined) frame.easing = sample.easing;
          shadowFrames.push(frame);
        }
      }
      try {
        // 同一任务内创建并绑定同一 timeline startTime：各段动画同帧起步，零 pending 重复帧。
        animatedIndices.forEach((screenIndex, frameIndex) =>
          animations.push(this.screens[screenIndex].animate(frames[frameIndex], timing)),
        );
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
    }
    this.animations = animations;
    const fail = (error: unknown) => {
      if (this.disposed || ticket !== this.generation) return;
      ++this.generation;
      this.animations = [];
      for (const animation of animations) animation.cancel();
      this.onFault(error);
    };
    void Promise.all(animations.map((animation) => animation.finished)).then(() => {
      if (this.disposed || ticket !== this.generation) return;
      this.held = position;
      this.apply(position);
      this.animations = [];
      for (const animation of animations) animation.cancel();
      done();
    }, fail);
  }

  /** A further turn already needs the next track. Finish this hand-off without jumping the visible strip. */
  expediteLanding(): void {
    if (this.curlRun) {
      const run = this.curlRun;
      const now = performance.now();
      const dt = Math.max(0, now - run.lastNow);
      if (now > run.lastNow) run.lastNow = now;
      run.elapsed += dt * run.rate;
      const remaining = Math.max(0, run.duration - run.elapsed);
      const targetRate = remaining / CURL_EXPEDITE_TAIL_MS;
      if (targetRate > run.rate) run.rate = targetRate;
      return;
    }
    expediteChapterHandoff(this.animations);
  }

  /** 撤掉各屏的平移（交还给正常的单层显示）。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    ++this.generation;
    if (this.curlRun) cancelAnimationFrame(this.curlRun.frame);
    this.setCurlRun(undefined);
    for (const animation of this.animations) animation.cancel();
    this.animations = [];
    if (this.curlSheet) {
      const curl = this.curlSheet;
      this.curlSheet = null;
      this.pointer = undefined;
      curl.setPointerListener?.(null);
      curl.sheet.canvas.remove();
      for (const restore of this.curlRestore) restore();
      this.curlRestore.length = 0;
      curl.release();
      return;
    }
    if (this.flipSurface) {
      const surface = this.flipSurface;
      this.flipSurface = null;
      surface.remove();
      for (const restore of this.flipRestore) restore();
      this.flipRestore.length = 0;
      return;
    }
    if (this.coverSurface) {
      const surface = this.coverSurface;
      this.coverSurface = null;
      surface.remove();
      for (const restore of this.flipRestore) restore();
      this.flipRestore.length = 0;
      return;
    }
    if (this.coverShadowEl) {
      this.coverShadowEl.remove();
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
    for (const restore of this.flipRestore) restore();
  }

  private transform(index: number, position: number): string {
    if (this.cover && index !== this.leaf) return "translate3d(0px, 0, 0)";
    if (this.flip) {
      const angle = -this.sign * SINGLE_LIFT_DEGREES * (position / this.width);
      return `rotateY(${angle}deg)`;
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
    if (this.flipSurface) {
      this.flipSurface.paint(unit(position / Math.max(1, this.width)));
      return;
    }
    if (this.coverSurface) {
      this.coverSurface.paint(this.sign * (this.origin * this.width - position));
      return;
    }
    this.screens.forEach((screen, index) => screen.style.setProperty("transform", this.transform(index, position)));
    if (this.coverShadowEl) {
      if (this.flip) this.coverShadowEl.style.setProperty("opacity", String(spineLight(position / this.width, false)));
      else this.coverShadowEl.style.setProperty("transform", this.shadowTransform(position));
    }
  }

  /** 覆盖模式只在开始时摆一次：层级、页面底色与静态渐变前缘阴影层（零动态 brightness()）。 */
  private prepareCover(): void {
    const moving = this.screens[this.leaf];
    const revealed = this.screens[1 - this.leaf];
    const host = moving.parentElement;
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
      const set = (node: HTMLElement, name: string, value: string) => {
        const previous = node.style.getPropertyValue(name);
        this.flipRestore.push(() => previous ? node.style.setProperty(name, previous) : node.style.removeProperty(name));
        node.style.setProperty(name, value);
      };
      set(moving, "transform-origin", this.physicalNext ? "left center" : "right center");
      set(moving, "backface-visibility", "hidden");
      if (host) {
        set(host, "perspective", flipPerspective(this.width));
        set(host, "perspective-origin", "center center");
      }
    }

    const doc = moving.ownerDocument;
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
  /** In reading order, even on backward turns. */
  curlSheet?: ChapterSeamCurlSheet | null;
  laterSource?: CurlPageSource | null;
  /** Full-bleed mobile/tablet hardcover flip surface mounted on `.app` (`z-index: 30`). */
  flipSurface?: ChapterSeamFlipSurface | null;
  /** Full-bleed mobile/tablet cover sheet mounted on `.app` (`z-index: 30`). */
  coverSurface?: ChapterSeamCoverSurface | null;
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
    let curlSheet = options.curlSheet ?? null;
    if (curlSheet?.setLaterSource && (!options.laterSource || !curlSheet.setLaterSource(options.laterSource))) {
      curlSheet.release();
      curlSheet = null;
    }
    this.driver = new ChapterSeamDriver(screens, width, options.progression, start, (error) => this.fault(error),
      motion, this.currentPage, options.surfaceBackground ?? null, curlSheet, options.flipSurface ?? null,
      options.coverSurface ?? null);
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
        const shortHandoff = options.handoff && !options.touch && !this.driver.usesWebGLCurl;
        if (plan.durationMs > MAX_SETTLE_MS || (shortHandoff && plan.durationMs > HANDOFF_SETTLE_MS)) {
          return { ...desktopSettlePlan(distance, width), durationMs: shortHandoff ? HANDOFF_SETTLE_MS : MAX_SETTLE_MS };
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

  get usesWebGLCurl(): boolean {
    return this.driver.usesWebGLCurl;
  }

  get usesFullBleedFlip(): boolean {
    return this.driver.usesFullBleedFlip;
  }

  get usesFullBleedCover(): boolean {
    return this.driver.usesFullBleedCover;
  }

  setPointerHint(anchor: number, current: number): void {
    this.driver.setPointerHint(anchor, current);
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

  /** If currently settling toward `direction` (away from currentPage), expedite landing without interrupting. */
  expediteIfSettlingToward(direction: 1 | -1): boolean {
    if (this.finished) return false;
    const state = this.session.state;
    if (state.kind !== "settling" || Math.sign(state.targetPage - this.currentPage) !== direction) return false;
    this.driver.expediteLanding();
    return true;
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
