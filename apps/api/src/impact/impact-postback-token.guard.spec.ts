import {
  ExecutionContext,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ImpactPostbackTokenGuard,
  resetImpactPostbackGuardLogsForTests,
} from './impact-postback-token.guard';
import { timingSafeEqual } from 'crypto';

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

/** Long enough that the startup check stays quiet. */
const SECRET = 'impact-postback-secret-0123456789abcdef';

const ENV_KEYS = [
  'IMPACT_POSTBACK_SECRET',
  'ENABLE_IMPACT_CONVERSION_INGESTION',
  'IMPACT_ACCOUNT_SID',
  'IMPACT_AUTH_TOKEN',
  'IMPACT_ACTIVE_CONTRACT_GATE',
] as const;

/** The route switch and the founder's Impact gate, both on. */
function openRoute(): void {
  process.env.ENABLE_IMPACT_CONVERSION_INGESTION = 'true';
  process.env.IMPACT_ACCOUNT_SID = 'sid-test';
  process.env.IMPACT_AUTH_TOKEN = 'token-test';
  process.env.IMPACT_ACTIVE_CONTRACT_GATE = '1';
}

describe('ImpactPostbackTokenGuard (#3111 slice 2)', () => {
  const saved: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    openRoute();
    resetImpactPostbackGuardLogsForTests();
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it('throws (fail-closed) when IMPACT_POSTBACK_SECRET is not configured', () => {
    expect(() =>
      new ImpactPostbackTokenGuard().canActivate(ctxWith('anything')),
    ).toThrow(UnauthorizedException);
  });

  it('throws when token query param is missing', () => {
    process.env.IMPACT_POSTBACK_SECRET = SECRET;
    expect(() => new ImpactPostbackTokenGuard().canActivate(ctxWith())).toThrow(
      UnauthorizedException,
    );
  });

  it('throws when token does not match', () => {
    process.env.IMPACT_POSTBACK_SECRET = SECRET;
    expect(() =>
      new ImpactPostbackTokenGuard().canActivate(ctxWith('wrong')),
    ).toThrow(UnauthorizedException);
  });

  it('allows when token matches the configured secret', () => {
    process.env.IMPACT_POSTBACK_SECRET = SECRET;
    expect(new ImpactPostbackTokenGuard().canActivate(ctxWith(SECRET))).toBe(
      true,
    );
  });

  it('reads only the first token when the query repeats it', () => {
    process.env.IMPACT_POSTBACK_SECRET = SECRET;
    const ctx = {
      switchToHttp: () => ({
        getRequest: () => ({ query: { token: [SECRET, 'other'] } }),
      }),
    } as unknown as ExecutionContext;
    expect(new ImpactPostbackTokenGuard().canActivate(ctx)).toBe(true);
  });

  it('refuses with copy that never names the setting', () => {
    try {
      new ImpactPostbackTokenGuard().canActivate(ctxWith('anything'));
      throw new Error('expected a refusal');
    } catch (caught) {
      expect(caught).toBeInstanceOf(UnauthorizedException);
      const response = (caught as UnauthorizedException).getResponse();
      expect(JSON.stringify(response)).not.toMatch(
        /IMPACT_POSTBACK_SECRET|not configured/i,
      );
    }
  });

  // #5862 W-2: a secret pasted with a line break or a space around it.
  it('trims the configured secret before comparing', () => {
    process.env.IMPACT_POSTBACK_SECRET = `  ${SECRET}\n`;
    expect(new ImpactPostbackTokenGuard().canActivate(ctxWith(SECRET))).toBe(
      true,
    );
  });

  it('treats a configured secret of only spaces as unset (fail closed)', () => {
    process.env.IMPACT_POSTBACK_SECRET = '   ';
    expect(() =>
      new ImpactPostbackTokenGuard().canActivate(ctxWith('   ')),
    ).toThrow(UnauthorizedException);
  });

  // #5862 W-2: the digests are compared, so the token's length decides
  // nothing and a token of another length is refused, not thrown on.
  it.each([
    ['shorter', SECRET.slice(0, 5)],
    ['longer', `${SECRET}${SECRET}`],
    ['the same length but different', `${SECRET.slice(0, -1)}X`],
  ])(
    'refuses a token %s than the secret with the same 401',
    (_label, token) => {
      process.env.IMPACT_POSTBACK_SECRET = SECRET;
      try {
        new ImpactPostbackTokenGuard().canActivate(ctxWith(token));
        throw new Error('expected a refusal');
      } catch (caught) {
        expect(caught).toBeInstanceOf(UnauthorizedException);
        expect(
          (caught as UnauthorizedException).getResponse() as {
            message?: string;
          },
        ).toMatchObject({ message: 'Invalid postback token' });
      }
    },
  );

  // #5862 L3 (#5886 review): the digest compare is pinned, so a length check
  // followed by a raw compare cannot come back unnoticed.
  it.each([
    ['the exact secret', SECRET, true],
    ['a shorter token', SECRET.slice(0, 5), false],
    ['a longer token', `${SECRET}${SECRET}`, false],
    ['a token of the same length', `${SECRET.slice(0, -1)}X`, false],
  ])(
    'given %s > one timingSafeEqual over two 32-byte digests decides it',
    (_label, token, accepted) => {
      process.env.IMPACT_POSTBACK_SECRET = SECRET;
      jest.mocked(timingSafeEqual).mockClear();
      const run = () =>
        new ImpactPostbackTokenGuard().canActivate(ctxWith(token));
      if (accepted) expect(run()).toBe(true);
      else expect(run).toThrow(UnauthorizedException);

      const calls = jest.mocked(timingSafeEqual).mock.calls;
      expect(calls).toHaveLength(1);
      const [left, right] = calls[0];
      expect(Buffer.isBuffer(left)).toBe(true);
      expect(Buffer.isBuffer(right)).toBe(true);
      expect(left).toHaveLength(32);
      expect(right).toHaveLength(32);
    },
  );

  // #5862 W-2: the switch first, so a closed route never reads the token.
  it.each([
    ['intake switch off', 'ENABLE_IMPACT_CONVERSION_INGESTION'],
    ['contract gate off', 'IMPACT_ACTIVE_CONTRACT_GATE'],
  ] as const)(
    'with the %s > 503 whatever the token, and the token is never read',
    (_label, key) => {
      process.env.IMPACT_POSTBACK_SECRET = SECRET;
      delete process.env[key];
      const readToken = jest.fn(() => SECRET);
      const ctx = {
        switchToHttp: () => ({
          getRequest: () => ({
            get query() {
              return {
                get token() {
                  return readToken();
                },
              };
            },
          }),
        }),
      } as unknown as ExecutionContext;

      expect(() => new ImpactPostbackTokenGuard().canActivate(ctx)).toThrow(
        ServiceUnavailableException,
      );
      expect(() =>
        new ImpactPostbackTokenGuard().canActivate(ctxWith('wrong')),
      ).toThrow(ServiceUnavailableException);
      expect(readToken).not.toHaveBeenCalled();
    },
  );

  it('with the route closed and no secret > 503, and nothing is logged', () => {
    delete process.env.ENABLE_IMPACT_CONVERSION_INGESTION;
    expect(() =>
      new ImpactPostbackTokenGuard().canActivate(ctxWith('anything')),
    ).toThrow(ServiceUnavailableException);
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  // #5862 W-2: anonymous hits while the secret is unset cannot flood alerts.
  it('logs the unset secret once per process, at warn level, never at error', () => {
    for (let i = 0; i < 5; i += 1) {
      expect(() =>
        new ImpactPostbackTokenGuard().canActivate(ctxWith(`anything-${i}`)),
      ).toThrow(UnauthorizedException);
    }
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/not configured/);
  });

  describe('startup check of the secret length (#5862 W-2)', () => {
    it('warns once when the configured secret is shorter than 32 characters, naming neither the value nor its length', () => {
      const short = 'short-impact-secret';
      process.env.IMPACT_POSTBACK_SECRET = short;

      new ImpactPostbackTokenGuard().onModuleInit();
      new ImpactPostbackTokenGuard().onModuleInit();

      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0][0]);
      expect(line).toMatch(/shorter than 32/);
      expect(line).not.toContain(short);
      expect(line).not.toContain(String(short.length));
      expect(error).not.toHaveBeenCalled();
    });

    it('still accepts a short secret: a live notice is never refused for it', () => {
      process.env.IMPACT_POSTBACK_SECRET = 'short-impact-secret';
      const guard = new ImpactPostbackTokenGuard();
      guard.onModuleInit();
      expect(guard.canActivate(ctxWith('short-impact-secret'))).toBe(true);
    });

    it('measures the trimmed secret', () => {
      process.env.IMPACT_POSTBACK_SECRET = `${'a'.repeat(20)}${' '.repeat(20)}`;
      new ImpactPostbackTokenGuard().onModuleInit();
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('stays quiet for a secret of 32 characters or more, and when none is set', () => {
      process.env.IMPACT_POSTBACK_SECRET = 'x'.repeat(32);
      new ImpactPostbackTokenGuard().onModuleInit();
      delete process.env.IMPACT_POSTBACK_SECRET;
      new ImpactPostbackTokenGuard().onModuleInit();
      expect(warn).not.toHaveBeenCalled();
    });
  });
});
