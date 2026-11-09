import { Logger, UnauthorizedException } from '@nestjs/common';

import {
  SHARED_SECRET_UNAVAILABLE,
  configuredSharedSecret,
  firstQueryValue,
  requireSharedSecret,
  resetSharedSecretWarningsForTests,
  sharedSecretMatches,
} from './shared-secret-token';

/** #5862 W-2: the one shared-secret check behind the partner guards. */
describe('shared-secret-token (#5862 W-2)', () => {
  describe('sharedSecretMatches', () => {
    it('matches only the exact value', () => {
      expect(sharedSecretMatches('s3cret', 's3cret')).toBe(true);
      expect(sharedSecretMatches('s3cret ', 's3cret')).toBe(false);
      expect(sharedSecretMatches('S3cret', 's3cret')).toBe(false);
      expect(sharedSecretMatches('s3', 's3cret')).toBe(false);
    });

    // An empty secret must never let an empty token through, even though
    // their digests are equal.
    it.each([
      ['both empty', '', ''],
      ['an empty secret', 'token', ''],
      ['an empty token', '', 's3cret'],
    ])('never matches %s', (_label, provided, expected) => {
      expect(sharedSecretMatches(provided, expected)).toBe(false);
    });
  });

  describe('configuredSharedSecret', () => {
    it('trims the value, and reads unset or only spaces as empty', () => {
      expect(configuredSharedSecret('S', { S: '  abc\n' })).toBe('abc');
      expect(configuredSharedSecret('S', { S: '   ' })).toBe('');
      expect(configuredSharedSecret('S', {})).toBe('');
    });
  });

  describe('firstQueryValue', () => {
    it('reads a string, or the first string of a repeated parameter', () => {
      expect(firstQueryValue('a')).toBe('a');
      expect(firstQueryValue(['a', 'b'])).toBe('a');
      expect(firstQueryValue([{ a: 1 }, 'b'])).toBe('');
      expect(firstQueryValue({ token: 'a' })).toBe('');
      expect(firstQueryValue(undefined)).toBe('');
    });
  });

  describe('requireSharedSecret', () => {
    const NAMES = ['SHARED_SECRET_SPEC_A', 'SHARED_SECRET_SPEC_B'] as const;
    let warn: jest.SpyInstance;

    beforeEach(() => {
      for (const name of NAMES) delete process.env[name];
      resetSharedSecretWarningsForTests();
      warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
    });

    afterEach(() => {
      warn.mockRestore();
      for (const name of NAMES) delete process.env[name];
    });

    it('returns the trimmed secret when set', () => {
      process.env.SHARED_SECRET_SPEC_A = ' abc ';
      expect(requireSharedSecret('SHARED_SECRET_SPEC_A', new Logger('x'))).toBe(
        'abc',
      );
      expect(warn).not.toHaveBeenCalled();
    });

    it('refuses with 401 and warns once per name per process while unset', () => {
      const logger = new Logger('x');
      for (let i = 0; i < 3; i += 1) {
        for (const name of NAMES) {
          expect(() => requireSharedSecret(name, logger, 'Request')).toThrow(
            new UnauthorizedException({ message: SHARED_SECRET_UNAVAILABLE }),
          );
        }
      }
      expect(warn.mock.calls.map((call) => String(call[0]))).toEqual([
        'Request rejected: SHARED_SECRET_SPEC_A is not configured.',
        'Request rejected: SHARED_SECRET_SPEC_B is not configured.',
      ]);
    });
  });
});
