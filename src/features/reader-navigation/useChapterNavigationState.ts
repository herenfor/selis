/**
 * 阅读器导航状态单一入口：统一管理当前 `spineIndex` 与互斥 `ChapterNavigationCommand`。
 *
 * 所有跨章翻页、书签/笔记/目录/搜索/历史跳转、开书恢复、滚动自然越章、保活标签切换
 * 与会话重置均通过此 hook 原子提交，杜绝多处散落 setter 漏清旧状态。
 */
import { useCallback, useMemo, useRef, useState, type MutableRefObject } from "react";
import {
  BOUNDARY_END_TARGET,
  BOUNDARY_START_TARGET,
  createInitialNavigationCommand,
  markNavigationCommandSettled,
  type ChapterNavigationCommand,
  type ExplicitChapterEntryTarget,
} from "./navigationCommand";

export interface ChapterNavigationActions {
  /** 当前可见章节索引（同步 ref，供回调与滚动观察读取）。 */
  readonly spineIndex: number;
  readonly spineIndexRef: MutableRefObject<number>;
  /** 当前章节导航命令（单一真源）。 */
  readonly navigation: ChapterNavigationCommand;
  /** 翻页越过章节边界（不递增 explicitEpoch，允许双页预备层无缝接管）。 */
  readonly dispatchBoundaryTurn: (spineIndex: number, edge: "start" | "end") => void;
  /** 显式跳转（书签/笔记/目录/内链/搜索/历史/切模式/开书恢复），互斥替换一切旧定位状态。 */
  readonly dispatchExplicitJump: (spineIndex: number, target: ExplicitChapterEntryTarget) => void;
  /** 连续滚动观察到自然越章：仅静默更新可见 spineIndex，绝不触发新跳转命令。 */
  readonly syncVisibleSpineIndex: (spineIndex: number) => void;
  /** 本次导航落定或解析失败后结算，清空一次性定位载荷防止后续重放。 */
  readonly settleNavigation: () => void;
  /** 瞬时切回保活标签：直接恢复其已结算或未完成的导航快照。 */
  readonly restoreTabNavigation: (spineIndex: number, command: ChapterNavigationCommand) => void;
  /** 离开阅读器或冷切清空前复位，确保新书绝不继承上一本书的任何导航状态。 */
  readonly resetNavigation: () => void;
}

export function useChapterNavigationState(): ChapterNavigationActions {
  const [spineIndex, setSpineIndex] = useState(0);
  const spineIndexRef = useRef(0);
  spineIndexRef.current = spineIndex;

  const [navigation, setNavigation] = useState<ChapterNavigationCommand>(() =>
    createInitialNavigationCommand(0),
  );
  const nextCommandIdRef = useRef(1);
  const nextExplicitEpochRef = useRef(1);

  const dispatchBoundaryTurn = useCallback((index: number, edge: "start" | "end") => {
    const id = nextCommandIdRef.current++;
    spineIndexRef.current = index;
    setSpineIndex(index);
    setNavigation((prev) => ({
      id,
      explicitEpoch: prev.explicitEpoch,
      spineIndex: index,
      target: edge === "end" ? BOUNDARY_END_TARGET : BOUNDARY_START_TARGET,
      settled: false,
    }));
  }, []);

  const dispatchExplicitJump = useCallback((index: number, target: ExplicitChapterEntryTarget) => {
    const id = nextCommandIdRef.current++;
    const explicitEpoch = nextExplicitEpochRef.current++;
    spineIndexRef.current = index;
    setSpineIndex(index);
    setNavigation({
      id,
      explicitEpoch,
      spineIndex: index,
      target,
      settled: false,
    });
  }, []);

  const syncVisibleSpineIndex = useCallback((index: number) => {
    spineIndexRef.current = index;
    setSpineIndex(index);
  }, []);

  const settleNavigation = useCallback(() => {
    setNavigation((prev) => markNavigationCommandSettled(prev));
  }, []);

  const restoreTabNavigation = useCallback((index: number, command: ChapterNavigationCommand) => {
    // 保持计数器始终严格大于池中已有快照的序号，防止后续切回再触发命令号碰撞。
    if (command.id >= nextCommandIdRef.current) nextCommandIdRef.current = command.id + 1;
    if (command.explicitEpoch >= nextExplicitEpochRef.current) {
      nextExplicitEpochRef.current = command.explicitEpoch + 1;
    }
    spineIndexRef.current = index;
    setSpineIndex(index);
    setNavigation(command);
  }, []);

  const resetNavigation = useCallback(() => {
    const explicitEpoch = nextExplicitEpochRef.current++;
    spineIndexRef.current = 0;
    setSpineIndex(0);
    setNavigation({
      ...createInitialNavigationCommand(0),
      explicitEpoch,
    });
  }, []);

  return useMemo(
    () => ({
      spineIndex,
      spineIndexRef,
      navigation,
      dispatchBoundaryTurn,
      dispatchExplicitJump,
      syncVisibleSpineIndex,
      settleNavigation,
      restoreTabNavigation,
      resetNavigation,
    }),
    [
      spineIndex,
      navigation,
      dispatchBoundaryTurn,
      dispatchExplicitJump,
      syncVisibleSpineIndex,
      settleNavigation,
      restoreTabNavigation,
      resetNavigation,
    ],
  );
}
