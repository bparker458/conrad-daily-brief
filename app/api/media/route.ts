import { NextRequest, NextResponse } from "next/server";
import { authenticate, unauthorized, apiError } from "@/lib/auth";
import { listMediaSources, listRecentMedia, NotConfiguredError } from "@/lib/dashboard-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WINDOW_DAYS = 7;
const MAX_ITEMS = 12;

/**
 * GET /api/media — the "From your feeds" section.
 * Reads media_sources and media_items only. Summaries were written earlier by
 * the refresh job; nothing here calls a model or fetches a feed.
 * `ready: false` means migration 005 has not been run yet.
 */
export async function GET(req: NextRequest) {
  if (!authenticate(req)) return unauthorized();
  try {
    const since = new Date(Date.now() - WINDOW_DAYS * 86_400_000).toISOString();
    const [sources, items] = await Promise.all([listMediaSources(), listRecentMedia(since, MAX_ITEMS)]);
    const names = new Map(sources.map((s) => [s.id, s.name]));
    return NextResponse.json({
      ready: true,
      sources: sources
        .filter((s) => s.enabled)
        .map((s) => ({
          id: s.id,
          name: s.name,
          kind: s.kind,
          siteUrl: s.siteUrl,
          lastCheckedAt: s.lastCheckedAt,
          lastError: s.lastError,
        })),
      items: items.map((i) => ({
        id: i.id,
        sourceName: names.get(i.sourceId) ?? i.sourceId,
        title: i.title,
        url: i.url,
        publishedAt: i.publishedAt,
        durationSecs: i.durationSecs,
        summary: i.summary,
        points: i.points,
        summaryStatus: i.summaryStatus,
      })),
    });
  } catch (e) {
    if (e instanceof NotConfiguredError) return apiError("store not configured", 503);
    const msg = (e as Error).message || "";
    if (/media_(sources|items)/.test(msg) && /(does not exist|could not find)/i.test(msg)) {
      return NextResponse.json({ ready: false, sources: [], items: [] });
    }
    console.error("[/api/media GET]", e);
    return apiError("media read failed", 500);
  }
}
