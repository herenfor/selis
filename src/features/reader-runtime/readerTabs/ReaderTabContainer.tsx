import { useLayoutEffect, useRef, type MutableRefObject, type ReactNode } from "react";
import type { ChapterState } from "../../../render/paginator";
import { SourceReaderView } from "../../../ui/SourceReaderView";
import type { ReaderHandle, ReaderViewProps } from "../../../ui/ReaderView";
import type { KeptAliveTabSession } from "./keepAlivePool";

/** 非活跃保活标签的静态空回调：从架构层面杜绝后台标签污染主状态或误写进度。 */
const NOOP = (): void => {};
const EMPTY_NOTES: ReaderViewProps["notes"] = [];

const INACTIVE_READER_CALLBACKS: Pick<
  ReaderViewProps,
  | "onSelectionContextMenu"
  | "onVisibleChapterChange"
  | "onRequestChapter"
  | "onIssues"
  | "onInternalLink"
  | "onBeforeInternalNavigate"
  | "onNavigationUnresolved"
  | "onUserReadingPositionChange"
  | "onRestoreResult"
  | "onExternalLink"
  | "onFootnote"
  | "onFootnoteClose"
  | "onImageActivation"
  | "onPlainTap"
  | "onBookmarkCornerTap"
  | "onPreciseNavigationStatus"
  | "onContentFractionSettled"
  | "onContentFractionCancelled"
  | "onContentFractionFailed"
  | "onUserProgressSample"
> = Object.freeze({
  onSelectionContextMenu: undefined,
  onVisibleChapterChange: NOOP,
  onRequestChapter: NOOP,
  onIssues: NOOP,
  onInternalLink: NOOP,
  onBeforeInternalNavigate: NOOP,
  onNavigationUnresolved: NOOP,
  onUserReadingPositionChange: NOOP,
  onRestoreResult: NOOP,
  onExternalLink: NOOP,
  onFootnote: NOOP,
  onFootnoteClose: NOOP,
  onImageActivation: NOOP,
  onPlainTap: undefined,
  onBookmarkCornerTap: undefined,
  onPreciseNavigationStatus: undefined,
  onContentFractionSettled: undefined,
  onContentFractionCancelled: undefined,
  onContentFractionFailed: undefined,
  onUserProgressSample: undefined,
});

export type ReaderTabActiveViewProps = Omit<ReaderViewProps, "ref"> & {
  readonly dockedSide: "left" | "right" | null;
  readonly resizing?: boolean;
  readonly onDockSettled?: () => void;
};

export interface ReaderTabSharedViewProps {
  readonly dockedSide: "left" | "right" | null;
  readonly resizing?: boolean;
  /** 仅含公共排版/主题设置的基底（不含当前前台书的 bookContentPermissions）。 */
  readonly settings: ReaderViewProps["settings"];
  readonly textProjectionPreferences: ReaderViewProps["textProjectionPreferences"];
  readonly textProjection: ReaderViewProps["textProjection"];
  readonly visualPreferences: ReaderViewProps["visualPreferences"];
  readonly compareOriginal: ReaderViewProps["compareOriginal"];
  readonly userFonts: ReaderViewProps["userFonts"];
  readonly idleGate: ReaderViewProps["idleGate"];
  readonly tapRegions: ReaderViewProps["tapRegions"];
}

export interface ReaderTabContainerProps {
  /** 是否启用桌面多标签保活舞台（启用后首本开书即使用稳定 stage/pane 层级，避免入池二次挂载）。 */
  readonly keepAliveEnabled?: boolean;
  /** 按稳定挂载顺序排列的保活标签列表（不随激活切换重排 DOM）。 */
  readonly tabs: readonly KeptAliveTabSession[];
  /** 当前活跃标签 ID（与 App.tsx currentShelfId 一致；冷开候选加载中为 null）。 */
  readonly activeTabId: string | null;
  /** 当前活跃书籍的稳定键（用于未入池单实例兜底 key）。 */
  readonly activeBookKey: string;
  /** 当前活跃会话代次（确保同书架条目重载时内部子树正确重建，且不与同书重复键冲突）。 */
  readonly activeGeneration?: number;
  /** 指向当前活跃阅读器实例的 ref。 */
  readonly activeReaderRef: MutableRefObject<ReaderHandle | null>;
  /** 当某个保活标签挂载或卸载其 ReaderHandle 时同步回池。 */
  readonly onBindTabHandle: (tabId: string, handle: ReaderHandle | null) => void;
  /** 后台标签页态更新（只回写所属池条目，不触碰前台）。 */
  readonly onBackgroundPageState?: (tabId: string, state: ChapterState) => void;
  /** 后台标签首次显示/导航就绪（只回写所属池条目，避免切回后卡加载态）。 */
  readonly onBackgroundDisplayReady?: (tabId: string) => void;
  /** 所有保活标签共享的公共显示配置（不含跨书授权）。 */
  readonly sharedViewProps?: ReaderTabSharedViewProps;
  /** 活跃标签的完整 SourceReaderView 属性；冷开候选加载中可为 null，保活舞台仍常驻。 */
  readonly activeViewProps: ReaderTabActiveViewProps | null;
  /** 候选加载或错误态覆盖层（渲染在常驻舞台之上而不卸载保活 iframe）。 */
  readonly stageOverlay?: ReactNode;
}

