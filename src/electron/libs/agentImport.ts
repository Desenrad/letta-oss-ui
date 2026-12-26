/* Reads an exported Letta Agent File (.af/.json) or a local agent memory folder
 * into memory files that can be written into a newly created local agent. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative, sep } from "node:path";
import type { ImportableAgent } from "../types.js";

export type AgentImportData = {
  name?: string;
  description?: string;
  files: Record<string, string>;
};

const SKIP_DIRS = new Set([".git", "node_modules", "notes-history", ".letta", "memory-worktrees"]);

function sanitizePath(raw: string): string | null {
  const clean = raw.replace(/\\/g, "/").replace(/^\/+/, "").replace(/^\.\//, "");
  if (!clean || clean.includes("..") || clean.startsWith(".git/")) return null;
  if (!/\.(md|markdown|txt)$/i.test(clean)) return null;
  return clean;
}

function frontmatter(label: string, description: string, value: string): string {
  const trimmed = value.trimStart();
  if (trimmed.startsWith("---")) return value;
  return `---\nlabel: ${label}\ndescription: ${description}\n---\n\n${value}`;
}

function readDirectory(root: string, customName?: string): AgentImportData {
  let base = root;
  const nested = join(root, "memory");
  try {
    if (statSync(nested).isDirectory()) base = nested;
  } catch {
    // no nested memory folder
  }
  const files: Record<string, string> = {};
  const walk = (dir: string, depth: number) => {
    if (depth > 8) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name), depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = relative(base, join(dir, entry.name)).split(sep).join("/");
      if (!/\.(md|markdown|txt)$/i.test(rel)) continue;
      try {
        files[rel] = readFileSync(join(dir, entry.name), "utf8");
      } catch {
        // skip unreadable
      }
    }
  };
  walk(base, 0);
  const ordered: Record<string, string> = {};
  for (const key of Object.keys(files).sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))) {
    ordered[key] = files[key]!;
  }
  if (Object.keys(ordered).length === 0) {
    throw new Error(`No memory markdown files found in ${base}. Choose the memory folder (the one containing MEMORY.md and system/).`);
  }
  const derivedName = base !== root ? basename(root) : basename(root);
  return {
    ...(customName?.trim() ? { name: customName.trim() } : { name: derivedName.replace(/^agent-local-/, "Agent ") }),
    files: ordered,
  };
}

type Json = Record<string, unknown>;

function readAgentFile(filePath: string, customName?: string): AgentImportData {
  const raw = readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Plain markdown/text file: treat as a persona/notes file.
    if (/\.(md|markdown|txt)$/i.test(filePath)) {
      return {
        name: customName?.trim() || basename(filePath).replace(/\.[^.]+$/, ""),
        files: { "system/persona.md": frontmatter("persona", "Imported from a text/markdown file", raw) },
      };
    }
    throw new Error("That file is not valid JSON or markdown. Export an Agent File (.af) from Letta or pick a memory folder.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Unrecognized Agent File: expected a JSON object with agent data.");
  }
  const root = parsed as Json;
  const agentsValue = root.agents;
  const agentValue = Array.isArray(agentsValue) ? agentsValue[0] : (agentsValue ?? root.agent ?? root);
  const agent = (agentValue && typeof agentValue === "object" ? agentValue : {}) as Json;
  const files: Record<string, string> = {};
  const blocks = (agent.memory_blocks ?? agent.blocks ?? root.blocks ?? []) as unknown;
  if (Array.isArray(blocks)) {
    for (const rawBlock of blocks) {
      if (!rawBlock || typeof rawBlock !== "object") continue;
      const block = rawBlock as Json;
      const label = String(block.label ?? block.name ?? "").trim();
      const value = block.value;
      if (!label || typeof value !== "string") continue;
      const safe = label.replace(/[^a-zA-Z0-9._/-]+/g, "-").replace(/^[-/]+|[-/]+$/g, "");
      if (!safe) continue;
      const path = safe.includes("/") ? `${safe}.md` : `system/${safe}.md`;
      files[path] = frontmatter(label, String(block.description ?? `Imported memory block ${label}`), value);
    }
  }
  const fileLists: unknown[] = [root.files, agent.files, root.memory_files, agent.memory_files];
  for (const list of fileLists) {
    if (Array.isArray(list)) {
      for (const item of list) {
        if (typeof item === "string") {
          const p = sanitizePath(item);
          if (p) files[p] = raw;
          continue;
        }
        if (!item || typeof item !== "object") continue;
        const entry = item as Json;
        const p = sanitizePath(String(entry.path ?? entry.file_name ?? entry.filename ?? entry.name ?? ""));
        if (!p) continue;
        const content = entry.content ?? entry.text ?? entry.data;
        if (typeof content === "string") files[p] = content;
      }
    } else if (list && typeof list === "object") {
      for (const [key, value] of Object.entries(list as Json)) {
        const p = sanitizePath(key);
        if (!p) continue;
        if (typeof value === "string") files[p] = value;
        else if (value && typeof value === "object") {
          const content = (value as Json).content ?? (value as Json).text;
          if (typeof content === "string") files[p] = content;
        }
      }
    }
  }
  const systemPrompt = agent.system ?? agent.system_prompt ?? root.system;
  if (typeof systemPrompt === "string" && systemPrompt.trim() && !files["system/persona.md"]) {
    files["system/persona.md"] = frontmatter("persona", "Imported system prompt", systemPrompt);
  }
  const ordered: Record<string, string> = {};
  for (const key of Object.keys(files).sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))) {
    ordered[key] = files[key]!;
  }
  if (Object.keys(ordered).length === 0) {
    throw new Error(
      "No memory or files were found in that agent file. Export the agent as a full Agent File (.af) that includes memory, or select its memory folder.",
    );
  }
  return {
    ...(customName?.trim() ? { name: customName.trim() } : {}),
    ...(typeof agent.name === "string" && agent.name.trim() ? { name: customName?.trim() || agent.name.trim() } : {}),
    ...(typeof agent.description === "string" ? { description: agent.description } : {}),
    files: ordered,
  };
}

export function readAgentImport(path: string, customName?: string): AgentImportData {
  const stats = statSync(path);
  if (stats.isDirectory()) return readDirectory(path, customName);
  if (!stats.isFile()) throw new Error("Choose an Agent File (.af/.json) or a memory folder.");
  return readAgentFile(path, customName);
}

function countMemoryFiles(dir: string): number {
  let count = 0;
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) count += countMemoryFiles(join(dir, entry.name));
      } else if (entry.isFile() && /\.(md|markdown|txt)$/i.test(entry.name)) {
        count += 1;
      }
    }
  } catch {
    return 0;
  }
  return count;
}

/** Named agents already stored on this computer (local backend agents and
 * populated ~/.letta/agents memory folders) that can be installed in one click. */
