import { archiveHref, resolveArchiveHref } from "../../core/archiveReferences";
import { isExternalUrl, isFragmentOnly } from "../../core/paths";
import type { PrecomputedChapterProjection } from "../../features/chapter-pipeline";
import { getFootnoteHoverAnchor, isFootnoteLink, resolveFootnote, type FootnoteInfo } from "../footnotes";
import { footnoteTypography } from "../footnoteTypography";
import type { FootnoteHoverGate } from "../footnoteHoverGate";
import type { ResourceServer } from "../resources";
import { clearDocumentSelection, isSelectAllShortcut } from "../selectionGuard";
import {
  continuousWheelPixels,
  nextWheelTarget,
  scrollByViewportCommand,
  scrollMaxTop,
  type ScrollMetrics,
} from "../scrollLayout";
import { dampedScrollStep, WheelInputClassifier } from "../dampedScroll";
import { imageRequestFromTarget, isImageBlankAtPoint } from "../imageActivation";
import type { CompiledTextProjection } from "../textProjection/compile";
import {
  projectFootnoteDisplay,
  projectFootnoteDisplayFromPrecomputed,
} from "../textProjection/footnoteProjection";
import {
  getFragmentNavigation,
  syncFragmentHash,
  type ChapterState,
  type ExternalScrollAdapter,
  type FootnotePayload,
  type ImageActivationPayload,
  type ReaderEndText,
  type WithinChapterNavigationOptions,
} from "./helpers";

export interface InputAndFootnotesHost {
  iframe: HTMLIFrameElement;
  viewer: HTMLElement | null;
  contentDoc: Document | null;
  disposed: boolean;
  _currentPath: string;
  server: ResourceServer;
  readonly scrollMode: boolean;
  step: number;
  continuousBleedPx: number;
  lastState: ChapterState;
  hasNextChapter: boolean;
  hasPrevChapter: boolean;
  endText: ReaderEndText;
  routeLinksToHost: boolean;

  externalScroll?: ExternalScrollAdapter;
  externalScrollOwnershipRestore: (() => void) | null;
  wheelClassifier?: WheelInputClassifier;
  wheelAcc: number;
  scrollWheelAcc: number;
  scrollWheelResetTimer: number | undefined;
  lockedReverseDir: 1 | -1 | 0;
  reverseLockUntil: number;
  sameDirThrottleUntil: number;
  pendingWheelTarget: number | null;
  scrollAnimFrame: number | null;
  isProjectingScroll: boolean;
  lastScrollTop: number;

  lastFootnoteEl: HTMLElement | null;
  lastFootnoteInfo: FootnoteInfo | null;
  footnotePinned: boolean;
  footnoteHoverGate: FootnoteHoverGate;
  activeCompiledTextProjection: CompiledTextProjection | null;
  precomputedTextProjection: PrecomputedChapterProjection | null;

  onNavigate?: (href: string) => void;
  onBeforeInternalNavigate?: (href: string) => void;
  onInternalNavigationSettled?: () => void;
  onWheelNavigate?: (dir: 1 | -1) => void;
  onKeyNavigate?: (dir: 1 | -1, key?: string) => void;
  onFootnote?: (payload: FootnotePayload) => void;
  onFootnoteClose?: () => void;
  onExternalLink?: (url: string) => void;
  onImageActivation?: (image: ImageActivationPayload) => void;

  scrollMetrics(): ScrollMetrics;
  syncScrollMetrics(capture: boolean): void;
  cancelScrollAnimation(): void;
  closeFootnoteForNavigation(): void;
  clearSearchHighlightForDocument(): void;
  prefersTouchPaging(): boolean;
  footnoteOpen(): boolean;
  resetFootnote(options: { notify: boolean; forceNotify?: boolean }): void;
  showFootnote(a: HTMLAnchorElement, info: FootnoteInfo, pinned: boolean): void;
  activateImage(target: Element | null, point: MouseEvent): boolean;
  imageCandidate(target: Element): Element | null;
  jumpToAnchor(anchor: string): void;
  getWithinChapterFragmentPage(fragmentValue: string): { hash: string; page: number; lane?: 0 | 1 } | null;
  navigateWithinCurrentChapter(options?: WithinChapterNavigationOptions): boolean;
  scrollByDelta(deltaY: number): void;
}

