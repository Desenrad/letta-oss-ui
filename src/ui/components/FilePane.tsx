/*
 * Right-hand code/file pane.
 *
 * Opens from a file click, drag/drop or Developer mode source links
 * (`openDroppedFile`). Shows the file read view, switches to a textarea on
 * click, autosaves after a pause, follows changes written by the agent, tracks
 * changed lines, supports selecting text to reference in the composer, and in
 * Developer mode offers in-file Find (Ctrl+F) with highlighted matches and
 * next/previous navigation. Its h-12 header aligns with the chat header.
 */
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import hljs from "highlight.js/lib/common";
import { useAppStore } from "../store";
import { CloseIcon } from "./icons";
import { SplitHandle } from "./SplitHandle";
import { diffLineHighlights, type LineDiffHighlights } from "../lib/textDiff";
import { isCodePath } from "../lib/format";
import { reportGlow } from "../lib/glowDebug";
import { findHexColors, replaceHexColor } from "../lib/colorCode";

const CODE_LANGUAGES: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  css: "css",
  scss: "scss",
  json: "json",
  md: "markdown",
  py: "python",
  sh: "bash",
  yml: "yaml",
  yaml: "yaml",
  html: "xml",
  xml: "xml",
};

function languageForPath(path: string): string | null {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return CODE_LANGUAGES[ext] ?? null;
}

