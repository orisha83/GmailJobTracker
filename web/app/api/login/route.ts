import { NextRequest, NextResponse } from "next/server";
import { config } from "@/lib/config";
import { SESSION_COOKIE, SESSION_SECONDS, checkPassword, createSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Slows password guessing; unnoticeable on a typo. */
const FAILURE_DELAY_MS = 1000;

/** Plain form POST from /login → session cookie + redirect (no client JS). */
export async function POST(request: NextRequest) {
  // 303: the browser follows with a GET.
  const go = (path: string) => NextResponse.redirect(new URL(path, request.url), 303);

  if (!config.dashboardPassword) return go("/login?error=setup");

  const form = await request.formData().catch(() => null);
  const password = form?.get("password");
  if (typeof password !== "string" || !checkPassword(password)) {
    await new Promise((r) => setTimeout(r, FAILURE_DELAY_MS));
    return go("/login?error=wrong");
  }

  const res = go("/");
  res.cookies.set(SESSION_COOKIE, createSession(), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    // Lax: links from the digest email still arrive logged in, but other sites
    // can't send writes with the cookie.
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_SECONDS,
  });
  return res;
}
