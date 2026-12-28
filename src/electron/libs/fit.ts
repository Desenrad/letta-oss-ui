/* Local model engine manager: hardware fit/context estimation, GGUF scanning, llama-server/Ollama load/unload/warm/benchmark, loaded-model probing and context rebuilds. */
import { execFile, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { homedir, tmpdir, totalmem } from "node:os";
import { basename, dirname, join } from "node:path";
import { getSettings } from "./settings.js";
import { checkGpuLoadSafety, gameBlockingLoad } from "./performance.js";
import type {
  BenchmarkResult,
  FitReport,
  LoadedModel,
  LoadedModelsReport,
  LocalModelFit,
  ModelInfo,
  RebuildResult,
} from "../types.js";

const GIB = 1024 ** 3;
/** llama-server processes still loading (spawned by this app, not yet answering). */
const pendingLlamaLoads = new Map<number, number>();

/** True when a llama-server was spawned and has not answered yet. */
export function hasPendingLlamaLoad(): boolean {
  return pendingLlamaLoads.size > 0;
}

/** Kill llama-server processes that are still loading so they cannot outlive the app. */
export function stopPendingLlamaLoads(): void {
  for (const [, pid] of pendingLlamaLoads) {
    try {
      process.kill(pid);
    } catch {
      try {
        execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => undefined);
      } catch {
        // already gone
      }
    }
  }
  pendingLlamaLoads.clear();
}
const OLLAMA = "http://127.0.0.1:11434";

/** Roughly what this harness's system prompt and tools weigh before any chat. */
export const HARNESS_PROMPT_TOKENS = 38_000;
/** llama-server refuses allocations past this anyway; keeps a typo from OOMing. */
const MAX_SERVED_CONTEXT = 131_072;

/**
 * Context size to serve a GGUF with. llama-server defaults to the model's
 * trained window, which for many GGUFs is 4k-8k and refuses this harness's
 * ~38k prompt; and a giant trained window would allocate an enormous KV cache
 * on a 16 GB card. So: the trained window, capped at what the card can hold,
 * never below what the harness needs to boot, never above what the model knows.
 */
export function serveContextFor(nativeWindow: number | null, sizeGb: number, vramGb: number): number {
  const native = nativeWindow ?? 32_768;
  // KV cache grows with context and lives on the GPU. Reserve 1.5 GB for the
  // desktop, and budget a conservative 0.5 GB of cache per 8k tokens (the
  // measured cost for a ~20B model). Weights larger than the card spill to
  // system RAM rather than eating the cache's budget, so only 2 GB of them is
  // charged against VRAM.
  const weightsOnCard = vramGb > 0 ? Math.min(sizeGb, 2) : 0;
  const spare = Math.max(1, vramGb - 1.5 - weightsOnCard);
  const affordable = Math.floor((spare / 0.5) * 8_192);
  const floor = Math.min(HARNESS_PROMPT_TOKENS, native);
  return Math.max(floor, Math.min(native, affordable, MAX_SERVED_CONTEXT));
}

/** The window loadModel would serve a GGUF with, from its header and this card. */
async function servingWindow(path: string): Promise<number> {
  const native = readGgufContextLength(path);
  const sizeGb = (() => {
    try {
      return statSync(path).size / GIB;
    } catch {
      return 0;
    }
  })();
  const gpu = await runNvidiaSmi();
  return serveContextFor(native, sizeGb, gpu?.vramGb ?? 0);
}

/** What the automatic fit would serve for this GGUF on this card, for display. */
export async function plannedContextWindow(handle: string): Promise<number | null> {
  const name = handle.replace(/^ollama\//, "");
  const path = existsSync(name)
    ? name
    : // A bare file name or an alias is what a served model is addressed by;
      // the GGUF behind it is found on disk so its architecture is still known.
      listGgufFiles().find((entry) => entry.name === name || entry.name.replace(/\.gguf$/i, "") === name)?.path;
  if (!path || !existsSync(path)) return null;
  return servingWindow(path);
}

/**
 * Hardware and model fit. Deliberately conservative: a model is only called a
 * full-VRAM fit when its weights plus breathing room clear the card, because a
 * configuration that spills silently is the failure this panel exists to prevent.
 */
function runNvidiaSmi(): Promise<{ name: string; vramGb: number; usedGb: number } | null> {
  return new Promise((resolve) => {
    execFile(
      "nvidia-smi",
      ["--query-gpu=name,memory.total,memory.used", "--format=csv,noheader,nounits"],
      { timeout: 5_000, windowsHide: true },
      (error, stdout) => {
        if (error || !stdout) return resolve(null);
        const first = stdout.trim().split(/\r?\n/)[0];
        const [name, total, used] = (first ?? "").split(",").map((part) => part.trim());
        const vramGb = Number(total) / 1024;
        const usedGb = Number(used) / 1024;
        resolve(
          Number.isFinite(vramGb)
            ? { name: name ?? "GPU", vramGb, usedGb: Number.isFinite(usedGb) ? usedGb : 0 }
            : null,
        );
      },
    );
  });
}

/**
 * Ports where a llama-server may be listening. A server started for a GGUF that
 * Ollama refuses (sharded, custom tokenizer) is the only way such a model runs
 * here, and it is invisible to /api/tags, so it is probed directly.
 */
const LLAMA_SERVER_PORTS = (process.env.OSS_UI_LLAMA_PORTS ?? "8099,8080")
  .split(",")
  .map((port) => Number(port.trim()))
  .filter((port) => Number.isInteger(port) && port > 0);

type LocalModelEntry = {
  /** What the harness addresses the model by: Ollama's tag, or a served GGUF's full id. */
  name: string;
  /** The GGUF's file name, only for a model a llama-server serves: what a pick matches. */
  file?: string;
  /** Full path, only for a GGUF found on disk: what llama-server is started with. */
  path?: string;
  sizeGb: number;
  params: string | null;
  quant: string | null;
  /** Which runtime serves it: Ollama's registry or a llama-server process. */
  source: "ollama" | "server";
};

async function listLlamaServerModels(): Promise<LocalModelEntry[]> {
  const found = await Promise.all(
    LLAMA_SERVER_PORTS.map(async (port) => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/v1/models`, {
          signal: AbortSignal.timeout(3_500),
        });
        if (!response.ok) return [];
        // /props names the GGUF behind the served id: with an alias the id is
        // not a file name, and stats would otherwise be missing entirely.
        const props = await fetch(`http://127.0.0.1:${port}/props`, {
          signal: AbortSignal.timeout(3_500),
        })
          .then((reply) => (reply.ok ? (reply.json() as Promise<{ model_path?: string }>) : null))
          .catch(() => null);
        const servedPath = props?.model_path ?? "";
        const body = (await response.json()) as { data?: Array<{ id?: string }> };
        return (body.data ?? [])
          .filter((entry): entry is { id: string } => Boolean(entry.id))
          .map((entry) => {
            // The GGUF behind the id: /props names it even when the id is an
            // alias, and the extension makes the file match what is on disk.
            const servedFile = servedPath.split(/[\\/]/).pop();
            const file = servedFile || (entry.id.split(/[\\/]/).pop() ?? entry.id);
            // The served id is usually the GGUF's path, which is the file
            // itself; an alias is the file name without ".gguf", so the disk
            // scan matches either form.
            const stats = servedPath && existsSync(servedPath) ? ggufStats(servedPath) : existsSync(entry.id) ? ggufStats(entry.id) : undefined;
            // An alias has no extension, so the disk scan matches with and
            // without ".gguf" rather than trusting the served id's spelling.
            const onDisk = stats
              ? undefined
              : listGgufFiles().find(
                  (model) =>
                    model.name === file ||
                    model.name.replace(/\.gguf$/i, "") === file ||
                    model.name.replace(/\.gguf$/i, "") === entry.id,
                );
            return {
              // The id is what the harness addresses the model by, so the full
              // served id is kept: llama-server reports the GGUF's path, and a
              // shortened file name is not a valid model handle. The file name
              // stays in `file` for matching against what the user picked.
              name: entry.id,
              file,
              sizeGb:
                stats?.residentGb ??
                (onDisk?.path ? ggufStats(onDisk.path, onDisk.sizeGb).residentGb : null) ??
                onDisk?.sizeGb ??
                0,
              params: stats?.paramsB === null || stats?.paramsB === undefined ? (onDisk?.params ?? null) : `${stats.paramsB}B`,
              quant: stats?.quant ?? onDisk?.quant ?? null,
              source: "server" as const,
            };
          });
      } catch {
        return [];
      }
    }),
  );
  return found.flat();
}

