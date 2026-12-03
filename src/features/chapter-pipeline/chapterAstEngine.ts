import { ArchiveReferences, resolveArchiveHref } from "../../core/archiveReferences";
import { isExternalUrl, isFragmentOnly, resolvePath, splitHref } from "../../core/paths";
import { childElements } from "../../core/xml";
import { buildBookChapterCsp, externalResource } from "../../render/bookContent/permissions";
import { imageCandidates } from "../../render/bookContent/remoteImages";
import { STRIPPED_CHAPTER_TAGS } from "../../render/chapterDocument";
import {
  cssFontDeclarations,
  cssFontUsage,
  cssResourceReferences,
  hasAuthoredCssProperty,
  rewriteCssInlineWidths,
  rewriteCssUrls,
} from "../../render/cssRewrite";
import { isFullPageImage, linkedImagePage } from "../../render/fullPageImage";
import {
  findMultiImageGroups,
  isGalleryChapterBodyClass,
  multiImageGroupCss,
  parseAuthorCss,
} from "../../render/imageGroup";
import { imageLayoutPolicy } from "../../render/imageLayoutPolicy";
import { MEDIA_FRAGMENT, MEDIA_PATH, MEDIA_PLAYER_CSS } from "../../render/mediaMarkup";
import { buildThemeCss } from "../../render/readerTheme";
import { TEXT_MEASURE, type ReaderSettings } from "../../render/settings";
import {
  compileTextProjection,
  isIdentityTextProjection,
  textProjectionVersion,
} from "../../render/textProjection/compile";
import { projectPipeline } from "../../render/textProjection/core";
import type { TextProjectionPreferences } from "../../render/textProjection/types";
import { MEDIA_UNIT_CHAR_WEIGHT } from "../../ui/chapterCounts";
import {
  buildFontFallbackCss,
  buildOverrideCss,
  buildUserCss,
  FULLPAGE_IMAGE_CSS,
  isSafeColor,
  LINKED_IMAGE_PAGES_CSS,
  SAFE_INPUT_TYPES,
  SCROLL_MODE_CSS,
  VIEWER_ID,
  VIEWER_TAG,
} from "./chapterStyles";
import {
  appendP5Child,
  attrQualifiedName,
  collectP5Elements,
  createP5Element,
  findFirstP5Element,
  findP5DocumentElement,
  getP5Attr,
  getP5TextContent,
  hasP5Attr,
  insertP5Before,
  isP5Element,
  isP5Text,
  P5XmlAdapter,
  parseChapterAst,
  removeP5Attr,
  removeP5Node,
  serializeP5Document,
  setP5Attr,
  setP5TextContent,
  type P5Document,
  type P5Element,
  type P5Node,
} from "./parse5Adapter";
import type {
  PrecomputedChapterProjection,
  PrecomputedTextEntry,
} from "./projectionPayload";

export interface SerializableChapterDependencyRef {
  readonly href: string;
  readonly stylesheet: boolean;
}

export interface SerializableChapterTokens {
  readonly tags: string[];
  readonly classes: string[];
  readonly ids: string[];
  readonly families: string[];
  readonly inlineFonts: ReturnType<typeof cssFontUsage>[];
  readonly uncertainFonts: boolean;
}

export interface ChapterAnalysisData {
  readonly refs: SerializableChapterDependencyRef[];
  readonly tokens: SerializableChapterTokens;
  readonly structuralCount: number;
  readonly downgraded: boolean;
}

export interface RewrittenStylesheetOutput {
  readonly token: string;
  readonly path: string;
  readonly css: string;
  readonly texts: Array<[string, string | undefined]>;
  readonly resources: string[];
  readonly unresolvedResources: string[];
}

export type SerializableReaderSettings = Omit<ReaderSettings, "bookContentPermissions">;

export interface SanitizeChapterDataInput {
  readonly basePath: string;
  readonly strictXml: boolean;
  readonly fixedLayout?: boolean;
  readonly archiveEntryKeys?: readonly string[];
  readonly resourceUrls: Readonly<Record<string, string>>;
  readonly cssTexts: Readonly<Record<string, string>>;
  readonly cachedStylesheets: Readonly<
    Record<string, { readonly url: string; readonly unresolvedResources: readonly string[] }>
  >;
  readonly settings: SerializableReaderSettings;
  readonly textProjection?: TextProjectionPreferences;
  readonly protocolScopePrefix?: string;
}

export interface SanitizeChapterDataOutput {
  readonly html: string;
  readonly rewrittenStylesheets: RewrittenStylesheetOutput[];
  readonly issues: string[];
  readonly unresolvedResources: string[];
  readonly downgraded: boolean;
  readonly authorBgColor?: string;
  readonly structuralCount: number;
  readonly precomputedProjection?: PrecomputedChapterProjection;
}