/** Split syntax-highlighted HTML at newlines while keeping spans valid per line. */
function splitHighlightedLines(html: string): string[] {
  const lines: string[] = [];
  const open: string[] = [];
  let current = "";
  const tokens = html.split(/(<[^>]+>|\n)/g);
  for (const token of tokens) {
    if (token === "\n") {
      current += "</span>".repeat(open.length);
      lines.push(current);
      current = open.join("");
    } else if (token.startsWith("<span")) {
      open.push(token);
      current += token;
    } else if (token === "</span>") {
      open.pop();
      current += token;
    } else {
      current += token;
    }
  }
  current += "</span>".repeat(open.length);
  lines.push(current);
  return lines;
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
  const clearPaneLine = useAppStore((state) => state.clearPaneLine);
  const save = useAppStore((state) => state.savePane);
  const setPaneText = useAppStore((state) => state.setPaneText);
  const addReference = useAppStore((state) => state.addReference);
  const paneWidth = useAppStore((state) => state.paneWidth);
  const setPaneWidth = useAppStore((state) => state.setPaneWidth);

  const [edited, setEdited] = useState<string | null>(null);
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const [changeMarks, setChangeMarks] = useState<LineDiffHighlights | null>(null);
  const [flashActive, setFlashActive] = useState(false);
  const [ghostsVisible, setGhostsVisible] = useState(false);
  const glowTimerRef = useRef<number | null>(null);
  const cleanupTimerRef = useRef<number | null>(null);
  const [status, setStatus] = useState("");
  const [editing, setEditing] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const developerMode = useAppStore((state) => state.settings?.developerMode ?? false);
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);


  const path = pane?.path ?? "";
  const base = pane?.text ?? "";
  const value = edited ?? base;
  const dirty = edited !== null && edited !== base;
  const editColor = (lineIndex: number, tokenStart: number, nextHex: string) => {
    const lines = value.split("\n");
    const current = lines[lineIndex] ?? "";
    const token = findHexColors(current).find((item) => item.start === tokenStart);
    if (!token) return;
    lines[lineIndex] = replaceHexColor(current, token, nextHex);
    setEdited(lines.join("\n"));
    setSelection(null);
    setStatus("editing...");
  };
  const highlightedLines = useMemo(() => {
    if (!path || value.length > 500_000) return null;
    const language = languageForPath(path);
    if (!language) return null;
    try {
      const html = hljs.highlight(value, { language, ignoreIllegals: true }).value;
      return splitHighlightedLines(html);
    } catch {
      return null;
    }
  }, [path, value]);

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
        const diff = diffLineHighlights(current.text, read.text);
        const target = path.split(/[\\/]/).pop() ?? path;
        const hasChanges = diff.added.length > 0 || diff.removed.length > 0;
        setChangeMarks(diff);
        setGhostsVisible(diff.ghosts.length > 0);
        if (hasChanges) {
          const startingGlow = glowTimerRef.current === null && cleanupTimerRef.current === null;
          reportGlow({
            source: "file",
            phase: startingGlow ? "show" : "update",
            added: diff.added.length,
            removed: diff.removed.length,
            active: startingGlow || glowTimerRef.current !== null,
            target,
          });
          // Show the glow once for the first change, hold it for 5 seconds, then
          // fade it out. Further writes during that window update the marked
          // lines but never restart the timer.
          if (startingGlow) {
            setFlashActive(true);
            glowTimerRef.current = window.setTimeout(() => {
              glowTimerRef.current = null;
              setFlashActive(false);
              reportGlow({
                source: "file",
                phase: "fade",
                added: diff.added.length,
                removed: diff.removed.length,
                active: false,
                target,
              });
              cleanupTimerRef.current = window.setTimeout(() => {
                cleanupTimerRef.current = null;
                setChangeMarks(null);
                setGhostsVisible(false);
                reportGlow({
                  source: "file",
                  phase: "clear",
                  added: 0,
                  removed: 0,
                  active: false,
                  target,
                });
              }, 850);
            }, 5_000);
          }
        } else {
          reportGlow({
            source: "file",
            phase: "update",
            added: 0,
            removed: 0,
            active: glowTimerRef.current !== null,
            target,
          });
        }
        setPaneText(read.text);
        setEdited(null);
        setStatus("updated from disk");
      });
    }, 1_500);
    return () => clearInterval(timer);
  }, [path, edited, setPaneText]);

  useEffect(() => {
    return () => {
      if (glowTimerRef.current !== null) window.clearTimeout(glowTimerRef.current);
      if (cleanupTimerRef.current !== null) window.clearTimeout(cleanupTimerRef.current);
    };
  }, []);

  // Esc closes the pane, so there is always a way out with the keyboard.
  useEffect(() => {
    if (!pane) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setEditing(false);
        setFindOpen(true);
        return;
      }
      if (event.key !== "Escape" || !findOpen) return;
      if (findOpen) {
        event.stopPropagation();
        setFindOpen(false);
        return;
      }
      // Leave the pane open while editing or a selection is pending.
      if (editing || selection) return;
      close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pane, editing, selection, close, findOpen, developerMode]);

  const lines = value.split("\n");
  const lineOf = (index: number) => value.slice(0, index).split("\n").length;
  const needle = findText.trim().toLowerCase();
  const matches: Array<{ line: number; start: number; end: number }> = [];
  if (needle) {
    lines.forEach((line, lineIndex) => {
      const lower = line.toLowerCase();
      let at = 0;
      while (at <= lower.length) {
        const found = lower.indexOf(needle, at);
        if (found < 0) break;
        matches.push({ line: lineIndex, start: found, end: found + needle.length });
        at = found + Math.max(1, needle.length);
      }
    });
  }
  const matchesByLine = new Map<number, Array<{ start: number; end: number; index: number }>>();
  matches.forEach((match, index) => {
    const list = matchesByLine.get(match.line) ?? [];
    list.push({ start: match.start, end: match.end, index });
    matchesByLine.set(match.line, list);
  });
  const activeMatch = matches.length ? Math.min(matchIndex, matches.length - 1) : 0;

  useEffect(() => {
    if (!findOpen || !needle) return;
    const timer = window.setTimeout(() => {
      const mark = contentRef.current?.querySelector<HTMLElement>(`[data-file-match="${activeMatch}"]`);
      mark?.scrollIntoView({ block: "center" });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [findOpen, needle, activeMatch, value]);

  useEffect(() => {
    const targetLine = pane?.line;
    if (!targetLine) return;
    const timer = window.setTimeout(() => {
      const row = contentRef.current?.querySelector<HTMLElement>(`[data-line="${targetLine}"]`);
      row?.scrollIntoView({ block: "center" });
    }, 30);
    return () => window.clearTimeout(timer);
  }, [pane?.line, pane?.lineTick, pane?.path]);

  // Keep the inspected line highlighted until clicking away (or inspecting another line/file).
  useEffect(() => {
    const targetLine = pane?.line;
    if (!targetLine) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(`[data-line="${targetLine}"]`)) return;
      if (target.closest("[data-dev-inspector]")) return;
      clearPaneLine();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [pane?.line, clearPaneLine]);

  if (!pane) return null;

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
        data-glow-source="file"
        data-glow-active={flashActive ? "true" : "false"}
        className="relative z-40 flex min-w-0 shrink-0 flex-col border-l border-border bg-surface-secondary"
        style={{ width: `${(paneWidth * 100).toFixed(2)}%` }}
      >
        {/* Same h-12 as the chat header so the top borders line up. */}
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border pl-3 pr-3">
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
          {isCodePath(path) &&
          changeMarks &&
          (changeMarks.added.length > 0 || changeMarks.removed.length > 0) ? (
            <button
              type="button"
              className="shrink-0 text-[10px] text-muted hover:underline"
              title="Clear change highlight"
              onClick={() => {
                setChangeMarks(null);
                setFlashActive(false);
                setGhostsVisible(false);
                if (glowTimerRef.current !== null) window.clearTimeout(glowTimerRef.current);
                if (cleanupTimerRef.current !== null) window.clearTimeout(cleanupTimerRef.current);
                glowTimerRef.current = null;
                cleanupTimerRef.current = null;
              }}
            >
              {changeMarks.added.length + changeMarks.removed.length} changed line
              {changeMarks.added.length + changeMarks.removed.length === 1 ? "" : "s"}
            </button>
          ) : null}
          {status ? <span className="shrink-0 text-[10px] text-muted">{status}</span> : null}
          {pane.path ? (
            <button type="button" className="chip shrink-0" onClick={() => void save(value)}>
              Save
            </button>
          ) : null}
          <button
            type="button"
            className="shrink-0 rounded-md p-1.5 text-muted hover:bg-surface-tertiary hover:text-ink-800"
            title="Find in this file (Ctrl+F)"
            aria-label="Find in file"
            onClick={() => {
              setEditing(false);
              setFindOpen(true);
            }}
          >
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="m16.5 16.5 4 4" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        {findOpen ? (
          <div className="flex shrink-0 items-center gap-1.5 border-b border-border px-3 py-1.5 text-[11px]">
            <input
              autoFocus
              value={findText}
              onChange={(event) => {
                setFindText(event.target.value);
                setMatchIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  if (matches.length) setMatchIndex((current) => (current + (event.shiftKey ? -1 : 1) + matches.length) % matches.length);
                }
              }}
              placeholder="Find in file..."
              spellCheck={false}
              className="field h-7 min-w-0 flex-1 py-0 text-xs"
            />
            <span className="w-12 shrink-0 text-right tabular-nums text-muted">
              {matches.length ? `${activeMatch + 1}/${matches.length}` : "0/0"}
            </span>
            <button
              type="button"
              className="rounded px-1.5 py-0.5 text-muted hover:bg-surface-tertiary hover:text-ink-800 disabled:opacity-35"
              disabled={!matches.length}
              title="Previous match (Shift+Enter)"
              onClick={() => setMatchIndex((current) => (current - 1 + matches.length) % matches.length)}
            >
              ?
            </button>
            <button
              type="button"
              className="rounded px-1.5 py-0.5 text-muted hover:bg-surface-tertiary hover:text-ink-800 disabled:opacity-35"
              disabled={!matches.length}
              title="Next match (Enter)"
              onClick={() => setMatchIndex((current) => (current + 1) % matches.length)}
            >
              ?
            </button>
            <button
              type="button"
              className="rounded px-1.5 py-0.5 text-muted hover:bg-surface-tertiary hover:text-ink-800"
              title="Close find (Esc)"
              onClick={() => setFindOpen(false)}
            >
              ?
            </button>
          </div>
        ) : null}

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
              setChangeMarks(null);
              setFlashActive(false);
              setGhostsVisible(false);
            }}
            onContextMenu={(event) => {
              const target = event.currentTarget;
              if (target.selectionEnd - target.selectionStart < 2) return;
              event.preventDefault();
              setSelection({ start: target.selectionStart, end: target.selectionEnd });
            }}
            className="absolute inset-0 resize-none overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-words bg-transparent py-3 pl-3 pr-3 font-mono text-[12px] leading-5 text-ink-900 focus:outline-none"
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
            className="absolute inset-0 cursor-text overflow-y-auto overflow-x-hidden py-3 pr-3 font-mono text-[12px] leading-5 text-ink-900"
          >
            {lines.map((line, index) => {
              const added = changeMarks?.added.includes(index) ?? false;
              const removedMarker = changeMarks?.removed.includes(index) ?? false;
              const ghostsHere = ghostsVisible
                ? (changeMarks?.ghosts ?? []).filter((ghost) => ghost.at === index)
                : [];
              const lineClass = `file-pane-line relative whitespace-pre-wrap break-words ${
                added ? "diff-added" : removedMarker ? "diff-removed" : ""
              } ${added || removedMarker ? (flashActive ? "diff-on" : "") : ""} ${
                pane.line === index + 1 ? "bg-accent/20 ring-1 ring-accent/50" : ""
              }`;
              return (
                <Fragment key={index}>
                  {ghostsHere.map((ghost, ghostIndex) => (
                    <div
                      key={`ghost-${ghostIndex}`}
                      data-line=""
                      data-glow="removed"
                      data-glow-active={flashActive ? "true" : "false"}
                      className={`file-pane-line file-pane-ghost relative whitespace-pre-wrap break-words ${
                        flashActive ? "diff-on" : ""
                      }`}
                    >
                      {ghost.text || " "}
                    </div>
                  ))}
                  <div
                    data-line={index + 1}
                    data-glow={added ? "added" : removedMarker ? "removed" : undefined}
                    data-glow-active={flashActive ? "true" : "false"}
                    className={lineClass}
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
                    {(() => {
                      const hits = matchesByLine.get(index);
                      if (!hits || hits.length === 0) {
                        if (highlightedLines?.[index]) {
                          return <span className="file-code" dangerouslySetInnerHTML={{ __html: highlightedLines[index]! }} />;
                        }
                        return line || " ";
                      }
                      const parts: ReactNode[] = [];
                      let cursor = 0;
                      for (const hit of hits) {
                        if (hit.start > cursor) parts.push(line.slice(cursor, hit.start));
                        parts.push(
                          <mark
                            key={hit.index}
                            data-file-match={hit.index}
                            className={`rounded-sm ${
                              hit.index === activeMatch ? "bg-accent/50 text-ink-900" : "bg-accent/20 text-ink-900"
                            }`}
                          >
                            {line.slice(hit.start, hit.end)}
                          </mark>,
                        );
                        cursor = hit.end;
                      }
                      if (cursor < line.length) parts.push(line.slice(cursor));
                      return parts;
                    })()}
                    {findHexColors(line).map((token) => (
                      <input
                        key={`${token.start}:${token.raw}`}
                        type="color"
                        value={token.hex6}
                        title={`Edit color ${token.raw}`}
                        aria-label={`Edit color ${token.raw}`}
                        data-color-picker={token.raw}
                        className="file-color-swatch"
                        onClick={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                        onChange={(event) => editColor(index, token.start, event.target.value)}
                      />
                    ))}
                  </div>
                </Fragment>
              );
            })}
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
