import { pageAxisSign } from "../pagedDirection";
import type { PageProgression } from "../pagedDirection";
import { desktopSettlePlan, PageMotionSession, settlePlan } from "../pageMotion";
import type { Direction as MotionDirection } from "../pageMotion";
import { TransformPageMotion } from "../transformPageMotion";
import type { MotionCompanion, PageMotionSurfaceDriver } from "../transformPageMotion";
import { CoverPageMotion } from "../coverPageMotion";
import { BookFlipPageMotion } from "../bookFlipPageMotion";
import { CurlPageMotion, type ChapterSeamCurlSheet } from "../curlPageMotion";
import type { CurlPageSource } from "../readerViewportSnapshot";
import type { PageCompanion } from "../chapterJoin";
import { MotionWindowIdleLease } from "../motionWindowIdleLease";
import { chooseNativeSwipeOwner, planPagedStep, readSnapPosition } from "../nativeSnapPosition";
import type { PagedStepPlan, SnapPosition } from "../nativeSnapPosition";
import type { OverlayMotion, ReaderSettings } from "../settings";
import type { PagedSwipeHandlers } from "../pagedSwipe";
import { spreadStart } from "../pagedSpread";
import type { PagedViewportPort, SpreadGeometry, SpreadLayout } from "../pagedSpread";
import type { SpreadReadingArea } from "../spreadReadingArea";
import type { VerticalWritingMode } from "../basicVertical";
import type { ChapterMediaPlayback } from "../mediaPlayback";
import { NATIVE_SNAP_SETTLE_MS, type ChapterState, type LoadOptions } from "./helpers";

export type TurnMotionMode = "none" | "slide" | OverlayMotion;

export interface ActivePageMotionEntry {
  session: PageMotionSession;
  driver: PageMotionSurfaceDriver;
  lease: MotionWindowIdleLease;
  key: string;
  viewer: HTMLElement;
}

export interface NativeSnapAndMotionHost {
  iframe: HTMLIFrameElement;
  viewer: HTMLElement | null;
  contentDoc: Document | null;
  disposed: boolean;
  isDisplayReady: boolean;
  getCurrentPath(): string;
  readonly scrollMode: boolean;
  settings: ReaderSettings;
  pagedSwipe?: PagedSwipeHandlers;
  chapterFill: LoadOptions["chapterFill"] | null;
  spreadGeometry: SpreadGeometry | null;
  spreadLayout: SpreadLayout | null;
  spreadArea: SpreadReadingArea | null;
  verticalMode: VerticalWritingMode | null;
  verticalLayoutGeneration: number;
  effectiveColumns: 1 | 2;
  flowProgression: PageProgression;
  readonly viewStepPx: number;
  readonly viewportPort: PagedViewportPort;
  metrics: { pageCount: number; currentPage: number };
  mediaPlayback: ChapterMediaPlayback | null;

  compositedPagedScrollRestore: (() => void) | null;
  compositedPagedScrollViewer: HTMLElement | null;
  nativeSnapEnabled: boolean;
  nativeSnapArmed: boolean;
  nativeSnapScrolled: boolean;
  nativeSnapTouching: boolean;
  nativeSnapSettleCancel: (() => void) | null;
  nativeSnapLayer: HTMLElement | null;
  nativeSnapKey: string;
  nativeSnapListenersViewer: HTMLElement | null;
  nativeSnapScrollHandler: () => void;
  nativeSnapScrollEndHandler: () => void;
  nativeSnapLivePage: number | null;
  nativeSnapLiveFrame: number | null;
  nativeGestureOrigin: SnapPosition | null;
  snapOffsetsCache: { key: string; offsets: number[] } | null;
  adoptedPageUncommitted: boolean;

  slideMotionWanted: boolean;
  overlayMotion: OverlayMotion | null;
  snapshotBlocked: boolean;
  hasPhotoBackground: boolean;
  motionWindowForeground: boolean;
  livePreview?: boolean;
  pageMotion: ActivePageMotionEntry | null;
  pageMotionUnsupportedKey: string;
  pageMotionDragBase: number;
  pageMotionLivePage: number | null;
  pageMotionPendingChapter: MotionDirection | null;
  pageMotionChapterHandler: ((direction: MotionDirection) => void) | null;
  motionCompanions: readonly PageCompanion[];
  curlSourceId?: number;
  curlPaintRevision?: number;

  readPagedScroll(): number;
  writePagedScroll(value: number): void;
  syncExpectedPagedScroll(): void;
  previewPagedScroll(scrollLeft: number): void;
  setPage(i: number, options?: { userInitiated?: boolean }): void;
  readyState(empty: boolean, page?: number): ChapterState;
  emit(s: ChapterState): void;
  notifyUserCommit(): void;
  scheduleAnchorSample(): void;
  cancelPendingAnchorSample?(): void;
  closeFootnoteForNavigation(): void;
  footnoteOpen(): boolean;
  clearSearchHighlightForDocument(): void;
  syncPageBackgroundSafe(targetPage?: number): void;
  flushDeferredViewportReflow(): void;

