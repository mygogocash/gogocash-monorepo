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
import { adminNativeSessionGeneration } from './admin-native-session';
import { adminMcpSessionGeneration } from './admin-mcp-session';

export const ADMIN_ACCESS_TTL = 15 * 60;
export const ADMIN_ACCESS_TOKEN_TYPE = 'admin_access';
export const ADMIN_REFRESH_TOKEN_TYPE = 'admin_refresh';
export const ADMIN_WEB_SESSION_CHANNEL = 'web';
export const ADMIN_NATIVE_SESSION_CHANNEL = 'native';
export const ADMIN_MCP_SESSION_CHANNEL = 'mcp';

export type AdminSessionChannel =
  | typeof ADMIN_WEB_SESSION_CHANNEL
  | typeof ADMIN_NATIVE_SESSION_CHANNEL
  | typeof ADMIN_MCP_SESSION_CHANNEL;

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
  jti: string;
  chainId?: string;
  sessionGeneration?: string;
};

type RefreshClaims = {
  sub?: unknown;
  typ?: unknown;
  session_channel?: unknown;
  session_version?: unknown;
  remember?: unknown;
  jti?: unknown;
  chain?: unknown;
  chain_persisted?: unknown;
  exp?: unknown;
  session_generation?: unknown;
};

type VerifiedRefreshToken = {
  claims: RefreshClaims;
  presentedJti: string;
  subject: string;
  rememberMe: boolean;
  chainId: string;
  chainPersisted?: boolean;
  sessionGeneration?: string;
};

type IssueTokenOptions = {
  rememberMe?: boolean;
  channel: AdminSessionChannel;
  chainId?: string;
  chainPersisted?: boolean;
};

