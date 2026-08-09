import { JwtService } from '@nestjs/jwt';
import { UnauthorizedException } from '@nestjs/common';

import {
  AdminSessionService,
  ADMIN_ACCESS_TTL,
  ADMIN_REFRESH_REUSE_DETECTION_FLAG,
  ADMIN_REFRESH_TOKEN_TYPE,
  isAdminRefreshReuseDetectionEnabled,
} from './admin-session.service';

const SECRET = 'test-only-admin-secret-not-a-real-credential';

type Row = {
  _id: string;
  email: string;
  username: string;
  role: string;
  session_version: number;
};

const ADMIN: Row = {
  _id: '507f1f77bcf86cd799439011',
  email: 'root@example.test',
  username: 'root',
  role: 'superadmin',
  session_version: 3,
};

type Chain = {
  admin_id: string;
  chain_id: string;
  current_jti: string;
  revoked_at: Date | null;
};

/**
 * In-memory stand-in for the admin_refresh_chains collection, keyed by
 * chain_id. Only the three operations the service performs are modelled.
 */
function chainStore(seed: Chain[] = []) {
  const rows = new Map(seed.map((c) => [c.chain_id, { ...c }]));
  return {
    rows,
    create: jest.fn(async (doc: Chain) => {
      rows.set(doc.chain_id, { ...doc });
      return doc;
    }),
    findOne: jest.fn((filter: { chain_id: string }) => ({
      lean: () => ({
        exec: async () => rows.get(filter.chain_id) ?? null,
      }),
    })),
    updateOne: jest.fn(
      (
        filter: { chain_id: string; revoked_at?: null },
        update: { $set: Partial<Chain> },
      ) => ({
        exec: async () => {
          const row = rows.get(filter.chain_id);
          const revokedGuardFails =
            filter.revoked_at === null && row?.revoked_at != null;
          if (!row || revokedGuardFails) return { matchedCount: 0 };
          Object.assign(row, update.$set);
          return { matchedCount: 1 };
        },
      }),
    ),
  };
}

function makeService(row: Row | null = ADMIN, chains = chainStore()) {
  const jwt = new JwtService({});
  const findOne = jest.fn().mockReturnValue({
    lean: () => ({ exec: () => Promise.resolve(row) }),
  });
  const service = new AdminSessionService(
    jwt,
    { findOne } as never,
    chains as never,
  );
  return { service, jwt, findOne, chains };
}

