import { collectVisibleTextNodes } from "../textAnchor";
import type { TextProjectionSession } from "../textProjection/session";
import type { VerticalWritingMode } from "../basicVertical";

interface Atom {
  start: number;
  end: number;
  inkStart: number;
  inkEnd: number;
  node?: Text;
  element?: HTMLElement;
}
interface Group {
  start: number;
  end: number;
  inkStart: number;
  inkEnd: number;
  anchor: Atom;
}
interface Gap { element: HTMLElement; anchor: Range; target: number; size: number }

export interface VerticalLeafMetrics {
  /** Logical content width of a single leaf (columnWidth in 1-col or 2-col spread). */
  readonly width: number;
  /** Logical distance from leaf k start to leaf k+1 start (columnStep). */
  readonly step: number;
}

const EPSILON = 0.01;
const SEAM_TOLERANCE = 0.5;

/** Reader-owned page seams for single-page and two-page spread (見開き) vertical
 * flow. No text edits, no chapter clone, no persisted pixel offsets. The caller
 * disposes seams before changing any layout inputs. */
export class VerticalPageGaps {
  private readonly elements: HTMLElement[] = [];
  private readonly splits: Array<{ left: Text; right: Text; restoreProjection?: () => void }> = [];

  dispose(): void {
    for (const element of this.elements) element.remove();
    // A Text node can have several cuts; undo precisely in reverse order.
    for (const { left, right, restoreProjection } of this.splits.reverse()) {
      if (left.parentNode && right.parentNode === left.parentNode && left.nextSibling === right) {
        left.data += right.data;
        right.remove();
      }
      restoreProjection?.();
    }
    this.elements.length = this.splits.length = 0;
  }

