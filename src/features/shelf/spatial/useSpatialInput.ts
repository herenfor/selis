import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";
import { isComposingKey } from "../../../ui/keyboard";
import { contextMenuOpener, type ShelfMenuOpener } from "../../../ui/shelfView/menuTarget";
import { hasDismissOverlay } from "../../../ui/useDismissLayer";
import type { SpatialShelfEngine } from "./spatialEngine";
import type { SpatialBookModel } from "./spatialTypes";

interface Actions {
  blocked: boolean;
  onOpen(id: string): void;
  onOpenInNewTab?(id: string): void;
  menu(book: SpatialBookModel, opener: ShelfMenuOpener): void;
}

type Point = { x: number; y: number };
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

export function useSpatialInput(engine: SpatialShelfEngine | null, books: SpatialBookModel[], actions: Actions) {
  const { blocked, onOpen, onOpenInNewTab, menu } = actions;
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef({ pan: false, moved: false, index: -1 });
  const firstClick = useRef<SpatialBookModel>();

  useEffect(() => {
    if (!engine || blocked) return;
    const keydown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isComposingKey(e) || hasDismissOverlay()) return;
      if (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable], dialog, [role='dialog'], [role='menu']")) return;
      switch (e.key) {
        case "ArrowLeft": engine.stepBy(-1); break;
        case "ArrowRight": engine.stepBy(1); break;
        case "ArrowUp": case "PageUp": engine.stepRow(-1); break;
        case "ArrowDown": case "PageDown": engine.stepRow(1); break;
        case "Home": engine.scrollToRow(0); break;
        case "End": engine.scrollToRow(engine.getRowCount() - 1); break;
        case "Enter": {
          if (e.target instanceof Element && e.target.closest("button, a")) return;
          const book = books[engine.getActiveIndex()];
          if (book?.available && !e.repeat) onOpen(book.id);
          break;
        }
        default: return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [engine, books, blocked, onOpen]);

  function hit(e: MouseEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    return engine?.hitTest(e.clientX - rect.left, e.clientY - rect.top) ?? -1;
  }

  function onPointerDown(e: PointerEvent<HTMLCanvasElement>) {
    if (!engine || e.button > 2 || pointers.current.size >= 2) return;
    if (e.button === 1) e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pan = e.pointerType === "touch" || e.shiftKey || (engine.zoomed ? e.button === 0 && !e.altKey : e.button === 2);
    gesture.current = { pan, moved: pointers.current.size > 1, index: hit(e) };
  }

  function onPointerMove(e: PointerEvent<HTMLCanvasElement>) {
    if (!engine) return;
    const active = pointers.current;
    const prev = active.get(e.pointerId);
    if (!prev) {
      if (!active.size && e.pointerType !== "touch") engine.setHover(hit(e));
      return;
    }
    const next = { x: e.clientX, y: e.clientY };
    if (!gesture.current.moved && distance(prev, next) <= 5) return;
    gesture.current.moved = true;
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    active.set(e.pointerId, next);
    if (active.size === 2) {
      const other = [...active.values()].find(p => p !== next)!;
      engine.zoom(Math.max(1, distance(other, next)) / Math.max(1, distance(other, prev)));
      engine.pan(dx / 2, dy / 2);
    } else if (gesture.current.pan) {
      engine.pan(dx, dy, e.pointerType === "touch");
    } else {
      engine.orbit(dx, dy);
    }
  }

  function onPointerUp(e: PointerEvent<HTMLCanvasElement>) {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    pointers.current.delete(e.pointerId);
    if (Math.hypot(e.clientX - prev.x, e.clientY - prev.y) > 5) gesture.current.moved = true;
    const { moved, index } = gesture.current;
    const book = books[index];
    if (!book || moved) return;
    // Some platforms dispatch contextmenu on press, before a drag can be distinguished.
    if (e.button === 2) menu(book, contextMenuOpener(e, e.currentTarget));
    else if ((e.button === 1 || e.ctrlKey || e.metaKey) && book.available) onOpenInNewTab?.(book.id);
  }

  return {
    onPointerDown, onPointerMove, onPointerUp,
    onLostPointerCapture(e: PointerEvent) { pointers.current.delete(e.pointerId); },
    onPointerLeave() { engine?.setHover(-1); },
    onContextMenu(e: MouseEvent<HTMLCanvasElement>) {
      e.preventDefault();
      if (engine && e.button !== 2) menu(books[engine.getActiveIndex()], contextMenuOpener(e, e.currentTarget));
    },
    onClick(e: MouseEvent<HTMLCanvasElement>) {
      if (e.detail > 1) return;
      const { moved, index } = gesture.current;
      firstClick.current = moved || e.ctrlKey || e.metaKey ? undefined : books[index];
      if (firstClick.current) engine?.select(index);
    },
    onDoubleClick(e: MouseEvent<HTMLCanvasElement>) {
      // The first click can move the selected book away from the original screen position.
      const book = firstClick.current;
      if (!gesture.current.moved && !e.ctrlKey && !e.metaKey && book?.available) onOpen(book.id);
    },
  };
}
