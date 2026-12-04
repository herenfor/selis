import { Component, createRef, forwardRef, type ReactNode } from "react";
import { ComicReaderView } from "./ComicReaderView";
import { ReaderView, type ReaderHandle, type ReaderViewProps } from "./ReaderView";
import { notifyDockSizeSettled } from "./pagedReaderResize";
import {
  captureDockPageSnapshot,
  startDockPageFlip,
  type DockFlipHandle,
  type DockPageSnapshot,
} from "../features/reader-chrome/sidebarDockMotion";
import "./sidebarDockViewport.css";

interface Props {
  dockedSide: "left" | "right" | null;
  /** A pointer drag owns the page size until the drag ends. */
  resizing?: boolean;
  onDockSettled?: () => void;
  children: ReactNode;
}

/** The book keeps its live layout and scroll anchor while the surrounding
 * space moves. Only the final size reaches the reader's resize observers.
 * P1-04: desktop dock open/close/auto-collapse glides via compositor-only FLIP
 * `translate3d` instead of per-frame `.main` margin reflows. */
class SidebarDockViewport extends Component<Props, object, DockPageSnapshot | null> {
  private page = createRef<HTMLDivElement>();
  private pending: DockPageSnapshot | null = null;
  private activeFlip: DockFlipHandle | null = null;

  getSnapshotBeforeUpdate(previous: Props): DockPageSnapshot | null {
    const page = this.page.current;
    if (!page) return null;
    if (previous.dockedSide === this.props.dockedSide && previous.resizing === this.props.resizing) return null;
    // Capture live visual rect (including mid-flight WAAPI transform) before commit so reversals never teleport.
    return captureDockPageSnapshot(page);
  }

  componentDidUpdate(previous: Props, _state: object, snapshot: DockPageSnapshot | null) {
    const page = this.page.current;
    if (!page) return;
    // A drag freezes the page at its starting size; pointer moves only change
    // the surrounding CSS width, so no update reaches the paginator.
    if (this.props.resizing) {
      if (!snapshot) return;
      this.activeFlip?.cancel();
      this.activeFlip = null;
      this.pending = snapshot;
      if (snapshot.width) page.style.width = snapshot.width;
      if (snapshot.height) page.style.height = snapshot.height;
      return;
    }
    if (previous.resizing && !this.props.resizing && previous.dockedSide === this.props.dockedSide) {
      this.activeFlip?.cancel();
      this.activeFlip = null;
      this.pending = null;
      page.style.removeProperty("width");
      page.style.removeProperty("height");
      notifyDockSizeSettled(page);
      this.props.onDockSettled?.();
      return;
    }
    if (!snapshot) return;
    // Cancel any older FLIP handle after capturing its visual position above.
    this.activeFlip?.cancel();
    this.activeFlip = null;
    this.pending = snapshot;
    const release = () => {
      // A reversal owns its own transition, even if an older one just settled.
      if (this.pending !== snapshot) return;
      this.pending = null;
      this.activeFlip = null;
      notifyDockSizeSettled(page);
      this.props.onDockSettled?.();
    };
    this.activeFlip = startDockPageFlip(page, snapshot, release);
  }

  componentWillUnmount() {
    this.activeFlip?.cancel();
    this.activeFlip = null;
    this.pending = null;
  }

  render() {
    return <div className="sidebar-dock-viewport">
      <div className="sidebar-dock-page" ref={this.page}>{this.props.children}</div>
    </div>;
  }
}

/** Keep the book renderer mounted when its sidebar changes presentation. */
export const SourceReaderView = forwardRef<ReaderHandle,
  ReaderViewProps & Pick<Props, "dockedSide" | "resizing" | "onDockSettled">
>(function SourceReaderView({ dockedSide, resizing = false, onDockSettled, ...props }, ref) {
  const Reader = props.book.comicPages ? ComicReaderView : ReaderView;
  return <SidebarDockViewport dockedSide={dockedSide} resizing={resizing} onDockSettled={onDockSettled}>
    <Reader ref={ref} {...props} />
  </SidebarDockViewport>;
});
