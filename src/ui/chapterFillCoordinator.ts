import { nextLinearIndex, spineItemPath } from "../core/book";
import type { Book } from "../core/types";
import { ChapterFillIndex, chapterFillEntries } from "../render/chapterFill";
import type { ChapterPaginator, ChapterState, RestoreReportTicket } from "../render/paginator";
import type { TurnMotionMode } from "../render/paginator/nativeSnapAndMotion";
import { sameRenderingSettings } from "../render/readerTheme";
import type { ReaderSettings } from "../render/settings";
import { canJoinChapters, chapterFillLayoutKey, joinCapable, type JoinLeaves } from "./chapterJoin";
import type { ReaderFrameName, TurnDirection } from "./readerFramePresentation";

export interface PaginatorSlot {
  frame: ReaderFrameName;
  iframe: HTMLIFrameElement;
  paginator: ChapterPaginator | null;
  path: string | null;
  spineIndex: number | null;
  state: ChapterState;
  ready: boolean;
  generation: number;
  renderSettings: ReaderSettings;
  restoreTicket: RestoreReportTicket | null;
  fillAsked?: 0 | 1;
  loading?: Promise<void>;
}

export interface JoinAttachment {
  slot: PaginatorSlot;
  side: TurnDirection;
  joinPage: number;
  neighborPage: number;
}

interface FillHost {
  readonly book: Book;
  readonly settings: ReaderSettings;
  readonly projection: string | null;
  readonly active: PaginatorSlot | null;
  readonly spares: readonly PaginatorSlot[];
  readonly motion: TurnMotionMode;
  readonly kind?: (index: number) => "ordinary" | "isolated" | undefined;
  readonly resolveKind?: (index: number, signal: AbortSignal) => Promise<"ordinary" | "isolated">;
  neighbor(index: number, direction: TurnDirection): number;
  onLeaves(index: number, leaves: number): void;
}

/** The geometry we can paint now, not necessarily a stable measurement for future chapters. */
function visibleLeaves(slot: PaginatorSlot): JoinLeaves | null {
  const p = slot.paginator;
  if (!p || !slot.ready || !p.isDisplayReady || slot.state.status !== "ready" || slot.state.empty ||
      !p.chapterFillRequested || p.flowsVertically) return null;
  const leaves = p.displayLeafLayout ?? p.contentLeafLayout;
  return leaves && { leading: leaves.leadingBlankColumns, contentLeafCount: leaves.contentLeafCount,
    joinable: leaves.joinable, pageCount: p.pageCount };
}

function retains(p: ChapterPaginator, wanted: 0 | 1): boolean {
  return (p.readerLeadingColumns ?? 0) === wanted && (wanted === 0 || p.chapterFillRequested === true);
}

/** One exact prefix per book/layout. A frozen, already displayed pair always uses
 * its actual geometry, never a newly calculated placement for a future load. */
export class ChapterFillCoordinator {
  private layout?: { width: number; height: number; settings: ReaderSettings;
    projection: string | null; index: ChapterFillIndex };
  readonly tried = new Set<number>();

  constructor(private readonly host: FillHost) {}

  get motion(): TurnMotionMode { return this.host.motion; }

  get enabled(): boolean {
    const { settings, motion, book } = this.host;
    return (motion === "slide" || motion === "curl") && settings.preloadNextChapter === true &&
      settings.seamlessChapterTurn === true && settings.readingMode !== "scroll" &&
      settings.columnsPerView === 2 && !book.fixedLayout;
  }

  index(): ChapterFillIndex | null {
    const iframe = this.host.active?.iframe;
    if (!this.enabled || !iframe) return null;
    const { clientWidth: width, clientHeight: height } = iframe;
    if (!(width > 0 && height > 0)) return null;
    const { book, settings, projection } = this.host;
    const last = this.layout;
    if (last?.settings === settings && last.projection === projection &&
        last.width === width && last.height === height) return last.index;
    const { theme: _theme, ...layout } = settings;
    const key = chapterFillLayoutKey(width, height, layout, projection);
    const reuse = last?.index.layoutKey === key;
    if (!reuse) this.tried.clear();
    const index = reuse ? last.index : new ChapterFillIndex(key, chapterFillEntries(book));
    this.layout = { settings, projection, width, height, index };
    return index;
  }

  record(index: ChapterFillIndex, slot: PaginatorSlot | null): boolean {
    const p = slot?.paginator;
    if (!slot || !p || slot.spineIndex === null || !slot.ready || !p.isDisplayReady || !p.chapterFillRequested ||
        index.has(slot.spineIndex) || !slot.path || p.getCurrentPath() !== slot.path ||
        !sameRenderingSettings(slot.renderSettings, this.host.settings)) return false;
    const kind = this.host.kind ? this.host.kind(slot.spineIndex) : "ordinary";
    const leaves = kind === undefined ? null : p.contentLeafLayout;
    if (!leaves) return false;
    this.host.onLeaves(slot.spineIndex, leaves.contentLeafCount);
    return index.record(index.layoutKey, slot.spineIndex, {
      contentLeafCount: leaves.contentLeafCount, joinable: leaves.joinable && kind === "ordinary",
    });
  }

