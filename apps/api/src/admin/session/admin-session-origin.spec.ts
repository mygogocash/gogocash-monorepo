import { isAdminSessionOrigin } from './admin-session-origin';

/**
 * `/admin/session/refresh` returns an admin access token in a READABLE response
 * body, and the API runs CORS with `credentials: true` over an allowlist that
 * includes CUSTOMER origins (app.gogocash.co and friends, main.ts:100-149).
 *
 * `SameSite=Strict` does not help here: it blocks cross-SITE requests, and
 * app.* and admin.* are the same site. So without this check, script running on
 * the customer app could call refresh with `credentials: 'include'`, the browser
 * would attach the cookie, CORS would permit the origin, and the response would
 * hand over an admin token. An XSS on the customer app would become an admin
 * session compromise.
 */
describe('admin session origin policy', () => {
  /**
   * Every case names its environment. The function defaults to process.env,
   * so a case without one would follow whatever NODE_ENV the test run has.
   */
  const LOCAL = { NODE_ENV: 'development' };

  /**
   * The production API shares one credentialed CORS allowlist with every
   * environment, and admin-staging / admin-preview / admin-ai-test are the
   * same site as api.gogocash.co, so the Strict refresh cookie rides their
   * requests too. Only the production admin origin may exchange it there.
   */
  describe('on a production deployment', () => {
    const PROD = { RAILWAY_ENVIRONMENT_NAME: 'production' };

    it('allows the production admin origin', () => {
      expect(isAdminSessionOrigin('https://admin.gogocash.co', PROD)).toBe(
        true,
      );
    });

    it.each([
      ['https://admin-staging.gogocash.co'],
      ['https://admin.staging.gogocash.co'],
      ['https://admin-preview.gogocash.co'],
      ['https://admin-ai-test.gogocash.co'],
      ['http://localhost:3000'],
    ])('refuses a non-production admin origin: %s', (origin) => {
      expect(isAdminSessionOrigin(origin, PROD)).toBe(false);
    });

    it('treats NODE_ENV=production without a Railway name as production', () => {
      expect(
        isAdminSessionOrigin('https://admin-preview.gogocash.co', {
          NODE_ENV: 'production',
        }),
      ).toBe(false);
    });
  });

  /**
   * Preview and staging deployments run with NODE_ENV=production too. Their
   * Railway environment name keeps them off the production pin, so each still
   * accepts its own admin origin.
   */
  describe('on a preview or staging deployment', () => {
    it.each([
      ['preview', 'https://admin-preview.gogocash.co'],
      ['staging', 'https://admin-staging.gogocash.co'],
    ])('on %s, allows %s', (railwayEnvironment, origin) => {
      expect(
        isAdminSessionOrigin(origin, {
          NODE_ENV: 'production',
          RAILWAY_ENVIRONMENT_NAME: railwayEnvironment,
        }),
      ).toBe(true);
    });
  });

  it.each([
    ['https://admin.gogocash.co'],
    ['https://admin-staging.gogocash.co'],
    ['https://admin-preview.gogocash.co'],
    ['https://admin-ai-test.gogocash.co'],
  ])('allows the admin surface: %s', (origin) => {
    expect(isAdminSessionOrigin(origin, LOCAL)).toBe(true);
  });

  it.each([
    ['https://app.gogocash.co'],
    ['https://app.staging.gogocash.co'],
    ['https://gogocash.co'],
    ['https://gogocash-staging-637d5.web.app'],
  ])('refuses the customer surface: %s', (origin) => {
    expect(isAdminSessionOrigin(origin, LOCAL)).toBe(false);
  });

  /**
   * A missing Origin header must NOT be treated as trusted. Browsers always
   * send it on cross-origin XHR, so absence means a non-browser caller — which
   * has no business exchanging a browser cookie.
   */
  it('refuses a request with no Origin header', () => {
    expect(isAdminSessionOrigin(undefined, LOCAL)).toBe(false);
    expect(isAdminSessionOrigin('', LOCAL)).toBe(false);
  });

  /**
   * Substring matching would be the obvious bug here: an attacker registering
   * `admin.gogocash.co.evil.example` must not pass.
   */
  it('refuses a lookalike host that merely contains the admin name', () => {
    expect(
      isAdminSessionOrigin('https://admin.gogocash.co.evil.example', LOCAL),
    ).toBe(false);
    expect(
      isAdminSessionOrigin('https://evil.example/admin.gogocash.co', LOCAL),
    ).toBe(false);
    expect(isAdminSessionOrigin('https://notadmin.gogocash.co', LOCAL)).toBe(
      false,
    );
  });

  it('allows localhost for local development', () => {
    expect(isAdminSessionOrigin('http://localhost:3000', LOCAL)).toBe(true);
    expect(isAdminSessionOrigin('http://127.0.0.1:3000', LOCAL)).toBe(true);
  });

  it('refuses malformed input rather than throwing', () => {
    expect(isAdminSessionOrigin('not a url', LOCAL)).toBe(false);
    expect(isAdminSessionOrigin('null', LOCAL)).toBe(false);
  });
});
