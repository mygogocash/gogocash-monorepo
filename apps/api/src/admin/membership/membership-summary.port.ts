/**
 * MembershipSummaryPort: the data-access port of the Membership page's two
 * frames for one month (#6402 Part 21b), `GET /admin/membership/users/summary`.
 * `MembershipSummaryService` reads the memberships and the GoGoPass billing
 * ledger only through it. `MongoMembershipSummaryAdapter` is the MongoDB side,
 * and every adapter runs `membership-summary.port.contract.ts`.
 *
 * Every method is a read the service sent before the move, call for call: the
 * billing ledger's index list (the check that the record is recording), the
 * count of the members who left in the month, the members the ledger charged
 * in the month, and the count of the charged members among the list's
 * members. The billing ledger is the customer-billing module's record; the
 * admin module reads it here, as it did before the move (#6402 question 2,
 * option A). The service keeps every decision: the billing switch, which
 * indexes make the record ready, the member scope, the month, that a charge
 * with no member link counts for nobody, and the answer. The port only reads.
 *
 * Every id given to the port is 24 hex characters, and every member id it
 * answers is 24 hex characters in lower case. A status is compared as stored,
 * case included. The two counts and the charged members are read under the
 * store's time limit for the admin summaries (5 s): a read that passes it
 * rejects. The index list is a metadata read without that limit.
 *
 * Every method is async, so a failure, even one raised while the query is
 * built, is a rejection. A store failure rejects: no method answers a zero, an
 * empty list or `'missing'` for a database that is down; only a ledger that
 * does not exist yet answers `'missing'`. Nothing here writes or logs.
 */
import type { GoGoPassIndexInfo } from 'src/customer-billing/gogopass-index.contract';

/** A month: from `monthStart`, included, to `nextMonthStart`, left out. */
export type MembershipSummaryMonth = Readonly<{
  monthStart: Date;
  nextMonthStart: Date;
}>;

/**
 * The list's members a frame counts among. Each criterion given narrows the
 * count, and a criterion left out does not, so `{}` counts among every
 * membership.
 */
export type MembershipSummaryMembers = Readonly<{
  /**
   * `true`: only the memberships that renew on their own (`will_renew` is
   * true). `false`: only those that do not, a membership that keeps no
   * `will_renew`, or a null one, included.
   */
  renews?: boolean;
  /** Only the memberships on this tier (a tier id). */
  tierId?: string;
  /** Only the memberships of these members (member ids). An empty list matches none. */
  memberIds?: readonly string[];
}>;

/** The paid frame's members: the list's members, in the list's status when one is given. */
export type MembershipSummaryPaidMembers = Readonly<
  MembershipSummaryMembers & {
    /** Only the memberships in this status, as stored. */
    status?: string;
  }
>;

export abstract class MembershipSummaryPort {
  /**
   * The billing ledger's indexes, each as the store describes it (its name,
   * key, uniqueness, partial filter and collation), in no promised order.
   * `'missing'` when the ledger does not exist yet, which no write has created
   * and no migration has built. A ledger that exists with no index of its own
   * answers its store's default index alone (on MongoDB, `_id_`), never
   * `'missing'`.
   */
  abstract listLedgerIndexes(): Promise<GoGoPassIndexInfo[] | 'missing'>;

  /**
   * How many of `members`' memberships ended in `month` and have not come
   * back (#4361 slice 8, owner question Q4, option A): a membership whose
   * `status` is `expired` and whose `end_date` falls in the month, or whose
   * `status` is `cancelled` and whose `cancelled_at` falls in the month. An
   * expired one is dated by its `end_date` alone and a cancelled one by its
   * `cancelled_at` alone; a missing or null date, or a date that is not a
   * date, falls in no month.
   */
  abstract countLeftInMonth(
    members: MembershipSummaryMembers,
    month: MembershipSummaryMonth,
  ): Promise<number>;

  /**
   * The member links of the billing ledger's charges in `month` (#4361 slice
   * 8, owner question Q3, option A), each once, in no promised order. A charge
   * is a row whose `event_type` is `initial` or `renewal`, whose `price_minor`
   * is above 0, and whose `environment` is `production`. It is dated by its
   * `purchased_at`, and only a row whose `purchased_at` is null or not stored
   * is dated by its `observed_at` instead. A member's id is its 24 hex
   * characters in lower case; a link stored as anything but an id (only a
   * raw write can store one) comes back as its text, which
   * `countChargedMembers` takes when it is 24 hex characters and refuses
   * otherwise. The charges with no member link (no `user_id` stored, or a
   * null one) answer one `null` between them.
   */
  abstract listChargedMemberIds(
    month: MembershipSummaryMonth,
  ): Promise<Array<string | null>>;

  /**
   * How many of `members`' memberships (in their status, when one is given)
   * belong to one of `memberIds` (member ids). An empty list matches none.
   */
  abstract countChargedMembers(
    members: MembershipSummaryPaidMembers,
    memberIds: readonly string[],
  ): Promise<number>;
}
