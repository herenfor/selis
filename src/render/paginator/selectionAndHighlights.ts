import { applyBrowserContextMenuPolicy } from "../../platform/browserContextMenu";
import type { TtsReadOptions, TtsSpokenReplacement } from "../../core/tts/types";
import type { PageProgression } from "../pagedDirection";
import type { ReaderSettings } from "../settings";
import { resetRootScrollOffsets } from "../selectionGuard";
import { applySearchHighlight, clearSearchHighlight } from "../searchHighlight";
import { applyTtsHighlight, clearTtsHighlight } from "../ttsHighlight";
import { buildTtsChapterTextMap, buildTtsRange, resolveVisibleTtsOffset, type TtsChapterTextMap } from "../ttsChapterMap";
import {
  buildNoteHighlightCss,
  groupNoteHighlights,
  LEGACY_NOTE_HIGHLIGHT_NAME,
  NOTE_HIGHLIGHT_STYLE_ATTR,
  writeNoteHighlightStyle,
  type NoteHighlightGroup,
} from "../noteHighlights";
import { resolveSearchTarget, type SearchTargetRequest } from "../searchTarget";
import {
  captureTextSelection,
  MAX_SELECTION_CODE_POINTS,
  resolveTextRangeOffsets,
  type VisibleTextIndex,
} from "../textAnchor";
import {
  applySelectionOffsets,
  collectVisibleSelectionVisual,
  findVisiblePageTextSpan,
  isSelectionNearPageEnd,
  planCrossPageSelection,
  resolveCaretOffsetAtPoint,
  type ExtendSelectionPageResult,
} from "../crossPageSelection";
import {
  cloneDisplayTarget,
  cloneExactTextHits,
  cloneSearchOccurrence,
  syncFragmentHash,
  type ChapterState,
  type PendingPreciseNavigation,
  type PreciseNavigationRequest,
  type PreciseNavigationStatus,
  type ReaderNoteForPaginator,
  type ReadingAnchor,
  type ResolvedAnchorColumn,
  type SearchHighlightTarget,
  type SelectionContextPayload,
} from "./helpers";

export interface SelectionAndHighlightsHost {
  invalidateSnapshot?(): void;
  iframe: HTMLIFrameElement;
  viewer: HTMLElement | null;
  contentDoc: Document | null;
  disposed: boolean;
  _currentPath: string;
  readonly scrollMode: boolean;
  step: number;
  settings: ReaderSettings;
  flowProgression: PageProgression;
  metrics: { pageCount: number; currentPage: number };
  lastState: ChapterState;
  textIndex: VisibleTextIndex | null;

  notes: ReaderNoteForPaginator[];
  noteHighlightGroups: NoteHighlightGroup<ReaderNoteForPaginator>[];
  noteHighlightsApplied: boolean;

  selectionContextMenuHandler?: (payload: SelectionContextPayload | null) => void;
  selectionContextMenuOpen: boolean;
  extendingSelectionPage: boolean;
  crossPageSelectionState: { anchorOffset: number; anchorAtEnd: boolean } | null;

  ttsTextMap: TtsChapterTextMap | null;
  ttsTextMapKey: string;
  ttsHighlightSpan: { start: number; end: number } | null;

  pendingPrecise: PendingPreciseNavigation | null;
  searchHighlightTarget: SearchHighlightTarget | null;
  onPreciseNavigationStatus?: (status: {
    requestId: number;
    status: PreciseNavigationStatus;
    exact: boolean;
  }) => void;

  buildTextIndex(doc: Document, viewer: HTMLElement): VisibleTextIndex;
  getTextProjectionVersion(): string;
  getReadingAnchor(): { textOffset: number | null } | null;
  guardPagedScroll(): void;
  haltPageMotion(): void;
  setPage(i: number, options?: { userInitiated?: boolean }): void;
  resolveScrollTopForRange(range: Range, desiredInset: number): number | null;
  syncScrollMetrics(capture: boolean): void;
  resolveTextRangeCol(range: Range): number | null;
  resolveReferenceAnchor(anchor: ReadingAnchor | null): ResolvedAnchorColumn | null;
  commitWithinChapterPage(
    page: number,
    candidate: ReadingAnchor | null,
    options?: { preserveCandidate?: boolean },
  ): void;
  closeFootnoteForNavigation(): void;
  cancelPendingAnchorSample?(): void;
}

