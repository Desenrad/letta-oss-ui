/* Builds the model Cookbook catalog: scans installed/local models, joins hardware fit + capabilities + measured speeds, and labels engine compatibility (llama.cpp/Ollama/Strata). */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { cpus, homedir, totalmem } from "node:os";
import { basename, join } from "node:path";
import { getFitReport, getModelCapabilities } from "./fit.js";
import { getSettings } from "./settings.js";
import type { CookbookReport, CookbookRow } from "../types.js";

function normalizeUsageKey(value: string): string {
  let name = String(value || "").trim();
  name = name.replace(/^(?:llama\.cpp|llama-cpp|ollama)\//i, "");
  name = name.replace(/\\/g, "/");
  if (name.includes("/") && /\.gguf$/i.test(name)) name = basename(name).replace(/\.gguf$/i, "");
  return name.replace(/\.gguf$/i, "").trim();
}

/** Historical usage from the local backend transcripts (assistant model field)
 * plus the last model picked in this app. Powers local and API Most Used. */
export function modelUsageCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  const add = (name: string, amount = 1) => {
    const key = normalizeUsageKey(name);
    if (!key) return;
    counts[key] = (counts[key] ?? 0) + amount;
  };
  try {
    const settings = getSettings();
    if (settings.lastModel) add(settings.lastModel);
  } catch {
    // settings may not be readable on a fresh profile
  }
  try {
    const root = join(
      process.env.LETTA_LOCAL_BACKEND_DIR || join(homedir(), ".letta", "lc-local-backend"),
      "conversations",
    );
    if (existsSync(root)) {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const file = join(root, entry.name, "messages.jsonl");
        if (!existsSync(file)) continue;
        let raw = "";
        try { raw = readFileSync(file, "utf8"); } catch { continue; }
        for (const line of raw.split(/\r?\n/)) {
          if (!line) continue;
          try {
            const row = JSON.parse(line) as {
              message?: {
                role?: string;
                model?: string;
                provider?: string;
                metadata?: { provider?: { provider_id?: string } };
              };
            };
            if (row.message?.role === "assistant" && row.message.model) {
              add(row.message.model);
              const provider =
                row.message.provider ?? row.message.metadata?.provider?.provider_id ?? "";
              if (provider === "openrouter" || row.message.model.startsWith("openrouter/")) {
                const bare = row.message.model.replace(/^openrouter\//, "");
                add(`openrouter/${normalizeUsageKey(bare)}`);
              }
            }
          } catch {
            // skip malformed lines
          }
        }
      }
    }
  } catch {
    // ignore unreadable history; the filter simply falls back to installed models
  }
  return counts;
}

/**
 * Shape modelled on the Odysseus cookbook: hardware chips, a scan, and one table
 * of fit / params / quant / vram / context / speed / score / mode.
 *
 * Their numbers are heuristics and ours are too, so they are labelled: the fit is
 * computed from measured VRAM against an estimated requirement (0.6 GB per billion
 * parameters at Q4_K_M, the same constant they use), and speed is an estimate
 * unless a real measurement exists.
 */
const GIB = 1024 ** 3;
const GB_PER_BILLION = 0.6;

/** Dense model speed scales with parameters; these constants are from measurements here. */
function estimateSpeed(paramsB: number, onGpu: boolean): number {
  const denominator = Math.max(paramsB, 1);
  // Capped: the formula is for dense models and a tiny one would claim absurd rates.
  return Math.min(Math.round((onGpu ? 600 : 120) / denominator), 150);
}

function fitLevel(requiredGb: number, vramGb: number, usableRamGb: number): CookbookRow["fit"] {
  if (vramGb <= 0) return "unknown";
  if (requiredGb <= 0) return "unknown";
  const usableVram = Math.max(0, vramGb - 1.5);
  if (requiredGb <= vramGb * 0.75) return "perfect";
  if (requiredGb <= vramGb * 0.95) return "good";
  if (requiredGb <= vramGb * 1.1) return "marginal";
  // The engine can split MoE/expert weights across VRAM and system RAM (Strata
  // and llama.cpp offload), so RAM spokes are a fit rather than NO FIT.
  if (requiredGb <= usableVram + usableRamGb) return "marginal";
  if (requiredGb <= vramGb * 1.5) return "too_tight";
  return "no_fit";
}