export function applyPaginatorExternalScrollOwnership(host: InputAndFootnotesHost): void {
  const viewer = host.viewer;
  if (!viewer) return;
  if (!host.externalScroll) {
    restorePaginatorExternalScrollOwnership(host);
    return;
  }
  if (!host.externalScrollOwnershipRestore) {
    const value = viewer.style.getPropertyValue("overflow-y");
    const priority = viewer.style.getPropertyPriority("overflow-y");
    host.externalScrollOwnershipRestore = () => {
      if (value) viewer.style.setProperty("overflow-y", value, priority);
      else viewer.style.removeProperty("overflow-y");
    };
  }
  viewer.style.setProperty("overflow-y", "hidden", "important");
}

export function restorePaginatorExternalScrollOwnership(
  host: Pick<InputAndFootnotesHost, "externalScrollOwnershipRestore">,
): void {
  host.externalScrollOwnershipRestore?.();
  host.externalScrollOwnershipRestore = null;
}

export function cancelPaginatorScrollAnimation(
  host: Pick<InputAndFootnotesHost, "scrollAnimFrame" | "pendingWheelTarget" | "contentDoc">,
): void {
  if (typeof host.scrollAnimFrame === "number") {
    const win = host.contentDoc?.defaultView ?? (typeof window !== "undefined" ? window : null);
    win?.cancelAnimationFrame?.(host.scrollAnimFrame);
    host.scrollAnimFrame = null;
  }
  host.pendingWheelTarget = null;
}

export function scrollPaginatorByViewport(host: InputAndFootnotesHost, direction: 1 | -1): boolean {
  if (!host.scrollMode || !host.viewer) return false;
  host.cancelScrollAnimation();
  const moved = scrollByViewportCommand(direction, host.scrollMetrics(), host.viewer.scrollTop);
  if (moved.scrollTop === host.viewer.scrollTop) return false;
  host.closeFootnoteForNavigation();
  host.clearSearchHighlightForDocument();
  host.viewer.scrollTop = moved.scrollTop;
  host.syncScrollMetrics(true);
  return true;
}

export function scrollPaginatorToStart(host: InputAndFootnotesHost): void {
  if (!host.scrollMode || !host.viewer) return;
  host.cancelScrollAnimation();
  host.closeFootnoteForNavigation();
  host.clearSearchHighlightForDocument();
  host.viewer.scrollTop = 0;
  host.syncScrollMetrics(true);
}

export function scrollPaginatorToEnd(host: InputAndFootnotesHost): void {
  if (!host.scrollMode || !host.viewer) return;
  host.cancelScrollAnimation();
  host.closeFootnoteForNavigation();
  host.clearSearchHighlightForDocument();
  host.viewer.scrollTop = scrollMaxTop(host.scrollMetrics());
  host.syncScrollMetrics(true);
}

export function scrollPaginatorByDelta(host: InputAndFootnotesHost, deltaY: number): void {
  if (!host.scrollMode || !host.viewer || deltaY === 0) return;
  const metrics = host.scrollMetrics();
  const maxTop = scrollMaxTop(metrics);
  const target = nextWheelTarget(host.viewer.scrollTop, host.pendingWheelTarget, deltaY, maxTop);
  if (target === host.viewer.scrollTop && host.pendingWheelTarget === null) return;

  const win = host.contentDoc?.defaultView;
  const raf = win?.requestAnimationFrame?.bind(win);
  if (!raf) {
    host.cancelScrollAnimation();
    host.viewer.scrollTop = target;
    host.syncScrollMetrics(true);
    return;
  }

  host.pendingWheelTarget = target;
  if (typeof host.scrollAnimFrame === "number") return;

  const startNow = typeof win?.performance?.now === "function" ? win.performance.now() : null;
  let lastTime: number | null = startNow !== null && Number.isFinite(startNow) ? startNow : null;
  const step = (now: number): void => {
    if (!host.viewer || host.pendingWheelTarget === null) {
      host.scrollAnimFrame = null;
      host.pendingWheelTarget = null;
      return;
    }
    const elapsed =
      lastTime !== null && Number.isFinite(now) && now > lastTime && now - lastTime <= 100
        ? now - lastTime
        : null;
    lastTime = now;
    const current = host.viewer.scrollTop;
    const result = dampedScrollStep({
      current,
      target: host.pendingWheelTarget,
      deltaMs: elapsed,
    });
    host.viewer.scrollTop = result.position;
    if (result.settled) {
      host.scrollAnimFrame = null;
      host.pendingWheelTarget = null;
    } else {
      host.scrollAnimFrame = raf(step);
    }
    host.syncScrollMetrics(true);
  };

  host.scrollAnimFrame = raf(step);
}

