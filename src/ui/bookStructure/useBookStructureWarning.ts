import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BookStructureReport } from "../../core/epubValidation";
import { structureIssueCount } from "../../core/epubValidation";
import type { Book } from "../../core/types";
import type { ReaderForeground } from "../readerForeground";
import {
  bookWarningStorage,
  dismissBookWarning,
  isBookWarningDismissed,
} from "./bookStructureStore";
import { shouldAutoOpenBookWarning } from "./bookStructureTrigger";

export interface BookStructureWarningOptions {
  book: Book | null;
  /** 本次开书的稳定键；同一本书重开时会先经历 displayedOnce=false。 */
  bookKey: string;
  /** 按书持久化身份：contentHash，缺失时调用方退回 bookKey。 */
  identity: string | null;
  view: "shelf" | "reader";
  ready: boolean;
  displayedOnce: boolean;
  /** 开书遮罩/面板预热/标签切换是否仍在进行。 */
  openingVisible: boolean;
  /** 首次进度恢复是否已结算。 */
  restoreSettled: boolean;
  shelfBusy: boolean;
  shelfReturning: boolean;
  foregroundKind: ReaderForeground["kind"];
  /** 打开弹窗（App 用 foreground modal 实现）。 */
  open(report: BookStructureReport): void;
  /** 关闭当前 foreground（弹窗）。 */
  closeForeground(): void;
}

export interface BookStructureWarning {
  /** 顶部提示条数据；null = 不显示。 */
  banner: BookStructureReport | null;
  /** 弹窗「这本书不再提示」勾选状态。 */
  dontAsk: boolean;
  setDontAsk(value: boolean): void;
  /** 弹窗关闭：按勾选写持久化并关闭 foreground。 */
  close(): void;
  /** 关闭本次提示条。 */
  dismissBanner(): void;
  /** 从提示条打开详情弹窗。 */
  openDetails(): void;
}

/**
 * 非标准 EPUB 提示的时机与「不再提示」状态。
 *
 * 时机：首页真正显示（displayedOnce）、开书过渡结束（!openingVisible）、
 * 不在保存/返回过渡、且没有其他浮层时，等两帧再弹。只对 major 问题弹窗；
 * 轻微问题只给提示条。每个 session 只自动弹一次；用户已经打开 Aa/搜索等
 * 面板时直接放弃本次弹窗（提示条仍在），避免关掉面板后突然冒出弹窗。
 */
export function useBookStructureWarning(options: BookStructureWarningOptions): BookStructureWarning {
  const {
    book, bookKey, identity, view, ready, displayedOnce, openingVisible, restoreSettled,
    shelfBusy, shelfReturning, foregroundKind, open, closeForeground,
  } = options;
  const report = book?.structure ?? null;
  const [dismissed, setDismissed] = useState(() => isBookWarningDismissed(bookWarningStorage, identity));
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [dontAsk, setDontAsk] = useState(false);
  const shownRef = useRef<string | null>(null);

  // 换书/重开：重置本次提示状态，并重新读取该书的持久化选择。
  useEffect(() => {
    shownRef.current = null;
    setDontAsk(false);
    setBannerDismissed(false);
    setDismissed(isBookWarningDismissed(bookWarningStorage, identity));
  }, [bookKey, identity]);

  // 同一本书重开时 displayedOnce 会先回到 false；下一次首屏显示允许再弹。
  useEffect(() => {
    if (!displayedOnce) shownRef.current = null;
  }, [displayedOnce]);

  useEffect(() => {
    const decision = shouldAutoOpenBookWarning({
      view,
      ready,
      displayedOnce,
      openingVisible,
      restoreSettled,
      shelfBusy,
      shelfReturning,
      foregroundKind,
      bookKey,
      hasMajor: Boolean(report && report.major.length > 0),
      dismissed,
      shown: shownRef.current === bookKey,
    });
    if (decision === "wait") return;
    if (decision === "skip-busy") {
      // 用户已经在看 Aa/搜索/笔记：本次开书不再自动弹，提示条仍可打开详情。
      shownRef.current = bookKey;
      return;
    }
    shownRef.current = bookKey;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        if (report) open(report);
      });
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [
    view, ready, displayedOnce, openingVisible, restoreSettled, shelfBusy, shelfReturning,
    foregroundKind, bookKey, report, dismissed, open,
  ]);

  const close = useCallback(() => {
    if (dontAsk) {
      dismissBookWarning(bookWarningStorage, identity);
      setDismissed(true);
    }
    setDontAsk(false);
    closeForeground();
  }, [dontAsk, identity, closeForeground]);

  const dismissBanner = useCallback(() => setBannerDismissed(true), []);

  const openDetails = useCallback(() => {
    if (report) open(report);
  }, [open, report]);

  const banner = report && !dismissed && !bannerDismissed && structureIssueCount(report) > 0
    ? report
    : null;

  return useMemo(
    () => ({ banner, dontAsk, setDontAsk, close, dismissBanner, openDetails }),
    [banner, close, dismissBanner, dontAsk, openDetails],
  );
}
