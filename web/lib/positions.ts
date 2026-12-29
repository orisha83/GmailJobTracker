/**
 * Pure position-derivation logic: turns raw Sheet rows (one per email) into
 * dashboard positions. No React, no I/O — unit-tested in positions.test.ts.
 *
 * The position's status is DERIVED from all of its emails (stage-aware), not
 * copied from the latest one: an ack/"under review" arriving after an interview
 * invitation must never drag the position back to "Applied".
 */
import { groupKeyFor, sameCompany } from "@/lib/company";

// Manual-override options (mirrors PIPELINE_STATUSES in lib/google/sheets.ts).
export const OVERRIDE_STATUSES = [
  "Applied",
  "Interviewing",
  "Offer",
  "Rejected",
  "Withdrawn",
  "Archived",
] as const;

export const STALE_DAYS = 14;

// Status written on a single email row to drop it from every card (not job
// mail, a duplicate). Kept out of OVERRIDE_STATUSES: it's a per-email action.
export const HIDDEN_STATUS = "Hidden";
// Pseudo-status the dashboard sends to clear a manual override (row status
// goes back to its step, so the derived status takes over again).
export const AUTO_STATUS = "Auto";
export const isHidden = (j: { status: string }) => norm(j.status) === "hidden";

/** A manual merge: every row grouped under `fromKey` belongs to `toKey`. */
export interface Alias {
  fromKey: string;
  toKey: string;
  /** Company name the merged card showed, for the "unmerge" chip. */
  fromName: string;
}

/** One raw Sheet row = one email/round in a conversation. */
export interface Job {
  /** 1-based Sheet row (rows are append-only, so this is stable). */
  rowNumber?: number;
  received: string;
  company: string;
  companyKey: string;
  role: string;
  step: string;
  category: string;
  interviewDateTime: string;
  summary: string;
  status: string;
  source: string;
  threadId: string;
  link: string;
  interviewer: string;
  messageId: string;
}

/** A derived position = a company + role, built from its email events. */
export interface Position {
  key: string;
  company: string;
  role: string;
  status: string; // stage-aware derived status (or manual override)
  category: string; // category backing the status — drives color
  statusSource: "manual" | "derived";
  statusDate: string; // when the status-backing email/update arrived
  summary: string;
  lastUpdate: string;
  /** Earliest upcoming interview; if none, the most recent past one. */
  nextInterview: string;
  /** nextInterview has already happened (shown muted, never as "next"). */
  interviewPast: boolean;
  /** Set when the last interview is over and nothing newer arrived: the round
   *  that happened, e.g. "Hiring manager interview". Status is "Awaiting feedback". */
  awaitingAfter: string;
  rounds: number;
  stale: boolean;
  latestThreadId: string;
  latestMessageId: string;
  link: string; // best job/careers URL from the position's emails ("" if none)
  interviewer: string; // named interviewer for the upcoming interview ("" if none)
  groupKey: string; // canonical company key (after manual merges) — merge target
  memberKeys: { key: string; name: string }[]; // row-level keys folded into this card
  mergedFrom: Alias[]; // manual merges INTO this company (unmerge chips)
  jobs: Job[]; // this card's emails, newest first
}

export const norm = (s: string) => (s || "").trim().toLowerCase();

// Placeholder roles the model emits when it can't find a title — treat as unknown
// so they fold into the real position instead of splitting off their own card.
const PLACEHOLDER_ROLES = new Set([
  "unknown",
  "n/a",
  "na",
  "none",
  "not specified",
  "unspecified",
  "not specified in the email",
  "not mentioned",
  "—",
  "-",
]);
export const isRealRole = (role: string) => {
  const r = norm(role);
  return r !== "" && !PLACEHOLDER_ROLES.has(r);
};

// Role word-set, used to fold a generic role into a more specific one
// ("Product Manager" ⊂ "Product Manager, Payments").
const roleTokens = (role: string) => new Set(norm(role).split(/[^a-z0-9]+/).filter(Boolean));

