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
  onKeyboardSelect?(active: boolean): void;
  menu(book: SpatialBookModel, opener: ShelfMenuOpener): void;
}

type Point = { x: number; y: number };
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const LONG_PRESS_MS = 450;

export function useSpatialInput(engine: SpatialShelfEngine | null, books: SpatialBookModel[], actions: Actions) {
  const { blocked, onOpen, onOpenInNewTab, onKeyboardSelect, menu } = actions;
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef({ pan: false, moved: false, index: -1 });
  const rectRef = useRef<DOMRect | null>(null);
  const longPressRef = useRef<number | null>(null);

  const cancelLongPress = () => {
    if (longPressRef.current !== null) {
      window.clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
  };

  useEffect(() => {
    const clearRect = () => { rectRef.current = null; };
    window.addEventListener("resize", clearRect);
    return () => {
      window.removeEventListener("resize", clearRect);
      cancelLongPress();
    };
  }, []);

  useEffect(() => {
    if (!engine || blocked) return;
    const keydown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isComposingKey(e) || hasDismissOverlay()) return;
      if (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable], dialog, [role='dialog'], [role='menu']")) return;
      switch (e.key) {
        case "ArrowLeft": engine.stepBy(-1); onKeyboardSelect?.(true); break;
        case "ArrowRight": engine.stepBy(1); onKeyboardSelect?.(true); break;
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
  }, [engine, books, blocked, onOpen, onKeyboardSelect]);

  function position(e: PointerEvent<HTMLCanvasElement>, fresh = false) {
    const rect = fresh || !rectRef.current ? (rectRef.current = e.currentTarget.getBoundingClientRect()) : rectRef.current;
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function onPointerDown(e: PointerEvent<HTMLCanvasElement>) {
    if (!engine || e.button > 2 || pointers.current.size >= 2) return;
    if (e.button === 1) e.preventDefault();
    cancelLongPress();
    engine.clearKeyboardFocus();
    onKeyboardSelect?.(false);
    const surface = e.currentTarget;
    surface.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const { x, y } = position(e, true);
    const index = engine.hitTest(x, y);
    const pan = e.pointerType === "touch" || (e.button === 0 && e.shiftKey) || (engine.zoomed
      ? e.button === 0 && !e.altKey && engine.isOnShelf(x, y, index)
      : e.button === 2);
    gesture.current = { pan, moved: pointers.current.size > 1, index };
    if (pan) engine.beginPan(x, y);
    const book = books[index];
    if (e.pointerType === "touch" && pointers.current.size === 1 && book) {
      const { clientX, clientY, pointerId } = e;
      longPressRef.current = window.setTimeout(() => {
        longPressRef.current = null;
        if (!pointers.current.has(pointerId) || gesture.current.moved) return;
        gesture.current.moved = true;
        pointers.current.delete(pointerId);
        engine.select(index, false);
        menu(book, {
          trigger: surface,
          point: { x: clientX, y: clientY },
          pointerType: "touch",
          keyboard: false,
          toggle: false,
        });
      }, LONG_PRESS_MS);
    }
  }

  function onPointerMove(e: PointerEvent<HTMLCanvasElement>) {
    if (!engine) return;
    const active = pointers.current;
    const prev = active.get(e.pointerId);
    if (!prev) {
      if (!active.size && e.pointerType !== "touch") engine.setPointer(position(e));
      return;
    }
    const next = { x: e.clientX, y: e.clientY };
    if (!gesture.current.moved && distance(prev, next) <= 5) return;
    cancelLongPress();
    engine.pauseHover();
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
    cancelLongPress();
    const prev = pointers.current.get(e.pointerId);
    if (!engine || !prev) return;
    pointers.current.delete(e.pointerId);
    if (!pointers.current.size && e.pointerType !== "touch") engine.setPointer(position(e));
    if (Math.hypot(e.clientX - prev.x, e.clientY - prev.y) > 5) gesture.current.moved = true;
    const { moved, index } = gesture.current;
    const book = books[index];
    if (!book || moved) return;
    // Some platforms dispatch contextmenu on press, before a drag can be distinguished.
    if (e.button === 2) menu(book, contextMenuOpener(e, e.currentTarget));
    else if (e.button === 1 || e.ctrlKey || e.metaKey) {
      if (book.available) onOpenInNewTab?.(book.id);
    } else if (e.button === 0) {
      engine.select(index, false);
      if (book.available) onOpen(book.id);
    }
  }

  return {
    onPointerDown, onPointerMove, onPointerUp,
    onPointerEnter(e: PointerEvent<HTMLCanvasElement>) { rectRef.current = e.currentTarget.getBoundingClientRect(); },
    onLostPointerCapture(e: PointerEvent) { cancelLongPress(); pointers.current.delete(e.pointerId); },
    onPointerLeave(e: PointerEvent<HTMLCanvasElement>) {
      rectRef.current = null;
      if (e.relatedTarget instanceof Element && e.relatedTarget.closest(".spatial-dock")) return;
      engine?.setPointer(null);
    },
    onContextMenu(e: MouseEvent<HTMLCanvasElement>) {
      e.preventDefault();
      if (engine && e.button !== 2) menu(books[engine.getActiveIndex()], contextMenuOpener(e, e.currentTarget));
    },
  };
}
