import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { LibraryLoadState } from "./libraryLoad";
import { uiText } from "./localization/UiLanguageProvider";
import type { PanelWarmStage } from "./panelPaintWarmup";
import {
  MAX_READER_TABS,
  READER_TABS_STORAGE_KEY,
  activeReaderTabs,
  closeReaderTab,
  closeReaderTabAfterLeave,
  openReaderTab,
  parseReaderTabs,
  placeReaderTab,
  pruneReaderTabs,
  serializeReaderTabs,
  type ReaderTabsState,
} from "./readerTabs";
import type { ShelfEntry } from "./shelf";
import { readShelfPlaceLabel } from "./shelfPlaceCache";
import { shelfProgressLabel } from "./shelfProgressDisplay";
import { activeShelfSpace } from "./shelfSpaces";

export function useReaderTabsState() {
  const [readerTabs, setReaderTabs] = useState(() => {
    try {
      return parseReaderTabs(localStorage.getItem(READER_TABS_STORAGE_KEY));
    } catch {
      return parseReaderTabs(null);
    }
  });
  /** 冷切未保活标签时短暂覆盖开书信息；池内瞬时切书不显示该遮罩、也不等待定时器。 */
  const [tabSwitchOpening, setTabSwitchOpening] = useState<{ title: string; creator: string } | null>(null);
  return { readerTabs, setReaderTabs, tabSwitchOpening, setTabSwitchOpening };
}