export function buildSelectionContextPayload(
  host: SelectionAndHighlightsHost,
  payload: NonNullable<ReturnType<typeof captureTextSelection>>,
  doc: Document,
  viewer: HTMLElement,
  index: VisibleTextIndex,
): SelectionContextPayload {
  const canExtendPrev = !host.scrollMode && host.metrics.currentPage > 0;
  const canExtendNext = !host.scrollMode && host.metrics.currentPage < host.metrics.pageCount - 1;
  const nearPageEnd =
    canExtendNext &&
    isSelectionNearPageEnd(doc, viewer, index, host.flowProgression, payload.endTextOffset, payload.rect);
  const crossState = host.crossPageSelectionState;
  const crossPageVisual = crossState
    ? collectVisibleSelectionVisual(
        doc,
        viewer,
        index,
        { start: payload.startTextOffset, end: payload.endTextOffset },
        crossState.anchorAtEnd,
      )
    : null;
  return {
    ...payload,
    chapterPath: host._currentPath,
    canExtendPrev,
    canExtendNext,
    nearPageEnd,
    crossPage: Boolean(crossState),
    crossPageVisual,
  };
}

export function handlePaginatorContextMenu(host: SelectionAndHighlightsHost, e: MouseEvent): void {
  if (applyBrowserContextMenuPolicy(e)) return;
  const doc = host.contentDoc;
  const viewer = host.viewer;
  if (!doc || !viewer || !viewer.contains(e.target as Node | null)) return;
  const index = host.textIndex ?? host.buildTextIndex(doc, viewer);
  host.textIndex = index;
  const payload = captureTextSelection(doc, viewer, index);
  host.crossPageSelectionState = null;
  host.selectionContextMenuOpen = Boolean(payload);
  host.selectionContextMenuHandler?.(
    payload ? buildSelectionContextPayload(host, payload, doc, viewer, index) : null,
  );
}

export function handlePaginatorSelectionChange(host: SelectionAndHighlightsHost): void {
  if (!host.scrollMode) host.guardPagedScroll();
  else resetRootScrollOffsets(host.contentDoc);
  if (host.extendingSelectionPage || !host.selectionContextMenuOpen) return;
  const doc = host.contentDoc;
  const viewer = host.viewer;
  if (!doc || !viewer) return;
  const selection = doc.getSelection?.();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    host.selectionContextMenuOpen = false;
    host.crossPageSelectionState = null;
    host.selectionContextMenuHandler?.(null);
    return;
  }
  const index = host.textIndex ?? host.buildTextIndex(doc, viewer);
  host.textIndex = index;
  const payload = captureTextSelection(doc, viewer, index, selection);
  if (!payload) {
    host.selectionContextMenuOpen = false;
    host.crossPageSelectionState = null;
    host.selectionContextMenuHandler?.(null);
    return;
  }
  host.selectionContextMenuHandler?.(buildSelectionContextPayload(host, payload, doc, viewer, index));
}

export function clearPaginatorTextSelection(host: SelectionAndHighlightsHost): void {
  host.selectionContextMenuOpen = false;
  host.crossPageSelectionState = null;
  host.contentDoc?.getSelection()?.removeAllRanges();
  host.selectionContextMenuHandler?.(null);
}

