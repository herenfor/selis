import { resolveArchiveHref, type ArchiveReferences } from "./archiveReferences";
import { isExternalUrl } from "./paths";
import { guessMediaType, isFontMediaType } from "./mime";
import type { UnlistedResource } from "./epubValidation";

/** A chapter/stylesheet text and the archive key it is resolved against. */
export interface ScannableDocument {
  readonly path: string;
  readonly text: string;
}

const TAG = /<([a-zA-Z][\w:.-]*)\b([^>]*)>/g;
const ATTRIBUTE = /([:\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]+))\s*\)/gi;
const CSS_IMPORT = /@import\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)'|([^)'"\s]+))/gi;

/** Attribute values are HTML, not raw URLs; only the entities that can appear in an href matter. */
function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, name: string) => {
    if (name.startsWith("#x") || name.startsWith("#X")) {
      const code = Number.parseInt(name.slice(2), 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (name.startsWith("#")) {
      const code = Number.parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    switch (name.toLowerCase()) {
      case "amp": return "&";
      case "quot": return "\"";
      case "apos": return "'";
      case "lt": return "<";
      case "gt": return ">";
      default: return match;
    }
  });
}

function cssReferences(css: string): string[] {
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const refs: string[] = [];
  for (const match of cleaned.matchAll(CSS_URL)) refs.push(match[1] ?? match[2] ?? match[3] ?? "");
  for (const match of cleaned.matchAll(CSS_IMPORT)) refs.push(match[1] ?? match[2] ?? match[3] ?? "");
  return refs;
}

function attributes(source: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const match of source.matchAll(ATTRIBUTE)) {
    const name = match[1].toLowerCase();
    if (!result.has(name)) result.set(name, match[2] ?? match[3] ?? match[4] ?? "");
  }
  return result;
}

function candidateHrefs(markup: string): string[] {
  const refs: string[] = [];
  const add = (value: string | undefined): void => {
    if (value) refs.push(value);
  };

  for (const match of markup.matchAll(TAG)) {
    const tag = match[1].toLowerCase().split(":").pop() ?? "";
    const attrs = attributes(match[2]);
    if (tag === "img" || tag === "source") {
      add(attrs.get("src"));
      for (const candidate of (attrs.get("srcset") ?? "").split(",")) {
        const href = candidate.trim().split(/\s+/)[0];
        if (href && !href.startsWith("data:")) add(href);
      }
    } else if (tag === "video") {
      add(attrs.get("src"));
      add(attrs.get("poster"));
    } else if (tag === "audio" || tag === "track" || tag === "embed" || tag === "input") {
      add(attrs.get("src"));
    } else if (tag === "object") {
      add(attrs.get("data"));
    } else if (tag === "image" || tag === "use") {
      add(attrs.get("href"));
      add(attrs.get("xlink:href"));
    } else if (tag === "link" && /(?:^|\s)stylesheet(?:\s|$)/i.test(attrs.get("rel") ?? "")) {
      add(attrs.get("href"));
    } else if (tag === "body" || tag === "table" || tag === "td" || tag === "th") {
      add(attrs.get("background"));
    }

    const inlineStyle = attrs.get("style");
    if (inlineStyle) refs.push(...cssReferences(inlineStyle));
  }

  for (const match of markup.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) {
    refs.push(...cssReferences(match[1]));
  }
  return refs;
}

function isRenderableResource(mediaType: string): boolean {
  return mediaType.startsWith("image/")
    || mediaType.startsWith("audio/")
    || mediaType.startsWith("video/")
    || mediaType === "text/css"
    || mediaType === "text/vtt"
    || isFontMediaType(mediaType);
}

/**
 * Zero-I/O directory pre-filter: `findUnlistedResources` can only ever report
 * an archive entry that is absent from OPF manifest AND has a renderable media
 * type. When this returns false, opening a book needs zero document scans.
 */
export function hasUnlistedRenderableEntries(
  manifestPaths: ReadonlySet<string>,
  archiveEntries: ReadonlySet<string>,
): boolean {
  for (const entry of archiveEntries) {
    if (manifestPaths.has(entry)) continue;
    if (isRenderableResource(guessMediaType(entry))) return true;
  }
  return false;
}

/**
 * Find referenced files that exist in the archive but are absent from the OPF
 * manifest. Those files cannot become reader resources, so the browser drops
 * their `src`/CSS URL and the reader shows a broken image. Only files that are
 * both referenced and present are reported: unreferenced extra ZIP entries are
 * harmless and must not trigger a warning.
 */
export function findUnlistedResources(
  documents: readonly ScannableDocument[],
  manifestPaths: ReadonlySet<string>,
  archiveEntries: ReadonlySet<string>,
  references?: ArchiveReferences,
): UnlistedResource[] {
  const found = new Map<string, UnlistedResource>();
  for (const document of documents) {
    const markup = document.text
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "");
    const refs = /\.css$/i.test(document.path) ? cssReferences(markup) : candidateHrefs(markup);
    for (const raw of refs) {
      let href = decodeEntities(raw).trim();
      if (!href || href.startsWith("#") || href.startsWith("//") || isExternalUrl(href)) continue;
      if (/^[a-z][a-z0-9+.-]*:/i.test(href)) continue;
      const path = resolveArchiveHref(references, document.path, href).path;
      if (!path || manifestPaths.has(path) || !archiveEntries.has(path)) continue;
      const mediaType = guessMediaType(path);
      if (!isRenderableResource(mediaType)) continue;
      if (!found.has(path)) found.set(path, { path, mediaType, source: document.path });
    }
  }
  return [...found.values()];
}
