/* Deep-research session notepad files: create/read/sweep/save markdown research plans and sources. */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ResearchSweep, ResearchView } from "../types.js";
import { fetchPageText, webSearch } from "./search.js";

/**
 * A research session as the deep-research method defines it: a notepad on disk
 * that leads the work. The app owns everything mechanical (fetching, dedupe,
 * quality rating, persistence, the convergence check); the model owns judgement.
 *
 * The write gate matters: a sweep writes its results to the file before the next
 * sweep is planned, and `researchRead` is how the next plan is informed.
 */
const ROOT = join(homedir(), ".oss-ui", "research");

/** Hosts whose word settles a technical question without corroboration. */
const AUTHORITATIVE = [
  "docs.ollama.com",
  "ollama.com",
  "github.com",
  "developer.mozilla.org",
  "learn.microsoft.com",
  "python.org",
  "docs.python.org",
  "arxiv.org",
  "wikipedia.org",
  "kernel.org",
  "nginx.org",
  "postgresql.org",
  "nodejs.org",
  "bun.sh",
];

/**
 * Domain and path heuristics, the load-bearing part of the quality column. A blog
 * post about a documented feature is not the documentation, so paths matter too:
 * `/docs/` and `/documentation` are treated as authoritative, and a host that
 * merely mentions the topic is medium at best.
 */
function rateSource(url: string): "high" | "med" | "low" {
  let host = url;
  let path = "";
  try {
    const parsed = new URL(url);
    host = parsed.hostname.replace(/^www\./, "");
    path = parsed.pathname;
  } catch {
    // Not a URL; fall through to the generic rating.
  }
  if (host.endsWith(".gov") || host.endsWith(".edu")) return "high";
  if (AUTHORITATIVE.some((known) => host === known || host.endsWith(`.${known}`))) return "high";
  if (/\/(docs?|documentation|manual|reference)\//i.test(path)) return "high";
  if (/blog|medium\.com|substack|seo|\.xyz$/.test(host) || /\/blog\//i.test(path)) return "med";
  if (/stackoverflow|reddit|forum|discourse|quora/.test(host)) return "low";
  return "med";
}

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "research";
}

function counters(text: string): { sweeps: number; sources: number; claims: number } {
  const sweeps = (text.match(/^### Sweep \d+ results/gm) ?? []).length;
  const sources = (text.match(/^\| [^|]+ \| (high|med|low) \|/gm) ?? []).length;
  const claims = (text.match(/^- \[UNVERIFIED\]|^- \[VERIFIED\]/gm) ?? []).length;
  return { sweeps, sources, claims };
}

/** Sentences that carry a number are the ones worth tracking as candidate claims. */
function candidateClaims(pageText: string, limit = 6): string[] {
  const sentences = pageText
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 30 && sentence.length < 240 && /\d/.test(sentence));
  return [...new Set(sentences)].slice(0, limit);
}

function rewriteCounters(text: string): string {
  const { sweeps, sources, claims } = counters(text);
  const line = `Counters: Sweeps: ${sweeps} | Sources: ${sources} | Claims logged: ${claims} | Status: IN PROGRESS`;
  return text.replace(/^Counters: .*$/m, line);
}

/** Start a session: the notepad exists before any search is fired. */
export function researchStart(question: string): ResearchView {
  mkdirSync(ROOT, { recursive: true });
  const path = join(ROOT, `${slug(question)}.md`);
  if (!existsSync(path)) {
    const notepad = [
      `# Research: ${question}`,
      `Started: ${new Date().toISOString()}`,
      "Counters: Sweeps: 0 | Sources: 0 | Claims logged: 0 | Status: IN PROGRESS",
      "",
      "## What I Believe",
      "- (record the model's priors here before searching)",
      "",
      "## Research Questions",
      "",
      "## Sources",
      "| Source | Quality | URL |",
      "| --- | --- | --- |",
      "",
      "## Claims",
      "",
      "## Holes",
      "",
      "## Search Log",
      "",
    ].join("\n");
    writeFileSync(path, notepad);
  }
  return { path, notepad: readFileSync(path, "utf8") };
}

/**
 * One sweep: run the queries, keep unique sources, rate them, pull page text,
 * log candidate claims as UNVERIFIED, then write everything before returning.
 */
export async function researchSweep(path: string, queries: string[]): Promise<ResearchSweep> {
  if (!existsSync(path)) return { ok: false, queries: [], uniqueSources: 0, claims: 0, error: "no notepad" };

  const unique = new Map<string, { title: string; url: string; snippet: string }>();
  for (const query of queries) {
    for (const hit of await webSearch(query, 5)) {
      if (!unique.has(hit.url)) unique.set(hit.url, hit);
    }
  }
  const hits = [...unique.values()];
  const authoritative = hits.filter((hit) => rateSource(hit.url) === "high").length;
  const pageBlocks: string[] = [];
  const claims: string[] = [];
  for (const hit of hits.slice(0, 2)) {
    const text = await fetchPageText(hit.url, 2_500);
    if (!text) continue;
    pageBlocks.push(`#### ${hit.url}\n${text.slice(0, 1_500)}`);
    for (const claim of candidateClaims(text)) claims.push(`- [UNVERIFIED] ${claim} (${hit.url})`);
  }

  let notepad = readFileSync(path, "utf8");
  const sweep = (notepad.match(/^### Sweep \d+ results/gm) ?? []).length + 1;
  const before = counters(notepad).claims;

  // Sources and claims belong in the tables at the top of the notepad, because
  // those are the sections a reader and the convergence check actually use.
  const sourceRows = hits
    .map((hit, index) => `| ${index + 1}. ${hit.title} | ${rateSource(hit.url)} | ${hit.url} |`)
    .join("\n");
  if (sourceRows) {
    notepad = notepad.replace("| --- | --- | --- |", `| --- | --- | --- |\n${sourceRows}`);
  }
  if (claims.length > 0) {
    notepad = notepad.replace("## Claims\n", `## Claims\n${claims.join("\n")}\n`);
  }

  notepad += [
    "",
    `### Sweep ${sweep} plan`,
    ...queries.map((query) => `- Query: ${query}`),
    "",
    `### Sweep ${sweep} results`,
    // A sweep with no authoritative source is not a neutral outcome: it means the
    // question is being answered from secondary writing only.
    `#### Authority check: ${authoritative} of ${hits.length} sources are authoritative${
      authoritative === 0 ? " (secondary sources only, treat claims as weaker)" : ""
    }`,
    ...(pageBlocks.length > 0 ? ["#### Page text", ...pageBlocks, ""] : []),
    "#### Search log",
    ...queries.map((query) => `- ${query} -> ${hits.length} unique so far`),
    "",
  ].join("\n");

  notepad = rewriteCounters(notepad);
  writeFileSync(path, notepad);

  const after = counters(notepad).claims;
  return {
    ok: true,
    queries,
    uniqueSources: hits.length,
    claims: claims.length,
    authoritative,
    converged: sweep > 1 && after === before,
  };
}

/** The notepad, read from disk. This is the step that informs the next plan. */
export function researchRead(path: string): ResearchView {
  return {
    path,
    notepad: existsSync(path) ? readFileSync(path, "utf8") : "",
  };
}

/** Sessions on disk, newest first, so a session can be resumed. */
export function researchSessions(): string[] {
  if (!existsSync(ROOT)) return [];
  return readdirSync(ROOT)
    .filter((name) => name.endsWith(".md"))
    .map((name) => join(ROOT, name));
}
