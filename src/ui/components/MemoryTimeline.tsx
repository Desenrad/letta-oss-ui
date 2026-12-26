/* Memory file history UI: commit timeline, per-commit diffs and restore/view actions. */
import { useEffect, useMemo, useState } from "react";
import { relativeTime } from "../lib/format";
import type { MemoryCommit, MemoryCommitDiff, MemoryDiffFile } from "../types";
import { RefreshIcon, Spinner } from "./icons";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const CELL_COLORS = ["#22222e", "#3a3270", "#5645ae", "#7a65e6", "#b6a6ff"];

function when(timestamp: number): string {
  if (!timestamp) return "unknown time";
  return new Date(timestamp).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function buildHeatmap(commits: MemoryCommit[]) {
  const counts = new Map<string, number>();
  for (const commit of commits) {
    if (!commit.timestamp) continue;
    const key = dayKey(new Date(commit.timestamp));
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = new Date(today);
  start.setMonth(start.getMonth() - 6);
  // Back up to Monday so the grid rows read Mon..Sun like the web app.
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  const weeks: Array<{ start: Date; days: Array<{ key: string; count: number | null }>; label: string }> = [];
  const cursor = new Date(start);
  let lastMonth = -1;
  while (cursor <= today) {
    const days: Array<{ key: string; count: number | null }> = [];
    for (let offset = 0; offset < 7; offset += 1) {
      const day = new Date(cursor);
      day.setDate(cursor.getDate() + offset);
      if (day > today) {
        days.push({ key: dayKey(day), count: null });
      } else {
        const key = dayKey(day);
        days.push({ key, count: counts.get(key) ?? 0 });
      }
    }
    const month = cursor.getMonth();
    weeks.push({ start: new Date(cursor), days, label: month !== lastMonth ? MONTHS[month] ?? "" : "" });
    lastMonth = month;
    cursor.setDate(cursor.getDate() + 7);
  }
  let total = 0;
  for (const [key, value] of counts) {
    if (key >= dayKey(start) && key <= dayKey(today)) total += value;
  }
  return { weeks, total };
}

function level(count: number | null): number {
  if (!count) return 0;
  if (count === 1) return 1;
  if (count <= 3) return 2;
  if (count <= 6) return 3;
  return 4;
}

function DiffFile({ file }: { file: MemoryDiffFile }) {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-surface-secondary">
      <div className="flex items-center gap-2 border-b border-border px-4 py-2">
        <span className="min-w-0 flex-1 break-all font-mono text-xs font-medium text-ink-900">
          {file.path}
        </span>
        {file.oldPath && file.oldPath !== file.path ? (
          <span className="shrink-0 font-mono text-[10px] text-muted">from {file.oldPath}</span>
        ) : null}
        <span className="shrink-0 rounded-full border border-border px-1.5 py-0.5 font-mono text-[9px] uppercase text-muted">
          {file.status}
        </span>
      </div>
      <div className="max-h-[60vh] overflow-auto py-1 font-mono text-[11px] leading-5">
        {file.lines.map((line, index) => {
          if (line.kind === "hunk") {
            return (
              <div key={index} className="whitespace-pre-wrap break-words bg-accent/10 px-3 py-0.5 text-[10px] text-muted">
                {line.text}
              </div>
            );
          }
          const tone =
            line.kind === "add"
              ? "bg-success/15"
              : line.kind === "del"
                ? "bg-error/15"
                : "";
          const sign = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
          return (
            <div key={index} className={`flex min-w-max ${tone}`}>
              <span className="w-11 shrink-0 select-none border-r border-border/60 px-2 text-right tabular-nums text-muted-light">
                {line.oldNumber ?? ""}
              </span>
              <span className="w-11 shrink-0 select-none border-r border-border/60 px-2 text-right tabular-nums text-muted-light">
                {line.newNumber ?? ""}
              </span>
              <span
                className={`w-5 shrink-0 select-none text-center ${
                  line.kind === "add" ? "text-success" : line.kind === "del" ? "text-error" : "text-transparent"
                }`}
              >
                {sign}
              </span>
              <span className="whitespace-pre-wrap break-words pr-4 text-ink-800">{line.text || " "}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Everything an agent has changed or learned, read from the memory folder's own
 * git history, laid out like the Letta web app's "Recent memory changes" view:
 * a six-month activity heatmap, a commit timeline, and the selected diff.
 */
export function MemoryTimeline({ agentId, refreshKey = 0 }: { agentId: string; refreshKey?: number }) {
  const [commits, setCommits] = useState<MemoryCommit[] | null>(null);
  const [selectedSha, setSelectedSha] = useState<string | null>(null);
  const [diff, setDiff] = useState<MemoryCommitDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 10_000);
    return () => window.clearInterval(timer);
  }, [agentId]);

  useEffect(() => {
    let cancelled = false;
    window.bridge
      .listMemoryLog(agentId, 300)
      .then((log) => {
        if (cancelled) return;
        setCommits(log);
        setSelectedSha((current) => {
          if (current && log.some((commit) => commit.sha === current)) return current;
          return log[0]?.sha ?? null;
        });
      })
      .catch(() => {
        if (!cancelled) {
          setCommits([]);
          setSelectedSha(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, refreshKey, tick]);

  useEffect(() => {
    if (!agentId || !selectedSha) {
      setDiff(null);
      return;
    }
    let cancelled = false;
    setDiffLoading(true);
    window.bridge
      .memoryCommitDiff(agentId, selectedSha)
      .then((result) => {
        if (!cancelled) setDiff(result);
      })
      .catch(() => {
        if (!cancelled) setDiff({ sha: selectedSha, files: [] });
      })
      .finally(() => {
        if (!cancelled) setDiffLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, selectedSha, refreshKey]);

  const { weeks, total } = useMemo(() => buildHeatmap(commits ?? []), [commits]);
  const selected = commits?.find((commit) => commit.sha === selectedSha) ?? null;

  const copySha = () => {
    if (!selected) return;
    void navigator.clipboard.writeText(selected.sha);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
      <div className="shrink-0 border-b border-border px-6 pb-3 pt-4">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold text-ink-900">Recent memory changes</h2>
          <span
            className="flex h-4 w-4 items-center justify-center rounded-full border border-border text-[9px] text-muted"
            title="Commits to this agent's memory git repository over the last 6 months"
          >
            i
          </span>
          <button
            type="button"
            title="Refresh memory history"
            onClick={() => setTick((value) => value + 1)}
            className="ml-auto rounded p-1 text-muted hover:bg-surface-tertiary hover:text-ink-700"
          >
            <RefreshIcon className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
          <div className="flex shrink-0 flex-col gap-[3px] pr-1 pt-[18px] font-mono text-[9px] leading-3 text-muted">
            {["Mon", "", "Wed", "", "Fri", "", ""].map((label, index) => (
              <span key={index} className="h-3 leading-3">{label}</span>
            ))}
          </div>
          <div className="inline-flex min-w-max flex-col">
            <div className="flex gap-[3px]">
              {weeks.map((week, index) => (
                <div key={index} className="relative h-[17px] w-3 shrink-0">
                  {week.label ? (
                    <span className="absolute left-0 top-0 font-mono text-[10px] text-muted">{week.label}</span>
                  ) : null}
                </div>
              ))}
            </div>
            <div className="flex gap-[3px]">
              {weeks.map((week, weekIndex) => (
                <div key={weekIndex} className="flex flex-col gap-[3px]">
                  {week.days.map((day, dayIndex) => (
                    <span
                      key={dayIndex}
                      title={`${day.key}: ${day.count ?? 0} change${(day.count ?? 0) === 1 ? "" : "s"}`}
                      className="h-3 w-3 rounded-[3px]"
                      style={{
                        background: day.count === null ? "transparent" : CELL_COLORS[level(day.count)],
                        opacity: day.count === null ? 0.25 : 1,
                      }}
                    />
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="mt-2 flex items-center justify-between gap-3 text-[11px] text-muted">
          <span>{total.toLocaleString()} changes in the last 6 months</span>
          <span className="flex items-center gap-1.5">
            Less
            {CELL_COLORS.map((color) => (
              <span key={color} className="h-3 w-3 rounded-[3px]" style={{ background: color }} />
            ))}
            More
          </span>
        </div>
      </div>

      {commits === null ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner className="h-5 w-5 text-muted" />
        </div>
      ) : commits.length === 0 ? (
        <p className="px-6 py-10 text-center text-sm text-muted">
          No history yet. The memory folder has to be a git repository, which the local backend and
          the cloud projection both are.
        </p>
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="w-80 shrink-0 overflow-y-auto border-r border-border px-3 py-3">
            <div className="ml-2 flex flex-col gap-1 border-l border-border pl-3">
              {commits.map((commit) => {
                const active = commit.sha === selectedSha;
                return (
                  <button
                    key={commit.sha}
                    type="button"
                    onClick={() => setSelectedSha(commit.sha)}
                    className={`relative w-full rounded-lg px-3 py-2 text-left transition-colors ${
                      active ? "bg-accent/12" : "hover:bg-surface-tertiary/60"
                    }`}
                  >
                    <span
                      className={`absolute -left-[18px] top-3.5 h-2.5 w-2.5 rounded-full border ${
                        active
                          ? "border-[#ff8a5c] bg-[#ff8a5c] shadow-[0_0_0_3px_rgba(255,138,92,0.2)]"
                          : "border-border bg-surface"
                      }`}
                    />
                    <span className="block truncate text-sm text-ink-800" title={commit.message}>
                      {commit.message || "(no message)"}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-muted">
                      {relativeTime(commit.timestamp)}
                      {commit.author ? ` ? ${commit.author}` : ""}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {selected ? (
              <>
                <div className="flex shrink-0 items-start gap-3 border-b border-border px-5 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-ink-900" title={selected.message}>
                      {selected.message || "(no message)"}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-muted">
                      <span>{selected.author ?? "unknown author"}</span>
                      <span>?</span>
                      <span>{when(selected.timestamp)}</span>
                      {selected.files?.length ? (
                        <>
                          <span>?</span>
                          <span>
                            {selected.files.length} file{selected.files.length === 1 ? "" : "s"}
                          </span>
                        </>
                      ) : null}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={copySha}
                    title="Copy commit id"
                    className="flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-surface-secondary px-2 py-1 font-mono text-[10px] text-muted hover:text-ink-800"
                  >
                    {copied ? "copied" : selected.sha.slice(0, 10)}
                  </button>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto p-4">
                  {diffLoading ? (
                    <div className="flex justify-center py-10">
                      <Spinner className="h-5 w-5 text-muted" />
                    </div>
                  ) : diff && diff.files.length > 0 ? (
                    <div className="flex flex-col gap-3">
                      {diff.files.map((file) => (
                        <DiffFile key={file.path + (file.oldPath ?? "")} file={file} />
                      ))}
                    </div>
                  ) : (
                    <p className="py-6 text-sm text-muted">
                      This commit changed no file contents (or the diff could not be read).
                    </p>
                  )}
                </div>
              </>
            ) : (
              <div className="p-6 text-sm text-muted">Choose a commit to inspect its diff.</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