export function listImportableAgents(): ImportableAgent[] {
  const home = homedir();
  const found: ImportableAgent[] = [];
  const backend = join(home, ".letta", "lc-local-backend");
  const agentsDir = join(backend, "agents");
  if (existsSync(agentsDir)) {
    for (const file of readdirSync(agentsDir)) {
      if (!file.endsWith(".json") || file.includes(".bak")) continue;
      try {
        const raw = JSON.parse(readFileSync(join(agentsDir, file), "utf8")) as {
          id?: string;
          name?: string;
          description?: string | null;
          hidden?: boolean;
        };
        const id = raw.id;
        if (!id || raw.hidden) continue;
        const memfs = join(backend, "memfs", id, "memory");
        const legacy = join(backend, id, "memory");
        const path = existsSync(memfs) ? memfs : existsSync(legacy) ? legacy : "";
        if (!path) continue;
        const fileCount = countMemoryFiles(path);
        if (fileCount === 0) continue;
        found.push({
          id,
          name: raw.name?.trim() || id,
          description: raw.description ?? null,
          path,
          source: "local-backend",
          fileCount,
          updatedAt: statSync(path).mtimeMs,
        });
      } catch {
        // ignore malformed agent records
      }
    }
  }
  const cloudAgents = join(home, ".letta", "agents");
  if (existsSync(cloudAgents)) {
    for (const entry of readdirSync(cloudAgents, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const id = entry.name;
      const mem = join(cloudAgents, id, "memory");
      if (!existsSync(mem)) continue;
      const fileCount = countMemoryFiles(mem);
      if (fileCount === 0) continue;
      found.push({
        id,
        name: id,
        description: null,
        path: mem,
        source: "letta-agents",
        fileCount,
        updatedAt: statSync(mem).mtimeMs,
      });
    }
  }
  return found.sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
}
