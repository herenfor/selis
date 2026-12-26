import React, { useEffect, useMemo, useState, useCallback, useRef } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getRuntimeCapabilities } from "../platform/runtimeCapabilities";
import { HeadphonesIcon, PinIcon, ReaderBarContentsIcon, SparklesIcon } from "./readerIcons";
import { isComposingKey } from "./keyboard";
import { readScreenInsets } from "./screenInsets";
import { ReaderTabStrip, type ReaderTabStripProps } from "./ReaderTabStrip";
import "./titleBar.css";
import { useUiText } from "./localization/UiLanguageProvider";
import {
  ReadingProgressStore,
  shallowEqual,
  useReadingProgressSelector,
  type ReadingProgressSnapshot,
} from "../features/reader-runtime/readingProgressStore";

function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export interface TitleBarProps {
  view: "shelf" | "reader" | "letter";
  title?: string;
  /** Desktop: shown after the book title (the chapter lives in the progress capsule). */
  author?: string;
  /** Contents name of the current place; the capsule shows it, the phone bar shows it after the title. */
  chapterTitle?: string;
  onBackToShelf?: () => void;
  /** Optional actions rendered on the right before window controls (used by the full-page letter view). */
  extraActions?: React.ReactNode;
  /** 侧边栏开关（综合目录/书签/笔记抽屉） */
  onToggleSidebar?: (side?: "left" | "right") => void;
  sidebarOpen?: boolean;
  /** 外观与排版弹层开关（Aa） */
  onToggleAppearance?: () => void;
  appearanceOpen?: boolean;
  /** 正文搜索开关（🔍） */
  onOpenSearch?: () => void;
  searchOpen?: boolean;
  /** 书签：切换当前页书签；书签列表在侧栏“书签”页。 */
  isBookmarked?: boolean;
  onToggleBookmark?: () => void;
  /** A15：双页时书签按钮弹出缩略书页（左页 / 右页）。 */
  bookmarkSpread?: boolean;
  bookmarkPagesOpen?: boolean;
  /** 顶栏自动隐藏（沉浸）；顶栏图钉与 设置 › 阅读 是同一个开关。 */
  zenMode?: boolean;
  onToggleZenMode?: () => void;
  /** 手机/平板触摸顶部条：只保留返回、标题、书签，其余放到共享 toolsVisible 底部栏。 */
  mobileCompact?: boolean;
  /** 手机/平板上下工具栏共享的显隐状态。 */
  toolsVisible?: boolean;
  /** 手机/平板触摸顶栏的显隐切换；复用 App 的 toolsVisible 唯一状态。 */
  onToggleTools?: () => void;
  /** 阅读进度百分比 (0~100) */
  progressPct?: number;
  /** 当前章节序号与总数 */
  chapterIndex?: number;
  totalChapters?: number;
  /** 全屏切换 */
  isFullscreen?: boolean;
  fullscreenBusy?: boolean;
  onToggleFullscreen?: () => void;
  /** 阅读设置弹窗开关（桌面端；手机从底部“更多”进入） */
  onToggleReadingSettings?: () => void;
  readingSettingsOpen?: boolean;
  /** BYOK AI 助手：仅在完整配置后由调用方提供；缺省则完全不渲染入口。 */
  onOpenByokAi?: () => void;
  byokAiOpen?: boolean;
  /** 听书朗读（系统原生 TTS / 在线接口） */
  onToggleTts?: () => void;
  ttsOpen?: boolean;
  /** 日志 / 诊断 */
  onToggleLog?: () => void;
  logOpen?: boolean;
  /** Desktop jump history: present only when there is somewhere to go (labels name the chapter, "" = this chapter). */
  onHistoryBack?: () => void;
  onHistoryForward?: () => void;
  historyBackLabel?: string;
  historyForwardLabel?: string;
  /** A11: open books as tabs in place of the single book title (two or more; the caller decides where tabs show). */
  readerTabs?: Omit<ReaderTabStripProps, "onMenuOpenChange">;
  /** Tier 1 外部阅读进度 Store（可选，仅由胶囊、手机章名、书签按钮叶子订阅） */
  progressStore?: ReadingProgressStore;
}

