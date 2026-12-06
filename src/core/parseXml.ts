import { parseInertHtml, parseInertHtmlInto } from "./inertHtml";

/**
 * 跨环境 XML 解析：浏览器用 DOMParser，Node（测试）用 @xmldom/xmldom。
 * 解析失败的检测由调用方通过 hasParserError 完成。
 */

type XmlErrorLevel = "warning" | "error" | "fatalError";

/**
 * xmldom 0.9 rejects an undeclared prefix as a fatal NamespaceError. EPUB
 * fragments in this code base (and older xmldom releases) treat the standard
 * EPUB/OPF prefixes as implicitly bound, so seed their canonical namespaces;
 * declarations in the document still take precedence.
 */
const DEFAULT_XMLNS = {
  epub: "http://www.idpf.org/2007/ops",
  xlink: "http://www.w3.org/1999/xlink",
  svg: "http://www.w3.org/2000/svg",
  math: "http://www.w3.org/1998/Math/MathML",
  dc: "http://purl.org/dc/elements/1.1/",
  opf: "http://www.idpf.org/2007/opf",
};

interface XmlDomModule {
  DOMParser: new (options?: {
    xmlns?: Readonly<Record<string, string>>;
    onError?: (level: XmlErrorLevel, message: string, context: { doc?: Document }) => void;
  }) => { parseFromString(xml: string, mimeType?: string): Document };
  DOMImplementation: new () => {
    createDocument(namespace: string | null, qualifiedName: string): Document;
    createHTMLDocument(title?: string | false): Document;
  };
  XMLSerializer: new () => { serializeToString(node: unknown): string };
}

let nodeModule: Promise<XmlDomModule> | null = null;

function getNodeModule(): Promise<XmlDomModule> {
  nodeModule ??= import("@xmldom/xmldom") as Promise<unknown> as Promise<XmlDomModule>;
  return nodeModule;
}

/**
 * 解析 XML 文本。mime 传 "application/xml"（严格）或 "text/html"（宽松）。
 * 返回 Document；解析失败时文档中会含 <parsererror>，用 hasParserError 检测。
 */
export async function parseXmlText(
  xml: string,
  mime: "application/xml" | "text/html" = "application/xml"
): Promise<Document> {
  if (mime === "text/html" && typeof document !== "undefined" && typeof document.implementation?.createHTMLDocument === "function") {
    return parseInertHtml(xml);
  }
  if (typeof DOMParser !== "undefined") {
    // 浏览器：DOMParser 失败时原生注入 <parsererror>
    return new DOMParser().parseFromString(xml, mime as DOMParserSupportedType);
  }
  const mod = await getNodeModule();
  // Node：xmldom 0.9 的 onError 回调取代了旧的 errorHandler 对象；fatalError
  // 之后 parseFromString 必定抛出 ParseError，但 context.doc 保留了失败前的树。
  let failed = false;
  let partial: Document | undefined;
  const parser = new mod.DOMParser({
    xmlns: DEFAULT_XMLNS,
    onError(level, _message, context) {
      if (level !== "fatalError") return;
      failed = true;
      partial = context?.doc;
    },
  });
  let doc: Document;
  try {
    doc = parser.parseFromString(xml, mime);
  } catch (error) {
    if (!failed) throw error;
    doc = partial ?? new mod.DOMImplementation().createDocument(null, "");
  }
  if (failed && mime === "text/html") {
    // xmldom 0.9 no longer recovers from malformed HTML. Rebuild the loose
    // path with the same parse5 tree the browser uses so content is retained.
    doc = parseInertHtmlInto(new mod.DOMImplementation().createHTMLDocument(false), xml);
  }
  if (failed) {
    // xmldom 不注入 <parsererror>，用标记属性代替（hasParserError 会检查）
    try {
      (doc as unknown as { __parserFailed?: boolean }).__parserFailed = true;
    } catch {
      /* ignore */
    }
  }
  return doc;
}

/** 检测 XML 解析是否失败（DOMParser 注入 parsererror，xmldom 用标记属性）。 */
export function hasParserError(doc: Document): boolean {
  if (doc.getElementsByTagName("parsererror").length > 0) return true;
  return (doc as unknown as { __parserFailed?: boolean }).__parserFailed === true;
}

let nodeSerializer: { serializeToString(node: unknown): string } | null = null;

/** 跨环境序列化器：浏览器用 XMLSerializer，Node 用 @xmldom/xmldom。 */
export async function getSerializer(): Promise<{ serializeToString(node: unknown): string }> {
  if (typeof XMLSerializer !== "undefined") {
    return new XMLSerializer();
  }
  if (!nodeSerializer) {
    const mod = await getNodeModule();
    nodeSerializer = new mod.XMLSerializer();
  }
  return nodeSerializer;
}
