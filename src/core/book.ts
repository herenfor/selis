import { detectArchiveReferences, archiveHref, archiveRootPath, type ArchiveReferences } from "./archiveReferences";
import { unzipEpub, bytesToText } from "./zip";
import { parseOpf, renditionInfo, type ParsedOpf } from "./opf";
import { parseNcx } from "./ncx";
import { parseNav, isUsableHref } from "./nav";
import { findElements } from "./xml";
import { parseXmlText, hasParserError } from "./parseXml";
import { normalizePath, resolvePath, isExternalUrl, isFragmentOnly, splitHref } from "./paths";
import { isFontMediaType, isProtocolStreamableMediaType, guessMediaType } from "./mime";
import { ADOBE_OBFUSCATION, deobfuscateFont, IDPF_OBFUSCATION, type FontObfuscation } from "./fonts";
import { createArchiveClient, type ArchiveClient } from "./selectiveArchive";
import { archiveBootstrapPaths } from "./archiveBootstrapPaths";
import {
  EpubFormatError,
  assertContainer,
  assertOpf,
  assertParsedOpf,
  assertSpine,
  inspectBookStructure,
  throwIfFatal,
  type BookStructureInput,
  type ManifestResource,
  type UnlistedResource,
} from "./epubValidation";
import {
  findUnlistedResources,
  hasUnlistedRenderableEntries,
  type ScannableDocument,
} from "./chapterResourceScan";
import type {
  Book,
  BookIssue,
  BookRichMetadata,
  BookOptions,
  ManifestItem,
  Resource,
  TocNode,
} from "./types";

export class DrmError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DrmError";
  }
}

/** 从文件 Map 取内容；缺失返回 undefined。 */
function getText(
  files: Map<string, { name: string; data: Uint8Array }>,
  path: string
): string | undefined {
  const f = files.get(path);
  return f ? bytesToText(f.data) : undefined;
}

