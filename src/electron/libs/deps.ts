/* Checks local-model dependencies (Python, GPU tools, binaries) and reports missing items with impact instead of crashing. */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { totalmem } from "node:os";
import type { DependencyItem, DepReport } from "../types.js";

/**
 * What the local-model features actually need on this machine, checked rather
 * than assumed. A missing item is reported with what it costs, not as a crash:
 * the app runs without any of the optional ones.
 */

/** Run a program with --version and return its first line, or null if absent. */
function version(program: string, args = ["--version"]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(program, args, { timeout: 5_000, windowsHide: true }, (error, stdout, stderr) => {
      if (error) return resolve(null);
      const line = `${stdout ?? ""}\n${stderr ?? ""}`.split(/\r?\n/).find((part) => part.trim());
      resolve(line ? line.trim() : "present");
    });
  });
}

async function ollamaStatus(): Promise<DependencyItem> {
  try {
    const response = await fetch("http://127.0.0.1:11434/api/version", {
      signal: AbortSignal.timeout(2_000),
    });
    if (!response.ok) throw new Error(String(response.status));
    const body = (await response.json()) as { version?: string };
    return {
      name: "Ollama",
      ok: true,
      required: true,
      detail: `running at 127.0.0.1:11434, version ${body.version ?? "?"}`,
    };
  } catch {
    return {
      name: "Ollama",
      ok: false,
      required: true,
      detail: "not reachable at 127.0.0.1:11434; local models cannot load or run",
    };
  }
}

export async function getDependencies(): Promise<DepReport> {
  const [ollama, nvidia, llamaServer] = await Promise.all([
    ollamaStatus(),
    version("nvidia-smi", ["--query-gpu=name", "--format=csv,noheader"]),
    version("llama-server"),
  ]);
  const items: DependencyItem[] = [
    ollama,
    {
      name: "NVIDIA GPU",
      ok: nvidia !== null,
      required: false,
      detail: nvidia ?? "nvidia-smi not found; local models run on the CPU only",
    },
    {
      name: "llama-server",
      ok: llamaServer !== null || existsSync("llama-server.exe"),
      required: false,
      detail:
        llamaServer ??
        "not on PATH; the Serve tab can only show servers you start yourself",
    },
    {
      name: "System memory",
      ok: true,
      required: true,
      detail: `${Math.round(totalmem() / 1024 ** 3)} GB total`,
    },
  ];
  return { items };
}
