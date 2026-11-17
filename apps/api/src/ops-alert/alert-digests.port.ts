/**
 * The alert digests' reads, as a port of the data-access layer (#6401 Part 9).
 * Four services go through it: the on-hold conversion digest
 * (`OnHoldConversionDigestService`), the overdue-confirmation and
 * payment-overdue digests (`OverdueConfirmationService`), the withdrawal SLA
 * reminder (`WithdrawSlaReminderService`) and the lookup of who receives an ops
 * alert (`OpsAlertRecipientsService`). `MongoAlertDigestsAdapter` is the MongoDB
 * side, and every adapter runs `alert-digests.port.contract.ts`.
 *
 * Every method is a read. A store failure throws: no method answers an empty
 * list, a zero or a missing row for a database that is down. Each caller turns
 * a failure into its own `failed` status, and the recipients' lookup falls back
 * to the shared ops mailbox, which stays a floor.
 *
 * No method returns a store type. A row id, a member id and a parent id cross
 * as the text of the id, and the adapter turns the text back into the store's
 * own kind where it filters on it. A row has exactly the fields its caller
 * reads and no other: a field the stored row lacks is absent from the port row,
 * and no member id, bank detail or store id comes back that the caller did not
 * read before.
 *
 * Each read keeps its filter, sort and limit. A limit is an argument, not the
 * adapter's: the service that lists a table of that length is the one that
 * chooses it. A read that has no limit has none here: the overdue read is not
 * capped, because a cap would hide a newer overdue order behind older ones that
 * are still inside their shop's window, and the recipients' lookup returns
 * every admin with the roles, whoever else is stored beside them.
 */

/**
 * A conversion frozen for a missing click record, which the on-hold digest
 * lists. `user_id` is the member's id as text; the digest masks it before it
 * prints it. A field the conversion lacks is absent.
 */
export type OnHoldConversion = {
  conversion_id?: number | string;
  offer_name?: string;
  source?: string;
  user_id?: string;
  datetime_conversion?: Date;
};

/**
 * A pending conversion whose purchase date is on or before the read's cutoff.
 * It never carries the member: the digest names the shop, the partner, the
 * conversion id and the dates only. A field the conversion lacks is absent,
 * except the purchase date, which every row of this read has.
 */
export type PendingConversion = {
  conversion_id?: number | string;
  offer_id?: number;
  offer_name?: string;
  source?: string;
  datetime_conversion: Date;
};

/**
 * The fields of one offer that decide how long its shop promises to take to
 * confirm an order, and the two names the digest may print. A field the offer
 * lacks is absent.
 */
export type OfferTrackingWindow = {
  offer_id?: number;
  offer_name?: string;
  offer_name_display?: string;
  tracking_period_mode?: string;
  tracking_mode?: string;
  confirm_mode?: string;
  tracking_days?: number;
  confirm_days?: number;
  validation_terms?: number;
  payment_terms?: number;
  flow_type?: string;
};

/**
 * An approved Involve order whose partner has not paid it, which the
 * payment-overdue digest lists. Every row of this read has an approval time.
 * A field the conversion lacks is absent.
 */
export type PaymentOverdueConversion = {
  conversion_id?: number | string;
  offer_id?: number;
  offer_name?: string;
  partner_approved_at: Date;
};

/**
 * A pending bank-transfer withdrawal that the SLA reminder may email about:
 * exactly the fields it reads for the amount, the due date and the clock's
 * pauses, and no bank detail. `user_id` is the member's id as text, and the
 * reminder prints only its last six characters. A field the withdrawal lacks is
 * absent. A pause field that is stored as null comes as null or is absent: the
 * reminder reads both the same way.
 */
export type PendingBankWithdrawal = {
  _id: string;
  user_id?: string;
  method?: string;
  currency?: string;
  amount_total?: number;
  withdraw_fee_final?: number;
  createdAt?: Date;
  status?: string;
  sla_paused_bank_days?: number | null;
  payout_correction_requested_at?: Date | null;
  payout_correction_corrected_at?: Date | null;
};

/**
 * The MyCashback half of a withdrawal that still settles with its parent.
 * `parent_withdraw_id` is the parent's id as text. `status` comes as stored,
 * padding and case included: the reminder reads it through its own rule.
 */
export type CompanionWithdrawal = {
  parent_withdraw_id: string;
  amount_total?: number;
  status?: string;
};

