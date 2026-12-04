import { resolveArchiveHref, type ArchiveReferences } from "../core/archiveReferences";
import { getSerializer } from "../core/parseXml";
import { parseChapterDocument, STRIPPED_CHAPTER_TAGS } from "./chapterDocument";
import { resolvePath, isFragmentOnly } from "../core/paths";
import { hasAuthoredCssProperty, rewriteCssInlineWidths, rewriteCssUrls } from "./cssRewrite";
import { isFullPageImage, linkedImagePage } from "./fullPageImage";
import { findMultiImageGroups, isGalleryChapterBodyClass, multiImageGroupCss, parseAuthorCss } from "./imageGroup";
import { childElements, localNameOf } from "../core/xml";
import { imageLayoutPolicy } from "./imageLayoutPolicy";
import { buildThemeCss } from "./readerTheme";
import { TEXT_MEASURE, type ReaderSettings } from "./settings";
import {
  buildBookChapterCsp,
  externalResource,
  liveBookContentPermissions,
  remoteImageAddress,
  type BookContentPermissions,
} from "./bookContent/permissions";
import { imageCandidates, prepareBookImages } from "./bookContent/remoteImages";
import { applyBookScripts, readBookScripts } from "./bookContent/bookScripts";
import { deferPlaybackSource, isPlaybackSource, MEDIA_PLAYER_CSS } from "./mediaMarkup";
import type { TextProjectionPreferences } from "./textProjection/types";
import {
  buildFontFallbackCss,
  buildOverrideCss,
  buildUserCss,
  DEFAULT_FONT_FAMILY,
  escapeCssString,
  FULLPAGE_IMAGE_CSS,
  getChapterPipelineClient,
  isSafeColor,
  LINKED_IMAGE_PAGES_CSS,
  parseChapterAst,
  SAFE_INPUT_TYPES,
  sanitizeChapterAst,
  SCROLL_MODE_CSS,
  VIEWER_ID,
  VIEWER_TAG,
  type ChapterPipelineClient,
  type ChapterPipelinePriority,
  type PrecomputedChapterProjection,
  type RewrittenStylesheetOutput,
  type SerializableReaderSettings,
} from "../features/chapter-pipeline";

export {
  buildFontFallbackCss,
  buildOverrideCss,
  buildUserCss,
  DEFAULT_FONT_FAMILY,
  escapeCssString,
  isSafeColor,
  VIEWER_ID,
};

export interface WorkerSanitizePipelineContext {
  readonly client?: ChapterPipelineClient;
  readonly bookSessionId?: string;
  readonly dependencies?: ReadonlySet<string>;
  readonly stylesheets?: ReadonlySet<string>;
  readonly peekStylesheet?: (
    path: string,
    availableUrlFor?: (dep: string) => string | undefined,
  ) => { readonly url: string; readonly unresolvedResources: readonly string[] } | undefined;
  readonly storeStylesheet?: (
    path: string,
    rewritten: RewrittenStylesheetOutput,
    availableUrlFor?: (dep: string) => string | undefined,
  ) => { readonly url: string; readonly unresolvedResources: readonly string[] } | undefined;
  readonly priority?: ChapterPipelinePriority;
  readonly signal?: AbortSignal;
}

export interface SanitizeOptions {
  archiveReferences?: ArchiveReferences;
  /** 章节文件的内部路径，用于解析相对引用 */
  basePath: string;
  /** EPUB 2 用严格 XML 解析；EPUB 3 用宽松 HTML 解析 */
  strictXml: boolean;
  /** 内部路径 → blob URL */
  urlFor: (path: string) => string | undefined;
  /** 读取内部资源文本（样式表内容改写用） */
  getText?: (path: string) => string | undefined;
  /** 由改写后的内容生成 URL（浏览器传 blob，测试传假实现） */
  makeUrl?: (text: string, mediaType: string) => string;
  /** Optional per-book cache. The caller owns/releases the returned shared lease. */
  stylesheetFor?: (path: string) => { url: string; unresolvedResources: readonly string[] } | undefined;
  /** 固定版式由原 viewport 分页，不参与 Issue #15 的多图组整页化。 */
  fixedLayout?: boolean;
  settings: ReaderSettings;
  readScript?: (path: string, signal: AbortSignal) => Promise<string>;
  makeImageUrl?: (bytes: ArrayBuffer) => string;
  /** Optional T-1 text projection preferences to precompute in the same Worker AST pass. */
  textProjection?: TextProjectionPreferences;
  /** Optional per-session `selis://` CSP prefix for native archive streaming. */
  protocolScopePrefix?: string;
  /** Optional Worker offload context supplied by ChapterPaginator for standard chapters. */
  workerPipeline?: WorkerSanitizePipelineContext;
}

