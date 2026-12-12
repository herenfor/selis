import { useRef, useSyncExternalStore } from "react";
import type { AppliedTextInsets } from "../../render/pageLayout";
import type { ChapterState, SpreadAreaSnapshot } from "../../render/paginator";
import {
  initialScrubUi,
  reduceScrubUi,
  type ScrubToken,
  type ScrubUiEvent,
  type ScrubUiState,
} from "../../ui/readerProgressAxis";

/** Quiet window (ms) after active scroll/page-turn/scrub settles before persisting progress. */
export const PROGRESS_PERSIST_QUIET_MS = 600;

export interface ReadingProgressSnapshot {
  readonly chapterState: ChapterState;
  readonly scrubUiState: ScrubUiState;
  readonly progressPct: number;
  readonly activeHref: string | undefined;
  readonly activeHrefs: readonly string[];
  readonly chapterLabel: string;
  readonly isCurrentPageBookmarked: boolean;
}

export type ChapterShellState =
  | { readonly status: "loading" }
  | { readonly status: "measuring" }
  | { readonly status: "error"; readonly message: string }
  | {
      readonly status: "ready";
      readonly empty?: boolean;
      readonly mode?: "paginated" | "scroll";
      readonly effectiveColumns?: 1 | 2;
      readonly spreadArea?: Extract<ChapterState, { status: "ready" }>["spreadArea"];
      readonly textInsets?: AppliedTextInsets;
    };

export type ProgressFlushReason =
  | "quiet"
  | "chapter-switch"
  | "display-ready"
  | "leave-reader"
  | "tab-switch"
  | "visibility-hidden"
  | "pagehide"
  | "explicit";

export type LifecycleFlushReason = "visibility-hidden" | "pagehide";

export interface ReadingProgressStoreOptions {
  readonly quietPersistMs?: number;
  readonly onPersist?: (reason: ProgressFlushReason) => void;
}

export interface ProgressLifecycleFlushOptions {
  readonly onBeforeFlush?: (reason: LifecycleFlushReason) => void;
  readonly onAfterFlush?: (reason: LifecycleFlushReason) => void;
  readonly targetDocument?: Document;
  readonly targetWindow?: Window;
  readonly force?: boolean;
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  return a === b || (a.length === b.length && a.every((value, i) => value === b[i]));
}

function sameOptionalNumber(a: number | undefined, b: number | undefined): boolean {
  return a === b || (typeof a === "number" && typeof b === "number" && Number.isNaN(a) && Number.isNaN(b));
}

function sameSpreadArea(
  a: SpreadAreaSnapshot | undefined,
  b: SpreadAreaSnapshot | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    sameOptionalNumber(a.baseLeftPx, b.baseLeftPx) &&
    sameOptionalNumber(a.baseRightPx, b.baseRightPx) &&
    sameOptionalNumber(a.marginLeftPx, b.marginLeftPx) &&
    sameOptionalNumber(a.marginRightPx, b.marginRightPx) &&
    sameOptionalNumber(a.gapPx, b.gapPx)
  );
}

function sameTextInsets(
  a: AppliedTextInsets | undefined,
  b: AppliedTextInsets | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    sameOptionalNumber(a.top, b.top) &&
    sameOptionalNumber(a.right, b.right) &&
    sameOptionalNumber(a.bottom, b.bottom) &&
    sameOptionalNumber(a.left, b.left)
  );
}

function sameLeafRange(
  a: { first: number; last: number; total: number } | null | undefined,
  b: { first: number; last: number; total: number } | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.first === b.first && a.last === b.last && a.total === b.total;
}

function sameChapterState(a: ChapterState, b: ChapterState): boolean {
  if (a === b) return true;
  if (a.status !== b.status) return false;
  if (a.status === "loading" || a.status === "measuring") return true;
  if (a.status === "error") {
    return a.message === (b as Extract<ChapterState, { status: "error" }>).message;
  }
  const rb = b as Extract<ChapterState, { status: "ready" }>;
  return (
    a.pageCount === rb.pageCount &&
    a.currentPage === rb.currentPage &&
    a.empty === rb.empty &&
    a.mode === rb.mode &&
    sameOptionalNumber(a.scrollProgress, rb.scrollProgress) &&
    sameOptionalNumber(a.totalScrollProgress, rb.totalScrollProgress) &&
    a.atEnd === rb.atEnd &&
    a.transient === rb.transient &&
    a.effectiveColumns === rb.effectiveColumns &&
    sameLeafRange(a.leafRange, rb.leafRange) &&
    sameSpreadArea(a.spreadArea, rb.spreadArea) &&
    sameTextInsets(a.textInsets, rb.textInsets)
  );
}

