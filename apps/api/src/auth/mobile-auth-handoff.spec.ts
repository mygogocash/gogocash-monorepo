import { UnauthorizedException } from '@nestjs/common';
import { createHash } from 'crypto';

import { AuthService } from './auth.service';

const USER_ID = '507f191e810c19729de860ea';

function hashCode(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

function makeService() {
  const userService = {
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

  const pointModel: any = jest.fn();
  const siweNonceModel = {
    create: jest.fn(),
    findOneAndDelete: jest.fn(),
  };
  const telegramAuthReplayModel = {
    findOneAndUpdate: jest.fn(),
  };

  const handoffStore = new Map<string, Record<string, unknown>>();
  const mobileAuthHandoffModel = {
    create: jest.fn(async (doc: Record<string, unknown>) => {
      handoffStore.set(String(doc.code_hash), doc);
      return doc;
    }),
    findOneAndDelete: jest.fn(
      async (filter: { code_hash?: string; state?: string }) => {
        const key = String(filter.code_hash ?? '');
        const existing = handoffStore.get(key);
        if (!existing) return null;
        if (existing.state !== filter.state) return null;
        handoffStore.delete(key);
        return existing;
      },
    ),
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
    pointModel as any,
    siweNonceModel as any,
    telegramAuthReplayModel as any,
    mobileAuthHandoffModel as any,
    accountRegistration as any,
  );

  return {
    service,
    userService,
    mobileAuthHandoffModel,
  };
}

describe('AuthService mobile auth handoff', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = 'test-jwt-secret';
  });

  it('issueMobileAuthHandoff > given a valid user and access token > then it returns code+state and persists a hash', async () => {
    const { service, mobileAuthHandoffModel } = makeService();

    const result = await service.issueMobileAuthHandoff({
      userId: USER_ID,
      accessToken: 'backend.jwt.token',
    });

    expect(result.code).toMatch(/^[0-9a-f]{64}$/);
    expect(result.state).toMatch(/^[0-9a-f]{32}$/);
    expect(mobileAuthHandoffModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        code_hash: hashCode(result.code),
        state: result.state,
        user_id: USER_ID,
        access_token: 'backend.jwt.token',
        session: expect.objectContaining({
          _id: USER_ID,
          email: 'member@gogocash.co',
          username: 'member',
          region: 'TH',
          provider: 'google.com',
        }),
      }),
    );
  });

  it('issueMobileAuthHandoff > given a missing user > then it throws UnauthorizedException', async () => {
    const { service, userService } = makeService();
    userService.findOne.mockResolvedValue(null);

    await expect(
      service.issueMobileAuthHandoff({
        userId: USER_ID,
        accessToken: 'backend.jwt.token',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('exchangeMobileAuthHandoff > given a fresh code+state > then it returns a MobileSession and consumes the row', async () => {
    const { service, mobileAuthHandoffModel } = makeService();
    const issued = await service.issueMobileAuthHandoff({
      userId: USER_ID,
      accessToken: 'backend.jwt.token',
    });

    const session = await service.exchangeMobileAuthHandoff({
      code: issued.code,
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
  });

  it('exchangeMobileAuthHandoff > given a replayed code+state > then it throws UnauthorizedException', async () => {
    const { service } = makeService();
    const issued = await service.issueMobileAuthHandoff({
      userId: USER_ID,
      accessToken: 'backend.jwt.token',
    });

    await service.exchangeMobileAuthHandoff({
      code: issued.code,
      state: issued.state,
    });

    await expect(
      service.exchangeMobileAuthHandoff({
        code: issued.code,
        state: issued.state,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('exchangeMobileAuthHandoff > given a wrong state > then it throws UnauthorizedException', async () => {
    const { service } = makeService();
    const issued = await service.issueMobileAuthHandoff({
      userId: USER_ID,
      accessToken: 'backend.jwt.token',
    });

    await expect(
      service.exchangeMobileAuthHandoff({
        code: issued.code,
        state: 'deadbeefdeadbeefdeadbeefdeadbeef',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
