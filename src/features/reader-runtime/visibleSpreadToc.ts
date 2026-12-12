import { archiveHref } from "../../core/archiveReferences";
import { spineIndexForPath, spineItemPath } from "../../core/book";
import { splitHref } from "../../core/paths";
import type { Book } from "../../core/types";
import type { ChapterState } from "../../render/paginator";
import { activeTocEntry, pickTocAnchor, tocAnchorKey, tocAnchorsForPath, type TocIndex } from "../../ui/sidebarToc";

export interface VisibleScreenTarget {
  spineIndex: number;
  path: string;
  page: number | null;
  effectiveColumns?: 1 | 2;
  comicPages?: readonly number[];
  containsFragment?: (fragment: string) => boolean;
  fragmentLane?: (fragment: string) => 0 | 1 | null;
  readingTextOffset?: number | null;
  fragmentTextOffsets?: (fragments: readonly string[]) => Array<number | null> | null;
}

export function isHrefOnVisibleScreen(book: Book, href: string, visibleTargets: readonly VisibleScreenTarget[] | null): boolean {
  if (!visibleTargets) return false;
  const spineIndex = spineIndexForPath(book, href);
  const { anchor } = book.archiveReferences?.resolve(book.opfPath, href) ?? splitHref(href);
  return visibleTargets.some(target => {
    if (target.spineIndex !== spineIndex) return false;
    if (target.comicPages) {
      if (!anchor) return target.comicPages.includes(0);
      const match = /^page-(\d+)$/.exec(anchor);
      return !!match && target.comicPages.includes(Number(match[1]));
    }
    return target.containsFragment?.(anchor) ?? (anchor === "" && target.page === 0);
  });
}

interface VisibleTocState {
  activeHref: string | undefined;
  activeHrefs: readonly string[];
  chapterLabel: string;
}

/** Keep the selected chapter authoritative for the footer and Locate. Only the sidebar spans leaves. */
export function resolveVisibleTocState({
  book, state, targetSpineIndex, tocIndex, tocSpineLabels, navigationAnchor, visibleTargets, readingAnchor,
}: {
  book: Book | null;
  state: ChapterState;
  targetSpineIndex: number;
  tocIndex: TocIndex | null;
  tocSpineLabels: readonly string[];
  navigationAnchor?: string;
  visibleTargets?: readonly VisibleScreenTarget[] | null;
  readingAnchor?: { path: string; textOffset: number | null } | null;
}): VisibleTocState {
  if (!book) return { activeHref: undefined, activeHrefs: [], chapterLabel: "" };
  const path = spineItemPath(book, targetSpineIndex);
  const label = tocSpineLabels[targetSpineIndex] ?? "";
  if (!path) return { activeHref: undefined, activeHrefs: [], chapterLabel: label };
  const primary = visibleTargets?.find(t => t.spineIndex === targetSpineIndex);
  if (book.comicPages && state.status === "ready") {
    const first = state.leafRange?.first ?? 1;
    const last = state.leafRange?.last ?? first;
    const href = (page: number) => archiveHref(book.archiveReferences, path, `page-${page}`);
    const pages = primary?.comicPages ?? Array.from({ length: last - first + 1 }, (_, i) => first - 1 + i);
    return {
      activeHref: href(first - 1),
      activeHrefs: [...new Set(pages.map(href))],
      chapterLabel: book.pdfPage ? `${first} / ${book.comicPages.length}` : book.toc[first - 1]?.label ?? "",
    };
  }

  const chapter = archiveHref(book.archiveReferences, path);
  const anchors = tocIndex ? tocAnchorsForPath(tocIndex, chapter) : [];
  const offset = readingAnchor ? (readingAnchor.path === path ? readingAnchor.textOffset : null)
    : anchors.length ? primary?.readingTextOffset : null;
  const offsets = offset != null && anchors.length ? primary?.fragmentTextOffsets?.(anchors) : null;
  const navigation = tocAnchorKey(anchors, navigationAnchor);
  const onScreen = navigation && primary?.containsFragment?.(navigation);
  const selected = offsets && offset != null ? pickTocAnchor(anchors, offsets, offset,
    navigation ? { anchor: navigation, onScreen: !!onScreen } : undefined,
  ) : undefined;
  const staleJump = primary?.effectiveColumns === 2 && onScreen === false;
  const activeHref = selected ? `${chapter}#${selected}` : archiveHref(book.archiveReferences, path, staleJump ? undefined : navigationAnchor);
  const chapterLabel = (selected && tocIndex && activeTocEntry(tocIndex, activeHref)?.node.label) || label;
  if (primary && visibleTargets && visibleTargets.length > 1) {
    const activeHrefs = visibleTargets.map(target => {
      if (target === primary) return activeHref;
      const href = archiveHref(book.archiveReferences, target.path);
      if (!tocIndex || target.page === 0) return href;
      const keys = tocAnchorsForPath(tocIndex, href);
      const textOffset = keys.length ? target.readingTextOffset : null;
      const positions = textOffset != null && target.fragmentTextOffsets?.(keys);
      const anchor = positions && pickTocAnchor(keys, positions, textOffset);
      return anchor ? `${href}#${anchor}` : href;
    });
    return { activeHref, activeHrefs: [...new Set(activeHrefs)], chapterLabel };
  }

  const activeHrefs = [activeHref];
  const lane = primary?.fragmentLane;
  if (primary?.effectiveColumns === 2 && lane && anchors.length) {
    // Walk from the primary heading in text order, stopping at the edge of the spread.
    const headings = anchors.map((anchor, i) => ({ anchor, start: offsets?.[i] }));
    if (offsets) headings.sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity));
    const key = selected ?? (staleJump ? undefined : navigation);
    const current = headings.findIndex(h => h.anchor === key);
    if (key && lane(key) === 1) {
      // A second-column jump can override a section that began on an earlier page.
      if (lane("") !== 1) {
        const left = headings.slice(0, current).reverse().find(({ anchor, start }) => {
          const side = lane(anchor);
          return side === 0 || (side === null && start != null && offset != null && start <= offset);
        });
        activeHrefs.unshift(left ? `${chapter}#${left.anchor}` : chapter);
      }
    } else {
      for (let i = current + 1; i < headings.length; i++) {
        const { anchor } = headings[i];
        const side = lane(anchor);
        if (side === 1) activeHrefs.push(`${chapter}#${anchor}`);
        if (side === 1 || (side === null && offsets)) break;
      }
    }
  }
  return { activeHref, activeHrefs, chapterLabel };
}
