import {
  ADMIN_REFRESH_COOKIE,
  ADMIN_REFRESH_COOKIE_PATH,
  buildAdminRefreshCookie,
  buildAdminRefreshClearCookie,
} from './admin-session-cookie';

/**
 * The cookie policy IS the security decision, so it is pinned here rather than
 * left inline at the call site where a later edit could quietly relax it.
 *
 * The admin panel becomes a static SPA with no server of its own, so the
 * long-lived credential has to live in the browser. Putting it in an httpOnly
 * cookie does not stop an XSS from ACTING as the admin while the page is open —
 * nothing stored client-side does. What it stops is EXFILTRATION: script cannot
 * read the value, so an attacker cannot carry the session off the machine and
 * replay it later or elsewhere. That is the property being bought here, and the
 * reason each attribute below matters.
 */
describe('admin refresh cookie policy', () => {
  const TOKEN = 'refresh.token.value';

  it('is unreadable by page scripts', () => {
    expect(
      buildAdminRefreshCookie(TOKEN, { secure: true }).options.httpOnly,
    ).toBe(true);
  });

  it('is scoped to the refresh path, so it is not attached to ordinary API calls', () => {
    // Every other admin request carries the short-lived access token in a
    // header. Sending the refresh cookie alongside them would widen its
    // exposure for no benefit.
    expect(buildAdminRefreshCookie(TOKEN, { secure: true }).options.path).toBe(
      ADMIN_REFRESH_COOKIE_PATH,
    );
    expect(ADMIN_REFRESH_COOKIE_PATH).toMatch(/^\/admin\//);
  });

  it('is same-site strict, so another site cannot cause it to be sent', () => {
    expect(
      buildAdminRefreshCookie(TOKEN, { secure: true }).options.sameSite,
    ).toBe('strict');
  });

  it('is https-only in production', () => {
    expect(
      buildAdminRefreshCookie(TOKEN, { secure: true }).options.secure,
    ).toBe(true);
  });

  /**
   * Localhost is not https, so a hard-coded `secure: true` would silently drop
   * the cookie in development and make the whole flow appear broken. The flag is
   * therefore caller-supplied — but it must never be inferred from anything an
   * ATTACKER controls, such as a request header.
   */
  it('allows http only when the caller explicitly says so (local dev)', () => {
    expect(
      buildAdminRefreshCookie(TOKEN, { secure: false }).options.secure,
    ).toBe(false);
  });

  it('carries the token under a stable name with a bounded lifetime', () => {
    const cookie = buildAdminRefreshCookie(TOKEN, { secure: true });
    expect(cookie.name).toBe(ADMIN_REFRESH_COOKIE);
    expect(cookie.value).toBe(TOKEN);
    expect(cookie.options.maxAge).toBeGreaterThan(0);
  });

  /**
   * Clearing must use the SAME name and path. A mismatch leaves the original
   * cookie in place, so "sign out" would appear to succeed while the browser
   * kept a working refresh credential.
   */
  it('clears using the identical name and path, so logout actually removes it', () => {
    const cleared = buildAdminRefreshClearCookie({ secure: true });
    const set = buildAdminRefreshCookie(TOKEN, { secure: true });

    expect(cleared.name).toBe(set.name);
    expect(cleared.options.path).toBe(set.options.path);
    expect(cleared.options.httpOnly).toBe(true);
    expect(cleared.options.maxAge).toBe(0);
  });
});
