import type { XmlElementLike, XmlNodeLike } from "./xml";
import { childElements, findElements, localNameOf } from "./xml";
import type {
  BookCreator,
  BookIssue,
  BookMetadata,
  BookRichMetadata,
  BookSeries,
  GuideRef,
  ManifestItem,
  SpineItem,
} from "./types";

export interface ParsedOpf {
  version: 2 | 3;
  /** package@version 是否有可识别声明；缺失时阅读层按 EPUB 3 容错。 */
  versionDeclared: boolean;
  /** spine 中因 idref 缺失或 manifest 找不到而跳过的条目数。 */
  spineSkipped: number;
  metadata: BookMetadata;
  manifest: Map<string, ManifestItem>;
  spine: SpineItem[];
  /** spine@page-progression-direction; "default" and absent mean the book does not say. */
  pageProgression?: "ltr" | "rtl";
  guide: GuideRef[];
  /** meta 元素的 name/content 与 property/content（epub3）原始列表 */
  metaPairs: Array<{ name: string; content: string }>;
  issues: BookIssue[];
}

const DC_FIELDS = [
  "date",
  "rights",
  "source",
  "type",
  "format",
  "relation",
  "coverage",
] as const;

function attr(el: XmlElementLike, name: string): string {
  return el.getAttribute(name) ?? "";
}

function series(name: string, source: BookSeries["source"], positionRaw?: string): BookSeries {
  const result: BookSeries = { name, source };
  if (positionRaw) {
    result.positionRaw = positionRaw;
    const position = Number(positionRaw);
    if (/^\d+(?:\.\d+)?$/.test(positionRaw) && Number.isFinite(position)) {
      result.positionNum = position;
    }
  }
  return result;
}

function parseMetadata(children: XmlElementLike[], uid: string, metaPairs: ParsedOpf["metaPairs"]): BookMetadata {
  const metadata: BookMetadata = { title: "", identifier: "", language: "" };
  // refines 可以出现在目标节点之前或之后。空标签不覆盖有效角色。
  const refinements = new Map<string, string>();
  const calibre = new Map<string, string>();
  for (const el of children) {
    if (localNameOf(el) !== "meta") continue;
    const ref = attr(el, "refines").trim();
    const text = (el.textContent ?? "").trim();
    const prop = attr(el, "property");
    const name = attr(el, "name");
    const content = attr(el, "content");
    if (prop === "dcterms:modified") metadata.modified = text;
    metaPairs.push({ name: prop || name || "meta", content: prop ? text : content || text });
    if (ref.startsWith("#") && ref.length > 1 && prop && text) {
      const key = `${ref.slice(1)}:${prop}`;
      if (!refinements.has(key)) refinements.set(key, text);
    }
    if (name.startsWith("calibre:") && content.trim() && !calibre.has(name)) calibre.set(name, content.trim());
  }

  let uniqueIdentifier: string | undefined;
  const rich: BookRichMetadata = { creators: [] };
  const subjects = new Set<string>();
  let priority = Infinity;
  for (const el of children) {
    const name = localNameOf(el);
    if (name === "identifier") {
      const text = (el.textContent ?? "").replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
      if (uid && attr(el, "id") === uid) uniqueIdentifier ??= text;
      metadata.identifier ||= text;
      continue;
    }
    const text = el.textContent?.trim();
    if (!text) continue;
    const id = attr(el, "id");
    const refined = (property: string) => refinements.get(`${id}:${property}`);
    if (name === "title" || name === "language") {
      metadata[name] ||= text;
    } else if (name === "creator" || name === "contributor") {
      const role = (refined("role") || attr(el, "opf:role") || attr(el, "role")).trim().toLowerCase() || undefined;
      if (name === "contributor" && !role) continue;
      const people = name === "creator" ? rich.creators : (rich.contributors ??= []);
      if (!people.some((p) => p.name === text && p.role === role)) {
        people.push(role ? { name: text, role } : { name: text });
      }
    } else if (name === "meta" && attr(el, "property") === "belongs-to-collection") {
      const type = refined("collection-type")?.toLowerCase();
      const rank = type === "series" ? 0 : !type ? 1 : type === "set" ? 2 : 3;
      if (rank < priority) {
        priority = rank;
        rich.series = series(text, "epub3", refined("group-position"));
      }
    } else if (name === "subject") {
      metadata.subject = text;
      for (const subject of text.split(/[,，;；]/).map((s) => s.trim())) if (subject) subjects.add(subject);
    } else if (name === "publisher") {
      rich.publisher ??= text;
    } else if (name === "description" && !rich.description) {
      const plain = text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
      if (plain) rich.description = Array.from(plain).slice(0, 1000).join("");
    } else if ((DC_FIELDS as readonly string[]).includes(name)) {
      metadata[name] = text;
    }
  }
  metadata.title ||= "未命名书籍";
  metadata.identifier = uniqueIdentifier ?? metadata.identifier;
  const otherRole = ({ role }: BookCreator) => Number(!!role && role !== "aut");
  rich.creators.sort((a, b) => otherRole(a) - otherRole(b));
  if (subjects.size) rich.subjects = [...subjects];
  const fallback = calibre.get("calibre:series");
  if (!rich.series && fallback) rich.series = series(fallback, "calibre", calibre.get("calibre:series_index"));
  if (rich.creators.length) metadata.creator = [...new Set(rich.creators.map((c) => c.name))].join(" · ");
  if (rich.contributors) metadata.contributor = rich.contributors.map((c) => c.name).join(" · ");
  if (rich.publisher) metadata.publisher = rich.publisher;
  if (rich.description) metadata.description = rich.description;
  if (rich.creators.length || rich.contributors || rich.series || rich.subjects || rich.publisher || rich.description) {
    metadata.richMeta = rich;
  }
  return metadata;
}

