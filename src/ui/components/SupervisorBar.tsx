import { useEffect, useMemo, useState } from "react";
import { useDesignPreview, type PreviewSupervisorSelection } from "../lib/designPreview";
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


function previewSupervisorState(
  selection: PreviewSupervisorSelection,
  conversationId: string | null,
): SupervisorState | null {
  if (!selection) return null;
  const startedAt = Date.now() - 6 * 60_000 - 16_000;
  const research = selection.mode === "research";
  return {
    conversationId: conversationId ?? "preview",
    mode: selection.mode,
    status: selection.status,
    goal: research
      ? "Design preview: research the local LLM hardware options"
      : "Design preview: long-running build task",
    cwd: "E:\\preview",
    workspace: "E:\\preview\\.letta\\runs\\preview",
    planPath: "E:\\preview\\.letta\\runs\\preview\\PLAN.md",
    progressPath: "E:\\preview\\.letta\\runs\\preview\\PROGRESS.md",
    deliverablePath: research ? "E:\\preview\\report.md" : "E:\\preview\\STATE.md",
    startedAt,
    updatedAt: Date.now(),
    turnsCompleted: selection.status === "completed" ? 6 : 3,
    maxTurns: 24,
    maxMinutes: 480,
    message: {
      running: "Long-task supervisor active; will auto-continue until the plan and deliverable are verified.",
      continuing: "Continuing to turn 4/24 (verify the remaining checklist items).",
      completed: "Verified complete after 6 turns.",
      stopped: "Stopped by the user. Plan and progress files remain in the run workspace.",
      stalled: "Stopped: no new evidence or artifact changes for two consecutive turns.",
      blocked: "Agent reported it is blocked on something only the user can provide.",
      paused: "Paused after app restart; resume to continue the run.",
      failed: "Turn failed: The model provider closed the connection.",
    }[selection.status],
    planDone: selection.status === "completed" ? 7 : 3,
    planTotal: 7,
    planItems: [
      { text: "Investigate camera, ship, projectile render code", done: true },
      { text: "Fix 6DOF flight + chase camera", done: true },
      { text: "Rework projectiles and VFX", done: true },
      { text: "Redesign player and enemy ships", done: selection.status === "completed" },
      { text: "Run integrated verification", done: selection.status === "completed" },
      { text: "Capture screenshots and checkpoint", done: selection.status === "completed" },
      { text: "Final report", done: selection.status === "completed" },
    ],
    verifier: {
      ok: selection.status === "completed",
      reasons: selection.status === "completed" ? [] : ["plan: 3/7 checked in PLAN.md", "deliverable: not checked yet"],
      checks: [
        { name: "plan", ok: selection.status === "completed", detail: selection.status === "completed" ? "7/7 checked in PLAN.md" : "3/7 checked in PLAN.md" },
        { name: "deliverable", ok: selection.status === "completed", detail: selection.status === "completed" ? "deliverable exists (2,373 bytes)" : "deliverable not checked yet" },
      ],
    },
    research: research
      ? { queries: ["qwen4 vram", "strata launch flags", "16gb local llm benchmarks"], pages: ["https://example.test/a", "https://example.test/b"], urls: ["https://example.test/a", "https://example.test/b", "https://example.test/c"] }
      : { queries: [], pages: [], urls: [] },
    noProgress: 0,
  };
}

/**
 * Harness-level long-run status bar. Shows that the supervisor is driving a
 * research or long-task run, the concrete gates it is checking, and lets the
 * user stop, resume, dismiss, or inspect the plan workspace.
 */
export function SupervisorBar({ conversationId }: { conversationId: string | null }) {
  const storedSupervisor = useAppStore((state) =>
    conversationId ? state.supervisors[conversationId] : undefined,
  );
  const previewSelection = useDesignPreview((state) => state.supervisor);
  const previewSupervisor = useMemo(
    () => previewSupervisorState(previewSelection, conversationId),
    [conversationId, previewSelection],
  );
  const supervisor = previewSupervisor ?? storedSupervisor;
  const isPreview = Boolean(previewSupervisor);
  const refreshSupervisor = useAppStore((state) => state.refreshSupervisor);
  const stopSupervisor = useAppStore((state) => state.stopSupervisor);
  const resumeSupervisor = useAppStore((state) => state.resumeSupervisor);
  const dismissSupervisor = useAppStore((state) => state.dismissSupervisor);
  const [expanded, setExpanded] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!conversationId || isPreview) return;
    void refreshSupervisor(conversationId);
  }, [conversationId, isPreview, refreshSupervisor]);

  const active = supervisor?.status === "running" || supervisor?.status === "continuing";
  useEffect(() => {
    if (!supervisor) return;
    setNow(Date.now());
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active, supervisor?.conversationId, supervisor?.status]);

  if ((!conversationId && !isPreview) || !supervisor) return null;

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
  const previewNotice = () =>
    useAppStore.getState().setNotice("Design preview only", "info", "Toggle it off in Developer -> Preview UI.");
  const handleStop = () => (isPreview ? previewNotice() : conversationId ? void stopSupervisor(conversationId) : undefined);
  const handleResume = () => (isPreview ? previewNotice() : conversationId ? void resumeSupervisor(conversationId) : undefined);
  const handleDismiss = () => (isPreview ? previewNotice() : conversationId ? void dismissSupervisor(conversationId) : undefined);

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
                onClick={handleStop}
                className="rounded-md border border-border px-2 py-0.5 text-[11px] font-medium text-ink-800 hover:border-error/50 hover:bg-error/10"
              >
                Stop run
              </button>
            ) : null}
            {canResume && !active ? (
              <button
                type="button"
                onClick={handleResume}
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
                onClick={handleDismiss}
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
