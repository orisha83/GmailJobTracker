import { afterEach, describe, it, expect, vi } from "vitest";
import { buildPositions, derivePositionState, type Job } from "./positions";

/** Row builder. Auto rows always have status === step (like ingestion writes
 *  them); pass `status` explicitly to simulate a manual override. */
function job(partial: Partial<Job>): Job {
  const step = partial.step ?? "Applied";
  return {
    received: "2026-07-01T09:00:00.000Z",
    company: "Acme",
    companyKey: "acme",
    role: "Product Manager",
    category: "Applied",
    interviewDateTime: "",
    summary: "",
    source: "rule",
    threadId: "t1",
    link: "",
    interviewer: "",
    messageId: "m1",
    ...partial,
    step,
    status: partial.status ?? step,
  };
}

const FUTURE = "2099-07-06T12:00:00";

describe("derivePositionState — stage-aware status", () => {
  it("keeps the interview step when an ack arrives AFTER the invitation (Kela bug)", () => {
    const s = derivePositionState([
      job({ messageId: "m1", received: "2026-06-20T09:00:00.000Z", category: "Applied", step: "Applied" }),
      job({
        messageId: "m2",
        received: "2026-06-25T09:00:00.000Z",
        category: "Invitation",
        step: "HR screen",
        interviewDateTime: FUTURE,
      }),
      job({ messageId: "m3", received: "2026-07-01T09:00:00.000Z", category: "Applied", step: "Applied" }),
    ]);
    expect(s.status).toBe("HR screen");
    expect(s.category).toBe("Invitation");
    expect(s.statusSource).toBe("derived");
  });

  it("uses the LATEST invitation's step when several rounds exist", () => {
    const s = derivePositionState([
      job({ messageId: "m1", received: "2026-06-20T09:00:00.000Z", category: "Invitation", step: "HR screen" }),
      job({ messageId: "m2", received: "2026-06-28T09:00:00.000Z", category: "Invitation", step: "VP interview" }),
      job({ messageId: "m3", received: "2026-07-01T09:00:00.000Z", category: "Other", step: "Update" }),
    ]);
    expect(s.status).toBe("VP interview");
  });

  it("a genuine Offer survives a later ack/update", () => {
    const s = derivePositionState([
      job({ messageId: "m1", received: "2026-06-25T09:00:00.000Z", category: "Offer", step: "Offer" }),
      job({ messageId: "m2", received: "2026-07-01T09:00:00.000Z", category: "Other", step: "Update" }),
    ]);
    expect(s.status).toBe("Offer");
    expect(s.category).toBe("Offer");
  });

  it("a rejection is terminal regardless of other rows", () => {
    const s = derivePositionState([
      job({ messageId: "m1", received: "2026-06-25T09:00:00.000Z", category: "Invitation", step: "HR screen" }),
      job({ messageId: "m2", received: "2026-07-01T09:00:00.000Z", category: "Rejection", step: "Rejected" }),
    ]);
    expect(s.status).toBe("Rejected");
    expect(s.category).toBe("Rejection");
  });

  it("shows 'Interview scheduled' when an upcoming time exists without an Invitation row", () => {
    const s = derivePositionState([
      job({
        messageId: "m1",
        category: "Applied",
        step: "Applied",
        interviewDateTime: FUTURE,
      }),
    ]);
    expect(s.status).toBe("Interview scheduled");
    expect(s.category).toBe("Invitation");
  });

  it("ack-only position stays Applied", () => {
    const s = derivePositionState([job({ category: "Applied", step: "Applied" })]);
    expect(s.status).toBe("Applied");
    expect(s.category).toBe("Applied");
  });

  it("a past interview time alone does not fake an upcoming interview", () => {
    const s = derivePositionState([
      job({ category: "Applied", step: "Applied", interviewDateTime: "2020-01-01T10:00:00" }),
    ]);
    expect(s.status).toBe("Applied");
  });
});