  prefersTouchPaging(): boolean;
  pageMotionCapable(): boolean;
  readonly pageMotionAvailable: boolean;
  nativeSnapOffsets(): number[];
  readVisualPosition(): SnapPosition | null;
  visualOffset(): number;
  disarmNativeSnap(discardDocument?: boolean): void;
  commitNativeSnap(): void;
  endMotionContact(): void;
  takeOverNativePaging(): SnapPosition | null;
  exitIdlePageMotionWindow(): void;
  haltPageMotion(): void;
  disposePageMotion(): void;
  prepareMotion(touchContact?: boolean): void;
  ensurePageMotion(): ActivePageMotionEntry | null;
  pageMotionStarted(targetPage: number | null): void;
  reportPageMotionLivePage(page: number): void;
  commitPageMotion(page: number): void;
  onPageMotionFault(error: unknown): void;
  resolvedMotionCompanions(offsets: readonly number[]): MotionCompanion[];
  positionCompanions(resolved: readonly MotionCompanion[], position: number): void;
}

export function prefersTouchPaging(host: Pick<NativeSnapAndMotionHost, "contentDoc">): boolean {
  try {
    return host.contentDoc?.defaultView?.matchMedia?.("(pointer: coarse)").matches === true;
  } catch {
    return false;
  }
}

export function pageMotionCapable(host: Pick<NativeSnapAndMotionHost, "viewer">): boolean {
  const viewer = host.viewer;
  return Boolean(viewer && typeof viewer.animate === "function");
}

export function nativeSnapAvailable(host: NativeSnapAndMotionHost): boolean {
  const viewer = host.viewer;
  const win = host.contentDoc?.defaultView as (Window & { onscrollend?: unknown }) | null | undefined;
  return Boolean(
    host.nativeSnapEnabled &&
      viewer &&
      !host.scrollMode &&
      !host.disposed &&
      !(host.chapterFill && host.spreadGeometry?.columns === 2) &&
      !host.pageMotionCapable() &&
      host.compositedPagedScrollViewer === viewer &&
      win &&
      "onscrollend" in win,
  );
}

export function removeNativeSnapListeners(host: NativeSnapAndMotionHost): void {
  const viewer = host.nativeSnapListenersViewer;
  if (!viewer) return;
  viewer.removeEventListener("scroll", host.nativeSnapScrollHandler);
  viewer.removeEventListener("scrollend", host.nativeSnapScrollEndHandler);
  host.nativeSnapListenersViewer = null;
}

export function clearNativeSnapSettle(host: NativeSnapAndMotionHost): void {
  const cancel = host.nativeSnapSettleCancel;
  host.nativeSnapSettleCancel = null;
  cancel?.();
}

export function clearNativeSnapLivePage(host: NativeSnapAndMotionHost): void {
  if (host.nativeSnapLiveFrame !== null) {
    host.contentDoc?.defaultView?.cancelAnimationFrame?.(host.nativeSnapLiveFrame);
    host.nativeSnapLiveFrame = null;
  }
  host.nativeSnapLivePage = null;
}

export function disarmNativeSnap(host: NativeSnapAndMotionHost, discardDocument = false): void {
  clearNativeSnapSettle(host);
  clearNativeSnapLivePage(host);
  if (!host.nativeSnapArmed) return;
  host.nativeSnapArmed = false;
  host.nativeSnapScrolled = false;
  if (!discardDocument) {
    host.nativeSnapListenersViewer?.style.removeProperty("scroll-snap-type");
    host.viewer?.style.removeProperty("scroll-snap-type");
  }
}

export function teardownNativeSnap(host: NativeSnapAndMotionHost, discardDocument = false): void {
  host.disarmNativeSnap(discardDocument);
  host.nativeGestureOrigin = null;
  removeNativeSnapListeners(host);
  if (!discardDocument) host.nativeSnapLayer?.remove();
  host.nativeSnapLayer = null;
  host.nativeSnapKey = "";
}

export function syncNativeSnapViewer(host: NativeSnapAndMotionHost): void {
  const viewer = host.viewer;
  if (!nativeSnapAvailable(host) || !viewer) {
    teardownNativeSnap(host);
    if (viewer && host.compositedPagedScrollViewer === viewer && !host.scrollMode) {
      viewer.style.setProperty("touch-action", "pan-y pinch-zoom", "important");
    }
    return;
  }
  viewer.style.setProperty("touch-action", "pan-x pan-y pinch-zoom", "important");
  viewer.style.setProperty("overscroll-behavior-x", "contain");
  if (host.nativeSnapListenersViewer !== viewer) {
    removeNativeSnapListeners(host);
    viewer.addEventListener("scroll", host.nativeSnapScrollHandler, { passive: true });
    viewer.addEventListener("scrollend", host.nativeSnapScrollEndHandler);
    host.nativeSnapListenersViewer = viewer;
  }
}