export interface SanitizeResult {
  html: string;
  issues: string[];
  /** 本章没有可用 URL 的书内资源路径（已去重），不等同读取失败；
   * ResourceServer按本书实际请求状态区分缺失、按需未加载和失败。 */
  unresolvedResources: string[];
  /** 是否发生了解析降级（XML 失败转 HTML） */
  downgraded: boolean;
  /** 提取并保留的作者安全背景颜色（若存在） */
  authorBgColor?: string;
  /** Structural text/media count computed from the same parse5 AST pass. */
  structuralCount?: number;
  /** Worker-precomputed text projection runs keyed by canonical source text. */
  precomputedProjection?: PrecomputedChapterProjection;
}

/**
 * XMLSerializer escapes `>` in text nodes as `&gt;`.  Chapter output is later
 * consumed as HTML, where `<style>` is a raw-text element and character
 * references are not decoded.  Restore only that serializer escape inside
 * style text; keeping `<` escaped prevents CSS text from introducing a real
 * `</style>` end tag.
 */
function restoreStyleRawTextCombinators(serialized: string): string {
  return serialized.replace(
    /(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi,
    (_match, opening: string, text: string, closing: string) =>
      `${opening}${text.replace(/&gt;/g, ">")}${closing}`
  );
}

/** SVG 里除标题/说明/定义外只有一张 `<image>`：常见的封面和插图页包装。 */
function isSingleImageSvg(svg: Element): boolean {
  const drawn = childElements(svg as unknown as Parameters<typeof childElements>[0])
    .filter((child) => !["title", "desc", "metadata", "defs"].includes(localNameOf(child)));
  return drawn.length === 1 && localNameOf(drawn[0]) === "image";
}

function toSerializableSettings(settings: ReaderSettings): SerializableReaderSettings {
  const { bookContentPermissions: _ignored, ...rest } = settings;
  return rest;
}

async function sanitizeChapterInWorker(
  htmlText: string,
  opts: SanitizeOptions,
  ctx: WorkerSanitizePipelineContext,
): Promise<SanitizeResult> {
  const client = ctx.client ?? getChapterPipelineClient();
  const resourceUrls: Record<string, string> = {};
  const cssTexts: Record<string, string> = {};
  const cachedStylesheets: Record<
    string,
    { readonly url: string; readonly unresolvedResources: readonly string[] }
  > = {};

  const deps = ctx.dependencies;
  const stylesheets = ctx.stylesheets;
  const cssCandidates = new Set<string>();
  // Pass 1: collect all chapter resource URLs and stylesheet texts first so
  // shared-stylesheet cache checks know every URL available to THIS chapter.
  if (deps) {
    for (const path of deps) {
      if (path === opts.basePath) continue;
      const isCss = stylesheets?.has(path) === true || path.toLowerCase().endsWith(".css");
      if (isCss) {
        cssCandidates.add(path);
        const css = opts.getText?.(path);
        if (css !== undefined) cssTexts[path] = css;
      }
      const url = opts.urlFor(path);
      if (url) resourceUrls[path] = url;
    }
  }
  if (stylesheets) {
    for (const cssPath of stylesheets) {
      cssCandidates.add(cssPath);
      if (!Object.prototype.hasOwnProperty.call(cssTexts, cssPath)) {
        const css = opts.getText?.(cssPath);
        if (css !== undefined) cssTexts[cssPath] = css;
      }
      if (!Object.prototype.hasOwnProperty.call(resourceUrls, cssPath)) {
        const url = opts.urlFor(cssPath);
        if (url) resourceUrls[cssPath] = url;
      }
    }
  }
  const availableUrlFor = (dep: string): string | undefined => resourceUrls[dep];
  // Pass 2: reuse shared stylesheets only when none of their previously
  // unresolved dependencies (e.g. chapter-scoped native protocol fonts) now
  // have a URL in this chapter's closure.
  for (const cssPath of cssCandidates) {
    const hit = ctx.peekStylesheet?.(cssPath, availableUrlFor);
    if (hit) {
      cachedStylesheets[cssPath] = {
        url: hit.url,
        unresolvedResources: [...hit.unresolvedResources],
      };
    }
  }

  const output = await client.sanitizeChapter({
    bookSessionId: ctx.bookSessionId,
    path: opts.basePath,
    html: htmlText,
    priority: ctx.priority ?? 0,
    signal: ctx.signal,
    input: {
      basePath: opts.basePath,
      strictXml: opts.strictXml,
      fixedLayout: opts.fixedLayout,
      archiveEntryKeys: opts.archiveReferences?.entryKeys(),
      resourceUrls,
      cssTexts,
      cachedStylesheets,
      settings: toSerializableSettings(opts.settings),
      textProjection: opts.textProjection,
      protocolScopePrefix: opts.protocolScopePrefix,
    },
  });

  let html = output.html;
  const unresolved = new Set<string>(output.unresolvedResources);
  for (const rewritten of output.rewrittenStylesheets) {
    const shared = ctx.storeStylesheet?.(rewritten.path, rewritten, availableUrlFor);
    const url = shared?.url ?? opts.makeUrl?.(rewritten.css, "text/css") ?? opts.urlFor(rewritten.path);
    if (shared) {
      for (const p of shared.unresolvedResources) unresolved.add(p);
    }
    if (url) {
      html = html.split(rewritten.token).join(url);
    } else {
      unresolved.add(rewritten.path);
      html = html.split(rewritten.token).join("");
    }
  }

  return {
    html,
    issues: output.issues,
    unresolvedResources: [...unresolved],
    downgraded: output.downgraded,
    authorBgColor: output.authorBgColor,
    structuralCount: output.structuralCount,
    precomputedProjection: output.precomputedProjection,
  };
}

/**
 * 消毒并改写章节 HTML：
 * 1. 按版本选择 XML/HTML 解析（XML 失败自动降级 HTML）
 * 2. 移除脚本与危险标签/属性
 * 3. 把内部资源引用改写为 blob URL（含 CSS url() 与内联 style）
 * 4. 注入 CSP 与阅读器覆盖 CSS（字号/主题/字体回退链/图片约束）
 *
 * 标准无权章节走纯 parse5 AST 流水线（浏览器端自动迁入 Web Worker，与依赖
 * 扫描及字数统计共用单次解析）；仅用户显式启用外链图片或书内脚本时回退主
 * 线程 DOM 沙箱路径。
 */
export async function sanitizeChapter(
  htmlText: string,
  opts: SanitizeOptions
): Promise<SanitizeResult> {
  const permission = liveBookContentPermissions(opts.settings.bookContentPermissions);
  const needsLiveDomPermissions = Boolean(
    permission && (permission.networkEnabled || permission.javascriptEnabled),
  );

  if (!needsLiveDomPermissions) {
    const workerCtx = opts.workerPipeline;
    if (workerCtx && workerCtx.dependencies) {
      const client = workerCtx.client ?? getChapterPipelineClient();
      if (client.hasWorker) {
        return sanitizeChapterInWorker(htmlText, opts, workerCtx);
      }
    }
    const { doc, downgraded } = parseChapterAst(htmlText, opts.strictXml);
    return sanitizeChapterAst(doc, downgraded, {
      basePath: opts.basePath,
      strictXml: opts.strictXml,
      fixedLayout: opts.fixedLayout,
      archiveReferences: opts.archiveReferences,
      urlFor: opts.urlFor,
      getText: opts.getText,
      makeUrl: opts.makeUrl,
      stylesheetFor: opts.stylesheetFor,
      settings: opts.settings,
      textProjection: opts.textProjection,
      protocolScopePrefix: opts.protocolScopePrefix,
    });
  }

  return sanitizeChapterWithPermissions(htmlText, opts, permission!);
}

async function sanitizeChapterWithPermissions(
  htmlText: string,
  opts: SanitizeOptions,
  permission: BookContentPermissions,
): Promise<SanitizeResult> {
  const issues: string[] = [];
  const { doc, downgraded } = await parseChapterDocument(htmlText, opts.strictXml);
  if (downgraded) issues.push("XHTML 严格解析失败，已降级为宽松 HTML 解析");
  const missingResources = new Set<string>();
  const urlFor = (path: string): string | undefined => {
    const url = opts.urlFor(path);
    if (!url) missingResources.add(path);
    return url;
  };

  const root = doc.documentElement;
  if (!root) {
    throw new Error("章节内容为空，无法渲染");
  }
  if (permission.javascriptEnabled) {
    for (const el of Array.from(doc.getElementsByTagName("noscript"))) {
      el.parentNode?.removeChild(el);
    }
    for (const el of Array.from(doc.getElementsByTagName("canvas"))) {
      while (el.firstChild) el.removeChild(el.firstChild);
    }
  }
  const [images, scripts] = await Promise.all([
    permission.networkEnabled ? prepareBookImages(doc, opts, permission.signal) : undefined,
    permission.javascriptEnabled ? readBookScripts(doc, opts, permission.signal) : [],
  ]);
  if (images?.failures.length) {
    const reasons = [...new Set(images.failures.map(failure => failure.reason))].slice(0, 3).join("；");
    issues.push(`外链图片加载失败 ${images.failures.length} 张：${reasons}`);
  }
  const remoteImageFor = images?.urls.size ? (href: string) => {
    const address = remoteImageAddress(href);
    return address ? images.urls.get(address) : undefined;
  } : undefined;
  const resolveImage = (value: string) => /^data:image\//i.test(value) ? value
    : externalResource(value) ? remoteImageFor?.(value)
    : value ? urlFor(resolveArchiveHref(opts.archiveReferences, opts.basePath, value).path) : undefined;
  let hasMedia = false;

  // 1) 移除危险标签
  for (const el of Array.from(doc.getElementsByTagName("*"))) {
    const tag = el.localName.toLowerCase();
    if (tag === "input") {
      const inputType = (el.getAttribute("type") ?? "").trim().toLowerCase();
      if (!SAFE_INPUT_TYPES.has(inputType)) {
        el.parentNode?.removeChild(el);
        continue;
      }
    } else if (STRIPPED_CHAPTER_TAGS.has(tag)) {
      el.parentNode?.removeChild(el);
      continue;
    }
    if (tag === "meta" && Array.from(el.attributes).some(attr => attr.name.toLowerCase() === "http-equiv")) {
      el.parentNode?.removeChild(el);
      continue;
    }

    // 2) 清理属性
    if (!el.hasAttribute("lang") && el.hasAttribute("xml:lang")) {
      el.setAttribute("lang", el.getAttribute("xml:lang") ?? "");
    }
    let playbackHref: string | undefined;
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("data-reader-media-")) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (name.startsWith("on") || name === "ping" || name === "srcdoc" || name === "attributionsrc" || (tag === "area" && name === "href")) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (name === "srcset") {
        const candidates = (tag === "img" || tag === "source") ? imageCandidates(attr.value).flatMap(candidate => {
          const url = resolveImage(candidate.href);
          return url ? [`${url} ${candidate.descriptor}`.trim()] : [];
        }) : [];
        if (candidates.length) el.setAttribute(attr.name, candidates.join(", "));
        else el.removeAttribute(attr.name);
        continue;
      }
      if (name === "src" || name === "poster" || name === "data" || name === "xlink:href" || (name === "href" && (tag === "image" || tag === "use"))) {
        if (name === "src" && isPlaybackSource(el)) {
          playbackHref = attr.value;
          el.removeAttribute(attr.name);
          continue;
        }
        const value = attr.value.trim();
        if (!value) continue;
        if (/^\s*javascript:/i.test(value)) {
          el.removeAttribute(attr.name);
          continue;
        }
        if (isFragmentOnly(value) || /^data:(?:image\/|font\/)/i.test(value)) continue;
        if (externalResource(value)) {
          const image = (tag === "img" || tag === "image" || name === "poster") ? remoteImageFor?.(value) : undefined;
          if (image) el.setAttribute(attr.name, image);
          else el.removeAttribute(attr.name);
          continue;
        }
        const ref = opts.archiveReferences
          ? resolveArchiveHref(opts.archiveReferences, opts.basePath, value)
          : { path: resolvePath(opts.basePath, value), anchor: "" };
        const url = urlFor(ref.path);
        if (url) {
          el.setAttribute(attr.name, url + (ref.anchor ? "#" + encodeURIComponent(ref.anchor) : ""));
        } else {
          el.removeAttribute(attr.name);
        }
      } else if (name === "href" && el.tagName.toLowerCase() === "a") {
        const value = attr.value.trim();
        if (/^\s*javascript:/i.test(value)) el.removeAttribute(attr.name);
      }
    }
    if (playbackHref !== undefined) deferPlaybackSource(el, playbackHref, opts.basePath, opts.archiveReferences);

    if (tag === "svg" && /^\s*none\b/i.test(el.getAttribute("preserveAspectRatio") ?? "") && isSingleImageSvg(el)) {
      el.setAttribute("preserveAspectRatio", "xMidYMid meet");
    }

    if (tag === "audio" || tag === "video") {
      hasMedia = true;
      el.removeAttribute("autoplay");
      el.setAttribute("controls", "");
      el.setAttribute("preload", "none");
      el.setAttribute("controlslist", "nofullscreen noremoteplayback nodownload");
      el.setAttribute("disableremoteplayback", "");
      if (tag === "video") {
        el.setAttribute("playsinline", "");
        el.setAttribute("disablepictureinpicture", "");
      }
    }

    // 3) 内联 style 中的 url()
    const style = el.getAttribute("style");
    if (style) {
      el.setAttribute("style", rewriteCssUrls(style, opts.basePath, urlFor, { archiveReferences: opts.archiveReferences, remoteImageFor, blockExternalImports: true }));
    }
  }

  // 4) 样式表
  const authorCssTexts: string[] = [];
  for (const link of Array.from(doc.getElementsByTagName("link"))) {
    const rel = (link.getAttribute("rel") ?? "").toLowerCase();
    if (/(?:^|\s)stylesheet(?:\s|$)/.test(rel)) {
      link.setAttribute("rel", "stylesheet");
      const href = link.getAttribute("href");
      if (href && !externalResource(href)) {
        const cssPath = opts.archiveReferences ? resolveArchiveHref(opts.archiveReferences, opts.basePath, href).path : resolvePath(opts.basePath, href);
        const cssText = opts.getText?.(cssPath);
        if (cssText !== undefined) authorCssTexts.push(cssText);
        const shared = remoteImageFor ? undefined : opts.stylesheetFor?.(cssPath);
        if (shared) {
          link.setAttribute("href", shared.url);
          for (const path of shared.unresolvedResources) missingResources.add(path);
          continue;
        }
        if (cssText !== undefined && opts.makeUrl) {
          const rewritten = rewriteCssUrls(cssText, cssPath, urlFor, {
            getText: opts.getText,
            archiveReferences: opts.archiveReferences, remoteImageFor, blockExternalImports: true,
          });
          link.setAttribute("href", opts.makeUrl(rewritten, "text/css"));
        } else {
          const url = urlFor(cssPath);
          if (url) {
            link.setAttribute("href", url);
          } else {
            link.parentNode?.removeChild(link);
          }
        }
      } else link.parentNode?.removeChild(link);
    } else {
      link.parentNode?.removeChild(link);
    }
  }

  // 4.5) 页内 <style> 块
  for (const stEl of Array.from(doc.getElementsByTagName("style"))) {
    const text = stEl.textContent;
    if (text) {
      authorCssTexts.push(text);
      const rewritten = rewriteCssUrls(text, opts.basePath, urlFor, {
        archiveReferences: opts.archiveReferences,
        getText: opts.getText,
        remoteImageFor,
        blockExternalImports: true,
      });
      while (stEl.firstChild) stEl.removeChild(stEl.firstChild);
      stEl.appendChild(doc.createTextNode(rewritten));
    }
  }

  // 5) 把正文包进分页容器
  const bodyEl = doc.getElementsByTagName("body")[0] ?? root;
  const rawBgColor = bodyEl.getAttribute("bgcolor")?.trim() ?? "";
  const existingAuthorBg = bodyEl.getAttribute("data-reader-author-bgcolor")?.trim() ?? "";
  const candidateBg = rawBgColor || existingAuthorBg;
  const safeAuthorBgColor = candidateBg && isSafeColor(candidateBg) ? candidateBg : undefined;
  if (safeAuthorBgColor) {
    bodyEl.setAttribute("data-reader-author-bgcolor", safeAuthorBgColor);
  }
  const bodyBgColor =
    opts.settings.theme === "light" && safeAuthorBgColor
      ? safeAuthorBgColor
      : undefined;
  bodyEl.removeAttribute("bgcolor");
  const viewer = doc.createElement(VIEWER_TAG);
  viewer.setAttribute("id", VIEWER_ID);
  while (bodyEl.firstChild) {
    viewer.appendChild(bodyEl.firstChild);
  }
  bodyEl.appendChild(viewer);
  for (let c = viewer.firstChild; c; c = c.nextSibling) {
    if (c.nodeType !== 1) continue;
    const child = c as Element;
    const cls = child.getAttribute("class");
    child.setAttribute("class", cls ? `${cls} reader-top` : "reader-top");
  }

  // 5.05) 多看单图容器内的多图组
  const bodyText = (bodyEl.textContent ?? "").trim();
  const galleryChapter = isGalleryChapterBodyClass(bodyEl.getAttribute("class"));
  const multiImageGroups =
    opts.fixedLayout === true || opts.settings.readingMode === "scroll"
      ? []
      : findMultiImageGroups(viewer, {
          chapterHasText: bodyText.length > 0,
          authorRules: parseAuthorCss(authorCssTexts),
          galleryChapter,
        });
  for (const group of multiImageGroups) {
    (group.element as unknown as Element).setAttribute("data-reader-image-group", "duokan");
  }

  // 5.4) 宽度百分比改写
  const FULLPAGE_CLASS_RE =
    /(^|\s)(illus|kuchie|cover|duokan-image-fullscreen)(\s|$)/;
  const hasFullpageClass = (el: Element): boolean =>
    FULLPAGE_CLASS_RE.test(el.getAttribute("class") ?? "");
  const insideFullpage = (el: Element): boolean => {
    for (let n = el.parentNode; n && n !== viewer; n = n.parentNode) {
      if (n.nodeType === 1 && hasFullpageClass(n as Element)) return true;
    }
    return false;
  };
  const ancestorHasWidth = (el: Element): boolean => {
    for (let n = el.parentNode; n && n !== viewer; n = n.parentNode) {
      if (n.nodeType !== 1) continue;
      const e = n as Element;
      if (hasAuthoredCssProperty(e.getAttribute("style") ?? "", "width")) return true;
      if (e.getAttribute("width")) return true;
    }
    return false;
  };
  const pctToMin = (x: string): string =>
    `min(${x}%, ${(parseFloat(x) * TEXT_MEASURE.maxEm) / 100}rem)`;
  const allEls: Element[] = [];
  const collect = (n: Node): void => {
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 1) {
        allEls.push(c as Element);
        collect(c);
      }
    }
  };
  collect(viewer);
  for (const el of allEls) {
    const tag = el.tagName.toLowerCase();
    if (tag === "img" || tag === "svg") continue;
    if (insideFullpage(el) || ancestorHasWidth(el)) continue;
    const st = el.getAttribute("style");
    if (st) {
      el.setAttribute("style", rewriteCssInlineWidths(st, TEXT_MEASURE.maxEm));
    }
    const wAttr = el.getAttribute("width");
    if (wAttr && /^\s*\d+(?:\.\d+)?\s*%\s*$/.test(wAttr)) {
      const pct = parseFloat(wAttr);
      if (Number.isFinite(pct) && pct > 0 && pct <= 100) {
        const merged = `${el.getAttribute("style") ?? ""} width: ${pctToMin(String(pct))};`.trim();
        el.setAttribute("style", merged);
      }
    }
  }

  // 5.5) 纯图片页
  const paginatedFillEligible = isFullPageImage(viewer, bodyText);
  const imagePageChildren = childElements(viewer);
  if (opts.settings.readingMode !== "scroll") {
    for (const page of imagePageChildren) {
      const media = linkedImagePage(page);
      if (!media) continue;
      (page as unknown as Element).setAttribute("data-reader-image-page", "linked");
      (media as unknown as Element).setAttribute("data-reader-image-page-media", "");
    }
    if (imagePageChildren.length > 0 && imagePageChildren.every((page) =>
      page.getAttribute("data-reader-image-page") === "linked" || isFullPageImage(page))) {
      viewer.setAttribute("data-reader-image-pages", "");
    }
    const linkedStyle = doc.createElement("style");
    linkedStyle.setAttribute("data-reader", "linked-image-pages");
    linkedStyle.textContent = LINKED_IMAGE_PAGES_CSS;
    (doc.head ?? doc.getElementsByTagName("head")[0] ?? doc.documentElement).appendChild(linkedStyle);
  }
  const imagePolicy = imageLayoutPolicy({
    readingMode: opts.settings.readingMode,
    paginatedFillEligible,
  });
  if (imagePolicy.viewerClass) {
    viewer.setAttribute("class", imagePolicy.viewerClass);
  }
  if (imagePolicy.fillPage) {
    const imgStyle = doc.createElement("style");
    imgStyle.setAttribute("data-reader", "fullpage-image");
    imgStyle.textContent = FULLPAGE_IMAGE_CSS;
    const headForImg = doc.head ?? doc.getElementsByTagName("head")[0] ?? doc.documentElement;
    headForImg.appendChild(imgStyle);
  }

  if (permission.javascriptEnabled) await applyBookScripts(doc, scripts, permission);

  // 6) 安全策略先于资源，阅读器样式最后覆盖。
  const head = doc.head ?? doc.getElementsByTagName("head")[0] ?? doc.documentElement;
  const csp = doc.createElement("meta");
  csp.setAttribute("http-equiv", "Content-Security-Policy");
  csp.setAttribute("content", buildBookChapterCsp(opts.protocolScopePrefix));
  head.insertBefore(csp, head.firstChild);
  if (hasMedia) {
    const mediaStyle = doc.createElement("style");
    mediaStyle.setAttribute("data-reader", "media-playback");
    mediaStyle.textContent = MEDIA_PLAYER_CSS;
    head.appendChild(mediaStyle);
  }

  if (opts.settings.readingMode === "scroll") {
    const scrollStyle = doc.createElement("style");
    scrollStyle.setAttribute("data-reader", "scroll-mode");
    scrollStyle.textContent = SCROLL_MODE_CSS;
    head.appendChild(scrollStyle);
  }

  const fontFallback = doc.createElement("style");
  fontFallback.setAttribute("data-reader", "font-fallback");
  fontFallback.textContent = buildFontFallbackCss(opts.settings);
  const fontHead = doc.getElementsByTagName("head")[0] ?? head;
  const firstStylesheet = Array.from(fontHead.childNodes)
    .filter((node): node is Element => node.nodeType === 1).find(el =>
      el.localName === "style" || (el.localName === "link" && /\bstylesheet\b/iu.test(el.getAttribute("rel") ?? ""))
    ) ?? null;
  fontHead.insertBefore(fontFallback, firstStylesheet);

  const styleEl = doc.createElement("style");
  styleEl.setAttribute("data-reader", "overrides");
  styleEl.textContent = buildOverrideCss(opts.settings);
  head.appendChild(styleEl);

  if (multiImageGroups.length > 0) {
    const groupStyleEl = doc.createElement("style");
    groupStyleEl.setAttribute("data-reader", "multi-image-groups");
    groupStyleEl.textContent = multiImageGroupCss(VIEWER_ID);
    head.appendChild(groupStyleEl);
  }

  const themeStyleEl = doc.createElement("style");
  themeStyleEl.setAttribute("data-reader", "theme");
  themeStyleEl.textContent = buildThemeCss(opts.settings.theme, bodyBgColor);
  head.appendChild(themeStyleEl);

  const userCss = buildUserCss(opts.settings.customCss);
  if (userCss) {
    const userStyleEl = doc.createElement("style");
    userStyleEl.setAttribute("data-reader", "user-css");
    userStyleEl.textContent = userCss;
    head.appendChild(userStyleEl);
  }

  const serialized = (await getSerializer()).serializeToString(doc);
  const html = restoreStyleRawTextCombinators(serialized);
  return {
    html,
    issues,
    unresolvedResources: [...missingResources],
    downgraded,
    authorBgColor: safeAuthorBgColor,
  };
}
