/*
 * Reads the full local backend conversation transcript (`messages.jsonl`) and
 * projects it into ChatRows. The SDK's listMessages only returns the post-
 * compaction in-context window; the JSONL keeps every message/tool/compaction,
 * so scrolling to the top of a long chat can reload genuine older history.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ChatRow } from "../types.js";
import { projectHistory } from "./transcript.js";

type RawRow = Record<string, unknown>;

const cache = new Map<string, { mtimeMs: number; size: number; rows: ChatRow[] }>();

function localBackendDir(): string {
  return process.env.LETTA_LOCAL_BACKEND_DIR || join(homedir(), ".letta", "lc-local-backend");
}

function conversationDir(conversationId: string): string {
  // Sub-agent default conversations are keyed `default:<agentId>` in the local
  // backend; ordinary chats use `conversation:<id>`.
  const source = conversationId.startsWith("default:agent-")
    ? conversationId
    : `conversation:${conversationId}`;
  const key = Buffer.from(source, "utf8").toString("base64").replace(/=+$/, "");
  return join(localBackendDir(), "conversations", key);
}

function textParts(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (!part || typeof part !== "object") return "";
      const record = part as RawRow;
      return record.type === "text" && typeof record.text === "string" ? record.text : "";
    })
    .join("");
}

function stampOf(row: RawRow, message: RawRow): unknown {
  const metadata = message.metadata as RawRow | undefined;
  return (
    message.timestamp ??
    metadata?.created_at ??
    row.timestamp ??
    metadata?.updated_at
  );
}

/** Convert one raw local message row into the SDK's history message shape. */
function convertMessage(row: RawRow, message: RawRow, out: RawRow[], toolStamps: Map<string, number>): void {
  const role = typeof message.role === "string" ? message.role : "";
  const id = typeof message.id === "string" ? message.id : `${String(row.id ?? "msg")}`;
  const date = stampOf(row, message);
  const content = message.content as unknown;
  if (role === "user") {
    const text = textParts(content);
    if (!text.trim()) return;
    out.push({
      id,
      otid: typeof message.otid === "string" ? message.otid : undefined,
      message_type: "user_message",
      content: [{ type: "text", text }],
      date,
    });
    return;
  }
  if (role === "assistant") {
    const parts = Array.isArray(content) ? content : [{ type: "text", text: textParts(content) }];
    let textBuffer = "";
    let textIndex = 0;
    let thinkingIndex = 0;
    const flushText = () => {
      if (!textBuffer.trim()) {
        textBuffer = "";
        return;
      }
      // Keep the original assistant message id for the first text block so live
      // rows and restored history reconcile instead of duplicating the answer.
      out.push({
        id: textIndex === 0 ? id : `${id}:text:${textIndex}`,
        message_type: "assistant_message",
        content: [{ type: "text", text: textBuffer }],
        date,
      });
      textIndex += 1;
      textBuffer = "";
    };
    parts.forEach((rawPart, index) => {
      if (!rawPart || typeof rawPart !== "object") return;
      const part = rawPart as RawRow;
      if (part.type === "thinking" && typeof part.thinking === "string" && part.thinking.trim()) {
        flushText();
        out.push({
          // Keep the message id for the first thinking block so restored history
          // reconciles with the live SDK reasoning row (which is keyed by that
          // same message uuid). Without this, syncHistory leaves a duplicate
          // live reasoning row after the final answer at turn end.
          id: thinkingIndex === 0 ? id : `${id}:thinking:${index}`,
          message_type: "reasoning_message",
          reasoning: part.thinking,
          content: [{ type: "text", text: part.thinking }],
          date,
        });
        thinkingIndex += 1;
      } else if (part.type === "text" && typeof part.text === "string") {
        textBuffer += part.text;
      } else if (part.type === "toolCall" && typeof part.id === "string") {
        flushText();
        const parsedDate = typeof date === "number" ? date : typeof date === "string" ? Date.parse(date) : NaN;
        if (Number.isFinite(parsedDate) && parsedDate > 0) toolStamps.set(part.id, parsedDate);
        out.push({
          id: `${id}:tool:${part.id}`,
          message_type: "tool_call_message",
          tool_call: {
            id: part.id,
            name: typeof part.name === "string" ? part.name : "tool",
            arguments: part.arguments ?? {},
          },
          date,
        });
      }
    });
    flushText();
    return;
  }
  if (role === "toolResult") {
    const toolCallId = typeof message.toolCallId === "string" ? message.toolCallId : "";
    if (!toolCallId) return;
    out.push({
      id: `${id}:result`,
      message_type: "tool_return_message",
      tool_call_id: toolCallId,
      status: message.isError ? "error" : "success",
      content: [{ type: "text", text: textParts(content) }],
      date,
    });
  }
}