/**
 * A llama-server has its model resident by definition: the process serves
 * exactly the GGUF it was started with. Ollama's /api/ps knows nothing about
 * it, so without this a served model always reads as cold.
 */
async function listLlamaServerLoaded(): Promise<LoadedModel[]> {
  const found = await Promise.all(
    LLAMA_SERVER_PORTS.map(async (port) => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/v1/models`, {
          signal: AbortSignal.timeout(3_500),
        });
        if (!response.ok) return [];
        // /props names the GGUF behind the served id. With an alias the id is
        // no longer the file name, and matching by id alone would miss it.
        const props = await fetch(`http://127.0.0.1:${port}/props`, {
          signal: AbortSignal.timeout(3_500),
        })
          .then((reply) => (reply.ok ? (reply.json() as Promise<{ model_path?: string }>) : null))
          .catch(() => null);
        const servedPath = props?.model_path ?? "";
        const body = (await response.json()) as { data?: Array<{ id?: string }> };
        return (body.data ?? [])
          .filter((entry): entry is { id: string } => Boolean(entry.id))
          .map((entry) => ({
            name: entry.id,
            file: servedPath.split(/[\\/]/).pop() ?? entry.id.split(/[\\/]/).pop() ?? entry.id,
            sizeGb: 0,
            vramGb: 0,
            expiresAt: null,
            port,
          }));
      } catch {
        return [];
      }
    }),
  );
  return found.flat();
}

export async function listInstalledModels(): Promise<LocalModelEntry[]> {
  const [ollama, servers] = await Promise.all([listOllamaModels(), listLlamaServerModels()]);
  // A served model only exists in this list while its server runs, so the
  // selection would vanish with the process. The GGUFs on disk are listed
  // whether or not anything serves them, and a running server's copy wins
  // (deduped by file name) because it carries the live port.
  const disk = listGgufFiles().filter(
    (entry) => !servers.some((server) => server.file === entry.name),
  );
  return [
    ...ollama.map((model) => ({ ...model, source: "ollama" as const })),
    ...servers,
    ...disk,
  ];
}

/** Where llama.cpp GGUFs live on this machine, plus any extra folder from env. */
function ggufDirs(): string[] {
  const dirs = [
    process.env.OSS_UI_GGUF_DIRS?.split(";").filter(Boolean) ?? [],
    join(process.env.USERPROFILE ?? "", "Documents", "models"),
    join(process.env.USERPROFILE ?? "", "models"),
    // LM Studio's library, so models downloaded there appear without moving files.
    join(process.env.USERPROFILE ?? "", ".lmstudio", "models"),
  ];
  return [...new Set(dirs.flat())].filter((dir) => dir && existsSync(dir));
}

/**
 * Every GGUF file on disk, as a selectable local model. Sharded files are
 * listed once, by their first shard, because that is the file llama-server
 * is given. Size is the sum of a shard set so the fit verdict stays honest.
 */
function listGgufFiles(): LocalModelEntry[] {
  const found: LocalModelEntry[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 3) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path, depth + 1);
        continue;
      }
      if (!/\.gguf$/i.test(entry.name)) continue;
      // A later shard is part of the file before it.
      const shard = /-(\d{5})-of-(\d{5})\.gguf$/i.exec(entry.name);
      if (shard && shard[1] !== "00001") continue;
      let sizeGb = 0;
      try {
        if (shard) {
          // Siblings are summed by prefix, not by the shard count in the name:
          // a truncated download still reports the bytes that are there.
          const prefix = entry.name.slice(0, entry.name.length - shard[0].length);
          for (const sibling of entries) {
            if (!sibling.isFile() || !sibling.name.startsWith(prefix) || !/\.gguf$/i.test(sibling.name)) continue;
            sizeGb += statSync(join(dir, sibling.name)).size / GIB;
          }
        } else {
          sizeGb = statSync(path).size / GIB;
        }
      } catch {
        continue;
      }
      const stats = ggufStats(path, sizeGb);
      found.push({
        name: entry.name,
        // The handle the picker selects with: llama.cpp owns the file, Ollama
        // does not, and the path is what llama-server is started with.
        path,
        sizeGb,
        params: stats.paramsB === null ? null : `${stats.paramsB}B`,
        quant: stats.quant,
        source: "server" as const,
      });
    }
  };
  for (const dir of ggufDirs()) walk(dir, 0);
  return found;
}

/**
 * The file on disk for a handle: a path that exists is taken as-is, otherwise
 * the name is matched against the scanned folders, tolerating the spellings a
 * handle comes in - a shard set's first shard, the name with the shard suffix
 * dropped (what the chip shows), the alias without ".gguf", and a made-up
 * "llama.cpp/" prefix. A saved handle that no longer matches exactly still
 * finds its model, instead of failing the launch with "file not found".
 */
export function resolveGgufPath(handle: string): string | null {
  const model = handle.replace(/^ollama\//, "").replace(/^llama\.cpp\//, "");
  if (!model) return null;
  if (existsSync(model)) return model;
  const file = model.split(/[\\/]/).pop() ?? model;
  const bare = file.replace(/\.gguf$/i, "");
  // "-00001-of-00002" and the short form the chip displays ("....gguf").
  const unsharded = bare.replace(/-\d{5}-of-\d{5}$/, "");
  const files = listGgufFiles();
  const exact = files.find((entry) => entry.name === file);
  if (exact?.path) return exact.path;
  // A handle that kept the shard count still names one shard set.
  const shard = files.find((entry) => entry.name.replace(/\.gguf$/i, "").startsWith(`${bare}-`) && /-\d{5}-of-\d{5}\.gguf$/i.test(entry.name));
  if (shard?.path) return shard.path;
  return files.find((entry) => entry.name.replace(/\.gguf$/i, "").replace(/-\d{5}-of-\d{5}$/, "") === unsharded)?.path ?? null;
}

async function listOllamaModels(): Promise<Array<{ name: string; sizeGb: number; params: string | null; quant: string | null }>> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3_000);
    const response = await fetch(`${OLLAMA}/api/tags`, { signal: controller.signal });
    clearTimeout(timer);
    if (!response.ok) return [];
    const body = (await response.json()) as {
      models?: Array<{
        name: string;
        size?: number;
        details?: { parameter_size?: string; quantization_level?: string };
      }>;
    };
    return (body.models ?? []).map((model) => ({
      name: model.name,
      sizeGb: (model.size ?? 0) / GIB,
      params: model.details?.parameter_size ?? null,
      quant: model.details?.quantization_level ?? null,
    }));
  } catch {
    return [];
  }
}