export async function getCookbook(_search = ""): Promise<CookbookReport> {
  void _search;
  const [fits, caps] = await Promise.all([getFitReport(), getModelCapabilities()]);
  const loaded = new Map(fits.models.filter((m) => m.loadedGb !== undefined).map((m) => [m.name, m]));
  const sources = new Map(fits.models.map((m) => [m.name, m.source ?? "ollama"]));

  const usage = modelUsageCounts();
  const usableVramGb = Math.max(0, fits.vramGb - 1.5);
  const usableRamGb = Math.max(0, (totalmem() / GIB) * 0.7);
  const rows: CookbookRow[] = Object.entries(caps).map(([name, info]) => {
    const paramsB = info.params === null ? null : Math.round(info.params * 10) / 10;
    const fit = fits.models.find((m) => m.name === name);
    // A served model reports the weights it keeps resident, not the file size:
    // for a mixture of experts most of the file is cold experts, so sizeGb is
    // what a token actually touches and the verdict stays honest either way.
    const diskGb = fit?.sizeGb ?? 0;
    const moe = (info.experts ?? 1) > 1;
    // An installed model's real weights beat any estimate from its parameter
    // count. The 0.6 GB/B constant assumes a dense Q4 model.
    const requiredGb =
      diskGb > 0
        ? Number(diskGb.toFixed(1))
        : paramsB
          ? Number((paramsB * GB_PER_BILLION).toFixed(1))
          : 0;
    const resident = loaded.get(name);
    // Memory plan: weights + KV estimate against usable VRAM, then usable RAM,
    // then SSD/mmap streaming. SSD streaming is possible in llama.cpp but slow.
    const gpuNeedGb = Math.min(requiredGb, usableVramGb);
    const beyondVram = Math.max(0, requiredGb - usableVramGb);
    const ramNeedGb = Math.min(beyondVram, usableRamGb);
    const ssdNeedGb = Math.max(0, beyondVram - usableRamGb);
    const memoryPlan: CookbookRow["memoryPlan"] =
      requiredGb <= 0 ? "unknown" : ssdNeedGb > 0.05 ? "ssd" : ramNeedGb > 0.05 ? "ram" : "gpu";
    const level = fitLevel(requiredGb, fits.vramGb, usableRamGb);
    const onGpu = memoryPlan === "gpu";
    return {
      name,
      paramsB,
      quant: info.quant ?? null,
      diskGb: Number(diskGb.toFixed(2)),
      requiredGb,
      // Dense speed scales with parameters; an MoE only activates a fraction of them.
      tps: paramsB ? estimateSpeed(moe ? paramsB / Math.max(2, (info.experts ?? 1) / 12) : paramsB, onGpu) : null,
      score: paramsB ? Math.round(Math.min(30 + paramsB * 0.3, 60) * 10) / 10 : null,
      context: info.window ?? info.nativeWindow ?? null,
      nativeContext: info.nativeWindow ?? info.window ?? null,
      quantisedContext: info.window !== null,
      fit: level,
      tools: info.capabilities.includes("tools"),
      capabilities: info.capabilities,
      mode: onGpu ? "gpu" : "cpu only",
      loaded: resident?.loadedGb !== undefined,
      servedVramGb: resident?.loadedVramGb ?? 0,
      gpuNeedGb: Number(gpuNeedGb.toFixed(1)),
      ramNeedGb: Number(ramNeedGb.toFixed(1)),
      ssdNeedGb: Number(ssdNeedGb.toFixed(1)),
      memoryPlan,
      source: sources.get(name) ?? "ollama",
      usage: usage[normalizeUsageKey(name)] ?? 0,
    };
  });

  rows.sort((a, b) => (b.paramsB ?? 0) - (a.paramsB ?? 0));

  // Installed-model filtering happens in the renderer; uninstalled names are
  // searched on Hugging Face by the hub search box, never via a raw web dump.

  return {
    gpu: fits.gpuName,
    vramGb: Number(fits.vramGb.toFixed(1)),
    usableVramGb: Number(usableVramGb.toFixed(1)),
    vramUsedGb: Number(fits.vramUsedGb.toFixed(1)),
    ramGb: Math.round(totalmem() / GIB),
    usableRamGb: Number(usableRamGb.toFixed(0)),
    cores: cpus().length,
    ollamaRunning: fits.ollamaRunning,
    rows,
    searchBrief: null,
  };
}
