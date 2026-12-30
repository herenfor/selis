import type { Book } from "../core/types";
import type { InteractionIdleGate } from "../features/reader-runtime/interactionIdleGate";
import { createChapterSeamFullBleedFlip, type ChapterSeamFlipSurface } from "../render/bookFlipFullBleed";
import { createChapterSeamFullBleedCover, type ChapterSeamCoverSurface } from "../render/coverFullBleed";
import type { ChapterSeamCurlSheet } from "../render/curlPageMotion";
import type { CurlPageSource } from "../render/readerViewportSnapshot";
import type { OverlayMotion } from "../render/settings";
import { ChapterSeam } from "./chapterSeam";
import type { LiveReaderFrameName, TurnDirection } from "./readerFramePresentation";
import type { ReaderFrameStage } from "./readerFrameStage";

interface ChapterTurnHost {
  readonly container: HTMLElement | null;
  readonly stage: ReaderFrameStage | null;
  readonly axis: TurnDirection;
  readonly progression?: "ltr" | "rtl";
  readonly touch?: boolean;
  readonly activeFrame?: LiveReaderFrameName;
  readonly activeIframe?: HTMLIFrameElement | null;
  readonly surfaceBackground?: string | null;
  readonly hasPhotoBackground?: boolean;
  readonly effectiveColumns?: 1 | 2;
  takeActiveCurlSheet?: () => ChapterSeamCurlSheet | null;
  getActiveCurlSource?: () => CurlPageSource | null;
  isRetainedOutgoing?(iframe: HTMLIFrameElement, spineIndex: number): boolean;
  onRetainedOutgoingChange?(iframe: HTMLIFrameElement | null): void;
  readonly gate: InteractionIdleGate;
  readonly holdKey: string;
  ribbons(moving: boolean): void;
}

interface ChapterEntry {
  direction: TurnDirection;
  spineIndex: number;
  book: Book;
  explicitEpoch: number;
  navigation: number | null;
  overlay?: OverlayMotion;
  outgoingIframe?: HTMLIFrameElement | null;
  outgoingSpineIndex?: number | null;
  curlSheet?: ChapterSeamCurlSheet | null;
  outgoingSource?: CurlPageSource | null;
}

interface ActiveOverlayReveal {
  readonly seam: ChapterSeam;
  readonly outgoing: HTMLIFrameElement;
  readonly incoming: HTMLIFrameElement;
}

interface PendingOverlayReveal {
  readonly direction: TurnDirection;
  readonly overlay: OverlayMotion;
  readonly outgoing: HTMLIFrameElement;
  readonly outgoingSpineIndex: number;
  readonly curlSheet: ChapterSeamCurlSheet | null;
  readonly outgoingSource?: CurlPageSource | null;
}

export function resetSwipeStyles(main: HTMLElement): void {
  main.classList.remove("reader-swipe-dragging");
  main.style.removeProperty("--reader-swipe-offset");
  main.style.removeProperty("--reader-swipe-opacity");
  delete main.dataset.swipeDirection;
  delete main.dataset.swipeReady;
  delete main.dataset.swipeFollow;
}

function resetExitStyles(main: HTMLElement): void {
  main.style.removeProperty("--reader-turn-exit-from");
  main.style.removeProperty("--reader-turn-exit-to");
  main.style.removeProperty("--reader-turn-exit-duration");
  delete main.dataset.turnExitFromSwipe;
}

/** Owns cold chapter phases, not page motion. An entry is consumed exactly once,
 * by the display-ready destination (or its nonempty successor). */
export class ChapterTurn {
  private entry: ChapterEntry | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private overlayReveal: ActiveOverlayReveal | null = null;
  private pendingOverlay: PendingOverlayReveal | null = null;
  private lastNotifiedOutgoing: HTMLIFrameElement | null = null;

  constructor(private readonly host: ChapterTurnHost) {}

  get busy(): boolean {
    return this.timer !== null || this.entry !== null || this.overlayReveal !== null || this.pendingOverlay !== null;
  }

  get retainingOutgoing(): boolean {
    return this.entry?.overlay !== undefined;
  }

  get retainedOutgoingIframe(): HTMLIFrameElement | null {
    if (this.overlayReveal) return this.overlayReveal.outgoing;
    if (this.pendingOverlay) return this.pendingOverlay.outgoing;
    if (this.entry?.overlay) return this.entry.outgoingIframe ?? null;
    return null;
  }

  get overlayActive(): boolean {
    return this.overlayReveal !== null || this.pendingOverlay !== null;
  }

  private syncRetainedOutgoing(notify = true): void {
    const next = this.retainedOutgoingIframe;
    if (next === this.lastNotifiedOutgoing) return;
    this.lastNotifiedOutgoing = next;
    if (notify) this.host.onRetainedOutgoingChange?.(next);
  }

