import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let userData: string;
let previousBackend: string | undefined;
type Usage = typeof import("../../src/electron/libs/usage");
let usage: Usage;

vi.mock("electron", () => ({
  app: { getPath: () => userData },
}));

beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), "oss-ui-usage-"));
  previousBackend = process.env.LETTA_LOCAL_BACKEND_DIR;
  process.env.LETTA_LOCAL_BACKEND_DIR = join(userData, "backend");
  vi.resetModules();
  usage = await import("../../src/electron/libs/usage");
});

afterEach(() => {
  if (previousBackend === undefined) delete process.env.LETTA_LOCAL_BACKEND_DIR;
  else process.env.LETTA_LOCAL_BACKEND_DIR = previousBackend;
  rmSync(userData, { recursive: true, force: true });
});

describe("usage ledger", () => {
  it("records positive costs and summarizes by model and budget level", async () => {
    const now = Date.now();
    usage.recordUsage({ ts: now, conversationId: "c1", model: "openai/gpt", costUsd: 40 });
    usage.recordUsage({ ts: now, conversationId: "c1", model: "openai/gpt", costUsd: 35 });
    usage.recordUsage({ ts: now, conversationId: "c2", model: "anthropic/claude", costUsd: 10 });
    usage.recordUsage({ ts: now, conversationId: "c3", model: "llama.cpp/qwen4", costUsd: 0 });
    const summary = await usage.getUsageSummary(100);
    expect(summary.monthUsd).toBeCloseTo(85, 5);
    expect(summary.turns).toBe(3);
    expect(summary.level).toBe("warn85");
    expect(summary.byModel[0]).toMatchObject({ model: "openai/gpt", turns: 2, costUsd: 75 });
  });

  it("flags 70/95/over thresholds", async () => {
    const now = Date.now();
    usage.recordUsage({ ts: now, conversationId: "c1", model: "m", costUsd: 70 });
    expect((await usage.getUsageSummary(100)).level).toBe("warn70");
    usage.recordUsage({ ts: now, conversationId: "c1", model: "m", costUsd: 25 });
    expect((await usage.getUsageSummary(100)).level).toBe("warn95");
    usage.recordUsage({ ts: now, conversationId: "c1", model: "m", costUsd: 6 });
    expect((await usage.getUsageSummary(100)).level).toBe("over");
  });
});