describe("derivePositionState — manual override precedence", () => {
  it("manual status on the latest row wins", () => {
    const s = derivePositionState([
      job({ messageId: "m1", received: "2026-06-25T09:00:00.000Z", category: "Invitation", step: "HR screen" }),
      job({
        messageId: "m2",
        received: "2026-07-01T09:00:00.000Z",
        category: "Applied",
        step: "Applied",
        status: "Interviewing", // user override on the latest row
      }),
    ]);
    expect(s.status).toBe("Interviewing");
    expect(s.category).toBe("Invitation");
    expect(s.statusSource).toBe("manual");
  });

  it("newer email evidence supersedes a manual override on an OLDER row", () => {
    const s = derivePositionState([
      job({
        messageId: "m1",
        received: "2026-06-25T09:00:00.000Z",
        category: "Applied",
        step: "Applied",
        status: "Interviewing", // stale manual override
      }),
      job({
        messageId: "m2",
        received: "2026-07-01T09:00:00.000Z",
        category: "Invitation",
        step: "VP interview",
      }),
    ]);
    expect(s.status).toBe("VP interview");
    expect(s.statusSource).toBe("derived");
  });

  it("manual terminal status (Withdrawn) sticks even on an older row", () => {
    const s = derivePositionState([
      job({
        messageId: "m1",
        received: "2026-06-25T09:00:00.000Z",
        category: "Applied",
        step: "Applied",
        status: "Withdrawn",
      }),
    ]);
    expect(s.status).toBe("Withdrawn");
    expect(s.statusSource).toBe("manual");
  });
});

describe("buildPositions — distinct companies sharing a brand prefix (Papaya)", () => {
  it("keeps Papaya Gaming and Papaya Global separate; one's rejection can't close the other", () => {
    const rows = [
      job({
        messageId: "pg1",
        threadId: "t-global",
        company: "Papaya Global",
        companyKey: "papayaglobal",
        role: "Director - Product Management",
        received: "2026-07-01T09:00:00.000Z",
        category: "Invitation",
        step: "Hiring manager interview",
        interviewDateTime: FUTURE,
      }),
      job({
        messageId: "gm1",
        threadId: "t-gaming",
        company: "Papaya Gaming",
        companyKey: "papaya",
        role: "Senior Product Manager",
        received: "2026-07-04T09:00:00.000Z",
      }),
      job({
        messageId: "gm2",
        threadId: "t-gaming2",
        company: "Papaya Gaming",
        companyKey: "papaya",
        role: "Senior Product Manager",
        received: "2026-07-06T09:00:00.000Z",
        category: "Rejection",
        step: "Rejected",
      }),
    ];
    const positions = buildPositions(rows);
    expect(positions).toHaveLength(2);
    const global = positions.find((p) => p.company === "Papaya Global");
    const gaming = positions.find((p) => p.company === "Papaya Gaming");
    expect(global?.status).toBe("Hiring manager interview");
    expect(global?.nextInterview).toBe(FUTURE);
    expect(gaming?.status).toBe("Rejected");
  });

  it("still merges one-edit spelling variants of the same company", () => {
    const positions = buildPositions([
      job({ messageId: "a1", threadId: "t1", company: "AppFlyer", companyKey: "appflyer" }),
      job({
        messageId: "a2",
        threadId: "t2",
        company: "AppsFlyer",
        companyKey: "appsflyer",
        received: "2026-07-02T09:00:00.000Z",
      }),
    ]);
    expect(positions).toHaveLength(1);
  });

  it("still merges specific-enough containment keys (7+ chars)", () => {
    const positions = buildPositions([
      job({ messageId: "s1", threadId: "t1", company: "Transmit", companyKey: "transmitsecurity" }),
      job({
        messageId: "s2",
        threadId: "t2",
        company: "Transmit Security",
        companyKey: "transmit",
        received: "2026-07-02T09:00:00.000Z",
      }),
    ]);
    expect(positions).toHaveLength(1);
  });
});

describe("buildPositions — segmentation still works with derived status", () => {
  it("splits a company card at a rejection; a later re-apply starts fresh", () => {
    const rows = [
      job({ messageId: "m1", threadId: "t1", received: "2026-05-01T09:00:00.000Z" }),
      job({
        messageId: "m2",
        threadId: "t1",
        received: "2026-05-10T09:00:00.000Z",
        category: "Rejection",
        step: "Rejected",
      }),
      job({ messageId: "m3", threadId: "t2", received: "2026-06-20T09:00:00.000Z" }),
    ];
    const positions = buildPositions(rows);
    expect(positions).toHaveLength(2);
    const statuses = positions.map((p) => p.status).sort();
    expect(statuses).toEqual(["Applied", "Rejected"]);
  });

  it("exposes latestMessageId for the manual-override PATCH target", () => {
    const positions = buildPositions([
      job({ messageId: "m1", received: "2026-06-20T09:00:00.000Z" }),
      job({ messageId: "m2", received: "2026-07-01T09:00:00.000Z" }),
    ]);
    expect(positions[0].latestMessageId).toBe("m2");
  });

  it("surfaces the upcoming interview drawn from an older email", () => {
    const positions = buildPositions([
      job({
        messageId: "m1",
        received: "2026-06-25T09:00:00.000Z",
        category: "Invitation",
        step: "HR screen",
        interviewDateTime: FUTURE,
      }),
      job({ messageId: "m2", received: "2026-07-01T09:00:00.000Z" }),
    ]);
    expect(positions[0].nextInterview).toBe(FUTURE);
    expect(positions[0].status).toBe("HR screen");
  });
});

