import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/** Config reads env at import time, so load the modules fresh per password. */
async function load(password: string, nodeEnv = "production") {
  vi.resetModules();
  vi.stubEnv("DASHBOARD_PASSWORD", password);
  vi.stubEnv("CRON_SECRET", "cron-secret");
  vi.stubEnv("NODE_ENV", nodeEnv);
  const session = await import("@/lib/session");
  const { proxy } = await import("@/proxy");
  const { POST } = await import("@/app/api/login/route");
  const visit = (path: string, cookie?: string) =>
    proxy(
      new NextRequest(`https://app.test${path}`, {
        headers: cookie ? { cookie: `${session.SESSION_COOKIE}=${cookie}` } : {},
      }),
    );
  const login = (value: string) =>
    POST(
      new NextRequest("https://app.test/api/login", {
        method: "POST",
        body: new URLSearchParams({ password: value }),
      }),
    );
  return { ...session, visit, login };
}
const passed = (res: Response) => res.headers.get("x-middleware-next") === "1";

beforeEach(() => void vi.useRealTimers());
afterEach(() => void vi.unstubAllEnvs());

describe("session cookie", () => {
  it("accepts its own token, rejects tampered, expired and malformed ones", async () => {
    const s = await load("pw");
    const token = s.createSession();
    const [expiry, sig] = token.split(".");
    expect(s.isValidSession(token)).toBe(true);
    expect(s.isValidSession(`${Number(expiry) + 1}.${sig}`)).toBe(false);
    expect(s.isValidSession(token, Date.now() + (s.SESSION_SECONDS + 1) * 1000)).toBe(false);
    for (const bad of [undefined, "", ".", expiry, `${token}.x`, `NaN.${sig}`]) {
      expect(s.isValidSession(bad)).toBe(false);
    }
  });

  it("changing the password invalidates old sessions", async () => {
    const token = (await load("old")).createSession();
    expect((await load("new")).isValidSession(token)).toBe(false);
  });
});

describe("proxy", () => {
  it.each(["/api/jobs", "/api/jobs/x", "/api/rows", "/api/rows/725", "/api/aliases", "/api/some-new-route"])(
    "%s → 401 without a session, allowed with one",
    async (path) => {
      const s = await load("pw");
      expect(s.visit(path).status).toBe(401);
      expect(passed(s.visit(path, s.createSession()))).toBe(true);
    },
  );

  it.each(["/", "/api/auth/google", "/api/auth/callback"])("%s → login page", async (path) => {
    const res = (await load("pw")).visit(path);
    expect(res.headers.get("location")).toBe("https://app.test/login");
  });

  it.each(["/login", "/api/login", "/api/health", "/api/cron/poll", "/api/admin/reprocess"])(
    "%s stays reachable",
    async (path) => expect(passed((await load("pw")).visit(path))).toBe(true),
  );

  it("no password configured: locked in production, open in local dev", async () => {
    expect((await load("")).visit("/api/jobs").status).toBe(401);
    expect(passed((await load("", "development")).visit("/api/jobs"))).toBe(true);
  });
});

describe("login", () => {
  it("right password → secure cookie that opens the dashboard", async () => {
    const s = await load("pw");
    const res = await s.login("pw");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://app.test/");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(passed(s.visit("/", res.cookies.get(s.SESSION_COOKIE)?.value))).toBe(true);
  });

  it("wrong password, or none configured → no cookie", async () => {
    const wrong = await (await load("pw")).login("nope");
    expect(wrong.headers.get("location")).toContain("error=wrong");
    expect(wrong.headers.get("set-cookie")).toBeNull();
    const unset = await (await load("")).login("");
    expect(unset.headers.get("location")).toContain("error=setup");
    expect(unset.headers.get("set-cookie")).toBeNull();
  });
});
