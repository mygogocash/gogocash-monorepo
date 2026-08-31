import { isLegacyEmailOtpEnabled } from './legacy-email-otp';

/**
 * `POST /auth/send-otp` and `POST /auth/verify-otp` have no caller anywhere in
 * this repo — not the customer app, not admin, not a test, not a script. They
 * are reachable from the internet and will email a login code to any address
 * given. Rate-limited, so not an emergency; but an unused door that sends mail
 * on a stranger's command should be shut, not merely watched.
 *
 * Founder decision 2026-08-31: LOCK rather than delete, so it reopens with a
 * config change and no deploy if something outside this repo turns out to use
 * them.
 */
describe('isLegacyEmailOtpEnabled', () => {
  it('given nothing set > closed', () => {
    expect(isLegacyEmailOtpEnabled(undefined)).toBe(false);
  });

  it.each(['', '  ', 'false', 'FALSE', '0', 'no', 'yes', 'TRUE ', 'enabled'])(
    'given %p > closed',
    (raw) => {
      // Opt-in: only the exact word opens it. A typo, a leftover value, or a
      // half-migrated config can never silently reopen a mail-sending endpoint.
      expect(isLegacyEmailOtpEnabled(raw)).toBe(false);
    },
  );

  it("given the literal 'true' > open", () => {
    expect(isLegacyEmailOtpEnabled('true')).toBe(true);
  });
});
