import { useEffect, useRef, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from "react";
import type { Book } from "../core/types";
import { nextLinearIndex, spineItemHref } from "../core/book";
import type { PageProgression } from "../render/pagedDirection";
import { clearDocumentSelection, isSelectAllShortcut } from "../render/selectionGuard";
import { arrowKeyDirection } from "../render/settings";
import type { RuntimeCapabilities } from "../platform/runtimeCapabilities";
import type { createVolumeKeyModeGate } from "../platform/androidVolumeKeys";
import { subscribeVolumeKeyTurn } from "../platform/androidVolumeKeys";
import { isEditableTarget } from "./bookmarkRibbons";
import { isComposingKey, ownsPageKeys } from "./keyboard";
import { dismissOverlayCount, hasDismissOverlay } from "./useDismissLayer";
import { uiText } from "./localization/UiLanguageProvider";
import type { ReaderHandle } from "./ReaderView";
import type { ReaderPanelId } from "./readerForeground";
import type { ReaderNavigationHistory } from "./readerNavigationHistory";
import type { ShelfNotice } from "./useShelfLibrary";

export interface ReaderShortcutsDeps {
  runtime: RuntimeCapabilities;
  view: "shelf" | "reader";
  viewRef: MutableRefObject<"shelf" | "reader">;
  ready: boolean;
  book: Book | null;
  pageProgression: PageProgression;
  spineIndex: number;
  searchOpen: boolean;
  isFullscreen: boolean;
  fullscreenBusy: boolean;
  readerHistory: ReaderNavigationHistory;
  readerDisplayReady: boolean;
  navigationPendingRef: MutableRefObject<boolean>;
  selectionContextActive?: boolean;
  volumeKeyInputBlocked: boolean;
  volumeKeyTurn: boolean;
  volumeKeyReverse: boolean;
  volumeKeyGate: ReturnType<typeof createVolumeKeyModeGate>;
  setShelfNotice: Dispatch<SetStateAction<ShelfNotice>>;
  showReaderNotice: (text: string, kind?: "ok" | "warn" | "error") => void;
  readerRef: RefObject<ReaderHandle>;
  overlayHoverRef: MutableRefObject<boolean>;
  handleHistoryBack: () => void;
  handleHistoryForward: () => void;
  handleBookmarkButton: () => void;
  undoBookmarkRemoval: () => boolean;
  handleToggleBookmarks: () => void;
  handleToggleSidebar: () => void;
  toggleFullscreen: () => Promise<void>;
  openPanel: (panel: ReaderPanelId) => void;
  closePanel: (panel: ReaderPanelId) => void;
  handleTocNavigate: (href: string) => boolean;
}

function isIframeNode(node: unknown): node is HTMLIFrameElement {
  return node instanceof Element && node.tagName.toUpperCase() === "IFRAME";
}

export function useReaderShortcuts({
  runtime,
  view,
  viewRef,
  ready,
  book,
  pageProgression,
  spineIndex,
  searchOpen,
  isFullscreen,
  fullscreenBusy,
  readerHistory,
  readerDisplayReady,
  navigationPendingRef,
  selectionContextActive = false,
  volumeKeyInputBlocked,
  volumeKeyTurn,
  volumeKeyReverse,
  volumeKeyGate,
  setShelfNotice,
  showReaderNotice,
  readerRef,
  overlayHoverRef,
  handleHistoryBack,
  handleHistoryForward,
  handleBookmarkButton,
  undoBookmarkRemoval,
  handleToggleBookmarks,
  handleToggleSidebar,
  toggleFullscreen,
  openPanel,
  closePanel,
  handleTocNavigate,
}: ReaderShortcutsDeps) {
  // 跨 iframe 键盘事件穿透代理：仅在阅读器态激活，避免书架态常驻轮询与全局 DOM 监听空转
  useEffect(() => {
    if (view !== "reader") return;

    const attachedDocs = new WeakSet<Document>();
    const trackedFrames = new Set<HTMLIFrameElement>();

    const handleIframeKey = (e: KeyboardEvent) => {
      const composing = isComposingKey(e);
      if (composing || (e.key !== "Escape" && ownsPageKeys(e.target))) {
        const pageKey = e.key === " " || e.key === "PageUp" || e.key === "PageDown" || e.key.startsWith("Arrow");
        if (pageKey || (composing && isSelectAllShortcut(e))) e.stopPropagation();
        return;
      }

      const isModifier = e.ctrlKey || e.metaKey || e.altKey;
      const isSpecial =
        e.key === "F11" ||
        e.key === "Escape" ||
        e.key === "[" ||
        e.key === "]";

      if (isModifier || isSpecial) {
        // 构造合成事件分发至宿主主窗口
        const init = {
          key: e.key,
          code: e.code,
          keyCode: e.keyCode,
          which: e.which,
          ctrlKey: e.ctrlKey,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          metaKey: e.metaKey,
          repeat: e.repeat,
        };
        const synthetic = typeof KeyboardEvent === "function"
          ? new KeyboardEvent(e.type, { ...init, bubbles: true, cancelable: true })
          : Object.assign(new window.Event(e.type, { bubbles: true, cancelable: true }), init);
        if (!window.dispatchEvent(synthetic)) e.preventDefault();
      }
    };

    const attachIframeDoc = (iframe: HTMLIFrameElement) => {
      try {
        const doc = iframe.contentDocument || iframe.contentWindow?.document;
        if (!doc?.documentElement || attachedDocs.has(doc)) return;
        attachedDocs.add(doc);
        // Bubble after the focused control, but before the paginator's document listener.
        // Stopping propagation here preserves the control's handlers and native default.
        doc.documentElement.addEventListener("keydown", handleIframeKey);
      } catch { /* Ignore inaccessible iframe documents. */ }
    };

    const detachIframeDoc = (iframe: HTMLIFrameElement) => {
      try {
        const doc = iframe.contentDocument || iframe.contentWindow?.document;
        if (!doc?.documentElement) return;
        doc.documentElement.removeEventListener("keydown", handleIframeKey);
        attachedDocs.delete(doc);
      } catch { /* Ignore inaccessible iframe documents. */ }
    };

    const onFrameLoad = (e: Event) => {
      if (isIframeNode(e.currentTarget)) attachIframeDoc(e.currentTarget);
    };

    const registerIframe = (iframe: HTMLIFrameElement) => {
      if (!trackedFrames.has(iframe)) {
        trackedFrames.add(iframe);
        iframe.addEventListener("load", onFrameLoad);
      }
      attachIframeDoc(iframe);
    };

    const unregisterIframe = (iframe: HTMLIFrameElement) => {
      iframe.removeEventListener("load", onFrameLoad);
      trackedFrames.delete(iframe);
      detachIframeDoc(iframe);
    };

    const forEachNodeIframe = (node: Node, fn: (iframe: HTMLIFrameElement) => void) => {
      if (!(node instanceof Element)) return;
      if (isIframeNode(node)) {
        fn(node);
        return;
      }
      node.querySelectorAll<HTMLIFrameElement>("iframe").forEach(fn);
    };

    document.querySelectorAll<HTMLIFrameElement>("iframe").forEach(registerIframe);

    const onDocumentLoad = (e: Event) => {
      if (isIframeNode(e.target)) registerIframe(e.target);
    };
    document.addEventListener("load", onDocumentLoad, true);

    const observer = typeof MutationObserver !== "undefined"
      ? new MutationObserver((records) => {
          for (const record of records) {
            record.removedNodes.forEach((node) => forEachNodeIframe(node, unregisterIframe));
            record.addedNodes.forEach((node) => forEachNodeIframe(node, registerIframe));
          }
        })
      : null;

    if (observer && document.body) {
      observer.observe(document.body, { childList: true, subtree: true });
    }

    return () => {
      document.removeEventListener("load", onDocumentLoad, true);
      observer?.disconnect();
      trackedFrames.forEach(unregisterIframe);
      trackedFrames.clear();
    };
  }, [view]);

  // 保存快捷键所需最新状态 ref，避免闭包捕获旧状态或频繁解绑事件
  const shortcutState = {
    view,
    ready,
    book,
    pageProgression,
    spineIndex,
    searchOpen,
    volumeKeyInputBlocked,
    selectionContextActive,
    isFullscreen,
    readerHistory,
    readerDisplayReady,
    navigationPending: navigationPendingRef.current,
  };
  const latestShortcutStateRef = useRef(shortcutState);
  latestShortcutStateRef.current = shortcutState;

  useEffect(() => {
    if (!runtime.supportsVolumeKeyTurn) return;
    return subscribeVolumeKeyTurn((direction) => {
      const st = latestShortcutStateRef.current;
      if (st.view !== "reader" || st.volumeKeyInputBlocked) return;
      if (st.selectionContextActive) {
        // Only intercept while the selection bar is the sole overlay (no nested modal above it).
        if (dismissOverlayCount() > 1) return;
        const result = readerRef.current?.extendSelectionPage?.(direction) ?? "no-selection";
        if (result === "boundary") {
          showReaderNotice(
            uiText(direction === 1 ? "readerMisc.selection.chapterEnd" : "readerMisc.selection.chapterStart"),
          );
        } else if (result === "limit") {
          showReaderNotice(uiText("readerMisc.selection.tooLong"));
        }
        return;
      }
      if (hasDismissOverlay()) return;
      if (direction === 1) readerRef.current?.nextPage();
      else readerRef.current?.prevPage();
    });
  }, [runtime.supportsVolumeKeyTurn, showReaderNotice]);

  useEffect(() => {
    if (!runtime.supportsVolumeKeyTurn) return;
    const submit = () => {
      void volumeKeyGate.request({
        // A blocking overlay, the bookmark menu or the image viewer hands the
        // volume keys back to the system and cancels any native repeat.
        readerActive: view === "reader" && !volumeKeyInputBlocked,
        enabled: volumeKeyTurn,
        reverse: volumeKeyReverse,
        visible: document.visibilityState !== "hidden",
      }).catch((error) => {
        const message = uiText("notice.volumeKeys.failed", { error: String(error) });
        if (viewRef.current === "reader") showReaderNotice(message, "warn");
        else setShelfNotice({ kind: "warn", text: message });
      });
    };
    submit();
    const onVisibilityChange = () => submit();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      volumeKeyGate.cancel();
    };
  }, [view, volumeKeyInputBlocked, volumeKeyTurn, volumeKeyReverse, runtime.supportsVolumeKeyTurn, volumeKeyGate, showReaderNotice]);

  // ---- 桌面全局快捷键集中分发与键盘翻页（Zen UI Packet 3 键盘流） ----
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || isComposingKey(e) || hasDismissOverlay()) return;
      const st = latestShortcutStateRef.current;
      if (isEditableTarget(e.target)) return;
      if (e.key === "F11" || (e.key === "Escape" && st.isFullscreen)) {
        e.preventDefault();
        if (!e.repeat && !fullscreenBusy) void toggleFullscreen();
        return;
      }
      if (st.view !== "reader") return;
      if (isSelectAllShortcut(e)) {
        e.preventDefault();
        clearDocumentSelection(document);
        return;
      }

      // 1. Ctrl + F / Cmd + F：打开/切换正文搜索
      if ((e.ctrlKey || e.metaKey) && (e.key === "f" || e.key === "F")) {
        e.preventDefault();
        if (st.ready && !st.book?.fixedLayout) {
          if (st.searchOpen) closePanel("search");
          else openPanel("search");
        }
        return;
      }

      // 2. Ctrl + Shift + B：呼出/切换书签抽屉
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === "b" || e.key === "B")) {
        e.preventDefault();
        handleToggleBookmarks();
        return;
      }

      // 3. Ctrl + T：切换展开/关闭侧边栏（目录/书签/笔记）
      if ((e.ctrlKey || e.metaKey) && (e.key === "t" || e.key === "T")) {
        e.preventDefault();
        handleToggleSidebar();
        return;
      }

      // 4. Ctrl + B：书签按钮（双页弹出缩略书页，其他模式放 / 取）
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === "b" || e.key === "B")) {
        e.preventDefault();
        handleBookmarkButton();
        return;
      }

      // 4b. Ctrl + Z：撤销刚删除的书签；焦点在输入框时让给输入框
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === "z" || e.key === "Z")) {
        if (undoBookmarkRemoval()) {
          e.preventDefault();
          return;
        }
      }

      if (st.volumeKeyInputBlocked || overlayHoverRef.current || ownsPageKeys(e.target)) return;

      // 6. Alt + Left / Alt + Right：历史阅读位置后退 / 前进，若无跳转历史则切上一章/下一章
      if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        if (st.readerDisplayReady && !st.navigationPending) {
          if (st.readerHistory.back.length > 0) {
            handleHistoryBack();
          } else if (st.book) {
            // Same neighbour as page turns: skip linear="no" items such as a trailing nav.
            const prev = nextLinearIndex(st.book, st.spineIndex, -1);
            const href = prev >= 0 ? spineItemHref(st.book, prev) : undefined;
            if (href) handleTocNavigate(href);
          }
        }
        return;
      }
      if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault();
        if (st.readerDisplayReady && !st.navigationPending) {
          if (st.readerHistory.forward.length > 0) {
            handleHistoryForward();
          } else if (st.book) {
            const next = nextLinearIndex(st.book, st.spineIndex, 1);
            const href = next >= 0 ? spineItemHref(st.book, next) : undefined;
            if (href) handleTocNavigate(href);
          }
        }
        return;
      }

      // 7. [ 与 ] 键：快速跳转上一章 / 下一章
      if (e.key === "[" && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        if (st.readerDisplayReady && !st.navigationPending && st.book) {
          const prev = nextLinearIndex(st.book, st.spineIndex, -1);
          const href = prev >= 0 ? spineItemHref(st.book, prev) : undefined;
          if (href) handleTocNavigate(href);
        }
        return;
      }
      if (e.key === "]" && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        if (st.readerDisplayReady && !st.navigationPending && st.book) {
          const next = nextLinearIndex(st.book, st.spineIndex, 1);
          const href = next >= 0 ? spineItemHref(st.book, next) : undefined;
          if (href) handleTocNavigate(href);
        }
        return;
      }

      const keyDir = e.key === "ArrowRight" || e.key === "PageDown" || e.key === " " ? 1
        : e.key === "ArrowLeft" || e.key === "PageUp" ? -1 : 0;
      if (keyDir !== 0) {
        e.preventDefault();
        if (arrowKeyDirection(keyDir, e.key, st.pageProgression) === 1) readerRef.current?.nextPage();
        else readerRef.current?.prevPage();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    fullscreenBusy,
    handleHistoryBack,
    handleHistoryForward,
    handleBookmarkButton,
    undoBookmarkRemoval,
    handleToggleBookmarks,
    handleToggleSidebar,
    overlayHoverRef,
    readerRef,
    toggleFullscreen,
    openPanel,
    closePanel,
    handleTocNavigate,
  ]);
}