  apply(
    viewer: HTMLElement,
    mode: VerticalWritingMode,
    screenWidth: number,
    left: number,
    right: number,
    projection?: TextProjectionSession | null,
    leaf?: VerticalLeafMetrics,
  ): { kind: "ready"; pages: number; seams: number } | { kind: "unsupported"; reason: string } {
    this.dispose();
    const doc = viewer.ownerDocument, win = doc.defaultView!;
    const root = viewer.getBoundingClientRect();
    const rtl = mode === "vertical-rl";
    // Read on normal geometry and zero scroll, before the compositor expands it.
    const origin = rtl ? root.right - right : root.left + left;
    const interval = (r: DOMRect) => rtl
      ? { start: origin - r.right, end: origin - r.left }
      : { start: r.left - origin, end: r.right - origin };
    const leafWidth = leaf ? leaf.width : screenWidth - left - right;
    const leafStep = leaf ? leaf.step : screenWidth;
    if (!Number.isFinite(leafWidth) || leafWidth <= 0 || !Number.isFinite(leafStep) || leafStep < leafWidth - EPSILON) {
      return { kind: "unsupported", reason: "invalid-leaf-metrics" };
    }

    const atoms: Atom[] = [], atomic = new Set<HTMLElement>();
    const ownerCache = new Map<Element, HTMLElement | null>();
    const columnWidths = new WeakMap<Element, number>();
    const columnWidthOf = (element: Element | null): number => {
      if (!element) return Infinity;
      let width = columnWidths.get(element);
      if (width !== undefined) return width;
      const cs = win.getComputedStyle(element);
      const em = parseFloat(cs.fontSize);
      const line = parseFloat(cs.lineHeight);
      width = Number.isFinite(em) && em > 0
        ? Math.min(em, Number.isFinite(line) && line > 0 ? line : em)
        : Infinity;
      columnWidths.set(element, width);
      return width;
    };
    const atomicOwner = (element: Element | null): HTMLElement | null => {
      if (!element || element === viewer) return null;
      if (ownerCache.has(element)) return ownerCache.get(element)!;
      const cs = win.getComputedStyle(element);
      const parent = atomicOwner(element.parentElement);
      const own = /^(ruby|svg|img|video|canvas|object|embed)$/i.test(element.tagName) ||
        cs.textCombineUpright !== "none" && Boolean(cs.textCombineUpright) ||
        cs.writingMode !== mode;
      const result = parent ?? (own ? element as HTMLElement : null);
      ownerCache.set(element, result);
      return result;
    };
    for (const node of collectVisibleTextNodes(doc, viewer)) {
      const owner = atomicOwner(node.parentElement);
      if (owner) { atomic.add(owner); continue; }
      const colLimit = columnWidthOf(node.parentElement);
      const range = doc.createRange(); range.selectNodeContents(node);
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width <= 0 || rect.height <= 0) continue;
        const raw = interval(rect);
        const inkStart = Math.max(0, raw.start);
        const inkEnd = raw.end;
        if (inkEnd <= inkStart) continue;
        // Clamp clustering bounds around the column centre so tight line-height
        // glyph ink overhang never glues adjacent columns into a wide-group,
        // while keeping full raw inkStart/inkEnd for zero-cut margin placement.
        const rawSpan = inkEnd - inkStart;
        const clampedHalf = Math.min(rawSpan, colLimit) / 2;
        const centre = (inkStart + inkEnd) / 2;
        atoms.push({
          start: Math.max(0, centre - clampedHalf),
          end: centre + clampedHalf,
          inkStart,
          inkEnd,
          node,
        });
      }
    }
    for (const element of viewer.querySelectorAll<HTMLElement>("img,svg,video,canvas,object,embed")) {
      atomic.add(atomicOwner(element) ?? element);
    }
    for (const element of atomic) {
      const cs = win.getComputedStyle(element);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      const range = doc.createRange(); range.selectNode(element);
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width <= 0 || rect.height <= 0) continue;
        const raw = interval(rect);
        const inkStart = Math.max(0, raw.start);
        const inkEnd = raw.end;
        if (inkEnd <= inkStart) continue;
        atoms.push({ start: inkStart, end: inkEnd, inkStart, inkEnd, element });
      }
    }
    if (atoms.length === 0) return { kind: "ready", pages: 1, seams: 0 };

    atoms.sort((a, b) => a.start - b.start || a.inkStart - b.inkStart || a.end - b.end);
    const groups: Group[] = [];
    for (const atom of atoms) {
      const last = groups.at(-1);
      if (last && atom.start < last.end - EPSILON) {
        last.end = Math.max(last.end, atom.end);
        last.inkEnd = Math.max(last.inkEnd, atom.inkEnd);
        if (atom.inkStart < last.inkStart) {
          last.inkStart = atom.inkStart;
          last.anchor = atom;
        }
      } else {
        groups.push({
          start: atom.start,
          end: atom.end,
          inkStart: atom.inkStart,
          inkEnd: atom.inkEnd,
          anchor: atom,
        });
      }
    }
    if (groups.some(g => g.inkEnd - g.inkStart > leafWidth + EPSILON)) {
      return { kind: "unsupported", reason: "wide-group" };
    }

    const gaps: Gap[] = [];
    const textBoundaries = new Map<Text, number[]>();
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    const planned: Array<{ atom: Atom; offset?: number; anchor: Range; size: number; target: number; inline: boolean }> = [];

    const planSeam = (atom: Atom, target: number, delta: number): string | null => {
      const anchor = doc.createRange();
      let offset: number | undefined;
      if (atom.node) {
        const node = atom.node;
        // Find the first character of this column with logarithmic range reads.
        let boundaries = textBoundaries.get(node);
        if (!boundaries) {
          boundaries = [0];
          for (const { index, segment } of segmenter.segment(node.data)) boundaries.push(index + segment.length);
          textBoundaries.set(node, boundaries);
        }
        let lo = 0, hi = boundaries.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          anchor.setStart(node, boundaries[mid]); anchor.setEnd(node, boundaries[mid + 1]);
          const rect = anchor.getBoundingClientRect();
          if (interval(rect).start < atom.inkStart - SEAM_TOLERANCE) lo = mid + 1; else hi = mid;
        }
        if (lo >= boundaries.length - 1) return "column-anchor";
        anchor.setStart(node, boundaries[lo]); anchor.setEnd(node, boundaries[lo + 1]);
        // Inserting after the first character removes the line-end ambiguity.
        const rawAfterFirst = boundaries[lo + 1];
        offset = projection?.splitBoundary(node, rawAfterFirst) ?? rawAfterFirst;
        const probe = doc.createRange();
        probe.setStart(node, Math.max(boundaries[lo], offset - 1)); probe.setEnd(node, offset);
        if (Math.abs(interval(probe.getBoundingClientRect()).start - atom.inkStart) > SEAM_TOLERANCE) {
          // If a projected multi-char term crossed the column break, try splitting
          // cleanly at the start of the column instead of abandoning the chapter.
          const fallback = projection?.splitBoundary(node, boundaries[lo]) ?? boundaries[lo];
          if (fallback >= boundaries[lo] && fallback <= node.data.length) {
            offset = fallback;
          } else {
            return "projected-fragment-crosses-column";
          }
        }
      } else {
        anchor.selectNode(atom.element!);
      }
      const cs = win.getComputedStyle(atom.node?.parentElement ?? atom.element!);
      const inline = Boolean(atom.node) ||
        !/^(img|svg|video|canvas|object|embed)$/i.test(atom.element!.tagName) && /^(inline|ruby)/.test(cs.display);
      const advance = inline ? parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2 : 0;
      planned.push({ atom, offset, anchor, target, inline, size: Math.max(0, delta) + advance });
      return null;
    };

    let shift = 0;
    let currentLeaf = 0;
    // Plan every insertion and its exact DOM position before any layout writes.
    for (const group of groups) {
      const posStart = group.inkStart + shift;
      const posEnd = group.inkEnd + shift;
      const leafIndex = Math.max(currentLeaf, Math.floor((posStart + EPSILON) / leafStep));
      const leafStart = leafIndex * leafStep;
      const leafEnd = leafStart + leafWidth;
      if (posStart >= leafStart - SEAM_TOLERANCE && posEnd <= leafEnd + EPSILON) {
        // Keep exact alignment for a group starting right on a new leaf boundary,
        // while preserving authored wide gaps that land comfortably inside the leaf.
        if (leafIndex > currentLeaf && posStart - leafStart <= SEAM_TOLERANCE) {
          const err = planSeam(group.anchor, leafStart, Math.max(0, leafStart - posStart));
          if (err) return { kind: "unsupported", reason: err };
        }
        currentLeaf = leafIndex;
        continue;
      }
      const nextLeaf = posStart < leafStart - SEAM_TOLERANCE ? leafIndex : leafIndex + 1;
      const target = nextLeaf * leafStep;
      const delta = Math.max(0, target - posStart);
      const err = planSeam(group.anchor, target, delta);
      if (err) return { kind: "unsupported", reason: err };
      shift += delta;
      currentLeaf = nextLeaf;
    }

    // Reverse order keeps all planned raw offsets valid even inside one Text.
    const inlineAlign = rtl ? "bottom" : "top";
    for (const plan of planned.reverse()) {
      const gap = doc.createElement(plan.inline ? "span" : "div");
      gap.setAttribute("data-reader-page-gap", "");
      gap.setAttribute("aria-hidden", "true");
      gap.style.cssText = "inline-size:0!important;min-inline-size:0!important;min-block-size:0!important;max-block-size:none!important;margin:0!important;padding:0!important;border:0!important;overflow:hidden!important;pointer-events:none!important;";
      const size = plan.size;
      gap.style.setProperty("display", plan.inline ? "inline-block" : "block", "important");
      if (plan.inline) gap.style.setProperty("vertical-align", inlineAlign, "important");
      if (plan.atom.node) {
        const node = plan.atom.node, offset = plan.offset!;
        if (offset > 0 && offset < node.data.length) {
          const tail = node.splitText(offset);
          const restoreProjection = projection?.trackSplit(node, tail, offset);
          this.splits.push({ left: node, right: tail, restoreProjection });
          tail.parentNode!.insertBefore(gap, tail);
        } else {
          node.parentNode!.insertBefore(gap, offset === 0 ? node : node.nextSibling);
        }
      } else {
        const element = plan.atom.element!;
        // Treat ruby/tate-chu-yoko as the first indivisible item of a column.
        // Placing its seam after that item avoids claiming the preceding line.
        element.parentNode!.insertBefore(gap, plan.inline ? element.nextSibling : element);
      }
      gap.style.setProperty("block-size", `${size}px`, "important");
      this.elements.push(gap);
      gaps.push({ element: gap, anchor: plan.anchor, target: plan.target, size });
    }
    // One measured correction, batched: earlier corrections move later seams.
    gaps.reverse();
    const actual = gaps.map(g => interval(g.anchor.getBoundingClientRect()).start);
    let correction = 0;
    for (let i = 0; i < gaps.length; i++) {
      const g = gaps[i], delta = g.target - actual[i] - correction;
      const nextSize = Math.max(0, g.size + delta);
      g.element.style.setProperty("block-size", `${nextSize}px`, "important");
      correction += nextSize - g.size;
    }
    return { kind: "ready", pages: currentLeaf + 1, seams: gaps.length };
  }
}
