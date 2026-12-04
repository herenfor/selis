/**
 * 桌面端多标签 LRU 保活运行时 Hook（P1-02）。
 *
 * 将多标签生命周期、LRU 淘汰与资源彻底释放（ProgressLease / ResourceServer / Book）
 * 从 `App.tsx` 收敛到本模块，消除切换已打开标签时的 336ms 定时器与书架绕道挂载。
 */
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { disposeBook } from "../../../core/book";
import type { Book } from "../../../core/types";
import type { BookContentPermissions } from "../../../render/bookContent/permissions";
import type { ChapterState } from "../../../render/paginator";
import type { ResourceServer } from "../../../render/resources";
import type { ChapterCountCollection } from "../../../ui/chapterCounts";
import type { ContentAxis } from "../../../ui/readerProgressAxis";
import type { ProgressLease } from "../../../ui/portableState/ownedProgressSessions";
import type { ReaderNavigationHistory, ReaderNavigationPosition } from "../../../ui/readerNavigationHistory";
import type { ReaderHandle } from "../../../ui/ReaderView";
import { releaseUnsavedLane, type SaveFailurePrompt } from "../../../ui/saveFailureExit";
import { getShelfStore } from "../../../ui/shelf";
import type { useProgressRuntime } from "../../../ui/useProgressRuntime";
import { uiText } from "../../../ui/localization/UiLanguageProvider";
import type { BookSession } from "../../../ui/useBookSession";
import {
  DEFAULT_MAX_KEEP_ALIVE_TABS,
  ReaderTabKeepAlivePool,
  type KeptAliveTabSession,
  type KeptTabPersistedAnchor,
} from "./keepAlivePool";

type TabProgressWriter = NonNullable<ReturnType<typeof useProgressRuntime>["progressWriterRef"]["current"]>;
type RetainUnsavedSampleFn = ReturnType<typeof useProgressRuntime>["retainUnsavedSample"];

export interface ActiveTabSnapshot {
  readonly id: string;
  readonly bookKey: string;
  readonly book: Book;
  readonly server: ResourceServer;
  readonly countCacheKey: string | null;
  readonly generation: number;
  readonly progressLease: ProgressLease | null;
  readonly spineIndex: number;
  readonly anchor: string | undefined;
  readonly anchorNonce: number;
  readonly startAtEnd: { nonce: number; atEnd: boolean };
  readonly initialPage: number | null;
  readonly initialAnchor: KeptTabPersistedAnchor | null;
  readonly initialAlignment: "reading-line" | "context";
  readonly chapterCounts: ChapterCountCollection;
  readonly baselineProgressPct: number;
  readonly contentAxis: ContentAxis | null;
  readonly readerHistory: ReaderNavigationHistory;
  readonly lastStablePosition: ReaderNavigationPosition;
  readonly chapterState: ChapterState;
  readonly displayReady: boolean;
  readonly displayedOnce: boolean;
  readonly bookContentPermissions?: BookContentPermissions;
  readonly readerHandle: ReaderHandle | null;
}

export interface KeepAliveTabHost {
  readonly readerTabsVisible: boolean;
  readonly activeSessionRef: BookSession["activeSessionRef"];
  readonly activeProgressLeaseRef: MutableRefObject<ProgressLease | null>;
  readonly progressWriterRef: MutableRefObject<TabProgressWriter | null>;
  readonly readerRef: MutableRefObject<ReaderHandle | null>;
  readonly currentShelfIdRef?: MutableRefObject<string | null>;
  readonly shelfBusyRef?: MutableRefObject<boolean>;
  readonly setShelfBusy?: (busy: boolean) => void;
  readonly setShelfBusyMessage?: (message: string) => void;
  readonly readActiveSnapshot: () => ActiveTabSnapshot | null;
  readonly applyRestoredTab: (tab: KeptAliveTabSession) => void;
  readonly persistShelfProgress: (explicit?: boolean) => void;
  readonly persistChapterCountCache: () => void;
  readonly retainUnsavedSample: RetainUnsavedSampleFn;
  readonly setSaveFailurePrompt: (prompt: SaveFailurePrompt | null) => void;
  readonly setShelfError: (message: string | null) => void;
  readonly closeForeground: () => void;
  readonly closeImageOverlay: () => void;
  readonly clearActiveBookBeforeColdSwitch: () => void;
}

export type CloseActiveTabOutcome =
  | { readonly status: "switched" }
  | { readonly status: "cold"; readonly nextId: string }
  | { readonly status: "empty" }
  | { readonly status: "cancelled" };

