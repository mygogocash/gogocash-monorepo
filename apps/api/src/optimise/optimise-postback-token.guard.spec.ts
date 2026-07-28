import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { OptimisePostbackTokenGuard } from './optimise-postback-token.guard';

const ctxWith = (token?: string): ExecutionContext =>
  ({
    switchToHttp: () => ({
      getRequest: () => ({
        query: token === undefined ? {} : { token },
      }),
    }),
  }) as unknown as ExecutionContext;

describe('OptimisePostbackTokenGuard', () => {
  const ORIGINAL = process.env.OPTIMISE_POSTBACK_SECRET;

  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.OPTIMISE_POSTBACK_SECRET;
    else process.env.OPTIMISE_POSTBACK_SECRET = ORIGINAL;
  });

  it('throws (fail-closed) when OPTIMISE_POSTBACK_SECRET is not configured', () => {
    delete process.env.OPTIMISE_POSTBACK_SECRET;
    expect(() =>
      new OptimisePostbackTokenGuard().canActivate(ctxWith('anything')),
    ).toThrow(UnauthorizedException);
  });

  it('throws when token query param is missing', () => {
    process.env.OPTIMISE_POSTBACK_SECRET = 'postback-secret';
    expect(() =>
      new OptimisePostbackTokenGuard().canActivate(ctxWith()),
    ).toThrow(UnauthorizedException);
  });

  it('throws when token does not match', () => {
    process.env.OPTIMISE_POSTBACK_SECRET = 'postback-secret';
    expect(() =>
      new OptimisePostbackTokenGuard().canActivate(ctxWith('wrong')),
    ).toThrow(UnauthorizedException);
  });

  it('allows when token matches the configured secret', () => {
    process.env.OPTIMISE_POSTBACK_SECRET = 'postback-secret';
    expect(
      new OptimisePostbackTokenGuard().canActivate(ctxWith('postback-secret')),
    ).toBe(true);
  });
});
