import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
} from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Book } from "../../core/types";
import type { ResourceServer } from "../../render/resources";
import { clearDocumentSelection } from "../../render/selectionGuard";
import type { ChapterState } from "../../render/paginator";
import type { ImageViewRequest } from "../../render/imageActivation";
import type { ReaderSettings } from "../../render/settings";
import type { RuntimeCapabilities } from "../../platform/runtimeCapabilities";
import { createEditionAiRuntime } from "../ai/lifecycle/editionRuntime";
import { InteractionIdleGate } from "./interactionIdleGate";
import type { ChapterShellState, ReadingProgressStore } from "./readingProgressStore";
import {
  getNoResourceIssues,
  isTauriEnv,
  READER_SETTLE_QUIET_MS,
  subscribeNoResourceIssues,
} from "./portableProgressHelpers";
import { useBookContentPermissions } from "../../ui/useBookContentPermissions";
import type { ImageViewerSaveNotice } from "../../ui/ImageViewer";
import { classifyImageSaveError, saveOriginalImage } from "../../ui/imageSave";
import type { ResponsiveEnvironment } from "../../ui/responsiveEnvironment";
import { DOCK_DEFAULT_WIDTH, clampDockWidth, useDebouncedWindowWidth } from "../../ui/sidebarDock";
import { useReaderPlatformPreferences } from "../../ui/useReaderPlatformPreferences";
import { useFullscreenControls } from "../../ui/useFullscreenControls";
import { useFontLibrary } from "../../ui/useFontLibrary";
import { uiText } from "../../ui/localization/UiLanguageProvider";
import type { LogItem } from "../../ui/LogPanel";
import type { ReaderHandle } from "../../ui/ReaderView";
import { activeShelfSpace } from "../../ui/shelfSpaces";
import {
  closeReaderForeground,
  openReaderPanel,
  type ReaderForeground,
  type ReaderPanelId,
} from "../../ui/readerForeground";
import { useReaderSidebar } from "../../ui/useReaderForeground";
import type { useReaderSettings } from "../../ui/useReaderSettings";
import type { ShelfNotice } from "../../ui/useShelfLibrary";

type ReaderSettingsActions = ReturnType<typeof useReaderSettings>["settingsActions"];

export interface UseReaderChromeRuntimeOptions {
  readonly appRootRef: RefObject<HTMLDivElement | null>;
  readonly runtime: RuntimeCapabilities;
  readonly responsive: ResponsiveEnvironment;
  readonly mobileChrome: boolean;
  readonly phoneChrome: boolean;
  readonly view: "shelf" | "reader";
  readonly viewRef: MutableRefObject<"shelf" | "reader">;
  readonly book: Book | null;
  readonly bookRef: MutableRefObject<Book | null>;
  readonly bookKey: string;
  readonly server: ResourceServer | null;
  readonly serverRef: MutableRefObject<ResourceServer | null>;
  readonly currentShelfId: string | null;
  readonly spineIndex: number;
  readonly settings: ReaderSettings;
  readonly setSettings: Dispatch<SetStateAction<ReaderSettings>>;
  readonly settingsActions: ReaderSettingsActions;
  readonly uiScale: number;
  readonly chapterShellState: ChapterShellState;
  readonly progressStore: ReadingProgressStore;
  readonly foreground: ReaderForeground;
  readonly foregroundRef: MutableRefObject<ReaderForeground>;
  readonly setForeground: Dispatch<SetStateAction<ReaderForeground>>;
  readonly openPanel: (panel: ReaderPanelId) => void;
  readonly closeForeground: () => void;
  readonly requestCloseForeground: () => void;
  readonly fontSettingsOpen: boolean;
  readonly setFontNativeDragActive: Dispatch<SetStateAction<boolean>>;
  readonly readerRef: MutableRefObject<ReaderHandle | null>;
  readonly chapterStateRef: MutableRefObject<ChapterState>;
  readonly overlayHoverRef: MutableRefObject<boolean>;
  readonly lifecycleDiagnosticsRef: MutableRefObject<string[]>;
  readonly runtimeIssues: string[];
  readonly setRuntimeIssues: Dispatch<SetStateAction<string[]>>;
  readonly setDiagText: Dispatch<SetStateAction<string | null>>;
  readonly setShelfNotice: Dispatch<SetStateAction<ShelfNotice | null>>;
  readonly setReaderToolsVisible: Dispatch<SetStateAction<boolean>>;
  readonly readerToolsVisibleRef: MutableRefObject<boolean>;
  readonly mobileChromeRef: MutableRefObject<boolean>;
}

