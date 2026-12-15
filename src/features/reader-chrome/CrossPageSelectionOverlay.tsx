import { useEffect, useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import type { CrossPageSelectionVisual } from "../../render/crossPageSelection";
import { useUiText } from "../../ui/localization/UiLanguageProvider";

/** Shift hit-testing slightly above the finger so the thumb never hides the target line. */
const DRAG_FINGER_OFFSET_Y = 18;

export interface CrossPageSelectionOverlayProps {
  readonly visual: CrossPageSelectionVisual;
  /** Tier-0 move callback: updates DOM selection synchronously and returns fresh host-viewport visual. */
  readonly onMoveHandle: (hostX: number, hostY: number, commit: boolean) => CrossPageSelectionVisual | null;
  readonly onDraggingChange: (dragging: boolean) => void;
}

function paintHighlightRects(container: HTMLDivElement, visual: CrossPageSelectionVisual): void {
  const { rects } = visual;
  while (container.childElementCount > rects.length) {
    container.lastElementChild?.remove();
  }
  while (container.childElementCount < rects.length) {
    const box = container.ownerDocument.createElement("div");
    box.className = "cross-page-sel-rect";
    container.appendChild(box);
  }
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    const el = container.children[i] as HTMLDivElement;
    el.style.transform = `translate3d(${r.left}px, ${r.top}px, 0)`;
    el.style.width = `${Math.max(1, r.right - r.left)}px`;
    el.style.height = `${Math.max(1, r.bottom - r.top)}px`;
  }
}

function paintHandle(handleEl: HTMLButtonElement, visual: CrossPageSelectionVisual): void {
  const { x, y, edge } = visual.handle;
  handleEl.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  handleEl.dataset.edge = edge;
}

/**
 * Host-layer visible selection highlight + draggable teardrop handle for
 * cross-page selection (#33). Android Chromium WebView drops native touch
 * selection handles whenever JS updates Selection after a page turn; this
 * Tier-0 overlay restores full visual feedback and 120fps drag control without
 * mutating the EPUB chapter DOM or triggering React re-renders during drag.
 */
export function CrossPageSelectionOverlay({
  visual,
  onMoveHandle,
  onDraggingChange,
}: CrossPageSelectionOverlayProps) {
  const { t } = useUiText();
  const rectsRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLButtonElement>(null);
  const dragRef = useRef<{ pointerId: number; lastX: number; lastY: number } | null>(null);
  const onDraggingChangeRef = useRef(onDraggingChange);
  onDraggingChangeRef.current = onDraggingChange;

  useLayoutEffect(() => {
    if (dragRef.current) return;
    if (rectsRef.current) paintHighlightRects(rectsRef.current, visual);
    if (handleRef.current) paintHandle(handleRef.current, visual);
  }, [visual]);

  useEffect(() => () => {
    if (dragRef.current) {
      dragRef.current = null;
      onDraggingChangeRef.current(false);
    }
  }, []);

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget;
    target.setPointerCapture?.(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      lastX: event.clientX,
      lastY: event.clientY - DRAG_FINGER_OFFSET_Y,
    };
    target.classList.add("is-dragging");
    onDraggingChange(true);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const x = event.clientX;
    const y = event.clientY - DRAG_FINGER_OFFSET_Y;
    drag.lastX = x;
    drag.lastY = y;
    const nextVisual = onMoveHandle(x, y, false);
    if (nextVisual) {
      if (rectsRef.current) paintHighlightRects(rectsRef.current, nextVisual);
      if (handleRef.current) paintHandle(handleRef.current, nextVisual);
    }
  };

  const finishDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = null;
    const target = event.currentTarget;
    target.classList.remove("is-dragging");
    if (target.hasPointerCapture?.(event.pointerId)) {
      target.releasePointerCapture?.(event.pointerId);
    }
    const nextVisual = onMoveHandle(drag.lastX, drag.lastY, true);
    if (nextVisual) {
      if (rectsRef.current) paintHighlightRects(rectsRef.current, nextVisual);
      if (handleRef.current) paintHandle(handleRef.current, nextVisual);
    }
    onDraggingChange(false);
  };

  return (
    <div className="cross-page-sel-layer" aria-hidden={false}>
      <div ref={rectsRef} className="cross-page-sel-rects" aria-hidden="true" />
      <button
        ref={handleRef}
        type="button"
        className="cross-page-sel-handle"
        data-cross-page-handle="true"
        data-edge={visual.handle.edge}
        style={{ transform: `translate3d(${visual.handle.x}px, ${visual.handle.y}px, 0)` }}
        aria-label={t("readerMisc.selection.handleLabel")}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
      >
        <span className="cross-page-sel-drop" aria-hidden="true" />
      </button>
    </div>
  );
}