/** 解析 OPF 包文档。doc 为已解析的 XML Document。 */
export function parseOpf(root: XmlNodeLike): ParsedOpf {
  const issues: BookIssue[] = [];
  const packageEl = findElements(root, "package")[0];
  if (!packageEl) throw new Error("OPF 中找不到 <package> 元素");

  const versionAttr = attr(packageEl, "version").trim();
  const versionDeclared = /^\d+(?:\.\d+)?$/.test(versionAttr);
  const version: 2 | 3 = versionAttr.startsWith("2") ? 2 : 3;

  // ---- metadata ----
  const metaPairs: ParsedOpf["metaPairs"] = [];
  const metaEl = findElements(packageEl, "metadata")[0];
  const metadata = parseMetadata(metaEl ? childElements(metaEl) : [], attr(packageEl, "unique-identifier"), metaPairs);

  // ---- manifest ----
  const manifest = new Map<string, ManifestItem>();
  const manifestEl = findElements(packageEl, "manifest")[0];
  if (manifestEl) {
    for (const item of findElements(manifestEl, "item")) {
      const id = attr(item, "id");
      if (!id) {
        issues.push({
          kind: "book_error",
          source: "opf:manifest",
          message: "manifest item 缺少 id，已跳过",
        });
        continue;
      }
      const mediaType = attr(item, "media-type");
      if (!mediaType) {
        issues.push({
          kind: "book_error",
          source: "opf:manifest",
          message: `manifest item "${id}" 缺少 media-type`,
        });
      }
      const properties = attr(item, "properties")
        .split(/\s+/)
        .filter(Boolean);
      const fallback = attr(item, "fallback") || undefined;
      manifest.set(id, {
        id,
        href: attr(item, "href"),
        mediaType,
        properties,
        fallback,
      });
    }
  }

  // ---- spine ----
  const spine: SpineItem[] = [];
  let spineSkipped = 0;
  const spineEl = findElements(packageEl, "spine")[0];
  const progression = spineEl ? attr(spineEl, "page-progression-direction").trim().toLowerCase() : "";
  const pageProgression = progression === "rtl" || progression === "ltr" ? progression : undefined;
  if (spineEl) {
    for (const ref of findElements(spineEl, "itemref")) {
      const idref = attr(ref, "idref");
      if (!idref || !manifest.has(idref)) {
        spineSkipped += 1;
        issues.push({
          kind: "book_error",
          source: "opf:spine",
          message: `spine 引用了不存在的 item "${idref}"`,
        });
        continue;
      }
      spine.push({
        idref,
        linear: attr(ref, "linear") !== "no",
        ...(attr(ref, "properties").trim()
          ? { properties: attr(ref, "properties").trim().split(/\s+/) }
          : {}),
      });
    }
  }

  // ---- guide ----
  const guide: GuideRef[] = [];
  const guideEl = findElements(packageEl, "guide")[0];
  if (guideEl) {
    for (const ref of findElements(guideEl, "reference")) {
      guide.push({
        type: attr(ref, "type"),
        title: attr(ref, "title") || undefined,
        href: attr(ref, "href"),
      });
    }
  }

  return { version, versionDeclared, spineSkipped, metadata, manifest, spine, pageProgression, guide, metaPairs, issues };
}

/** 从 metaPairs 里取 EPUB3 rendition 信息。 */
export function renditionInfo(
  metaPairs: Array<{ name: string; content: string }>,
  manifest: Map<string, ManifestItem>
): { fixedLayout: boolean; viewport?: string } {
  let fixedLayout = false;
  let viewport: string | undefined;
  let coverId: string | undefined;
  for (const { name, content } of metaPairs) {
    if (name === "rendition:layout" && content === "pre-paginated") {
      fixedLayout = true;
    } else if (name === "rendition:viewport") {
      viewport = content;
    } else if (name === "cover" && content) {
      coverId = content;
    }
  }
  void manifest;
  void coverId;
  return { fixedLayout, viewport };
}
