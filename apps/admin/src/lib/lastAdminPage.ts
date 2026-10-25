/**
 * The local preview reopens the page it was left on (owner, 25 Oct 2026).
 *
 * The preview pane and every dev-server restart open the admin's front door,
 * which always sent the owner to Platform dashboard. On the local dev server
 * only, each page is saved in a cookie and the front door reopens it. The
 * live admin build keeps its front door on Platform dashboard.
 */

export const LAST_PAGE_COOKIE = "ggc_admin_last_page";
const THIRTY_DAYS_S = 30 * 24 * 60 * 60;
const HOME = "/dashboard";

/** Pages the front door never reopens: itself, sign-in and the API. */
const NEVER = [/^\/(\?|$)/, /^\/signin(\/|\?|$)/, /^\/api(\/|\?|$)/];

export function isLastPageResumeOn(
  // Named in full: Next inlines only `process.env.NODE_ENV` into the browser
  // bundle, where `process.env` itself is empty.
  env: { NODE_ENV?: string } = { NODE_ENV: process.env.NODE_ENV },
): boolean {
  return env.NODE_ENV === "development";
}

/** The saved page when it is an admin page on this site, else Platform dashboard. */
export function resumeAdminPath(saved: string | undefined): string {
  const path = saved?.trim() ?? "";
  // "//host" and "/\host" are read as another site by the browser.
  const onThisSite = path.startsWith("/") && !/^\/[/\\]/.test(path);
  return onThisSite && !NEVER.some((page) => page.test(path)) ? path : HOME;
}

export function lastPageCookie(path: string): string {
  return `${LAST_PAGE_COOKIE}=${encodeURIComponent(path)}; path=/; max-age=${THIRTY_DAYS_S}; samesite=lax`;
}