export interface SanitizeAstCallbackOptions {
  readonly basePath: string;
  readonly strictXml: boolean;
  readonly fixedLayout?: boolean;
  readonly archiveReferences?: ArchiveReferences;
  readonly urlFor: (path: string) => string | undefined;
  readonly getText?: (path: string) => string | undefined;
  readonly makeUrl?: (text: string, mediaType: string) => string;
  readonly stylesheetFor?: (
    path: string,
  ) => { readonly url: string; readonly unresolvedResources: readonly string[] } | undefined;
  readonly settings: ReaderSettings;
  readonly textProjection?: TextProjectionPreferences;
  readonly protocolScopePrefix?: string;
}

export interface SanitizeAstResult {
  readonly html: string;
  readonly issues: string[];
  readonly unresolvedResources: string[];
  readonly downgraded: boolean;
  readonly authorBgColor?: string;
  readonly structuralCount: number;
  readonly precomputedProjection?: PrecomputedChapterProjection;
}

const WHITESPACE_RE = /\p{White_Space}/u;
const MEDIA_COUNT_TAGS = new Set(["img", "video", "audio", "canvas", "svg", "object", "embed"]);
const FOOTNOTE_EPUB_TYPE_RE = /(?:^|\s)footnote(?:\s|$)/i;
const PROJECTION_EXCLUDED_TAGS = new Set(["pre", "code", "kbd", "samp", "svg", "script", "style"]);
const FULLPAGE_CLASS_RE = /(^|\s)(illus|kuchie|cover|duokan-image-fullscreen)(\s|$)/;

function isP5StructurallyHidden(el: P5Element, insideNote: boolean): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === "script" || tag === "style") return true;
  if (hasP5Attr(el, "hidden")) return true;
  if ((getP5Attr(el, "aria-hidden") ?? "").trim().toLowerCase() === "true") return true;
  if (tag === "aside" && insideNote) return true;
  const epubType = getP5Attr(el, "epub:type") ?? "";
  if (epubType && FOOTNOTE_EPUB_TYPE_RE.test(epubType)) return true;
  return false;
}

/**
 * Pure parse5 AST structural counter matching `countStructuralChapter` 100%
 * (text non-whitespace Unicode code points, or media units * 1000 when 0 text),
 * with zero browser Document allocation.
 */
export function countStructuralAst(doc: P5Document): number {
  const root = findFirstP5Element(doc, "body") ?? findP5DocumentElement(doc);
  if (!root) return 0;
  let textCount = 0;
  let mediaCount = 0;

  const walk = (el: P5Element, insideNote: boolean, insideSvg: boolean): void => {
    const tag = el.tagName.toLowerCase();
    if (isP5StructurallyHidden(el, insideNote)) return;
    if (MEDIA_COUNT_TAGS.has(tag) && !(tag !== "svg" && insideSvg)) {
      mediaCount++;
    }
    const nextNote = insideNote || tag === "note";
    const nextSvg = insideSvg || tag === "svg";
    for (const child of el.childNodes) {
      if (isP5Text(child)) {
        const value = child.value;
        for (const cp of value) {
          if (!WHITESPACE_RE.test(cp)) textCount++;
        }
      } else if (isP5Element(child)) {
        walk(child, nextNote, nextSvg);
      }
    }
  };

  // Match `countStructuralContent`: root's direct text & descendant elements
  // (excluding hidden root itself if body/root has hidden attrs? Note original
  // TreeWalker checks `hasStructurallyExcludedAncestor(node)` on text nodes and
  // `isStructurallyHiddenElement(el) || hasStructurallyExcludedAncestor(el)` on
  // `root.querySelectorAll("*")`).
  const rootHidden = isP5StructurallyHidden(root, false);
  const rootTag = root.tagName.toLowerCase();
  const rootNote = rootTag === "note";
  const rootSvg = rootTag === "svg";
  if (!rootHidden) {
    for (const child of root.childNodes) {
      if (isP5Text(child)) {
        for (const cp of child.value) {
          if (!WHITESPACE_RE.test(cp)) textCount++;
        }
      } else if (isP5Element(child)) {
        walk(child, rootNote, rootSvg);
      }
    }
  }
  const safeText = Number.isSafeInteger(textCount) ? textCount : Number.MAX_SAFE_INTEGER;
  if (safeText > 0) return safeText;
  return mediaCount > 0 ? mediaCount * MEDIA_UNIT_CHAR_WEIGHT : 0;
}

