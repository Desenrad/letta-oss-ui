/* Memory git history helpers: commit log for the MemFS repo and commit diff views. */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { MemoryCommit, MemoryCommitDiff, MemoryDiffFile } from "../types.js";

const RECORD = "\u001e";
const FIELD = "\u001f";

function git(dir: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      ["-C", dir, ...args],
      { timeout: 15_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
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
  const dirs: string[] = [];
  const localRoot = process.env.LETTA_LOCAL_BACKEND_DIR?.trim();
  if (localRoot) {
    dirs.push(
      join(localRoot, "memfs", agentId, "memory"),
      join(localRoot, "memfs", agentId),
    );
  }
  dirs.push(
    join(home, ".letta", "agents", agentId, "memory"),
    join(home, ".letta", "lc-local-backend", "memfs", agentId, "memory"),
    join(home, ".letta", "lc-local-backend", "memfs", agentId),
  );
  return dirs;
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

function memoryDir(agentId: string): string | null {
  return memoryDirs(agentId).find((candidate) => existsSync(join(candidate, ".git"))) ?? null;
}

/** Unified diff for one memory commit, parsed into files and numbered lines. */
export async function memoryCommitDiff(agentId: string, sha: string): Promise<MemoryCommitDiff> {
  const dir = memoryDir(agentId);
  if (!dir || !/^[0-9a-f]{4,64}$/i.test(sha)) return { sha, files: [] };
  let raw: string;
  try {
    raw = await git(dir, ["show", "--format=", "--patch", "--no-color", "--unified=3", sha]);
  } catch {
    raw = "";
  }
  if (!raw.trim()) {
    try {
      raw = await git(dir, ["diff", "--no-color", "--unified=3", `${sha}^`, sha]);
    } catch {
      raw = "";
    }
  }
  const files: MemoryDiffFile[] = [];
  let current: MemoryDiffFile | null = null;
  let oldLine = 0;
  let newLine = 0;
  let pendingOld = "";
  let pendingNew = "";
  const finish = () => {
    if (!current) return;
    if (!current.path) current.path = pendingNew || pendingOld || "(unknown)";
    if (current.lines.length > 0) files.push(current);
    current = null;
  };
  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) {
      finish();
      pendingOld = "";
      pendingNew = "";
      current = { path: "", status: "modified", lines: [] };
      continue;
    }
    if (!current) continue;
    if (line.startsWith("new file mode")) {
      current.status = "added";
      continue;
    }
    if (line.startsWith("deleted file mode")) {
      current.status = "deleted";
      continue;
    }
    if (line.startsWith("rename from ")) {
      current.status = "renamed";
      current.oldPath = line.slice("rename from ".length).trim();
      continue;
    }
    if (line.startsWith("--- ")) {
      pendingOld = line.slice(4).trim().replace(/^a\//, "");
      if (pendingOld === "/dev/null") pendingOld = "";
      continue;
    }
    if (line.startsWith("+++ ")) {
      pendingNew = line.slice(4).trim().replace(/^b\//, "");
      if (pendingNew === "/dev/null") pendingNew = "";
      current.path = pendingNew || pendingOld || current.path;
      continue;
    }
    if (line.startsWith("@@")) {
      const match = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (match) {
        oldLine = Number(match[1]);
        newLine = Number(match[2]);
      }
      current.lines.push({ kind: "hunk", oldNumber: null, newNumber: null, text: line });
      continue;
    }
    if (line.startsWith("+")) {
      current.lines.push({ kind: "add", oldNumber: null, newNumber: newLine++, text: line.slice(1) });
    } else if (line.startsWith("-")) {
      current.lines.push({ kind: "del", oldNumber: oldLine++, newNumber: null, text: line.slice(1) });
    } else if (line.startsWith(" ")) {
      current.lines.push({ kind: "context", oldNumber: oldLine++, newNumber: newLine++, text: line.slice(1) });
    }
  }
  finish();
  return { sha, files };
}
