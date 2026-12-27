import { useEffect, useState } from "react";
import { useAppStore } from "../store";
import type { SupervisorState } from "../types";

function elapsedLabel(state: SupervisorState, now: number): string {
  const seconds = Math.max(0, Math.round((now - state.startedAt) / 1000));
  const mins = Math.floor(seconds / 60);
  return `${mins}m ${String(seconds % 60).padStart(2, "0")}s`;
}

function statusLabel(state: SupervisorState): string {
  switch (state.status) {
    case "running":
      return "Running";
    case "continuing":
      return "Continuing";
    case "completed":
      return "Complete";
    case "stopped":
      return "Stopped";
    case "stalled":
      return "Stalled";
    case "blocked":
      return "Blocked";
    case "paused":
      return "Paused";
    case "failed":
      return "Failed";
  }
}

/**
 * Harness-level long-run status bar. Shows that the supervisor is driving a
 * research or long-task run, the concrete gates it is checking, and lets the
 * user stop, resume, dismiss, or inspect the plan workspace.
 */
export function SupervisorBar({ conversationId }: { conversationId: string | null }) {
  const supervisor = useAppStore((state) =>
    conversationId ? state.supervisors[conversationId] : undefined,
  );
  const refreshSupervisor = useAppStore((state) => state.refreshSupervisor);
  const stopSupervisor = useAppStore((state) => state.stopSupervisor);
  const resumeSupervisor = useAppStore((state) => state.resumeSupervisor);
  const dismissSupervisor = useAppStore((state) => state.dismissSupervisor);
  const [expanded, setExpanded] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!conversationId) return;
    void refreshSupervisor(conversationId);
  }, [conversationId, refreshSupervisor]);

  const active = supervisor?.status === "running" || supervisor?.status === "continuing";
  useEffect(() => {
    if (!supervisor) return;
    setNow(Date.now());
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active, supervisor?.conversationId, supervisor?.status]);

  if (!conversationId || !supervisor) return null;

  const modeLabel = supervisor.mode === "research" ? "Research supervisor" : "Long-run supervisor";
  const statusTone =
    supervisor.status === "completed"
      ? "text-success border-success/35 bg-success/10"
      : supervisor.status === "stalled" ||
          supervisor.status === "blocked" ||
          supervisor.status === "failed"
        ? "text-error border-error/35 bg-error/10"
        : supervisor.status === "paused" || supervisor.status === "stopped"
          ? "text-warning border-warning/35 bg-warning/10"
          : "text-accent border-accent/35 bg-accent/10";
  const turnPercent =
    supervisor.maxTurns > 0 ? Math.min(100, Math.round((supervisor.turnsCompleted / supervisor.maxTurns) * 100)) : 0;
  const research = supervisor.research;
  const canResume = ["paused", "stalled", "blocked", "stopped", "failed"].includes(supervisor.status);

  return (
    <div className="shrink-0 border-b border-border bg-surface/95">
      <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-1.5 px-6 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
          <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${statusTone}`}>
            {active ? (
              <span
                aria-hidden="true"
                className="inline-block h-2.5 w-2.5 animate-spin rounded-full border-2 border-current/25 border-t-current"
              />
            ) : (
              <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />
            )}
            {statusLabel(supervisor)}
          </span>
          <span className="font-semibold text-ink-800">{modeLabel}</span>
          <span className="tabular-nums text-muted">
            Turn {supervisor.turnsCompleted}/{supervisor.maxTurns}
          </span>
          <span className="tabular-nums text-muted">· {elapsedLabel(supervisor, now)}</span>
          {supervisor.mode === "research" ? (
            <span className="hidden tabular-nums text-muted sm:inline">
              · queries {research?.queries.length ?? 0} · full reads {research?.pages.length ?? 0} · sources{" "}
              {research?.urls.length ?? 0}
            </span>
          ) : null}
          <span className="min-w-0 flex-1 truncate text-muted" title={supervisor.message}>
            · {supervisor.message}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            {active ? (
              <button
                type="button"
                onClick={() => void stopSupervisor(conversationId)}
                className="rounded-md border border-border px-2 py-0.5 text-[11px] font-medium text-ink-800 hover:border-error/50 hover:bg-error/10"
              >
                Stop run
              </button>
            ) : null}
            {canResume && !active ? (
              <button
                type="button"
                onClick={() => void resumeSupervisor(conversationId)}
                className="rounded-md border border-accent/40 bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/15"
              >
                Resume
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setExpanded((value) => !value)}
              className="rounded-md border border-border px-2 py-0.5 text-[11px] text-muted hover:bg-surface-tertiary hover:text-ink-800"
            >
              {expanded ? "Hide details" : "Details"}
            </button>
            {!active ? (
              <button
                type="button"
                onClick={() => void dismissSupervisor(conversationId)}
                className="rounded-md border border-border px-2 py-0.5 text-[11px] text-muted hover:bg-surface-tertiary hover:text-ink-800"
              >
                Dismiss
              </button>
            ) : null}
          </div>
        </div>
        <div className="h-1 w-full overflow-hidden rounded-full bg-surface-tertiary">
          <div
            className={`h-full rounded-full transition-[width] duration-500 ${
              supervisor.status === "completed"
                ? "bg-success"
                : supervisor.status === "stalled" ||
                    supervisor.status === "blocked" ||
                    supervisor.status === "failed"
                  ? "bg-error"
                  : "bg-accent"
            }`}
            style={{ width: `${Math.max(4, turnPercent)}%` }}
          />
        </div>
        {expanded ? (
          <div className="grid gap-2 rounded-lg border border-border bg-surface-secondary p-2.5 text-[11px] text-ink-700 sm:grid-cols-2">
            <div className="min-w-0">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted">
                Plan ({supervisor.planDone}/{supervisor.planTotal})
              </div>
              {supervisor.planItems && supervisor.planItems.length > 0 ? (
                <ul className="grid gap-1">
                  {supervisor.planItems.map((item, index) => (
                    <li key={`${index}:${item.text}`} className="flex gap-1.5">
                      <span className={item.done ? "text-success" : "text-muted-light"}>
                        {item.done ? "[x]" : "[ ]"}
                      </span>
                      <span className={item.done ? "text-muted line-through" : ""}>{item.text}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted">No checklist items in PLAN.md.</p>
              )}
            </div>
            <div className="min-w-0">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted">
                Harness gates
              </div>
              {supervisor.verifier?.checks.length ? (
                <ul className="grid gap-1">
                  {supervisor.verifier.checks.map((check) => (
                    <li key={check.name} className="flex gap-1.5">
                      <span className={check.ok ? "text-success" : "text-warning"}>
                        {check.ok ? "ok" : "open"}
                      </span>
                      <span className="min-w-0">
                        <strong className="font-medium text-ink-800">{check.name}:</strong> {check.detail}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted">Gates are checked after the first turn completes.</p>
              )}
              <div className="mt-2 grid gap-0.5 text-[10px] text-muted">
                <span className="truncate" title={supervisor.planPath}>
                  Plan: {supervisor.planPath}
                </span>
                <span className="truncate" title={supervisor.progressPath}>
                  Progress: {supervisor.progressPath}
                </span>
                {supervisor.deliverablePath ? (
                  <span className="truncate" title={supervisor.deliverablePath}>
                    Deliverable: {supervisor.deliverablePath}
                  </span>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
