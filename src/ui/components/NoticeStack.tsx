/* Global toast stack: progress bars, info/done/error notices, copy details and dismiss. */
import { useEffect, useRef, useState } from "react";
import { copyText } from "../lib/clipboard";
import type { AppNotice } from "../types";
import { useAppStore } from "../store";
import { CloseIcon } from "./icons";

/**
 * How long each kind of toast stays. Errors get the longest read, since they
 * are the ones worth acting on; "progress" toasts never expire on their own,
 * because the work they describe is still running.
 */
const NOTICE_TIMEOUT_MS: Record<AppNotice["kind"], number> = {
  info: 4_000,
  progress: 0,
  done: 6_000,
  warning: 10_000,
  error: 10_000,
};

/**
 * Accent per tone, on the dark toast card: a colored edge is enough, since the
 * card is already dark in both themes and a filled tone would fight the text.
 */
const NOTICE_TONE: Record<AppNotice["kind"], string> = {
  info: "border-border",
  progress: "border-accent/50",
  done: "border-success/50",
  warning: "border-warning/60",
  error: "border-error/60",
};

/** The short label above the message, so a glance tells you what happened. */
const NOTICE_LABEL: Record<AppNotice["kind"], string> = {
  info: "",
  progress: "",
  done: "Done",
  warning: "Warning",
  error: "Error",
};

/**
 * One toast. It owns its timer, so a stack of them expires independently: a
 * repeated message re-arms instead of disappearing, and a progress toast stays
 * until the store replaces it with the outcome.
 */
function Toast({ notice }: { notice: AppNotice }) {
  const dismissNotice = useAppStore((state) => state.dismissNotice);
  const timer = useRef<number | undefined>(undefined);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    window.clearTimeout(timer.current);
    const timeout = NOTICE_TIMEOUT_MS[notice.kind];
    if (timeout === 0) return;
    timer.current = window.setTimeout(() => dismissNotice(notice.id), timeout);
    return () => window.clearTimeout(timer.current);
  }, [notice.id, notice.kind, dismissNotice]);

  return (
    <div
      role={notice.kind === "error" ? "alert" : "status"}
      className={`pointer-events-auto flex w-full animate-[toast_0.18s_ease-out] motion-reduce:animate-none items-start gap-3 rounded-[9px] border bg-[#1d222b] px-[11px] py-[9px] text-white shadow-elevated ${NOTICE_TONE[notice.kind]}`}
    >
      <div className="min-w-0 flex-1 select-text">
        {NOTICE_LABEL[notice.kind] ? (
          <div className="text-[9px] font-semibold uppercase tracking-wide text-white/45">
            {NOTICE_LABEL[notice.kind]}
          </div>
        ) : null}
        <div className="whitespace-pre-wrap break-words text-xs leading-snug">{notice.message}</div>
        {notice.detail ? (
          <div className="mt-0.5 break-words text-[11px] text-white/55" title={notice.detail}>
            {notice.detail}
          </div>
        ) : null}
        {notice.progress !== undefined ? (
          <div
            className="mt-1.5 h-[3px] overflow-hidden rounded bg-white/15"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(notice.progress * 100)}
          >
            <div
              className={`h-full rounded bg-accent transition-[width] duration-300 ${
                notice.progress <= 0 ? "w-1/3 animate-[loadingbar_1.1s_ease-in-out_infinite]" : ""
              }`}
              style={notice.progress > 0 ? { width: `${notice.progress * 100}%` } : undefined}
            />
          </div>
        ) : null}
      </div>
      <button
        type="button"
        aria-label="Copy notice text"
        title="Copy this message"
        className="shrink-0 text-[10px] text-white/50 hover:text-white"
        onClick={() => {
          const full = notice.detail ? `${notice.message}\n${notice.detail}` : notice.message;
          void copyText(full).then((ok) => {
            if (!ok) return;
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1200);
          });
        }}
      >
        {copied ? "copied" : "copy"}
      </button>
      <button
        type="button"
        aria-label="Dismiss"
        className="shrink-0 text-white/50 hover:text-white"
        onClick={() => dismissNotice(notice.id)}
      >
        <CloseIcon className="h-4 w-4" />
      </button>
    </div>
  );
}

/**
 * The transient message stack, drawn bottom-right the way MediaEdit does it.
 * A stack rather than one slot: a model load and a finished turn can overlap,
 * and the older message used to be silently replaced by the newer one.
 */
export function NoticeStack() {
  const notices = useAppStore((state) => state.notices);
  if (notices.length === 0) return null;
  return (
    <div className="pointer-events-none fixed bottom-4 right-3 z-[60] flex w-[330px] max-w-[calc(100vw-1.5rem)] flex-col gap-2">
      {notices.map((notice) => (
        <Toast key={notice.id} notice={notice} />
      ))}
    </div>
  );
}
