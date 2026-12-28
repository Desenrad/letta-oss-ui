/**
 * Strata is the tuned local engine that serves the Qwen4 pack on :8091 with an
 * OpenAI-compatible API. Everything that talks to it lives here so the startup
 * path (main.ts), the IPC handlers (ipc.ts), and the model picker all share one
 * launcher, one probe, and one set of launch arguments instead of three copies
 * that drift apart.
 */

import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getSettings } from "./settings.js";
import { checkGpuLoadSafety, gameBlockingLoad } from "./performance.js";
import type { AppEvent } from "../types.js";

/** The port Strata serves its OpenAI-compatible API on. */
export const STRATA_PORT = 8091;
export const STRATA_BASE_URL = `http://127.0.0.1:${STRATA_PORT}/v1`;

/** The tuned preset: Qwen4-35B-A3B GSQ-RCO IQ3_XXS at a 128K context window. */
export const STRATA_PRESET = "Qwen4-GSQ-IQ3_XXS-128K";

/** Where the Strata terminal launcher lives, overridable for a dev install. */
export function strataLauncherPath(): string {
  return (
    process.env.STRATA_CMD ||
    join(process.env.LOCALAPPDATA || "", "Strata", "terminal", "current", "bin", "strata.cmd")
  );
}

/**
 * Spawn the Strata terminal hidden without a console window. `shell: true`
 * lets Node quote the .cmd launcher correctly; hand-building a `/s /c` line
 * broke the quoted path so launch/stop silently did nothing.
 */
type CommandConsoleEvent = Extract<AppEvent, { type: "command.console" }>;
let commandConsoleEmitter: ((event: CommandConsoleEvent) => void) | null = null;
let consoleSeq = 0;

/** Route hidden commands' output to the in-app temporary console. */
export function setStrataConsoleEmitter(emitter: ((event: CommandConsoleEvent) => void) | null): void {
  commandConsoleEmitter = emitter;
}

