/**
 * 书架续读控制台组件（P1-05）。
 *
 * 彻底移除 `stage.style.height` 逐帧布局过渡与 `void stage.offsetHeight` 强制同步回流：
 * 折叠/展开时一次性提交真实布局，通过纯合成 WAAPI FLIP `translate3d` 让下方书架网格顺滑滑入新槽位，
 * 同时以纯 `opacity` 交叉淡入淡出展开/收起层，零逐帧 `ResizeObserver` 抖动。
 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import type { ShelfEntry } from "../../ui/shelf";
import type { ThumbnailProvider } from "../../ui/thumbnail";
import { uiMotionReduced } from "../../ui/motionPreference";
import { isShelfProgressPending, shelfProgressLabel, shelfReadingStatus } from "../../ui/shelfProgressDisplay";
import { readCachedLinearMask } from "../../ui/chapterCountCache";
import { readShelfPlaceLabel } from "../../ui/shelfPlaceCache";
import { linearChapterNumber } from "../../core/book";
import { ArrowRightIcon, BookOpenIcon, ChevronDownIcon, ChevronUpIcon } from "../../ui/shelfView/icons";
import { useShelfSubmenuBack, type ShelfSubmenuBackProps } from "../../ui/shelfView/submenuBack";
import { Cover, formatRelativeTime } from "./shelfCards";
import { SHELF_FLIP_DURATION_MS, SHELF_FLIP_EASING } from "./shelfFlipController";

export interface ShelfResumeStageProps extends ShelfSubmenuBackProps {
  entries: ShelfEntry[];
  provider: ThumbnailProvider;
  busy?: boolean;
  compact?: boolean;
  onOpen(id: string): void;
}

export const ShelfResumeStage = memo(function ShelfResumeStage({
  entries,
  provider,
  busy,
  compact,
  onOpen,
  registerSubmenuBackHandler,
  onSubmenuBackActiveChange,
}: ShelfResumeStageProps) {
  const { t } = useUiText();
  const readingBooks = useMemo(() => {
    return entries
      .filter((e) => shelfReadingStatus(e) === "reading" && e.lastReadAtMs > 0)
      .sort((a, b) => b.lastReadAtMs - a.lastReadAtMs)
      .slice(0, 10);
  }, [entries]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreDropdownRef = useRef<HTMLDivElement>(null);

  useShelfSubmenuBack(moreOpen, () => setMoreOpen(false), {
    registerSubmenuBackHandler,
    onSubmenuBackActiveChange,
  });

  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!moreDropdownRef.current?.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMoreOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [moreOpen]);

  const [collapsed, setCollapsed] = useState(() => {
    try {
      const stored = localStorage.getItem("epub_shelf_resume_collapsed");
      if (stored !== null) {
        return stored === "true";
      }
      return !!compact;
    } catch {
      return !!compact;
    }
  });

  const stageRef = useRef<HTMLDivElement>(null);
  const heightBeforeToggleRef = useRef<number | null>(null);
  const runningAnimsRef = useRef<Animation[]>([]);

  const toggleCollapse = useCallback(() => {
    const stage = stageRef.current;
    if (stage) {
      heightBeforeToggleRef.current = stage.getBoundingClientRect().height;
    }
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("epub_shelf_resume_collapsed", String(next));
      } catch { /* noop */ }
      return next;
    });
  }, []);

  // P1-05: 禁止动画化 `height` 推挤整页网格。布局一次到位后，仅对下方紧邻容器播放单次纯合成 FLIP translate3d。
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const from = heightBeforeToggleRef.current;
    heightBeforeToggleRef.current = null;
    if (!stage || from === null || uiMotionReduced()) return;

    const to = stage.getBoundingClientRect().height;
    const dy = from - to;
    if (Math.abs(dy) < 1) return;

    for (const anim of runningAnimsRef.current) {
      try { anim.cancel(); } catch { /* noop */ }
    }
    runningAnimsRef.current = [];

    const sibling = stage.nextElementSibling as HTMLElement | null;
    if (sibling && typeof sibling.animate === "function") {
      runningAnimsRef.current.push(
        sibling.animate(
          [
            { transform: `translate3d(0, ${dy.toFixed(2)}px, 0)` },
            { transform: "translate3d(0, 0, 0)" },
          ],
          { duration: SHELF_FLIP_DURATION_MS, easing: SHELF_FLIP_EASING },
        ),
      );
    }
    return () => {
      for (const anim of runningAnimsRef.current) {
        try { anim.cancel(); } catch { /* noop */ }
      }
      runningAnimsRef.current = [];
    };
  }, [collapsed]);

  const activeBook = useMemo(() => {
    if (readingBooks.length === 0) return null;
    if (selectedId) {
      const found = readingBooks.find((b) => b.id === selectedId);
      if (found) return found;
    }
    return readingBooks[0];
  }, [readingBooks, selectedId]);
  const activeKey = activeBook ? activeBook.contentHash ?? activeBook.id : null;
  const linearMask = useMemo(() => readCachedLinearMask(activeKey), [activeKey]);

  useEffect(() => {
    if (!activeBook) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || target?.isContentEditable) {
        return;
      }
      if ((e.key === "Enter" || e.key === " ") && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        if (!target || target === document.body || target.classList.contains("shelf-view")) {
          e.preventDefault();
          onOpen(activeBook.id);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeBook, onOpen]);

  if (!activeBook) return null;

  const barScale = isShelfProgressPending(activeBook)
    ? 0
    : Math.max(0.02, Math.min(1, (activeBook.progressPct ?? 0) / 100));
  const spineIndex = activeBook.spineIndex ?? 0;
  const chapterNumber = (linearMask ? linearChapterNumber(linearMask, spineIndex) : null) ?? spineIndex + 1;
  const placeName = readShelfPlaceLabel(activeKey, spineIndex);
  const chapterLabel = placeName
    ? t("shelf.resume.place", { chapter: placeName, progress: shelfProgressLabel(activeBook) })
    : t("shelf.resume.chapter", { n: chapterNumber, progress: shelfProgressLabel(activeBook) });

  return (
    <div ref={stageRef} className={`shelf-resume-stage${collapsed ? " is-collapsed" : " is-expanded"}`}>
      <div className="shelf-resume-pane shelf-resume-pane-compact" aria-hidden={!collapsed}>
        <div className="shelf-resume-collapsed">
          <button
            className="shelf-resume-compact-open"
            type="button"
            tabIndex={collapsed ? 0 : -1}
            onClick={() => onOpen(activeBook.id)}
            title={t("shelf.resume.open", { title: activeBook.title })}
          >
            <span className="shelf-resume-mini-cover" aria-hidden="true">
              <Cover entry={activeBook} provider={provider} />
            </span>
            <span className="shelf-resume-compact-text">
              <span className="shelf-resume-compact-title">{activeBook.title}</span>
              <span className="shelf-resume-compact-meta">
                <span>{chapterLabel}</span>
                <span className="shelf-resume-mini-track" aria-hidden="true">
                  <span style={{ transform: `scaleX(${barScale})` }} />
                </span>
              </span>
            </span>
          </button>
          <div className="shelf-resume-collapsed-right">
            <button
              className="shelf-resume-continue"
              type="button"
              tabIndex={collapsed ? 0 : -1}
              onClick={() => onOpen(activeBook.id)}
              disabled={busy}
            >
              <span>{t("shelf.resume.continue")}</span>
              <ArrowRightIcon />
            </button>
            <button
              className="shelf-resume-toggle-btn"
              type="button"
              tabIndex={collapsed ? 0 : -1}
              onClick={toggleCollapse}
              title={t("shelf.resume.expand.tip")}
              aria-label={t("shelf.resume.expand")}
              aria-expanded={false}
            >
              <ChevronDownIcon />
            </button>
          </div>
        </div>
      </div>

      <div className="shelf-resume-pane shelf-resume-pane-full" aria-hidden={collapsed}>
        <div className="shelf-resume-expanded">
          <div className="shelf-resume-main">
            <button
              className="shelf-resume-cover-box"
              type="button"
              tabIndex={collapsed ? -1 : 0}
              onClick={() => onOpen(activeBook.id)}
              title={t("shelf.resume.open", { title: activeBook.title })}
            >
              <Cover entry={activeBook} provider={provider} />
            </button>
            <div className="shelf-resume-info">
              <div className="shelf-resume-meta-row">
                <span className="shelf-resume-tag">
                  <BookOpenIcon />
                  <span>{t("shelf.resume.reading")}</span>
                </span>
                <span className="shelf-resume-time">
                  {formatRelativeTime(activeBook.lastReadAtMs)}
                </span>
              </div>
              <button
                className="shelf-resume-title"
                type="button"
                tabIndex={collapsed ? -1 : 0}
                onClick={() => onOpen(activeBook.id)}
                title={activeBook.title}
              >
                {activeBook.title}
              </button>
              <div className="shelf-resume-author">{activeBook.creator || t("shelf.unknownAuthor")}</div>
              <div className="shelf-resume-anchor-row">
                <div className="shelf-resume-anchor-text">{t("shelf.resume.lastAt", { place: chapterLabel })}</div>
                <div className="shelf-resume-progress-track">
                  <div className="shelf-resume-progress-bar" style={{ transform: `scaleX(${barScale})` }} />
                </div>
              </div>
            </div>
          </div>
          <div className="shelf-resume-actions">
            {readingBooks.length > 1 && (
              <div className="shelf-more-reading-dropdown" ref={moreDropdownRef}>
                <button
                  className="shelf-more-reading-btn"
                  type="button"
                  tabIndex={collapsed ? -1 : 0}
                  onClick={() => setMoreOpen(!moreOpen)}
                  aria-expanded={moreOpen}
                  title={t("shelf.resume.more.tip")}
                >
                  <span>{t("shelf.resume.more", { count: readingBooks.length })}</span>
                  <ChevronDownIcon />
                </button>
                {moreOpen && (
                  <div className="shelf-more-reading-popover">
                    {readingBooks.map((b) => (
                      <div
                        key={b.id}
                        className={`shelf-more-reading-item${b.id === activeBook.id ? " active" : ""}`}
                        onClick={() => {
                          setSelectedId(b.id);
                          setMoreOpen(false);
                        }}
                      >
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="shelf-more-reading-item-title">{b.title}</div>
                          <div className="shelf-more-reading-item-meta">
                            {shelfProgressLabel(b)} · {formatRelativeTime(b.lastReadAtMs)}
                          </div>
                        </div>
                        <button
                          className="shelf-more-reading-open"
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpen(b.id);
                            setMoreOpen(false);
                          }}
                        >
                          {t("shelf.resume.openBook")}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            <button
              className="shelf-btn-resume"
              type="button"
              tabIndex={collapsed ? -1 : 0}
              onClick={() => onOpen(activeBook.id)}
              disabled={busy}
              title={t("shelf.resume.continueReading.tip")}
            >
              <span>{t("shelf.resume.continueReading")}</span>
              <ArrowRightIcon />
              {!compact && <span className="shelf-resume-key-hint">Enter</span>}
            </button>
            <button
              className="shelf-resume-toggle-btn"
              type="button"
              tabIndex={collapsed ? -1 : 0}
              onClick={toggleCollapse}
              title={t("shelf.resume.collapse.tip")}
              aria-label={t("shelf.resume.collapse")}
              aria-expanded={true}
            >
              <ChevronUpIcon />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});