  begin(entry: Omit<ChapterEntry, "navigation">, swipe: { offsetPx: number; velocityPxPerMs: number } | null,
    sharedEdge: boolean): void {
    const main = this.host.container;
    if (!main) {
      entry.curlSheet?.release();
      return;
    }
    if (this.busy) this.clear();
    this.entry = { ...entry, navigation: null };
    resetExitStyles(main);
    // The outgoing leaf is part of the incoming spread. Keep it in place
    // until the other document is ready; reveal the pair in one phase.
    if (sharedEdge) {
      this.entry.overlay = undefined;
      this.entry.curlSheet?.release();
      this.entry.curlSheet = null;
      if (swipe) resetSwipeStyles(main);
      this.syncRetainedOutgoing();
      return;
    }
    // Overlay turns (cover/flip/curl): retain the outgoing surface intact until the
    // incoming chapter is display-ready, including cold swipe commits, instead of
    // degrading to slide/fade exit into a blank screen.
    if (entry.overlay) {
      if (entry.overlay === "flip" || entry.overlay === "cover" || (entry.overlay === "curl" && entry.direction === -1)) {
        this.entry.outgoingSource = this.host.getActiveCurlSource?.();
      }
      if (swipe) resetSwipeStyles(main);
      this.syncRetainedOutgoing();
      return;
    }
    this.entry.curlSheet?.release();
    this.entry.curlSheet = null;
    if (swipe) {
      const sign = -entry.direction * this.host.axis;
      const start = swipe.offsetPx * sign > 0 ? swipe.offsetPx : 0;
      const end = sign * Math.max(Math.round((main.clientWidth || 390) * 0.16), 96, Math.abs(start) + 64);
      const speed = swipe.velocityPxPerMs * sign;
      const duration = speed > 0.05 ? Math.max(90, Math.min(180, Math.round(Math.abs(end - start) / (speed * 0.65)))) : 150;
      main.style.setProperty("--reader-turn-exit-from", `${start}px`);
      main.style.setProperty("--reader-turn-exit-to", `${end}px`);
      main.style.setProperty("--reader-turn-exit-duration", `${duration}ms`);
      main.dataset.turnExitFromSwipe = "true";
      resetSwipeStyles(main);
      this.phase("exit", entry.direction, 1500);
      return;
    }
    this.phase("exit", entry.direction, 1500);
  }

  bind(book: Book, spineIndex: number, explicitEpoch: number, navigation: number): void {
    const entry = this.entry;
    if (entry && entry.navigation === null && entry.book === book && entry.spineIndex === spineIndex &&
        entry.explicitEpoch === explicitEpoch) entry.navigation = navigation;
    else this.clear();
  }

  redirect(navigation: number, spineIndex: number): void {
    if (this.entry?.navigation === navigation) this.entry = { ...this.entry, spineIndex, navigation: null };
  }

  reveal(navigation: number, spineIndex: number | null): void {
    const entry = this.entry;
    if (!entry || entry.navigation !== navigation || entry.spineIndex !== spineIndex) return;
    this.entry = null;
    if (entry.overlay) {
      const outgoing = entry.outgoingIframe ?? null;
      const outgoingSpineIndex = entry.outgoingSpineIndex ?? null;
      if (!outgoing || outgoingSpineIndex === null) {
        entry.curlSheet?.release();
        this.syncRetainedOutgoing();
        return;
      }
      const pending: PendingOverlayReveal = {
        direction: entry.direction,
        overlay: entry.overlay,
        outgoing,
        outgoingSpineIndex,
        curlSheet: entry.curlSheet ?? null,
        outgoingSource: entry.outgoingSource,
      };
      if (this.host.activeFrame && this.host.stage && this.host.stage.activeFrame !== this.host.activeFrame) {
        this.pendingOverlay = pending;
        this.syncRetainedOutgoing();
        return;
      }
      this.startOverlayReveal(pending);
      return;
    }
    entry.curlSheet?.release();
    this.phase("enter", entry.direction, 280);
  }

  afterFrameReveal(): void {
    const pending = this.pendingOverlay;
    if (!pending) return;
    this.pendingOverlay = null;
    this.startOverlayReveal(pending);
  }

  interruptEntry(): void {
    if (this.host.stage?.currentPhase.kind === "enter" || this.overlayReveal || this.pendingOverlay) {
      this.clear();
    }
  }

