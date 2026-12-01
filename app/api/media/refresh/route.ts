import { NextRequest, NextResponse } from "next/server";
import { authenticate, unauthorized, apiError } from "@/lib/auth";
import { NotConfiguredError } from "@/lib/dashboard-store";
import { runMediaRefresh } from "@/lib/media-refresh";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/media/refresh — Conrad only.
 * Pulls new episodes from each enabled feed and summarizes what fits in the
 * time left (route handlers get ~10s on Netlify, so this keeps to 8.5s).
 * The daily scheduled function does the same with a longer budget; this is
 * the manual nudge. `pendingLeft: true` means call again.
 */
export async function POST(req: NextRequest) {
  const caller = authenticate(req);
  if (!caller) return unauthorized();
  if (caller !== "conrad") return apiError("media refresh is run by Conrad only", 403);
  try {
    return NextResponse.json(await runMediaRefresh({ budgetMs: 8500 }));
  } catch (e) {
    if (e instanceof NotConfiguredError) return apiError("store not configured", 503);
    console.error("[/api/media/refresh POST]", e);
    return apiError(`media refresh failed: ${(e as Error).message}`, 500);
  }
}