export function isPaginatorAtScrollBoundary(host: InputAndFootnotesHost, direction: 1 | -1): boolean {
  if (!host.scrollMode || !host.viewer) return false;
  return scrollByViewportCommand(direction, host.scrollMetrics(), host.viewer.scrollTop).atBoundary;
}

export function projectPaginatorContinuousScroll(host: InputAndFootnotesHost, innerTop: number): void {
  if (!host.viewer) return;
  host.cancelScrollAnimation();
  host.isProjectingScroll = true;
  host.viewer.scrollTop = innerTop;
  host.lastScrollTop = innerTop;
  host.isProjectingScroll = false;
}

export function setPaginatorEndText(host: InputAndFootnotesHost, text: ReaderEndText): void {
  if (text.title === host.endText.title && text.hint === host.endText.hint) return;
  host.endText = { title: text.title, hint: text.hint };
  const existing = host.viewer?.querySelector?.('[data-reader="chapter-end"]');
  if (!existing) return;
  const title = existing.querySelector(".chapter-end-divider > span");
  const hint = existing.querySelector(".chapter-end-hint");
  if (title) title.textContent = host.endText.title;
  if (hint) hint.textContent = host.endText.hint;
}

export function renderPaginatorScrollChapterEnd(host: InputAndFootnotesHost): boolean {
  if (
    !host.scrollMode ||
    !host.contentDoc ||
    !host.viewer ||
    typeof host.viewer.querySelector !== "function" ||
    typeof host.contentDoc.createElement !== "function"
  ) {
    return false;
  }
  const existing = host.viewer.querySelector('[data-reader="chapter-end"]');
  if (host.hasNextChapter) {
    if (!existing) return false;
    existing.remove();
    return true;
  }
  if (existing && existing === host.viewer.lastElementChild) {
    const title = existing.querySelector(".chapter-end-divider > span");
    const hint = existing.querySelector(".chapter-end-hint");
    if (title?.textContent === host.endText.title && hint?.textContent === host.endText.hint) {
      return false;
    }
  }
  if (existing) existing.remove();

  const endEl = host.contentDoc.createElement("div");
  endEl.className = "reader-chapter-end";
  endEl.setAttribute("data-reader", "chapter-end");

  const divider = host.contentDoc.createElement("div");
  divider.className = "chapter-end-divider";
  const span = host.contentDoc.createElement("span");
  span.textContent = host.endText.title;
  divider.appendChild(span);
  endEl.appendChild(divider);

  const hint = host.contentDoc.createElement("div");
  hint.className = "chapter-end-hint";
  hint.textContent = host.endText.hint;
  endEl.appendChild(hint);

  host.viewer.appendChild(endEl);
  return true;
}

