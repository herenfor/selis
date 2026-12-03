/**
 * 桌面端多标签 LRU 保活运行时 Hook（P1-02）。
 *
 * 将多标签生命周期、LRU 淘汰与资源彻底释放（ProgressLease / ResourceServer / Book）
 * 从 `App.tsx` 收敛到本模块，消除切换已打开标签时的 336ms 定时器与书架绕道挂载。
 */
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { disposeBook } from "../../../core/book";
import type { Book } from "../../../core/types";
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
  readonly readerHandle: ReaderHandle | null;
}

export interface KeepAliveTabHost {
  readonly readerTabsVisible: boolean;
  readonly activeSessionRef: BookSession["activeSessionRef"];
  readonly activeProgressLeaseRef: MutableRefObject<ProgressLease | null>;
  readonly progressWriterRef: MutableRefObject<TabProgressWriter | null>;
  readonly readerRef: MutableRefObject<ReaderHandle | null>;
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
  try {
    const saved = await writer?.flush(lease);
    if (saved?.status === "failed") {
      if (!options.leaveUnsaved) return { ok: false, error: saved.error };
      if (writer && releaseUnsavedLane(writer, lease, options.retainUnsavedSample(lease)) === "checkpoint") {
        await getShelfStore().closeProgressLease?.(lease).catch(() => undefined);
      }
      options.setShelfError(uiText("notice.progress.saveFailed", { error: String(saved.error) }));
      return { ok: true };
    }
    writer?.retire(lease);
    await getShelfStore().closeProgressLease?.(lease);
    return { ok: true };
  } catch (error) {
    if (options.leaveUnsaved) return { ok: true };
    return { ok: false, error };
  }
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
   * 先确保关闭标签的进度安全刷盘；成功后再移除释放其资源，并瞬时切入 `nextId`（若在池中）
   * 或返回 `"cold"` 由调用方在阅读视图内直接冷开 `nextId`。
   */
  const closeActiveTabAndSwitch = useCallback(async (
    closingId: string,
    nextId: string,
    onClosedCommit: () => void,
  ): Promise<"switched" | "cold" | "cancelled"> => {
    const h = hostRef.current;
    const pool = poolRef.current!;
    h.closeImageOverlay();
    h.persistShelfProgress(true);
    h.persistChapterCountCache();

    const activeLease = h.activeProgressLeaseRef.current;
    const saved = await releaseTabLease(activeLease, h.progressWriterRef.current, {
      leaveUnsaved: false,
      retainUnsavedSample: h.retainUnsavedSample,
      setShelfError: h.setShelfError,
    });
    if (!saved.ok) {
      h.setSaveFailurePrompt({ kind: "shelf", error: String(saved.error) });
      return "cancelled";
    }
    if (h.activeProgressLeaseRef.current === activeLease) {
      h.activeProgressLeaseRef.current = null;
    }

    const removed = pool.remove(closingId);
    if (removed) {
      removed.progressLease = null;
      scheduleDisposeTabs([removed], false);
    }
    onClosedCommit();

    const nextKept = pool.activate(nextId);
    if (nextKept) {
      h.closeForeground();
      h.applyRestoredTab(nextKept);
      syncKeptTabsState();
      return "switched";
    }

    h.clearActiveBookBeforeColdSwitch();
    syncKeptTabsState();
    return "cold";
  }, [scheduleDisposeTabs, syncKeptTabsState]);

  /** 真正离开阅读器返回书架时：刷盘并关闭全部后台保活标签的租约，并在卸载后释放全部资源。 */
  const drainKeptTabsForLeave = useCallback(async (
    leaveUnsaved: boolean,
    activeId: string | null,
  ): Promise<boolean> => {
    const h = hostRef.current;
    const pool = poolRef.current!;
    const all = pool.mountOrderedEntries();
    for (const tab of all) {
      if (tab.id === activeId) continue;
      const lease = tab.progressLease;
      if (!lease || lease === h.activeProgressLeaseRef.current) continue;
      const result = await releaseTabLease(lease, h.progressWriterRef.current, {
        leaveUnsaved,
        retainUnsavedSample: h.retainUnsavedSample,
        setShelfError: h.setShelfError,
      });
      if (!result.ok) {
        h.setSaveFailurePrompt({ kind: "shelf", error: String(result.error) });
        return false;
      }
      tab.progressLease = null;
    }
    const drained = pool.drainAll();
    const backgroundOnly = drained.filter((tab) => tab.id !== activeId);
    if (backgroundOnly.length > 0) {
      scheduleDisposeTabs(backgroundOnly, false);
    }
    syncKeptTabsState();
    return true;
  }, [scheduleDisposeTabs, syncKeptTabsState]);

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
    pruneKeptTabs,
    bindTabHandle,
    isSessionKeptAlive,
    isLeaseKeptAlive,
    isTabKeptAlive,
    keptProgressLeases,
  };
}