/** An admin the recipients' lookup may address. A field the admin lacks is absent. */
export type AdminRecipient = {
  email?: string;
  role?: string;
};

export abstract class AlertDigestsPort {
  /**
   * Conversions whose status is `quarantined` and whose freeze reason is
   * `unmatched_attribution`, newest `datetime_conversion` first, at most
   * `limit` of them. A conversion frozen for another reason, one with no
   * reason, one in another status and one with no status are absent, and the
   * limit counts only conversions that qualify. Conversions with the same
   * purchase time come together in no promised order. `limit` is a positive
   * whole number.
   */
  abstract onHoldConversions(limit: number): Promise<OnHoldConversion[]>;

  /**
   * How many conversions `onHoldConversions` could list: every conversion with
   * status `quarantined` and freeze reason `unmatched_attribution`, however
   * long the list was cut.
   */
  abstract countOnHoldConversions(): Promise<number>;

  /**
   * Conversions whose status is `pending`, whose offer name is not the
   * referral-bonus name (a conversion with no offer name stays), and whose
   * purchase date is a date at or before `cutoff`. A conversion bought one
   * millisecond after `cutoff`, one with no purchase date and one in another
   * status are absent. There is no limit and no promised order.
   */
  abstract overdueCandidateConversions(
    cutoff: Date,
  ): Promise<PendingConversion[]>;

  /**
   * The tracking-window fields of every offer whose partner offer id is in
   * `offerIds`, under any source, and nothing else: no store id, no source, no
   * subtitle. The rows come in no promised order. An empty list answers an
   * empty list.
   */
  abstract offerTrackingWindows(
    offerIds: readonly number[],
  ): Promise<OfferTrackingWindow[]>;

  /**
   * How many conversions `paymentOverdueConversions` could list for the same
   * `approvedBy`, however long that list was cut.
   *
   * A conversion is payment overdue when all of these hold: its status is
   * `approved`; its source is `involve` or it has none (a legacy order); its
   * conversion id is a number above zero; it has no `partner_paid_at`; its
   * partner status is not `paid`; it has no open reversal date
   * (`partner_reversal_open_at`); it is not a synthetic payout (its
   * `quest_synthetic_reward` is not true and its offer name is neither the
   * quest-reward nor the referral-bonus name); and its `partner_approved_at`
   * is a date at or before `approvedBy`.
   */
  abstract countPaymentOverdueConversions(approvedBy: Date): Promise<number>;

  /**
   * The payment-overdue conversions for `approvedBy`, oldest
   * `partner_approved_at` first, at most `limit` of them. A conversion that
   * fails any condition (see `countPaymentOverdueConversions`) is absent, and
   * the limit counts only conversions that qualify. Conversions approved at the
   * same time come together in no promised order. `limit` is a positive whole
   * number.
   */
  abstract paymentOverdueConversions(
    approvedBy: Date,
    limit: number,
  ): Promise<PaymentOverdueConversion[]>;

  /**
   * Withdrawals whose status is exactly `pending`, whose method is
   * `bank_transfer`, which have no parent (the field is missing or null, so
   * a MyCashback half is absent), and whose own MyCashback void stamp is not
   * set. Oldest `createdAt` first, at most `limit` of them; the limit counts
   * only withdrawals that qualify. Withdrawals created at the same time come
   * together in no promised order. `limit` is a positive whole number.
   */
  abstract pendingBankWithdrawals(
    limit: number,
  ): Promise<PendingBankWithdrawal[]>;

  /**
   * The MyCashback halves of the withdrawals in `parentIds`: every withdrawal
   * whose parent is one of the ids and whose own void stamp is not set (the
   * stamp missing or null both qualify). A half of a withdrawal that is not
   * listed and a voided half are absent. The rows come in no promised order.
   * An empty list answers an empty list.
   */
  abstract liveCompanionWithdrawals(
    parentIds: readonly string[],
  ): Promise<CompanionWithdrawal[]>;

  /**
   * Every admin whose role is one of `roles`, whoever else is stored beside
   * them: an admin with another role or none is absent, and no stored field
   * other than the role or the address takes an admin out. There is no limit
   * and no promised order. An empty list answers an empty list.
   */
  abstract adminsWithRoles(roles: readonly string[]): Promise<AdminRecipient[]>;
}