export function extendPaginatorSelectionPage(
  host: SelectionAndHighlightsHost,
  direction: 1 | -1,
): ExtendSelectionPageResult {
  if (host.scrollMode) return "unsupported";
  const doc = host.contentDoc;
  const viewer = host.viewer;
  if (!doc || !viewer) return "no-selection";
  const selection = doc.getSelection?.();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return "no-selection";

  const index = host.textIndex ?? host.buildTextIndex(doc, viewer);
  host.textIndex = index;
  const currentPayload = captureTextSelection(doc, viewer, index, selection);
  if (!currentPayload) return "no-selection";

  const targetPage = host.metrics.currentPage + direction;
  if (targetPage < 0 || targetPage >= host.metrics.pageCount) return "boundary";

  const previousPage = host.metrics.currentPage;
  const previousCrossState = host.crossPageSelectionState;
  const originalPlan = {
    start: currentPayload.startTextOffset,
    end: currentPayload.endTextOffset,
    anchorAtEnd: previousCrossState?.anchorAtEnd ?? false,
  };

  host.extendingSelectionPage = true;
  try {
    host.haltPageMotion();
    host.setPage(targetPage, { userInitiated: true });
    const targetSpan = findVisiblePageTextSpan(doc, viewer, index, host.flowProgression);
    if (!targetSpan) {
      const afterSelection = doc.getSelection?.();
      if (!afterSelection || afterSelection.rangeCount === 0 || afterSelection.isCollapsed) {
        applySelectionOffsets(doc, index, originalPlan);
      }
      host.guardPagedScroll();
      host.crossPageSelectionState = previousCrossState ?? {
        anchorOffset: currentPayload.startTextOffset,
        anchorAtEnd: false,
      };
      const preservedPayload = captureTextSelection(doc, viewer, index, doc.getSelection?.()) ?? currentPayload;
      host.selectionContextMenuOpen = true;
      host.selectionContextMenuHandler?.(buildSelectionContextPayload(host, preservedPayload, doc, viewer, index));
      return "preserved";
    }

    const plan = planCrossPageSelection(
      { start: currentPayload.startTextOffset, end: currentPayload.endTextOffset },
      targetSpan,
      direction,
      index,
      MAX_SELECTION_CODE_POINTS,
    );
    if (plan === "limit") {
      host.setPage(previousPage);
      applySelectionOffsets(doc, index, originalPlan);
      host.guardPagedScroll();
      return "limit";
    }

    if (!applySelectionOffsets(doc, index, plan)) {
      host.setPage(previousPage);
      applySelectionOffsets(doc, index, originalPlan);
      host.guardPagedScroll();
      return "no-selection";
    }
    doc.defaultView?.focus?.();
    host.guardPagedScroll();

    const updatedPayload = captureTextSelection(doc, viewer, index, doc.getSelection?.());
    if (!updatedPayload) {
      host.setPage(previousPage);
      applySelectionOffsets(doc, index, originalPlan);
      host.guardPagedScroll();
      return "limit";
    }
    host.crossPageSelectionState = {
      anchorOffset: plan.anchorAtEnd ? plan.end : plan.start,
      anchorAtEnd: plan.anchorAtEnd,
    };
    host.selectionContextMenuOpen = true;
    host.selectionContextMenuHandler?.(buildSelectionContextPayload(host, updatedPayload, doc, viewer, index));
    return "extended";
  } finally {
    host.extendingSelectionPage = false;
  }
}

export function movePaginatorCrossPageSelectionHandle(
  host: SelectionAndHighlightsHost,
  iframeX: number,
  iframeY: number,
  commit = false,
): SelectionContextPayload | null {
  if (host.scrollMode || !host.crossPageSelectionState) return null;
  const doc = host.contentDoc;
  const viewer = host.viewer;
  if (!doc || !viewer) return null;
  const index = host.textIndex ?? host.buildTextIndex(doc, viewer);
  host.textIndex = index;

  const hitOffset = resolveCaretOffsetAtPoint(doc, viewer, index, iframeX, iframeY);
  if (hitOffset === null) {
    if (!commit) return null;
    const existing = captureTextSelection(doc, viewer, index, doc.getSelection?.());
    if (!existing) return null;
    const payload = buildSelectionContextPayload(host, existing, doc, viewer, index);
    host.selectionContextMenuOpen = true;
    host.selectionContextMenuHandler?.(payload);
    return payload;
  }

  const { anchorOffset } = host.crossPageSelectionState;
  let targetOffset = hitOffset;
  if (targetOffset === anchorOffset) {
    targetOffset = host.crossPageSelectionState.anchorAtEnd
      ? Math.max(0, anchorOffset - 1)
      : Math.min(index.totalChars, anchorOffset + 1);
  }
  if (targetOffset === anchorOffset) return null;

  const anchorAtEnd = targetOffset < anchorOffset;
  let start = Math.min(anchorOffset, targetOffset);
  let end = Math.max(anchorOffset, targetOffset);
  if (end - start > MAX_SELECTION_CODE_POINTS) {
    if (anchorAtEnd) start = end - MAX_SELECTION_CODE_POINTS;
    else end = start + MAX_SELECTION_CODE_POINTS;
  }

  host.extendingSelectionPage = true;
  try {
    if (!applySelectionOffsets(doc, index, { start, end, anchorAtEnd })) return null;
    host.guardPagedScroll();
    const captured = captureTextSelection(doc, viewer, index, doc.getSelection?.());
    if (!captured) return null;
    host.crossPageSelectionState = { anchorOffset, anchorAtEnd };
    const payload = buildSelectionContextPayload(host, captured, doc, viewer, index);
    if (commit) {
      host.selectionContextMenuOpen = true;
      host.selectionContextMenuHandler?.(payload);
    }
    return payload;
  } finally {
    host.extendingSelectionPage = false;
  }
}

