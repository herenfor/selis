import type { ReaderNoteForPaginator } from "../render/paginator";
import type { ChapterFillCoordinator, JoinAttachment, PaginatorSlot } from "./chapterFillCoordinator";
import { joinLaneClip } from "./chapterJoin";
import { animateValue, dragScrollLeft, releaseSlidePlan, releaseVelocity, type ValueAnimation } from "./pagedSlide";
import type { TurnDirection as Direction } from "./readerFramePresentation";

interface JoinHost {
  readonly active: PaginatorSlot | null;
  readonly container: HTMLElement | null;
  readonly seamActive: boolean;
  readonly fill: ChapterFillCoordinator;
  notes(index: number): ReaderNoteForPaginator[];
  releaseInput(slot: PaginatorSlot): void;
  claim(slot: PaginatorSlot): void;
  changed(): void;
  moving(active: boolean): void;
  nextInput(): number;
  request(index: number, direction: Direction): void;
  restore(): void;
  load(target: number, slot?: PaginatorSlot): Promise<void>;
  replay(direction: Direction): void;
}

interface Traversal {
  owner: PaginatorSlot;
  direction: Direction;
  homePage: number;
  targetIndex: number;
  drag: { ticket: number; samples: Array<{ t: number; x: number }> } | null;
  fallback: { from: number; to: number; page: number; position: number; animation?: ValueAnimation } | null;
  landed: boolean;
  watchdog?: ReturnType<typeof setTimeout>;
  pending: Direction | null;
}

/** One motion owner per spread. The same attachment list drives clipping, input
 * and motion, including when ownership passes to the other document mid-turn. */
export class JoinedSpreads {
  private attached: JoinAttachment[] = [];
  private traversal: Traversal | null = null;
  private wait: { controller: AbortController; direction: Direction; requested: boolean; repeat: boolean } | null = null;
  private replaying = false;

  constructor(private readonly host: JoinHost) {}

  get attachments(): readonly JoinAttachment[] { return this.attached; }
  get moving(): boolean { return !!this.traversal; }
  get waiting(): boolean { return !!this.wait; }
  get dragging(): boolean { return !!this.traversal?.drag; }
  get landed(): PaginatorSlot | null { return this.traversal?.landed ? this.traversal.owner : null; }

  setPointerHint(anchor: number, current: number): void {
    (this.traversal?.owner ?? this.host.active)?.paginator?.setPointerHint?.(anchor, current);
  }

  owns(slot: PaginatorSlot): boolean {
    return this.traversal?.owner === slot || this.attached.some(join => join.slot === slot);
  }

  live(slot: PaginatorSlot): boolean {
    const p = this.host.active?.paginator;
    return !this.traversal && !!slot.paginator && p?.pageMotionIdle !== false &&
      this.attached.some(join => join.slot === slot && p?.currentPage === join.joinPage);
  }

  private setLive(slot: PaginatorSlot, live: boolean): void {
    if (live) slot.iframe.dataset.joinLive = "true";
    else if (slot.iframe.dataset.joinLive) {
      delete slot.iframe.dataset.joinLive;
      this.host.releaseInput(slot);
      slot.paginator?.closeForNavigation();
      slot.paginator?.clearTextSelection();
    }
  }

  suspendInput(): void {
    for (const { slot } of this.attached) this.setLive(slot, false);
  }

  private release(slot: PaginatorSlot): void {
    const { iframe } = slot;
    this.setLive(slot, false);
    slot.paginator?.setRouteLinksToHost?.(false);
    delete iframe.dataset.joinCompanion;
    delete iframe.dataset.joinOwner;
    iframe.style.removeProperty("clip-path");
    iframe.style.removeProperty("transform");
    if (this.host.active !== slot && this.traversal?.owner !== slot) {
      iframe.style.setProperty("visibility", "hidden", "important");
      iframe.style.zIndex = "0";
    }
  }