const TERMINAL = new Set(["rejection", "offer", "rejected", "withdrawn", "archived"]);
export const isTerminal = (p: { category: string; status: string }) =>
  TERMINAL.has(norm(p.category)) || TERMINAL.has(norm(p.status));

export function daysSince(iso: string): number {
  const t = new Date(iso).getTime();
  return isNaN(t) ? 0 : (Date.now() - t) / 86_400_000;
}

// Candidate's timezone — interview wall-clock times are interpreted in this zone.
export const DISPLAY_TZ = "Asia/Jerusalem";

// The model stores interview times as the candidate's local (Asia/Jerusalem)
// wall-clock numerals — but inconsistently tags them (sometimes "Z"). We treat
// the numerals as the source of truth and ignore any timezone designator, so
// the displayed time matches what the candidate was told regardless of viewer tz.
export function wallClockParts(
  s: string,
): { y: number; mo: number; d: number; h: number; mi: number } | null {
  const m = (s || "")
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (!m) return null;
  return {
    y: +m[1],
    mo: +m[2],
    d: +m[3],
    h: +m[4],
    mi: +m[5],
  };
}

/** Comparable value in a single consistent frame (treats wall-clock as UTC). */
export function wallClockMs(s: string): number {
  const p = wallClockParts(s);
  return p ? Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) : NaN;
}

/** A real instant (e.g. an email's received time) as DISPLAY_TZ wall-clock, in
 *  the same UTC-as-frame units as wallClockMs. NaN for an unparseable date. */
export function toWallClockMs(date: Date): number {
  if (isNaN(date.getTime())) return NaN;
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: DISPLAY_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const g = (t: string) => +(p.find((x) => x.type === t)?.value ?? "0");
  return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour") === 24 ? 0 : g("hour"), g("minute"));
}

/** "Now" expressed in DISPLAY_TZ wall-clock, in the same UTC-as-frame units as wallClockMs. */
export function nowWallClockMs(): number {
  return toWallClockMs(new Date());
}

// An interview that has started is still the "next" one until it is likely over.
const INTERVIEW_IN_PROGRESS_MS = 60 * 60 * 1000;

/** Is this interview time still ahead (or under way)? False for "" / unparseable. */
export function isUpcoming(s: string, now = nowWallClockMs()): boolean {
  const t = wallClockMs(s);
  return !isNaN(t) && t + INTERVIEW_IN_PROGRESS_MS > now;
}

/** Earliest upcoming interview time across the rows, or "" if none upcoming. */
function earliestUpcoming(jobs: Job[]): string {
  const now = nowWallClockMs();
  const upcoming = jobs
    .filter((j) => isUpcoming(j.interviewDateTime, now))
    .sort((a, b) => wallClockMs(a.interviewDateTime) - wallClockMs(b.interviewDateTime));
  return upcoming[0]?.interviewDateTime ?? "";
}

// Labels that name no round — the model's fallback when the email didn't say.
const GENERIC_STEP_RE = /^(?:interview|interview scheduled|interview confirmation|update)$/i;

/** How well a row names its round: an interview time, then a specific label. */
const specificity = (j: Job) =>
  (j.interviewDateTime ? 2 : 0) + (GENERIC_STEP_RE.test((j.step || "").trim()) ? 0 : 1);

/** The most recent interview that is already over, with the row that set it
 *  (latest-received, then the most specific label, wins on the same time). */
function lastPastInterview(jobs: Job[]): Job | undefined {
  const now = nowWallClockMs();
  return jobs
    .filter((j) => !isNaN(wallClockMs(j.interviewDateTime)) && !isUpcoming(j.interviewDateTime, now))
    .sort(
      (a, b) =>
        wallClockMs(b.interviewDateTime) - wallClockMs(a.interviewDateTime) ||
        (b.received || "").localeCompare(a.received || "") ||
        specificity(b) - specificity(a),
    )[0];
}

