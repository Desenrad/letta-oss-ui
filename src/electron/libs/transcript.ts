/* Converts SDK transcript messages/accumulator rows into UI ChatRows, merges history pages, detects compaction alerts and formats visible user text. */
import {
  createTranscriptAccumulator,
  type LettaConversationMessage,
  type TranscriptRow,
} from "@letta-ai/letta-agent-sdk";
import type { ChatRow } from "../types.js";

/**
 * Projection from the SDK's transcript rows to what the renderer draws.
 *
 * The SDK's transcript accumulator owns reconciliation (joining streamed
 * fragments, pairing tool calls with results, replaying history). This file
 * only narrows its rows and handles the details the accumulator leaves to the
 * application.
 */

const MAX_TOOL_OUTPUT_CHARS = 20_000;

/**
 * Letta injects environment context into user messages as `<system-reminder>`
 * blocks. They are part of the prompt, not something the user typed.
 */
const SYSTEM_REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>\s*/g;
/** Old voice-mode prompt prefix stored on portal voice turns; hide from bubbles. */
const VOICE_MODE_PREFIX = /^\s*\[VOICE MODE:[\s\S]*?\]\s*/;

/**
 * The reply-style guidance appended to outbound text (see
 * src/ui/lib/reply-style.ts). It is sent to the agent but is not something the
 * user typed, so it must not come back in their bubble when history reloads.
 */
const REPLY_STYLE_SUFFIX = /\n\nReply style:\n[\s\S]*$/;

/**
 * The preset instructions appended to outbound text (see
 * src/ui/lib/presets.ts). Like the reply style, they are for the agent only:
 * the user's bubble keeps their own words, and the active presets show as
 * chips in the composer instead.
 */
const PRESET_BLOCK = /\n*<harness-preset>[\s\S]*?<\/harness-preset>/g;
const SUPERVISOR_START = /\n*<supervisor-start\b[^>]*>[\s\S]*?<\/supervisor-start>/g;
const SUPERVISOR_CONTINUATION = /\n*<supervisor-continuation\b[^>]*>[\s\S]*?<\/supervisor-continuation>/g;

/** The chat's notes, re-sent with every turn (see runtime.ts withNotes). */
const CHAT_NOTES = /\n*<chat-notes>[\s\S]*?<\/chat-notes>/g;

/** The chat's attached media paths, re-sent with every turn (see runtime.ts withMedia). */
const CHAT_MEDIA = /\n*<chat-media>[\s\S]*?<\/chat-media>/g;
/** Hidden harness instruction appended to the first turn after a memory migration. */
const MEMORY_MIGRATION = /\n*<memory-migration-pending>[\s\S]*?<\/memory-migration-pending>/g;

/**
 * A compaction's summary text, as it is inserted into the conversation. The
 * stored message is a JSON `system_alert`; the summary proper follows the
 * "The following is a summary ...:" lead-in. Returns null when the text is not
 * a compaction alert, so ordinary user text passes through untouched.
 */
