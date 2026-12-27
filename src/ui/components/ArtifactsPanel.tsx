/* Tool history panel: lists tool calls with reasons/arguments/status and jumps/highlights the matching transcript row. Rendered as the Tool history pill in the chat header. */
import { useMemo, useState } from "react";
import type { ChatRow } from "../types";
import { describeToolCallParts, firstSentence } from "../lib/format";
import { CloseIcon } from "./icons";

type ToolEntry = {
  key: string;
  name: string;
  detail: string;
  reason: string;
  state: "ok" | "error" | "open";
};

/** Tool-call history for this conversation: what the agent ran and why. */
function collectToolCalls(rows: ChatRow[]): ToolEntry[] {
  const entries: ToolEntry[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (!row || row.kind !== "tool_call") continue;
    let reason = "";
    for (let back = index - 1; back >= 0; back -= 1) {
      const previous = rows[back];
      if (!previous) continue;
      if (previous.kind === "user") break;
      if (previous.kind === "reasoning" || previous.kind === "assistant") {
        const text = (previous.text || "").trim();
        if (text) {
          reason = firstSentence(text, 96);
          if (reason) break;
        }
      }
    }
    const parts = describeToolCallParts(row.toolName, row.toolInput ?? {}, row.result?.content);
    const detail = [parts.label, parts.target].filter(Boolean).join(" ");
    const state = row.result?.isError ? "error" : row.result ? "ok" : "open";
    entries.push({
      key: row.key,
      name: row.toolName,
      detail,
      reason: reason || detail || "No reason recorded before this call",
      state,
    });
  }
  return entries.reverse();
}

export function ArtifactsPanel({ rows }: { rows: ChatRow[] }) {
  const entries = useMemo(() => collectToolCalls(rows), [rows]);
  const [open, setOpen] = useState(false);

  const jumpTo = (key: string) => {
    const target = document.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(key)}"]`);
    if (!target) return;
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    target.classList.add("rounded-xl", "ring-2", "ring-accent/70");
    window.setTimeout(() => {
      target.classList.remove("rounded-xl", "ring-2", "ring-accent/70");
    }, 1600);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className={`inline-flex h-6 shrink-0 items-center rounded-full border px-2.5 text-[11px] font-medium transition-all ${
          open
            ? "border-accent bg-accent/15 text-accent shadow-[0_0_10px_rgba(154,245,220,0.25)]"
            : "border-border bg-surface-secondary/90 text-muted shadow-soft hover:border-accent/50 hover:text-ink-800 hover:shadow-[0_0_10px_rgba(154,245,220,0.18)]"
        }`}
        aria-pressed={open}
        title="Tool history: every tool call in this conversation, why the agent made it, and jump to the call"
      >
        Tool history{entries.length > 0 ? ` ${entries.length}` : ""}
      </button>

      {open ? (
        <aside className="fixed bottom-0 right-0 top-12 z-50 flex w-[min(26rem,92vw)] flex-col border-l border-border bg-surface shadow-elevated">
          <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink-800">
              Tool history
            </span>
            <span className="text-[10px] text-muted-light">{entries.length} calls</span>
            <button
              type="button"
              aria-label="Close tool calls"
              className="rounded-md p-1 text-muted hover:bg-surface-tertiary hover:text-ink-800"
              onClick={() => setOpen(false)}
            >
              <CloseIcon className="h-4 w-4" />
            </button>
          </div>
          {entries.length === 0 ? (
            <p className="px-4 py-6 text-xs text-muted">No tool calls in this conversation yet.</p>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              <ul className="flex flex-col gap-1.5">
                {entries.map((entry) => (
                  <li key={entry.key}>
                    <button
                      type="button"
                      onClick={() => jumpTo(entry.key)}
                      className="flex w-full flex-col gap-0.5 rounded-lg border border-border bg-surface-secondary px-3 py-2 text-left transition-colors hover:border-accent/50 hover:bg-surface-tertiary"
                      title="Jump to this tool call in the chat"
                    >
                      <span className="flex items-center gap-2">
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            entry.state === "error"
                              ? "bg-error"
                              : entry.state === "ok"
                                ? "bg-success"
                                : "bg-warning"
                          }`}
                        />
                        <span className="min-w-0 flex-1 truncate font-mono text-xs font-semibold text-ink-800">
                          {entry.name}
                        </span>
                        {entry.detail ? (
                          <span className="max-w-[45%] truncate font-mono text-[10px] text-muted">
                            {entry.detail}
                          </span>
                        ) : null}
                      </span>
                      <span className="line-clamp-2 pl-3.5 text-[11px] leading-snug text-muted">
                        {entry.reason}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      ) : null}
    </>
  );
}