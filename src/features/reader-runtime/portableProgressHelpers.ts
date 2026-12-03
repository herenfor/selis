import { spineIndexForEntryKey } from "../../core/book";
import type { Book } from "../../core/types";
import type { Stamp, Version } from "../../core/portableState/portable-register-core";
import { projectProgressVersion } from "../../core/portableState/projection";
import type { Locator, ProgressValue } from "../../core/portableState/portable-state-types";
import type { ResourceIssue } from "../../render/resources";
import { sanitizePersistedTextAnchor } from "../../render/textAnchor";
import type { MediaReadingAnchor } from "../../render/paginator";
import type { BookOpenFailure } from "../../ui/bookOpenFailure";
import type { PanelWarmBatch } from "../../ui/panelPaintWarmup";
import { hasOwnField } from "../../ui/useBookmarksAndNotes";
import {
  readingAnchorFromShelfEntry,
  type ShelfEntry,
  type ShelfProgressPatch,
} from "../../ui/shelf";
import { sameCheckpointValue } from "../../ui/checkpointProgressRepair";
import { progressValueFromPatch } from "../../ui/portableState/shelfStoreAdapter";
import type { ReaderNavigationPosition } from "../../ui/readerNavigationHistory";
import type { SavedProgress } from "../../ui/storage";
import type { ProgressSourceCandidate } from "../../ui/cloudSync/ProgressSourceChoices";

export function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export type AppPhase =
  | { phase: "idle" }
  | { phase: "loading"; fileName: string; title?: string; creator?: string }
  | { phase: "error"; message: string; failure?: BookOpenFailure }
  | { phase: "ready" };

export type ReaderHistoryPosition = ReaderNavigationPosition;

export type PersistedReaderAnchor = {
  index: number;
  ratio: number;
  anchorTextOffset: number | null;
  anchorTextSnippet: string | null;
  /** B-155：纯图片页的可选媒体身份/比例；旧记录可读，缺省即低精度。 */
  mediaAnchor?: MediaReadingAnchor | null;
};

export function sanitizeMediaAnchor(value: unknown): MediaReadingAnchor | null {
  if (!value || typeof value !== "object") return null;
  const media = value as Partial<MediaReadingAnchor>;
  if (
    !Number.isSafeInteger(media.index) ||
    (media.index as number) < 0 ||
    typeof media.tag !== "string" ||
    media.tag.length === 0 ||
    typeof media.signature !== "string" ||
    media.signature.length === 0 ||
    typeof media.ratio !== "number" ||
    !Number.isFinite(media.ratio) ||
    media.ratio < 0 ||
    media.ratio > 1
  ) {
    return null;
  }
  return {
    index: media.index as number,
    tag: media.tag,
    signature: media.signature,
    ratio: media.ratio,
  };
}

export function toPersistedReaderAnchor(value: {
  index?: number | null;
  ratio?: number | null;
  anchorTextOffset?: number | null;
  anchorTextSnippet?: string | null;
  mediaAnchor?: MediaReadingAnchor | null;
} | null | undefined): PersistedReaderAnchor | null {
  if (!value) return null;
  const text = sanitizePersistedTextAnchor({
    textOffset: value.anchorTextOffset,
    textSnippet: value.anchorTextSnippet,
  });
  const mediaAnchor = sanitizeMediaAnchor(value.mediaAnchor);
  const legacy =
    typeof value.index === "number" &&
    Number.isSafeInteger(value.index) &&
    value.index >= 0 &&
    typeof value.ratio === "number" &&
    Number.isFinite(value.ratio) &&
    value.ratio >= 0 &&
    value.ratio <= 1;
  if (!legacy && text.textOffset === null && !mediaAnchor) return null;
  return {
    index: legacy ? value.index! : -1,
    ratio: legacy ? value.ratio! : (mediaAnchor?.ratio ?? 0),
    anchorTextOffset: text.textOffset,
    anchorTextSnippet: text.textSnippet,
    mediaAnchor,
  };
}

export type PortableProgressChoiceCandidate = ProgressSourceCandidate & {
  readonly stamp: Stamp;
  readonly version: Version<ProgressValue>;
};

export function portableProgressVersions(entry: ShelfEntry): readonly Version<ProgressValue>[] {
  return (entry as unknown as { readonly portableProgressVersions?: readonly Version<ProgressValue>[] })
    .portableProgressVersions ?? [];
}

export function portableLocatorOf(entry: ShelfEntry): Locator | null {
  return (entry as unknown as { readonly portableLocator?: Locator | null }).portableLocator ?? null;
}

export function mergeProgressProjection(entry: ShelfEntry, written: ShelfEntry): ShelfEntry {
  const source = written as unknown as {
    readonly chapterPath?: string | null;
    readonly portableLocator?: Locator | null;
    readonly portableProgressVersions?: readonly Version<ProgressValue>[];
    readonly portableProgressConflict?: boolean;
  };
  return {
    ...entry,
    lastReadAtMs: written.lastReadAtMs,
    spineIndex: written.spineIndex,
    page: written.page,
    progressPct: written.progressPct,
    anchorIndex: written.anchorIndex,
    anchorRatio: written.anchorRatio,
    anchorTextOffset: written.anchorTextOffset,
    anchorTextSnippet: written.anchorTextSnippet,
    mediaAnchor: written.mediaAnchor,
    ...(hasOwnField(source, "portableProgressVersions")
      ? {
          chapterPath: source.chapterPath ?? null,
          portableLocator: source.portableLocator ?? null,
          portableProgressVersions: source.portableProgressVersions ?? [],
          portableProgressConflict: source.portableProgressConflict ?? false,
        }
      : {}),
  } as ShelfEntry;
}

