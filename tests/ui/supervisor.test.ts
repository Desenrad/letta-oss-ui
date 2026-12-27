import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  configureSupervisorHooks,
  dismissSupervisor,
  extractDeliverablePath,
  handleSupervisorTurnFinished,
  parsePlanMarkdown,
  startSupervisor,
  verifyRun,
} from "../../src/electron/libs/supervisor";
import { toChatRow } from "../../src/electron/libs/transcript";

const temps: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "letta-supervisor-test-"));
  temps.push(dir);
  return dir;
}

function writeCheckedPlan(dir: string, conversationId: string): void {
  const path = join(dir, ".letta", "runs", conversationId, "PLAN.md");
  writeFileSync(path, "# Plan\n- [x] first\n- [x] second\n", "utf8");
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("supervisor plan and deliverable parsing", () => {
  it("parses checked and unchecked checklist items", () => {
    const items = parsePlanMarkdown("# Plan\n- [x] done one\n- [ ] open two\n* [X] done three\n");
    expect(items).toEqual([
      { text: "done one", done: true },
      { text: "open two", done: false },
      { text: "done three", done: true },
    ]);
  });

  it("finds the requested deliverable path", () => {
    const cwd = tempDir();
    const path = extractDeliverablePath("Write the full research report to `notes/long-horizon.md`.", cwd);
    expect(path).toBe(join(cwd, "notes", "long-horizon.md"));
  });
});

describe("supervisor verification gates", () => {
  it("creates run workspace files and requires research evidence + report", () => {
    const dir = tempDir();
    const state = startSupervisor({ conversationId: "conv-a", mode: "research", goal: "Study agents and write `notes/report.md`", cwd: dir });
    expect(state.planPath.endsWith("PLAN.md")).toBe(true);
    expect(state.deliverablePath).toBe(join(dir, "notes", "report.md"));
    expect(readFileSync(state.planPath, "utf8")).toContain("- [ ]");

    // Initially nothing passes.
    expect(verifyRun(state).ok).toBe(false);

    // Satisfy plan, evidence and file gates.
    writeCheckedPlan(dir, "conv-a");
    state.research = {
      queries: ["q1", "q2", "q3", "q4", "q5", "q6"],
      pages: ["https://a.test", "https://b.test", "https://c.test", "https://d.test"],
      urls: Array.from({ length: 10 }, (_, index) => `https://source${index}.test`),
    };
    const body = [
      "# Report",
      "## One\n" + "x".repeat(900),
      "## Two\n" + "y".repeat(900),
      "## Three\n" + "z".repeat(900),
      "## Four",
      "https://a.test https://b.test https://c.test https://d.test https://e.test",
    ].join("\n");
    mkdirSync(join(dir, "notes"), { recursive: true });
    writeFileSync(state.deliverablePath!, body, "utf8");
    expect(verifyRun(state).ok).toBe(true);
    dismissSupervisor("conv-a");
  });
});

describe("supervisor turn decisions", () => {
  it("auto-continues when the agent says complete but the gate is unmet", () => {
    vi.useFakeTimers();
    try {
      const dir = tempDir();
      const continueRun = vi.fn();
      configureSupervisorHooks({
        emit: () => undefined,
        continueRun,
        isTurnActive: () => false,
      });
      startSupervisor({ conversationId: "conv-b", mode: "long", goal: "Build a complete artifact", cwd: dir });
      const finished = handleSupervisorTurnFinished(
        "conv-b",
        [{ kind: "assistant", key: "a1", text: "I have enough information. SUPERVISOR_STATUS: complete" }] as never,
        {},
      );
      expect(finished).toBe(true);
      // Plan is still unchecked, so the harness must not accept the self-report.
      vi.advanceTimersByTime(2500);
      expect(continueRun).toHaveBeenCalledWith("conv-b");
      dismissSupervisor("conv-b");
    } finally {
      vi.useRealTimers();
    }
  });

  it("completes once plan and deliverable gates are satisfied", () => {
    const dir = tempDir();
    configureSupervisorHooks({ emit: () => undefined, continueRun: () => undefined, isTurnActive: () => false });
    const state = startSupervisor({
      conversationId: "conv-c",
      mode: "long",
      goal: "Write `notes/done.md`",
      cwd: dir,
    });
    writeCheckedPlan(dir, "conv-c");
    mkdirSync(join(dir, "notes"), { recursive: true });
    writeFileSync(state.deliverablePath!, "complete content", "utf8");
    handleSupervisorTurnFinished(
      "conv-c",
      [{ kind: "assistant", key: "a1", text: "SUPERVISOR_STATUS: complete" }] as never,
      {},
    );
    // Completed state is on disk; a follow-up turn must not be auto-started.
    const saved = JSON.parse(readFileSync(join(dir, ".letta", "runs", "conv-c", "state.json"), "utf8"));
    expect(saved.status).toBe("completed");
    dismissSupervisor("conv-c");
  });


  it("stalls after two turns with no tool, evidence or artifact progress", () => {
    const dir = tempDir();
    configureSupervisorHooks({ emit: () => undefined, continueRun: () => undefined, isTurnActive: () => false });
    startSupervisor({ conversationId: "conv-e", mode: "long", goal: "Build a complete artifact", cwd: dir });
    const textOnly = [{ kind: "assistant", key: "a1", text: "Still thinking. SUPERVISOR_STATUS: continue" }] as never;
    handleSupervisorTurnFinished("conv-e", textOnly, {});
    handleSupervisorTurnFinished("conv-e", textOnly, {});
    const saved = JSON.parse(readFileSync(join(dir, ".letta", "runs", "conv-e", "state.json"), "utf8"));
    expect(saved.status).toBe("stalled");
    dismissSupervisor("conv-e");
  });

  it("stalls on repeated identical tool actions", () => {
    const dir = tempDir();
    configureSupervisorHooks({ emit: () => undefined, continueRun: () => undefined, isTurnActive: () => false });
    startSupervisor({ conversationId: "conv-d", mode: "long", goal: "Fix the bug", cwd: dir });
    const tool = {
      kind: "tool_call",
      key: "t1",
      toolCallId: "call1",
      toolName: "exec_command",
      toolInput: { cmd: "ls" },
      status: "complete",
      result: { content: "same output", isError: false },
    };
    handleSupervisorTurnFinished("conv-d", [tool, { ...tool, key: "t2", toolCallId: "call2" }, { ...tool, key: "t3", toolCallId: "call3" }, { ...tool, key: "t4", toolCallId: "call4" }] as never, {});
    const saved = JSON.parse(readFileSync(join(dir, ".letta", "runs", "conv-d", "state.json"), "utf8"));
    expect(saved.status).toBe("stalled");
    dismissSupervisor("conv-d");
  });
});

describe("supervisor continuation transcript projection", () => {
  it("hides the control block but keeps a visible marker + auto metadata", () => {
    const row = toChatRow({
      kind: "user",
      key: "user:auto",
      text: '<supervisor-continuation mode="research" turn="3">\nDo the next sweep.\n</supervisor-continuation>\n\n[Supervisor continuation - turn 3]',
    } as never);
    expect(row.kind).toBe("user");
    if (row.kind !== "user") return;
    expect(row.text).toBe("[Supervisor continuation - turn 3]");
    expect(row.supervisorAuto).toEqual({ mode: "research", turn: 3 });
  });
});