export function parseCompactionAlert(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{"type":"system_alert"')) return null;
  try {
    const parsed = JSON.parse(trimmed) as { type?: string; message?: unknown };
    if (parsed.type !== "system_alert" || typeof parsed.message !== "string") return null;
    const match = parsed.message.match(
      /The following is an? (?:in-context recursive )?summary(?: of the (?:previous|prior) messages)?:\s*([\s\S]*)/,
    );
    return (match?.[1] ?? parsed.message).trim();
  } catch {
    return null;
  }
}

/**
 * The compaction record itself, when the history page includes it. The record
 * carries the full summary and its stats in metadata, while the inserted user
 * message only has the alert text; the record is the better row to draw.
 */
function compactionFromRecord(message: unknown): ChatRow | null {
  const record = asRecord(message);
  if (record?.type !== "compaction") return null;
  const metadata = asRecord(asRecord(record.message)?.metadata);
  const compaction = asRecord(metadata?.compaction);
  const summary =
    typeof compaction?.summary === "string"
      ? compaction.summary.trim()
      : typeof record.summary === "string"
        ? record.summary.trim()
        : "";
  if (!summary) return null;
  const stats = asRecord(compaction?.stats);
  const num = (value: unknown) => (typeof value === "number" ? value : undefined);
  return {
    kind: "compaction",
    key: `compaction:${String(record.id ?? summary.slice(0, 32))}`,
    summary,
    at: messageStamp(record) || undefined,
    stats: {
      trigger: typeof stats?.trigger === "string" ? stats.trigger : undefined,
      contextTokensBefore: num(stats?.context_tokens_before),
      contextTokensAfter: num(stats?.context_tokens_after),
      contextWindow: num(stats?.context_window),
    },
  };
}

/** What a user message should read as: only the words the user wrote. */
/** Display text for a user message: drops harness wrappers and old portal voice prefixes. */
export function visibleUserText(text: string): string {
  return userText(text);
}

function userText(text: string): string {
  const cleaned = text
    .replace(SYSTEM_REMINDER, "")
    .replace(PRESET_BLOCK, "")
    .replace(SUPERVISOR_START, "")
    .replace(SUPERVISOR_CONTINUATION, "")
    .replace(VOICE_MODE_PREFIX, "")
    .replace(CHAT_NOTES, "")
    .replace(CHAT_MEDIA, "")
    .replace(MEMORY_MIGRATION, "")
    .replace(REPLY_STYLE_SUFFIX, "")
    .trim();
  return cleaned;
}

function messageStamp(value: unknown): number {
  const record = asRecord(value);
  if (!record) return 0;
  const nested = asRecord(record.message);
  const metadata = asRecord(nested?.metadata);
  for (const candidate of [record.date, record.timestamp, record.created_at, metadata?.created_at, metadata?.updated_at, nested?.date]) {
    if (typeof candidate === "number" && candidate > 0) return candidate < 1e12 ? candidate * 1000 : candidate;
    if (typeof candidate === "string" && candidate.trim()) {
      const parsed = Date.parse(candidate);
      if (!Number.isNaN(parsed)) return parsed;
    }
  }
  return 0;
}

function clip(text: string): string {
  if (text.length <= MAX_TOOL_OUTPUT_CHARS) return text;
  const hidden = text.length - MAX_TOOL_OUTPUT_CHARS;
  return `${text.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n... ${hidden.toLocaleString()} more characters`;
}

/** Supervisor continuation metadata hidden inside an auto-injected user turn. */
export function supervisorAutoFromText(text: string): { mode?: string; turn?: number } | null {
  const match = /<supervisor-continuation\b([^>]*)>/.exec(text);
  if (!match) return null;
  const attrs = match[1] ?? "";
  const mode = /mode="([^"]+)"/.exec(attrs)?.[1];
  const turnRaw = /turn="(\d+)"/.exec(attrs)?.[1];
  const turn = turnRaw ? Number(turnRaw) : undefined;
  return { ...(mode ? { mode } : {}), ...(turn && Number.isFinite(turn) ? { turn } : {}) };
}

