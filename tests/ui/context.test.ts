import { describe, expect, it } from "vitest";
import type { ChatRow } from "../../src/electron/types";
import { AUTO_COMPACT_THRESHOLD, CONTEXT_WATCHDOG_THRESHOLD, contextFill, countTokens, isContextWatchdogTripped, shouldAutoCompact } from "../../src/ui/lib/context";

function user(key: string, text: string): ChatRow {
  return { kind: "user", key, text };
}

function assistant(key: string, text: string): ChatRow {
  return { kind: "assistant", key, text };
}

function compaction(key: string, summary: string): ChatRow {
  return { kind: "compaction", key, summary };
}

describe("countTokens", () => {
  it("estimates four characters per token, rounded up", () => {
    expect(countTokens("")).toBe(0);
    expect(countTokens("abcd")).toBe(1);
    expect(countTokens("abcde")).toBe(2);
  });
});

describe("contextFill", () => {
  it("counts every row when nothing has been compacted", () => {
    const rows = [user("u1", "a".repeat(40)), assistant("a1", "b".repeat(40))];
    expect(contextFill(rows)).toBe(20);
  });

  it("counts only rows after the last compaction, plus its summary", () => {
    const rows = [
      user("u1", "a".repeat(400)),
      assistant("a1", "b".repeat(400)),
      compaction("c1", "c".repeat(80)),
      user("u2", "d".repeat(40)),
    ];
    // 80 summary chars + 40 new chars over 4, the pre-compaction rows are gone.
    expect(contextFill(rows)).toBe(30);
  });

  it("uses the newest compaction, so the number can go down", () => {
    const rows = [
      user("u1", "a".repeat(400)),
      compaction("c1", "c".repeat(80)),
      user("u2", "d".repeat(400)),
      compaction("c2", "e".repeat(40)),
    ];
    expect(contextFill(rows)).toBe(10);
  });

  it("adds the draft and tool output", () => {
    const rows: ChatRow[] = [
      {
        kind: "tool_call",
        key: "t1",
        toolCallId: "call-1",
        toolName: "Bash",
        toolInput: {},
        status: "complete",
        result: { content: "x".repeat(80), isError: false },
      },
    ];
    // The tool name and its output are counted together, plus the draft.
    expect(contextFill(rows, "draft123")).toBe(countTokens(`Bash ${"x".repeat(80)}`) + countTokens("draft123"));
  });

  it("is empty for no rows and no draft", () => {
    expect(contextFill([])).toBe(0);
  });
});

describe("auto compact watchdog", () => {
  it("triggers near the 90% band but not at safe fills", () => {
    expect(AUTO_COMPACT_THRESHOLD).toBe(0.85);
    expect(CONTEXT_WATCHDOG_THRESHOLD).toBe(0.9);
    expect(shouldAutoCompact(50_000, 230_000)).toBe(false);
    expect(shouldAutoCompact(190_000, 230_000)).toBe(false);
    expect(shouldAutoCompact(195_500, 230_000)).toBe(true);
    expect(shouldAutoCompact(203_000, 230_000)).toBe(true);
    expect(isContextWatchdogTripped(200_000, 230_000)).toBe(false);
    expect(isContextWatchdogTripped(207_000, 230_000)).toBe(true);
    expect(shouldAutoCompact(999_999, 0)).toBe(false);
    expect(shouldAutoCompact(0, 230_000)).toBe(false);
  });
});
