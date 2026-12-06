import { safeLocalStorage } from "../../platform/safeLocalStorage";
import { activeShelfSpace, shelfSpaceStorage } from "../shelfSpaces";

/**
 * 「这本书不再提示」的设备本地记录。按书（contentHash，缺失时退回 bookKey）
 * 存储；走 shelfSpaceStorage，私密书架不写 localStorage。
 */
const DISMISS_PREFIX = "epub-reader:epub-warning-dismissed:";

export interface WarningStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function bookWarningStorageKey(identity: string): string {
  return `${DISMISS_PREFIX}${identity}`;
}

export function isBookWarningDismissed(
  storage: WarningStorage,
  identity: string | null | undefined,
): boolean {
  if (!identity) return false;
  return storage.getItem(bookWarningStorageKey(identity)) === "1";
}

export function dismissBookWarning(
  storage: WarningStorage,
  identity: string | null | undefined,
): void {
  if (!identity) return;
  storage.setItem(bookWarningStorageKey(identity), "1");
}

/** 生产存储：跟随当前书架空间的持久化策略。 */
export function bookWarningStorage(): WarningStorage {
  return activeShelfSpace().policy.persistsBrowserState ? safeLocalStorage : shelfSpaceStorage;
}
