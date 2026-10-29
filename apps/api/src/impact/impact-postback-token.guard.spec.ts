import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ImpactPostbackTokenGuard } from './impact-postback-token.guard';

const ctxWith = (token?: string): ExecutionContext =>
  ({
    switchToHttp: () => ({
      getRequest: () => ({
        query: token === undefined ? {} : { token },
      }),
    }),
  }) as unknown as ExecutionContext;

describe('ImpactPostbackTokenGuard (#3111 slice 2)', () => {
  const ORIGINAL = process.env.IMPACT_POSTBACK_SECRET;

  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.IMPACT_POSTBACK_SECRET;
    else process.env.IMPACT_POSTBACK_SECRET = ORIGINAL;
  });

  it('throws (fail-closed) when IMPACT_POSTBACK_SECRET is not configured', () => {
    delete process.env.IMPACT_POSTBACK_SECRET;
    expect(() =>
      new ImpactPostbackTokenGuard().canActivate(ctxWith('anything')),
    ).toThrow(UnauthorizedException);
  });

  it('throws when token query param is missing', () => {
    process.env.IMPACT_POSTBACK_SECRET = 'postback-secret';
    expect(() => new ImpactPostbackTokenGuard().canActivate(ctxWith())).toThrow(
      UnauthorizedException,
    );
  });

  it('throws when token does not match', () => {
    process.env.IMPACT_POSTBACK_SECRET = 'postback-secret';
    expect(() =>
      new ImpactPostbackTokenGuard().canActivate(ctxWith('wrong')),
    ).toThrow(UnauthorizedException);
  });

  it('allows when token matches the configured secret', () => {
    process.env.IMPACT_POSTBACK_SECRET = 'postback-secret';
    expect(
      new ImpactPostbackTokenGuard().canActivate(ctxWith('postback-secret')),
    ).toBe(true);
  });

  it('reads only the first token when the query repeats it', () => {
    process.env.IMPACT_POSTBACK_SECRET = 'postback-secret';
    const ctx = {
      switchToHttp: () => ({
        getRequest: () => ({ query: { token: ['postback-secret', 'other'] } }),
      }),
    } as unknown as ExecutionContext;
    expect(new ImpactPostbackTokenGuard().canActivate(ctx)).toBe(true);
  });

  it('refuses with copy that never names the setting', () => {
    delete process.env.IMPACT_POSTBACK_SECRET;
    try {
      new ImpactPostbackTokenGuard().canActivate(ctxWith('anything'));
      throw new Error('expected a refusal');
    } catch (error) {
      expect(error).toBeInstanceOf(UnauthorizedException);
      const response = (error as UnauthorizedException).getResponse();
      expect(JSON.stringify(response)).not.toMatch(
        /IMPACT_POSTBACK_SECRET|not configured/i,
      );
    }
  });
});
