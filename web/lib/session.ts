/**
 * Dashboard login: one password (DASHBOARD_PASSWORD), one signed cookie.
 * Single-user, so there is no session store — the cookie is "<expiry>.<HMAC>".
 * The password is part of the signing key: changing it logs every device out.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { config } from "@/lib/config";

export const SESSION_COOKIE = "jt_session";
export const SESSION_SECONDS = 90 * 24 * 60 * 60;

const sha = (s: string) => createHash("sha256").update(s).digest();
/** Constant-time string compare (hashing first equalizes the lengths). */
const safeEqual = (a: string, b: string) => timingSafeEqual(sha(a), sha(b));

function sign(expiry: string): string {
  const key = `${config.cronSecret}\n${config.dashboardPassword}`;
  return createHmac("sha256", key).update(`dashboard-session:${expiry}`).digest("base64url");
}

export function checkPassword(input: string): boolean {
  return config.dashboardPassword !== "" && safeEqual(input, config.dashboardPassword);
}

export function createSession(nowMs = Date.now()): string {
  const expiry = String(Math.floor(nowMs / 1000) + SESSION_SECONDS);
  return `${expiry}.${sign(expiry)}`;
}

export function isValidSession(token: string | undefined, nowMs = Date.now()): boolean {
  if (!token || config.dashboardPassword === "") return false;
  const [expiry, signature, ...rest] = token.split(".");
  if (!signature || rest.length > 0 || !/^\d{1,12}$/.test(expiry)) return false;
  return safeEqual(signature, sign(expiry)) && Number(expiry) * 1000 > nowMs;
}
