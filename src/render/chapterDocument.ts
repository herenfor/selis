import { hasParserError, parseXmlText } from "../core/parseXml";
import { escapeStyleRawText, restoreStyleEntities } from "./sanitizePolicy";

export const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";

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

/** Resource discovery and rendering must read the same normalized document. */
export async function parseChapterDocument(html: string, strictXml: boolean): Promise<{
  doc: Document;
  downgraded: boolean;
}> {
  html = normalizeChapterMarkup(html);
  let doc = await parseXmlText(html, strictXml ? "application/xml" : "text/html");
  const downgraded = strictXml && (hasParserError(doc) || doc.documentElement?.localName.toLowerCase() !== "html");
  if (downgraded) doc = await parseXmlText(html, "text/html");
  if (!strictXml || downgraded) {
    for (const style of chapterElements(doc, "style")) {
      if (style.namespaceURI === HTML_NAMESPACE) style.textContent = restoreStyleEntities(style.textContent ?? "");
    }
  }
  return { doc, downgraded };
}

export function chapterElements(root: Node, tag?: string): Element[] {
  const elements: Element[] = [];
  function walk(node: Node): void {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const el = child as Element;
      if (!tag || el.localName.toLowerCase() === tag) elements.push(el);
      walk(el);
    }
  }
  walk(root);
  return elements;
}

export function chapterDomAttributeName(attr: Attr): string {
  if (attr.namespaceURI === "http://www.w3.org/1999/xlink") return `xlink:${attr.localName}`;
  return attr.name;
}

export function escapeChapterText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function escapeChapterAttribute(value: string): string {
  return escapeChapterText(value).replace(/"/g, "&quot;");
}

/** Serialize to HTML, not XML. HTML derives SVG/MathML namespaces from the unprefixed tags. */
export function serializeChapterDocument(doc: Document): string {
  const parts = ["<!DOCTYPE html>"];
  function emit(node: Node): void {
    if (node.nodeType === 3 || node.nodeType === 4) {
      parts.push(escapeChapterText(node.nodeValue ?? ""));
    } else if (node.nodeType === 1) {
      const el = node as Element;
      const tag = el.localName;
      const lower = tag.toLowerCase();
      parts.push("<", tag);
      for (const attr of Array.from(el.attributes)) {
        parts.push(" ", chapterDomAttributeName(attr), '="', escapeChapterAttribute(attr.value), '"');
      }
      if ((!el.namespaceURI || el.namespaceURI === HTML_NAMESPACE) && VOID_HTML_TAGS.has(lower)) {
        parts.push("/>");
        return;
      }
      parts.push(">");
      if (lower === "style") parts.push(escapeStyleRawText(el.textContent ?? ""));
      else if (lower === "title") parts.push(escapeChapterText(el.textContent ?? ""));
      else for (let child = el.firstChild; child; child = child.nextSibling) emit(child);
      parts.push("</", tag, ">");
    }
  }
  emit(doc.documentElement);
  return parts.join("");
}
