import {
  html as parse5Html,
  parse as parse5Parse,
  type DefaultTreeAdapterTypes,
  type Token,
} from "parse5";
import type { XmlElementLike, XmlNodeLike } from "../../core/xml";
import { normalizeChapterMarkup } from "../../render/chapterDocument";

export type P5Document = DefaultTreeAdapterTypes.Document;
export type P5Element = DefaultTreeAdapterTypes.Element;
export type P5TextNode = DefaultTreeAdapterTypes.TextNode;
export type P5CommentNode = DefaultTreeAdapterTypes.CommentNode;
export type P5DocumentType = DefaultTreeAdapterTypes.DocumentType;
export type P5ParentNode = DefaultTreeAdapterTypes.ParentNode;
export type P5ChildNode = DefaultTreeAdapterTypes.ChildNode;
export type P5Node = DefaultTreeAdapterTypes.Node;
export type P5Attribute = Token.Attribute;

export const HTML_NS = parse5Html.NS.HTML;
export const SVG_NS = parse5Html.NS.SVG;

const VOID_HTML_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr",
]);

const XML_NAME_START = /^[A-Za-z_:\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\u037F-\u1FFF\u200C-\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD]/u;
const XML_NAME_CHAR = /^[A-Za-z0-9_:\-.\u00B7\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u037D\u037F-\u1FFF\u200C-\u200D\u203F-\u2040\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD]/u;
const XML_ENTITY_REF = /^&(?:[A-Za-z_][A-Za-z0-9_.:-]*|#[0-9]+|#x[0-9A-Fa-f]+);/;

export function isP5Element(node: P5Node | null | undefined): node is P5Element {
  return Boolean(node && "tagName" in node && "attrs" in node);
}

export function isP5Text(node: P5Node | null | undefined): node is P5TextNode {
  return Boolean(node && node.nodeName === "#text");
}

export function isP5Comment(node: P5Node | null | undefined): node is P5CommentNode {
  return Boolean(node && node.nodeName === "#comment");
}

export function isP5DocType(node: P5Node | null | undefined): node is P5DocumentType {
  return Boolean(node && node.nodeName === "#documentType");
}

export function attrQualifiedName(attr: P5Attribute): string {
  return attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name;
}

export function getP5Attr(el: P5Element, name: string): string | null {
  const lower = name.toLowerCase();
  const htmlNs = el.namespaceURI === HTML_NS;
  for (const attr of el.attrs) {
    const qName = attrQualifiedName(attr);
    if (qName === name || (htmlNs && qName.toLowerCase() === lower)) {
      return attr.value;
    }
  }
  return null;
}

export function hasP5Attr(el: P5Element, name: string): boolean {
  return getP5Attr(el, name) !== null;
}

export function setP5Attr(el: P5Element, name: string, value: string): void {
  const lower = name.toLowerCase();
  const htmlNs = el.namespaceURI === HTML_NS;
  for (const attr of el.attrs) {
    const qName = attrQualifiedName(attr);
    if (qName === name || (htmlNs && qName.toLowerCase() === lower)) {
      attr.value = value;
      return;
    }
  }
  if (!htmlNs) {
    const colon = name.indexOf(":");
    if (colon > 0) {
      const prefix = name.slice(0, colon);
      const local = name.slice(colon + 1);
      el.attrs.push({ name: local, value, prefix });
      return;
    }
  }
  el.attrs.push({ name: htmlNs ? lower : name, value });
}

export function removeP5Attr(el: P5Element, name: string): void {
  const lower = name.toLowerCase();
  const htmlNs = el.namespaceURI === HTML_NS;
  for (let i = el.attrs.length - 1; i >= 0; i--) {
    const qName = attrQualifiedName(el.attrs[i]);
    if (qName === name || (htmlNs && qName.toLowerCase() === lower)) {
      el.attrs.splice(i, 1);
    }
  }
}

export function createP5Element(
  tagName: string,
  attrs: P5Attribute[] = [],
  namespaceURI: parse5Html.NS = HTML_NS,
): P5Element {
  return {
    nodeName: tagName,
    tagName,
    attrs,
    namespaceURI,
    parentNode: null,
    childNodes: [],
  };
}

export function createP5Text(value: string): P5TextNode {
  return {
    nodeName: "#text",
    value,
    parentNode: null,
  };
}

export function removeP5Node(node: P5ChildNode): void {
  const parent = node.parentNode;
  if (!parent || !("childNodes" in parent)) return;
  const idx = parent.childNodes.indexOf(node);
  if (idx >= 0) parent.childNodes.splice(idx, 1);
  node.parentNode = null;
}

export function appendP5Child(parent: P5ParentNode, child: P5ChildNode): void {
  if (child.parentNode) removeP5Node(child);
  child.parentNode = parent;
  parent.childNodes.push(child);
}

export function insertP5Before(
  parent: P5ParentNode,
  child: P5ChildNode,
  reference: P5ChildNode | null,
): void {
  if (child.parentNode) removeP5Node(child);
  child.parentNode = parent;
  if (!reference) {
    parent.childNodes.push(child);
    return;
  }
  const idx = parent.childNodes.indexOf(reference);
  if (idx < 0) {
    parent.childNodes.push(child);
  } else {
    parent.childNodes.splice(idx, 0, child);
  }
}

export function getP5TextContent(node: P5Node): string {
  if (isP5Text(node)) return node.value;
  if (!("childNodes" in node) || !node.childNodes.length) return "";
  let out = "";
  for (const child of node.childNodes) {
    if (isP5Text(child)) out += child.value;
    else if (isP5Element(child)) out += getP5TextContent(child);
  }
  return out;
}

export function setP5TextContent(el: P5Element, value: string): void {
  for (const child of el.childNodes) child.parentNode = null;
  el.childNodes.length = 0;
  if (value.length > 0) {
    appendP5Child(el, createP5Text(value));
  }
}

export function findP5DocumentElement(doc: P5Document): P5Element | null {
  for (const child of doc.childNodes) {
    if (isP5Element(child)) return child;
  }
  return null;
}

export function findFirstP5Element(root: P5ParentNode, tagNameLower: string): P5Element | null {
  for (const child of root.childNodes) {
    if (!isP5Element(child)) continue;
    if (child.tagName.toLowerCase() === tagNameLower) return child;
    const nested = findFirstP5Element(child, tagNameLower);
    if (nested) return nested;
  }
  return null;
}

export function collectP5Elements(root: P5ParentNode, tagNameLower?: string): P5Element[] {
  const out: P5Element[] = [];
  const walk = (parent: P5ParentNode): void => {
    for (const child of parent.childNodes) {
      if (!isP5Element(child)) continue;
      if (!tagNameLower || child.tagName.toLowerCase() === tagNameLower) {
        out.push(child);
      }
      walk(child);
    }
  };
  walk(root);
  return out;
}

/**
 * Fast structural deep clone of a parse5 Document AST so the Worker can retain
 * a pristine tree from dependency analysis and mutate a fresh copy during
 * sanitization without re-running the HTML5 tokenizer/treebuilder.
 */
export function cloneP5Document(doc: P5Document): P5Document {
  const cloneChild = (node: P5ChildNode, parent: P5ParentNode): P5ChildNode => {
    if (isP5Text(node)) {
      return { nodeName: "#text", value: node.value, parentNode: parent };
    }
    if (isP5Comment(node)) {
      return { nodeName: "#comment", data: node.data, parentNode: parent };
    }
    if (isP5DocType(node)) {
      return {
        nodeName: "#documentType",
        name: node.name,
        publicId: node.publicId,
        systemId: node.systemId,
        parentNode: parent,
      };
    }
    const clonedEl: P5Element = {
      nodeName: node.nodeName,
      tagName: node.tagName,
      namespaceURI: node.namespaceURI,
      attrs: node.attrs.map((attr) => ({ ...attr })),
      parentNode: parent,
      childNodes: [],
    };
    for (const child of node.childNodes) {
      clonedEl.childNodes.push(cloneChild(child, clonedEl));
    }
    if ("content" in node && node.content) {
      const frag: DefaultTreeAdapterTypes.DocumentFragment = {
        nodeName: "#document-fragment",
        childNodes: [],
      };
      for (const child of node.content.childNodes) {
        frag.childNodes.push(cloneChild(child, frag));
      }
      (clonedEl as DefaultTreeAdapterTypes.Template).content = frag;
    }
    return clonedEl;
  };
  const next: P5Document = {
    nodeName: "#document",
    mode: doc.mode,
    childNodes: [],
  };
  for (const child of doc.childNodes) {
    next.childNodes.push(cloneChild(child, next));
  }
  return next;
}

/**
 * Pure-JS XML 1.0 well-formedness pre-checker for EPUB 2 `strictXml: true`.
 * Detects duplicate attributes, mismatched/unclosed tags, unquoted attribute
 * values, illegal `<` inside attributes, bare `&`, and missing/multiple roots
 * without requiring browser `DOMParser` or Node `@xmldom/xmldom`.
 */
export function isStrictXmlWellFormed(xml: string): boolean {
  let i = xml.charCodeAt(0) === 0xfeff ? 1 : 0;
  const len = xml.length;
  const stack: string[] = [];
  let rootCount = 0;

  const skipWs = (): void => {
    while (i < len) {
      const c = xml.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) i++;
      else break;
    }
  };

  const readName = (): string | null => {
    if (i >= len) return null;
    const start = i;
    const first = xml.slice(i, i + 2);
    if (!XML_NAME_START.test(first)) return null;
    i++;
    while (i < len) {
      const ch = xml[i];
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "=" || ch === ">" || ch === "/" || ch === "<") break;
      if (!XML_NAME_CHAR.test(ch)) return null;
      i++;
    }
    return xml.slice(start, i);
  };

  let nextAmp = xml.indexOf("&", 0);
  let nextLt = xml.indexOf("<", 0);

  const checkEntitiesInRange = (start: number, end: number): boolean => {
    if (nextAmp >= 0 && nextAmp < start) {
      nextAmp = xml.indexOf("&", start);
    }
    let idx = nextAmp;
    while (idx >= 0 && idx < end) {
      if (!XML_ENTITY_REF.test(xml.slice(idx, Math.min(end, idx + 48)))) {
        return false;
      }
      nextAmp = xml.indexOf("&", idx + 1);
      idx = nextAmp;
    }
    return true;
  };

  while (i < len) {
    const ch = xml.charCodeAt(i);
    if (ch !== 0x3c /* < */) {
      const nextLt = xml.indexOf("<", i);
      const end = nextLt < 0 ? len : nextLt;
      const textSlice = xml.slice(i, end);
      if (stack.length === 0) {
        if (textSlice.trim().length > 0) return false;
      } else {
        if (textSlice.includes("]]>")) return false;
        if (!checkEntitiesInRange(i, end)) return false;
      }
      i = end;
      continue;
    }

    // Markup starts at `<`.
    if (xml.startsWith("<!--", i)) {
      const close = xml.indexOf("-->", i + 4);
      if (close < 0) return false;
      if (xml.slice(i + 4, close).includes("--")) return false;
      i = close + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", i)) {
      if (stack.length === 0) return false;
      const close = xml.indexOf("]]>", i + 9);
      if (close < 0) return false;
      i = close + 3;
      continue;
    }
    if (xml.startsWith("<?", i)) {
      const close = xml.indexOf("?>", i + 2);
      if (close < 0) return false;
      i = close + 2;
      continue;
    }
    if (xml.startsWith("<!DOCTYPE", i) || xml.startsWith("<!doctype", i)) {
      if (rootCount > 0 || stack.length > 0) return false;
      i += 9;
      let bracketDepth = 0;
      let quote: string | null = null;
      while (i < len) {
        const c = xml[i++];
        if (quote) {
          if (c === quote) quote = null;
        } else if (c === '"' || c === "'") {
          quote = c;
        } else if (c === "[") {
          bracketDepth++;
        } else if (c === "]") {
          bracketDepth = Math.max(0, bracketDepth - 1);
        } else if (c === ">" && bracketDepth === 0) {
          break;
        }
      }
      if (quote || bracketDepth !== 0) return false;
      continue;
    }
    if (xml.charCodeAt(i + 1) === 0x2f /* / */) {
      i += 2;
      const name = readName();
      if (!name) return false;
      skipWs();
      if (xml.charCodeAt(i) !== 0x3e /* > */) return false;
      i++;
      const top = stack.pop();
      if (top !== name) return false;
      continue;
    }

    // Start tag or self-closing tag.
    i++;
    const tagName = readName();
    if (!tagName) return false;
    if (stack.length === 0) {
      rootCount++;
      if (rootCount > 1) return false;
    }
    const seenAttrs = new Set<string>();
    let selfClosing = false;
    while (i < len) {
      const beforeWs = i;
      skipWs();
      if (i >= len) return false;
      const c = xml.charCodeAt(i);
      if (c === 0x3e /* > */) {
        i++;
        break;
      }
      if (c === 0x2f /* / */) {
        if (xml.charCodeAt(i + 1) !== 0x3e /* > */) return false;
        selfClosing = true;
        i += 2;
        break;
      }
      if (i === beforeWs) return false; // Missing whitespace between attributes
      const attrName = readName();
      if (!attrName) return false;
      if (seenAttrs.has(attrName)) return false; // Duplicate attribute
      seenAttrs.add(attrName);
      skipWs();
      if (xml.charCodeAt(i) !== 0x3d /* = */) return false;
      i++;
      skipWs();
      const quote = xml[i];
      if (quote !== '"' && quote !== "'") return false;
      i++;
      const valStart = i;
      const valEnd = xml.indexOf(quote, valStart);
      if (valEnd < 0) return false;
      if (nextLt >= 0 && nextLt < valStart) {
        nextLt = xml.indexOf("<", valStart);
      }
      if (nextLt >= 0 && nextLt < valEnd) {
        return false;
      }
      if (!checkEntitiesInRange(valStart, valEnd)) return false;
      i = valEnd + 1;
    }
    if (!selfClosing) stack.push(tagName);
  }

  return rootCount === 1 && stack.length === 0;
}