export function applyCompositedPagedScroll(host: NativeSnapAndMotionHost, preserveOffset = true): void {
  const viewer = host.viewer;
  const coarse = host.prefersTouchPaging();
  if (!viewer || !host.pagedSwipe || host.scrollMode || !coarse) {
    restoreCompositedPagedScroll(host);
    return;
  }
  if (host.compositedPagedScrollViewer === viewer) {
    syncNativeSnapViewer(host);
    return;
  }
  host.compositedPagedScrollRestore = null;
  const properties = ["overflow-x", "scrollbar-width", "touch-action", "overscroll-behavior-x"] as const;
  const snapshot = properties.map((property) => ({
    property,
    value: viewer.style.getPropertyValue(property),
    priority: viewer.style.getPropertyPriority(property),
  }));
  const scrollLeft = preserveOffset ? viewer.scrollLeft : null;
  viewer.style.setProperty("overflow-x", "scroll", "important");
  viewer.style.setProperty("scrollbar-width", "none");
  viewer.style.setProperty("touch-action", "pan-y pinch-zoom");
  if (scrollLeft !== null) viewer.scrollLeft = scrollLeft;
  host.compositedPagedScrollRestore = () => {
    const left = viewer.scrollLeft;
    for (const item of snapshot) {
      if (item.value) viewer.style.setProperty(item.property, item.value, item.priority);
      else viewer.style.removeProperty(item.property);
    }
    viewer.scrollLeft = left;
  };
  host.compositedPagedScrollViewer = viewer;
  syncNativeSnapViewer(host);
}

export function restoreCompositedPagedScroll(host: NativeSnapAndMotionHost, discardDocument = false): void {
  teardownNativeSnap(host, discardDocument);
  if (!discardDocument && host.compositedPagedScrollViewer === host.viewer) {
    host.compositedPagedScrollRestore?.();
  }
  host.compositedPagedScrollRestore = null;
  host.compositedPagedScrollViewer = null;
}

export function nativeSnapOffsets(host: NativeSnapAndMotionHost): number[] {
  const count = host.metrics.pageCount;
  const layout = host.spreadLayout;
  const step = host.viewStepPx;
  const key =
    `${host.flowProgression}:${host.verticalLayoutGeneration}:` +
    (layout
      ? `s:${layout.geometry.columns}:${count}:${layout.requiredScrollWidth}:${count > 0 ? spreadStart(layout, count - 1) : 0}`
      : `p:${host.effectiveColumns}:${count}:${step}`);
  const cached = host.snapOffsetsCache;
  if (cached && cached.key === key) return cached.offsets;
  const offsets: number[] = [];
  if (layout) {
    for (let i = 0; i < count; i++) offsets.push(spreadStart(layout, i));
  } else if (step > 0) {
    for (let i = 0; i < count; i++) offsets.push(i * step);
  }
  host.snapOffsetsCache = { key, offsets };
  return offsets;
}

export function visualOffset(host: NativeSnapAndMotionHost): number {
  const motion = host.pageMotion;
  if (motion && motion.viewer === host.viewer && motion.driver.active) return motion.driver.read().position;
  return host.readPagedScroll();
}

export function readVisualPosition(host: NativeSnapAndMotionHost): SnapPosition | null {
  if (!host.viewer || host.scrollMode) return null;
  return readSnapPosition(host.nativeSnapOffsets(), host.visualOffset());
}

export function canNativeScroll(host: NativeSnapAndMotionHost, direction: 1 | -1): boolean {
  if (!nativeSnapAvailable(host) || !host.viewer) return false;
  const now = host.readVisualPosition();
  if (!now) return false;
  return (
    chooseNativeSwipeOwner(
      host.nativeGestureOrigin ?? now,
      now,
      (direction * pageAxisSign(host.flowProgression)) as 1 | -1,
    ) === "native"
  );
}

export function nearestNativeSnapPage(host: NativeSnapAndMotionHost): number | null {
  if (!host.viewer) return null;
  const offsets = host.nativeSnapOffsets();
  if (offsets.length === 0) return null;
  const left = host.readPagedScroll();
  let page = 0;
  for (let i = 1; i < offsets.length; i++) {
    if (Math.abs(offsets[i] - left) < Math.abs(offsets[page] - left)) page = i;
  }
  return page;
}

