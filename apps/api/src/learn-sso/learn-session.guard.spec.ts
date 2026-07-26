import {
  ExecutionContext,
  HttpException,
  UnauthorizedException,
} from '@nestjs/common';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';

import { LEARN_SESSION_HEADER, LearnSessionGuard } from './learn-session.guard';

function context(
  headers: Record<string, string> = {},
  handlerName = 'profile',
) {
  const request = { headers };
  const handler = { [handlerName]: () => undefined }[handlerName]!;
  return {
    request,
    value: {
      getHandler: () => handler,
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext,
  };
}

describe('LearnSessionGuard', () => {
  it('accepts only X-Learn-Session and attaches the isolated session', async () => {
    const learnSso = {
      isIssuedSessionCredential: jest.fn().mockReturnValue(true),
      resolveSession: jest.fn().mockResolvedValue({
        id: 'session-id',
        userId: 'user-id',
      }),
    };
    const guard = new LearnSessionGuard(learnSso as never);
    const token = 'o'.repeat(43);
    const ctx = context({ [LEARN_SESSION_HEADER]: token });

    await expect(guard.canActivate(ctx.value)).resolves.toBe(true);
    expect(learnSso.resolveSession).toHaveBeenCalledWith(token);
    expect(ctx.request).toMatchObject({
      learnSession: { id: 'session-id', userId: 'user-id' },
    });
  });

  it('does not treat an Authorization bearer as a Learn session', async () => {
    const learnSso = {
      isIssuedSessionCredential: jest.fn(),
      resolveSession: jest.fn(),
    };
    const guard = new LearnSessionGuard(learnSso as never);

    await expect(
      guard.canActivate(
        context({ authorization: `Bearer ${'o'.repeat(43)}` }).value,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(learnSso.resolveSession).not.toHaveBeenCalled();
  });

  it('is not accepted by the existing customer JWT/Firebase guard', async () => {
    const moneyGuard = new FirebaseAuthGuard(
      { findOne: jest.fn() } as never,
      { verify: jest.fn() } as never,
    );

    await expect(
      moneyGuard.canActivate(
        context({ [LEARN_SESSION_HEADER]: 'o'.repeat(43) }).value,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects an expired or revoked Learn session', async () => {
    const learnSso = {
      isIssuedSessionCredential: jest.fn().mockReturnValue(true),
      resolveSession: jest.fn().mockResolvedValue(null),
    };
    const guard = new LearnSessionGuard(learnSso as never);

    await expect(
      guard.canActivate(
        context({ [LEARN_SESSION_HEADER]: 'o'.repeat(43) }).value,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('throttles repeated random credentials before another database lookup', async () => {
    const learnSso = {
      isIssuedSessionCredential: jest.fn().mockReturnValue(true),
      resolveSession: jest.fn().mockResolvedValue(null),
    };
    const guard = new LearnSessionGuard(learnSso as never);
    const token = 'r'.repeat(43);

    for (let attempt = 0; attempt < 4; attempt += 1) {
      await expect(
        guard.canActivate(context({ [LEARN_SESSION_HEADER]: token }).value),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }
    await expect(
      guard.canActivate(context({ [LEARN_SESSION_HEADER]: token }).value),
    ).rejects.toMatchObject({ status: 429 });
    expect(learnSso.resolveSession).toHaveBeenCalledTimes(4);
  });

  it('rejects malformed credentials without touching the database and then throttles', async () => {
    const learnSso = {
      isIssuedSessionCredential: jest.fn(),
      resolveSession: jest.fn(),
    };
    const guard = new LearnSessionGuard(learnSso as never);

    for (let attempt = 0; attempt < 4; attempt += 1) {
      await expect(
        guard.canActivate(
          context({ [LEARN_SESSION_HEADER]: 'not a token' }).value,
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }
    await expect(
      guard.canActivate(
        context({ [LEARN_SESSION_HEADER]: 'not a token' }).value,
      ),
    ).rejects.toBeInstanceOf(HttpException);
    expect(learnSso.resolveSession).not.toHaveBeenCalled();
  });

  it('keeps authenticated profile budgets isolated by Learn session id', async () => {
    const learnSso = {
      isIssuedSessionCredential: jest.fn().mockReturnValue(true),
      resolveSession: jest.fn(async (token: string) => ({
        id: token.startsWith('a') ? 'session-a' : 'session-b',
        userId: 'user-id',
      })),
    };
    const guard = new LearnSessionGuard(learnSso as never);
    const sessionA = 'a'.repeat(43);
    const sessionB = 'b'.repeat(43);

    for (let request = 0; request < 60; request += 1) {
      await expect(
        guard.canActivate(context({ [LEARN_SESSION_HEADER]: sessionA }).value),
      ).resolves.toBe(true);
    }
    await expect(
      guard.canActivate(context({ [LEARN_SESSION_HEADER]: sessionA }).value),
    ).rejects.toMatchObject({ status: 429 });
    await expect(
      guard.canActivate(context({ [LEARN_SESSION_HEADER]: sessionB }).value),
    ).resolves.toBe(true);
  });

  it('rejects rotating fabricated credentials before any database lookup', async () => {
    const learnSso = {
      isIssuedSessionCredential: jest.fn().mockReturnValue(false),
      resolveSession: jest.fn(),
    };
    const guard = new LearnSessionGuard(learnSso as never);

    for (let request = 0; request < 300; request += 1) {
      const token = Buffer.from(`rotating-${request}`)
        .toString('base64url')
        .padEnd(43, 'a');
      await expect(
        guard.canActivate(context({ [LEARN_SESSION_HEADER]: token }).value),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }
    expect(learnSso.resolveSession).not.toHaveBeenCalled();
  });
});
