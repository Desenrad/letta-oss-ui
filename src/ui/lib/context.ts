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
  let start = Math.max(0, lastCompaction);
  const compaction = lastCompaction >= 0 ? rows[lastCompaction] : undefined;
  let compactionAt = 0;
  if (compaction?.kind === "compaction") {
    // The backend reports exact post-compaction context tokens; use them instead
    // of estimating from the summary text (which read as ~0% in the ring).
    const exact = compaction.stats?.contextTokensAfter;
    total += typeof exact === "number" && exact > 0 ? exact : countTokens(compaction.summary);
    compactionAt = compaction.at ?? 0;
    start = lastCompaction + 1;
  }
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (!row || row.kind === "compaction") continue;
    // Count only messages newer than the compaction; local history order can
    // contain older rows after it depending on key ordering.
    const afterCompaction = compactionAt
      ? typeof row.at === "number" && row.at > compactionAt
      : index >= start;
    if (!afterCompaction) continue;
    total += countTokens(
      row.kind === "tool_call"
        ? `${row.toolName} ${JSON.stringify(row.toolInput)} ${row.result?.content ?? ""}`
        : row.text,
    );
  }
  return total;
}

/** Proactive auto-compaction starts at 85% to leave room for a running summary. */
export const AUTO_COMPACT_THRESHOLD = 0.85;

/** Safety watchdog: if fill is still at 90% or more with no compaction running. */
export const CONTEXT_WATCHDOG_THRESHOLD = 0.9;

/** True when the estimated context fill has reached the auto-compact threshold. */
export function shouldAutoCompact(
  used: number,
  windowSize: number | null | undefined,
  threshold = AUTO_COMPACT_THRESHOLD,
): boolean {
  if (!windowSize || windowSize <= 0 || !Number.isFinite(used) || used <= 0) return false;
  return used / windowSize >= threshold;
}

/** True when the 90%+ safety watchdog should force compaction to start. */
export function isContextWatchdogTripped(
  used: number,
  windowSize: number | null | undefined,
): boolean {
  return shouldAutoCompact(used, windowSize, CONTEXT_WATCHDOG_THRESHOLD);
}