/** Separate href suffixes before decoding; literal ?/# may belong to the ZIP name. */
function manifestResourcePath(opfPath: string, href: string, references?: ArchiveReferences): string {
  if (references) return references.resolve(opfPath, href).path;
  const suffix = href.search(/[?#]/);
  return resolvePath(opfPath, suffix < 0 ? href : href.slice(0, suffix));
}

function inferredCoverMediaType(path: string): string | undefined {
  const extension = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  switch (extension) {
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "png":
      return "image/png";
    case "webp":
      return "image/webp";
    case "avif":
      return "image/avif";
    case "gif":
      return "image/gif";
    case "svg":
      return "image/svg+xml";
    default:
      return undefined;
  }
}

function isSupportedCoverCandidate(item: ManifestItem, path: string): boolean {
  return item.mediaType.toLowerCase().startsWith("image/") || Boolean(inferredCoverMediaType(path));
}

function hasCoverFilename(path: string): boolean {
  const base = path.split("/").pop() ?? "";
  const stem = base.replace(/\.[^.]+$/, "");
  return stem.toLowerCase() === "cover";
}

/**
 * 与桌面 Rust 后端保持相同候选契约。候选按 OPF manifest 源顺序检查，
 * 但只有实际存在、并且可作为图片处理的资源才能成为封面。
 */
function selectCoverHref(
  manifest: Map<string, ManifestItem>,
  metaPairs: Array<{ name: string; content: string }>,
  opfPath: string,
  resources: Map<string, Resource>,
  references?: ArchiveReferences
): string | undefined {
  const items = [...manifest.values()];
  const candidates: ManifestItem[] = [];
  candidates.push(...items.filter((item) => item.properties.includes("cover-image")));
  const coverMeta = metaPairs.find((meta) => meta.name === "cover");
  if (coverMeta?.content) {
    const item = manifest.get(coverMeta.content);
    if (item) candidates.push(item);
  }
  candidates.push(
    ...items.filter((item) => hasCoverFilename(manifestResourcePath(opfPath, item.href, references)))
  );

  for (const item of candidates) {
    const path = manifestResourcePath(opfPath, item.href, references);
    if (!resources.has(path) || !isSupportedCoverCandidate(item, path)) continue;
    return path;
  }
  return undefined;
}

/**
 * 把已解析的 Book 投影成结构检查输入。只读：不改变 Book、不触发额外解压。
 * spine 路径用 spineItemPath（与阅读/进度同一身份），manifest 路径用 OPF 基准解析。
 */
function structureInput(
  book: Book,
  entries: ReadonlySet<string>,
  mimetype: string | null,
  parsed: ParsedOpf,
  opfPath: string,
  references: ArchiveReferences | undefined,
  fixedLayout: boolean,
  viewport: string | undefined,
  unlistedResources: readonly UnlistedResource[] = [],
): BookStructureInput {
  const manifest: ManifestResource[] = [];
  for (const item of parsed.manifest.values()) {
    manifest.push({
      path: manifestResourcePath(opfPath, item.href, references),
      mediaType: item.mediaType,
      properties: item.properties,
      remote: item.properties.includes("remote-resources") || isExternalUrl(item.href),
    });
  }
  const spinePaths: string[] = [];
  for (let index = 0; index < book.spine.length; index += 1) {
    const path = spineItemPath(book, index);
    if (path) spinePaths.push(path);
  }
  return {
    entries,
    mimetype,
    spinePaths,
    spineSkipped: parsed.spineSkipped,
    manifest,
    unlistedResources,
    hasNav: [...parsed.manifest.values()].some((item) => item.properties.includes("nav")),
    hasNcx: [...parsed.manifest.values()].some((item) => item.mediaType === "application/x-dtbncx+xml"),
    versionDeclared: parsed.versionDeclared,
    fixedLayout,
    viewport,
  };
}

/** 章节/样式表是唯一会引用图片等资源的文本入口。 */
function scanPaths(
  parsed: ParsedOpf,
  opfPath: string,
  references: ArchiveReferences | undefined,
): { documents: string[]; manifestPaths: Set<string> } {
  const chapters = new Set<string>();
  const stylesheets = new Set<string>();
  const manifestPaths = new Set<string>();
  for (const item of parsed.manifest.values()) {
    const path = manifestResourcePath(opfPath, item.href, references);
    if (!path) continue;
    manifestPaths.add(path);
    const mediaType = (item.mediaType || guessMediaType(path)).toLowerCase();
    if (mediaType === "text/css" || /\.css$/i.test(path)) stylesheets.add(path);
  }
  for (const spineItem of parsed.spine) {
    const item = parsed.manifest.get(spineItem.idref);
    if (!item) continue;
    const path = manifestResourcePath(opfPath, item.href, references);
    if (!path) continue;
    const mediaType = (item.mediaType || guessMediaType(path)).toLowerCase();
    if (mediaType.includes("html") || /\.x?html?$/i.test(path)) chapters.add(path);
  }
  return { documents: [...chapters, ...stylesheets], manifestPaths };
}

function scanDocuments(
  paths: readonly string[],
  textFor: (path: string) => string | undefined,
): ScannableDocument[] {
  const documents: ScannableDocument[] = [];
  for (const path of new Set(paths)) {
    const text = textFor(path);
    if (text !== undefined) documents.push({ path, text });
  }
  return documents;
}

/**
 * 解析目录 href 并标记"无法使用"的条目：
 * - 空 / javascript:/mailto:/http(s): 等外部协议 → disabled
 * - 纯 # 锚点：仅当当前 nav/NCX 基准文档在 spine 中时绑定为同文档目标，否则 disabled
 * - 目标不在 spine 阅读流中 → disabled（UI 置灰提示）
 */
export function resolveTocHrefs(
  nodes: TocNode[],
  basePath: string,
  issues: BookIssue[],
  source: string,
  canNavigate: (resolvedHref: string) => boolean,
  references?: ArchiveReferences
): TocNode[] {
  return nodes.map((n) => {
    const rawHref = (n.href ?? "").trim();
    let href = rawHref;
    let disabled = false;
    const fragmentOnly = isFragmentOnly(rawHref);
    const usable = isUsableHref(rawHref);
    if (fragmentOnly) {
      // nav/NCX 中允许用 #id 指向目录文档自身；只有该文档本身位于
      // spine 时才有稳定的章节目标，避免把无上下文的 # 全局放行。
      if (canNavigate(archiveHref(references, basePath))) {
        const fragment = rawHref.slice(1);
        href = references ? references.href(basePath, references.resolve(basePath, rawHref).anchor) : archiveHref(undefined, basePath, fragment);
      } else {
        disabled = true;
      }
    } else if (!usable) {
      disabled = true;
    } else {
      if (references) {
        const target = references.resolve(basePath, href);
        href = target.path ? references.href(target.path, target.anchor) : "";
      } else href = resolvePath(basePath, href);
      if (!href) {
        disabled = true;
        issues.push({
          kind: "book_error",
          source,
          message: `目录条目 "${n.label}" 的 href 无效`,
        });
      } else if (!canNavigate(href)) {
        disabled = true;
      }
    }
    return {
      ...n,
      href,
      disabled: disabled || undefined,
      children: resolveTocHrefs(n.children, basePath, issues, source, canNavigate, references),
    };
  });
}

/** 解析 META-INF/encryption.xml：返回受保护资源路径与算法，识别字体混淆与 DRM。 */
async function parseEncryption(
  xml: string | undefined,
  issues: BookIssue[],
  references?: ArchiveReferences
): Promise<{ obfuscated: Map<string, FontObfuscation>; drm: boolean }> {
  const obfuscated = new Map<string, FontObfuscation>();
  if (!xml) return { obfuscated, drm: false };
  const doc = await parseXmlText(xml);
  if (hasParserError(doc)) {
    issues.push({
      kind: "book_error",
      source: "encryption.xml",
      message: "encryption.xml 解析失败，按无加密处理",
    });
    return { obfuscated, drm: false };
  }
  let drm = false;
  const dataEls = findElements(doc.documentElement, "EncryptedData");
  for (const ed of dataEls) {
    const methodEl = findElements(ed, "EncryptionMethod")[0];
    const algo = methodEl?.getAttribute("Algorithm") ?? "";
    const refEl = findElements(ed, "CipherReference")[0];
    const uri = refEl?.getAttribute("URI") ?? "";
    const path = uri ? (archiveRootPath(references, uri) || uri) : "";
    if (!path) continue;
    if (algo === IDPF_OBFUSCATION || algo === ADOBE_OBFUSCATION) {
      obfuscated.set(path, algo);
    } else if (/adept|9c5c/i.test(algo)) {
      drm = true;
      issues.push({
        kind: "book_error",
        source: "encryption.xml",
        message: `资源 "${path}" 使用 DRM 加密（${algo}），无法读取`,
      });
    } else {
      issues.push({
        kind: "book_error",
        source: "encryption.xml",
        message: `资源 "${path}" 使用未知加密算法（${algo}），已跳过`,
      });
    }
  }
  return { obfuscated, drm };
}

async function restoreFont(
  resource: Resource,
  algorithm: FontObfuscation,
  identifier: string,
  issues: BookIssue[],
): Promise<void> {
  if (!isFontMediaType(resource.mediaType)) {
    issues.push({
      kind: "book_error",
      source: "encryption.xml",
      message: `声明混淆的资源 "${resource.path}" 不是字体，已跳过`,
    });
    return;
  }
  try {
    resource.data = await deobfuscateFont(resource.data, identifier, algorithm);
  } catch (e) {
    issues.push({
      kind: "reader_error",
      source: "fonts",
      message: `字体混淆还原失败：${resource.path}（${(e as Error).message}）`,
    });
  }
}

function fallbackTocFromSpine(
  parsed: ParsedOpf,
  opfPath: string,
  issues: BookIssue[],
  references?: ArchiveReferences
): TocNode[] {
  const nodes: TocNode[] = [];
  for (const item of parsed.spine) {
    if (!item.linear) continue;
    const mi = parsed.manifest.get(item.idref);
    if (!mi) continue;
    const label = mi.href.split("/").pop()?.replace(/\.[a-z0-9]+$/i, "") || mi.id;
    nodes.push({
      label,
      href: archiveHref(references, manifestResourcePath(opfPath, mi.href, references)),
      children: [],
    });
  }
  if (nodes.length === 0) {
    issues.push({
      kind: "book_error",
      source: "toc",
      message: "书中既没有 nav/NCX 目录，spine 也为空",
    });
  }
  return nodes;
}

async function buildToc(
  files: Map<string, { name: string; data: Uint8Array }>,
  parsed: ParsedOpf,
  opfPath: string,
  issues: BookIssue[],
  references?: ArchiveReferences
): Promise<TocNode[]> {
  const manifest = parsed.manifest;
  // 找 nav 与 NCX 的 manifest item（NCX 按媒体类型识别，兼容未声明 spine@toc 的书）
  let navItem: ManifestItem | undefined;
  let ncxItem: ManifestItem | undefined;
  for (const item of manifest.values()) {
    if (item.properties.includes("nav")) navItem ??= item;
    if (item.mediaType === "application/x-dtbncx+xml") ncxItem ??= item;
  }

  // 可导航目标：spine 中各章的书内路径（目录条目目标必须在阅读流中）
  const spinePaths = new Set(
    parsed.spine
      .map((s) => manifest.get(s.idref))
      .filter((m): m is ManifestItem => Boolean(m))
      .map((m) => manifestResourcePath(opfPath, m.href, references))
  );
  const canNavigate = (href: string): boolean => spinePaths.has(references ? references.resolve(opfPath, href).path : splitHref(href).path);

  const tryNav = async (): Promise<TocNode[] | undefined> => {
    if (!navItem) return undefined;
    const path = manifestResourcePath(opfPath, navItem.href, references);
    const xml = getText(files, path);
    if (!xml) {
      issues.push({ kind: "book_error", source: "nav", message: "nav 文档缺失" });
      return undefined;
    }
    const doc = await parseXmlText(xml, "text/html");
    const nodes = parseNav(doc.documentElement);
    return resolveTocHrefs(nodes, path, issues, "nav", canNavigate, references);
  };

  const tryNcx = async (): Promise<TocNode[] | undefined> => {
    if (!ncxItem) return undefined;
    const path = manifestResourcePath(opfPath, ncxItem.href, references);
    const xml = getText(files, path);
    if (!xml) {
      issues.push({ kind: "book_error", source: "ncx", message: "NCX 文档缺失" });
      return undefined;
    }
    const doc = await parseXmlText(xml, "application/xml");
    if (hasParserError(doc)) {
      issues.push({ kind: "book_error", source: "ncx", message: "NCX 解析失败" });
      return undefined;
    }
    const nodes = parseNcx(doc.documentElement);
    return resolveTocHrefs(nodes, path, issues, "ncx", canNavigate, references);
  };

  // EPUB 3：nav 优先；EPUB 2：NCX 优先；两者都缺失则用 spine 兜底
  const [navNodes, ncxNodes] = await Promise.all([tryNav(), tryNcx()]);
  if (parsed.version === 3) {
    if (navNodes && navNodes.length > 0) return navNodes;
    if (ncxNodes && ncxNodes.length > 0) return ncxNodes;
  } else {
    if (ncxNodes && ncxNodes.length > 0) return ncxNodes;
    if (navNodes && navNodes.length > 0) return navNodes;
  }
  return fallbackTocFromSpine(parsed, opfPath, issues, references);
}

/**
 * 加载 EPUB：解压 → 容器 → OPF → 资源清单 → 目录 → 字体混淆还原。
 * 抛错：文件损坏/非 EPUB → Error；DRM → DrmError。
/**
 * 按需解压加载 EPUB：仅提取包结构、目录与正文文本清单，图像/多媒体等大二进制资源按需解压。
 */
export async function loadBookSelective(
  bytes: Uint8Array,
  options: BookOptions = {}
): Promise<Book> {
  const archiveClient = await createArchiveClient(bytes, {
    transfer: options.transferBytes === true,
  });
  return loadBookSelectiveWithArchive(archiveClient, options);
}

async function readPackage(archive: ArchiveClient) {
  const references = detectArchiveReferences(archive.directory);
  const paths = ["META-INF/container.xml", "mimetype"].filter((p) => archive.directory.has(p));
  const initFiles = paths.length ? await archive.extract(paths) : new Map<string, Uint8Array>();
  const container = initFiles.get("META-INF/container.xml");
  const opfPath = archiveRootPath(references, await assertContainer(container ? bytesToText(container) : null));
  const opfFiles = archive.directory.has(opfPath) ? await archive.extract([opfPath]) : new Map<string, Uint8Array>();
  const opfData = opfFiles.get(opfPath);
  if (!opfData) throw new EpubFormatError("epub.missing-opf", opfPath);
  const doc = await parseXmlText(bytesToText(opfData), "application/xml");
  assertParsedOpf(!hasParserError(doc), opfPath);
  return { references, initFiles, opfPath, opfFiles, parsed: parseOpf(doc.documentElement) };
}

/** 补扫只解压包声明和 OPF。 */
export async function readEpubRichMetadata(bytes: Uint8Array): Promise<BookRichMetadata | undefined> {
  const archive = await createArchiveClient(bytes);
  try {
    return (await readPackage(archive)).parsed.metadata.richMeta;
  } finally {
    archive.close();
  }
}

/**
 * 按需解压加载 EPUB，归档客户端由调用方提供。返回的 Book 持有归档所有权；
 * 本函数在加载失败时关闭归档。Android 原生路径用它避免整本 EPUB 跨 IPC。
 */
export async function loadBookSelectiveWithArchive(
  archiveClient: ArchiveClient,
  options: BookOptions = {}
): Promise<Book> {
  const issues: BookIssue[] = [];

  try {
    const { references, initFiles, opfPath, opfFiles, parsed } = await readPackage(archiveClient);
    assertSpine(parsed.spine.length);
    issues.push(...parsed.issues);

    // ---- 加密 / 字体混淆 / DRM ----
    const encPath = "META-INF/encryption.xml";
    const encData = archiveClient.directory.has(encPath)
      ? (await archiveClient.extract([encPath])).get(encPath)
      : undefined;
    const { obfuscated, drm } = await parseEncryption(encData && bytesToText(encData), issues, references);
    if (drm) throw new DrmError("此书受 DRM 保护，无法打开");
    const uniqueId = parsed.metadata.identifier;

    // 原生 Android 只解 buildToc 实际使用的首个 nav/NCX；Web/Windows 保持
    // 历史上所有 manifest 文本条目的首轮快速解压。
    const textPathsToExtract = new Set<string>();
    if (options.bootstrap === "native") {
      for (const path of archiveBootstrapPaths(
        opfPath,
        parsed.manifest,
        archiveClient.directory,
        options.parseToc !== false,
        references,
      )) {
        textPathsToExtract.add(path);
      }
    } else {
      for (const item of parsed.manifest.values()) {
        const path = manifestResourcePath(opfPath, item.href, references);
        if (!path || !archiveClient.directory.has(path)) continue;
        const mt = (item.mediaType || guessMediaType(path)).toLowerCase();
        if (
          mt.includes("html") ||
          mt.includes("xml") ||
          mt.includes("css") ||
          mt.includes("text") ||
          path.endsWith(".xhtml") ||
          path.endsWith(".html") ||
          path.endsWith(".css") ||
          path.endsWith(".xml") ||
          path.endsWith(".ncx")
        ) {
          textPathsToExtract.add(path);
        }
      }
    }

    const extractedTextMap = await archiveClient.extract(Array.from(textPathsToExtract));
    const allExtractedFiles = new Map<string, { name: string; data: Uint8Array }>();
    for (const [p, d] of initFiles) allExtractedFiles.set(p, { name: p, data: d });
    for (const [p, d] of opfFiles) allExtractedFiles.set(p, { name: p, data: d });
    for (const [p, d] of extractedTextMap) allExtractedFiles.set(p, { name: p, data: d });

    // ---- 目录 ----
    const toc =
      options.parseToc === false
        ? []
        : await buildToc(allExtractedFiles, parsed, opfPath, issues, references);

    // ---- 资源清单 ----
    const resources = new Map<string, Resource>();
    for (const item of parsed.manifest.values()) {
      const path = manifestResourcePath(opfPath, item.href, references);
      if (!path) {
        issues.push({
          kind: "book_error",
          source: "opf:manifest",
          message: `item "${item.id}" 的 href 无效`,
        });
        continue;
      }
      const isArchived = archiveClient.directory.has(path);
      if (!isArchived) {
        const remote = item.properties.includes("remote-resources") || isExternalUrl(item.href);
        if (remote) continue;
        issues.push({
          kind: "book_error",
          source: "opf:manifest",
          message: `manifest 声明的资源缺失：${path}`,
        });
        continue;
      }
      const mediaType = item.mediaType || guessMediaType(path);
      const preloadedData = extractedTextMap.get(path);
      const res = { path, data: preloadedData ?? new Uint8Array(0), mediaType, loaded: !!preloadedData };
      const algorithm = obfuscated.get(path);
      if (preloadedData && algorithm) await restoreFont(res, algorithm, uniqueId, issues);
      resources.set(path, res);
    }

    // ---- 封面与初始章节识别 ----
    const coverHref = selectCoverHref(parsed.manifest, parsed.metaPairs, opfPath, resources, references);

    /**
     * 同一路径的按需解压只保留一个 Promise。并发调用命中同一批资源时复用
     * 正在进行的解压，而不是重复 inflate 同一 ZIP 项。
     */
    const pendingResourceLoads = new Map<string, Promise<void>>();
    const ensureResources = async (paths: Iterable<string>): Promise<void> => {
      const awaited = new Set<Promise<void>>();
      const toFetch: string[] = [];
      for (const p of new Set(paths)) {
        const res = resources.get(p);
        if (!res || res.loaded !== false) continue;
        const pending = pendingResourceLoads.get(p);
        if (pending) {
          awaited.add(pending);
          continue;
        }
        if (archiveClient.directory.has(p)) toFetch.push(p);
      }

      if (toFetch.length > 0) {
        let resolveBatch!: () => void;
        let rejectBatch!: (error: unknown) => void;
        const batchPromise = new Promise<void>((resolve, reject) => {
          resolveBatch = resolve;
          rejectBatch = reject;
        });
        for (const p of toFetch) pendingResourceLoads.set(p, batchPromise);
        awaited.add(batchPromise);
        void (async () => {
          try {
            const batchResult = await archiveClient.extract(toFetch);
            for (const p of toFetch) {
              const data = batchResult.get(p);
              const res = resources.get(p);
              if (!res || data === undefined) continue;
              res.data = data;
              const algorithm = obfuscated.get(p);
              if (algorithm) await restoreFont(res, algorithm, uniqueId, issues);
              res.loaded = true;
            }
            resolveBatch();
          } catch (error) {
            rejectBatch(error);
          } finally {
            for (const p of toFetch) {
              if (pendingResourceLoads.get(p) === batchPromise) {
                pendingResourceLoads.delete(p);
              }
            }
          }
        })();
      }

      if (awaited.size > 0) await Promise.all(awaited);
    };

    const readResource = async (path: string): Promise<Uint8Array | undefined> => {
      let res = resources.get(path);
      if (res && res.loaded !== false) return res.data;
      await ensureResources([path]);
      res = resources.get(path);
      return res && res.loaded !== false ? res.data : undefined;
    };

    // 若封面存在且属于图片候选，按入口需要提前解压。原生 reader/index
    // 不预解封面，避免把书架封面预算和首屏资源峰值混在一起。
    if (
      options.preloadCover !== false &&
      coverHref &&
      resources.has(coverHref) &&
      !resources.get(coverHref)!.loaded
    ) {
      await ensureResources([coverHref]);
    }

    const { fixedLayout, viewport } = renditionInfo(parsed.metaPairs, parsed.manifest);

    const protocolUrlFor = archiveClient.protocolUrlFor
      ? (path: string): string | undefined => {
          const res = resources.get(path);
          if (!res) return undefined;
          // Obfuscated EPUB fonts must stay on JS de-obfuscation + blob URLs.
          if (obfuscated.has(path)) return undefined;
          if (!isProtocolStreamableMediaType(res.mediaType, path)) return undefined;
          return archiveClient.protocolUrlFor?.(path);
        }
      : undefined;

    const book: Book = {
      version: parsed.version,
      opfPath,
      metadata: parsed.metadata,
      manifest: parsed.manifest,
      spine: parsed.spine,
      guide: parsed.guide,
      toc,
      resources,
      archiveReferences: references,
      coverHref,
      fixedLayout,
      pageProgression: parsed.pageProgression,
      viewport,
      issues,
      drmProtected: false,
      ensureResources,
      readResource,
      protocolUrlFor,
      protocolScopePrefix: protocolUrlFor ? archiveClient.protocolScopePrefix : undefined,
      scanChapters: archiveClient.scanChapters?.bind(archiveClient),
      archive: { close: () => archiveClient.close() },
    };
    const archiveKeys = new Set(archiveClient.directory.keys());
    const mimetypeBytes = initFiles.get("mimetype");
    const baseStructure = inspectBookStructure(
      structureInput(
        book,
        archiveKeys,
        mimetypeBytes ? bytesToText(mimetypeBytes) : null,
        parsed,
        opfPath,
        references,
        fixedLayout,
        viewport,
      ),
    );
    throwIfFatal(baseStructure);

    // 章节/样式表引用了 ZIP 里存在、但未写进 OPF manifest 的图片时，
    // resources 没有条目，sanitize 只能移除 src。这里在 fatal 判定后做一次
    // 只读扫描；扫描失败不能阻止开书，最多退回基础结构报告。
    // P2-02: 先以零 I/O 目录预筛排除 99% 无未登记可渲染资源的书；在
    // `bootstrap: "native"` 懒加载路径严禁为扫未登记资源而整本解压全部章节
    // （最多只按需预读初始章节并复用进 resources，其余章节惰性读取）。
    let unlisted: UnlistedResource[] = [];
    if (options.scanUnlistedResources !== false) {
      try {
        const scan = scanPaths(parsed, opfPath, references);
        if (hasUnlistedRenderableEntries(scan.manifestPaths, archiveKeys)) {
          const scanSet = new Set(scan.documents);
          const texts = new Map<string, string>();
          for (const [path, data] of extractedTextMap) {
            if (scanSet.has(path)) texts.set(path, bytesToText(data));
          }
          if (options.bootstrap === "native") {
            const clampedIdx =
              typeof options.initialSpineIndex === "number" &&
              Number.isInteger(options.initialSpineIndex) &&
              options.initialSpineIndex >= 0 &&
              options.initialSpineIndex < parsed.spine.length
                ? options.initialSpineIndex
                : Math.max(0, parsed.spine.findIndex((item) => item.linear !== false));
            const initialPath = spineItemPath(book, clampedIdx) ?? scan.documents[0];
            if (
              initialPath &&
              scanSet.has(initialPath) &&
              !texts.has(initialPath) &&
              archiveClient.directory.has(initialPath)
            ) {
              const extracted = await archiveClient.extract([initialPath]);
              const data = extracted.get(initialPath);
              if (data !== undefined) {
                texts.set(initialPath, bytesToText(data));
                // Cache the initial chapter into `resources` so first render reuses it with 0 extra IPC!
                const res = resources.get(initialPath);
                if (res && res.loaded === false) {
                  res.data = data;
                  res.loaded = true;
                }
              }
            }
          }
          unlisted = findUnlistedResources(
            scanDocuments(scan.documents, (path) => texts.get(path)),
            scan.manifestPaths,
            archiveKeys,
            references,
          );
        }
      } catch {
        unlisted = [];
      }
    }

    const structure = unlisted.length > 0
      ? inspectBookStructure(
          structureInput(
            book,
            archiveKeys,
            mimetypeBytes ? bytesToText(mimetypeBytes) : null,
            parsed,
            opfPath,
            references,
            fixedLayout,
            viewport,
            unlisted,
          ),
        )
      : baseStructure;
    book.structure = structure;
    return book;
  } catch (err) {
    archiveClient.close();
    throw err;
  }
}

/** 使用已建立的 ArchiveClient 加载 EPUB（供 Android 原生按需归档路径使用）。 */
export async function loadBookFromArchive(
  archiveClient: ArchiveClient,
  options: BookOptions = {}
): Promise<Book> {
  return loadBookSelectiveWithArchive(archiveClient, {
    bootstrap: "native",
    preloadCover: false,
    ...options,
  });
}

/**
 * 加载 EPUB：解压 → 容器 → OPF → 资源清单 → 目录 → 字体混淆还原。
 * 抛错：文件损坏/非 EPUB → Error；DRM → DrmError。
 */
export async function loadBook(bytes: Uint8Array, options: BookOptions = {}): Promise<Book> {
  if (options.selective === true) {
    return loadBookSelective(bytes, options);
  }
  const issues: BookIssue[] = [];
  const files = unzipEpub(bytes);
  const references = detectArchiveReferences(files);

  const containerXml = getText(files, "META-INF/container.xml");
  const opfPath = archiveRootPath(references, await assertContainer(containerXml));
  const opfXml = getText(files, opfPath);
  assertOpf(opfXml, opfPath);
  const opfDoc = await parseXmlText(opfXml, "application/xml");
  assertParsedOpf(!hasParserError(opfDoc), opfPath);
  const parsed = parseOpf(opfDoc.documentElement);
  assertSpine(parsed.spine.length);
  issues.push(...parsed.issues);

  // ---- 资源清单 ----
  const resources = new Map<string, Resource>();
  for (const item of parsed.manifest.values()) {
    // 基准是 OPF 文件本身（其所在目录为相对引用起点）
    const path = manifestResourcePath(opfPath, item.href, references);
    if (!path) {
      issues.push({
        kind: "book_error",
        source: "opf:manifest",
        message: `item "${item.id}" 的 href 无效`,
      });
      continue;
    }
    const f = files.get(path);
    if (!f) {
      // 远程资源（绝对 URL，或 properties="remote-resources"）不要求容器内有文件；
      // 个别测试书声明 remote 但仍带本地副本，下面有副本时正常收录
      const remote =
        item.properties.includes("remote-resources") || isExternalUrl(item.href);
      if (remote) continue;
      issues.push({
        kind: "book_error",
        source: "opf:manifest",
        message: `manifest 声明的资源缺失：${path}`,
      });
      continue;
    }
    const mediaType = item.mediaType || guessMediaType(path);
    resources.set(path, { path, data: f.data, mediaType, loaded: true });
  }

  // ---- 封面 ----
  const coverHref = selectCoverHref(parsed.manifest, parsed.metaPairs, opfPath, resources, references);

  // ---- 加密 / 字体混淆 / DRM ----
  const { obfuscated, drm } = await parseEncryption(getText(files, "META-INF/encryption.xml"), issues, references);
  if (drm) {
    throw new DrmError("此书受 DRM 保护，无法打开");
  }
  const uniqueId = parsed.metadata.identifier;
  for (const [p, algorithm] of obfuscated) {
    const res = resources.get(p);
    if (res) await restoreFont(res, algorithm, uniqueId, issues);
  }

  // ---- 目录 ----
  const toc =
    options.parseToc === false
      ? []
      : await buildToc(files, parsed, opfPath, issues, references);

  const { fixedLayout, viewport } = renditionInfo(parsed.metaPairs, parsed.manifest);

  const book: Book = {
    version: parsed.version,
    opfPath,
    metadata: parsed.metadata,
    manifest: parsed.manifest,
    spine: parsed.spine,
    guide: parsed.guide,
    toc,
    resources,
    archiveReferences: references,
    coverHref,
    fixedLayout,
    pageProgression: parsed.pageProgression,
    viewport,
    issues,
    drmProtected: false,
    ensureResources: async () => {},
    readResource: async (path: string) => resources.get(path)?.data,
  };
  const baseStructure = inspectBookStructure(
    structureInput(
      book,
      new Set(files.keys()),
      getText(files, "mimetype") ?? null,
      parsed,
      opfPath,
      references,
      fixedLayout,
      viewport,
    ),
  );
  throwIfFatal(baseStructure);

  // 只读扫描：引用存在但未列入 manifest 的图片/样式资源。普通加载所有文本
  // 已在 files 中，不需要额外解压；扫描失败只退回基础报告。
  let unlisted: UnlistedResource[] = [];
  if (options.scanUnlistedResources !== false) {
    try {
      const fileKeys = new Set(files.keys());
      const scan = scanPaths(parsed, opfPath, references);
      if (hasUnlistedRenderableEntries(scan.manifestPaths, fileKeys)) {
        unlisted = findUnlistedResources(
          scanDocuments(scan.documents, (path) => getText(files, path)),
          scan.manifestPaths,
          fileKeys,
          references,
        );
      }
    } catch {
      unlisted = [];
    }
  }

  const structure = unlisted.length > 0
    ? inspectBookStructure(
        structureInput(
          book,
          new Set(files.keys()),
          getText(files, "mimetype") ?? null,
          parsed,
          opfPath,
          references,
          fixedLayout,
          viewport,
          unlisted,
        ),
      )
    : baseStructure;
  book.structure = structure;
  return book;
}

interface BookSpineLookup {
  spine: Book["spine"];
  spineLength: number;
  manifest: Book["manifest"];
  manifestSize: number;
  opfPath: string;
  archiveReferences: Book["archiveReferences"];
  /** Parallel arrays indexed by spine index; hrefs[i] guards against in-place mutation. */
  hrefs: Array<string | undefined>;
  paths: Array<string | undefined>;
  indexByPath: Map<string, number> | null;
  opfDir: string;
}

interface BookTocLookup {
  toc: Book["toc"];
  tocLength: number;
  opfPath: string;
  archiveReferences: Book["archiveReferences"];
  /** First non-empty TOC label in pre-order DFS for each normalized target path. */
  ownLabelByPath: Map<string, string>;
}

interface BookLookupCache {
  spine?: BookSpineLookup;
  toc?: BookTocLookup;
}

/**
 * Per-Book derived lookup caches (spine paths, reverse index, TOC own labels).
 * Books are immutable after load until `disposeBook()` evicts the entry; top-level
 * reference/length/size/opfPath/archiveReferences changes auto-invalidate, and
 * `spineItemPath` / `spineIndexForEntryKey` verify cached hrefs to catch in-place
 * manifest mutations or same-size entry replacements without O(N) scans.
 */
const bookLookupCache = new WeakMap<Book, BookLookupCache>();

function getSpineLookup(book: Book): BookSpineLookup {
  let entry = bookLookupCache.get(book);
  const cached = entry?.spine;
  if (
    cached &&
    cached.spine === book.spine &&
    cached.spineLength === book.spine.length &&
    cached.manifest === book.manifest &&
    cached.manifestSize === book.manifest.size &&
    cached.opfPath === book.opfPath &&
    cached.archiveReferences === book.archiveReferences
  ) {
    return cached;
  }
  const opfDir = book.opfPath.includes("/")
    ? book.opfPath.slice(0, book.opfPath.lastIndexOf("/"))
    : "";
  const spineLookup: BookSpineLookup = {
    spine: book.spine,
    spineLength: book.spine.length,
    manifest: book.manifest,
    manifestSize: book.manifest.size,
    opfPath: book.opfPath,
    archiveReferences: book.archiveReferences,
    hrefs: new Array<string | undefined>(book.spine.length),
    paths: new Array<string | undefined>(book.spine.length),
    indexByPath: null,
    opfDir,
  };
  if (!entry) {
    entry = {};
    bookLookupCache.set(book, entry);
  }
  entry.spine = spineLookup;
  return spineLookup;
}

function getSpineIndexByPath(book: Book, cache: BookSpineLookup = getSpineLookup(book)): Map<string, number> {
  if (cache.indexByPath) return cache.indexByPath;
  const indexByPath = new Map<string, number>();
  for (let i = 0; i < book.spine.length; i += 1) {
    const path = spineItemPath(book, i);
    if (path !== undefined && !indexByPath.has(path)) {
      indexByPath.set(path, i);
    }
  }
  cache.indexByPath = indexByPath;
  return indexByPath;
}

function getTocLookup(book: Book): BookTocLookup {
  let entry = bookLookupCache.get(book);
  const cached = entry?.toc;
  if (
    cached &&
    cached.toc === book.toc &&
    cached.tocLength === book.toc.length &&
    cached.opfPath === book.opfPath &&
    cached.archiveReferences === book.archiveReferences
  ) {
    return cached;
  }
  const ownLabelByPath = new Map<string, string>();
  const refs = book.archiveReferences;
  const opfPath = book.opfPath;
  const walk = (nodes: readonly TocNode[]): void => {
    for (const node of nodes) {
      if (node.label) {
        const path = refs ? refs.resolve(opfPath, node.href).path : splitHref(node.href).path;
        if (path && !ownLabelByPath.has(path)) ownLabelByPath.set(path, node.label);
      }
      if (node.children.length > 0) walk(node.children);
    }
  };
  walk(book.toc);
  const tocLookup: BookTocLookup = {
    toc: book.toc,
    tocLength: book.toc.length,
    opfPath,
    archiveReferences: refs,
    ownLabelByPath,
  };
  if (!entry) {
    entry = {};
    bookLookupCache.set(book, entry);
  }
  entry.toc = tocLookup;
  return tocLookup;
}

/** 由 spine 下标取该章在书内的规范化资源路径；越界返回 undefined。 */
export function spineItemPath(book: Book, index: number): string | undefined {
  const item = book.spine[index];
  if (!item) return undefined;
  const mi = book.manifest.get(item.idref);
  if (!mi) {
    const existing = bookLookupCache.get(book)?.spine;
    if (existing && existing.hrefs[index] !== undefined) {
      existing.hrefs[index] = undefined;
      existing.paths[index] = undefined;
      existing.indexByPath = null;
    }
    return undefined;
  }
  const cache = getSpineLookup(book);
  if (cache.hrefs[index] === mi.href) return cache.paths[index];
  const resolved = book.archiveReferences
    ? book.archiveReferences.resolve(book.opfPath, mi.href).path
    : resolvePath(book.opfPath, mi.href);
  if (cache.hrefs[index] !== undefined) cache.indexByPath = null;
  cache.hrefs[index] = mi.href;
  cache.paths[index] = resolved;
  return resolved;
}

/** Navigation reference for a spine item; never pass a raw ZIP key to an href consumer. */
export function spineItemHref(book: Book, index: number): string | undefined {
  const path = spineItemPath(book, index);
  return path ? archiveHref(book.archiveReferences, path) : undefined;
}

/** Resolve an already-decoded archive identity without interpreting URI punctuation. */
export function spineIndexForEntryKey(book: Book, path: string): number {
  const cache = getSpineLookup(book);
  const indexByPath = getSpineIndexByPath(book, cache);
  const candidate = indexByPath.get(path);
  if (candidate !== undefined) {
    if (spineItemPath(book, candidate) === path) return candidate;
    // Reverse map entry went stale from an in-place manifest mutation: rebuild once.
    cache.indexByPath = null;
    return getSpineIndexByPath(book, cache).get(path) ?? -1;
  }
  return -1;
}

/** Resolve a navigation href (as distinct from a saved archive identity). */
export function spineIndexForPath(book: Book, href: string): number {
  if (book.archiveReferences) return spineIndexForEntryKey(book, book.archiveReferences.resolve(book.opfPath, href).path);
  const { path } = splitHref(href);
  if (!path) return -1;
  // 已含 OPF 所在目录前缀的视为根路径，否则按相对 OPF 解析
  const opfDir = getSpineLookup(book).opfDir;
  const rooted = opfDir !== "" && (path === opfDir || path.startsWith(opfDir + "/"));
  const target = rooted ? normalizePath(path) : resolvePath(book.opfPath, path);
  return spineIndexForEntryKey(book, target);
}

/** 找 from 之后/之前最近的 linear（正文）章节；找不到返回 -1。 */
export function nextLinearIndex(book: Book, from: number, dir: 1 | -1): number {
  for (let i = from + dir; i >= 0 && i < book.spine.length; i += dir) {
    if (book.spine[i].linear) return i;
  }
  return -1;
}

/**
 * "Chapter N" as a reader counts it: 1-based among linear spine items, so a
 * trailing nav or a linear="no" cover is not numbered. Null for such items.
 */
export function linearChapterNumber(linear: readonly boolean[], index: number): number | null {
  if (!linear[index]) return null;
  let n = 0;
  for (let i = 0; i <= index; i++) if (linear[i]) n++;
  return n;
}

export function linearChapterTotal(linear: readonly boolean[]): number {
  let n = 0;
  for (const item of linear) if (item) n++;
  return n;
}

/** First TOC label pointing directly at `book.spine[index]` (empty when none). O(1) after first build. */
export function tocOwnLabelForSpineIndex(book: Book, index: number): string {
  const path = spineItemPath(book, index);
  if (!path) return "";
  const normalized = book.archiveReferences ? path : splitHref(path).path;
  return getTocLookup(book).ownLabelByPath.get(normalized) ?? "";
}

/**
 * Contents name for every spine item: the first TOC entry that points into
 * it, else the nearest earlier one (illustrations, split chapter files).
 * "" before the first entry, e.g. the cover and title page.
 */
export function tocLabelsBySpine(book: Book): string[] {
  const indexByPath = getSpineIndexByPath(book);
  const ownLabelByPath = getTocLookup(book).ownLabelByPath;
  const own: string[] = new Array(book.spine.length).fill("");
  for (const [path, label] of ownLabelByPath) {
    const index = indexByPath.get(path);
    if (index !== undefined && !own[index]) own[index] = label;
  }
  let last = "";
  return own.map((label) => (last = label || last));
}

/**
 * 释放整本书籍的解析资源（主要为解压的原始字节资源），
 * 彻底切断 Uint8Array / ArrayBuffer 引用，避免关书后在长期运行中被意外闭包持有。
 */
export function disposeBook(book: Book | null | undefined): void {
  if (!book) return;
  bookLookupCache.delete(book);
  book.archive?.close();
  for (const res of book.resources.values()) {
    res.data = new Uint8Array(0);
    res.loaded = false;
  }
  book.resources.clear();
  book.archiveReferences = undefined;
  book.manifest.clear();
  book.spine = [];
  book.guide = [];
  book.toc = [];
}
