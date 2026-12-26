/* Fallback web search by driving a local browser (DuckDuckGo/Google) when no API/search key is configured. */
import { BrowserWindow } from "electron";
import type { SearchHit } from "../types.js";

/**
 * Search through a real browser, not a bare HTTP request.
 *
 * DuckDuckGo answers a plain fetch from this machine with a 202 challenge page,
 * because the request does not look like a browser. Loading the same page in a
 * hidden window uses Chromium's own TLS fingerprint, headers and cookie jar, which
 * is what a person clicking the site would look like. Nothing is stored: the window
 * is destroyed as soon as the results are read.
 */
const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

type RawHit = { title: string; url: string; snippet: string };

async function withHiddenPage<T>(
  url: string,
  read: (win: BrowserWindow) => Promise<T>,
): Promise<T | null> {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: { javascript: true, images: false, offscreen: true },
  });
  try {
    await win.loadURL(url, { userAgent: DESKTOP_UA });
    return await read(win);
  } catch {
    return null;
  } finally {
    win.destroy();
  }
}

/** DuckDuckGo's HTML results, read out of the live DOM. */
export async function duckduckgoBrowserSearch(query: string, limit = 5): Promise<SearchHit[]> {
  const url = `https://duckduckgo.com/?q=${encodeURIComponent(query)}&kl=us-en&ia=web`;
  const script = `(() => {
    const rows = [...document.querySelectorAll('article[data-testid="result"]')];
    return rows.slice(0, ${limit}).map((row) => ({
      title: (row.querySelector('h2')?.textContent || '').trim(),
      url: row.querySelector('a[data-testid="result-title-a"]')?.href || '',
      snippet: (row.querySelector('[data-result="snippet"]')?.textContent || '').trim(),
    }));
  })()`;
  const hits = await withHiddenPage<RawHit[]>(url, (win) => win.webContents.executeJavaScript(script, true));
  if (!hits || hits.length === 0) return [];
  return hits
    .filter((hit) => hit.title && hit.url.startsWith("http"))
    .map((hit) => ({ title: hit.title, url: hit.url, snippet: hit.snippet.slice(0, 400) }));
}

/** Google's web results, same approach. Often consent-walled, hence the fallbacks. */
export async function googleBrowserSearch(query: string, limit = 5): Promise<SearchHit[]> {
  const url = `https://www.google.com/search?q=${encodeURIComponent(query)}&num=${limit}&hl=en`;
  const script = `(() => {
    const rows = [...document.querySelectorAll('div.g, div[data-hveid] a h3')];
    const out = [];
    for (const row of rows) {
      const link = row.querySelector ? row.querySelector('a') : null;
      const heading = row.querySelector ? row.querySelector('h3') : null;
      const title = (heading?.textContent || '').trim();
      const href = (link?.href || '').trim();
      if (title && href.startsWith('http')) out.push({ title, url: href, snippet: '' });
      if (out.length >= ${limit}) break;
    }
    return out;
  })()`;
  const hits = await withHiddenPage<RawHit[]>(url, (win) => win.webContents.executeJavaScript(script, true));
  if (!hits) return [];
  return hits
    .filter((hit) => hit.title && hit.url.startsWith("http"))
    .map((hit) => ({ title: hit.title, url: hit.url, snippet: hit.snippet.slice(0, 400) }));
}