export function scheduleNativeSnapLivePage(host: NativeSnapAndMotionHost): void {
  const win = host.contentDoc?.defaultView;
  if (host.nativeSnapLiveFrame !== null || !win || typeof win.requestAnimationFrame !== "function") return;
  host.nativeSnapLiveFrame = win.requestAnimationFrame(() => {
    host.nativeSnapLiveFrame = null;
    if (!host.nativeSnapArmed || !host.viewer || host.disposed) return;
    const page = nearestNativeSnapPage(host);
    if (page === null) return;
    if (page === (host.nativeSnapLivePage ?? host.metrics.currentPage)) return;
    host.nativeSnapLivePage = page;
    host.emit({ ...host.readyState(false, page), transient: true } as ChapterState);
  });
}

export function handleNativeSnapScroll(host: NativeSnapAndMotionHost): void {
  if (!host.nativeSnapArmed) return;
  host.nativeSnapScrolled = true;
  if (host.footnoteOpen()) host.closeFootnoteForNavigation();
  scheduleNativeSnapLivePage(host);
}

export function beginNativeSnapGesture(host: NativeSnapAndMotionHost): void {
  const viewer = host.viewer;
  const doc = host.contentDoc;
  if (!nativeSnapAvailable(host) || !viewer || !doc) return;
  const offsets = host.nativeSnapOffsets();
  host.nativeGestureOrigin = readSnapPosition(offsets, host.readPagedScroll());
  if (offsets.length < 2) return;
  const key = offsets.map((value) => value.toFixed(2)).join(",");
  if (!host.nativeSnapLayer || host.nativeSnapLayer.parentNode !== viewer || host.nativeSnapKey !== key) {
    host.nativeSnapLayer?.remove();
    const layer = doc.createElement("epub-snap-points");
    layer.setAttribute("aria-hidden", "true");
    layer.style.cssText = `position:absolute;${host.flowProgression === "rtl" ? "right" : "left"}:0;top:0;width:0;height:0;overflow:clip;pointer-events:none;`;
    for (const offset of offsets) {
      const point = doc.createElement("span");
      point.style.cssText = `position:absolute;top:0;${host.flowProgression === "rtl" ? "right" : "left"}:${offset}px;width:1px;height:1px;scroll-snap-align:start;scroll-snap-stop:always;`;
      layer.appendChild(point);
    }
    viewer.appendChild(layer);
    host.nativeSnapLayer = layer;
    host.nativeSnapKey = key;
  }
  host.nativeSnapScrolled = false;
  host.nativeSnapTouching = true;
  clearNativeSnapSettle(host);
  if (!host.nativeSnapArmed) {
    viewer.style.setProperty("scroll-snap-type", "x mandatory");
    host.nativeSnapArmed = true;
  }
}

export function commitNativeSnap(host: NativeSnapAndMotionHost): void {
  if (!host.nativeSnapArmed || !host.viewer || host.nativeSnapTouching) return;
  const offsets = host.nativeSnapOffsets();
  const left = host.readPagedScroll();
  const page = nearestNativeSnapPage(host) ?? 0;
  const livePage = host.nativeSnapLivePage;
  host.disarmNativeSnap();
  host.syncExpectedPagedScroll();
  if (offsets.length === 0) return;
  if (page !== host.metrics.currentPage || Math.abs(offsets[page] - left) > 0.5) {
    host.setPage(page, { userInitiated: true });
  } else if (livePage !== null && livePage !== page) {
    host.emit(host.readyState(false));
  }
  host.flushDeferredViewportReflow();
}

export function endNativeSnapGesture(host: NativeSnapAndMotionHost): void {
  host.endMotionContact();
  host.nativeSnapTouching = false;
  if (!host.nativeSnapArmed || host.nativeSnapScrolled) return;
  clearNativeSnapSettle(host);
  const win = host.contentDoc?.defaultView;
  if (!win || typeof win.setTimeout !== "function") {
    host.commitNativeSnap();
    return;
  }
  const handle = win.setTimeout(() => {
    host.nativeSnapSettleCancel = null;
    if (host.nativeSnapArmed && !host.nativeSnapScrolled && !host.nativeSnapTouching) host.commitNativeSnap();
  }, NATIVE_SNAP_SETTLE_MS);
  host.nativeSnapSettleCancel = () => win.clearTimeout(handle);
}

export function takeOverNativePaging(host: NativeSnapAndMotionHost): SnapPosition | null {
  const position = host.readVisualPosition();
  if (!position) return null;
  const reported = host.nativeSnapLivePage !== null;
  host.disarmNativeSnap();
  if (position.page !== host.metrics.currentPage) {
    host.cancelPendingAnchorSample?.();
    host.metrics.currentPage = position.page;
    host.adoptedPageUncommitted = true;
  } else if (reported) {
    host.adoptedPageUncommitted = true;
  }
  return position;
}

