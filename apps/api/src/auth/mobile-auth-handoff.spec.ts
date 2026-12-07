import { UnauthorizedException } from '@nestjs/common';
import { createHash } from 'crypto';

import { AuthService } from './auth.service';
import { MongoMobileAuthHandoffAdapter } from './mobile-auth-handoff.mongo.adapter';
import { MongoSiweNonceAdapter } from './siwe-nonce.mongo.adapter';
import { MongoTelegramAuthReplayAdapter } from './telegram-auth-replay.mongo.adapter';

const USER_ID = '507f191e810c19729de860ea';

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

type TestHandoffRecord = Record<string, unknown> & {
  code_challenge?: unknown;
  createdAt: Date;
  state_hash?: unknown;
};

type TestHandoffDeleteFilter = {
  code_challenge?: unknown;
  code_hash?: unknown;
  createdAt: { $gte: Date };
  state_hash?: unknown;
};

function makeService() {
  const userService = {
    // #4336 review round 1 F2: the raw merge-link read every sign-in,
    // refresh and hand-off makes. Default: never merged.
    findMergeLink: jest.fn(async (id: unknown) => ({ _id: id })),
    findOne: jest.fn().mockResolvedValue({
      _id: { toString: () => USER_ID },
      email: 'member@gogocash.co',
      username: 'member',
      country: 'TH',
      mobile: '+66812345678',
      provider: 'google.com',
      address: '0xabc',
      avatar_url: 'https://cdn.example/a.png',
      membership_tier: 'free',
      id_firebase: 'fb-uid-1',
      disabled: false,
    }),
  };

  const jwtService = {
    sign: jest
      .fn()
      .mockImplementation((payload: { typ?: string }) =>
        payload?.typ === 'refresh'
          ? 'signed.refresh.token'
          : 'signed.jwt.token',
      ),
    verify: jest.fn(),
  };

  const siweNonceModel = {
    create: jest.fn(),
    findOneAndDelete: jest.fn(),
  };
  const telegramAuthReplayModel = {
    findOneAndUpdate: jest.fn(),
  };

  const handoffStore = new Map<string, TestHandoffRecord>();
  const mobileAuthHandoffModel = {
    create: jest.fn(async (doc: Record<string, unknown>) => {
      const stored: TestHandoffRecord = { ...doc, createdAt: new Date() };
      handoffStore.set(String(doc.code_hash), stored);
      return stored;
    }),
    findOneAndDelete: jest.fn(async (filter: TestHandoffDeleteFilter) => {
      const key = String(filter.code_hash ?? '');
      const existing = handoffStore.get(key);
      if (!existing) return null;
      if (existing.state_hash !== filter.state_hash) return null;
      if (existing.code_challenge !== filter.code_challenge) return null;
      if (existing.createdAt < filter.createdAt.$gte) return null;
      handoffStore.delete(key);
      return existing;
    }),
    __store: handoffStore,
  };

  const config = {
    get: jest.fn((key: string) =>
      key === 'env.JWT_SECRET' ? 'test-jwt-secret' : undefined,
    ),
  };

  const accountRegistration = {
    registerVerified: jest.fn(),
  };

  const service = new AuthService(
    config as any,
    userService as any,
    jwtService as any,
    new MongoSiweNonceAdapter(siweNonceModel as any),
    new MongoTelegramAuthReplayAdapter(telegramAuthReplayModel as any),
    new MongoMobileAuthHandoffAdapter(mobileAuthHandoffModel as any),
    accountRegistration as any,
    {
      currentTermsTarget: jest.fn().mockResolvedValue({
        version: '2.2',
        contentSha256: 'a'.repeat(64),
        effectiveAt: '2026-08-02T00:00:00.000Z',
      }),
    } as any,
  );

  return {
    service,
    userService,
    mobileAuthHandoffModel,
  };
}

async function issueAttempt(service: AuthService) {
  const initiation = service.issueMobileAuthInitiation();
  const issued = await service.issueMobileAuthHandoff({
    codeChallenge: initiation.code_challenge,
    state: initiation.state,
    userId: USER_ID,
  });
  return { initiation, issued };
}