/**
 * 桌面端多标签 LRU 保活渲染舞台（P1-02）：
 *
 * - 活跃标签：正常挂载在 flex 布局流内，绑定主 `activeReaderRef` 与所有读写回调；
 * - 后台保活标签：以唯一 `key={tab.id}` 与会话代次 `key="${tab.id}::${tab.generation}"`
 *   留在 DOM 树内（绝不因冷开候选或首次入池卸载重排），使用本标签独立绑定的
 *   `bookContentPermissions`（杜绝前台联网/脚本授权跨书透传），并将后台完成首次显示的
 *   `onPageState`/`onDisplayReady` 原子写入所属池条目；
 * - 切换回池内标签时，仅翻转激活属性，`< 16ms` 瞬时呈现原位页面。
 */
export function ReaderTabContainer({
  keepAliveEnabled = false,
  tabs,
  activeTabId,
  activeBookKey,
  activeGeneration = 0,
  activeReaderRef,
  onBindTabHandle,
  onBackgroundPageState,
  onBackgroundDisplayReady,
  sharedViewProps,
  activeViewProps,
  stageOverlay,
}: ReaderTabContainerProps) {
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;
  const onBindRef = useRef(onBindTabHandle);
  onBindRef.current = onBindTabHandle;
  const onBgPageStateRef = useRef(onBackgroundPageState);
  onBgPageStateRef.current = onBackgroundPageState;
  const onBgDisplayReadyRef = useRef(onBackgroundDisplayReady);
  onBgDisplayReadyRef.current = onBackgroundDisplayReady;

  const handlesRef = useRef(new Map<string, ReaderHandle | null>());
  const refCallbacksRef = useRef(new Map<string, (handle: ReaderHandle | null) => void>());
  const bgPageStateCallbacksRef = useRef(new Map<string, (state: ChapterState) => void>());
  const bgDisplayReadyCallbacksRef = useRef(new Map<string, () => void>());

  const getTabRefCallback = (tabId: string): ((handle: ReaderHandle | null) => void) => {
    let cb = refCallbacksRef.current.get(tabId);
    if (!cb) {
      cb = (handle: ReaderHandle | null) => {
        if (handle) handlesRef.current.set(tabId, handle);
        else handlesRef.current.delete(tabId);
        onBindRef.current(tabId, handle);
        if (activeTabIdRef.current === tabId) {
          activeReaderRef.current = handle;
        }
      };
      refCallbacksRef.current.set(tabId, cb);
    }
    return cb;
  };

  const getBgPageStateCallback = (tabId: string): ((state: ChapterState) => void) => {
    let cb = bgPageStateCallbacksRef.current.get(tabId);
    if (!cb) {
      cb = (state: ChapterState) => {
        onBgPageStateRef.current?.(tabId, state);
      };
      bgPageStateCallbacksRef.current.set(tabId, cb);
    }
    return cb;
  };

  const getBgDisplayReadyCallback = (tabId: string): (() => void) => {
    let cb = bgDisplayReadyCallbacksRef.current.get(tabId);
    if (!cb) {
      cb = () => {
        onBgDisplayReadyRef.current?.(tabId);
      };
      bgDisplayReadyCallbacksRef.current.set(tabId, cb);
    }
    return cb;
  };

  useLayoutEffect(() => {
    if (!activeTabId) return;
    const handle = handlesRef.current.get(activeTabId) ?? null;
    if (handle) activeReaderRef.current = handle;
  }, [activeTabId, activeReaderRef, tabs]);

  // 未启用多标签保活（如手机单标签模式）且池空时直接透传单实例，保持零额外包裹。
  if (!keepAliveEnabled && tabs.length === 0) {
    if (!activeViewProps) return stageOverlay ? <>{stageOverlay}</> : null;
    return (
      <SourceReaderView
        key={`${activeTabId || activeBookKey || "active-reader"}::${activeGeneration}`}
        ref={activeReaderRef}
        {...activeViewProps}
      />
    );
  }

  const shared = sharedViewProps ?? activeViewProps;
  const activeKeyInPool = activeTabId !== null && tabs.some((tab) => tab.id === activeTabId);
  const pendingActivePaneKey = activeTabId ?? (activeBookKey || "active-reader");
  // Keep pooled tabs and any not-yet-pooled / leaving active pane inside ONE keyed array
  // so entering the pool (initial open) or draining the pool (returning to shelf) never
  // shifts the active pane across sibling JSX slots and remounts <SourceReaderView />.
  const panes: Array<
    | { readonly kind: "tab"; readonly key: string; readonly tab: KeptAliveTabSession }
    | { readonly kind: "pending"; readonly key: string }
  > = tabs.map((tab) => ({ kind: "tab", key: tab.id, tab }));
  if (activeViewProps && !activeKeyInPool) {
    panes.push({ kind: "pending", key: pendingActivePaneKey });
  }

  return (
    <div className="reader-tab-stage">
      {panes.map((entry) => {
        if (entry.kind === "pending") {
          if (!activeViewProps) return null;
          return (
            <div
              key={entry.key}
              className="reader-tab-pane"
              data-tab-id={activeTabId ?? undefined}
              data-tab-active="true"
              aria-hidden={false}
            >
              <SourceReaderView
                key={`${entry.key}::${activeGeneration}`}
                ref={activeTabId ? getTabRefCallback(activeTabId) : activeReaderRef}
                {...activeViewProps}
                tabSuspended={false}
              />
            </div>
          );
        }

        const { tab } = entry;
        const isActive = Boolean(activeViewProps) && tab.id === activeTabId;
        if (isActive && activeViewProps) {
          return (
            <div
              key={entry.key}
              className="reader-tab-pane"
              data-tab-id={tab.id}
              data-tab-active="true"
              aria-hidden={false}
            >
              <SourceReaderView
                key={`${tab.id}::${tab.generation}`}
                ref={getTabRefCallback(tab.id)}
                {...activeViewProps}
                tabSuspended={false}
              />
            </div>
          );
        }

        if (!shared) return null;
        // 严格隔离跨书授权：后台标签只能拿到本标签自身 Book 绑定的 bookContentPermissions，绝不继承前台书授权。
        const inactiveSettings =
          shared.settings.bookContentPermissions === tab.bookContentPermissions
            ? shared.settings
            : { ...shared.settings, bookContentPermissions: tab.bookContentPermissions };

        return (
          <div
            key={entry.key}
            className="reader-tab-pane"
            data-tab-id={tab.id}
            data-tab-active="false"
            aria-hidden={true}
            {...({ inert: "" } as Record<string, string>)}
          >
            <SourceReaderView
              key={`${tab.id}::${tab.generation}`}
              ref={getTabRefCallback(tab.id)}
              dockedSide={shared.dockedSide}
              resizing={shared.resizing}
              onDockSettled={undefined}
              book={tab.book}
              server={tab.server}
              spineIndex={tab.spineIndex}
              anchor={tab.anchor}
              anchorNonce={tab.anchorNonce}
              settings={inactiveSettings}
              textProjectionPreferences={shared.textProjectionPreferences}
              textProjection={shared.textProjection}
              visualPreferences={shared.visualPreferences}
              compareOriginal={shared.compareOriginal}
              userFonts={shared.userFonts}
              notes={EMPTY_NOTES}
              notesForChapter={undefined}
              inputPaused={true}
              tabSuspended={true}
              livePreview={false}
              visualSharpenAdjusting={false}
              idleGate={shared.idleGate}
              tapRegions={shared.tapRegions}
              bookmarks={undefined}
              bookmarkCue={null}
              initialAnchor={tab.initialAnchor}
              initialPage={tab.initialPage}
              initialAlignment={tab.initialAlignment}
              restoreTicket={null}
              startAtEnd={tab.startAtEnd}
              preciseTarget={null}
              onPageState={getBgPageStateCallback(tab.id)}
              onDisplayReady={getBgDisplayReadyCallback(tab.id)}
              onInternalNavigationSettled={getBgDisplayReadyCallback(tab.id)}
              {...INACTIVE_READER_CALLBACKS}
            />
          </div>
        );
      })}
      {stageOverlay && (
        <div className="reader-tab-stage-overlay">{stageOverlay}</div>
      )}
    </div>
  );
}