export function planPagedTurn(
  host: NativeSnapAndMotionHost,
  direction: 1 | -1,
  hasAdjacentChapter: boolean,
): PagedStepPlan | null {
  const position = host.takeOverNativePaging();
  if (!position) return null;
  if (host.spreadLayout) host.viewportPort.ensureScrollWidth(host.spreadLayout.requiredScrollWidth);
  return planPagedStep(host.nativeSnapOffsets(), position, direction, hasAdjacentChapter);
}

export function motionWindowExposesNeighborColumn(host: NativeSnapAndMotionHost): boolean {
  const geometry = host.spreadGeometry;
  if (!geometry || geometry.columns !== 2) return false;
  if (geometry.spreadStep + 0.5 < host.iframe.clientWidth) return true;
  const area = host.spreadArea;
  return Boolean(
    area &&
      area.viewerBorderBoxWidth + 0.5 < host.iframe.clientWidth &&
      (area.marginLeftPx - geometry.gap > 0.5 || area.marginRightPx - geometry.gap > 0.5),
  );
}

export function isPageMotionAvailable(host: NativeSnapAndMotionHost): boolean {
  const wanted = host.slideMotionWanted || host.overlayMotion;
  return Boolean(
    host.motionWindowForeground &&
      wanted &&
      host.viewer &&
      !host.scrollMode &&
      !host.disposed &&
      host.pageMotionCapable() &&
      host.pageMotionUnsupportedKey !== host.snapOffsetsCache?.key &&
      (host.overlayMotion || !motionWindowExposesNeighborColumn(host)),
  );
}

export function isPageMotionIdle(host: Pick<NativeSnapAndMotionHost, "nativeSnapLivePage" | "pageMotion">): boolean {
  if (host.nativeSnapLivePage !== null) return false;
  const kind = host.pageMotion?.session.state.kind;
  return kind === undefined || kind === "idle" || kind === "disposed";
}

export function isPageMotionMoving(host: Pick<NativeSnapAndMotionHost, "nativeSnapLivePage" | "pageMotion">): boolean {
  if (host.nativeSnapLivePage != null) return true;
  const kind = host.pageMotion?.session?.state?.kind;
  return kind === "dragging" || kind === "settling" || kind === "external";
}

export function exitIdlePageMotionWindow(host: NativeSnapAndMotionHost): void {
  const motion = host.pageMotion;
  if (!motion || !motion.driver.active || motion.session.state.kind !== "idle") return;
  motion.driver.settleTo(motion.driver.read().position);
  host.syncExpectedPagedScroll();
  host.syncPageBackgroundSafe();
}

export function haltPageMotion(host: NativeSnapAndMotionHost): void {
  const motion = host.pageMotion;
  if (!motion || !motion.driver.active) return;
  motion.lease.endContact();
  motion.lease.moving();
  if (motion.session.state.kind === "idle") {
    host.exitIdlePageMotionWindow();
    return;
  }
  const sample = motion.session.halt();
  const rawPosition = sample?.position ?? motion.driver.read().position;
  const offsets = host.nativeSnapOffsets();
  const snapped = readSnapPosition(offsets, rawPosition);
  const position = snapped ? offsets[snapped.page] : rawPosition;
  motion.driver.settleTo(position);
  host.syncExpectedPagedScroll();
  host.pageMotionPendingChapter = null;
  if (host.pageMotionLivePage !== null) host.adoptedPageUncommitted = true;
  host.pageMotionLivePage = null;
  host.metrics.currentPage = snapped?.page ?? host.metrics.currentPage;
  host.syncPageBackgroundSafe();
}

export function disposePageMotion(host: NativeSnapAndMotionHost): void {
  host.pageMotion?.lease.dispose();
  host.haltPageMotion();
  host.pageMotion?.session.dispose();
  host.pageMotion = null;
}

export function setTurnMotion(host: NativeSnapAndMotionHost, mode: TurnMotionMode): void {
  const nextSlide = mode === "slide";
  const nextOverlay: OverlayMotion | null =
    mode === "cover" || mode === "flip" || mode === "curl" ? mode : null;
  if (
    host.slideMotionWanted === nextSlide &&
    host.overlayMotion === nextOverlay &&
    host.nativeSnapEnabled === nextSlide
  ) {
    return;
  }
  const driverModeChanged = host.slideMotionWanted !== nextSlide || host.overlayMotion !== nextOverlay;
  host.slideMotionWanted = nextSlide;
  host.overlayMotion = nextOverlay;
  host.nativeSnapEnabled = nextSlide;
  syncNativeSnapViewer(host);
  if (driverModeChanged) host.disposePageMotion();
  if ((nextSlide || nextOverlay) && host.isDisplayReady && !host.livePreview) host.prepareMotion();
}

