/**
 * Strata is the tuned local engine that serves the Qwen4 pack on :8091 with an
 * OpenAI-compatible API. Everything that talks to it lives here so the startup
 * path (main.ts), the IPC handlers (ipc.ts), and the model picker all share one
 * launcher, one probe, and one set of launch arguments instead of three copies
 * that drift apart.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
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
  if (level === "minimal" || level === "low") return ["--thinking", "on", "--effort", "low"];
  if (level === "xhigh") return ["--thinking", "on", "--effort", "xhigh"];
  // medium/high map to Strata's "high"; there is no medium tier.
  return ["--thinking", "on", "--effort", "high"];
}

/** Launch the tuned Qwen4 preset on :8091, local access, no API key, no vision, no TUI. */
export function launchStrataPreset(): boolean {
  return runStrataHidden([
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
  if (models.length === 0) {
    const launcher = strataLauncherPath();
    if (!existsSync(launcher)) {
      return { ok: false, error: `Strata launcher not found: ${launcher}` };
    }
    if (!launchStrataPreset()) {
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
    return { ok: false, error: `Strata did not answer on :${STRATA_PORT} (check GPU memory / Strata log)` };
  }
  return { ok: true, model };
}

/** Ask Strata to stop and wait until :8091 goes quiet, so the GPU is free. */
export async function stopStrata(pollMs = 500, maxPolls = 240): Promise<boolean> {
  if ((await probeStrataModels()).length === 0) return true;
  if (!existsSync(strataLauncherPath())) return false;
  runStrataHidden(["launch", "--stop"]);
  for (let i = 0; i < maxPolls; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    if ((await probeStrataModels()).length === 0) return true;
    // A slow drain can miss the first stop signal; nudge it again at halfway.
    if (i === Math.floor(maxPolls / 2)) runStrataHidden(["launch", "--stop"]);
  }
  return false;
}