export const TitleBar: React.FC<TitleBarProps> = ({
  view,
  title,
  author,
  chapterTitle,
  onBackToShelf,
  onToggleSidebar,
  sidebarOpen,
  onToggleAppearance,
  appearanceOpen,
  onOpenSearch,
  searchOpen,
  isBookmarked,
  onToggleBookmark,
  bookmarkSpread,
  bookmarkPagesOpen,
  zenMode = false,
  onToggleZenMode,
  mobileCompact = false,
  toolsVisible = true,
  onToggleTools,
  progressPct,
  chapterIndex,
  totalChapters,
  isFullscreen = false,
  fullscreenBusy = false,
  onToggleFullscreen,
  onToggleReadingSettings,
  readingSettingsOpen,
  onOpenByokAi,
  byokAiOpen = false,
  onToggleTts,
  ttsOpen = false,
  logOpen,
  onToggleLog,
  onHistoryBack,
  onHistoryForward,
  historyBackLabel,
  historyForwardLabel,
  readerTabs,
  extraActions,
  progressStore,
}) => {
  const { t } = useUiText();
  const appName = t("titlebar.appName");
  const [isMaximized, setIsMaximized] = useState(false);
  const [isZenRevealed, setIsZenRevealed] = useState(false);
  const [tabMenuOpen, setTabMenuOpen] = useState(false);
  const isZenRevealedRef = useRef(isZenRevealed);
  isZenRevealedRef.current = isZenRevealed;
  const zenHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointerOverTitlebarRef = useRef(false);

  const runtime = getRuntimeCapabilities();
  const desktopChrome = runtime.hasDesktopWindowChrome;
  const desktopTools = runtime.shell !== "mobile";
  const dragRegion = isFullscreen || fullscreenBusy ? "false" : "";

  const dragProps = desktopChrome ? { "data-tauri-drag-region": dragRegion } : {};

  const clearZenTimer = () => {
    if (zenHideTimerRef.current !== null) {
      clearTimeout(zenHideTimerRef.current);
      zenHideTimerRef.current = null;
    }
  };

  const startZenTimer = () => {
    if (zenHideTimerRef.current !== null) return;
    zenHideTimerRef.current = setTimeout(() => {
      zenHideTimerRef.current = null;
      setIsZenRevealed(false);
    }, 1000);
  };

  // Tauri 窗口最大化状态监听
  useEffect(() => {
    if (!desktopChrome) return;
    try {
      const win = getCurrentWindow();
      void win.isMaximized().then(setIsMaximized).catch(() => {});
      const unlistenPromise = win.onResized(async () => {
        try {
          setIsMaximized(await win.isMaximized());
        } catch { /* The window may have closed during the query. */ }
      });
      return () => {
        void unlistenPromise.then((unlisten) => unlisten()).catch(() => {});
      };
    } catch { /* No native window to observe. */ }
  }, [desktopChrome, isFullscreen]);

  // 当有子菜单/抽屉打开时，必须保持顶栏可见，不触发沉浸收起
  const isAnyMenuOpen = Boolean(
    sidebarOpen || appearanceOpen || searchOpen || readingSettingsOpen || byokAiOpen || logOpen || tabMenuOpen
  );

  // 沉浸模式快捷键（Alt 键呼出/收起）与鼠标顶部感应监听 + 翻页/滚动自动滑隐
  useEffect(() => {
    if (!desktopTools || view !== "reader" || !zenMode) {
      clearZenTimer();
      setIsZenRevealed(false);
      return;
    }
    if (pointerOverTitlebarRef.current) setIsZenRevealed(true);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isComposingKey(e)) return;
      if (e.key === "Alt") {
        clearZenTimer();
        setIsZenRevealed((prev) => !prev);
        return;
      }
      if (e.key === "Escape" && isZenRevealedRef.current && !isAnyMenuOpen) {
        clearZenTimer();
        setIsZenRevealed(false);
        return;
      }
      // 沉浸阅读时：翻页快捷键触发顶栏即时滑隐，保证视野沉浸
      if (
        e.key === "ArrowRight" ||
        e.key === "ArrowLeft" ||
        e.key === "PageDown" ||
        e.key === "PageUp" ||
        e.key === " " ||
        e.key === "[" ||
        e.key === "]"
      ) {
        if (!isAnyMenuOpen) {
          clearZenTimer();
          setIsZenRevealed(false);
        }
      }
    };

    const handleMouseMove = (e: MouseEvent) => {
      // 鼠标滑到顶部 0~40px 感应区即刻唤出（叠加用户自定义顶部留白）
      const topSensorBottom = 40 + readScreenInsets().topPx;
      if (e.clientY <= topSensorBottom) {
        // A wake-up can replace the sensor without producing header hover.
        // Only actual hover cancels hiding; otherwise keep a bounded deadline.
        if (pointerOverTitlebarRef.current) clearZenTimer();
        else if (!isAnyMenuOpen) startZenTimer();
        setIsZenRevealed(true);
      }
    };

    const handleWheel = (e: WheelEvent) => {
      // 下滑阅读时自动收起顶栏（前提：鼠标未在感应区且无子浮层打开）
      if (e.deltaY > 15 && e.clientY > 40 + readScreenInsets().topPx && !isAnyMenuOpen) {
        clearZenTimer();
        setIsZenRevealed(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("mousemove", handleMouseMove, { passive: true });
    window.addEventListener("wheel", handleWheel, { passive: true });
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("wheel", handleWheel);
      clearZenTimer();
    };
  }, [desktopTools, view, zenMode, isAnyMenuOpen]);

  // Effect cleanup can cancel a deadline armed before React committed the
  // reveal. Re-arm after that commit and after menus close with no new leave.
  useEffect(() => {
    clearZenTimer();
    if (desktopTools && view === "reader" && zenMode && isZenRevealed &&
      !isAnyMenuOpen && !pointerOverTitlebarRef.current) startZenTimer();
    return clearZenTimer;
  }, [desktopTools, view, zenMode, isZenRevealed, isAnyMenuOpen]);

  const handleMouseEnter = () => {
    pointerOverTitlebarRef.current = true;
    if (!desktopTools || !zenMode) return;
    clearZenTimer();
    setIsZenRevealed(true);
  };

  const handleMouseLeave = () => {
    pointerOverTitlebarRef.current = false;
    if (!desktopTools || !zenMode || isAnyMenuOpen) return;
    startZenTimer();
  };

  const handleMinimize = useCallback(() => {
    if (!desktopChrome) return;
    try {
      void getCurrentWindow().minimize();
    } catch (e) {
      console.error("Failed to minimize", e);
    }
  }, [desktopChrome]);

  const handleToggleMaximize = useCallback(() => {
    if (!desktopChrome || fullscreenBusy) return;
    if (isFullscreen) {
      if (onToggleFullscreen) {
        onToggleFullscreen();
        return;
      }
      try {
        void getCurrentWindow().setFullscreen(false);
      } catch (e) {
        console.error("Failed to exit fullscreen", e);
      }
      return;
    }
    try {
      void getCurrentWindow().toggleMaximize();
    } catch (e) {
      console.error("Failed to toggle maximize", e);
    }
  }, [desktopChrome, isFullscreen, fullscreenBusy, onToggleFullscreen]);

  const handleClose = useCallback(() => {
    if (!desktopChrome) return;
    try {
      void getCurrentWindow().close();
    } catch (e) {
      console.error("Failed to close window", e);
    }
  }, [desktopChrome]);

  // 非 Tauri 桌面环境或手机端书架视图：由 ShelfView 渲染单行顶栏并承担安全区，移除重复的 SeLis 标题栏
  if ((!isTauriEnv() || mobileCompact) && view === "shelf") {
    return null;
  }

  // 沉浸隐藏判定：处于阅读模式且开启 zenMode，且无子菜单打开，且未主动唤出时隐藏
  const isZenHidden = desktopTools && view === "reader" && zenMode && !isAnyMenuOpen && !isZenRevealed;
  const isMobileToolsHidden = mobileCompact && view === "reader" && !toolsVisible;

  // 桌面：书名 · 作者（章名在中间的进度胶囊）；触屏顶栏没有胶囊：书名下面一行写章名。
  const bookMeta = (
    <div className={`titlebar-book-meta${mobileCompact ? " is-stacked" : ""}`} {...dragProps}>
      <span
        className="titlebar-app-title titlebar-book-title"
        {...dragProps}
        title={title}
      >
        {title || appName}
      </span>
      {mobileCompact ? (
        <TitleBarMobileChapterTitle
          progressStore={view === "reader" ? progressStore : undefined}
          chapterTitle={chapterTitle}
          dragProps={dragProps}
        />
      ) : author && (
        <>
          <span className="titlebar-title-sep" {...dragProps}>·</span>
          <span className="titlebar-author" {...dragProps} title={author}>
            {author}
          </span>
        </>
      )}
    </div>
  );

  return (
    <>
      {/* 沉浸隐藏时的顶部微感应区（0~40px） */}
      {isZenHidden && (
        <div
          className="titlebar-zen-sensor"
          onMouseEnter={() => {
            clearZenTimer();
            setIsZenRevealed(true);
          }}
          aria-hidden="true"
        />
      )}
      <header
        className={`titlebar titlebar-${view}${isZenHidden ? " zen-hidden" : ""}${isMobileToolsHidden ? " tools-hidden" : ""}${mobileCompact ? " is-mobile-compact" : ""}${desktopTools && zenMode ? " is-floating" : ""}`}
        {...dragProps}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
      >
        {/* 左侧：返回书架 + 书名与章节名 */}
        <div className="titlebar-left" {...dragProps}>
          {mobileCompact && onToggleTools && (
            <button
              type="button"
              className="titlebar-tools-toggle"
              onClick={onToggleTools}
              title={toolsVisible ? t("titlebar.tools.hide") : t("titlebar.tools.show")}
              aria-label={toolsVisible ? t("titlebar.tools.hide") : t("titlebar.tools.show")}
              aria-pressed={toolsVisible}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {toolsVisible ? <path d="M4 10l4-4 4 4" /> : <path d="M4 6l4 4 4-4" />}
              </svg>
            </button>
          )}
          {(view === "reader" || view === "letter") && onBackToShelf && (
            <button
              type="button"
              className="titlebar-btn-pill titlebar-back-btn"
              onClick={onBackToShelf}
              title={t("titlebar.backToShelf.tip")}
              aria-label={t("titlebar.backToShelf")}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M10 12L6 8l4-4" />
              </svg>
              <span>{t("titlebar.shelf")}</span>
            </button>
          )}

          {/* 目录与侧边栏核心入口：手机放到共享底部栏。 */}
          {view === "reader" && !mobileCompact && onToggleSidebar && (
            <button
              type="button"
              className={`titlebar-btn-pill titlebar-toc-btn${sidebarOpen ? " active" : ""}`}
              onClick={() => onToggleSidebar("left")}
              title={t("titlebar.sidebar.tip")}
              aria-label={t("titlebar.sidebar")}
              aria-expanded={sidebarOpen}
              data-testid="titlebar-toc-btn"
            >
              <ReaderBarContentsIcon size={15} />
              <span>{t("titlebar.toc")}</span>
            </button>
          )}

          {/* 跳转历史：有可回去的位置才出现；快捷键 Alt+← / Alt+→ 同源。 */}
          {view === "reader" && !mobileCompact && (onHistoryBack || onHistoryForward) && (
            <div className="titlebar-history" role="group" aria-label={t("readerMisc.return.group")}>
              <button
                type="button"
                className="titlebar-action-btn titlebar-history-btn"
                onClick={onHistoryBack}
                disabled={!onHistoryBack}
                title={onHistoryBack ? `${historyBackLabel ? t("readerMisc.return.backTo", { place: historyBackLabel }) : t("readerMisc.return.back")} · ${t("readerMisc.return.back.tip")}` : t("readerMisc.return.back")}
                aria-label={historyBackLabel ? t("readerMisc.return.backTo", { place: historyBackLabel }) : t("readerMisc.return.back")}
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M10 12L6 8l4-4" />
                </svg>
              </button>
              <button
                type="button"
                className="titlebar-action-btn titlebar-history-btn"
                onClick={onHistoryForward}
                disabled={!onHistoryForward}
                title={onHistoryForward ? `${historyForwardLabel ? t("readerMisc.return.forwardTo", { place: historyForwardLabel }) : t("readerMisc.return.forward")} · ${t("readerMisc.return.forward.tip")}` : t("readerMisc.return.forward")}
                aria-label={historyForwardLabel ? t("readerMisc.return.forwardTo", { place: historyForwardLabel }) : t("readerMisc.return.forward")}
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M6 4l4 4-4 4" />
                </svg>
              </button>
            </div>
          )}

          {/* 只开一本时显示书名 · 作者，后面跟“＋”；两本以上换成标签条。 */}
          {view === "reader" && readerTabs ? (
            <ReaderTabStrip {...readerTabs} onMenuOpenChange={setTabMenuOpen}>{bookMeta}</ReaderTabStrip>
          ) : view === "reader" ? (
            bookMeta
          ) : (
            <span className="titlebar-app-title" {...dragProps} title={title}>
              {title || appName}
            </span>
          )}
        </div>

        {/* 中央：拖拽区域 + 沉浸进度指示胶囊 */}
        <div className="titlebar-drag-area titlebar-middle" {...dragProps}>
          {view === "reader" && !mobileCompact && (progressStore !== undefined || progressPct !== undefined || chapterTitle || (chapterIndex !== undefined && totalChapters !== undefined && totalChapters > 0)) && (
            <TitleBarProgressCapsule
              progressStore={progressStore}
              progressPct={progressPct}
              chapterTitle={chapterTitle}
              chapterIndex={chapterIndex}
              totalChapters={totalChapters}
              dragProps={dragProps}
            />
          )}
        </div>

        {/* 右侧：操作区（目录抽屉、Aa 外观、搜索、书签、全屏、AI） + 窗口三联按键 */}
        <div className="titlebar-right">
          {view === "reader" && (
            <div className="titlebar-actions">
              {/* Aa 外观设置：手机放在共享底部栏。 */}
              {!mobileCompact && onToggleAppearance && (
                <button
                  type="button"
                  className={`titlebar-action-btn titlebar-appearance-btn${appearanceOpen ? " active" : ""}`}
                  onClick={onToggleAppearance}
                  title={t("titlebar.appearance")}
                  aria-label={t("titlebar.appearance")}
                  aria-expanded={appearanceOpen}
                >
                  <span className="titlebar-aa-text">Aa</span>
                </button>
              )}

              {/* BYOK AI 助手：仅在完整配置且调用方开启时出现。 */}
              {!mobileCompact && onOpenByokAi && (
                <button
                  type="button"
                  className={`titlebar-action-btn titlebar-ai-btn${byokAiOpen ? " active" : ""}`}
                  onClick={onOpenByokAi}
                  title={t("byokAi.toolbar.title")}
                  aria-label={t("byokAi.toolbar.title")}
                  aria-expanded={byokAiOpen}
                >
                  <SparklesIcon size={14} />
                </button>
              )}

              {/* 听书朗读入口：桌面顶栏；手机端收进底部“更多”面板。 */}
              {!mobileCompact && onToggleTts && (
                <button
                  type="button"
                  className={`titlebar-action-btn titlebar-tts-btn${ttsOpen ? " active" : ""}`}
                  onClick={onToggleTts}
                  title={t("tts.toolbar.title")}
                  aria-label={t("tts.toolbar.title")}
                  aria-expanded={ttsOpen}
                >
                  <HeadphonesIcon size={15} />
                </button>
              )}

              {/* 正文搜索：手机放在共享底部栏。 */}
              {!mobileCompact && onOpenSearch && (
                <button
                  type="button"
                  className={`titlebar-action-btn titlebar-search-btn${searchOpen ? " active" : ""}`}
                  onClick={onOpenSearch}
                  title={t("titlebar.search.tip")}
                  aria-label={t("titlebar.search")}
                  aria-expanded={searchOpen}
                >
                  <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="9" cy="9" r="5.5" />
                    <path d="M13.2 13.2L17.5 17.5" />
                  </svg>
                </button>
              )}

              {/* 当前页书签切换 */}
              {onToggleBookmark && (
                <TitleBarBookmarkButton
                  progressStore={view === "reader" ? progressStore : undefined}
                  isBookmarked={isBookmarked}
                  onToggleBookmark={onToggleBookmark}
                  bookmarkSpread={bookmarkSpread}
                  bookmarkPagesOpen={bookmarkPagesOpen}
                />
              )}

              {/* 全屏沉浸模式切换 */}
              {desktopTools && onToggleFullscreen && (
                <button
                  type="button"
                  className={`titlebar-action-btn titlebar-fullscreen-btn${isFullscreen ? " active" : ""}`}
                  onClick={onToggleFullscreen}
                  disabled={fullscreenBusy}
                  title={isFullscreen ? t("titlebar.fullscreen.exit.tip") : t("titlebar.fullscreen.enter.tip")}
                  aria-label={isFullscreen ? t("titlebar.fullscreen.exit") : t("titlebar.fullscreen.enter")}
                >
                  {isFullscreen ? (
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M4 14h6v6m10-10h-6V4m0 6l7-7M3 21l7-7" />
                    </svg>
                  ) : (
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M15 3h6v6m-6 5l6 6M9 21H3v-6m0 0l6-6" />
                    </svg>
                  )}
                </button>
              )}

              {/* 顶栏图钉：固定常驻 / 自动隐藏（与 设置 › 阅读 同步）。 */}
              {desktopTools && !mobileCompact && onToggleZenMode && (
                <button
                  type="button"
                  className={`titlebar-action-btn titlebar-pin-btn${!zenMode ? " active" : ""}`}
                  onClick={onToggleZenMode}
                  title={zenMode ? t("titlebar.zen.on.tip") : t("titlebar.zen.off.tip")}
                  aria-label={zenMode ? t("titlebar.zen.pin") : t("titlebar.zen.autoHide")}
                  aria-pressed={!zenMode}
                >
                  <PinIcon size={14} pinned={!zenMode} />
                </button>
              )}

              {/* 阅读设置：手机从底部更多层进入。 */}
              {!mobileCompact && onToggleReadingSettings && (
                <button
                  type="button"
                  className={`titlebar-action-btn titlebar-reading-settings-btn${readingSettingsOpen ? " active" : ""}`}
                  onClick={onToggleReadingSettings}
                  title={t("appUi.reading.title")}
                  aria-label={t("appUi.reading.title")}
                  aria-expanded={readingSettingsOpen}
                  aria-haspopup="dialog"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="3" />
                    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
                  </svg>
                </button>
              )}

              {/* 日志与问题诊断：手机从更多层进入。 */}
              {!mobileCompact && onToggleLog && (
                <button
                  type="button"
                  className={`titlebar-action-btn titlebar-log-btn${logOpen ? " active" : ""}`}
                  onClick={onToggleLog}
                  title={t("titlebar.diagnostics")}
                  aria-label={t("titlebar.diagnostics")}
                  aria-expanded={logOpen}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="10" />
                    <line x1="12" y1="8" x2="12" y2="12" />
                    <line x1="12" y1="16" x2="12.01" y2="16" />
                  </svg>
                </button>
              )}
            </div>
          )}

          {view === "letter" && extraActions && (
            <div className="titlebar-actions">{extraActions}</div>
          )}

          {/* 窗口三联按键（仅在 Tauri 桌面原生环境中渲染） */}
          {desktopChrome && (
            <nav className="titlebar-controls" aria-label={t("titlebar.window")}>
              <button
                type="button"
                className="titlebar-btn titlebar-minimize"
                onClick={handleMinimize}
                title={t("titlebar.minimize")}
                aria-label={t("titlebar.minimize")}
              >
                <svg width="10" height="1" viewBox="0 0 10 1" fill="currentColor">
                  <rect width="10" height="1" />
                </svg>
              </button>
              <button
                type="button"
                className="titlebar-btn titlebar-maximize"
                onClick={handleToggleMaximize}
                disabled={fullscreenBusy}
                title={isFullscreen ? `${t("titlebar.restore")} · ${t("titlebar.fullscreen.exit")}` : (isMaximized ? t("titlebar.restore") : t("titlebar.maximize"))}
                aria-label={isFullscreen || isMaximized ? t("titlebar.restore") : t("titlebar.maximize")}
              >
                {isFullscreen || isMaximized ? (
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" data-icon-stroke="own">
                    <path d="M2.5 7.5H1.5V1.5H7.5V2.5" strokeWidth="1" />
                    <rect x="2.5" y="2.5" width="6" height="6" strokeWidth="1" />
                  </svg>
                ) : (
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" data-icon-stroke="own">
                    <rect x="0.5" y="0.5" width="9" height="9" strokeWidth="1" />
                  </svg>
                )}
              </button>
              <button
                type="button"
                className="titlebar-btn titlebar-close"
                onClick={handleClose}
                title={t("titlebar.close")}
                aria-label={t("titlebar.close")}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" data-icon-stroke="own">
                  <path d="M1 1L9 9M9 1L1 9" strokeWidth="1.2" strokeLinecap="round" />
                </svg>
              </button>
            </nav>
          )}
        </div>
      </header>
    </>
  );
};

