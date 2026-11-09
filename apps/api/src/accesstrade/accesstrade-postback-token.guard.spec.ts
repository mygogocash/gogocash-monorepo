import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { AccesstradePostbackTokenGuard } from './accesstrade-postback-token.guard';
import { timingSafeEqual } from 'crypto';

import { describeSharedSecretGuard } from 'src/test-support/shared-secret-guard-cases';

jest.mock('crypto', () => {
  const actual = jest.requireActual<typeof import('crypto')>('crypto');
  return { ...actual, timingSafeEqual: jest.fn(actual.timingSafeEqual) };
});

const ctxWith = (token?: string): ExecutionContext =>
  ({
    switchToHttp: () => ({
      getRequest: () => ({
        query: token === undefined ? {} : { token },
      }),
    }),
  }) as unknown as ExecutionContext;

describe('AccesstradePostbackTokenGuard', () => {
  const ORIGINAL = process.env.ACCESSTRADE_POSTBACK_SECRET;

  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.ACCESSTRADE_POSTBACK_SECRET;
    else process.env.ACCESSTRADE_POSTBACK_SECRET = ORIGINAL;
  });

  it('throws (fail-closed) when ACCESSTRADE_POSTBACK_SECRET is not configured', () => {
    delete process.env.ACCESSTRADE_POSTBACK_SECRET;
    expect(() =>
      new AccesstradePostbackTokenGuard().canActivate(ctxWith('anything')),
    ).toThrow(UnauthorizedException);
  });

  it('throws when token query param is missing', () => {
    process.env.ACCESSTRADE_POSTBACK_SECRET = 'postback-secret';
    expect(() =>
      new AccesstradePostbackTokenGuard().canActivate(ctxWith()),
    ).toThrow(UnauthorizedException);
  });

  it('throws when token does not match', () => {
    process.env.ACCESSTRADE_POSTBACK_SECRET = 'postback-secret';
    expect(() =>
      new AccesstradePostbackTokenGuard().canActivate(ctxWith('wrong')),
    ).toThrow(UnauthorizedException);
  });

  it('allows when token matches the configured secret', () => {
    process.env.ACCESSTRADE_POSTBACK_SECRET = 'postback-secret';
    expect(
      new AccesstradePostbackTokenGuard().canActivate(
        ctxWith('postback-secret'),
      ),
    ).toBe(true);
  });

  describeSharedSecretGuard({
    secretName: 'ACCESSTRADE_POSTBACK_SECRET',
    makeGuard: () => new AccesstradePostbackTokenGuard(),
    ctxWith,
    invalidMessage: 'Invalid postback token',
    rejected: 'Postback',
    compare: jest.mocked(timingSafeEqual),
  });
});
