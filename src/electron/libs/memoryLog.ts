import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { MemoryCommit } from "../types.js";

const RECORD = "\u001e";
const FIELD = "\u001f";

function git(dir: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      ["-C", dir, ...args],
      { timeout: 15_000, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

/**
 * The memory folder is a git repository, so the timeline is its commit log.
 * Two layouts exist on this machine: the MemFS projection for cloud agents and
 * the local backend's own store.
 */
function memoryDirs(agentId: string): string[] {
  const home = homedir();
  return [
    join(home, ".letta", "agents", agentId, "memory"),
    join(home, ".letta", "lc-local-backend", "memfs", agentId, "memory"),
    join(home, ".letta", "lc-local-backend", "memfs", agentId),
  ];
}

export async function listMemoryLog(agentId: string, limit = 100): Promise<MemoryCommit[]> {
  const dir = memoryDirs(agentId).find((candidate) => existsSync(join(candidate, ".git")));
  if (!dir) return [];

  let raw: string;
  try {
    raw = await git(dir, [
      "log",
      `-n${limit}`,
      `--pretty=format:${RECORD}%H${FIELD}%s${FIELD}%cI${FIELD}%an`,
      "--name-only",
    ]);
  } catch {
    return [];
  }

  return raw
    .split(RECORD)
    .filter((record) => record.trim().length > 0)
    .map((record) => {
      const lines = record.split("\n");
      const [sha, message, iso, author] = (lines[0] ?? "").split(FIELD);
      const files = lines
        .slice(1)
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, 12);
      return {
        sha: sha ?? "",
        message: message ?? "",
        timestamp: Date.parse(iso ?? "") || 0,
        author: author ? author : null,
        files,
      };
    })
    .filter((commit) => commit.sha.length > 0);
}
