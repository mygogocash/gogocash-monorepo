import { randomUUID } from 'node:crypto';

import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { UserAdmin } from '../user-admin/schemas/user-admin.schema';

/**
 * Admin session tokens.
 *
 * Replaces a single 7-to-30 DAY admin JWT with a short access token plus a
 * long-lived refresh token. The admin panel is becoming a static SPA with no
 * server of its own, so the credential has to live in the browser; the refresh
 * token is delivered in an httpOnly, path-scoped cookie (admin-session-cookie.ts)
 * and the access token is the only value page scripts ever hold.
 *
 * Same secret as the access token, distinguished by `typ`, mirroring the
 * customer flow in auth.service.ts. A separate secret would only help if one
 * leaked independently of the other, which is not a threat this deployment has —
 * both live in the same process environment. The `typ` check is what actually
 * prevents an access token being traded up for a session.
 */
export const ADMIN_ACCESS_TTL = 15 * 60;
export const ADMIN_REFRESH_TOKEN_TYPE = 'admin_refresh';

const REFRESH_TTL_DEFAULT = 7 * 24 * 60 * 60;
const REFRESH_TTL_REMEMBERED = 30 * 24 * 60 * 60;

export type AdminSessionSubject = {
  _id: unknown;
  email?: string;
  username?: string;
  role?: string;
  session_version?: number;
};

export type AdminSessionTokens = {
  accessToken: string;
  refreshToken: string;
  refreshTtlSeconds: number;
};

type RefreshClaims = {
  sub?: unknown;
  typ?: unknown;
  session_version?: unknown;
  remember?: unknown;
};

@Injectable()
export class AdminSessionService {
  private readonly logger = new Logger(AdminSessionService.name);

  constructor(
    private readonly jwtService: JwtService,
    @InjectModel(UserAdmin.name)
    private readonly userAdmin: Model<UserAdmin>,
  ) {}

  private get secret(): string | undefined {
    return process.env.JWT_ADMIN_SECRET;
  }

  issueTokens(
    admin: AdminSessionSubject,
    options: { rememberMe?: boolean },
  ): AdminSessionTokens {
    const sessionVersion = admin.session_version ?? 0;
    const refreshTtlSeconds = options.rememberMe
      ? REFRESH_TTL_REMEMBERED
      : REFRESH_TTL_DEFAULT;

    const accessToken = this.jwtService.sign(
      {
        sub: admin._id,
        email: admin.email,
        username: admin.username,
        role: admin.role,
        session_version: sessionVersion,
      },
      { secret: this.secret, expiresIn: ADMIN_ACCESS_TTL },
    );

    // Deliberately minimal: identity, type, and the revocation counter. No role
    // and no email, because nothing downstream may trust this token's contents —
    // `refresh` re-reads the stored row and rebuilds the access token from it.
    //
    // `jti` is load-bearing, not decoration. Without it the payload is fully
    // determined by (admin, session_version, remember), and `iat` has only
    // one-second resolution — so two refreshes inside the same second produced a
    // BYTE-IDENTICAL token and "rotation" silently did nothing. A caught
    // regression, pinned by the rotation test. It is also the value any future
    // reuse detection has to store, since it is the only thing distinguishing
    // one issued refresh token from its successor.
    const refreshToken = this.jwtService.sign(
      {
        sub: admin._id,
        typ: ADMIN_REFRESH_TOKEN_TYPE,
        session_version: sessionVersion,
        remember: Boolean(options.rememberMe),
        jti: randomUUID(),
      },
      { secret: this.secret, expiresIn: refreshTtlSeconds },
    );

    return { accessToken, refreshToken, refreshTtlSeconds };
  }

  /**
   * Verify a refresh token and issue a NEW pair. Rotation is unconditional: the
   * presented token's replacement is always minted, so a caller cannot keep
   * using one value indefinitely.
   *
   * Every failure path raises the same generic UnauthorizedException. The caller
   * must not learn whether a token was malformed, expired, belonged to a deleted
   * admin, or had been revoked — that distinction is a probing oracle.
   */
  async refresh(refreshToken: string): Promise<AdminSessionTokens> {
    const raw = String(refreshToken ?? '').trim();
    if (!raw) throw this.reject('missing refresh token');

    let claims: RefreshClaims;
    try {
      claims = this.jwtService.verify<RefreshClaims>(raw, {
        secret: this.secret,
      });
    } catch {
      throw this.reject('refresh token failed verification');
    }

    // An access token must never be usable here. Without this the value page
    // scripts hold could be traded for a long-lived session.
    if (claims.typ !== ADMIN_REFRESH_TOKEN_TYPE) {
      throw this.reject('token is not an admin refresh token');
    }

    const subject = String(claims.sub ?? '').trim();
    if (!Types.ObjectId.isValid(subject)) {
      throw this.reject('refresh token subject is not an admin id');
    }

    const admin = (await this.userAdmin
      .findOne({ _id: new Types.ObjectId(subject) })
      .lean()
      .exec()) as AdminSessionSubject | null;

    if (!admin) throw this.reject('admin no longer exists');

    // "Sign out everywhere": bumping session_version on the row invalidates
    // every refresh token already issued, so offboarding takes effect at once
    // rather than after the token's remaining lifetime.
    const presented = claims.session_version;
    const current = admin.session_version ?? 0;
    if (
      typeof presented !== 'number' ||
      !Number.isSafeInteger(presented) ||
      presented < 0 ||
      presented !== current
    ) {
      throw this.reject('admin session was revoked');
    }

    // The stored row is authoritative, exactly as AuthAdminGuard treats it, so
    // a demotion applies from the next refresh rather than persisting for the
    // life of a token the admin already holds.
    return this.issueTokens(admin, {
      rememberMe: claims.remember === true,
    });
  }

  private reject(reason: string): UnauthorizedException {
    this.logger.warn(`Admin refresh rejected: ${reason}`);
    return new UnauthorizedException(
      'Your admin session is no longer valid. Please sign in again.',
    );
  }
}