export function handlePaginatorKey(host: InputAndFootnotesHost, e: KeyboardEvent): void {
  if ((e.target as Element | null)?.closest?.("audio,video,[data-reader-media-player]")) return;
  if (isSelectAllShortcut(e)) {
    e.preventDefault();
    clearDocumentSelection(host.contentDoc);
    return;
  }
  if (host.externalScroll) {
    const k = e.key;
    if (k === "PageDown" || k === " ") {
      e.preventDefault();
      host.externalScroll.onViewportStep(1);
    } else if (k === "PageUp") {
      e.preventDefault();
      host.externalScroll.onViewportStep(-1);
    } else if (k === "ArrowDown") {
      e.preventDefault();
      host.externalScroll.onWheelPixels(40);
    } else if (k === "ArrowUp") {
      e.preventDefault();
      host.externalScroll.onWheelPixels(-40);
    }
    return;
  }
  if (host.scrollMode) {
    const k = e.key;
    if (k === "PageDown" || k === " ") {
      e.preventDefault();
      host.onKeyNavigate?.(1);
    } else if (k === "PageUp") {
      e.preventDefault();
      host.onKeyNavigate?.(-1);
    }
    return;
  }
  const k = e.key;
  if (k === "ArrowRight" || k === "PageDown" || k === " ") {
    e.preventDefault();
    host.onKeyNavigate?.(1, k);
  } else if (k === "ArrowLeft" || k === "PageUp") {
    e.preventDefault();
    host.onKeyNavigate?.(-1, k);
  }
}

export function armPaginatorScrollWheelReset(host: InputAndFootnotesHost): void {
  if (host.scrollWheelResetTimer !== undefined) {
    globalThis.clearTimeout(host.scrollWheelResetTimer);
  }
  host.scrollWheelResetTimer = globalThis.setTimeout(() => {
    host.scrollWheelAcc = 0;
    host.scrollWheelResetTimer = undefined;
  }, 500) as unknown as number;
}

export function resetPaginatorWheelAccumulator(
  host: Pick<InputAndFootnotesHost, "wheelAcc" | "scrollWheelAcc" | "scrollWheelResetTimer">,
): void {
  host.wheelAcc = 0;
  host.scrollWheelAcc = 0;
  if (host.scrollWheelResetTimer !== undefined) {
    globalThis.clearTimeout(host.scrollWheelResetTimer);
    host.scrollWheelResetTimer = undefined;
  }
}

