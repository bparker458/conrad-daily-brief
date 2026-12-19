import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { authenticateCapture, unauthorized, apiError } from "@/lib/auth";
import { createCapture, findRecentCapture, NotConfiguredError } from "@/lib/dashboard-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DUPLICATE_WINDOW_MS = 2 * 60 * 1000;
const NO_STORE = { "Cache-Control": "no-store" };

/**
 * GET /api/capture/quick?text=<words> — the iPhone Shortcut's lane.
 *
 * Exists because on Brad's iPhone every Shortcuts POST fails with "The
 * network connection was lost" (Wi-Fi and cellular, any server, 2026-12-19)
 * while GET works. So the Shortcut sends a GET: the note travels URL-encoded
 * in `text`, the key travels in the Authorization header (never the URL).
 * Same rules as POST /api/capture: capture token, session or Conrad; same
 * words within 2 minutes return the existing row. Never cached.
 *
 * Answers plain text so the Shortcut's notification reads cleanly.
 */
/**
 * Brad's iPhone also drops Shortcuts requests whose headers carry any long
 * value (tested 2026-12-19: random keys and plain-word keys alike), so the
 * capture key may ride in the address as `k`. It is capture-only: it can add
 * a note and nothing else. Header auth still works for every other caller.
 */
function queryKeyOk(req: NextRequest): boolean {
  const k = (new URL(req.url).searchParams.get("k") || "").trim();
  const expected = (process.env.CAPTURE_TOKEN || "").trim();
  if (!k || expected.length < 32 || k.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(k), Buffer.from(expected));
}

export async function GET(req: NextRequest) {
  if (!queryKeyOk(req) && !authenticateCapture(req)) return unauthorized();
  try {
    const text = (new URL(req.url).searchParams.get("text") || "").trim();
    if (!text) return apiError("text is required", 400);
    if (text.length > 4000) return apiError("text too long", 400);

    const existing = await findRecentCapture(text, DUPLICATE_WINDOW_MS);
    if (existing) {
      return new NextResponse("Got it (already saved)", { status: 200, headers: NO_STORE });
    }
    await createCapture({ body: text });
    return new NextResponse("Got it", { status: 201, headers: NO_STORE });
  } catch (e) {
    if (e instanceof NotConfiguredError) return apiError("capture store not configured", 503);
    console.error("[/api/capture/quick GET]", e);
    return apiError("capture failed", 500);
  }
}
