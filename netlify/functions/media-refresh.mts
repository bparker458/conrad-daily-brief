import { runMediaRefresh } from "../../lib/media-refresh";

/**
 * Daily media refresh (Netlify scheduled function).
 * 13:30 UTC is 5:30 AM Pacific in winter and 6:30 AM in summer, both ahead of
 * the 6:45 AM brief. Scheduled functions run on the published site only, not
 * on deploy previews, and get ~30s; 25s is spent here so the run ends cleanly.
 */
export default async () => {
  try {
    const report = await runMediaRefresh({ budgetMs: 25000 });
    console.log("[media-refresh]", JSON.stringify(report));
  } catch (e) {
    console.error("[media-refresh] failed", e);
  }
  return new Response(null, { status: 204 });
};

export const config = { schedule: "30 13 * * *" };