describe("buildPositions — company identity, merges, hidden emails", () => {
  const applied = job({
    messageId: "a1",
    company: "Armis",
    companyKey: "armis",
    received: "2026-07-01T09:00:00.000Z",
  });
  const rejected = job({
    messageId: "a2",
    company: "Armis Security",
    companyKey: "armissecurity",
    category: "Rejection",
    step: "Rejected",
    received: "2026-07-10T09:00:00.000Z",
  });

  it("suffix variants share one card, so the rejection closes the application", () => {
    const ps = buildPositions([applied, rejected]);
    expect(ps).toHaveLength(1);
    expect(ps[0].status).toBe("Rejected");
    expect(["Armis", "Armis Security"]).toContain(ps[0].company); // tie → either name
  });

  it("a manual merge folds an orphan rejection (recruiter's name) into the application", () => {
    const orphan = job({
      messageId: "g2",
      company: "Tamar Dekel Romano",
      companyKey: "tamardekelromano",
      category: "Rejection",
      step: "Rejected",
      received: "2026-07-10T09:00:00.000Z",
    });
    const gong = job({ messageId: "g1", company: "Gong", companyKey: "gong" });

    expect(buildPositions([gong, orphan])).toHaveLength(2);

    const merged = buildPositions(
      [gong, orphan],
      [{ fromKey: "tamardekelromano", toKey: "gong", fromName: "Tamar Dekel Romano" }],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].company).toBe("Gong"); // the target's name wins
    expect(merged[0].status).toBe("Rejected");
    expect(merged[0].mergedFrom.map((a) => a.fromKey)).toEqual(["tamardekelromano"]);
    expect(merged[0].jobs.map((j) => j.messageId)).toEqual(["g2", "g1"]);
  });

  it("follows alias chains and survives cycles", () => {
    const a = job({ messageId: "1", company: "Alpha", companyKey: "alpha" });
    const b = job({ messageId: "2", company: "Bravo", companyKey: "bravo" });
    const c = job({ messageId: "3", company: "Charlie", companyKey: "charlie" });
    const chain = buildPositions(
      [a, b, c],
      [
        { fromKey: "alpha", toKey: "bravo", fromName: "Alpha" },
        { fromKey: "bravo", toKey: "charlie", fromName: "Bravo" },
      ],
    );
    expect(chain).toHaveLength(1);
    expect(chain[0].groupKey).toBe("charlie");
    const cycle = buildPositions(
      [a, b],
      [
        { fromKey: "alpha", toKey: "bravo", fromName: "Alpha" },
        { fromKey: "bravo", toKey: "alpha", fromName: "Bravo" },
      ],
    );
    expect(cycle.length).toBeGreaterThan(0); // no infinite loop
  });

  it("hidden emails are dropped from cards (and a fully hidden company disappears)", () => {
    const junk = job({ messageId: "n1", company: "Various", companyKey: "various", status: "Hidden" });
    const ps = buildPositions([applied, junk]);
    expect(ps.map((p) => p.company)).toEqual(["Armis"]);
  });

  it("a hidden false rejection no longer closes the position", () => {
    const ps = buildPositions([applied, { ...rejected, status: "Hidden" }]);
    expect(ps).toHaveLength(1);
    expect(ps[0].status).toBe("Applied");
  });

  it("memberKeys lists every row key folded into the card (merge source set)", () => {
    const ps = buildPositions([
      job({ messageId: "1", company: "AppsFlyer", companyKey: "appsflyer" }),
      job({ messageId: "2", company: "AppFlyer", companyKey: "appflyer" }),
    ]);
    expect(ps).toHaveLength(1);
    expect(ps[0].memberKeys.map((m) => m.key).sort()).toEqual(["appflyer", "appsflyer"]);
  });
});

