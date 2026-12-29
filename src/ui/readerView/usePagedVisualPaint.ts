import { useCallback, useEffect, useRef, type MutableRefObject, type RefObject } from "react";
import type { Book } from "../../core/types";
import type { ReaderSettings } from "../../render/settings";
import {
  DEFAULT_VISUAL_PREFERENCES,
  type ReaderVisualPreferences,
} from "../../render/visual/readerVisualPreferences";
import { attachReaderPaint, type ReaderPaintHandle } from "../../render/visual/readerVisualPaint";
import type { InteractionIdleGate } from "../../features/reader-runtime/interactionIdleGate";
import { LIVE_READER_FRAMES, readerSurfaceBackground, type ReaderFrame } from "./types";

export interface UsePagedVisualPaintOptions {
  readonly book: Book;
  readonly settings: ReaderSettings;
  readonly visualPreferences: ReaderVisualPreferences | undefined;
  readonly compareOriginal: boolean | undefined;
  readonly visualSharpenAdjusting: boolean | undefined;
  readonly activeFrame: ReaderFrame;
  readonly idleGate: InteractionIdleGate;
  readonly activeIframeRef: MutableRefObject<HTMLIFrameElement | null>;
  readonly iframeForFrame: (frame: ReaderFrame) => HTMLIFrameElement | null;
  readonly onVisualPaintChanged?: () => void;
}

export function usePagedVisualPaint({
  book,
  settings,
  visualPreferences: rawVisualPreferences,
  compareOriginal,
  visualSharpenAdjusting,
  activeFrame,
  idleGate,
  activeIframeRef,
  iframeForFrame,
  onVisualPaintChanged,
}: UsePagedVisualPaintOptions) {
  const visualOverlayRef: RefObject<HTMLDivElement> = useRef<HTMLDivElement>(null);
  const paintHandlesRef = useRef(new Map<HTMLIFrameElement, ReaderPaintHandle>());
  const cachedSurfaceBgRef = useRef<string | null>(null);
  const onVisualPaintChangedRef = useRef(onVisualPaintChanged);
  onVisualPaintChangedRef.current = onVisualPaintChanged;
  const appliedVisualStateRef = useRef<{
    preferences: ReaderVisualPreferences;
    compareOriginal: boolean;
    surfaceBg: string | null;
  } | null>(null);

  const visualPreferences = rawVisualPreferences ?? DEFAULT_VISUAL_PREFERENCES;
  const visualPreferencesRef = useRef(visualPreferences);
  visualPreferencesRef.current = visualPreferences;
  const compareOriginalRef = useRef(compareOriginal === true);
  compareOriginalRef.current = compareOriginal === true;
  const visualSharpenAdjustingRef = useRef(visualSharpenAdjusting === true);
  visualSharpenAdjustingRef.current = visualSharpenAdjusting === true;

  const visualPaintActive = (): boolean => visualPreferencesRef.current.enabled && !compareOriginalRef.current;

  const refreshSurfaceBackgroundCache = (surface: HTMLIFrameElement | null): string | null => {
    const bg = surface ? readerSurfaceBackground(surface) : null;
    if (bg) cachedSurfaceBgRef.current = bg;
    return bg;
  };

  const refreshVisualPaintBackgrounds = useCallback((): boolean => {
    const activeIframe = activeIframeRef.current;
    const bg = activeIframe ? readerSurfaceBackground(activeIframe) : null;
    const bgChanged = bg !== cachedSurfaceBgRef.current;
    if (bg) cachedSurfaceBgRef.current = bg;
    if (!visualPreferencesRef.current.enabled || compareOriginalRef.current) return false;
    for (const [iframe, handle] of paintHandlesRef.current.entries()) {
      handle.setSurfaceBackground(iframe === activeIframe ? bg : readerSurfaceBackground(iframe));
    }
    return bgChanged;
  }, [activeIframeRef]);

  const syncVisualPaintDegraded = useCallback((busy = idleGate.isBusy()): void => {
    const degraded = busy && !visualSharpenAdjustingRef.current;
    for (const handle of paintHandlesRef.current.values()) {
      handle.setInteractiveDegraded(degraded);
    }
  }, [idleGate]);

  useEffect(() => {
    const handles = paintHandlesRef.current;
    return () => {
      for (const handle of handles.values()) handle.dispose();
      handles.clear();
    };
  }, [book, settings.readingMode]);

  useEffect(() => {
    const host = visualOverlayRef.current;
    if (!host) return;
    const mounted = new Set<HTMLIFrameElement>();
    for (const frame of LIVE_READER_FRAMES) {
      const iframe = iframeForFrame(frame);
      if (iframe) mounted.add(iframe);
    }
    for (const [iframe, handle] of paintHandlesRef.current.entries()) {
      if (mounted.has(iframe)) continue;
      handle.dispose();
      paintHandlesRef.current.delete(iframe);
    }
    const degraded = idleGate.isBusy() && !visualSharpenAdjustingRef.current;
    for (const iframe of mounted) {
      if (paintHandlesRef.current.has(iframe)) continue;
      const handle = attachReaderPaint(
        iframe,
        host,
        visualPreferencesRef.current,
        readerSurfaceBackground(iframe),
        {
          compareOriginal: compareOriginalRef.current,
          interactiveDegraded: degraded,
        },
      );
      handle.update(visualPreferencesRef.current, compareOriginalRef.current);
      paintHandlesRef.current.set(iframe, handle);
    }
    // Keep handles mounted across activeFrame switches so seams/joins/promotions never flash.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, settings.readingMode, settings.preloadNextChapter, activeFrame, idleGate]);

  useEffect(() => {
    const nextCompare = compareOriginal === true;
    for (const handle of paintHandlesRef.current.values()) {
      handle.update(visualPreferences, nextCompare);
    }
    const bgChanged = refreshVisualPaintBackgrounds();
    const prev = appliedVisualStateRef.current;
    const nextBg = cachedSurfaceBgRef.current;
    appliedVisualStateRef.current = {
      preferences: visualPreferences,
      compareOriginal: nextCompare,
      surfaceBg: nextBg,
    };
    if (
      prev &&
      (prev.preferences !== visualPreferences ||
        prev.compareOriginal !== nextCompare ||
        (bgChanged && prev.surfaceBg !== nextBg))
    ) {
      onVisualPaintChangedRef.current?.();
    }
  }, [visualPreferences, compareOriginal, settings.theme, refreshVisualPaintBackgrounds]);

  useEffect(() => {
    const unsubscribe = idleGate.subscribeBusy((busy) => {
      syncVisualPaintDegraded(busy);
    });
    syncVisualPaintDegraded(idleGate.isBusy());
    return unsubscribe;
  }, [idleGate, syncVisualPaintDegraded]);

  useEffect(() => {
    syncVisualPaintDegraded(idleGate.isBusy());
  }, [visualSharpenAdjusting, idleGate, syncVisualPaintDegraded]);

  return {
    visualOverlayRef,
    paintHandlesRef,
    cachedSurfaceBgRef,
    visualPaintActive,
    refreshSurfaceBackgroundCache,
    refreshVisualPaintBackgrounds,
    syncVisualPaintDegraded,
  };
}
