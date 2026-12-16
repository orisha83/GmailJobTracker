import { NextResponse, type NextRequest } from "next/server";
import { config as appConfig } from "@/lib/config";
import { SESSION_COOKIE, isValidSession } from "@/lib/session";

/**
 * Password gate for the whole app. Everything is private unless listed here, so
 * a new route is protected by default.
 *   /api/cron, /api/admin — machine callers; each checks CRON_SECRET itself
 *   /api/health           — setup status only, no data
 */
const PUBLIC_PATHS = new Set(["/login", "/api/login", "/api/health"]);
const PUBLIC_PREFIXES = ["/api/cron/", "/api/admin/"];

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (PUBLIC_PATHS.has(pathname) || PUBLIC_PREFIXES.some((p) => pathname.startsWith(p))) {
    return NextResponse.next();
  }
  // Local dev works without a password; anywhere else, no password = locked.
  if (process.env.NODE_ENV === "development" && !appConfig.dashboardPassword) {
    return NextResponse.next();
  }
  if (isValidSession(request.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.next();

  if (pathname.startsWith("/api/") && !pathname.startsWith("/api/auth/")) {
    return NextResponse.json({ ok: false, error: "Not logged in" }, { status: 401 });
  }
  return NextResponse.redirect(new URL("/login", request.url));
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