export function countStructuralMarkup(rawHtml: string): number {
  const { doc } = parseChapterAst(rawHtml, false);
  return countStructuralAst(doc);
}

/**
 * Single-pass dependency & E10 font-token extraction from a parse5 AST,
 * matching `ChapterDependencies.documentReferences` 100%.
 */
export function extractChapterDependenciesFromAst(doc: P5Document): {
  refs: SerializableChapterDependencyRef[];
  tokens: SerializableChapterTokens;
} {
  const root = findP5DocumentElement(doc);
  if (!root) throw new Error("章节内容为空，无法渲染");
  const refs: SerializableChapterDependencyRef[] = [];
  const tags = new Set<string>();
  const classes = new Set<string>();
  const ids = new Set<string>();
  const families = new Set<string>();
  const inlineFonts: ReturnType<typeof cssFontUsage>[] = [];
  let uncertainFonts = false;

  const add = (href: string | null, stylesheet = false): void => {
    if (href) refs.push({ href, stylesheet });
  };

  const walk = (el: P5Element): void => {
    const tag = el.tagName.toLowerCase();
    if (STRIPPED_CHAPTER_TAGS.has(tag)) return;
    tags.add(tag);
    const cls = getP5Attr(el, "class");
    if (cls) {
      for (const name of cls.split(/\s+/)) if (name) classes.add(name);
    }
    const id = getP5Attr(el, "id");
    if (id) ids.add(id);
    if (tag === "link" && /(?:^|\s)stylesheet(?:\s|$)/i.test(getP5Attr(el, "rel") ?? "")) {
      add(getP5Attr(el, "href"), true);
    }
    if (tag === "img") add(getP5Attr(el, "src"));
    if (tag === "image" || tag === "use") {
      add(getP5Attr(el, "xlink:href") || getP5Attr(el, "href"));
    }
    if (tag === "img" || tag === "source") {
      const srcset = getP5Attr(el, "srcset");
      if (srcset) {
        for (const candidate of srcset.split(",")) {
          add(candidate.trim().split(/\s+/)[0] ?? null);
        }
      }
    }
    if (tag === "video") add(getP5Attr(el, "poster"));
    if (tag === "style") {
      const text = getP5TextContent(el);
      refs.push(...cssResourceReferences(text));
      inlineFonts.push(cssFontUsage(text));
    }
    const style = getP5Attr(el, "style");
    if (style) {
      refs.push(...cssResourceReferences(style));
      const fonts = cssFontDeclarations(style);
      for (const family of fonts.families) families.add(family);
      uncertainFonts ||= fonts.uncertain;
    }
    for (const child of el.childNodes) {
      if (isP5Element(child)) walk(child);
    }
  };

  walk(root);
  return {
    refs,
    tokens: {
      tags: [...tags],
      classes: [...classes],
      ids: [...ids],
      families: [...families],
      inlineFonts,
      uncertainFonts,
    },
  };
}

/**
 * Parse a chapter ONCE into a parse5 AST and compute dependency references,
 * E10 font tokens, structural count, and strictXml downgrade flag together.
 */
export function analyzeChapterMarkup(
  rawHtml: string,
  strictXml: boolean,
): ChapterAnalysisData & { readonly doc: P5Document } {
  const { doc, downgraded } = parseChapterAst(rawHtml, strictXml);
  const { refs, tokens } = extractChapterDependenciesFromAst(doc);
  const structuralCount = countStructuralAst(doc);
  return { doc, downgraded, refs, tokens, structuralCount };
}

/**
 * Collect all unique non-excluded Text node strings from the chapter body
 * (including footnote `<aside>` text nodes so popups project synchronously
 * without compiling OpenCC on the main thread).
 */
export function collectChapterProjectionTexts(doc: P5Document): string[] {
  const root = findFirstP5Element(doc, "body") ?? findP5DocumentElement(doc);
  if (!root) return [];
  const unique = new Set<string>();
  const walk = (node: P5Node): void => {
    if (isP5Text(node)) {
      if (node.value.length > 0) unique.add(node.value);
      return;
    }
    if (!isP5Element(node)) return;
    const tag = node.tagName.toLowerCase();
    if (PROJECTION_EXCLUDED_TAGS.has(tag)) return;
    if (tag === "a") {
      const title = getP5Attr(node, "title")?.trim();
      if (title) unique.add(title);
    } else if (tag === "img") {
      const zyFootnote = getP5Attr(node, "zy-footnote")?.replace(/\s+/g, " ").trim();
      if (zyFootnote) unique.add(zyFootnote);
    }
    for (const child of node.childNodes) walk(child);
  };
  walk(root);
  return [...unique];
}