export function runStrataHidden(args: string[]): boolean {
  const cmd = strataLauncherPath();
  if (!existsSync(cmd)) return false;
  const id = `strata-${Date.now()}-${++consoleSeq}`;
  const label = args.includes("--stop") ? "Strata stop" : "Strata";
  const command = `strata ${args.join(" ")}`;
  const send = (text: string, done = false, error = false) => {
    commandConsoleEmitter?.({
      type: "command.console",
      id,
      label,
      command,
      text,
      ...(done ? { done: true, error } : {}),
    });
  };
  send(`> ${command}\n`);
  const child = spawn(cmd, args, {
    shell: true,
    detached: false,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdout?.on("data", (chunk) => send(String(chunk)));
  child.stderr?.on("data", (chunk) => send(String(chunk)));
  child.on("error", (error) => send(`\n[Strata launcher error] ${error.message}\n`, true, true));
  child.on("close", (code) => {
    if (code === 0) send("\n[Strata launcher finished]\n", true, false);
    else send(`\n[Strata launcher exited with code ${code ?? "unknown"}]\n`, true, true);
  });
  child.unref();
  return true;
}

/** Map the UI's thinking level onto Strata's --thinking/--effort flags. */
function strataReasoningArgs(): string[] {
  const level = getSettings().reasoningLevel || "";
  if (!level) return [];
  if (level === "none") return ["--thinking", "off", "--effort", "off"];
  if (level === "minimal" || level === "low") return ["--thinking", "on", "--effort", "low"];
  if (level === "xhigh") return ["--thinking", "on", "--effort", "xhigh"];
  // medium/high map to Strata's "high"; there is no medium tier.
  return ["--thinking", "on", "--effort", "high"];
}

/** Hard thinking-token caps for Strata server settings (matches Strata's own low variant). */
function strataReasoningBudgetTokens(level: string): number | null {
  if (level === "minimal") return 1024;
  if (level === "low") return 2048;
  if (level === "medium") return 8192;
  return null;
}

/** Strata launch carries server settings saved in the previous run config.
 * reasoning_budget_tokens is a server setting, not an engine flag, so write it
 * into the launch config before `strata launch` rebuilds/carries it. */
function applyStrataServerReasoningBudget(): void {
  const configPath = join(
    process.env.LOCALAPPDATA || "",
    "Strata",
    "launch",
    `${STRATA_PRESET.toLowerCase()}.json`,
  );
  if (!existsSync(configPath)) return;
  try {
    const cfg = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    const budget = strataReasoningBudgetTokens(getSettings().reasoningLevel || "");
    if (budget === null) {
      if ("reasoning_budget_tokens" in cfg) {
        delete cfg.reasoning_budget_tokens;
        writeFileSync(configPath, JSON.stringify(cfg, null, 2), "utf8");
      }
    } else if (cfg.reasoning_budget_tokens !== budget) {
      cfg.reasoning_budget_tokens = budget;
      writeFileSync(configPath, JSON.stringify(cfg, null, 2), "utf8");
    }
  } catch {
    // A malformed or missing config is left for Strata itself to rebuild.
  }
}

let strataStarting = false;

/** True after this app launched Strata until it serves or is stopped. */
export function isStrataStarting(): boolean {
  return strataStarting;
}

/** Launch the tuned Qwen4 preset on :8091, local access, no API key, no vision, no TUI. */
/** The context size to launch Strata with; follows the pinned setting. */
function strataContextArg(): string {
  const limit = getSettings().contextWindowLimit;
  if (!limit || !Number.isFinite(limit) || limit <= 0) return "256k";
  const k = Math.round(limit / 1024);
  return Math.abs(k * 1024 - limit) < 1 ? `${k}k` : String(Math.round(limit));
}

export function launchStrataPreset(): boolean {
  applyStrataServerReasoningBudget();
  const launched = runStrataHidden([
    "launch",
    "--preset",
    STRATA_PRESET,
    "--port",
    String(STRATA_PORT),
    "--access",
    "local",
    "--no-api-key",
    "--vision",
    "off",
    "--context",
    strataContextArg(),
    ...strataReasoningArgs(),
    "--no-tui",
  ]);
  if (launched) strataStarting = true;
  return launched;
}

/** The model ids Strata is serving right now. Empty when it is down or not answering. */
export async function probeStrataModels(): Promise<string[]> {
  try {
    const response = await fetch(`${STRATA_BASE_URL}/models`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) return [];
    const body = (await response.json()) as { data?: Array<{ id?: string }> };
    return (body.data ?? []).map((entry) => String(entry.id ?? "")).filter(Boolean);
  } catch {
    return [];
  }
}

let loadingProbeCache: { at: number; loading: boolean } | null = null;

/** Detect a Strata engine process already loading the model even when :8091 is
 * not answering yet (for example a Strata CMD launched at startup/earlier). */
export async function detectStrataLoading(): Promise<boolean> {
  if (loadingProbeCache && Date.now() - loadingProbeCache.at < 1500) return loadingProbeCache.loading;
  const finish = (loading: boolean) => {
    loadingProbeCache = { at: Date.now(), loading };
    return loading;
  };
  if (process.platform !== "win32") return finish(false);
  return await new Promise<boolean>((resolve) => {
    execFile(
      "tasklist",
      ["/FI", "IMAGENAME eq strata.exe", "/FO", "CSV", "/NH"],
      { timeout: 3000, windowsHide: true },
      (error, stdout) => resolve(finish(!error && /strata\.exe/i.test(stdout))),
    );
  });
}

/** Check that Strata's saved Qwen4 preset config and its model/pack files exist.
 * Strata's launch command serves existing files; it does not install models. */
function checkStrataPresetFiles(): { ok: true } | { ok: false; error: string } {
  const launchDir = join(process.env.LOCALAPPDATA || "", "Strata", "launch");
  const presetFile = join(launchDir, `${STRATA_PRESET.toLowerCase()}.json`);
  if (!existsSync(presetFile)) {
    return {
      ok: false,
      error:
        "Strata is installed, but its Qwen4 preset has not been set up yet. Open Strata and download/prepare Qwen4 (or run: strata install), then try again - or use llama.cpp/Ollama instead.",
    };
  }
  try {
    const config = JSON.parse(readFileSync(presetFile, "utf8")) as {
      args?: string[];
      tokenizer?: string;
    };
    const args = Array.isArray(config.args) ? config.args : [];
    const pathFlags = new Set([
      "--pack",
      "--native",
      "--native-dense-gguf",
      "--ple-gguf",
      "--expert-profile",
      "--qwen4-mtp",
      "--dfly-model",
    ]);
    const paths: string[] = [];
    for (let i = 0; i < args.length; i += 1) {
      const flag = args[i];
      if (flag && pathFlags.has(flag) && args[i + 1]) paths.push(args[i + 1]!);
    }
    if (config.tokenizer) paths.push(config.tokenizer);
    const missing = [...new Set(paths)].filter((item) => !existsSync(item));
    if (missing.length > 0) {
      const names = missing.map((item) => item.split(/[\\/]/).pop() || item).slice(0, 4);
      return {
        ok: false,
        error: `Strata's Qwen4 preset is missing model files (${names.join(", ")}). Open Strata and finish downloading/preparing Qwen4 (or run: strata install), then try again - or use llama.cpp/Ollama instead.`,
      };
    }
  } catch {
    // Unreadable preset config: let the launcher report its own error.
  }
  return { ok: true };
}

/**
 * Strata up and serving on :8091. When it is down, launch the preset and poll
 * until it answers; a cold load of the 128K preset takes minutes, so the poll
 * budget is generous. Returns the first served model id, or an error string.
 */
export async function ensureStrata(
  pollMs = 2000,
  maxPolls = 90,
): Promise<{ ok: boolean; model?: string; error?: string; cancelled?: boolean }> {
  let models = await probeStrataModels();
  if (models.length > 0) strataStarting = false;
  if (models.length === 0) {
    const launcher = strataLauncherPath();
    if (!existsSync(launcher)) {
      return {
        ok: false,
        error:
          "Strata is not installed on this PC. Install Strata to use its Qwen4 preset, or switch to llama.cpp/Ollama instead.",
      };
    }
    const preflight = checkStrataPresetFiles();
    if (!preflight.ok) return { ok: false, error: preflight.error };
    const gpuCheck = await checkGpuLoadSafety();
    if (!gpuCheck.ok) {
      return {
        ok: false,
        cancelled: true,
        error: `Strata load paused: ${gpuCheck.reason ?? "GPU is not available for Strata"}`,
      };
    }
    if (await detectStrataLoading()) {
      strataStarting = true;
    } else if (!launchStrataPreset()) {
      return { ok: false, error: `Strata launcher failed to start: ${launcher}` };
    }
    for (let i = 0; i < maxPolls; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, pollMs));
      const blocked = await gameBlockingLoad();
      if (blocked) {
        await stopStrata();
        strataStarting = false;
        return { ok: false, cancelled: true, error: `Strata load paused: ${blocked}` };
      }
      models = await probeStrataModels();
      if (models.length > 0) break;
    }
  }
  const model = models[0];
  if (!model) {
    // Do not leave a silently-failing startup process behind holding GPU memory.
    await stopStrata();
    return { ok: false, error: `Strata did not answer on :${STRATA_PORT} (check GPU memory / Strata log)` };
  }
  strataStarting = false;
  return { ok: true, model };
}

/** Ask Strata to stop and wait until :8091 goes quiet, so the GPU is free. */
export async function stopStrata(pollMs = 500, maxPolls = 240): Promise<boolean> {
  const wasStarting = strataStarting;
  strataStarting = false;
  if (!existsSync(strataLauncherPath())) return (await probeStrataModels()).length === 0;
  const wasServing = (await probeStrataModels()).length > 0;
  // Nothing serving and we did not launch it: avoid spawning the CLI needlessly.
  if (!wasServing && !wasStarting) return true;
  runStrataHidden(["launch", "--stop"]);
  if (!wasServing) {
    // It is still loading, so it cannot answer a probe yet; give the stop
    // command a moment to cancel the loader before the app exits.
    await new Promise((resolve) => setTimeout(resolve, Math.min(400, pollMs)));
    return true;
  }
  for (let i = 0; i < maxPolls; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    if ((await probeStrataModels()).length === 0) return true;
    // A slow drain can miss the first stop signal; nudge it again at halfway.
    if (i === Math.floor(maxPolls / 2)) runStrataHidden(["launch", "--stop"]);
  }
  return false;
}
