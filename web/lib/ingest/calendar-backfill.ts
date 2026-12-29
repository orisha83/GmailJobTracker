/**
 * One-off repair: re-reads tracked emails that carry a calendar invite (.ics)
 * and applies it to their rows — the interview time, and cancellations — the
 * way the poller does for new mail (lib/calendar.ts). No AI calls. Status is
 * corrected only where the user never edited it (status still equals step).
 */
import { makeAuthedClient } from "@/lib/google/auth";
import { fetchMessage, searchMessages } from "@/lib/google/gmail";
import { batchUpdateValues, readRows } from "@/lib/google/sheets";
import { applyCalendar } from "@/lib/calendar";
import { wallClockMs } from "@/lib/positions";
import { config } from "@/lib/config";

export interface CalendarChange {
  rowNumber: number;
  company: string;
  received: string;
  invite: string;
  before: { step: string; category: string; interviewDateTime: string };
  after: { step: string; category: string; interviewDateTime: string };
}

export interface CalendarBackfillReport {
  invitesFound: number;
  rowsMatched: number;
  changes: CalendarChange[];
  failed: number;
  applied: boolean;
}

const GMAIL_GAP_MS = 250; // stay inside Gmail's per-minute quota

const sameTime = (a: string, b: string) =>
  (!a && !b) || (!!a && !!b && wallClockMs(a) === wallClockMs(b));

export async function runCalendarBackfill(
  opts: { dryRun?: boolean; since?: string } = {},
): Promise<CalendarBackfillReport> {
  const dryRun = opts.dryRun ?? true;
  const auth = makeAuthedClient();
  const since = opts.since ? ` after:${opts.since.replaceAll("-", "/")}` : "";
  const hits = await searchMessages(auth, `filename:ics -from:me${since}`);
  const rows = await readRows(auth);
  const byMessage = new Map(rows.filter((r) => r.messageId).map((r) => [r.messageId, r]));

  const report: CalendarBackfillReport = {
    invitesFound: hits.length,
    rowsMatched: 0,
    changes: [],
    failed: 0,
    applied: !dryRun,
  };
  const updates: { range: string; values: string[][] }[] = [];
  const sheet = config.sheets.dataSheet;

  for (const { messageId } of hits) {
    const row = byMessage.get(messageId);
    if (!row || row.source === "manual" || row.source === "sent") continue;
    report.rowsMatched++;
    await new Promise((r) => setTimeout(r, GMAIL_GAP_MS));
    const message = await fetchMessage(auth, messageId).catch(() => null);
    if (!message) {
      report.failed++;
      continue;
    }
    if (!message.calendar) continue;

    const fixed = applyCalendar(
      {
        is_relevant: true,
        company: row.company,
        role: row.role,
        category: row.category as never,
        step: row.step,
        interview_datetime: row.interviewDateTime || null,
        summary: row.summary,
        apply_url: row.link,
        interviewer_name: row.interviewer,
      },
      message.calendar,
    );
    const after = {
      step: fixed.step,
      category: fixed.category,
      interviewDateTime: fixed.interview_datetime ?? "",
    };
    if (
      after.step === row.step &&
      after.category === row.category &&
      sameTime(after.interviewDateTime, row.interviewDateTime)
    ) {
      continue;
    }
    report.changes.push({
      rowNumber: row.rowNumber,
      company: row.company,
      received: row.received,
      invite: `${message.calendar.cancelled ? "CANCELLED " : ""}${message.calendar.start}`,
      before: { step: row.step, category: row.category, interviewDateTime: row.interviewDateTime },
      after,
    });
    updates.push({
      range: `${sheet}!E${row.rowNumber}:G${row.rowNumber}`,
      values: [[after.step, after.category, after.interviewDateTime]],
    });
    if (row.status === row.step && after.step !== row.step) {
      updates.push({ range: `${sheet}!I${row.rowNumber}`, values: [[after.step]] });
    }
  }

  if (!dryRun) await batchUpdateValues(auth, updates);
  return report;
}
