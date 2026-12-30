import { pageAxisSign } from "../render/pagedDirection";
import type { ChapterFillCoordinator, PaginatorSlot } from "./chapterFillCoordinator";
import type { SeamMotion } from "./chapterSeam";
import { LIVE_READER_FRAME_NAMES, type TurnDirection } from "./readerFramePresentation";

interface TrackHost {
  readonly fill: ChapterFillCoordinator;
  readonly container: HTMLElement | null;
  eligible(index: number): boolean;
}

function position(slot: PaginatorSlot, direction: TurnDirection): void {
  const p = slot.paginator;
  if (!p) return;
  const edge = direction === 1 ? 0 : Math.max(0, p.pageCount - 1);
  if (p.currentPage !== edge) p.setPage(edge);
}

function hide(slot: PaginatorSlot): void {
  slot.iframe.style.setProperty("visibility", "hidden", "important");
  slot.iframe.style.zIndex = "0";
}

/** Whole-screen cache track for ChapterSeam. A frame can be parked offscreen,
 * borrowed for a seam, or handed back to the stage/joins, never two at once. */
export class ChapterTrack {
  private parked: PaginatorSlot | null = null;

  constructor(private readonly host: TrackHost) {}

  beside(reference: PaginatorSlot, direction: TurnDirection): PaginatorSlot | null {
    const { fill } = this.host;
    const slot = fill.beside(reference, direction);
    if (!slot || slot.spineIndex === null || !this.host.eligible(slot.spineIndex) || !fill.matches(slot)) return null;
    // A shifted opening shares an edge. Never slide a copy of that same screen
    // over the joined pair, even when its motion driver is unavailable.
    const later = direction === 1 ? slot : reference;
    return later.paginator?.readerLeadingColumns === 1 ? null : slot;
  }

  /** Extend only through one-screen chapters. Also used by cross-layer tracks. */
  chain(current: PaginatorSlot, direction: TurnDirection, limit: number): PaginatorSlot[] {
    const slots: PaginatorSlot[] = [];
    let from = current;
    while (slots.length < limit && from.paginator?.pageCount === 1) {
      const next = this.beside(from, direction);
      if (!next) break;
      slots.push(next);
      from = next;
    }
    return slots;
  }

  prepare(current: PaginatorSlot, first: PaginatorSlot, direction: TurnDirection, motion: SeamMotion) {
    // No prewarm transform may survive capture or promotion, including when
    // a direction reversal borrows a different frame than the parked one.
    this.unpark(first);
    const ahead = [first];
    const behind: PaginatorSlot[] = [];
    if (motion === "slide") {
      ahead.push(...this.chain(first, direction, LIVE_READER_FRAME_NAMES.length - 2));
      behind.push(...this.chain(current, direction === 1 ? -1 : 1, 1));
    }
    const before = direction === 1 ? behind : ahead;
    const after = direction === 1 ? ahead : behind;
    for (const slot of before) position(slot, -1);
    for (const slot of after) position(slot, 1);
    return { slots: [...before.reverse(), current, ...after], origin: before.length };
  }

  park(current: PaginatorSlot, direction: TurnDirection): void {
    const slot = this.beside(current, direction);
    if (this.parked !== slot) this.unpark();
    if (!slot || !current.paginator) return;
    position(slot, direction);
    const offset = pageAxisSign(current.paginator.pageProgression) * direction * current.iframe.clientWidth;
    const { iframe } = slot;
    iframe.dataset.seamPrewarm = "true";
    iframe.tabIndex = -1;
    iframe.style.setProperty("transform", `translate3d(${offset}px, 0, 0)`);
    iframe.style.setProperty("visibility", "visible", "important");
    iframe.style.zIndex = "0";
    iframe.style.pointerEvents = "none";
    if (this.host.container) this.host.container.dataset.seamPrewarm = "true";
    this.parked = slot;
  }

  claim(slot: PaginatorSlot): void {
    if (this.parked === slot) this.unpark(slot);
  }

  discard(slot: PaginatorSlot): void {
    if (this.parked === slot) this.unpark();
  }

  unpark(keepVisible?: PaginatorSlot | null): void {
    const slot = this.parked;
    if (!slot) return;
    this.parked = null;
    if (this.host.container) delete this.host.container.dataset.seamPrewarm;
    const { iframe } = slot;
    delete iframe.dataset.seamPrewarm;
    iframe.removeAttribute("tabindex");
    iframe.style.removeProperty("pointer-events");
    iframe.style.removeProperty("transform");
    if (slot !== keepVisible) hide(slot);
  }

  reveal(slots: readonly PaginatorSlot[], current: PaginatorSlot, direction: TurnDirection): void {
    for (const slot of slots) {
      this.claim(slot);
      slot.iframe.dataset.seamMember = "true";
      if (slot === current) continue;
      slot.iframe.style.removeProperty("visibility");
      slot.iframe.style.zIndex = "1";
      slot.iframe.style.pointerEvents = "none";
    }
    if (this.host.container) this.host.container.dataset.chapterSeam = direction === 1 ? "next" : "prev";
  }

  release(slots: readonly PaginatorSlot[], active: PaginatorSlot | null): void {
    if (this.host.container) delete this.host.container.dataset.chapterSeam;
    for (const slot of slots) {
      delete slot.iframe.dataset.seamMember;
      slot.iframe.style.removeProperty("pointer-events");
      if (slot !== active) hide(slot);
    }
  }
}