  harvest(index: ChapterFillIndex): boolean {
    const { active, spares, kind, book } = this.host;
    let changed = this.record(index, active);
    for (const slot of spares) if (this.record(index, slot)) changed = true;
    // An isolated image group resets the prefix even when not in the live window.
    if (kind) {
      for (let i = 0; i < book.spine.length; i++) {
        if (book.spine[i].linear && !index.has(i) && kind(i) === "isolated") {
          if (index.record(index.layoutKey, i, { contentLeafCount: 0, joinable: false })) changed = true;
        }
      }
    }
    return changed;
  }

  optionFor(chapter: number): { leadingBlankColumns: 0 | 1 } | undefined {
    const index = this.index();
    if (!index) return undefined;
    this.harvest(index);
    return { leadingBlankColumns: index.placement(chapter).leadingBlankColumns };
  }

  matches(slot: PaginatorSlot): boolean {
    return slot.paginator !== null && slot.spineIndex !== null &&
      retains(slot.paginator, this.optionFor(slot.spineIndex)?.leadingBlankColumns ?? 0);
  }

  stale(slot: PaginatorSlot, preservePromotable = false): boolean {
    const p = slot.paginator;
    if (!p || !slot.ready || slot.spineIndex === null) return false;
    const option = this.optionFor(slot.spineIndex);
    const wanted = option?.leadingBlankColumns ?? 0;
    // Don't repeatedly request a shift that the chapter cannot retain.
    if (!retains(p, wanted)) return slot.fillAsked !== wanted;
    return !!option && !p.chapterFillRequested && !preservePromotable;
  }

  /** Project a real edge request onto the existing cache. The first layout
   * measures an unknown target; only a changed placement needs a second load.
   * Resolve the immediate predecessor too: an isolated group establishes a new
   * prefix even if earlier chapters in the book haven't been measured. */
  prepare(owner: PaginatorSlot, target: number, signal: AbortSignal,
    load: (existing?: PaginatorSlot) => Promise<void>): Promise<void> | null {
    const { book, kind, resolveKind } = this.host;
    const find = () => this.host.spares.find(slot => slot.spineIndex === target);
    const existing = find();
    const first = Math.min(owner.spineIndex!, target);
    const previous = nextLinearIndex(book, first, -1);
    const unknown = kind && resolveKind ? [previous, first, Math.max(owner.spineIndex!, target)]
      .filter(index => index >= 0 && kind(index) === undefined) : [];
    if (!unknown.length && existing?.ready && !this.stale(existing)) return null;
    return (async () => {
      if (unknown.length && resolveKind) await Promise.all(unknown.map(i => resolveKind(i, signal)));
      if (signal.aborted || (kind && (kind(target) !== "ordinary" || kind(owner.spineIndex!) !== "ordinary"))) return;
      for (let pass = 0; pass < 2 && !signal.aborted; pass++) {
        const slot = find();
        if (slot?.ready && !this.stale(slot)) return;
        await load(slot);
        if (!find()?.ready) return;
      }
    })();
  }

  /** A live neighbour must match the displayed document, geometry and progression
   * for both a whole-screen track and a clipped companion. */
  beside(owner: PaginatorSlot, side: TurnDirection): PaginatorSlot | null {
    const { book, settings, spares } = this.host;
    if (!owner.paginator || owner.spineIndex === null) return null;
    const target = nextLinearIndex(book, owner.spineIndex, side);
    if (target < 0 || this.host.neighbor(owner.spineIndex, side) !== target) return null;
    const slot = spares.find(item => item.spineIndex === target && item.path === spineItemPath(book, target));
    if (!slot?.paginator || !slot.ready || !slot.paginator.isDisplayReady || slot.state.status !== "ready" ||
        slot.state.empty || !sameRenderingSettings(slot.renderSettings, settings) ||
        !sameRenderingSettings(owner.renderSettings, settings) || !(owner.iframe.clientWidth > 0) ||
        slot.iframe.clientWidth !== owner.iframe.clientWidth || slot.iframe.clientHeight !== owner.iframe.clientHeight ||
        slot.paginator.pageProgression !== owner.paginator.pageProgression) return null;
    return slot;
  }

  /** Is this an ordinary, potentially shared edge? Never borrow an ImageSpread layer. */
  candidate(owner: PaginatorSlot, side: TurnDirection): number | null {
    if (!this.enabled || owner.spineIndex === null) return null;
    const mine = visibleLeaves(owner);
    if (!mine || !joinCapable(mine) || (side === 1 ? (mine.leading + mine.contentLeafCount) % 2 !== 1 : mine.leading !== 1)) return null;
    const { book, kind } = this.host;
    const target = nextLinearIndex(book, owner.spineIndex, side);
    if (target < 0 || this.host.neighbor(owner.spineIndex, side) !== target ||
        kind?.(owner.spineIndex) === "isolated" || kind?.(target) === "isolated") return null;
    return target;
  }

  attachment(owner: PaginatorSlot, side: TurnDirection): JoinAttachment | null {
    const target = this.candidate(owner, side);
    if (target === null) return null;
    const { kind } = this.host;
    if (kind && (kind(target) !== "ordinary" || kind(owner.spineIndex!) !== "ordinary")) return null;
    const slot = this.beside(owner, side);
    if (!slot) return null;
    const mine = visibleLeaves(owner);
    const theirs = visibleLeaves(slot);
    if (!mine || !theirs || !canJoinChapters(side === 1 ? mine : theirs, side === 1 ? theirs : mine)) return null;
    return { slot, side, joinPage: side === 1 ? mine.pageCount - 1 : 0, neighborPage: side === 1 ? 0 : theirs.pageCount - 1 };
  }
}
