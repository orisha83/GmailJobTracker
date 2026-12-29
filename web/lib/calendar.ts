/**
 * Calendar invites (.ics) attached to interview mail. Scheduling tools (Comeet,
 * Greenhouse, Outlook) often put the time ONLY in the invite — "Onsite
 * Simulation Blocks" said nothing but "I'm happy to confirm your interview" —
 * so the email text alone loses it. Pure: no I/O.
 */
import type { Analysis } from "@/lib/ai/analyzer";

export interface CalendarInvite {
  /** Start as local wall-clock in the candidate's timezone, "YYYY-MM-DDTHH:MM:00" ("" if unknown). */
  start: string;
  end: string;
  /** METHOD:CANCEL or STATUS:CANCELLED. */
  cancelled: boolean;
  summary: string;
  location: string;
}

// Outlook/Exchange write Windows zone names; Intl only knows IANA ones.
const WINDOWS_ZONES: Record<string, string> = {
  "israel standard time": "Asia/Jerusalem",
  "jerusalem standard time": "Asia/Jerusalem",
  "middle east standard time": "Asia/Beirut",
  "gmt standard time": "Europe/London",
  "w. europe standard time": "Europe/Berlin",
  "central europe standard time": "Europe/Budapest",
  "central european standard time": "Europe/Warsaw",
  "romance standard time": "Europe/Paris",
  "eastern standard time": "America/New_York",
  "central standard time": "America/Chicago",
  "pacific standard time": "America/Los_Angeles",
  "india standard time": "Asia/Kolkata",
  utc: "UTC",
  "coordinated universal time": "UTC",
};

function ianaZone(tzid: string): string | null {
  const name = tzid.replace(/^"|"$/g, "").trim();
  const zone = WINDOWS_ZONES[name.toLowerCase()] ?? name;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
}

/** Wall-clock fields of an instant in `zone`, as UTC-frame ms (for offset math). */
function wallMsIn(instantMs: number, zone: string): number {
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instantMs));
  const g = (t: string) => +(p.find((x) => x.type === t)?.value ?? "0");
  return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second"));
}

/** The instant at which `zone`'s clock shows the given wall time. */
function instantFromWall(wallMs: number, zone: string): number {
  let t = wallMs;
  for (let i = 0; i < 3; i++) t += wallMs - wallMsIn(t, zone);
  return t;
}

function formatWall(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16) + ":00";
}

/** An ICS date-time property → wall-clock string in `targetZone`, or "". */
function toTargetWall(value: string, params: string, targetZone: string): string {
  if (/VALUE=DATE(?!-)/i.test(params)) return ""; // all-day: no time to show
  const m = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/);
  if (!m) return "";
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0));
  const tzid = params.match(/TZID=("[^"]*"|[^;:]+)/i)?.[1];
  let instant: number;
  if (m[7]) instant = wall;
  else {
    const zone = tzid ? ianaZone(tzid) : null;
    // Floating time or a zone we can't resolve: read it as the candidate's own clock.
    if (!zone) return formatWall(wall);
    instant = instantFromWall(wall, zone);
  }
  return formatWall(wallMsIn(instant, targetZone));
}

const unescape = (s: string) =>
  s.replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1").replace(/\s+/g, " ").trim();

/** Parses the first event of an .ics file. null if there is no event. */
export function parseIcs(ics: string, targetZone: string): CalendarInvite | null {
  const text = ics.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, ""); // unfold continuation lines
  const event = text.match(/^BEGIN:VEVENT$([\s\S]*?)^END:VEVENT$/m)?.[1];
  if (!event) return null;
  const prop = (name: string) => {
    // Parameter values may be quoted, and quoted ones may contain ":".
    const m = event.match(new RegExp(`^${name}((?:;(?:[^:;"\\n]|"[^"\\n]*")*)*):(.*)$`, "mi"));
    return m ? { params: m[1], value: m[2].trim() } : null;
  };
  const date = (name: string) => {
    const p = prop(name);
    return p ? toTargetWall(p.value, p.params, targetZone) : "";
  };
  const method = text.match(/^METHOD:(.*)$/mi)?.[1].trim().toUpperCase() ?? "";
  const status = prop("STATUS")?.value.toUpperCase() ?? "";
  return {
    start: date("DTSTART"),
    end: date("DTEND"),
    cancelled: method === "CANCEL" || status === "CANCELLED",
    summary: unescape(prop("SUMMARY")?.value ?? ""),
    location: unescape(prop("LOCATION")?.value ?? ""),
  };
}

/** First line of the email body as cached and as the AI sees it. Rules defer
 *  any email carrying it to the AI (see heuristics.ts). */
export const CALENDAR_NOTE_PREFIX = "[Calendar invite]";

export function calendarNote(invite: CalendarInvite, zone: string): string {
  const when = invite.start
    ? `starts ${invite.start.replace("T", " ").slice(0, 16)} (${zone})${
        invite.end ? `, ends ${invite.end.slice(11, 16)}` : ""
      }`
    : "no time given";
  return [
    CALENDAR_NOTE_PREFIX,
    invite.cancelled ? "CANCELLED —" : "",
    invite.summary ? `"${invite.summary}" —` : "",
    when,
    invite.location ? `— location: ${invite.location}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * The invite outranks the model on WHEN: its start is the interview time, and
 * a cancelled invite makes the email a cancellation (unless it's a rejection).
 */
export function applyCalendar(analysis: Analysis, invite: CalendarInvite | undefined): Analysis {
  if (!invite || !analysis.is_relevant) return analysis;
  if (invite.cancelled) {
    if (analysis.category === "Rejection") return analysis;
    return {
      ...analysis,
      category: "Other",
      step: /cancel/i.test(analysis.step) ? analysis.step : "Interview canceled",
      interview_datetime: invite.start || null,
    };
  }
  if (!invite.start) return analysis;
  // An invite on the calendar means an interview is set, whatever the text read like.
  if (analysis.category === "Applied") {
    return { ...analysis, category: "Invitation", step: "Interview scheduled", interview_datetime: invite.start };
  }
  return { ...analysis, interview_datetime: invite.start };
}