describe("sortPositions — status (interviews first)", () => {
  it("offer → upcoming interview (soonest first) → interview stage → applied → closed", async () => {
    const { sortPositions } = await import("./positions");
    const ps = buildPositions([
      job({ messageId: "1", company: "Closed", companyKey: "closed", category: "Rejection", step: "Rejected" }),
      job({ messageId: "2", company: "Silent", companyKey: "silent", received: "2026-07-05T00:00:00.000Z" }),
      job({ messageId: "3", company: "Later", companyKey: "later", category: "Invitation", step: "VP interview", interviewDateTime: "2099-02-01T10:00:00" }),
      job({ messageId: "4", company: "Soon", companyKey: "soon", category: "Invitation", step: "HR screen", interviewDateTime: "2099-01-01T10:00:00" }),
      job({ messageId: "5", company: "Undated", companyKey: "undated", category: "Invitation", step: "Recruiter call" }),
      job({ messageId: "6", company: "Offered", companyKey: "offered", category: "Offer", step: "Offer" }),
    ]);
    expect(sortPositions(ps, "status").map((p) => p.company)).toEqual([
      "Offered",
      "Soon",
      "Later",
      "Undated",
      "Silent",
      "Closed",
    ]);
  });
});

it("back-to-back rejections stay on one closed card (Houzz reply quoting the rejection)", () => {
  const ps = buildPositions([
    job({ messageId: "1", company: "Houzz", companyKey: "houzz", received: "2026-07-01T00:00:00.000Z", category: "Invitation", step: "HR screen" }),
    job({ messageId: "2", company: "Houzz", companyKey: "houzz", received: "2026-07-10T00:00:00.000Z", category: "Rejection", step: "Rejected" }),
    job({ messageId: "3", company: "Houzz", companyKey: "houzz", received: "2026-07-11T00:00:00.000Z", category: "Rejection", step: "Rejected" }),
    job({ messageId: "4", company: "Houzz", companyKey: "houzz", received: "2026-08-01T00:00:00.000Z", category: "Applied", step: "Applied" }),
  ]);
  expect(ps).toHaveLength(2); // the closed process + the new application
  expect(ps.find((p) => p.status === "Rejected")?.rounds).toBe(3);
});

describe("interviews that already happened (Webbing, Blocks)", () => {
  // 2026-12-29 13:38 in Jerusalem (UTC+2).
  const NOW = new Date("2026-12-29T11:38:00.000Z");
  afterEach(() => void vi.useRealTimers());
  const at = () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  };
  const webbing = [
    job({ messageId: "a", received: "2026-12-15T10:16:12.000Z", category: "Invitation", step: "Talent Team chat" }),
    // The generic twin of the confirmation — same second, and (via its invite) the same time.
    job({ messageId: "b", received: "2026-12-28T06:40:18.000Z", category: "Invitation", step: "Interview", interviewDateTime: "2026-12-28 10:00:00" }),
    job({
      messageId: "c",
      received: "2026-12-28T06:40:18.000Z",
      category: "Invitation",
      step: "Hiring manager interview",
      interviewDateTime: "2026-12-28 10:00:00",
      interviewer: "Yuley Eldar",
    }),
  ];

  it("a past interview with no newer email → Awaiting feedback after that round", () => {
    at();
    const [p] = buildPositions(webbing);
    expect(p.status).toBe("Awaiting feedback");
    expect(p.category).toBe("Progress");
    expect(p.awaitingAfter).toBe("Hiring manager interview");
    expect(p.interviewPast).toBe(true);
    expect(p.nextInterview).toBe("2026-12-28 10:00:00"); // still shown, as "Last:"
  });

  it("an interview under way still counts as next (within the hour after it starts)", () => {
    at();
    const [p] = buildPositions([
      job({ category: "Invitation", step: "Onsite interview", interviewDateTime: "2026-12-29 13:00:00" }),
    ]);
    expect(p.interviewPast).toBe(false);
    expect(p.status).toBe("Onsite interview");
  });

  it("an email after the interview (next round to schedule) wins over Awaiting feedback", () => {
    at();
    const [p] = buildPositions([
      ...webbing,
      job({ messageId: "d", received: "2026-12-29T09:00:00.000Z", category: "Invitation", step: "VP interview" }),
    ]);
    expect(p.status).toBe("VP interview");
    expect(p.awaitingAfter).toBe("");
  });

  it("a later upcoming round shows as next, not Awaiting feedback", () => {
    at();
    const [p] = buildPositions([
      ...webbing,
      job({ messageId: "e", received: "2026-12-28T12:00:00.000Z", category: "Invitation", step: "CEO interview", interviewDateTime: "2027-01-04 10:00:00" }),
    ]);
    expect(p.status).toBe("CEO interview");
    expect(p.interviewPast).toBe(false);
  });

  it("a rejection still beats Awaiting feedback", () => {
    at();
    const [p] = buildPositions([
      ...webbing,
      job({ messageId: "f", received: "2026-12-29T08:00:00.000Z", category: "Rejection", step: "Rejected" }),
    ]);
    expect(p.status).toBe("Rejected");
  });

  it("same-second emails: the one with the interview time names the round", () => {
    at();
    const [p] = buildPositions(webbing.map((j) => (j.messageId === "c" ? { ...j, interviewDateTime: "2027-01-01 10:00:00" } : j)));
    expect(p.status).toBe("Hiring manager interview");
  });

  it("past interviews sort after upcoming ones", async () => {
    at();
    const { sortPositions } = await import("./positions");
    const ps = buildPositions([
      ...webbing,
      job({ messageId: "g", company: "Guesty", companyKey: "guesty", category: "Invitation", step: "Hiring manager interview", interviewDateTime: "2026-12-29 14:00:00" }),
    ]);
    expect(sortPositions(ps, "interview").map((p) => p.company)).toEqual(["Guesty", "Acme"]);
    expect(sortPositions(ps, "status").map((p) => p.company)).toEqual(["Guesty", "Acme"]);
  });
});

