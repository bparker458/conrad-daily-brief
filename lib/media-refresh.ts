import { itemId, parseFeed, selectEntries } from "./media-feed";
import { summarizeEpisode, summaryConfigured } from "./media-summary";
import {
  insertMediaItems,
  listMediaSources,
  listPendingMedia,
  markMediaSourceChecked,
  saveMediaSummary,
  type MediaSource,
} from "./dashboard-store";

/**
 * The media refresh job (server only). Two steps, both bounded by a deadline
 * so the caller's platform limit is never hit:
 *  1. fetch each enabled source's feed, keep entries inside its lookback
 *     window, insert the new ones as pending
 *  2. summarize pending items, newest first, while time remains
 *
 * Called by the scheduled Netlify function (netlify/functions/media-refresh.mts,
 * ~30s budget) and by POST /api/media/refresh (Conrad, ~10s budget). Safe to
 * run any number of times: inserts skip existing ids, and an item is only
 * summarized while it is pending.
 */

const FEED_TIMEOUT_MS = 5000;
const MAX_FEED_BYTES = 5_000_000;
const MIN_SUMMARY_MS = 6000;
const MAX_SUMMARY_MS = 20000;
const SUMMARY_BATCH = 5;

export interface RefreshReport {
  sources: Array<{ id: string; found: number; inWindow: number; added: number; error: string | null }>;
  summarized: number;
  failed: number;
  pendingLeft: boolean;
  summariesEnabled: boolean;
}

async function fetchFeed(url: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FEED_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      cache: "no-store",
      headers: { Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml" },
    });
    if (!res.ok) throw new Error(`feed returned ${res.status}`);
    const body = await res.text();
    if (body.length > MAX_FEED_BYTES) return body.slice(0, MAX_FEED_BYTES);
    return body;
  } finally {
    clearTimeout(timer);
  }
}

async function ingest(source: MediaSource, now: Date) {
  try {
    const entries = parseFeed(await fetchFeed(source.feedUrl));
    const keep = selectEntries(source, entries, now);
    const added = await insertMediaItems(
      keep.map((e) => ({
        id: itemId(source.id, e.guid),
        sourceId: source.id,
        title: e.title,
        url: e.url,
        publishedAt: e.publishedAt,
        durationSecs: e.durationSecs,
        description: e.description,
      }))
    );
    const error = entries.length === 0 ? "feed had no readable entries" : null;
    await markMediaSourceChecked(source.id, error);
    return { id: source.id, found: entries.length, inWindow: keep.length, added, error };
  } catch (err) {
    const error = err instanceof Error ? (err.name === "AbortError" ? "feed timed out" : err.message) : "feed failed";
    await markMediaSourceChecked(source.id, error.slice(0, 300)).catch(() => {});
    return { id: source.id, found: 0, inWindow: 0, added: 0, error };
  }
}

export async function runMediaRefresh(opts: { budgetMs: number; now?: Date }): Promise<RefreshReport> {
  const started = Date.now();
  const left = () => opts.budgetMs - (Date.now() - started);
  const now = opts.now ?? new Date();

  const sources = await listMediaSources({ enabledOnly: true });
  const report: RefreshReport = {
    sources: await Promise.all(sources.map((s) => ingest(s, now))),
    summarized: 0,
    failed: 0,
    pendingLeft: false,
    summariesEnabled: summaryConfigured(),
  };

  // Without a key nothing is attempted, so items stay pending rather than
  // burning their tries; they get summarized once the key is set.
  if (!report.summariesEnabled) {
    report.pendingLeft = (await listPendingMedia(1)).length > 0;
    return report;
  }

  const names = new Map(sources.map((s) => [s.id, s.name]));
  const pending = await listPendingMedia(SUMMARY_BATCH);
  for (const item of pending) {
    const remaining = left();
    if (remaining < MIN_SUMMARY_MS) {
      report.pendingLeft = true;
      break;
    }
    const result = await summarizeEpisode(
      {
        sourceName: names.get(item.sourceId) ?? item.sourceId,
        title: item.title,
        publishedAt: item.publishedAt,
        description: item.description,
      },
      Math.min(MAX_SUMMARY_MS, remaining - 1500)
    );
    await saveMediaSummary(item, result);
    if (result.ok) report.summarized++;
    else report.failed++;
  }
  if (!report.pendingLeft && pending.length === SUMMARY_BATCH) {
    report.pendingLeft = (await listPendingMedia(1)).length > 0;
  }
  return report;
}
