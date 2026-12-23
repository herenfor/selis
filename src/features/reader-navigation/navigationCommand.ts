/**
 * 阅读器跨章／章内定位命令的单一真源（Single Source of Truth）。
 *
 * 将原先散落在 App、5 个 hook、多标签保活池与三个阅读视图之间的 7 个平行导航状态
 * （anchor / anchorNonce / startAtEnd / initialAnchor / initialPage / initialAlignment /
 * preciseTarget）收敛为一个互斥命令对象：
 * - `boundary`（自然翻章，含 `start | end`）与显式定位目标在类型层面彻底互斥，不可能串台；
 * - 单调递增的 `id` 取代双 nonce 互猜，`explicitEpoch` 仅在显式跳转/重置时递增以保留双页
 *   预备层跨章无缝接管；
 * - `settled` 标记避免已消费命令在保活标签切回或 StrictMode/视图重挂时重放。
 */
import type { PreciseNavigationRequest } from "../../render/paginator";
import type { PersistedNavigationAnchor as PersistedReaderAnchor } from "../../render/navigationAnchor";

export type NavigationAlignment = "reading-line" | "context";

export type PreciseNavigationTarget = PreciseNavigationRequest & {
  readonly chapterPath: string;
};

export type ChapterEntryTarget =
  | { readonly kind: "boundary"; readonly edge: "start" | "end" }
  | { readonly kind: "chapter-start" }
  | { readonly kind: "fragment"; readonly fragment: string }
  | {
      readonly kind: "anchor";
      readonly readingAnchor: PersistedReaderAnchor | null;
      readonly fallbackPage: number | null;
      readonly alignment: NavigationAlignment;
    }
  | {
      readonly kind: "precise";
      readonly target: PreciseNavigationTarget;
      readonly referenceAnchor: PersistedReaderAnchor | null;
      readonly alignment: NavigationAlignment;
    };

export type ExplicitChapterEntryTarget = Exclude<ChapterEntryTarget, { readonly kind: "boundary" }>;

export interface ChapterNavigationCommand {
  /** 单调递增命令号；消费端按 id 去重。 */
  readonly id: number;
  /** 仅在显式跳转/开书/重置时递增；边界翻章保持不变，供双页预备层无缝接管。 */
  readonly explicitEpoch: number;
  readonly spineIndex: number;
  readonly target: ChapterEntryTarget;
  /** display-ready 或 unresolved 结算后为 true；已结算命令不会在重挂/切回标签时重放。 */
  readonly settled: boolean;
}

export interface AdoptedNavigationCommand {
  readonly spineIndex: number;
  readonly commandId: number;
}

export interface NavigationCommandTracker {
  committedId: number | null;
}

export interface NavigationCommandTransaction {
  readonly startAtEnd: boolean;
  readonly explicitNavigation: boolean;
  commit(): void;
  rollbackIfUncommitted(): void;
}

export const CHAPTER_START_TARGET: { readonly kind: "chapter-start" } = Object.freeze({ kind: "chapter-start" });
export const BOUNDARY_START_TARGET: { readonly kind: "boundary"; readonly edge: "start" } = Object.freeze({ kind: "boundary", edge: "start" });
export const BOUNDARY_END_TARGET: { readonly kind: "boundary"; readonly edge: "end" } = Object.freeze({ kind: "boundary", edge: "end" });

export function createInitialNavigationCommand(spineIndex = 0): ChapterNavigationCommand {
  return {
    id: 0,
    explicitEpoch: 0,
    spineIndex,
    target: CHAPTER_START_TARGET,
    settled: true,
  };
}

/** 双页隐藏预备层专用的负数命令号，永不与 App 的真实命令号冲突。 */
export function createStandbyNavigationCommand(
  spineIndex: number,
  edge: "start" | "end",
): ChapterNavigationCommand {
  return {
    id: edge === "end" ? -2 : -1,
    explicitEpoch: -1,
    spineIndex,
    target: edge === "end" ? BOUNDARY_END_TARGET : BOUNDARY_START_TARGET,
    settled: false,
  };
}