  private apply(owner: PaginatorSlot, wanted: JoinAttachment[]): void {
    const previous = this.attached;
    if (!previous.length && !wanted.length) return;
    for (const { slot } of previous) if (!wanted.some(join => join.slot === slot)) this.release(slot);
    this.attached = wanted;
    for (const { slot, side, neighborPage } of wanted) {
      const { iframe, paginator: p } = slot;
      if (!p) continue;
      if (!previous.some(join => join.slot === slot)) {
        this.host.claim(slot);
        if (slot !== this.host.active && slot.spineIndex !== null) {
          p.setNotes(this.host.notes(slot.spineIndex));
          p.setRouteLinksToHost?.(true);
        }
      }
      if (p.currentPage !== neighborPage) p.setPage(neighborPage);
      const width = iframe.clientWidth;
      iframe.dataset.joinCompanion = "true";
      iframe.style.removeProperty("visibility");
      iframe.style.setProperty("clip-path", joinLaneClip(side === 1 ? 1 : 0, p.spreadLaneSplitX() ?? width / 2, width, p.pageProgression));
      this.setLive(slot, this.live(slot));
    }
    const main = this.host.container;
    if (main) {
      if (wanted.length) main.dataset.chapterJoin = "true";
      else delete main.dataset.chapterJoin;
    }
    owner.paginator?.setMotionCompanions?.(wanted.map(({ slot, joinPage, side }) => {
      const base = { element: slot.iframe, page: joinPage };
      const source = this.host.fill.motion !== "slide" && slot.paginator?.getCurlSource?.();
      if (!source) return base;
      const { viewer, offset, progression, sourceId, paintRevision, layoutKey, flushMutations } = source;
      return {
        ...base,
        leaf: {
          viewer,
          offset,
          progression,
          ...(sourceId !== undefined ? { sourceId } : {}),
          ...(paintRevision !== undefined ? { paintRevision } : {}),
          ...(layoutKey !== undefined ? { layoutKey } : {}),
          ...(flushMutations ? { flushMutations } : {}),
          lane: side === 1 ? 1 : 0,
        },
      };
    }));
    this.host.changed();
  }

  /** At rest keep only nearby halves. During a burst add before retargeting,
   * never remove or reset a running companion animation on a preload callback. */
  sync(): void {
    const owner = this.host.active;
    const p = owner?.paginator;
    if (!owner || !p || this.moving || !p.pageMotionIdle || this.host.seamActive) return;
    const wanted: JoinAttachment[] = [];
    for (const side of [1, -1] as const) {
      const join = this.host.fill.attachment(owner, side);
      if (join && Math.abs(p.currentPage - join.joinPage) <= 3) wanted.push(join);
    }
    this.apply(owner, wanted);
  }

  /** The final step onto a shared screen is foreground navigation, not idle
   * read-ahead. Keep showing the preceding spread until both leaves can move. */
  beforeStep(direction: Direction, preview = false): boolean {
    const owner = this.traversal?.owner ?? this.host.active;
    const p = owner?.paginator;
    if (!p || !owner || this.host.seamActive || !this.host.fill.enabled) return false;
    if (this.wait && this.wait.direction !== direction) {
      const undo = this.wait.requested;
      this.cancelWait();
      if (undo && !preview) {
        if (this.traversal && p.pageMotionIdle && !this.traversal.fallback?.animation?.active) this.end();
        return true;
      }
    }
    if (this.wait) {
      if (!preview) {
        this.wait.repeat = this.wait.requested;
        this.wait.requested = true;
      }
      return true;
    }
    if (this.attached.some(item => item.side === direction)) return false;
    const livePage = !p.pageMotionIdle && owner.state.status === "ready" ? owner.state.currentPage : p.currentPage;
    const remaining = direction === 1 ? p.pageCount - 1 - livePage : livePage;
    if (remaining > 5) return false;
    const join = this.host.fill.attachment(owner, direction);
    if (join) {
      this.apply(owner, [...this.attached, join]);
      return false;
    }
    if (remaining !== 1 || this.replaying) return false;
    const target = this.host.fill.candidate(owner, direction);
    if (target === null) return false;
    const controller = new AbortController();
    const preparation = this.host.fill.prepare(owner, target, controller.signal, slot => this.host.load(target, slot));
    if (!preparation) return false;
    const wait = { controller, direction, requested: !preview, repeat: false };
    this.wait = wait;
    const resume = () => {
      if (this.wait !== wait) return;
      this.wait = null;
      if ((this.traversal?.owner ?? this.host.active) !== owner) return;
      this.sync();
      // A load failure or an unsupported layout must not recursively request the same slot.
      this.replaying = true;
      try {
        if (wait.requested) this.host.replay(direction);
        if (wait.repeat) this.host.replay(direction);
      } finally { this.replaying = false; }
    };
    void preparation.then(resume, resume);
    return true;
  }

