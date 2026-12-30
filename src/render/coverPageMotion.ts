/**
 * 纯合成器覆盖翻页驱动（P0-07）：
 *
 * 彻底取代基于 `document.startViewTransition` 同步截图 + 主线程 `currentTime` 擦洗的旧驱动，
 * 改用双层纯合成器管线：
 * 1. 下层（`z-index: 1`）：正文 `#epub-viewer` 直接停在目标页，零额外滤镜与平移；
 * 2. 上层（`z-index: 2`）：独立滑出覆盖层（`translate3d(x, 0, 0)` + 静态渐变前缘阴影元素），
 *    仅在翻页拖动或 WAAPI 合成器动画期间挂载于文档，静止或释放后立即卸离 DOM，
 *    绝不向文档注入全局 `::view-transition-*` 样式，也绝不使用全屏动态 `brightness()` 滤镜。
 * 3. 与 `TransformPageMotion` 共享 `PageMotionSession` 契约：支持任意进度跟手、
 *    WAAPI 合成器线程自主落定、半途读取实时 `DOMMatrixReadOnly.m41` 平滑打断与反向接手、
 *    以及连续快速翻页时原地复用克隆层（零重复克隆）。
 */
import { holdInteractionBusy } from "../platform/cloudSyncActivity";
import { FlipViewportCapture } from "./bookFlipFullBleed";
import { createFullBleedCoverSurface, type FullBleedCoverSurface } from "./coverFullBleed";
import type { InterruptResult, MotionSample, SettlePlan } from "./pageMotion";
import { buildSettleMotionKeyframes } from "./pageMotion";
import { readSnapPosition } from "./nativeSnapPosition";
import { pageAxisSign, writePageScroll } from "./pagedDirection";
import { expediteChapterHandoff } from "./chapterHandoffMotion";
import {
  appendCloneViewerStyle,
  COVER_SHADOW_GRADIENT_NEXT,
  COVER_SHADOW_GRADIENT_PREV,
  COVER_SHADOW_WIDTH_PX,
  paperBackground,
  populatePageClip,
  type PageOverlayOptions,
} from "./pageOverlay";
import type { MotionCompanion, PageMotionSurfaceDriver } from "./transformPageMotion";

const COVER_LAYER_ATTR = "data-reader-cover-layer";
const COVER_SHADOW_ATTR = "data-reader-cover-shadow";

export interface CoverPageMotionOptions extends PageOverlayOptions {
  readonly columnsPerScreen?: number;
  readonly iframe?: HTMLIFrameElement;
  readonly layoutKey?: () => string;
  readonly sourceId?: () => number;
  readonly paintRevision?: () => number;
  readonly snapshotBlocked?: boolean;
  readonly hasPhotoBackground?: boolean;
}

interface ActiveCoverTurn {
  origin: number;
  target: number;
  direction: 1 | -1;
  physicalNext: boolean;
  held: number;
  readonly motionNode: HTMLElement;
  readonly fullBleedSurface: FullBleedCoverSurface | null;
  readonly legacyLayer: HTMLElement | null;
  readonly clone: HTMLElement | null;
  readonly shadow: HTMLElement | null;
  animation: Animation | null;
}

export class CoverPageMotion implements PageMotionSurfaceDriver {
  private readonly capture?: FlipViewportCapture;
  private hasPhotoBackground: boolean;
  private turn: ActiveCoverTurn | null = null;
  private releaseBusy: (() => void) | null = null;
  private generation = 0;
  private disposed = false;
  private expedited = false;
  private readonly doc: Document;
  private readonly sign: 1 | -1;

  private setBusy(active: boolean): void {
    if (active && !this.releaseBusy) this.releaseBusy = holdInteractionBusy();
    else if (!active && this.releaseBusy) {
      const release = this.releaseBusy;
      this.releaseBusy = null;
      release();
    }
  }

  static supported(viewer: HTMLElement | null | undefined): boolean {
    return Boolean(viewer && typeof viewer.animate === "function");
  }

