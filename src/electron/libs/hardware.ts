/* Live hardware monitor for the top-right Hardware panel: CPU/RAM, every NVIDIA
 * GPU (clock/power/temp/fan/VRAM), GPU processes, tasklist top memory users, and
 * the local LLM engine/model state. Polled only while the panel is open. */
import { execFile } from "node:child_process";
import os from "node:os";
import { getLoadedModels } from "./fit.js";
import { getPerformanceStatus } from "./performance.js";
import { getSettings } from "./settings.js";
import { probeStrataModels } from "./strata.js";
import { matchGameProcess } from "./gameProcesses.js";
import type { HardwareGpu, HardwareProcess, HardwareStats } from "../types.js";

function run(file: string, args: string[], timeout = 5000): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile(
        file,
        args,
        { timeout, windowsHide: true, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
        (error, stdout) => resolve(error ? null : String(stdout ?? "")),
      );
    } catch {
      resolve(null);
    }
  });
}

function num(value: string | undefined): number | null {
  if (value === undefined) return null;
  const cleaned = value.trim().replace(/^\[|\]$/g, "").replace(/,/g, "");
  if (!cleaned || /n\/?a|not supported|unknown/i.test(cleaned)) return null;
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

type CpuSnap = { idle: number; total: number };
let lastCpu: CpuSnap | null = null;

function cpuSnapshot(): CpuSnap {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    const t = cpu.times;
    const sum = t.user + t.nice + t.sys + t.idle + t.irq;
    idle += t.idle;
    total += sum;
  }
  return { idle, total };
}

function cpuPct(prev: CpuSnap | null, next: CpuSnap): number | null {
  if (!prev) return null;
  const idle = next.idle - prev.idle;
  const total = next.total - prev.total;
  if (total <= 0) return null;
  return Math.max(0, Math.min(100, 100 * (1 - idle / total)));
}

async function readGpuMetrics(): Promise<HardwareGpu[]> {
  const raw = await run("nvidia-smi", [
    "--query-gpu=index,uuid,name,driver_version,utilization.gpu,utilization.memory,memory.used,memory.total,temperature.gpu,power.draw,power.limit,fan.speed,clocks.current.sm,clocks.max.sm",
    "--format=csv,noheader,nounits",
  ]);
  if (!raw) return [];
  const gpus: HardwareGpu[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split(",").map((part) => part.trim());
    if (parts.length < 14) continue;
    const index = num(parts[0]);
    if (index === null) continue;
    gpus.push({
      index,
      uuid: parts[1] || undefined,
      name: parts[2] || `GPU ${index}`,
      driverVersion: parts[3] || undefined,
      utilizationPct: num(parts[4]),
      memoryUtilPct: num(parts[5]),
      memoryUsedMb: num(parts[6]),
      memoryTotalMb: num(parts[7]),
      temperatureC: num(parts[8]),
      powerDrawW: num(parts[9]),
      powerLimitW: num(parts[10]),
      fanPct: num(parts[11]),
      clockSmMhz: num(parts[12]),
      clockMaxSmMhz: num(parts[13]),
      processes: [],
    });
  }
  return gpus;
}

async function readGpuApps(): Promise<Map<string, Array<{ pid: number; name: string; usedMb: number | null }>>> {
  const apps = await run("nvidia-smi", [
    "--query-compute-apps=gpu_uuid,pid,process_name,used_memory",
    "--format=csv,noheader,nounits",
  ]);
  const byUuid = new Map<string, Array<{ pid: number; name: string; usedMb: number | null }>>();
  if (!apps) return byUuid;
  for (const line of apps.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const first = line.indexOf(",");
    const second = line.indexOf(",", first + 1);
    const last = line.lastIndexOf(",");
    if (first < 0 || second < 0 || last <= second) continue;
    const uuid = line.slice(0, first).trim();
    const pid = Number.parseInt(line.slice(first + 1, second).trim(), 10);
    const name = line.slice(second + 1, last).trim().split(/[\\/]/).pop() ?? line.slice(second + 1, last).trim();
    const usedMb = num(line.slice(last + 1));
    if (!Number.isFinite(pid)) continue;
    // Most Windows graphics processes report N/A VRAM; keep LLM engines visible
    // even when nvidia-smi cannot attribute their WDDM memory.
    if ((usedMb === null || usedMb <= 0) && !/(strata|llama|ollama|lmstudio|vllm|kobold)/i.test(name)) continue;
    const list = byUuid.get(uuid) ?? [];
    list.push({ pid, name, usedMb });
    byUuid.set(uuid, list);
  }
  for (const list of byUuid.values()) list.sort((a, b) => (b.usedMb ?? 0) - (a.usedMb ?? 0));
  return byUuid;
}