export function useReaderChromeRuntime({
  appRootRef,
  runtime,
  responsive,
  mobileChrome,
  phoneChrome,
  view,
  viewRef,
  book,
  bookRef,
  bookKey,
  server,
  serverRef,
  currentShelfId,
  spineIndex,
  settings,
  setSettings,
  settingsActions,
  uiScale,
  chapterShellState,
  progressStore,
  foreground,
  foregroundRef,
  setForeground,
  openPanel,
  closeForeground,
  requestCloseForeground,
  fontSettingsOpen,
  setFontNativeDragActive,
  readerRef,
  chapterStateRef,
  overlayHoverRef,
  lifecycleDiagnosticsRef,
  runtimeIssues,
  setRuntimeIssues,
  setDiagText,
  setShelfNotice,
  setReaderToolsVisible,
  readerToolsVisibleRef,
  mobileChromeRef,
}: UseReaderChromeRuntimeOptions) {
  const settledWindowWidth = useDebouncedWindowWidth(250);
  const [dockResizing, setDockResizing] = useState(false);

  const resourceIssues = useSyncExternalStore(
    server?.subscribeResourceIssues ?? subscribeNoResourceIssues,
    server?.getResourceIssues ?? getNoResourceIssues,
    getNoResourceIssues,
  );

  const chapterSettings = useMemo(() => {
    // Chapter cache keys include serialized settings. Keep popover preferences outside them.
    const { footnoteFontSource: _s, footnoteFontName: _n, footnoteFontId: _i, ...chapter } = settings;
    return chapter;
  }, [settings]);

  // The runtime is inert until the development panel explicitly enables it.
  const aiRuntimeRef = useRef<ReturnType<typeof createEditionAiRuntime> | null>(null);
  if (!aiRuntimeRef.current) aiRuntimeRef.current = createEditionAiRuntime();
  const aiRuntime = aiRuntimeRef.current;
  const aiRuntimeSnapshot = useSyncExternalStore(
    aiRuntime.subscribe,
    aiRuntime.getSnapshot,
    aiRuntime.getSnapshot,
  );

  /** 正文图片浮层请求；null = 未打开。 */
  const [imageRequest, setImageRequest] = useState<ImageViewRequest | null>(null);
  const imageRequestRef = useRef<ImageViewRequest | null>(null);

  const [readerNotice, setReaderNotice] = useState<{
    kind: "ok" | "warn" | "error";
    text: string;
  } | null>(null);
  const [readerNoticeFading, setReaderNoticeFading] = useState(false);

  const canDockSidebar = responsive.landscape && !phoneChrome;
  const sidebarBookKey = currentShelfId ?? book?.metadata.identifier ?? "unshelved";
  const {
    sidebarSide, sidebarNavigationMemory, effectiveSidebarMode,
    isSidebarOpen, activeSidebarTab, isDockedSidebar, isDockedSidebarVisible, isDockedSearch,
    sidebarWidth, setSidebarWidth, autoCollapsed, dockExiting, singlePageLock, finishDockRestore, requestDockCollapse,
    handleSidebarTabChange, handleSidebarModeChange, handleSidebarClose,
    requestCloseCurrentSurface, handleToggleSidebar, handleOpenBookmarks,
  } = useReaderSidebar({
    foreground,
    foregroundRef,
    setForeground,
    view,
    canDock: canDockSidebar,
    mobileChrome,
    sidebarBookKey,
    viewportWidth: settledWindowWidth,
    effectiveColumns: chapterShellState.status === "ready" ? chapterShellState.effectiveColumns : undefined,
    readingMode: chapterShellState.status === "ready" ? (chapterShellState.mode ?? settings.readingMode) : settings.readingMode,
    progressStore,
    fixedLayout: book?.fixedLayout === true,
    resizing: dockResizing,
    openPanel,
    closeForeground,
    requestCloseForeground,
  });
  const sidebarNavigationMemoryRef = useRef(sidebarNavigationMemory);
  sidebarNavigationMemoryRef.current = sidebarNavigationMemory;

  const bookContentPermissions = useBookContentPermissions(
    view === "reader" && currentShelfId && activeShelfSpace().kind === "library" && isTauriEnv() ? book : null,
    spineIndex,
    runtime.platform,
  );
  const sharedTabChapterSettings = useMemo(
    () => ({ ...chapterSettings, columnsPerView: singlePageLock ? 1 as const : chapterSettings.columnsPerView }),
    [chapterSettings, singlePageLock],
  );
  const readerChapterSettings = useMemo(
    () => ({ ...sharedTabChapterSettings, bookContentPermissions: bookContentPermissions.renderPermissions }),
    [sharedTabChapterSettings, bookContentPermissions.renderPermissions],
  );
  const canResizeSidebar = isDockedSidebarVisible && canDockSidebar &&
    responsive.layout === "wide" && !phoneChrome;

  useLayoutEffect(() => {
    appRootRef.current?.style.setProperty("--sidebar-dock-width", `${sidebarWidth}px`);
  }, [appRootRef, sidebarWidth]);

  useEffect(() => {
    if (!isDockedSidebarVisible) setDockResizing(false);
  }, [isDockedSidebarVisible]);

  const previewDockWidth = useCallback((width: number) => {
    appRootRef.current?.style.setProperty("--sidebar-dock-width", `${width}px`);
  }, [appRootRef]);
  const handleDockResizeStart = useCallback(() => setDockResizing(true), []);
  const handleDockResizeEnd = useCallback((width: number, collapse: boolean) => {
    setDockResizing(false);
    if (collapse) {
      // The raw edge was rubber-banded below the minimum; restore the last
      // committed preference before the drawer leaves.
      appRootRef.current?.style.setProperty("--sidebar-dock-width", `${sidebarWidth}px`);
      requestDockCollapse();
      return;
    }
    const next = clampDockWidth(width);
    setSidebarWidth(next);
    appRootRef.current?.style.setProperty("--sidebar-dock-width", `${next}px`);
  }, [appRootRef, requestDockCollapse, setSidebarWidth, sidebarWidth]);
  const handleDockResizeCancel = useCallback(() => {
    setDockResizing(false);
    appRootRef.current?.style.setProperty("--sidebar-dock-width", `${sidebarWidth}px`);
  }, [appRootRef, sidebarWidth]);
  const handleDockResetWidth = useCallback(() => {
    setDockResizing(false);
    setSidebarWidth(DOCK_DEFAULT_WIDTH);
    appRootRef.current?.style.setProperty("--sidebar-dock-width", `${DOCK_DEFAULT_WIDTH}px`);
  }, [appRootRef, setSidebarWidth]);

  /** 关闭正文图片浮层；不改变页码/滚动位置，也不记入阅读历史。 */
  const closeImageOverlay = useCallback((): void => {
    imageRequestRef.current = null;
    setImageRequest(null);
  }, []);

  /**
   * 正文图片激活（仅活动章节转发）：先收起弹注/选区菜单，再打开独立浮层。
   * 浮层打开期间正文按键、滚轮与翻页输入由 ReaderView 暂停。
   */
  const handleImageActivation = useCallback(
    (image: ImageViewRequest): void => {
      // 沉浸阅读时第一次轻点（含全页插图）先呼出工具栏，工具可见时再点才打开大图；
      // 否则整页插图上无法呼出工具。
      if (mobileChromeRef.current && !readerToolsVisibleRef.current) {
        setReaderToolsVisible(true);
        return;
      }
      readerRef.current?.dismissFootnote();
      readerRef.current?.clearTextSelection();
      overlayHoverRef.current = false;
      setForeground(closeReaderForeground());
      imageRequestRef.current = image;
      setImageRequest(image);
    },
    [mobileChromeRef, overlayHoverRef, readerRef, readerToolsVisibleRef, setForeground, setReaderToolsVisible],
  );

  const handleSaveViewerImage = useCallback(
    async (
      target: ImageViewRequest,
      context: { index: number; total: number },
    ): Promise<ImageViewerSaveNotice | null> => {
      const surface = runtime.platform === "android" ? "android" : isTauriEnv() ? "desktop" : "browser";
      try {
        const result = await saveOriginalImage(target, {
          surface,
          bookTitle: bookRef.current?.metadata.title,
          galleryIndex: context.total > 1 ? context.index : undefined,
          lookupResource: (src) => serverRef.current?.resolveResourceForUrl(src),
          labels: {
            dialogTitle: uiText("imageViewer.save.dialogTitle"),
            filterName: uiText("imageViewer.save.filter"),
          },
        });
        if (result.status === "cancelled") return null;
        return {
          kind: "ok",
          text: uiText(result.target === "gallery" ? "imageViewer.save.gallery" : "imageViewer.save.saved"),
        };
      } catch (error) {
        const normalized = classifyImageSaveError(error);
        if (normalized.code === "permission") {
          return { kind: "error", text: uiText("imageViewer.save.permissionDenied") };
        }
        if (normalized.code === "too_large") {
          return { kind: "error", text: uiText("imageViewer.save.tooLarge") };
        }
        const detail = normalized.detail?.trim() ?? "";
        const opaque = !detail || detail.toLowerCase() === "io" || detail.toLowerCase() === "unavailable";
        return {
          kind: "error",
          text: opaque
            ? uiText("imageViewer.save.failedGeneric")
            : uiText("imageViewer.save.failed", { error: detail }),
        };
      }
    },
    [bookRef, runtime.platform, serverRef],
  );

  const reportAiLifecycleError = useCallback((error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error);
    setRuntimeIssues((issues) => [...issues, uiText("appUi.runtime.ai", { message })]);
  }, [setRuntimeIssues]);
  const enableAi = useCallback((): void => {
    void aiRuntime.enable().catch(reportAiLifecycleError);
  }, [aiRuntime, reportAiLifecycleError]);
  const disableAi = useCallback((): void => {
    void aiRuntime.disable().catch(reportAiLifecycleError);
  }, [aiRuntime, reportAiLifecycleError]);

  useEffect(() => () => {
    void aiRuntime.dispose().catch((error: unknown) => {
      console.error("AI runtime disposal failed", error);
    });
  }, [aiRuntime]);

  const [readerIdleGate] = useState(() => new InteractionIdleGate());
  // Q5 / P0-02：翻页在动、或刚落定不到半秒时，后台准备工作（面板首绘预热、全书统计）让路，
  // 否则 GPU 首绘会压在松手动画上掉帧。安静期从落定算起，不从按下算起。
  // P0-03：由 onPageStatePublishedRef 在非 transient 落定时直接更新，零 App 重渲染。
  const lastPageSettleAtRef = useRef(0);
  useEffect(() => {
    readerIdleGate.setHold("app-image-viewer", imageRequest !== null);
  }, [readerIdleGate, imageRequest]);
  useEffect(() => {
    readerIdleGate.setBusyProbe("app-page-motion", () => readerRef.current?.pageMotionIdle?.() === false);
    return () => {
      readerIdleGate.setBusyProbe("app-page-motion", null);
      readerIdleGate.endHold("app-image-viewer", { cooldown: false });
      readerIdleGate.cancel();
    };
  }, [readerIdleGate, readerRef]);
  const readerBusy = useCallback((): boolean =>
    readerIdleGate.isBusy() ||
    readerRef.current?.pageMotionIdle?.() === false ||
    performance.now() - lastPageSettleAtRef.current < READER_SETTLE_QUIET_MS, [readerIdleGate, readerRef]);

  const fontLibrary = useFontLibrary({ settings, setSettings, settingsActions, setShelfNotice });
  const {
    userFonts,
    fontBusy,
    systemFonts,
    systemFontsStatus,
    systemFontsError,
    handleImportFonts,
    handleImportFontPaths,
    handleDeleteFont,
    renderUserFonts,
    footnoteFontUrl,
    loadSystemFonts,
  } = fontLibrary;
  const memoizedFontLibrary = useMemo(() => ({
    userFonts,
    fontBusy,
    systemFonts,
    systemFontsStatus,
    systemFontsError,
    handleImportFonts,
    handleImportFontPaths,
    handleDeleteFont,
    renderUserFonts,
    footnoteFontUrl,
    loadSystemFonts,
  }), [
    userFonts,
    fontBusy,
    systemFonts,
    systemFontsStatus,
    systemFontsError,
    handleImportFonts,
    handleImportFontPaths,
    handleDeleteFont,
    renderUserFonts,
    footnoteFontUrl,
    loadSystemFonts,
  ]);

  useEffect(() => {
    if (!fontSettingsOpen) setFontNativeDragActive(false);
  }, [fontSettingsOpen, setFontNativeDragActive]);

  useEffect(() => {
    if (!readerNotice) {
      setReaderNoticeFading(false);
      return;
    }
    setReaderNoticeFading(false);
    const fadeTimer = window.setTimeout(() => setReaderNoticeFading(true), 3000);
    const closeTimer = window.setTimeout(() => setReaderNotice(null), 4000);
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(closeTimer);
    };
  }, [readerNotice]);

  const showReaderNotice = useCallback((text: string, kind: "ok" | "warn" | "error" = "warn"): void => {
    setReaderNotice({ kind, text });
  }, []);

  const {
    returnPromptAutoHide,
    changeReturnPromptAutoHide,
    batteryIndicatorEnabled,
    changeBatteryIndicatorEnabled,
    changeTapRegionPreferences,
    tapRegions,
    hideReaderSystemStatusBar,
    changeHideReaderSystemStatusBar,
    keepScreenOnWhileReading,
    changeKeepScreenOnWhileReading,
    volumeKeyTurn,
    volumeKeyReverse,
    changeVolumeKeyTurn,
    changeVolumeKeyReverse,
    volumeKeyGate,
  } = useReaderPlatformPreferences({
    runtime,
    view,
    viewRef,
    mobileChrome,
    theme: settings.theme,
    setShelfNotice,
    showReaderNotice,
  });

  const handleIssues = useCallback((issues: string[]) => {
    // ResourceServer owns per-path status; raw unresolved URLs also include deferred fonts.
    if (issues.length > 0) setRuntimeIssues((prev) => [...prev, ...issues]);
  }, [setRuntimeIssues]);

  const refreshLogDiagnostics = useCallback(() => {
    const readerDiagnosis = readerRef.current?.diagnose() ?? uiText("log.diagnostics.unavailable");
    const lifecycleDiagnosis = lifecycleDiagnosticsRef.current.length > 0
      ? ["", "--- 匿名生命周期诊断 ---", ...lifecycleDiagnosticsRef.current].join("\n")
      : "\n--- 匿名生命周期诊断 ---\n（尚无记录）";
    const capturedAt = uiText("log.diagnostics.capturedAt", { time: new Date().toLocaleString() });
    setDiagText(`${capturedAt}\n${readerDiagnosis}${lifecycleDiagnosis}`);
  }, [lifecycleDiagnosticsRef, readerRef, setDiagText]);

  const handleToggleLog = useCallback(() => {
    setForeground((current) => {
      if (current.kind === "modal") return current;
      if (current.kind === "panel" && current.panel === "log") {
        setDiagText(null);
        return closeReaderForeground();
      }
      if (current.kind === "transient" && current.transient === "footnote") {
        overlayHoverRef.current = false;
        readerRef.current?.dismissFootnote();
      } else if (current.kind === "transient" && current.transient === "selection") {
        readerRef.current?.clearTextSelection();
      }
      refreshLogDiagnostics();
      return openReaderPanel(current, "log");
    });
  }, [overlayHoverRef, readerRef, refreshLogDiagnostics, setDiagText, setForeground]);

  const handleFootnoteClose = useCallback(() => {
    setForeground((current) =>
      current.kind === "transient" && current.transient === "footnote"
        ? closeReaderForeground()
        : current,
    );
    overlayHoverRef.current = false;
    readerRef.current?.dismissFootnote();
  }, [overlayHoverRef, readerRef, setForeground]);

  // ---- 脚注弹层随重排重定位（仅弹层已打开时响应；常规翻页由 onPageStatePublishedRef 触发） ----
  const repositionOpenFootnote = useCallback((): void => {
    if (foregroundRef.current.kind !== "transient" || foregroundRef.current.transient !== "footnote") return;
    const r = readerRef.current?.getFootnoteMarkerRect();
    if (r) {
      setForeground((current) => {
        if (current.kind !== "transient" || current.transient !== "footnote") return current;
        const prev = current.payload.rect;
        if (
          prev.top === r.top &&
          prev.left === r.left &&
          prev.right === r.right &&
          prev.bottom === r.bottom
        ) {
          return current;
        }
        return { ...current, payload: { ...current.payload, rect: r } };
      });
    } else {
      handleFootnoteClose(); // 文档被替换（字号变化等）：关闭弹层
    }
  }, [foregroundRef, handleFootnoteClose, readerRef, setForeground]);
  useEffect(() => {
    repositionOpenFootnote();
  }, [chapterShellState, uiScale, repositionOpenFootnote]);

  useEffect(() => {
    if (view !== "reader") return;
    clearDocumentSelection(document);
  }, [view, bookKey]);

  /**
   * 页号与锚点的同一次读数：分页模式由分页器给出（原生滑动途中取视觉屏，
   * 状态带 transient）；连续滚动回退到已发布状态 + 滚动锚点。chapterPath 为
   * null 表示读数未携带章节身份。
   */
  const readReaderPosition = useCallback((withText = false): {
    chapterPath: string | null;
    state: ChapterState;
    readingAnchor: ReturnType<ReaderHandle["getReadingAnchor"]>;
    anchorText: string | null;
  } => {
    const reader = readerRef.current;
    const snapshot = reader?.readPositionSnapshot({ withText }) ?? null;
    if (snapshot) return snapshot;
    return {
      chapterPath: null,
      state: chapterStateRef.current,
      readingAnchor: reader?.getReadingAnchor() ?? null,
      anchorText: withText ? reader?.getAnchorText() ?? null : null,
    };
  }, [chapterStateRef, readerRef]);

  // ---- 外部链接：Tauri 用系统默认浏览器，浏览器开发模式开新标签页 ----
  const handleExternalLink = useCallback((rawUrl: string): void => {
    const url = rawUrl.startsWith("//") ? `https:${rawUrl}` : rawUrl;
    if (!/^(https?|mailto|tel):/i.test(url)) return;
    if (isTauriEnv()) {
      void openUrl(url).catch((err: unknown) => {
        setRuntimeIssues((prev) => [...prev, uiText("appUi.issue.linkFailed", { error: String(err) })]);
      });
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  }, [setRuntimeIssues]);

  const logItems: LogItem[] = useMemo(() => [
    ...(book?.issues ?? []).map((i) => ({ kind: i.kind, source: i.source, message: i.message })),
    ...runtimeIssues.map((m) => ({ kind: "reader_error", source: "render", message: m })),
    ...resourceIssues.map((issue) => ({
      kind: "reader_error",
      source: "render",
      resolved: issue.recovered,
      message: uiText(issue.recovered ? "appUi.issue.resourceRecovered"
        : issue.kind === "missing" ? "appUi.issue.resourceAbsent" : "appUi.issue.resourceUnavailable", { path: issue.path })
        + (issue.error ? `\n${uiText("log.resourceErrorRecord", { error: issue.error })}` : ""),
    })),
  ], [book?.issues, runtimeIssues, resourceIssues]);

  const {
    isFullscreen,
    fullscreenBusy,
    readerZenMode,
    changeReaderZenMode,
    toggleFullscreen,
  } = useFullscreenControls({ runtime, isTauriEnv, setRuntimeIssues });

  const toggleZenMode = useCallback(() => {
    changeReaderZenMode(!readerZenMode);
  }, [changeReaderZenMode, readerZenMode]);

  const sidebarDock = useMemo(() => ({
    dockResizing,
    canDockSidebar,
    sidebarBookKey,
    sidebarSide,
    sidebarNavigationMemory,
    effectiveSidebarMode,
    isSidebarOpen,
    activeSidebarTab,
    isDockedSidebar,
    isDockedSidebarVisible,
    isDockedSearch,
    sidebarWidth,
    autoCollapsed,
    dockExiting,
    canResizeSidebar,
    finishDockRestore,
    handleSidebarTabChange,
    handleSidebarModeChange,
    handleSidebarClose,
    handleToggleSidebar,
    previewDockWidth,
    handleDockResizeStart,
    handleDockResizeEnd,
    handleDockResizeCancel,
    handleDockResetWidth,
  }), [
    dockResizing,
    canDockSidebar,
    sidebarBookKey,
    sidebarSide,
    sidebarNavigationMemory,
    effectiveSidebarMode,
    isSidebarOpen,
    activeSidebarTab,
    isDockedSidebar,
    isDockedSidebarVisible,
    isDockedSearch,
    sidebarWidth,
    autoCollapsed,
    dockExiting,
    canResizeSidebar,
    finishDockRestore,
    handleSidebarTabChange,
    handleSidebarModeChange,
    handleSidebarClose,
    handleToggleSidebar,
    previewDockWidth,
    handleDockResizeStart,
    handleDockResizeEnd,
    handleDockResizeCancel,
    handleDockResetWidth,
  ]);

  const platformPrefs = useMemo(() => ({
    returnPromptAutoHide,
    changeReturnPromptAutoHide,
    batteryIndicatorEnabled,
    changeBatteryIndicatorEnabled,
    changeTapRegionPreferences,
    tapRegions,
    hideReaderSystemStatusBar,
    changeHideReaderSystemStatusBar,
    keepScreenOnWhileReading,
    changeKeepScreenOnWhileReading,
    volumeKeyTurn,
    volumeKeyReverse,
    changeVolumeKeyTurn,
    changeVolumeKeyReverse,
    volumeKeyGate,
  }), [
    returnPromptAutoHide,
    changeReturnPromptAutoHide,
    batteryIndicatorEnabled,
    changeBatteryIndicatorEnabled,
    changeTapRegionPreferences,
    tapRegions,
    hideReaderSystemStatusBar,
    changeHideReaderSystemStatusBar,
    keepScreenOnWhileReading,
    changeKeepScreenOnWhileReading,
    volumeKeyTurn,
    volumeKeyReverse,
    changeVolumeKeyTurn,
    changeVolumeKeyReverse,
    volumeKeyGate,
  ]);

  return {
    sidebarDock,
    platformPrefs,
    dockResizing,
    canDockSidebar,
    sidebarBookKey,
    sidebarSide,
    sidebarNavigationMemory,
    sidebarNavigationMemoryRef,
    effectiveSidebarMode,
    isSidebarOpen,
    activeSidebarTab,
    isDockedSidebar,
    isDockedSidebarVisible,
    isDockedSearch,
    sidebarWidth,
    autoCollapsed,
    dockExiting,
    singlePageLock,
    finishDockRestore,
    handleSidebarTabChange,
    handleSidebarModeChange,
    handleSidebarClose,
    requestCloseCurrentSurface,
    handleToggleSidebar,
    handleOpenBookmarks,
    canResizeSidebar,
    previewDockWidth,
    handleDockResizeStart,
    handleDockResizeEnd,
    handleDockResizeCancel,
    handleDockResetWidth,
    bookContentPermissions,
    sharedTabChapterSettings,
    readerChapterSettings,
    imageRequest,
    imageRequestRef,
    closeImageOverlay,
    handleImageActivation,
    handleSaveViewerImage,
    aiRuntimeSnapshot,
    enableAi,
    disableAi,
    readerIdleGate,
    lastPageSettleAtRef,
    readerBusy,
    fontLibrary: memoizedFontLibrary,
    userFonts,
    fontBusy,
    systemFonts,
    systemFontsStatus,
    systemFontsError,
    handleImportFonts,
    handleImportFontPaths,
    handleDeleteFont,
    renderUserFonts,
    footnoteFontUrl,
    loadSystemFonts,
    readerNotice,
    readerNoticeFading,
    setReaderNotice,
    showReaderNotice,
    batteryIndicatorEnabled,
    changeBatteryIndicatorEnabled,
    changeTapRegionPreferences,
    tapRegions,
    hideReaderSystemStatusBar,
    changeHideReaderSystemStatusBar,
    keepScreenOnWhileReading,
    changeKeepScreenOnWhileReading,
    volumeKeyTurn,
    volumeKeyReverse,
    changeVolumeKeyTurn,
    changeVolumeKeyReverse,
    volumeKeyGate,
    handleIssues,
    refreshLogDiagnostics,
    handleToggleLog,
    handleFootnoteClose,
    repositionOpenFootnote,
    readReaderPosition,
    handleExternalLink,
    logItems,
    isFullscreen,
    fullscreenBusy,
    readerZenMode,
    changeReaderZenMode,
    toggleZenMode,
    toggleFullscreen,
  };
}
