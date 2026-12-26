export const VOID_HTML_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);

/**
 * The sanitizer's XHTML self-closing normalization. An HTML parse otherwise
 * lets script/span swallow the remainder of the document. Pure and
 * synchronous so every reader of chapter markup (rendering, resource
 * discovery, structural counts) sees the same tree.
 */
export function normalizeChapterMarkup(html: string): string {
  return html.replace(/<([A-Za-z][\w:.-]*)\b([^>]*?)\/\s*>/g,
    (match, tag: string, attrs: string) =>
      VOID_HTML_TAGS.has(tag.toLowerCase()) ? match : `<${tag}${attrs}></${tag}>`);
}
