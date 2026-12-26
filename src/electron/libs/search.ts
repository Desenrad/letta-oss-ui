/* App-side web search pipeline: query cleanup/preferences, SearXNG/Brave/browser providers, page text fetch, research briefs and progress events. */
import type { SearchHit } from "../types.js";
import { execFile } from "node:child_process";
import { duckduckgoBrowserSearch, googleBrowserSearch } from "./browserSearch.js";

/**
 * Web search done here, in the app, rather than asked of the model. A small local
 * model cannot reliably decide when to search or write a good query, so the app
 * performs the lookup and hands over the results.
 *
 * DuckDuckGo's HTML endpoint needs no key. It is scraped rather than documented,
 * so the parser is defensive and returns an empty list rather than throwing.
 */
const ENDPOINT = "https://html.duckduckgo.com/html/";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122 Safari/537.36";
/**
 * The full set a browser sends. DuckDuckGo (and most engines) answer a request
 * carrying only a user-agent with a 202 bot-check page and no results, so these
 * are not cosmetic: the accept and accept-language headers are the difference
 * between results and an empty page.
 */
const BROWSER_HEADERS = {
  "user-agent": USER_AGENT,
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
};

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/** DuckDuckGo wraps every hit in a redirect; the real target is in `uddg`. */
function realUrl(href: string): string {
  const match = /[?&]uddg=([^&]+)/.exec(href);
  if (!match?.[1]) return href.startsWith("//") ? `https:${href}` : href;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return href;
  }
}

/** Which provider to prefer. SearXNG is keyless; Brave needs a key. */
export type SearchConfig = {
  searxngUrl?: string;
  braveApiKey?: string;
  /** Enabled provider ids, in priority order. Empty means the keyless default. */
  providers?: string[];
  /** Tried first whatever the order, when set. */
  preferred?: string;
};

/** Everything the settings menu offers, in the order it is tried by default. */
export const SEARCH_PROVIDERS: Array<{ id: string; label: string; needs: "none" | "url" | "key" }> = [
  { id: "google", label: "Google (news RSS search)", needs: "none" },
  { id: "searxng", label: "SearXNG instance", needs: "url" },
  { id: "brave", label: "Brave Search API", needs: "key" },
  { id: "bing", label: "Bing (RSS)", needs: "none" },
  { id: "ddg", label: "DuckDuckGo", needs: "none" },
  { id: "mojeek", label: "Mojeek", needs: "none" },
];

const DEFAULT_PROVIDERS = ["ddg", "bing", "google", "mojeek"];

let activeConfig: SearchConfig = {};

/** How long a failed engine is skipped before it is tried again. */
const COOLDOWN_MS = 5 * 60_000;
const cooldown = new Map<string, number>();

/** Set once at startup and whenever the search settings change. */
export function configureSearch(config: SearchConfig): void {
  activeConfig = config;
}

