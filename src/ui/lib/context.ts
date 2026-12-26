/* Token estimation and context-ring fill math (rough chars/token + window limit). */
import type { ChatRow } from "../types";

/**
 * Rough token count from text length (~4 characters per token). The stream
 * carries no usage numbers, so every count in the UI is this estimate.
 */
export function countTokens(text: string): number {
  return Math.max(0, Math.ceil(text.length / 4));
}

/**
 * Estimated tokens currently in the context: the last compaction's summary,
 * every row after it, and the draft. Earlier rows were folded into that
 * summary by the backend, so counting them too would only ever grow the number.
 */
export function contextFill(rows: readonly ChatRow[], draft = ""): number {
  let lastCompaction = -1;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (rows[index]?.kind === "compaction") {
      lastCompaction = index;
      break;
    }
  }
  let total = countTokens(draft);
  for (let index = Math.max(0, lastCompaction); index < rows.length; index += 1) {
    const row = rows[index];
    if (!row) continue;
    total += countTokens(
      row.kind === "tool_call"
        ? `${row.toolName} ${JSON.stringify(row.toolInput)} ${row.result?.content ?? ""}`
        : row.kind === "compaction"
          ? row.summary
          : row.text,
    );
  }
  return total;
}
