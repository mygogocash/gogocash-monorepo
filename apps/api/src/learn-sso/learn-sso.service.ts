import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { Model, Types } from 'mongoose';

import {
  Membership,
  MembershipDocument,
} from 'src/admin/membership/schemas/membership.schema';
import { User } from 'src/user/schemas/user.schema';
import { WithdrawService } from 'src/withdraw/withdraw.service';

import {
  AuthorizeLearnSsoDto,
  ConsumeLearnLogoutDto,
  ExchangeLearnSsoDto,
} from './dto/learn-sso.dto';
import { LearnCredentialLimiter } from './learn-credential-limiter';
import { configuredLearnServerSecret } from './learn-server.guard';
import { resolveHostedLearnEnvironment } from './learn-sso-environment';
import {
  LearnSession,
  LearnSessionDocument,
} from './schemas/learn-session.schema';
import {
  LearnLogoutGrant,
  LearnLogoutGrantDocument,
} from './schemas/learn-logout-grant.schema';
import {
  LearnSsoCode,
  LearnSsoCodeDocument,
} from './schemas/learn-sso-code.schema';

const DEFAULT_CODE_TTL_SECONDS = 90;
const DEFAULT_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const MIN_CODE_TTL_SECONDS = 30;
const MAX_CODE_TTL_SECONDS = 5 * 60;
const MIN_SESSION_TTL_SECONDS = 5 * 60;
const MAX_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const LOGOUT_GRANT_TTL_SECONDS = 90;
const MAX_WALLET_CACHE_ENTRIES = 5_000;
const WALLET_CACHE_TTL_MS = 45_000;

type AuthenticatedRequestUser = {
  sub?: unknown;
  userId?: unknown;
};

type WalletSummary = Awaited<ReturnType<WithdrawService['checkWithdraw']>>;

/**
 * The only slice of the withdrawal summary the Learn profile renders. Caching
 * the whole `checkWithdraw()` payload would pin each member's complete,
 * offer-joined conversion list (`data`, unprojected and unlimited) in API heap
 * for the TTL — megabytes per heavy member, populated on every Learn page load.
 */
type LearnWalletBalance = Pick<WalletSummary, 'netAmountTHB'>;

export type ResolvedLearnSession = {
  id: string;
  userId: string;
  expiresAt: Date;
  locale?: string;
  region?: string;
};

@Injectable()
export class LearnSsoService implements OnModuleInit {
  constructor(
    @InjectModel(LearnSsoCode.name)
    private readonly codeModel: Model<LearnSsoCodeDocument>,
    @InjectModel(LearnSession.name)
    private readonly sessionModel: Model<LearnSessionDocument>,
    @InjectModel(LearnLogoutGrant.name)
    private readonly logoutGrantModel: Model<LearnLogoutGrantDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<MembershipDocument>,
    private readonly withdrawService: WithdrawService,
  ) {}

  private readonly codeLimiter = new LearnCredentialLimiter({
    failureMax: 4,
    failureWindowMs: 60_000,
    sessionMax: 20,
    sessionWindowMs: 60_000,
  });
  private readonly walletCache = new Map<
    string,
    { expiresAt: number; value: Promise<LearnWalletBalance> }
  >();
  private lastWalletSweepAt = 0;

  private readonly logger = new Logger(LearnSsoService.name);
  private configurationError: string | null = null;

  // Learn SSO validates its configuration at boot, but a failure here must not
  // reach Nest's bootstrap: this module is registered in AppModule, and a throw
  // from onModuleInit exits the process, taking the money path down with an
  // optional content feature. Record the failure and refuse Learn SSO requests
  // instead — still fail-closed, without the API-wide blast radius.
  onModuleInit(): void {
    try {
      this.validateConfiguration();
      this.configurationError = null;
    } catch (error) {
      this.configurationError =
        error instanceof Error
          ? error.message
          : 'Learn SSO configuration is invalid.';
      this.logger.error(
        `Learn SSO is disabled until configuration is fixed: ${this.configurationError}`,
      );
    }
  }

  /** Null when Learn SSO is serving; the boot failure message otherwise. */
  configurationFailure(): string | null {
    return this.configurationError;
  }

  private assertConfigured(): void {
    if (this.configurationError) {
      throw new ServiceUnavailableException(
        'Learn Center sign-in is temporarily unavailable.',
      );
    }
  }