function decodeXmlCharRefs(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(?:#x([0-9a-fA-F]+)|#([0-9]+)|(amp|lt|gt|quot|apos));/g, (match, hex, dec, named) => {
    if (named) {
      switch (named) {
        case "amp": return "&";
        case "lt": return "<";
        case "gt": return ">";
        case "quot": return '"';
        case "apos": return "'";
        default: return match;
      }
    }
    const code = hex ? Number.parseInt(hex, 16) : Number.parseInt(dec, 10);
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return match;
    try {
      return String.fromCodePoint(code);
    } catch {
      return match;
    }
  });
}

/**
 * In valid XHTML, `<style>` content is parsed under XML rules rather than HTML
 * raw-text rules: CDATA sections remain literal, while text outside CDATA has
 * XML character/entity references (e.g. `cover&amp;art.png`) decoded.
 */
function normalizeStrictXmlStyleNodes(doc: P5Document): void {
  const styles = collectP5Elements(doc, "style");
  for (const styleEl of styles) {
    for (const child of styleEl.childNodes) {
      if (!isP5Text(child)) continue;
      if (!child.value.includes("<![CDATA[") && !child.value.includes("&")) continue;
      const parts = child.value.split(/(<!\[CDATA\[[\s\S]*?\]\]>)/g);
      child.value = parts
        .map((part) => (part.startsWith("<![CDATA[") && part.endsWith("]]>")
          ? part.slice(9, -3)
          : decodeXmlCharRefs(part)))
        .join("");
    }
  }
}

