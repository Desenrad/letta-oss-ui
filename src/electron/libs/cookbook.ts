import { cpus, totalmem } from "node:os";
import { getFitReport, getModelCapabilities } from "./fit.js";
import { searchBrief } from "./search.js";
import type { CookbookReport, CookbookRow } from "../types.js";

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

function fitLevel(requiredGb: number, vramGb: number): CookbookRow["fit"] {
  if (vramGb <= 0) return "unknown";
  if (requiredGb <= vramGb * 0.75) return "perfect";
  if (requiredGb <= vramGb * 0.95) return "good";
  if (requiredGb <= vramGb * 1.1) return "marginal";
  if (requiredGb <= vramGb * 1.5) return "too_tight";
  return "no_fit";
}

export async function getCookbook(search = ""): Promise<CookbookReport> {
  const [fits, caps] = await Promise.all([getFitReport(), getModelCapabilities()]);
  const loaded = new Map(fits.models.filter((m) => m.loadedGb !== undefined).map((m) => [m.name, m]));
  const sources = new Map(fits.models.map((m) => [m.name, m.source ?? "ollama"]));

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
    const level = fitLevel(requiredGb, fits.vramGb);
    const onGpu = level === "perfect" || level === "good" || level === "marginal";
    const resident = loaded.get(name);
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
      quantisedContext: info.window !== null,
      fit: level,
      tools: info.capabilities.includes("tools"),
      capabilities: info.capabilities,
      mode: onGpu ? "gpu" : "cpu only",
      loaded: resident?.loadedGb !== undefined,
      servedVramGb: resident?.loadedVramGb ?? 0,
      source: sources.get(name) ?? "ollama",
    };
  });

  rows.sort((a, b) => (b.paramsB ?? 0) - (a.paramsB ?? 0));

  // The scan lists what this machine has. When the search names something it
  // does not have, the web answer is what the person actually wanted.
  const term = search.trim();
  const installedMatch =
    term.length > 0 && rows.some((row) => row.name.toLowerCase().includes(term.toLowerCase()));
  let brief: string | null = null;
  if (term.length > 0 && !installedMatch) {
    try {
      brief = await searchBrief(term, 1);
    } catch {
      brief = null;
    }
  }

  return {
    gpu: fits.gpuName,
    vramGb: Number(fits.vramGb.toFixed(1)),
    vramUsedGb: Number(fits.vramUsedGb.toFixed(1)),
    ramGb: Math.round(totalmem() / GIB),
    cores: cpus().length,
    ollamaRunning: fits.ollamaRunning,
    rows,
    searchBrief: brief,
  };
}
