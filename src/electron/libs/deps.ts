/* Checks local-model dependencies (Python, GPU tools, binaries) and reports missing items with impact instead of crashing. */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { totalmem } from "node:os";
import { findLlamaServer } from "./fit.js";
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
      required: false,
      detail:
        "Not running at 127.0.0.1:11434. Ollama may not be installed, or it is not started.",
      installUrl: "https://ollama.com/download",
      installHint: "Install Ollama from the link above, launch it (or run: ollama serve), then CHECK AGAIN.",
    };
  }
}

export async function getDependencies(): Promise<DepReport> {
  const [ollama, nvidia, llamaVersion] = await Promise.all([
    ollamaStatus(),
    version("nvidia-smi", ["--query-gpu=name", "--format=csv,noheader"]),
    version("llama-server"),
  ]);
  const llamaBinary = findLlamaServer();
  const llamaFound = existsSync(llamaBinary) || llamaVersion !== null;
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
      ok: llamaFound,
      required: false,
      detail: llamaFound
        ? llamaVersion ?? `found at ${llamaBinary}`
        : "Not found. llama.cpp is optional: install it only if you want to run GGUF files that Ollama does not handle.",
      ...(llamaFound
        ? {}
        : {
            installUrl: "https://github.com/ggml-org/llama.cpp/releases",
            installHint:
              "Easiest local setup: install Ollama (above). For llama.cpp, download a release or build it, then add llama-server(.exe) to PATH or set LLAMA_SERVER_DIR.",
          }),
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