  constructor(private readonly options: CoverPageMotionOptions) {
    this.doc = options.viewer.ownerDocument;
    this.sign = pageAxisSign(options.progression);
    this.hasPhotoBackground = Boolean(options.hasPhotoBackground);
    if (options.iframe) {
      this.capture = new FlipViewportCapture({
        iframe: options.iframe,
        viewer: options.viewer,
        offsets: options.offsets,
        progression: options.progression,
        read: options.read,
        layoutKey: options.layoutKey,
        sourceId: options.sourceId,
        paintRevision: options.paintRevision,
        snapshotBlocked: options.snapshotBlocked,
        hasPhotoBackground: this.hasPhotoBackground,
        spread: (options.columnsPerScreen ?? 1) >= 2,
        alwaysFullBleed: true,
      });
    }
  }

  get active(): boolean {
    return this.turn !== null;
  }

  get windowScroll(): number | null {
    return null;
  }

  invalidateSnapshot(): void { this.capture?.invalidate(); }
  setSnapshotBlocked(blocked: boolean): void { this.capture?.setBlocked(blocked); }
  setHasPhotoBackground(active: boolean): void {
    this.hasPhotoBackground = Boolean(active);
    this.capture?.setHasPhotoBackground(this.hasPhotoBackground);
  }
  setMotionContact(active: boolean): void { this.capture?.setContact(active); }

  read(): MotionSample {
    const turn = this.turn;
    if (!turn) return { position: this.options.read() };
    if (!turn.animation) return { position: turn.held };
    const view = turn.motionNode.ownerDocument.defaultView ?? this.doc.defaultView;
    const value = view?.getComputedStyle?.(turn.motionNode).transform ?? "none";
    const x = value === "none" ? 0 : new DOMMatrixReadOnly(value).m41;
    // transformFor(position) = translate3d(sign * (origin - position) px, 0, 0)
    // => position = origin - x * sign
    const position = turn.origin - x * this.sign;
    const low = Math.min(turn.origin, turn.target);
    const high = Math.max(turn.origin, turn.target);
    return { position: Math.max(low, Math.min(high, position)) };
  }

  interrupt(): InterruptResult {
    const turn = this.turn;
    if (!turn) return { kind: "held", sample: { position: this.options.read() } };
    const sample = this.read();
    ++this.generation;
    const previous = turn.animation;
    turn.animation = null;
    this.expedited = false;
    this.setBusy(false);
    turn.held = sample.position;
    this.applyTransform(turn, sample.position);
    previous?.cancel();
    return { kind: "held", sample };
  }

  write(position: number): void {
    if (this.disposed) return;
    let turn = this.turn;
    if (!turn) {
      const current = this.options.read();
      if (Math.abs(position - current) < 0.5) return;
      turn = this.beginTurn(position > current ? 1 : -1, current);
      if (!turn) return;
    } else if (!turn.animation) {
      const dir = Math.sign(turn.target - turn.origin);
      if ((position - turn.origin) * dir < -0.5) {
        // 拖动中越过起点页向反方向继续拖：原地复用克隆层切换目标页与阴影侧，无闪烁、无重克隆。
        this.retargetTurn(turn, position > turn.origin ? 1 : -1, turn.origin);
      } else if ((position - turn.target) * dir > 0.5) {
        // 中断近终点动画后继续同向拖动越过目标屏：向前推进覆盖区间。
        this.retargetTurn(turn, position > turn.target ? 1 : -1, turn.target);
      }
    }
    const low = Math.min(turn.origin, turn.target);
    const high = Math.max(turn.origin, turn.target);
    const clamped = Math.max(low, Math.min(high, position));
    turn.held = clamped;
    this.applyTransform(turn, clamped);
  }

  animateTo(position: number, plan: SettlePlan, done: () => void): void {
    if (this.disposed) return;
    this.expedited = false;
    if (plan.durationMs <= 0) {
      this.settleTo(position);
      done();
      return;
    }
    let turn = this.turn;
    if (!turn) {
      const current = this.options.read();
      if (Math.abs(position - current) < 0.5) {
        done();
        return;
      }
      turn = this.beginTurn(position > current ? 1 : -1, current);
      if (!turn) {
        this.options.writeRest(position);
        done();
        return;
      }
    }

    // 先采样并取消在途动画，再按真实采样点与请求目标判断是否越出当前区间（同向或反向）。
    const sampledFrom = turn.animation ? this.read().position : turn.held;
    const previous = turn.animation;
    turn.animation = null;
    turn.held = sampledFrom;
    this.applyTransform(turn, sampledFrom);
    previous?.cancel();

    const ticket = ++this.generation;
    this.advanceTurn(turn, sampledFrom, position, plan, ticket, done);
  }