/** 并排图页非当前选中叶的静默驻留命令。 */
export function createCompanionLeafNavigationCommand(spineIndex: number): ChapterNavigationCommand {
  return {
    id: 0,
    explicitEpoch: 0,
    spineIndex,
    target: CHAPTER_START_TARGET,
    settled: true,
  };
}

export function isBoundaryNavigation(command: ChapterNavigationCommand): boolean {
  return !command.settled && command.target.kind === "boundary";
}

export function isBackwardBoundaryNavigation(command: ChapterNavigationCommand): boolean {
  return !command.settled && command.target.kind === "boundary" && command.target.edge === "end";
}

export function isExplicitNavigationCommand(command: ChapterNavigationCommand): boolean {
  return command.target.kind !== "boundary";
}

export function navigationFragment(command: ChapterNavigationCommand): string | undefined {
  return !command.settled && command.target.kind === "fragment" ? command.target.fragment : undefined;
}

export function navigationReadingAnchor(command: ChapterNavigationCommand): PersistedReaderAnchor | null {
  if (command.settled) return null;
  if (command.target.kind === "anchor") return command.target.readingAnchor;
  if (command.target.kind === "precise") return command.target.referenceAnchor;
  return null;
}

export function navigationFallbackPage(command: ChapterNavigationCommand): number | null {
  if (command.settled) return null;
  if (command.target.kind === "anchor") return command.target.fallbackPage;
  return null;
}

export function navigationAlignment(command: ChapterNavigationCommand): NavigationAlignment {
  if (!command.settled && (command.target.kind === "anchor" || command.target.kind === "precise")) {
    return command.target.alignment;
  }
  return "context";
}

export function navigationPreciseTarget(command: ChapterNavigationCommand): PreciseNavigationTarget | null {
  return !command.settled && command.target.kind === "precise" ? command.target.target : null;
}

/**
 * 结算当前命令：保留 id 与 explicitEpoch（不触发 ReaderView 重加载或预备层失效），
 * 清空一次性定位载荷并将 settled 置 true，杜绝后续保活切回或重挂载重放旧定位。
 */
export function markNavigationCommandSettled(
  command: ChapterNavigationCommand,
): ChapterNavigationCommand {
  if (command.settled && command.target.kind === "chapter-start") return command;
  return {
    id: command.id,
    explicitEpoch: command.explicitEpoch,
    spineIndex: command.spineIndex,
    target: CHAPTER_START_TARGET,
    settled: true,
  };
}

/** 初始化消费追踪器：未结算命令留待首次真正提交再记录，兼容 StrictMode 双挂载。 */
export function createNavigationCommandTracker(
  command: ChapterNavigationCommand,
): NavigationCommandTracker {
  return {
    committedId: command.settled ? command.id : null,
  };
}

/** 预备层就地接管时直接同步消费该命令号。 */
export function adoptNavigationCommand(
  tracker: NavigationCommandTracker,
  commandId: number,
): void {
  tracker.committedId = commandId;
}

/**
 * 启动一次章节加载消费事务：
 * - 未提交前发生清理（StrictMode 或快速取消）时回滚，不误吞反向翻章；
 * - 显式跳转直接由 target.kind 判定，即使视图全新挂载也不会被误判为章末进入。
 */
export function beginNavigationCommand(
  tracker: NavigationCommandTracker,
  command: ChapterNavigationCommand,
): NavigationCommandTransaction {
  const prevId = tracker.committedId;
  const isFresh = !command.settled && command.id !== prevId;
  const explicitNavigation = command.target.kind !== "boundary";
  const startAtEnd = isFresh && command.target.kind === "boundary" && command.target.edge === "end";
  tracker.committedId = command.id;
  let committed = false;

  return {
    startAtEnd,
    explicitNavigation,
    commit() {
      committed = true;
    },
    rollbackIfUncommitted() {
      if (committed) return;
      tracker.committedId = prevId;
    },
  };
}