async function flushTabLease(
  lease: ProgressLease | null,
  writer: TabProgressWriter | null,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: unknown }> {
  if (!lease) return { ok: true };
  try {
    const saved = await writer?.flush(lease);
    if (saved?.status === "failed") {
      return { ok: false, error: saved.error };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}

async function commitTabLeaseRelease(
  lease: ProgressLease | null,
  writer: TabProgressWriter | null,
  flushed: { readonly ok: true } | { readonly ok: false; readonly error: unknown },
  options: {
    readonly retainUnsavedSample: RetainUnsavedSampleFn;
    readonly setShelfError: KeepAliveTabHost["setShelfError"];
    readonly onBeforeClose?: () => void;
  },
): Promise<void> {
  if (!lease) return;
  if (flushed.ok) {
    writer?.retire(lease);
    options.onBeforeClose?.();
    await getShelfStore().closeProgressLease?.(lease);
    return;
  }
  if (writer && releaseUnsavedLane(writer, lease, options.retainUnsavedSample(lease)) === "checkpoint") {
    options.onBeforeClose?.();
    await getShelfStore().closeProgressLease?.(lease).catch(() => undefined);
  }
  options.setShelfError(uiText("notice.progress.saveFailed", { error: String(flushed.error) }));
}

async function releaseTabLease(
  lease: ProgressLease | null,
  writer: TabProgressWriter | null,
  options: {
    readonly leaveUnsaved: boolean;
    readonly retainUnsavedSample: RetainUnsavedSampleFn;
    readonly setShelfError: KeepAliveTabHost["setShelfError"];
  },
): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: unknown }> {
  if (!lease) return { ok: true };
  const flushed = await flushTabLease(lease, writer);
  if (!flushed.ok && !options.leaveUnsaved) {
    return flushed;
  }
  await commitTabLeaseRelease(lease, writer, flushed, options);
  return { ok: true };
}

export function useKeepAliveTabRuntime(
  host: KeepAliveTabHost,
  maxAlive = DEFAULT_MAX_KEEP_ALIVE_TABS,
) {
  const hostRef = useRef(host);
  hostRef.current = host;

  const poolRef = useRef<ReaderTabKeepAlivePool | null>(null);
  if (!poolRef.current) {
    poolRef.current = new ReaderTabKeepAlivePool(maxAlive);
  }

  const [keptTabs, setKeptTabs] = useState<KeptAliveTabSession[]>([]);
  /** 卸载后待释放的书籍与 ResourceServer：等 React 卸完对应 ReaderView 再 revoke，避免读后撤销。 */
  const pendingDisposalsRef = useRef<KeptAliveTabSession[]>([]);

  const scheduleDisposeTabs = useCallback((tabs: readonly KeptAliveTabSession[], releaseLeases = true): void => {
    if (tabs.length === 0) return;
    const h = hostRef.current;
    for (const tab of tabs) {
      pendingDisposalsRef.current.push(tab);
      if (releaseLeases && tab.progressLease) {
        const lease = tab.progressLease;
        tab.progressLease = null;
        if (h.activeProgressLeaseRef.current === lease) {
          h.activeProgressLeaseRef.current = null;
        }
        void releaseTabLease(lease, h.progressWriterRef.current, {
          leaveUnsaved: true,
          retainUnsavedSample: h.retainUnsavedSample,
          setShelfError: h.setShelfError,
        });
      }
    }
  }, []);

  // React 提交并卸载对应 ReaderTabPane 之后，统一撤销 Blob URL 与原生归档句柄。
  useEffect(() => {
    const queue = pendingDisposalsRef.current;
    if (queue.length === 0) return;
    pendingDisposalsRef.current = [];
    const pool = poolRef.current!;
    const activeSession = hostRef.current.activeSessionRef.current;
    for (const tab of queue) {
      if (tab.server !== activeSession?.server && !pool.ownsServer(tab.server)) {
        tab.server.revokeAll();
      }
      if (tab.book !== activeSession?.book && !pool.ownsBook(tab.book)) {
        disposeBook(tab.book);
      }
    }
  }, [keptTabs]);

  // 组件卸载兜底：释放所有残余保活资源。
  useEffect(() => {
    const pool = poolRef.current!;
    return () => {
      const leftover = [...pendingDisposalsRef.current, ...pool.drainAll()];
      pendingDisposalsRef.current = [];
      const seenServers = new Set<ResourceServer>();
      const seenBooks = new Set<Book>();
      for (const tab of leftover) {
        if (!seenServers.has(tab.server)) {
          seenServers.add(tab.server);
          tab.server.revokeAll();
        }
        if (!seenBooks.has(tab.book)) {
          seenBooks.add(tab.book);
          disposeBook(tab.book);
        }
      }
    };
  }, []);

  const syncKeptTabsState = useCallback((): void => {
    setKeptTabs(poolRef.current!.mountOrderedEntries());
  }, []);

  /** 将当前活跃书的实时阅读状态写回保活池（不改挂载顺序）。 */
  const snapshotActiveTab = useCallback((): KeptAliveTabSession | null => {
    const h = hostRef.current;
    const snap = h.readActiveSnapshot();
    if (!snap) return null;
    const pool = poolRef.current!;
    const existing = pool.get(snap.id);
    if (existing && existing.book === snap.book && existing.server === snap.server) {
      pool.update(snap.id, {
        progressLease: snap.progressLease,
        spineIndex: snap.spineIndex,
        anchor: snap.anchor,
        anchorNonce: snap.anchorNonce,
        startAtEnd: snap.startAtEnd,
        initialPage: snap.initialPage,
        initialAnchor: snap.initialAnchor,
        initialAlignment: snap.initialAlignment,
        chapterCounts: snap.chapterCounts,
        baselineProgressPct: snap.baselineProgressPct,
        contentAxis: snap.contentAxis,
        readerHistory: snap.readerHistory,
        lastStablePosition: snap.lastStablePosition,
        chapterState: snap.chapterState,
        displayReady: snap.displayReady,
        displayedOnce: snap.displayedOnce,
        bookContentPermissions: snap.bookContentPermissions,
        readerHandle: snap.readerHandle ?? existing.readerHandle,
      });
      return existing;
    }
    if (!h.readerTabsVisible) return null;
    const entry: KeptAliveTabSession = { ...snap };
    const { replaced, evicted } = pool.upsert(entry);
    const toDispose: KeptAliveTabSession[] = [];
    if (replaced) toDispose.push(replaced);
    if (evicted.length > 0) toDispose.push(...evicted);
    if (toDispose.length > 0) scheduleDisposeTabs(toDispose, true);
    syncKeptTabsState();
    return entry;
  }, [scheduleDisposeTabs, syncKeptTabsState]);

  /** 新打开一本书后登记入池；若超出 LRU 上限，立即淘汰并释放最旧标签。 */
  const registerOpenedTab = useCallback((): void => {
    const h = hostRef.current;
    if (!h.readerTabsVisible) return;
    const snap = h.readActiveSnapshot();
    if (!snap) return;
    const pool = poolRef.current!;
    const existing = pool.get(snap.id);
    if (existing && existing.book === snap.book && existing.server === snap.server) {
      pool.activate(snap.id);
      pool.update(snap.id, {
        progressLease: snap.progressLease,
        spineIndex: snap.spineIndex,
        anchor: snap.anchor,
        anchorNonce: snap.anchorNonce,
        startAtEnd: snap.startAtEnd,
        initialPage: snap.initialPage,
        initialAnchor: snap.initialAnchor,
        initialAlignment: snap.initialAlignment,
        chapterCounts: snap.chapterCounts,
        baselineProgressPct: snap.baselineProgressPct,
        contentAxis: snap.contentAxis,
        readerHistory: snap.readerHistory,
        lastStablePosition: snap.lastStablePosition,
        chapterState: snap.chapterState,
        displayReady: snap.displayReady,
        displayedOnce: snap.displayedOnce,
        bookContentPermissions: snap.bookContentPermissions,
      });
      return;
    }
    const { replaced, evicted } = pool.upsert({ ...snap });
    const toDispose: KeptAliveTabSession[] = [];
    if (replaced) toDispose.push(replaced);
    if (evicted.length > 0) toDispose.push(...evicted);
    if (toDispose.length > 0) scheduleDisposeTabs(toDispose, true);
    syncKeptTabsState();
  }, [scheduleDisposeTabs, syncKeptTabsState]);

  /**
   * 瞬时切换至池内已保活标签（< 16ms）：
   * 严禁调用 setView("shelf")、严禁 336ms 定时器、严禁销毁重开 Book。
   */
  const switchToKeptTab = useCallback((targetId: string): boolean => {
    const h = hostRef.current;
    const pool = poolRef.current!;
    if (!h.readerTabsVisible || !pool.has(targetId)) return false;

    // 1) 提交切出标签的当前进度样本（同步落入 writer 队列，后台异步刷盘不阻塞切换）。
    h.persistShelfProgress(true);
    h.persistChapterCountCache();
    const outgoingLease = h.activeProgressLeaseRef.current;
    if (outgoingLease) {
      void h.progressWriterRef.current?.flush(outgoingLease).catch(() => undefined);
    }

    // 2) 将切出标签的实时状态快照存入池中。
    snapshotActiveTab();

    // 3) 激活目标标签（刷新 MRU，不改变 DOM 挂载顺序）。
    const target = pool.activate(targetId);
    if (!target) return false;

    // 4) 关闭浮层并在同一帧同步恢复目标标签的全部阅读状态。
    h.closeImageOverlay();
    h.closeForeground();
    h.applyRestoredTab(target);
    return true;
  }, [snapshotActiveTab]);

  /** 切往未保活（冷恢复/新开）标签前：把当前活跃标签泊入保活池，准备原位冷开。 */
  const prepareColdTabSwitch = useCallback((): void => {
    const h = hostRef.current;
    h.persistShelfProgress(true);
    h.persistChapterCountCache();
    h.closeImageOverlay();
    h.closeForeground();
    snapshotActiveTab();
  }, [snapshotActiveTab]);

  /** 关闭后台（非活跃）保活标签：彻底释放其 ProgressLease、Blob URL 与归档句柄。 */
  const closeInactiveKeptTab = useCallback(async (id: string): Promise<void> => {
    const pool = poolRef.current!;
    const removed = pool.remove(id);
    if (!removed) return;
    const h = hostRef.current;
    const lease = removed.progressLease;
    removed.progressLease = null;
    scheduleDisposeTabs([removed], false);
    syncKeptTabsState();
    await releaseTabLease(lease, h.progressWriterRef.current, {
      leaveUnsaved: true,
      retainUnsavedSample: h.retainUnsavedSample,
      setShelfError: h.setShelfError,
    });
  }, [scheduleDisposeTabs, syncKeptTabsState]);

  /**
   * 关闭当前活跃标签并直接切到下一个标签（不绕道书架）：
   * 1. 占用共享操作锁防止异步刷盘期间其它切签/关签抢先提交；
   * 2. 先刷盘关闭标签；若失败，弹出定向 `kind: "close-tab"` 失败提示并完整保留原可写租约；
   * 3. 刷盘成功后重新解析最新有效后继标签，原子移除释放关闭标签并瞬时切入后继。
   */
  const closeActiveTabAndSwitch = useCallback(async (
    closingId: string,
    resolveNextId: () => string | null,
    onClosedCommit: () => void,
    leaveUnsaved = false,
  ): Promise<CloseActiveTabOutcome> => {
    const h = hostRef.current;
    const pool = poolRef.current!;
    if (h.shelfBusyRef?.current) return { status: "cancelled" };
    if (h.shelfBusyRef) h.shelfBusyRef.current = true;
    h.setShelfBusyMessage?.(uiText("notice.progress.saving"));
    h.setShelfBusy?.(true);
    try {
      h.closeImageOverlay();
      h.persistShelfProgress(true);
      h.persistChapterCountCache();

      const activeLease = h.activeProgressLeaseRef.current;
      const flushed = await flushTabLease(activeLease, h.progressWriterRef.current);
      if (!flushed.ok && !leaveUnsaved) {
        h.setSaveFailurePrompt({ kind: "close-tab", closingId, error: String(flushed.error) });
        return { status: "cancelled" };
      }
      if (h.currentShelfIdRef && h.currentShelfIdRef.current !== closingId) {
        return { status: "cancelled" };
      }

      await commitTabLeaseRelease(activeLease, h.progressWriterRef.current, flushed, {
        retainUnsavedSample: h.retainUnsavedSample,
        setShelfError: h.setShelfError,
        onBeforeClose: () => {
          if (h.activeProgressLeaseRef.current === activeLease) {
            h.activeProgressLeaseRef.current = null;
          }
        },
      });

      const removed = pool.remove(closingId);
      if (removed) {
        removed.progressLease = null;
        scheduleDisposeTabs([removed], false);
      }
      onClosedCommit();

      const nextId = resolveNextId();
      if (!nextId) {
        syncKeptTabsState();
        return { status: "empty" };
      }

      const nextKept = pool.activate(nextId);
      if (nextKept) {
        h.closeForeground();
        h.applyRestoredTab(nextKept);
        syncKeptTabsState();
        return { status: "switched" };
      }

      h.clearActiveBookBeforeColdSwitch();
      syncKeptTabsState();
      return { status: "cold", nextId };
    } finally {
      if (h.shelfBusyRef) h.shelfBusyRef.current = false;
      h.setShelfBusy?.(false);
    }
  }, [scheduleDisposeTabs, syncKeptTabsState]);

  /**
   * 真正离开阅读器返回书架时：采用两阶段提交（先 flush 全部后台租约、全部通过或用户显式
   * `leaveUnsaved` 后再统一 retire/close 并清空保活池），确保任意单本保存失败取消退出时，
   * 前台与所有后台保活标签均继续持有可写进度租约。
   */
  const drainKeptTabsForLeave = useCallback(async (
    leaveUnsaved: boolean,
    activeId: string | null,
  ): Promise<boolean> => {
    const h = hostRef.current;
    const pool = poolRef.current!;
    const all = pool.mountOrderedEntries();
    const candidates: Array<{ readonly tab: KeptAliveTabSession; readonly lease: ProgressLease }> = [];
    const seen = new Set<ProgressLease>();
    for (const tab of all) {
      if (tab.id === activeId) continue;
      const lease = tab.progressLease;
      if (!lease || lease === h.activeProgressLeaseRef.current || seen.has(lease)) continue;
      seen.add(lease);
      candidates.push({ tab, lease });
    }

    // Phase 1: Flush every background lease before retiring or closing any lease.
    const flushedList: Array<{
      readonly tab: KeptAliveTabSession;
      readonly lease: ProgressLease;
      readonly result: { readonly ok: true } | { readonly ok: false; readonly error: unknown };
    }> = [];
    for (const item of candidates) {
      const result = await flushTabLease(item.lease, h.progressWriterRef.current);
      if (!result.ok && !leaveUnsaved) {
        h.setSaveFailurePrompt({ kind: "shelf", error: String(result.error) });
        return false;
      }
      flushedList.push({ ...item, result });
    }

    // Phase 2: All background flushes succeeded (or user explicitly chose leaveUnsaved); commit releases.
    for (const item of flushedList) {
      await commitTabLeaseRelease(item.lease, h.progressWriterRef.current, item.result, {
        retainUnsavedSample: h.retainUnsavedSample,
        setShelfError: h.setShelfError,
      });
      item.tab.progressLease = null;
    }

    const drained = pool.drainAll();
    const backgroundOnly = drained.filter((tab) => tab.id !== activeId);
    if (backgroundOnly.length > 0) {
      scheduleDisposeTabs(backgroundOnly, false);
    }
    syncKeptTabsState();
    return true;
  }, [scheduleDisposeTabs, syncKeptTabsState]);

  /** 后台标签完成首次渲染或页态变更时，仅回写所属池条目，严禁触碰当前前台阅读态。 */
  const recordBackgroundPageState = useCallback((tabId: string, state: ChapterState): void => {
    poolRef.current!.update(tabId, { chapterState: state });
  }, []);

  const recordBackgroundDisplayReady = useCallback((tabId: string): void => {
    poolRef.current!.update(tabId, { displayReady: true, displayedOnce: true });
  }, []);

  /** 同步裁剪：剔除已不在标签栏中或窗口变窄关闭标签模式时的孤立保活标签。 */
  const pruneKeptTabs = useCallback((keep: (id: string) => boolean): void => {
    const pool = poolRef.current!;
    const removed = pool.prune(keep);
    if (removed.length === 0) return;
    scheduleDisposeTabs(removed, true);
    syncKeptTabsState();
  }, [scheduleDisposeTabs, syncKeptTabsState]);

  const bindTabHandle = useCallback((tabId: string, handle: ReaderHandle | null): void => {
    const entry = poolRef.current!.get(tabId);
    if (entry) entry.readerHandle = handle;
  }, []);

  const isSessionKeptAlive = useCallback((session: { readonly book: Book; readonly server: ResourceServer }): boolean => {
    const pool = poolRef.current!;
    return pool.ownsBook(session.book) || pool.ownsServer(session.server);
  }, []);

  const isLeaseKeptAlive = useCallback((lease: ProgressLease, openingBookId: string): boolean => {
    if (lease.bookId === openingBookId) return false;
    return poolRef.current!.ownsLease(lease);
  }, []);

  const isTabKeptAlive = useCallback((id: string): boolean => poolRef.current!.has(id), []);

  const keptProgressLeases = useCallback((): ProgressLease[] => {
    const leases: ProgressLease[] = [];
    for (const tab of poolRef.current!.mountOrderedEntries()) {
      if (tab.progressLease) leases.push(tab.progressLease);
    }
    return leases;
  }, []);

  return {
    keptTabs,
    registerOpenedTab,
    snapshotActiveTab,
    switchToKeptTab,
    prepareColdTabSwitch,
    closeInactiveKeptTab,
    closeActiveTabAndSwitch,
    drainKeptTabsForLeave,
    recordBackgroundPageState,
    recordBackgroundDisplayReady,
    pruneKeptTabs,
    bindTabHandle,
    isSessionKeptAlive,
    isLeaseKeptAlive,
    isTabKeptAlive,
    keptProgressLeases,
  };
}
