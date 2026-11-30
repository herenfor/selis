import type { ReaderForeground } from "../readerForeground";

/** 自动弹窗的输入；纯函数便于测试时机，不涉及 React。 */
export interface BookWarningTrigger {
  view: "shelf" | "reader";
  ready: boolean;
  displayedOnce: boolean;
  openingVisible: boolean;
  shelfBusy: boolean;
  shelfReturning: boolean;
  foregroundKind: ReaderForeground["kind"];
  bookKey: string;
  hasMajor: boolean;
  dismissed: boolean;
  /** 本次开书已经弹过。 */
  shown: boolean;
}

export type BookWarningDecision = "wait" | "skip-busy" | "open";

/**
 * 开书结构弹窗时机：
 * - wait：还没到首屏/过渡没结束/没有 major/已勾不再提示/已弹过；
 * - skip-busy：已经稳定但用户正开着 Aa、搜索、笔记等，本次不再自动弹；
 * - open：等两帧后弹。
 */
export function shouldAutoOpenBookWarning(trigger: BookWarningTrigger): BookWarningDecision {
  if (trigger.view !== "reader" || !trigger.ready || !trigger.displayedOnce || trigger.openingVisible) {
    return "wait";
  }
  if (trigger.shelfBusy || trigger.shelfReturning) return "wait";
  if (!trigger.bookKey || !trigger.hasMajor || trigger.dismissed || trigger.shown) return "wait";
  if (trigger.foregroundKind !== "none") return "skip-busy";
  return "open";
}
