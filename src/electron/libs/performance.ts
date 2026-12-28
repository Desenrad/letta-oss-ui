/*
 * Game-aware performance mode (adapted from AIview's sentinel design).
 *
 * Watches known game executables, GPU utilization and free VRAM out of process
 * (tasklist + nvidia-smi), holds local models back while the machine is busy,
 * and yields Strata/llama VRAM automatically when a game starts.
 */
import { execFile } from "node:child_process";
import { matchGameProcess } from "./gameProcesses.js";

export type PerformanceMode = "auto" | "off" | "always";

export type PerformanceStatus = {
  mode: PerformanceMode;
  active: boolean;
  reason: string;
  game: string | null;
  startupHold: boolean;
  heldSince: number | null;
  gpuUtilPct: number | null;
  vramUsedMb: number | null;
  vramTotalMb: number | null;
  updatedAt: number;
};

type PerformanceHooks = {
  onChange?: (status: PerformanceStatus) => void;
  onEngage?: (status: PerformanceStatus) => void | Promise<void>;
  onRelease?: (status: PerformanceStatus) => void | Promise<void>;
};

const CONFIG = {
  sampleIntervalMs: 5_000,
  enterGpuPercent: 55,
  exitGpuPercent: 45,
  enterSamples: 6,
  exitSamples: 2,
  startupUtilPercent: 50,
  startupVramFloorMb: 2_500,
  startupRecheckMs: 15_000,
};

let mode: PerformanceMode = "auto";
let hooks: PerformanceHooks = {};
let active = false;
let reason = "";
let game: string | null = null;
let startupHold = false;
let heldSince: number | null = null;
let gpuUtilPct: number | null = null;
let vramUsedMb: number | null = null;
let vramTotalMb: number | null = null;
let gpuStreak = 0;
let quietStreak = 0;
let sampleTimer: NodeJS.Timeout | null = null;
let recheckTimer: NodeJS.Timeout | null = null;
let sampling = false;
let started = false;
let gpuGraceUntil = 0;

function normalizeMode(value: unknown): PerformanceMode {
  return value === "off" || value === "always" ? value : "auto";
}

export function getPerformanceStatus(): PerformanceStatus {
  return {
    mode,
    active,
    reason,
    game,
    startupHold,
    heldSince,
    gpuUtilPct,
    vramUsedMb,
    vramTotalMb,
    updatedAt: Date.now(),
  };
}

function emit(): void {
  hooks.onChange?.(getPerformanceStatus());
}

function runText(file: string, args: string[], timeout = 4000): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value: string | null) => {
      if (done) return;
      done = true;
      resolve(value);
    };
    try {
      execFile(
        file,
        args,
        { timeout, windowsHide: true, encoding: "utf8", maxBuffer: 2 * 1024 * 1024 },
        (error, stdout) => finish(error ? null : String(stdout ?? "")),
      );
    } catch {
      finish(null);
    }
  });
}

