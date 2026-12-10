import type { Book } from "../core/types";
import type { ChapterPaginatorOptions, FootnotePayload } from "../render/paginator";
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