export function clearPaginatorNoteHighlights(host: SelectionAndHighlightsHost): void {
  const css = host.contentDoc?.defaultView?.CSS as
    | (typeof CSS & { highlights?: { delete(name: string): boolean } })
    | undefined;
  const highlights = css?.highlights;
  const groups = host.noteHighlightGroups;
  host.noteHighlightGroups = [];
  if (!highlights) return;
  let removed = highlights.delete(LEGACY_NOTE_HIGHLIGHT_NAME);
  for (const group of groups) {
    if (highlights.delete(group.name)) removed = true;
  }
  if (removed) host.invalidateSnapshot?.();
}

export function applyPaginatorNoteHighlights(
  host: SelectionAndHighlightsHost,
): "applied" | "unsupported" | "deferred" {
  const doc = host.contentDoc;
  const index = host.textIndex;
  if (!doc || !host.viewer || !index) return "deferred";
  const css = doc.defaultView?.CSS as
    | (typeof CSS & {
        highlights?: { set(name: string, value: Highlight): unknown; delete(name: string): boolean };
      })
    | undefined;
  const highlights = css?.highlights;
  const HighlightCtor = (doc.defaultView as (Window & { Highlight?: typeof Highlight }) | null)?.Highlight;
  if (!highlights || !HighlightCtor) {
    return "unsupported";
  }
  const hadGroups = host.noteHighlightGroups.length > 0;
  clearPaginatorNoteHighlights(host);
  const registered: NoteHighlightGroup<ReaderNoteForPaginator>[] = [];
  for (const group of groupNoteHighlights(host.notes)) {
    const ranges: Range[] = [];
    for (const note of group.items) {
      const resolved = resolveTextRangeOffsets(index, note, note.selectedText);
      if (!resolved) continue;
      const range = index.rangeForOffsets(doc, resolved.start, resolved.end);
      if (range) ranges.push(range);
    }
    if (ranges.length === 0) continue;
    const highlight = new HighlightCtor(...ranges);
    highlight.priority = group.priority;
    highlights.set(group.name, highlight);
    registered.push(group);
  }
  host.noteHighlightGroups = registered;
  if (registered.length > 0) host.invalidateSnapshot?.();
  if (
    registered.length > 0 ||
    hadGroups ||
    Boolean(doc.querySelector?.(`style[data-reader="${NOTE_HIGHLIGHT_STYLE_ATTR}"]`))
  ) {
    writeNoteHighlightStyle(doc, buildNoteHighlightCss(registered, host.settings.theme));
  }
  return "applied";
}

export function setPaginatorNotes(
  host: SelectionAndHighlightsHost,
  notes: ReaderNoteForPaginator[],
): "applied" | "unsupported" | "deferred" {
  const isSame =
    host.notes.length === notes.length &&
    host.notes.every(
      (n, i) =>
        n.id === notes[i].id &&
        n.startTextOffset === notes[i].startTextOffset &&
        n.endTextOffset === notes[i].endTextOffset &&
        n.style === notes[i].style &&
        n.color === notes[i].color,
    );
  host.notes = notes.slice();
  if (!host.contentDoc || !host.viewer || !host.textIndex) return "deferred";
  if (isSame && host.noteHighlightsApplied) {
    return "applied";
  }
  const result = applyPaginatorNoteHighlights(host);
  if (result === "applied") {
    host.noteHighlightsApplied = true;
  }
  return result;
}

