import { resolveArchiveHref, type ArchiveReferences } from "../core/archiveReferences";
import { externalResource } from "./bookContent/permissions";

const FORBIDDEN_TAGS = new Set([
  "script", "object", "embed", "applet", "iframe", "frame", "frameset", "base",
  "form", "button", "select", "textarea", "template", "keygen", "bgsound",
  "noembed", "noframes", "xmp", "plaintext",
  "set", "animate", "animatecolor", "animatetransform", "animatemotion", "mpath", "discard",
]);
const SAFE_INPUT_TYPES = new Set(["", "text", "checkbox", "radio"]);
const SVG_IMAGE_TAGS = new Set(["image", "feimage"]);
const BACKGROUND_TAGS = new Set(["table", "td", "th", "tr", "body"]);

export function stripChapterElement(tag: string, attribute: (name: string) => string | null): boolean {
  return FORBIDDEN_TAGS.has(tag) || (tag === "meta" && attribute("http-equiv") !== null) ||
    (tag === "input" && !SAFE_INPUT_TYPES.has((attribute("type") ?? "").trim().toLowerCase()));
}

export function isDangerousUri(value: string, allowImage = false): boolean {
  // HTML parsers replace NUL with U+FFFD. Check that form as well as XML's raw value.
  const compact = value.replace(/[\u0000-\u0020\uFFFD]/g, "");
  return /^(?:javascript|vbscript):/i.test(compact) ||
    (/^data:/i.test(compact) && !(allowImage && /^data:image\//i.test(compact)));
}

type ResourceKind = "image" | "resource";

export function chapterResourceKind(tag: string, name: string): ResourceKind | undefined {
  const href = name === "href" || name === "xlink:href";
  if ((tag === "img" && name === "src") || name === "poster" ||
      (name === "background" && BACKGROUND_TAGS.has(tag)) ||
      (href && SVG_IMAGE_TAGS.has(tag))) return "image";
  // The reader intercepts plain href on links, not xlink:href. Keep filtering the latter.
  if (name === "src" || name === "data" || (href && tag === "use") || name === "xlink:href") return "resource";
}

export function isChapterImageDependency(tag: string, name: string): boolean {
  return chapterResourceKind(tag, name) === "image" || (tag === "use" && (name === "href" || name === "xlink:href"));
}

export function chapterAttributeAction(tag: string, name: string, value: string) {
  if (name.startsWith("on") || name.startsWith("data-reader-media-") ||
      name === "ping" || name === "srcdoc" || name === "attributionsrc" || name === "xml:base" ||
      (tag === "area" && (name === "href" || name === "xlink:href"))) return "remove";
  if (name === "srcset") return tag === "img" || tag === "source" ? "srcset" : "remove";
  const kind = chapterResourceKind(tag, name);
  if ((kind || name === "href" || name === "xlink:href" || name === "action" || name === "formaction") &&
      isDangerousUri(value, kind === "image")) return "remove";
  return kind ?? "keep";
}

export function chapterResourceResolver(
  basePath: string,
  references: ArchiveReferences | undefined,
  urlFor: (path: string) => string | undefined,
  remoteImageFor?: (value: string) => string | undefined,
) {
  return (raw: string, kind: ResourceKind): string | undefined => {
    const value = raw.trim();
    if (!value || isDangerousUri(value, kind === "image")) return;
    if (value.startsWith("#") || /^data:image\//i.test(value)) return value;
    if (externalResource(value)) return kind === "image" ? remoteImageFor?.(value) : undefined;
    const { path, anchor } = resolveArchiveHref(references, basePath, value);
    const url = urlFor(path);
    return url && (anchor ? `${url}#${references ? encodeURIComponent(anchor) : anchor}` : url);
  };
}

/** HTML raw text does not decode entities written by XHTML producers. Decode once, before CSS rewriting. */
export function restoreStyleEntities(text: string): string {
  return text.replace(/&(?:amp|gt);/g, (entity) => entity === "&amp;" ? "&" : ">");
}

/** Serialize CSS as raw HTML text, never allowing a literal `<` to start a tag. */
export function escapeStyleRawText(text: string): string {
  return text.replace(/</g, "&lt;");
}

/**
 * Local `selis://` / `http(s)://selis.localhost` archive assets already emit
 * `Access-Control-Allow-Origin: *`, but HTML `<img>` and SVG `<image>` still
 * taint 2D/WebGL canvases unless they opt into anonymous CORS fetching.
 */
export function needsAnonymousCrossOrigin(tag: string, url: string, protocolScopePrefix?: string): boolean {
  if (tag !== "img" && tag !== "image") return false;
  if (protocolScopePrefix && url.includes(protocolScopePrefix)) return true;
  return /(?:^|[\s,])(?:https?:\/\/selis\.localhost\/|selis:\/\/)/i.test(url);
}