  private validateConfiguration(): void {
    const allowlist = this.redirectAllowlist();
    const hostedEnvironment = resolveHostedLearnEnvironment();
    if (
      (hostedEnvironment || process.env.NODE_ENV === 'production') &&
      allowlist.size === 0
    ) {
      throw new Error(
        'LEARN_SSO_REDIRECT_URIS must contain at least one exact HTTPS callback URL.',
      );
    }
    if (
      process.env.NODE_ENV === 'production' &&
      [...allowlist].some((value) => !value.startsWith('https://'))
    ) {
      throw new Error(
        'LEARN_SSO_REDIRECT_URIS accepts HTTPS callback URLs only in production.',
      );
    }

    if (hostedEnvironment) {
      const expected =
        hostedEnvironment === 'preview'
          ? 'https://learn-preview.gogocash.co/auth/learn/callback'
          : 'https://learn.gogocash.co/auth/learn/callback';
      if (allowlist.size !== 1 || !allowlist.has(expected)) {
        throw new Error(
          `LEARN_SSO_REDIRECT_URIS must equal the canonical ${hostedEnvironment} callback ${expected}.`,
        );
      }
    }
    configuredLearnServerSecret();
  }

  async authorize(user: AuthenticatedRequestUser, dto: AuthorizeLearnSsoDto) {
    this.assertConfigured();
    const userId = this.requireUserId(user);
    const redirectUri = this.requireAllowedRedirectUri(dto.redirectUri);
    const activeUser = await this.userModel
      .findOne({
        _id: new Types.ObjectId(userId),
        disabled: { $ne: true },
        anonymized_at: null,
      })
      .select({ _id: 1 })
      .lean();
    if (!activeUser) {
      throw new UnauthorizedException(
        'Your GoGoCash account is not available. Contact support if you need help.',
      );
    }
    const code = this.randomSignedCredential('code');
    const expiresIn = this.codeTtlSeconds();

    await this.codeModel.create({
      code_hash: this.digest(code),
      user_id: new Types.ObjectId(userId),
      code_challenge: dto.codeChallenge,
      redirect_uri: redirectUri,
      locale: dto.locale,
      region: dto.region?.toUpperCase(),
      expires_at: new Date(Date.now() + expiresIn * 1000),
    });

    return {
      code,
      state: dto.state,
      redirectUri,
      expiresIn,
    };
  }

  async exchange(dto: ExchangeLearnSsoDto) {
    this.assertConfigured();
    this.codeLimiter.assertCredentialAllowed(dto.code, 'exchange');
    if (!this.isSignedCredential(dto.code, 'code')) {
      this.codeLimiter.recordCredentialFailure(dto.code, 'exchange');
      throw new UnauthorizedException(
        'This Learn Center sign-in link is invalid or has expired.',
      );
    }
    const redirectUri = this.requireAllowedRedirectUri(dto.redirectUri);
    const now = new Date();
    // Atomic consumption is the replay guarantee. Even a failed PKCE attempt
    // burns the code, preferring a fresh sign-in over leaving a guessed code live.
    const pendingCode = await this.codeModel
      .findOneAndDelete({
        code_hash: this.digest(dto.code),
        redirect_uri: redirectUri,
        expires_at: { $gt: now },
      })
      .lean();

    if (!pendingCode) {
      this.codeLimiter.recordCredentialFailure(dto.code, 'exchange');
      throw new UnauthorizedException(
        'This Learn Center sign-in link is invalid or has expired.',
      );
    }

    const calculatedChallenge = this.base64UrlDigest(dto.codeVerifier);
    if (!this.safeEqual(calculatedChallenge, pendingCode.code_challenge)) {
      this.codeLimiter.recordCredentialFailure(dto.code, 'exchange');
      throw new UnauthorizedException(
        'This Learn Center sign-in link could not be verified.',
      );
    }

    const sessionToken = this.randomSignedCredential('session');
    const expiresIn = this.sessionTtlSeconds();
    await this.sessionModel.create({
      token_hash: this.digest(sessionToken),
      user_id: pendingCode.user_id,
      locale: pendingCode.locale,
      region: pendingCode.region,
      expires_at: new Date(Date.now() + expiresIn * 1000),
    });

    this.codeLimiter.clearCredentialFailures(dto.code, 'exchange');
    return { sessionToken, expiresIn };
  }