export function ensurePaginatorTtsTextMap(
  host: SelectionAndHighlightsHost,
  options?: TtsReadOptions,
): TtsChapterTextMap | null {
  if (!host.contentDoc || !host.viewer || host.disposed) return null;
  if (!host.textIndex) {
    host.textIndex = host.buildTextIndex(host.contentDoc, host.viewer);
  }
  if (!host.textIndex) return null;
  const lang = (
    host.contentDoc.documentElement?.getAttribute("lang") ??
    host.contentDoc.documentElement?.getAttribute("xml:lang") ??
    ""
  ).trim();
  const skipFootnotes = options?.skipFootnotes !== false;
  const rubyMode = options?.rubyMode ?? "auto";
  const key = `${skipFootnotes ? 1 : 0}:${rubyMode}:${lang}`;
  if (!host.ttsTextMap || (options !== undefined && host.ttsTextMapKey !== key)) {
    host.ttsTextMap = buildTtsChapterTextMap(host.textIndex, { skipFootnotes, rubyMode, lang });
    host.ttsTextMapKey = key;
  }
  return host.ttsTextMap;
}

export function readPaginatorTtsChapterText(
  host: SelectionAndHighlightsHost,
  options?: TtsReadOptions,
): {
  chapterPath: string;
  lang: string;
  text: string;
  replacements: readonly TtsSpokenReplacement[];
  visibleStartOffset: number;
} | null {
  if (host.disposed || !host._currentPath || !host.contentDoc || !host.viewer) return null;
  const map = ensurePaginatorTtsTextMap(host, options);
  const index = host.textIndex;
  if (!map || !index) return null;
  let anchorOffset: number | null;
  if (!host.scrollMode) {
    anchorOffset =
      host.metrics.currentPage <= 0
        ? 0
        : (findVisiblePageTextSpan(host.contentDoc, host.viewer, index, host.flowProgression)?.start ??
          host.getReadingAnchor()?.textOffset ??
          0);
  } else {
    anchorOffset = host.getReadingAnchor()?.textOffset ?? null;
  }
  const visibleStartOffset = resolveVisibleTtsOffset(index, map, anchorOffset);
  const lang = (
    host.contentDoc.documentElement?.getAttribute("lang") ??
    host.contentDoc.documentElement?.getAttribute("xml:lang") ??
    ""
  ).trim();
  return {
    chapterPath: host._currentPath,
    lang,
    text: map.text,
    replacements: map.replacements,
    visibleStartOffset,
  };
}

export function setPaginatorTtsHighlight(
  host: SelectionAndHighlightsHost,
  startOffset: number,
  endOffset: number,
  options?: { reveal?: boolean },
): boolean {
  const doc = host.contentDoc;
  const viewer = host.viewer;
  if (host.disposed || !doc || !viewer) return false;
  const map = ensurePaginatorTtsTextMap(host);
  if (!map) return false;
  const range = buildTtsRange(doc, map, startOffset, endOffset);
  if (!range) return false;
  host.ttsHighlightSpan = { start: startOffset, end: endOffset };
  host.invalidateSnapshot?.();
  applyTtsHighlight(doc, [range]);
  if (options?.reveal) {
    if (host.scrollMode) {
      const inset = Math.round(Math.min(36, Math.max(0, viewer.clientHeight * 0.12)));
      const top = host.resolveScrollTopForRange(range, inset);
      if (top !== null && (top < viewer.scrollTop || top > viewer.scrollTop + viewer.clientHeight * 0.72)) {
        viewer.scrollTop = top;
        host.syncScrollMetrics(true);
      }
    } else {
      const page = host.resolveTextRangeCol(range);
      if (page !== null && page >= 0 && page < host.metrics.pageCount && page !== host.metrics.currentPage) {
        host.setPage(page);
      }
    }
  }
  return true;
}