/** Displayed interview: earliest upcoming, else the most recent past one. */
export function pickInterview(jobs: Job[]): string {
  return earliestUpcoming(jobs) || lastPastInterview(jobs)?.interviewDateTime || "";
}

/** Newest first. Two emails in the same second (an invite + its calendar
 *  confirmation) → the more specific one wins: it names the real round
 *  ("Hiring manager interview" over a generic "Interview"). */
const newestFirst = (a: Job, b: Job) =>
  (b.received || "").localeCompare(a.received || "") || specificity(b) - specificity(a);

// Interview stage: the company asked for something (Invitation) or the
// candidate cleared a step and is waiting on them (Progress).
export const isInterviewStage = (category: string) =>
  norm(category) === "invitation" || norm(category) === "progress";

const REJECTED_STATUS = new Set(["rejected", "withdrawn", "archived"]);
// A rejection (or a manual reject/withdraw/archive) closes a position; any later
// activity begins a fresh one. Offer is deliberately NOT a boundary.
export const isRejectedEvent = (j: { category: string; status: string }) =>
  norm(j.category) === "rejection" || REJECTED_STATUS.has(norm(j.status));

/** "Interview canceled" (from the invite or the AI) — not a rejection. */
export const isCancellation = (j: { category: string; step: string }) =>
  norm(j.category) !== "rejection" && /cancel/i.test(j.step || "");

/**
 * Interview times that still stand. A cancellation voids the time it names, or
 * — when it names none — every time that was still ahead when it arrived. A
 * cancellation's own time is the cancelled slot, never an interview. An
 * invitation received AFTER the cancellation (a reschedule) stands.
 */
function withLiveTimes(jobs: Job[]): Job[] {
  const cancels = jobs.filter(isCancellation);
  if (cancels.length === 0) return jobs;
  return jobs.map((j) => {
    if (!j.interviewDateTime) return j;
    if (isCancellation(j)) return { ...j, interviewDateTime: "" };
    const t = wallClockMs(j.interviewDateTime);
    const voided = cancels.some(
      (c) =>
        (c.received || "") > (j.received || "") &&
        (c.interviewDateTime
          ? wallClockMs(c.interviewDateTime) === t
          : t > toWallClockMs(new Date(c.received))),
    );
    return voided ? { ...j, interviewDateTime: "" } : j;
  });
}

const OVERRIDE_SET = new Set<string>(OVERRIDE_STATUSES.map((s) => s.toLowerCase()));
// Ingestion always initializes status = step and never rewrites it, so a row
// whose status differs from its step (and is one of the dropdown options) was
// edited by the user.
const isManualOverride = (j: Job) =>
  !!j.status && norm(j.status) !== norm(j.step) && OVERRIDE_SET.has(norm(j.status));

/**
 * Stage-aware status for one position segment. Precedence:
 *  1. Rejection email / manual Rejected/Withdrawn/Archived on any row → terminal.
 *  2. Manual override on the LATEST row → it wins. (A newer email creates a
 *     newer row without the override, so newer evidence supersedes it.)
 *  3. Any genuine Offer row → Offer.
 *  4. Any interview-stage row (Invitation, or Progress — a milestone on the
 *     candidate's side: assignment submitted, passed a stage) → the latest
 *     one's step. Acks/updates arriving later can never downgrade an
 *     interview stage back to "Applied".
 *  5. An upcoming interview time without an Invitation row → "Interview scheduled".
 *  6. Else the latest row's status/step (ack-only positions → "Applied").
 * statusDate = when the row backing the status arrived (shown under the badge).
 */
