import type {
  MemberMergeMembershipRow,
  MemberMergeUserRow,
} from './member-merge-facts';

/**
 * MemberMergePort: the data-access port of `admin/member-merge` (#6405
 * Part 5). `MongoMemberMergeAdapter` is the MongoDB side, and every adapter
 * runs `member-merge.port.contract.ts`.
 *
 * This first slice holds the merge compare sheet's reads
 * (`MemberMergePreviewService`, `GET /admin/member-merges/preview`). Nothing
 * here writes. The merge write's reads and writes (`member-merge-write.ts`,
 * the record movers and the late sweep) join the port in later pull requests
 * of Part 5, and Part 6 moves the callers onto it.
 *
 * Ids: every id handed in is 24 hex characters in lower case, as the
 * preview service makes them. A member's rows are found under both stored
 * forms of the id, the ObjectId and its hex text, where the collection keeps
 * both (#2867): withdrawals, payout methods, conversions and points. The
 * memberships' `user_id` holds an ObjectId, so a membership stored with a
 * text id is not the member's. A conversion known only by its legacy
 * `aff_sub1` (`user_id:<hex>`) is the member's too.
 *
 * Rows are plain and as stored (`.lean()`): ids stay ObjectIds, dates stay
 * dates, and only the fields each method names come back.
 *
 * Every read stops after 5 seconds instead of scanning on, and fails like any
 * other read when it passes that. A store failure rejects: no method answers
 * null, 0 or an empty list for a database that is down, and no method logs.
 */

/**
 * Which of a member's fields `findMember` reads:
 * - `scope`: `_id` and `market`, for the scope check before any fact is read;
 * - `facts`: every field the compare sheet shows (`MEMBER_MERGE_USER_PROJECTION`);
 * - `kept_name`: `_id`, `username`, `anonymized_at` and `market`, for naming
 *   the account a closed account went into.
 */
export type MemberMergeUserFields = 'scope' | 'facts' | 'kept_name';

/** One withdrawal of the member: its status only. */
export type MemberMergeWithdrawalStatusRow = { status?: unknown };

/** One point movement of the member: its direction and size only. */
export type MemberMergePointRow = { type?: unknown; point?: unknown };

export abstract class MemberMergePort {
  /** The member's row with the fields `fields` names, or null when no row has that `_id`. */
  abstract findMember(
    memberId: string,
    fields: MemberMergeUserFields,
  ): Promise<MemberMergeUserRow | null>;

  /** How many conversions are the member's, by either stored id form or the legacy `aff_sub1`. */
  abstract countConversions(memberId: string): Promise<number>;

  /** How many accounts store this member's hex id, exactly, as `referred_by`. */
  abstract countInvitedFriends(memberId: string): Promise<number>;

  /** The status of each of the member's withdrawals, in no promised order. */
  abstract withdrawalStatuses(
    memberId: string,
  ): Promise<MemberMergeWithdrawalStatusRow[]>;

  /** How many payout methods the member has saved. */
  abstract countPayoutMethods(memberId: string): Promise<number>;

  /**
   * The member's point movements created at or after `from` and before
   * `before`, in no promised order.
   */
  abstract pointMovements(
    memberId: string,
    from: Date,
    before: Date,
  ): Promise<MemberMergePointRow[]>;

  /**
   * At most 10 of the member's membership rows, with the fields the
   * membership rules read (`MEMBER_MERGE_MEMBERSHIP_PROJECTION`, no `_id`).
   * One row per stored id form is the most the unique index allows, so the
   * bound is a guard, not a page.
   */
  abstract memberships(memberId: string): Promise<MemberMergeMembershipRow[]>;

  /** The tier's `name` (no `_id`), or null when no tier has that id. */
  abstract membershipTierName(
    tierId: string,
  ): Promise<{ name?: unknown } | null>;

  /** The admin's `username` (no `_id`), or null when no admin has that id. */
  abstract adminUsername(
    adminId: string,
  ): Promise<{ username?: unknown } | null>;
}