export function setSnapshotBlocked(host: NativeSnapAndMotionHost, blocked: boolean): void {
  const next = Boolean(blocked);
  if (host.snapshotBlocked === next) return;
  host.snapshotBlocked = next;
  if (host.pageMotion?.driver instanceof CurlPageMotion) {
    host.pageMotion.driver.setSnapshotBlocked(next);
  }
}

export function setHasPhotoBackground(host: NativeSnapAndMotionHost, active: boolean): void {
  const next = Boolean(active);
  if (host.hasPhotoBackground === next) return;
  host.hasPhotoBackground = next;
  if (host.pageMotion?.driver instanceof CurlPageMotion) {
    host.pageMotion.driver.setHasPhotoBackground(next);
  }
}

export function setMotionWindowForeground(host: NativeSnapAndMotionHost, foreground: boolean): void {
  host.motionWindowForeground = foreground;
  if (!foreground) host.mediaPlayback?.stop();
  if (!foreground) host.disposePageMotion();
  else if (host.isDisplayReady && !host.livePreview) host.prepareMotion();
}

export function resolvedMotionCompanions(
  host: Pick<NativeSnapAndMotionHost, "motionCompanions">,
  offsets: readonly number[],
): MotionCompanion[] {
  if (!offsets.length) return [];
  return host.motionCompanions.map(({ page, ...companion }) => ({
    ...companion,
    origin: offsets[Math.max(0, Math.min(offsets.length - 1, page))],
  }));
}

export function positionCompanions(
  host: Pick<NativeSnapAndMotionHost, "flowProgression">,
  resolved: readonly MotionCompanion[],
  position: number,
): void {
  const sign = pageAxisSign(host.flowProgression);
  for (const companion of resolved) {
    companion.element.style.setProperty("transform", `translate3d(${sign * (companion.origin - position)}px, 0, 0)`);
  }
}

export function setMotionCompanions(
  host: NativeSnapAndMotionHost,
  companions: readonly PageCompanion[],
): void {
  host.motionCompanions = companions;
  const offsets = host.nativeSnapOffsets();
  const resolved = host.resolvedMotionCompanions(offsets);
  const motion = host.pageMotion;
  if (motion) {
    motion.driver.setCompanions(resolved);
    if (!host.overlayMotion) return;
  }
  host.positionCompanions(resolved, host.readPagedScroll());
}

export function reportPageMotionLivePage(host: NativeSnapAndMotionHost, page: number): void {
  if (page === (host.pageMotionLivePage ?? host.metrics.currentPage)) return;
  host.pageMotionLivePage = page;
  host.emit({ ...host.readyState(false, page), transient: true } as ChapterState);
}

export function pageMotionStarted(host: NativeSnapAndMotionHost, targetPage: number | null): void {
  if (host.pageMotion?.session.state.kind !== "idle") {
    host.pageMotion?.lease.moving();
  }
  host.closeFootnoteForNavigation();
  host.clearSearchHighlightForDocument();
  host.cancelPendingAnchorSample?.();
  if (targetPage !== null) host.reportPageMotionLivePage(targetPage);
}

export function commitPageMotion(host: NativeSnapAndMotionHost, page: number): void {
  const motion = host.pageMotion;
  if (!motion || !host.viewer) return;
  const previousPage = host.metrics.currentPage;
  const committedNewPosition = page !== previousPage || host.adoptedPageUncommitted;
  motion.driver.holdSettledAt(motion.session.offsetOf(page));
  if (!motion.driver.active) host.syncExpectedPagedScroll();
  motion.lease.settled();
  host.pageMotionLivePage = null;
  host.adoptedPageUncommitted = false;
  host.metrics.currentPage = page;
  host.scheduleAnchorSample();
  host.emit(host.readyState(false));
  if (committedNewPosition) host.notifyUserCommit();
  const pending = host.pageMotionPendingChapter;
  host.pageMotionPendingChapter = null;
  if (pending !== null && (pending === 1 ? page === motion.session.pageCount - 1 : page === 0)) {
    host.pageMotionChapterHandler?.(pending);
  }
  host.flushDeferredViewportReflow();
}

export function onPageMotionFault(host: NativeSnapAndMotionHost, error: unknown): void {
  console.warn("[reader] page motion fault", error);
  const motion = host.pageMotion;
  if (!motion) return;
  host.pageMotionUnsupportedKey = motion.key;
  const position = motion.driver.read().position;
  host.disposePageMotion();
  host.setPage(readSnapPosition(host.nativeSnapOffsets(), position)?.page ?? host.metrics.currentPage);
  host.flushDeferredViewportReflow();
}

