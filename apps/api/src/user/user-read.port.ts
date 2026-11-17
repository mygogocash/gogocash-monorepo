import type { Types } from 'mongoose';

/**
 * Read-only User port (#6399 Part 0). Callers that only need to know a
 * member exists, or to read one projected field, use this instead of the
 * User model. No method takes a session, takes a lock, or writes.
 *
 * Each read returns only the fields that read asked for. A missing member
 * is null (or false, for the existence check). A store failure throws, so
 * a caller never treats a down database as "no such member".
 *
 * Ids inside a row stay ObjectIds. The row is a plain object.
 */

/** The member's stored market, and nothing else the caller does not read. */
export type UserMarketRow = {
  _id: Types.ObjectId;
  market?: unknown;
};

/** Whether the member's email is verified, and nothing else. */
export type UserEmailVerifiedRow = {
  _id: Types.ObjectId;
  email_verified?: boolean | null;
};

/**
 * The Terms acceptance fields `acceptanceStatus` reads. `age_attested_at`
 * is in the same projection the service sent, and nothing else is.
 */
export type UserTermsAcceptanceRow = {
  _id: Types.ObjectId;
  terms_version_accepted?: string | null;
  terms_content_sha256_accepted?: string | null;
  terms_accepted_at?: Date | null;
  age_attested_at?: Date | null;
};

/** The GoGoPass admin member lookup: username, market, and erasure. */
export type UserGoGoPassMemberRow = {
  _id: Types.ObjectId;
  username?: unknown;
  market?: unknown;
  anonymized_at?: unknown;
};

/**
 * The admin MyCashback claim's subject. A plain row of the fields that
 * hydrated read returned. Callers use truthiness and `market` only.
 */
export type UserMyCashbackClaimSubjectRow = {
  _id: Types.ObjectId;
  market?: unknown;
  country?: unknown;
  disabled?: unknown;
  anonymized_at?: unknown;
  deletion_requested_at?: unknown;
};

/** The member-summary columns. Contact and address fields are not here. */
export type UserMemberSummaryRow = {
  _id: Types.ObjectId;
  market?: unknown;
  createdAt?: Date | string;
  disabled?: unknown;
  wallet_frozen?: unknown;
  membership_tier?: unknown;
  merged_into_user_id?: unknown;
  anonymized_at?: unknown;
  email_verified?: unknown;
  verified_phone_e164?: unknown;
  mycashback_linked_ids?: unknown;
  deletion_scheduled_for?: unknown;
};

/** The member-activity lookup: id and market, and nothing else. */
export type UserActivityMemberRow = {
  _id: Types.ObjectId;
  market?: unknown;
};

export abstract class UserReadPort {
  /**
   * Whether a member document exists for this id. Sends `exists` on
   * `{ _id: ObjectId }`. An id that is not an ObjectId throws, and so does
   * a store failure: neither answers false.
   */
  abstract existsById(id: string): Promise<boolean>;

  /**
   * The member's `market` only, lean, bounded at 2 seconds. Sends
   * `findById(id).select({ market: 1 }).maxTimeMS(2000).lean()`. Null when
   * no document. A missing `market` is a row whose only key is `_id`. An
   * id that is not an ObjectId throws, and so does a store failure.
   */
  abstract findMarketById(id: string): Promise<UserMarketRow | null>;

  /**
   * The member's `email_verified` only, lean. Sends
   * `findById(id).select({ email_verified: 1 }).lean()`. Null when no
   * document. An id that is not an ObjectId throws, and so does a store
   * failure.
   */
  abstract findEmailVerifiedById(
    id: string,
  ): Promise<UserEmailVerifiedRow | null>;

  /**
   * The Terms fields `acceptanceStatus` reads, lean. Sends
   * `findById(id).select('terms_version_accepted terms_content_sha256_accepted terms_accepted_at age_attested_at').lean()`.
   * Null when no document. An id that is not an ObjectId throws, and so
   * does a store failure.
   */
  abstract findTermsAcceptanceById(
    id: string,
  ): Promise<UserTermsAcceptanceRow | null>;

  /**
   * The GoGoPass admin member, lean, bounded at 5 seconds. Sends
   * `findById(ObjectId).select('_id username market anonymized_at').lean().maxTimeMS(5000)`.
   * Null when no document. An id that is not an ObjectId throws, and so
   * does a store failure.
   */
  abstract findGoGoPassMemberById(
    id: string,
  ): Promise<UserGoGoPassMemberRow | null>;

  /**
   * The admin claim subject. Sends the hydrated
   * `findById(ObjectId).select({ market, country, disabled, anonymized_at, deletion_requested_at })`
   * and returns those fields as a plain row, defaults included. Null when
   * no document. An id that is not an ObjectId throws, and so does a store
   * failure.
   */
  abstract findMyCashbackClaimSubjectById(
    id: string,
  ): Promise<UserMyCashbackClaimSubjectRow | null>;

  /**
   * The member-summary columns, lean. Sends
   * `findOne({ _id: id })` with that fixed select. Null when no document.
   * An id that is not an ObjectId throws, and so does a store failure.
   */
  abstract findMemberSummaryById(
    id: string,
  ): Promise<UserMemberSummaryRow | null>;

  /**
   * The member-activity id lookup, lean. Sends
   * `findById(ObjectId).select('_id market')`. Null when no document. An
   * id that is not an ObjectId throws, and so does a store failure.
   */
  abstract findActivityMemberById(
    id: string,
  ): Promise<UserActivityMemberRow | null>;

  /**
   * The member who owns this MyCashback id, lean. Sends
   * `findOne({ mycashback_linked_ids: ObjectId }).select('_id market')`.
   * Null when nobody owns it, and when the id is not an ObjectId. A store
   * failure throws.
   */
  abstract findActivityMemberByMyCashbackId(
    id: string,
  ): Promise<UserActivityMemberRow | null>;
}
