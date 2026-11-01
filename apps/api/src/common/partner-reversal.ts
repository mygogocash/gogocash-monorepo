/**
 * #3107 D3-B — the take-back marker on a stored conversion.
 *
 * Owner rule (2 Oct 2026): statuses only move forward. A partner reversal of an
 * order the member already sees as Confirmed keeps the order Confirmed and takes
 * its cashback back as its own line on the member's balance (`walletadjustments`,
 * written by `applyPartnerReversal`). These two fields say whether such a line
 * is open and how many there have been:
 *
 * - `partner_reversal_open_at`: when the open take-back line was written;
 *   removed when the partner confirms the order again and the restore line is
 *   written. While it is set the order stays Confirmed (`isConfirmedConversion`)
 *   whatever the paid-only cut-over says, so the line and the order keep
 *   cancelling in the withdraw gate.
 * - `partner_reversal_count`: take-back lines written so far (1, 2, ...). It
 *   never goes down; it numbers the lines' idempotency keys.
 *
 * Written only by `applyPartnerReversal`. A feed cannot set them: the ingest
 * strips both from every incoming payload.
 */
export const PARTNER_REVERSAL_ROW_FIELDS = [
  'partner_reversal_open_at',
  'partner_reversal_count',
] as const;

/** True while the order carries an open take-back line. */
export function hasOpenPartnerReversal(
  row: { partner_reversal_open_at?: unknown } | null | undefined,
): boolean {
  const openAt = row?.partner_reversal_open_at;
  return openAt instanceof Date && Number.isFinite(openAt.getTime());
}

/**
 * #3107 D3-B follow-up 2: the row key the admin conversion reads project the
 * take-back marker under. `labelOpenPartnerReversal` deletes it from every
 * row, so the marker's time never reaches a response.
 */
const ADMIN_PARTNER_REVERSAL_KEY = 'admin_partner_reversal_open_at';

/**
 * #3107 D3-B follow-up 2: the take-back marker as a `$project` entry, for the
 * admin conversion reads. Built fresh on every call, because Mongoose mutates
 * pipelines.
 */
export function adminPartnerReversalProjection(): Record<string, string> {
  return { [ADMIN_PARTNER_REVERSAL_KEY]: '$partner_reversal_open_at' };
}

/**
 * #3107 D3-B follow-up 2, admin reads only: deletes the projected marker from
 * every row and marks an order whose take-back line is open (the
 * `hasOpenPartnerReversal` rule) with `partner_reversal_open: true`, so the
 * admin shows "Taken back" instead of a plain Approved. The stored status,
 * amounts, buckets and totals are not touched, and nothing is written.
 */
export function labelOpenPartnerReversal(
  rows: ReadonlyArray<Record<string, unknown>>,
): void {
  for (const row of rows) {
    const openAt = row[ADMIN_PARTNER_REVERSAL_KEY];
    delete row[ADMIN_PARTNER_REVERSAL_KEY];
    if (hasOpenPartnerReversal({ partner_reversal_open_at: openAt })) {
      row.partner_reversal_open = true;
    }
  }
}

/**
 * #3107 review r2 LOW 5: true for a system take-back or restore line
 * (`walletadjustments.partner_reversal` is an object). Such a line is never a
 * reward.
 */
export function isPartnerReversalLine(
  adjustment: Record<string, unknown>,
): boolean {
  const line = adjustment.partner_reversal;
  return line !== null && typeof line === 'object';
}
