import { randomUUID } from 'node:crypto';

import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { AdminRefreshChain } from './schemas/admin-refresh-chain.schema';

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
  /** The issued token's unique id. Recorded when reuse detection is on. */
  jti: string;
  /** Present only when this token belongs to a tracked chain. */
  chainId?: string;
};

type RefreshClaims = {
  sub?: unknown;
  typ?: unknown;
  session_version?: unknown;
  remember?: unknown;
  jti?: unknown;
  chain?: unknown;
};

export const ADMIN_REFRESH_REUSE_DETECTION_FLAG =
  'ADMIN_REFRESH_REUSE_DETECTION_ENABLED';

/**
 * Opt-in on the exact string `true`, matching every other gate in this stack.
 *
 * Default OFF is deliberate and not timidity: turning this on makes a database
 * read part of the auth path, and getting that wrong signs out the whole ops
 * team. It should be enabled once, on preview, with someone watching.
 */
export function isAdminRefreshReuseDetectionEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env[ADMIN_REFRESH_REUSE_DETECTION_FLAG] === 'true';
}

@Injectable()
export class AdminSessionService {
  private readonly logger = new Logger(AdminSessionService.name);

  constructor(
    private readonly jwtService: JwtService,
    @InjectModel(UserAdmin.name)
    private readonly userAdmin: Model<UserAdmin>,
    @InjectModel(AdminRefreshChain.name)
    private readonly refreshChain: Model<AdminRefreshChain>,
  ) {}

  private get secret(): string | undefined {
    return process.env.JWT_ADMIN_SECRET;
  }

  issueTokens(
    admin: AdminSessionSubject,
    options: { rememberMe?: boolean; chainId?: string },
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
    const jti = randomUUID();
    const refreshToken = this.jwtService.sign(
      {
        sub: admin._id,
        typ: ADMIN_REFRESH_TOKEN_TYPE,
        session_version: sessionVersion,
        remember: Boolean(options.rememberMe),
        jti,
        // Only present when the caller is tracking a chain. A token minted
        // without one is not less valid — it simply predates tracking, and
        // `refresh` adopts it into a chain on its next rotation.
        ...(options.chainId ? { chain: options.chainId } : {}),
      },
      { secret: this.secret, expiresIn: refreshTtlSeconds },
    );

    return {
      accessToken,
      refreshToken,
      refreshTtlSeconds,
      jti,
      chainId: options.chainId,
    };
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

    const rememberMe = claims.remember === true;

    // The stored row is authoritative, exactly as AuthAdminGuard treats it, so
    // a demotion applies from the next refresh rather than persisting for the
    // life of a token the admin already holds.
    if (!isAdminRefreshReuseDetectionEnabled()) {
      return this.issueTokens(admin, { rememberMe });
    }

    return this.rotateWithinChain(admin, claims, rememberMe, subject);
  }

  /**
   * Rotate, and treat a second use of an already-rotated token as theft.
   *
   * Rotation alone replaces the presented token but leaves the stolen copy
   * cryptographically valid until it expires — up to 7 days — with no signal
   * that anything happened. Recording which `jti` is live turns that second use
   * into the only evidence a leak ever produces on its own.
   */
  private async rotateWithinChain(
    admin: AdminSessionSubject,
    claims: RefreshClaims,
    rememberMe: boolean,
    subject: string,
  ): Promise<AdminSessionTokens> {
    const presentedChain =
      typeof claims.chain === 'string' ? claims.chain : null;
    const presentedJti = typeof claims.jti === 'string' ? claims.jti : null;

    // Adoption path: a token minted before tracking was switched on has no
    // chain. Rejecting these would sign out every live session the moment the
    // flag flips, which is not a security win — it is an outage. They join a
    // chain here and are protected from their next rotation onward.
    if (!presentedChain || !presentedJti) {
      return this.startChain(admin, rememberMe, subject);
    }

    const chain = await this.loadChain(presentedChain);

    // Absent means revoked-and-pruned or expired. Both are "this session is
    // over", and inventing a new chain here would let a thief bypass detection
    // simply by presenting a token whose chain we no longer hold.
    if (!chain) throw this.reject('refresh chain is no longer live');
    if (chain.revoked_at) throw this.reject('refresh chain was revoked');
    if (String(chain.admin_id) !== subject) {
      throw this.reject('refresh chain belongs to another admin');
    }

    if (chain.current_jti !== presentedJti) {
      // REUSE. Two parties hold a valid token for this session and there is no
      // way to tell which is the operator, so the chain dies for both. The
      // legitimate holder signs in again; the thief cannot.
      await this.revokeChain(presentedChain);
      this.logger.error(
        `Admin refresh token REUSE detected for admin ${subject}; chain ${presentedChain} revoked.`,
      );
      throw this.reject('refresh token was already rotated');
    }

    const tokens = this.issueTokens(admin, {
      rememberMe,
      chainId: presentedChain,
    });
    await this.advanceChain(presentedChain, tokens);
    return tokens;
  }