export function handlePaginatorWheel(host: InputAndFootnotesHost, e: WheelEvent): void {
  if ((e.target as Element | null)?.closest?.("audio,video,[data-reader-media-player]")) return;
  if (e.ctrlKey || e.metaKey) return;
  if (host.externalScroll) {
    if (!host.viewer || e.deltaY === 0) return;
    if ((host.wheelClassifier ??= new WheelInputClassifier()).shouldUseNativeScroll(e)) return;
    const deltaY = continuousWheelPixels(
      e.deltaY,
      e.deltaMode,
      28,
      Math.max(1, (host.viewer?.clientHeight ?? 600) - 2 * host.continuousBleedPx),
    );
    e.preventDefault();
    host.externalScroll.onWheelPixels(deltaY);
    return;
  }
  if (host.scrollMode) {
    if (!host.viewer || e.deltaY === 0) return;
    if (host.lastState.status === "loading" || host.lastState.status === "measuring") return;

    const metrics = host.scrollMetrics();
    const maxTop = scrollMaxTop(metrics);
    const currentTop = host.viewer.scrollTop;
    const deltaY =
      e.deltaMode === 1
        ? e.deltaY * 28
        : e.deltaMode === 2
          ? e.deltaY * Math.max(1, host.viewer.clientHeight - 2 * host.continuousBleedPx)
          : e.deltaY;
    const nativeTrackpad = (host.wheelClassifier ??= new WheelInputClassifier()).shouldUseNativeScroll(e);

    if (deltaY > 0) {
      if (currentTop < maxTop - 2) {
        host.scrollWheelAcc = 0;
        if (nativeTrackpad) {
          host.cancelScrollAnimation();
          return;
        }
        host.scrollByDelta(deltaY);
        e.preventDefault();
        return;
      }
      host.cancelScrollAnimation();
      if (!host.hasNextChapter || (host.lockedReverseDir === 1 && Date.now() < host.reverseLockUntil) || Date.now() < host.sameDirThrottleUntil) {
        host.scrollWheelAcc = 0;
        return;
      }
      armPaginatorScrollWheelReset(host);
      host.scrollWheelAcc += deltaY;
      if (host.scrollWheelAcc >= 160) {
        host.scrollWheelAcc = 0;
        host.lockedReverseDir = -1;
        host.reverseLockUntil = Date.now() + 250;
        host.sameDirThrottleUntil = Date.now() + 150;
        if (host.scrollWheelResetTimer !== undefined) {
          globalThis.clearTimeout(host.scrollWheelResetTimer);
          host.scrollWheelResetTimer = undefined;
        }
        e.preventDefault();
        host.onWheelNavigate?.(1);
      }
    } else {
      if (currentTop > 2) {
        host.scrollWheelAcc = 0;
        if (nativeTrackpad) {
          host.cancelScrollAnimation();
          return;
        }
        host.scrollByDelta(deltaY);
        e.preventDefault();
        return;
      }
      host.cancelScrollAnimation();
      if (!host.hasPrevChapter || (host.lockedReverseDir === -1 && Date.now() < host.reverseLockUntil) || Date.now() < host.sameDirThrottleUntil) {
        host.scrollWheelAcc = 0;
        return;
      }
      armPaginatorScrollWheelReset(host);
      host.scrollWheelAcc += deltaY;
      if (host.scrollWheelAcc <= -160) {
        host.scrollWheelAcc = 0;
        host.lockedReverseDir = 1;
        host.reverseLockUntil = Date.now() + 250;
        host.sameDirThrottleUntil = Date.now() + 150;
        if (host.scrollWheelResetTimer !== undefined) {
          globalThis.clearTimeout(host.scrollWheelResetTimer);
          host.scrollWheelResetTimer = undefined;
        }
        e.preventDefault();
        host.onWheelNavigate?.(-1);
      }
    }
    return;
  }

  if (e.deltaY === 0) return;
  const pageDeltaY =
    e.deltaMode === 1
      ? e.deltaY * 28
      : e.deltaMode === 2
        ? e.deltaY * Math.max(1, host.viewer?.clientHeight ?? 600)
        : e.deltaY;
  host.wheelAcc += pageDeltaY;
  const threshold = 80;
  if (host.wheelAcc >= threshold) {
    host.wheelAcc = 0;
    e.preventDefault();
    host.onWheelNavigate?.(1);
  } else if (host.wheelAcc <= -threshold) {
    host.wheelAcc = 0;
    e.preventDefault();
    host.onWheelNavigate?.(-1);
  }
}

