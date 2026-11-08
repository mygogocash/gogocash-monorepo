/**
 * Test-only cases for a guard built on `src/common/shared-secret-token.ts`
 * (#5862 W-2). The Accesstrade, Optimise and Involve postback guards and the
 * Involve AI key guard call `describeSharedSecretGuard` from their own specs;
 * nothing at run time imports this file.
 *
 * Each spec must mock `crypto` itself (jest hoists `jest.mock` only within the
 * spec file) and pass the mocked `timingSafeEqual` in, so the cases can pin
 * that one comparison of two 32-byte SHA-256 digests decides every token.
 */

import {
  ExecutionContext,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { timingSafeEqual } from 'crypto';

import {
  SHARED_SECRET_UNAVAILABLE,
  resetSharedSecretWarningsForTests,
} from 'src/common/shared-secret-token';

export type SharedSecretGuardCase = {
  /** The environment variable that holds the secret. */
  secretName: string;
  makeGuard: () => { canActivate(context: ExecutionContext): unknown };
  /** A request carrying `token` where this guard reads it, or nothing. */
  ctxWith: (token?: string) => ExecutionContext;
  /** The 401 message for a wrong token. */
  invalidMessage: string;
  /** The first word of the unset warning. */
  rejected: 'Postback' | 'Request';
  /** The spec's mocked `crypto.timingSafeEqual`. */
  compare: jest.MockedFunction<typeof timingSafeEqual>;
};

/** Shorter than 32 bytes, so a raw compare would pass buffers of its length. */
const SECRET = 'postback-secret';

function refusalOf(run: () => unknown): UnauthorizedException {
  try {
    run();
  } catch (caught) {
    expect(caught).toBeInstanceOf(UnauthorizedException);
    return caught as UnauthorizedException;
  }
  throw new Error('expected a refusal');
}

function messageOf(refusal: UnauthorizedException): string | undefined {
  return (refusal.getResponse() as { message?: string }).message;
}

export function describeSharedSecretGuard(c: SharedSecretGuardCase): void {
  describe(`shared-secret check on ${c.secretName} (#5862 W-2)`, () => {
    const original = process.env[c.secretName];
    let warn: jest.SpyInstance;
    let error: jest.SpyInstance;

    beforeEach(() => {
      delete process.env[c.secretName];
      resetSharedSecretWarningsForTests();
      c.compare.mockClear();
      warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
    });

    afterEach(() => {
      warn.mockRestore();
      error.mockRestore();
      if (original === undefined) delete process.env[c.secretName];
      else process.env[c.secretName] = original;
    });

    // A secret pasted with a line break or a space around it.
    it('trims the configured secret before comparing', () => {
      process.env[c.secretName] = `  ${SECRET}\n`;
      expect(c.makeGuard().canActivate(c.ctxWith(SECRET))).toBe(true);
    });

    it('treats a configured secret of only spaces as unset (fail closed)', () => {
      process.env[c.secretName] = '   ';
      const refusal = refusalOf(() =>
        c.makeGuard().canActivate(c.ctxWith('   ')),
      );
      expect(messageOf(refusal)).toBe(SHARED_SECRET_UNAVAILABLE);
    });

    // Anonymous hits while the secret is unset cannot flood the alerts.
    it('logs the unset secret once per process, at warn level, never at error, and never names it to the caller', () => {
      for (let i = 0; i < 5; i += 1) {
        const refusal = refusalOf(() =>
          c.makeGuard().canActivate(c.ctxWith(`anything-${i}`)),
        );
        expect(JSON.stringify(refusal.getResponse())).not.toMatch(
          new RegExp(`${c.secretName}|not configured`, 'i'),
        );
      }
      expect(error).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toBe(
        `${c.rejected} rejected: ${c.secretName} is not configured.`,
      );
    });

    // Live partner calls: a configured secret is never refused for its length.
    it('still accepts a short configured secret, and refuses a wrong one', () => {
      process.env[c.secretName] = 'abc';
      expect(c.makeGuard().canActivate(c.ctxWith('abc'))).toBe(true);
      expect(
        messageOf(refusalOf(() => c.makeGuard().canActivate(c.ctxWith('abd')))),
      ).toBe(c.invalidMessage);
    });

    it.each([
      ['shorter than', SECRET.slice(0, 5)],
      ['longer than', `${SECRET}${SECRET}`],
      ['the same length as, but different from,', `${SECRET.slice(0, -1)}X`],
    ])('refuses a token %s the secret with the same 401', (_label, token) => {
      process.env[c.secretName] = SECRET;
      expect(
        messageOf(refusalOf(() => c.makeGuard().canActivate(c.ctxWith(token)))),
      ).toBe(c.invalidMessage);
    });

    // The digests are compared, so a token's length decides nothing and the
    // time taken says nothing about the secret's length.
    it.each([
      ['the exact secret', SECRET, true],
      ['a shorter token', SECRET.slice(0, 5), false],
      ['a longer token', `${SECRET}${SECRET}`, false],
      ['a token of the same length', `${SECRET.slice(0, -1)}X`, false],
    ])(
      'given %s > one timingSafeEqual over two 32-byte digests decides it',
      (_label, token, accepted) => {
        process.env[c.secretName] = SECRET;
        const run = () => c.makeGuard().canActivate(c.ctxWith(token));
        if (accepted) expect(run()).toBe(true);
        else expect(run).toThrow(UnauthorizedException);

        const calls = c.compare.mock.calls;
        expect(calls).toHaveLength(1);
        const [left, right] = calls[0];
        expect(Buffer.isBuffer(left)).toBe(true);
        expect(Buffer.isBuffer(right)).toBe(true);
        expect(left).toHaveLength(32);
        expect(right).toHaveLength(32);
      },
    );
  });
}