interface TitleBarMobileChapterTitleProps {
  progressStore?: ReadingProgressStore;
  chapterTitle?: string;
  dragProps: Record<string, unknown>;
}

const selectTitleBarChapterLabel = (s: ReadingProgressSnapshot): string => s.chapterLabel;

function TitleBarMobileChapterTitle({
  progressStore,
  chapterTitle,
  dragProps,
}: TitleBarMobileChapterTitleProps) {
  const storeLabel = useReadingProgressSelector(progressStore, selectTitleBarChapterLabel, "");
  const resolvedTitle = progressStore ? (storeLabel || chapterTitle) : chapterTitle;
  if (!resolvedTitle) return null;
  return (
    <span className="titlebar-chapter-title" {...dragProps} title={resolvedTitle}>
      {resolvedTitle}
    </span>
  );
}

interface TitleBarBookmarkButtonProps {
  progressStore?: ReadingProgressStore;
  isBookmarked?: boolean;
  onToggleBookmark: () => void;
  bookmarkSpread?: boolean;
  bookmarkPagesOpen?: boolean;
}

const selectTitleBarBookmarked = (s: ReadingProgressSnapshot): boolean => s.isCurrentPageBookmarked;

function TitleBarBookmarkButton({
  progressStore,
  isBookmarked,
  onToggleBookmark,
  bookmarkSpread,
  bookmarkPagesOpen,
}: TitleBarBookmarkButtonProps) {
  const { t } = useUiText();
  const resolvedBookmarked = useReadingProgressSelector(
    progressStore,
    selectTitleBarBookmarked,
    Boolean(isBookmarked),
  );
  return (
    <button
      type="button"
      className={`titlebar-action-btn titlebar-bookmark-btn${resolvedBookmarked ? " active" : ""}`}
      onClick={onToggleBookmark}
      title={bookmarkSpread ? t("titlebar.bookmark.spread.tip")
        : resolvedBookmarked ? t("titlebar.bookmark.remove.tip") : t("titlebar.bookmark.add.tip")}
      aria-label={bookmarkSpread ? t("titlebar.bookmark.spread")
        : resolvedBookmarked ? t("titlebar.bookmark.remove") : t("titlebar.bookmark.add")}
      aria-expanded={bookmarkSpread ? bookmarkPagesOpen === true : undefined}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill={resolvedBookmarked ? "#f43f5e" : "none"} stroke={resolvedBookmarked ? "#f43f5e" : "currentColor"} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
      </svg>
    </button>
  );
}

