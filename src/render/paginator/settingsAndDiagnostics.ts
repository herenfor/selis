import {
  getChapterPipelineClient,
  mergePrecomputedEntries,
  type PrecomputedChapterProjection,
} from "../../features/chapter-pipeline";
import type { InteractionIdleGate } from "../../features/reader-runtime/interactionIdleGate";
import {
  buildFontFallbackCss,
  buildOverrideCss,
  buildUserCss,
  fontFallbackCssChanged,
  overrideStylesheetChanged,
} from "../sanitize";
import { classifySettingsUpdate } from "../settingsUpdatePolicy";
import type { ReaderSettings, Theme } from "../settings";
import { createReaderTheme, type ReaderThemeController } from "../readerTheme";
import { buildNoteHighlightCss, writeNoteHighlightStyle, type NoteHighlightGroup } from "../noteHighlights";
import { collectVisibleTextNodes, type VisibleTextIndex } from "../textAnchor";
import type { CompiledTextProjection } from "../textProjection/compile";
import { isProjectionExcludedTextNode, type TextProjectionSession } from "../textProjection/session";
import type { TextProjectionPreferences } from "../textProjection/types";
import type { VisibilityGate } from "../displayGate";
import type { SnapPosition } from "../nativeSnapPosition";
import type { VerticalWritingMode } from "../basicVertical";
import type { ActivePageMotionEntry } from "./nativeSnapAndMotion";
import {
  cloneDisplayTarget,
  cloneExactTextHits,
  cloneSearchOccurrence,
  type ChapterState,
  type LoadOptions,
  type ReaderNoteForPaginator,
  type ReadingAnchor,
  type SearchHighlightTarget,
} from "./helpers";

export interface SettingsAndDiagnosticsHost {
  iframe: HTMLIFrameElement;
  viewer: HTMLElement | null;
  contentDoc: Document | null;
  disposed: boolean;
  isDisplayReady: boolean;
  readonly currentPath: string;
  readonly scrollMode: boolean;
  settings: ReaderSettings;
  step: number;
  pageWidth: number;
  metrics: { pageCount: number; currentPage: number };
  lastState: ChapterState;
  lastScrollTop: number;
  loadSeq: number;
  displayReadySeq: number;
  reflowSeq: number;
  recomputeRetries: number;
  verticalMode: VerticalWritingMode | null;

  anchor: ReadingAnchor | null;
  anchorPath: string | undefined;
  pendingAnchorFrame: number | null;
  pendingRestoreAnchor: ReadingAnchor | null;
  pendingFallbackPage: number | null;

  themeController: ReaderThemeController | null;
  notes?: readonly ReaderNoteForPaginator[];
  noteHighlightGroups: NoteHighlightGroup<ReaderNoteForPaginator>[];
  noteHighlightsApplied?: boolean;
  searchHighlightTarget: SearchHighlightTarget | null;

  textIndex: VisibleTextIndex | null;
  textProjectionPreferences: TextProjectionPreferences;
  textProjectionSession: TextProjectionSession | null;
  activeCompiledTextProjection: CompiledTextProjection | null;
  precomputedTextProjection: PrecomputedChapterProjection | null;

  pageMotion: ActivePageMotionEntry | null;
  chapterFill: LoadOptions["chapterFill"] | null;
  fillViewport: { width: number; height: number } | null;

  measuringViewport: { loadSeq: number; width: number; height: number } | null;
  reflowMeasureController: AbortController | null;
  deferredViewportReflowLoadSeq: number;
  deferredContentReflowLoadSeq: number;
  viewportReflowTimer: number | undefined;
  frameResizeTimer: number | undefined;
  reflowTimer: number | undefined;

  backgroundIdleGate: InteractionIdleGate | null;
  backgroundHandoff: boolean;
  backgroundGateWaiters: Set<() => void>;
  displayGate: VisibilityGate;

