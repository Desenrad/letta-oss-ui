/* Draggable vertical splitter used by FilePane and NotesPane; reports width fraction to the store. */
import { useRef } from "react";

type Props = {
  /** Fraction of the container the pane on the right occupies, 0-1. */
  value: number;
  onChange: (next: number) => void;
  /** True when the handle sits inside the resized pane (NotesPane). */
  nested?: boolean;
};

type DragState = {
  element: HTMLElement;
  pointerId: number;
  rect: DOMRect;
  pendingX: number;
  frame: number;
  cleanup: () => void;
  apply: (clientX: number) => void;
};

/**
 * The draggable divider between the chat and the right pane. The new width is
 * computed from the pointer's distance to the split row's right edge, cached
 * on pointerdown so changing the pane's own width cannot feed back into the
 * measurement. Window-level listeners keep tracking during fast drags even if
 * pointer capture is lost when the layout changes under the cursor.
 */
export function SplitHandle({ value, onChange, nested = false }: Props) {
  const dragRef = useRef<DragState | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const splitRow = (element: HTMLElement): HTMLElement | null => {
    if (nested) return element.parentElement?.parentElement ?? null;
    return element.parentElement;
  };

  const finish = (clientX: number | null) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    if (clientX !== null) drag.apply(clientX);
    drag.cleanup();
    try { drag.element.releasePointerCapture(drag.pointerId); } catch { /* already released */ }
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  };

  const start = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    const element = event.currentTarget;
    const row = splitRow(element);
    if (!row) return;
    event.preventDefault();
    const rect = row.getBoundingClientRect();
    if (rect.width <= 0) return;
    const apply = (clientX: number) => {
      onChangeRef.current((rect.right - clientX) / rect.width);
    };
    const drag: DragState = {
      element,
      pointerId: event.pointerId,
      rect,
      pendingX: event.clientX,
      frame: 0,
      apply,
      cleanup: () => {},
    };
    const onMove = (ev: PointerEvent) => {
      if (dragRef.current !== drag || ev.pointerId !== drag.pointerId) return;
      if (ev.pointerType === "mouse" && (ev.buttons & 1) === 0) {
        finish(null);
        return;
      }
      drag.pendingX = ev.clientX;
      if (drag.frame) return;
      drag.frame = requestAnimationFrame(() => {
        drag.frame = 0;
        if (dragRef.current === drag) drag.apply(drag.pendingX);
      });
    };
    const onUp = (ev: PointerEvent) => {
      if (dragRef.current !== drag || ev.pointerId !== drag.pointerId) return;
      finish(ev.clientX);
    };
    const onCancel = (ev: PointerEvent) => {
      if (dragRef.current !== drag || ev.pointerId !== drag.pointerId) return;
      finish(null);
    };
    const onBlur = () => finish(null);
    drag.cleanup = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
      window.removeEventListener("blur", onBlur);
      if (drag.frame) cancelAnimationFrame(drag.frame);
      drag.frame = 0;
    };
    dragRef.current = drag;
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
    window.addEventListener("blur", onBlur);
    try { element.setPointerCapture(event.pointerId); } catch { /* unsupported */ }
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-valuenow={Math.round(value * 100)}
      aria-label="Resize the chat and the right pane"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") onChange(value + 0.03);
        if (event.key === "ArrowRight") onChange(value - 0.03);
      }}
      onPointerDown={start}
      onLostPointerCapture={(event) => {
        // Window listeners still track the drag; only end if the pointer is gone.
        if (dragRef.current && event.pointerId === dragRef.current.pointerId && !(event.buttons & 1)) {
          finish(null);
        }
      }}
      className="group relative w-1 shrink-0 touch-none select-none cursor-col-resize bg-surface-secondary transition-colors hover:bg-accent/40 focus:bg-accent/40 focus:outline-none"
    >
      {/* The visible strip is 4px; this widens the area that catches the pointer. */}
      <span className="absolute inset-y-0 -left-1.5 -right-1.5" />
    </div>
  );
}