  private advanceTurn(
    turn: ActiveCoverTurn,
    from: number,
    destination: number,
    plan: SettlePlan,
    ticket: number,
    done: () => void,
  ): void {
    if (this.disposed || this.turn !== turn || ticket !== this.generation) return;
    const dir = Math.sign(turn.target - turn.origin);
    const crossedPastOrigin = dir !== 0 && (destination - turn.origin) * dir < -0.5;
    const crossedPastTarget = dir !== 0 && (destination - turn.target) * dir > 0.5;

    if (crossedPastOrigin || crossedPastTarget) {
      const seamPos = crossedPastOrigin ? turn.origin : turn.target;
      const destPage = readSnapPosition(this.options.offsets, destination)?.page ?? 0;
      const seamPage = readSnapPosition(this.options.offsets, seamPos)?.page ?? 0;
      if (destPage !== seamPage) {
        const nextDir = (destPage > seamPage ? 1 : -1) as 1 | -1;
        const finalTarget = this.options.offsets[destPage];
        const remainingLeaves = Math.abs(destPage - seamPage);

        const stepNextLeaf = (restDurationMs: number): void => {
          if (this.disposed || this.turn !== turn || ticket !== this.generation) return;
          if (!this.retargetTurn(turn, nextDir, seamPos)) {
            this.finishTurn(turn, true, seamPos, done);
            return;
          }
          this.advanceTurn(
            turn,
            turn.origin,
            finalTarget,
            { ...plan, durationMs: restDurationMs, delayMs: undefined },
            ticket,
            done,
          );
        };

        // 采样点尚未到达接缝边界：先平滑走完当前区间的剩余位移到 0% 或 100% 全遮挡接缝，
        // 在无视觉跳变的接缝处逐叶切换底层页并继续推进，绝不跳过中间叶。
        const segDist = Math.abs(seamPos - from);
        if (segDist > 0.5 && plan.durationMs > 0) {
          const totalDist = segDist + Math.abs(finalTarget - seamPos);
          const maxSegMs = Math.max(16, plan.durationMs - remainingLeaves * 16);
          const segMs = totalDist > 0
            ? Math.max(16, Math.min(maxSegMs, Math.round(plan.durationMs * (segDist / totalDist))))
            : 16;
          const restMs = Math.max(remainingLeaves * 16, plan.durationMs - segMs);
          this.runSegmentAnimation(
            turn,
            from,
            seamPos,
            { ...plan, durationMs: segMs },
            ticket,
            () => stepNextLeaf(restMs),
          );
          return;
        }

        stepNextLeaf(plan.durationMs);
        return;
      }
    }

    const low = Math.min(turn.origin, turn.target);
    const high = Math.max(turn.origin, turn.target);
    const clampedTarget = Math.max(low, Math.min(high, destination));
    const completed = Math.abs(clampedTarget - turn.target) <= Math.abs(clampedTarget - turn.origin);

    this.runSegmentAnimation(turn, from, clampedTarget, plan, ticket, () => {
      this.finishTurn(turn, completed, clampedTarget, done);
    });
  }

  private runSegmentAnimation(
    turn: ActiveCoverTurn,
    from: number,
    to: number,
    plan: SettlePlan,
    ticket: number,
    onSegmentComplete: () => void,
  ): void {
    if (Math.abs(to - from) < 0.5 || plan.durationMs <= 0) {
      turn.held = to;
      this.applyTransform(turn, to);
      onSegmentComplete();
      return;
    }

    const { samples, timing } = buildSettleMotionKeyframes(from, to, plan);
    const frames: Keyframe[] = samples.map((sample) => ({
      transform: this.transformFor(turn.origin, sample.position),
      ...(sample.offset === undefined ? {} : { offset: sample.offset }),
      ...(sample.easing === undefined ? {} : { easing: sample.easing }),
    }));

    let animation: Animation;
    try {
      animation = turn.motionNode.animate(frames, timing);
      const timelineNow = animation.timeline?.currentTime;
      if (typeof timelineNow === "number" && Number.isFinite(timelineNow)) {
        animation.startTime = timelineNow;
      }
    } catch (error) {
      this.teardownTurn(turn, to);
      this.options.onFault(error);
      return;
    }

    turn.animation = animation;
    this.setBusy(true);
    if (this.expedited) expediteChapterHandoff([animation]);
    void animation.finished.then(
      () => {
        if (this.disposed || this.turn !== turn || ticket !== this.generation) return;
        turn.animation = null;
        turn.held = to;
        this.applyTransform(turn, to);
        animation.cancel();
        onSegmentComplete();
      },
      (error) => {
        if (this.disposed || this.turn !== turn || ticket !== this.generation) return;
        turn.animation = null;
        this.teardownTurn(turn, turn.origin);
        this.options.onFault(error);
      },
    );
  }