export function ensurePageMotion(host: NativeSnapAndMotionHost): ActivePageMotionEntry | null {
  const viewer = host.viewer;
  if (!viewer || !host.pageMotionAvailable) return null;
  const offsets = host.nativeSnapOffsets();
  const key = host.snapOffsetsCache?.key ?? "";
  const existing = host.pageMotion;
  if (existing && existing.viewer === viewer && existing.key === key) return existing;
  host.disposePageMotion();
  if (offsets.length === 0 || key === host.pageMotionUnsupportedKey) return null;
  const step = offsets.length > 1 ? offsets[1] - offsets[0] : viewer.clientWidth;
  const uniform = offsets.every((value, index) => Math.abs(value - offsets[0] - index * step) <= 0.5);
  const columns = host.verticalMode
    ? host.effectiveColumns
    : Number.parseInt(host.contentDoc?.defaultView?.getComputedStyle(viewer).columnCount ?? "", 10);
  if (!(step > 0) || !uniform || !(columns >= 1)) {
    host.pageMotionUnsupportedKey = key;
    return null;
  }
  const start = host.readPagedScroll();
  const writeRest = (position: number): void => {
    if (host.disposed || host.viewer !== viewer) return;
    host.writePagedScroll(position);
    if (host.overlayMotion && host.motionCompanions?.length) {
      host.positionCompanions(host.resolvedMotionCompanions(offsets), position);
    }
  };
  const touchPaging = host.prefersTouchPaging();
  const OverlayDriver = host.overlayMotion === "curl" ? CurlPageMotion
    : host.overlayMotion === "flip" ? BookFlipPageMotion : CoverPageMotion;
  const driver: PageMotionSurfaceDriver = host.overlayMotion
    ? new OverlayDriver({
        iframe: host.iframe,
        layoutKey: () => `${host.getCurrentPath()}:${host.snapOffsetsCache?.key}`,
        sourceId: () => host.curlSourceId ?? 0,
        paintRevision: () => host.curlPaintRevision ?? 0,
        bumpPaintRevision: () => {
          if (typeof host.curlPaintRevision === "number") host.curlPaintRevision++;
        },
        snapshotBlocked: host.snapshotBlocked,
        hasPhotoBackground: host.hasPhotoBackground,
        viewer,
        offsets,
        step,
        columnsPerScreen: columns,
        progression: host.flowProgression,
        preview: (position) => {
          if (!host.disposed && host.viewer === viewer) host.previewPagedScroll(position);
        },
        writeRest,
        read: () => host.readPagedScroll(),
        onFault: (error) => host.onPageMotionFault(error),
      })
    : new TransformPageMotion(
        viewer,
        {
          offsets,
          step,
          columnsPerScreen: columns,
          progression: host.flowProgression,
          nativeVerticalFlow: Boolean(host.verticalMode),
          windowScreens: touchPaging && columns === 1 ? 3 : 5,
        },
        start,
        (error) => host.onPageMotionFault(error),
        writeRest,
      );
  const session = new PageMotionSession(
    driver,
    offsets,
    readSnapPosition(offsets, start)?.page ?? host.metrics.currentPage,
    (page) => host.commitPageMotion(page),
    (sample) => host.commitPageMotion(readSnapPosition(offsets, sample.position)?.page ?? 0),
    (distance, velocity) => (host.prefersTouchPaging() ? settlePlan(distance, velocity, step) : desktopSettlePlan(distance, step)),
  );
  const lease = new MotionWindowIdleLease(
    {
      after: (delay, callback) => setTimeout(callback, delay),
      cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
    {
      canExitIdleWindow: () =>
        !host.disposed &&
        host.viewer === viewer &&
        host.pageMotion?.session === session &&
        driver.active &&
        session.state.kind === "idle",
      exitIdleWindow: () => host.exitIdlePageMotionWindow(),
    },
    null,
  );
  host.pageMotion = { session, driver, lease, key, viewer };
  if (host.motionCompanions?.length) driver.setCompanions(host.resolvedMotionCompanions(offsets));
  return host.pageMotion;
}

export function motionTurn(
  host: NativeSnapAndMotionHost,
  direction: MotionDirection,
  inputId: number,
  hasAdjacentChapter: boolean,
): "moving" | "chapter" | "book-edge" | "reserved" | "duplicate" | "unavailable" {
  const motion = host.ensurePageMotion();
  if (!motion) return "unavailable";
  if (host.pageMotionPendingChapter !== direction) host.pageMotionPendingChapter = null;
  const result = motion.session.turn(inputId, direction);
  if (host.pageMotion !== motion) return "unavailable";
  if (result.kind === "moving") {
    host.pageMotionStarted(result.targetPage);
    return "moving";
  }
  if (result.kind === "boundary") {
    if (!hasAdjacentChapter) return "book-edge";
    if (result.settled) return "chapter";
    host.pageMotionPendingChapter = direction;
    if (host.settings.preloadNextChapter && host.settings.seamlessChapterTurn) motion.driver.expediteLanding();
    return "reserved";
  }
  return result.kind === "duplicate" ? "duplicate" : "unavailable";
}

export function motionBeginDrag(host: NativeSnapAndMotionHost, direction: MotionDirection): number | null {
  const motion = host.ensurePageMotion();
  if (!motion) return null;
  const state = motion.session.state;
  if (state.kind === "idle") {
    const position = readSnapPosition(host.nativeSnapOffsets(), motion.session.read().position);
    if (position && position.aligned && (direction === 1 ? position.atEnd : position.atStart)) return null;
  }
  host.pageMotionPendingChapter = null;
  const result = motion.session.beginDrag(direction);
  if (result.kind !== "dragging") return null;
  const offsets = host.nativeSnapOffsets();
  host.pageMotionDragBase = offsets.length > 0
    ? Math.max(offsets[0], Math.min(offsets[offsets.length - 1], result.sample.position))
    : result.sample.position;
  host.pageMotionStarted(null);
  return result.ticket;
}

export function motionDrag(host: NativeSnapAndMotionHost, ticket: number, dx: number): void {
  const motion = host.pageMotion;
  if (!motion) return;
  motion.session.drag(ticket, host.pageMotionDragBase - dx);
}

export function motionRelease(
  host: NativeSnapAndMotionHost,
  ticket: number,
  direction: -1 | 0 | 1,
  velocity: number | null,
): boolean {
  const motion = host.pageMotion;
  if (!motion) return false;
  const state = motion.session.state;
  if (state.kind !== "dragging" || state.ticket !== ticket) return false;
  const result = motion.session.releaseDrag(ticket, state.originPage + direction, velocity);
  if (result?.kind === "moving") host.reportPageMotionLivePage(result.targetPage);
  return result !== null;
}

export function prepareMotion(host: NativeSnapAndMotionHost, touchContact = false): void {
  const motion = host.ensurePageMotion();
  if (!motion) return;
  if (touchContact) {
    motion.lease.beginContact();
    motion.driver.setMotionContact?.(true);
  }
  if (motion.session.state.kind === "idle" && !motion.driver.active) {
    motion.driver.write(motion.driver.read().position);
  }
  if (!touchContact) motion.lease.settled();
  host.syncPageBackgroundSafe();
}

export function endMotionContact(host: Pick<NativeSnapAndMotionHost, "pageMotion">): void {
  host.pageMotion?.lease.endContact();
  host.pageMotion?.driver.setMotionContact?.(false);
}

export function getCurlSource(
  host: Pick<NativeSnapAndMotionHost, "viewer" | "flowProgression" | "readPagedScroll"> &
    Partial<Pick<NativeSnapAndMotionHost, "motionCompanions" | "metrics" | "curlSourceId" | "curlPaintRevision" | "snapOffsetsCache" | "getCurrentPath" | "nativeSnapOffsets">>,
  pageIndex?: number,
): CurlPageSource | null {
  if (!host.viewer) return null;
  let offset = host.readPagedScroll();
  let targetPage = host.metrics?.currentPage;
  if (pageIndex !== undefined && typeof host.nativeSnapOffsets === "function") {
    const offsets = host.nativeSnapOffsets();
    if (offsets.length > 0) {
      const clamped = Math.max(0, Math.min(offsets.length - 1, pageIndex));
      offset = offsets[clamped];
      targetPage = clamped;
    }
  }
  const companion = host.motionCompanions?.find(item => item.page === targetPage)?.leaf;
  const layoutKey = host.getCurrentPath && host.snapOffsetsCache?.key !== undefined
    ? `${host.getCurrentPath()}:${host.snapOffsetsCache.key}`
    : undefined;
  return {
    viewer: host.viewer,
    progression: host.flowProgression,
    offset,
    ...(host.curlSourceId ? { sourceId: host.curlSourceId } : {}),
    ...(host.curlPaintRevision !== undefined ? { paintRevision: host.curlPaintRevision } : {}),
    ...(layoutKey !== undefined ? { layoutKey } : {}),
    companion,
  };
}

export function takeChapterSeamSheet(
  host: Pick<NativeSnapAndMotionHost, "ensurePageMotion" | "pageMotion">,
  source?: CurlPageSource,
  options?: { readonly cacheOnly?: boolean },
): ChapterSeamCurlSheet | null {
  const motion = host.ensurePageMotion();
  const driver = motion?.driver;
  return driver instanceof CurlPageMotion ? driver.takeChapterSeamSheet(source, options) : null;
}
