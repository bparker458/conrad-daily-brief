#!/usr/bin/env node
/**
 * Media feed parser verification. Runs lib/media-feed.ts (pure, no network)
 * against fixtures shaped like a podcast RSS feed and a YouTube channel Atom
 * feed. Same zero-dependency pattern as google-parse-test.mjs: compile the
 * one module with tsc into a temp dir and import it.
 *   node scripts/media-parse-test.mjs
 */
import { execSync } from "child_process";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import path from "path";

const tmp = mkdtempSync(path.join(tmpdir(), "cb-media-test-"));
execSync(
  `npx tsc lib/media-feed.ts --outDir ${tmp} --module commonjs --target es2020 --moduleResolution node --esModuleInterop --skipLibCheck`,
  { stdio: "inherit" }
);
const { parseFeed, htmlToText, parseDuration, selectEntries, itemId } = await import(path.join(tmp, "media-feed.js"));

let fails = 0;
const check = (label, ok) => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}`);
  if (!ok) fails++;
};

console.log("── Media feed parser verification (fixtures)");

const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel><title>Example Pod</title>
<item>
  <title><![CDATA[E201: Rates, chips &amp; the budget fight]]></title>
  <pubDate>Fri, 27 Nov 2026 22:15:00 GMT</pubDate>
  <guid isPermaLink="false">ep-201</guid>
  <link>https://example.com/ep/201</link>
  <enclosure url="https://cdn.example.com/201.mp3" type="audio/mpeg" length="1"/>
  <itunes:duration>1:22:05</itunes:duration>
  <content:encoded><![CDATA[<p>(0:00) Intro</p><ul><li>Fed outlook</li><li>Chip export rules</li></ul><p>Sponsor: <a href="https://x.test">Acme</a></p>]]></content:encoded>
</item>
<item>
  <title>E200: Older episode</title>
  <pubDate>Fri, 13 Nov 2026 22:15:00 GMT</pubDate>
  <guid>ep-200</guid>
  <description>&lt;p&gt;Escaped &lt;b&gt;HTML&lt;/b&gt; notes&lt;/p&gt;</description>
  <itunes:duration>3723</itunes:duration>
  <enclosure url="https://cdn.example.com/200.mp3" type="audio/mpeg"/>
</item>
<item><title>No date, dropped</title><guid>x</guid></item>
</channel></rss>`;

const items = parseFeed(rss);
check("RSS: two dated items kept, undated dropped", items.length === 2);
check("RSS: newest first", items[0].guid === "ep-201");
check("RSS: CDATA title with entity decoded", items[0].title === "E201: Rates, chips & the budget fight");
check("RSS: link preferred over enclosure", items[0].url === "https://example.com/ep/201");
check("RSS: enclosure used when no link", items[1].url === "https://cdn.example.com/200.mp3");
check("RSS: h:mm:ss duration", items[0].durationSecs === 4925);
check("RSS: seconds duration", items[1].durationSecs === 3723);
check("RSS: content:encoded to text with list", items[0].description.includes("- Fed outlook") && !items[0].description.includes("<"));
check("RSS: escaped HTML description to text", items[1].description === "Escaped HTML notes");
check("RSS: ISO date", items[0].publishedAt === "2026-11-27T22:15:00.000Z");

const atom = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
 <title>Example Channel</title>
 <entry>
  <id>yt:video:AAAAAAAAAAA</id>
  <yt:videoId>AAAAAAAAAAA</yt:videoId>
  <title>Full episode: markets and AI</title>
  <link rel="alternate" href="https://www.youtube.com/watch?v=AAAAAAAAAAA"/>
  <published>2026-11-29T15:00:00+00:00</published>
  <updated>2026-11-29T16:00:00+00:00</updated>
  <media:group><media:description>Hosts debate rates &amp; AI capex.</media:description></media:group>
 </entry>
 <entry>
  <id>yt:video:BBBBBBBBBBB</id>
  <yt:videoId>BBBBBBBBBBB</yt:videoId>
  <title>Clip #shorts</title>
  <link rel="alternate" href="https://www.youtube.com/shorts/BBBBBBBBBBB"/>
  <published>2026-11-30T15:00:00+00:00</published>
  <media:group><media:description></media:description></media:group>
 </entry>
</feed>`;

const vids = parseFeed(atom);
check("Atom: two entries", vids.length === 2);
check("Atom: video id as guid", vids[1].guid === "AAAAAAAAAAA");
check("Atom: alternate link", vids[1].url === "https://www.youtube.com/watch?v=AAAAAAAAAAA");
check("Atom: media:description decoded", vids[1].description === "Hosts debate rates & AI capex.");
check("Atom: Shorts flagged", vids[0].isShort === true && vids[1].isShort === false);

const now = new Date("2026-12-01T13:30:00Z");
const kept = selectEntries({ includeShorts: false, lookbackDays: 7 }, [...items, ...vids], now);
check("Select: 7-day window drops the Nov 13 episode", !kept.some((e) => e.guid === "ep-200"));
check("Select: Shorts skipped unless asked", !kept.some((e) => e.isShort));
check("Select: Shorts kept when asked", selectEntries({ includeShorts: true, lookbackDays: 7 }, vids, now).length === 2);

check("htmlToText: strips scripts", htmlToText("<p>a</p><script>bad()</script><p>b</p>") === "a\nb");
check("htmlToText: no javascript: links survive as tags", !htmlToText('<a href="javascript:x">t</a>').includes("javascript"));
check("parseDuration: blank is null", parseDuration("") === null);
check("itemId: source-scoped", itemId("all-in", "ep-201") === "all-in:ep-201");

console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exit(fails ? 1 : 0);