describe('AdminSessionService', () => {
  let previous: string | undefined;

  beforeAll(() => {
    previous = process.env.JWT_ADMIN_SECRET;
    process.env.JWT_ADMIN_SECRET = SECRET;
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.JWT_ADMIN_SECRET;
    else process.env.JWT_ADMIN_SECRET = previous;
  });

  const decode = (token: string) =>
    new JwtService({}).verify<Record<string, unknown>>(token, {
      secret: SECRET,
    });

  describe('issueTokens', () => {
    it('mints a SHORT access token, so a stolen one expires quickly', () => {
      const { service } = makeService();
      const { accessToken } = service.issueTokens(ADMIN, {});
      const claims = decode(accessToken);

      const lifetimeSeconds = (claims.exp as number) - (claims.iat as number);
      expect(lifetimeSeconds).toBeLessThanOrEqual(ADMIN_ACCESS_TTL);
      // Pin the intent, not just the number: this must stay far below the old
      // 7-30 DAY admin token that this design replaces.
      expect(lifetimeSeconds).toBeLessThanOrEqual(60 * 60);
    });

    it('marks the refresh token with a distinct type', () => {
      const { service } = makeService();
      const { refreshToken } = service.issueTokens(ADMIN, {});
      expect(decode(refreshToken).typ).toBe(ADMIN_REFRESH_TOKEN_TYPE);
    });

    it('does not mark the access token as a refresh token', () => {
      const { service } = makeService();
      const { accessToken } = service.issueTokens(ADMIN, {});
      expect(decode(accessToken).typ).not.toBe(ADMIN_REFRESH_TOKEN_TYPE);
    });

    it('carries the session_version so a revocation can be detected later', () => {
      const { service } = makeService();
      const { refreshToken } = service.issueTokens(ADMIN, {});
      expect(decode(refreshToken).session_version).toBe(3);
    });
  });

  describe('refresh', () => {
    it('rotates: the returned refresh token is not the one presented', async () => {
      const { service } = makeService();
      const first = service.issueTokens(ADMIN, {});

      const next = await service.refresh(first.refreshToken);

      expect(next.refreshToken).not.toBe(first.refreshToken);
      expect(next.accessToken).toBeTruthy();
    });

    /**
     * The whole point of a separate token type. Without this check the
     * short-lived access token — which is the one exposed to page scripts —
     * could be traded for a long-lived session, collapsing the design back to
     * the thing it replaces.
     */
    it('refuses an ACCESS token presented as a refresh token', async () => {
      const { service } = makeService();
      const { accessToken } = service.issueTokens(ADMIN, {});

      await expect(service.refresh(accessToken)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('refuses a token signed with the wrong secret', async () => {
      const { service } = makeService();
      const forged = new JwtService({}).sign(
        { sub: ADMIN._id, typ: ADMIN_REFRESH_TOKEN_TYPE, session_version: 3 },
        { secret: 'not-the-admin-secret', expiresIn: '30d' },
      );

      await expect(service.refresh(forged)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('refuses when the admin no longer exists', async () => {
      const { service } = makeService(ADMIN);
      const { refreshToken } = service.issueTokens(ADMIN, {});
      const gone = makeService(null);

      await expect(gone.service.refresh(refreshToken)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    /**
     * "Sign out everywhere". Bumping session_version on the stored row must
     * invalidate refresh tokens already in the wild, otherwise offboarding an
     * admin leaves them with up to 30 days of access.
     */
    it('refuses when session_version has moved on since the token was issued', async () => {
      const issuer = makeService(ADMIN);
      const { refreshToken } = issuer.service.issueTokens(ADMIN, {});

      const revoked = makeService({ ...ADMIN, session_version: 4 });

      await expect(
        revoked.service.refresh(refreshToken),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    /**
     * The stored row is authoritative, exactly as AuthAdminGuard treats it. A
     * demotion must take effect on the next refresh rather than persisting for
     * the life of a token the admin already holds.
     */
    it('takes role from the stored row, not from the presented token', async () => {
      const issuer = makeService(ADMIN);
      const { refreshToken } = issuer.service.issueTokens(ADMIN, {});

      const demoted = makeService({ ...ADMIN, role: 'viewer' });
      const next = await demoted.service.refresh(refreshToken);

      expect(decode(next.accessToken).role).toBe('viewer');
    });
  });
});

describe('isAdminRefreshReuseDetectionEnabled', () => {
  it('enables only on the exact string "true"', () => {
    expect(
      isAdminRefreshReuseDetectionEnabled({
        [ADMIN_REFRESH_REUSE_DETECTION_FLAG]: 'true',
      }),
    ).toBe(true);
  });

  it('fails closed on near misses', () => {
    // Same idiom as every other gate in this stack. "TRUE", "1" and "yes" all
    // read as intent to enable and must not be honoured — a flag that guesses
    // is a flag nobody can reason about from a Railway variables screen.
    for (const value of ['TRUE', 'True', '1', 'yes', 'false', '', undefined]) {
      expect(
        isAdminRefreshReuseDetectionEnabled({
          [ADMIN_REFRESH_REUSE_DETECTION_FLAG]: value,
        }),
      ).toBe(false);
    }
  });
});

describe('refresh-token reuse detection', () => {
  const FLAG = ADMIN_REFRESH_REUSE_DETECTION_FLAG;
  let previousSecret: string | undefined;

  beforeAll(() => {
    previousSecret = process.env.JWT_ADMIN_SECRET;
    process.env.JWT_ADMIN_SECRET = SECRET;
  });
  afterAll(() => {
    if (previousSecret === undefined) delete process.env.JWT_ADMIN_SECRET;
    else process.env.JWT_ADMIN_SECRET = previousSecret;
  });
  afterEach(() => {
    delete process.env[FLAG];
  });

  function decode(jwt: JwtService, token: string) {
    return jwt.verify<{ jti?: string; chain?: string }>(token, {
      secret: SECRET,
    });
  }

  describe('disabled (the default)', () => {
    it('touches the chain store not at all', async () => {
      const { service, chains } = makeService();
      const first = service.issueTokens(ADMIN, { rememberMe: false });

      await service.refresh(first.refreshToken);

      // Default-off must be genuinely inert: no reads, no writes, no new
      // collection appearing in a database nobody expected it in.
      expect(chains.create).not.toHaveBeenCalled();
      expect(chains.findOne).not.toHaveBeenCalled();
      expect(chains.updateOne).not.toHaveBeenCalled();
    });

    it('lets a replayed token keep working — this is the gap being closed', async () => {
      const { service } = makeService();
      const first = service.issueTokens(ADMIN, { rememberMe: false });

      await service.refresh(first.refreshToken);
      // The whole point of F1: with detection off the original token is still
      // good, for its full 7 days, with no signal.
      await expect(service.refresh(first.refreshToken)).resolves.toBeDefined();
    });
  });

  describe('enabled', () => {
    beforeEach(() => {
      process.env[FLAG] = 'true';
    });

    it('adopts a pre-existing token instead of signing it out', async () => {
      const { service, jwt, chains } = makeService();
      // Minted before the flag flipped, so it carries no chain claim.
      const legacy = service.issueTokens(ADMIN, { rememberMe: false });
      expect(decode(jwt, legacy.refreshToken).chain).toBeUndefined();

      const rotated = await service.refresh(legacy.refreshToken);

      // Rejecting these would sign out every live session the instant the flag
      // is set. That is an outage, not a security win.
      expect(chains.create).toHaveBeenCalledTimes(1);
      expect(decode(jwt, rotated.refreshToken).chain).toEqual(
        expect.any(String),
      );
    });

    it('rotates within one chain across repeated refreshes', async () => {
      const { service, jwt, chains } = makeService();
      const start = service.issueTokens(ADMIN, { rememberMe: false });

      const one = await service.refresh(start.refreshToken);
      const two = await service.refresh(one.refreshToken);
      const three = await service.refresh(two.refreshToken);

      const chainId = decode(jwt, one.refreshToken).chain;
      expect(decode(jwt, three.refreshToken).chain).toBe(chainId);
      // One chain, not one per rotation.
      expect(chains.rows.size).toBe(1);
    });

    it('DETECTS reuse and kills the chain for both parties', async () => {
      const { service } = makeService();
      const start = service.issueTokens(ADMIN, { rememberMe: false });
      const legit = await service.refresh(start.refreshToken);
      await service.refresh(legit.refreshToken);

      // The thief presents the copy they took before the operator rotated.
      await expect(service.refresh(legit.refreshToken)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('signs the LEGITIMATE holder out too, deliberately', async () => {
      const { service } = makeService();
      const start = service.issueTokens(ADMIN, { rememberMe: false });
      const a = await service.refresh(start.refreshToken);
      const b = await service.refresh(a.refreshToken);

      await expect(service.refresh(a.refreshToken)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      // Once two parties hold a valid token there is no way to tell which is
      // the operator, so the newest token dies as well. Sign in again.
      await expect(service.refresh(b.refreshToken)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('keeps two devices independent', async () => {
      const { service } = makeService();
      const phone = await service.refresh(
        service.issueTokens(ADMIN, { rememberMe: false }).refreshToken,
      );
      const laptop = await service.refresh(
        service.issueTokens(ADMIN, { rememberMe: false }).refreshToken,
      );

      // A single current_jti on the admin row would make these two evict each
      // other forever. Both must keep rotating.
      await expect(service.refresh(phone.refreshToken)).resolves.toBeDefined();
      await expect(service.refresh(laptop.refreshToken)).resolves.toBeDefined();
    });

    it('refuses a token whose chain is gone rather than starting a new one', async () => {
      const { service, chains } = makeService();
      const live = await service.refresh(
        service.issueTokens(ADMIN, { rememberMe: false }).refreshToken,
      );
      chains.rows.clear();

      // Adopting here would hand a thief a trivial bypass: present a token
      // whose chain we no longer hold and get a fresh, tracked session.
      await expect(service.refresh(live.refreshToken)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('refuses a chain belonging to another admin', async () => {
      const { service, chains } = makeService();
      const live = await service.refresh(
        service.issueTokens(ADMIN, { rememberMe: false }).refreshToken,
      );
      for (const row of chains.rows.values()) {
        row.admin_id = '507f1f77bcf86cd799439099';
      }

      await expect(service.refresh(live.refreshToken)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('returns 503, NOT 401, when the chain store is unreachable', async () => {
      const chains = chainStore();
      chains.findOne.mockImplementation(() => ({
        lean: () => ({
          exec: async () => {
            throw new Error('connection reset');
          },
        }),
      }));
      const { service } = makeService(ADMIN, chains);
      const live = service.issueTokens(ADMIN, {
        rememberMe: false,
        chainId: 'chain-1',
      });

      // 401 here would sign out every admin during a Mongo blip. The native
      // client clears its session on 401 and keeps it on 503, so this
      // distinction is what stops a wobble becoming a fleet-wide sign-in.
      await expect(service.refresh(live.refreshToken)).rejects.toMatchObject({
        status: 503,
      });
    });

    it('does not resurrect a chain revoked mid-rotation', async () => {
      const chains = chainStore();
      const { service } = makeService(ADMIN, chains);
      const live = await service.refresh(
        service.issueTokens(ADMIN, { rememberMe: false }).refreshToken,
      );
      for (const row of chains.rows.values()) row.revoked_at = new Date();

      await expect(service.refresh(live.refreshToken)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('still enforces session_version before any chain work', async () => {
      const { service, chains } = makeService();
      const stale = service.issueTokens(
        { ...ADMIN, session_version: 1 },
        { rememberMe: false },
      );

      await expect(service.refresh(stale.refreshToken)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      // Revocation must short-circuit ahead of the store: a revoked admin
      // should never cause a write.
      expect(chains.create).not.toHaveBeenCalled();
    });
  });
});