export function sameCheckpointPatchValue(
  patch: ShelfProgressPatch,
  version: Version<ProgressValue>,
): boolean {
  return sameCheckpointValue(progressValueFromPatch(patch), version.value);
}

export function legacySavedProgress(entry: ShelfEntry): SavedProgress {
  return {
    spineIndex: Number.isSafeInteger(entry.spineIndex) ? entry.spineIndex : 0,
    page: Number.isSafeInteger(entry.page) ? entry.page : 0,
    anchor: readingAnchorFromShelfEntry(entry),
  };
}

export function savedProgressFromPortableLocator(
  book: Book,
  locator: Locator,
  fallback: SavedProgress,
): SavedProgress {
  if (locator.locatorVersion !== 1) return fallback;
  const targetIndex = spineIndexForEntryKey(book, locator.chapterPath);
  if (targetIndex < 0) {
    throw new Error("保存的阅读位置对应章节已失效，未按默认章节打开");
  }
  const target = locator.target;
  if (target.kind === "chapter-start") {
    return { spineIndex: targetIndex, page: 0, anchor: null };
  }
  if (target.kind === "text") {
    const anchor = toPersistedReaderAnchor({
      index: -1,
      ratio: 0,
      anchorTextOffset: target.offset,
      anchorTextSnippet: target.snippet,
    });
    if (!anchor) throw new Error("保存的文本锚点无效，未按默认位置打开");
    return { spineIndex: targetIndex, page: 0, anchor };
  }
  const anchor = toPersistedReaderAnchor({
    index: -1,
    ratio: target.ratio,
    mediaAnchor: {
      index: target.indexHint,
      tag: target.tag,
      signature: target.signature,
      ratio: target.ratio,
    },
  });
  if (!anchor) throw new Error("保存的媒体锚点无效，未按默认位置打开");
  return { spineIndex: targetIndex, page: 0, anchor };
}

export function savedProgressFromShelfEntry(book: Book, entry: ShelfEntry): SavedProgress {
  const locator = portableLocatorOf(entry);
  const fallback = legacySavedProgress(entry);
  return locator ? savedProgressFromPortableLocator(book, locator, fallback) : fallback;
}

export function savedProgressFromVersion(book: Book, version: Version<ProgressValue>): SavedProgress {
  const projection = projectProgressVersion(version);
  const fallback: SavedProgress = {
    spineIndex: projection.spineIndex,
    page: projection.page,
    anchor: toPersistedReaderAnchor({
      index: projection.anchorIndex,
      ratio: projection.anchorRatio,
      anchorTextOffset: projection.anchorTextOffset,
      anchorTextSnippet: projection.anchorTextSnippet,
      mediaAnchor: projection.mediaAnchor,
    }),
  };
  const value = version.value;
  if (!value) return fallback;
  return savedProgressFromPortableLocator(book, value.locator, fallback);
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function firstLinear(b: Book): number {
  const i = b.spine.findIndex((s) => s.linear);
  return i >= 0 ? i : 0;
}

export function bookKeyOf(b: Book, name: string, size: number): string {
  const id = b.metadata.identifier || `${name}:${size}`;
  return `${id}::${b.metadata.modified ?? ""}`;
}

// One panel per batch keeps each GPU burst short. The most used panels warm
// first, and every batch runs inside idle windows via InteractionIdleGate.
export const PANEL_WARM_PRIORITY_BATCHES: readonly PanelWarmBatch[] = [["aa"], ["aa-detailed"], ["toc"]];
export const PANEL_WARM_IDLE_BATCHES: readonly PanelWarmBatch[] = [["search"], ["reading"], ["display"], ["fonts"], ["bookmark-pages"]];
export const noopBookmarkPages = (): void => {};
/** Q5：翻页落定后这段时间内仍算“阅读在忙”，后台准备工作不开始。 */
export const READER_SETTLE_QUIET_MS = 500;
/** 书签跳转落定后，角落点击再等跳转光晕（1.25 秒）播完。 */
export const BOOKMARK_JUMP_GUARD_AFTER_LANDING_MS = 1300;
/** 跳转迟迟不落定（失败、被别的导航取代）时，保护最多持续这么久。 */
export const BOOKMARK_JUMP_GUARD_MAX_MS = 8000;
export const PANEL_WARM_TAB_BATCHES: readonly PanelWarmBatch[] = [["reader-tabs"]];
export const PANEL_WARM_IDLE_BATCHES_MOBILE: readonly PanelWarmBatch[] = [["more"], ...PANEL_WARM_IDLE_BATCHES];
export const EMPTY_RESOURCE_ISSUES: readonly ResourceIssue[] = [];
export const getNoResourceIssues = () => EMPTY_RESOURCE_ISSUES;
export const subscribeNoResourceIssues = () => () => {};
