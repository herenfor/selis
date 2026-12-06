import { useRef, useState, type HTMLAttributes, type MouseEvent, type PointerEvent } from "react";

/** Capture on the pressed button (not its parent), so a tap still clicks that button. */
export function useReturnControlGesture(dismiss: () => void) {
  const contact = useRef<{ id: number; x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const displacement = (event: PointerEvent) => {
    const start = contact.current;
    if (!start || start.id !== event.pointerId) return null;
    const x = event.clientX - start.x;
    const y = event.clientY - start.y;
    if (Math.max(Math.abs(x), Math.abs(y)) > 8) suppressClick.current = true;
    return { x, y: Math.max(0, y) };
  };
  const reset = (event: PointerEvent) => {
    if (event.pointerId !== contact.current?.id) return;
    contact.current = null;
    setDrag(null);
  };
  const handlers: HTMLAttributes<HTMLDivElement> = {
    onPointerDown(event) {
      if (event.button !== 0 || event.isPrimary === false || contact.current) return;
      suppressClick.current = false;
      contact.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
      const surface = (event.target as Element).closest("button") ?? event.currentTarget;
      surface.setPointerCapture?.(event.pointerId);
      setDrag({ x: 0, y: 0 });
    },
    onPointerMove(event) {
      const delta = displacement(event);
      if (delta && suppressClick.current) setDrag(delta);
    },
    onPointerUp(event) {
      const delta = displacement(event);
      reset(event);
      if (delta && (Math.abs(delta.x) >= 48 || delta.y >= 36)) dismiss();
    },
    onPointerCancel: reset,
    onLostPointerCapture: reset,
  };
  const tap = (action: () => void) => (event: MouseEvent) => {
    if (suppressClick.current && event.detail !== 0) {
      event.preventDefault();
      event.stopPropagation();
      suppressClick.current = false;
    } else action(); // includes keyboard activation, which has no pointer sequence
  };
  return { handlers, drag, tap };
}
