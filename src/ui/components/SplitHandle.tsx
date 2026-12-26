/* Draggable vertical splitter used by FilePane and NotesPane; reports width fraction to the store. */
import { useRef } from "react";

type Props = {
  /** Fraction of the container the pane on the right occupies, 0-1. */
  value: number;
  onChange: (next: number) => void;
};

/**
 * The draggable divider between the chat and the right pane. The new width is
 * computed from the pointer's distance to the container's right edge, so the
 * pane follows the cursor exactly whatever the window size.
 */
export function SplitHandle({ value, onChange }: Props) {
  const dragging = useRef(false);

  const measure = (clientX: number, element: HTMLElement) => {
    const container = element.parentElement;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0) return;
    onChange((rect.right - clientX) / rect.width);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-valuenow={Math.round(value * 100)}
      aria-label="Resize the chat and the file pane"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") onChange(value + 0.03);
        if (event.key === "ArrowRight") onChange(value - 0.03);
      }}
      onPointerDown={(event) => {
        dragging.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        document.body.style.cursor = "col-resize";
        document.body.style.userSelect = "none";
      }}
      onPointerMove={(event) => {
        if (!dragging.current) return;
        measure(event.clientX, event.currentTarget);
      }}
      onPointerUp={(event) => {
        dragging.current = false;
        event.currentTarget.releasePointerCapture(event.pointerId);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      }}
      className="group relative w-1 shrink-0 cursor-col-resize bg-surface-secondary transition-colors hover:bg-accent/40 focus:bg-accent/40 focus:outline-none"
    >
      {/* The visible strip is 4px; this widens the area that catches the pointer. */}
      <span className="absolute inset-y-0 -left-1.5 -right-1.5" />
    </div>
  );
}
