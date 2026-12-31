import type { Book } from "../core/types";
import type { ChapterPaginatorOptions, FootnotePayload, SelectionContextPayload } from "../render/paginator";
import { readerMediaPlaybackText } from "./mediaPlaybackText";

export function chapterPaginatorDefaults(
  book: Book,
  iframe: HTMLIFrameElement,
  server: ChapterPaginatorOptions["server"],
  settings: ChapterPaginatorOptions["settings"],
) {
  return {
    iframe,
    server,
    settings,
    mediaText: readerMediaPlaybackText,
    strictXml: book.version === 2,
    fixedLayout: book.fixedLayout,
    pageProgression: book.pageProgression,
  };
}

/** Convert an iframe viewport rect to the host viewport, or to a reader surface. */
export function iframeRectToHost(
  rect: FootnotePayload["rect"],
  iframe: HTMLIFrameElement,
  surface?: HTMLElement,
): FootnotePayload["rect"] {
  const frame = iframe.getBoundingClientRect();
  const host = surface?.getBoundingClientRect();
  const dx = frame.left - (host?.left ?? 0);
  const dy = frame.top - (host?.top ?? 0);
  return { left: rect.left + dx, top: rect.top + dy, right: rect.right + dx, bottom: rect.bottom + dy };
}

/** Convert an iframe selection payload (menu anchor + optional cross-page highlight/handle) to host viewport coordinates. */
export function mapSelectionPayloadToHost(
  payload: SelectionContextPayload,
  iframe: HTMLIFrameElement,
): SelectionContextPayload {
  const frame = iframe.getBoundingClientRect();
  const dx = frame.left;
  const dy = frame.top;
  const visual = payload.crossPageVisual;
  return {
    ...payload,
    rect: {
      left: payload.rect.left + dx,
      top: payload.rect.top + dy,
      right: payload.rect.right + dx,
      bottom: payload.rect.bottom + dy,
    },
    ...(payload.bounds && {
      bounds: {
        left: payload.bounds.left + dx,
        top: payload.bounds.top + dy,
        right: payload.bounds.right + dx,
        bottom: payload.bounds.bottom + dy,
      },
    }),
    ...(visual && {
      crossPageVisual: {
        rects: visual.rects.map((r) => ({
          left: r.left + dx,
          top: r.top + dy,
          right: r.right + dx,
          bottom: r.bottom + dy,
        })),
        handle: {
          x: visual.handle.x + dx,
          y: visual.handle.y + dy,
          edge: visual.handle.edge,
        },
      },
    }),
  };
}
