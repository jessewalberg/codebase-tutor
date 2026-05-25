/**
 * Live web fetch for industry research (R2 / U5).
 *
 * Given an inferred domain, gathers a small set of public pages (Wikipedia first,
 * then DuckDuckGo HTML search) so `researchIndustry` can summarize problem-space
 * context. All returned text is treated as untrusted web input downstream.
 *
 * SECURITY:
 *   - Only HTTPS URLs are fetched; private/loopback/link-local targets are rejected (SSRF).
 *   - Response bodies are size-capped and truncated before handoff.
 *   - The injectable `fetchImpl` seam keeps tests offline.
 */

import type { DomainDescriptor } from "./domain.js";
import type { FetchFn, WebPage } from "./research.js";

export interface IndustryWebFetchOptions {
  /** Max pages returned across all sources. Default 4. */
  maxPages?: number;
  /** Max characters kept per page. Default 8000. */
  maxCharsPerPage?: number;
  /** Per-request timeout (ms). Default 20_000. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const DEFAULT_MAX_PAGES = 4;
const DEFAULT_MAX_CHARS = 8_000;
const DEFAULT_TIMEOUT_MS = 20_000;
const USER_AGENT = "codebase-tutor/0.0 (industry research; contact: local CLI user)";

/** Build a search query from the inferred domain descriptor. */
export function buildIndustrySearchQuery(domain: DomainDescriptor): string {
  const base = domain.domain.trim();
  const signalHint = domain.signals
    .map((s) => s.replace(/^@[^/]+\//, "").replace(/[-_]/g, " "))
    .slice(0, 2)
    .join(" ")
    .trim();
  if (signalHint.length === 0) return base;
  return `${base} ${signalHint}`.trim();
}

/** True when `url` is https and not a private/loopback target (SSRF guard). */
export function isPublicHttpsUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;

  const host = parsed.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) return false;
  if (host === "::1" || host === "[::1]") return false;

  // IPv4 literals and common private ranges.
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4 !== null) {
    const octets = v4.slice(1).map((x) => Number(x));
    if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    const [a, b] = octets;
    if (a === undefined || b === undefined) return false;
    if (a === 10) return false;
    if (a === 127) return false;
    if (a === 0) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
  }

