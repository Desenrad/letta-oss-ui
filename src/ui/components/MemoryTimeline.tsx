import { useEffect, useState } from "react";
import type { MemoryCommit } from "../types";
import { RefreshIcon } from "./icons";

function when(timestamp: number): string {
  if (!timestamp) return "unknown time";
  return new Date(timestamp).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Everything an agent has changed or learned, read from the memory folder's own
 * git history. One commit per change, newest first, with the files it touched.
 *
 * Rendered as a column beside the file view rather than a modal, so history is
 * readable while the file it belongs to stays on screen.
 */
export function MemoryTimeline({ agentId, refreshKey = 0 }: { agentId: string; refreshKey?: number }) {
  const [commits, setCommits] = useState<MemoryCommit[] | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 10_000);
    return () => window.clearInterval(timer);
  }, [agentId]);

  useEffect(() => {
    let cancelled = false;
    window.bridge
      .listMemoryLog(agentId, 150)
      .then((log) => {
        if (!cancelled) setCommits(log);
      })
      .catch(() => {
        if (!cancelled) setCommits([]);
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, refreshKey, tick]);

  return (
    <aside className="flex w-72 shrink-0 flex-col border-r border-border">
      <div className="flex items-baseline justify-between gap-2 px-3.5 py-2.5">
        <h2 className="text-sm font-semibold">Timeline</h2>
        <div className="flex items-center gap-1.5">
          {commits?.length ? (
            <span className="text-[10px] tabular-nums text-muted">{commits.length}</span>
          ) : null}
          <button
            type="button"
            title="Refresh memory history"
            onClick={() => setTick((value) => value + 1)}
            className="rounded p-0.5 text-muted hover:bg-surface-tertiary hover:text-ink-700"
          >
            <RefreshIcon className="h-3 w-3" />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-3">
        {commits === null ? (
          <p className="py-6 text-center text-xs text-muted">reading history…</p>
        ) : commits.length === 0 ? (
          <p className="px-1 py-6 text-center text-xs text-muted">
            No history yet. The memory folder has to be a git repository, which the local
            backend and the cloud projection both are.
          </p>
        ) : (
          <ol className="relative ml-2 flex flex-col gap-3 border-l border-border pl-3">
            {commits.map((commit) => (
              <li key={commit.sha} className="relative">
                <span className="absolute -left-[17px] top-1.5 h-2 w-2 rounded-full border border-border bg-surface" />
                <div className="truncate text-xs text-ink-800" title={commit.message || ""}>
                  {commit.message || "(no message)"}
                </div>
                <div className="text-[10px] tabular-nums text-muted">{when(commit.timestamp)}</div>
                {commit.files?.length ? (
                  <p className="mt-0.5 truncate font-mono text-[10px] text-muted">
                    {commit.files.slice(0, 3).join(" · ")}
                    {commit.files.length > 3 ? ` · +${commit.files.length - 3}` : ""}
                  </p>
                ) : null}
              </li>
            ))}
          </ol>
        )}
      </div>
    </aside>
  );
}
