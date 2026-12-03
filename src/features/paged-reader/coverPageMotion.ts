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
import type { InterruptResult, MotionSample, SettlePlan } from "../../render/pageMotion";
import { settleProgress } from "../../render/pageMotion";
import { pageAxisSign, writePageScroll, type PageProgression } from "../../render/pagedDirection";
import { expediteChapterHandoff } from "../../render/chapterHandoffMotion";
import type { MotionCompanion, PageMotionSurfaceDriver } from "../../render/transformPageMotion";
import { highRefreshKeyframeCount } from "./gesturePhysics";

const COVER_LAYER_ATTR = "data-reader-cover-layer";
const COVER_SHADOW_ATTR = "data-reader-cover-shadow";
const SHADOW_WIDTH_PX = 28;
const SHADOW_GRADIENT_NEXT =
  "linear-gradient(to right, rgba(0, 0, 0, 0.24), rgba(0, 0, 0, 0.07) 45%, transparent)";
const SHADOW_GRADIENT_PREV =
  "linear-gradient(to left, rgba(0, 0, 0, 0.24), rgba(0, 0, 0, 0.07) 45%, transparent)";

export interface CoverPageMotionOptions {
  readonly viewer: HTMLElement;
  readonly offsets: readonly number[];
  readonly step: number;
  readonly progression: PageProgression;
  /** 只写视觉滚动位置，不提交页码；用于在覆盖层下方露出目标页。 */
  readonly preview: (position: number) => void;
  /** 正常几何的滚动写入；取消/落定时使用。 */
  readonly writeRest: (position: number) => void;
  readonly read: () => number;
  readonly onFault: (error: unknown) => void;
}

interface ActiveCoverTurn {
  origin: number;
  target: number;
  direction: 1 | -1;
  physicalNext: boolean;
  held: number;
  readonly layer: HTMLElement;
  readonly clipBox: HTMLElement;
  readonly clone: HTMLElement;
  readonly shadow: HTMLElement;
  animation: Animation | null;
}

function isTransparent(value: string): boolean {
  return !value || value === "transparent" || value === "rgba(0, 0, 0, 0)";
}

export class CoverPageMotion implements PageMotionSurfaceDriver {
  private turn: ActiveCoverTurn | null = null;
  private generation = 0;
  private disposed = false;
  private readonly doc: Document;
  private readonly sign: 1 | -1;

  static supported(viewer: HTMLElement | null | undefined): boolean {
    return Boolean(viewer && typeof viewer.animate === "function");
  }

  constructor(private readonly options: CoverPageMotionOptions) {
    this.doc = options.viewer.ownerDocument;
    this.sign = pageAxisSign(options.progression);
  }

  get active(): boolean {
    return this.turn !== null;
  }

  get windowScroll(): number | null {
    return null;
  }