export function parseChapterAst(
  rawHtml: string,
  strictXml: boolean,
): { doc: P5Document; downgraded: boolean } {
  const normalized = normalizeChapterMarkup(rawHtml);
  const downgraded = strictXml ? !isStrictXmlWellFormed(normalized) : false;
  const doc = parse5Parse(normalized, { scriptingEnabled: false });
  if (strictXml && !downgraded) {
    normalizeStrictXmlStyleNodes(doc);
  }
  return { doc, downgraded };
}

/**
 * Lightweight XmlElementLike adapter around a parse5 AST element so existing
 * pure layout classifiers (`findMultiImageGroups`, `isFullPageImage`,
 * `linkedImagePage`) operate directly on the parse5 AST without duplicating
 * their heuristics or creating browser DOM nodes.
 */
export interface P5XmlElementWrapper extends XmlElementLike {
  readonly raw: P5Element;
  readonly parentNode: P5XmlNodeWrapper | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

export type P5XmlNodeWrapper = P5XmlElementWrapper | (XmlNodeLike & { readonly raw: P5ChildNode });

export class P5XmlAdapter {
  private readonly cache = new WeakMap<P5Node, P5XmlNodeWrapper>();

  wrap(node: P5Element): P5XmlElementWrapper;
  wrap(node: P5ChildNode): P5XmlNodeWrapper;
  wrap(node: P5Node): P5XmlNodeWrapper {
    const existing = this.cache.get(node);
    if (existing) return existing;
    if (isP5Element(node)) {
      const adapter = this;
      const wrapper: P5XmlElementWrapper = {
        raw: node,
        nodeType: 1,
        get localName() {
          const name = node.tagName;
          const idx = name.indexOf(":");
          return idx === -1 ? name : name.slice(idx + 1);
        },
        get nodeName() { return node.tagName; },
        get tagName() { return node.tagName; },
        get textContent() { return getP5TextContent(node); },
        get parentNode() {
          return node.parentNode && isP5Element(node.parentNode)
            ? adapter.wrap(node.parentNode)
            : null;
        },
        get childNodes() {
          return node.childNodes.map((child) => adapter.wrap(child));
        },
        get attributes() {
          return node.attrs.map((attr) => ({
            name: attrQualifiedName(attr),
            value: attr.value,
          }));
        },
        getAttribute(name: string) {
          return getP5Attr(node, name);
        },
        setAttribute(name: string, value: string) {
          setP5Attr(node, name, value);
        },
        removeAttribute(name: string) {
          removeP5Attr(node, name);
        },
      };
      this.cache.set(node, wrapper);
      return wrapper;
    }
    const childWrapper: P5XmlNodeWrapper = {
      raw: node as P5ChildNode,
      nodeType: isP5Text(node) ? 3 : isP5Comment(node) ? 8 : 0,
      nodeName: node.nodeName,
      get textContent() {
        return isP5Text(node) ? node.value : isP5Comment(node) ? node.data : null;
      },
      childNodes: [],
    };
    this.cache.set(node, childWrapper);
    return childWrapper;
  }
}

function escapeText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeStyleRawText(value: string): string {
  // Keep `>`, `+`, `~` raw inside HTML `<style>`, keep `<` escaped as `&lt;`
  // so CSS values can never introduce a real `</style>` end tag, and restore
  // `&gt;` to `>` to match `restoreStyleRawTextCombinators`.
  return value.replace(/</g, "&lt;").replace(/&gt;/g, ">");
}

/**
 * XML-compatible HTML serializer for parse5 ASTs:
 * - Emits self-closing HTML void tags (`<br/>`, `<img .../>`, `<meta .../>`)
 * - Preserves raw CSS combinators in `<style>` while escaping `<` -> `&lt;`
 * - Preserves attribute prefixes (`xlink:href`, `xml:lang`, `epub:type`)
 * - Skips bogus `?xml` comments generated when parse5 reads XML declarations
 */
export function serializeP5Document(doc: P5Document): string {
  const parts: string[] = [];

  const emitNode = (node: P5ChildNode, parentTagLower: string): void => {
    if (isP5DocType(node)) {
      if (node.name) {
        parts.push(`<!DOCTYPE ${node.name}>`);
      }
      return;
    }
    if (isP5Comment(node)) {
      if (parentTagLower === "" && /^\?xml\b/i.test(node.data)) return;
      parts.push(`<!--${node.data}-->`);
      return;
    }
    if (isP5Text(node)) {
      if (parentTagLower === "style") {
        parts.push(escapeStyleRawText(node.value));
      } else {
        parts.push(escapeText(node.value));
      }
      return;
    }
    if (!isP5Element(node)) return;

    const tagName = node.tagName;
    const tagLower = tagName.toLowerCase();
    parts.push("<", tagName);
    for (const attr of node.attrs) {
      const qName = attrQualifiedName(attr);
      parts.push(" ", qName, '="', escapeAttr(attr.value), '"');
    }
    if (node.namespaceURI === HTML_NS && VOID_HTML_TAGS.has(tagLower)) {
      parts.push("/>");
      return;
    }
    parts.push(">");
    for (const child of node.childNodes) {
      emitNode(child, tagLower);
    }
    parts.push("</", tagName, ">");
  };

  for (const child of doc.childNodes) {
    emitNode(child, "");
  }
  return parts.join("");
}