/** Preset names recorded in a user message's <harness-preset> block. */
export function presetNamesFromText(text: string): string[] {
  const block = /<harness-preset>([\s\S]*?)<\/harness-preset>/.exec(text)?.[1] ?? "";
  if (!block) return [];
  const names: string[] = [];
  for (const match of block.matchAll(/^##\s+(.+?)\s*$/gm)) {
    const name = match[1]?.trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

export function toChatRow(row: TranscriptRow, at?: number): ChatRow {
  if (row.kind === "tool_call") {
    return {
      kind: "tool_call",
      key: row.key,
      toolCallId: row.toolCallId,
      ...(row.uuid || row.otid ? { messageId: row.uuid || row.otid } : {}),
      toolName: row.toolName,
      toolInput: row.toolInput,
      status: row.status,
      ...(at && at > 0 ? { at } : {}),
      ...(row.result
        ? { result: { content: clip(row.result.content), isError: row.result.isError } }
        : {}),
    };
  }
  const text = row.kind === "user" ? userText(row.text) : row.text;
  // A compaction arrives as a user message carrying the summary alert; it is a
  // context event, not something the user said, so it gets its own row kind.
  if (row.kind === "user") {
    const summary = parseCompactionAlert(text);
    if (summary) return { kind: "compaction", key: row.key, summary };
  }
  const stamp = at && at > 0 ? at : undefined;
  return {
    kind: row.kind,
    key: row.key,
    text,
    ...(row.uuid || row.otid ? { messageId: row.uuid || row.otid } : {}),
    ...(row.kind === "user" ? { raw: row.text } : {}),
    ...(row.kind === "user" && presetNamesFromText(row.text).length > 0
      ? { presets: presetNamesFromText(row.text) }
      : {}),
    ...(row.kind === "user" && supervisorAutoFromText(row.text)
      ? { supervisorAuto: supervisorAutoFromText(row.text)! }
      : {}),
    ...(row.otid ? { otid: row.otid } : {}),
    ...(stamp ? { at: stamp } : {}),
  };
}

/**
 * Identity used to reconcile a row across the live stream, restored history,
 * and the optimistic user row the renderer draws before Letta has seen it.
 * Keep in sync with `rowIdentity` in src/ui/lib/rows.ts.
 */
export function rowIdentity(row: ChatRow): string {
  return row.kind !== "tool_call" && row.kind !== "compaction" && row.otid
    ? `${row.kind}:otid:${row.otid}`
    : row.key;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

/**
 * Tool calls the user refused. A refusal is recorded as an
 * `approval_response_message`, which is not transcript content, so without
 * this a denied call would restore as one still waiting for its result.
 */
function deniedToolCallIds(messages: readonly LettaConversationMessage[]): Set<string> {
  const denied = new Set<string>();
  for (const message of messages) {
    const source = asRecord(message);
    if (source?.message_type !== "approval_response_message") continue;

    const approvals = Array.isArray(source.approvals) ? source.approvals : [source];
    for (const entry of approvals) {
      const approval = asRecord(entry);
      const toolCallId = approval?.tool_call_id;
      if (typeof toolCallId !== "string") continue;
      if (approval?.approve === false || approval?.status === "error") denied.add(toolCallId);
    }
  }
  return denied;
}

/** Project a persisted history page (newest first) into renderer rows. */
export function projectHistory(messages: readonly LettaConversationMessage[]): ChatRow[] {
  const rows = createTranscriptAccumulator().rebase(messages, { order: "desc" });
  const denied = deniedToolCallIds(messages);
  const stamps = new Map<string, number>();
  for (const message of messages) {
    const stamp = messageStamp(message);
    if (!stamp) continue;
    const record = asRecord(message);
    const nested = asRecord(record?.message);
    for (const id of [record?.id, record?.uuid, record?.otid, nested?.id]) {
      if (typeof id === "string" && id) stamps.set(id, stamp);
    }
  }
  const stampFor = (row: TranscriptRow): number =>
    (row.uuid && stamps.get(row.uuid)) || (row.otid && stamps.get(row.otid)) || 0;

  // Compaction records are the authoritative version of a compaction (full
  // summary plus stats); the summary alert they insert is drawn from them.
  const compactions: ChatRow[] = [];
  const recordHeads = new Set<string>();
  for (const message of messages) {
    const compaction = compactionFromRecord(message);
    if (!compaction || compaction.kind !== "compaction") continue;
    const head = compaction.summary.slice(0, 80);
    if (recordHeads.has(head)) continue;
    recordHeads.add(head);
    compactions.push(compaction);
  }

  const projected: ChatRow[] = [];
  const emittedAlerts = new Set<string>();
  for (const source of rows) {
    const row = toChatRow(source, stampFor(source));
    if (row.kind === "compaction") {
      const head = row.summary.slice(0, 80);
      const position = compactions.findIndex(
        (entry) => entry.kind === "compaction" && entry.summary.slice(0, 80) === head,
      );
      // Prefer the record's version; drop duplicate alerts of the same summary.
      if (position >= 0) projected.push(compactions.splice(position, 1)[0]!);
      else if (!recordHeads.has(head) && !emittedAlerts.has(head)) {
        emittedAlerts.add(head);
        projected.push(row);
      }
    } else if (row.kind === "tool_call") {
      projected.push(
        !row.result && denied.has(row.toolCallId)
          ? { ...row, status: "complete", result: { content: "Denied", isError: true } }
          : row,
      );
    } else if (row.text) {
      projected.push(row);
    }
  }
  return projected;
}

/** History rows first, then rows that only exist in the live stream. */
export function mergeHistory(history: ChatRow[], live: ChatRow[]): ChatRow[] {
  const seen = new Set(history.map(rowIdentity));
  return [...history, ...live.filter((row) => !seen.has(rowIdentity(row)))];
}

/**
 * Runtime errors arrive as JSON nested inside JSON strings. Dig out the
 * innermost human-readable message.
 */
export function describeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  let best = raw;

  const visit = (value: unknown, depth: number): void => {
    if (depth > 8) return;
    if (typeof value === "string") {
      const trimmed = value.trim();
      const start = trimmed.search(/[{[]/);
      if (start >= 0) {
        try {
          visit(JSON.parse(trimmed.slice(start)), depth + 1);
          return;
        } catch {
          // Not JSON after all - treat it as the message.
        }
      }
      if (trimmed) best = trimmed;
      return;
    }
    const record = asRecord(value);
    if (!record) return;
    for (const key of ["error", "detail", "message"]) {
      if (record[key] !== undefined) {
        visit(record[key], depth + 1);
        return;
      }
    }
  };

  visit(raw, 0);
  return best || "Something went wrong.";
}