/**
 * Projects low-frequency shell metadata from `ChapterState` for `<App />`,
 * stripping high-frequency page/scroll/transient fields.
 */
export function toChapterShellState(state: ChapterState): ChapterShellState {
  if (state.status === "loading") {
    return { status: "loading" };
  }
  if (state.status === "measuring") {
    return { status: "measuring" };
  }
  if (state.status === "error") {
    return { status: "error", message: state.message };
  }
  return {
    status: "ready",
    empty: state.empty,
    mode: state.mode,
    effectiveColumns: state.effectiveColumns,
    spreadArea: state.spreadArea,
    textInsets: state.textInsets,
  };
}

/**
 * Value-equality comparator for `ChapterShellState`, preventing fresh
 * `spreadArea`/`textInsets` objects emitted by `ChapterPaginator` from
 * causing spurious `<App />` re-renders.
 */
export function sameChapterShellState(a: ChapterShellState, b: ChapterShellState): boolean {
  if (a === b) return true;
  if (a.status !== b.status) return false;
  if (a.status === "loading" || a.status === "measuring") return true;
  if (a.status === "error") {
    return a.message === (b as Extract<ChapterShellState, { status: "error" }>).message;
  }
  const rb = b as Extract<ChapterShellState, { status: "ready" }>;
  return (
    a.empty === rb.empty &&
    a.mode === rb.mode &&
    a.effectiveColumns === rb.effectiveColumns &&
    sameSpreadArea(a.spreadArea, rb.spreadArea) &&
    sameTextInsets(a.textInsets, rb.textInsets)
  );
}

/**
 * Tier 1 external store holding high-frequency reading progress, chapter state,
 * scrub UI state, and debounced persistence scheduling outside React root state.
 */
export class ReadingProgressStore {
  private readonly quietPersistMs: number;
  private persistHandler: ((reason: ProgressFlushReason) => void) | null;
  private readonly listeners = new Set<() => void>();
  private persistTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private dirtyPersist = false;
  private snapshot: ReadingProgressSnapshot = {
    chapterState: { status: "loading" },
    scrubUiState: initialScrubUi(0),
    progressPct: 0,
    activeHref: undefined,
    activeHrefs: [],
    chapterLabel: "",
    isCurrentPageBookmarked: false,
  };

