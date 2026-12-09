import type { Types } from 'mongoose';

import type { AdminCountrySet } from '../admin/scope/admin-geo-scope';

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

/**
 * What an admin lookup already decided. The service chooses id, email
 * prefix, phone prefix, or username; the port does not parse the text.
 * Prefix values are the forms the service already built.
 */
export type AdminLookupMemberQuery =
  | { kind: 'id'; id: string }
  | { kind: 'emailPrefix'; values: readonly string[] }
  | { kind: 'phonePrefix'; forms: readonly string[] }
  | {
      kind: 'usernameOrEmailPrefix';
      username: string;
      emailPrefixes: readonly string[];
    };

/** The seven columns admin lookup reads. Contact beyond those stays off. */
export type AdminLookupMemberRow = {
  _id: Types.ObjectId;
  username?: unknown;
  email?: unknown;
  mobile?: unknown;
  verified_phone_e164?: unknown;
  market?: unknown;
  disabled?: unknown;
};

/** Exact member lookup. Values are whole stored forms, not prefixes. */
export type ExactMemberLookupQuery =
  | { kind: 'id'; id: string }
  | { kind: 'email'; values: readonly string[] }
  | { kind: 'phone'; forms: readonly string[] };

/** Exact member lookup columns. Email, phone, and market stay off the row. */
export type ExactMemberLookupRow = {
  _id: Types.ObjectId;
  username?: unknown;
  disabled?: unknown;
  wallet_frozen?: unknown;
  wallet_frozen_at?: unknown;
};

/** One universal-search clause. The service builds the phone forms. */
export type UniversalSearchMemberClause =
  | { kind: 'id'; id: string }
  | { kind: 'email'; values: readonly string[] }
  | {
      kind: 'phone';
      mobiles: readonly string[];
      verifiedE164: readonly string[];
    };

/** The six columns universal search reads. */
export type UniversalSearchMemberRow = {
  _id: Types.ObjectId;
  username?: unknown;
  email?: unknown;
  mobile?: unknown;
  verified_phone_e164?: unknown;
  market?: unknown;
};

/**
 * A membership or subscription text search. `none` is the unfiltered
 * member set. `emailOrUsername` is the text the service already chose;
 * the port applies the same case-insensitive contains the service used.
 */
export type MemberTextSearch =
  { kind: 'none' } | { kind: 'emailOrUsername'; text: string };

/**
 * The fields conversion ingest reads to decide whether a member is a live
 * account an order can be credited to (#6466 Part 8, `isLiveMember`). Values
 * are as stored: a merge pointer that is not an id stays what it is.
 */
export type UserLivenessRow = {
  _id: Types.ObjectId;
  disabled?: unknown;
  anonymized_at?: unknown;
  deletion_scheduled_for?: unknown;
  deletion_requested_at?: unknown;
  merged_into_user_id?: unknown;
};

/** One step of a merge chain: the account and its pointer, as stored. */
export type UserMergeLinkRow = {
  _id: Types.ObjectId;
  merged_into_user_id?: unknown;
};

/** The member a claim attach judges: market, disabled, deletion asked. */
export type UserClaimAttachMemberRow = {
  _id: Types.ObjectId;
  market?: unknown;
  disabled?: unknown;
  deletion_requested_at?: unknown;
};

