import type { Types } from 'mongoose';

/**
 * The member fields `UserContactOtpService` reads to enforce geo-scope,
 * erasure refusal, two-person contact protection, password-login retirement,
 * last-sign-in-method guard, and compare-and-set on the save (#4430 slice 2).
 */
export const CONTACT_SAVE_READ_FIELDS = [
  'email',
  'mobile',
  'provider',
  'id_firebase',
  'id_google',
  'id_facebook',
  'id_password',
  'verified_phone_e164',
  'id_line',
  'id_telegram',
] as const;

export type ContactOtpChannel = 'email' | 'mobile';

/** Plain member row returned by `UserContactOtpPort.findMemberById`. */
export type ContactOtpMemberRow = {
  _id: unknown;
  market?: unknown;
  anonymized_at?: unknown;
  email?: unknown;
  mobile?: unknown;
  provider?: unknown;
  id_firebase?: unknown;
  id_google?: unknown;
  id_facebook?: unknown;
  id_password?: unknown;
  verified_phone_e164?: unknown;
  id_line?: unknown;
  id_telegram?: unknown;
};

/**
 * Plain OTP session row read by `findOtpSession`. Opaque beyond its fields:
 * only the adapter that read it can record a failed attempt or mark it verified.
 */
export interface UserContactOtpSession {
  readonly verified: boolean;
  readonly otpHash: string;
  readonly expiresAt: Date;
  readonly attempts: number;
}

/** Update document sent by `saveMemberContactWithCas`. */
export type ContactSaveUpdate = {
  $set?: Record<string, unknown>;
  $unset?: Record<string, unknown>;
  $addToSet?: Record<string, unknown>;
};

export type ContactSaveOutcome = 'saved' | 'stale' | 'duplicate';

/**
 * #6405: data access for `UserContactOtpService` (admin withdraw-detail
 * contact OTP send/verify and contact/profile save).
 *
 * All reads return plain objects; a store failure rejects instead of returning
 * null, false, or a stale/duplicate outcome.
 */
export abstract class UserContactOtpPort {
  /**
   * Loads the member by `userId` (same fields as hydrated read, returned as a
   * plain object), or null when no member has that id.
   */
  abstract findMemberById(
    userId: Types.ObjectId,
  ): Promise<ContactOtpMemberRow | null>;

  /**
   * Upserts the OTP session for `(userId, channel, target)`, resetting
   * `attempts` to 0 and `verified` to false.
   */
  abstract upsertOtpSession(
    userId: Types.ObjectId,
    channel: ContactOtpChannel,
    target: string,
    otpHash: string,
    expiresAt: Date,
  ): Promise<void>;

  /**
   * Deletes the OTP session only while it still holds `otpHash`, so a newer
   * code sent concurrently stays valid.
   */
  abstract deleteOtpByHash(
    userId: Types.ObjectId,
    channel: ContactOtpChannel,
    target: string,
    otpHash: string,
  ): Promise<void>;

  /**
   * Reads the stored OTP session for `(userId, channel, target)`, or null.
   */
  abstract findOtpSession(
    userId: Types.ObjectId,
    channel: ContactOtpChannel,
    target: string,
  ): Promise<UserContactOtpSession | null>;

  /**
   * Increments `attempts` by 1 on a previously read `session` and persists it.
   */
  abstract recordFailedOtpAttempt(
    session: UserContactOtpSession,
  ): Promise<void>;

  /**
   * Marks a previously read `session` as verified, replaces its hash with
   * `consumedOtpHash`, and extends its expiry to `expiresAt`.
   */
  abstract markOtpVerified(
    session: UserContactOtpSession,
    consumedOtpHash: string,
    expiresAt: Date,
  ): Promise<void>;

  /**
   * True when an un-expired, verified OTP proof exists for
   * `(userId, channel, target)` at `now`.
   */
  abstract hasActiveVerifiedProof(
    userId: Types.ObjectId,
    channel: ContactOtpChannel,
    target: string,
    now: Date,
  ): Promise<boolean>;

  /**
   * Deletes any verified OTP proof for `(userId, channel, target)`.
   */
  abstract consumeVerifiedProof(
    userId: Types.ObjectId,
    channel: ContactOtpChannel,
    target: string,
  ): Promise<void>;

  /**
   * True when another member (`_id !== excludeUserId`) holds `email`.
   */
  abstract isEmailTakenByOther(
    email: string,
    excludeUserId: Types.ObjectId,
  ): Promise<boolean>;

  /**
   * Lists the `provider` values of un-released `UserIdentity` rows for
   * `userId`, lean.
   */
  abstract listReleasedIdentityProviders(
    userId: Types.ObjectId,
  ): Promise<Array<{ provider?: unknown }>>;

  /**
   * Applies `update` conditionally against `filter` (compare-and-set on the
   * member's read sign-in fields). Answers `'saved'` when matched, `'stale'`
   * when no row matched `filter`, or `'duplicate'` when a unique index
   * rejected the write.
   */
  abstract saveMemberContactWithCas(
    filter: Record<string, unknown>,
    update: ContactSaveUpdate,
  ): Promise<ContactSaveOutcome>;
}