export async function precomputeTextEntries(
  texts: readonly string[],
  preferences: TextProjectionPreferences,
): Promise<{
  version: string;
  entries: Record<string, PrecomputedTextEntry | null>;
}> {
  const version = textProjectionVersion(preferences);
  const entries: Record<string, PrecomputedTextEntry | null> = {};
  if (isIdentityTextProjection(preferences) || texts.length === 0) {
    for (const text of texts) entries[text] = null;
    return { version, entries };
  }
  const compiled = await compileTextProjection(preferences);
  for (const text of texts) {
    if (Object.prototype.hasOwnProperty.call(entries, text)) continue;
    const pipeline = projectPipeline(text, compiled.stages);
    const pureIdentity =
      pipeline.display === text &&
      pipeline.projections.every((projection) => projection.runs.every((run) => run.identity));
    if (pureIdentity) {
      entries[text] = null;
    } else {
      entries[text] = {
        display: pipeline.display,
        stageRuns: pipeline.projections.map((projection) => projection.runs),
      };
    }
  }
  return { version, entries };
}

function isP5PlaybackSource(el: P5Element): boolean {
  const tag = el.tagName.toLowerCase();
  const parentTag = el.parentNode && isP5Element(el.parentNode) ? el.parentNode.tagName : "";
  return (
    tag === "audio" ||
    tag === "video" ||
    ((tag === "source" || tag === "track") && /^(audio|video)$/i.test(parentTag))
  );
}

function deferP5PlaybackSource(
  el: P5Element,
  href: string,
  basePath: string,
  references?: ArchiveReferences,
): void {
  removeP5Attr(el, "src");
  removeP5Attr(el, MEDIA_PATH);
  removeP5Attr(el, MEDIA_FRAGMENT);
  const value = href.trim();
  if (
    !value ||
    isFragmentOnly(value) ||
    isExternalUrl(value) ||
    value.startsWith("//") ||
    /^(javascript|vbscript):/i.test(value)
  ) {
    return;
  }
  const legacy = splitHref(value);
  const ref = references
    ? resolveArchiveHref(references, basePath, value)
    : { path: resolvePath(basePath, legacy.path), anchor: legacy.anchor };
  setP5Attr(el, MEDIA_PATH, ref.path);
  if (ref.anchor) setP5Attr(el, MEDIA_FRAGMENT, ref.anchor);
}

function isP5SingleImageSvg(svg: P5Element): boolean {
  const drawn: P5Element[] = [];
  for (const child of svg.childNodes) {
    if (!isP5Element(child)) continue;
    const tag = child.tagName.toLowerCase();
    if (tag === "title" || tag === "desc" || tag === "metadata" || tag === "defs") continue;
    drawn.push(child);
  }
  return drawn.length === 1 && drawn[0].tagName.toLowerCase() === "image";
}

function p5HasFullpageClass(el: P5Element): boolean {
  return FULLPAGE_CLASS_RE.test(getP5Attr(el, "class") ?? "");
}

function p5InsideFullpage(el: P5Element, viewer: P5Element): boolean {
  for (let n = el.parentNode; n && n !== viewer; n = isP5Element(n) ? n.parentNode : null) {
    if (isP5Element(n) && p5HasFullpageClass(n)) return true;
  }
  return false;
}

function p5AncestorHasWidth(el: P5Element, viewer: P5Element): boolean {
  for (let n = el.parentNode; n && n !== viewer; n = isP5Element(n) ? n.parentNode : null) {
    if (!isP5Element(n)) continue;
    if (hasAuthoredCssProperty(getP5Attr(n, "style") ?? "", "width")) return true;
    if (getP5Attr(n, "width")) return true;
  }
  return false;
}

/**
 * Core parse5 AST chapter sanitizer (100% DOM-free, shared identically by the
 * Web Worker and Node/in-process fallback).
 */