  setTextProjectionPreferences(
    preferences: TextProjectionPreferences,
    compiled?: CompiledTextProjection | null,
  ): void;
  captureScrollAnchor(): void;
  cancelScrollFrame(): void;
  readVisualPosition(): SnapPosition | null;
  sampleAnchorAtVisualPosition(position: SnapPosition): ReadingAnchor | null;
  takeOverNativePaging(): SnapPosition | null;
  cancelPendingAnchorSample?(): void;
  flushReadingAnchor(): boolean;
  captureAnchor(): void;
  closeFootnoteForNavigation(): void;
  userOwnsColorForDocument(doc: Document): (element: Element) => boolean;
  clearViewportReflowTimers?(): void;
  measure(expectedLoadSeq?: number, options?: { preserveTextIndex?: boolean }): Promise<boolean>;
  rebuildTextIndexForCurrentDoc(): void;
  recompute(
    useAnchor: boolean,
    expectedLoadSeq?: number,
    options?: { contentFitFresh: boolean },
  ): Promise<boolean>;
  reflow(): void;
  load(path: string, opts?: LoadOptions): Promise<void>;
  waitForDisplayReady(expectedLoadSeq?: number): Promise<boolean>;
  finishDisplayReady(seq: number, ready: boolean): void;
  timerHost(): { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout };
  isPageMotionMoving(): boolean;
  updateTheme(theme: Theme): boolean;
  reloadWithSettingsAndWaitForDisplay(settings: ReaderSettings, anchor?: string): Promise<boolean>;
}

