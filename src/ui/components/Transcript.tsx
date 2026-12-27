/*
 * One transcript row renderer (user, assistant, reasoning, tool call,
 * compaction).
 *
 * Assistant rows render the robot icon on the spline rail and the dynamic
 * agent name above the bubble (.say-agent-head). Tool calls show a compact
 * spline row with expandable input/result. Markdown answers use MDContent;
 * copy/resend/speak actions live on the row footers. Row keys are used by
 * Tool history and developer jump-to-line behaviors.
 */
import { memo, useRef, useState } from "react";
import { describeToolCallParts, extractToolFileChange, firstSentence } from "../lib/format";
import { parseAttachments } from "../lib/attachments";
import { copyText } from "../lib/clipboard";
import MDContent from "../render/markdown";
import type { ChatCompactionRow, ChatRow, ChatTextRow, ChatToolRow } from "../types";
import { CheckIcon, ChevronRightIcon, Spinner } from "./icons";
import { UserAttachments } from "./Attachments";
import { useAppStore } from "../store";
import { richMessageHtml } from "../lib/richCopy";
import { SpeakButton } from "./SpeakButton";
import { toolIconCategory, toolIconSrc } from "../lib/toolIcons";

function formatStamp(at?: number): string {
  if (!at) return "";
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(date);
  const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(date);
  return `${day}  ${time}`;
}

const UserMessage = ({ row }: { row: ChatTextRow }) => {
  const setDraft = useAppStore((state) => state.setDraft);
  const [copied, setCopied] = useState(false);
  const [resent, setResent] = useState(false);
  // Files the phone portal attached arrive as a path block at the end of the
  // text: show them as inline photos / openable cards instead of raw paths.
  const { text, attachments } = parseAttachments(row.text);
  const stamp = formatStamp(row.at);
  if (row.supervisorAuto) {
    const label = row.supervisorAuto.mode === "research" ? "Research supervisor" : "Long-run supervisor";
    return (
      <div className="flex w-full justify-center py-0.5">
        <span className="inline-flex items-center gap-2 rounded-full border border-accent/25 bg-accent/5 px-3 py-1 text-[10px] text-muted">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
          {label} continued{row.supervisorAuto.turn ? ` - turn ${row.supervisorAuto.turn}` : ""}
        </span>
      </div>
    );
  }
  return (
    <div className="flex w-full flex-col items-end gap-1">
      <div className="flex w-fit max-w-[68%] flex-col items-end gap-1">
        <UserAttachments attachments={attachments} />
        {text || attachments.length === 0 ? (
          <div className="max-w-full break-words rounded-2xl bg-surface-tertiary px-4 py-2.5 text-ink-900">
            {stamp || row.presets?.length ? (
              <div className="mb-1 flex flex-wrap items-center gap-1.5 text-left">
                {stamp ? (
                  <span className="font-mono text-[9px] tracking-wide text-muted-light">{stamp}</span>
                ) : null}
                {row.presets?.map((name) => (
                  <span
                    key={name}
                    className="rounded-full border border-accent/35 bg-accent/10 px-1.5 py-0.5 text-[9px] font-medium leading-none text-accent"
                    title={`Preset applied: ${name}`}
                  >
                    {name}
                  </span>
                ))}
              </div>
            ) : null}
            <div className="whitespace-pre-wrap break-words">{text}</div>
          </div>
        ) : null}
        <div className="flex w-full items-center justify-between gap-2 px-1 text-[10px] text-muted-light">
          <div className="flex items-center gap-2">
            <button
              type="button"
              className={copied ? "text-success" : "hover:text-ink-800"}
              title={copied ? "Copied" : "Copy the text exactly as written"}
              onClick={() => {
                void copyText(text).then((ok) => {
                  if (!ok) return;
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1400);
                });
              }}
            >
              {copied ? <CheckIcon className="h-3 w-3" /> : "copy"}
            </button>
            <button
              type="button"
              className={resent ? "text-success" : "hover:text-ink-800"}
              title={resent ? "Put back in the composer" : "Put this message back in the box so you can change it and send again"}
              onClick={() => {
                setDraft(text);
                setResent(true);
                window.setTimeout(() => setResent(false), 1400);
              }}
            >
              {resent ? <CheckIcon className="h-3 w-3" /> : "resend"}
            </button>
          </div>
          <span className="tabular-nums" title="Rough estimate: 4 characters per token">
            ~{estimateTokens(text).toLocaleString()} tokens
          </span>
        </div>
      </div>
    </div>
  );
};

