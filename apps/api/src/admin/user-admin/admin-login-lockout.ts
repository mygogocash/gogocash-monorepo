import { createHash } from 'crypto';

import {
  HttpException,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';

import { normalizeAdminEmail } from '../normalize-admin-email';

export const ADMIN_LOGIN_FAILURES_COLLECTION = 'admin_login_failures';

/** Attempts one client gets against one account before its first backoff. */
const CLIENT_FREE_ATTEMPTS = 5;
/**
 * Attempts an account takes from all clients together before the whole
 * account backs off. Only each client's first CLIENT_FREE_ATTEMPTS count, so
 * reaching it takes at least 20 distinct clients.
 */
const ACCOUNT_FREE_ATTEMPTS = 100;
/** First backoff; each further counted attempt doubles it. */
const BASE_BACKOFF_MS = 60_000;
/** Longest single backoff. */
const MAX_BACKOFF_MS = 15 * 60_000;
/** A streak with no new attempt for this long is forgotten (TTL index). */
const STREAK_TTL_MS = 24 * 60 * 60_000;
/** Compare-and-swap retries before giving up on a contended streak. */
const MAX_RESERVE_ATTEMPTS = 5;

type AdminLoginFailureDoc = {
  /**
   * Account streak: sha256 of the normalized email. Client streak:
   * `<account>:<sha256(client key)>`. Never the address or IP itself.
   */
  _id: string;
  /** Set on client streaks, so a password reset can clear them all. */
  account?: string;
  /** Attempts since the last success, counted before the password check. */
  failures: number;
  lockedUntil: Date | null;
  expiresAt: Date;
};

/** 429 while an account is backed off. Generic: it never says if it exists. */
export class AdminLoginLockedException extends HttpException {
  constructor(readonly retryAfterSeconds: number) {
    super(
      {
        code: 'ADMIN_LOGIN_LOCKED',
        message:
          'Too many sign-in attempts for this account. Please wait and try again.',
        retry_after_seconds: retryAfterSeconds,
      },
      429,
    );
  }
}

function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: unknown }).code === 11000
  );
}

function backoffMs(failures: number, freeAttempts: number): number {
  if (failures < freeAttempts) return 0;
  return Math.min(
    MAX_BACKOFF_MS,
    BASE_BACKOFF_MS * 2 ** (failures - freeAttempts),
  );
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function clientStreakId(account: string, clientKey: string): string {
  return `${account}:${sha256(clientKey).slice(0, 32)}`;
}

/**
 * FE-1: backoff for POST /admin/login, shared by every API replica.
 *
 * Two streaks per attempt, both reserved before the user lookup and bcrypt:
 *  - (account, client): CLIENT_FREE_ATTEMPTS, then 1 min doubling to 15 min.
 *    A flood from one client backs off that client only, so it cannot lock
 *    the real admin out from somewhere else, nor hold many accounts locked.
 *  - account: each client's first CLIENT_FREE_ATTEMPTS also count here. At
 *    ACCOUNT_FREE_ATTEMPTS the whole account backs off the same way, which
 *    bounds a distributed brute force.
 *
 * Each reservation is a compare-and-swap on `failures` that sets the lock in
 * the same write, so a parallel burst at a boundary gets exactly one attempt
 * through. A success clears that client's streak and the account streak; a
 * password reset clears every streak on the account. Unknown emails count the
 * same way, so a lock reveals nothing about which accounts exist.
 *
 * Accepted trade-off: about 20 distinct clients that know an admin's email
 * can keep that one account backed off for everyone.
 *
 * Mongo errors propagate: login needs Mongo anyway, and failing open here
 * would remove the brute-force bound.
 */
@Injectable()
export class AdminLoginLockout implements OnModuleInit {
  private readonly logger = new Logger(AdminLoginLockout.name);

  constructor(@InjectConnection() private readonly connection: Connection) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.col().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
      await this.col().createIndex({ account: 1 });
    } catch (error) {
      this.logger.warn(
        `admin login lockout indexes skipped: ${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
    }
  }

  /**
   * Throws AdminLoginLockedException while this client, or the whole account,
   * is backed off. `clientKey` is RateLimitGuard's client identity.
   */
  async reserveAttempt(
    email: string,
    clientKey: string,
    now = Date.now(),
  ): Promise<void> {
    const account = this.accountKey(email);
    // Read-only first: an account-wide lock must not spend client attempts.
    await this.assertNotLocked(account, now);
    const clientFailures = await this.reserve(
      clientStreakId(account, clientKey),
      now,
      CLIENT_FREE_ATTEMPTS,
      account,
    );
    if (clientFailures > CLIENT_FREE_ATTEMPTS) return;
    const accountFailures = await this.reserve(
      account,
      now,
      ACCOUNT_FREE_ATTEMPTS,
    );
    if (accountFailures >= ACCOUNT_FREE_ATTEMPTS) {
      this.logger.warn(
        `admin login: account-wide backoff engaged for ${account.slice(0, 12)} ` +
          `after ${accountFailures} attempts from many clients`,
      );
    }
  }

  async recordSuccess(email: string, clientKey: string): Promise<void> {
    const account = this.accountKey(email);
    await this.col().deleteOne({ _id: clientStreakId(account, clientKey) });
    await this.col().deleteOne({ _id: account });
  }

  /** Lift every streak on the account (after a successful password reset). */
  async clearAccount(email: string): Promise<void> {
    const account = this.accountKey(email);
    await this.col().deleteOne({ _id: account });
    await this.col().deleteMany({ account });
  }

  private async assertNotLocked(_id: string, now: number): Promise<void> {
    const current = await this.col().findOne({ _id });
    const lockedUntil = current?.lockedUntil?.getTime() ?? 0;
    if (lockedUntil > now) {
      throw new AdminLoginLockedException(
        Math.ceil((lockedUntil - now) / 1000),
      );
    }
  }

  /** Count one attempt on a streak; returns its new total or throws if locked. */
  private async reserve(
    _id: string,
    now: number,
    freeAttempts: number,
    account?: string,
  ): Promise<number> {
    for (let attempt = 0; attempt < MAX_RESERVE_ATTEMPTS; attempt += 1) {
      const current = await this.col().findOne({ _id });
      const lockedUntil = current?.lockedUntil?.getTime() ?? 0;
      if (lockedUntil > now) {
        throw new AdminLoginLockedException(
          Math.ceil((lockedUntil - now) / 1000),
        );
      }

      const failures = (current?.failures ?? 0) + 1;
      const backoff = backoffMs(failures, freeAttempts);
      const next = {
        ...(account ? { account } : {}),
        failures,
        lockedUntil: backoff > 0 ? new Date(now + backoff) : null,
        expiresAt: new Date(now + STREAK_TTL_MS),
      };

      if (!current) {
        try {
          await this.col().insertOne({ _id, ...next });
          return failures;
        } catch (error) {
          if (!isDuplicateKey(error)) throw error;
          continue;
        }
      }

      const swapped = await this.col().updateOne(
        { _id, failures: current.failures },
        { $set: next },
      );
      if (swapped.matchedCount === 1) return failures;
    }
    // Still contended after every retry: a burst is racing this streak.
    throw new AdminLoginLockedException(Math.ceil(BASE_BACKOFF_MS / 1000));
  }

  private accountKey(email: string): string {
    return sha256(normalizeAdminEmail(String(email)));
  }

  private col() {
    return this.connection.collection<AdminLoginFailureDoc>(
      ADMIN_LOGIN_FAILURES_COLLECTION,
    );
  }
}
