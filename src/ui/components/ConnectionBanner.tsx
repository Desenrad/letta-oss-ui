/* Top recovery banner for dropped backend connections: auto-retry status, Retry now, Settings and copy diagnostics. */
import { useState } from "react";
import { useAppStore } from "../store";
import { copyText } from "../lib/clipboard";

/** Persistent recovery banner shown when the backend connection drops. */
export function ConnectionBanner() {
  const connection = useAppStore((state) => state.connection);
  const recovering = useAppStore((state) => state.connectionRecovering);
  const attempts = useAppStore((state) => state.connectionAttempts);
  const reconnect = useAppStore((state) => state.reconnect);
  const openSettings = useAppStore((state) => state.openSettings);
  const [copied, setCopied] = useState(false);
  if (connection?.status !== "error") return null;
  const diagnostics = [
    `Backend connection error: ${connection.error ?? "unknown"}`,
    `Backend: ${connection.backend ?? "unknown"}`,
    `Auto-retry attempts: ${attempts}/3`,
  ].filter(Boolean).join("\n");
  return (
    <div className="fixed left-1/2 top-3 z-[60] flex w-[min(92vw,760px)] -translate-x-1/2 items-start gap-3 rounded-xl border border-error/55 bg-[#1d222b]/95 px-3 py-2 text-xs text-white shadow-elevated backdrop-blur">
      <span className="mt-1 h-2 w-2 shrink-0 animate-pulse rounded-full bg-error" />
      <div className="min-w-0 flex-1 select-text">
        <div className="font-semibold">Backend connection lost</div>
        <div className="mt-0.5 break-words text-white/70">{connection.error}</div>
        <div className="mt-0.5 text-[11px] text-white/50">
          {recovering ? `Reconnecting automatically (attempt ${attempts} of 3)...` : "Automatic retries paused. Retry now or check Settings."}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
        <button type="button" className="rounded-md border border-accent/50 bg-accent/15 px-2 py-1 text-[11px] font-medium text-accent hover:bg-accent/25" onClick={reconnect}>
          Retry now
        </button>
        <button type="button" className="rounded-md border border-border bg-surface-secondary px-2 py-1 text-[11px] text-ink-800 hover:bg-surface-tertiary" onClick={() => openSettings("connection")}>
          Settings
        </button>
        <button
          type="button"
          className="rounded-md border border-border bg-surface-secondary px-2 py-1 text-[11px] text-ink-800 hover:bg-surface-tertiary"
          onClick={() => {
            void copyText(diagnostics).then((ok) => {
              if (!ok) return;
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1400);
            });
          }}
        >
          {copied ? "copied" : "Copy error"}
        </button>
      </div>
    </div>
  );
}