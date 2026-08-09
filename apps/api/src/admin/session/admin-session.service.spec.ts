import { JwtService } from '@nestjs/jwt';
import { UnauthorizedException } from '@nestjs/common';

import {
  AdminSessionService,
  ADMIN_ACCESS_TTL,
  ADMIN_REFRESH_TOKEN_TYPE,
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

function makeService(row: Row | null = ADMIN) {
  const jwt = new JwtService({});
  const findOne = jest.fn().mockReturnValue({
    lean: () => ({ exec: () => Promise.resolve(row) }),
  });
  const service = new AdminSessionService(jwt, {
    findOne,
  } as never);
  return { service, jwt, findOne };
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
