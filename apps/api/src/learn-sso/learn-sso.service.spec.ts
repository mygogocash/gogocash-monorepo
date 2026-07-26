import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { Types } from 'mongoose';

import { LearnSsoService } from './learn-sso.service';

const CALLBACK = 'https://learn-preview.gogocash.co/auth/learn/callback';
const VERIFIER = 'a'.repeat(43);
const CHALLENGE = createHash('sha256')
  .update(VERIFIER, 'ascii')
  .digest('base64url');

function query<T>(value: T) {
  return { lean: jest.fn().mockResolvedValue(value) };
}

function makeService() {
  const codeModel = {
    create: jest.fn(),
    findOneAndDelete: jest.fn(),
  };
  const sessionModel = {
    create: jest.fn(),
    findOne: jest.fn(),
    findOneAndDelete: jest.fn(),
  };
  const logoutGrantModel = {
    create: jest.fn(),
    findOneAndDelete: jest.fn(),
  };
  const userModel = { findOne: jest.fn() };
  const membershipModel = { findOne: jest.fn() };
  const withdrawService = { checkWithdraw: jest.fn() };

  return {
    codeModel,
    logoutGrantModel,
    membershipModel,
    service: new LearnSsoService(
      codeModel as never,
      sessionModel as never,
      logoutGrantModel as never,
      userModel as never,
      membershipModel as never,
      withdrawService as never,
    ),
    sessionModel,
    userModel,
    withdrawService,
  };
}

function issuedCredential(
  service: LearnSsoService,
  scope: 'code' | 'logout' | 'session',
): string {
  const factory = Reflect.get(service, 'randomSignedCredential') as (
    scope: 'code' | 'logout' | 'session',
  ) => string;
  return factory.call(service, scope);
}