  constructor(options?: ReadingProgressStoreOptions) {
    const ms = options?.quietPersistMs;
    this.quietPersistMs =
      typeof ms === "number" && Number.isFinite(ms) && ms >= 0
        ? ms
        : PROGRESS_PERSIST_QUIET_MS;
    this.persistHandler = options?.onPersist ?? null;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getSnapshot = (): ReadingProgressSnapshot => this.snapshot;

  getChapterState(): ChapterState {
    return this.snapshot.chapterState;
  }

  getScrubUiState(): ScrubUiState {
    return this.snapshot.scrubUiState;
  }

  setPersistHandler(handler: ((reason: ProgressFlushReason) => void) | null): void {
    this.persistHandler = handler;
  }

  setChapterState(next: ChapterState): void {
    const prev = this.snapshot.chapterState;
    const enteringTransient = next.status === "ready" && next.transient === true;
    if (enteringTransient) {
      this.deferQuietPersist();
    }
    if (sameChapterState(prev, next)) return;

    this.snapshot = {
      ...this.snapshot,
      chapterState: next,
    };

    const leavingTransient =
      prev.status === "ready" &&
      prev.transient === true &&
      !enteringTransient;
    if (leavingTransient && this.dirtyPersist && !this.isPersistDeferred()) {
      this.armPersistTimer();
    }

    this.notify();
  }

  dispatchScrub(event: ScrubUiEvent): ScrubUiState {
    const prev = this.snapshot.scrubUiState;
    const next = reduceScrubUi(prev, event);
    if (next !== prev) {
      this.snapshot = {
        ...this.snapshot,
        scrubUiState: next,
      };
    }

    if (event.type === "reset") {
      this.cancelPendingPersist();
    } else if (next.preview !== null || next.pending !== null) {
      this.deferQuietPersist();
    } else if (
      (prev.preview !== null || prev.pending !== null) &&
      this.dirtyPersist &&
      !this.isTransientMotion()
    ) {
      this.armPersistTimer();
    }

    if (next !== prev) {
      this.notify();
    }
    return next;
  }

  acceptsScrubResult(token: ScrubToken): boolean {
    const state = this.snapshot.scrubUiState;
    return (
      state.session === token.session &&
      state.pending?.session === token.session &&
      state.pending.request === token.request
    );
  }

  patchDerived(
    patch: Partial<
      Pick<
        ReadingProgressSnapshot,
        "progressPct" | "activeHref" | "activeHrefs" | "chapterLabel" | "isCurrentPageBookmarked"
      >
    >,
  ): void {
    const prev = this.snapshot;
    const nextProgressPct =
      patch.progressPct !== undefined ? patch.progressPct : prev.progressPct;
    const nextActiveHref =
      "activeHref" in patch ? patch.activeHref : prev.activeHref;
    const nextActiveHrefs = patch.activeHrefs && !sameStringArray(prev.activeHrefs, patch.activeHrefs)
      ? patch.activeHrefs : prev.activeHrefs;
    const nextChapterLabel =
      patch.chapterLabel !== undefined ? patch.chapterLabel : prev.chapterLabel;
    const nextBookmarked =
      patch.isCurrentPageBookmarked !== undefined
        ? patch.isCurrentPageBookmarked
        : prev.isCurrentPageBookmarked;

    if (
      Object.is(prev.progressPct, nextProgressPct) &&
      Object.is(prev.activeHref, nextActiveHref) &&
      prev.activeHrefs === nextActiveHrefs &&
      Object.is(prev.chapterLabel, nextChapterLabel) &&
      Object.is(prev.isCurrentPageBookmarked, nextBookmarked)
    ) {
      return;
    }

    this.snapshot = {
      ...prev,
      progressPct: nextProgressPct,
      activeHref: nextActiveHref,
      activeHrefs: nextActiveHrefs,
      chapterLabel: nextChapterLabel,
      isCurrentPageBookmarked: nextBookmarked,
    };
    this.notify();
  }

  scheduleQuietPersist(): void {
    this.dirtyPersist = true;
    this.clearPersistTimer();
    if (this.isPersistDeferred()) return;
    this.armPersistTimer();
  }

  deferQuietPersist(): void {
    this.clearPersistTimer();
  }

  hasPendingPersist(): boolean {
    return this.dirtyPersist || this.persistTimer !== null;
  }

  flushPersistNow(
    reason: ProgressFlushReason,
    options?: { readonly force?: boolean },
  ): void {
    this.clearPersistTimer();
    if (!this.dirtyPersist && !options?.force) return;
    // Clear dirty flag before invoking handler so re-entrant schedules survive.
    this.dirtyPersist = false;
    this.persistHandler?.(reason);
  }

  cancelPendingPersist(): void {
    this.clearPersistTimer();
    this.dirtyPersist = false;
  }

  resetSession(
    session: number,
    initial?: {
      readonly progressPct?: number;
      readonly chapterLabel?: string;
      readonly activeHref?: string;
      readonly activeHrefs?: readonly string[];
    },
  ): void {
    this.cancelPendingPersist();
    this.snapshot = {
      chapterState: { status: "loading" },
      scrubUiState: initialScrubUi(session),
      progressPct: initial?.progressPct ?? 0,
      activeHref: initial?.activeHref,
      activeHrefs: initial?.activeHrefs ?? (initial?.activeHref ? [initial.activeHref] : []),
      chapterLabel: initial?.chapterLabel ?? "",
      isCurrentPageBookmarked: false,
    };
    this.notify();
  }

  private isTransientMotion(): boolean {
    const chapter = this.snapshot.chapterState;
    return chapter.status === "ready" && chapter.transient === true;
  }

  private isScrubActive(): boolean {
    const scrub = this.snapshot.scrubUiState;
    return scrub.preview !== null || scrub.pending !== null;
  }

  private isPersistDeferred(): boolean {
    return this.isTransientMotion() || this.isScrubActive();
  }

  private clearPersistTimer(): void {
    if (this.persistTimer !== null) {
      globalThis.clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
  }

  private armPersistTimer(): void {
    this.clearPersistTimer();
    this.persistTimer = globalThis.setTimeout(() => {
      this.persistTimer = null;
      if (!this.dirtyPersist || this.isPersistDeferred()) return;
      this.dirtyPersist = false;
      this.persistHandler?.("quiet");
    }, this.quietPersistMs);
  }

  private notify(): void {
    if (this.listeners.size === 0) return;
    for (const listener of Array.from(this.listeners)) {
      if (this.listeners.has(listener)) {
        listener();
      }
    }
  }
}

/** Compares primitives with `Object.is` and plain objects/arrays shallowly by own enumerable keys. */
export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!Object.is(a[i], b[i])) return false;
    }
    return true;
  }
  const protoA = Object.getPrototypeOf(a);
  const protoB = Object.getPrototypeOf(b);
  if (
    (protoA !== Object.prototype && protoA !== null) ||
    (protoB !== Object.prototype && protoB !== null)
  ) {
    return false;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  const recordA = a as Record<string, unknown>;
  const recordB = b as Record<string, unknown>;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(recordB, key)) return false;
    if (!Object.is(recordA[key], recordB[key])) return false;
  }
  return true;
}