export const ADMIN_REFRESH_REUSE_DETECTION_FLAG =
  'ADMIN_REFRESH_REUSE_DETECTION_ENABLED';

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

  /**
   * Starts one authenticated device session. Native refresh chains are persisted
   * before issuance. Web tokens always carry a stable signed lineage; the staged
   * flag controls only login-time persistence, because the first refresh or
   * logout durably adopts that lineage before changing it.
   */
  async startSession(
    admin: AdminSessionSubject,
    options: { rememberMe?: boolean; channel: AdminSessionChannel },
  ): Promise<AdminSessionTokens> {
    if (!this.mustTrack(options.channel)) {
      // Even while login-time persistence is staged off, the first token
      // carries one stable signed chain id. Every refresh atomically adopts
      // that lineage, regardless of the flag observed by that replica.
      return this.issueTokens(admin, {
        ...options,
        chainId: randomUUID(),
        chainPersisted: false,
      });
    }

    return this.startTrackedChain(admin, options);
  }

  /**
   * MCP sessions are 15-minute access tokens only. The Worker re-exchanges a
   * still-valid Cloudflare Access JWT rather than holding a 7-day refresh
   * token in KV.
   */
  issueMcpAccessToken(admin: AdminSessionSubject): { accessToken: string } {
    const tokens = this.issueTokens(admin, {
      rememberMe: false,
      channel: ADMIN_MCP_SESSION_CHANNEL,
    });
    return { accessToken: tokens.accessToken };
  }

  private issueTokens(
    admin: AdminSessionSubject,
    options: IssueTokenOptions,
  ): AdminSessionTokens {
    const sessionVersion = admin.session_version ?? 0;
    const refreshTtlSeconds = options.rememberMe
      ? REFRESH_TTL_REMEMBERED
      : REFRESH_TTL_DEFAULT;
    const sessionGeneration =
      options.channel === ADMIN_NATIVE_SESSION_CHANNEL
        ? adminNativeSessionGeneration()
        : options.channel === ADMIN_MCP_SESSION_CHANNEL
          ? adminMcpSessionGeneration()
          : undefined;
    if (
      options.channel === ADMIN_NATIVE_SESSION_CHANNEL &&
      !sessionGeneration
    ) {
      throw new ServiceUnavailableException(
        'Native admin sessions are not configured for this deployment.',
      );
    }
    if (options.channel === ADMIN_MCP_SESSION_CHANNEL && !sessionGeneration) {
      throw new ServiceUnavailableException(
        'Admin MCP sessions are not configured for this deployment.',
      );
    }

    const accessToken = this.jwtService.sign(
      {
        sub: admin._id,
        typ: ADMIN_ACCESS_TOKEN_TYPE,
        session_channel: options.channel,
        email: admin.email,
        username: admin.username,
        role: admin.role,
        session_version: sessionVersion,
        ...(sessionGeneration ? { session_generation: sessionGeneration } : {}),
      },
      { secret: this.secret, expiresIn: ADMIN_ACCESS_TTL },
    );

    if (options.channel === ADMIN_MCP_SESSION_CHANNEL) {
      return {
        accessToken,
        refreshToken: '',
        refreshTtlSeconds: 0,
        jti: '',
        sessionGeneration,
      };
    }

    const jti = randomUUID();
    const refreshToken = this.jwtService.sign(
      {
        sub: admin._id,
        typ: ADMIN_REFRESH_TOKEN_TYPE,
        session_channel: options.channel,
        session_version: sessionVersion,
        remember: Boolean(options.rememberMe),
        jti,
        ...(options.chainId ? { chain: options.chainId } : {}),
        ...(options.chainId
          ? { chain_persisted: options.chainPersisted === true }
          : {}),
        ...(sessionGeneration ? { session_generation: sessionGeneration } : {}),
      },
      { secret: this.secret, expiresIn: refreshTtlSeconds },
    );

    return {
      accessToken,
      refreshToken,
      refreshTtlSeconds,
      jti,
      chainId: options.chainId,
      sessionGeneration,
    };
  }

  /**
   * Rotates a refresh token only at the endpoint that owns its signed channel.
   * Channel-less tokens predate the boundary and must reauthenticate: adopting
   * them would let a stolen browser token become a native credential (or the
   * reverse) without proving the password again.
   */
  async refresh(
    refreshToken: string,
    expectedChannel: AdminSessionChannel,
  ): Promise<AdminSessionTokens> {
    const {
      claims,
      presentedJti,
      subject,
      rememberMe,
      chainId: signedChainId,
      chainPersisted,
      sessionGeneration,
    } = this.verifyRefreshToken(refreshToken, expectedChannel);

    let admin: AdminSessionSubject | null;
    try {
      admin = (await this.userAdmin
        .findOne({ _id: new Types.ObjectId(subject) })
        .lean()
        .exec()) as AdminSessionSubject | null;
    } catch (caught) {
      throw this.unavailable(caught);
    }

    if (!admin) throw this.reject('admin no longer exists');

    const presentedVersion = claims.session_version;
    const currentVersion = admin.session_version ?? 0;
    if (
      typeof presentedVersion !== 'number' ||
      !Number.isSafeInteger(presentedVersion) ||
      presentedVersion < 0 ||
      presentedVersion !== currentVersion
    ) {
      throw this.reject('admin session was revoked');
    }

    if (!signedChainId) {
      // A token minted before stable chain ids existed may have valid siblings
      // from earlier rotations. It cannot be upgraded safely without revoking
      // the account generation, so require reauthentication instead of minting
      // another ambiguous lineage.
      throw this.reject('refresh token predates stable chain binding');
    }
    // Once a stable chain exists in a signed token, every replica uses the
    // durable adopt-or-rotate path regardless of its current rollout flag.
    // Otherwise a rolling disable could let an off replica bypass a row that
    // an on replica has already revoked.
    if (chainPersisted === false) {
      await this.adoptUnpersistedChain(
        subject,
        expectedChannel,
        signedChainId,
        presentedJti,
        rememberMe,
        sessionGeneration,
      );
    }

    return this.rotateWithinChain(
      admin,
      subject,
      expectedChannel,
      signedChainId,
      presentedJti,
      rememberMe,
      sessionGeneration,
    );
  }

  /** Revoke the presented device chain, or the account generation when no
   * safe persisted/stable chain boundary exists. */
  async revoke(
    refreshToken: string,
    expectedChannel: AdminSessionChannel,
  ): Promise<void> {
    const {
      claims,
      presentedJti,
      subject,
      rememberMe,
      chainId: signedChainId,
      sessionGeneration,
    } = this.verifyRefreshToken(refreshToken, expectedChannel, {
      allowStaleNativeGeneration: true,
    });

    if (!signedChainId) {
      const presentedVersion = claims.session_version;
      if (
        typeof presentedVersion !== 'number' ||
        !Number.isSafeInteger(presentedVersion) ||
        presentedVersion < 0
      ) {
        throw this.reject('refresh token has no valid session version');
      }
      // Truly legacy tokens can have separately valid rotations that cannot be
      // grouped after the fact. End the account generation instead of
      // reporting a false-success logout for one invented per-jti chain.
      await this.revokeAllForCurrentVersion(subject, presentedVersion);
      return;
    }

    const chainId = signedChainId;
    const signedExpirySeconds = Number(claims.exp);
    const fallbackTtl = rememberMe
      ? REFRESH_TTL_REMEMBERED
      : REFRESH_TTL_DEFAULT;
    const expiresAt =
      Number.isSafeInteger(signedExpirySeconds) && signedExpirySeconds > 0
        ? new Date(signedExpirySeconds * 1000)
        : this.refreshExpiry(fallbackTtl);

    try {
      await this.refreshChain
        .updateOne(
          {
            chain_id: chainId,
            admin_id: new Types.ObjectId(subject),
            session_channel: expectedChannel,
            ...(sessionGeneration
              ? { session_generation: sessionGeneration }
              : {}),
          },
          {
            $setOnInsert: {
              admin_id: new Types.ObjectId(subject),
              chain_id: chainId,
              session_channel: expectedChannel,
              ...(sessionGeneration
                ? { session_generation: sessionGeneration }
                : {}),
              current_jti: presentedJti,
              expires_at: expiresAt,
            },
            $set: { revoked_at: new Date() },
          },
          { upsert: true },
        )
        .exec();
    } catch (caught) {
      throw this.unavailable(caught);
    }
  }

  /**
   * Atomically invalidate every token for one authenticated account version.
   * A zero-version legacy row may omit the field entirely, so the CAS must
   * match both representations. A no-match is already a successful security
   * outcome: the account was removed or another request advanced its version,
   * and the presented token can no longer pass the authoritative guard.
   */
  async revokeAllForCurrentVersion(
    subject: string,
    presentedVersion: number,
  ): Promise<void> {
    if (!Types.ObjectId.isValid(subject)) {
      throw this.reject('admin subject is not an admin id');
    }
    if (!Number.isSafeInteger(presentedVersion) || presentedVersion < 0) {
      throw this.reject('admin session has no valid session version');
    }

    const versionFilter =
      presentedVersion === 0
        ? {
            $or: [
              { session_version: 0 },
              { session_version: { $exists: false } },
            ],
          }
        : { session_version: presentedVersion };

    try {
      const result = await this.userAdmin
        .updateOne(
          { _id: new Types.ObjectId(subject), ...versionFilter },
          { $inc: { session_version: 1 } },
        )
        .exec();
      if (result.acknowledged !== true) {
        throw new Error('session-version revocation was not acknowledged');
      }
      if (result.matchedCount === 0) return;
      if (result.matchedCount !== 1 || result.modifiedCount !== 1) {
        throw new Error(
          'session-version revocation was not applied exactly once',
        );
      }
    } catch (caught) {
      throw this.unavailable(caught);
    }
  }

  private verifyRefreshToken(
    refreshToken: string,
    expectedChannel: AdminSessionChannel,
    options: { allowStaleNativeGeneration?: boolean } = {},
  ): VerifiedRefreshToken {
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

    if (claims.typ !== ADMIN_REFRESH_TOKEN_TYPE) {
      throw this.reject('token is not an admin refresh token');
    }
    if (claims.session_channel !== expectedChannel) {
      throw this.reject('refresh token channel does not match endpoint');
    }

    const sessionGeneration =
      typeof claims.session_generation === 'string'
        ? claims.session_generation.trim()
        : '';
    if (expectedChannel === ADMIN_NATIVE_SESSION_CHANNEL) {
      const currentGeneration = adminNativeSessionGeneration();
      if (!sessionGeneration && !options.allowStaleNativeGeneration) {
        throw this.reject('native refresh token has no session generation');
      }
      if (
        !options.allowStaleNativeGeneration &&
        (!currentGeneration || sessionGeneration !== currentGeneration)
      ) {
        throw this.reject('native refresh token generation is no longer live');
      }
    }
    if (expectedChannel === ADMIN_MCP_SESSION_CHANNEL) {
      throw this.reject('MCP sessions do not use refresh tokens');
    }

    const presentedJti =
      typeof claims.jti === 'string' ? claims.jti.trim() : '';
    if (!presentedJti) {
      throw this.reject('refresh token has no unique id');
    }

    const subject = String(claims.sub ?? '').trim();
    if (!Types.ObjectId.isValid(subject)) {
      throw this.reject('refresh token subject is not an admin id');
    }

    return {
      claims,
      presentedJti,
      subject,
      rememberMe: claims.remember === true,
      chainId: typeof claims.chain === 'string' ? claims.chain.trim() : '',
      chainPersisted:
        typeof claims.chain_persisted === 'boolean'
          ? claims.chain_persisted
          : undefined,
      sessionGeneration: sessionGeneration || undefined,
    };
  }

  private mustTrack(channel: AdminSessionChannel): boolean {
    // MCP mints access tokens only — the Worker re-exchanges Access JWTs and
    // must not persist a 7-day refresh chain in Cloudflare KV.
    if (channel === ADMIN_MCP_SESSION_CHANNEL) return false;
    // A native refresh token is a seven-day JS-reachable credential. Native
    // writes must never coexist with an untracked replay window merely because
    // the staged web reuse-detection flag is off.
    return (
      channel === ADMIN_NATIVE_SESSION_CHANNEL ||
      isAdminRefreshReuseDetectionEnabled()
    );
  }

  private async startTrackedChain(
    admin: AdminSessionSubject,
    options: { rememberMe?: boolean; channel: AdminSessionChannel },
  ): Promise<AdminSessionTokens> {
    const subject = String(admin._id ?? '').trim();
    if (!Types.ObjectId.isValid(subject)) {
      throw this.reject('admin subject is not an admin id');
    }

    const chainId = randomUUID();
    const tokens = this.issueTokens(admin, {
      ...options,
      chainId,
      chainPersisted: true,
    });
    try {
      await this.refreshChain.create({
        admin_id: new Types.ObjectId(subject),
        chain_id: chainId,
        session_channel: options.channel,
        ...(tokens.sessionGeneration
          ? { session_generation: tokens.sessionGeneration }
          : {}),
        current_jti: tokens.jti,
        revoked_at: null,
        expires_at: this.refreshExpiry(tokens.refreshTtlSeconds),
      });
    } catch (caught) {
      throw this.unavailable(caught);
    }
    return tokens;
  }

  /**
   * A token minted without a login-time chain row already carries one stable,
   * signed chain id. Its first refresh adopts that lineage regardless of the
   * current rollout flag, so mixed on/off replicas cannot create siblings or
   * bypass a row another replica has revoked.
   */
  private async adoptUnpersistedChain(
    subject: string,
    channel: AdminSessionChannel,
    chainId: string,
    presentedJti: string,
    rememberMe: boolean,
    sessionGeneration?: string,
  ): Promise<string> {
    const ttl = rememberMe ? REFRESH_TTL_REMEMBERED : REFRESH_TTL_DEFAULT;
    try {
      await this.refreshChain
        .updateOne(
          { chain_id: chainId },
          {
            $setOnInsert: {
              admin_id: new Types.ObjectId(subject),
              chain_id: chainId,
              session_channel: channel,
              ...(sessionGeneration
                ? { session_generation: sessionGeneration }
                : {}),
              current_jti: presentedJti,
              revoked_at: null,
              expires_at: this.refreshExpiry(ttl),
            },
          },
          { upsert: true },
        )
        .exec();
    } catch (caught) {
      // Concurrent deterministic upserts can race on the unique chain_id. A
      // duplicate means the desired row exists; every other failure leaves its
      // state uncertain and must fail as infrastructure, not credential error.
      if (!this.isDuplicateKey(caught)) throw this.unavailable(caught);
    }
    return chainId;
  }

  /**
   * One atomic Mongo operation performs both outcomes:
   * - current jti: advance to the successor;
   * - stale jti: revoke the whole chain.
   *
   * Returning the document from before the update lets the caller distinguish
   * those outcomes without an earlier read that another request could race.
   */
  private async rotateWithinChain(
    admin: AdminSessionSubject,
    subject: string,
    channel: AdminSessionChannel,
    chainId: string,
    presentedJti: string,
    rememberMe: boolean,
    sessionGeneration?: string,
  ): Promise<AdminSessionTokens> {
    const tokens = this.issueTokens(admin, {
      rememberMe,
      channel,
      chainId,
      chainPersisted: true,
    });
    const currentMatches = { $eq: ['$current_jti', presentedJti] };
    const revokedAt = new Date();

    try {
      const previous = await this.refreshChain
        .findOneAndUpdate(
          {
            chain_id: chainId,
            admin_id: new Types.ObjectId(subject),
            session_channel: channel,
            ...(sessionGeneration
              ? { session_generation: sessionGeneration }
              : {}),
            revoked_at: null,
          },
          [
            {
              $set: {
                current_jti: {
                  $cond: [currentMatches, tokens.jti, '$current_jti'],
                },
                expires_at: {
                  $cond: [
                    currentMatches,
                    this.refreshExpiry(tokens.refreshTtlSeconds),
                    '$expires_at',
                  ],
                },
                revoked_at: {
                  $cond: [currentMatches, '$revoked_at', revokedAt],
                },
              },
            },
          ],
          { returnDocument: 'before' },
        )
        .lean()
        .exec();

      if (!previous) {
        throw this.reject('refresh chain is not live for this session');
      }
      if (previous.current_jti !== presentedJti) {
        this.logger.error(
          `Admin refresh token REUSE detected for admin ${subject}; chain ${chainId} revoked.`,
        );
        throw this.reject('refresh token was already rotated');
      }
      return tokens;
    } catch (caught) {
      if (caught instanceof UnauthorizedException) throw caught;
      throw this.unavailable(caught);
    }
  }

  private refreshExpiry(ttlSeconds: number): Date {
    return new Date(Date.now() + ttlSeconds * 1000);
  }

  private isDuplicateKey(caught: unknown): boolean {
    return (
      typeof caught === 'object' &&
      caught !== null &&
      'code' in caught &&
      (caught as { code?: unknown }).code === 11000
    );
  }

  private unavailable(caught: unknown): ServiceUnavailableException {
    this.logger.error(`Admin session store unavailable: ${String(caught)}`);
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