export function updatePaginatorTheme(host: SettingsAndDiagnosticsHost, theme: Theme): boolean {
  host.settings = { ...host.settings, theme };
  if (!host.themeController && host.contentDoc && host.isDisplayReady) {
    try {
      host.themeController = createReaderTheme({
        doc: host.contentDoc,
        theme,
        userOwnsColor: host.userOwnsColorForDocument(host.contentDoc),
      });
      if (host.noteHighlightGroups.length > 0) {
        writeNoteHighlightStyle(host.contentDoc, buildNoteHighlightCss(host.noteHighlightGroups, theme));
      }
      return true;
    } catch {
      host.themeController = null;
      return false;
    }
  }
  if (host.themeController) {
    try {
      host.themeController.update(theme);
      if (host.contentDoc && host.noteHighlightGroups.length > 0) {
        writeNoteHighlightStyle(host.contentDoc, buildNoteHighlightCss(host.noteHighlightGroups, theme));
      }
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function findReaderStyleElement(doc: Document, marker: string): HTMLStyleElement | null {
  if (typeof doc.querySelector === "function") {
    const found = doc.querySelector<HTMLStyleElement>(`style[data-reader="${marker}"]`);
    if (found) return found;
  }
  const styles = typeof doc.getElementsByTagName === "function" ? Array.from(doc.getElementsByTagName("style")) : [];
  return (styles.find((el) => el.getAttribute?.("data-reader") === marker) as HTMLStyleElement | undefined) ?? null;
}

export function ensureReaderStyleElement(
  doc: Document,
  marker: "font-fallback" | "overrides" | "user-css",
): HTMLStyleElement | null {
  const existing = findReaderStyleElement(doc, marker);
  if (existing) return existing;
  const head =
    doc.head ??
    (typeof doc.getElementsByTagName === "function" ? doc.getElementsByTagName("head")[0] : undefined) ??
    doc.documentElement;
  if (!head || typeof doc.createElement !== "function") return null;
  const styleEl = doc.createElement("style");
  styleEl.setAttribute("data-reader", marker);
  if (marker === "font-fallback") {
    const firstStylesheet =
      Array.from(head.childNodes ?? [])
        .filter((node): node is Element => node.nodeType === 1)
        .find(
          (el) =>
            el.localName === "style" ||
            (el.localName === "link" && /\bstylesheet\b/iu.test(el.getAttribute?.("rel") ?? "")),
        ) ?? null;
    if (typeof head.insertBefore === "function") head.insertBefore(styleEl, firstStylesheet);
    else if (typeof head.appendChild === "function") head.appendChild(styleEl);
    return styleEl;
  }
  if (marker === "overrides") {
    const target =
      findReaderStyleElement(doc, "multi-image-groups") ??
      findReaderStyleElement(doc, "theme") ??
      findReaderStyleElement(doc, "user-css");
    if (target?.parentNode && typeof target.parentNode.insertBefore === "function") {
      target.parentNode.insertBefore(styleEl, target);
    } else if (typeof head.appendChild === "function") {
      head.appendChild(styleEl);
    }
    return styleEl;
  }
  const themeEl = findReaderStyleElement(doc, "theme");
  if (themeEl?.parentNode && typeof themeEl.parentNode.insertBefore === "function") {
    themeEl.parentNode.insertBefore(styleEl, themeEl.nextSibling ?? null);
  } else if (typeof head.appendChild === "function") {
    head.appendChild(styleEl);
  }
  return styleEl;
}

function captureReloadSnapshot(host: SettingsAndDiagnosticsHost, path: string): {
  readingAnchor: ReadingAnchor | null;
  fallbackPage: number;
  preserveSearchHighlight: LoadOptions["preserveSearchHighlight"];
} {
  if (host.scrollMode) {
    host.captureScrollAnchor();
  } else {
    const position = host.readVisualPosition();
    const transient =
      position &&
      (position.page !== host.metrics.currentPage ||
        !position.aligned ||
        (host.pageMotion && host.pageMotion.session.state.kind !== "idle"));
    if (position && (transient || host.pageMotion?.driver.active)) {
      const sampled = host.sampleAnchorAtVisualPosition(position);
      host.takeOverNativePaging();
      if (sampled) {
        host.anchor = sampled;
        host.anchorPath = path;
      }
    } else if (!host.flushReadingAnchor()) {
      host.captureAnchor();
    }
  }
  const readingAnchor = host.anchor && host.anchorPath === path ? { ...host.anchor } : null;
  const fallbackPage = host.metrics.currentPage;
  const preserveSearchHighlight = host.searchHighlightTarget
    ? {
        requestId: host.searchHighlightTarget.requestId,
        textHits: cloneExactTextHits(host.searchHighlightTarget.textHits),
        occurrence: cloneSearchOccurrence(host.searchHighlightTarget.occurrence),
        displayTarget: cloneDisplayTarget(host.searchHighlightTarget.displayTarget),
      }
    : null;
  return { readingAnchor, fallbackPage, preserveSearchHighlight };
}

export async function reloadPaginatorWithTextProjection(
  host: SettingsAndDiagnosticsHost,
  preferences: TextProjectionPreferences,
  anchor?: string,
  compiled: CompiledTextProjection | null = null,
): Promise<void> {
  const path = host.currentPath;
  if (!path) {
    host.setTextProjectionPreferences(preferences, compiled);
    return;
  }
  const { readingAnchor, fallbackPage, preserveSearchHighlight } = captureReloadSnapshot(host, path);
  host.setTextProjectionPreferences(preferences, compiled);
  await host.load(path, { anchor, readingAnchor, fallbackPage, preserveSearchHighlight });
}

export async function reloadPaginatorWithSettings(
  host: SettingsAndDiagnosticsHost,
  settings: ReaderSettings,
  anchor?: string,
): Promise<void> {
  const path = host.currentPath;
  if (!path) {
    host.settings = settings;
    return;
  }
  const { readingAnchor, fallbackPage, preserveSearchHighlight } = captureReloadSnapshot(host, path);
  host.settings = settings;
  await host.load(path, { anchor, readingAnchor, fallbackPage, preserveSearchHighlight });
}

export async function reloadPaginatorWithSettingsAndWaitForDisplay(
  host: SettingsAndDiagnosticsHost,
  settings: ReaderSettings,
  anchor?: string,
): Promise<boolean> {
  const path = host.currentPath;
  if (!path) {
    host.settings = settings;
    return true;
  }
  const { readingAnchor, fallbackPage, preserveSearchHighlight } = captureReloadSnapshot(host, path);
  host.settings = settings;
  const loading = host.load(path, { anchor, readingAnchor, fallbackPage, preserveSearchHighlight });
  const expectedLoadSeq = host.loadSeq;
  try {
    await loading;
    return await host.waitForDisplayReady(expectedLoadSeq);
  } catch {
    return false;
  }
}

function syncRootCssVar(
  rootStyle: (CSSStyleDeclaration & Record<string, string>) | undefined,
  name: string,
  value: string | null,
): void {
  if (!rootStyle) return;
  if (value === null) {
    if (typeof rootStyle.getPropertyValue === "function" && rootStyle.getPropertyValue(name) === "") {
      return;
    }
    if (typeof rootStyle.removeProperty === "function") {
      rootStyle.removeProperty(name);
    } else {
      delete rootStyle[name];
    }
    return;
  }
  if (typeof rootStyle.setProperty === "function") {
    if (typeof rootStyle.getPropertyValue === "function" && rootStyle.getPropertyValue(name) === value) {
      return;
    }
    rootStyle.setProperty(name, value);
  } else {
    rootStyle[name] = value;
  }
}

export async function updatePaginatorSettingsInPlace(
  host: SettingsAndDiagnosticsHost,
  settings: ReaderSettings,
  anchor?: string,
): Promise<boolean> {
  if (host.disposed) return false;
  const plan = classifySettingsUpdate(host.settings, settings);

  if (plan.action === "none" && anchor === undefined) {
    host.settings = settings;
    return true;
  }

  if (plan.action === "theme-only" && anchor === undefined) {
    const updated = host.updateTheme(settings.theme);
    host.settings = settings;
    return updated || !host.currentPath || host.isDisplayReady;
  }

  const path = host.currentPath;
  if (!path) {
    host.settings = settings;
    return true;
  }

  const doc = host.contentDoc;
  const viewer = host.viewer;
  if (plan.action === "document-reload" || !doc || !viewer || !host.isDisplayReady || anchor !== undefined) {
    return host.reloadWithSettingsAndWaitForDisplay(settings, anchor);
  }

  if (host.scrollMode) {
    if (!host.anchor || host.anchorPath !== path || Math.abs(viewer.scrollTop - host.lastScrollTop) > 1) {
      host.captureScrollAnchor();
      host.cancelScrollFrame();
    }
    host.pendingRestoreAnchor = host.anchor && host.anchorPath === path ? { ...host.anchor } : null;
    host.pendingFallbackPage = host.metrics.currentPage;
  } else {
    const position = host.readVisualPosition();
    const transient =
      position &&
      (position.page !== host.metrics.currentPage ||
        !position.aligned ||
        (host.pageMotion && host.pageMotion.session.state.kind !== "idle"));
    if (position && (transient || (host.pageMotion?.driver.active && host.pendingAnchorFrame != null))) {
      const sampled = host.sampleAnchorAtVisualPosition(position);
      host.takeOverNativePaging();
      host.cancelPendingAnchorSample?.();
      if (sampled) {
        host.anchor = sampled;
        host.anchorPath = path;
      }
    } else if (host.pendingAnchorFrame != null) {
      host.flushReadingAnchor();
    } else if (!host.anchor || host.anchorPath !== path) {
      host.captureAnchor();
    }
    host.pendingFallbackPage = host.metrics.currentPage;
  }
  host.closeFootnoteForNavigation();

  const prev = host.settings;
  host.settings = settings;

  const rootStyle = doc.documentElement?.style as (CSSStyleDeclaration & Record<string, string>) | undefined;
  syncRootCssVar(rootStyle, "--reader-font-size", `${settings.fontSizePx}px`);
  syncRootCssVar(
    rootStyle,
    "--reader-line-height",
    settings.lineHeight !== undefined ? String(settings.lineHeight) : null,
  );
  syncRootCssVar(
    rootStyle,
    "--reader-font-weight",
    settings.fontWeight !== undefined ? String(settings.fontWeight) : null,
  );
  syncRootCssVar(
    rootStyle,
    "--reader-letter-spacing",
    settings.letterSpacingPx !== undefined ? `${settings.letterSpacingPx}px` : null,
  );
  syncRootCssVar(
    rootStyle,
    "--reader-word-spacing",
    settings.wordSpacingPx !== undefined ? `${settings.wordSpacingPx}px` : null,
  );

  const existingFallback = findReaderStyleElement(doc, "font-fallback");
  if (!existingFallback || fontFallbackCssChanged(prev, settings)) {
    const nextFallbackCss = buildFontFallbackCss(settings);
    const fallbackEl = existingFallback ?? ensureReaderStyleElement(doc, "font-fallback");
    if (fallbackEl && fallbackEl.textContent !== nextFallbackCss) {
      fallbackEl.textContent = nextFallbackCss;
    }
  }

  const existingOverrides = findReaderStyleElement(doc, "overrides");
  const existingOverridesText = existingOverrides?.textContent ?? "";
  const missingTypographyVar =
    existingOverrides !== null &&
    (!existingOverridesText.includes("--reader-font-size") ||
      (settings.lineHeight !== undefined && !existingOverridesText.includes("--reader-line-height")) ||
      (settings.fontWeight !== undefined && !existingOverridesText.includes("--reader-font-weight")) ||
      (settings.letterSpacingPx !== undefined && !existingOverridesText.includes("--reader-letter-spacing")) ||
      (settings.wordSpacingPx !== undefined && !existingOverridesText.includes("--reader-word-spacing")));
  if (!existingOverrides || overrideStylesheetChanged(prev, settings) || missingTypographyVar) {
    const nextOverrideCss = buildOverrideCss(settings);
    const overridesEl = existingOverrides ?? ensureReaderStyleElement(doc, "overrides");
    if (overridesEl && overridesEl.textContent !== nextOverrideCss) {
      overridesEl.textContent = nextOverrideCss;
    }
  }

  if (plan.customCssChanged) {
    const nextUserCss = buildUserCss(settings.customCss);
    const existingUserCss = findReaderStyleElement(doc, "user-css");
    if (!nextUserCss) {
      existingUserCss?.parentNode?.removeChild(existingUserCss);
    } else {
      const userStyleEl = existingUserCss ?? ensureReaderStyleElement(doc, "user-css");
      if (userStyleEl && userStyleEl.textContent !== nextUserCss) {
        userStyleEl.textContent = nextUserCss;
      }
    }
    host.themeController?.dispose();
    try {
      host.themeController = createReaderTheme({
        doc,
        theme: settings.theme,
        userOwnsColor: host.userOwnsColorForDocument(doc),
      });
    } catch {
      host.themeController = null;
    }
    if (plan.themeChanged && host.noteHighlightGroups.length > 0) {
      writeNoteHighlightStyle(doc, buildNoteHighlightCss(host.noteHighlightGroups, settings.theme));
    }
  } else if (plan.themeChanged) {
    try {
      if (host.themeController) {
        host.themeController.update(settings.theme);
      } else {
        host.themeController = createReaderTheme({
          doc,
          theme: settings.theme,
          userOwnsColor: host.userOwnsColorForDocument(doc),
        });
      }
      if (host.noteHighlightGroups.length > 0) {
        writeNoteHighlightStyle(doc, buildNoteHighlightCss(host.noteHighlightGroups, settings.theme));
      }
    } catch {
      // Keep reflow proceeding on partial test documents.
    }
  }

  host.clearViewportReflowTimers?.();
  host.deferredViewportReflowLoadSeq = -1;
  host.chapterFill = null;
  host.fillViewport = null;
  host.recomputeRetries = 0;
  host.reflowMeasureController?.abort();
  host.reflowMeasureController = null;
  const seq = ++host.reflowSeq;
  const loadSeq = host.loadSeq;

  if (
    plan.customCssChanged &&
    host.textProjectionSession &&
    (host.activeCompiledTextProjection || host.precomputedTextProjection)
  ) {
    const session = host.textProjectionSession;
    const unprojected = collectVisibleTextNodes(doc, viewer).filter(
      (node) => !isProjectionExcludedTextNode(node) && !session.projectionForNode(node),
    );
    if (unprojected.length > 0) {
      const isCurrentReflow = (): boolean =>
        !host.disposed &&
        seq === host.reflowSeq &&
        loadSeq === host.loadSeq &&
        doc === host.contentDoc &&
        viewer === host.viewer;
      if (host.activeCompiledTextProjection) {
        await session.apply(unprojected, host.activeCompiledTextProjection, {
          isCurrent: isCurrentReflow,
        });
      } else if (host.precomputedTextProjection) {
        const currentPrecomputed = host.precomputedTextProjection;
        const pipeline = getChapterPipelineClient();
        const extra = await session.applyPrecomputed(
          unprojected,
          currentPrecomputed,
          async (missing) => {
            const computed = await pipeline.projectTexts(host.textProjectionPreferences, missing);
            return computed.entries;
          },
          { isCurrent: isCurrentReflow },
        );
        if (extra && isCurrentReflow()) {
          host.precomputedTextProjection = mergePrecomputedEntries(
            currentPrecomputed,
            extra,
            currentPrecomputed.version,
          );
        }
      }
      if (host.disposed || seq !== host.reflowSeq || loadSeq !== host.loadSeq) {
        return false;
      }
      host.textIndex = null;
    }
  }

  const highlightsFresh =
    host.noteHighlightsApplied === true || (host.notes?.length ?? 0) === 0;
  const preserveTextIndex =
    !plan.customCssChanged &&
    !host.verticalMode &&
    host.textIndex !== null &&
    highlightsFresh;

  const targetW = host.iframe.clientWidth;
  const targetH = host.iframe.clientHeight;
  host.measuringViewport = { loadSeq, width: targetW, height: targetH };
  let measured = false;
  try {
    measured = preserveTextIndex
      ? await host.measure(loadSeq, { preserveTextIndex: true })
      : await host.measure(loadSeq);
  } finally {
    if (host.measuringViewport?.loadSeq === loadSeq && seq === host.reflowSeq) {
      host.measuringViewport = null;
    }
  }
  if (!measured || host.disposed || seq !== host.reflowSeq || loadSeq !== host.loadSeq) {
    return false;
  }
  if (!host.verticalMode && !host.scrollMode && (!preserveTextIndex || host.textIndex === null)) {
    host.rebuildTextIndexForCurrentDoc();
  }
  const recomputed = await host.recompute(true, loadSeq, { contentFitFresh: true });
  if (!recomputed || host.disposed || seq !== host.reflowSeq || loadSeq !== host.loadSeq) {
    return false;
  }
  if (host.iframe.clientWidth !== targetW || host.iframe.clientHeight !== targetH) {
    host.reflow();
  }
  return true;
}

export function clearPaginatorViewportReflowTimers(
  host: Pick<SettingsAndDiagnosticsHost, "timerHost" | "frameResizeTimer" | "viewportReflowTimer">,
): void {
  const timers = host.timerHost();
  if (host.frameResizeTimer !== undefined) {
    timers.clearTimeout(host.frameResizeTimer);
    host.frameResizeTimer = undefined;
  }
  if (host.viewportReflowTimer !== undefined) {
    timers.clearTimeout(host.viewportReflowTimer);
    host.viewportReflowTimer = undefined;
  }
}

export function schedulePaginatorFrameResizeReflow(host: SettingsAndDiagnosticsHost): void {
  if (host.disposed) return;
  const timers = host.timerHost();
  if (host.frameResizeTimer !== undefined) timers.clearTimeout(host.frameResizeTimer);
  const seq = host.loadSeq;
  host.frameResizeTimer = timers.setTimeout(() => {
    host.frameResizeTimer = undefined;
    if (!host.disposed && seq === host.loadSeq) host.reflow();
  }, 250) as unknown as number;
}

export function schedulePaginatorDeferredViewportReflow(
  host: SettingsAndDiagnosticsHost,
  loadSeq: number,
): void {
  host.deferredViewportReflowLoadSeq = loadSeq;
  const timers = host.timerHost();
  if (host.viewportReflowTimer !== undefined) timers.clearTimeout(host.viewportReflowTimer);
  host.viewportReflowTimer = timers.setTimeout(() => {
    host.viewportReflowTimer = undefined;
    if (!host.disposed && host.deferredViewportReflowLoadSeq === host.loadSeq) {
      host.reflow();
    }
  }, 120) as unknown as number;
}

export function flushPaginatorDeferredViewportReflow(host: SettingsAndDiagnosticsHost): void {
  if (
    host.disposed ||
    typeof host.deferredViewportReflowLoadSeq !== "number" ||
    host.deferredViewportReflowLoadSeq < 0 ||
    host.deferredViewportReflowLoadSeq !== host.loadSeq ||
    host.isPageMotionMoving()
  ) {
    return;
  }
  host.deferredViewportReflowLoadSeq = -1;
  if (host.viewportReflowTimer !== undefined) {
    host.timerHost().clearTimeout(host.viewportReflowTimer);
    host.viewportReflowTimer = undefined;
  }
  if (host.pendingAnchorFrame != null) host.flushReadingAnchor();
  host.reflow();
}

export function schedulePaginatorContentReflow(host: SettingsAndDiagnosticsHost): void {
  if (host.reflowTimer !== undefined) window.clearTimeout(host.reflowTimer);
  const seq = host.loadSeq;
  host.reflowTimer = window.setTimeout(() => {
    host.reflowTimer = undefined;
    if (host.disposed || seq !== host.loadSeq) return;
    if (host.isPageMotionMoving()) {
      schedulePaginatorContentReflow(host);
      return;
    }
    if (host.displayReadySeq !== seq) {
      if (host.deferredContentReflowLoadSeq === seq) return;
      host.deferredContentReflowLoadSeq = seq;
      void host.waitForDisplayReady(seq).then(() => {
        if (host.deferredContentReflowLoadSeq === seq) host.deferredContentReflowLoadSeq = -1;
        if (!host.disposed && seq === host.loadSeq) void host.recompute(false, seq);
      });
      return;
    }
    void host.recompute(false, seq);
  }, 200);
}

export function wakePaginatorBackgroundGateWaiters(
  host: Pick<SettingsAndDiagnosticsHost, "backgroundGateWaiters">,
): void {
  const set = host.backgroundGateWaiters;
  if (!set?.size) return;
  const waiters = Array.from(set);
  set.clear();
  for (const wake of waiters) wake();
}

export async function waitForPaginatorBackgroundDomPermission(
  host: SettingsAndDiagnosticsHost,
  seq: number,
  priority: 1 | 2 = 1,
): Promise<boolean> {
  while (seq === host.loadSeq && !host.disposed) {
    const gate = host.backgroundIdleGate;
    if (!gate) return true;
    const controller = new AbortController();
    let promoted = false;
    const wake = (): void => {
      promoted = true;
      controller.abort();
    };
    const waiters = (host.backgroundGateWaiters ??= new Set());
    waiters.add(wake);
    try {
      if (host.backgroundHandoff) {
        await gate.waitForHandoff(controller.signal);
      } else if (gate.isBusy()) {
        await gate.waitForIdle(controller.signal);
      } else {
        await gate.preparationLane.run({ signal: controller.signal, priority: () => priority }, () => {});
      }
    } catch {
      if (seq !== host.loadSeq || host.disposed) return false;
      if (promoted) continue;
      if (host.backgroundIdleGate === gate) {
        host.finishDisplayReady(seq, false);
        host.displayGate.release(seq);
        return false;
      }
      continue;
    } finally {
      waiters.delete(wake);
    }
    if (seq !== host.loadSeq || host.disposed) return false;
    if (
      !host.backgroundIdleGate ||
      (host.backgroundHandoff ? !host.backgroundIdleGate.isBusyForHandoff() : !host.backgroundIdleGate.isBusy())
    ) {
      return true;
    }
  }
  return false;
}

export function diagnosePaginator(host: SettingsAndDiagnosticsHost): string {
  const doc = host.contentDoc;
  const viewer = host.viewer;
  const lines: string[] = [];
  lines.push(`state=${JSON.stringify(host.lastState)}`);
  lines.push(`step=${host.step} pageWidth=${host.pageWidth} metrics=${JSON.stringify(host.metrics)}`);
  lines.push(
    `iframe=${host.iframe.clientWidth}x${host.iframe.clientHeight} src=${String(host.iframe.src).slice(0, 36)}`,
  );
  if (doc && viewer) {
    const cs = doc.defaultView ? doc.defaultView.getComputedStyle(viewer) : null;
    lines.push(
      `viewer=${viewer.clientWidth}x${viewer.clientHeight} sw=${viewer.scrollWidth} sh=${viewer.scrollHeight} scrollLeft=${viewer.scrollLeft}`,
    );
    if (cs) {
      lines.push(`colW=${cs.columnWidth} colCount=${cs.columnCount} colFill=${cs.columnFill} overflow=${cs.overflow}`);
    }
    lines.push(`children=${viewer.children.length} textLen=${(viewer.textContent ?? "").trim().length}`);
    const imgs = Array.from(viewer.querySelectorAll("img"))
      .slice(0, 6)
      .map((im) => {
        const r = (im as HTMLElement).getBoundingClientRect();
        return `${im.getAttribute("alt") || "-"}:${Math.round(r.width)}x${Math.round(r.height)}@${Math.round(r.left)},${Math.round(r.top)}`;
      })
      .join(" ");
    lines.push(`imgs=${imgs || "none"}`);
    const fitContentEls = Array.from(viewer.querySelectorAll("*"))
      .filter((el) => (doc.defaultView?.getComputedStyle(el as Element).maxWidth ?? "").includes("fit-content"))
      .slice(0, 5)
      .map((el) => {
        const r = (el as HTMLElement).getBoundingClientRect();
        return `${(el as Element).tagName.toLowerCase()}.${(el as Element).getAttribute("class") ?? ""}:${Math.round(r.width)}px`;
      })
      .join(" ");
    lines.push(`fitContentEls=${fitContentEls || "none"}`);
    const wideEls = Array.from(viewer.querySelectorAll("*"))
      .filter((el) => {
        const w = parseFloat(doc.defaultView?.getComputedStyle(el as Element).width ?? "");
        return Number.isFinite(w) && w > host.step + 1;
      })
      .slice(0, 5)
      .map((el) => {
        const w = parseFloat(doc.defaultView?.getComputedStyle(el as Element).width ?? "");
        return `${(el as Element).tagName.toLowerCase()}.${(el as Element).getAttribute("class") ?? ""}:${Math.round(w)}px`;
      })
      .join(" ");
    lines.push(`wideEls=${wideEls || "none"}`);
    lines.push(`sheets=${doc.styleSheets.length}`);
    const fonts = (doc as unknown as { fonts?: { status?: string } }).fonts;
    lines.push(`fontsStatus=${fonts?.status ?? "n/a"}`);
    lines.push(
      host.anchor
        ? `anchor idx=${host.anchor.index} ratio=${host.anchor.ratio.toFixed(3)} path=${host.anchorPath}`
        : "anchor=null",
    );
    const body = doc.body;
    if (body) {
      lines.push(`bodyChildren=${body.children.length}`);
      lines.push(`bodyHtml=${body.outerHTML.replace(/\s+/g, " ").slice(0, 300)}`);
    }
    lines.push(`viewerHtml=${viewer.outerHTML.replace(/\s+/g, " ").slice(0, 200)}`);
    const links = Array.from(doc.getElementsByTagName("link"))
      .map((l) => (l as HTMLLinkElement).getAttribute("href"))
      .join(" , ");
    lines.push(`linkHrefs=${links}`);
  } else {
    lines.push("viewer=null（章节尚未加载）");
  }
  return lines.join("\n");
}