  holdSettledAt(position: number): void {
    this.settleTo(position);
  }

  settleTo(position: number): void {
    if (this.disposed) return;
    ++this.generation;
    this.expedited = false;
    const turn = this.turn;
    if (turn) {
      this.teardownTurn(turn, position);
      return;
    }
    this.options.writeRest(position);
  }

  expediteLanding(): void {
    const animation = this.turn?.animation;
    if (!animation) return;
    this.expedited = true;
    expediteChapterHandoff([animation]);
  }

  setCompanions(_companions: readonly MotionCompanion[]): void {
    /* cover mode slides a single top sheet over the stationary page */
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    ++this.generation;
    this.capture?.dispose();
    const turn = this.turn;
    this.turn = null;
    if (turn) {
      const rest = turn.origin;
      this.cleanupTurnElements(turn);
      this.options.writeRest(rest);
    }
    this.setBusy(false);
  }

  private beginTurn(direction: 1 | -1, current: number): ActiveCoverTurn | null {
    const currentPage = readSnapPosition(this.options.offsets, current)?.page ?? 0;
    const targetPage = currentPage + direction;
    if (targetPage < 0 || targetPage >= this.options.offsets.length) return null;

    const origin = this.options.offsets[currentPage];
    const target = this.options.offsets[targetPage];
    const physicalNext = direction * this.sign === 1;
    this.capture?.pause();

    // Mobile/tablet full-bleed path: reuse warm FlipSnapshotPool ImageBitmaps on `.app` (`0..100vh`),
    // eliminating synchronous full-chapter DOM clone stalls, first-frame next-page flashes, and
    // top status-bar safe-area clipping.
    const fullBleed = createFullBleedCoverSurface({
      ...this.options,
      hasPhotoBackground: this.hasPhotoBackground,
    });
    if (fullBleed) {
      try {
        fullBleed.align(origin, target, physicalNext);
        const turn: ActiveCoverTurn = {
          origin,
          target,
          direction,
          physicalNext,
          held: origin,
          motionNode: fullBleed.sheet,
          fullBleedSurface: fullBleed,
          legacyLayer: null,
          clone: null,
          shadow: null,
          animation: null,
        };
        this.applyTransform(turn, origin);
        this.turn = turn;
        return turn;
      } catch {
        fullBleed.remove();
      }
    }

    const host = this.doc.body ?? this.doc.documentElement;
    if (!host || typeof this.doc.createElement !== "function") {
      this.options.onFault(new Error("cover layer host unavailable"));
      return null;
    }

    const pageBg = paperBackground(this.doc);

    // 使用自定义标签（非 div）避免作者 CSS 中的 `div p` / `div img` 意外命中覆盖层副本，
    // 并将 body 的 padding/border 精确同步到 clipBox 以保持与真实 #epub-viewer 完全一致的几何偏移。
    const layer = this.doc.createElement("epub-cover-layer");
    layer.setAttribute(COVER_LAYER_ATTR, "1");
    layer.setAttribute("aria-hidden", "true");
    layer.style.setProperty("display", "block");
    layer.style.setProperty("position", "fixed");
    layer.style.setProperty("inset", "0");
    layer.style.setProperty("z-index", "2");
    layer.style.setProperty("pointer-events", "none");
    layer.style.setProperty("overflow", "visible");
    layer.style.setProperty("will-change", "transform");
    layer.style.setProperty("transform", "translate3d(0px, 0, 0)");
    layer.style.setProperty("background-color", pageBg);

    const clipBox = this.doc.createElement("epub-cover-clip");
    clipBox.style.setProperty("display", "block");
    clipBox.style.setProperty("position", "absolute");
    clipBox.style.setProperty("inset", "0");
    clipBox.style.setProperty("overflow", "hidden");
    clipBox.style.setProperty("background-color", pageBg);
    const clone = populatePageClip(clipBox, this.options.viewer);

    const shadow = this.doc.createElement("epub-cover-shadow");
    shadow.setAttribute(COVER_SHADOW_ATTR, physicalNext ? "next" : "prev");
    shadow.setAttribute("aria-hidden", "true");
    shadow.style.setProperty("display", "block");
    this.configureShadow(shadow, physicalNext);

    layer.appendChild(clipBox);
    layer.appendChild(shadow);
    appendCloneViewerStyle(layer, this.doc);

    // 挂载覆盖层并定位到起点页后，立刻把底层正文移至目标页，整段过程都在同一任务内完成，无闪帧。
    host.appendChild(layer);
    writePageScroll(clone, origin, this.options.progression);
    this.options.preview(target);

    const turn: ActiveCoverTurn = {
      origin,
      target,
      direction,
      physicalNext,
      held: origin,
      motionNode: layer,
      fullBleedSurface: null,
      legacyLayer: layer,
      clone,
      shadow,
      animation: null,
    };
    this.applyTransform(turn, origin);
    this.turn = turn;
    return turn;
  }

