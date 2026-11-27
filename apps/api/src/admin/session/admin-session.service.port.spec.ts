import {
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

import type {
  AdminRefreshChainRow,
  AdminSessionAdminRow,
  AdminSessionVersionWrite,
} from './admin-session.port';
import { ADMIN_MCP_SESSION_GENERATION_FLAG } from './admin-mcp-session';
import {
  ADMIN_REFRESH_REUSE_DETECTION_FLAG,
  ADMIN_REFRESH_TOKEN_TYPE,
  AdminSessionService,
} from './admin-session.service';

/**
 * #6402 Part 16: `AdminSessionService` on a stand-in `AdminSessionPort`, in
 * CI. What the service hands each port method, and what it makes of each
 * answer: every store call that fails on its own, as a rejection (how the
 * adapter's bad-id cast surfaces) or as a throw at the call, answers 503 and
 * runs nothing after it; each named adoption result lets the refresh go on; and
 * each condition the calls sit behind is false on its own in one step, so
 * dropping it changes an answer here.
 */
const SECRET = 'test-only-admin-port-secret-not-a-real-credential';
const ADMIN_HEX = '507f1f77bcf86cd799439011';
const CHAIN = '16c0cccc-0000-4000-8000-000000000001';
const JTI = '16a0aaaa-0000-4000-8000-000000000001';
const OTHER_JTI = '16a0aaaa-0000-4000-8000-000000000002';
const NOW = Date.parse('2099-11-23T05:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const SEVEN_DAYS = new Date(NOW + 7 * DAY_MS);
const THIRTY_DAYS = new Date(NOW + 30 * DAY_MS);
const STORE_DOWN = new Error('store down');

const ADMIN: AdminSessionAdminRow = {
  _id: ADMIN_HEX,
  email: 'admin@example.invalid',
  username: 'Synthetic Admin',
  role: 'superadmin',
  session_version: 3,
};

function liveChain(currentJti: string): AdminRefreshChainRow {
  return {
    admin_id: ADMIN_HEX,
    chain_id: CHAIN,
    session_channel: 'web',
    current_jti: currentJti,
    revoked_at: null,
    expires_at: SEVEN_DAYS,
  };
}

type StubPort = {
  findAdminById: jest.Mock;
  bumpSessionVersion: jest.Mock;
  startChain: jest.Mock;
  adoptChain: jest.Mock;
  rotateChain: jest.Mock;
  revokeChain: jest.Mock;
};

function stubPort(overrides: Partial<StubPort> = {}): StubPort {
  return {
    findAdminById: jest.fn().mockResolvedValue({ ...ADMIN }),
    bumpSessionVersion: jest.fn().mockResolvedValue({
      acknowledged: true,
      matchedCount: 1,
      modifiedCount: 1,
    } satisfies AdminSessionVersionWrite),
    startChain: jest.fn().mockResolvedValue(undefined),
    adoptChain: jest.fn().mockResolvedValue('adopted'),
    rotateChain: jest.fn((rotation: { presentedJti: string }) =>
      Promise.resolve(liveChain(rotation.presentedJti)),
    ),
    revokeChain: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

const failing = () => jest.fn().mockRejectedValue(STORE_DOWN);
const throwingAtTheCall = () =>
  jest.fn(() => {
    throw new Error('thrown at the call');
  });

function serviceOver(port: StubPort) {
  return new AdminSessionService(new JwtService({}), port as never);
}

/** A refresh token as the service mints them; `undefined` leaves a claim out. */
function refreshToken(
  claims: Record<string, unknown> = {},
  expiresIn = 3600,
): string {
  const payload: Record<string, unknown> = {
    sub: ADMIN_HEX,
    typ: ADMIN_REFRESH_TOKEN_TYPE,
    session_channel: 'web',
    session_version: 3,
    remember: false,
    jti: JTI,
    chain: CHAIN,
    chain_persisted: true,
    ...claims,
  };
  for (const key of Object.keys(payload)) {
    if (payload[key] === undefined) delete payload[key];
  }
  return new JwtService({}).sign(payload, { secret: SECRET, expiresIn });
}

const claimsOf = (token: string) =>
  new JwtService({}).verify<Record<string, unknown>>(token, {
    secret: SECRET,
  });

describe('AdminSessionService on its port (#6402 Part 16)', () => {
  let previousSecret: string | undefined;
  let errors: jest.SpyInstance;
  let warnings: jest.SpyInstance;

  beforeEach(() => {
    previousSecret = process.env.JWT_ADMIN_SECRET;
    process.env.JWT_ADMIN_SECRET = SECRET;
    jest.useFakeTimers({ now: NOW });
    errors = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    warnings = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    delete process.env[ADMIN_REFRESH_REUSE_DETECTION_FLAG];
    if (previousSecret === undefined) delete process.env.JWT_ADMIN_SECRET;
    else process.env.JWT_ADMIN_SECRET = previousSecret;
  });

  describe('refresh: the admin read', () => {
    it('reads the admin by the subject the token names', async () => {
      const port = stubPort();
      await serviceOver(port).refresh(refreshToken(), 'web');
      expect(port.findAdminById).toHaveBeenCalledWith(ADMIN_HEX);
    });

    it.each([
      ['rejects', failing],
      ['throws at the call (a bad id cast)', throwingAtTheCall],
    ])(
      'answers 503 and goes no further when the admin read %s',
      async (_how, make) => {
        const port = stubPort({ findAdminById: make() });
        await expect(
          serviceOver(port).refresh(refreshToken(), 'web'),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect(port.adoptChain).not.toHaveBeenCalled();
        expect(port.rotateChain).not.toHaveBeenCalled();
        expect(errors).toHaveBeenCalledWith(
          expect.stringMatching(/^Admin session store unavailable: Error: /),
        );
      },
    );

    it('answers 401 when no admin has the id, and goes no further', async () => {
      const port = stubPort({
        findAdminById: jest.fn().mockResolvedValue(null),
      });
      await expect(
        serviceOver(port).refresh(refreshToken(), 'web'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(port.rotateChain).not.toHaveBeenCalled();
    });
  });

  describe('refresh: the version gate, each condition alone', () => {
    it.each([
      // !Number.isSafeInteger alone: the stored version is the same fraction.
      ['a fraction the admin row also holds', 3.5, 3.5],
      // < 0 alone: the stored version is the same negative number.
      ['a negative version the admin row also holds', -1, -1],
      // !== current alone.
      ['a version the admin moved past', 3, 4],
    ])('refuses %s', async (_name, presented, stored) => {
      const port = stubPort({
        findAdminById: jest
          .fn()
          .mockResolvedValue({ ...ADMIN, session_version: stored }),
      });
      await expect(
        serviceOver(port).refresh(
          refreshToken({ session_version: presented }),
          'web',
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(warnings).toHaveBeenCalledWith(
        'Admin refresh rejected: admin session was revoked',
      );
      expect(port.rotateChain).not.toHaveBeenCalled();
    });

    it('lets version 0 through for a row with no version', async () => {
      const { session_version: _ignored, ...noVersion } = ADMIN;
      const port = stubPort({
        findAdminById: jest.fn().mockResolvedValue(noVersion),
      });
      await serviceOver(port).refresh(
        refreshToken({ session_version: 0 }),
        'web',
      );
      expect(port.rotateChain).toHaveBeenCalledTimes(1);
    });
  });

  describe('refresh: adopting a chain the login did not store', () => {
    it('adopts only when the token says the chain was not stored, with its token id and a seven-day expiry', async () => {
      const port = stubPort();
      await serviceOver(port).refresh(
        refreshToken({ chain_persisted: false }),
        'web',
      );
      expect(port.adoptChain).toHaveBeenCalledWith({
        adminId: ADMIN_HEX,
        chainId: CHAIN,
        channel: 'web',
        currentJti: JTI,
        expiresAt: SEVEN_DAYS,
      });
      expect(port.adoptChain.mock.invocationCallOrder[0]).toBeLessThan(
        port.rotateChain.mock.invocationCallOrder[0],
      );
    });

    it('adopts a remembered session for thirty days', async () => {
      const port = stubPort();
      await serviceOver(port).refresh(
        refreshToken({ chain_persisted: false, remember: true }),
        'web',
      );
      expect(port.adoptChain).toHaveBeenCalledWith(
        expect.objectContaining({ expiresAt: THIRTY_DAYS }),
      );
    });

    it.each([
      ['says it was stored', true],
      ['does not say', undefined],
    ])('does not adopt when the token %s', async (_how, persisted) => {
      const port = stubPort();
      await serviceOver(port).refresh(
        refreshToken({ chain_persisted: persisted }),
        'web',
      );
      expect(port.adoptChain).not.toHaveBeenCalled();
      expect(port.rotateChain).toHaveBeenCalledTimes(1);
    });

    it.each(['adopted', 'already_exists'])(
      'goes on to the rotation when the store answers %s',
      async (answer) => {
        const port = stubPort({
          adoptChain: jest.fn().mockResolvedValue(answer),
        });
        const tokens = await serviceOver(port).refresh(
          refreshToken({ chain_persisted: false }),
          'web',
        );
        expect(port.rotateChain).toHaveBeenCalledTimes(1);
        expect(claimsOf(tokens.refreshToken)).toMatchObject({
          chain: CHAIN,
          chain_persisted: true,
        });
      },
    );

    it.each([
      ['rejects', failing],
      ['throws at the call', throwingAtTheCall],
    ])(
      'answers 503 and does not rotate when the adoption %s',
      async (_how, make) => {
        const port = stubPort({ adoptChain: make() });
        await expect(
          serviceOver(port).refresh(
            refreshToken({ chain_persisted: false }),
            'web',
          ),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect(port.rotateChain).not.toHaveBeenCalled();
      },
    );

    it('refuses a token from before chains without touching the store', async () => {
      const port = stubPort();
      await expect(
        serviceOver(port).refresh(
          refreshToken({ chain: undefined, chain_persisted: undefined }),
          'web',
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(port.adoptChain).not.toHaveBeenCalled();
      expect(port.rotateChain).not.toHaveBeenCalled();
    });
  });

  describe('refresh: the rotation', () => {
    it('hands the store the successor the answer carries, its expiry and the time a reuse ends the chain', async () => {
      const port = stubPort();
      const tokens = await serviceOver(port).refresh(refreshToken(), 'web');
      const successor = claimsOf(tokens.refreshToken);
      expect(port.rotateChain).toHaveBeenCalledWith({
        adminId: ADMIN_HEX,
        chainId: CHAIN,
        channel: 'web',
        presentedJti: JTI,
        nextJti: successor.jti,
        nextExpiresAt: SEVEN_DAYS,
        revokedAt: new Date(NOW),
      });
      expect(tokens.jti).toBe(successor.jti);
    });

    it('answers 401 when no live chain matches', async () => {
      const port = stubPort({ rotateChain: jest.fn().mockResolvedValue(null) });
      await expect(
        serviceOver(port).refresh(refreshToken(), 'web'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(warnings).toHaveBeenCalledWith(
        'Admin refresh rejected: refresh chain is not live for this session',
      );
    });

    it('answers 401 and logs the reuse when the chain held another token id', async () => {
      const port = stubPort({
        rotateChain: jest.fn().mockResolvedValue(liveChain(OTHER_JTI)),
      });
      await expect(
        serviceOver(port).refresh(refreshToken(), 'web'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(errors).toHaveBeenCalledWith(
        `Admin refresh token REUSE detected for admin ${ADMIN_HEX}; chain ${CHAIN} revoked.`,
      );
    });

    it.each([
      ['rejects', failing],
      ['throws at the call', throwingAtTheCall],
    ])('answers 503 when the rotation %s', async (_how, make) => {
      const port = stubPort({ rotateChain: make() });
      await expect(
        serviceOver(port).refresh(refreshToken(), 'web'),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });

  describe('the MCP channel', () => {
    it('refuses a refresh and a logout presented on the MCP channel before touching the store', async () => {
      const port = stubPort();
      const token = refreshToken({ session_channel: 'mcp' });
      const service = serviceOver(port);
      await expect(
        service.refresh(token, 'mcp' as 'web'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(
        service.revoke(token, 'mcp' as 'web'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(warnings).toHaveBeenCalledWith(
        'Admin refresh rejected: MCP sessions do not use refresh tokens',
      );
      for (const method of Object.values(port)) {
        expect(method).not.toHaveBeenCalled();
      }
    });
  });

  describe('revoke (logout)', () => {
    it('keeps the fallback expiry for a token whose own expiry is not a whole second', async () => {
      const port = stubPort();
      const payload = {
        sub: ADMIN_HEX,
        typ: ADMIN_REFRESH_TOKEN_TYPE,
        session_channel: 'web',
        session_version: 3,
        remember: false,
        jti: JTI,
        chain: CHAIN,
        chain_persisted: true,
        exp: NOW / 1000 + 3600.5,
      };
      const token = new JwtService({}).sign(payload, { secret: SECRET });
      await serviceOver(port).revoke(token, 'web');
      expect(port.revokeChain).toHaveBeenCalledWith(
        expect.objectContaining({ expiresAt: SEVEN_DAYS }),
      );
    });

    it("ends the presented chain at the token's own expiry", async () => {
      const port = stubPort();
      const token = refreshToken({}, 3600);
      await serviceOver(port).revoke(token, 'web');
      expect(port.revokeChain).toHaveBeenCalledWith({
        adminId: ADMIN_HEX,
        chainId: CHAIN,
        channel: 'web',
        presentedJti: JTI,
        expiresAt: new Date((claimsOf(token).exp as number) * 1000),
        revokedAt: new Date(NOW),
      });
      expect(port.bumpSessionVersion).not.toHaveBeenCalled();
    });

    it.each([
      ['rejects', failing],
      ['throws at the call', throwingAtTheCall],
    ])('answers 503 when the tombstone %s', async (_how, make) => {
      const port = stubPort({ revokeChain: make() });
      await expect(
        serviceOver(port).revoke(refreshToken(), 'web'),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('ends the account generation for a token with no chain', async () => {
      const port = stubPort();
      await serviceOver(port).revoke(
        refreshToken({ chain: undefined, chain_persisted: undefined }),
        'web',
      );
      expect(port.bumpSessionVersion).toHaveBeenCalledWith(ADMIN_HEX, 3);
      expect(port.revokeChain).not.toHaveBeenCalled();
    });

    it.each([
      ['a version sent as text', '3'],
      ['a fractional version', 3.5],
      ['a negative version', -1],
    ])(
      'refuses a token with no chain and %s without touching the store',
      async (_name, version) => {
        const port = stubPort();
        await expect(
          serviceOver(port).revoke(
            refreshToken({
              chain: undefined,
              chain_persisted: undefined,
              session_version: version,
            }),
            'web',
          ),
        ).rejects.toBeInstanceOf(UnauthorizedException);
        expect(port.bumpSessionVersion).not.toHaveBeenCalled();
        // The logout's own check refuses first. `revokeAllForCurrentVersion`
        // repeats it and would answer the same 401, so only this line tells
        // the two apart (the generation's own warning is another text).
        expect(warnings.mock.calls).toEqual([
          [
            'Admin refresh rejected: refresh token has no valid session version',
          ],
        ]);
      },
    );
  });

  describe('revokeAllForCurrentVersion (the account generation)', () => {
    it('hands the store the subject and the version as given', async () => {
      const port = stubPort();
      await serviceOver(port).revokeAllForCurrentVersion(ADMIN_HEX, 0);
      expect(port.bumpSessionVersion).toHaveBeenCalledWith(ADMIN_HEX, 0);
    });

    it.each([
      ['a subject that is not an admin id', 'recorder-admin', 3],
      ['a fractional version', ADMIN_HEX, 3.5],
      ['a negative version', ADMIN_HEX, -1],
    ])(
      'refuses %s without touching the store',
      async (_name, subject, version) => {
        const port = stubPort();
        await expect(
          serviceOver(port).revokeAllForCurrentVersion(subject, version),
        ).rejects.toBeInstanceOf(UnauthorizedException);
        expect(port.bumpSessionVersion).not.toHaveBeenCalled();
      },
    );

    it.each([
      // acknowledged !== true alone: the counts say one row moved.
      [
        'unacknowledged',
        { acknowledged: false, matchedCount: 1, modifiedCount: 1 },
      ],
      // matchedCount !== 1 alone: one row reported changed.
      [
        'matched two rows',
        { acknowledged: true, matchedCount: 2, modifiedCount: 1 },
      ],
      // modifiedCount !== 1 alone.
      [
        'matched without a change',
        { acknowledged: true, matchedCount: 1, modifiedCount: 0 },
      ],
    ])('answers 503 for a write that was %s', async (_name, write) => {
      const port = stubPort({
        bumpSessionVersion: jest.fn().mockResolvedValue(write),
      });
      await expect(
        serviceOver(port).revokeAllForCurrentVersion(ADMIN_HEX, 3),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it.each([
      [
        'matched no row (the generation moved on)',
        { acknowledged: true, matchedCount: 0, modifiedCount: 0 },
      ],
      [
        'applied once',
        { acknowledged: true, matchedCount: 1, modifiedCount: 1 },
      ],
    ])('succeeds for a write that %s', async (_name, write) => {
      const port = stubPort({
        bumpSessionVersion: jest.fn().mockResolvedValue(write),
      });
      await expect(
        serviceOver(port).revokeAllForCurrentVersion(ADMIN_HEX, 3),
      ).resolves.toBeUndefined();
    });

    it.each([
      ['rejects', failing],
      ['throws at the call', throwingAtTheCall],
    ])('answers 503 when the write %s', async (_how, make) => {
      const port = stubPort({ bumpSessionVersion: make() });
      await expect(
        serviceOver(port).revokeAllForCurrentVersion(ADMIN_HEX, 3),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });

  describe('startSession with tracking on', () => {
    beforeEach(() => {
      process.env[ADMIN_REFRESH_REUSE_DETECTION_FLAG] = 'true';
    });

    it("stores the new chain with the token's chain id, token id and expiry", async () => {
      const port = stubPort();
      const tokens = await serviceOver(port).startSession(
        { _id: ADMIN_HEX, session_version: 3 },
        { channel: 'web', rememberMe: true },
      );
      expect(port.startChain).toHaveBeenCalledWith({
        adminId: ADMIN_HEX,
        chainId: claimsOf(tokens.refreshToken).chain,
        channel: 'web',
        currentJti: tokens.jti,
        expiresAt: THIRTY_DAYS,
      });
    });

    it.each([
      ['rejects', failing],
      ['throws at the call', throwingAtTheCall],
    ])('answers 503 when storing the chain %s', async (_how, make) => {
      const port = stubPort({ startChain: make() });
      await expect(
        serviceOver(port).startSession({ _id: ADMIN_HEX }, { channel: 'web' }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('refuses an admin whose id is not an admin id without touching the store', async () => {
      const port = stubPort();
      await expect(
        serviceOver(port).startSession(
          { _id: 'recorder-admin' },
          { channel: 'web' },
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(port.startChain).not.toHaveBeenCalled();
    });

    it('stores no chain while tracking is off', async () => {
      delete process.env[ADMIN_REFRESH_REUSE_DETECTION_FLAG];
      const port = stubPort();
      await serviceOver(port).startSession(
        { _id: ADMIN_HEX },
        { channel: 'web' },
      );
      expect(port.startChain).not.toHaveBeenCalled();
    });

    it('stores no chain for an MCP session, tracking on or not', async () => {
      const previousGeneration = process.env[ADMIN_MCP_SESSION_GENERATION_FLAG];
      process.env[ADMIN_MCP_SESSION_GENERATION_FLAG] = 'port-spec-generation-1';
      try {
        const port = stubPort();
        const tokens = await serviceOver(port).startSession(
          { _id: ADMIN_HEX },
          { channel: 'mcp' },
        );
        expect(tokens.refreshToken).toBe('');
        expect(port.startChain).not.toHaveBeenCalled();
      } finally {
        if (previousGeneration === undefined) {
          delete process.env[ADMIN_MCP_SESSION_GENERATION_FLAG];
        } else {
          process.env[ADMIN_MCP_SESSION_GENERATION_FLAG] = previousGeneration;
        }
      }
    });
  });
});