export function resolvePaginatorTtsContentY(
  host: SelectionAndHighlightsHost,
  startOffset: number,
  endOffset: number,
): number | null {
  const doc = host.contentDoc;
  if (host.disposed || !doc || !host.viewer) return null;
  const map = ensurePaginatorTtsTextMap(host);
  if (!map) return null;
  const range = buildTtsRange(doc, map, startOffset, endOffset);
  if (!range) return null;
  return host.resolveScrollTopForRange(range, 0);
}

export function clearPaginatorTtsHighlight(host: SelectionAndHighlightsHost): void {
  if (host.ttsHighlightSpan) host.invalidateSnapshot?.();
  host.ttsHighlightSpan = null;
  clearTtsHighlight(host.contentDoc);
}

export function reapplyPaginatorTtsHighlight(host: SelectionAndHighlightsHost): void {
  if (!host.ttsHighlightSpan || !host.contentDoc) return;
  const map = ensurePaginatorTtsTextMap(host);
  if (!map) {
    clearTtsHighlight(host.contentDoc);
    host.invalidateSnapshot?.();
    return;
  }
  const range = buildTtsRange(host.contentDoc, map, host.ttsHighlightSpan.start, host.ttsHighlightSpan.end);
  if (range) applyTtsHighlight(host.contentDoc, [range]);
  else clearTtsHighlight(host.contentDoc);
  host.invalidateSnapshot?.();
}

export function clearPaginatorSearchHighlight(host: SelectionAndHighlightsHost): void {
  if (host.searchHighlightTarget) host.invalidateSnapshot?.();
  host.searchHighlightTarget = null;
  clearSearchHighlight(host.contentDoc);
}

export function resolveRequestedSearchTarget(
  host: SelectionAndHighlightsHost,
  index: VisibleTextIndex,
  request: SearchTargetRequest,
) {
  if (!host.contentDoc || !host.viewer) return null;
  const version = request.displayTarget ? host.getTextProjectionVersion() : undefined;
  return resolveSearchTarget(host.contentDoc, host.viewer, index, request, version);
}

export function candidateForTextOffset(index: VisibleTextIndex, start: number): ReadingAnchor {
  return {
    index: -1,
    ratio: 0,
    charsRead: start,
    totalChars: index.totalChars,
    mediaUnits: index.mediaUnits,
    textOffset: start,
    textSnippet: index.snippetAt(start),
  };
}

export function reapplyPaginatorSearchHighlight(host: SelectionAndHighlightsHost): void {
  const doc = host.contentDoc;
  const index = host.textIndex;
  if (!host.searchHighlightTarget) return;
  if (!doc || !index) {
    clearSearchHighlight(doc);
    host.searchHighlightTarget = null;
    host.invalidateSnapshot?.();
    return;
  }
  const resolved = resolveRequestedSearchTarget(host, index, host.searchHighlightTarget);
  if (!resolved?.ranges) {
    clearSearchHighlight(doc);
    host.searchHighlightTarget = null;
    host.invalidateSnapshot?.();
    return;
  }
  const result = applySearchHighlight(doc, resolved.ranges);
  if (result === "unsupported") {
    clearSearchHighlight(doc);
    host.searchHighlightTarget = null;
  } else {
    host.invalidateSnapshot?.();
  }
}

export function reportPreciseNavigationStatus(
  host: Pick<SelectionAndHighlightsHost, "onPreciseNavigationStatus">,
  request: PreciseNavigationRequest,
  status: PreciseNavigationStatus,
  exact: boolean,
): void {
  host.onPreciseNavigationStatus?.({ requestId: request.requestId, status, exact });
}