interface TitleBarProgressCapsuleProps {
  progressStore?: ReadingProgressStore;
  progressPct?: number;
  /** Contents name; without one the capsule falls back to "Ch. N/M". */
  chapterTitle?: string;
  chapterIndex?: number;
  totalChapters?: number;
  /** The capsule only shows progress; dragging it moves the window like the area around it. */
  dragProps: Record<string, unknown>;
}

interface TitleBarCapsuleSlice {
  readonly progressPct: number | undefined;
  readonly chapterLabel: string;
}

const selectTitleBarCapsuleSlice = (s: ReadingProgressSnapshot): TitleBarCapsuleSlice => ({
  progressPct: s.progressPct,
  chapterLabel: s.chapterLabel,
});

/** Display only: the "目录" button is the one entry to the sidebar. */
function TitleBarProgressCapsule({
  progressStore,
  progressPct,
  chapterTitle,
  chapterIndex,
  totalChapters,
  dragProps,
}: TitleBarProgressCapsuleProps) {
  const { t } = useUiText();
  const fallback = useMemo<TitleBarCapsuleSlice>(
    () => ({ progressPct, chapterLabel: "" }),
    [progressPct],
  );
  const live = useReadingProgressSelector(
    progressStore,
    selectTitleBarCapsuleSlice,
    fallback,
    shallowEqual,
  );
  const resolvedPct = progressStore ? live.progressPct : progressPct;
  const resolvedTitle = progressStore ? (live.chapterLabel || chapterTitle) : chapterTitle;

  if (
    resolvedPct === undefined &&
    !resolvedTitle &&
    !(chapterIndex !== undefined && totalChapters !== undefined && totalChapters > 0)
  ) {
    return null;
  }

  return (
    <div
      className="titlebar-progress-pill"
      {...dragProps}
      title={resolvedTitle
        ? `${resolvedTitle} · ${t("titlebar.progress.tip", { percent: Math.round(resolvedPct ?? 0) })}`
        : t("titlebar.progress.tip", { percent: Math.round(resolvedPct ?? 0) })}
    >
      {resolvedTitle ? (
        <span className="titlebar-chapter-badge is-name">{resolvedTitle}</span>
      ) : chapterIndex !== undefined && totalChapters !== undefined && totalChapters > 0 && (
        <span className="titlebar-chapter-badge">
          {t("titlebar.progress.chapter", { current: chapterIndex + 1, total: totalChapters })}
        </span>
      )}
      {resolvedPct !== undefined && (
        <>
          <span className="titlebar-progress-track">
            <span
              className="titlebar-progress-fill"
              style={{ transform: `scaleX(${Math.min(1, Math.max(0, resolvedPct / 100))})` }}
            />
          </span>
          <span className="titlebar-progress-text">{Math.round(resolvedPct)}%</span>
        </>
      )}
    </div>
  );
}

/** PC 桌面端 Zen UI 别名导出，确保现代阅读器组件契约一致 */
export const ReaderHeaderBar = TitleBar;