describe('LearnSsoService', () => {
  const priorAllowlist = process.env.LEARN_SSO_REDIRECT_URIS;
  const priorAppEnvironment = process.env.APP_ENV;
  const priorRailwayEnvironment = process.env.RAILWAY_ENVIRONMENT;
  const priorRailwayName = process.env.RAILWAY_ENVIRONMENT_NAME;
  const priorSecret = process.env.LEARN_SSO_SERVER_SECRET;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.LEARN_SSO_REDIRECT_URIS = CALLBACK;
    delete process.env.APP_ENV;
    delete process.env.RAILWAY_ENVIRONMENT;
    delete process.env.RAILWAY_ENVIRONMENT_NAME;
    delete process.env.LEARN_SSO_SERVER_SECRET;
    delete process.env.LEARN_SSO_CODE_TTL_SECONDS;
    delete process.env.LEARN_SESSION_TTL_SECONDS;
  });

  afterAll(() => {
    process.env.LEARN_SSO_REDIRECT_URIS = priorAllowlist;
    process.env.APP_ENV = priorAppEnvironment;
    process.env.RAILWAY_ENVIRONMENT = priorRailwayEnvironment;
    process.env.RAILWAY_ENVIRONMENT_NAME = priorRailwayName;
    process.env.LEARN_SSO_SERVER_SECRET = priorSecret;
  });

  it('mints a 90-second hashed code bound to user, PKCE, and exact redirect', async () => {
    const { codeModel, service, userModel } = makeService();
    const userId = new Types.ObjectId().toString();
    const activeUserQuery = { select: jest.fn() };
    activeUserQuery.select.mockReturnValue(query({ _id: userId }));
    userModel.findOne.mockReturnValue(activeUserQuery);

    const result = await service.authorize(
      { sub: userId },
      {
        state: 'state-state-state-state',
        codeChallenge: CHALLENGE,
        redirectUri: CALLBACK,
        locale: 'th-TH',
        region: 'th',
      },
    );

    expect(result).toMatchObject({
      expiresIn: 90,
      redirectUri: CALLBACK,
      state: 'state-state-state-state',
    });
    expect(result.code).toMatch(/^[A-Za-z0-9_-]{65}$/);
    expect(codeModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        code_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
        code_challenge: CHALLENGE,
        redirect_uri: CALLBACK,
        locale: 'th-TH',
        region: 'TH',
      }),
    );
    expect(codeModel.create.mock.calls[0]?.[0]).not.toHaveProperty('code');
    const expiresAt = codeModel.create.mock.calls[0]?.[0]?.expires_at as Date;
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now() + 85_000);
    expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 90_000);
  });

  it('rejects a lookalike or unlisted redirect before writing a code', async () => {
    const { codeModel, service, userModel } = makeService();
    const activeUserQuery = { select: jest.fn() };
    activeUserQuery.select.mockReturnValue(
      query({ _id: new Types.ObjectId() }),
    );
    userModel.findOne.mockReturnValue(activeUserQuery);

    await expect(
      service.authorize(
        { sub: new Types.ObjectId().toString() },
        {
          state: 'state-state-state-state',
          codeChallenge: CHALLENGE,
          redirectUri:
            'https://learn-preview.gogocash.co.attacker.test/auth/learn/callback',
        },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(codeModel.create).not.toHaveBeenCalled();
  });

  it('fails startup closed when production has no exact redirect allowlist', () => {
    const priorNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    delete process.env.LEARN_SSO_REDIRECT_URIS;
    const { service } = makeService();

    expect(() => service.onModuleInit()).toThrow(
      'LEARN_SSO_REDIRECT_URIS must contain at least one exact HTTPS callback URL.',
    );
    process.env.NODE_ENV = priorNodeEnv;
    process.env.LEARN_SSO_REDIRECT_URIS = CALLBACK;
  });

  it('requires the canonical callback and a strong secret in preview', () => {
    process.env.APP_ENV = 'preview';
    process.env.LEARN_SSO_SERVER_SECRET = 's'.repeat(32);
    process.env.LEARN_SSO_REDIRECT_URIS =
      'https://learn.gogocash.co/auth/learn/callback';
    const { service } = makeService();
    expect(() => service.onModuleInit()).toThrow(
      'must equal the canonical preview callback',
    );

    process.env.LEARN_SSO_REDIRECT_URIS = CALLBACK;
    delete process.env.LEARN_SSO_SERVER_SECRET;
    expect(() => service.onModuleInit()).toThrow(
      'LEARN_SSO_SERVER_SECRET must be at least 32 characters',
    );
  });

  it('atomically consumes a valid code and stores only a session-token hash', async () => {
    const { codeModel, service, sessionModel } = makeService();
    const userId = new Types.ObjectId();
    const code = issuedCredential(service, 'code');
    codeModel.findOneAndDelete.mockReturnValue(
      query({
        code_challenge: CHALLENGE,
        locale: 'en-US',
        region: 'TH',
        user_id: userId,
      }),
    );

    const result = await service.exchange({
      code,
      codeVerifier: VERIFIER,
      redirectUri: CALLBACK,
    });

    expect(result.expiresIn).toBe(604_800);
    expect(result.sessionToken).toMatch(/^[A-Za-z0-9_-]{65}$/);
    expect(codeModel.findOneAndDelete).toHaveBeenCalledWith(
      expect.objectContaining({
        code_hash: createHash('sha256').update(code).digest('hex'),
        redirect_uri: CALLBACK,
        expires_at: { $gt: expect.any(Date) },
      }),
    );
    expect(sessionModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        token_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
        user_id: userId,
      }),
    );
    expect(sessionModel.create.mock.calls[0]?.[0]).not.toHaveProperty(
      'sessionToken',
    );
  });

  it('rejects replayed or expired codes without minting a session', async () => {
    const { codeModel, service, sessionModel } = makeService();
    const code = issuedCredential(service, 'code');
    codeModel.findOneAndDelete.mockReturnValue(query(null));

    await expect(
      service.exchange({
        code,
        codeVerifier: VERIFIER,
        redirectUri: CALLBACK,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(sessionModel.create).not.toHaveBeenCalled();
  });

  it('burns a consumed code when PKCE verification fails', async () => {
    const { codeModel, service, sessionModel } = makeService();
    const code = issuedCredential(service, 'code');
    codeModel.findOneAndDelete.mockReturnValue(
      query({
        code_challenge: 'z'.repeat(43),
        user_id: new Types.ObjectId(),
      }),
    );

    await expect(
      service.exchange({
        code,
        codeVerifier: VERIFIER,
        redirectUri: CALLBACK,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(codeModel.findOneAndDelete).toHaveBeenCalledTimes(1);
    expect(sessionModel.create).not.toHaveBeenCalled();
  });

  it('resolves and revokes only the digest of an opaque Learn credential', async () => {
    const { service, sessionModel } = makeService();
    const userId = new Types.ObjectId();
    sessionModel.findOne.mockReturnValue(
      query({
        _id: new Types.ObjectId(),
        expires_at: new Date(Date.now() + 60_000),
        user_id: userId,
      }),
    );
    sessionModel.findOneAndDelete.mockResolvedValue({
      _id: new Types.ObjectId(),
    });
    const token = issuedCredential(service, 'session');

    await expect(service.resolveSession(token)).resolves.toMatchObject({
      userId: userId.toString(),
    });
    await expect(service.revoke(token)).resolves.toBe(true);
    expect(sessionModel.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        token_hash: createHash('sha256').update(token).digest('hex'),
        expires_at: { $gt: expect.any(Date) },
      }),
    );
    expect(sessionModel.findOneAndDelete).toHaveBeenCalledWith({
      token_hash: createHash('sha256').update(token).digest('hex'),
    });
  });

  it('returns display-safe identity and authoritative THB wallet data', async () => {
    const { membershipModel, service, userModel, withdrawService } =
      makeService();
    const userId = new Types.ObjectId();
    userModel.findOne.mockReturnValue(
      query({
        _id: userId,
        avatar_url: 'https://media.example/avatar.png',
        username: 'Nina',
      }),
    );
    const membershipQuery = {
      populate: jest.fn(),
    };
    membershipQuery.populate.mockReturnValue(
      query({ tier_id: { _id: new Types.ObjectId(), name: 'GoGoPass Pro' } }),
    );
    membershipModel.findOne.mockReturnValue(membershipQuery);
    withdrawService.checkWithdraw.mockResolvedValue({ netAmountTHB: '125.50' });

    await expect(
      service.getProfile({
        id: new Types.ObjectId().toString(),
        userId: userId.toString(),
        expiresAt: new Date(Date.now() + 60_000),
      }),
    ).resolves.toEqual({
      authenticated: true,
      user: {
        id: userId.toString(),
        displayName: 'Nina',
        avatarUrl: 'https://media.example/avatar.png',
        membershipTier: 'GoGoPass Pro',
        wallet: { amount: '125.50', currency: 'THB' },
      },
    });
    expect(withdrawService.checkWithdraw).toHaveBeenCalledWith(
      userId.toString(),
    );
  });

  it('caches the authoritative wallet query briefly per user', async () => {
    const { membershipModel, service, userModel, withdrawService } =
      makeService();
    const userId = new Types.ObjectId();
    userModel.findOne.mockImplementation(() =>
      query({ _id: userId, username: 'Nina' }),
    );
    const membershipQuery = { populate: jest.fn() };
    membershipQuery.populate.mockReturnValue(query(null));
    membershipModel.findOne.mockReturnValue(membershipQuery);
    withdrawService.checkWithdraw.mockResolvedValue({ netAmountTHB: '8.50' });
    const session = {
      id: new Types.ObjectId().toString(),
      userId: userId.toString(),
      expiresAt: new Date(Date.now() + 60_000),
    };

    await service.getProfile(session);
    await service.getProfile(session);
    expect(withdrawService.checkWithdraw).toHaveBeenCalledTimes(1);
  });

  it('keeps the wallet cache bounded and evicts its least recently used entry', async () => {
    const { service, withdrawService } = makeService();
    const walletCache = Reflect.get(service, 'walletCache') as Map<
      string,
      { expiresAt: number; value: Promise<unknown> }
    >;
    const getCachedWalletSummary = Reflect.get(
      service,
      'getCachedWalletSummary',
    ) as (userId: string) => Promise<unknown>;
    const expiresAt = Date.now() + 45_000;

    for (let index = 0; index < 5_000; index += 1) {
      walletCache.set(`user-${index}`, {
        expiresAt,
        value: Promise.resolve({ netAmountTHB: '1.00' }),
      });
    }
    await getCachedWalletSummary.call(service, 'user-0');
    withdrawService.checkWithdraw.mockResolvedValue({ netAmountTHB: '2.00' });
    await getCachedWalletSummary.call(service, 'new-user');

    expect(walletCache).toHaveProperty('size', 5_000);
    expect(walletCache.has('user-0')).toBe(true);
    expect(walletCache.has('user-1')).toBe(false);
    expect(walletCache.has('new-user')).toBe(true);
  });

  it('revokes the exact Learn session before minting a one-time logout grant', async () => {
    const { logoutGrantModel, service, sessionModel } = makeService();
    const userId = new Types.ObjectId();
    const sessionId = new Types.ObjectId();
    const token = issuedCredential(service, 'session');
    sessionModel.findOneAndDelete.mockResolvedValue({ _id: sessionId });

    const result = await service.revokeAndCreateLogoutGrant(
      {
        id: sessionId.toString(),
        userId: userId.toString(),
        expiresAt: new Date(Date.now() + 60_000),
      },
      token,
      'https://learn-preview.gogocash.co/?loggedOut=1',
    );

    expect(result).toMatchObject({
      expiresIn: 90,
      returnTo: 'https://learn-preview.gogocash.co/?loggedOut=1',
    });
    expect(result.logoutState).toMatch(/^[A-Za-z0-9_-]{65}$/);
    expect(sessionModel.findOneAndDelete).toHaveBeenCalledWith({
      _id: sessionId,
      token_hash: createHash('sha256').update(token).digest('hex'),
      expires_at: { $gt: expect.any(Date) },
    });
    expect(logoutGrantModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        state_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
        user_id: userId,
      }),
    );
  });

  it('consumes a logout grant once and binds it to the authenticated user', async () => {
    const { logoutGrantModel, service } = makeService();
    const userId = new Types.ObjectId();
    const state = issuedCredential(service, 'logout');
    const returnTo = 'https://learn-preview.gogocash.co/?loggedOut=1';
    logoutGrantModel.findOneAndDelete.mockReturnValue(
      query({ _id: new Types.ObjectId(), user_id: userId }),
    );

    await expect(
      service.consumeLogoutGrant(
        { sub: userId.toString() },
        { state, returnTo },
      ),
    ).resolves.toEqual({ approved: true, returnTo });
    expect(logoutGrantModel.findOneAndDelete).toHaveBeenCalledWith(
      expect.objectContaining({
        state_hash: createHash('sha256').update(state).digest('hex'),
        user_id: userId,
      }),
    );

    logoutGrantModel.findOneAndDelete.mockReturnValue(query(null));
    const otherState = issuedCredential(service, 'logout');
    await expect(
      service.consumeLogoutGrant(
        { sub: new Types.ObjectId().toString() },
        { state: otherState, returnTo },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects rotating fabricated exchange codes before any database lookup', async () => {
    const { codeModel, service } = makeService();
    codeModel.findOneAndDelete.mockReturnValue(query(null));

    for (let request = 0; request < 300; request += 1) {
      const code = Buffer.from(`exchange-${request}`)
        .toString('base64url')
        .padEnd(65, 'a')
        .slice(0, 65);
      await expect(
        service.exchange({
          code,
          codeVerifier: VERIFIER,
          redirectUri: CALLBACK,
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }
    expect(codeModel.findOneAndDelete).not.toHaveBeenCalled();
  });

  it('rejects rotating fabricated logout grants before any database lookup', async () => {
    const { logoutGrantModel, service } = makeService();
    const userId = new Types.ObjectId().toString();
    const returnTo = 'https://learn-preview.gogocash.co/?loggedOut=1';

    for (let request = 0; request < 300; request += 1) {
      const state = Buffer.from(`logout-${request}`)
        .toString('base64url')
        .padEnd(65, 'a')
        .slice(0, 65);
      await expect(
        service.consumeLogoutGrant({ sub: userId }, { state, returnTo }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
    expect(logoutGrantModel.findOneAndDelete).not.toHaveBeenCalled();
  });
});