export function navigatePaginatorToSearchTarget(
  host: SelectionAndHighlightsHost,
  request: PreciseNavigationRequest,
): PreciseNavigationStatus {
  host.haltPageMotion();
  const viewer = host.viewer;
  const index = host.textIndex;
  const doc = host.contentDoc;
  if (
    host.disposed ||
    !viewer ||
    !doc ||
    !index ||
    !host._currentPath ||
    (!host.scrollMode && host.step <= 0) ||
    host.metrics.pageCount <= 0 ||
    host.lastState.status !== "ready"
  ) {
    return "unresolved";
  }
  if ((!request.textHits || request.textHits.length === 0) && !request.occurrence) return "unresolved";
  const resolvedTarget = resolveRequestedSearchTarget(host, index, request);
  if (!resolvedTarget?.ranges) return "unresolved";
  const { ranges, anchorOffset } = resolvedTarget;
  if (host.scrollMode) {
    const inset = Math.round(Math.min(24, Math.max(0, viewer.clientHeight * 0.04)));
    const resolvedTop = host.resolveScrollTopForRange(ranges[0], inset);
    if (resolvedTop === null) return "unresolved";
    host.cancelPendingAnchorSample?.();
    host.closeFootnoteForNavigation();
    clearPaginatorSearchHighlight(host);
    syncFragmentHash(host.iframe.contentWindow, "");
    viewer.scrollTop = resolvedTop;
    host.syncScrollMetrics(true);
    const appliedInScroll = applySearchHighlight(doc, ranges);
    if (appliedInScroll === "unsupported") {
      clearPaginatorSearchHighlight(host);
      return "unsupported-highlight";
    }
    host.searchHighlightTarget = {
      requestId: request.requestId,
      textHits: cloneExactTextHits(request.textHits),
      occurrence: cloneSearchOccurrence(request.occurrence),
      displayTarget: cloneDisplayTarget(request.displayTarget),
    };
    return "located";
  }
  const page = host.resolveTextRangeCol(ranges[0]);
  if (page === null || !Number.isSafeInteger(page) || page < 0 || page >= host.metrics.pageCount) {
    return "unresolved";
  }
  const candidate = candidateForTextOffset(index, anchorOffset);
  syncFragmentHash(host.iframe.contentWindow, "");
  host.commitWithinChapterPage(page, candidate, { preserveCandidate: true });
  host.invalidateSnapshot?.();
  const applied = applySearchHighlight(doc, ranges);
  if (applied === "unsupported") {
    clearPaginatorSearchHighlight(host);
    return "unsupported-highlight";
  }
  host.searchHighlightTarget = {
    requestId: request.requestId,
    textHits: cloneExactTextHits(request.textHits),
    occurrence: cloneSearchOccurrence(request.occurrence),
    displayTarget: cloneDisplayTarget(request.displayTarget),
  };
  return "located";
}

