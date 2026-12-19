import { NextRequest, NextResponse } from "next/server";
import { getStore } from "@/lib/store";
import { SupabaseStore } from "@/lib/supabase-store";
import { latestNumbers } from "@/lib/dashboard-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** After this Pacific time, a brief that has not landed today is late. */
const BRIEF_DEADLINE = { hour: 6, minute: 45 };

function pacificParts(d: Date): { ymd: string; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return {
    ymd: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}

/**
 * The morning brief (morning-warm, 5:30 AM) writes today's daily_numbers row
 * every day, weekends included. If no daily_numbers row has been written
 * today by 6:45 AM Pacific, the brief did not finish.
 */
async function briefStatus(): Promise<{ fresh: boolean; lastWrite: string | null; checkedAfterDeadline: boolean }> {
  const now = pacificParts(new Date());
  const afterDeadline = now.minutes >= BRIEF_DEADLINE.hour * 60 + BRIEF_DEADLINE.minute;
  const latest = await latestNumbers();
  const lastWrite = latest?.updatedAt ?? null;
  const wroteToday = lastWrite ? pacificParts(new Date(lastWrite)).ymd === now.ymd : false;
  return { fresh: !afterDeadline || wroteToday, lastWrite, checkedAfterDeadline: afterDeadline };
}

/**
 * GET /api/health — { status, db, schema }.
 * GET /api/health?brief=1 — also answers 503 when today's morning brief has
 * not landed by 6:45 AM Pacific. An outside uptime monitor watches that URL,
 * so a failure is caught by something that does not run inside the Claude
 * cloud it is checking.
 * Unauthenticated on purpose: it leaks nothing but whether the migrations
 * have run and whether the brief is late.
 */
export async function GET(req: NextRequest) {
  try {
    const store = await getStore();
    const ok = await store.health();
    if (!ok) {
      return NextResponse.json({ status: "error", db: "unreachable" }, { status: 500 });
    }
    let schema: Record<string, boolean> | { probe: string } = { probe: "dev store, no schema" };
    if (store instanceof SupabaseStore) {
      const s = await store.schemaStatus();
      schema = { ...s, ready: s.dashboardTables && s.statusModel && s.calendar };
    }
    const body: Record<string, unknown> = { status: "ok", db: "ok", schema, version: "dashboard-os-2026-12-19" };

    if (new URL(req.url).searchParams.get("brief") === "1") {
      const brief = await briefStatus();
      body.brief = brief.fresh ? "ok" : "late";
      body.briefLastWrite = brief.lastWrite;
      if (!brief.fresh) {
        return NextResponse.json({ ...body, status: "brief_late" }, { status: 503 });
      }
    }
    return NextResponse.json(body);
  } catch (e) {
    console.error("[/api/health]", e);
    return NextResponse.json({ status: "error", db: "unreachable" }, { status: 500 });
  }
}