async function searxng(query: string, limit: number, base: string): Promise<SearchHit[]> {
  const url = `${base.replace(/\/+$/, "")}/search?q=${encodeURIComponent(query)}&format=json`;
  const response = await fetch(url, {
    headers: BROWSER_HEADERS,
    signal: AbortSignal.timeout(15_000),
  });
  // A 403 here means the instance has not enabled the json format.
  if (!response.ok) return [];
  const body = (await response.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  return (body.results ?? [])
    .slice(0, limit)
    .map((hit) => ({
      title: hit.title ?? "",
      url: hit.url ?? "",
      snippet: (hit.content ?? "").slice(0, 400),
    }))
    .filter((hit) => hit.title && hit.url);
}

async function braveSearch(query: string, limit: number, key: string): Promise<SearchHit[]> {
  const response = await fetch(
    `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${limit}`,
    {
      headers: {
        accept: "application/json",
        "x-subscription-token": key,
        "user-agent": USER_AGENT,
      },
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok) return [];
  const body = (await response.json()) as {
    web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
  };
  return (body.web?.results ?? [])
    .slice(0, limit)
    .map((hit) => ({
      title: stripTags(hit.title ?? ""),
      url: hit.url ?? "",
      snippet: stripTags(hit.description ?? "").slice(0, 400),
    }))
    .filter((hit) => hit.title && hit.url);
}

/**
 * Google, without an API key. The web results page serves this machine a consent
 * wall, but news.google.com's RSS search does not, and it answers technical
 * queries as well as news ones. Links are Google redirects that resolve when
 * fetched, so read_webpage works on them.
 */
/**
 * Google News wraps each result in a base64 protobuf that contains the real
 * article address. Decoding it gives the model a citable URL instead of an
 * opaque redirect. Falls back to the redirect when the shape changes.
 */
function decodeGoogleNewsUrl(link: string): string {
  const match = /\/articles\/([A-Za-z0-9_-]+)/.exec(link);
  if (!match?.[1]) return link;
  try {
    const padded = match[1].replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Buffer.from(padded, "base64");
    const text = bytes.toString("utf8");
    const found = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/.exec(text);
    if (found?.[0] && found[0].length > 12) return found[0];
  } catch {
    // Keep the redirect when decoding fails.
  }
  return link;
}

async function googleNewsRss(query: string, limit: number): Promise<SearchHit[]> {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
  const response = await fetch(url, {
    headers: BROWSER_HEADERS,
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) return [];
  const xml = await response.text();
  const hits: SearchHit[] = [];
  for (const match of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const block = (match[1] ?? "").replace(/<!\[CDATA\[|\]\]>/g, "");
    const title = stripTags(/<title>([\s\S]*?)<\/title>/.exec(block)?.[1] ?? "");
    const raw = decodeEntities(/<link>([\s\S]*?)<\/link>/.exec(block)?.[1] ?? "").trim();
    const date = stripTags(/<pubDate>([\s\S]*?)<\/pubDate>/.exec(block)?.[1] ?? "");
    if (title && raw.startsWith("http")) {
      hits.push({ title, url: decodeGoogleNewsUrl(raw), snippet: date });
    }
    if (hits.length >= limit) break;
  }
  return hits;
}

async function bingRss(query: string, limit: number): Promise<SearchHit[]> {
  const response = await fetch(`https://www.bing.com/search?q=${encodeURIComponent(query)}&format=rss`, {
    headers: BROWSER_HEADERS,
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) return [];
  const xml = await response.text();
  const hits: SearchHit[] = [];
  for (const match of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const block = (match[1] ?? "").replace(/<!\[CDATA\[|\]\]>/g, "");
    const title = stripTags(/<title>([\s\S]*?)<\/title>/.exec(block)?.[1] ?? "");
    const url = decodeEntities(/<link>([\s\S]*?)<\/link>/.exec(block)?.[1] ?? "").trim();
    const snippet = stripTags(/<description>([\s\S]*?)<\/description>/.exec(block)?.[1] ?? "");
    if (title && url.startsWith("http")) hits.push({ title, url, snippet: snippet.slice(0, 400) });
    if (hits.length >= limit) break;
  }
  return hits;
}

async function ddgHtml(query: string, limit: number): Promise<SearchHit[]> {
  const response = await fetch(`${ENDPOINT}?q=${encodeURIComponent(query)}`, {
    headers: BROWSER_HEADERS,
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) return [];
  const html = await response.text();
  // DDG answers a suspected bot with HTTP 202 and a challenge page, no results.
  if (response.status !== 200 || !html.includes("result__a")) return [];

  // Each hit is one block; the title link and the snippet are read together so
  // they cannot drift out of step the way two separate regex walks do.
  const hits: SearchHit[] = [];
  for (const block of html.matchAll(/<div[^>]+class="result[^"]*results_links[^"]*">([\s\S]*?)<\/div>\s*<\/div>/g)) {
    const body = block[1] ?? "";
    const link = /<a[^>]+class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(body);
    if (!link) continue;
    const url = realUrl(decodeEntities(link[1] ?? ""));
    const title = stripTags(link[2] ?? "");
    const snippet = stripTags(
      /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/.exec(body)?.[1] ?? "",
    );
    if (url && title) hits.push({ title, url, snippet: snippet.slice(0, 400) });
    if (hits.length >= limit) break;
  }
  if (hits.length > 0) return hits;

  // The block shape changes now and then; the flat links still work without it.
  const links = /<a[^>]+class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  let link = links.exec(html);
  while (link && hits.length < limit) {
    const url = realUrl(decodeEntities(link[1] ?? ""));
    const title = stripTags(link[2] ?? "");
    if (url && title) hits.push({ title, url, snippet: "" });
    link = links.exec(html);
  }
  return hits;
}

async function mojeekHtml(query: string, limit: number): Promise<SearchHit[]> {
  const response = await fetch(`https://www.mojeek.com/search?q=${encodeURIComponent(query)}`, {
    headers: BROWSER_HEADERS,
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) return [];
  const html = await response.text();
  // Mojeek serves a captcha page (HTTP 200) to unattended clients; its nav links
  // would otherwise be parsed as results.
  if (/<title>\s*Captcha/i.test(html) || html.includes("captcha")) return [];
  const hits: SearchHit[] = [];
  for (const match of html.matchAll(/<a[^>]+href="(https?:\/\/[^"]+)"[^>]*>([\s\S]{4,200}?)<\/a>/g)) {
    const url = decodeEntities(match[1] ?? "");
    const title = stripTags(match[2] ?? "");
    if (!url || !title || url.includes("mojeek.com")) continue;
    if (hits.some((hit) => hit.url === url)) continue;
    hits.push({ title, url, snippet: "" });
    if (hits.length >= limit) break;
  }
  return hits;
}

/**
 * Turn a whole message into a search query. A full sentence like "Find the
 * current documented default keep_alive value for Ollama" gets worse results
 * than "ollama keep_alive default", so filler words are dropped and the size
 * capped. Nothing is invented: only words the user wrote survive.
 */
export function cleanQuery(text: string): string {
  const stripped = text
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[`*_#>]/g, " ")
    .replace(/[?!.]+$/g, " ");
  const words = stripped
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/^[^\w]+|[^\w]+$/g, ""))
    .filter(Boolean);
  const filler = new Set([
    "a", "an", "the", "and", "or", "of", "for", "to", "in", "on", "at", "is", "are",
    "was", "were", "be", "do", "does", "did", "can", "could", "should", "would",
    "please", "find", "search", "look", "tell", "me", "what", "which", "who",
    "how", "why", "when", "where", "i", "you", "my", "your", "it", "its", "that",
    "this", "with", "about", "current", "currently", "documented", "documentation",
    "value", "values",
  ]);
  const kept = words.filter((word) => !filler.has(word));
  const core = (kept.length > 0 ? kept : words).slice(0, 8);
  return core.join(" ");
}

/**
 * Words that make a follow-up depend on the previous turn: "what about 5.0"
 * means nothing to a search engine without the topic it refers back to.
 */
const FOLLOW_UP = /^(what|how) about\b|\b(it|that|this|those|these|they|them|its|their)\b|\b(also|and|but)\b|^(and|so|then)\b/i;

/** Topics named in earlier turns, newest first, as short clean phrases. */
export function recentTopics(history: string[], limit = 3): string[] {
  const topics: string[] = [];
  for (let index = history.length - 1; index >= 0 && topics.length < limit; index -= 1) {
    const line = history[index] ?? "";
    // Skip lines that are themselves follow-ups ("what about it?"): no topic.
    // Assistant prose is often a follow-up too, so a topic-less line is no loss:
    // the caller keeps looking at earlier user lines.
    if (!line.trim() || FOLLOW_UP.test(line.trim())) continue;
    const cleaned = cleanQuery(line);
    if (cleaned) topics.push(cleaned);
  }
  return topics;
}

/**
 * The query actually sent to the engine. A draft that refers back ("what about
 * the 5.0 one") is prepended with the topic of the previous turn, because a
 * search engine has no memory. Other drafts are cleaned as before.
 *
 * The rewrite only borrows words the user already wrote; nothing is invented.
 */
export function resolveQuery(draft: string, history: string[] = []): string {
  const cleaned = cleanQuery(draft);
  if (!cleaned) return "";
  if (history.length === 0 || !FOLLOW_UP.test(draft.trim())) return cleaned;
  // Keep the user's own words first, then the topic they refer back to.
  const topic = recentTopics(history, 1)[0];
  if (!topic) return cleaned;
  // Drop the topic's duplicated words so "5.0" does not appear twice.
  const words = new Set(cleaned.split(" "));
  const extra = topic.split(" ").filter((word) => !words.has(word));
  return extra.length > 0 ? `${cleaned} ${extra.join(" ")}` : cleaned;
}

/**
 * Providers in order of reliability. SearXNG and Brave are used when configured;
 * the scrapes are a bootstrap that needs no key but can be blocked, which is why
 * they no longer lead.
 */
export async function webSearch(query: string, limit = 5): Promise<SearchHit[]> {
  // Engines rank keyword queries better than whole sentences, and a message
  // like "find the current default keep_alive for Ollama" is mostly filler.
  const trimmed = cleanQuery(query) || query.trim();
  if (!trimmed) return [];
  const enabled = activeConfig.providers?.length
    ? activeConfig.providers
    : DEFAULT_PROVIDERS;
  // A configured SearXNG instance is a general web index, which answers technical
  // questions far better than Google's news feed, so it is tried first whenever it
  // exists. Google News stays in the chain for actual news.
  const ordered =
    activeConfig.searxngUrl && !enabled.includes("searxng")
      ? ["searxng", ...enabled]
      : enabled;
  const preferred = activeConfig.preferred;
  const finalOrder =
    preferred && ordered.includes(preferred)
      ? [preferred, ...ordered.filter((id) => id !== preferred)]
      : ordered;
  const chain: Record<string, () => Promise<SearchHit[]>> = {
    // Scrapes are all flaky in the same way: an engine that is rate-limiting
    // answers with a bot check, not an error. Bing's RSS stays a general index;
    // Google is reduced to its news feed here (the web page serves a consent
    // wall), and a news feed cannot answer technical questions.
    google: async () => {
      const web = await googleBrowserSearch(trimmed, limit);
      return web.length > 0 ? web : googleNewsRss(trimmed, limit);
    },
    searxng: () => searxng(trimmed, limit, activeConfig.searxngUrl ?? ""),
    brave: () => braveSearch(trimmed, limit, activeConfig.braveApiKey ?? ""),
    bing: () => bingRss(trimmed, limit),
    ddg: async () => {
      const web = await duckduckgoBrowserSearch(trimmed, limit);
      return web.length > 0 ? web : ddgHtml(trimmed, limit);
    },
    mojeek: () => mojeekHtml(trimmed, limit),
  };
  const now = Date.now();
  for (const id of finalOrder) {
    // A provider that needs a URL or a key is skipped until it has one.
    if (id === "searxng" && !activeConfig.searxngUrl) continue;
    if (id === "brave" && !activeConfig.braveApiKey) continue;
    const run = chain[id];
    if (!run) continue;
    // An engine that was blocked or failed a moment ago is skipped rather than
    // waited on again; otherwise one dead engine stalls every search with two
    // browser windows and 15-second timeouts before the working one is reached.
    if ((cooldown.get(id) ?? 0) > now) continue;
    try {
      const hits = await run();
      if (hits.length > 0) return hits;
      cooldown.set(id, now + COOLDOWN_MS);
    } catch {
      // Try the next provider rather than failing the whole search.
      cooldown.set(id, now + COOLDOWN_MS);
    }
  }
  return [];
}

export interface SearchProbe {
  id: string;
  ok: boolean;
  ms: number;
  results: number;
  detail: string;
}

/**
 * Runs one query through every enabled provider separately and reports each
 * one's outcome, so a broken engine can be told apart from a broken chain
 * without opening the app log.
 */
export async function probeSearch(
  query = "letta ai agent",
  ids?: string[],
): Promise<SearchProbe[]> {
  const trimmed = cleanQuery(query) || query;
  const enabled = ids?.length ? ids : (activeConfig.providers?.length ? activeConfig.providers : DEFAULT_PROVIDERS);
  const limit = 3;
  const runs: Record<string, () => Promise<SearchHit[]>> = {
    google: async () => {
      const web = await googleBrowserSearch(trimmed, limit);
      return web.length > 0 ? web : googleNewsRss(trimmed, limit);
    },
    searxng: () => searxng(trimmed, limit, activeConfig.searxngUrl ?? ""),
    brave: () => braveSearch(trimmed, limit, activeConfig.braveApiKey ?? ""),
    bing: () => bingRss(trimmed, limit),
    ddg: async () => {
      const web = await duckduckgoBrowserSearch(trimmed, limit);
      return web.length > 0 ? web : ddgHtml(trimmed, limit);
    },
    mojeek: () => mojeekHtml(trimmed, limit),
  };
  const probes: SearchProbe[] = [];
  for (const id of enabled) {
    const run = runs[id];
    if (!run) continue;
    if (id === "searxng" && !activeConfig.searxngUrl) {
      probes.push({ id, ok: false, ms: 0, results: 0, detail: "no SearXNG URL set" });
      continue;
    }
    if (id === "brave" && !activeConfig.braveApiKey) {
      probes.push({ id, ok: false, ms: 0, results: 0, detail: "no Brave API key set" });
      continue;
    }
    const started = Date.now();
    try {
      const hits = await run();
      probes.push({
        id,
        ok: hits.length > 0,
        ms: Date.now() - started,
        results: hits.length,
        detail: hits.length > 0 ? "answered" : "no results",
      });
    } catch (error) {
      probes.push({
        id,
        ok: false,
        ms: Date.now() - started,
        results: 0,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return probes;
}

export interface SearxngProbe {
  /** Base URL that answered with JSON, or null when nothing did. */
  url: string | null;
  /** Every URL that was tried and what happened, for showing why it failed. */
  tried: Array<{ url: string; ok: boolean; detail: string }>;
}

/** True when a SearXNG instance answers a JSON search at this base URL. */
async function searxngAnswers(base: string): Promise<{ ok: boolean; detail: string }> {
  try {
    const response = await fetch(
      `${base.replace(/\/+$/, "")}/search?q=test&format=json`,
      { headers: BROWSER_HEADERS, signal: AbortSignal.timeout(4_000) },
    );
    if (response.status === 403) {
      return { ok: false, detail: "403: json is not enabled in search.formats" };
    }
    if (!response.ok) return { ok: false, detail: `HTTP ${response.status}` };
    const body = (await response.json()) as { results?: unknown[] };
    return { ok: Array.isArray(body.results), detail: "answered json" };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Finds a running SearXNG instance and returns a URL that actually answers.
 * Checks the configured URL first, then the ports Docker typically maps to,
 * then any published port of a container whose image is searxng.
 */
export async function findSearxng(configured?: string): Promise<SearxngProbe> {
  const candidates = new Set<string>();
  const add = (url: string) => {
    const trimmed = url.trim().replace(/\/+$/, "");
    if (trimmed) candidates.add(trimmed);
  };
  if (configured) add(configured);
  for (const port of [8080, 8081, 8888, 4000, 8082, 32768]) add(`http://127.0.0.1:${port}`);

  // Read `docker ps` for searxng containers and take their published host ports.
  const ports = await new Promise<string[]>((resolve) => {
    execFile(
      "docker",
      ["ps", "--format", "{{.Image}}\t{{.Ports}}"],
      { timeout: 5_000, windowsHide: true },
      (error, stdout) => {
        if (error) return resolve([]);
        const found: string[] = [];
        for (const line of String(stdout).split(/\r?\n/)) {
          if (!/searxng/i.test(line)) continue;
          for (const match of line.matchAll(/(?:[\d.]+|\[::\]):(\d+)->8080\/tcp/g)) {
            found.push(match[1]);
          }
        }
        resolve(found);
      },
    );
  });
  for (const port of ports) add(`http://127.0.0.1:${port}`);

  const tried: SearxngProbe["tried"] = [];
  for (const url of candidates) {
    const result = await searxngAnswers(url);
    tried.push({ url, ...result });
    if (result.ok) return { url, tried };
  }
  return { url: null, tried };
}

/** Plain text of a page, capped, for putting in front of the model. */
export async function fetchPageText(url: string, maxChars = 4_000): Promise<string> {
  if (!/^https?:\/\//i.test(url)) return "";
  try {
    const response = await fetch(url, {
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return "";
    const html = await response.text();
    const withoutNoise = html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<nav[\s\S]*?<\/nav>/gi, " ");
    return stripTags(withoutNoise).slice(0, maxChars);
  } catch {
    return "";
  }
}

/** One block of text a model can read: numbered results, then page bodies. */
export async function searchBrief(query: string, read = 1, history: string[] = []): Promise<string> {
  const resolved = resolveQuery(query, history) || query;
  const hits = await webSearch(resolved, 5);
  if (hits.length === 0) return "";
  const lines = hits.map(
    (hit, index) => `${index + 1}. ${hit.title}\n   ${hit.url}\n   ${hit.snippet}`,
  );
  const pages: string[] = [];
  for (const hit of hits.slice(0, read)) {
    const text = await fetchPageText(hit.url, 2_500);
    if (text) pages.push(`Source: ${hit.url}\n${text}`);
  }
  return [
    "WEB RESULTS (retrieved just now by the app, not by you):",
    ...lines,
    ...(pages.length > 0 ? ["", "PAGE TEXT:", ...pages] : []),
  ].join("\n");
}

/**
 * Research rather than one lookup: several queries, deduplicated sources, and the
 * body text of the best few. The model still only synthesises; every part of the
 * gathering happens here so nothing depends on it choosing well.
 */
export async function researchBrief(question: string, history: string[] = []): Promise<string> {
  const resolved = resolveQuery(question, history) || question;
  const trimmed = resolved.trim().replace(/[?.]+$/, "");
  const queries = [
    trimmed,
    `${trimmed} 2026`,
    `${trimmed} official documentation`,
  ];

  const seen = new Map<string, SearchHit>();
  for (const query of queries) {
    const hits = await webSearch(query, 5);
    for (const hit of hits) {
      if (!seen.has(hit.url)) seen.set(hit.url, hit);
    }
  }
  const hits = [...seen.values()].slice(0, 8);
  if (hits.length === 0) return "";

  const pages: string[] = [];
  for (const hit of hits.slice(0, 3)) {
    const text = await fetchPageText(hit.url, 2_000);
    if (text) pages.push(`Source: ${hit.url}\n${text}`);
  }

  return [
    `RESEARCH PACKET for: ${question}`,
    `Gathered by the app from ${queries.length} queries, ${hits.length} unique sources.`,
    "",
    ...hits.map(
      (hit, index) => `${index + 1}. ${hit.title}\n   ${hit.url}\n   ${hit.snippet}`,
    ),
    ...(pages.length > 0 ? ["", "PAGE TEXT:", ...pages] : []),
  ].join("\n");
}
