/**
 * One stored Involve conversion as the re-read reads it: the row as stored,
 * with only `_id`, `conversion_id`, `conversion_status`, `updatedAt`,
 * `source`, `datetime_conversion`, `partner_approved_at`, `partner_paid_at`,
 * `partner_status`, `offer_name`, `quest_synthetic_reward` and
 * `partner_reversal_open_at`. A field the row does not hold is absent.
 */
export type StoredInvolveConversionRow = Record<string, unknown>;

/**
 * #6405 Part 18: the Conversion and missing-order reads of the Involve
 * re-read (`JobService`), which it reaches through this port.
 * `MongoWithdrawCronjobAdapter` is the only file that holds those models.
 *
 * "An Involve row" below is a conversion whose `source` is `involve` or
 * absent, whose `conversion_id` is above 0 (a synthetic payout row has a
 * negative one) and whose `datetime_conversion` is a real date. Every month
 * list is the purchase months (UTC) of the rows it names, as `YYYY-MM` text,
 * each month once, oldest first; no rows answers an empty list. Deciding
 * which months a run reads stays with the caller. A store failure rejects;
 * no method answers an empty list for a store it could not read.
 */
export abstract class WithdrawCronjobPort {
  /** The months holding an Involve row whose status is exactly `pending`. */
  abstract pendingInvolveCohorts(): Promise<string[]>;

  /**
   * The months holding an Involve row whose status is one of `statuses` and
   * whose last write (`updatedAt`) is at or after `changedSince`.
   */
  abstract recentFinalInvolveCohorts(
    statuses: readonly string[],
    changedSince: Date,
  ): Promise<string[]>;

  /**
   * #3107: the months holding an Involve row that is open but not exactly
   * Pending (`openNotPendingConversionMongoMatch`): status `processing`,
   * empty or none, or held in quarantine for a postback-trust reason.
   */
  abstract openNotPendingInvolveCohorts(): Promise<string[]>;

  /**
   * #3107: the months holding an Involve row that is approved and still
   * waiting for Involve's payment at `now`
   * (`awaitingPartnerPaymentMongoMatch(now)`).
   */
  abstract awaitingPaymentInvolveCohorts(now: Date): Promise<string[]>;

  /**
   * #3110: the purchase months of the missing-order claims still waiting for
   * the partner (a status in `OPEN_CLAIM_STATUSES`). The purchase is
   * `purchase_date`, or else the `purchaseDate` text read as a date; a claim
   * with neither readable is left out. A store without the missing-order
   * claims (a module that does not register them) answers an empty list.
   */
  abstract openClaimCohorts(): Promise<string[]>;

  /**
   * The stored Involve conversions (source `involve` or absent) whose
   * `conversion_id` is one of `ids`, any status, in no promised order.
   */
  abstract storedInvolveRows(
    ids: readonly number[],
  ): Promise<StoredInvolveConversionRow[]>;
}