  private startOverlayReveal(pending: PendingOverlayReveal): void {
    const main = this.host.container;
    const incoming = this.host.activeIframe ?? null;
    const { outgoing, outgoingSpineIndex, direction, overlay, curlSheet } = pending;
    if (
      !main ||
      !incoming ||
      outgoing === incoming ||
      !outgoing.isConnected ||
      !incoming.isConnected ||
      (this.host.isRetainedOutgoing && !this.host.isRetainedOutgoing(outgoing, outgoingSpineIndex))
    ) {
      curlSheet?.release();
      this.syncRetainedOutgoing();
      return;
    }
    const resolvedCurlSheet =
      curlSheet ??
      (overlay === "curl" && direction === -1
        ? (this.host.takeActiveCurlSheet?.() ?? null)
        : null);
    const width = incoming.clientWidth || main.clientWidth;
    const leaf = overlay === "cover" || direction === 1 ? outgoing : incoming;
    if (!(width > 0) || (!resolvedCurlSheet && typeof leaf.animate !== "function")) {
      resolvedCurlSheet?.release();
      this.syncRetainedOutgoing();
      return;
    }
    const progression = this.host.progression ?? (this.host.axis === -1 ? "rtl" : "ltr");
    let flipSurface: ChapterSeamFlipSurface | null = null;
    let coverSurface: ChapterSeamCoverSurface | null = null;
    if (overlay === "flip") {
      const incomingSource = this.host.getActiveCurlSource?.() ?? null;
      const earlierSource = direction === 1 ? (pending.outgoingSource ?? null) : incomingSource;
      const laterSource = direction === 1 ? incomingSource : (pending.outgoingSource ?? null);
      const isSpread = this.host.effectiveColumns === 2;
      if (earlierSource && (!isSpread || laterSource)) {
        flipSurface = createChapterSeamFullBleedFlip({
          iframe: incoming,
          mountAnchor: incoming,
          earlier: earlierSource,
          later: isSpread ? laterSource : undefined,
          progression,
          spread: isSpread,
          direction,
          hasPhotoBackground: this.host.hasPhotoBackground ?? false,
        });
      }
    } else if (overlay === "cover" && pending.outgoingSource) {
      coverSurface = createChapterSeamFullBleedCover({
        iframe: incoming,
        outgoing: pending.outgoingSource,
        progression,
        direction,
        hasPhotoBackground: this.host.hasPhotoBackground ?? false,
      });
    }
    let seam: ChapterSeam | null = null;
    try {
      seam = new ChapterSeam({
        direction,
        current: outgoing,
        neighbor: incoming,
        width,
        progression,
        touch: this.host.touch ?? false,
        motion: overlay,
        surfaceBackground: this.host.surfaceBackground ?? null,
        curlSheet: resolvedCurlSheet,
        flipSurface,
        coverSurface,
        laterSource: resolvedCurlSheet?.setLaterSource
          ? (direction === 1 ? this.host.getActiveCurlSource?.() : pending.outgoingSource) : null,
        onSettled: () => {
          if (this.overlayReveal?.seam === seam) this.clear();
        },
        onFault: () => {
          if (this.overlayReveal?.seam === seam) this.clear();
        },
      });
    } catch {
      resolvedCurlSheet?.release();
      flipSurface?.remove();
      coverSurface?.remove();
      this.syncRetainedOutgoing();
      return;
    }
    if (!seam.usesWebGLCurl && !seam.usesFullBleedFlip && !seam.usesFullBleedCover) {
      outgoing.style.setProperty("visibility", "visible", "important");
    }
    outgoing.style.setProperty("pointer-events", "none");
    main.dataset.chapterSeam = direction === 1 ? "next" : "prev";
    this.host.gate.beginHold(this.host.holdKey);
    this.host.ribbons(true);
    this.overlayReveal = { seam, outgoing, incoming };
    this.syncRetainedOutgoing();
    if (seam.turn(1, direction) !== "moving") {
      this.clear();
    }
  }

  private phase(kind: "exit" | "enter", direction: TurnDirection, duration: number): void {
    if (this.timer !== null) clearTimeout(this.timer);
    if (kind === "enter" && this.host.container) resetExitStyles(this.host.container);
    this.host.stage?.setTurnPhase({ kind, direction: direction === this.host.axis ? 1 : -1 });
    this.host.gate.beginHold(this.host.holdKey);
    this.host.ribbons(true);
    this.timer = setTimeout(() => this.clear(), duration);
  }

  clear(dispose = false): void {
    this.entry?.curlSheet?.release();
    this.entry = null;
    this.pendingOverlay?.curlSheet?.release();
    this.pendingOverlay = null;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const overlay = this.overlayReveal;
    this.overlayReveal = null;
    if (overlay) {
      overlay.seam.dispose();
      overlay.outgoing.style.removeProperty("pointer-events");
      if (overlay.outgoing !== this.host.activeIframe) {
        overlay.outgoing.style.setProperty("visibility", "hidden", "important");
        overlay.outgoing.style.zIndex = "0";
      }
      if (overlay.incoming === this.host.activeIframe) {
        overlay.incoming.style.removeProperty("visibility");
        overlay.incoming.style.zIndex = "1";
      }
      if (this.host.container) delete this.host.container.dataset.chapterSeam;
    }
    if (this.host.container) resetExitStyles(this.host.container);
    this.host.stage?.setTurnPhase({ kind: "idle" });
    this.host.gate.endHold(this.host.holdKey, { cooldown: !dispose });
    if (!dispose) this.host.ribbons(false);
    this.syncRetainedOutgoing(!dispose);
  }
}