export function useReaderTabActions({
  confirmNoteDiscard,
  view,
  currentShelfId,
  libraryLoad,
  shelfEntries,
  readerTabsVisible,
  readerTabs,
  setReaderTabs,
  setTabSwitchOpening,
  shelfEntriesRef,
  shelfBusyRef,
  currentShelfIdRef,
  leaveReader,
  handleShelfOpen,
  warming,
  switchToKeptTab,
  prepareColdTabSwitch,
  closeInactiveKeptTab,
  closeActiveTabAndSwitch,
}: {
  confirmNoteDiscard(): boolean;
  view: "shelf" | "reader";
  currentShelfId: string | null;
  libraryLoad: LibraryLoadState;
  shelfEntries: ShelfEntry[];
  readerTabsVisible: boolean;
  readerTabs: ReaderTabsState;
  setReaderTabs: Dispatch<SetStateAction<ReaderTabsState>>;
  setTabSwitchOpening: Dispatch<SetStateAction<{ title: string; creator: string } | null>>;
  shelfEntriesRef: MutableRefObject<ShelfEntry[]>;
  shelfBusyRef: MutableRefObject<boolean>;
  currentShelfIdRef: MutableRefObject<string | null>;
  leaveReader: (leaveUnsaved: boolean, animate?: boolean, covered?: Promise<void>) => Promise<boolean>;
  handleShelfOpen: (id: string) => Promise<void>;
  warming: (stage: PanelWarmStage) => boolean;
  switchToKeptTab?: (id: string) => boolean;
  prepareColdTabSwitch?: () => void;
  closeInactiveKeptTab?: (id: string) => Promise<void>;
  closeActiveTabAndSwitch?: (
    closingId: string,
    resolveNextId: () => string | null,
    onClosedCommit: () => void,
    leaveUnsaved?: boolean,
  ) => Promise<
    | { readonly status: "switched" }
    | { readonly status: "cold"; readonly nextId: string }
    | { readonly status: "empty" }
    | { readonly status: "cancelled" }
  >;
}) {
  const readerTabsRef = useRef(readerTabs);
  readerTabsRef.current = readerTabs;
  const pendingTabOpenRef = useRef<string | null>(null);
  /** 下一本进阅读器的书要新开一个标签（其余打开都替换当前这本）。 */
  const pendingNewTabRef = useRef<string | null>(null);
  /** 从“＋”回书架挑书：挑中的书新开标签，取消就回到原来那本。 */
  const [tabPick, setTabPick] = useState<{ returnId: string | null } | null>(null);
  useEffect(() => {
    // Another shelf's tabs never reach browser storage; the library's stay as saved.
    if (!activeShelfSpace().policy.persistsBrowserState) return;
    try {
      localStorage.setItem(READER_TABS_STORAGE_KEY, serializeReaderTabs(readerTabs));
    } catch {
      // 本机便利功能：写不进存储只影响重启后恢复标签。
    }
  }, [readerTabs]);
  useEffect(() => {
    if (view !== "reader" || !currentShelfId) return;
    const mode = pendingNewTabRef.current === currentShelfId ? "new" : "replace";
    pendingNewTabRef.current = null;
    setTabPick(null);
    setReaderTabs((state) => placeReaderTab(state, currentShelfId, mode));
  }, [currentShelfId, view]);
  useEffect(() => {
    if (libraryLoad.status !== "ready") return;
    const ids = new Set(shelfEntries.map((entry) => entry.id));
    setReaderTabs((state) => pruneReaderTabs(state, (id) => ids.has(id)));
  }, [libraryLoad.status, shelfEntries]);
  /** P1-02：冷切标签时立即可见的目标书标题提示，不再阻塞 336ms 定时器。 */
  const coverTabSwitch = useCallback((id: string | null): Promise<void> => {
    const entry = id ? shelfEntriesRef.current.find((item) => item.id === id) : undefined;
    setTabSwitchOpening(entry ? { title: entry.title || entry.fileName, creator: entry.creator } : null);
    return Promise.resolve();
  }, [setTabSwitchOpening, shelfEntriesRef]);
  const switchReaderTab = useCallback(async (id: string | null): Promise<void> => {
    if (id === currentShelfIdRef.current || shelfBusyRef.current || !confirmNoteDiscard()) return;
    // P1-02 路径 1：池内已保活标签 → 阅读视图内 < 16ms 瞬时切换（零 setView("shelf")、零 336ms 定时、零重解 Book）。
    if (id && readerTabsVisible && view === "reader" && switchToKeptTab?.(id)) {
      pendingNewTabRef.current = null;
      setTabSwitchOpening(null);
      setReaderTabs((state) => openReaderTab(state, id));
      return;
    }
    // P1-02 路径 2：桌面端冷切未保活标签或新开标签 → 当前标签泊入保活池，阅读视图内原位冷开目标书（绝不绕道挂载 <ShelfView>）。
    if (id && readerTabsVisible && view === "reader" && prepareColdTabSwitch) {
      prepareColdTabSwitch();
      void coverTabSwitch(id);
      try {
        await handleShelfOpen(id);
      } finally {
        setTabSwitchOpening(null);
      }
      return;
    }
    if (!(await leaveReader(false, false, coverTabSwitch(id)))) {
      setTabSwitchOpening(null);
      return;
    }
    pendingTabOpenRef.current = id;
  }, [
    confirmNoteDiscard,
    coverTabSwitch,
    currentShelfIdRef,
    handleShelfOpen,
    leaveReader,
    prepareColdTabSwitch,
    readerTabsVisible,
    setReaderTabs,
    setTabSwitchOpening,
    shelfBusyRef,
    switchToKeptTab,
    view,
  ]);
  const closeReaderTabById = useCallback((id: string, leaveUnsaved = false): void => {
    if (shelfBusyRef.current) return;
    if (id !== currentShelfIdRef.current) {
      setReaderTabs((state) => closeReaderTab(state, id).state);
      // 彻底释放被关闭后台标签的 Blob URL、归档句柄与进度租约。
      void closeInactiveKeptTab?.(id);
      return;
    }
    if (!confirmNoteDiscard()) return;
    const { next } = closeReaderTab(readerTabsRef.current, id);
    if (next && readerTabsVisible && view === "reader" && closeActiveTabAndSwitch) {
      void (async () => {
        const result = await closeActiveTabAndSwitch(
          id,
          () => closeReaderTab(readerTabsRef.current, id).next,
          () => {
            setReaderTabs((state) => closeReaderTab(state, id).state);
          },
          leaveUnsaved,
        );
        if (result.status === "cold") {
          void coverTabSwitch(result.nextId);
          try {
            await handleShelfOpen(result.nextId);
          } finally {
            setTabSwitchOpening(null);
          }
        } else if (result.status === "empty") {
          await leaveReader(leaveUnsaved, false);
        }
      })();
      return;
    }
    const covered = coverTabSwitch(next);
    void closeReaderTabAfterLeave(readerTabsRef.current, id, async () => {
      const left = await leaveReader(leaveUnsaved, false, covered);
      if (!left) setTabSwitchOpening(null);
      return left;
    }, ({ next: nextAfterLeave }) => {
      setReaderTabs((state) => closeReaderTab(state, id).state);
      pendingTabOpenRef.current = nextAfterLeave;
    });
  }, [
    closeActiveTabAndSwitch,
    closeInactiveKeptTab,
    confirmNoteDiscard,
    coverTabSwitch,
    currentShelfIdRef,
    handleShelfOpen,
    leaveReader,
    readerTabsVisible,
    setReaderTabs,
    setTabSwitchOpening,
    shelfBusyRef,
    view,
  ]);
  const openReaderTabFromReader = useCallback((id: string): void => {
    if (activeReaderTabs(readerTabsRef.current).tabs.length >= MAX_READER_TABS) return;
    pendingNewTabRef.current = id;
    void switchReaderTab(id);
  }, [switchReaderTab]);
  const pickReaderTabFromShelf = useCallback(async (): Promise<void> => {
    if (shelfBusyRef.current || !confirmNoteDiscard()) return;
    const returnId = currentShelfIdRef.current;
    if (!(await leaveReader(false))) return;
    setTabPick({ returnId });
  }, [confirmNoteDiscard, leaveReader]);
  const openFromShelf = useCallback((id: string): void => {
    if (tabPick) pendingNewTabRef.current = id;
    void handleShelfOpen(id);
  }, [handleShelfOpen, tabPick]);
  const shelfReaderTabs = useMemo(() => {
    if (!readerTabsVisible) return undefined;
    const group = activeReaderTabs(readerTabs);
    const returnEntry = tabPick?.returnId ? shelfEntries.find((entry) => entry.id === tabPick.returnId) : undefined;
    return {
      openIds: new Set(group.tabs) as ReadonlySet<string>,
      full: group.tabs.length >= MAX_READER_TABS,
      max: MAX_READER_TABS,
      onOpenInNewTab: (id: string) => {
        if (group.tabs.length >= MAX_READER_TABS && !group.tabs.includes(id)) return;
        pendingNewTabRef.current = id;
        void handleShelfOpen(id);
      },
      pick: tabPick
        ? {
            count: group.tabs.length,
            returnTitle: returnEntry?.title ?? null,
            onCancel: () => {
              setTabPick(null);
              if (returnEntry) void handleShelfOpen(returnEntry.id);
            },
          }
        : null,
    };
  }, [handleShelfOpen, readerTabs, readerTabsVisible, shelfEntries, tabPick]);
  const readerTabStrip = useMemo(() => {
    if (!readerTabsVisible) return undefined;
    const entries = new Map(shelfEntries.map((entry) => [entry.id, entry] as const));
    const detail = (entry: ShelfEntry): string => {
      const place = readShelfPlaceLabel(entry.contentHash ?? entry.id, entry.spineIndex ?? 0);
      const progress = shelfProgressLabel(entry);
      return place ? uiText("shelf.resume.place", { chapter: place, progress }) : progress;
    };
    const group = activeReaderTabs(readerTabs);
    const open = new Set(group.tabs);
    return {
      tabs: group.tabs
        .filter((id) => entries.has(id))
        .map((id) => ({ id, title: entries.get(id)!.title || id, detail: detail(entries.get(id)!) })),
      activeId: currentShelfId,
      max: MAX_READER_TABS,
      recent: shelfEntries
        .filter((entry) => !open.has(entry.id) && entry.lastReadAtMs > 0 && entry.available !== false)
        .sort((a, b) => b.lastReadAtMs - a.lastReadAtMs)
        .slice(0, MAX_READER_TABS)
        .map((entry) => ({ id: entry.id, title: entry.title || entry.id, detail: detail(entry) })),
      onSelect: (id: string) => void switchReaderTab(id),
      onClose: closeReaderTabById,
      onOpenNew: openReaderTabFromReader,
      onPickFromShelf: () => void pickReaderTabFromShelf(),
      warm: warming("reader-tabs"),
    };
  }, [closeReaderTabById, currentShelfId, openReaderTabFromReader, pickReaderTabFromShelf, readerTabs,
    readerTabsVisible, shelfEntries, switchReaderTab, warming]);
  const takePendingOpen = useCallback((): string | null => {
    const id = pendingTabOpenRef.current;
    pendingTabOpenRef.current = null;
    return id;
  }, []);
  return {
    readerTabsRef,
    setTabPick,
    coverTabSwitch,
    switchReaderTab,
    closeReaderTabById,
    openReaderTabFromReader,
    pickReaderTabFromShelf,
    openFromShelf,
    shelfReaderTabs,
    readerTabStrip,
    takePendingOpen,
  };
}