export function applyPaginatorPendingPreciseNavigation(
  host: SelectionAndHighlightsHost,
): PreciseNavigationStatus | null {
  const pending = host.pendingPrecise;
  if (!pending) return null;
  host.pendingPrecise = null;
  const { request, anchor } = pending;
  const doc = host.contentDoc;
  const index = host.textIndex;
  if (!doc || !index || !host.viewer || (!host.scrollMode && host.step <= 0)) {
    reportPreciseNavigationStatus(host, request, "unresolved", false);
    return "unresolved";
  }

  const resolvedTarget = resolveRequestedSearchTarget(host, index, request);
  const reference = host.resolveReferenceAnchor(anchor);
  const hasReference = reference !== null;

  if (!resolvedTarget) {
    if (request.kind === "note") {
      const status: PreciseNavigationStatus = hasReference ? "located" : "unresolved";
      reportPreciseNavigationStatus(host, status === "located" ? request : request, status, false);
      return status;
    }
    const status: PreciseNavigationStatus = hasReference ? "located-reference" : "unresolved";
    reportPreciseNavigationStatus(host, request, status, false);
    return status;
  }

  const { ranges, anchorOffset } = resolvedTarget;
  if (!ranges) {
    const status = hasReference ? "located-reference" : "unresolved";
    reportPreciseNavigationStatus(host, request, status, false);
    return status;
  }
  if (host.scrollMode) {
    const viewer = host.viewer;
    const inset = viewer ? Math.round(Math.min(24, Math.max(0, viewer.clientHeight * 0.04))) : 0;
    const resolvedTop = viewer ? host.resolveScrollTopForRange(ranges[0], inset) : null;
    if (resolvedTop === null || !viewer) {
      const status: PreciseNavigationStatus = hasReference ? "located-reference" : "unresolved";
      reportPreciseNavigationStatus(host, request, status, false);
      return status;
    }
    host.closeFootnoteForNavigation();
    clearPaginatorSearchHighlight(host);
    syncFragmentHash(host.iframe.contentWindow, "");
    viewer.scrollTop = resolvedTop;
    host.syncScrollMetrics(true);
    const appliedInScroll = applySearchHighlight(doc, ranges);
    if (appliedInScroll === "unsupported") {
      clearPaginatorSearchHighlight(host);
      reportPreciseNavigationStatus(host, request, "unsupported-highlight", true);
      return "unsupported-highlight";
    }
    host.invalidateSnapshot?.();
    host.searchHighlightTarget = {
      requestId: request.requestId,
      textHits: cloneExactTextHits(request.textHits),
      occurrence: cloneSearchOccurrence(request.occurrence),
      displayTarget: cloneDisplayTarget(request.displayTarget),
    };
    reportPreciseNavigationStatus(host, request, "located", true);
    return "located";
  }

  const page = host.resolveTextRangeCol(ranges[0]);
  if (page === null || !Number.isSafeInteger(page) || page < 0 || page >= host.metrics.pageCount) {
    const status: PreciseNavigationStatus = hasReference ? "located-reference" : "unresolved";
    reportPreciseNavigationStatus(host, request, status, false);
    return status;
  }

  const candidate = candidateForTextOffset(index, anchorOffset);
  syncFragmentHash(host.iframe.contentWindow, "");
  host.commitWithinChapterPage(page, candidate, { preserveCandidate: request.kind === "search" });
  const applied = applySearchHighlight(doc, ranges);
  if (applied === "unsupported") {
    clearPaginatorSearchHighlight(host);
    reportPreciseNavigationStatus(host, request, "unsupported-highlight", true);
    return "unsupported-highlight";
  }
  host.invalidateSnapshot?.();
  host.searchHighlightTarget = {
    requestId: request.requestId,
    textHits: cloneExactTextHits(request.textHits),
    occurrence: cloneSearchOccurrence(request.occurrence),
    displayTarget: cloneDisplayTarget(request.displayTarget),
  };
  reportPreciseNavigationStatus(host, request, "located", true);
  return "located";
}

export function resolvePaginatorSearchTargetContentY(
  host: SelectionAndHighlightsHost,
  request: PreciseNavigationRequest,
): number | null {
  const viewer = host.viewer;
  const doc = host.contentDoc;
  const index = host.textIndex;
  if (host.disposed || !viewer || !doc || !index) return null;
  const resolved = resolveRequestedSearchTarget(host, index, request);
  if (!resolved?.ranges) return null;
  const target = resolved.ranges[0];
  let rect: { top: number } | null = null;
  try {
    const rects = Array.from(target.getClientRects()).filter(
      (candidate) => candidate.width > 0 || candidate.height > 0,
    );
    rect = rects[0] ?? target.getBoundingClientRect();
  } catch {
    return null;
  }
  if (!rect || !Number.isFinite(rect.top)) return null;
  return rect.top - viewer.getBoundingClientRect().top + viewer.scrollTop;
}

export function applyPaginatorSearchTargetHighlight(
  host: SelectionAndHighlightsHost,
  request: PreciseNavigationRequest,
): PreciseNavigationStatus {
  const viewer = host.viewer;
  const doc = host.contentDoc;
  const index = host.textIndex;
  if (host.disposed || !viewer || !doc || !index || !host._currentPath) return "unresolved";
  if ((!request.textHits || request.textHits.length === 0) && !request.occurrence) return "unresolved";
  const resolved = resolveRequestedSearchTarget(host, index, request);
  if (!resolved?.ranges) return "unresolved";
  const { ranges } = resolved;
  host.cancelPendingAnchorSample?.();
  clearPaginatorSearchHighlight(host);
  host.invalidateSnapshot?.();
  const applied = applySearchHighlight(doc, ranges);
  if (applied === "unsupported") {
    clearPaginatorSearchHighlight(host);
    return "unsupported-highlight";
  }
  host.searchHighlightTarget = {
    requestId: request.requestId,
    textHits: cloneExactTextHits(request.textHits),
    occurrence: cloneSearchOccurrence(request.occurrence),
    displayTarget: cloneDisplayTarget(request.displayTarget),
  };
  return "located";
}