function processKind(name: string): HardwareProcess["kind"] {
  const lower = name.toLowerCase();
  if (/(strata|llama|ollama|lmstudio|kobold|vllm|local[-_]?ai|text-generation)/.test(lower)) return "llm";
  if (matchGameProcess(name)) return "game";
  if (/(electron|node|letta|chrome|brave|msedge|firefox|explorer|code|discord)/.test(lower)) return "app";
  return "other";
}

async function readProcesses(): Promise<HardwareProcess[]> {
  const raw = await run("tasklist", ["/FO", "CSV", "/NH"]);
  if (!raw) return [];
  const rows: HardwareProcess[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const match = /^"((?:[^"]|"")*)","(\d+)","[^"]*","\d+","([\d,\.]+) K"/.exec(line.trim());
    if (!match) continue;
    const name = match[1].replace(/""/g, '"');
    if (/^(System Idle Process|System|Secure System|Registry|Memory Compression)$/i.test(name)) continue;
    const pid = Number.parseInt(match[2], 10);
    const memoryMb = Number.parseFloat(match[3].replace(/,/g, "")) / 1024;
    rows.push({ pid, name, memoryMb: Number.isFinite(memoryMb) ? memoryMb : null, kind: processKind(name) });
  }
  rows.sort((a, b) => (b.memoryMb ?? 0) - (a.memoryMb ?? 0));
  return rows.slice(0, 12);
}

let inFlight: Promise<HardwareStats> | null = null;
const SLOW_PROBE_TTL_MS = 5000;
let gpuAppsCache: { at: number; value: Map<string, Array<{ pid: number; name: string; usedMb: number | null }>> } | null = null;
let processCache: { at: number; value: HardwareProcess[] } | null = null;
let runtimeCache: {
  at: number;
  loaded: { ollamaRunning: boolean; ready: string[]; models: Array<{ name: string; file?: string; sizeGb: number; vramGb: number; expiresAt: string | null; port?: number }> };
  strataModels: string[];
} | null = null;

export function getHardwareStats(): Promise<HardwareStats> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    let snapshot = cpuSnapshot();
    let usage = cpuPct(lastCpu, snapshot);
    if (lastCpu === null) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const previous = snapshot;
      snapshot = cpuSnapshot();
      usage = cpuPct(previous, snapshot);
    }
    lastCpu = snapshot;
    const now = Date.now();
    const [gpus, gpuApps, processes, runtime] = await Promise.all([
      readGpuMetrics(),
      gpuAppsCache && now - gpuAppsCache.at < SLOW_PROBE_TTL_MS
        ? Promise.resolve(gpuAppsCache.value)
        : readGpuApps().then((value) => {
            gpuAppsCache = { at: Date.now(), value };
            return value;
          }),
      processCache && now - processCache.at < SLOW_PROBE_TTL_MS
        ? Promise.resolve(processCache.value)
        : readProcesses().then((value) => {
            processCache = { at: Date.now(), value };
            return value;
          }),
      runtimeCache && now - runtimeCache.at < SLOW_PROBE_TTL_MS
        ? Promise.resolve(runtimeCache)
        : Promise.all([
            getLoadedModels().catch(() => ({ ollamaRunning: false, ready: [], models: [] })),
            probeStrataModels().catch(() => [] as string[]),
          ]).then(([loaded, strataModels]) => {
            runtimeCache = { at: Date.now(), loaded, strataModels };
            return runtimeCache;
          }),
    ]);
    for (const gpu of gpus) {
      if (gpu.uuid) gpu.processes = (gpuApps.get(gpu.uuid) ?? []).slice();
    }
    const loaded = runtime.loaded;
    const strataModels = runtime.strataModels;
    const totalMb = os.totalmem() / 1048576;
    const freeMb = os.freemem() / 1048576;
    const settings = getSettings();
    const llamaPorts = loaded.models.map((model) => model.port).filter((port): port is number => Boolean(port));
    return {
      timestamp: Date.now(),
      hostname: os.hostname(),
      platform: `${os.type()} ${os.release()}`,
      uptimeSec: os.uptime(),
      cpu: {
        model: os.cpus()[0]?.model?.trim() || "CPU",
        cores: os.cpus().length,
        usagePct: usage,
        loadAvg: os.loadavg(),
      },
      memory: {
        totalMb,
        usedMb: totalMb - freeMb,
        freeMb,
        usagePct: totalMb > 0 ? ((totalMb - freeMb) / totalMb) * 100 : 0,
      },
      gpus,
      engines: {
        performanceMode: getPerformanceStatus(),
        localEngine: settings.localEngine,
        activeModel: settings.lastModel ?? "",
        loadedModels: loaded.models,
        ollamaRunning: loaded.ollamaRunning,
        llamaPorts,
        strataRunning: strataModels.length > 0,
        strataModels,
        appRssMb: process.memoryUsage().rss / 1048576,
      },
      processes,
    };
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}