  async resolveSession(token: string): Promise<ResolvedLearnSession | null> {
    this.assertConfigured();
    if (!this.isIssuedSessionCredential(token)) {
      return null;
    }

    const session = await this.sessionModel
      .findOne({
        token_hash: this.digest(token),
        expires_at: { $gt: new Date() },
      })
      .lean();

    if (!session) {
      return null;
    }

    return {
      id: String(session._id),
      userId: String(session.user_id),
      expiresAt: session.expires_at,
      locale: session.locale,
      region: session.region,
    };
  }

  async revoke(token: string): Promise<boolean> {
    this.assertConfigured();
    if (!this.isIssuedSessionCredential(token)) {
      return false;
    }

    const revoked = await this.sessionModel.findOneAndDelete({
      token_hash: this.digest(token),
    });
    return Boolean(revoked);
  }

  /**
   * Ends every Learn Center session a member holds, without needing any session
   * token. Learn sessions otherwise outlive a customer-app sign-out by up to
   * their 7-day TTL, leaving the Learn tab authenticated in the same browser
   * after the account it was authorized from has logged out. Uses the existing
   * `user_id` index on LearnSession. Returns how many sessions were ended.
   */
  // Deliberately NOT gated on assertConfigured(): revoking never grants access,
  // and refusing it while misconfigured would strand live sessions that spring
  // back to life the moment the configuration is repaired.
  async revokeAllSessionsForUser(userId: string): Promise<number> {
    const value = String(userId ?? '').trim();
    if (!Types.ObjectId.isValid(value)) {
      return 0;
    }

    const result = await this.sessionModel.deleteMany({
      user_id: new Types.ObjectId(value),
    });
    return result.deletedCount;
  }

  async revokeAndCreateLogoutGrant(
    session: ResolvedLearnSession,
    token: string,
    returnToValue: string,
  ) {
    this.assertConfigured();
    const returnTo = this.requireAllowedLearnReturnUri(returnToValue);
    if (!this.isIssuedSessionCredential(token)) {
      throw new ServiceUnavailableException(
        'Learn Center logout could not be completed. Please try again.',
      );
    }

    const revoked = await this.sessionModel.findOneAndDelete({
      _id: new Types.ObjectId(session.id),
      token_hash: this.digest(token),
      expires_at: { $gt: new Date() },
    });
    if (!revoked) {
      throw new ServiceUnavailableException(
        'Learn Center logout could not be completed. Please try again.',
      );
    }

    const logoutState = this.randomSignedCredential('logout');
    try {
      await this.logoutGrantModel.create({
        state_hash: this.digest(logoutState),
        user_id: new Types.ObjectId(session.userId),
        return_uri: returnTo,
        expires_at: new Date(Date.now() + LOGOUT_GRANT_TTL_SECONDS * 1000),
      });
    } catch {
      throw new ServiceUnavailableException(
        'Learn Center logout could not be completed. Please sign in again before retrying.',
      );
    }

    return {
      logoutState,
      returnTo,
      expiresIn: LOGOUT_GRANT_TTL_SECONDS,
    };
  }

  async consumeLogoutGrant(
    user: AuthenticatedRequestUser,
    dto: ConsumeLearnLogoutDto,
  ) {
    this.assertConfigured();
    const userId = this.requireUserId(user);
    this.codeLimiter.assertCredentialAllowed(dto.state, 'logout-consume');
    if (!this.isSignedCredential(dto.state, 'logout')) {
      this.codeLimiter.recordCredentialFailure(dto.state, 'logout-consume');
      throw new ForbiddenException(
        'This Learn Center logout request is invalid or has expired.',
      );
    }
    const returnTo = this.requireAllowedLearnReturnUri(dto.returnTo);
    const grant = await this.logoutGrantModel
      .findOneAndDelete({
        state_hash: this.digest(dto.state),
        user_id: new Types.ObjectId(userId),
        return_uri: returnTo,
        expires_at: { $gt: new Date() },
      })
      .lean();

    if (!grant) {
      this.codeLimiter.recordCredentialFailure(dto.state, 'logout-consume');
      throw new ForbiddenException(
        'This Learn Center logout request is invalid or has expired.',
      );
    }

    this.codeLimiter.clearCredentialFailures(dto.state, 'logout-consume');
    return { approved: true as const, returnTo };
  }