/** A member who owns a linked MyCashback account. Nothing else is read. */
export type UserLinkedMyCashbackRow = {
  _id: Types.ObjectId;
  mycashback_linked_ids?: unknown;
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

  /**
   * Admin lookup members, lean, newest `_id` first, at most 11, bounded
   * at 3 seconds. Anonymized members are excluded. Market scope is the
   * member scope: a missing market is not the home market. Email and phone
   * prefixes are anchored and escaped, and they keep the case of `values`.
   * A username is an unanchored escaped case-insensitive contains. An id
   * that is not an ObjectId throws. A store failure throws.
   */
  abstract findAdminLookupMembers(
    query: AdminLookupMemberQuery,
    countrySet: AdminCountrySet,
  ): Promise<AdminLookupMemberRow[]>;

  /**
   * `_id` and `market` for these owners, lean, bounded at 3 seconds, limit
   * equal to `ownerIds.length`. Member scope. Empty ids return [] and do
   * not read. An id that is not an ObjectId throws. A store failure throws.
   */
  abstract findMemberMarketsByIdsInScope(
    ownerIds: readonly string[],
    countrySet: AdminCountrySet,
  ): Promise<UserMarketRow[]>;

  /**
   * Exact member lookup, lean, at most 2 rows, bounded at 3 seconds.
   * Anonymized members are excluded. Member scope. Email and phone are
   * whole-value lists, not patterns. The row has no email, phone, or
   * market. An id that is not an ObjectId throws. A store failure throws.
   */
  abstract findMembersForExactLookup(
    query: ExactMemberLookupQuery,
    countrySet: AdminCountrySet,
  ): Promise<ExactMemberLookupRow[]>;

  /**
   * Universal-search members, lean, bounded at 3 seconds, at most `limit`
   * rows. Market scope folds a missing market into the home market. An
   * empty clause list returns [] and does not read. An id that is not an
   * ObjectId throws. A store failure throws.
   */
  abstract listMembersForUniversalSearch(
    clauses: readonly UniversalSearchMemberClause[],
    limit: number,
    countrySet: AdminCountrySet,
  ): Promise<UniversalSearchMemberRow[]>;

  /**
   * Universal-search members for these ids, lean, bounded at 3 seconds,
   * at most `limit` rows. The same market fold. Empty ids return [] and
   * do not read. An id that is not an ObjectId throws. A store failure throws.
   */
  abstract findUniversalSearchMembersByIds(
    ids: readonly string[],
    limit: number,
    countrySet: AdminCountrySet,
  ): Promise<UniversalSearchMemberRow[]>;

  /**
   * Member ids for a membership summary, lean, bounded at 5 seconds, no
   * row cap. Market scope folds a missing market into the home market.
   * `emailOrUsername` is an unanchored escaped case-insensitive contains
   * on email and on username, after trim. A store failure throws.
   */
  abstract listMemberIdsBySearchAndMarket(
    search: MemberTextSearch,
    countrySet: AdminCountrySet,
  ): Promise<Types.ObjectId[]>;

  /**
   * Holder ids that are in `holderIds` and in the market scope. No time
   * limit and no row cap. A missing market folds into the home market.
   * Empty ids return [] and do not read. `emailOrUsername` is the same
   * contains as the membership search. An id that is not an ObjectId
   * throws. A store failure throws.
   */
  abstract filterMemberIdsInScope(
    holderIds: readonly string[],
    search: MemberTextSearch,
    countrySet: AdminCountrySet,
  ): Promise<Types.ObjectId[]>;

  /**
   * Member ids whose email contains `text`, lean, at most `limit` rows.
   * Unanchored escaped case-insensitive contains, after trim. No market
   * clause and no time limit. A store failure throws.
   */
  abstract listMemberIdsByEmailSearch(
    text: string,
    limit: number,
  ): Promise<Types.ObjectId[]>;

  /**
   * Every member id in the market scope, lean. No row cap and no time
   * limit. A missing market folds into the home market. A store failure
   * throws.
   */
  abstract listMemberIdsInMarketScope(
    countrySet: AdminCountrySet,
  ): Promise<Types.ObjectId[]>;

  /**
   * Members who own one of these MyCashback account ids, lean. The row is
   * `_id` and `mycashback_linked_ids` only. No row cap and no time limit.
   * Empty ids return [] and do not read. An id that is not an ObjectId
   * throws. A store failure throws.
   */
  abstract findMembersByLinkedMyCashbackIds(
    accountIds: readonly string[],
  ): Promise<UserLinkedMyCashbackRow[]>;

  /*
   * The member reads of conversion ingest (#6466 Part 8). Each sends the
   * read the service sent before the move: `findById(id, <projection>)`,
   * lean, with no time limit and no session. The id is handed to the store
   * as the caller holds it, so an ObjectId stays an ObjectId on the wire.
   */

  /**
   * The liveness fields of one member, lean: `_id`, `disabled`,
   * `anonymized_at`, `deletion_scheduled_for`, `deletion_requested_at` and
   * `merged_into_user_id`, as stored. Null when no document. A store
   * failure throws, so a down database is never "not a live member".
   */
  abstract findLivenessById(
    id: Types.ObjectId,
  ): Promise<UserLivenessRow | null>;

  /**
   * One merge-chain step, lean: `_id` and `merged_into_user_id`, the
   * pointer RAW as stored (a hydrated read would drop a pointer it cannot
   * cast and fail open). Null when no document. A store failure throws.
   */
  abstract findMergeLinkById(
    id: Types.ObjectId,
  ): Promise<UserMergeLinkRow | null>;

  /**
   * The market of a conversion's owner, lean, `{ market: 1 }`, with no time
   * limit (unlike `findMarketById`). Null when no document; a row with no
   * `market` is `_id` only. The id is sent as given, so Mongoose casts a
   * hex string to an ObjectId, and an id that is not an ObjectId throws
   * (#6464 Part K6, the commerce order owner's market). A store failure
   * throws.
   */
  abstract findConversionOwnerMarketById(
    id: Types.ObjectId | string,
  ): Promise<UserMarketRow | null>;

  /**
   * The member a claim attach judges, lean: `_id`, `market`, `disabled`
   * and `deletion_requested_at`. Null when no document. An id that is not
   * an ObjectId throws, and so does a store failure.
   */
  abstract findClaimAttachMemberById(
    id: string,
  ): Promise<UserClaimAttachMemberRow | null>;
}