  return true;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n[truncated]`;
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeDdgRedirect(href: string): string | undefined {
  try {
    const absolute = href.startsWith("//") ? `https:${href}` : href;
    const u = new URL(absolute);
    if (u.hostname.endsWith("duckduckgo.com") && u.searchParams.has("uddg")) {
      return u.searchParams.get("uddg") ?? undefined;
    }
    return absolute;
  } catch {
    return undefined;
  }
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        Accept: "text/html,application/xhtml+xml,text/plain,application/json",
        "User-Agent": USER_AGENT,
      },
      redirect: "follow",
    });
  } finally {
    clearTimeout(timer);
  }
}

async function readResponseText(res: Response, maxChars: number): Promise<string> {
  const raw = await res.text();
  const contentType = res.headers.get("content-type") ?? "";
  const text =
    contentType.includes("html") || raw.trimStart().startsWith("<")
      ? stripHtml(raw)
      : raw.trim();
  return truncate(text, maxChars);
}

type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };

async function fetchJson(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs: number,
): Promise<JsonValue> {
  const res = await fetchWithTimeout(fetchImpl, url, timeoutMs);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return (await res.json()) as JsonValue;
}

async function fetchWikipediaPages(
  query: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  maxPages: number,
  maxChars: number,
): Promise<WebPage[]> {
  const searchUrl =
    "https://en.wikipedia.org/w/api.php?" +
    new URLSearchParams({
      action: "opensearch",
      search: query,
      limit: String(Math.min(maxPages, 3)),
      namespace: "0",
      format: "json",
    }).toString();

  const searchJson = await fetchJson(fetchImpl, searchUrl, timeoutMs);
  if (!Array.isArray(searchJson) || searchJson.length < 4) return [];

  const titles = searchJson[1];
  const urls = searchJson[3];
  if (!Array.isArray(titles) || !Array.isArray(urls)) return [];

  const pages: WebPage[] = [];
  for (let i = 0; i < titles.length && pages.length < maxPages; i += 1) {
    const title = titles[i];
    const pageUrl = urls[i];
    if (typeof title !== "string" || typeof pageUrl !== "string") continue;
    if (!isPublicHttpsUrl(pageUrl)) continue;

    const extractUrl =
      "https://en.wikipedia.org/w/api.php?" +
      new URLSearchParams({
        action: "query",
        prop: "extracts",
        explaintext: "1",
        exintro: "1",
        titles: title,
        format: "json",
      }).toString();

    const extractJson = await fetchJson(fetchImpl, extractUrl, timeoutMs);
    const pagesObj = (extractJson as { query?: { pages?: Record<string, { extract?: string }> } })
      .query?.pages;
    const extract =
      pagesObj !== undefined
        ? Object.values(pagesObj)
            .map((p) => p.extract ?? "")
            .join("\n\n")
            .trim()
        : "";
    if (extract.length === 0) continue;

    pages.push({
      url: pageUrl,
      text: truncate(extract, maxChars),
    });
  }
  return pages;
}

function extractDdgResultUrls(html: string, limit: number): string[] {
  const urls: string[] = [];
  const re = /class="result__a"[^>]*href="([^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null && urls.length < limit) {
    const decoded = decodeDdgRedirect(match[1]!);
    if (decoded === undefined || !isPublicHttpsUrl(decoded)) continue;
    if (!urls.includes(decoded)) urls.push(decoded);
  }
  return urls;
}

async function fetchDuckDuckGoPages(
  query: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  maxPages: number,
  maxChars: number,
): Promise<WebPage[]> {
  const searchUrl = `https://html.duckduckgo.com/html/?${new URLSearchParams({ q: query }).toString()}`;
  const res = await fetchWithTimeout(fetchImpl, searchUrl, timeoutMs);
  if (!res.ok) throw new Error(`DuckDuckGo search HTTP ${res.status}`);
  const html = await res.text();
  const resultUrls = extractDdgResultUrls(html, maxPages);

  const pages: WebPage[] = [];
  for (const url of resultUrls) {
    if (pages.length >= maxPages) break;
    try {
      const pageRes = await fetchWithTimeout(fetchImpl, url, timeoutMs);
      if (!pageRes.ok) continue;
      const text = await readResponseText(pageRes, maxChars);
      if (text.length < 200) continue;
      pages.push({ url, text });
    } catch {
      // Skip individual page failures; search may still yield other hits.
    }
  }
  return pages;
}

function dedupePages(pages: WebPage[]): WebPage[] {
  const seen = new Set<string>();
  const out: WebPage[] = [];
  for (const p of pages) {
    if (seen.has(p.url)) continue;
    seen.add(p.url);
    out.push(p);
  }
  return out;
}

/** Production {@link FetchFn}: Wikipedia overview + DuckDuckGo supplemental pages. */
export function createIndustryWebFetch(opts: IndustryWebFetchOptions = {}): FetchFn {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const maxPages = opts.maxPages ?? DEFAULT_MAX_PAGES;
  const maxChars = opts.maxCharsPerPage ?? DEFAULT_MAX_CHARS;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return async (domain) => {
    const query = buildIndustrySearchQuery(domain);
    const wiki = await fetchWikipediaPages(
      query,
      fetchImpl,
      timeoutMs,
      maxPages,
      maxChars,
    );

    let combined = [...wiki];
    if (combined.length < maxPages) {
      try {
        const ddg = await fetchDuckDuckGoPages(
          query,
          fetchImpl,
          timeoutMs,
          maxPages - combined.length,
          maxChars,
        );
        combined = dedupePages([...combined, ...ddg]);
      } catch {
        // DDG is best-effort; Wikipedia alone is still useful.
      }
    }

    return combined.slice(0, maxPages);
  };
}

/** Whether web research is enabled (CLI/env). */
export function isWebResearchEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.TUTOR_WEB_RESEARCH?.trim().toLowerCase();
  if (raw === "0" || raw === "false" || raw === "off" || raw === "no") return false;
  return true;
}