  read(): MotionSample {
    const turn = this.turn;
    if (!turn) return { position: this.options.read() };
    if (!turn.animation) return { position: turn.held };
    const value = this.doc.defaultView?.getComputedStyle?.(turn.layer).transform ?? "none";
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
    } else if (!turn.animation && (position - turn.origin) * (turn.target - turn.origin) < -0.5) {
      // 拖动中越过起点页向反方向继续拖：原地复用克隆层切换目标页与阴影侧，无闪烁、无重克隆。
      this.retargetTurn(turn, position > turn.origin ? 1 : -1, turn.origin);
    }
    const low = Math.min(turn.origin, turn.target);
    const high = Math.max(turn.origin, turn.target);
    const clamped = Math.max(low, Math.min(high, position));
    turn.held = clamped;
    this.applyTransform(turn, clamped);
  }

  animateTo(position: number, plan: SettlePlan, done: () => void): void {
    if (this.disposed) return;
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
    } else {
      // 连续快速翻页跨过当前目标屏：在已克隆的覆盖层上直接推进起点到原目标屏、
      // 底层前进到下一屏，零重新克隆、零闪烁。
      const requested = this.nearestPage(position);
      const targetPage = this.nearestPage(turn.target);
      if (
        requested !== targetPage &&
        Math.sign(position - turn.target) === Math.sign(turn.target - turn.origin)
      ) {
        this.retargetTurn(turn, requested > targetPage ? 1 : -1, turn.target);
      }
    }

    const low = Math.min(turn.origin, turn.target);
    const high = Math.max(turn.origin, turn.target);
    const clampedTarget = Math.max(low, Math.min(high, position));
    const from = turn.animation ? this.read().position : turn.held;
    const completed = Math.abs(clampedTarget - turn.target) <= Math.abs(clampedTarget - turn.origin);

    const previous = turn.animation;
    turn.animation = null;
    turn.held = from;
    this.applyTransform(turn, from);
    previous?.cancel();

    const ticket = ++this.generation;
    if (Math.abs(clampedTarget - from) < 0.5 || plan.durationMs <= 0) {
      turn.held = clampedTarget;
      this.applyTransform(turn, clampedTarget);
      this.finishTurn(turn, completed, clampedTarget, done);
      return;
    }

    const desktop = plan.curve === "ease-out-cubic";
    const keyframeSegments = desktop ? 1 : highRefreshKeyframeCount(plan.durationMs);
    const frames: Keyframe[] = [];
    if (desktop) {
      frames.push(
        { transform: this.transformFor(turn.origin, from) },
        { transform: this.transformFor(turn.origin, clampedTarget) },
      );
    } else {
      for (let k = 0; k <= keyframeSegments; k++) {
        const progress = settleProgress(plan, k / keyframeSegments);
        frames.push({
          transform: this.transformFor(turn.origin, from + (clampedTarget - from) * progress),
          offset: k / keyframeSegments,
        });
      }
    }

    let animation: Animation;
    try {
      animation = turn.layer.animate(frames, {
        duration: plan.durationMs,
        easing: desktop ? "cubic-bezier(0.3333333333, 1, 0.6666666667, 1)" : "linear",
        fill: "both",
      });
    } catch (error) {
      this.teardownTurn(turn, completed ? clampedTarget : turn.origin);
      this.options.onFault(error);
      return;
    }

    turn.animation = animation;
    void animation.finished.then(
      () => {
        if (this.disposed || this.turn !== turn || ticket !== this.generation) return;
        turn.animation = null;
        turn.held = clampedTarget;
        this.applyTransform(turn, clampedTarget);
        animation.cancel();
        this.finishTurn(turn, completed, clampedTarget, done);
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
    const turn = this.turn;
    if (turn) {
      this.teardownTurn(turn, position);
      return;
    }
    this.options.writeRest(position);
  }

  expediteLanding(): void {
    const animation = this.turn?.animation;
    if (animation) expediteChapterHandoff([animation]);
  }

  setCompanions(_companions: readonly MotionCompanion[]): void {
    /* cover mode slides a single top sheet over the stationary page */
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    ++this.generation;
    const turn = this.turn;
    this.turn = null;
    if (turn) {
      const rest = turn.origin;
      this.cleanupTurnElements(turn);
      this.options.writeRest(rest);
    }
  }

  private beginTurn(direction: 1 | -1, current: number): ActiveCoverTurn | null {
    const currentPage = this.nearestPage(current);
    const targetPage = currentPage + direction;
    if (targetPage < 0 || targetPage >= this.options.offsets.length) return null;

    const host = this.doc.body ?? this.doc.documentElement;
    if (!host || typeof this.doc.createElement !== "function") {
      this.options.onFault(new Error("cover layer host unavailable"));
      return null;
    }

    const origin = this.options.offsets[currentPage];
    const target = this.options.offsets[targetPage];
    const physicalNext = direction * this.sign === 1;
    const pageBg = this.pageBackground();

    const layer = this.doc.createElement("div");
    layer.setAttribute(COVER_LAYER_ATTR, "1");
    layer.setAttribute("aria-hidden", "true");
    layer.style.setProperty("position", "fixed");
    layer.style.setProperty("inset", "0");
    layer.style.setProperty("z-index", "2");
    layer.style.setProperty("pointer-events", "none");
    layer.style.setProperty("overflow", "visible");
    layer.style.setProperty("will-change", "transform");
    layer.style.setProperty("background-color", pageBg);

    const clipBox = this.doc.createElement("div");
    clipBox.style.setProperty("position", "absolute");
    clipBox.style.setProperty("inset", "0");
    clipBox.style.setProperty("overflow", "hidden");
    clipBox.style.setProperty("background-color", pageBg);

    const clone = this.options.viewer.cloneNode(true) as HTMLElement;
    clone.setAttribute("aria-hidden", "true");
    clone.style.setProperty("pointer-events", "none");
    clipBox.appendChild(clone);

    const shadow = this.doc.createElement("div");
    shadow.setAttribute(COVER_SHADOW_ATTR, physicalNext ? "next" : "prev");
    shadow.setAttribute("aria-hidden", "true");
    this.configureShadow(shadow, physicalNext);

    layer.appendChild(clipBox);
    layer.appendChild(shadow);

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
      layer,
      clipBox,
      clone,
      shadow,
      animation: null,
    };
    this.applyTransform(turn, origin);
    this.turn = turn;
    return turn;
  }

  private retargetTurn(turn: ActiveCoverTurn, direction: 1 | -1, nextOrigin: number): void {
    const currentPage = this.nearestPage(nextOrigin);
    const targetPage = currentPage + direction;
    if (targetPage < 0 || targetPage >= this.options.offsets.length) return;
    const origin = this.options.offsets[currentPage];
    const target = this.options.offsets[targetPage];
    const physicalNext = direction * this.sign === 1;
    turn.origin = origin;
    turn.target = target;
    turn.direction = direction;
    turn.physicalNext = physicalNext;
    turn.held = origin;
    this.configureShadow(turn.shadow, physicalNext);
    writePageScroll(turn.clone, origin, this.options.progression);
    this.options.preview(target);
    this.applyTransform(turn, origin);
  }

  private configureShadow(shadow: HTMLElement, physicalNext: boolean): void {
    shadow.setAttribute(COVER_SHADOW_ATTR, physicalNext ? "next" : "prev");
    shadow.style.setProperty("position", "absolute");
    shadow.style.setProperty("top", "0");
    shadow.style.setProperty("bottom", "0");
    shadow.style.setProperty("width", `${SHADOW_WIDTH_PX}px`);
    shadow.style.setProperty("pointer-events", "none");
    if (physicalNext) {
      shadow.style.setProperty("left", "100%");
      shadow.style.removeProperty("right");
      shadow.style.setProperty("background", SHADOW_GRADIENT_NEXT);
    } else {
      shadow.style.setProperty("right", "100%");
      shadow.style.removeProperty("left");
      shadow.style.setProperty("background", SHADOW_GRADIENT_PREV);
    }
  }

  private transformFor(origin: number, position: number): string {
    return `translate3d(${this.sign * (origin - position)}px, 0, 0)`;
  }

  private applyTransform(turn: ActiveCoverTurn, position: number): void {
    turn.layer.style.setProperty("transform", this.transformFor(turn.origin, position));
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
  }

  private cleanupTurnElements(turn: ActiveCoverTurn): void {
    const animation = turn.animation;
    turn.animation = null;
    try {
      animation?.cancel();
    } catch {
      // Ignore cancellation errors on finished/detached animations.
    }
    try {
      if (typeof turn.layer.remove === "function") turn.layer.remove();
      else turn.layer.parentNode?.removeChild(turn.layer);
    } catch {
      // Ignore already-detached nodes.
    }
  }

  private nearestPage(position: number): number {
    let best = 0;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let index = 0; index < this.options.offsets.length; index += 1) {
      const distance = Math.abs(this.options.offsets[index] - position);
      if (distance < bestDistance) {
        best = index;
        bestDistance = distance;
      }
    }
    return best;
  }

  private pageBackground(): string {
    const win = this.doc.defaultView;
    const body = this.doc.body;
    const bodyBg = body && win ? win.getComputedStyle(body).backgroundColor : "";
    if (!isTransparent(bodyBg)) return bodyBg;
    const frame = win?.frameElement as HTMLElement | null;
    const host = frame?.parentElement;
    const hostWin = host?.ownerDocument.defaultView;
    const hostBg = host && hostWin ? hostWin.getComputedStyle(host).backgroundColor : "";
    if (!isTransparent(hostBg)) return hostBg;
    return "#fff";
  }
}
