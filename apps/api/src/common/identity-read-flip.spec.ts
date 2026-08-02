import { isUserIdentitiesReadPrimary } from './identity-read-flip';

describe('identity-read-flip', () => {
  describe('isUserIdentitiesReadPrimary', () => {
    // The canary must be OFF unless the operator explicitly writes 'true'.
    // Every other input — including subtly-close variants that a shell or
    // Docker env-file might produce — has to read as OFF, because the
    // "USER_IDENTITIES_READ_PRIMARY=1" typo silently flipping the primary
    // read path would defeat the entire point of a canary.
    it.each([undefined, '', ' ', '1', 'True', 'TRUE', 'yes', 'on', 'false'])(
      'given %j > returns false (fail-closed)',
      (raw) => {
        expect(isUserIdentitiesReadPrimary(raw as string | undefined)).toBe(
          false,
        );
      },
    );

    it("given the exact string 'true' > returns true", () => {
      expect(isUserIdentitiesReadPrimary('true')).toBe(true);
    });

    it('defaults to the process.env value when no raw is passed', () => {
      const previous = process.env.USER_IDENTITIES_READ_PRIMARY;
      try {
        delete process.env.USER_IDENTITIES_READ_PRIMARY;
        expect(isUserIdentitiesReadPrimary()).toBe(false);

        process.env.USER_IDENTITIES_READ_PRIMARY = 'true';
        expect(isUserIdentitiesReadPrimary()).toBe(true);

        process.env.USER_IDENTITIES_READ_PRIMARY = 'TRUE';
        expect(isUserIdentitiesReadPrimary()).toBe(false);
      } finally {
        if (previous === undefined) {
          delete process.env.USER_IDENTITIES_READ_PRIMARY;
        } else {
          process.env.USER_IDENTITIES_READ_PRIMARY = previous;
        }
      }
    });
  });
});
