import { isConfirmedConversion } from 'src/common/confirmed-conversion';
import { canonicalConversionStatus } from 'src/common/conversion-status';

/**
 * #3107 follow-up 6: the row key the admin conversion reads project the
 * paid-only facts under. `labelAwaitingPartnerPayment` deletes it from every
 * row, so no fact reaches a response.
 */
const ADMIN_PAID_ONLY_FACTS_KEY = 'admin_paid_only';

/**
 * #3107 follow-up 6: the stored facts `isConfirmedConversion` reads, as a
 * `$project` entry, for the admin reads while the cut-over is set. Read them
 * from the stored row, before any stage rewrites `conversion_status`: a legacy
 * `paid` row counts as partner-paid only while it still reads `paid`. Built
 * fresh on every call, because Mongoose mutates pipelines.
 */
export function adminPaidOnlyFactsProjection(): Record<
  string,
  Record<string, string>
> {
  return {
    [ADMIN_PAID_ONLY_FACTS_KEY]: {
      conversion_status: '$conversion_status',
      source: '$source',
      offer_name: '$offer_name',
      quest_synthetic_reward: '$quest_synthetic_reward',
      datetime_conversion: '$datetime_conversion',
      partner_status: '$partner_status',
      partner_paid_at: '$partner_paid_at',
      partner_approved_at: '$partner_approved_at',
      partner_reversal_open_at: '$partner_reversal_open_at',
    },
  };
}

/**
 * #3107 follow-up 6: the partner approved this order but it is not Confirmed
 * (withdrawable) yet, because under paid-only withdrawals it waits for the
 * partner's payment. One rule: stored approved (or legacy paid) and not
 * `isConfirmedConversion`.
 */
function isApprovedAwaitingPartnerPayment(
  facts: Record<string, unknown>,
  paidOnlyFrom: Date,
): boolean {
  return (
    canonicalConversionStatus(facts.conversion_status) === 'approved' &&
    !isConfirmedConversion(facts, paidOnlyFrom)
  );
}

/**
 * #3107 follow-up 6, admin reads only, while the cut-over is set: deletes the
 * projected facts from every row and marks an approved order that waits for
 * the partner's payment with `awaiting_partner_payment: true`, so the admin
 * can label it "Approved, waiting for partner payment" instead of a plain
 * Approved an operator would read as withdrawable. The stored status, amounts,
 * buckets and totals are not touched, and nothing is written. A row without
 * the facts is left as it is.
 */
export function labelAwaitingPartnerPayment(
  rows: ReadonlyArray<Record<string, unknown>>,
  paidOnlyFrom: Date,
): void {
  for (const row of rows) {
    const facts = row[ADMIN_PAID_ONLY_FACTS_KEY];
    delete row[ADMIN_PAID_ONLY_FACTS_KEY];
    if (
      facts !== null &&
      typeof facts === 'object' &&
      isApprovedAwaitingPartnerPayment(
        facts as Record<string, unknown>,
        paidOnlyFrom,
      )
    ) {
      row.awaiting_partner_payment = true;
    }
  }
}