export async function sanitizeChapterAst(
  doc: P5Document,
  downgraded: boolean,
  opts: SanitizeAstCallbackOptions,
): Promise<SanitizeAstResult> {
  const issues: string[] = [];
  if (downgraded) issues.push("XHTML 严格解析失败，已降级为宽松 HTML 解析");
  const root = findP5DocumentElement(doc);
  if (!root) throw new Error("章节内容为空，无法渲染");

  // Compute canonical structural count before any sanitizer mutations so the
  // count matches `countStructuralChapter` on the original chapter tree.
  const structuralCount = countStructuralAst(doc);

  const missingResources = new Set<string>();
  const urlFor = (path: string): string | undefined => {
    const url = opts.urlFor(path);
    if (!url) missingResources.add(path);
    return url;
  };
  const resolveImage = (value: string): string | undefined =>
    /^data:image\//i.test(value)
      ? value
      : externalResource(value)
        ? undefined
        : value
          ? urlFor(resolveArchiveHref(opts.archiveReferences, opts.basePath, value).path)
          : undefined;

  let hasMedia = false;

  // 1) & 2) & 3) Strip dangerous tags, clean attributes, rewrite inline style URLs.
  const sanitizeSubtree = (el: P5Element): void => {
    const tag = el.tagName.toLowerCase();
    if (tag === "input") {
      const inputType = (getP5Attr(el, "type") ?? "").trim().toLowerCase();
      if (!SAFE_INPUT_TYPES.has(inputType)) {
        removeP5Node(el);
        return;
      }
    } else if (STRIPPED_CHAPTER_TAGS.has(tag)) {
      removeP5Node(el);
      return;
    }
    if (tag === "meta" && el.attrs.some((attr) => attrQualifiedName(attr).toLowerCase() === "http-equiv")) {
      removeP5Node(el);
      return;
    }

    if (!hasP5Attr(el, "lang") && hasP5Attr(el, "xml:lang")) {
      setP5Attr(el, "lang", getP5Attr(el, "xml:lang") ?? "");
    }

    let playbackHref: string | undefined;
    for (const attr of [...el.attrs]) {
      const qName = attrQualifiedName(attr);
      const name = qName.toLowerCase();
      if (name.startsWith("data-reader-media-")) {
        removeP5Attr(el, qName);
        continue;
      }
      if (
        name.startsWith("on") ||
        name === "ping" ||
        name === "srcdoc" ||
        name === "attributionsrc" ||
        (tag === "area" && name === "href")
      ) {
        removeP5Attr(el, qName);
        continue;
      }
      if (name === "srcset") {
        const candidates =
          tag === "img" || tag === "source"
            ? imageCandidates(attr.value).flatMap((candidate) => {
                const url = resolveImage(candidate.href);
                return url ? [`${url} ${candidate.descriptor}`.trim()] : [];
              })
            : [];
        if (candidates.length) setP5Attr(el, qName, candidates.join(", "));
        else removeP5Attr(el, qName);
        continue;
      }
      if (
        name === "src" ||
        name === "poster" ||
        name === "data" ||
        name === "xlink:href" ||
        (name === "href" && (tag === "image" || tag === "use"))
      ) {
        if (name === "src" && isP5PlaybackSource(el)) {
          playbackHref = attr.value;
          removeP5Attr(el, qName);
          continue;
        }
        const value = attr.value.trim();
        if (!value) continue;
        if (/^\s*javascript:/i.test(value)) {
          removeP5Attr(el, qName);
          continue;
        }
        if (isFragmentOnly(value) || /^data:(?:image\/|font\/)/i.test(value)) continue;
        if (externalResource(value)) {
          removeP5Attr(el, qName);
          continue;
        }
        const ref = opts.archiveReferences
          ? resolveArchiveHref(opts.archiveReferences, opts.basePath, value)
          : { path: resolvePath(opts.basePath, value), anchor: "" };
        const url = urlFor(ref.path);
        if (url) {
          setP5Attr(el, qName, url + (ref.anchor ? "#" + encodeURIComponent(ref.anchor) : ""));
        } else {
          removeP5Attr(el, qName);
        }
      } else if (name === "href" && tag === "a") {
        const value = attr.value.trim();
        if (/^\s*javascript:/i.test(value)) removeP5Attr(el, qName);
      }
    }

    if (playbackHref !== undefined) {
      deferP5PlaybackSource(el, playbackHref, opts.basePath, opts.archiveReferences);
    }

    if (
      tag === "svg" &&
      /^\s*none\b/i.test(getP5Attr(el, "preserveAspectRatio") ?? "") &&
      isP5SingleImageSvg(el)
    ) {
      setP5Attr(el, "preserveAspectRatio", "xMidYMid meet");
    }

    if (tag === "audio" || tag === "video") {
      hasMedia = true;
      removeP5Attr(el, "autoplay");
      setP5Attr(el, "controls", "");
      setP5Attr(el, "preload", "none");
      setP5Attr(el, "controlslist", "nofullscreen noremoteplayback nodownload");
      setP5Attr(el, "disableremoteplayback", "");
      if (tag === "video") {
        setP5Attr(el, "playsinline", "");
        setP5Attr(el, "disablepictureinpicture", "");
      }
    }

    const style = getP5Attr(el, "style");
    if (style) {
      setP5Attr(
        el,
        "style",
        rewriteCssUrls(style, opts.basePath, urlFor, {
          archiveReferences: opts.archiveReferences,
          blockExternalImports: true,
        }),
      );
    }

    for (const child of [...el.childNodes]) {
      if (isP5Element(child)) sanitizeSubtree(child);
    }
  };

  sanitizeSubtree(root);

  // 4) External stylesheets
  const authorCssTexts: string[] = [];
  for (const link of collectP5Elements(doc, "link")) {
    const rel = (getP5Attr(link, "rel") ?? "").toLowerCase();
    if (/(?:^|\s)stylesheet(?:\s|$)/.test(rel)) {
      setP5Attr(link, "rel", "stylesheet");
      const href = getP5Attr(link, "href");
      if (href && !externalResource(href)) {
        const cssPath = opts.archiveReferences
          ? resolveArchiveHref(opts.archiveReferences, opts.basePath, href).path
          : resolvePath(opts.basePath, href);
        const cssText = opts.getText?.(cssPath);
        if (cssText !== undefined) authorCssTexts.push(cssText);
        const shared = opts.stylesheetFor?.(cssPath);
        if (shared) {
          setP5Attr(link, "href", shared.url);
          for (const path of shared.unresolvedResources) missingResources.add(path);
          continue;
        }
        if (cssText !== undefined && opts.makeUrl) {
          const rewritten = rewriteCssUrls(cssText, cssPath, urlFor, {
            getText: opts.getText,
            archiveReferences: opts.archiveReferences,
            blockExternalImports: true,
          });
          setP5Attr(link, "href", opts.makeUrl(rewritten, "text/css"));
        } else {
          const url = urlFor(cssPath);
          if (url) {
            setP5Attr(link, "href", url);
          } else {
            removeP5Node(link);
          }
        }
      } else {
        removeP5Node(link);
      }
    } else {
      removeP5Node(link);
    }
  }

  // 4.5) Inline <style> blocks
  for (const stEl of collectP5Elements(doc, "style")) {
    const text = getP5TextContent(stEl);
    if (text) {
      authorCssTexts.push(text);
      const rewritten = rewriteCssUrls(text, opts.basePath, urlFor, {
        archiveReferences: opts.archiveReferences,
        getText: opts.getText,
        blockExternalImports: true,
      });
      setP5TextContent(stEl, rewritten);
    }
  }

  // 5) Wrap body children in <epub-viewer id="epub-viewer">
  const bodyEl = findFirstP5Element(doc, "body") ?? root;
  const rawBgColor = (getP5Attr(bodyEl, "bgcolor") ?? "").trim();
  const existingAuthorBg = (getP5Attr(bodyEl, "data-reader-author-bgcolor") ?? "").trim();
  const candidateBg = rawBgColor || existingAuthorBg;
  const safeAuthorBgColor = candidateBg && isSafeColor(candidateBg) ? candidateBg : undefined;
  if (safeAuthorBgColor) {
    setP5Attr(bodyEl, "data-reader-author-bgcolor", safeAuthorBgColor);
  }
  const bodyBgColor =
    opts.settings.theme === "light" && safeAuthorBgColor ? safeAuthorBgColor : undefined;
  removeP5Attr(bodyEl, "bgcolor");

  const viewer = createP5Element(VIEWER_TAG);
  setP5Attr(viewer, "id", VIEWER_ID);
  for (const child of [...bodyEl.childNodes]) {
    appendP5Child(viewer, child);
  }
  appendP5Child(bodyEl, viewer);

  for (const child of viewer.childNodes) {
    if (!isP5Element(child)) continue;
    const cls = getP5Attr(child, "class");
    setP5Attr(child, "class", cls ? `${cls} reader-top` : "reader-top");
  }

  // 5.05) Multi-image groups (reuses pure `findMultiImageGroups` via P5XmlAdapter)
  const xmlAdapter = new P5XmlAdapter();
  const viewerXml = xmlAdapter.wrap(viewer);
  const bodyText = getP5TextContent(bodyEl).trim();
  const galleryChapter = isGalleryChapterBodyClass(getP5Attr(bodyEl, "class"));
  const multiImageGroups =
    opts.fixedLayout === true || opts.settings.readingMode === "scroll"
      ? []
      : findMultiImageGroups(viewerXml, {
          chapterHasText: bodyText.length > 0,
          authorRules: parseAuthorCss(authorCssTexts),
          galleryChapter,
        });
  for (const group of multiImageGroups) {
    (group.element as { setAttribute?: (n: string, v: string) => void }).setAttribute?.(
      "data-reader-image-group",
      "duokan",
    );
  }

  // 5.4) Inline width:% rewrite
  const pctToMin = (x: string): string =>
    `min(${x}%, ${(parseFloat(x) * TEXT_MEASURE.maxEm) / 100}rem)`;
  for (const el of collectP5Elements(viewer)) {
    const tag = el.tagName.toLowerCase();
    if (tag === "img" || tag === "svg") continue;
    if (p5InsideFullpage(el, viewer) || p5AncestorHasWidth(el, viewer)) continue;
    const st = getP5Attr(el, "style");
    if (st) {
      setP5Attr(el, "style", rewriteCssInlineWidths(st, TEXT_MEASURE.maxEm));
    }
    const wAttr = getP5Attr(el, "width");
    if (wAttr && /^\s*\d+(?:\.\d+)?\s*%\s*$/.test(wAttr)) {
      const pct = parseFloat(wAttr);
      if (Number.isFinite(pct) && pct > 0 && pct <= 100) {
        const merged = `${getP5Attr(el, "style") ?? ""} width: ${pctToMin(String(pct))};`.trim();
        setP5Attr(el, "style", merged);
      }
    }
  }

  // 5.5) Full-page image & linked-image-page styles
  const head = findFirstP5Element(doc, "head") ?? root;
  const paginatedFillEligible = isFullPageImage(viewerXml, bodyText);
  const imagePageChildren = childElements(viewerXml);
  if (opts.settings.readingMode !== "scroll") {
    for (const page of imagePageChildren) {
      const media = linkedImagePage(page);
      if (!media) continue;
      (page as { setAttribute?: (n: string, v: string) => void }).setAttribute?.(
        "data-reader-image-page",
        "linked",
      );
      (media as { setAttribute?: (n: string, v: string) => void }).setAttribute?.(
        "data-reader-image-page-media",
        "",
      );
    }
    if (
      imagePageChildren.length > 0 &&
      imagePageChildren.every(
        (page) => page.getAttribute("data-reader-image-page") === "linked" || isFullPageImage(page),
      )
    ) {
      setP5Attr(viewer, "data-reader-image-pages", "");
    }
    const linkedStyle = createP5Element("style");
    setP5Attr(linkedStyle, "data-reader", "linked-image-pages");
    setP5TextContent(linkedStyle, LINKED_IMAGE_PAGES_CSS);
    appendP5Child(head, linkedStyle);
  }

  const imagePolicy = imageLayoutPolicy({
    readingMode: opts.settings.readingMode,
    paginatedFillEligible,
  });
  if (imagePolicy.viewerClass) {
    setP5Attr(viewer, "class", imagePolicy.viewerClass);
  }
  if (imagePolicy.fillPage) {
    const imgStyle = createP5Element("style");
    setP5Attr(imgStyle, "data-reader", "fullpage-image");
    setP5TextContent(imgStyle, FULLPAGE_IMAGE_CSS);
    appendP5Child(head, imgStyle);
  }

  // 6) CSP & reader style layers (exact cascade order)
  const csp = createP5Element("meta");
  setP5Attr(csp, "http-equiv", "Content-Security-Policy");
  setP5Attr(csp, "content", buildBookChapterCsp(opts.protocolScopePrefix));
  insertP5Before(head, csp, head.childNodes[0] ?? null);

  if (hasMedia) {
    const mediaStyle = createP5Element("style");
    setP5Attr(mediaStyle, "data-reader", "media-playback");
    setP5TextContent(mediaStyle, MEDIA_PLAYER_CSS);
    appendP5Child(head, mediaStyle);
  }

  if (opts.settings.readingMode === "scroll") {
    const scrollStyle = createP5Element("style");
    setP5Attr(scrollStyle, "data-reader", "scroll-mode");
    setP5TextContent(scrollStyle, SCROLL_MODE_CSS);
    appendP5Child(head, scrollStyle);
  }

  const fontFallback = createP5Element("style");
  setP5Attr(fontFallback, "data-reader", "font-fallback");
  setP5TextContent(fontFallback, buildFontFallbackCss(opts.settings));
  const firstStylesheet =
    head.childNodes.find(
      (child): child is P5Element =>
        isP5Element(child) &&
        (child.tagName.toLowerCase() === "style" ||
          (child.tagName.toLowerCase() === "link" &&
            /\bstylesheet\b/iu.test(getP5Attr(child, "rel") ?? ""))),
    ) ?? null;
  insertP5Before(head, fontFallback, firstStylesheet);

  const styleEl = createP5Element("style");
  setP5Attr(styleEl, "data-reader", "overrides");
  setP5TextContent(styleEl, buildOverrideCss(opts.settings));
  appendP5Child(head, styleEl);

  if (multiImageGroups.length > 0) {
    const groupStyleEl = createP5Element("style");
    setP5Attr(groupStyleEl, "data-reader", "multi-image-groups");
    setP5TextContent(groupStyleEl, multiImageGroupCss(VIEWER_ID));
    appendP5Child(head, groupStyleEl);
  }

  const themeStyleEl = createP5Element("style");
  setP5Attr(themeStyleEl, "data-reader", "theme");
  setP5TextContent(themeStyleEl, buildThemeCss(opts.settings.theme, bodyBgColor));
  appendP5Child(head, themeStyleEl);

  const userCss = buildUserCss(opts.settings.customCss);
  if (userCss) {
    const userStyleEl = createP5Element("style");
    setP5Attr(userStyleEl, "data-reader", "user-css");
    setP5TextContent(userStyleEl, userCss);
    appendP5Child(head, userStyleEl);
  }

  // Optional: precompute text projection entries in the same AST pass while
  // keeping sanitized HTML text nodes 100% canonical unmutated!
  let precomputedProjection: PrecomputedChapterProjection | undefined;
  if (opts.textProjection && !isIdentityTextProjection(opts.textProjection)) {
    const texts = collectChapterProjectionTexts(doc);
    precomputedProjection = await precomputeTextEntries(texts, opts.textProjection);
  }

  const html = serializeP5Document(doc);
  return {
    html,
    issues,
    unresolvedResources: [...missingResources],
    downgraded,
    authorBgColor: safeAuthorBgColor,
    structuralCount,
    precomputedProjection,
  };
}