  private async startChain(
    admin: AdminSessionSubject,
    rememberMe: boolean,
    subject: string,
  ): Promise<AdminSessionTokens> {
    const chainId = randomUUID();
    const tokens = this.issueTokens(admin, { rememberMe, chainId });
    try {
      await this.refreshChain.create({
        admin_id: new Types.ObjectId(subject),
        chain_id: chainId,
        current_jti: tokens.jti,
        revoked_at: null,
        expires_at: new Date(Date.now() + tokens.refreshTtlSeconds * 1000),
      });
    } catch (caught) {
      throw this.unavailable(caught);
    }
    return tokens;
  }

  private async loadChain(chainId: string) {
    try {
      return await this.refreshChain
        .findOne({ chain_id: chainId })
        .lean()
        .exec();
    } catch (caught) {
      throw this.unavailable(caught);
    }
  }

  private async revokeChain(chainId: string): Promise<void> {
    try {
      await this.refreshChain
        .updateOne({ chain_id: chainId }, { $set: { revoked_at: new Date() } })
        .exec();
    } catch (caught) {
      // Swallowed on purpose: the caller is already rejecting this request, and
      // a failure to record the revocation must not turn a detected theft into
      // a 503 that the client retries with the same stolen token.
      this.logger.error(
        `Failed to revoke admin refresh chain ${chainId}: ${String(caught)}`,
      );
    }
  }

  private async advanceChain(
    chainId: string,
    tokens: AdminSessionTokens,
  ): Promise<void> {
    try {
      // Guarded on revoked_at so a rotation cannot resurrect a chain that a
      // concurrent reuse detection just killed.
      const result = await this.refreshChain
        .updateOne(
          { chain_id: chainId, revoked_at: null },
          {
            $set: {
              current_jti: tokens.jti,
              expires_at: new Date(
                Date.now() + tokens.refreshTtlSeconds * 1000,
              ),
            },
          },
        )
        .exec();
      if (result.matchedCount === 0) {
        throw this.reject('refresh chain was revoked mid-rotation');
      }
    } catch (caught) {
      if (caught instanceof UnauthorizedException) throw caught;
      throw this.unavailable(caught);
    }
  }

  /**
   * A database wobble is the SERVER failing, not the credential.
   *
   * 401 here would sign out every admin during a Mongo blip, and the native
   * client is written to clear its session on 401 but keep it on 503 — so this
   * distinction is what stops an infrastructure hiccup becoming a fleet-wide
   * forced sign-in, potentially mid-payout-window.
   */
  private unavailable(caught: unknown): ServiceUnavailableException {
    this.logger.error(
      `Admin refresh chain store unavailable: ${String(caught)}`,
    );
    return new ServiceUnavailableException(
      'Admin sessions are temporarily unavailable. Please try again.',
    );
  }

  private reject(reason: string): UnauthorizedException {
    this.logger.warn(`Admin refresh rejected: ${reason}`);
    return new UnauthorizedException(
      'Your admin session is no longer valid. Please sign in again.',
    );
  }
}