export function handlePaginatorLinkClick(host: InputAndFootnotesHost, e: Event): void {
  const target = e.target as Element | null;
  if (!target || typeof target.closest !== "function") return;
  if (target.closest("audio,video,[data-reader-media-player]")) {
    if (target.closest("a[href]")) e.preventDefault();
    return;
  }
  const a = target.closest<HTMLAnchorElement>("a");
  if (!a) return;
  const href = (a.getAttribute("href") ?? "").trim();
  if (!href) return;
  if ((e as MouseEvent).detail !== 0 && isImageBlankAtPoint(target, e as MouseEvent)) {
    e.preventDefault();
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  if (isExternalUrl(href) || href.startsWith("//")) {
    const url = href.startsWith("//") ? `https:${href}` : href;
    if (/^(https?|mailto|tel):/i.test(url)) host.onExternalLink?.(url);
    return;
  }
  if (isFootnoteLink(a) && host.contentDoc) {
    const info = resolveFootnote(host.contentDoc, a);
    if (info) {
      if (host.prefersTouchPaging()) {
        if (host.footnoteOpen() && host.lastFootnoteEl === a) {
          host.resetFootnote({ notify: true });
          return;
        }
        host.showFootnote(a, info, false);
        return;
      }
      if (host.footnotePinned && host.lastFootnoteEl === a) {
        host.resetFootnote({ notify: true });
        return;
      }
      host.showFootnote(a, info, true);
      return;
    }
  }
  if (host.activateImage(target, e as MouseEvent)) return;
  if (host.routeLinksToHost && host._currentPath) {
    const fragment = isFragmentOnly(href) ? getFragmentNavigation(href) : null;
    const local = fragment
      ? { path: host._currentPath, anchor: fragment.anchor }
      : resolveArchiveHref(host.server.archiveReferences, host._currentPath, href);
    if (!local.path) return;
    const destination = archiveHref(host.server.archiveReferences, local.path, local.anchor);
    host.onBeforeInternalNavigate?.(destination);
    host.onNavigate?.(destination);
    return;
  }
  if (isFragmentOnly(href)) {
    const fragment = getFragmentNavigation(href);
    if (fragment) {
      const targetEl = host.contentDoc?.getElementById(fragment.anchor);
      if (!targetEl || !host.viewer || host.step <= 0) {
        syncFragmentHash(host.iframe.contentWindow, fragment.hash);
        return;
      }
      host.onBeforeInternalNavigate?.(href);
      syncFragmentHash(host.iframe.contentWindow, fragment.hash);
      host.jumpToAnchor(fragment.anchor);
      host.onInternalNavigationSettled?.();
    } else if (href === "#" && host.lastState.status === "ready") {
      if (host.navigateWithinCurrentChapter({ fragment: "" })) {
        host.onInternalNavigationSettled?.();
      }
    }
    return;
  }
  const { path: resolved, anchor } = resolveArchiveHref(host.server.archiveReferences, host._currentPath, href);
  if (!resolved) return;
  const destination = archiveHref(host.server.archiveReferences, resolved, anchor);
  if (resolved === host._currentPath) {
    const fragmentPage = anchor ? host.getWithinChapterFragmentPage(anchor) : null;
    if (anchor ? !fragmentPage : host.lastState.status !== "ready") return;
    host.onBeforeInternalNavigate?.(destination);
    const navigated = host.navigateWithinCurrentChapter(anchor ? { fragment: anchor } : { toStart: true });
    if (navigated) host.onInternalNavigationSettled?.();
    return;
  }
  host.onBeforeInternalNavigate?.(destination);
  host.onNavigate?.(destination);
}

export function showPaginatorFootnote(
  host: InputAndFootnotesHost,
  a: HTMLAnchorElement,
  info: FootnoteInfo,
  pinned: boolean,
): void {
  host.lastFootnoteEl = a;
  host.lastFootnoteInfo = info;
  host.footnotePinned = pinned;
  host.footnoteHoverGate.show(pinned);
  const typography = footnoteTypography(info, a, {
    isAllowedFontUrl: (url) => host.server.ownsResourceUrl(url),
  });
  const display = typography ? { ...info, html: typography.html } : info;
  const projected = host.contentDoc
    ? host.activeCompiledTextProjection
      ? projectFootnoteDisplay(display, host.activeCompiledTextProjection, host.contentDoc)
      : host.precomputedTextProjection
        ? projectFootnoteDisplayFromPrecomputed(display, host.precomputedTextProjection, host.contentDoc)
        : null
    : null;
  const r = a.getBoundingClientRect();
  host.onFootnote?.({
    text: projected?.text ?? info.text,
    html: projected?.html ?? display.html,
    fontFaceCss: typography?.fontFaceCss,
    pinned,
    rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
  });
}

export function handlePaginatorFootnoteHoverIn(host: InputAndFootnotesHost, e: Event): void {
  if (host.footnotePinned || host.prefersTouchPaging()) return;
  const doc = host.contentDoc;
  const a = getFootnoteHoverAnchor(e.target, doc);
  if (!a || !doc) return;
  host.footnoteHoverGate.markerEnter();
  if (host.lastFootnoteEl === a && host.footnoteHoverGate.isVisible()) return;
  const info = resolveFootnote(doc, a);
  if (info) host.showFootnote(a, info, false);
}

export function handlePaginatorFootnoteHoverOut(host: InputAndFootnotesHost, e: MouseEvent): void {
  if (host.footnotePinned || host.prefersTouchPaging()) return;
  const a = (e.target as Element | null)?.closest<HTMLAnchorElement>("a");
  if (!a || !isFootnoteLink(a)) return;
  const rel = e.relatedTarget as Node | null;
  if (rel && a.contains(rel)) return;
  host.footnoteHoverGate.markerLeave();
}

export function handlePaginatorDocClick(host: InputAndFootnotesHost, e: Event): void {
  const target = e.target as Element | null;
  const a = target?.closest<HTMLAnchorElement>("a");
  if (a && isFootnoteLink(a)) return;
  if (!a && host.activateImage(target, e as MouseEvent)) return;
  if (host.prefersTouchPaging()) {
    if (host.footnoteOpen() && !host.footnotePinned) host.resetFootnote({ notify: true });
    return;
  }
  if (!host.footnotePinned) return;
  host.resetFootnote({ notify: true });
}

export function findPaginatorImageCandidate(target: Element): Element | null {
  const tag = (target.tagName ?? "").toLowerCase();
  if (tag === "img" || tag === "image") return target;
  if (tag === "svg") {
    const imageChild = target.querySelector(":scope > image");
    if (imageChild) return imageChild;
  }
  const innerImg = target.closest?.("img, image");
  if (innerImg) return innerImg;
  return null;
}

export function activatePaginatorImage(
  host: InputAndFootnotesHost,
  target: Element | null,
  point: MouseEvent,
): boolean {
  if (!host.contentDoc || !host.onImageActivation || host.disposed || !target) return false;
  const candidate = host.imageCandidate(target);
  if (!candidate) return false;
  const request = imageRequestFromTarget(candidate, host._currentPath, point.detail === 0 ? undefined : point);
  if (!request) return false;
  const linkHref = request.linkHref ?? "";
  host.onImageActivation({
    src: request.src,
    alt: request.alt,
    naturalWidth: request.naturalWidth,
    naturalHeight: request.naturalHeight,
    chapterPath: host._currentPath,
    linkHref: linkHref || undefined,
    gallery: request.gallery,
  });
  return true;
}

export function isPaginatorFootnoteOpen(
  host: Pick<InputAndFootnotesHost, "footnotePinned" | "footnoteHoverGate">,
): boolean {
  return host.footnotePinned || host.footnoteHoverGate.isVisible();
}

export function resetPaginatorFootnote(
  host: Pick<
    InputAndFootnotesHost,
    "footnotePinned" | "footnoteHoverGate" | "lastFootnoteEl" | "lastFootnoteInfo" | "onFootnoteClose"
  >,
  options: { notify: boolean; forceNotify?: boolean },
): void {
  const wasOpen = host.footnotePinned || Boolean(host.footnoteHoverGate?.isVisible());
  if (host.footnoteHoverGate) {
    host.footnotePinned = false;
    host.lastFootnoteEl = null;
    host.lastFootnoteInfo = null;
    host.footnoteHoverGate.reset();
  }
  if (options.notify && (wasOpen || options.forceNotify)) host.onFootnoteClose?.();
}

export function pinPaginatorFootnote(host: InputAndFootnotesHost): void {
  const a = host.lastFootnoteEl;
  const info = host.lastFootnoteInfo;
  if (host.footnotePinned || !host.footnoteOpen() || !a || !info) return;
  if (!host.contentDoc?.contains(a)) return;
  host.showFootnote(a as HTMLAnchorElement, info, true);
}

export function setPaginatorFootnoteOverlayHover(
  host: Pick<InputAndFootnotesHost, "footnoteHoverGate">,
  over: boolean,
): void {
  if (over) host.footnoteHoverGate.overlayEnter();
  else host.footnoteHoverGate.overlayLeave();
}

export function getPaginatorFootnoteMarkerRect(
  host: Pick<InputAndFootnotesHost, "footnotePinned" | "footnoteHoverGate" | "lastFootnoteEl" | "contentDoc">,
): { left: number; top: number; right: number; bottom: number } | null {
  if (!(host.footnotePinned || host.footnoteHoverGate.isVisible())) return null;
  if (!host.lastFootnoteEl || !host.contentDoc?.contains(host.lastFootnoteEl)) return null;
  const r = host.lastFootnoteEl.getBoundingClientRect();
  if (![r.left, r.top, r.right, r.bottom].every(Number.isFinite)) return null;
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}