export function derivePositionState(jobs: Job[]): {
  status: string;
  category: string;
  statusSource: "manual" | "derived";
  statusDate: string;
  /** See Position.awaitingAfter. */
  awaitingAfter?: string;
} {
  jobs = withLiveTimes(jobs);
  const byRecent = [...jobs].sort(newestFirst);
  const latest = byRecent[0];

  const terminal = byRecent.find(isRejectedEvent);
  if (terminal) {
    const status = terminal.status || terminal.step || "Rejected";
    return {
      status,
      category: norm(status) === "rejected" ? "Rejection" : "Other",
      statusSource: isManualOverride(terminal) ? "manual" : "derived",
      statusDate: terminal.received,
    };
  }

  if (latest && isManualOverride(latest)) {
    const manualCategory: Record<string, string> = {
      offer: "Offer",
      interviewing: "Invitation",
      applied: "Applied",
    };
    return {
      status: latest.status,
      category: manualCategory[norm(latest.status)] ?? "Other",
      statusSource: "manual",
      statusDate: latest.received,
    };
  }

  const offer = byRecent.find((j) => norm(j.category) === "offer");
  if (offer) {
    return {
      status: offer.step || "Offer",
      category: "Offer",
      statusSource: "derived",
      statusDate: offer.received,
    };
  }

  const stage = byRecent.find((j) => isInterviewStage(j.category));
  // Cancelled after the last invitation, and nothing rescheduled.
  const cancel = byRecent.find(isCancellation);
  if (cancel && !earliestUpcoming(jobs) && (!stage || newestFirst(cancel, stage) < 0)) {
    return {
      status: cancel.step || "Interview canceled",
      category: "Other",
      statusSource: "derived",
      statusDate: cancel.received,
    };
  }
  // The last interview is over and no email has arrived since → the ball is
  // in the company's court, whatever the invitation said.
  const past = earliestUpcoming(jobs) ? undefined : lastPastInterview(jobs);
  if (stage && past && toWallClockMs(new Date(stage.received)) <= wallClockMs(past.interviewDateTime)) {
    return {
      status: "Awaiting feedback",
      category: "Progress",
      statusSource: "derived",
      statusDate: past.received,
      awaitingAfter: past.step || "Interview",
    };
  }
  if (stage) {
    const progress = norm(stage.category) === "progress";
    return {
      status: stage.step || (progress ? "In progress" : "Interview"),
      category: progress ? "Progress" : "Invitation",
      statusSource: "derived",
      statusDate: stage.received,
    };
  }

  const upcoming = earliestUpcoming(jobs);
  if (upcoming) {
    return {
      status: "Interview scheduled",
      category: "Invitation",
      statusSource: "derived",
      statusDate: jobs.find((j) => j.interviewDateTime === upcoming)?.received ?? "",
    };
  }

  return {
    status: latest?.status || latest?.step || "Applied",
    category: latest?.category || "Other",
    statusSource: "derived",
    statusDate: latest?.received ?? "",
  };
}

export function makePosition(
  company: string,
  role: string,
  jobs: Job[],
  group: Pick<Position, "groupKey" | "memberKeys" | "mergedFrom"> = {
    groupKey: norm(jobs[0]?.companyKey || company),
    memberKeys: [],
    mergedFrom: [],
  },
): Position {
  const byRecent = [...jobs].sort(newestFirst);
  const latest = byRecent[0];
  const lastUpdate = latest?.received || "";
  const live = withLiveTimes(jobs); // cancelled slots never show as interviews
  const nextInterview = pickInterview(live);
  const derived = derivePositionState(jobs);
  const pos: Position = {
    // Include the latest thread id so two segments of one company (e.g.
    // applied → rejected → re-applied to the same role) never collide.
    key: `${group.groupKey}|${norm(role)}|${latest?.threadId ?? ""}`,
    company,
    role: role || "—",
    status: derived.status,
    category: derived.category,
    statusSource: derived.statusSource,
    statusDate: derived.statusDate,
    summary: latest?.summary || "",
    lastUpdate,
    nextInterview,
    interviewPast: !!nextInterview && !isUpcoming(nextInterview),
    awaitingAfter: derived.awaitingAfter ?? "",
    rounds: jobs.length,
    stale: false,
    latestThreadId: latest?.threadId || "",
    latestMessageId: latest?.messageId || "",
    link: byRecent.find((j) => j.link)?.link || "",
    // Prefer the interviewer named on the upcoming interview's email; else the most recent.
    interviewer:
      (nextInterview &&
        live.find((j) => j.interviewDateTime === nextInterview && j.interviewer)?.interviewer) ||
      byRecent.find((j) => j.interviewer)?.interviewer ||
      "",
    ...group,
    jobs: byRecent,
  };
  pos.stale = !isTerminal(pos) && daysSince(lastUpdate) > STALE_DAYS;
  return pos;
}

