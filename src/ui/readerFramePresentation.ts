/**
 * 换章显示状态的纯模型：给定活动帧和换章阶段，算出每个 iframe 应有的
 * 可见性/无障碍属性，以及容器上的动画阶段。
 *
 * 这些值必须由 ReaderFrameStage 在**一次同步事务**里写进 DOM：新章 iframe
 * 变为可见的那一帧，aria-hidden、data-frame-active 和入场动画阶段已经就位。
 * 否则浏览器会先画一帧“已就位、但动画选择器还没匹配”的中间态，下一帧再
 * 跳回动画起点（Issue #28 的换章抖动）。
 */

export type ReaderFrameName = "primary" | "secondary" | "tertiary" | "quaternary" | "quinary" | "warmup";
export type LiveReaderFrameName = Exclude<ReaderFrameName, "warmup">;
/** 视觉方向：1 = 下一页（向右翻），-1 = 上一页。 */
export type TurnDirection = 1 | -1;
/** 动画选择器上的方向名，与 `data-turn-exit` / `data-turn-enter` 的取值一致。 */
export type TurnSide = "next" | "prev";

export type ChapterTurnPhase =
  | { readonly kind: "idle" }
  | { readonly kind: "exit"; readonly direction: TurnDirection }
  | { readonly kind: "enter"; readonly direction: TurnDirection };

export const LIVE_READER_FRAME_NAMES: readonly LiveReaderFrameName[] = [
  "primary",
  "secondary",
  "tertiary",
  "quaternary",
  "quinary",
];

export const READER_FRAME_NAMES: readonly ReaderFrameName[] = [...LIVE_READER_FRAME_NAMES, "warmup"];

export interface FramePresentation {
  readonly ariaHidden: boolean;
  readonly visible: boolean;
  readonly zIndex: number;
  /** 只有活动帧为 true：CSS 动画只挂在活动帧上，不再借用 aria-hidden。 */
  readonly active: boolean;
}

export interface FrameStageSnapshot {
  readonly frames: Readonly<Record<ReaderFrameName, FramePresentation>>;
  readonly turnExit: TurnSide | null;
  readonly turnEnter: TurnSide | null;
}

export function turnSide(direction: TurnDirection): TurnSide {
  return direction === 1 ? "next" : "prev";
}

/** 活动帧可见、可访问；其余帧（含 warmup）隐藏且不进无障碍树。 */
export function framePresentation(active: LiveReaderFrameName): Readonly<Record<ReaderFrameName, FramePresentation>> {
  const frames = {} as Record<ReaderFrameName, FramePresentation>;
  for (const name of READER_FRAME_NAMES) {
    const isActive = name === active;
    frames[name] = {
      ariaHidden: !isActive,
      visible: isActive,
      zIndex: isActive ? 1 : 0,
      active: isActive,
    };
  }
  return frames;
}

export function turnAttributes(phase: ChapterTurnPhase): { turnExit: TurnSide | null; turnEnter: TurnSide | null } {
  switch (phase.kind) {
    case "exit":
      return { turnExit: turnSide(phase.direction), turnEnter: null };
    case "enter":
      return { turnExit: null, turnEnter: turnSide(phase.direction) };
    default:
      return { turnExit: null, turnEnter: null };
  }
}

/** 一次揭示要落地的完整 DOM 状态；stage 用它保证帧属性和动画阶段同帧写入。 */
export function frameStageSnapshot(active: LiveReaderFrameName, phase: ChapterTurnPhase): FrameStageSnapshot {
  return { frames: framePresentation(active), ...turnAttributes(phase) };
}
