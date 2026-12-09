import type { Types } from 'mongoose';

import type { AdminCountrySet } from '../admin/scope/admin-geo-scope';
import type { MergedListRow, MergeLinkRow } from '../user/merged-account';

/**
 * The member port of the data-access layer (#6468 Part 10a). The support
 * inbox reads the member rows it needs only through it: the late Messenger
 * reply's and the member notes' merge-link, scope and closed-account reads,
 * the chat snapshot's country, the LINE auto-link, the member chat's
 * language and the wake push's market. `MongoSupportInboxMemberAdapter` is
 * the MongoDB side, and every adapter runs the shared contract in
 * `support-inbox-member.port.contract.ts`.
 *
 * Members are records of the user module. The inbox reads them here, in its
 * own adapter, call for call as the services did before the move (founder
 * rule A, 18 Nov 2026, #6402 q2): no read of the user module's port and no
 * new named exception.
 *
 * Each method answers only the fields its caller read before, as stored (a
 * value of another type is answered as it is, never cast or trimmed), and
 * nothing is written. What stays in the callers: every check of an id's
 * shape before a read, following a merge chain (`resolveMergedUserId`,
 * `closedAccountsOf`), the country's trim and capitals, the language's
 * fallback, the rollout check and every answer and log line. No method opens
 * a transaction and no method logs. A store failure throws: no method
 * answers `false`, `null` or nothing to hide one.
 */

/** A member read in the admin's markets: the member and those markets. */
export type SupportInboxScopedMemberQuery = {
  /** The member, the kept account after a merge chain was followed. */
  memberId: Types.ObjectId;
  /** The admin's markets: `'all'` for head office, or a list of codes. */
  countrySet: AdminCountrySet;
};

export abstract class SupportInboxMemberPort {
  /**
   * One account's merge pointer, read raw (lean) so a pointer that is no id
   * is answered as stored and the chain walk refuses it: `_id` and
   * `merged_into_user_id` only. `null` when no member has the id. Sends the
   * user module's one merge-link read (`rawMergeLinkLoader`).
   */
  abstract readMergeLink(id: Types.ObjectId): Promise<MergeLinkRow | null>;

  /**
   * Whether member `memberId` is there, not erased (`anonymized_at` unset or
   * null), and in the markets of `countrySet`. A member with no market, or a
   * null one, is in the home market (TH); an empty list holds no market; for
   * `'all'` any market counts. The late Messenger reply's member read.
   */
  abstract isLiveMemberInMarkets(
    query: SupportInboxScopedMemberQuery,
  ): Promise<boolean>;

  /**
   * The same member read as {@link isLiveMemberInMarkets}, for the member
   * notes: the member's list of accounts merged into it, as stored, or
   * `null` when the member is not there, is erased or is outside the
   * markets. No other field crosses.
   */
  abstract findLiveMemberInMarkets(
    query: SupportInboxScopedMemberQuery,
  ): Promise<{ merged_account_ids?: unknown } | null>;

  /**
   * The accounts of `ids`, read raw (lean) by `_id` only, with their merge
   * pointer, their own merged list and their deletion and erasure times as
   * stored (`MERGED_LIST_PROJECTION`); an id with no member is left out. The
   * order is the store's. The member notes' walk of closed accounts.
   */
  abstract readClosedAccounts(ids: Types.ObjectId[]): Promise<MergedListRow[]>;

  /**
   * Member `memberId`'s stored country, as stored, or `undefined` when the
   * member stores none or is not there. `memberId` is the link a chat
   * stores, which on a legacy chat may be text: on MongoDB it is read as an
   * `_id` read reads text (24 hex characters, in capitals too, are the id),
   * so text that is no id throws. The chat snapshot's country read.
   */
  abstract findMemberCountry(memberId: string): Promise<unknown>;

  /**
   * The id, as text, of a member whose LINE id is `lineUserId`, or `null`
   * when none is. The LINE auto-link's member read.
   */
  abstract findMemberIdByLineId(lineUserId: string): Promise<string | null>;

  /**
   * Member `memberId`'s stored language, as stored, or `undefined` when the
   * member stores none or is not there. `memberId` is 24 hex characters.
   * The member chat's language read.
   */
  abstract findMemberLocale(memberId: string): Promise<unknown>;

  /**
   * Member `memberId`'s stored market, as stored (`undefined` when it stores
   * none), or `null` when the member is not there. `memberId` is 24 hex
   * characters. The wake push's rollout read.
   */
  abstract findMemberMarket(
    memberId: string,
  ): Promise<{ market: unknown } | null>;
}