  cancelWait(): void {
    // A request for the far edge of a short chapter may still be loading
    // when its near-edge traversal lands. Transfer it to the promoted owner.
    if (this.traversal?.landed && this.wait?.requested) this.traversal.pending = this.wait.direction;
    this.wait?.controller.abort();
    this.wait = null;
  }

  drop(slot: PaginatorSlot): void {
    if (this.traversal && this.owns(slot)) this.end();
    const active = this.host.active;
    if (active && this.owns(slot)) this.apply(active, this.attached.filter(join => join.slot !== slot));
  }

  detach(): void {
    this.cancelWait();
    this.end();
    if (this.host.active) this.apply(this.host.active, []);
  }

  /** At a shared edge the next screen is page 1 (or penultimate), not
   * another chapter's page 0 sliding over a copy of the very same spread. */
  start(direction: Direction): boolean {
    const active = this.host.active;
    const p = active?.paginator;
    const join = this.attached.find(item => item.side === direction);
    const owner = join?.slot.paginator;
    if (this.moving || this.host.seamActive || !active || !p || !join || !owner || join.slot.spineIndex === null ||
        !p.pageMotionIdle || p.currentPage !== join.joinPage || owner.currentPage !== join.neighborPage) return false;
    owner.setMotionWindowForeground(true);
    const frame = owner.pageMotionAvailable || this.host.fill.motion !== "slide" ? null : owner.pagedSlideFrame(direction);
    if (!owner.pageMotionAvailable && !frame) {
      owner.setMotionWindowForeground(false);
      return false;
    }
    p.setMotionCompanions?.([]);
    this.traversal = {
      owner: join.slot, direction, homePage: join.neighborPage, targetIndex: join.slot.spineIndex,
      drag: null, fallback: frame && { ...frame, position: frame.from }, landed: false, pending: null,
    };
    this.host.moving(true);
    this.apply(join.slot, [{ slot: active, side: direction === 1 ? -1 : 1,
      joinPage: join.neighborPage, neighborPage: join.joinPage }]);
    join.slot.iframe.dataset.joinOwner = "true";
    join.slot.iframe.style.removeProperty("visibility");
    return true;
  }

  private releaseDrag(entry: Traversal, direction: Direction | 0): boolean {
    const drag = entry.drag;
    entry.drag = null;
    const p = entry.owner.paginator;
    if (!p || !drag) return false;
    const speed = releaseVelocity(drag.samples, performance.now());
    if (!entry.fallback) return p.motionRelease(drag.ticket, direction, speed);
    this.slide(entry, direction, speed);
    return true;
  }