/** Read running process image names. */
export async function listProcessNames(): Promise<string[]> {
  if (process.platform === "win32") {
    const out = await runText("tasklist", ["/FO", "CSV", "/NH"], 5000);
    if (!out) return [];
    const names: string[] = [];
    for (const line of out.split(/\r?\n/)) {
      const match = /^"([^"]+)"/.exec(line.trim());
      if (match?.[1]) names.push(match[1]);
    }
    return names;
  }
  const out = await runText("ps", ["-eo", "comm="], 4000);
  return (out ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

/** Query the NVIDIA GPU if nvidia-smi is available. Never throws. */
export async function sampleGpu(): Promise<{
  utilPct: number | null;
  usedMb: number | null;
  totalMb: number | null;
}> {
  const out = await runText(
    "nvidia-smi",
    ["--query-gpu=utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"],
    4000,
  );
  if (!out) return { utilPct: null, usedMb: null, totalMb: null };
  const line = out.split(/\r?\n/).find((entry) => entry.trim().length > 0);
  if (!line) return { utilPct: null, usedMb: null, totalMb: null };
  const values = line.split(",").map((part) => Number.parseFloat(part.trim()));
  const [util, used, total] = values;
  return {
    utilPct: Number.isFinite(util) ? util : null,
    usedMb: Number.isFinite(used) ? used : null,
    totalMb: Number.isFinite(total) ? total : null,
  };
}

export function findRunningGame(processNames: string[]): { exe: string; name: string } | null {
  for (const processName of processNames) {
    const name = matchGameProcess(processName);
    if (name) return { exe: processName.toLowerCase(), name };
  }
  return null;
}

/**
 * Pre-load safety check: refuse local model/Strata loads while a game or other
 * heavy GPU workload is active, or when there is no usable NVIDIA GPU / free
 * VRAM. The caller returns this reason as a warning to the user.
 */
export async function checkGpuLoadSafety(): Promise<{ ok: boolean; reason?: string }> {
  const [processes, gpu] = await Promise.all([listProcessNames(), sampleGpu()]);
  const runningGame = findRunningGame(processes);
  if (runningGame) {
    return {
      ok: false,
      reason: `${runningGame.name} is using the GPU. Loading a model now will starve the entire system for VRAM and cause severe lag. Turn off the game first, then try loading the model again.`,
    };
  }
  const status = getPerformanceStatus();
  if (mode !== "off" && active) {
    return {
      ok: false,
      reason: `Performance Mode is active (${status.reason}). Loading a model now would compete with the active GPU workload and starve the entire system for VRAM. Close games or wait for the GPU to be free, then try again.`,
    };
  }
  if (gpu.totalMb === null || gpu.usedMb === null) {
    return {
      ok: false,
      reason:
        "No NVIDIA GPU was detected by nvidia-smi. Make sure the GPU and driver are available before loading a local model; loading without one can fail or fall back to CPU.",
    };
  }
  const freeMb = gpu.totalMb - gpu.usedMb;
  if (gpu.totalMb > 0 && freeMb < 1024) {
    return {
      ok: false,
      reason: `Only ${Math.round(freeMb)} MiB of GPU VRAM is free. Loading a model now will starve the entire system for VRAM and cause severe lag. Close games or other GPU apps first, then try again.`,
    };
  }
  return { ok: true };
}

/**
 * Lightweight mid-load guard: true when a game starts while a model is already
 * loading, or Performance Mode becomes active. Used by the load polling loops
 * so a late game launch cancels cleanly instead of surfacing a process crash.
 */
export async function gameBlockingLoad(): Promise<string | null> {
  const runningGame = findRunningGame(await listProcessNames());
  if (runningGame) {
    return `${runningGame.name} started using the GPU. The load was paused so the game is not starved for VRAM. Close the game, then load the model again.`;
  }
  const status = getPerformanceStatus();
  if (mode !== "off" && active) {
    return `Performance Mode became active (${status.reason}). The load was paused so it does not compete for GPU memory.`;
  }
  return null;
}

/** Our own local engines must not look like foreign GPU contention. */
export function hasOwnEngineProcess(processNames: string[]): boolean {
  return processNames.some((name) =>
    /^(strata|llama-server|llama-cli|ollama)(\.exe)?$/i.test(name.trim()),
  );
}

function stopTimers(): void {
  if (sampleTimer) {
    clearInterval(sampleTimer);
    sampleTimer = null;
  }
  if (recheckTimer) {
    clearInterval(recheckTimer);
    recheckTimer = null;
  }
}

async function setActive(next: boolean, nextReason: string, opts: { game?: string | null; startupHold?: boolean } = {}): Promise<void> {
  const nextGame = opts.game ?? null;
  const nextHold = opts.startupHold ?? false;
  if (active === next) {
    const changed = reason !== nextReason || game !== nextGame || startupHold !== nextHold;
    reason = nextReason;
    game = nextGame;
    startupHold = nextHold;
    if (changed) emit();
    return;
  }
  active = next;
  reason = nextReason;
  game = nextGame;
  startupHold = nextHold;
  heldSince = next ? Date.now() : null;
  if (!next) gpuGraceUntil = Date.now() + 60_000;
  emit();
  const status = getPerformanceStatus();
  try {
    if (next) await hooks.onEngage?.(status);
    else await hooks.onRelease?.(status);
  } catch {
    // Performance hooks are best-effort; status stays truthful either way.
  }
}

async function probe(): Promise<{
  processes: string[];
  game: { exe: string; name: string } | null;
  ownEngine: boolean;
  gpu: { utilPct: number | null; usedMb: number | null; totalMb: number | null };
}> {
  const [processes, gpu] = await Promise.all([listProcessNames(), sampleGpu()]);
  return {
    processes,
    game: findRunningGame(processes),
    ownEngine: hasOwnEngineProcess(processes),
    gpu,
  };
}

async function startupProbe(): Promise<{ busy: boolean; reasons: string[]; game: { exe: string; name: string } | null }> {
  const { game: runningGame, ownEngine, gpu } = await probe();
  gpuUtilPct = gpu.utilPct;
  vramUsedMb = gpu.usedMb;
  vramTotalMb = gpu.totalMb;
  const reasons: string[] = [];
  if (runningGame) reasons.push(`game running: ${runningGame.name}`);
  // Do not count our own previously-started engine as external contention.
  if (!runningGame && !ownEngine) {
    if (gpu.utilPct !== null && gpu.utilPct >= CONFIG.startupUtilPercent) {
      reasons.push(`GPU utilization ${Math.round(gpu.utilPct)}%`);
    }
    if (
      gpu.totalMb !== null &&
      gpu.usedMb !== null &&
      gpu.totalMb - gpu.usedMb < CONFIG.startupVramFloorMb
    ) {
      reasons.push(
        `only ${Math.round(gpu.totalMb - gpu.usedMb)} MiB free VRAM (floor ${CONFIG.startupVramFloorMb} MiB)`,
      );
    }
  }
  return { busy: reasons.length > 0, reasons, game: runningGame };
}

async function runStartupCheck(): Promise<boolean> {
  const result = await startupProbe();
  if (result.busy) {
    await setActive(true, `startup: ${result.reasons.join("; ")}`, {
      game: result.game?.name ?? null,
      startupHold: true,
    });
    if (!recheckTimer) {
      recheckTimer = setInterval(() => void recheckStartup(), CONFIG.startupRecheckMs);
    }
    return true;
  }
  await setActive(false, "startup check clear", { startupHold: false });
  startSampling();
  return false;
}

async function recheckStartup(): Promise<void> {
  if (!active || !startupHold) {
    if (recheckTimer) {
      clearInterval(recheckTimer);
      recheckTimer = null;
    }
    return;
  }
  const result = await startupProbe();
  if (result.busy) {
    reason = `startup: ${result.reasons.join("; ")}`;
    game = result.game?.name ?? null;
    emit();
    return;
  }
  if (recheckTimer) {
    clearInterval(recheckTimer);
    recheckTimer = null;
  }
  await setActive(false, "startup check clear", { game: null, startupHold: false });
  startSampling();
}

async function sampleTick(): Promise<void> {
  if (sampling) return;
  sampling = true;
  try {
    if (mode === "off") {
      if (active) await setActive(false, "performance mode off", { game: null, startupHold: false });
      return;
    }
    if (mode === "always") {
      if (!active) await setActive(true, "forced by performance mode", { game: null, startupHold: false });
      return;
    }
    const { game: runningGame, ownEngine, gpu } = await probe();
    gpuUtilPct = gpu.utilPct;
    vramUsedMb = gpu.usedMb;
    vramTotalMb = gpu.totalMb;

    if (runningGame) {
      gpuStreak = 0;
      quietStreak = 0;
      await setActive(true, `game running: ${runningGame.name}`, {
        game: runningGame.name,
        startupHold: false,
      });
      return;
    }

    if (active) {
      const gpuQuiet =
        gpu.utilPct === null || gpu.utilPct <= CONFIG.exitGpuPercent;
      // An idle Ollama app process stays resident; only actual GPU utilisation
      // decides when performance mode may clear, or it would never release.
      const quiet = gpuQuiet;
      quietStreak = quiet ? quietStreak + 1 : 0;
      if (quietStreak >= CONFIG.exitSamples) {
        quietStreak = 0;
        gpuStreak = 0;
        await setActive(false, "hardware pressure cleared", { game: null, startupHold: false });
      } else if (game !== null) {
        game = null;
        emit();
      }
      return;
    }

    if (
      !ownEngine &&
      Date.now() >= gpuGraceUntil &&
      gpu.utilPct !== null &&
      gpu.utilPct >= CONFIG.enterGpuPercent
    ) {
      gpuStreak += 1;
    } else {
      gpuStreak = 0;
    }
    if (gpuStreak >= CONFIG.enterSamples) {
      gpuStreak = 0;
      await setActive(true, `GPU sustained ${Math.round(gpu.utilPct ?? 0)}%`, {
        game: null,
        startupHold: false,
      });
    }
  } finally {
    sampling = false;
  }
}

function startSampling(): void {
  if (sampleTimer || mode === "off" || startupHold) return;
  void sampleTick();
  sampleTimer = setInterval(() => void sampleTick(), CONFIG.sampleIntervalMs);
}

export function initPerformance(nextMode: unknown, nextHooks: PerformanceHooks = {}): void {
  mode = normalizeMode(nextMode);
  hooks = nextHooks;
  started = false;
  gpuGraceUntil = Date.now() + 30_000;
  stopTimers();
  if (mode === "off") {
    active = false;
    startupHold = false;
    reason = "performance mode off";
    heldSince = null;
    return;
  }
  if (mode === "always") {
    reason = "forced by performance mode";
    void setActive(true, reason, { game: null, startupHold: false });
    return;
  }
}

/** Run the pre-start gate; resolves true when the app should stay held. */
export async function beginPerformanceStartupCheck(): Promise<boolean> {
  if (started) return active;
  started = true;
  if (mode === "off") {
    reason = "performance mode off";
    active = false;
    return false;
  }
  if (mode === "always") {
    await setActive(true, "forced by performance mode", { game: null, startupHold: false });
    return true;
  }
  return runStartupCheck();
}

export function setPerformanceMode(nextMode: unknown): void {
  const next = normalizeMode(nextMode);
  if (mode === next) return;
  mode = next;
  stopTimers();
  gpuStreak = 0;
  quietStreak = 0;
  if (mode === "off") {
    void setActive(false, "performance mode off", { game: null, startupHold: false });
    return;
  }
  if (mode === "always") {
    startupHold = false;
    void setActive(true, "forced by performance mode", { game: null, startupHold: false });
    return;
  }
  // Back to auto: evaluate now and keep watching.
  if (active && !startupHold) {
    void sampleTick();
  } else if (started) {
    void runStartupCheck();
  }
  startSampling();
}

export function stopPerformance(): void {
  stopTimers();
  started = false;
}
