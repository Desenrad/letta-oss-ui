import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";
import { CloseIcon } from "./icons";
import { SplitHandle } from "./SplitHandle";

/** The block of lines that differ between two versions, as 0-based indices. */
function changedLines(before: string, after: string): number[] {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA -= 1;
    endB -= 1;
  }
  if (endB < start) return [];
  return Array.from({ length: endB - start + 1 }, (_, index) => start + index);
}

/**
 * The right-hand pane. It takes width from the chat rather than covering it.
 * Saves two seconds after typing stops, follows the file on disk so agent edits
 * land immediately, and highlights the changed lines in place: a background layer
 * behind a transparent textarea, so nothing is duplicated on screen.
 */
export function FilePane() {
  const pane = useAppStore((state) => state.rightPane);
  const close = useAppStore((state) => state.closePane);
  const save = useAppStore((state) => state.savePane);
  const setPaneText = useAppStore((state) => state.setPaneText);
  const addReference = useAppStore((state) => state.addReference);
  const paneWidth = useAppStore((state) => state.paneWidth);
  const setPaneWidth = useAppStore((state) => state.setPaneWidth);

  const [edited, setEdited] = useState<string | null>(null);
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const [marked, setMarked] = useState<number[]>([]);
  const [status, setStatus] = useState("");
  const [editing, setEditing] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);

  const path = pane?.path ?? "";
  const base = pane?.text ?? "";
  const value = edited ?? base;
  const dirty = edited !== null && edited !== base;

  // Autosave two seconds after the typing stops.
  useEffect(() => {
    if (!dirty || !path) return;
    const timer = setTimeout(() => {
      setStatus("saving…");
      void save(value).then(() => setStatus("saved"));
    }, 2_000);
    return () => clearTimeout(timer);
  }, [value, dirty, path, save]);

  // Follow the file so an edit made by the agent lands on screen immediately.
  useEffect(() => {
    if (!path) return;
    const timer = setInterval(() => {
      void window.bridge.readTextFile(path).then((read) => {
        if (!read.ok) return;
        const current = useAppStore.getState().rightPane;
        if (!current || current.text === read.text) return;
        // Never clobber typing that has not been saved yet.
        if (edited !== null && edited !== current.text) return;
        setMarked(changedLines(current.text, read.text));
        setPaneText(read.text);
        setEdited(null);
        setStatus("updated from disk");
      });
    }, 1_500);
    return () => clearInterval(timer);
  }, [path, edited, setPaneText]);

  // Esc closes the pane, so there is always a way out with the keyboard.
  useEffect(() => {
    if (!pane) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Leave the pane open while editing or a selection is pending.
      if (editing || selection) return;
      close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pane, editing, selection, close]);

  if (!pane) return null;

  const lines = value.split("\n");
  const lineOf = (index: number) => value.slice(0, index).split("\n").length;
  const name = pane.path.split(/[\\/]/).pop() ?? pane.path;

  /**
   * Selecting text in the reading view is itself a reference request: map the
   * selection back to character offsets in `value`, then to line numbers, and
   * hand it to the composer. No extra button.
   */
  const referenceSelection = () => {
    const selectionObj = window.getSelection();
    const container = contentRef.current;
    if (!selectionObj || selectionObj.isCollapsed || !container) return;
    const range = selectionObj.getRangeAt(0);
    if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) return;
    const offsetOf = (node: Node, nodeOffset: number) => {
      const measure = document.createRange();
      measure.selectNodeContents(container);
      measure.setEnd(node, nodeOffset);
      return measure.toString().length;
    };
    const start = offsetOf(range.startContainer, range.startOffset);
    const end = offsetOf(range.endContainer, range.endOffset);
    if (end <= start) return;
    addReference({
      path: pane.path || name,
      text: value.slice(start, end),
      fromLine: lineOf(start),
      toLine: lineOf(end),
    });
    selectionObj.removeAllRanges();
  };

  return (
    <>
      <SplitHandle value={paneWidth} onChange={setPaneWidth} />
      {/* Starts exactly where the chat box does, below the chat header (h-12):
          the floating AppearanceBar with the hardware and zoom controls sits
          above that line, and must never be covered by an opened file. */}
      <aside
        className="flex min-w-0 shrink-0 flex-col border-l border-border bg-surface-secondary pt-12"
        style={{ width: `${Math.round(paneWidth * 100)}%` }}
      >
        {/* Close sits on the left edge, away from the controls floating above. */}
        <div className="flex shrink-0 items-center gap-2 border-b border-border py-2 pl-3 pr-3">
          <button
            type="button"
            className="shrink-0 rounded-md p-1 text-muted hover:bg-surface-tertiary hover:text-ink-800"
            onClick={close}
            aria-label="Close file pane"
            title="Close (Esc)"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-ink-800" title={pane.path}>
            {name}
          </span>
          {marked.length > 0 ? (
            <button
              type="button"
              className="shrink-0 text-[10px] text-success hover:underline"
              title="Clear the highlight"
              onClick={() => setMarked([])}
            >
              {marked.length} changed line{marked.length === 1 ? "" : "s"}
            </button>
          ) : null}
          {status ? <span className="shrink-0 text-[10px] text-muted">{status}</span> : null}
          {pane.path ? (
            <button type="button" className="chip shrink-0" onClick={() => void save(value)}>
              Save
            </button>
          ) : null}
        </div>

      <div className="relative min-h-0 flex-1 overflow-hidden">
        {/* Reading view: text wraps, and a changed line is tinted in place. Click
            to edit, which swaps in a textarea holding the same text. */}
        {editing ? (
          <textarea
            autoFocus
            value={value}
            spellCheck
            onBlur={() => setEditing(false)}
            onChange={(event) => {
              setEdited(event.target.value);
              setSelection(null);
              setStatus("editing…");
              setMarked([]);
            }}
            onContextMenu={(event) => {
              const target = event.currentTarget;
              if (target.selectionEnd - target.selectionStart < 2) return;
              event.preventDefault();
              setSelection({ start: target.selectionStart, end: target.selectionEnd });
            }}
            className="absolute inset-0 resize-none overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-words bg-transparent p-3 font-mono text-[12px] leading-5 text-ink-900 focus:outline-none"
          />
        ) : (
          <div
            ref={contentRef}
            role="textbox"
            tabIndex={0}
            onClick={() => {
              // A click that ends a selection drag is not a request to edit.
              if ((window.getSelection()?.toString() ?? "") !== "") return;
              setEditing(true);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") setEditing(true);
            }}
            onMouseUp={referenceSelection}
            className="absolute inset-0 cursor-text overflow-y-auto overflow-x-hidden p-3 font-mono text-[12px] leading-5 text-ink-900"
          >
            {lines.map((line, index) => (
              <div
                key={index}
                className={`whitespace-pre-wrap break-words ${marked.includes(index) ? "bg-success/20" : ""}`}
                onContextMenu={(event) => {
                  event.preventDefault();
                  addReference({
                    path: pane.path || name,
                    text: line,
                    fromLine: index + 1,
                    toLine: index + 1,
                  });
                }}
              >
                {line || " "}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2 border-t border-border px-3 py-1.5 text-[11px]">
        {selection ? (
          <>
            <span className="text-muted">
              lines {lineOf(selection.start)}-{lineOf(selection.end)}
            </span>
            <button
              type="button"
              className="chip bg-accent text-brand-content"
              onClick={() => {
                addReference({
                  path: pane.path || name,
                  text: value.slice(selection.start, selection.end),
                  fromLine: lineOf(selection.start),
                  toLine: lineOf(selection.end),
                });
                setSelection(null);
              }}
            >
              Reference selection
            </button>
            <button type="button" className="chip" onClick={() => setSelection(null)}>
              Cancel
            </button>
          </>
        ) : (
          <span className="text-muted">select text to reference it in your next message</span>
        )}
      </div>
      </aside>
    </>
  );
}