describe('AuthService mobile auth handoff', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = 'test-jwt-secret';
  });

  it('issueMobileAuthInitiation > returns CSPRNG state and an S256 PKCE pair', () => {
    const { service } = makeService();

    const result = service.issueMobileAuthInitiation();

    expect(result.state).toMatch(/^[0-9a-f]{32}$/);
    expect(result.code_verifier).toMatch(/^[0-9a-f]{64}$/);
    expect(result.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.code_challenge).toBe(pkceChallenge(result.code_verifier));
  });

  it('issueMobileAuthHandoff > stores only hashes, challenge, user, and public session fields', async () => {
    const { service, mobileAuthHandoffModel } = makeService();
    const initiation = service.issueMobileAuthInitiation();

    const result = await service.issueMobileAuthHandoff({
      codeChallenge: initiation.code_challenge,
      state: initiation.state,
      userId: USER_ID,
    });

    expect(result.code).toMatch(/^[0-9a-f]{64}$/);
    expect(result.state).toBe(initiation.state);
    expect(mobileAuthHandoffModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        code_challenge: initiation.code_challenge,
        code_hash: sha256(result.code),
        state_hash: sha256(initiation.state),
        user_id: USER_ID,
        session: expect.objectContaining({
          _id: USER_ID,
          email: 'member@gogocash.co',
          username: 'member',
          region: 'TH',
          provider: 'google.com',
        }),
      }),
    );
    const persisted = mobileAuthHandoffModel.create.mock.calls[0][0];
    expect(persisted).not.toHaveProperty('access_token');
    expect(persisted).not.toHaveProperty('state');
    expect(persisted).not.toHaveProperty('code');
    expect(persisted).not.toHaveProperty('code_verifier');
  });

  it('issueMobileAuthHandoff > given a missing user > throws UnauthorizedException', async () => {
    const { service, userService } = makeService();
    userService.findOne.mockResolvedValue(null);
    const initiation = service.issueMobileAuthInitiation();

    await expect(
      service.issueMobileAuthHandoff({
        codeChallenge: initiation.code_challenge,
        state: initiation.state,
        userId: USER_ID,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it.each([
    ['invalid ObjectId userId', { userId: 'not-an-object-id' }],
    ['state shorter than 32 hex', { state: 'abc' }],
    ['state with non-hex charset', { state: 'g'.repeat(32) }],
    ['challenge shorter than 43', { codeChallenge: 'too-short' }],
    ['challenge with illegal charset', { codeChallenge: `${'A'.repeat(42)}+` }],
  ])(
    'issueMobileAuthHandoff > given %s > rejects before create',
    async (_name, override) => {
      const { service, mobileAuthHandoffModel, userService } = makeService();
      const initiation = service.issueMobileAuthInitiation();

      await expect(
        service.issueMobileAuthHandoff({
          codeChallenge: initiation.code_challenge,
          state: initiation.state,
          userId: USER_ID,
          ...override,
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(userService.findOne).not.toHaveBeenCalled();
      expect(mobileAuthHandoffModel.create).not.toHaveBeenCalled();
    },
  );

  it('issueMobileAuthHandoff > given a disabled user > rejects without persisting a handoff', async () => {
    const { service, userService, mobileAuthHandoffModel } = makeService();
    userService.findOne.mockResolvedValue({
      _id: { toString: () => USER_ID },
      disabled: true,
      email: 'disabled@gogocash.co',
    });
    const initiation = service.issueMobileAuthInitiation();

    await expect(
      service.issueMobileAuthHandoff({
        codeChallenge: initiation.code_challenge,
        state: initiation.state,
        userId: USER_ID,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(mobileAuthHandoffModel.create).not.toHaveBeenCalled();
  });

  it('exchangeMobileAuthHandoff > matching code, state, and verifier returns a fresh session and consumes once', async () => {
    const { service, mobileAuthHandoffModel } = makeService();
    const { initiation, issued } = await issueAttempt(service);

    const session = await service.exchangeMobileAuthHandoff({
      code: issued.code,
      code_verifier: initiation.code_verifier,
      state: issued.state,
    });

    expect(session).toEqual(
      expect.objectContaining({
        access_token: 'signed.jwt.token',
        refresh_token: 'signed.refresh.token',
        _id: USER_ID,
        email: 'member@gogocash.co',
        username: 'member',
        region: 'TH',
        provider: 'google.com',
      }),
    );
    expect(mobileAuthHandoffModel.__store.size).toBe(0);
    await expect(
      service.exchangeMobileAuthHandoff({
        code: issued.code,
        code_verifier: initiation.code_verifier,
        state: issued.state,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it.each([
    ['wrong state', { state: 'd'.repeat(32) }],
    ['wrong verifier', { code_verifier: 'e'.repeat(64) }],
  ])(
    'exchangeMobileAuthHandoff > %s fails without consuming the valid row',
    async (_name, override) => {
      const { service, mobileAuthHandoffModel } = makeService();
      const { initiation, issued } = await issueAttempt(service);

      await expect(
        service.exchangeMobileAuthHandoff({
          code: issued.code,
          code_verifier: initiation.code_verifier,
          state: issued.state,
          ...override,
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(mobileAuthHandoffModel.__store.size).toBe(1);

      await expect(
        service.exchangeMobileAuthHandoff({
          code: issued.code,
          code_verifier: initiation.code_verifier,
          state: issued.state,
        }),
      ).resolves.toEqual(expect.objectContaining({ _id: USER_ID }));
    },
  );

  it('exchangeMobileAuthHandoff > rejects a row older than the exact redemption TTL', async () => {
    const { service, mobileAuthHandoffModel } = makeService();
    const { initiation, issued } = await issueAttempt(service);
    const stored = mobileAuthHandoffModel.__store.get(sha256(issued.code));
    stored.createdAt = new Date(Date.now() - 2 * 60 * 1000 - 1);

    await expect(
      service.exchangeMobileAuthHandoff({
        code: issued.code,
        code_verifier: initiation.code_verifier,
        state: issued.state,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it.each([
    ['code shorter than 64 hex', { code: 'abcd' }],
    ['code with non-hex charset', { code: 'g'.repeat(64) }],
    ['verifier shorter than 64 hex', { code_verifier: 'abcd' }],
    ['verifier with non-hex charset', { code_verifier: 'g'.repeat(64) }],
    ['state shorter than 32 hex', { state: 'abcd' }],
    ['state with non-hex charset', { state: 'g'.repeat(32) }],
  ])(
    'exchangeMobileAuthHandoff > given %s > rejects before findOneAndDelete',
    async (_name, override) => {
      const { service, mobileAuthHandoffModel } = makeService();
      const { initiation, issued } = await issueAttempt(service);

      await expect(
        service.exchangeMobileAuthHandoff({
          code: issued.code,
          code_verifier: initiation.code_verifier,
          state: issued.state,
          ...override,
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(mobileAuthHandoffModel.findOneAndDelete).not.toHaveBeenCalled();
      expect(mobileAuthHandoffModel.__store.size).toBe(1);
    },
  );

  it('exchangeMobileAuthHandoff > given the user is disabled after issue > rejects after consuming the row', async () => {
    const { service, userService, mobileAuthHandoffModel } = makeService();
    const { initiation, issued } = await issueAttempt(service);
    userService.findOne.mockResolvedValue({
      _id: { toString: () => USER_ID },
      disabled: true,
      id_firebase: 'fb-uid-1',
    });

    await expect(
      service.exchangeMobileAuthHandoff({
        code: issued.code,
        code_verifier: initiation.code_verifier,
        state: issued.state,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    // Atomic consume already deleted the row — disabled accounts cannot replay.
    expect(mobileAuthHandoffModel.__store.size).toBe(0);
  });
});
