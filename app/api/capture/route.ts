import { NextRequest, NextResponse } from "next/server";
import { authenticate, authenticateCapture, unauthorized, apiError } from "@/lib/auth";
import {
  createCapture,
  fileCapture,
  findRecentCapture,
  listCaptures,
  NotConfiguredError,
} from "@/lib/dashboard-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Same words inside this window are one capture, not two. */
const DUPLICATE_WINDOW_MS = 2 * 60 * 1000;

/**
 * POST /api/capture — the fast lane.
 *
 * Brad speaks into his phone, this row lands, the request returns. No model is
 * called on this path and nothing is classified in the moment: that is the
 * whole point. Conrad drains pending captures on his own schedule and files
 * them into the journal, the person log, and the area state doc.
 *
 * Callers: the dashboard (session cookie), Conrad (CONRAD_API_SECRET), and the
 * iPhone Shortcut (CAPTURE_TOKEN, which works on this POST and nowhere else).
 *
 * Body: { body: string, person?: string, areaId?: string }
 * Answers 201 with the new row and receipt "Got it", or 200 with the existing
 * row and duplicate:true when the same words arrived in the last 2 minutes.
 */
export async function POST(req: NextRequest) {
  if (!authenticateCapture(req)) return unauthorized();
  try {
    let payload: Record<string, unknown>;
    try {
      payload = await req.json();
    } catch {
      return apiError("bad request body", 400);
    }

    const body = typeof payload.body === "string" ? payload.body.trim() : "";
    if (!body) return apiError("body is required", 400);
    if (body.length > 20000) return apiError("body too long", 400);

    const existing = await findRecentCapture(body, DUPLICATE_WINDOW_MS);
    if (existing) {
      return NextResponse.json(
        { ...existing, duplicate: true, receipt: "Got it (already saved)" },
        { status: 200 }
      );
    }

    const capture = await createCapture({
      body,
      person: typeof payload.person === "string" ? payload.person.trim() || null : null,
      areaId: typeof payload.areaId === "string" ? payload.areaId.trim() || null : null,
    });
    return NextResponse.json({ ...capture, receipt: "Got it" }, { status: 201 });
  } catch (e) {
    if (e instanceof NotConfiguredError) {
      return apiError("capture store not configured", 503);
    }
    console.error("[/api/capture POST]", e);
    return apiError("capture failed", 500);
  }
}

/**
 * GET /api/capture?status=pending — what Conrad still has to file.
 * Not open to the capture token: the phone writes, it never reads.
 */
export async function GET(req: NextRequest) {
  if (!authenticate(req)) return unauthorized();
  try {
    const status = new URL(req.url).searchParams.get("status");
    const filter =
      status === "pending" || status === "filed" ? (status as "pending" | "filed") : undefined;
    return NextResponse.json(await listCaptures(filter));
  } catch (e) {
    if (e instanceof NotConfiguredError) {
      return apiError("capture store not configured", 503);
    }
    console.error("[/api/capture GET]", e);
    return apiError("captures read failed", 500);
  }
}

/**
 * PATCH /api/capture — Conrad marks a capture filed.
 * Body: { id: string, conradNote: string } (what it became: task ids, journal line).
 * Conrad only. Answers 404 when the id does not exist.
 */
export async function PATCH(req: NextRequest) {
  if (authenticate(req) !== "conrad") return unauthorized();
  try {
    let payload: Record<string, unknown>;
    try {
      payload = await req.json();
    } catch {
      return apiError("bad request body", 400);
    }
    const id = typeof payload.id === "string" ? payload.id.trim() : "";
    const note = typeof payload.conradNote === "string" ? payload.conradNote.trim() : "";
    if (!id) return apiError("id is required", 400);
    if (!note) return apiError("conradNote is required: say what the capture became", 400);
    const filed = await fileCapture(id, note);
    if (!filed) return apiError("capture not found", 404);
    return NextResponse.json(filed);
  } catch (e) {
    if (e instanceof NotConfiguredError) {
      return apiError("capture store not configured", 503);
    }
    console.error("[/api/capture PATCH]", e);
    return apiError("capture update failed", 500);
  }
}
