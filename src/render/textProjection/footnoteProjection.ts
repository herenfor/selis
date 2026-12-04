import { projectText, type CompiledTextProjection } from "./compile";
import { createNodeProjection } from "./nodeProjection";
import { isProjectionExcludedTextNode } from "./session";
import type { PrecomputedChapterProjection } from "../../features/chapter-pipeline/projectionPayload";

export interface FootnoteDisplaySource {
  text: string;
  html?: string;
  target?: HTMLElement;
}

function projectFootnoteHtml(
  html: string,
  mapText: (original: string) => string,
  doc: Document,
): FootnoteDisplaySource {
  const container = doc.createElement("div");
  container.innerHTML = html;
  const walker = doc.createTreeWalker(container, 4);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes.push(node as Text);
  }
  for (const node of nodes) {
    if (isProjectionExcludedTextNode(node)) continue;
    const display = mapText(node.data);
    if (node.data !== display) node.data = display;
  }
  return {
    text: (container.textContent ?? "").replace(/\s+/g, " ").trim(),
    html: container.innerHTML,
  };
}

/**
 * Display-only footnote projection. The original FootnoteInfo/target and any
 * canonical link/anchor data stay untouched; only the popover copy changes.
 */
export function projectFootnoteDisplay(
  source: FootnoteDisplaySource,
  compiled: CompiledTextProjection,
  doc: Document,
): FootnoteDisplaySource {
  const mapText = (original: string): string => createNodeProjection(original, compiled).display;
  if (source.html !== undefined) {
    return projectFootnoteHtml(source.html, mapText, doc);
  }
  // Plain popovers still have source markup: retain code exclusions without
  // changing their presentation. Attribute-based fallback text has no such markup.
  const targetText = (source.target?.textContent ?? "").replace(/\s+/g, " ").trim();
  if (source.target && targetText === source.text) {
    const projected = projectFootnoteHtml(source.target.innerHTML, mapText, doc);
    return { text: projected.text };
  }
  return { text: projectText(source.text, compiled) };
}

/**
 * Synchronous footnote display projection backed by Worker-precomputed chapter
 * entries. Returns null only when a required string is absent from the map so
 * callers can fall back if needed.
 */
export function projectFootnoteDisplayFromPrecomputed(
  source: FootnoteDisplaySource,
  precomputed: PrecomputedChapterProjection,
  doc: Document,
): FootnoteDisplaySource | null {
  let missed = false;
  const mapText = (original: string): string => {
    if (!Object.prototype.hasOwnProperty.call(precomputed.entries, original)) {
      if (original.trim().length > 0) missed = true;
      return original;
    }
    const entry = precomputed.entries[original];
    return entry ? entry.display : original;
  };
  if (source.html !== undefined) {
    const projected = projectFootnoteHtml(source.html, mapText, doc);
    return missed ? null : projected;
  }
  const targetText = (source.target?.textContent ?? "").replace(/\s+/g, " ").trim();
  if (source.target && targetText === source.text) {
    const projected = projectFootnoteHtml(source.target.innerHTML, mapText, doc);
    return missed ? null : { text: projected.text };
  }
  if (!Object.prototype.hasOwnProperty.call(precomputed.entries, source.text)) {
    return source.text.trim().length === 0 ? { text: source.text } : null;
  }
  const entry = precomputed.entries[source.text];
  return { text: entry ? entry.display : source.text };
}
