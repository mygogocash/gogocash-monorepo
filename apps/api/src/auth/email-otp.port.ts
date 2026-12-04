import type { Types } from 'mongoose';

/** One address's stored email code, as the OTP service reads it. */
export type EmailOtpRow = {
  _id: Types.ObjectId;
  email: string;
  otpHash: string;
  expiresAt: Date;
  attempts: number;
  failedTotal: number;
  lockedUntil: Date | null;
  verified: boolean;
};

/** A new code for an address; `clearLock` clears a lock that has run out. */
export type EmailOtpReplacement = {
  email: string;
  otpHash: string;
  expiresAt: Date;
  clearLock: boolean;
};

/** What a lock writes: the lock, the row's new expiry and the spent budget. */
export type EmailOtpLock = {
  lockedUntil: Date;
  expiresAt: Date;
  attempts: number;
};

/**
 * The email one-time code store (#6399 Part 5). One row per address. The
 * service keeps code generation, hashing, cooldowns, limits and the request
 * errors; the port only reads and writes rows. An address matches exactly,
 * as stored. Every method propagates a store error: none answers `null` or
 * returns normally when the store fails.
 */
export abstract class EmailOtpPort {
  /** The address's row in any state, expired, verified or locked. */
  abstract findByEmail(email: string): Promise<EmailOtpRow | null>;

  /** The address's row only while unverified and expiring after `now`. */
  abstract findPending(email: string, now: Date): Promise<EmailOtpRow | null>;

  /**
   * Stores a new code, creating the row when the address has none. Resets
   * `attempts` and `verified`. An existing row keeps `failedTotal` and
   * `lockedUntil` unless `clearLock`; a new row starts them at 0 and null.
   * Answers the row as stored.
   */
  abstract replaceCode(code: EmailOtpReplacement): Promise<EmailOtpRow>;

  /**
   * Reserves one guess in one atomic write: adds 1 to `attempts` when the
   * row is unverified, expires after `now` and holds a numeric `attempts`
   * below `maxAttempts`. Answers the row after, or `null` with nothing
   * written.
   */
  abstract reserveGuess(
    email: string,
    now: Date,
    maxAttempts: number,
  ): Promise<EmailOtpRow | null>;

  /** Adds 1 to `failedTotal` of the row; answers it after, or `null`. */
  abstract countFailure(id: Types.ObjectId): Promise<EmailOtpRow | null>;

  /** Locks the row with this id (hex). No row: nothing is written. */
  abstract lockAddress(id: string, lock: EmailOtpLock): Promise<void>;

  /** Marks the row verified and clears `failedTotal` and `lockedUntil`. */
  abstract acceptCode(id: string): Promise<void>;

  /** Sets `attempts` only. Its one caller, `updateOtpAttempts`, is unused. */
  abstract setAttempts(id: string, attempts: number): Promise<void>;

  /** Sets `verified` only. Its one caller, `markAsVerified`, is unused. */
  abstract setVerified(id: string): Promise<void>;
}