/** No tokeniser here, so this is the usual 4-characters-per-token approximation. */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

const AssistantMessage = ({ row, agentName = "Dev" }: { row: ChatTextRow; agentName?: string }) => {
  const contentRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const leaked = parseLeakedCall(row.text);
  const agentIcon = useAppStore((state) => state.agentIcon);
  if (leaked) return <LeakedToolCall call={leaked} />;
  const stamp = formatStamp(row.at);
  return (
    <div className="spline-row spline-row--say relative w-full max-w-[74%]">
      <img className="spline-agent-icon" src={agentIcon?.src ?? "/agent-icon.png"} alt="" aria-hidden="true" />
      <div className="min-w-0 break-words rounded-2xl border border-border bg-surface-secondary px-4 py-2.5">
        <div className="mb-1 flex items-baseline gap-2">
          <span className="say-agent-name" title={agentName}>{agentName}</span>
          {stamp ? (
            <span className="text-left font-mono text-[9px] tracking-wide text-muted-light">{stamp}</span>
          ) : null}
        </div>
        <div ref={contentRef}>
          <MDContent text={row.text} />
        </div>
      </div>
      <div className="say-footer mt-1 flex w-full items-center justify-end gap-2 pl-1 text-[10px] text-muted-light">
        <div className="flex items-center gap-2">
          <SpeakButton text={row.text} />
          <button
            type="button"
            className="hover:text-ink-800"
            title="Copy this answer with its formatting (rich text + plain fallback)"
            onClick={() => {
              void (async () => {
                const root = contentRef.current;
                const html = richMessageHtml(root);
                const text = root?.innerText ?? row.text;
                let ok = false;
                try {
                  ok = window.bridge?.copyRichText
                    ? await window.bridge.copyRichText(html, text)
                    : false;
                } catch {
                  ok = false;
                }
                if (!ok) {
                  try {
                    await navigator.clipboard.writeText(text);
                    ok = true;
                  } catch {
                    ok = false;
                  }
                }
                if (ok) {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1400);
                }
              })();
            }}
          >
            {copied ? <CheckIcon className="h-3 w-3 text-success" /> : "copy"}
          </button>
        </div>
      </div>
    </div>
  );
};

type Leaked = { name: string; parameters: Record<string, unknown> };

/**
 * A compaction is context housekeeping, not conversation, so it is one
 * collapsed line by default: what happened, and how much context it saved.
 * Opening it shows the full summary that replaced the earlier messages.
 */
function Compaction({ row }: { row: ChatCompactionRow }) {
  const [open, setOpen] = useState(false);
  const stats = row.stats;
  const before = stats?.contextTokensBefore;
  const after = stats?.contextTokensAfter;
  const detail =
    before !== undefined && after !== undefined
      ? `${before.toLocaleString()} → ${after.toLocaleString()} tokens`
      : null;
  return (
    <div className="spline-row spline-row--compaction relative w-full max-w-none overflow-hidden rounded-lg border border-accent/25 bg-surface-secondary/80 text-sm shadow-[0_0_16px_rgba(154,245,220,0.16)] transition-shadow hover:shadow-[0_0_24px_rgba(154,245,220,0.28)]">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-surface-tertiary"
      >
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
        <span className="shrink-0 font-medium text-ink-800">Context compacted</span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted">
          {detail ?? "earlier messages were summarized"}
        </span>
        <ChevronRightIcon
          className={`h-3.5 w-3.5 shrink-0 text-muted transition-transform ${open ? "rotate-90" : ""}`}
        />
      </button>
      {open && (
        <div className="max-h-80 overflow-auto border-t border-border px-3 py-2">
          <MDContent text={row.summary} />
        </div>
      )}
    </div>
  );
}

/**
 * Weak models sometimes write a tool call as text instead of calling the tool.
 * Printing the blob is useless, so it is shown as what it is: a call that never
 * ran. Any prose around the JSON still renders normally.
 */
function parseLeakedCall(text: string): Leaked | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  try {
    const value = JSON.parse(trimmed) as { name?: unknown; parameters?: unknown };
    if (typeof value.name !== "string") return null;
    if (typeof value.parameters !== "object" || value.parameters === null) return null;
    return { name: value.name, parameters: value.parameters as Record<string, unknown> };
  } catch {
    return null;
  }
}

