import { useMemo, useState } from "react";
import type { ChatRow } from "../types";
import { CloseIcon } from "./icons";

type Artifact = {
  id: string;
  lang: string;
  code: string;
};

/**
 * The last thing the agent handed over: a fenced code block from its most recent
 * answer. Kept beside the transcript rather than inside it, so a long file does
 * not push the conversation off the screen.
 */
function latestArtifacts(rows: ChatRow[]): Artifact[] {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (!row || row.kind !== "assistant") continue;
    const found: Artifact[] = [];
    const fence = /```([\w+#.-]*)\r?\n([\s\S]*?)```/g;
    let match = fence.exec(row.text);
    while (match) {
      found.push({
        id: `${row.key}:${found.length}`,
        lang: match[1] || "text",
        code: match[2] ?? "",
      });
      match = fence.exec(row.text);
    }
    if (found.length > 0) return found;
  }
  return [];
}

export function ArtifactsPanel({ rows }: { rows: ChatRow[] }) {
  const artifacts = useMemo(() => latestArtifacts(rows), [rows]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [copied, setCopied] = useState(false);

  if (artifacts.length === 0) return null;
  const current = artifacts[Math.min(active, artifacts.length - 1)];
  if (!current) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(!open);
          setCopied(false);
        }}
        className="chip absolute right-4 top-14 z-20 border border-border bg-surface shadow-soft"
        aria-pressed={open}
      >
        {open ? "Hide artifact" : artifacts.length > 1 ? `Artifacts ${artifacts.length}` : "Artifact"}
      </button>

      {open ? (
        <aside className="absolute bottom-0 right-0 top-12 z-20 flex w-[26rem] max-w-[85%] flex-col border-l border-border bg-surface shadow-elevated">
          <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-700">
              {current.lang}
            </span>
            <button
              type="button"
              className="rounded-md px-2 py-1 text-xs text-ink-600 hover:bg-surface-tertiary"
              onClick={() => {
                void navigator.clipboard.writeText(current.code).then(() => setCopied(true));
              }}
            >
              {copied ? "Copied" : "Copy"}
            </button>
            <button
              type="button"
              aria-label="Close artifacts"
              className="rounded-md p-1 text-muted hover:bg-surface-tertiary hover:text-ink-800"
              onClick={() => setOpen(false)}
            >
              <CloseIcon className="h-4 w-4" />
            </button>
          </div>

          {artifacts.length > 1 ? (
            <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-border px-2 py-1.5">
              {artifacts.map((artifact, index) => (
                <button
                  key={artifact.id}
                  type="button"
                  onClick={() => {
                    setActive(index);
                    setCopied(false);
                  }}
                  className={`shrink-0 rounded-md px-2 py-1 font-mono text-[11px] ${
                    index === active
                      ? "bg-surface-tertiary text-ink-900"
                      : "text-muted hover:bg-surface-tertiary"
                  }`}
                >
                  {artifact.lang}
                </button>
              ))}
            </div>
          ) : null}

          <pre className="min-h-0 flex-1 overflow-auto bg-surface-secondary p-3 font-mono text-[11px] leading-relaxed text-ink-800">
            {current.code}
          </pre>
        </aside>
      ) : null}
    </>
  );
}
