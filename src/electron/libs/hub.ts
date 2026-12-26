/* Hugging Face model/repo search + detail + per-file fit verdicts used by the Cookbook's online results. */
import { totalmem } from "node:os";
import type { HubModelFile, HubModelRepo, HubSearchReport } from "../types.js";
import { getFitReport, judgeFit, listInstalledModels } from "./fit.js";

/**
 * Search Hugging Face for models and judge each one against this machine, the
 * same way MediaEdit's model browser does: a hardware verdict per repo, detail
 * fetched on demand, and a per-file verdict before anything is downloaded.
 *
 * Only GGUF repos are listed, because Ollama is the local runtime and it can
 * only run GGUF. Sizes come from the tree listing's `lfs.size`, since file
 * metadata on the plain listing is often absent for large weights.
 */
const HF = "https://huggingface.co";
const GIB = 1024 ** 3;

async function hfJson<T>(path: string): Promise<T> {
  const response = await fetch(`${HF}${path}`, {
    headers: { "user-agent": "letta-oss-ui" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Hugging Face returned ${response.status} for ${path}`);
  return (await response.json()) as T;
}

function fileSize(entry: { size?: number; lfs?: { size?: number } }): number {
  return entry.size ?? entry.lfs?.size ?? 0;
}

function bySizeDesc(a: HubModelFile, b: HubModelFile): number {
  return b.sizeGb - a.sizeGb;
}

/**
 * Pick the file that actually runs the model. A repo holds projectors, MTP
 * sidecars, engram tables and full-precision copies next to the model itself,
 * so the largest plain `.gguf` is the best guess at the main weights.
 */
function weightFiles(files: HubModelFile[]): HubModelFile[] {
  return files
    .filter((file) => /\.gguf$/i.test(file.name))
    .filter((file) => !/mmproj|mtp-|imatrix|\bple-/i.test(file.name))
    .sort(bySizeDesc);
}

/** Parameter count from the model name when it states one (35B, 30B-A3B, 8x7B),
 * falling back to the old size heuristic only when the name has no count. */
function hubParamsB(name: string, sizeGb: number): number | null {
  const product = /(\d+)x(\d+(?:\.\d+)?)B/i.exec(name);
  if (product?.[1] && product[2]) {
    return Math.round(Number(product[1]) * Number(product[2]) * 10) / 10;
  }
  const total = /(?:^|[^A-Za-z0-9])(\d+(?:\.\d+)?)B(?![A-Za-z0-9])/i.exec(name);
  if (total?.[1]) return Math.round(Number(total[1]) * 10) / 10;
  if (!(sizeGb > 0)) return null;
  return Math.round((sizeGb / 0.6) * 10) / 10;
}

export async function searchHub(query: string, limit = 25): Promise<HubSearchReport> {
  const trimmed = query.trim();
  const params = new URLSearchParams({
    filter: "gguf",
    limit: String(limit),
    sort: "downloads",
    direction: "-1",
    full: "true",
  });
  if (trimmed) params.set("search", trimmed);
  const repos = await hfJson<
    Array<{
      id: string;
      downloads?: number;
      likes?: number;
      tags?: string[];
      pipeline_tag?: string;
      library_name?: string;
      createdAt?: string;
      lastModified?: string;
    }>
  >(`/api/models?${params.toString()}`);

  const fit = await getFitReport();
  const vramGb = fit.vramGb;
  const ramGb = totalmem() / GIB;
  // What a pull would name the model locally, lowercased, so a row can say
  // "installed" instead of offering a download that already happened.
  const installed = new Set(
    (await listInstalledModels()).flatMap((model) => [
      model.name.toLowerCase(),
      `${model.name.toLowerCase()}:latest`,
    ]),
  );

  const rows: HubModelRepo[] = repos.map((repo) => ({
    id: repo.id,
    downloads: repo.downloads ?? 0,
    likes: repo.likes ?? 0,
    createdAt: repo.createdAt,
    lastModified: repo.lastModified,
    tags: repo.tags ?? [],
    pipelineTag: repo.pipeline_tag ?? null,
    library: repo.library_name ?? null,
    paramsB: null,
    bestFile: null,
    bestSizeGb: 0,
    verdict: judge(0, vramGb, ramGb),
    vramGb,
    ramGb,
    installed: installed.has(`${repo.id.toLowerCase()}:latest`) || installed.has(repo.id.toLowerCase()),
  }));
  // Sizes come from each repo's tree; a few at a time keeps us polite to the hub.
  const queue = [...rows];
  const workers = Array.from({ length: 6 }, async () => {
    for (let row = queue.shift(); row; row = queue.shift()) {
      try {
        const tree = await hfJson<Array<{ path: string; size?: number; lfs?: { size?: number } }>>(
          `/api/models/${row.id}/tree/main?recursive=1`,
        );
        const files = tree
          .filter((entry) => entry.path.endsWith(".gguf"))
          .map((entry) => ({ name: entry.path, sizeGb: fileSize(entry) / 1e9 }));
        const best = weightFiles(files)[0] ?? null;
        const paramsB = best ? hubParamsB(row.id, best.sizeGb) : null;
        row.bestFile = best?.name ?? null;
        row.bestSizeGb = best ? Math.round(best.sizeGb * 100) / 100 : 0;
        row.paramsB = paramsB;
        row.verdict = judge(row.bestSizeGb, vramGb, ramGb);
      } catch {
        row.verdict = "unknown";
      }
    }
  });
  await Promise.all(workers);

  return { query: trimmed, vramGb, ramGb, rows };
}


/** Resolve model-card image paths against the HF repo; return absolute URL. */
function resolveReadmeAsset(repo: string, rawUrl: string): string {
  const url = rawUrl.trim().replace(/^<|>$/g, "");
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith("//")) return `https:${url}`;
  return `https://huggingface.co/${repo}/resolve/main/${url.replace(/^\.?\//, "")}`;
}

export async function hubRepoDetail(repo: string): Promise<HubModelRepo> {
  const fit = await getFitReport();
  const vramGb = fit.vramGb;
  const ramGb = totalmem() / GIB;
  const [meta, tree, readme] = await Promise.all([
    hfJson<{
      id: string;
      downloads?: number;
      likes?: number;
      tags?: string[];
      createdAt?: string;
      lastModified?: string;
      pipeline_tag?: string;
      library_name?: string;
      cardData?: { license?: string; pipeline_tag?: string; library_name?: string };
    }>(`/api/models/${repo}`),
    hfJson<Array<{ path: string; size?: number; lfs?: { size?: number } }>>(
      `/api/models/${repo}/tree/main?recursive=1`,
    ),
    fetch(`https://huggingface.co/${repo}/raw/main/README.md`, { signal: AbortSignal.timeout(12_000) })
      .then((response) => (response.ok ? response.text() : ""))
      .catch(() => ""),
  ]);
  const cleanedReadme = (() => {
    let text = readme.replace(/^---[\s\S]*?---\s*/, "");
    text = text
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<img[^>]*src=["']([^"']+)["'][^>]*>/gi, (_match, url: string) =>
        `![image](${resolveReadmeAsset(repo, url)})`)
      .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_match, alt: string, rawUrl: string) =>
        `![${alt || "image"}](${resolveReadmeAsset(repo, rawUrl)})`)
      .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) => {
        const clean = label.replace(/<[^>]+>/g, "").trim();
        return `[${clean || href}](${href})`;
      })
      .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, "**$2**")
      .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, "*$2*")
      .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, "`$1`")
      .replace(/<\/(div|p|section|details|summary)>/gi, "\n\n")
      .replace(/<[^>]+>/g, "")
      // HTML blocks are indented in READMEs; after tag stripping those spaces
      // made Markdown render the content as a code block (leaking raw markup).
      .replace(/^[ \t]+/gm, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (text.length > 14_000) text = `${text.slice(0, 14_000)}\n\n... (description truncated)`;
    return text;
  })();
  const files: HubModelFile[] = tree
    .filter((entry) => entry.path.endsWith(".gguf"))
    .map((entry) => ({ name: entry.path, sizeGb: Math.round((fileSize(entry) / 1e9) * 100) / 100 }))
    .sort(bySizeDesc);
  const best = weightFiles(files)[0] ?? null;
  return {
    id: meta.id ?? repo,
    downloads: meta.downloads ?? 0,
    likes: meta.likes ?? 0,
    paramsB: best ? hubParamsB(meta.id ?? repo, best.sizeGb) : null,
    bestFile: best?.name ?? null,
    bestSizeGb: best ? Math.round(best.sizeGb * 100) / 100 : 0,
    verdict: judge(best?.sizeGb ?? 0, vramGb, ramGb),
    vramGb,
    ramGb,
    tags: meta.tags ?? [],
    pipelineTag: meta.pipeline_tag ?? meta.cardData?.pipeline_tag ?? null,
    library: meta.library_name ?? meta.cardData?.library_name ?? null,
    createdAt: meta.createdAt,
    lastModified: meta.lastModified,
    readme: cleanedReadme,
    license: meta.cardData?.license ?? null,
    files,
  };
}

/**
 * Same thresholds as the installed-model fit report: 1.5 GB stays reserved for
 * the desktop, and 70% of RAM is treated as usable.
 */
const judge = judgeFit;

/** Pull a hub file into Ollama under a local tag. */
export async function pullHubFile(
  repo: string,
  file: string,
): Promise<{ ok: boolean; error?: string }> {
  const handle = `hf.co/${repo}:${file.replace(/\.gguf$/i, "")}`;
  try {
    const response = await fetch("http://127.0.0.1:11434/api/pull", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: handle, stream: false }),
      signal: AbortSignal.timeout(6 * 60 * 60_000),
    });
    if (!response.ok) {
      // Ollama explains refusals in the body (sharded GGUF, unknown tag, ...).
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      return { ok: false, error: body?.error ?? `Ollama refused "${handle}"` };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