function LeakedToolCall({ call }: { call: Leaked }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="overflow-hidden rounded-xl border border-warning/40 bg-surface-secondary text-sm">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-surface-tertiary"
      >
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" />
        <span className="shrink-0 font-medium text-ink-800">{call.name}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-warning">
          written as text, never called
        </span>
        <ChevronRightIcon
          className={`h-3.5 w-3.5 shrink-0 text-muted transition-transform ${open ? "rotate-90" : ""}`}
        />
      </button>
      {open && (
        <div className="border-t border-border px-3 py-2">
          <p className="mb-2 text-xs text-muted">
            The model wrote this call as text, so nothing ran. Models with working tool support
            emit calls instead of describing them; if this keeps happening, switch to a cloud
            model or a larger local one.
          </p>
          <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-ink-700">
            {JSON.stringify(call.parameters, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}

function Reasoning({ row, active }: { row: ChatTextRow; active: boolean }) {
  const [open, setOpen] = useState(false);
  const preview = firstSentence(row.text, 90);
  const tokenReadout = Math.max(1, Math.ceil(row.text.length / 4));
  // Short reasoning is not worth a disclosure control; one line says it all.
  const sentences = (row.text.match(/[.!?](\s|$)/g) ?? []).length;
  if (sentences < 3) {
    return (
      <div className="spline-row spline-row--think relative py-0.5 text-xs text-muted">
        <span className={`think-rail-icon ${active ? "is-active" : ""}`} aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.3 1.1 2.2h5c0-.9.4-1.6 1.1-2.2A6 6 0 0 0 12 3Z" />
          </svg>
        </span>
        <p className="m-0">
          <span className={active ? "animate-pulse" : ""}>Thought</span>
          <span className="text-muted-light"> · {preview}</span>
        </p>
        {active ? (
          <div className="mt-0.5 pl-5 font-mono text-[10px] tabular-nums text-muted-light">
            ~{tokenReadout.toLocaleString()} TOK · thinking
          </div>
        ) : null}
      </div>
    );
  }
  return (
    <div className="spline-row spline-row--think relative text-xs">
      <span className={`think-rail-icon ${active ? "is-active" : ""}`} aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.3 1.1 2.2h5c0-.9.4-1.6 1.1-2.2A6 6 0 0 0 12 3Z" />
        </svg>
      </span>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-start gap-1.5 text-left text-muted transition-colors hover:text-ink-700"
      >
        <ChevronRightIcon
          className={`mt-0.5 h-3 w-3 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
        />
        <span className="min-w-0">
          <span className={active ? "animate-pulse" : ""}>Thought</span>
          {!open ? <span className="text-muted-light"> · {preview}</span> : null}
        </span>
      </button>
      {active ? (
        <div className="mt-0.5 pl-5 font-mono text-[10px] tabular-nums text-muted-light">
          ~{tokenReadout.toLocaleString()} TOK · thinking
        </div>
      ) : null}
      {open ? (
        <div className="relative mt-1.5">
          <button
            type="button"
            aria-label="Collapse thought"
            title="Click the vertical line to collapse this thought"
            onClick={() => setOpen(false)}
            className="absolute bottom-0 left-0 top-0 w-[3px] cursor-pointer rounded-full bg-border transition-colors hover:bg-accent focus:bg-accent focus:outline-none"
          />
          <div className="whitespace-pre-wrap break-words border-l-2 border-transparent pl-3 text-ink-600">
            {row.text}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Removed then added lines, tinted, the way an edit reads in a terminal diff. */
function DiffLines({ removed, added }: { removed: string[]; added: string[] }) {
  const row = (kind: "del" | "add", line: string, number: number, key: string) => (
    <div
      key={key}
      className={`flex gap-2 ${kind === "del" ? "bg-error/15 text-error" : "bg-success/15 text-success"}`}
    >
      <span className="w-8 shrink-0 select-none text-right text-muted-light">{number}</span>
      <span className="shrink-0 select-none">{kind === "del" ? "-" : "+"}</span>
      {/* Wrapping, not horizontal overflow: a long line must not push the row off screen. */}
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{line}</span>
    </div>
  );

  return (
    <div className="mt-1 max-h-64 w-full overflow-y-auto overflow-x-hidden rounded-lg bg-surface-tertiary p-2 font-mono text-[11px] leading-5">
      {removed.map((line, index) => row("del", line, index + 1, `r${index}`))}
      {added.map((line, index) => row("add", line, index + 1, `a${index}`))}
    </div>
  );
}

function ToolCall({ row, running }: { row: ChatToolRow; running: boolean }) {
  const [open, setOpen] = useState(false);
  const failed = row.result?.isError === true;
  const parts = describeToolCallParts(row.toolName, row.toolInput, row.result?.content);

  // Writes and edits (including PowerShell here-string/heredoc writes routed
  // through Bash) show a real diff instead of the raw command JSON.
  const fileChange = extractToolFileChange(row.toolName, row.toolInput);
  const removedText = fileChange?.removedText ?? "";
  const addedText = fileChange?.addedText ?? "";
  const isEdit = Boolean(fileChange && (removedText || addedText));
  const split = (text: string) => (text ? text.replace(/\n$/, "").split("\n") : []);

  // What the call actually asked for, so a row can always be checked: this is how
  // "it searched the web" gets verified or disproved.
  const asked =
    (typeof row.toolInput.command === "string" && row.toolInput.command) ||
    (typeof row.toolInput.query === "string" && row.toolInput.query) ||
    (typeof row.toolInput.pattern === "string" && row.toolInput.pattern) ||
    (typeof row.toolInput.path === "string" && row.toolInput.path) ||
    (typeof row.toolInput.url === "string" && row.toolInput.url) ||
    (Object.keys(row.toolInput).length > 0 ? JSON.stringify(row.toolInput) : "");

  const line = (
    <>
      {row.result ? (
        failed ? <span className="shrink-0 text-error">{"\u2717"}</span> : null
      ) : running ? (
        <Spinner className="h-3 w-3 shrink-0 text-muted" />
      ) : (
        <span className="shrink-0 text-muted-light">{"\u00b7"}</span>
      )}
      <span className="shrink-0 text-ink-800">{parts.label}</span>
      <span className="min-w-0 truncate text-muted">{parts.target}</span>
      {parts.removed > 0 ? (
        <span className="shrink-0 tabular-nums text-error">-{parts.removed}</span>
      ) : null}
      {parts.added > 0 ? (
        <span className="shrink-0 tabular-nums text-success">+{parts.added}</span>
      ) : null}
      <ChevronRightIcon
        className={`ml-auto h-3 w-3 shrink-0 text-muted transition-transform ${open ? "rotate-90" : ""}`}
      />
    </>
  );

  return (
    <div className="spline-row relative ml-1 border-l border-border py-0.5 pl-3 text-xs">
      {/* The icon on the rail marks the tool call as a step between messages. */}
      <img
        src={toolIconSrc(row.toolName)}
        alt=""
        aria-hidden="true"
        data-tool-icon={toolIconCategory(row.toolName)}
        className={`absolute -left-[13px] top-0 h-[24px] w-[24px] rounded-md object-contain drop-shadow ${
          failed ? "opacity-60 grayscale" : running ? "opacity-100" : "opacity-90"
        }`}
      />
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 text-left"
      >
        {line}
      </button>
      {open ? (
        isEdit ? (
          <DiffLines removed={split(removedText)} added={split(addedText)} />
        ) : (
          <div className="mt-1 max-h-64 w-full overflow-y-auto overflow-x-hidden rounded-lg bg-surface-tertiary p-2 font-mono text-[11px] leading-5">
            {asked ? (
              <div className="whitespace-pre-wrap break-words text-ink-700">{asked}</div>
            ) : null}
            {row.result?.content ? (
              <div className="mt-1 whitespace-pre-wrap break-words text-muted">
                {row.result.content.slice(0, 2_000)}
              </div>
            ) : null}
          </div>
        )
      ) : null}
      {failed && row.result?.content ? (
        <div className="ml-4 line-clamp-2 whitespace-pre-wrap break-words text-[11px] text-error/80">
          {row.result.content.slice(0, 240)}
        </div>
      ) : null}
    </div>
  );
}

/**
 * One transcript row. `active` marks the last row of a running turn, which is
 * the only row still being written.
 */
export const TranscriptRow = memo(function TranscriptRow({
  row,
  active,
  running,
  agentName,
}: {
  row: ChatRow;
  active: boolean;
  running: boolean;
  agentName?: string;
}) {
  switch (row.kind) {
    case "user":
      return <UserMessage row={row} />;
    case "assistant":
      return <AssistantMessage row={row} agentName={agentName} />;
    case "reasoning":
      return <Reasoning row={row} active={active} />;
    case "tool_call":
      return <ToolCall row={row} running={active && running} />;
    case "compaction":
      return <Compaction row={row} />;
  }
});
