import type { TocNode } from "../core/types";
import { splitHref } from "../core/paths";

export interface IndexedTocNode {
  key: string;
  node: TocNode;
  level: number;
  parent?: IndexedTocNode;
  children: IndexedTocNode[];
}
export interface TocIndex {
  roots: IndexedTocNode[];
  entries: IndexedTocNode[];
  paths: Map<string, { first: IndexedTocNode; start?: IndexedTocNode; anchors: Map<string, IndexedTocNode> }>;
  nested: boolean;
}

const tocIndexCache = new WeakMap<readonly TocNode[], { length: number; index: TocIndex }>();

/** Index original nodes once; filtering must not manufacture another node identity. */
export function indexToc(nodes: readonly TocNode[]): TocIndex {
  const cached = tocIndexCache.get(nodes);
  if (cached && cached.length === nodes.length) return cached.index;
  const entries: IndexedTocNode[] = [];
  const paths: TocIndex["paths"] = new Map();
  let nested = false;
  const walk = (list: readonly TocNode[], parent?: IndexedTocNode): IndexedTocNode[] => {
    const out = new Array<IndexedTocNode>(list.length);
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      const entry: IndexedTocNode = {
        key: parent ? `${parent.key}.${i}` : String(i),
        node,
        level: parent ? parent.level + 1 : 0,
        parent,
        children: [],
      };
      entries.push(entry);
      const href = splitHref(node.href);
      let group = paths.get(href.path);
      if (!group) {
        group = { first: entry, anchors: new Map() };
        paths.set(href.path, group);
      }
      if (!href.anchor && !group.start) group.start = entry;
      if (!group.anchors.has(href.anchor)) group.anchors.set(href.anchor, entry);
      if (node.children.length > 0) {
        nested = true;
        entry.children = walk(node.children, entry);
      }
      out[i] = entry;
    }
    return out;
  };
  const roots = walk(nodes);
  const index: TocIndex = { roots, entries, paths, nested };
  tocIndexCache.set(nodes, { length: nodes.length, index });
  return index;
}

export function activeTocEntry(index: TocIndex, href?: string): IndexedTocNode | undefined {
  if (!href) return undefined;
  const { path, anchor } = splitHref(href), group = index.paths.get(path);
  return group && ((anchor ? group.anchors.get(anchor) : undefined) ?? group.start ?? group.first);
}

export function activeTocEntries(index: TocIndex, hrefs: readonly string[]): IndexedTocNode[] {
  const entries = new Map<string, IndexedTocNode>();
  for (const href of hrefs) {
    const entry = activeTocEntry(index, href);
    if (entry) entries.set(entry.key, entry);
  }
  return [...entries.values()];
}

/** In-file TOC anchors of `path`, TOC order; the file's own (anchorless) entry is not listed. */
export function tocAnchorsForPath(index: TocIndex, path: string): string[] {
  return [...(index.paths.get(path)?.anchors.keys() ?? [])].filter(anchor => anchor !== "");
}

/** The TOC key for a navigation anchor, which may arrive decoded (archive references). */
export function tocAnchorKey(anchors: readonly string[], anchor: string | undefined): string | undefined {
  if (!anchor) return undefined;
  return anchors.find(key => {
    if (key === anchor) return true;
    try { return decodeURIComponent(key) === anchor; } catch { return false; }
  });
}

/**
 * ER-0145: which in-file TOC anchor the reader is in, from canonical text
 * offsets only. The last anchor at or before the reading position wins (ties:
 * the later, more specific TOC entry). A navigation target still on screen
 * wins first, so a TOC jump to a mid-page heading shows that heading. Returns
 * undefined when nothing has been passed yet: the caller keeps its old rule.
 */
export function pickTocAnchor(
  anchors: readonly string[],
  offsets: readonly (number | null)[],
  readingOffset: number,
  navigation?: { anchor: string; onScreen: boolean },
): string | undefined {
  if (navigation?.onScreen && anchors.includes(navigation.anchor)) return navigation.anchor;
  let best: { anchor: string; offset: number } | undefined;
  anchors.forEach((anchor, i) => {
    const offset = offsets[i];
    if (offset === null || offset === undefined || offset > readingOffset) return;
    if (!best || offset >= best.offset) best = { anchor, offset };
  });
  return best?.anchor;
}

export interface TocRow {
  entry: IndexedTocNode;
  parent: boolean;
  open: boolean;
  position: number;
  siblings: number;
}

export function visibleTocRows(index: TocIndex, expanded: ReadonlySet<string>, filter: string): TocRow[] {
  const query = filter.trim().toLowerCase();
  if (!query && !index.nested) {
    const roots = index.roots;
    const len = roots.length;
    const rows = new Array<TocRow>(len);
    for (let i = 0; i < len; i += 1) {
      rows[i] = { entry: roots[i], parent: false, open: false, position: i + 1, siblings: len };
    }
    return rows;
  }
  let included: Set<IndexedTocNode> | undefined;
  if (query) {
    included = new Set();
    for (const entry of index.entries) {
      if (!entry.node.label.toLowerCase().includes(query)) continue;
      for (let cursor: IndexedTocNode | undefined = entry; cursor && !included.has(cursor); cursor = cursor.parent) included.add(cursor);
    }
  }
  const rows: TocRow[] = [];
  const walk = (siblings: IndexedTocNode[]) => {
    const present = included ? siblings.filter(e => included!.has(e)) : siblings;
    present.forEach((entry, i) => {
      const children = included ? entry.children.filter(e => included!.has(e)) : entry.children;
      const parent = children.length > 0, open = parent && (Boolean(query) || expanded.has(entry.key));
      rows.push({ entry, parent, open, position: i + 1, siblings: present.length });
      if (open) walk(children);
    });
  };
  walk(index.roots);
  return rows;
}

export function tocOffsets(rows: readonly TocRow[], heights: readonly number[]): number[] {
  const offsets = new Array<number>(rows.length + 1);
  offsets[0] = 0;
  let acc = 0;
  for (let i = 0; i < rows.length; i += 1) {
    acc += heights[Math.min(rows[i].entry.level, 3)];
    offsets[i + 1] = acc;
  }
  return offsets;
}

function lowerBound(a: readonly number[], value: number): number {
  let lo = 0, hi = a.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (a[mid] < value) lo = mid + 1; else hi = mid; }
  return lo;
}

export function tocWindow(offsets: readonly number[], top: number, height: number, extra = 10) {
  const count = offsets.length - 1;
  if (!count) return { start: 0, end: 0 };
  const first = Math.min(count - 1, Math.max(0, lowerBound(offsets, top) - 1));
  return { start: Math.max(0, first - extra), end: Math.min(count, Math.max(first + 1, lowerBound(offsets, top + height)) + extra) };
}
