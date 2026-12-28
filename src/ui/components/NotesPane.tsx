/*
 * Per-chat notes notepad (right side of the chat row, below the locked
 * header): preview/edit toggle, autosave after typing pauses, polls for agent
 * rewrites via setNotes, optional markdown/obsidian rendering. Height is 100%
 * of the chat row (no header offset).
 */
// The per-chat notepad. Both sides write here: the user types, and the agent
// reads it (it is sent with every turn) and can rewrite it with setNotes.
// One panel per conversation: switching chats switches notes.
import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";
import MDContent from "../render/markdown";
import { CloseIcon, PinIcon } from "./icons";
import { SplitHandle } from "./SplitHandle";
import { obsidianToMarkdown } from "../lib/notesFormat";
import { diffLineHighlights } from "../lib/textDiff";
import { reportGlow } from "../lib/glowDebug";

/** How long typing pauses before the notes are written to disk. */
const SAVE_DELAY_MS = 600;

export function NotesPane({ conversationId }: { conversationId: string }) {
  const text = useAppStore((state) => state.notes[conversationId] ?? "");
  const saveNotes = useAppStore((state) => state.saveNotes);
  const loadNotes = useAppStore((state) => state.loadNotes);
  const toggleNotes = useAppStore((state) => state.toggleNotes);
  const width = useAppStore((state) => state.notesWidth);
  const setWidth = useAppStore((state) => state.setNotesWidth);
  // Local while typing, so a keystroke never waits on the round trip. Keyed on
  // the chat and the saved text, so a switch or an agent rewrite starts fresh:
  // the component is remounted per conversation (key={activeId}), so a plain
  // useState initializer adopts each new saved text without an effect.
  const [draft, setDraft] = useState(text);
  // Default to formatted preview; notes load asynchronously after mount, so
  // deciding from the initial empty text left the pane stuck in raw Markdown.
  const [view, setView] = useState<"preview" | "edit">("preview");
  const [lastSaved, setLastSaved] = useState({ conversationId, text });
  const [flash, setFlash] = useState<{ added: number[]; removed: number[] } | null>(null);
  const [flashActive, setFlashActive] = useState(true);
  const previousTextRef = useRef(text);
  const glowTimerRef = useRef<number | null>(null);
  const cleanupTimerRef = useRef<number | null>(null);
  useEffect(() => {
    const previous = previousTextRef.current;
    if (previous === text) return;
    previousTextRef.current = text;
    const diff = diffLineHighlights(previous, text);
    if (diff.added.length === 0 && diff.removed.length === 0) return;
    setFlash({ added: diff.added, removed: diff.removed });
    const startingGlow = glowTimerRef.current === null && cleanupTimerRef.current === null;
    reportGlow({
      source: "notes",
      phase: startingGlow ? "show" : "update",
      added: diff.added.length,
      removed: diff.removed.length,
      active: startingGlow || glowTimerRef.current !== null,
      target: conversationId,
    });
    // One glow for the first change: hold 5 seconds, then fade for 0.85s.
    // Further writes during that window update the changed blocks but do not
    // restart the timer or replay the glow.
    if (startingGlow) {
      setFlashActive(true);
      glowTimerRef.current = window.setTimeout(() => {
        glowTimerRef.current = null;
        setFlashActive(false);
        reportGlow({
          source: "notes",
          phase: "fade",
          added: diff.added.length,
          removed: diff.removed.length,
          active: false,
          target: conversationId,
        });
        cleanupTimerRef.current = window.setTimeout(() => {
          cleanupTimerRef.current = null;
          setFlash(null);
          reportGlow({
            source: "notes",
            phase: "clear",
            added: 0,
            removed: 0,
            active: false,
            target: conversationId,
          });
        }, 850);
      }, 5_000);
    }
  }, [text, conversationId]);
  useEffect(() => {
    return () => {
      if (glowTimerRef.current !== null) window.clearTimeout(glowTimerRef.current);
      if (cleanupTimerRef.current !== null) window.clearTimeout(cleanupTimerRef.current);
    };
  }, []);
  if (lastSaved.conversationId !== conversationId || lastSaved.text !== text) {
    setLastSaved({ conversationId, text });
    setDraft(text);
  }

  useEffect(() => {
    if (draft === text) return;
    const timer = window.setTimeout(() => void saveNotes(conversationId, draft), SAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [draft, text, conversationId, saveNotes]);

  // The agent writes notes through its setNotes tool in the main process; the
  // runtime pushes notes.updated immediately, and this sub-second poll is only
  // a fallback for external edits.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (draft === text) void loadNotes(conversationId, true);
    }, 700);
    return () => window.clearInterval(timer);
  }, [conversationId, draft, text, loadNotes]);

  return (
    <div
      className="relative z-40 flex min-h-0 shrink-0"
      style={{ width: `${(width * 100).toFixed(2)}%`, height: "100%" }}
    >
      <SplitHandle value={width} onChange={setWidth} nested />
      <section className="flex h-full min-w-0 min-h-0 flex-1 flex-col border-l border-border bg-surface">
        <header className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3">
          <PinIcon className="h-3.5 w-3.5 text-accent" />
          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">Notes</span>
          <span className="min-w-0 flex-1 truncate text-[10px] text-muted-light" title="Projects and unfinished tasks in this chat. One section per project; sent with every turn.">
            projects &amp; tasks
          </span>
          <div className="flex items-center rounded-md border border-border bg-surface-secondary p-0.5 text-[10px]">
            <button
              type="button"
              onClick={() => setView("preview")}
              className={`rounded px-1.5 py-0.5 ${view === "preview" ? "bg-accent/15 font-medium text-accent" : "text-muted hover:text-ink-800"}`}
              title="Formatted notes preview"
            >
              Preview
            </button>
            <button
              type="button"
              onClick={() => setView("edit")}
              className={`rounded px-1.5 py-0.5 ${view === "edit" ? "bg-accent/15 font-medium text-accent" : "text-muted hover:text-ink-800"}`}
              title="Edit markdown source"
            >
              Edit
            </button>
          </div>
          <button
            type="button"
            className="rounded p-0.5 text-muted hover:text-ink-800"
            onClick={() => void toggleNotes(conversationId)}
            aria-label="Close notes"
            title="Close (unpins it; the notes stay saved)"
          >
            <CloseIcon className="h-3.5 w-3.5" />
          </button>
        </header>
        {view === "preview" ? (
          <div
            data-glow-source="notes"
            data-glow-active={flashActive && flash ? "true" : "false"}
            className={`notes-preview min-h-0 flex-1 overflow-y-auto px-4 py-3 text-[13px] leading-relaxed text-ink-800 ${
              flashActive && flash ? "notes-flash-on" : ""
            }`}
          >
            {draft.trim() ? (
              <MDContent
                text={obsidianToMarkdown(draft)}
                diff={flash ? { added: flash.added, removed: flash.removed } : undefined}
              />
            ) : (
              <p className="text-xs text-muted">
                No notes yet. Click <strong>Edit</strong> to write notes in Markdown (headings, bullets,
                checklists, tables, [[wiki links]] and Obsidian callouts).
              </p>
            )}
          </div>
        ) : (
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={"Projects and unfinished tasks for this chat.\nUse ## sections, one per project: objective, progress, next steps.\nPreserve existing sections; research notepads belong in memory files."}
            spellCheck={false}
            className="min-h-0 flex-1 resize-none bg-transparent px-3 py-2 font-mono text-[12px] leading-5 text-ink-800 outline-none placeholder:text-muted-light"
          />
        )}
      </section>
    </div>
  );
}
