/**
 * #6402 Part 16: the sign-in lockout's streaks, which `AdminLoginLockout`
 * reaches through this port. `MongoAdminLoginLockoutAdapter` is the only file
 * that holds their collection.
 *
 * A streak's id is text the lockout builds from hashes (never an address or
 * an IP), so no store id crosses the port. Streaks come back plain, as
 * stored. A store failure rejects: no method answers null, false or a named
 * result when the store fails, so a sign-in fails closed rather than lose
 * the brute-force bound.
 */

/** One stored streak. */
export type AdminLoginStreak = Readonly<{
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
}>;

/** What one counted attempt stores on a streak: every field but its id. */
export type AdminLoginStreakState = Readonly<Omit<AdminLoginStreak, '_id'>>;

/** The answer of an insert: whether this call stored the streak. */
export type AdminLoginStreakInsert = 'created' | 'duplicate';

export abstract class AdminLoginLockoutPort {
  /**
   * Builds, in this order, the index that forgets a streak at its
   * `expiresAt`, then the index on `account` a password reset reads. The
   * first failure rejects and the rest is not tried.
   */
  abstract ensureIndexes(): Promise<void>;

  /** The streak with this id, or null when there is none. */
  abstract findStreak(id: string): Promise<AdminLoginStreak | null>;

  /**
   * Stores a new streak. Answers 'duplicate', storing nothing, when a streak
   * with this id is already stored (a rival attempt stored it first).
   */
  abstract insertStreak(
    id: string,
    state: AdminLoginStreakState,
  ): Promise<AdminLoginStreakInsert>;

  /**
   * Compare-and-set: writes `state` over the streak with this id only while
   * it still holds `expectedFailures` attempts, keeping any field `state` does
   * not name. Answers whether exactly one streak was written; false when the
   * streak changed under the caller or is gone (nothing is stored then).
   */
  abstract swapStreak(
    id: string,
    expectedFailures: number,
    state: AdminLoginStreakState,
  ): Promise<boolean>;

  /** Forgets the streak with this id; nothing happens when there is none. */
  abstract deleteStreak(id: string): Promise<void>;

  /** Forgets every client streak of this account (not the account's own). */
  abstract deleteAccountStreaks(account: string): Promise<void>;
}
