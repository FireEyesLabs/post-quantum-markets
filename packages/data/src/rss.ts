/**
 * Headline-only RSS (D-09): titles, links and dates from Decrypt and Cointelegraph. Article text
 * is never stored. A small tolerant parser, since Workers have no DOM.
 */

import type { Headline } from "@pqm/strategy";

export interface FeedSource {
  readonly name: string;
  readonly url: string;
}

export const DEFAULT_FEEDS: readonly FeedSource[] = [
  { name: "Decrypt", url: "https://decrypt.co/feed" },
  { name: "Cointelegraph", url: "https://cointelegraph.com/rss" },
];

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(text: string): string {
  // Two passes: feeds sometimes double-encode (`&amp;#039;`).
  let out = text;
  for (let i = 0; i < 2; i++) {
    out = out.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
      if (code.startsWith("#x") || code.startsWith("#X")) {
        return String.fromCodePoint(Number.parseInt(code.slice(2), 16));
      }
      if (code.startsWith("#")) return String.fromCodePoint(Number.parseInt(code.slice(1), 10));
      return ENTITIES[code.toLowerCase()] ?? match;
    });
  }
  return out;
}

function field(item: string, tag: string): string | null {
  const match = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i").exec(item);
  const body = match?.[1];
  if (body === undefined) return null;
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(body);
  return decodeEntities((cdata?.[1] ?? body).trim());
}

/** Parses an RSS 2.0 document into headlines, skipping items without a title or a valid date. */
export function parseRss(xml: string, source: string, limit = 50): Headline[] {
  const out: Headline[] = [];
  for (const match of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)) {
    const item = match[1] ?? "";
    const title = field(item, "title");
    const date = field(item, "pubDate");
    const published = date === null ? Number.NaN : Date.parse(date) / 1_000;
    if (title === null || title === "" || !Number.isFinite(published)) continue;
    out.push({ title, published, source, link: field(item, "link") ?? "" });
    if (out.length >= limit) break;
  }
  return out;
}

export interface HeadlineResult {
  readonly headlines: Headline[];
  /** Sources that failed, with the reason; the others are still used. */
  readonly failures: readonly { readonly source: string; readonly error: string }[];
}

/** Fetches every feed; a failing feed is reported, not thrown. Keeps headlines from the last `maxAgeHours`. */
export async function fetchHeadlines(
  fetcher: typeof fetch,
  now: number,
  feeds: readonly FeedSource[] = DEFAULT_FEEDS,
  maxAgeHours = 24,
): Promise<HeadlineResult> {
  const results = await Promise.allSettled(
    feeds.map(async (feed) => {
      const response = await fetcher(feed.url, {
        headers: { accept: "application/rss+xml, application/xml", "user-agent": "pqm-agent/0.1" },
      });
      if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
      return parseRss(await response.text(), feed.name);
    }),
  );
  const headlines: Headline[] = [];
  const failures: { source: string; error: string }[] = [];
  results.forEach((result, i) => {
    const source = feeds[i]?.name ?? "unknown";
    if (result.status === "fulfilled") {
      headlines.push(...result.value.filter((h) => now - h.published <= maxAgeHours * 3_600));
    } else {
      failures.push({ source, error: String(result.reason) });
    }
  });
  headlines.sort((a, b) => b.published - a.published);
  return { headlines, failures };
}
