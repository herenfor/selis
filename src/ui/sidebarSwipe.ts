import {
  VelocityTracker,
  buildSpringKeyframes,
  resolveSidebarFlickStep,
} from "../features/reader-chrome/momentumGesture";

/** Navigation drawer motion is local UI state; it never calls the reader's page executor. */
export const SIDEBAR_TABS = ["toc", "bookmarks", "notes"] as const;
export type SidebarNavigationMemory = { scrollTop: Partial<Record<typeof SIDEBAR_TABS[number], number>>; tocFilter?: string; tocExpanded?: ReadonlySet<string>; tocRowHeights?: readonly number[];
  /** Last active entry seen on the live TOC tab; null means it was open without a matching entry. */
  tocLastActiveKey?: string | null;
  /**
   * A landed progress-bar jump the TOC has not centered yet: fromHref is where the reader was
   * before it, toHref where it landed (filled in once the landing has rendered).
   */
  tocFollow?: { generation: number; fromHref?: string; toHref?: string } };
export function createSidebarNavigationMemory(): SidebarNavigationMemory { return { scrollTop: {} }; }

export interface SidebarMotionDriver {
  read(): number;
  stop(): void;
  write(position: number): void;
  animate(position: number, done: () => void, velocityPxPerMs?: number): void;
}

/** One owner, interrupt at the visible position, invalidate every old completion/drag. */
export class SidebarSwipeMotion {
  private generation = 0;
  private origin = 0;
  private originIndex = 0;
  private dragging = false;
  private settling = false;
  constructor(private driver: SidebarMotionDriver, private width: number, public index: number,
    private onSelect: (index: number) => void, private paneCount = 3) { driver.write(index * width); }

  begin(): number {
    this.origin = this.driver.read();
    this.driver.stop();
    this.driver.write(this.origin);
    this.originIndex = this.index;
    this.dragging = true;
    this.settling = false;
    return ++this.generation;
  }
  move(ticket: number, dx: number): void {
    if (!this.dragging || ticket !== this.generation) return;
    const raw = this.origin - dx, end = (this.paneCount - 1) * this.width;
    // Bounded rubber band: even an enormous outward drag reveals no imaginary fourth pane.
    const limit = this.width * 0.16;
    const resist = (distance: number) => limit * distance / (limit + distance);
    this.driver.write(raw < 0 ? -resist(-raw) : raw > end ? end + resist(raw - end) : raw);
  }
  end(ticket: number, dx: number, cancelled = false, velocityPxPerMs = 0): void {
    if (!this.dragging || ticket !== this.generation) return;
    let next = this.originIndex;
    // One gesture advances one tab; supports both distance threshold and fast flick velocity (P1-04).
    if (!cancelled) {
      const step = resolveSidebarFlickStep(dx, velocityPxPerMs, this.width);
      if (step !== 0) {
        next = Math.max(0, Math.min(this.paneCount - 1, this.originIndex + step));
      }
    }
    this.select(cancelled ? this.originIndex : next, true, true, cancelled ? 0 : velocityPxPerMs);
  }
  select(index: number, force = false, notify = true, releaseVelocityPxPerMs = 0): void {
    if (!force && index === this.index && !this.dragging) return;
    const position = this.driver.read();
    this.driver.stop();
    this.driver.write(position);
    const ticket = ++this.generation;
    this.dragging = false;
    this.settling = true;
    const changed = index !== this.index;
    this.index = index;
    if (changed && notify) this.onSelect(index);
    const done = () => {
      if (ticket !== this.generation) return;
      this.settling = false;
      this.driver.write(this.index * this.width);
    };
    if (releaseVelocityPxPerMs !== 0) {
      this.driver.animate(index * this.width, done, releaseVelocityPxPerMs);
    } else {
      this.driver.animate(index * this.width, done);
    }
  }
  /** A closed, retained pane resets immediately; no invisible animation leaks into reopening. */
  reset(index: number): void {
    this.index = index;
    this.resize(this.width);
  }
  resize(width: number): void {
    ++this.generation;
    this.dragging = this.settling = false;
    this.driver.stop();
    this.width = width;
    this.driver.write(this.index * width);
  }
  dispose(): void { ++this.generation; this.dragging = this.settling = false; this.driver.stop(); }
  get moving(): boolean { return this.dragging || this.settling; }
}

