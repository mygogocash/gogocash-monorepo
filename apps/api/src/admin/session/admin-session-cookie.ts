import type { CookieOptions } from 'express';

/**
 * Where the admin refresh credential lives once the admin panel is a static SPA
 * with no server of its own.
 *
 * These attributes are the security decision, so they live in one place with a
 * test pinning each one (admin-session-cookie.spec.ts) rather than inline at the
 * call site. To be explicit about what this does and does not buy: an httpOnly
 * cookie does NOT stop injected script from acting as the admin while the page
 * is open — nothing stored client-side does. It stops EXFILTRATION. Script
 * cannot read the value, so the session cannot be carried off the machine and
 * replayed later or from somewhere else.
 */
export const ADMIN_REFRESH_COOKIE = 'admin_refresh_token';

/**
 * Path-scoped: the browser attaches this cookie ONLY to the refresh and logout
 * calls. Every other admin request authenticates with the short-lived access
 * token in an Authorization header, so sending the refresh credential alongside
 * them would widen its exposure — and its presence in ordinary request logs —
 * for no benefit.
 */
export const ADMIN_REFRESH_COOKIE_PATH = '/admin/session';

/**
 * Matches the longest session the login flow will grant. The cookie expiring is
 * a backstop, not the control: `refreshAdminSession` re-reads the admin row on
 * every use, so a revoked or demoted admin is refused before this elapses.
 */
const ADMIN_REFRESH_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export type AdminCookie = {
  name: string;
  value: string;
  options: CookieOptions;
};

type CookieContext = {
  /**
   * Caller-supplied because localhost is not https and a hard-coded `true`
   * would silently drop the cookie in development, making the flow look broken.
   *
   * MUST be derived from server configuration only. Never infer it from a
   * request header (`X-Forwarded-Proto` and friends are attacker-supplied), or
   * a downgrade attack turns the cookie into a plaintext one.
   */
  secure: boolean;
};

function baseOptions(context: CookieContext): CookieOptions {
  return {
    httpOnly: true,
    secure: context.secure,
    // `strict` is viable here because the admin origin and the API origin are
    // the same SITE (both under the registrable domain), even though they are
    // different origins. SameSite is evaluated per-site, not per-origin.
    sameSite: 'strict',
    path: ADMIN_REFRESH_COOKIE_PATH,
  };
}

export function buildAdminRefreshCookie(
  token: string,
  context: CookieContext,
): AdminCookie {
  return {
    name: ADMIN_REFRESH_COOKIE,
    value: token,
    options: { ...baseOptions(context), maxAge: ADMIN_REFRESH_MAX_AGE_MS },
  };
}

/**
 * Name and path must match `buildAdminRefreshCookie` exactly. A mismatch leaves
 * the original cookie in place, so sign-out would report success while the
 * browser kept a working refresh credential — the worst possible outcome, since
 * the operator believes they are signed out.
 */
export function buildAdminRefreshClearCookie(
  context: CookieContext,
): AdminCookie {
  return {
    name: ADMIN_REFRESH_COOKIE,
    value: '',
    options: { ...baseOptions(context), maxAge: 0 },
  };
}