describe("cancelled interviews", () => {
  const NOW = new Date("2026-12-29T11:38:00.000Z");
  afterEach(() => void vi.useRealTimers());
  const at = () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  };
  const invite = job({
    messageId: "i",
    received: "2026-12-20T09:00:00.000Z",
    category: "Invitation",
    step: "Phone interview",
    interviewDateTime: "2027-01-05T10:00:00",
  });
  const cancel = (p: Partial<Job> = {}) =>
    job({ messageId: "c", received: "2026-12-22T09:00:00.000Z", category: "Other", step: "Interview canceled", ...p });

  it("a cancellation naming the slot clears it; card says Interview canceled", () => {
    at();
    const [p] = buildPositions([invite, cancel({ interviewDateTime: "2027-01-05T10:00:00" })]);
    expect(p.nextInterview).toBe("");
    expect(p.status).toBe("Interview canceled");
  });

  it("a cancellation naming no time clears every slot still ahead (Pango, Tavily)", () => {
    at();
    const [p] = buildPositions([invite, cancel()]);
    expect(p.nextInterview).toBe("");
    expect(p.status).toBe("Interview canceled");
  });

  it("a reschedule after the cancellation stands (Webbing)", () => {
    at();
    const [p] = buildPositions([
      invite,
      cancel({ interviewDateTime: "2027-01-05T10:00:00" }),
      job({ messageId: "r", received: "2026-12-22T09:01:00.000Z", category: "Invitation", step: "Phone interview", interviewDateTime: "2027-01-07T12:00:00" }),
    ]);
    expect(p.nextInterview).toBe("2027-01-07T12:00:00");
    expect(p.status).toBe("Phone interview");
  });

  it("cancelling one round keeps an interview that already happened", () => {
    at();
    const [p] = buildPositions([
      job({ messageId: "h", received: "2026-12-01T09:00:00.000Z", category: "Invitation", step: "HR screen", interviewDateTime: "2026-12-03T10:00:00" }),
      invite,
      cancel({ interviewDateTime: "2027-01-05T10:00:00" }),
    ]);
    expect(p.nextInterview).toBe("2026-12-03T10:00:00");
    expect(p.interviewPast).toBe(true);
    expect(p.status).toBe("Interview canceled");
  });

  it("a cancellation that only names another slot leaves this one", () => {
    at();
    const [p] = buildPositions([invite, cancel({ interviewDateTime: "2027-01-02T09:00:00" })]);
    expect(p.nextInterview).toBe("2027-01-05T10:00:00");
    expect(p.status).toBe("Phone interview");
  });

  it("a rejection is never read as a cancellation", async () => {
    const { isCancellation } = await import("./positions");
    expect(isCancellation({ category: "Rejection", step: "Interview cancelled" })).toBe(false);
    expect(isCancellation({ category: "Other", step: "Interview cancelled" })).toBe(true);
  });
});