/** Compositor animation, not per-frame React rendering. read() samples the interrupted frame. */
export function installSidebarSwipe(
  viewport: HTMLElement,
  track: HTMLElement,
  index: number,
  onSelect: (index: number) => void,
  paneCount = 3,
  onRevealAdjacent?: (adjacentIndex: number) => void,
  onDragProgress?: (progress: number | null) => void,
): { motion: SidebarSwipeMotion; dispose(): void } {
  let animation: Animation | undefined;
  let draggingPill = false;
  const win = viewport.ownerDocument.defaultView!;
  const readPos = (): number => {
    const computed = win.getComputedStyle(track).transform;
    if (!computed || computed === "none") return 0;
    return -new win.DOMMatrixReadOnly(computed).m41;
  };
  const driver: SidebarMotionDriver = {
    read: readPos,
    stop: () => { animation?.cancel(); animation = undefined; },
    write: position => {
      track.style.transform = `translate3d(${-position}px, 0, 0)`;
      if (draggingPill && onDragProgress && width > 0) {
        onDragProgress(Math.max(0, Math.min(paneCount - 1, position / width)));
      }
    },
    animate: (position, done, velocityPxPerMs = 0) => {
      const fromPos = readPos();
      const fromX = -fromPos;
      const toX = -position;
      driver.write(position);
      if (win.matchMedia("(prefers-reduced-motion: reduce)").matches || typeof track.animate !== "function") {
        done();
        return;
      }
      // P1-04: 临界阻尼弹簧承接离手速度，48–120 帧高刷关键帧严格单调零过冲落定。
      const { keyframes, durationMs } = buildSpringKeyframes("x", fromX, toX, velocityPxPerMs);
      if (durationMs <= 0) {
        done();
        return;
      }
      const current = track.animate(keyframes, { duration: durationMs, easing: "linear" });
      animation = current;
      current.onfinish = () => { if (animation === current) { animation = undefined; done(); } };
    },
  };
  const motion = new SidebarSwipeMotion(driver, viewport.clientWidth, index, onSelect, paneCount);
  const velocityTracker = new VelocityTracker();
  let start: { x: number; y: number } | undefined;
  let ticket: number | undefined;
  let dx = 0;
  let revealedDir = 0;
  let suppressClick = false;
  const point = (touch: Touch) => ({ x: touch.clientX, y: touch.clientY });
  const reset = () => {
    if (draggingPill) {
      draggingPill = false;
      onDragProgress?.(null);
    }
    start = undefined; ticket = undefined; dx = 0; revealedDir = 0; velocityTracker.reset();
  };
  const onStart = (event: TouchEvent) => {
    if (ticket !== undefined) motion.end(ticket, dx, true);
    reset(); suppressClick = false;
    if (event.touches.length !== 1 || win.getSelection()?.toString() ||
        (event.target as Element).closest("input,textarea,select,[contenteditable='true'],[role='slider'],[data-sheet-drag='off']")) return;
    start = point(event.touches[0]);
    velocityTracker.addSample(start.x, event.timeStamp);
  };
  const onMove = (event: TouchEvent) => {
    if (!start) return;
    if (event.touches.length !== 1) { onCancel(); return; }
    const current = point(event.touches[0]);
    dx = current.x - start.x;
    const dy = current.y - start.y;
    velocityTracker.addSample(current.x, event.timeStamp);
    if (ticket === undefined) {
      if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx) * 1.2) { reset(); return; }
      if (Math.abs(dx) < 8 || Math.abs(dx) <= Math.abs(dy) * 1.2) return;
      ticket = motion.begin();
      draggingPill = true;
    }
    const dir = dx < 0 ? 1 : -1;
    if (dir !== revealedDir) {
      revealedDir = dir;
      const adjacent = motion.index + dir;
      if (adjacent >= 0 && adjacent < paneCount) onRevealAdjacent?.(adjacent);
    }
    event.preventDefault();
    suppressClick = true;
    motion.move(ticket, dx);
  };
  const onEnd = (event: TouchEvent) => {
    if (event.touches.length) { onCancel(); return; }
    if (ticket !== undefined) {
      if (start && event.changedTouches[0]) {
        const endX = event.changedTouches[0].clientX;
        dx = endX - start.x;
        velocityTracker.addSample(endX, event.timeStamp);
      }
      const releaseVelocity = velocityTracker.velocity(event.timeStamp);
      motion.move(ticket, dx);
      if (draggingPill) {
        draggingPill = false;
        onDragProgress?.(null);
      }
      motion.end(ticket, dx, false, releaseVelocity);
    }
    reset();
  };
  const onCancel = () => {
    if (draggingPill) {
      draggingPill = false;
      onDragProgress?.(null);
    }
    if (ticket !== undefined) motion.end(ticket, dx, true);
    reset();
  };
  const onClick = (event: Event) => {
    // A horizontal drag, including a boundary bounce, must not open a chapter/bookmark/note.
    if (suppressClick) { suppressClick = false; event.preventDefault(); event.stopImmediatePropagation(); }
  };
  viewport.addEventListener("touchstart", onStart, { passive: true });
  viewport.addEventListener("touchmove", onMove, { passive: false });
  viewport.addEventListener("touchend", onEnd);
  viewport.addEventListener("touchcancel", onCancel);
  viewport.addEventListener("click", onClick, true);
  // Touch cancellation is authoritative; Android pointercancel may precede valid touchmove.
  let width = viewport.clientWidth;
  const observer = new ResizeObserver(() => {
    if (viewport.clientWidth !== width) { width = viewport.clientWidth; reset(); motion.resize(width); }
  });
  observer.observe(viewport);
  return { motion, dispose: () => {
    observer.disconnect(); motion.dispose();
    viewport.removeEventListener("touchstart", onStart);
    viewport.removeEventListener("touchmove", onMove);
    viewport.removeEventListener("touchend", onEnd);
    viewport.removeEventListener("touchcancel", onCancel);
    viewport.removeEventListener("click", onClick, true);
  } };
}