  async getProfile(session: ResolvedLearnSession) {
    this.assertConfigured();
    const userId = new Types.ObjectId(session.userId);
    const [user, membership, wallet] = await Promise.all([
      this.userModel
        .findOne(
          {
            _id: userId,
            disabled: { $ne: true },
            anonymized_at: null,
          },
          {
            username: 1,
            avatar_url: 1,
          },
        )
        .lean(),
      this.membershipModel
        .findOne({
          user_id: userId,
          status: 'active',
          end_date: { $gt: new Date() },
        })
        .populate('tier_id', 'name')
        .lean(),
      // Reuse the exact withdrawal gate calculation. A second wallet formula
      // would eventually drift and show customers money they cannot withdraw.
      this.getCachedWalletSummary(session.userId),
    ]);

    if (!user) {
      throw new UnauthorizedException(
        'Your GoGoCash account is no longer available.',
      );
    }

    const tier = membership?.tier_id as unknown as
      { _id?: unknown; name?: unknown } | Types.ObjectId | null;
    const membershipTier =
      tier && !(tier instanceof Types.ObjectId)
        ? String(tier.name ?? tier._id ?? '').trim() || null
        : tier
          ? String(tier)
          : null;

    return {
      authenticated: true,
      user: {
        id: String(user._id),
        displayName: String(user.username ?? '').trim() || 'GoGoCash member',
        avatarUrl: String(user.avatar_url ?? '').trim() || null,
        membershipTier,
        wallet: {
          amount: this.moneyString(wallet.netAmountTHB),
          currency: 'THB' as const,
        },
      },
    };
  }

  private requireUserId(user: AuthenticatedRequestUser): string {
    const value = String(user?.sub ?? user?.userId ?? '').trim();
    if (!Types.ObjectId.isValid(value)) {
      throw new UnauthorizedException(
        'Your session is invalid. Please sign in again.',
      );
    }
    return value;
  }

  private requireAllowedRedirectUri(value: string): string {
    let normalized: string;
    try {
      const url = new URL(value);
      if (
        !['https:', 'http:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.hash
      ) {
        throw new Error('invalid redirect URI');
      }
      normalized = url.toString();
    } catch {
      throw new BadRequestException(
        'The Learn Center callback address is invalid.',
      );
    }

    const allowed = this.redirectAllowlist();
    if (!allowed.has(normalized)) {
      throw new BadRequestException(
        'The Learn Center callback address is not allowed.',
      );
    }
    return normalized;
  }

  private requireAllowedLearnReturnUri(value: string): string {
    let parsed: URL;
    try {
      parsed = new URL(value);
      if (
        !['https:', 'http:'].includes(parsed.protocol) ||
        parsed.username ||
        parsed.password ||
        parsed.hash
      ) {
        throw new Error('invalid Learn return URI');
      }
    } catch {
      throw new BadRequestException(
        'The Learn Center return address is invalid.',
      );
    }

    const allowedOrigins = new Set(
      [...this.redirectAllowlist()].map((callback) => new URL(callback).origin),
    );
    if (!allowedOrigins.has(parsed.origin)) {
      throw new BadRequestException(
        'The Learn Center return address is not allowed.',
      );
    }
    return parsed.toString();
  }

  private redirectAllowlist(): Set<string> {
    const configured = process.env.LEARN_SSO_REDIRECT_URIS?.trim();
    const raw =
      configured ||
      (process.env.NODE_ENV === 'production'
        ? ''
        : 'http://localhost:3002/auth/learn/callback');
    const callbacks = raw
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)
      .map((value) => {
        let url: URL;
        try {
          url = new URL(value);
        } catch {
          throw new Error(
            'LEARN_SSO_REDIRECT_URIS contains an invalid callback URL.',
          );
        }
        if (
          !['https:', 'http:'].includes(url.protocol) ||
          url.username ||
          url.password ||
          url.hash ||
          url.search ||
          url.pathname !== '/auth/learn/callback'
        ) {
          throw new Error(
            'LEARN_SSO_REDIRECT_URIS accepts exact /auth/learn/callback URLs only.',
          );
        }
        return url.toString();
      });
    return new Set(callbacks);
  }

