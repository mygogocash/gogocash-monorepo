import type { Types } from 'mongoose';

/**
 * The member-records port of the data-access layer (#6468 Part 10b). The
 * support inbox reads a member's missing-order claims, withdrawals and
 * conversions only through it: the member chat's context cards, the inbox
 * chat snapshot, and the retention sweep's open-dispute check.
 * `MongoSupportInboxMemberRecordsAdapter` is the MongoDB side, and every
 * adapter runs the shared contract in
 * `support-inbox-member-records.port.contract.ts`.
 *
 * Claims, withdrawals and conversions are records of other modules. The
 * inbox reads them here, in its own adapter, call for call as the services
 * did before the move (founder rule A, 18 Nov 2026, #6402 q2): no read of
 * another module's port and no new named exception.
 *
 * Each method answers only the fields its caller read before, as stored (a
 * value of another type is answered as it is, never cast, trimmed or
 * defaulted), and nothing is written. What stays in the callers: every check
 * of an id's shape before a read, the ids they build, the snapshot's status
 * text and time, the card's text and time fallbacks, which members a thread
 * belongs to, and every answer. No method opens a transaction and no method
 * logs. A store failure throws: no method answers `null`, zero or an empty
 * list to hide one.
 */

/** A record read for one member: the record's id and its owner's id. */
export type SupportOwnRecordQuery = {
  /** The claim or withdrawal. */
  recordId: Types.ObjectId;
  /** The member who must own it. */
  memberId: Types.ObjectId;
};

/** The fields a claim's context card reads, as stored. */
export type SupportClaimCardRow = {
  status?: unknown;
  currency?: unknown;
  purchase_date?: unknown;
  createdAt?: unknown;
  /** Only the shop name of the offer snapshot is read. */
  offer_snapshot?: unknown;
};

/** The fields a withdrawal's context card reads, as stored. */
export type SupportWithdrawalCardRow = {
  status?: unknown;
  currency?: unknown;
  createdAt?: unknown;
};

/** The fields the chat snapshot reads from a member's newest conversion. */
export type SupportLatestConversionRow = {
  conversion_status?: unknown;
  datetime_conversion?: unknown;
};

/**
 * A chat's member link as stored, sent as it is: an id as an ObjectId, text
 * as the text. Mongoose does not cast the records' member field here, so
 * text matches only a record that stores the same text, even when the text
 * spells an id, as before the move.
 */
export type SupportStoredMemberLink = Types.ObjectId | string;

export abstract class SupportInboxMemberRecordsPort {
  /**
   * The missing-order claim `query.recordId` when member `query.memberId`
   * owns it, else `null`: a claim that is there but belongs to someone else
   * answers the same `null` as one that is not there. One read keyed on both
   * ids. Answers the status, currency, purchase date, creation time and the
   * offer snapshot's shop name, as stored, and nothing else.
   */
  abstract findOwnClaimCard(
    query: SupportOwnRecordQuery,
  ): Promise<SupportClaimCardRow | null>;

  /**
   * The withdrawal `query.recordId` when member `query.memberId` owns it,
   * else `null`, in one read keyed on both ids, as for a claim. Answers the
   * status, currency and creation time, as stored, and nothing else.
   */
  abstract findOwnWithdrawalCard(
    query: SupportOwnRecordQuery,
  ): Promise<SupportWithdrawalCardRow | null>;

  /**
   * The member's newest conversion: the latest conversion time first, then
   * the latest creation time. A conversion without a conversion time sorts
   * after every one with a time. Answers its status and conversion time, as
   * stored, or `null` when the member has none.
   */
  abstract findLatestConversion(
    memberLink: SupportStoredMemberLink,
  ): Promise<SupportLatestConversionRow | null>;

  /**
   * How many of the member's missing-order claims wait for an answer: the
   * status is `pending` or `under_review`. The legacy `investigating`, and
   * every other status, is not counted.
   */
  abstract countOpenClaims(
    memberLink: SupportStoredMemberLink,
  ): Promise<number>;

  /**
   * Which of `memberIds` have an open dispute: a missing-order claim whose
   * status is `pending`, `under_review` or the legacy `investigating` (not
   * in the schema's list, but found on migrated rows). Answers each open
   * claim's member, as text, once per claim and in no set order; a member
   * with no open claim is not in the answer.
   */
  abstract listMembersWithOpenDisputes(
    memberIds: readonly Types.ObjectId[],
  ): Promise<string[]>;
}
