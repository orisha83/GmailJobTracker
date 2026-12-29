import { describe, expect, it } from "vitest";
import { applyCalendar, calendarNote, parseIcs } from "./calendar";
import type { Analysis } from "@/lib/ai/analyzer";

const TZ = "Asia/Jerusalem";
const vcal = (event: string, head = "METHOD:REQUEST") =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${head}\r\n${event}\r\nEND:VCALENDAR\r\n`;
const vevent = (lines: string) => `BEGIN:VEVENT\r\n${lines}\r\nEND:VEVENT`;

// Exchange puts a DTSTART in 1601 inside VTIMEZONE — it must never be read.
const OUTLOOK_ZONE = [
  "BEGIN:VTIMEZONE",
  "TZID:Israel Standard Time",
  "BEGIN:STANDARD",
  "DTSTART:16010101T020000",
  "TZOFFSETFROM:+0300",
  "TZOFFSETTO:+0200",
  "END:STANDARD",
  "END:VTIMEZONE",
].join("\r\n");

describe("parseIcs — formats seen in real interview mail", () => {
  it("UTC time (Comeet: Blocks onsite) → Jerusalem wall clock", () => {
    const i = parseIcs(
      vcal(vevent("SUMMARY:Onsite Simulation Blocks\r\nDTSTART:20261229T083000Z\r\nDTEND:20261229T100000Z\r\nLOCATION:Menachem Begin 82\\, Tel Aviv")),
      TZ,
    );
    expect(i).toEqual({
      start: "2026-12-29T10:30:00",
      end: "2026-12-29T12:00:00",
      cancelled: false,
      summary: "Onsite Simulation Blocks",
      location: "Menachem Begin 82, Tel Aviv",
    });
  });

  it("UTC in Israeli summer time (UTC+3)", () => {
    expect(parseIcs(vcal(vevent("DTSTART:20260713T073000Z")), TZ)?.start).toBe("2026-07-13T10:30:00");
  });

  it("Outlook: Windows zone name, VTIMEZONE skipped, folded summary", () => {
    const i = parseIcs(
      vcal(
        `${OUTLOOK_ZONE}\r\n` +
          vevent(
            "SUMMARY;LANGUAGE=en-US:Product Manager Teams Interview - Ori & Igal \r\n Itskovich\r\n" +
              "DTSTART;TZID=Israel Standard Time:20260806T100000\r\nDTEND;TZID=Israel Standard Time:20260806T103000\r\nSTATUS:CONFIRMED",
          ),
      ),
      TZ,
    );
    expect(i?.start).toBe("2026-08-06T10:00:00");
    expect(i?.end).toBe("2026-08-06T10:30:00");
    expect(i?.summary).toBe("Product Manager Teams Interview - Ori & Igal Itskovich");
  });

  it("IANA zones elsewhere are converted (New York, Yerevan)", () => {
    expect(parseIcs(vcal(vevent("DTSTART;TZID=America/New_York:20260729T063000")), TZ)?.start).toBe("2026-07-29T13:30:00");
    expect(parseIcs(vcal(vevent("DTSTART;TZID=Asia/Yerevan:20260924T133000")), TZ)?.start).toBe("2026-09-24T12:30:00");
  });

  it("unknown zone names and floating times read as the candidate's clock", () => {
    expect(parseIcs(vcal(vevent('DTSTART;TZID="(UTC+02:00) Jerusalem":20261227T150000')), TZ)?.start).toBe("2026-12-27T15:00:00");
    expect(parseIcs(vcal(vevent("DTSTART:20261227T150000")), TZ)?.start).toBe("2026-12-27T15:00:00");
  });

  it("cancellations: METHOD:CANCEL (Outlook) and STATUS:CANCELLED in a REQUEST (Pango)", () => {
    expect(parseIcs(vcal(vevent("DTSTART;TZID=Israel Standard Time:20261228T100000"), "METHOD:CANCEL"), TZ)?.cancelled).toBe(true);
    expect(parseIcs(vcal(vevent("DTSTART:20261123T144500Z\r\nSTATUS:CANCELLED")), TZ)?.cancelled).toBe(true);
    expect(parseIcs(vcal(vevent("DTSTART:20261123T144500Z\r\nSTATUS:CONFIRMED")), TZ)?.cancelled).toBe(false);
  });

  it("all-day events have no time; no VEVENT → null", () => {
    expect(parseIcs(vcal(vevent("DTSTART;VALUE=DATE:20261229")), TZ)?.start).toBe("");
    expect(parseIcs("BEGIN:VCALENDAR\r\nEND:VCALENDAR", TZ)).toBeNull();
  });
});

const base: Analysis = {
  is_relevant: true,
  company: "Blocks",
  role: "PM",
  category: "Invitation",
  step: "Onsite interview",
  interview_datetime: null,
  summary: "",
  apply_url: "",
  interviewer_name: "",
};

describe("applyCalendar", () => {
  const invite = { start: "2026-12-29T10:30:00", end: "", cancelled: false, summary: "", location: "" };

  it("fills (and overrides) the interview time from the invite", () => {
    expect(applyCalendar(base, invite).interview_datetime).toBe("2026-12-29T10:30:00");
    expect(applyCalendar({ ...base, interview_datetime: "2026-12-29T08:30:00" }, invite).interview_datetime).toBe("2026-12-29T10:30:00");
  });

  it("a cancelled invite makes the email a cancellation, keeping the cancelled time", () => {
    const a = applyCalendar(base, { ...invite, cancelled: true });
    expect(a).toMatchObject({ category: "Other", step: "Interview canceled", interview_datetime: "2026-12-29T10:30:00" });
  });

  it("an invite on an email read as an acknowledgement makes it an interview", () => {
    const a = applyCalendar({ ...base, category: "Applied", step: "Applied" }, invite);
    expect(a).toMatchObject({ category: "Invitation", step: "Interview scheduled", interview_datetime: "2026-12-29T10:30:00" });
  });

  it("never overrides a rejection or an irrelevant email", () => {
    expect(applyCalendar({ ...base, category: "Rejection", step: "Rejected" }, { ...invite, cancelled: true }).category).toBe("Rejection");
    expect(applyCalendar({ ...base, is_relevant: false }, invite).interview_datetime).toBeNull();
  });
});

it("calendarNote is a readable one-liner for the AI and the Raw cache", () => {
  expect(
    calendarNote({ start: "2026-12-29T10:30:00", end: "2026-12-29T12:00:00", cancelled: true, summary: "Onsite", location: "Tel Aviv" }, TZ),
  ).toBe('[Calendar invite] CANCELLED — "Onsite" — starts 2026-12-29 10:30 (Asia/Jerusalem), ends 12:00 — location: Tel Aviv');
});
