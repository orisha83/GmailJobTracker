import type { Metadata } from "next";

export const metadata: Metadata = { title: "Log in — Job Inbox Tracker" };

const ERRORS: Record<string, string> = {
  wrong: "Wrong password. Try again.",
  setup: "No password is set up yet. Add DASHBOARD_PASSWORD to the environment and redeploy.",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  const { error } = await searchParams;
  const message = typeof error === "string" ? ERRORS[error] : undefined;

  return (
    <main className="flex flex-1 items-center justify-center px-4 py-12">
      <form
        action="/api/login"
        method="post"
        className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
      >
        <h1 className="text-xl font-bold tracking-tight text-slate-900">Job Inbox Tracker</h1>
        <label htmlFor="password" className="mt-5 block text-sm font-medium text-slate-700">
          Password
        </label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          autoFocus
          aria-invalid={message ? true : undefined}
          aria-describedby={message ? "login-error" : undefined}
          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-base text-slate-900 shadow-sm focus:border-slate-500 focus:outline-none"
        />
        {message && (
          <p id="login-error" role="alert" className="mt-2 text-sm text-rose-700">
            {message}
          </p>
        )}
        <button
          type="submit"
          className="mt-4 w-full rounded-lg bg-slate-900 px-3 py-2.5 text-base font-medium text-white hover:bg-slate-800"
        >
          Log in
        </button>
      </form>
    </main>
  );
}
