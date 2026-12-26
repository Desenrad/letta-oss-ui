/**
 * Strata is the tuned local engine that serves the Qwen4 pack on :8091 with an
 * OpenAI-compatible API. Everything that talks to it lives here so the startup
 * path (main.ts), the IPC handlers (ipc.ts), and the model picker all share one
 * launcher, one probe, and one set of launch arguments instead of three copies
 * that drift apart.
 */

import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getSettings } from "./settings.js";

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
export function runStrataHidden(args: string[]): boolean {
  const cmd = strataLauncherPath();
  if (!existsSync(cmd)) return false;
  const child = spawn(cmd, args, {
    shell: true,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
  return true;
}

/** Map the UI's thinking level onto Strata's --thinking/--effort flags. */
function strataReasoningArgs(): string[] {
  const level = getSettings().reasoningLevel || "";
  if (!level) return [];
  if (level === "none") return ["--thinking", "off", "--effort", "off"];
  // Strata's --effort low is only a prompt hint ("keep thinking brief"); without
  // a hard reasoning budget Qwen4 can still think for 15k+ tokens. Match
  // Strata's own low variant with reasoning-budget-tokens=2048 (minimal 1024).
  if (level === "minimal") {
    return ["--thinking", "on", "--effort", "low", "--set", "reasoning-budget-tokens=1024"];
  }
  if (level === "low") {
    return ["--thinking", "on", "--effort", "low", "--set", "reasoning-budget-tokens=2048"];
  }
  if (level === "medium") {
    return ["--thinking", "on", "--effort", "high", "--set", "reasoning-budget-tokens=8192"];
  }
  if (level === "xhigh") return ["--thinking", "on", "--effort", "xhigh"];
  // high maps to Strata's "high"; there is no medium tier; no hard cap on high/xhigh.
  return ["--thinking", "on", "--effort", "high"];
}

let strataStarting = false;

/** True after this app launched Strata until it serves or is stopped. */
export function isStrataStarting(): boolean {
  return strataStarting;
}

/** Launch the tuned Qwen4 preset on :8091, local access, no API key, no vision, no TUI. */
export function launchStrataPreset(): boolean {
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
    "256k",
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
): Promise<{ ok: boolean; model?: string; error?: string }> {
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
    if (await detectStrataLoading()) {
      strataStarting = true;
    } else if (!launchStrataPreset()) {
      return { ok: false, error: `Strata launcher failed to start: ${launcher}` };
    }
    for (let i = 0; i < maxPolls; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, pollMs));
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