/**
 * Pure structured-cloneable wrapper used inside the Web Worker. Rewrites
 * uncached `<link>` stylesheets off-thread and emits unique placeholder tokens
 * so the main thread owns Blob URL creation and `StylesheetCache` leases.
 */
export async function sanitizeChapterFromData(
  doc: P5Document,
  downgraded: boolean,
  input: SanitizeChapterDataInput,
): Promise<SanitizeChapterDataOutput> {
  const archiveReferences = input.archiveEntryKeys
    ? new ArchiveReferences(new Map(input.archiveEntryKeys.map((key) => [key, true])))
    : undefined;
  const rewrittenStylesheets: RewrittenStylesheetOutput[] = [];
  const localRewritten = new Map<string, { url: string; unresolvedResources: string[] }>();
  const nonce = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  let tokenSeq = 0;

  const makePlaceholder = (cssPath: string): { url: string; unresolvedResources: string[] } | undefined => {
    const cached = input.cachedStylesheets[cssPath];
    if (cached) {
      return { url: cached.url, unresolvedResources: [...cached.unresolvedResources] };
    }
    const already = localRewritten.get(cssPath);
    if (already) return already;
    const cssText = input.cssTexts[cssPath];
    if (cssText === undefined) return undefined;
    const texts = new Map<string, string | undefined>([[cssPath, cssText]]);
    const resources = new Set<string>();
    const unresolvedResources: string[] = [];
    const rewritten = rewriteCssUrls(
      cssText,
      cssPath,
      (dependency) => {
        resources.add(dependency);
        const url = input.resourceUrls[dependency];
        if (!url && !unresolvedResources.includes(dependency)) {
          unresolvedResources.push(dependency);
        }
        return url;
      },
      {
        archiveReferences,
        blockExternalImports: true,
        getText: (dependency) => {
          const value = input.cssTexts[dependency];
          texts.set(dependency, value);
          return value;
        },
      },
    );
    const token = `__SELIS_PIPELINE_CSS_${nonce}_${tokenSeq++}__`;
    rewrittenStylesheets.push({
      token,
      path: cssPath,
      css: rewritten,
      texts: [...texts.entries()],
      resources: [...resources],
      unresolvedResources,
    });
    const resultEntry = { url: token, unresolvedResources };
    localRewritten.set(cssPath, resultEntry);
    return resultEntry;
  };

  const result = await sanitizeChapterAst(doc, downgraded, {
    basePath: input.basePath,
    strictXml: input.strictXml,
    fixedLayout: input.fixedLayout,
    archiveReferences,
    urlFor: (path) => input.resourceUrls[path],
    getText: (path) => input.cssTexts[path],
    stylesheetFor: (cssPath) => makePlaceholder(cssPath),
    settings: input.settings,
    textProjection: input.textProjection,
    protocolScopePrefix: input.protocolScopePrefix,
  });

  return {
    html: result.html,
    rewrittenStylesheets,
    issues: result.issues,
    unresolvedResources: result.unresolvedResources,
    downgraded: result.downgraded,
    authorBgColor: result.authorBgColor,
    structuralCount: result.structuralCount,
    precomputedProjection: result.precomputedProjection,
  };
}
