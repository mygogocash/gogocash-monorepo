import mongoose from 'mongoose';
import { hasOpenPartnerReversal } from 'src/common/partner-reversal';

/**
 * #3108 item 4 (founder decision, 30 Oct 2026): a held (flagged) order is left
 * out of the withdrawable balance until it is released, and the member reads it
 * as On hold.
 *
 * Held means `flagged: true`. A quarantined row was already outside the balance,
 * because its status is `quarantined`. This covers the rows that keep an
 * `approved` (or legacy `paid`) status with the flag set, which the balance
 * counted until now: a postback soft flag such as `missing_merchant_id` (one of
 * the six replay holds the founder kept on 25 Oct, D35) on an order the daily
 * pull later approved, an admin flag (`PUT /admin/transactions/:id/flag`), and
 * rows flagged before the integrity guard existed. Every release path writes
 * `flagged: false`: the reviewed release, the pull's SEC-9 confirmation, the
 * pull's receipt lift, the claim attach, the FX pricing and an admin unflag.
 *
 * An open take-back line (#3107 D3-B, `partner_reversal_open_at`) keeps its
 * order counted, flagged or not: the line's debit is already on the balance, so
 * leaving the order out as well would take its cashback twice.
 *
 * Switch: opt-in, off by default. Only the literal `1` or `true` in
 * `HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED` turns the rule on, for the withdraw
 * gate and the member words together; unset or any other value keeps the
 * earlier rule, under which a flagged approved order counts. The founder turns
 * it on only after a read-only count of the affected members and amounts, and
 * once an order held only by its flag has a working release path. Read on every
 * call, never at module load.
 */
export function isHeldOrderExclusionEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const value = env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED;
  return value === '1' || value === 'true';
}

/** Whether a stored order is held out of the withdrawable balance (see above). */
export function isHeldFromWithdrawal(row: {
  readonly flagged?: unknown;
  readonly partner_reversal_open_at?: unknown;
}): boolean {
  return row.flagged === true && !hasOpenPartnerReversal(row);
}

/**
 * The Mongo twin of {@link isHeldFromWithdrawal}, as a residual clause for each
 * withdrawable branch: it keeps every row that is not held. `$nor`, so it never
 * collides with the paid-only clauses' `$or`. `$type: 'date'` mirrors
 * `hasOpenPartnerReversal`. Built fresh on every call, because Mongoose mutates
 * filters.
 */
export function heldOrderMongoExclusion(): {
  $nor: Record<string, unknown>[];
} {
  return {
    $nor: [
      {
        flagged: true,
        partner_reversal_open_at: mongoose.trusted({ $not: { $type: 'date' } }),
      },
    ],
  };
}