/** Full projected transcript for a local-backend conversation, or null when unavailable. */
export function loadLocalConversationRows(conversationId: string): ChatRow[] | null {
  const path = join(conversationDir(conversationId), "messages.jsonl");
  if (!existsSync(path)) return null;
  let stat;
  try {
    stat = statSync(path);
  } catch {
    return null;
  }
  const cached = cache.get(path);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.rows;
  try {
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    const converted: RawRow[] = [];
    const toolStamps = new Map<string, number>();
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let row: RawRow;
      try {
        row = JSON.parse(trimmed) as RawRow;
      } catch {
        continue;
      }
      if (row.type === "message" && row.message && typeof row.message === "object") {
        convertMessage(row, row.message as RawRow, converted, toolStamps);
      } else if (row.type === "compaction") {
        // Include the embedded summarization alert (so projectHistory emits the
        // compaction divider) plus the record itself (for full summary/stats).
        if (row.message && typeof row.message === "object") {
          convertMessage(row, row.message as RawRow, converted, toolStamps);
        }
        converted.push(row);
      }
    }
    // projectHistory expects newest-first input when called with order "desc".
    const projected = projectHistory([...converted].reverse() as never);
    // Fill tool-call timestamps and enforce chronological order (older rows can
    // otherwise get reordered after a compaction alert by key reconciliation).
    let lastAt = 0;
    const stamped = projected.map((row) => {
      let at = row.kind === "compaction" ? row.at : "at" in row ? row.at : undefined;
      if (!at && row.kind === "tool_call") at = toolStamps.get(row.toolCallId);
      if (!at) at = lastAt;
      if (at && at > lastAt) lastAt = at;
      if (at && row.kind === "tool_call" && !row.at) return { ...row, at };
      return row;
    });
    const rows = stamped
      .map((row, index) => ({
        row,
        index,
        at: row.kind === "compaction" ? (row.at ?? 0) : ("at" in row ? (row.at ?? 0) : 0),
      }))
      .sort((a, b) => (a.at || Number.MAX_SAFE_INTEGER) - (b.at || Number.MAX_SAFE_INTEGER) || a.index - b.index)
      .map((entry) => entry.row);
    cache.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, rows });
    return rows;
  } catch {
    return null;
  }
}

/** Read the backend conversation's effective context window + output reserve. */
export function loadLocalConversationLimits(
  conversationId: string,
): { contextWindowLimit?: number; maxTokens?: number } {
  try {
    const raw = readFileSync(join(conversationDir(conversationId), "conversation.json"), "utf8");
    const data = JSON.parse(raw) as {
      context_window_limit?: number;
      model_settings?: { context_window_limit?: number; max_tokens?: number };
    };
    // The local backend's effectiveContextWindow prefers the conversation's
    // top-level context_window_limit over model_settings. Prefer it here too:
    // model_settings can keep the 128K creation default while the conversation
    // is actually serving 256K, which made the ring read 98% after compaction
    // (93,757 / (128K - 32K reserve)) and kept re-triggering auto-compaction.
    const contextWindowLimit = Number(data.context_window_limit ?? data.model_settings?.context_window_limit);
    const maxTokens = Number(data.model_settings?.max_tokens);
    return {
      ...(Number.isFinite(contextWindowLimit) && contextWindowLimit > 0 ? { contextWindowLimit } : {}),
      ...(Number.isFinite(maxTokens) && maxTokens > 0 ? { maxTokens } : {}),
    };
  } catch {
    return {};
  }
}
