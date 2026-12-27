/**
 * Upstream EPUB structural analyzer & authoring QA linter.
 *
 * Reuses SeLis's real `loadBook()` + `BookStructureReport` kernel from `src/core/book.ts`
 * and layers practical authoring/typesetting diagnostics tailored for automated
 * translation, EPUB generation, and auto-repair pipelines.
 */
import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import { loadBook, spineIndexForPath, spineItemPath } from "../../src/core/book";
import type { Book, TocNode } from "../../src/core/types";

export type DiagnosticSeverity = "fatal" | "error" | "warn" | "info";

export interface AuthoringDiagnostic {
  readonly severity: DiagnosticSeverity;
  readonly code: string;
  readonly file: string;
  readonly detail: string;
  readonly fixHint: string;
}

export interface ChapterSummary {
  readonly index: number;
  readonly path: string;
  readonly tocLabel: string | null;
  readonly byteSize: number;
  readonly approxChars: number;
  readonly imageCount: number;
  readonly hasRuby: boolean;
  readonly footnoteRefCount: number;
}

export interface InspectEpubReport {
  readonly epubPath: string;
  readonly version: string;
  readonly metadata: {
    readonly title: string;
    readonly author: string;
    readonly language: string;
    readonly identifier: string;
    readonly publisher: string;
    readonly description: string;
    readonly series: string | null;
    readonly seriesIndex: number | null;
  };
  readonly layout: {
    readonly fixedLayout: boolean;
    readonly viewport: string | null;
    readonly pageProgressionDirection: string;
    readonly verticalChapters: number;
  };
  readonly cover: {
    readonly path: string | null;
    readonly byteSize: number | null;
  };
  readonly counts: {
    readonly spineItems: number;
    readonly linearSpineItems: number;
    readonly tocTopLevel: number;
    readonly totalResources: number;
    readonly embeddedFonts: number;
  };
  readonly embeddedFonts: readonly { readonly path: string; readonly mediaType: string; readonly byteSize: number }[];
  readonly toc: readonly TocNode[];
  readonly chapters: readonly ChapterSummary[];
}

export interface ValidateEpubOptions {
  /** When true, warnings also mark `ok: false` for strict CI gating. */
  readonly strict?: boolean;
}

export interface ValidateEpubReport {
  readonly epubPath: string;
  readonly ok: boolean;
  readonly strict: boolean;
  readonly hasWarnings: boolean;
  readonly summary: {
    readonly fatal: number;
    readonly error: number;
    readonly warn: number;
    readonly info: number;
  };
  readonly diagnostics: readonly AuthoringDiagnostic[];
}

export interface ExtractedChapterStructure {
  readonly epubPath: string;
  readonly chapterIndex: number;
  readonly chapterPath: string;
  readonly title: string;
  readonly stylesheets: readonly string[];
  readonly blocks: readonly {
    readonly index: number;
    readonly tag: string;
    readonly id: string | null;
    /** Clean base text with `<rt>`/`<rp>` ruby readings stripped so translators never get phonetic pollution. */
    readonly text: string;
    readonly rubies: readonly { readonly base: string; readonly reading: string }[];
    readonly footnoteRefs: readonly { readonly label: string; readonly href: string }[];
  }[];
  readonly footnotes: readonly { readonly id: string; readonly text: string }[];
  readonly images: readonly { readonly src: string; readonly resolvedPath: string | null; readonly alt: string }[];
  readonly truncatedBlocks: boolean;
}

