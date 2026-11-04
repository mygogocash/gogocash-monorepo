import type { NotificationDispatchInput } from 'src/notification/notification.service';
import { cutMoney2 } from './cut-money';

/** The member-facing withdrawal lifecycle events. */
export type WithdrawalNotificationEvent =
  | 'withdrawal.requested'
  | 'withdrawal.approved'
  | 'withdrawal.paid'
  | 'withdrawal.rejected'
  // #3113: a confirmed bank transfer the bank sent back (full refund).
  | 'withdrawal.returned'
  // #3473: the payout-details deadline notice, its day-12 reminder, and the
  // notice that the request ended unanswered at its deadline.
  | 'withdrawal.payout_details_requested'
  | 'withdrawal.payout_details_reminder'
  | 'withdrawal.payout_details_expired';

/** The fields of a withdrawal document a notification needs, and no more. */
export interface WithdrawalNotificationRecord {
  _id: unknown;
  user_id: unknown;
  amount_net?: number;
  currency?: string;
  method?: string;
}

/**
 * Build the dispatch for one withdrawal lifecycle transition.
 *
 * Shared by `WithdrawService` and the admin bank-transfer workflow so the two
 * cannot format the same withdrawal differently. The withdrawal id is the
 * occurrence id, so a replayed admin action reaches the same idempotency key
 * and cannot notify twice.
 *
 * Pure: it reads the record and returns data. Sending, and making sure a send
 * can never affect the withdrawal, is the caller's job.
 *
 * `reason` is member-facing copy, only meaningful for `withdrawal.rejected`.
 * Never pass the internal `flag_reason` through here: "on_chain_record_failed"
 * is an operator string, not an explanation.
 */
export function withdrawalNotificationInput(
  event: WithdrawalNotificationEvent,
  record: WithdrawalNotificationRecord,
  reason?: string,
): NotificationDispatchInput {
  const reference = String(record._id ?? '');
  const amountNet = Number(record.amount_net ?? 0);
  return {
    userId: String(record.user_id ?? ''),
    event,
    occurrenceId: reference,
    vars: {
      // #3106: cut to 2 decimals, never rounded.
      amount: Number.isFinite(amountNet) ? cutMoney2(amountNet).toFixed(2) : '',
      currency: String(record.currency ?? ''),
      method: String(record.method ?? ''),
      reference,
      ...(reason ? { reason } : {}),
    },
  };
}