/** Rough KV-cache cost, only ever used as a warning line, never in the verdict. */
function paramsInBillions(params: string | null): number | null {
  if (!params) return null;
  const match = params.match(/([\d.]+)\s*([MBT])/i);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  const unit = (match[2] ?? "B").toUpperCase();
  if (unit === "M") return value / 1000;
  if (unit === "T") return value * 1000;
  return value;
}

function kvWarning(params: string | null, name: string): string {
  if (/embed/i.test(name)) return "embedding model, no KV cache to speak of";
  const billions = paramsInBillions(params);
  if (billions === null) return "context adds memory on top of these weights";
  if (billions < 1) return "8k context adds well under 1 GB";
  if (billions <= 8) return "8k context adds roughly 1 GB";
  if (billions <= 20) return "8k context adds roughly 2 GB";
  return "8k context adds roughly 3 GB, more for a long window";
}

/**
 * Hardware verdict for a model that is not installed yet (a hub download).
 * Same thresholds as verdictFor: 1.5 GB reserved for the desktop, 70% of RAM
 * treated as usable.
 */
export function judgeFit(
  sizeGb: number,
  vramGb: number,
  ramGb: number,
): "comfortable" | "fits" | "offload" | "too_big" | "unknown" {
  if (vramGb <= 0 || sizeGb <= 0) return "unknown";
  const usableVram = Math.max(0, vramGb - 1.5);
  if (sizeGb <= usableVram * 0.75) return "comfortable";
  if (sizeGb <= usableVram) return "fits";
  if (sizeGb <= usableVram + ramGb * 0.7) return "offload";
  return "too_big";
}

function verdictFor(sizeGb: number, vramGb: number, ramGb: number): LocalModelFit {
  const usableVram = Math.max(0, vramGb - 1.5); // desktop compositor and driver overhead
  const usableRam = Math.max(0, ramGb * 0.7);
  if (sizeGb <= usableVram) {
    return {
      name: "",
      sizeGb,
      verdict: "fits",
      message: `fits in ${vramGb.toFixed(0)} GB of VRAM with room for context`,
      spillGb: 0,
    };
  }
  const spill = sizeGb - usableVram;
  if (spill <= usableRam) {
    return {
      name: "",
      sizeGb,
      verdict: "offload",
      message: `${spill.toFixed(1)} GB would live in system RAM as expert weights`,
      spillGb: spill,
    };
  }
  return {
    name: "",
    sizeGb,
    verdict: "too-big",
    message: `needs ${(sizeGb - usableVram - usableRam).toFixed(1)} GB more than VRAM plus usable RAM`,
    spillGb: spill,
  };
}

export async function getFitReport(): Promise<FitReport> {
  const [gpu, models, loaded] = await Promise.all([
    runNvidiaSmi(),
    listInstalledModels(),
    getLoadedModels(),
  ]);
  const resident = new Map(loaded.models.map((model) => [model.name, model.sizeGb]));
  const residentVram = new Map(loaded.models.map((model) => [model.name, model.vramGb]));
  const ramGb = totalmem() / GIB;
  const vramGb = gpu?.vramGb ?? 0;
  const fits: LocalModelFit[] = models
    .map((model) => {
      const base = verdictFor(model.sizeGb, vramGb, ramGb);
      const loadedGb = resident.get(model.name);
      const loadedVramGb = residentVram.get(model.name);
      const spillNote =
        loadedGb !== undefined && loadedVramGb !== undefined
          ? loadedVramGb > 0 && loadedGb - loadedVramGb > 0.2
            ? `on GPU ${loadedVramGb.toFixed(1)} GB, ${(loadedGb - loadedVramGb).toFixed(
                1,
              )} GB in system RAM, so it decodes slowly`
            : `entirely on GPU at ${loadedVramGb.toFixed(1)} GB`
          : loadedGb !== undefined
            ? `resident at ${loadedGb.toFixed(1)} GB with context`
            : null;
      return {
        ...base,
        name: model.name,
        source: model.source,
        loadedGb,
        loadedVramGb,
        message: [base.message, spillNote, kvWarning(model.params, model.name), model.quant]
          .filter(Boolean)
          .join(" · "),
      };
    })
    .sort((a, b) => a.sizeGb - b.sizeGb);
  return {
    gpuName: gpu?.name ?? null,
    vramGb,
    vramUsedGb: gpu?.usedGb ?? 0,
    ramGb,
    ollamaRunning: models.length > 0,
    models: fits,
  };
}

