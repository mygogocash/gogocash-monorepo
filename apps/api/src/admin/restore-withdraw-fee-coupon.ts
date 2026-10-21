import {
  WITHDRAW_ADMIN_SETTABLE_STATUSES,
  WITHDRAW_KNOWN_STATUSES,
  canonicalWithdrawStatus,
  type WithdrawAdminSettableStatus,
  type WithdrawKnownStatus,
} from 'src/withdraw/withdraw-status';

/** What an admin may set a withdrawal TO. Also the `@IsIn` for the DTO. */
export const WITHDRAW_ADMIN_STATUSES = WITHDRAW_ADMIN_SETTABLE_STATUSES;

export type WithdrawAdminStatus = WithdrawAdminSettableStatus;

/**
 * Keyed by the row's CURRENT status, which is a wider domain than what an admin
 * may set (#1351). Previously both sides shared one four-value list, so a row
 * carrying the legacy `completed` spelling — the value the schema comment
 * documented for years — failed the membership check below and every transition
 * was refused with a 409. Support could neither settle nor reject it, so a
 * customer complaint about that row was permanently unresolvable.
 */
const ALLOWED_WITHDRAW_STATUS_TRANSITIONS: Record<
  WithdrawKnownStatus,
  readonly WithdrawAdminStatus[]
> = {
  pending: ['pending', 'approved', 'rejected', 'awaiting_payout_details'],
  // Identifier hold: money stays reserved. The member's correction returns
  // the row to `pending`; staff may undo the ask or reject. Approve is
  // forbidden until the snapshot is corrected — that is the whole point.
  awaiting_payout_details: ['awaiting_payout_details', 'pending', 'rejected'],
  // In the bank-transfer workflow "approved" means the payout was confirmed.
  // Its reservation is released only by `returned` (#3113): the bank sent the
  // transfer back, so the money never reached the member. That move needs a
  // reason and evidence (enforced in AdminService). A plain reject is still
  // refused: it would make already-paid funds withdrawable again.
  approved: ['approved', 'returned'],
  paid: ['paid'],
  // Legacy spelling of a settled payout. The ONLY move offered is normalising
  // it onto the canonical settled value, so support can bring the row into the
  // supported vocabulary without changing what it means. Rejecting is
  // deliberately absent: the money already left, and releasing its reservation
  // would make it withdrawable a second time.
  //
  // NOTE — this unblocks the transition table, not the whole flow.
  // `updateRequestWithdraw` additionally requires `method === 'bank_transfer'`
  // and, for any move to `approved`, payout evidence
  // (`slipFile || existing.slip_file`). A historic `completed` row usually has
  // no slip, so an operator still needs to attach evidence to normalise it.
  //
  // That gate was left in place on purpose. After #1351 a `completed` row is
  // READ correctly everywhere — reserved against the balance, settled in both
  // the customer wallet and admin totals — so it is no longer harmful, only
  // untidy. Bypassing an evidence guard on the money path to fix tidiness is a
  // bad trade; if these rows need normalising in bulk, that is a backfill.
  completed: ['approved'],
  rejected: ['rejected'],
  // Terminal, like rejected: the money is already back in Available.
  returned: ['returned'],
};

/** Paid, rejected and returned withdrawals are terminal money states. */
export function isAllowedWithdrawStatusTransition(
  previousStatus: string,
  nextStatus: WithdrawAdminStatus,
): boolean {
  const previous = canonicalWithdrawStatus(previousStatus);
  if (!WITHDRAW_KNOWN_STATUSES.includes(previous as WithdrawKnownStatus)) {
    return false;
  }
  return ALLOWED_WITHDRAW_STATUS_TRANSITIONS[
    previous as WithdrawKnownStatus
  ].includes(nextStatus);
}

/**
 * Decide whether a rejection, or a returned transfer (#3113, restored the same
 * way as a reject), should reverse a fee-coupon redemption.
 */
export function shouldRestoreWithdrawFeeCoupon(input: {
  previousStatus: string | undefined | null;
  nextStatus: string;
  couponId: unknown;
}): boolean {
  const prev = String(input.previousStatus ?? '')
    .trim()
    .toLowerCase();
  const next = String(input.nextStatus ?? '')
    .trim()
    .toLowerCase();
  if (next !== 'rejected' && next !== 'returned') {
    return false;
  }
  if (prev === 'rejected' || prev === 'returned') {
    return false;
  }
  return Boolean(input.couponId);
}