  private codeTtlSeconds(): number {
    return this.boundedSeconds(
      process.env.LEARN_SSO_CODE_TTL_SECONDS,
      DEFAULT_CODE_TTL_SECONDS,
      MIN_CODE_TTL_SECONDS,
      MAX_CODE_TTL_SECONDS,
    );
  }

  private sessionTtlSeconds(): number {
    return this.boundedSeconds(
      process.env.LEARN_SESSION_TTL_SECONDS,
      DEFAULT_SESSION_TTL_SECONDS,
      MIN_SESSION_TTL_SECONDS,
      MAX_SESSION_TTL_SECONDS,
    );
  }

  private boundedSeconds(
    raw: string | undefined,
    fallback: number,
    min: number,
    max: number,
  ): number {
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed >= min && parsed <= max
      ? parsed
      : fallback;
  }

  isIssuedSessionCredential(value: string): boolean {
    return this.isSignedCredential(value, 'session');
  }

  private randomSignedCredential(scope: 'code' | 'logout' | 'session'): string {
    const payload = randomBytes(32).toString('base64url');
    return `${payload}${this.credentialTag(payload, scope)}`;
  }

  private isSignedCredential(
    value: string,
    scope: 'code' | 'logout' | 'session',
  ): boolean {
    if (!/^[A-Za-z0-9_-]{65}$/.test(value)) return false;
    const payload = value.slice(0, 43);
    const presentedTag = value.slice(43);
    return this.safeEqual(presentedTag, this.credentialTag(payload, scope));
  }

  private credentialTag(
    payload: string,
    scope: 'code' | 'logout' | 'session',
  ): string {
    return createHmac('sha256', configuredLearnServerSecret())
      .update(`learn-sso:${scope}:${payload}`, 'ascii')
      .digest()
      .subarray(0, 16)
      .toString('base64url');
  }

  private digest(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
  }

  private base64UrlDigest(value: string): string {
    return createHash('sha256').update(value, 'ascii').digest('base64url');
  }

  private safeEqual(left: string, right: string): boolean {
    const leftBuffer = Buffer.from(left, 'ascii');
    const rightBuffer = Buffer.from(right, 'ascii');
    return (
      leftBuffer.length === rightBuffer.length &&
      timingSafeEqual(leftBuffer, rightBuffer)
    );
  }

  private moneyString(value: unknown): string {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed.toFixed(2) : '0.00';
  }

  /**
   * Expired entries used to survive until the size cap evicted them, so a quiet
   * API held stale snapshots indefinitely. A prefix scan cannot be trusted here:
   * the Map is insertion-ordered, but an LRU refresh re-inserts an entry without
   * moving its expiry, so insertion order is not expiry order. Full pass, at
   * most once per TTL window, keeps that bounded.
   */
  private sweepExpiredWalletEntries(now: number): void {
    if (now - this.lastWalletSweepAt < WALLET_CACHE_TTL_MS) return;
    this.lastWalletSweepAt = now;
    for (const [key, entry] of this.walletCache) {
      if (entry.expiresAt <= now) this.walletCache.delete(key);
    }
  }

  private getCachedWalletSummary(userId: string): Promise<LearnWalletBalance> {
    const now = Date.now();
    this.sweepExpiredWalletEntries(now);
    const cached = this.walletCache.get(userId);
    if (cached && cached.expiresAt > now) {
      // Refresh insertion order so this bounded Map behaves as an LRU cache.
      this.walletCache.delete(userId);
      this.walletCache.set(userId, cached);
      return cached.value;
    }
    if (cached) this.walletCache.delete(userId);

    if (this.walletCache.size >= MAX_WALLET_CACHE_ENTRIES) {
      const oldestKey = this.walletCache.keys().next().value;
      if (oldestKey !== undefined) this.walletCache.delete(oldestKey);
    }

    // Project to the scalar inside the cached promise, so the conversion list
    // is unreachable the moment `checkWithdraw()` settles. Callers still share
    // one in-flight promise per user, so concurrent page loads issue one query.
    const value = this.withdrawService
      .checkWithdraw(userId)
      .then((summary) => ({ netAmountTHB: summary.netAmountTHB }))
      .catch((error) => {
        this.walletCache.delete(userId);
        throw error;
      });
    this.walletCache.set(userId, {
      expiresAt: now + WALLET_CACHE_TTL_MS,
      value,
    });
    return value;
  }
}
