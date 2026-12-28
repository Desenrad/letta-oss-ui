/* Developer-only error/warning history button under the composer's send side. */
import { useEffect, useRef, useState } from "react";
import type { AppNotice } from "../types";
import { useAppStore } from "../store";
import { CloseIcon } from "./icons";

function formatAt(at?: number): string {
  if (!at) return "";
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function DebugNoticeButton() {
  const diagnostics = useAppStore((state) => state.diagnostics);
  const notices = useAppStore((state) => state.notices);
  const clearDiagnostics = useAppStore((state) => state.clearDiagnostics);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const merged = new Map<number, AppNotice>();
  for (const notice of diagnostics) merged.set(notice.id, notice);
  for (const notice of notices) {
    if (notice.kind === "error" || notice.kind === "warning") {
      merged.set(notice.id, { ...notice, at: notice.at ?? Date.now() });
    }
  }
  const items = [...merged.values()].sort((a, b) => (b.at ?? b.id) - (a.at ?? a.id));

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        aria-label={`Recent errors and warnings (${items.length})`}
        aria-expanded={open}
        title={items.length > 0 ? `${items.length} recent error/warning notice${items.length === 1 ? "" : "s"}` : "Recent errors and warnings"}
        onClick={() => setOpen((value) => !value)}
        className={`relative grid h-7 w-7 place-items-center rounded-md border transition-colors ${
          items.length > 0
            ? "border-error/60 bg-error/10 text-error hover:bg-error/20"
            : "border-border bg-surface-secondary text-muted hover:border-error/40 hover:text-error"
        }`}
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3 2.7 19.2a1 1 0 0 0 .9 1.5h16.8a1 1 0 0 0 .9-1.5Z" />
          <path d="M12 9v5M12 17.2v.1" />
        </svg>
        {items.length > 0 ? (
          <span className="absolute -right-1.5 -top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-error px-1 text-[9px] font-semibold leading-none text-white">
            {items.length > 9 ? "9+" : items.length}
          </span>
        ) : null}
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label="Recent errors and warnings"
          className="absolute bottom-full right-0 z-[80] mb-2 flex w-[380px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-elevated"
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
            <span className="text-xs font-semibold text-ink-900">Errors &amp; warnings</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                className="rounded px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-tertiary hover:text-ink-800"
                onClick={() => clearDiagnostics()}
              >
                Clear
              </button>
              <button
                type="button"
                aria-label="Close errors and warnings"
                className="rounded p-0.5 text-muted hover:bg-surface-tertiary hover:text-ink-800"
                onClick={() => setOpen(false)}
              >
                <CloseIcon className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
          <div className="flex max-h-[320px] flex-col gap-2 overflow-y-auto p-2">
            {items.length === 0 ? (
              <p className="px-2 py-3 text-center text-xs text-muted">No errors or warnings this session.</p>
            ) : (
              items.map((notice) => {
                const warning = notice.kind === "warning";
                return (
                  <div
                    key={notice.id}
                    className={`rounded-lg border bg-surface-secondary px-3 py-2 ${
                      warning ? "border-warning/50" : "border-error/55"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className={`text-[9px] font-semibold uppercase tracking-wide ${warning ? "text-warning" : "text-error"}`}>
                        {warning ? "Warning" : "Error"}
                      </span>
                      <span className="font-mono text-[9px] text-muted">{formatAt(notice.at)}</span>
                    </div>
                    <div className="mt-1 whitespace-pre-wrap break-words text-xs leading-snug text-ink-900">
                      {notice.message}
                    </div>
                    {notice.detail ? (
                      <div className="mt-0.5 whitespace-pre-wrap break-words text-[11px] leading-snug text-muted">
                        {notice.detail}
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
