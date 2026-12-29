import { NextRequest, NextResponse } from "next/server";
import { runCalendarBackfill } from "@/lib/ingest/calendar-backfill";
import { config } from "@/lib/config";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

/**
 * Applies attached calendar invites (time + cancellations) to existing rows.
 * Dry run by default — pass { "dryRun": false } to write. Optional "since".
 *   curl -X POST -H "Authorization: Bearer $CRON_SECRET" \
 *        -H "Content-Type: application/json" -d '{"since":"2026-12-01"}' \
 *        http://localhost:3000/api/admin/calendar
 */
export async function POST(request: NextRequest) {
  if (!config.cronSecret) {
    return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 500 });
  }
  if (request.headers.get("authorization") !== `Bearer ${config.cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: { dryRun?: unknown; since?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    // no body → dry run over everything
  }
  const since = typeof body.since === "string" ? body.since : undefined;
  if (since !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(since)) {
    return NextResponse.json({ ok: false, error: "since must be YYYY-MM-DD" }, { status: 400 });
  }

  try {
    const report = await runCalendarBackfill({ dryRun: body.dryRun !== false, since });
    return NextResponse.json({ ok: true, ...report });
  } catch (err) {
    console.error("Calendar backfill failed:", err);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
