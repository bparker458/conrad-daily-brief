/**
 * Feed parsing for the media section (server only, no dependencies).
 *
 * Two shapes are supported, both well-known and stable:
 *  - podcast RSS 2.0 (<item>, with itunes: tags), e.g. a show's public feed
 *  - YouTube channel Atom feeds
 *    (https://www.youtube.com/feeds/videos.xml?channel_id=UC...)
 *
 * Pure functions so scripts/media-parse-test.mjs can run them on fixtures.
 * Imports are relative on purpose: the scheduled Netlify function bundles
 * this file directly and does not know the "@/" alias.
 */

export interface FeedEntry {
  guid: string;
  title: string;
  url: string | null;
  publishedAt: string; // ISO
  description: string; // plain text
  durationSecs: number | null;
  isShort: boolean;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "-",
  mdash: "-",
  hellip: "...",
  rsquo: "'",
  lsquo: "'",
  rdquo: '"',
  ldquo: '"',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[code.toLowerCase()] ?? m;
  });
}

function unwrapCdata(s: string): string {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
}

/** HTML show notes to plain text: keep paragraph and list breaks, drop tags. */
export function htmlToText(html: string): string {
  let s = unwrapCdata(html);
  // Show notes are often entity-escaped HTML; decode once before stripping.
  if (/&lt;\/?[a-z]/i.test(s)) s = decodeEntities(s);
  s = s
    .replace(/<\s*(script|style)[\s\S]*?<\/\s*\1\s*>/gi, "")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\s*\/\s*(p|div|li|h[1-6])\s*>/gi, "\n")
    .replace(/<\s*li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "");
  s = decodeEntities(s);
  return s
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function tag(block: string, name: string): string | null {
  const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, "i");
  const m = block.match(re);
  return m ? m[1] : null;
}

function attr(block: string, name: string, attribute: string, where?: RegExp): string | null {
  const re = new RegExp(`<${name}\\b([^>]*)\\/?>`, "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(block))) {
    const attrs = m[1];
    if (where && !where.test(attrs)) continue;
    const a = attrs.match(new RegExp(`\\b${attribute}\\s*=\\s*"([^"]*)"`, "i"))
      || attrs.match(new RegExp(`\\b${attribute}\\s*=\\s*'([^']*)'`, "i"));
    if (a) return decodeEntities(a[1]);
  }
  return null;
}

function text(block: string, name: string): string {
  const raw = tag(block, name);
  return raw === null ? "" : decodeEntities(unwrapCdata(raw)).trim();
}

/** "1:02:03", "62:03", or "3723" to seconds. */
export function parseDuration(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  const parts = s.split(":").map((p) => parseInt(p, 10));
  if (parts.some((p) => !Number.isFinite(p))) return null;
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

function toIso(raw: string): string | null {
  const t = Date.parse(raw.trim());
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function safeUrl(u: string | null): string | null {
  if (!u) return null;
  const s = u.trim();
  return /^https?:\/\//i.test(s) ? s : null;
}

function parseRssItem(block: string): FeedEntry | null {
  const title = text(block, "title");
  const publishedAt = toIso(text(block, "pubDate"));
  if (!title || !publishedAt) return null;
  const enclosure = attr(block, "enclosure", "url");
  const link = safeUrl(text(block, "link")) ?? safeUrl(enclosure);
  const guid = text(block, "guid") || link || `${title}|${publishedAt}`;
  const notes =
    tag(block, "content:encoded") ?? tag(block, "description") ?? tag(block, "itunes:summary") ?? "";
  return {
    guid,
    title,
    url: link,
    publishedAt,
    description: htmlToText(notes),
    durationSecs: parseDuration(text(block, "itunes:duration")),
    isShort: false,
  };
}

function parseAtomEntry(block: string): FeedEntry | null {
  const title = text(block, "title");
  const publishedAt = toIso(text(block, "published") || text(block, "updated"));
  if (!title || !publishedAt) return null;
  const videoId = text(block, "yt:videoId");
  const url = safeUrl(attr(block, "link", "href", /rel\s*=\s*["']alternate["']/i) ?? attr(block, "link", "href"));
  const guid = videoId || text(block, "id") || url || `${title}|${publishedAt}`;
  return {
    guid,
    title,
    url,
    publishedAt,
    description: htmlToText(tag(block, "media:description") ?? tag(block, "summary") ?? tag(block, "content") ?? ""),
    durationSecs: null,
    isShort: !!url && /\/shorts\//i.test(url),
  };
}

/** Parse a podcast RSS or YouTube Atom document into entries, newest first. */
export function parseFeed(xml: string): FeedEntry[] {
  const out: FeedEntry[] = [];
  const isAtom = /<feed[\s>]/i.test(xml) && !/<rss[\s>]/i.test(xml);
  const re = isAtom ? /<entry[\s>][\s\S]*?<\/entry>/gi : /<item[\s>][\s\S]*?<\/item>/gi;
  for (const m of xml.match(re) ?? []) {
    const e = isAtom ? parseAtomEntry(m) : parseRssItem(m);
    if (e) out.push(e);
  }
  return out.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

/** Entries to keep for one source: inside the lookback window, Shorts only if asked. */
export function selectEntries(
  source: { includeShorts: boolean; lookbackDays: number },
  entries: FeedEntry[],
  now: Date
): FeedEntry[] {
  const since = now.getTime() - source.lookbackDays * 86_400_000;
  return entries.filter((e) => Date.parse(e.publishedAt) >= since && (source.includeShorts || !e.isShort));
}

/** Stable row id for an entry: one row per source and guid, forever. */
export function itemId(sourceId: string, guid: string): string {
  return `${sourceId}:${guid}`.slice(0, 500);
}