/** Most frequent non-"Unknown" company name in a group (so a recruiter's
 *  personal name never wins the position label). Names from `preferred` rows
 *  (the merge target's own emails) win over names folded in from elsewhere. */
function bestCompanyName(group: Job[], preferred: (j: Job) => boolean = () => true): string {
  const pick = (rows: Job[]) => {
    const counts = new Map<string, number>();
    for (const j of rows) {
      const name = (j.company || "").trim();
      if (!name || name.toLowerCase() === "unknown") continue;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    let best = "";
    let bestN = 0;
    for (const [name, n] of counts) {
      if (n > bestN) {
        bestN = n;
        best = name;
      }
    }
    return best;
  };
  return (
    pick(group.filter(preferred)) ||
    pick(group) ||
    group.find((j) => j.company?.trim())?.company?.trim() ||
    "Unknown"
  );
}

// A segment's role label = the most-specific real role (largest word-set),
// tie-broken by frequency then recency; "" if the segment has no real title.
function pickSegmentRole(jobs: Job[]): string {
  const real = jobs.filter((j) => isRealRole(j.role));
  if (!real.length) return "";
  const freq = new Map<string, number>();
  for (const j of real) freq.set(norm(j.role), (freq.get(norm(j.role)) ?? 0) + 1);
  return [...real].sort((a, b) => {
    const t = roleTokens(b.role).size - roleTokens(a.role).size;
    if (t) return t;
    const f = (freq.get(norm(b.role)) ?? 0) - (freq.get(norm(a.role)) ?? 0);
    if (f) return f;
    return (b.received || "").localeCompare(a.received || "");
  })[0].role.trim();
}

/** Follows manual-merge aliases from `key` to its final company (cycle-safe). */
export function resolveAlias(key: string, aliases: Map<string, string>): string {
  let k = key;
  const seen = new Set<string>();
  while (aliases.has(k) && !seen.has(k)) {
    seen.add(k);
    k = aliases.get(k)!;
  }
  return k;
}

/**
 * Group events into positions: one card per company, split at each rejection.
 * Hidden rows are dropped; manual merges (aliases) are applied both to each
 * row's key and to the fuzzy-merged canonical key, so a merge sticks even as
 * the group's dominant spelling shifts with new mail.
 */
export function buildPositions(allJobs: Job[], aliasList: Alias[] = []): Position[] {
  const aliases = new Map(aliasList.map((a) => [a.fromKey, a.toKey]));
  const jobs = allJobs.filter((j) => !isHidden(j));
  const rowKey = new Map<Job, string>();
  for (const j of jobs) rowKey.set(j, groupKeyFor(j));

  const byCompany = new Map<string, Job[]>();
  for (const j of jobs) {
    const k = resolveAlias(rowKey.get(j)!, aliases);
    const arr = byCompany.get(k) ?? [];
    arr.push(j);
    byCompany.set(k, arr);
  }

  // Merge keys that are AI spelling variants of one company (e.g. appflyer ↔
  // appsflyer). Bigger groups win the canonical key (see sameCompany).
  const ordered = [...byCompany.entries()].sort((a, b) => b[1].length - a[1].length);
  const merged = new Map<string, Job[]>();
  for (const [key, group] of ordered) {
    let canonical = key;
    if (key !== "unknown") {
      for (const existing of merged.keys()) {
        if (sameCompany(existing, key)) {
          canonical = existing;
          break;
        }
      }
    }
    canonical = resolveAlias(canonical, aliases);
    const arr = merged.get(canonical) ?? [];
    arr.push(...group);
    merged.set(canonical, arr);
  }

  const positions: Position[] = [];
  for (const [groupKey, group] of merged) {
    const companyName = bestCompanyName(group, (j) => rowKey.get(j) === groupKey);
    const members = new Map<string, string>();
    for (const j of group) {
      const k = rowKey.get(j)!;
      if (!members.has(k) || members.get(k)?.toLowerCase() === "unknown") members.set(k, j.company);
    }
    const meta = {
      groupKey,
      memberKeys: [...members].map(([key, name]) => ({ key, name })),
      mergedFrom: aliasList.filter((a) => resolveAlias(a.toKey, aliases) === groupKey),
    };

    // One card per company by default. Walk events oldest→newest and close a
    // segment after each rejection, so activity that arrives after a rejection
    // (a later re-application to the same company) starts a fresh card.
    const chronological = [...group].sort((a, b) =>
      (a.received || "").localeCompare(b.received || ""),
    );
    // A segment made ONLY of rejections (a follow-up reply quoting the
    // rejection, a re-sent notice) isn't a new application — fold it into the
    // segment it follows instead of opening another closed card.
    const segments: Job[][] = [];
    let segment: Job[] = [];
    for (const j of chronological) {
      segment.push(j);
      if (isRejectedEvent(j)) {
        if (segments.length && segment.every(isRejectedEvent)) segments[segments.length - 1].push(...segment);
        else segments.push(segment);
        segment = [];
      }
    }
    if (segment.length) segments.push(segment);
    for (const seg of segments) {
      positions.push(makePosition(companyName, pickSegmentRole(seg), seg, meta));
    }
  }

  // Soonest interview first, then most recent activity.
  return positions.sort(byNextInterview);
}

/** Upcoming interviews soonest first; past/no interview after, latest activity first. */
function byNextInterview(a: Position, b: Position): number {
  const at = (p: Position) => (p.nextInterview && !p.interviewPast ? wallClockMs(p.nextInterview) : Infinity);
  const ai = at(a);
  const bi = at(b);
  if (ai !== bi) return ai - bi;
  return (b.lastUpdate || "").localeCompare(a.lastUpdate || "");
}

export type SortKey = "status" | "interview" | "recent" | "company";

/**
 * Pipeline stage for the "status" sort — what needs the candidate's attention
 * first: 0 offer · 1 upcoming interview · 2 other interview-stage positions ·
 * 3 applied / no reply · 4 anything else open · 5 closed (rejected/withdrawn).
 */
export function stageRank(p: Position): number {
  if (isTerminal(p) && norm(p.category) !== "offer") return 5;
  if (norm(p.category) === "offer") return 0;
  if (p.nextInterview && !p.interviewPast) return 1;
  if (isInterviewStage(p.category) || norm(p.status) === "interviewing") return 2;
  if (norm(p.category) === "applied") return 3;
  return 4;
}

export function sortPositions(list: Position[], by: SortKey): Position[] {
  const arr = [...list];
  if (by === "status") {
    return arr.sort((a, b) => {
      const r = stageRank(a) - stageRank(b);
      if (r) return r;
      // Upcoming interviews: soonest first. Everything else: latest activity first.
      if (stageRank(a) === 1) return wallClockMs(a.nextInterview) - wallClockMs(b.nextInterview);
      return (b.lastUpdate || "").localeCompare(a.lastUpdate || "");
    });
  }
  if (by === "company") return arr.sort((a, b) => a.company.localeCompare(b.company));
  if (by === "recent")
    return arr.sort((a, b) => (b.lastUpdate || "").localeCompare(a.lastUpdate || ""));
  return arr.sort(byNextInterview);
}
