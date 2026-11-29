import {
  READER_FRAME_NAMES,
  turnAttributes,
  turnSide,
  framePresentation,
  type ChapterTurnPhase,
  type LiveReaderFrameName,
  type ReaderFrameName,
  type TurnDirection,
} from "./readerFramePresentation";

export interface ReaderFrameStageOptions {
  /** 读当前阅读器容器；组件卸载后返回 null。 */
  container: () => HTMLElement | null;
  /** 读当前已挂载的 iframe；未挂载的帧可以缺省或为 null。 */
  frames: () => ReadonlyMap<ReaderFrameName, HTMLIFrameElement | null>;
}

/**
 * 换章显示的唯一写入者：帧的可见性、z-index、aria-hidden、data-frame-active
 * 和容器上的动画阶段都由这里在**一次同步调用**里落地。
 *
 * React 不再渲染这些属性，避免“命令式写入 → React 下一次提交又改回去”的
 * 中间帧；CSS 动画只认 `data-frame-active` / `data-turn-*`，不再借用
 * `aria-hidden` 当动画开关（Issue #28）。
 */
export class ReaderFrameStage {
  private active: LiveReaderFrameName = "primary";
  private phase: ChapterTurnPhase = { kind: "idle" };
  private turnAnim: TurnDirection | null = null;
  private disposed = false;

  constructor(private readonly options: ReaderFrameStageOptions) {}

  get activeFrame(): LiveReaderFrameName {
    return this.active;
  }

  get currentPhase(): ChapterTurnPhase {
    return this.phase;
  }

  /**
   * 一次同步事务：新帧可见、旧帧隐藏、aria-hidden 与入场阶段同帧就位。
   * 默认沿用当前阶段；升格预读章时传入 `enter` 阶段，避免先露出再回跳。
   */
  reveal(frame: LiveReaderFrameName, phase: ChapterTurnPhase = this.phase): void {
    if (this.disposed) return;
    this.active = frame;
    this.phase = phase;
    this.applyFrames();
    this.applyTurnPhase();
  }

  /** 只改换章阶段（滑动退出/入场、定时清理），不重新揭示帧。 */
  setTurnPhase(phase: ChapterTurnPhase): void {
    if (this.disposed) return;
    this.phase = phase;
    this.applyTurnPhase();
  }

  /** 淡入/覆盖的 180ms 落位动画；清除由 ReaderView 的定时器负责。 */
  setTurnAnim(direction: TurnDirection | null): void {
    if (this.disposed) return;
    this.turnAnim = direction;
    this.applyTurnAnim();
  }

  /** 挂载后同步一次：首帧前把初始隐藏态和 aria-hidden 落到 DOM。 */
  sync(): void {
    if (this.disposed) return;
    this.applyFrames();
    this.applyTurnPhase();
    this.applyTurnAnim();
  }

  dispose(): void {
    this.disposed = true;
  }

  private applyFrames(): void {
    const frames = this.options.frames();
    const presentation = framePresentation(this.active);
    for (const name of READER_FRAME_NAMES) {
      const iframe = frames.get(name);
      if (!iframe) continue;
      const frame = presentation[name];
      iframe.setAttribute("aria-hidden", frame.ariaHidden ? "true" : "false");
      if (frame.active) iframe.setAttribute("data-frame-active", "true");
      else iframe.removeAttribute("data-frame-active");
      if (frame.visible) iframe.style.removeProperty("visibility");
      else iframe.style.setProperty("visibility", "hidden", "important");
      iframe.style.zIndex = String(frame.zIndex);
    }
  }

  private applyTurnPhase(): void {
    const container = this.options.container();
    if (!container) return;
    const { turnExit, turnEnter } = turnAttributes(this.phase);
    if (turnExit) container.dataset.turnExit = turnExit;
    else delete container.dataset.turnExit;
    if (turnEnter) container.dataset.turnEnter = turnEnter;
    else delete container.dataset.turnEnter;
  }

  private applyTurnAnim(): void {
    const container = this.options.container();
    if (!container) return;
    if (this.turnAnim === null) delete container.dataset.turnAnim;
    else container.dataset.turnAnim = turnSide(this.turnAnim);
  }
}