function resolveRelativePath(fromFile: string, rawRef: string): string | null {
  const cleaned = rawRef.trim().replace(/^['"]|['"]$/g, "");
  if (!cleaned || /^(?:https?:|data:|blob:|mailto:|#|\/\/)/i.test(cleaned)) return null;
  const noQuery = cleaned.split(/[?#]/)[0];
  let decoded = noQuery;
  try {
    decoded = decodeURIComponent(noQuery);
  } catch {
    /* keep raw */
  }
  const base = fromFile.split("/").slice(0, -1);
  for (const seg of decoded.replace(/\\/g, "/").split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (!base.length) return null;
      base.pop();
    } else {
      base.push(seg);
    }
  }
  return base.join("/");
}

function decodeResourceText(book: Book, path: string): string | null {
  const res = book.resources.get(path);
  if (!res?.data) return null;
  return new TextDecoder("utf-8").decode(res.data);
}

function resolveOpfArchivePath(book: Book): string {
  return book.opfPath?.replace(/^\/+/, "") || "content.opf";
}

function buildTocLabelMap(book: Book): Map<number, string> {
  const map = new Map<number, string>();
  const walk = (nodes: readonly TocNode[]) => {
    for (const n of nodes) {
      if (n.href) {
        const idx = spineIndexForPath(book, n.href);
        if (idx >= 0 && !map.has(idx)) map.set(idx, n.label);
      }
      walk(n.children);
    }
  };
  walk(book.toc);
  return map;
}

function parseChapterDom(html: string) {
  return parseHTML(html).document;
}

/** Extracts clean base text from a DOM element while stripping `<rt>` and `<rp>` ruby phonetic nodes. */
function extractCleanBaseText(node: Node): string {
  if (node.nodeType === 3) return node.nodeValue ?? "";
  if (node.nodeType !== 1) return "";
  const el = node as Element;
  const tag = el.tagName?.toLowerCase() ?? "";
  if (tag === "rt" || tag === "rp" || tag === "style" || tag === "script") return "";
  let out = "";
  for (const child of Array.from(el.childNodes)) {
    out += extractCleanBaseText(child);
  }
  return out;
}

function isDarkHardcodedColor(val: string): boolean {
  const v = val.trim().toLowerCase();
  if (v === "black" || v === "#000" || v === "#000000" || v === "#111" || v === "#111111" || v === "#222" || v === "#222222" || v === "#333" || v === "#333333") {
    return true;
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(v);
  if (rgb) {
    return Number(rgb[1]) < 60 && Number(rgb[2]) < 60 && Number(rgb[3]) < 60;
  }
  return false;
}

function isWhiteHardcodedBg(val: string): boolean {
  const v = val.trim().toLowerCase();
  return v === "white" || v === "#fff" || v === "#ffffff" || v === "rgb(255, 255, 255)" || v === "rgb(255,255,255)";
}

function lintCssDeclarations(
  cssText: string,
  filePath: string,
  book: Book,
  diagnostics: AuthoringDiagnostic[],
  checkFontUrls: boolean,
): void {
  const css = cssText.replace(/\/\*[\s\S]*?\*\//g, "");

  if (checkFontUrls) {
    for (const m of css.matchAll(/@font-face\s*\{([\s\S]*?)\}/gi)) {
      const block = m[1];
      for (const um of block.matchAll(/url\(\s*([^)]+?)\s*\)/gi)) {
        const resolved = resolveRelativePath(filePath, um[1]);
        if (resolved && !book.resources.has(resolved)) {
          diagnostics.push({
            severity: "error",
            code: "font.missing-src",
            file: filePath,
            detail: `@font-face references missing font file "${resolved}".`,
            fixHint: "Embed the font file into the EPUB manifest or remove the dangling @font-face rule.",
          });
        }
      }
    }
  }

  for (const rule of css.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
    const selector = rule[1].trim();
    if (!selector || selector.startsWith("@")) continue;
    const body = rule[2];

    if (/\b(?:body|html|p|div|td|th|li|span)\b/i.test(selector)) {
      const colorMatch = /(?:^|;)\s*color\s*:\s*([^;!]+)/i.exec(body);
      if (colorMatch && isDarkHardcodedColor(colorMatch[1])) {
        diagnostics.push({
          severity: "warn",
          code: "css.dark-mode-hardcoded-color",
          file: filePath,
          detail: `Selector "${selector}" hard-codes dark text color (${colorMatch[1].trim()}), which becomes unreadable in Night Mode.`,
          fixHint: "Remove explicit black text color so the reader theme controls contrast across Light, Sepia, Gray, and Night.",
        });
      }
      const bgMatch = /(?:^|;)\s*background(?:-color)?\s*:\s*([^;!]+)/i.exec(body);
      if (bgMatch && isWhiteHardcodedBg(bgMatch[1])) {
        diagnostics.push({
          severity: "warn",
          code: "css.dark-mode-hardcoded-bg",
          file: filePath,
          detail: `Selector "${selector}" hard-codes white background (${bgMatch[1].trim()}), creating bright boxes in Sepia/Night themes.`,
          fixHint: "Use transparent backgrounds so paper textures and dark themes work cleanly.",
        });
      }
    }

    const isTableCell = /\b(?:td|th)\b/i.test(selector);
    const widthLimit = isTableCell ? 180 : 420;
    for (const wm of body.matchAll(/(?:^|;)\s*width\s*:\s*(\d+(?:\.\d+)?)px/gi)) {
      const px = Number(wm[1]);
      if (px > widthLimit) {
        diagnostics.push({
          severity: "warn",
          code: "css.fixed-width-overflow",
          file: filePath,
          detail: isTableCell
            ? `Table cell selector "${selector}" sets fixed width: ${px}px, which causes multi-column horizontal overflow on phones and two-page spreads.`
            : `Selector "${selector}" sets fixed width: ${px}px, which overflows mobile and two-page columns.`,
          fixHint: "Replace fixed pixel width with max-width: 100%, table-layout: fixed, or percentage widths.",
        });
      }
    }
  }
}

export async function loadBookFromFile(epubPath: string): Promise<Book> {
  const bytes = new Uint8Array(readFileSync(epubPath));
  return loadBook(bytes);
}

export async function inspectEpub(epubPath: string): Promise<InspectEpubReport> {
  const book = await loadBookFromFile(epubPath);
  const tocLabels = buildTocLabelMap(book);

  let verticalChapters = 0;
  const chapters: ChapterSummary[] = [];
  for (let i = 0; i < book.spine.length; i++) {
    const p = spineItemPath(book, i) ?? "";
    const res = p ? book.resources.get(p) : undefined;
    const html = res?.data ? new TextDecoder("utf-8").decode(res.data) : "";
    const byteSize = res?.data?.byteLength ?? 0;
    let approxChars = 0;
    let imageCount = 0;
    let hasRuby = false;
    let footnoteRefCount = 0;
    if (html) {
      const doc = parseChapterDom(html);
      approxChars = (doc.body ? extractCleanBaseText(doc.body) : "").replace(/\s+/g, "").length;
      imageCount = doc.querySelectorAll("img, svg image").length;
      hasRuby = doc.querySelector("ruby") !== null;
      footnoteRefCount = doc.querySelectorAll('a[epub\\:type~="noteref"], a.noteref, a[role="doc-noteref"]').length;
      if (/writing-mode\s*:\s*vertical-rl/i.test(html)) verticalChapters++;
    }
    chapters.push({
      index: i,
      path: p,
      tocLabel: tocLabels.get(i) ?? null,
      byteSize,
      approxChars,
      imageCount,
      hasRuby,
      footnoteRefCount,
    });
  }

  // Also check stylesheets for vertical-rl
  if (verticalChapters === 0) {
    for (const [, res] of book.resources) {
      if (res.mediaType.includes("css") && res.data) {
        if (/writing-mode\s*:\s*vertical-rl/i.test(new TextDecoder().decode(res.data))) {
          verticalChapters = book.spine.length;
          break;
        }
      }
    }
  }

  const embeddedFonts: { path: string; mediaType: string; byteSize: number }[] = [];
  for (const [path, res] of book.resources) {
    if (res.mediaType.includes("font") || /\.(?:woff2?|ttf|otf)$/i.test(path)) {
      embeddedFonts.push({ path, mediaType: res.mediaType, byteSize: res.data?.byteLength ?? 0 });
    }
  }

  const coverRes = book.coverHref ? book.resources.get(book.coverHref) : undefined;

  return {
    epubPath,
    version: String(book.version),
    metadata: {
      title: book.metadata.title || "",
      author: book.metadata.creator || "",
      language: book.metadata.language || "",
      identifier: book.metadata.identifier || "",
      publisher: book.metadata.publisher || book.metadata.richMeta?.publisher || "",
      description: book.metadata.description || book.metadata.richMeta?.description || "",
      series: book.metadata.richMeta?.series?.name ?? null,
      seriesIndex: book.metadata.richMeta?.series?.positionNum ?? null,
    },
    layout: {
      fixedLayout: book.fixedLayout,
      viewport: book.viewport ?? null,
      pageProgressionDirection: book.pageProgression ?? "default",
      verticalChapters,
    },
    cover: {
      path: book.coverHref ?? null,
      byteSize: coverRes?.data?.byteLength ?? null,
    },
    counts: {
      spineItems: book.spine.length,
      linearSpineItems: book.spine.filter((s) => s.linear).length,
      tocTopLevel: book.toc.length,
      totalResources: book.resources.size,
      embeddedFonts: embeddedFonts.length,
    },
    embeddedFonts,
    toc: book.toc,
    chapters,
  };
}

export async function validateEpub(epubPath: string, opts: ValidateEpubOptions = {}): Promise<ValidateEpubReport> {
  const strict = Boolean(opts.strict);
  const diagnostics: AuthoringDiagnostic[] = [];
  let book: Book;
  try {
    book = await loadBookFromFile(epubPath);
  } catch (err) {
    diagnostics.push({
      severity: "fatal",
      code: "epub.load-failed",
      file: epubPath,
      detail: err instanceof Error ? err.message : String(err),
      fixHint: "Ensure the archive is a valid ZIP with META-INF/container.xml, a valid OPF package, and at least one readable spine chapter.",
    });
    return {
      epubPath,
      ok: false,
      strict,
      hasWarnings: false,
      summary: { fatal: 1, error: 0, warn: 0, info: 0 },
      diagnostics,
    };
  }

  const opfPath = resolveOpfArchivePath(book);

  // 1. Surface SeLis core structural issues
  for (const issue of book.structure?.major ?? []) {
    diagnostics.push({
      severity: "error",
      code: issue.code,
      file: opfPath,
      detail: issue.detail,
      fixHint: "Fix missing spine/manifest items or register referenced resources inside OPF <manifest>.",
    });
  }
  for (const issue of book.structure?.minor ?? []) {
    diagnostics.push({
      severity: "warn",
      code: issue.code,
      file: opfPath,
      detail: issue.detail,
      fixHint: "Normalize EPUB 3 metadata/nav/viewport declarations for best cross-reader compatibility.",
    });
  }
  for (const issue of book.issues) {
    diagnostics.push({
      severity: "warn",
      code: `core.${issue.kind}`,
      file: issue.source,
      detail: issue.message,
      fixHint: "Inspect the referenced XML/XHTML file for syntax or encoding issues.",
    });
  }

  // 2. Cover check (reports exact OPF archive path)
  if (!book.coverHref) {
    diagnostics.push({
      severity: "warn",
      code: "cover.missing",
      file: opfPath,
      detail: "No cover image declared in OPF metadata/manifest.",
      fixHint: 'Add properties="cover-image" to the cover manifest item and <meta name="cover" content="cover-id"/>.',
    });
  } else if (!book.resources.has(book.coverHref)) {
    diagnostics.push({
      severity: "error",
      code: "cover.broken-path",
      file: book.coverHref,
      detail: `Declared cover image is missing from archive: ${book.coverHref}`,
      fixHint: "Place the cover image at the manifest href or update the manifest href.",
    });
  }

  // 3. First pass across spine chapters: collect DOMs, element IDs, images, inline styles, and footnote refs
  const chapterIds = new Map<string, Set<string>>();
  const pendingFootnoteRefs: Array<{ chPath: string; href: string }> = [];

  for (let i = 0; i < book.spine.length; i++) {
    const chPath = spineItemPath(book, i);
    if (!chPath || !book.resources.has(chPath)) {
      diagnostics.push({
        severity: "error",
        code: "spine.missing-file",
        file: chPath || `spine[${i}]`,
        detail: `Spine item #${i} points to a missing XHTML file.`,
        fixHint: "Verify idref in <spine> matches an existing <item> in <manifest> and file in the ZIP.",
      });
      continue;
    }
    const res = book.resources.get(chPath)!;
    const byteSize = res.data?.byteLength ?? 0;
    if (byteSize > 512 * 1024) {
      diagnostics.push({
        severity: "warn",
        code: "chapter.oversized",
        file: chPath,
        detail: `Chapter XHTML is ${(byteSize / 1024).toFixed(0)} KB (> 512 KB).`,
        fixHint: "Split very long chapters into smaller spine documents so mobile pagination stays instant.",
      });
    }

    const html = decodeResourceText(book, chPath);
    if (!html) continue;
    const doc = parseChapterDom(html);
    const ids = new Set<string>();
    for (const el of doc.querySelectorAll("[id]")) {
      const id = el.getAttribute("id");
      if (id) ids.add(id);
    }
    chapterIds.set(chPath, ids);

    // Check broken <img> src
    for (const img of doc.querySelectorAll("img[src]")) {
      const rawSrc = img.getAttribute("src") ?? "";
      const resolved = resolveRelativePath(chPath, rawSrc);
      if (resolved && !book.resources.has(resolved)) {
        diagnostics.push({
          severity: "error",
          code: "image.broken-src",
          file: chPath,
          detail: `Image src "${rawSrc}" resolved to missing archive entry "${resolved}".`,
          fixHint: "Check relative path casing and include the image in the EPUB ZIP and OPF manifest.",
        });
      }
    }

    // Collect footnote noteref anchors for two-pass verification (supports cross-chapter endnotes)
    for (const ref of doc.querySelectorAll('a[epub\\:type~="noteref"], a.noteref, a[role="doc-noteref"]')) {
      const href = (ref.getAttribute("href") ?? "").trim();
      if (href) pendingFootnoteRefs.push({ chPath, href });
    }

    // Lint embedded <style> tags inside chapter XHTML
    for (const styleTag of doc.querySelectorAll("style")) {
      const css = styleTag.textContent ?? "";
      if (css.trim()) lintCssDeclarations(css, chPath, book, diagnostics, true);
    }

    // Lint inline style="..." attributes on chapter elements
    let inlineColorWarned = 0;
    let inlineBgWarned = 0;
    let inlineWidthWarned = 0;
    for (const styledEl of doc.querySelectorAll("[style]")) {
      const styleAttr = styledEl.getAttribute("style") ?? "";
      const tag = styledEl.tagName.toLowerCase();
      const colorMatch = /(?:^|;)\s*color\s*:\s*([^;!]+)/i.exec(styleAttr);
      if (colorMatch && isDarkHardcodedColor(colorMatch[1]) && inlineColorWarned < 3) {
        inlineColorWarned++;
        diagnostics.push({
          severity: "warn",
          code: "css.dark-mode-hardcoded-color",
          file: chPath,
          detail: `Inline style on <${tag}> hard-codes dark text color (${colorMatch[1].trim()}), which becomes unreadable in Night Mode.`,
          fixHint: "Remove inline black text color so the reader theme controls contrast.",
        });
      }
      const bgMatch = /(?:^|;)\s*background(?:-color)?\s*:\s*([^;!]+)/i.exec(styleAttr);
      if (bgMatch && isWhiteHardcodedBg(bgMatch[1]) && inlineBgWarned < 3) {
        inlineBgWarned++;
        diagnostics.push({
          severity: "warn",
          code: "css.dark-mode-hardcoded-bg",
          file: chPath,
          detail: `Inline style on <${tag}> hard-codes white background (${bgMatch[1].trim()}).`,
          fixHint: "Remove inline white background so Sepia and Night themes render seamlessly.",
        });
      }
      const isCell = tag === "td" || tag === "th";
      const widthMatch = /(?:^|;)\s*width\s*:\s*(\d+(?:\.\d+)?)px/i.exec(styleAttr);
      if (widthMatch && Number(widthMatch[1]) > (isCell ? 180 : 420) && inlineWidthWarned < 3) {
        inlineWidthWarned++;
        diagnostics.push({
          severity: "warn",
          code: "css.fixed-width-overflow",
          file: chPath,
          detail: `Inline style on <${tag}> sets fixed width: ${widthMatch[1]}px, which overflows narrow viewports.`,
          fixHint: "Replace fixed pixel width with max-width: 100% or percentage widths.",
        });
      }
    }
  }

  // 3b. Two-pass footnote target verification (same-chapter AND cross-chapter endnotes)
  for (const { chPath, href } of pendingFootnoteRefs) {
    if (href.startsWith("#")) {
      const targetId = href.slice(1);
      const ids = chapterIds.get(chPath);
      if (targetId && (!ids || !ids.has(targetId))) {
        diagnostics.push({
          severity: "warn",
          code: "footnote.broken-target",
          file: chPath,
          detail: `Footnote link href="${href}" has no matching id="${targetId}" in ${chPath}.`,
          fixHint: `Add id="${targetId}" on the corresponding <aside epub:type="footnote"> so SeLis footnote popovers work.`,
        });
      }
    } else if (!/^(?:https?:|mailto:)/i.test(href)) {
      const [relPart, frag] = href.split("#");
      const targetPath = resolveRelativePath(chPath, relPart);
      if (!targetPath || !book.resources.has(targetPath)) {
        diagnostics.push({
          severity: "warn",
          code: "footnote.broken-target",
          file: chPath,
          detail: `Cross-chapter footnote link href="${href}" points to missing file "${targetPath ?? relPart}".`,
          fixHint: "Verify the endnotes chapter path exists in the EPUB manifest.",
        });
      } else if (frag) {
        let targetIds = chapterIds.get(targetPath);
        if (!targetIds) {
          const targetHtml = decodeResourceText(book, targetPath);
          targetIds = new Set<string>();
          if (targetHtml) {
            const targetDoc = parseChapterDom(targetHtml);
            for (const el of targetDoc.querySelectorAll("[id]")) {
              const id = el.getAttribute("id");
              if (id) targetIds.add(id);
            }
          }
          chapterIds.set(targetPath, targetIds);
        }
        if (!targetIds.has(frag)) {
          diagnostics.push({
            severity: "warn",
            code: "footnote.broken-target",
            file: chPath,
            detail: `Cross-chapter footnote link href="${href}" has no matching id="${frag}" in ${targetPath}.`,
            fixHint: `Add id="${frag}" in ${targetPath} or update the noteref href.`,
          });
        }
      }
    }
  }

  // 4. TOC target & fragment verification
  const walkToc = (nodes: readonly TocNode[]) => {
    for (const n of nodes) {
      if (n.href && !n.href.startsWith("#")) {
        const [hrefFile, frag] = n.href.split("#");
        const idx = spineIndexForPath(book, hrefFile);
        if (idx < 0) {
          diagnostics.push({
            severity: "error",
            code: "toc.broken-href",
            file: "nav/toc",
            detail: `TOC entry "${n.label}" points to "${n.href}", which is not in the spine.`,
            fixHint: "Update the nav.xhtml / toc.ncx href to match a valid spine XHTML path.",
          });
        } else if (frag) {
          const targetPath = spineItemPath(book, idx);
          const ids = targetPath ? chapterIds.get(targetPath) : undefined;
          if (ids && !ids.has(frag)) {
            diagnostics.push({
              severity: "warn",
              code: "toc.broken-fragment",
              file: targetPath || "nav/toc",
              detail: `TOC entry "${n.label}" references missing fragment "#${frag}".`,
              fixHint: `Ensure id="${frag}" exists in ${targetPath} or drop the fragment from TOC href.`,
            });
          }
        }
      }
      walkToc(n.children);
    }
  };
  walkToc(book.toc);

  // 5. External CSS authoring lint
  for (const [cssPath, res] of book.resources) {
    if (!res.mediaType.includes("css") || !res.data) continue;
    const css = new TextDecoder("utf-8").decode(res.data);
    lintCssDeclarations(css, cssPath, book, diagnostics, true);
  }

  const summary = {
    fatal: diagnostics.filter((d) => d.severity === "fatal").length,
    error: diagnostics.filter((d) => d.severity === "error").length,
    warn: diagnostics.filter((d) => d.severity === "warn").length,
    info: diagnostics.filter((d) => d.severity === "info").length,
  };

  const ok = summary.fatal === 0 && summary.error === 0 && (!strict || summary.warn === 0);

  return {
    epubPath,
    ok,
    strict,
    hasWarnings: summary.warn > 0,
    summary,
    diagnostics,
  };
}

export async function extractChapterStructure(
  epubPath: string,
  chapter: number | string,
  maxBlocks = 200,
): Promise<ExtractedChapterStructure> {
  const book = await loadBookFromFile(epubPath);
  const idx = typeof chapter === "number" ? chapter : spineIndexForPath(book, chapter);
  if (idx < 0 || idx >= book.spine.length) {
    throw new Error(`Chapter not found: ${String(chapter)} (spine has ${book.spine.length} items)`);
  }
  const chPath = spineItemPath(book, idx);
  if (!chPath) throw new Error(`Missing spine path at index ${idx}`);
  const html = decodeResourceText(book, chPath);
  if (html === null) throw new Error(`Missing chapter resource bytes: ${chPath}`);

  const doc = parseChapterDom(html);
  const titleEl = doc.querySelector("h1, h2, title");
  const title = titleEl ? extractCleanBaseText(titleEl).replace(/\s+/g, " ").trim() : "";
  const stylesheets = Array.from(doc.querySelectorAll('link[rel="stylesheet"][href]'))
    .map((l) => resolveRelativePath(chPath, l.getAttribute("href") ?? "") ?? (l.getAttribute("href") ?? ""))
    .filter(Boolean);

  const footnotes: { id: string; text: string }[] = [];
  const footnoteEls = new Set<Element>();
  for (const fn of doc.querySelectorAll('aside[epub\\:type~="footnote"], [role="doc-footnote"], aside.footnote')) {
    footnoteEls.add(fn);
    const id = fn.getAttribute("id") ?? "";
    const text = extractCleanBaseText(fn).replace(/\s+/g, " ").trim();
    if (id || text) footnotes.push({ id, text });
  }

  const blocks: ExtractedChapterStructure["blocks"][number][] = [];
  let truncatedBlocks = false;
  const blockSelector = "h1, h2, h3, h4, p, blockquote, li, figcaption, th, td";
  const blockNodes = Array.from(doc.querySelectorAll(blockSelector));
  for (const el of blockNodes) {
    if (footnoteEls.has(el) || Array.from(footnoteEls).some((fn) => fn.contains(el))) continue;
    // Avoid duplicating text when a container (blockquote / li / td / th) already wraps child <p>/headings
    const tag = el.tagName.toLowerCase();
    if ((tag === "blockquote" || tag === "li" || tag === "td" || tag === "th") && el.querySelector("p, h1, h2, h3, h4, blockquote, li")) {
      continue;
    }
    const text = extractCleanBaseText(el).replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (blocks.length >= maxBlocks) {
      truncatedBlocks = true;
      break;
    }
    const rubies: { base: string; reading: string }[] = [];
    for (const r of el.querySelectorAll("ruby")) {
      const reading = Array.from(r.querySelectorAll("rt"))
        .map((rt) => (rt.textContent ?? "").trim())
        .filter(Boolean)
        .join("");
      const base = extractCleanBaseText(r).replace(/\s+/g, " ").trim();
      if (base && reading) rubies.push({ base, reading });
    }
    const footnoteRefs: { label: string; href: string }[] = [];
    for (const a of el.querySelectorAll('a[epub\\:type~="noteref"], a.noteref, a[role="doc-noteref"]')) {
      footnoteRefs.push({
        label: extractCleanBaseText(a).replace(/\s+/g, " ").trim(),
        href: a.getAttribute("href") ?? "",
      });
    }
    blocks.push({
      index: blocks.length,
      tag,
      id: el.getAttribute("id"),
      text,
      rubies,
      footnoteRefs,
    });
  }

  const images = Array.from(doc.querySelectorAll("img[src]")).map((img) => {
    const src = img.getAttribute("src") ?? "";
    return {
      src,
      resolvedPath: resolveRelativePath(chPath, src),
      alt: img.getAttribute("alt") ?? "",
    };
  });

  return {
    epubPath,
    chapterIndex: idx,
    chapterPath: chPath,
    title,
    stylesheets,
    blocks,
    footnotes,
    images,
    truncatedBlocks,
  };
}

export function getReaderCapabilities() {
  return {
    reader: "SeLis",
    specVersion: 1,
    renderingEngine: "Chromium (Windows WebView2 / Android WebView) + WebKitGTK (Linux)",
    supportedFormats: ["EPUB 2", "EPUB 3 (reflowable & fixed-layout)", "AZW3 (KF8)", "FB2", "TXT", "CBZ/ZIP Comics", "PDF (experimental)"],
    authoringBestPractices: {
      themesAndContrast: "Avoid hard-coding black text color (#000) or white backgrounds (#fff) on body/p/div/td/inline styles so Light, Sepia, Gray, and Night themes adapt cleanly.",
      responsiveWidths: "Use max-width: 100%, table-layout: fixed, and percentage widths instead of fixed pixel widths (> 420px on blocks, > 180px on td/th) to avoid horizontal clipping on phones and two-page spreads.",
      footnotes: 'Mark reference links with epub:type="noteref" href="#fn1" (or "notes.xhtml#fn1") pointing to <aside epub:type="footnote" id="fn1"> for native SeLis hover/tap footnote popovers.',
      verticalWriting: 'Declare writing-mode: vertical-rl in CSS and page-progression-direction="rtl" on <spine> for native single & two-page vertical spread pagination.',
      rubyAnnotations: "Standard HTML5 <ruby>base<rt>reading</rt></ruby> is preserved in paginated reading, share cards, and TTS ruby filtering rules.",
      illustrations: "Wrap captioned illustrations in <figure><img .../><figcaption>...</figcaption></figure>; avoid fixed pixel height on images so adaptive inline/separate-page layout works cleanly.",
      chapterSize: "Keep individual spine XHTML files under 512 KB for instant pagination and low memory usage on mobile devices.",
    },
    themes: ["light", "sepia", "gray", "night"],
    viewportPresets: {
      phone: { width: 390, height: 844, defaultMode: "single" },
      "tablet-spread": { width: 1180, height: 820, defaultMode: "spread" },
      "desktop-spread": { width: 1440, height: 900, defaultMode: "spread" },
    },
  };
}
