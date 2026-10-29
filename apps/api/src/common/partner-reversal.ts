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