const NOOP_SUBSCRIBE = (): (() => void) => () => {};

/**
 * Subscribes a leaf component to a memoized slice of `ReadingProgressStore`.
 * Calls `useSyncExternalStore` unconditionally so `store` may be null/undefined.
 */
export function useReadingProgressSelector<T>(
  store: ReadingProgressStore | null | undefined,
  selector: (snapshot: ReadingProgressSnapshot) => T,
  fallback: T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  const cacheRef = useRef<{ value: T } | null>(null);

  const getSelection = (): T => {
    const next = store ? selector(store.getSnapshot()) : fallback;
    const cached = cacheRef.current;
    if (cached && isEqual(cached.value, next)) {
      return cached.value;
    }
    cacheRef.current = { value: next };
    return next;
  };

  return useSyncExternalStore(
    store ? store.subscribe : NOOP_SUBSCRIBE,
    getSelection,
    getSelection,
  );
}

/** Flushes pending reading progress synchronously on lifecycle backgrounding/unload events. */
export function flushOnLifecycleEvent(
  store: ReadingProgressStore,
  reason: LifecycleFlushReason,
  options?: Pick<ProgressLifecycleFlushOptions, "onBeforeFlush" | "onAfterFlush" | "force">,
): void {
  options?.onBeforeFlush?.(reason);
  store.flushPersistNow(reason, options?.force ? { force: true } : undefined);
  options?.onAfterFlush?.(reason);
}

/** Binds `visibilitychange (hidden)` and `pagehide` listeners to flush pending progress synchronously. */
export function bindProgressLifecycleFlush(
  store: ReadingProgressStore,
  options?: ProgressLifecycleFlushOptions,
): () => void {
  const doc = options?.targetDocument ?? (typeof document !== "undefined" ? document : undefined);
  const win =
    options?.targetWindow ??
    (options?.targetDocument
      ? options.targetDocument.defaultView ?? undefined
      : typeof window !== "undefined"
        ? window
        : undefined);

  const onVisibilityChange = (): void => {
    if (doc?.visibilityState === "hidden") {
      flushOnLifecycleEvent(store, "visibility-hidden", options);
    }
  };
  const onPageHide = (): void => {
    flushOnLifecycleEvent(store, "pagehide", options);
  };

  doc?.addEventListener("visibilitychange", onVisibilityChange);
  win?.addEventListener("pagehide", onPageHide);
  return () => {
    doc?.removeEventListener("visibilitychange", onVisibilityChange);
    win?.removeEventListener("pagehide", onPageHide);
  };
}