/** Load a local model now, so the first message is not paying for the load. */
export async function warmModel(
  handle: string,
): Promise<{ ok: boolean; model: string; detail?: string; cancelled?: boolean }> {
  const model = handle.replace(/^ollama\//, "");
  if (!handle.includes("ollama")) return { ok: false, model };
  const gpuCheck = await checkGpuLoadSafety();
  if (!gpuCheck.ok) {
    return { ok: false, model, cancelled: true, detail: `Load paused: ${gpuCheck.reason ?? "GPU is not available"}` };
  }
  const controller = new AbortController();
  let cancelledBy: string | null = null;
  const timer = AbortSignal.timeout(180_000);
  const onTimeout = () => controller.abort();
  timer.addEventListener("abort", onTimeout, { once: true });
  const watcher = setInterval(() => {
    void gameBlockingLoad()
      .then((reason) => {
        if (!reason) return;
        cancelledBy = reason;
        controller.abort();
      })
      .catch(() => undefined);
  }, 2000);
  try {
    const response = await fetch(`${OLLAMA}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // An empty prompt exists only to pull the weights into memory and hold them.
      body: JSON.stringify({ model, prompt: "", stream: false, keep_alive: "20m" }),
      signal: controller.signal,
    });
    return { ok: response.ok, model };
  } catch {
    if (cancelledBy) return { ok: false, model, cancelled: true, detail: `Load paused: ${cancelledBy}` };
    return { ok: false, model };
  } finally {
    clearInterval(watcher);
    timer.removeEventListener("abort", onTimeout);
  }
}

/** The process listening on a port, so a server that will not exit can be stopped. */
function portOwner(port: number): Promise<number | null> {
  return new Promise((resolve) => {
    if (process.platform === "win32") {
      execFile(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          `(Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess`,
        ],
        { timeout: 8_000, windowsHide: true },
        (error, stdout) => {
          const pid = Number(stdout?.trim());
          resolve(!error && Number.isInteger(pid) && pid > 0 ? pid : null);
        },
      );
      return;
    }
    execFile(
      "lsof",
      ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
      { timeout: 8_000, windowsHide: true },
      (error, stdout) => {
        const pid = Number(stdout?.trim().split(/\s+/)[0]);
        resolve(!error && Number.isInteger(pid) && pid > 0 ? pid : null);
      },
    );
  });
}

/**
 * The id of a llama-server on this port that already has this GGUF loaded, if
 * any. /props names the model file the server was started with, which is the
 * only reliable identity: the served id may be an alias.
 */
async function serverFor(path: string, port: number): Promise<string | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/props`, { signal: AbortSignal.timeout(1_500) });
    if (!response.ok) return null;
    const body = (await response.json()) as { model_path?: string };
    if (!body.model_path || body.model_path !== path) return null;
    const list = await fetch(`http://127.0.0.1:${port}/v1/models`, { signal: AbortSignal.timeout(1_500) });
    if (!list.ok) return null;
    const models = (await list.json()) as { data?: Array<{ id?: string }> };
    return models.data?.[0]?.id ?? null;
  } catch {
    return null;
  }
}

async function portListening(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/v1/models`, { signal: AbortSignal.timeout(800) });
    return true;
  } catch {
    return false;
  }
}

/**
 * Stop a llama-server. The app does not own the process (it may have been
 * started by hand or by another tool), so it first asks the server to shut
 * down, then stops whatever still holds the port. Never signals the app's own
 * process: a llama-server launched from inside this app's tree is still a
 * separate process, and a wrong pid here would take the UI down.
 */
async function stopServer(port: number): Promise<boolean> {
  try {
    // llama-server answers GET / for any path; shutdown is asynchronous, so
    // the port is polled rather than trusted.
    await fetch(`http://127.0.0.1:${port}/shutdown`, {
      method: "POST",
      signal: AbortSignal.timeout(3_000),
    });
  } catch {
    // Not every build has /shutdown; fall through to stopping the process.
  }
  for (let i = 0; i < 8; i++) {
    if (!(await portListening(port))) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const pid = await portOwner(port);
  if (pid === null) {
    // The port owner lookup can come back empty while the graceful shutdown is
    // still in flight (the process is exiting and its socket is closing), and
    // that transient miss is what made the first unload click fail and the
    // second succeed. The server was asked to stop, so a port that is gone a
    // moment later is a success.
    for (let i = 0; i < 10; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      if (!(await portListening(port))) return true;
    }
    return false;
  }
  if (pid === process.pid) return false;
  try {
    process.kill(pid);
  } catch {
    return false;
  }
  for (let i = 0; i < 10; i++) {
    if (!(await portListening(port))) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

/**
 * Where llama-server lives. It is frequently installed outside PATH (a models
 * folder, a llama.cpp release), so the known spots are checked as well.
 */
export function findLlamaServer(): string {
  if (process.env.OSS_UI_LLAMA_SERVER && existsSync(process.env.OSS_UI_LLAMA_SERVER)) {
    return process.env.OSS_UI_LLAMA_SERVER;
  }
  const exe = process.platform === "win32" ? "llama-server.exe" : "llama-server";
  const candidates = [
    ...(process.env.LLAMA_SERVER_DIR ? [`${process.env.LLAMA_SERVER_DIR}/${exe}`] : []),
    `C:/Users/PC/Documents/models/llama-cpp-b13331/${exe}`,
  ];
  // Only a path that exists is trusted; the bare name is a last resort for a
  // PATH install, and a failed spawn of it is reported as an error.
  return candidates.find((candidate) => existsSync(candidate)) ?? exe;
}

/**
 * A vision-language GGUF only sees images when its multimodal projector
 * (mmproj-*.gguf, sitting beside the weight shards) is loaded with it. Without
 * it llama-server reports vision:false and the harness strips image inputs.
 * Return the projector path when the model folder has one.
 */
function findMmproj(modelPath: string): string | null {
  try {
    const dir = dirname(modelPath);
    const found = readdirSync(dir)
      .filter((name) => /^mmproj.*\.gguf$/i.test(name))
      .sort()[0];
    return found ? join(dir, found) : null;
  } catch {
    return null;
  }
}

/**
 * Start a llama-server for a GGUF file and wait until it answers. The process
 * outlives this call on purpose: it keeps serving until unloaded, so it is
 * detached and never waited on here.
 */
/** Directory for llama-server's persistent prompt cache. */
function llamaCacheDir(): string {
  const dir = join(homedir(), ".lmstudio", "llama-cache");
  try { mkdirSync(dir, { recursive: true }); } catch { /* server reports a bad dir */ }
  return dir;
}

export async function loadModel(
  handle: string,
  contextWindow: number | null = null,
): Promise<{ ok: boolean; model: string; detail?: string; cancelled?: boolean }> {
  const model = handle.replace(/^ollama\//, "");
  const file = model.split(/[\\/]/).pop() ?? model;
  // A served model is named by its GGUF's file name, while a pick can be the
  // alias without ".gguf": match both spellings, or a model that is already
  // running reads as missing and the restore fails with "file not found".
  const sameFile = (served: string | undefined) =>
    Boolean(served) &&
    (served === file || served?.replace(/\.gguf$/i, "") === file.replace(/\.gguf$/i, ""));
  // Already served anywhere: nothing to start, and the served id is what the
  // harness can actually address the model by.
  const served = (await listLlamaServerLoaded()).find((entry) => sameFile(entry.file));
  // The served id, not the file name: only the id is a handle the harness knows.
  if (served?.port) return { ok: true, model: served.name, detail: `already served on ${served.port}` };
  // Ollama already holds it: warming is its job, and starting a second
  // llama-server for the same weights would load them twice.
  if ((await listOllamaModels()).some((entry) => entry.name === model)) {
    return { ok: false, model, detail: `${model} is an Ollama model; warm it instead` };
  }

  const binary = findLlamaServer();

  // The handle is either a full GGUF path or a bare model name; only the path
  // can be started, and it is what llama-server gets.
  const path = resolveGgufPath(model);
  if (!path) {
    // Not a file: a bare name may still be an Ollama tag ("qwen3:8b"), which
    // this function must not try to serve from disk.
    return { ok: false, model, detail: `file not found: ${model}` };
  }

  const port = LLAMA_SERVER_PORTS[0] ?? 8099;

  // A server already on the port may be this very model left over from an
  // earlier run whose process outlived the app: llama-server is detached, so a
  // crashed or force-quit app leaves it resident. Reloading the weights in that
  // case is the 150-second wait, so a server holding this file is adopted.
  const resident = await serverFor(path, port);
  if (resident) return { ok: true, model: resident, detail: `already served on ${port}` };
  const gpuCheck = await checkGpuLoadSafety();
  if (!gpuCheck.ok) {
    return {
      ok: false,
      model,
      cancelled: true,
      detail: `Load paused: ${gpuCheck.reason ?? "GPU is not available for loading a model"}`,
    };
  }
  if (await portListening(port)) {
    // Something else owns the port; a second server on it would only fail
    // after loading the weights, so it is stopped first.
    await stopServer(port);
  }

  // The id the harness addresses the model by. llama-server would otherwise
  // report the file path as the id, and the picker would save that path as the
  // selected model, which the harness cannot resolve once the file moves.
  const alias = file.replace(/\.gguf$/i, "");
  // No explicit window (nothing set in settings): serve one the harness fits in,
  // instead of letting llama-server fall back to the model's tiny default.
  const window = contextWindow ?? (await servingWindow(path));
  // One slot: llama-server defaults to four, and each one gets a full KV cache
  // of the served window, which on a 16 GB card is most of the VRAM after the
  // weights. This app sends one turn at a time, so the rest was pure waste.
  // Vision-language models need their projector; keep it on the CPU so the
  // served context window (sized for the weights) still fits in VRAM.
  const mmproj = findMmproj(path);
  const args = [
    "-m", path,
    ...(mmproj ? ["--mmproj", mmproj, "--no-mmproj-offload"] : []),
    "--alias", alias,
    "--host", "127.0.0.1",
    "--port", String(port),
    "--parallel", "1",
    ...(window ? ["-c", String(window)] : []),
    // Prompt-cache reuse: KV-shift prefix reuse across turns and a persistent
    // disk cache so restarts / cache evictions do not force a full 100k+ prefill.
    "--cache-reuse", "256", "--cache-disk", llamaCacheDir(), "--cache-disk-max-size", "20480",
  ];
  // Dory2 normally caches attention KV per loop (4x). Above 128k context that
  // overflows a 16 GB card; share the last-loop KV so 256k fits.
  if (window && window > 131072 && /dory2/i.test(file)) {
    args.push("--override-kv", "dory2.recurrent_kv_cache_mode=str:last_loop");
  }
  // Local reasoning levels are applied by the server, not the harness (which
  // only validates levels a model declares, and GGUF models declare none).
  // llama-server reads them straight into the chat template: off disables
  // thinking, and the effort level is what the Qwen template understands.
  const level = getSettings().reasoningLevel;
  if (level === "none") args.push("--reasoning", "off");
  else if (level) args.push("--reasoning", "on", "--reasoning-effort", level);
  // Loading a 14 GB GGUF cold takes a while (weights off disk, CUDA graph
  // warmup), so the wait is minutes, not seconds. Output goes to a log rather
  // than /dev/null: on failure its tail is the only explanation there is.
  const logPath = join(tmpdir(), `letta-llama-${port}.log`);
  const log = (() => {
    try {
      return openSync(logPath, "w");
    } catch {
      return "ignore" as const;
    }
  })();
  const child = (() => {
    try {
      return spawn(binary, args, {
        detached: true,
        stdio: ["ignore", log, log],
        windowsHide: true,
      });
    } catch {
      return null;
    }
  })();
  if (typeof log === "number") closeSync(log);
  if (!child) return { ok: false, model, detail: `could not start ${binary}` };
  // A missing binary surfaces as an async error event, not a throw: capture it,
  // or the loop below waits out the full timeout for a process that never ran.
  // (Held in an object so the loop's type narrowing sees a possible value.)
  const spawnState: { error: Error | null } = { error: null };
  const pendingPid = child.pid;
  const clearPending = () => {
    if (pendingPid && pendingLlamaLoads.get(port) === pendingPid) pendingLlamaLoads.delete(port);
  };
  if (pendingPid) pendingLlamaLoads.set(port, pendingPid);
  child.on("exit", clearPending);
  child.on("error", (error: Error) => {
    spawnState.error = error;
    clearPending();
  });
  child.unref();

  const logTail = (): string => {
    try {
      const lines = readFileSync(logPath, "utf8").trimEnd().split(/\r?\n/);
      return lines.slice(-3).join(" | ").trim();
    } catch {
      return "";
    }
  };

  for (let i = 0; i < 1200; i++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    // A game or Performance Mode can begin after the pre-spawn check. Catch it
    // while weights are still loading instead of returning a process-exit error.
    if (i % 4 === 3) {
      const blocked = await gameBlockingLoad();
      if (blocked) {
        try {
          child.kill();
        } catch {
          // already gone
        }
        clearPending();
        return { ok: false, model, cancelled: true, detail: `Load paused: ${blocked}` };
      }
    }
    if (spawnState.error) {
      return { ok: false, model, detail: `could not start ${binary}: ${spawnState.error.message}` };
    }
    // By id, not file name: with an alias the served id no longer ends in the
    // file's name, and the alias is exactly what the harness must be given.
    const entry = (await listLlamaServerLoaded()).find((item) => item.name === alias || item.file === file);
    if (entry?.port) {
      clearPending();
      return { ok: true, model: entry.name, detail: `serving on ${entry.port}` };
    }
    if (child.exitCode !== null) {
      clearPending();
      const blocked = await gameBlockingLoad();
      if (blocked) {
        return { ok: false, model, cancelled: true, detail: `Load paused: ${blocked}` };
      }
      return {
        ok: false,
        model,
        detail: `llama-server exited with code ${child.exitCode}: ${logTail() || "no output"}`,
      };
    }
  }
  return { ok: false, model, detail: `llama-server did not answer within 10 minutes: ${logTail()}` };
}

/** Drop a local model from memory now instead of waiting out its keep_alive. */
/** Stop every llama-server owned by this app so another engine can use the GPU. */
export async function stopAllLlamaServers(): Promise<void> {
  stopPendingLlamaLoads();
  for (const port of LLAMA_SERVER_PORTS) {
    try {
      if (await portListening(port)) await stopServer(port);
    } catch {
      // best effort: switching engine reports the resulting port state
    }
  }
}

export async function unloadModel(handle: string): Promise<{ ok: boolean; model: string }> {
  const model = handle.replace(/^ollama\//, "");
  // Which source holds it decides how to evict it, never the spelling of the
  // handle: getLoadedModels reports Ollama models by bare name ("qwen3:8b") and
  // served ones by file name, and both must still be unloaded on quit.
  const file = model.split(/[\\/]/).pop() ?? model;
  const served = await listLlamaServerLoaded();
  // The served file name carries ".gguf" while a pick may be the alias without
  // it: match both spellings, or a loaded model survives the quit.
  const sameFile = (name: string | undefined) =>
    Boolean(name) && (name === file || name?.replace(/\.gguf$/i, "") === file.replace(/\.gguf$/i, ""));
  const match = served.find((entry) => entry.name === model || sameFile(entry.file));
  if (match?.port) return { ok: await stopServer(match.port), model };
  try {
    const response = await fetch(`${OLLAMA}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // An empty prompt with keep_alive 0 is the documented way to evict the weights.
      body: JSON.stringify({ model, prompt: "", stream: false, keep_alive: 0 }),
      signal: AbortSignal.timeout(30_000),
    });
    return { ok: response.ok, model };
  } catch {
    return { ok: false, model };
  }
}

/** Pull a model from the registry so the cookbook can never lag behind. */
export async function pullModel(name: string): Promise<{ ok: boolean; error?: string }> {
  const model = name.trim();
  if (!model) return { ok: false, error: "a model name is required" };
  try {
    const response = await fetch(`${OLLAMA}/api/pull`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, stream: false }),
      signal: AbortSignal.timeout(30 * 60_000),
    });
    if (!response.ok) return { ok: false, error: `the registry refused "${model}"` };
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Which models the local runtime currently holds in memory. */
export async function getLoadedModels(): Promise<LoadedModelsReport> {
  // The llama-server probe does not depend on Ollama, so it runs either way:
  // a served model is resident by definition, while /api/ps knows nothing of it.
  const served = await listLlamaServerLoaded();
  const servedOnly: LoadedModelsReport = {
    ollamaRunning: false,
    ready: served.map((model) => model.name),
    models: served,
  };
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2_000);
    const response = await fetch(`${OLLAMA}/api/ps`, { signal: controller.signal });
    clearTimeout(timer);
    if (!response.ok) return servedOnly;
    const body = (await response.json()) as {
      models?: Array<{
        name?: string;
        model?: string;
        size?: number;
        size_vram?: number;
        expires_at?: string;
      }>;
    };
    const ollamaModels = (body.models ?? [])
      .map((model) => ({
        name: model.name ?? model.model ?? "",
        sizeGb: (model.size ?? 0) / GIB,
        vramGb: (model.size_vram ?? 0) / GIB,
        expiresAt: model.expires_at ?? null,
      }))
      .filter((model) => model.name.length > 0);
    const all = [...ollamaModels, ...served];
    return { ollamaRunning: true, ready: all.map((model) => model.name), models: all };
  } catch {
    return servedOnly;
  }
}

function parseNumCtx(parameters: string | undefined): number | null {
  const match = /num_ctx\s+(\d+)/.exec(parameters ?? "");
  return match?.[1] ? Number(match[1]) : null;
}

/** What a GGUF header says about a model, all read without loading weights. */
type GgufMeta = {
  contextLength: number | null;
  blocks: number | null;
  experts: number | null;
  expertsUsed: number | null;
  embedding: number | null;
  heads: number | null;
  headsKv: number | null;
  fileType: number | null;
  tensorCount: number | null;
};

/**
 * A GGUF's metadata, read from its header without loading the weights: magic,
 * version, tensor count, KV count, then each KV entry as name, value type,
 * value. Only the keys listed here are kept; everything else is skipped by its
 * type width. Unreadable files answer all nulls, never a guess.
 */
function readGgufMeta(path: string): GgufMeta {
  const meta: GgufMeta = {
    contextLength: null,
    blocks: null,
    experts: null,
    expertsUsed: null,
    embedding: null,
    heads: null,
    headsKv: null,
    fileType: null,
    tensorCount: null,
  };
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const chunk = Buffer.alloc(32 * 1024 * 1024);
    const read = readSync(fd, chunk, 0, chunk.length, 0);
    const buf = chunk.subarray(0, read);
    if (buf.length < 24 || buf.toString("ascii", 0, 4) !== "GGUF") return meta;
    let offset = 4;
    const u32 = () => {
      const value = buf.readUInt32LE(offset);
      offset += 4;
      return value;
    };
    const u64 = () => {
      const value = Number(buf.readBigUInt64LE(offset));
      offset += 8;
      return value;
    };
    const str = () => {
      const length = u64();
      const value = buf.toString("utf8", offset, offset + length);
      offset += length;
      return value;
    };
    const skip = (kind: number): boolean => {
      // Width of one value of this GGUF metadata type. 8 is a string (a length
      // prefix and then that many bytes); 9 is an array (a type id, a count,
      // then that many values of the item type).
      const width = [1, 1, 2, 2, 4, 4, 4, 1, 0, 0, 8, 8, 8];
      if (kind === 8) {
        // A string is a length prefix followed by that many bytes: skip both.
        offset += 8 + u64();
        return true;
      }
      if (kind === 9) {
        const item = u32();
        let count = u64();
        const itemWidth = width[item];
        if (itemWidth === undefined) return false;
        if (item === 8) {
          // An array of strings: each element has its own length prefix and body.
          while (count-- > 0) offset += 8 + u64();
          return true;
        }
        offset += itemWidth * count;
        return true;
      }
      const value = width[kind];
      if (value === undefined) return false;
      offset += value;
      return true;
    };
    const version = u32();
    if (version < 2) return meta;
    meta.tensorCount = u64();
    const entries = u64();
    if (entries < 0 || entries > 100_000) return meta;
    // The number under a key, whichever integer type GGUF stored it as.
    const number = (kind: number): number | null => {
      if (kind === 4) return u32();
      if (kind === 10 || kind === 11 || kind === 12) return u64();
      skip(kind);
      return null;
    };
    const fields: Record<string, (value: number | null) => void> = {
      "context_length": (value) => (meta.contextLength = value),
      "block_count": (value) => (meta.blocks = value),
      "expert_count": (value) => (meta.experts = value),
      "expert_used_count": (value) => (meta.expertsUsed = value),
      "embedding_length": (value) => (meta.embedding = value),
      "head_count": (value) => (meta.heads = value),
      "head_count_kv": (value) => (meta.headsKv = value),
      "general.file_type": (value) => (meta.fileType = value),
    };
    for (let index = 0; index < entries; index += 1) {
      const key = str();
      const kind = u32();
      const field = Object.keys(fields).find((suffix) => key.endsWith(suffix));
      if (field) {
        fields[field]?.(number(kind));
        continue;
      }
      if (!skip(kind)) return meta;
    }
    return meta;
  } catch {
    return meta;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** The context length a GGUF was trained for, from its header. */
function readGgufContextLength(path: string): number | null {
  return cachedGgufMeta(path).contextLength;
}

/**
 * The quantisation a GGUF uses: llm_ftype from general.file_type, the same
 * names llama.cpp prints. Later ftype values are the new-style names; the
 * older ones share the K-quant ranges documented in gguf-py.
 */
function quantFromFileType(fileType: number | null): string | null {
  if (fileType === null) return null;
  if (fileType <= 1) return "F16";
  if (fileType === 2) return "Q4_0";
  if (fileType === 3) return "Q4_1";
  if (fileType >= 7 && fileType <= 9) return "Q8_0";
  if (fileType === 10) return "Q5_0";
  if (fileType === 11) return "Q5_1";
  if (fileType === 12) return "Q4_K_M";
  if (fileType === 13) return "Q5_K_M";
  if (fileType === 14) return "Q6_K";
  if (fileType === 15) return "Q8_K";
  if (fileType >= 16 && fileType <= 18) return `IQ${["2", "3", "1"][fileType - 16]}`;
  if (fileType >= 19 && fileType <= 23) return `IQ${["4", "2", "3", "1", "4_XS"][fileType - 19]}`;
  if (fileType >= 24 && fileType <= 28) return `IQ${["1_S", "1_M", "2_XXS", "2_XS", "3_XXS"][fileType - 24]}`;
  if (fileType >= 29 && fileType <= 35) return `Q${["2_K", "3_K", "4_K_S", "5_K_S", "2_K_S", "4_1", "5_1"][fileType - 29]}`;
  if (fileType === 36) return "BF16";
  return `ftype ${fileType}`;
}

/**
 * What a GGUF header can tell about a model: a parameter count estimated from
 * its architecture (layers, width, heads, experts), the quantisation, and the
 * weights each token actually keeps resident. For a mixture of experts only
 * the shared layers and the experts a token routes to are resident, so a 35B
 * MoE can fit where a dense 35B cannot; dense models keep everything, exactly
 * as before.
 */
const ggufMetaCache = new Map<string, GgufMeta>();

/** readGgufMeta, remembered per file until its size or mtime changes. */
function cachedGgufMeta(path: string): GgufMeta {
  const stat = (() => {
    try {
      return statSync(path);
    } catch {
      return null;
    }
  })();
  if (!stat) return readGgufMeta(path);
  const key = `${path}|${stat.size}:${stat.mtimeMs}`;
  const hit = ggufMetaCache.get(key);
  if (hit) return hit;
  const meta = readGgufMeta(path);
  // One entry per file is enough: a redownload changes the stamp, so old
  // entries are dead weight, and the map would otherwise grow forever.
  for (const old of ggufMetaCache.keys()) {
    if (old.startsWith(`${path}|`)) ggufMetaCache.delete(old);
  }
  ggufMetaCache.set(key, meta);
  return meta;
}

function shardSetSizeGb(path: string): number {
  try {
    const base = basename(path);
    const match = /-(\d{5})-of-(\d{5})\.gguf$/i.exec(base);
    if (!match) return statSync(path).size / GIB;
    const dir = dirname(path);
    const prefix = base.slice(0, base.length - match[0].length);
    let total = 0;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.startsWith(prefix) || !/\.gguf$/i.test(entry.name)) continue;
      total += statSync(join(dir, entry.name)).size / GIB;
    }
    return total || statSync(path).size / GIB;
  } catch {
    return 0;
  }
}

function ggufStats(path: string, sizeOverride?: number): {
  paramsB: number | null;
  quant: string | null;
  residentGb: number | null;
  meta: GgufMeta;
} {
  const meta = cachedGgufMeta(path);
  const sizeGb = (() => {
    if (typeof sizeOverride === "number" && sizeOverride > 0) return sizeOverride;
    try {
      return shardSetSizeGb(path);
    } catch {
      return 0;
    }
  })();
  // Parameters from the file itself: its bytes over the bits each weight takes
  // at this quantisation. Nothing is guessed about the architecture.
  const bits = bitsPerWeight(meta.fileType);
  const fileBase = basename(path);
  const nameQuant = /(IQ\d+_[A-Z0-9]+|Q\d+_K_[MS]|Q\d+_K|Q\d+_\d+|BF16|F16|Q8_0)/i.exec(fileBase)?.[1]?.toUpperCase() ?? null;
  const nameParams = /[-_](\d+(?:\.\d+)?)B(?:[-_A-Za-z]|$)/i.exec(fileBase)?.[1] ?? null;
  let paramsB = sizeGb > 0 && bits ? (sizeGb * GIB * 8) / bits / 1e9 : null;
  if (nameParams) paramsB = Number(nameParams);
  // Resident share: with E experts routing k of them per token, a token touches
  // the shared weights plus k/E of the expert weights. The expert share of the
  // file is not in the header, so it is approximated from the parameter mix of
  // a typical MoE: most of the weights sit in the experts.
  const experts = meta.experts ?? 1;
  const used = meta.expertsUsed ?? 1;
  const residentGb =
    sizeGb > 0
      ? experts > 1
        ? sizeGb * (0.2 + 0.8 * Math.min(used, experts) / experts)
        : sizeGb
      : null;
  return {
    paramsB: paramsB ? Math.round(paramsB * 10) / 10 : null,
    quant: nameQuant ?? quantFromFileType(meta.fileType),
    residentGb,
    meta,
  };
}

/** Bits per weight for a GGUF file type, for the parameter estimate. */
function bitsPerWeight(fileType: number | null): number | null {
  const quant = quantFromFileType(fileType);
  if (!quant) return null;
  if (quant === "F16") return 16;
  if (quant === "BF16") return 16;
  if (quant === "Q8_0" || quant === "Q8_K") return 8.5;
  if (quant.startsWith("Q6")) return 6.6;
  if (quant.startsWith("Q5")) return 5.6;
  if (quant.startsWith("Q4")) return 4.5;
  if (quant.startsWith("Q3")) return 3.5;
  if (quant.startsWith("Q2")) return 2.6;
  if (quant.startsWith("IQ4")) return 4.3;
  if (quant.startsWith("IQ3")) return 3.4;
  if (quant.startsWith("IQ2")) return 2.4;
  if (quant.startsWith("IQ1")) return 1.8;
  return null;
}

function parseNativeWindow(info: Record<string, unknown> | undefined): number | null {
  if (!info) return null;
  const key = Object.keys(info).find((name) => name.endsWith(".context_length"));
  const value = key ? info[key] : null;
  return typeof value === "number" ? value : null;
}

/** Layers from model_info, e.g. qwen4exp.block_count. */
function parseLayers(info: Record<string, unknown> | undefined): number | null {
  if (!info) return null;
  const key = Object.keys(info).find((name) => name.endsWith(".block_count"));
  const value = key ? info[key] : null;
  return typeof value === "number" ? value : null;
}

/**
 * Experts per layer for a mixture-of-experts model, or null for a dense one.
 * Only a few experts fire per token, so resident size is far below what the
 * parameter count suggests and the dense 0.6 GB/B estimate would be wrong.
 */
function parseExperts(info: Record<string, unknown> | undefined): number | null {
  if (!info) return null;
  const key = Object.keys(info).find((name) => name.endsWith(".expert_count"));
  const value = key ? info[key] : null;
  return typeof value === "number" && value > 1 ? value : null;
}

/**
 * Capabilities and context window per model. A model without `tools` cannot
 * drive this harness, and a served window below what the prompt needs makes it
 * refuse, so both are shown before a run is wasted.
 */
export async function getModelCapabilities(): Promise<Record<string, ModelInfo>> {
  const models = await listInstalledModels();
  const empty: ModelInfo = {
    capabilities: [],
    window: null,
    nativeWindow: null,
    parent: null,
    params: null,
    quant: null,
    layers: null,
    experts: null,
  };
  const entries = await Promise.all(
    models.slice(0, 40).map(async (model) => {
      // A llama-server model is not in Ollama's registry, so /api/show cannot
      // describe it; read what the GGUF header and the running server can say.
      if (model.source === "server") return [model.name, await serverModelInfo(model.name)] as const;
      try {
        const response = await fetch(`${OLLAMA}/api/show`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: model.name }),
          signal: AbortSignal.timeout(5_000),
        });
        if (!response.ok) return [model.name, empty] as const;
        const body = (await response.json()) as {
          capabilities?: string[];
          parameters?: string;
          model_info?: Record<string, unknown>;
          details?: { parent_model?: string; parameter_size?: string; quantization_level?: string };
        };
        const size = /([\d.]+)\s*([MBT])/i.exec(body.details?.parameter_size ?? "");
        const params = size?.[1]
          ? Number(size[1]) * (size[2]?.toUpperCase() === "M" ? 0.001 : 1)
          : null;
        return [
          model.name,
          {
            capabilities: body.capabilities ?? [],
            window: parseNumCtx(body.parameters),
            nativeWindow: parseNativeWindow(body.model_info),
            parent: body.details?.parent_model ?? null,
            params: Number.isFinite(params) ? params : null,
            quant: body.details?.quantization_level ?? null,
            layers: parseLayers(body.model_info),
            experts: parseExperts(body.model_info),
          },
        ] as const;
      } catch {
        return [model.name, empty] as const;
      }
    }),
  );
  const map = Object.fromEntries(entries);
  // Strata serves its own OpenAI-compatible endpoint with context metadata.
  try {
    const response = await fetch("http://127.0.0.1:8091/v1/models", { signal: AbortSignal.timeout(2500) });
    if (response.ok) {
      const body = (await response.json()) as {
        data?: Array<{ id?: string; context_length?: number; max_model_len?: number; max_context_length?: number }>;
      };
      for (const entry of body.data ?? []) {
        if (!entry.id) continue;
        const context = Number(entry.max_model_len ?? entry.context_length ?? entry.max_context_length);
        if (!Number.isFinite(context) || context <= 0) continue;
        map[entry.id] = {
          capabilities: [],
          window: context,
          nativeWindow: context,
          parent: null,
          params: null,
          quant: null,
          layers: null,
          experts: null,
        };
      }
    }
  } catch {
    // Strata not running; other models still report.
  }
  return map;
}

/**
 * What a running llama-server model can say about itself. The served window is
 * the one it was started with (props), and the GGUF header knows the largest it
 * could ever be; without either, the fields stay null rather than guessed.
 */
async function serverModelInfo(name: string): Promise<ModelInfo> {
  const info: ModelInfo = {
    capabilities: [],
    window: null,
    nativeWindow: null,
    parent: null,
    params: null,
    quant: null,
    layers: null,
    experts: null,
  };
  for (const port of LLAMA_SERVER_PORTS) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/props`, {
        signal: AbortSignal.timeout(3_500),
      });
      if (!response.ok) continue;
      const body = (await response.json()) as {
        model_path?: string;
        model_alias?: string;
        model_ftype?: string;
        default_generation_settings?: { n_ctx?: number };
      };
      const file = body.model_path?.split(/[\\/]/).pop() ?? "";
      if (file !== name && body.model_alias !== name) continue;
      info.window = body.default_generation_settings?.n_ctx ?? null;
      if (body.model_path) {
        const meta = cachedGgufMeta(body.model_path);
        const stats = ggufStats(body.model_path);
        info.nativeWindow = meta.contextLength;
        info.layers = meta.blocks;
        info.experts = meta.experts !== null && meta.experts > 1 ? meta.experts : null;
        info.params = stats.paramsB;
        info.quant = stats.quant ?? body.model_ftype?.split(" ")[0] ?? null;
      }
      info.capabilities = ["tools"];
      return info;
    } catch {
      // Try the next port.
    }
  }
  // Not currently served: fill what we can from the GGUF on disk.
  try {
    const disk = listGgufFiles().find(
      (m) =>
        m.name === name ||
        m.name.replace(/\.gguf$/i, "") === name ||
        name.replace(/\.gguf$/i, "") === m.name.replace(/\.gguf$/i, ""),
    );
    if (disk?.path) {
      const stats = ggufStats(disk.path, disk.sizeGb);
      info.nativeWindow = stats.meta.contextLength;
      info.params = stats.paramsB;
      info.quant = stats.quant;
      info.layers = stats.meta.blocks;
      info.experts = stats.meta.experts !== null && stats.meta.experts > 1 ? stats.meta.experts : null;
      info.capabilities = ["tools"];
    }
  } catch {
    // leave nulls when the file cannot be read
  }
  return info;
}

/**
 * Rebuild a local model at a different context window and measure what it costs.
 * Ollama treats context as a model parameter, so "changing it" means creating a
 * variant of the same weights with a different num_ctx, then measuring the split.
 */
export async function rebuildModelContext(
  handle: string,
  numCtx: number,
): Promise<RebuildResult> {
  const model = handle.replace(/^ollama\//, "");
  const fail = (error: string): RebuildResult => ({
    ok: false,
    model: handle,
    window: numCtx,
    sizeGb: 0,
    vramGb: 0,
    decodeTokPerSec: 0,
    error,
  });
  if (!handle.includes("ollama")) return fail("not a local model");

  let parent: string;
  let native: number | null;
  try {
    const response = await fetch(`${OLLAMA}/api/show`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(15_000),
    });
    const shown = (await response.json()) as {
      details?: { parent_model?: string };
      model_info?: Record<string, unknown>;
    };
    parent = shown.details?.parent_model || model;
    native = parseNativeWindow(shown.model_info);
  } catch {
    return fail("could not inspect the model");
  }
  if (native !== null && numCtx > native) {
    return fail(`${parent} supports at most ${native.toLocaleString()} tokens`);
  }

  const tag = `${parent}-${Math.round(numCtx / 1024)}k`;
  try {
    const created = await fetch(`${OLLAMA}/api/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: tag,
        from: parent,
        parameters: { num_ctx: numCtx },
        stream: false,
      }),
      signal: AbortSignal.timeout(180_000),
    });
    if (!created.ok) return fail(`Ollama refused to build ${tag}`);
  } catch {
    return fail("creating the variant failed");
  }

  const nextHandle = `ollama/${tag}`;
  await warmModel(nextHandle);
  const loaded = await getLoadedModels();
  const entry = loaded.models.find((item) => item.name === tag);
  const bench = await benchmarkModel(nextHandle);
  return {
    ok: true,
    model: nextHandle,
    window: numCtx,
    sizeGb: entry?.sizeGb ?? 0,
    vramGb: entry?.vramGb ?? 0,
    decodeTokPerSec: bench.decodeTokPerSec,
  };
}

/**
 * Time a fixed generation so speed is a number rather than an impression. The
 * prompt is deliberately modest: this measures the model, not a 37k prefill.
 */
export async function benchmarkModel(handle: string): Promise<BenchmarkResult> {
  const model = handle.replace(/^ollama\//, "");
  const failed: BenchmarkResult = {
    ok: false,
    model,
    loadMs: 0,
    prefillTokPerSec: 0,
    decodeTokPerSec: 0,
    promptTokens: 0,
    outTokens: 0,
  };
  if (!handle.includes("ollama")) return failed;
  const filler = "The quick brown fox jumps over the lazy dog. ".repeat(120);

  const attempt = async (): Promise<BenchmarkResult | null> => {
    try {
      const response = await fetch(`${OLLAMA}/api/generate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model,
          prompt: `Summarise in five words: ${filler}`,
          stream: false,
          think: false,
          keep_alive: "10m",
          options: { num_predict: 32 },
        }),
        signal: AbortSignal.timeout(300_000),
      });
      if (!response.ok) return null;
      const body = (await response.json()) as {
        load_duration?: number;
        prompt_eval_duration?: number;
        prompt_eval_count?: number;
        eval_duration?: number;
        eval_count?: number;
      };
      const prefillSeconds = (body.prompt_eval_duration ?? 0) / 1e9;
      const decodeSeconds = (body.eval_duration ?? 0) / 1e9;
      return {
        ok: true,
        model,
        loadMs: Math.round((body.load_duration ?? 0) / 1e6),
        prefillTokPerSec: Math.round(
          (body.prompt_eval_count ?? 0) / Math.max(prefillSeconds, 0.001),
        ),
        decodeTokPerSec: Math.round((body.eval_count ?? 0) / Math.max(decodeSeconds, 0.001)),
        promptTokens: body.prompt_eval_count ?? 0,
        outTokens: body.eval_count ?? 0,
      };
    } catch {
      return null;
    }
  };

  // The first generation after a load is dominated by loading, and reporting that
  // as a decode rate reported 22 tok/s for a model that does 122. When the model
  // had to be loaded for this call, measure again.
  const first = await attempt();
  if (!first) return failed;
  if (first.loadMs > 300) {
    const second = await attempt();
    if (second) return second;
  }
  return first;
}