  private retargetTurn(turn: ActiveCoverTurn, direction: 1 | -1, nextOrigin: number): boolean {
    const currentPage = readSnapPosition(this.options.offsets, nextOrigin)?.page ?? 0;
    const targetPage = currentPage + direction;
    if (targetPage < 0 || targetPage >= this.options.offsets.length) return false;
    const origin = this.options.offsets[currentPage];
    const target = this.options.offsets[targetPage];
    const physicalNext = direction * this.sign === 1;
    if (turn.fullBleedSurface) {
      try {
        turn.fullBleedSurface.align(origin, target, physicalNext);
      } catch {
        return false;
      }
      turn.origin = origin;
      turn.target = target;
      turn.direction = direction;
      turn.physicalNext = physicalNext;
      turn.held = origin;
      this.applyTransform(turn, origin);
      return true;
    }
    if (!turn.clone || !turn.shadow) return false;
    turn.origin = origin;
    turn.target = target;
    turn.direction = direction;
    turn.physicalNext = physicalNext;
    turn.held = origin;
    this.configureShadow(turn.shadow, physicalNext);
    writePageScroll(turn.clone, origin, this.options.progression);
    this.options.preview(target);
    this.applyTransform(turn, origin);
    return true;
  }

  private configureShadow(shadow: HTMLElement, physicalNext: boolean): void {
    shadow.setAttribute(COVER_SHADOW_ATTR, physicalNext ? "next" : "prev");
    shadow.style.setProperty("position", "absolute");
    shadow.style.setProperty("top", "0");
    shadow.style.setProperty("bottom", "0");
    shadow.style.setProperty("width", `${COVER_SHADOW_WIDTH_PX}px`);
    shadow.style.setProperty("pointer-events", "none");
    if (physicalNext) {
      shadow.style.setProperty("left", "100%");
      shadow.style.removeProperty("right");
      shadow.style.setProperty("background", COVER_SHADOW_GRADIENT_NEXT);
    } else {
      shadow.style.setProperty("right", "100%");
      shadow.style.removeProperty("left");
      shadow.style.setProperty("background", COVER_SHADOW_GRADIENT_PREV);
    }
  }

  private transformFor(origin: number, position: number): string {
    return `translate3d(${this.sign * (origin - position)}px, 0, 0)`;
  }

  private applyTransform(turn: ActiveCoverTurn, position: number): void {
    turn.motionNode.style.setProperty("transform", this.transformFor(turn.origin, position));
  }

  private finishTurn(
    turn: ActiveCoverTurn,
    completed: boolean,
    position: number,
    done: () => void,
  ): void {
    if (this.turn !== turn) return;
    this.teardownTurn(turn, completed ? position : turn.origin);
    done();
  }

  private teardownTurn(turn: ActiveCoverTurn, finalPosition: number): void {
    if (this.turn === turn) this.turn = null;
    this.cleanupTurnElements(turn);
    this.options.writeRest(finalPosition);
    if (!this.disposed) this.capture?.settled();
  }

  private cleanupTurnElements(turn: ActiveCoverTurn): void {
    const animation = turn.animation;
    turn.animation = null;
    this.setBusy(false);
    animation?.cancel();
    if (turn.fullBleedSurface) turn.fullBleedSurface.remove();
    else turn.legacyLayer?.remove();
  }
}