  private slide(entry: Traversal, direction: Direction | 0, speed: number): void {
    const frame = entry.fallback!;
    const p = entry.owner.paginator!;
    frame.animation?.cancel();
    const forward = direction === entry.direction;
    const target = forward ? frame.to : frame.from;
    const plan = releaseSlidePlan(target - frame.position, Math.abs(frame.to - frame.from), speed);
    frame.animation = animateValue(frame.position, target, plan.durationMs, value => {
      frame.position = value;
      p.previewPagedScroll(value);
    }, () => {
      const page = forward ? frame.page : entry.homePage;
      p.setPage(page);
      this.settled(entry.owner, page);
    }, undefined, plan.ease);
  }

  turn(direction: Direction): boolean {
    const entry = this.traversal;
    const owner = entry?.owner.paginator;
    if (!entry || !owner) return false;
    if (entry.pending === -direction) { entry.pending = null; return true; }
    if (entry.landed) { entry.pending = direction; return true; }
    if (this.releaseDrag(entry, direction)) return true;
    if (this.beforeStep(direction)) return true;
    if (entry.fallback) {
      if (entry.fallback.animation?.active && direction === entry.direction) entry.pending = direction;
      else this.slide(entry, direction, 0);
      return true;
    }
    const outcome = owner.motionTurn(direction, this.host.nextInput(), true);
    if (this.traversal !== entry) return true;
    if (outcome === "unavailable") {
      const frame = this.host.fill.motion === "slide" ? owner.pagedSlideFrame(direction) : null;
      if (frame) {
        entry.fallback = { ...frame, position: frame.from };
        this.slide(entry, direction, 0);
      } else this.end();
    } else if (outcome === "reserved" || outcome === "chapter") entry.pending = direction;
    return true;
  }

  drag(direction: Direction, dx: number): boolean {
    const entry = this.traversal;
    const owner = entry?.owner.paginator;
    if (!entry || !owner) return false;
    if (entry.landed || (!entry.drag && this.beforeStep(direction, true))) return true;
    if (!entry.drag) {
      const ticket = entry.fallback ? 0 : owner.motionBeginDrag(direction);
      if (ticket === null) return false;
      entry.drag = { ticket, samples: [] };
    }
    if (entry.fallback) {
      const frame = entry.fallback;
      frame.animation?.cancel();
      frame.position = dragScrollLeft(frame, dx);
      owner.previewPagedScroll(frame.position);
    } else owner.motionDrag(entry.drag.ticket, dx);
    entry.drag.samples.push({ t: performance.now(), x: -dx });
    if (entry.drag.samples.length > 8) entry.drag.samples.shift();
    return true;
  }

  cancelDrag(): void {
    const entry = this.traversal;
    const drag = entry?.drag;
    if (entry) queueMicrotask(() => {
      if (this.traversal !== entry || entry.drag !== drag) return;
      if (drag) this.releaseDrag(entry, 0);
      else if (!entry.landed && !this.wait?.requested && entry.owner.paginator?.pageMotionIdle &&
          !entry.fallback?.animation?.active) {
        this.cancelWait();
        this.end();
      }
    });
  }

  settled(slot: PaginatorSlot, page: number): void {
    const entry = this.traversal;
    if (!entry || entry.owner !== slot || entry.landed) return;
    if (page === entry.homePage) {
      this.end();
      this.host.restore();
      return;
    }
    entry.landed = true;
    entry.watchdog = setTimeout(() => {
      if (this.traversal !== entry) return;
      this.end();
      this.host.restore();
    }, 1200);
    this.host.request(entry.targetIndex, entry.direction);
  }

  end(): Direction | null {
    const entry = this.traversal;
    if (!entry) return null;
    this.traversal = null;
    clearTimeout(entry.watchdog);
    entry.fallback?.animation?.cancel();
    this.apply(entry.owner, []);
    const owner = entry.owner.paginator;
    if (this.host.active !== entry.owner && owner) {
      owner.setMotionWindowForeground(false);
      if (entry.fallback || owner.currentPage !== entry.homePage) owner.setPage(entry.homePage);
    }
    this.release(entry.owner);
    this.host.moving(false);
    this.sync();
    return entry.pending;
  }
}
