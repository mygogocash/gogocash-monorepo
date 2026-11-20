/**
 * MemberSummaryPort: the data-access port of `admin/member-summary` (#6402
 * Part 6). `MemberSummaryService` reads the store only through it, and
 * through `UserReadPort` for the member. `MongoMemberSummaryAdapter` is the
 * MongoDB side, and every adapter runs `member-summary.port.contract.ts`.
 * Nothing here writes.
 *
 * Each method is one of the two aggregations the service sent before the
 * move, call for call. The conversions and withdrawals belong to `withdraw`;
 * the admin module reads them here as it did before the move (#6402
 * question 2, option A).
 *
 * The member: a row whose `user_id` is the member's id as an ObjectId, or is
 * exactly the id's text as the caller gives it. That text is compared as
 * given, case included: an id given in capitals does not reach a row whose
 * text id is in lower case (the summary pins today's lower count, #6829).
 * `memberId` is 24 hex characters, in either case.
 *
 * A group is one currency: a row with no currency, or a null one, is in
 * `THB`. `_id` is the currency, `count` the rows, and the total the sum of
 * the rows' amounts, where a missing, null or non-number amount adds nothing.
 * Groups come in no promised order.
 *
 * Every read stops after 5 seconds instead of scanning on, and fails like any
 * other read when it passes that. A store failure rejects: no method answers
 * an empty list for a database that is down, and no method logs. A read that
 * cannot even be built throws at once, as the service's `Promise.all` array
 * threw before the move, so the other read is never started.
 */

/** One currency of the member's counted conversions. */
export type MemberConversionTotal = {
  _id: unknown;
  count: number;
  cashback_total: unknown;
};

/** One currency of the member's counted withdrawals. */
export type MemberWithdrawalTotal = {
  _id: unknown;
  count: number;
  withdrawn_total: unknown;
};

export abstract class MemberSummaryPort {
  /**
   * Per currency, how many of the member's conversions are not rejected
   * (`conversion_status` is not `rejected`; a missing status counts), and the
   * sum of their `locked_cashback`.
   */
  abstract conversionTotals(memberId: string): Promise<MemberConversionTotal[]>;

  /**
   * Per currency, how many of the member's withdrawals are neither rejected
   * nor returned (a missing status counts) and are not companions
   * (`parent_withdraw_id` is missing or null), and the sum of their
   * `amount_net`.
   */
  abstract withdrawalTotals(memberId: string): Promise<MemberWithdrawalTotal[]>;
}
