import { useLayoutEffect, useRef, type MutableRefObject } from "react";
import { SourceReaderView } from "../../../ui/SourceReaderView";
import type { ReaderHandle, ReaderViewProps } from "../../../ui/ReaderView";
import type { KeptAliveTabSession } from "./keepAlivePool";

/** 非活跃保活标签的静态空回调：从架构层面杜绝后台标签污染主状态或误写进度。 */
const NOOP = (): void => {};
const EMPTY_NOTES: ReaderViewProps["notes"] = [];

const INACTIVE_READER_CALLBACKS: Pick<
  ReaderViewProps,
  | "onSelectionContextMenu"
  | "onPageState"
  | "onVisibleChapterChange"
  | "onDisplayReady"
  | "onRequestChapter"
  | "onIssues"
  | "onInternalLink"
  | "onBeforeInternalNavigate"
  | "onInternalNavigationSettled"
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
  onPageState: NOOP,
  onVisibleChapterChange: NOOP,
  onDisplayReady: NOOP,
  onRequestChapter: NOOP,
  onIssues: NOOP,
  onInternalLink: NOOP,
  onBeforeInternalNavigate: NOOP,
  onInternalNavigationSettled: NOOP,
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

export interface ReaderTabContainerProps {
  /** 按稳定挂载顺序排列的保活标签列表（不随激活切换重排 DOM）。 */
  readonly tabs: readonly KeptAliveTabSession[];
  /** 当前活跃标签 ID（与 App.tsx currentShelfId 一致）。 */
  readonly activeTabId: string | null;
  /** 当前活跃书籍的稳定键（用于未入池单实例兜底 key）。 */
  readonly activeBookKey: string;
  /** 指向当前活跃阅读器实例的 ref。 */
  readonly activeReaderRef: MutableRefObject<ReaderHandle | null>;
  /** 当某个保活标签挂载或卸载其 ReaderHandle 时同步回池。 */
  readonly onBindTabHandle: (tabId: string, handle: ReaderHandle | null) => void;
  /** 活跃标签的完整 SourceReaderView 属性。 */
  readonly activeViewProps: Omit<ReaderViewProps, "ref"> & {
    readonly dockedSide: "left" | "right" | null;
    readonly resizing?: boolean;
    readonly onDockSettled?: () => void;
  };
}

/**
 * 桌面端多标签 LRU 保活渲染舞台（P1-02）：
 *
 * - 活跃标签：正常挂载在 flex 布局流内，绑定主 `activeReaderRef` 与所有读写回调；
 * - 后台保活标签：以稳定的 `key={tab.bookKey}` 留在 DOM 树内（绝不卸载重排），
 *   设置 `data-tab-active="false"`、`aria-hidden="true"`、`inert`、`tabSuspended={true}`、
 *   `inputPaused={true}` 及只读空回调——立即释放其后台预热 iframe 与 `5×` 运动窗口纹理，
 *   并禁止响应快捷键、滚轮、触摸或后台进度回写。
 * - 切换回池内标签时，仅翻转激活属性，`< 16ms` 瞬时呈现原位页面。
 */
export function ReaderTabContainer({
  tabs,
  activeTabId,
  activeBookKey,
  activeReaderRef,
  onBindTabHandle,
  activeViewProps,
}: ReaderTabContainerProps) {
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;
  const onBindRef = useRef(onBindTabHandle);
  onBindRef.current = onBindTabHandle;
  const handlesRef = useRef(new Map<string, ReaderHandle | null>());
  const refCallbacksRef = useRef(new Map<string, (handle: ReaderHandle | null) => void>());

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

  useLayoutEffect(() => {
    if (!activeTabId) return;
    const handle = handlesRef.current.get(activeTabId) ?? null;
    if (handle) activeReaderRef.current = handle;
  }, [activeTabId, activeReaderRef, tabs]);

  // 未启用多标签保活（如单标签手机模式或尚未入池）时直接透传单实例，保持零额外包裹。
  if (tabs.length === 0) {
    return (
      <SourceReaderView
        key={activeBookKey || activeTabId || "active-reader"}
        ref={activeReaderRef}
        {...activeViewProps}
      />
    );
  }

  const {
    dockedSide,
    resizing,
    settings,
    textProjectionPreferences,
    textProjection,
    visualPreferences,
    compareOriginal,
    userFonts,
    idleGate,
    tapRegions,
  } = activeViewProps;

  return (
    <div className="reader-tab-stage">
      {tabs.map((tab) => {
        const isActive = tab.id === activeTabId;
        if (isActive) {
          return (
            <div
              key={tab.bookKey}
              className="reader-tab-pane"
              data-tab-id={tab.id}
              data-tab-active="true"
              aria-hidden={false}
            >
              <SourceReaderView
                key={tab.bookKey}
                ref={getTabRefCallback(tab.id)}
                {...activeViewProps}
                tabSuspended={false}
              />
            </div>
          );
        }

        return (
          <div
            key={tab.bookKey}
            className="reader-tab-pane"
            data-tab-id={tab.id}
            data-tab-active="false"
            aria-hidden={true}
            {...({ inert: "" } as Record<string, string>)}
          >
            <SourceReaderView
              key={tab.bookKey}
              ref={getTabRefCallback(tab.id)}
              dockedSide={dockedSide}
              resizing={resizing}
              onDockSettled={undefined}
              book={tab.book}
              server={tab.server}
              spineIndex={tab.spineIndex}
              anchor={tab.anchor}
              anchorNonce={tab.anchorNonce}
              settings={settings}
              textProjectionPreferences={textProjectionPreferences}
              textProjection={textProjection}
              visualPreferences={visualPreferences}
              compareOriginal={compareOriginal}
              userFonts={userFonts}
              notes={EMPTY_NOTES}
              notesForChapter={undefined}
              inputPaused={true}
              tabSuspended={true}
              livePreview={false}
              visualSharpenAdjusting={false}
              idleGate={idleGate}
              tapRegions={tapRegions}
              bookmarks={undefined}
              bookmarkCue={null}
              initialAnchor={tab.initialAnchor}
              initialPage={tab.initialPage}
              initialAlignment={tab.initialAlignment}
              restoreTicket={null}
              startAtEnd={tab.startAtEnd}
              preciseTarget={null}
              {...INACTIVE_READER_CALLBACKS}
            />
          </div>
        );
      })}
    </div>
  );
}
